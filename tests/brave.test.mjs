import test from 'node:test';
import assert from 'node:assert/strict';
import { applyToApp, applyToBrave, describe, emptyState, inBraveOrder, plan, removesALot, stateFromImport } from '../extension/brave.js';
import { categoryPath, normalize, patchBookmarks, removeBookmarks, removeCategory, removeCategoryWithContents, saveItem } from '../src/model.js';

/** A stand-in for chrome.bookmarks with the same rules. */
class Brave {
  constructor(bar = [], other = []) {
    this.n = 10; this.calls = 0;
    this.nodes = new Map([['0', { id: '0', title: '' }], ['1', { id: '1', parentId: '0', title: 'Bookmarks bar' }], ['2', { id: '2', parentId: '0', title: 'Other bookmarks' }], ['3', { id: '3', parentId: '0', title: 'Mobile bookmarks' }]]);
    const add = (list, parentId) => { for (const [title, x] of list) { const id = String(this.n++); this.nodes.set(id, { id, parentId, title, dateAdded: 1.7e12, ...(typeof x === 'string' && { url: new URL(x).href }) }); if (Array.isArray(x)) add(x, id); } };
    add(bar, '1'); add(other, '2');
  }
  kids(id) { return [...this.nodes.values()].filter((n) => n.parentId === id); }
  tree(id = '0') { const n = this.nodes.get(id); return { ...n, ...(n.url === undefined && { children: this.kids(id).map((c) => this.tree(c.id)) }) }; }
  find(title) { return [...this.nodes.values()].find((n) => n.title === title); }
  path(title) { const out = []; for (let n = this.nodes.get(this.find(title)?.parentId); n && n.id !== '0'; n = this.nodes.get(n.parentId)) out.unshift(n.title); return out.join('/'); }
  must(id) { this.calls++; if (!this.nodes.has(id)) throw new Error("Can't find bookmark for id."); return this.nodes.get(id); }
  async get(id) { return [{ ...this.must(id) }]; }
  async create({ parentId, title, url }) { this.must(parentId); if (url) try { url = new URL(url).href; } catch { throw new Error('Invalid URL.'); } const id = String(this.n++); this.nodes.set(id, { id, parentId, title, url, dateAdded: 1.8e12 }); return { ...this.nodes.get(id) }; }
  async update(id, change) { Object.assign(this.must(id), change); return { ...this.nodes.get(id) }; }
  async move(id, { parentId }) { this.must(id); for (let p = parentId; p; p = this.nodes.get(p)?.parentId) if (p === id) throw new Error("Can't move a folder to itself or its descendant."); this.must(parentId); this.nodes.get(id).parentId = parentId; return { ...this.nodes.get(id) }; }
  async remove(id) { this.must(id); if (this.kids(id).length) throw new Error("Can't remove non-empty folder (use recursive to force)."); this.nodes.delete(id); }
}
const cat = (id, name, parent = null) => ({ id, name, color: 'red', parent });
const bm = (id, category = null, more = {}) => ({ id, title: id.toUpperCase(), url: `https://${id}.x/`, categories: category ? [category] : [], tags: ['t'], added: '', ...more });
const sync = async (doc, brave, state) => {
  const p = plan(doc, [brave.tree()], state);
  const next = applyToApp(doc, p.app);
  const { state: after, problems } = await applyToBrave(brave, p, next);
  const again = plan(next, [brave.tree()], after);
  assert.deepEqual([again.app, again.brave], [[], []], 'a second sync has nothing to do');
  return { doc: next, state: after, problems, p };
};
const start = async () => {
  const doc = normalize({ categories: [cat('c', 'Cars'), cat('p', 'Parts', 'c'), cat('g', 'Games')], bookmarks: [bm('a', 'c'), bm('b', 'p'), bm('d', 'g'), bm('e')] });
  const brave = new Brave();
  return { brave, ...(await sync(doc, brave, emptyState())) };
};
const get = (doc, id) => doc.bookmarks.find((b) => b.id === id);
const named = (doc, title) => doc.bookmarks.find((b) => b.title === title);

