// Works out what has to change on each side to bring Brave and bookmarks.json in step, and applies it.
// Categories in the app are folders in Brave. Nothing here touches the browser except through the `api` handed to applyToBrave.
import { COLORS, byId, categoryPath, newId, normalize, saveItem, removeBookmarks, removeCategory } from '../src/model.js';

const ROOTS = { 'bookmarks-bar': '1', other: '2', mobile: '3' }; // Brave's fixed folders. For the app all three mean "no category".

const urlOf = (url) => { try { return new URL(url).href; } catch { return url; } };
const fields = ({ title, url, parent }) => ({ title, url, parent });

// Both sides in the same shape: id -> { kind, title, url, parent }

function readApp(doc) {
  const items = new Map();
  for (const c of doc.categories) items.set(c.id, { kind: 'folder', title: c.name, parent: c.parent });
  for (const b of doc.bookmarks) items.set(b.id, { kind: 'bookmark', title: b.title, url: b.url, parent: b.category });
  return items;
}

const braveItem = (n) => ({ kind: n.url === undefined ? 'folder' : 'bookmark', title: n.title || n.url || 'Untitled', url: n.url, parent: n.parentId, added: n.dateAdded });

function readBrave(tree) {
  const items = new Map(); // parents always come before what is in them
  const roots = new Map(); // id -> type
  const walk = (node) => {
    if (node.unmodifiable) return;
    items.set(node.id, braveItem(node));
    node.children?.forEach(walk);
  };
  for (const root of tree[0].children) {
    const type = root.folderType ?? Object.keys(ROOTS).find((t) => ROOTS[t] === root.id);
    if (!ROOTS[type] || root.unmodifiable) continue;
    roots.set(root.id, type);
    root.children?.forEach(walk);
  }
  return { items, roots };
}

export const emptyState = () => ({ pairs: {}, skip: {} });

/**
 * What the last sync would have remembered, worked out from the original import, so that removals since then
 * can be told from additions. Brave's own folders then give way to the categories.
 * Empty if this browser is clearly not the one that was imported: the two sides are then combined and nothing is removed.
 */
export function stateFromImport(doc, tree) {
  const { items: B } = readBrave(tree);
  const byUrl = new Map();
  for (const [bid, b] of B) if (b.kind === 'bookmark') byUrl.set(urlOf(b.url), [...(byUrl.get(urlOf(b.url)) ?? []), bid]);
  const still = (doc?.bookmarks ?? []).filter((b) => byUrl.has(urlOf(b.url))).length;
  if (still < Math.max(1, (doc?.bookmarks.length ?? 0) / 2)) return emptyState();

  const pairs = {};
  for (const a of doc.bookmarks) {
    const bid = byUrl.get(urlOf(a.url))?.shift();
    const app = { title: a.title, url: a.url, parent: a.category };
    pairs[a.id] = bid
      ? { kind: 'bookmark', id: bid, app: { ...app, parent: undefined }, brave: { title: a.title, url: B.get(bid).url, parent: B.get(bid).parent } } // no known place in the app: its category wins
      : { kind: 'bookmark', id: `gone-${a.id}`, app, brave: {} }; // removed in Brave
  }
  return { ...emptyState(), pairs, replaceFolders: true };
}

