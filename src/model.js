// The bookmarks document: reading, writing, searching and editing it. Every edit returns a new document.

export const VERSION = 1;
export const COLORS = ['black', 'brown', 'red', 'orange', 'yellow', 'green', 'blue', 'violet', 'grey', 'white', 'gold', 'silver'];
export const SORTS = {
  'added-desc': 'Date, newest first', 'added-asc': 'Date, oldest first',
  title: 'Title, A to Z', 'title-desc': 'Title, Z to A',
  site: 'Site, A to Z', 'site-desc': 'Site, Z to A',
};
const LISTS = ['categories', 'folders', 'bookmarks'];

export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => b.toString(16).padStart(2, '0')).join('');
export const emptyDoc = () => ({ version: VERSION, settings: { sort: 'added-desc', theme: 'auto' }, categories: [], folders: [], bookmarks: [] });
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
  doc.categories = doc.categories.map((c) => ({ ...c, name: String(c.name || 'Untitled'), color: COLORS.includes(c.color) ? c.color : 'grey' }));
  const folders = new Map(doc.folders.map((f) => [f.id, { ...f, name: String(f.name || 'Untitled'), parent: f.parent ?? null }]));
  for (const f of folders.values()) {
    if (f.parent !== null && !folders.has(f.parent)) f.parent = null;
    const trail = new Set([f.id]);
    for (let p = f; p.parent !== null; p = folders.get(p.parent)) {
      if (trail.has(p.parent) || !folders.has(p.parent)) { p.parent = null; break; }
      trail.add(p.parent);
    }
  }
  doc.folders = [...folders.values()];
  const categories = new Set(doc.categories.map((c) => c.id));
  doc.bookmarks = doc.bookmarks.filter((b) => typeof b.url === 'string' && b.url.trim()).map((b) => ({
    ...b,
    title: String(b.title || b.url),
    folder: folders.has(b.folder) ? b.folder : null,
    category: categories.has(b.category) ? b.category : null,
    tags: cleanTags(b.tags),
    added: String(b.added ?? ''),
  }));
  return doc;
}

/** One record per line, so the file is easy to read and its history shows exactly what changed. */
export function serializeDoc(doc) {
  const { version, settings, categories, folders, bookmarks, ...rest } = doc;
  const list = (items) => (items.length ? `[\n${items.map((x) => `    ${JSON.stringify(x)}`).join(',\n')}\n  ]` : '[]');
  const parts = [['version', JSON.stringify(version)], ['settings', JSON.stringify(settings)],
    ...Object.entries(rest).map(([k, v]) => [k, JSON.stringify(v)]),
    ['categories', list(categories)], ['folders', list(folders)], ['bookmarks', list(bookmarks)]];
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
export function folderPath(doc, id) {
  const names = [];
  for (let f = byId(doc.folders, id); f; f = byId(doc.folders, f.parent)) names.unshift(f.name);
  return names;
}
export function descendants(doc, id) {
  const out = new Set([id]);
  for (const x of out) for (const f of doc.folders) if (f.parent === x) out.add(f.id);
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
  title: (a, b) => collator.compare(a.title, b.title),
  site: (a, b) => siteCollator.compare(site(a.url), site(b.url)) || collator.compare(a.title, b.title),
  'title-desc': (a, b) => ORDER.title(b, a),
  'site-desc': (a, b) => siteCollator.compare(site(b.url), site(a.url)) || collator.compare(a.title, b.title),
  'added-desc': (a, b) => (a.added < b.added ? 1 : a.added > b.added ? -1 : 0),
  'added-asc': (a, b) => (a.added < b.added ? -1 : a.added > b.added ? 1 : 0),
};

/** folder/category: undefined = any, null = none set. A folder includes its subfolders. */
export function query(doc, { text = '', folder, category, tags = [], sort } = {}) {
  const words = fold(text).split(/\s+/).filter(Boolean);
  const inFolder = folder ? descendants(doc, folder) : null;
  const folderText = new Map(words.length ? doc.folders.map((f) => [f.id, fold(folderPath(doc, f.id).join('\n'))]) : []);
  const categoryText = new Map(doc.categories.map((c) => [c.id, fold(c.name)]));
  return doc.bookmarks.filter((b) => {
    if (inFolder ? !inFolder.has(b.folder) : folder === null && b.folder !== null) return false;
    if (category !== undefined && b.category !== category) return false;
    if (!tags.every((t) => b.tags.includes(t))) return false;
    return words.every((w) => bookmarkText(b).includes(w) || folderText.get(b.folder)?.includes(w) || categoryText.get(b.category)?.includes(w));
  }).sort(ORDER[sort ?? doc.settings.sort] ?? ORDER['added-desc']);
}

// ---- edits ----

/** Add an item to a list, or update the fields given if its id is already there. */
export const saveItem = (doc, list, item) => ({
  ...doc,
  [list]: byId(doc[list], item.id) ? doc[list].map((x) => (x.id === item.id ? { ...x, ...item } : x)) : [...doc[list], item],
});
export const removeBookmarks = (doc, ids) => ({ ...doc, bookmarks: doc.bookmarks.filter((b) => !ids.includes(b.id)) });

export function patchBookmarks(doc, ids, { folder, category, addTags = [], removeTags = [] }) {
  return {
    ...doc,
    bookmarks: doc.bookmarks.map((b) => (!ids.includes(b.id) ? b : {
      ...b,
      folder: folder === undefined ? b.folder : folder,
      category: category === undefined ? b.category : category,
      tags: cleanTags([...b.tags, ...addTags]).filter((t) => !removeTags.includes(t)),
    })),
  };
}

/** Bookmarks and subfolders move up to the parent. */
export function removeFolder(doc, id) {
  const parent = byId(doc.folders, id)?.parent ?? null;
  return {
    ...doc,
    folders: doc.folders.filter((f) => f.id !== id).map((f) => (f.parent === id ? { ...f, parent } : f)),
    bookmarks: doc.bookmarks.map((b) => (b.folder === id ? { ...b, folder: parent } : b)),
  };
}
/** The folder, everything below it, and every bookmark in any of them. */
export function removeFolderWithContents(doc, id) {
  const gone = descendants(doc, id);
  return { ...doc, folders: doc.folders.filter((f) => !gone.has(f.id)), bookmarks: doc.bookmarks.filter((b) => !gone.has(b.folder)) };
}
export const removeCategory = (doc, id) => ({
  ...doc,
  categories: doc.categories.filter((c) => c.id !== id),
  bookmarks: doc.bookmarks.map((b) => (b.category === id ? { ...b, category: null } : b)),
});
/** A null name removes the tag everywhere. */
export const renameTag = (doc, from, to) => ({
  ...doc,
  bookmarks: doc.bookmarks.map((b) => (b.tags.includes(from) ? { ...b, tags: cleanTags(b.tags.map((t) => (t === from ? to ?? '' : t))) } : b)),
});
