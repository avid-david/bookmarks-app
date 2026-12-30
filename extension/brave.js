// Works out what has to change on each side to bring Brave and bookmarks.json in step, and applies it.
// Categories in the app are folders in Brave. A bookmark in several categories has a copy in each of those folders;
// here such a bookmark is one record with several copies. Nothing touches the browser except through the `api` handed to applyToBrave.
import { COLORS, byId, categoryPath, newId, normalize, saveItem, removeBookmarks, removeCategory } from '../src/model.js';

const ROOTS = { 'bookmarks-bar': '1', other: '2', mobile: '3' }; // Brave's fixed folders. For the app all three mean "no category".

const urlOf = (url) => { try { return new URL(url).href; } catch { return url; } };
const fields = ({ title, url, parent }) => ({ title, url, parent });
const multi = (map, key, value) => map.set(key, [...(map.get(key) ?? []), value]);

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

/**
 * folders: category id -> { id, app, brave }. bookmarks: bookmark id -> [{ id, app, brave }], one per copy in Brave.
 * `app` and `brave` are what each side looked like after the last sync; `id` is Brave's.
 */
export const emptyState = () => ({ folders: {}, bookmarks: {}, skip: {} });

/**
 * What the last sync would have remembered, worked out from the original import, so that removals since then
 * can be told from additions. Brave's own folders then give way to the categories.
 * Empty if this browser is clearly not the one that was imported: the two sides are then combined and nothing is removed.
 */
export function stateFromImport(doc, tree) {
  const { items: B } = readBrave(tree);
  const byUrl = new Map();
  for (const [bid, b] of B) if (b.kind === 'bookmark') multi(byUrl, urlOf(b.url), bid);
  const still = (doc?.bookmarks ?? []).filter((b) => byUrl.has(urlOf(b.url))).length;
  if (still < Math.max(1, (doc?.bookmarks.length ?? 0) / 2)) return emptyState();

  const bookmarks = {};
  for (const a of doc.bookmarks) {
    const bid = byUrl.get(urlOf(a.url))?.shift();
    const app = { title: a.title, url: a.url, parent: a.categories[0] ?? null };
    bookmarks[a.id] = [bid
      ? { id: bid, app: { ...app, parent: undefined }, brave: { title: a.title, url: B.get(bid).url, parent: B.get(bid).parent } } // its place then is unknown, so its category now wins
      : { id: `gone-${a.id}`, app, brave: {} }]; // removed in Brave
  }
  return { ...emptyState(), bookmarks, replaceFolders: true };
}