/** Lists of changes for the app and for Brave. `state` is what the last sync returned. */
export function plan(doc, tree, state) {
  const A = readApp(doc);
  const { items: B, roots } = readBrave(tree);
  const app = [], brave = [];
  const links = new Map(), back = new Map(), old = new Map();
  const link = (id, bid) => { links.set(id, bid); back.set(bid, id); };
  for (const [id, p] of Object.entries(state.pairs)) if (A.has(id) || B.has(p.id)) { link(id, p.id); old.set(id, p); }
  const samePlace = (a, b) => (a === null ? roots.has(b) : links.get(a) === b);

  // Pair up what is on both sides already: folders by name and place, bookmarks by address, in the same folder if possible.
  const freeApp = new Map([...A].filter(([id]) => !links.has(id)));
  const urls = new Map();
  for (const [id, a] of freeApp) if (a.kind === 'bookmark') urls.set(urlOf(a.url), [...(urls.get(urlOf(a.url)) ?? []), id]);
  for (const [bid, b] of B) {
    if (b.kind !== 'folder' || back.has(bid)) continue;
    const id = [...freeApp].find(([, a]) => a.kind === 'folder' && a.title === b.title && samePlace(a.parent, b.parent))?.[0];
    if (id) { freeApp.delete(id); link(id, bid); }
  }
  for (const exact of [true, false]) {
    for (const [bid, b] of B) {
      if (b.kind !== 'bookmark' || back.has(bid)) continue;
      const id = urls.get(urlOf(b.url))?.find((x) => freeApp.has(x) && (!exact || samePlace(freeApp.get(x).parent, b.parent)));
      if (id) { freeApp.delete(id); link(id, bid); }
    }
  }

  // Make sure a folder exists on the side that is about to need it.
  const madeInApp = new Set(), madeInBrave = new Set();
  const needInApp = (bid) => {
    if (roots.has(bid)) return null;
    const known = back.get(bid), b = B.get(bid);
    if (known && (A.has(known) || madeInApp.has(known))) return known;
    if (!known && state.replaceFolders) return needInApp(b.parent);
    const id = known ?? newId();
    madeInApp.add(id); link(id, bid);
    app.push({ op: 'add', kind: 'folder', id, title: b.title, parent: needInApp(b.parent) });
    return id;
  };
  const needInBrave = (id) => {
    if (id === null || B.has(links.get(id)) || madeInBrave.has(id)) return;
    madeInBrave.add(id); links.delete(id);
    const a = A.get(id);
    needInBrave(a.parent);
    brave.push({ op: 'add', kind: 'folder', app: id, title: a.title, parent: a.parent });
  };
  const bringToApp = (id, bid) => {
    const b = B.get(bid), parent = needInApp(b.parent);
    app.push({ op: 'add', kind: 'bookmark', id, title: b.title, url: b.url, parent, added: b.added });
    link(id, bid);
    if (!samePlace(parent, b.parent)) { needInBrave(parent); brave.push({ op: 'move', kind: 'bookmark', id: bid, parent }); }
  };
  const bringToBrave = (id) => {
    const a = A.get(id);
    needInBrave(a.parent); links.delete(id);
    brave.push({ op: 'add', kind: 'bookmark', app: id, title: a.title, url: a.url, parent: a.parent });
  };

  /** On both sides: copy what changed. The app wins if both did. */
  const compare = (id, bid) => {
    const a = A.get(id), b = B.get(bid), was = old.get(id);
    const here = {}, there = {};
    for (const key of a.kind === 'folder' ? ['title'] : ['title', 'url']) {
      const same = key === 'url' ? urlOf(a.url) === urlOf(b.url) : a[key] === b[key];
      if (same) continue;
      if (!was || a[key] !== was.app[key]) there[key] = a[key];
      else if (b[key] !== was.brave[key]) here[key] = b[key];
    }
    if (Object.keys(there).length) brave.push({ op: 'set', kind: a.kind, id: bid, ...there });
    if (!samePlace(a.parent, b.parent)) {
      if (!was || a.parent !== was.app.parent) { needInBrave(a.parent); brave.push({ op: 'move', kind: a.kind, id: bid, parent: a.parent }); }
      else if (b.parent !== was.brave.parent) here.parent = needInApp(b.parent);
    }
    if (Object.keys(here).length) app.push({ op: 'set', kind: a.kind, id, ...here });
  };
  const edited = (now, was) => now.title !== was.title || now.url !== was.url || now.parent !== was.parent;

  for (const [id, bid] of [...links]) {
    const a = A.get(id), b = B.get(bid), was = old.get(id);
    if (a && b) compare(id, bid);
    else if ((a ?? b).kind === 'folder') continue; // decided last
    else if (b) { if (edited(b, was.brave)) bringToApp(id, bid); else brave.push({ op: 'remove', kind: 'bookmark', id: bid }); }
    else if (edited(a, was.app)) bringToBrave(id);
    else app.push({ op: 'remove', kind: 'bookmark', id });
  }

  // New on one side.
  for (const [bid, b] of B) {
    if (back.has(bid)) continue;
    if (b.kind === 'folder') needInApp(bid); else bringToApp(newId(), bid);
  }
  const skip = {};
  for (const [id, a] of A) {
    if (links.has(id) || old.has(id) || madeInBrave.has(id)) continue;
    if (a.kind === 'folder') needInBrave(id);
    else if (state.skip[id] === a.url) skip[id] = a.url; // Brave refused this address before
    else bringToBrave(id);
  }

  // Folders missing on one side go, unless something above still needed them. Innermost first.
  for (const [bid, b] of [...B].reverse()) {
    const id = back.get(bid);
    if (b.kind === 'folder' && (id ? !A.has(id) && !madeInApp.has(id) : state.replaceFolders)) brave.push({ op: 'remove', kind: 'folder', id: bid });
  }
  for (const [id, a] of A) if (a.kind === 'folder' && links.has(id) && !B.has(links.get(id))) app.push({ op: 'remove', kind: 'folder', id });

  return { app, brave, links, skip, A, B, roots };
}

