// The bookmarks document: reading, writing, searching and editing it. Every edit returns a new document.

export const VERSION = 3; // 2: nested categories replace folders. 3: a bookmark can be in several, and the file keeps Brave's order
export const COLORS = ['black', 'brown', 'red', 'orange', 'yellow', 'green', 'blue', 'violet', 'grey', 'white', 'gold', 'silver'];
export const SORTS = {
  brave: 'Brave order',
  'added-desc': 'Date, newest first', 'added-asc': 'Date, oldest first',
  title: 'Title, A to Z', 'title-desc': 'Title, Z to A',
  site: 'Site, A to Z', 'site-desc': 'Site, Z to A',
};
const LISTS = ['categories', 'bookmarks'];

export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => b.toString(16).padStart(2, '0')).join('');
export const emptyDoc = () => ({ version: VERSION, settings: { sort: 'brave', theme: 'auto' }, categories: [], bookmarks: [] });
export const cleanTags = (tags) => [...new Set((Array.isArray(tags) ? tags : []).map((t) => String(t).trim()).filter(Boolean))];

// ---- file ----

export function parseDoc(text) {
  let raw;
  try { raw = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) { throw new Error(`bookmarks.json is not valid JSON: ${e.message}`); }
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.bookmarks)) throw new Error('This is not a bookmarks file: it has no "bookmarks" list.');
  if (raw.version > VERSION) throw new Error('bookmarks.json was saved by a newer version of this app. Reload the page to update.');
  return normalize(raw);
}

/** Fill gaps and repair references, so the rest of the app can trust the document. */
export function normalize(raw) {
  const doc = { ...emptyDoc(), ...raw, version: VERSION, settings: { ...emptyDoc().settings, ...raw.settings } };
  for (const list of LISTS) {
    const seen = new Set();
    doc[list] = (Array.isArray(raw[list]) ? raw[list] : []).filter((x) => x && typeof x === 'object').map((x) => {
      const id = x.id && !seen.has(String(x.id)) ? String(x.id) : newId();
      seen.add(id);
      return { ...x, id };
    });
  }
  delete doc.folders; // from version 1
  if ((raw.version ?? VERSION) < 3) doc.settings.sort = 'brave';
  const categories = new Map(doc.categories.map((c) => [c.id, { ...c, name: String(c.name || 'Untitled'), color: COLORS.includes(c.color) ? c.color : 'grey', parent: c.parent ?? null }]));
  for (const c of categories.values()) {
    if (c.parent !== null && !categories.has(c.parent)) c.parent = null;
    const trail = new Set([c.id]);
    for (let p = c; p.parent !== null; p = categories.get(p.parent)) {
      if (trail.has(p.parent) || !categories.has(p.parent)) { p.parent = null; break; }
      trail.add(p.parent);
    }
  }
  doc.categories = [...categories.values()];
  doc.bookmarks = doc.bookmarks.filter((b) => typeof b.url === 'string' && b.url.trim()).map(({ folder, category, ...b }) => ({
    ...b,
    title: String(b.title || b.url),
    categories: [...new Set(Array.isArray(b.categories) ? b.categories : [category])].filter((id) => categories.has(id)),
    tags: cleanTags(b.tags),
    added: String(b.added ?? ''),
  }));
  return doc;
}

/** One record per line, so the file is easy to read and its history shows exactly what changed. */
export function serializeDoc(doc) {
  const { version, settings, categories, bookmarks, ...rest } = doc;
  const list = (items) => (items.length ? `[\n${items.map((x) => `    ${JSON.stringify(x)}`).join(',\n')}\n  ]` : '[]');
  const parts = [['version', JSON.stringify(version)], ['settings', JSON.stringify(settings)],
    ...Object.entries(rest).map(([k, v]) => [k, JSON.stringify(v)]),
    ['categories', list(categories)], ['bookmarks', list(bookmarks)]];
  return `{\n${parts.map(([k, v]) => `  ${JSON.stringify(k)}: ${v}`).join(',\n')}\n}\n`;
}

// ---- addresses ----

const parseUrl = (url) => { try { return new URL(url); } catch { return null; } };
/** 'open' for addresses a page may link to; 'copy' for everything else, including javascript: */
export const linkKind = (url) => (['http:', 'https:', 'ftp:', 'mailto:'].includes(parseUrl(url)?.protocol) ? 'open' : 'copy');
export const site = (url) => { const u = parseUrl(url); return !u ? '' : linkKind(url) === 'open' ? u.hostname.replace(/^www\./, '') : u.protocol; };
export const urlKey = (url) => {
  const u = parseUrl(url);
  return u && /^https?:$/.test(u.protocol) ? u.host.replace(/^www\./, '') + u.pathname.replace(/\/+$/, '') + u.search + u.hash : url.trim();
};

// ---- lookups ----