/** Lists of changes for the app and for Brave. `state` is what the last sync returned. */
export function plan(doc, tree, state) {
  const { items: B, roots } = readBrave(tree);
  const C = new Map(doc.categories.map((c) => [c.id, { title: c.name, parent: c.parent }]));
  const app = [], brave = [];

  // ---- folders: pair up, then compare ----
  const links = new Map(), back = new Map();
  const link = (id, bid) => { links.set(id, bid); back.set(bid, id); };
  for (const [id, was] of Object.entries(state.folders)) if (C.has(id) || B.has(was.id)) link(id, was.id);
  const samePlace = (id, bid) => (id === null ? roots.has(bid) : links.get(id) === bid);
  for (const [bid, b] of B) {
    if (b.kind !== 'folder' || back.has(bid)) continue;
    const id = [...C].find(([x, c]) => !links.has(x) && c.title === b.title && samePlace(c.parent, b.parent))?.[0];
    if (id) link(id, bid);
  }

  // Make sure a folder exists on the side that is about to need it.
  const madeInApp = new Set(), madeInBrave = new Set();
  const needInApp = (bid) => {
    if (roots.has(bid)) return null;
    const known = back.get(bid), b = B.get(bid);
    if (known && (C.has(known) || madeInApp.has(known))) return known;
    if (!known && state.replaceFolders) return needInApp(b.parent);
    const id = known ?? newId();
    madeInApp.add(id); link(id, bid);
    app.push({ op: 'add', kind: 'folder', id, title: b.title, parent: needInApp(b.parent) });
    return id;
  };
  const needInBrave = (id) => {
    if (id === null || B.has(links.get(id)) || madeInBrave.has(id)) return;
    madeInBrave.add(id); links.delete(id);
    const c = C.get(id);
    needInBrave(c.parent);
    brave.push({ op: 'add', kind: 'folder', app: id, title: c.title, parent: c.parent });
  };
  for (const [id, bid] of [...links]) {
    const c = C.get(id), b = B.get(bid), was = state.folders[id];
    if (!c || !b) continue; // decided last
    if (c.title !== b.title) {
      if (!was || c.title !== was.app.title) brave.push({ op: 'set', kind: 'folder', id: bid, title: c.title });
      else if (b.title !== was.brave.title) app.push({ op: 'set', kind: 'folder', id, title: b.title });
    }
    if (!samePlace(c.parent, b.parent)) {
      if (!was || c.parent !== was.app.parent) { needInBrave(c.parent); brave.push({ op: 'move', kind: 'folder', id: bid, parent: c.parent }); }
      else if (b.parent !== was.brave.parent) app.push({ op: 'set', kind: 'folder', id, parent: needInApp(b.parent) });
    }
  }

  // ---- bookmarks: one record each, with a copy per category ----
  // copy: { to: category or null, bid: Brave's id if there is one, was: how it looked after the last sync }
  const records = [], used = new Set(), leaving = [];
  const skip = {};
  for (const a of doc.bookmarks) {
    const slots = (state.bookmarks[a.id] ?? []).map((was) => ({ ...was, was, bid: B.has(was.id) ? was.id : undefined }));
    for (const s of slots) if (s.bid) used.add(s.bid);
    const renamed = slots.some((s) => a.title !== s.app.title || a.url !== s.app.url);
    const copies = [], open = [];
    for (const to of a.categories.length ? a.categories : [null]) {
      const i = slots.findIndex((s) => s.app.parent === to);
      if (i < 0) { open.push(to); continue; }
      const [s] = slots.splice(i, 1);
      if (s.bid) copies.push({ to: B.get(s.bid).parent !== s.brave.parent && !samePlace(to, B.get(s.bid).parent) ? needInApp(B.get(s.bid).parent) : to, bid: s.bid, was: s.was });
      else if (renamed) copies.push({ to }); // removed in Brave but edited here: the edit wins
    }
    for (const to of open) {
      const i = slots.findIndex((s) => s.bid); // moved here
      const [s] = i < 0 ? [] : slots.splice(i, 1);
      copies.push(s ? { to, bid: s.bid, was: s.was } : { to });
    }
    for (const s of slots) { // taken out of a category here, unless it was moved in Brave meanwhile
      if (!s.bid) continue;
      if (s.app.parent !== undefined && B.get(s.bid).parent !== s.brave.parent) copies.push({ to: needInApp(B.get(s.bid).parent), bid: s.bid, was: s.was }); else leaving.push(s.bid);
    }
    records.push({ id: a.id, a, title: a.title, url: a.url, copies });
  }
  for (const [id, slots] of Object.entries(state.bookmarks)) { // deleted here
    if (byId(doc.bookmarks, id)) continue;
    const kept = [];
    for (const was of slots) {
      const b = B.get(was.id);
      if (!b) continue;
      used.add(was.id);
      if (['title', 'url', 'parent'].some((k) => b[k] !== was.brave[k])) kept.push({ to: needInApp(b.parent), bid: was.id, was }); else leaving.push(was.id);
    }
    if (kept.length) { const b = B.get(kept[0].bid); records.push({ id, title: b.title, url: b.url, added: b.added, copies: kept }); }
  }

  // Copies Brave does not have yet: maybe it does, but we have not seen it before. Same folder first.
  const free = new Map();
  for (const [bid, b] of B) if (b.kind === 'bookmark' && !used.has(bid)) multi(free, urlOf(b.url), bid);
  const take = (url, test) => { const list = free.get(url) ?? []; const i = list.findIndex(test); return i < 0 ? undefined : list.splice(i, 1)[0]; };
  for (const exact of [true, false]) {
    for (const r of records) for (const c of r.copies) c.bid ??= take(urlOf(r.url), (bid) => !exact || samePlace(c.to, B.get(bid).parent));
  }
  // The rest is new in Brave: another category for a bookmark we know, or a new bookmark.
  const known = new Map();
  for (const r of records) multi(known, urlOf(r.url), r);
  for (const [url, list] of free) for (const bid of list) {
    const b = B.get(bid), to = needInApp(b.parent);
    const r = to && known.get(url)?.find((x) => x.title === b.title && x.copies.length && x.copies.every((c) => c.to && c.to !== to));
    if (r) r.copies.push({ to, bid });
    else { const fresh = { id: newId(), title: b.title, url: b.url, added: b.added, copies: [{ to, bid }] }; records.push(fresh); multi(known, url, fresh); }
  }

  for (const r of records) {
    // Two copies in one place, or one outside any category next to others, are one too many.
    const placed = r.copies.filter((c) => c.to), wanted = placed.length ? placed : r.copies.slice(0, 1);
    r.copies = r.copies.filter((c) => { const keep = wanted.includes(c) && wanted.find((x) => x.to === c.to) === c; if (!keep && c.bid) leaving.push(c.bid); return keep; });
    if (!r.copies.length) { app.push({ op: 'remove', kind: 'bookmark', id: r.id }); continue; }
    const categories = r.copies.map((c) => c.to).filter(Boolean);

    // One title and address for all copies. The app wins if both sides changed it.
    const change = {}, spread = {};
    for (const key of ['title', 'url']) {
      const seen = r.copies.filter((c) => c.was && c.bid);
      if (r.a && seen.some((c) => c.was.app[key] !== r.a[key])) { spread[key] = true; continue; }
      const c = seen.find((x) => B.get(x.bid)[key] !== x.was.brave[key]);
      if (!c) continue;
      spread[key] = true;
      if (r.a && B.get(c.bid)[key] !== r.a[key]) change[key] = r[key] = B.get(c.bid)[key];
    }
    if (!r.a) app.push({ op: 'add', kind: 'bookmark', id: r.id, title: r.title, url: r.url, categories, added: r.added });
    else {
      if (categories.length !== r.a.categories.length || categories.some((x) => !r.a.categories.includes(x))) change.categories = categories;
      if (Object.keys(change).length) app.push({ op: 'set', kind: 'bookmark', id: r.id, ...change });
    }

    for (const c of r.copies) {
      if (!c.bid) {
        if (state.skip[r.id] === r.url) { skip[r.id] = r.url; continue; } // Brave refused this address before
        needInBrave(c.to);
        brave.push({ op: 'add', kind: 'bookmark', app: r.id, copy: c, title: r.title, url: r.url, parent: c.to });
        continue;
      }
      const b = B.get(c.bid), set = {};
      if (r.title !== b.title && (spread.title || !c.was)) set.title = r.title;
      if (urlOf(r.url) !== urlOf(b.url) && (spread.url || !c.was)) set.url = r.url;
      if (Object.keys(set).length) brave.push({ op: 'set', kind: 'bookmark', id: c.bid, ...set });
      if (!samePlace(c.to, b.parent)) { needInBrave(c.to); brave.push({ op: 'move', kind: 'bookmark', id: c.bid, parent: c.to }); }
    }
  }
  for (const id of leaving) brave.push({ op: 'remove', kind: 'bookmark', id });

  // ---- folders again: new ones, and those missing on one side, unless something above still needed them ----
  for (const [bid, b] of B) if (b.kind === 'folder' && !back.has(bid)) needInApp(bid);
  for (const id of C.keys()) if (!links.has(id)) needInBrave(id);
  for (const [bid, b] of [...B].reverse()) { // innermost first
    const id = back.get(bid);
    if (b.kind === 'folder' && (id ? !C.has(id) && !madeInApp.has(id) : state.replaceFolders)) brave.push({ op: 'remove', kind: 'folder', id: bid });
  }
  for (const id of C.keys()) if (links.has(id) && !B.has(links.get(id))) app.push({ op: 'remove', kind: 'folder', id });

  return { app, brave, links, records, leaving, skip, B, C, roots, size: doc.bookmarks.length };
}

