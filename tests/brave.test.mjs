import test from 'node:test';
import assert from 'node:assert/strict';
import { applyToApp, applyToBrave, describe, emptyState, plan, removesALot, stateFromImport } from '../extension/brave.js';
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
const bm = (id, category = null, more = {}) => ({ id, title: id.toUpperCase(), url: `https://${id}.x/`, category, tags: ['t'], added: '', ...more });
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
  assert.deepEqual(categoryPath(doc, named(doc, 'Added').category), ['Games', 'Retro']);
  assert.deepEqual([get(doc, 'a').title, get(doc, 'a').tags], ['Renamed', ['t']]);
  assert.deepEqual(categoryPath(doc, get(doc, 'b').category), ['Games', 'Retro']);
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
  assert.deepEqual(categoryPath(doc, named(doc, 'B2').category), ['Cars', 'Parts']);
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
  assert.equal(named(doc, 'Fresh').category, null);
  assert.equal(brave.path('Fresh'), 'Other bookmarks');
});
test('first sync in a different browser combines both and removes nothing', async () => {
  const brave = new Brave([['Mine', [['X', 'https://x.x']]], ['A', 'https://a.x']]);
  const state = stateFromImport(imported(), [brave.tree()]);
  const { doc, p } = await sync(imported(), brave, state);
  assert.equal([...p.app, ...p.brave].filter((x) => x.op === 'remove').length, 0);
  assert.deepEqual(categoryPath(doc, named(doc, 'X').category), ['Mine']);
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