const count = (ops, op, kind) => ops.filter((x) => x.op === op && x.kind === kind).length;
const size = (items) => [...items.values()].filter((x) => x.kind === 'bookmark').length;

/** More than 20 bookmarks and over 30% of one side: ask first. */
export function removesALot({ app, brave, A, B }) {
  return [[app, A], [brave, B]].some(([ops, items]) => { const n = count(ops, 'remove', 'bookmark'); return n > 20 && n > size(items) * 0.3; });
}

/** The plan in words: [{ side, title, lines }], removals first. */
export function describe(p, doc) {
  const fresh = new Map(p.app.filter((x) => x.op === 'add' && x.kind === 'folder').map((x) => [x.id, x]));
  const appPath = (id) => (id === null ? 'No category' : fresh.has(id) ? [fresh.get(id).parent && appPath(fresh.get(id).parent), fresh.get(id).title].filter(Boolean).join(' › ') : categoryPath(doc, id).join(' › '));
  const rootNames = { 'bookmarks-bar': 'Bookmarks bar', other: 'Other bookmarks', mobile: 'Mobile bookmarks' };
  const bravePath = (id) => (p.roots.has(id) ? rootNames[p.roots.get(id)] : p.B.has(id) ? `${bravePath(p.B.get(id).parent)} › ${p.B.get(id).title}` : '');
  const groups = [];
  for (const [side, ops, items, path] of [['Brave', p.brave, p.B, bravePath], ['The app', p.app, p.A, appPath]]) {
    const now = (x) => items.get(x.id) ?? x;
    const to = (x) => (side === 'Brave' && x.parent === null ? (x.kind === 'folder' ? 'Bookmarks bar' : 'Other bookmarks') : appPath(x.parent));
    const group = (op, kind, title, line, test = () => true) => {
      const lines = ops.filter((x) => x.op === op && x.kind === kind && test(x)).map(line).sort((a, b) => a.localeCompare(b));
      if (lines.length) groups.push({ side, title, lines });
    };
    const noun = side === 'Brave' ? 'folders' : 'categories';
    const where = (x) => `${now(x).title} (${path(now(x).parent)})`;
    group('remove', 'bookmark', 'Bookmarks removed', where);
    group('remove', 'folder', `${noun[0].toUpperCase()}${noun.slice(1)} removed, once empty`, where);
    group('add', 'folder', `New ${noun}`, (x) => `${x.title} (${to(x)})`);
    group('add', 'bookmark', 'Bookmarks added', (x) => `${x.title} (${to(x)})`);
    for (const kind of ['bookmark', 'folder']) {
      const word = kind === 'folder' ? noun : 'bookmarks';
      const moved = (x) => `${now(x).title}: ${path(now(x).parent)} → ${to(x)}`;
      group('move', kind, `Moved ${word}`, moved);
      group('set', kind, `Moved ${word}`, moved, (x) => x.parent !== undefined);
      group('set', kind, `Changed ${word}`, (x) => [x.title !== undefined && `${now(x).title} → ${x.title}`, x.url !== undefined && `${now(x).title}: ${now(x).url} → ${x.url}`].filter(Boolean).join('; '), (x) => x.title !== undefined || x.url !== undefined);
    }
  }
  return groups;
}