export const byId = (list, id) => list.find((x) => x.id === id);
export function categoryPath(doc, id) {
  const names = [];
  for (let c = byId(doc.categories, id); c; c = byId(doc.categories, c.parent)) names.unshift(c.name);
  return names;
}
export function descendants(doc, id) {
  const out = new Set([id]);
  for (const x of out) for (const c of doc.categories) if (c.parent === x) out.add(c.id);
  return out;
}

const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export const compareNames = collator.compare;
// Addresses sort A to Z in every language (Slovak, for one, puts 'ch' after 'h').
const siteCollator = new Intl.Collator('en', { numeric: true });
const ownText = new WeakMap();
const bookmarkText = (b) => {
  if (!ownText.has(b)) ownText.set(b, fold([b.title, b.url, b.note ?? '', ...b.tags].join('\n')));
  return ownText.get(b);
};
const ORDER = {
  brave: () => 0, // the order of the file
  title: (a, b) => collator.compare(a.title, b.title),
  site: (a, b) => siteCollator.compare(site(a.url), site(b.url)) || collator.compare(a.title, b.title),
  'title-desc': (a, b) => ORDER.title(b, a),
  'site-desc': (a, b) => siteCollator.compare(site(b.url), site(a.url)) || collator.compare(a.title, b.title),
  'added-desc': (a, b) => (a.added < b.added ? 1 : a.added > b.added ? -1 : 0),
  'added-asc': (a, b) => (a.added < b.added ? -1 : a.added > b.added ? 1 : 0),
};

/** category: undefined = any, null = in none. A category includes its subcategories. */
export function query(doc, { text = '', category, tags = [], sort } = {}) {
  const words = fold(text).split(/\s+/).filter(Boolean);
  const inside = category ? descendants(doc, category) : null;
  const categoryText = new Map(words.length ? doc.categories.map((c) => [c.id, fold(categoryPath(doc, c.id).join('\n'))]) : []);
  return doc.bookmarks.filter((b) => {
    if (inside ? !b.categories.some((c) => inside.has(c)) : category === null && b.categories.length) return false;
    if (!tags.every((t) => b.tags.includes(t))) return false;
    return words.every((w) => bookmarkText(b).includes(w) || b.categories.some((c) => categoryText.get(c).includes(w)));
  }).sort(ORDER[sort ?? doc.settings.sort] ?? ORDER.brave);
}

// ---- edits ----

/** Add an item to a list, or update the fields given if its id is already there. */
export const saveItem = (doc, list, item) => ({
  ...doc,
  [list]: byId(doc[list], item.id) ? doc[list].map((x) => (x.id === item.id ? { ...x, ...item } : x)) : [...doc[list], item],
});
export const removeBookmarks = (doc, ids) => ({ ...doc, bookmarks: doc.bookmarks.filter((b) => !ids.includes(b.id)) });

/** `category` replaces the ones a bookmark is in, or only those in the set `from`. `alsoIn` adds one. */
export function patchBookmarks(doc, ids, { category, from, alsoIn, addTags = [], removeTags = [] }) {
  const place = (now) => {
    const kept = category === undefined ? now : category && from ? now.filter((c) => !from.has(c)) : [];
    return [...new Set([...kept, category, alsoIn])].filter(Boolean);
  };
  return {
    ...doc,
    bookmarks: doc.bookmarks.map((b) => (!ids.includes(b.id) ? b : {
      ...b,
      categories: place(b.categories),
      tags: cleanTags([...b.tags, ...addTags]).filter((t) => !removeTags.includes(t)),
    })),
  };
}

/** Bookmarks and subcategories move up to the parent. */
export function removeCategory(doc, id) {
  const parent = byId(doc.categories, id)?.parent ?? null;
  return {
    ...doc,
    categories: doc.categories.filter((c) => c.id !== id).map((c) => (c.parent === id ? { ...c, parent } : c)),
    bookmarks: doc.bookmarks.map((b) => (b.categories.includes(id) ? { ...b, categories: [...new Set(b.categories.map((c) => (c === id ? parent : c)))].filter(Boolean) } : b)),
  };
}
/** The category, everything below it, and every bookmark that is not in some other category as well. */
export function removeCategoryWithContents(doc, id) {
  const gone = descendants(doc, id);
  const bookmarks = doc.bookmarks.filter((b) => !b.categories.length || !b.categories.every((c) => gone.has(c)));
  return { ...doc, categories: doc.categories.filter((c) => !gone.has(c.id)), bookmarks: bookmarks.map((b) => (b.categories.some((c) => gone.has(c)) ? { ...b, categories: b.categories.filter((c) => !gone.has(c)) } : b)) };
}
/** A null name removes the tag everywhere. */
export const renameTag = (doc, from, to) => ({
  ...doc,
  bookmarks: doc.bookmarks.map((b) => (b.tags.includes(from) ? { ...b, tags: cleanTags(b.tags.map((t) => (t === from ? to ?? '' : t))) } : b)),
});