const count = (ops, op, kind) => ops.filter((x) => x.op === op && x.kind === kind).length;

/** More than 20 bookmarks and over 30% of one side: ask first. */
export function removesALot({ app, brave, size, B }) {
  const there = [...B.values()].filter((b) => b.kind === 'bookmark').length;
  return [[app, size], [brave, there]].some(([ops, total]) => { const n = count(ops, 'remove', 'bookmark'); return n > 20 && n > total * 0.3; });
}

/** The plan in words: [{ side, title, lines }], removals first. */
export function describe(p, doc) {
  const fresh = new Map(p.app.filter((x) => x.op === 'add' && x.kind === 'folder').map((x) => [x.id, x]));
  const appPath = (id) => (!id ? 'No category' : fresh.has(id) ? [fresh.get(id).parent && appPath(fresh.get(id).parent), fresh.get(id).title].filter(Boolean).join(' › ') : categoryPath(doc, id).join(' › '));
  const rootNames = { 'bookmarks-bar': 'Bookmarks bar', other: 'Other bookmarks', mobile: 'Mobile bookmarks' };
  const bravePath = (id) => (p.roots.has(id) ? rootNames[p.roots.get(id)] : p.B.has(id) ? `${bravePath(p.B.get(id).parent)} › ${p.B.get(id).title}` : '');
  const all = (ids) => (ids.length ? ids.map(appPath).join(', ') : 'No category');
  const inApp = (x) => (x.kind === 'folder' ? { ...p.C.get(x.id), place: appPath(p.C.get(x.id)?.parent) } : { ...byId(doc.bookmarks, x.id), place: all(byId(doc.bookmarks, x.id)?.categories ?? []) });
  const inBrave = (x) => ({ ...p.B.get(x.id), place: bravePath(p.B.get(x.id)?.parent) });
  const groups = [];
  for (const [side, ops, now, nouns] of [['Brave', p.brave, inBrave, 'folders'], ['The app', p.app, inApp, 'categories']]) {
    const to = (x) => (x.categories ? all(x.categories) : side === 'Brave' && !x.parent ? (x.kind === 'folder' ? 'Bookmarks bar' : 'Other bookmarks') : appPath(x.parent));
    const group = (op, kind, title, line, test = () => true) => {
      const lines = ops.filter((x) => x.op === op && x.kind === kind && test(x)).map(line).sort((a, b) => a.localeCompare(b));
      if (lines.length) groups.push({ side, title, lines });
    };
    const where = (x) => `${now(x).title} (${now(x).place})`;
    group('remove', 'bookmark', 'Bookmarks removed', where);
    group('remove', 'folder', `${nouns[0].toUpperCase()}${nouns.slice(1)} removed, once empty`, where);
    group('add', 'folder', `New ${nouns}`, (x) => `${x.title} (${to(x)})`);
    group('add', 'bookmark', 'Bookmarks added', (x) => `${x.title} (${to(x)})`);
    for (const kind of ['bookmark', 'folder']) {
      const word = kind === 'folder' ? nouns : 'bookmarks';
      const moved = (x) => `${now(x).title}: ${now(x).place} → ${to(x)}`;
      group('move', kind, `Moved ${word}`, moved);
      group('set', kind, `Moved ${word}`, moved, (x) => x.parent !== undefined || x.categories);
      group('set', kind, `Changed ${word}`, (x) => [x.title !== undefined && `${now(x).title} → ${x.title}`, x.url !== undefined && `${now(x).title}: ${now(x).url} → ${x.url}`].filter(Boolean).join('; '), (x) => x.title !== undefined || x.url !== undefined);
    }
  }
  return groups;
}