test('categories become folders on the bookmarks bar; no category goes to Other bookmarks', async () => {
  const { brave } = await start();
  assert.equal(brave.path('B'), 'Bookmarks bar/Cars/Parts');
  assert.equal(brave.path('E'), 'Other bookmarks');
});
test('changes in the app reach Brave', async () => {
  let { doc, brave, state } = await start();
  doc = saveItem(doc, 'bookmarks', { id: 'a', title: 'New', url: 'https://new.x' });
  doc = patchBookmarks(doc, ['d'], { category: 'p' });
  doc = removeBookmarks(doc, ['b']);
  doc = saveItem(doc, 'categories', { id: 'c', name: 'Vehicles' });
  doc = saveItem(doc, 'categories', { id: 'p', parent: 'g' });
  doc = saveItem(doc, 'bookmarks', bm('z', 'g'));
  await sync(doc, brave, state);
  assert.equal(brave.find('New').url, 'https://new.x');
  assert.equal(brave.path('New'), 'Bookmarks bar/Vehicles');
  assert.equal(brave.path('D'), 'Bookmarks bar/Games/Parts');
  assert.equal(brave.path('Z'), 'Bookmarks bar/Games');
  assert.equal(brave.find('B'), undefined);
});
test('changes in Brave reach the app and keep tags', async () => {
  let { doc, brave, state } = await start();
  const folder = await brave.create({ parentId: brave.find('Games').id, title: 'Retro' });
  await brave.create({ parentId: folder.id, title: 'Added', url: 'https://added.x' });
  await brave.update(brave.find('A').id, { title: 'Renamed' });
  await brave.move(brave.find('B').id, { parentId: folder.id });
  await brave.remove(brave.find('D').id);
  ({ doc } = await sync(doc, brave, state));
  assert.deepEqual(categoryPath(doc, named(doc, 'Added').categories[0]), ['Games', 'Retro']);
  assert.deepEqual([get(doc, 'a').title, get(doc, 'a').tags], ['Renamed', ['t']]);
  assert.deepEqual(categoryPath(doc, get(doc, 'b').categories[0]), ['Games', 'Retro']);
  assert.equal(get(doc, 'd'), undefined);
});
test('moving between the bookmarks bar and Other bookmarks is not a change', async () => {
  const { doc, brave, state } = await start();
  await brave.move(brave.find('E').id, { parentId: '1' });
  const { p } = await sync(doc, brave, state);
  assert.equal(p.app.length + p.brave.length, 0);
});
test('deleting a category with its contents removes the folder in Brave, and the reverse', async () => {
  let { doc, brave, state } = await start();
  ({ doc, state } = await sync(removeCategoryWithContents(doc, 'c'), brave, state));
  assert.deepEqual([brave.find('Cars'), brave.find('A'), brave.find('B')], [undefined, undefined, undefined]);
  await brave.remove(brave.find('D').id); await brave.remove(brave.find('Games').id);
  ({ doc } = await sync(doc, brave, state));
  assert.deepEqual([doc.categories, doc.bookmarks.map((b) => b.id)], [[], ['e']]);
});
test('deleting a category but keeping its contents moves them up in Brave', async () => {
  const { doc, brave, state } = await start();
  await sync(removeCategory(doc, 'c'), brave, state);
  assert.deepEqual([brave.find('Cars'), brave.path('A'), brave.path('B')], [undefined, 'Other bookmarks', 'Bookmarks bar/Parts']);
});
test('an edit beats a removal, from either side', async () => {
  let { doc, brave, state } = await start();
  await brave.update(brave.find('B').id, { title: 'B2' });
  await brave.remove(brave.find('A').id);
  doc = saveItem(removeCategoryWithContents(doc, 'p'), 'bookmarks', { id: 'a', title: 'A2' });
  ({ doc } = await sync(doc, brave, state));
  assert.equal(brave.path('A2'), 'Bookmarks bar/Cars');
  assert.deepEqual(categoryPath(doc, named(doc, 'B2').categories[0]), ['Cars', 'Parts']);
});
test('both sides changed the same thing: the app wins', async () => {
  let { doc, brave, state } = await start();
  await brave.update(brave.find('A').id, { title: 'brave' });
  await brave.move(brave.find('D').id, { parentId: brave.find('Cars').id });
  doc = patchBookmarks(saveItem(doc, 'bookmarks', { id: 'a', title: 'app' }), ['d'], { category: 'p' });
  ({ doc } = await sync(doc, brave, state));
  assert.deepEqual([get(doc, 'a').title, brave.path('D')], ['app', 'Bookmarks bar/Cars/Parts']);
});
test('swapping a category with its parent works', async () => {
  const { doc, brave, state } = await start();
  const { problems } = await sync(saveItem(saveItem(doc, 'categories', { id: 'c', parent: 'p' }), 'categories', { id: 'p', parent: null }), brave, state);
  assert.deepEqual([problems, brave.path('A')], [[], 'Bookmarks bar/Parts/Cars']);
});
test('an address Brave refuses is reported once and stays in the app', async () => {
  let { doc, brave, state } = await start();
  let problems;
  ({ doc, state, problems } = await sync(saveItem(doc, 'bookmarks', bm('q', null, { url: 'not an address' })), brave, state));
  assert.match(problems.join(), /^Q: Invalid URL/);
  ({ doc, problems } = await sync(doc, brave, state));
  assert.deepEqual([problems, !!get(doc, 'q')], [[], true]);
});
test('a sync cut short can be repeated without duplicates', async () => {
  const { doc } = await start();
  const brave = new Brave();
  const create = brave.create; let left = 4;
  brave.create = function (x) { if (!left--) throw new Error('stopped'); return create.call(this, x); };
  await assert.rejects(async () => { const p = plan(doc, [brave.tree()], emptyState()); const r = await applyToBrave(brave, p, doc); if (r.problems.length) throw new Error('cut short'); });
  brave.create = create;
  await sync(doc, brave, emptyState());
  assert.equal([...brave.nodes.values()].filter((n) => n.url).length, 4);
  assert.equal([...brave.nodes.values()].filter((n) => n.title === 'Cars').length, 1);
});