export function applyToApp(doc, ops) {
  if (!ops.length) return doc;
  for (const x of ops) {
    if (x.op === 'remove') continue;
    const folder = x.kind === 'folder';
    const item = { id: x.id };
    if (x.title !== undefined) { item[folder ? 'name' : 'title'] = x.title; if (!folder && x.op === 'set') item.titlePending = undefined; }
    if (x.url !== undefined) item.url = x.url;
    if (x.parent !== undefined) item[folder ? 'parent' : 'category'] = x.parent;
    if (x.op === 'add' && folder) {
      const used = new Set(doc.categories.map((c) => c.color));
      item.color = byId(doc.categories, x.parent)?.color ?? COLORS.find((c) => !used.has(c)) ?? 'grey';
    } else if (x.op === 'add') Object.assign(item, { tags: [], added: new Date(x.added ?? Date.now()).toISOString().replace(/\.\d+Z/, 'Z') });
    doc = saveItem(doc, folder ? 'categories' : 'bookmarks', item);
  }
  const gone = ops.filter((x) => x.op === 'remove');
  doc = removeBookmarks(doc, gone.filter((x) => x.kind === 'bookmark').map((x) => x.id));
  for (const x of gone) if (x.kind === 'folder') doc = removeCategory(doc, x.id);
  return normalize(doc); // also undoes a loop, if both sides nested categories in each other
}

/** Makes the changes in Brave and returns { state, problems }. `doc` is the app's document after applyToApp. */
export async function applyToBrave(api, p, doc) {
  const { B, links, roots, skip } = p;
  const problems = [];
  const now = new Map(B);
  const root = (type) => [...roots].find(([, t]) => t === type)?.[0] ?? ROOTS[type];
  const target = ({ kind, parent }) => {
    const id = parent === null ? root(kind === 'folder' ? 'bookmarks-bar' : 'other') : links.get(parent);
    if (!id) throw new Error('its folder could not be created');
    return id;
  };
  const run = async (ops, fn) => {
    const failed = [];
    for (const x of ops) try { await fn(x); } catch (e) { failed.push([x, e]); }
    return failed;
  };
  const of = (op) => p.brave.filter((x) => x.op === op);
  const report = (failed) => { for (const [x, e] of failed) problems.push(`${x.title ?? now.get(x.id)?.title ?? 'Bookmark'}: ${e.message}`); };

  const refused = await run(of('add'), async (x) => {
    const node = await api.create({ parentId: target(x), title: x.title, ...(x.url && { url: x.url }) });
    links.set(x.app, node.id); now.set(node.id, braveItem(node));
  });
  for (const [x] of refused) if (x.kind === 'bookmark') skip[x.app] = x.url;
  report(refused);
  report(await run(of('set'), async ({ id, title, url }) => {
    now.set(id, braveItem(await api.update(id, { ...(title !== undefined && { title }), ...(url !== undefined && { url }) })));
  }));
  const move = async (x) => { now.set(x.id, braveItem(await api.move(x.id, { parentId: target(x) }))); };
  const stuck = await run(of('move'), move); // a folder may have to wait for another to move out of it
  report(await run(stuck.map(([x]) => x), move));
  report(await run(of('remove'), async ({ id, kind }) => {
    const [node] = await api.get(id).catch(() => []);
    if (node && kind === 'bookmark' && ['title', 'url', 'parent'].some((k) => braveItem(node)[k] !== B.get(id)[k])) return; // edited this very second: look again next time
    if (node) await api.remove(id); // refuses a folder that is not empty
    now.delete(id);
  }));

  // Remember both sides as they are now.
  const A = readApp(doc);
  const pairs = {};
  for (const [id, bid] of links) {
    const a = A.get(id), b = now.get(bid);
    if (b) pairs[id] = { kind: b.kind, id: bid, app: a ? fields(a) : {}, brave: fields(b) };
  }
  return { state: { pairs, skip }, problems };
}