export function applyToApp(doc, ops) {
  if (!ops.length) return doc;
  for (const { op, kind, id, title, url, parent, categories, added } of ops) {
    if (op === 'remove') continue;
    const given = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
    if (kind === 'folder') {
      const taken = new Set(doc.categories.map((c) => c.color));
      const color = op === 'add' ? byId(doc.categories, parent)?.color ?? COLORS.find((c) => !taken.has(c)) ?? 'grey' : undefined;
      doc = saveItem(doc, 'categories', given({ id, name: title, parent, color }));
    } else {
      const more = op === 'add' ? { tags: [], added: new Date(added ?? Date.now()).toISOString().replace(/\.\d+Z/, 'Z') } : title !== undefined ? { titlePending: undefined } : {};
      doc = saveItem(doc, 'bookmarks', { ...given({ id, title, url, categories }), ...more });
    }
  }
  const gone = ops.filter((x) => x.op === 'remove');
  doc = removeBookmarks(doc, gone.filter((x) => x.kind === 'bookmark').map((x) => x.id));
  for (const x of gone) if (x.kind === 'folder') doc = removeCategory(doc, x.id);
  return normalize(doc); // also undoes a loop, if both sides nested categories in each other
}

/** Makes the changes in Brave and returns { state, problems }. `doc` is the app's document after applyToApp. */
export async function applyToBrave(api, p, doc) {
  const { B, links, records, leaving, roots, skip } = p;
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
    if (x.copy) x.copy.bid = node.id; else links.set(x.app, node.id);
    now.set(node.id, braveItem(node));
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
  const folders = {}, bookmarks = {};
  for (const [id, bid] of links) {
    const c = byId(doc.categories, id), b = now.get(bid);
    if (b) folders[id] = { id: bid, app: c ? { title: c.name, parent: c.parent } : {}, brave: fields(b) };
  }
  for (const r of records) {
    const a = byId(doc.bookmarks, r.id);
    const slots = r.copies.filter((c) => now.has(c.bid)).map((c) => ({ id: c.bid, app: { title: a.title, url: a.url, parent: c.to }, brave: fields(now.get(c.bid)) }));
    if (slots.length) bookmarks[r.id] = slots;
  }
  // Not removed after all: look again next time.
  for (const bid of leaving) if (now.has(bid)) bookmarks[`left-${bid}`] = [{ id: bid, app: {}, brave: fields(B.get(bid)) }];
  return { state: { folders, bookmarks, skip }, problems };
}

/** The document with its bookmarks and categories in the order Brave shows them, or the same document if they already are. */
export function inBraveOrder(doc, tree, state) {
  const { items } = readBrave(tree);
  const at = new Map([...items.keys()].map((id, i) => [id, i]));
  const sorted = (list, place) => {
    const places = new Map(list.map((x) => [x, place(x)]));
    return [...list].sort((a, b) => places.get(a) - places.get(b) || 0);
  };
  const first = (slots) => Math.min(...(slots ?? []).map((s) => at.get(s.id) ?? Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
  const bookmarks = sorted(doc.bookmarks, (b) => first(state.bookmarks[b.id]));
  const categories = sorted(doc.categories, (c) => first(state.folders[c.id] && [state.folders[c.id]]));
  const same = (a, b) => a.every((x, i) => x === b[i]);
  return same(bookmarks, doc.bookmarks) && same(categories, doc.categories) ? doc : { ...doc, bookmarks, categories };
}