const imported = () => normalize({ categories: [cat('c', 'Cars'), cat('g', 'Games')], bookmarks: [bm('a', 'c'), bm('b', 'c'), bm('d', 'g'), bm('e', 'g'), bm('f', 'g')] });
test('first sync: removals since the import are carried over and old folders give way to categories', async () => {
  const brave = new Brave([['A', 'https://a.x'], ['Old', [['B', 'https://b.x'], ['Deep', [['D', 'https://d.x'], ['Fresh', 'https://fresh.x']]]]]], [['Cars', [['F', 'https://f.x']]]]);
  // Since the import: E was removed in Brave and FRESH added there; F was removed in the app, B renamed and N added.
  let doc = saveItem(saveItem(removeBookmarks(imported(), ['f']), 'bookmarks', { id: 'b', title: 'Bee' }), 'bookmarks', bm('n', 'g'));
  const state = stateFromImport(imported(), [brave.tree()]);
  const p = plan(doc, [brave.tree()], state);
  assert.deepEqual(describe(p, doc).filter((g) => /Bookmarks removed/.test(g.title)).map((g) => [g.side, g.lines]), [['Brave', ['F (Other bookmarks › Cars)']], ['The app', ['E (Games)']]]);
  ({ doc } = await sync(doc, brave, state));
  assert.deepEqual([brave.find('Old'), brave.find('Deep'), brave.find('F'), get(doc, 'e')], [undefined, undefined, undefined, undefined]);
  assert.equal(brave.path('A'), 'Other bookmarks/Cars'); // the folder of that name is reused
  assert.equal(brave.path('Bee'), 'Other bookmarks/Cars');
  assert.equal(brave.path('N'), 'Bookmarks bar/Games');
  assert.deepEqual(named(doc, 'Fresh').categories, []);
  assert.equal(brave.path('Fresh'), 'Other bookmarks');
});
test('first sync in a different browser combines both and removes nothing', async () => {
  const brave = new Brave([['Mine', [['X', 'https://x.x']]], ['A', 'https://a.x']]);
  const state = stateFromImport(imported(), [brave.tree()]);
  const { doc, p } = await sync(imported(), brave, state);
  assert.equal([...p.app, ...p.brave].filter((x) => x.op === 'remove').length, 0);
  assert.deepEqual(categoryPath(doc, named(doc, 'X').categories[0]), ['Mine']);
  assert.equal(doc.bookmarks.length, 6);
});
test('emptying one side needs approval; small clean-ups do not', async () => {
  const doc = normalize({ bookmarks: Array.from({ length: 60 }, (_, i) => bm(`n${i}`)) });
  const brave = new Brave();
  const { state } = await sync(doc, brave, emptyState());
  assert.equal(removesALot(plan(removeBookmarks(doc, doc.bookmarks.slice(0, 15).map((b) => b.id)), [brave.tree()], state)), false);
  assert.equal(removesALot(plan(doc, [new Brave().tree()], state)), true);
  assert.equal(removesALot(plan({ ...doc, bookmarks: [] }, [brave.tree()], state)), true);
});

const places = (brave, title) => [...brave.nodes.values()].filter((n) => n.title === title).map((n) => brave.nodes.get(n.parentId).title).sort();
test('a bookmark in several categories has a copy in each folder, and they stay alike', async () => {
  let { doc, brave, state } = await start();
  ({ doc, state } = await sync(patchBookmarks(doc, ['a'], { alsoIn: 'g' }), brave, state));
  assert.deepEqual(places(brave, 'A'), ['Cars', 'Games']);
  // Renaming one copy in Brave renames the other.
  await brave.update([...brave.nodes.values()].find((n) => n.title === 'A').id, { title: 'A2' });
  ({ doc, state } = await sync(doc, brave, state));
  assert.deepEqual([get(doc, 'a').title, places(brave, 'A2')], ['A2', ['Cars', 'Games']]);
  // Renaming in the app reaches both.
  ({ doc, state } = await sync(saveItem(doc, 'bookmarks', { id: 'a', title: 'A3' }), brave, state));
  assert.deepEqual(places(brave, 'A3'), ['Cars', 'Games']);
  // Moving one copy in Brave moves only that one.
  const inGames = brave.kids(brave.find('Games').id).find((n) => n.title === 'A3');
  await brave.move(inGames.id, { parentId: brave.find('Parts').id });
  ({ doc, state } = await sync(doc, brave, state));
  assert.deepEqual(get(doc, 'a').categories.sort(), ['c', 'p']);
  // Removing one copy in Brave takes it out of that category only; removing the last deletes it.
  await brave.remove(inGames.id);
  ({ doc, state } = await sync(doc, brave, state));
  assert.deepEqual(get(doc, 'a').categories, ['c']);
  await brave.remove(brave.find('A3').id);
  ({ doc } = await sync(doc, brave, state));
  assert.equal(get(doc, 'a'), undefined);
});
test('taking a bookmark out of one category, or deleting it, in the app', async () => {
  let { doc, brave, state } = await start();
  ({ doc, state } = await sync(patchBookmarks(doc, ['a'], { alsoIn: 'g' }), brave, state));
  ({ doc, state } = await sync(patchBookmarks(doc, ['a'], { category: 'p', from: new Set(['c']) }), brave, state));
  assert.deepEqual(places(brave, 'A'), ['Games', 'Parts']);
  ({ doc, state } = await sync(removeCategoryWithContents(doc, 'g'), brave, state));
  assert.deepEqual([places(brave, 'A'), brave.find('D')], [['Parts'], undefined]);
  ({ doc, state } = await sync(patchBookmarks(doc, ['a'], { alsoIn: 'c' }), brave, state));
  await sync(removeBookmarks(doc, ['a']), brave, state);
  assert.deepEqual(places(brave, 'A'), []);
});
test('copying a bookmark to another folder in Brave adds a category, not a second bookmark', async () => {
  let { doc, brave, state } = await start();
  await brave.create({ parentId: brave.find('Games').id, title: 'A', url: 'https://a.x/' });
  ({ doc, state } = await sync(doc, brave, state));
  assert.deepEqual([get(doc, 'a').categories.sort(), doc.bookmarks.length], [['c', 'g'], 4]);
  // Dragging one copy into the folder of the other leaves one.
  const copy = brave.kids(brave.find('Games').id).find((n) => n.title === 'A');
  await brave.move(copy.id, { parentId: brave.find('Cars').id });
  ({ doc } = await sync(doc, brave, state));
  assert.deepEqual([get(doc, 'a').categories, places(brave, 'A')], [['c'], ['Cars']]);
});
test('combining with a browser that already has the copies adds nothing', async () => {
  const { doc, brave, state } = await start();
  const r = await sync(patchBookmarks(doc, ['a', 'b'], { alsoIn: 'g' }), brave, state);
  const p = plan(r.doc, [brave.tree()], emptyState());
  assert.deepEqual([p.app, p.brave], [[], []]);
});
test('the app follows the order in Brave', async () => {
  let { doc, brave, state } = await start();
  const nodes = [...brave.nodes]; // put the last bookmark and folder first
  brave.nodes = new Map([...nodes.slice(0, 4), ...nodes.slice(4).reverse()]);
  const sorted = inBraveOrder(doc, [brave.tree()], state);
  assert.deepEqual(sorted.bookmarks.map((b) => b.id), ['d', 'b', 'a', 'e']);
  assert.deepEqual(sorted.categories.map((c) => c.id), ['g', 'c', 'p']);
  assert.equal(inBraveOrder(sorted, [brave.tree()], state), sorted);
});
test('random edits on both sides always end up the same on both', async () => {
  let seed = 1;
  const random = (n) => { seed = (seed * 16807) % 2147483647; return seed % n; };
  const pick = (list) => list[random(list.length)];
  for (let run = 0; run < 150; run++) {
    let { doc, brave, state } = await start();
    let n = 0;
    for (let round = 0; round < 6; round++) {
      for (let i = random(5); i > 0; i--) {
        const b = pick(doc.bookmarks), c = pick(doc.categories), d = pick(doc.categories);
        const name = `${run}-${round}-${n++}`;
        doc = normalize([
          () => saveItem(doc, 'bookmarks', bm(`app${name}`, c?.id)),
          () => (b ? saveItem(doc, 'bookmarks', { id: b.id, title: `T${name}` }) : doc),
          () => (b ? removeBookmarks(doc, [b.id]) : doc),
          () => (b && c ? patchBookmarks(doc, [b.id], { alsoIn: c.id }) : doc),
          () => (b ? patchBookmarks(doc, [b.id], { category: c?.id ?? null, from: d && random(2) ? new Set([d.id]) : undefined }) : doc),
          () => saveItem(doc, 'categories', cat(`cat${name}`, `C${name}`, d?.id ?? null)),
          () => (c && d && c !== d ? saveItem(doc, 'categories', { id: c.id, parent: d.id }) : doc),
          () => (c ? removeCategory(doc, c.id) : doc),
          () => (c ? removeCategoryWithContents(doc, c.id) : doc),
        ][random(9)]());
      }
      for (let i = random(5); i > 0; i--) {
        const nodes = [...brave.nodes.values()].filter((x) => x.parentId && x.parentId !== '0');
        const folders = ['1', '2', ...nodes.filter((x) => !x.url).map((x) => x.id)];
        const x = pick(nodes), y = pick(nodes.filter((z) => z.url)), name = `${run}-${round}-${n++}`;
        await [
          () => brave.create({ parentId: pick(folders), title: `B${name}`, url: `https://b${name}.x/` }),
          () => brave.create({ parentId: pick(folders), title: `F${name}` }),
          () => y && brave.create({ parentId: pick(folders), title: y.title, url: y.url }),
          () => x && brave.update(x.id, { title: `R${name}` }),
          () => x && brave.move(x.id, { parentId: pick(folders) }),
          () => x && brave.remove(x.id),
        ][random(6)]()?.catch(() => {}); // Brave refuses some of these, as it should
      }
      ({ doc, state } = await sync(doc, brave, state));
      const here = doc.bookmarks.flatMap((b) => (b.categories.length ? b.categories : [null]).map((c) => [b.title, b.url, ...(c ? categoryPath(doc, c) : [])].join('|'))).sort();
      const there = [...brave.nodes.values()].filter((x) => x.url).map((x) => { const path = []; for (let p = brave.nodes.get(x.parentId); p.parentId !== '0'; p = brave.nodes.get(p.parentId)) path.unshift(p.title); return [x.title, x.url, ...path].join('|'); }).sort();
      assert.deepEqual(there, here, `run ${run}, round ${round}`);
      assert.equal([...brave.nodes.values()].filter((x) => !x.url).length - 4, doc.categories.length);
    }
  }
});
