import {
  COLORS, SORTS, newId, cleanTags, linkKind, site, urlKey, byId, folderPath, descendants, compareNames, query,
  saveItem, removeBookmarks, patchBookmarks, removeFolder, removeFolderWithContents, removeCategory, renameTag,
} from './model.js';
import { GitHubFile, Store } from './sync.js';

const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
const API = LOCAL ? `${location.origin}/api` : 'https://api.github.com';
const CONNECTION = 'bookmarks:connection';
const OPEN_FOLDERS = 'bookmarks:open-folders';
const PAGE = 150;

const $ = (sel) => document.querySelector(sel);
const readLocal = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const writeLocal = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private window */ } };

/** Build an element. Text always goes in as text, never as HTML. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'data') Object.assign(el.dataset, v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(9).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
const count = (n, word = 'bookmark') => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
const quoted = (s) => `“${s.length > 60 ? `${s.slice(0, 57)}…` : s}”`;

let store = null;
let view = { text: '', folder: undefined, category: undefined, tags: [] };
let results = [];
let shown = PAGE;
let selected = new Set();
let lastChecked = null;
let allTags = false;
let lastSync = 0;
let typedLast = false; // whether typing a search came after the latest edit
let titlesUntil = 0; // check for looked-up titles until this time
let drag = null; // { ids, over, since, peeked } while bookmarks are being dragged
const openFolders = new Set(readLocal(OPEN_FOLDERS, []));

// ---- start ----

window.addEventListener('hashchange', quickAdd);
window.addEventListener('online', () => store?.sync());
window.addEventListener('offline', () => store?.sync());
window.addEventListener('beforeunload', (e) => { if (store?.dirty) e.preventDefault(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - lastSync > 10_000) store?.sync(); });
setInterval(() => {
  if (!store || document.hidden) return;
  const waiting = Date.now() < titlesUntil && store.doc.bookmarks.some((b) => b.titlePending);
  if (store.error || store.dirty || waiting) store.sync();
}, 20_000);
document.addEventListener('keydown', (e) => {
  if (!store || !$('#main') || document.querySelector('dialog[open]')) return;
  const box = e.target.matches('input:not([type=checkbox]), textarea') ? e.target : null;
  const key = e.key.toLowerCase();
  const act = (fn) => { e.preventDefault(); fn(); };
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    // In the search box these belong to the text first, and to the bookmarks once there is nothing to do there.
    const redoing = key === 'y' || (key === 'z' && e.shiftKey);
    if ((key === 'z' || redoing) && !(box?.value && typedLast)) act(redoing ? redo : undo);
    if (key === 'a' && !e.shiftKey && !(box?.value && box.selectionEnd - box.selectionStart < box.value.length)) act(selectAll);
    return;
  }
  if (key === '/' && !box) act(() => $('#search').focus());
  if (key === 'delete' && !box && selected.size) act(deleteSelected);
  if (key === 'escape') {
    if (document.body.classList.contains('drawer')) document.body.classList.remove('drawer');
    else if (selected.size && !box?.value) { selected.clear(); render(); }
  }
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

function start(s) {
  store = s;
  shell();
  store.addEventListener('change', () => { if (store.status !== 'syncing') lastSync = Date.now(); render(); });
  render();
  store.sync();
  quickAdd();
}

// ---- connect ----

function showConnect(message) {
  const old = readLocal(CONNECTION, null);
  const owner = h('input', { name: 'owner', required: true, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', value: old?.owner ?? (location.hostname.endsWith('.github.io') ? location.hostname.split('.')[0] : '') });
  const repo = h('input', { name: 'repo', required: true, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', value: old?.repo ?? 'bookmarks-data' });
  const token = h('input', { name: 'token', type: 'password', required: true, autocomplete: 'off', placeholder: 'github_pat_…' });
  const error = h('p', { class: 'error', role: 'alert' }, message ?? '');
  const button = h('button', { class: 'primary' }, 'Connect');
  const keyLink = h('a', { target: '_blank', rel: 'noopener' }, 'Create an access key on GitHub');
  const aim = () => { keyLink.href = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({ name: 'Bookmarks', target_name: owner.value.trim(), contents: 'write' })}`; };
  aim(); owner.addEventListener('input', aim);

  $('#app').replaceChildren(h('main', { class: 'connect' },
    h('img', { src: 'icons/icon.svg', alt: '', width: 56, height: 56 }),
    h('h1', {}, 'Connect this device'),
    h('p', {}, 'Your bookmarks are in one file in your private GitHub repo. This device needs an access key to read and change it.'),
    h('ol', {},
      h('li', {}, keyLink, '.'),
      h('li', {}, 'Under Repository access, choose “Only select repositories” and pick your bookmarks repo.'),
      h('li', {}, 'Under Permissions, set Contents to “Read and write”. Then generate the key and copy it.')),
    h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        button.disabled = true; button.textContent = 'Connecting…'; error.textContent = '';
        const connection = { owner: owner.value.trim(), repo: repo.value.trim(), token: token.value.trim() };
        const next = new Store({ remote: new GitHubFile({ ...connection, api: API }), storage: localStorage });
        await next.sync();
        if (next.error) {
          error.textContent = next.error.message;
          button.disabled = false; button.textContent = 'Connect';
          return;
        }
        writeLocal(CONNECTION, connection);
        start(next);
      },
    },
    field('GitHub user', owner), field('Private repo', repo), field('Access key', token, 'Stored only in this browser and sent only to GitHub.'),
    error, h('div', { class: 'actions' }, button, old && h('button', { type: 'button', onclick: () => start(new Store({ remote: new GitHubFile({ ...old, api: API }), storage: localStorage })) }, 'Back')))));
}

const field = (label, input, hint) => h('label', { class: 'field' }, h('span', {}, label), input, hint && h('small', {}, hint));

// ---- page ----

function shell() {
  const search = h('input', {
    id: 'search', type: 'search', placeholder: 'Search bookmarks', 'aria-label': 'Search bookmarks', value: view.text, autocomplete: 'off', enterkeyhint: 'search',
    oninput: () => { typedLast = true; view.text = search.value; viewChanged(false); },
  });
  const sort = h('select', { id: 'sort', 'aria-label': 'Sort by', onchange: () => setSetting('sort', sort.value, `Sort by ${SORTS[sort.value].replace(/^./, (c) => c.toLowerCase())}`) },
    Object.entries(SORTS).map(([v, name]) => h('option', { value: v }, name)));
  $('#app').replaceChildren(
    h('button', { class: 'scrim', 'aria-label': 'Close menu', onclick: () => document.body.classList.remove('drawer') }),
    h('nav', { id: 'side', 'aria-label': 'Categories, folders and tags', ondragover: dragOver, ondragleave: dragLeave, ondrop: dropOn }),
    h('main', { id: 'main' },
      h('header', { class: 'top' },
        h('button', { class: 'menu', onclick: () => document.body.classList.add('drawer') }, 'Menu'),
        search, h('label', { class: 'sort' }, h('span', {}, 'Sort by'), sort),
        h('button', { class: 'primary', id: 'add', onclick: () => editBookmark(null) }, 'Add bookmark')),
      h('div', { id: 'banner' }), h('div', { id: 'head' }),
      h('ul', { id: 'list', onclick: listClick, onmousedown: (e) => { if (e.shiftKey) e.preventDefault(); }, // no text selection on Shift+click
        ondragstart: dragStart, ondragend: () => endDrag() }),
      h('div', { id: 'more' }), h('div', { id: 'bulk' })));
  new IntersectionObserver((entries) => {
    if (entries[0].isIntersecting && shown < results.length) { const from = shown; shown += PAGE; $('#list').append(...results.slice(from, shown).map(row)); }
  }, { rootMargin: '600px' }).observe($('#more'));
}

function viewChanged(side = true) {
  shown = PAGE;
  lastChecked = null; // the ticks themselves stay, so bookmarks can be collected from several places
  render(side);
  $('#main').scrollTop = 0;
}

function go(change) {
  Object.assign(view, change);
  document.body.classList.remove('drawer');
  viewChanged();
}

/** Show just this folder, category or tag. With Shift, narrow what is already showing. Choosing the same one again takes it off. */
function choose(e, key, value) {
  const tag = key === 'tags';
  const on = tag ? view.tags.includes(value) : view[key] === value;
  if (e.shiftKey) { go({ [key]: tag ? (on ? view.tags.filter((t) => t !== value) : [...view.tags, value]) : on ? undefined : value }); return; }
  const filters = view.tags.length + (view.folder !== undefined) + (view.category !== undefined);
  go({ folder: undefined, category: undefined, tags: [], ...(!(on && filters === 1) && { [key]: tag ? [value] : value }) });
}

/** Typing in the search box leaves the sidebar as it is, which keeps it quick on a phone. */
function render(side = true) {
  if (!store || !$('#main') || drag) return; // endDrag() catches up; redrawing the row being dragged would lose the drag
  const { doc } = store;
  // Things may have been removed here or on another device.
  if (view.folder && !byId(doc.folders, view.folder)) view.folder = undefined;
  if (view.category && !byId(doc.categories, view.category)) view.category = undefined;
  view.tags = view.tags.filter((t) => doc.bookmarks.some((b) => b.tags.includes(t)));
  const alive = new Set(doc.bookmarks.map((b) => b.id));
  selected = new Set([...selected].filter((id) => alive.has(id)));

  const { theme } = doc.settings;
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme; else delete document.documentElement.dataset.theme;
  results = query(doc, view);

  const focus = document.activeElement?.dataset?.key;
  $('#sort').value = doc.settings.sort; $('#sort').disabled = !store.canEdit;
  $('#add').disabled = !store.canEdit;
  if (side) $('#side').replaceChildren(...sidebar(doc));
  $('#banner').replaceChildren(...banner());
  $('#head').replaceChildren(...heading(doc));
  $('#list').replaceChildren(...results.slice(0, shown).map(row));
  $('#more').replaceChildren(...empty(doc));
  $('#bulk').replaceChildren(...bulkBar());
  if (focus) document.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
}

function banner() {
  const { error } = store;
  if (!error) return [];
  const text = error.kind === 'offline'
    ? `You're offline. You can search and open bookmarks. Editing comes back when you reconnect.${store.dirty ? ' Your last changes are kept here and will be saved then.' : ''}`
    : error.message;
  const reconnect = ['key', 'access'].includes(error.kind);
  return [h('div', { class: 'banner', role: 'alert' }, h('span', {}, text),
    h('button', { onclick: () => (reconnect ? showConnect(error.message) : store.sync()) }, reconnect ? 'Update access key' : 'Try again'))];
}

// ---- sidebar ----

function navItem({ key, label, n, active, color, onclick }) {
  return h('button', { class: 'nav', data: { key, ...(color && { color }) }, 'aria-current': active && 'true', onclick },
    color && h('i', { class: 'band' }), h('span', { class: 'label' }, label), h('span', { class: 'n' }, n?.toLocaleString() ?? ''));
}

function sidebar(doc) {
  const tally = (get) => { const m = new Map(); for (const b of doc.bookmarks) for (const k of get(b)) m.set(k, (m.get(k) ?? 0) + 1); return m; };
  const perCategory = tally((b) => [b.category]);
  const perFolder = tally((b) => [b.folder]);
  const tags = [...tally((b) => b.tags)].sort((a, b) => b[1] - a[1] || compareNames(a[0], b[0]));
  const status = { syncing: 'Syncing…', saved: 'Up to date', offline: 'Offline', error: 'Needs attention' }[store.status];
  const any = view.folder === undefined && view.category === undefined && !view.tags.length;
  const section = (title, add) => h('div', { class: 'section' }, h('h2', {}, title),
    add && h('button', { class: 'quiet', data: { key: `new-${title}` }, 'aria-label': `New ${title === 'Folders' ? 'folder' : 'category'}`, disabled: !store.canEdit, onclick: add }, 'New'));

  const children = Map.groupBy([...doc.folders].sort((a, b) => compareNames(a.name, b.name)), (f) => f.parent);
  const total = (id) => [...descendants(doc, id)].reduce((sum, x) => sum + (perFolder.get(x) ?? 0), 0);
  const current = view.folder ? new Set(ancestors(doc, view.folder)) : new Set();
  const tree = (parent) => h('ul', {}, (children.get(parent) ?? []).map((f) => {
    const kids = children.has(f.id);
    const open = openFolders.has(f.id) || current.has(f.id);
    return h('li', {}, h('div', { class: 'branch' },
      kids ? h('button', {
        class: 'twist', data: { key: `twist-${f.id}` }, 'aria-expanded': String(open), 'aria-label': `Subfolders of ${f.name}`,
        onclick: () => { if (open) openFolders.delete(f.id); else openFolders.add(f.id); if (open && current.has(f.id)) view.folder = f.id; writeLocal(OPEN_FOLDERS, [...openFolders]); viewChanged(); },
      }) : h('span', { class: 'twist' }),
      navItem({ key: `f-${f.id}`, label: f.name, n: total(f.id), active: view.folder === f.id, onclick: (e) => choose(e, 'folder', f.id) })),
    kids && open && tree(f.id));
  }));

  const loose = perFolder.get(null) ?? 0;
  const bare = perCategory.get(null) ?? 0;
  return [
    h('div', { class: 'brand' }, h('h1', {}, 'Bookmarks'),
      h('button', { class: 'quiet status', data: { key: 'status', state: store.status }, title: 'Check for changes now', onclick: () => store.sync() }, status)),
    navItem({ key: 'all', label: 'All bookmarks', n: doc.bookmarks.length, active: any, onclick: () => go({ folder: undefined, category: undefined, tags: [] }) }),
    section('Categories', () => editCategory(null)),
    h('div', { class: 'bands' },
      doc.categories.map((c) => navItem({ key: `c-${c.id}`, label: c.name, n: perCategory.get(c.id) ?? 0, color: c.color, active: view.category === c.id, onclick: (e) => choose(e, 'category', c.id) })),
      navItem({ key: 'c-none', label: 'No category', n: bare, color: 'none', active: view.category === null, onclick: (e) => choose(e, 'category', null) })),
    section('Folders', () => editFolder(null)),
    tree(null),
    h('div', { class: 'branch' }, h('span', { class: 'twist' }), navItem({ key: 'f-none', label: 'No folder', n: loose, active: view.folder === null, onclick: (e) => choose(e, 'folder', null) })),
    tags.length > 0 && section('Tags'),
    h('div', { class: 'tags' },
      tags.slice(0, allTags ? undefined : 30).map(([t, n]) => h('button', {
        class: 'tag', data: { key: `t-${t}` }, 'aria-pressed': String(view.tags.includes(t)),
        onclick: (e) => choose(e, 'tags', t),
      }, t, h('span', { class: 'n' }, n))),
      tags.length > 30 && h('button', { class: 'quiet', data: { key: 'all-tags' }, onclick: () => { allTags = !allTags; render(); } }, allTags ? 'Show fewer' : `Show all ${tags.length}`)),
    h('button', { class: 'quiet settings', data: { key: 'settings' }, onclick: showSettings }, 'Settings'),
  ].filter(Boolean);
}

function ancestors(doc, id) {
  const out = [];
  for (let f = byId(doc.folders, byId(doc.folders, id)?.parent); f; f = byId(doc.folders, f.parent)) out.push(f.id);
  return out;
}

// ---- list ----

function heading(doc) {
  const chips = [];
  const chip = (label, clear, color) => chips.push(h('button', { class: 'chip', 'aria-label': `Remove filter ${label}`, data: { key: `chip-${label}`, ...(color && { color }) }, onclick: () => go(clear) },
    color && h('i', { class: 'band' }), label, h('span', { 'aria-hidden': 'true' }, '×')));
  if (view.folder !== undefined) chip(view.folder ? folderPath(doc, view.folder).join(' › ') : 'No folder', { folder: undefined });
  if (view.category !== undefined) { const c = byId(doc.categories, view.category); chip(c?.name ?? 'No category', { category: undefined }, c?.color ?? 'none'); }
  for (const t of view.tags) chip(t, { tags: view.tags.filter((x) => x !== t) });

  const tool = (label, onclick) => h('button', { class: 'quiet', disabled: !store.canEdit, onclick }, label);
  return [
    h('div', { class: 'chips' }, chips.length ? chips : h('h2', {}, 'All bookmarks'), h('span', { class: 'total', 'aria-live': 'polite' }, count(results.length))),
    h('div', { class: 'tools' },
      view.folder && [tool('New subfolder', () => editFolder(null, view.folder)), tool('Edit folder', () => editFolder(view.folder))],
      view.category && tool('Edit category', () => editCategory(view.category)),
      view.tags.length === 1 && tool('Edit tag', () => editTag(view.tags[0]))),
  ];
}

function row(b) {
  const { doc } = store;
  const c = byId(doc.categories, b.category);
  const path = folderPath(doc, b.folder);
  const opens = linkKind(b.url) === 'open';
  const date = b.added && !Number.isNaN(Date.parse(b.added)) ? new Date(b.added) : null;
  return h('li', { class: 'row', draggable: store.canEdit && 'true', data: { id: b.id, color: c?.color ?? 'none' } },
    h('i', { class: 'band', title: c?.name ?? 'No category' }),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: selected.has(b.id), 'aria-label': `Select ${b.title}` })),
    h('div', { class: 'text' },
      opens ? h('a', { class: 'title', href: b.url, target: '_blank', rel: 'noopener noreferrer', title: b.url }, b.title)
        : h('span', { class: 'title', title: b.url }, b.title),
      h('div', { class: 'meta' },
        !opens && h('button', { class: 'copy', data: { act: 'copy' }, title: 'Web pages cannot open this kind of address' }, 'Copy address'),
        h('span', { class: 'site' }, site(b.url)),
        path.length > 0 && h('button', { class: 'in', data: { act: 'folder', folder: b.folder }, title: path.join(' › ') }, path.at(-1)),
        b.tags.map((t) => h('button', { class: 'tag', data: { act: 'tag', tag: t } }, t)))),
    date && h('time', { datetime: b.added }, date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })),
    h('button', { class: 'quiet edit', data: { act: 'edit', key: `edit-${b.id}` }, 'aria-label': `Edit ${b.title}`, disabled: !store.canEdit }, 'Edit'));
}

async function listClick(e) {
  const id = e.target.closest('.row')?.dataset.id;
  const b = id && byId(store.doc.bookmarks, id);
  if (!b) return;
  const box = e.target.matches('input[type=checkbox]');
  // Ctrl or Shift works anywhere on the row, links included. A click on the space around the checkbox reaches the checkbox by itself.
  if (box || ((e.ctrlKey || e.metaKey || e.shiftKey) && !e.target.closest('.check'))) {
    if (!box) e.preventDefault();
    const on = box ? e.target.checked : e.shiftKey || !selected.has(id);
    e.target.closest('.row').querySelector('input').checked = on;
    const order = results.map((x) => x.id);
    const [from, to] = [order.indexOf(e.shiftKey && lastChecked ? lastChecked : id), order.indexOf(id)].sort((x, y) => x - y);
    for (const x of order.slice(Math.max(from, 0), to + 1)) if (on) selected.add(x); else selected.delete(x);
    lastChecked = id;
    if (to - from > 0) render(); else $('#bulk').replaceChildren(...bulkBar());
    return;
  }
  const button = e.target.closest('[data-act]');
  if (!button) return;
  const { act, tag, folder } = button.dataset;
  if (act === 'edit') editBookmark(id);
  if (act === 'tag' && !view.tags.includes(tag)) choose(e, 'tags', tag);
  if (act === 'folder' && view.folder !== folder) choose(e, 'folder', folder);
  if (act === 'copy') {
    try { await navigator.clipboard.writeText(b.url); toast('Address copied. Paste it into the address bar.'); } catch { toast('Could not copy. Open Edit to see the address.'); }
  }
}

// ---- dragging bookmarks onto the sidebar ----

function dragStart(e) {
  const id = e.target.closest?.('.row')?.dataset.id;
  if (!id || !store.canEdit) return;
  const ids = selected.has(id) ? [...selected] : [id];
  const dragged = ids.map((x) => byId(store.doc.bookmarks, x));
  // The addresses go along too, so dropping on a tab or in another program still works.
  e.dataTransfer.effectAllowed = 'copyMove';
  e.dataTransfer.setData('text/plain', dragged.map((b) => b.url).join('\n'));
  if (dragged.every((b) => linkKind(b.url) === 'open')) e.dataTransfer.setData('text/uri-list', dragged.map((b) => b.url).join('\r\n'));
  const ghost = h('div', { class: 'ghost' }, ids.length > 1 ? count(ids.length) : dragged[0].title);
  document.body.append(ghost);
  e.dataTransfer.setDragImage(ghost, -12, -12);
  drag = { ids, over: null, since: 0, peeked: new Set() };
  // Changing the page before the browser has taken its picture can cancel the drag.
  setTimeout(() => {
    ghost.remove();
    if (!drag) return;
    for (const el of document.querySelectorAll('.row')) el.classList.toggle('moving', ids.includes(el.dataset.id));
    if (matchMedia('(max-width: 760px)').matches) document.body.classList.add('drawer');
  });
}

/** The folder or category under the pointer. */
function dropTarget(e) {
  const nav = e.target.closest('.branch')?.querySelector('.nav') ?? e.target.closest('.nav');
  const [, type, id] = nav?.dataset.key.match(/^([fc])-(.+)$/) ?? [];
  return type && { key: nav.dataset.key, field: type === 'f' ? 'folder' : 'category', id: id === 'none' ? null : id };
}
function markOver(key) {
  drag.over = key;
  for (const el of document.querySelectorAll('#side .nav')) el.classList.toggle('over', el.dataset.key === key);
}

function dragOver(e) {
  const target = drag && dropTarget(e);
  if (!target) { if (drag?.over) markOver(null); return; }
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  if (drag.over !== target.key) { markOver(target.key); drag.since = Date.now(); return; }
  // Resting on a closed folder opens it. The browser repeats this event while the pointer is still.
  const { doc } = store;
  if (target.field === 'folder' && target.id && Date.now() - drag.since > 600 && !openFolders.has(target.id) && doc.folders.some((f) => f.parent === target.id)) {
    openFolders.add(target.id); drag.peeked.add(target.id);
    $('#side').replaceChildren(...sidebar(doc));
    markOver(target.key);
  }
}
function dragLeave(e) { if (drag && !e.currentTarget.contains(e.relatedTarget)) markOver(null); }

function dropOn(e) {
  const target = drag && dropTarget(e);
  if (!target) return;
  e.preventDefault();
  const { field: key, id } = target;
  const { doc } = store;
  const dragged = drag.ids.map((x) => byId(doc.bookmarks, x)).filter(Boolean);
  const moving = dragged.filter((b) => b[key] !== id);
  endDrag(key === 'folder' && id ? ancestors(doc, id) : []);
  const place = quoted(id ? byId(doc[key === 'folder' ? 'folders' : 'categories'], id)?.name ?? '' : `No ${key}`);
  if (!moving.length) { toast(`Already in ${place}.`); return; }
  selected.clear();
  change(`Move ${moving.length === 1 ? quoted(moving[0].title) : count(moving.length)} to ${place}`, (d) => patchBookmarks(d, moving.map((b) => b.id), { [key]: id }));
}

/** Folders that opened on the way close again, except the ones leading to where the bookmarks went. */
function endDrag(keep = []) {
  if (!drag) return;
  for (const id of drag.peeked) if (!keep.includes(id)) openFolders.delete(id);
  drag = null;
  writeLocal(OPEN_FOLDERS, [...openFolders]);
  document.body.classList.remove('drawer');
  render();
}

function empty(doc) {
  if (results.length) return [];
  if (!store.loaded) return store.error ? [] : [h('p', { class: 'empty' }, 'Loading your bookmarks…')];
  const filtered = view.text || view.folder !== undefined || view.category !== undefined || view.tags.length;
  if (!doc.bookmarks.length) return [h('p', { class: 'empty' }, 'No bookmarks yet. Add one, or put “Save this page” from Settings in your browser bar.')];
  if (!filtered) return [];
  return [h('div', { class: 'empty' }, h('p', {}, view.text ? `Nothing matches ${quoted(view.text)} here.` : 'Nothing here yet.'),
    h('button', { onclick: () => { $('#search').value = ''; go({ text: '', folder: undefined, category: undefined, tags: [] }); } }, 'Show all bookmarks'))];
}

function bulkBar() {
  document.body.classList.toggle('selecting', selected.size > 0);
  if (!selected.size) return [];
  const ids = [...selected];
  const hidden = selected.size - results.filter((b) => selected.has(b.id)).length;
  return [h('div', { class: 'bulk', role: 'region', 'aria-label': 'Selected bookmarks' },
    h('strong', {}, `${selected.size.toLocaleString()} selected`),
    hidden > 0 && h('span', { class: 'hidden' }, hidden === selected.size ? 'none in this list' : `${hidden.toLocaleString()} not in this list`),
    selected.size - hidden < results.length && h('button', { title: 'Ctrl+A', onclick: selectAll }, `Select all ${results.length.toLocaleString()}`),
    h('button', { disabled: !store.canEdit, onclick: () => editMany(ids) }, 'Move or tag'),
    h('button', { class: 'danger', title: 'Delete key', disabled: !store.canEdit, onclick: deleteSelected }, 'Delete'),
    h('button', { title: 'Esc', onclick: () => { selected.clear(); render(); } }, 'Clear'))];
}

function selectAll() { for (const b of results) selected.add(b.id); render(); }
function deleteSelected() {
  const ids = [...selected];
  if (change(`Delete ${count(ids.length)}`, (d) => removeBookmarks(d, ids))) selected.clear();
}

// ---- changing things ----

function change(label, fn) {
  if (!store.canEdit) { toast('Editing is off until this device is back in touch with GitHub.'); return false; }
  typedLast = false;
  if (store.change(label, fn)) toast(label, true);
  return true;
}
const setSetting = (key, value, label) => change(label, (d) => ({ ...d, settings: { ...d.settings, [key]: value } }));
const undo = () => step('undo', 'Undone');
const redo = () => step('redo', 'Redone');
function step(which, done) {
  const label = store[which]();
  toast(label ? `${done}: ${label}` : store.canEdit ? `Nothing to ${which}.` : 'Editing is off until this device is back in touch with GitHub.');
}

let toastTimer;
function toast(text, canUndo = false) {
  const el = $('#toast');
  el.replaceChildren(h('span', {}, text), canUndo && store.canUndo ? h('button', { onclick: undo }, 'Undo') : '');
  el.hidePopover(); // reopening puts it above any dialog
  el.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidePopover(); }, 7000);
}

// ---- dialogs ----

/** onsave returns an error message to keep the dialog open, or nothing to close it. */
function dialog({ title, body, save = 'Save', onsave, remove, onremove, removeAll, onremoveAll }) {
  const error = h('p', { class: 'error', role: 'alert' });
  const close = () => el.close();
  const el = h('dialog', { 'aria-label': title, onclose: () => el.remove() },
    h('form', { novalidate: true, onsubmit: (e) => { e.preventDefault(); const problem = onsave?.(); if (problem) error.textContent = problem; else close(); } },
      h('h2', {}, title), body, error,
      h('div', { class: 'actions' },
        onsave && h('button', { class: 'primary' }, save),
        h('button', { type: 'button', onclick: close }, onsave ? 'Cancel' : 'Close'),
        h('div', { class: 'removes' }, [[remove, onremove], [removeAll, onremoveAll]].map(([label, fn]) => label && h('button', { type: 'button', class: 'danger', onclick: () => { fn(); close(); } }, label))))));
  document.body.append(el);
  el.showModal();
  return el;
}

function folderSelect(value, { exclude = new Set(), first = [['', 'No folder']] } = {}) {
  const { folders } = store.doc;
  const children = Map.groupBy([...folders].sort((a, b) => compareNames(a.name, b.name)), (f) => f.parent);
  const options = first.map(([v, name]) => h('option', { value: v }, name));
  const add = (parent, depth) => {
    for (const f of children.get(parent) ?? []) {
      if (exclude.has(f.id)) continue;
      options.push(h('option', { value: f.id }, `${'\u2003'.repeat(depth)}${f.name}`));
      add(f.id, depth + 1);
    }
  };
  add(null, 0);
  const el = h('select', {}, options);
  el.value = value ?? '';
  return el;
}
function categorySelect(value, first = [['', 'No category']]) {
  const el = h('select', {}, [...first, ...store.doc.categories.map((c) => [c.id, c.name])].map(([v, name]) => h('option', { value: v }, name)));
  el.value = value ?? '';
  return el;
}
const splitTags = (text) => cleanTags(text.split(','));

/** A comma-separated input with the existing tags as one-tap suggestions. */
function tagInput(tags = [], from = store.doc.bookmarks) {
  const tally = new Map();
  for (const b of from) for (const t of b.tags) tally.set(t, (tally.get(t) ?? 0) + 1);
  const known = [...tally].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  const input = h('input', { value: tags.join(', '), autocomplete: 'off', autocapitalize: 'none', placeholder: 'Separate with commas' });
  const box = h('div', { class: 'tags' });
  const update = () => {
    const parts = input.value.split(',');
    const typed = parts.at(-1).trim().toLowerCase();
    const have = splitTags(input.value);
    const exact = have.map((t) => t.toLowerCase()).includes(typed) && known.some((t) => t.toLowerCase() === typed);
    box.replaceChildren(...known.filter((t) => !have.includes(t) && (exact || t.toLowerCase().includes(typed))).slice(0, 12).map((t) => h('button', {
      type: 'button', class: 'tag',
      onclick: () => { input.value = [...cleanTags(exact ? parts : parts.slice(0, -1)), t].join(', ') + ', '; update(); input.focus(); },
    }, t)));
  };
  input.addEventListener('input', update);
  update();
  return { input, box, value: () => splitTags(input.value) };
}

function editBookmark(id, preset = {}, done) {
  const old = id ? byId(store.doc.bookmarks, id) : null;
  if (id && !old) return;
  const from = old ?? { title: '', url: '', folder: view.folder ?? null, category: view.category ?? null, tags: view.tags, note: '', ...preset };
  const url = h('input', { type: 'text', inputmode: 'url', value: from.url, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' });
  const title = h('input', { value: from.titlePending ? '' : from.title, autocomplete: 'off', placeholder: 'Leave empty to use the page’s title' });
  const folder = folderSelect(from.folder);
  const category = categorySelect(from.category);
  const tags = tagInput(from.tags);
  const note = h('textarea', { rows: 2, value: from.note ?? '' });
  const hint = h('small', { role: 'status' });
  const address = () => { const v = url.value.trim(); return !v || /^[a-z][a-z0-9+.-]*:/i.test(v) && !/^[^/:]+\.[^/:]+:\d/.test(v) ? v : `https://${v}`; };
  const twin = () => { const k = urlKey(address()); return k && store.doc.bookmarks.find((b) => b.id !== id && urlKey(b.url) === k); };
  const check = () => { const t = address() && twin(); hint.textContent = t ? `Already saved as ${quoted(t.title)}${t.folder ? ` in ${folderPath(store.doc, t.folder).join(' › ')}` : ''}.` : ''; };
  url.addEventListener('input', check); check();

  const el = dialog({
    title: old ? 'Edit bookmark' : 'Add bookmark',
    save: old ? 'Save changes' : 'Add bookmark',
    body: [h('label', { class: 'field' }, h('span', {}, 'Address'), url, hint), field('Title', title),
      h('div', { class: 'pair' }, field('Folder', folder), field('Category', category)),
      h('div', { class: 'field' }, h('label', {}, h('span', {}, 'Tags'), tags.input), tags.box), field('Note', note)],
    onsave: () => {
      const v = address();
      if (!v) return 'Enter an address.';
      try { new URL(v); } catch { return 'That address is not complete. It should look like https://example.com.'; }
      // Without a title the address stands in until the data repo has looked up the real one.
      const titlePending = !title.value.trim() && /^https?:/i.test(v) ? true : undefined;
      if (titlePending) titlesUntil = Date.now() + 5 * 60_000;
      const next = { title: title.value.trim() || v, titlePending, url: v, folder: folder.value || null, category: category.value || null, tags: tags.value(), note: note.value.trim() };
      if (!next.note && !old?.note) delete next.note;
      let ok;
      if (old) {
        // Send only what was changed here, so edits from another device to the other fields survive.
        const patch = Object.fromEntries(Object.entries(next).filter(([k, x]) => JSON.stringify(x) !== JSON.stringify(old[k])));
        if (!Object.keys(patch).length) return undefined;
        ok = change(`Edit ${quoted(next.title)}`, (d) => saveItem(d, 'bookmarks', { ...(byId(d.bookmarks, id) ? { id } : old), ...patch }));
      } else {
        ok = change(`Add ${quoted(next.title)}`, (d) => saveItem(d, 'bookmarks', { id: newId(), ...next, added: new Date().toISOString().replace(/\.\d+Z/, 'Z') }));
      }
      if (!ok) return 'Not saved: this device is offline or needs a new access key.';
      done?.();
      return undefined;
    },
    remove: old && 'Delete bookmark',
    onremove: () => change(`Delete ${quoted(old.title)}`, (d) => removeBookmarks(d, [id])),
  });
  if (!old && !from.url) url.focus(); else title.focus();
  return el;
}

function editMany(ids) {
  const keep = ['keep', 'Leave as it is'];
  const folder = folderSelect('keep', { first: [keep, ['', 'No folder']] });
  const category = categorySelect('keep', [keep, ['', 'No category']]);
  const add = tagInput();
  const drop = tagInput([], store.doc.bookmarks.filter((b) => ids.includes(b.id)));
  dialog({
    title: `Edit ${count(ids.length)}`,
    save: 'Save changes',
    body: [h('div', { class: 'pair' }, field('Folder', folder), field('Category', category)),
      h('div', { class: 'field' }, h('label', {}, h('span', {}, 'Add tags'), add.input), add.box),
      h('div', { class: 'field' }, h('label', {}, h('span', {}, 'Remove tags'), drop.input), drop.box)],
    onsave: () => {
      const pick = (el) => (el.value === 'keep' ? undefined : el.value || null);
      const patch = { folder: pick(folder), category: pick(category), addTags: add.value(), removeTags: drop.value() };
      if (patch.folder === undefined && patch.category === undefined && !patch.addTags.length && !patch.removeTags.length) return 'Choose something to change.';
      selected.clear();
      change(`Edit ${count(ids.length)}`, (d) => patchBookmarks(d, ids, patch));
      return undefined;
    },
  });
}

function editFolder(id, parent = null) {
  const old = id ? byId(store.doc.folders, id) : null;
  const name = h('input', { value: old?.name ?? '', autocomplete: 'off' });
  const below = old ? descendants(store.doc, id) : new Set();
  const inIt = store.doc.bookmarks.filter((b) => below.has(b.folder)).length;
  const leave = () => { if (view.folder === undefined && old.parent) go({ folder: old.parent }); };
  const contents = [inIt > 0 && count(inIt), below.size > 1 && count(below.size - 1, 'subfolder')].filter(Boolean).join(' and ');
  const inside = folderSelect(old ? old.parent : parent, { first: [['', 'Top level']], exclude: below });
  dialog({
    title: old ? 'Edit folder' : 'New folder',
    save: old ? 'Save changes' : 'Create folder',
    body: [field('Name', name), field('Inside', inside)],
    onsave: () => {
      const n = name.value.trim();
      if (!n) return 'Give the folder a name.';
      const item = { id: id ?? newId(), name: n, parent: inside.value || null };
      if (item.parent) { openFolders.add(item.parent); writeLocal(OPEN_FOLDERS, [...openFolders]); }
      change(old ? `Edit folder ${quoted(n)}` : `Create folder ${quoted(n)}`, (d) => saveItem(d, 'folders', item));
      return undefined;
    },
    remove: old && (contents ? 'Delete folder, keep contents' : 'Delete folder'),
    onremove: () => { if (change(`Delete folder ${quoted(old.name)}${contents && ', keep its contents'}`, (d) => removeFolder(d, id))) leave(); },
    removeAll: contents && `Delete folder with ${contents}`,
    onremoveAll: () => { if (change(`Delete folder ${quoted(old.name)} with ${contents}`, (d) => removeFolderWithContents(d, id))) leave(); },
  });
  name.focus();
}

function editCategory(id) {
  const old = id ? byId(store.doc.categories, id) : null;
  const used = new Set(store.doc.categories.map((c) => c.color));
  const chosen = old?.color ?? COLORS.find((c) => !used.has(c)) ?? 'grey';
  const name = h('input', { value: old?.name ?? '', autocomplete: 'off' });
  const swatches = h('fieldset', { class: 'swatches' }, h('legend', {}, 'Colour'),
    COLORS.map((c) => h('label', { data: { color: c }, title: c }, h('input', { type: 'radio', name: 'color', value: c, checked: c === chosen, 'aria-label': c }), h('i', { class: 'band' }))));
  dialog({
    title: old ? 'Edit category' : 'New category',
    save: old ? 'Save changes' : 'Create category',
    body: [field('Name', name), swatches],
    onsave: () => {
      const n = name.value.trim();
      if (!n) return 'Give the category a name.';
      change(old ? `Edit category ${quoted(n)}` : `Create category ${quoted(n)}`, (d) => saveItem(d, 'categories', { id: id ?? newId(), name: n, color: swatches.querySelector(':checked').value }));
      return undefined;
    },
    remove: old && 'Delete category',
    onremove: () => change(`Delete category ${quoted(old.name)}, keep its bookmarks`, (d) => removeCategory(d, id)),
  });
  name.focus();
}

function editTag(tag) {
  const name = h('input', { value: tag, autocomplete: 'off', autocapitalize: 'none' });
  dialog({
    title: 'Edit tag',
    save: 'Rename tag',
    body: field('Name', name, 'Using the name of another tag combines the two.'),
    onsave: () => {
      const n = name.value.trim();
      if (!n || n.includes(',')) return 'Enter a name without commas.';
      if (n !== tag) { change(`Rename tag ${quoted(tag)} to ${quoted(n)}`, (d) => renameTag(d, tag, n)); go({ tags: [n] }); }
      return undefined;
    },
    remove: 'Delete tag',
    onremove: () => change(`Delete tag ${quoted(tag)}, keep its bookmarks`, (d) => renameTag(d, tag, null)),
  });
}

function showSettings() {
  const { theme } = store.doc.settings;
  const select = h('select', { disabled: !store.canEdit, onchange: () => setSetting('theme', select.value, 'Change appearance') },
    [['auto', 'Match this device'], ['light', 'Light'], ['dark', 'Dark']].map(([v, n]) => h('option', { value: v }, n)));
  select.value = theme;
  const page = location.href.split(/[?#]/)[0];
  const script = `javascript:(()=>{window.open('${page}#add='+encodeURIComponent(JSON.stringify([location.href,document.title])),'_blank','width=560,height=720')})()`;
  const el = dialog({
    title: 'Settings',
    body: [
      field('Appearance', select, 'Saved in your file, so it applies on every device.'),
      h('div', { class: 'field' }, h('span', {}, 'Save this page'),
        h('small', {}, 'Drag this button to your bookmarks bar. Click it on any page to save that page here.'),
        h('a', { class: 'bookmarklet', href: script, onclick: (e) => { e.preventDefault(); toast('Drag this button to your bookmarks bar instead of clicking it.'); } }, 'Save this page')),
      h('div', { class: 'field' }, h('span', {}, 'Keyboard'),
        h('small', {}, 'Ctrl+click selects a bookmark, Shift+click selects a range, and Ctrl+A selects everything in the list. Ctrl+Z undoes, Ctrl+Y redoes. Delete removes what is selected, Esc clears the selection, and / jumps to search. In the sidebar, Shift+click a folder, category or tag to combine it with what is showing.')),
      h('div', { class: 'field' }, h('span', {}, 'This device'),
        h('small', {}, `Connected to bookmarks.json in ${store.remote.name}.`),
        h('div', { class: 'actions' },
          h('button', { type: 'button', onclick: () => { el.close(); showConnect(); } }, 'Change access key'),
          h('button', {
            type: 'button', class: 'danger',
            onclick: () => {
              if (store.dirty) { toast('Wait for your last changes to be saved first.'); return; }
              localStorage.removeItem(CONNECTION); localStorage.removeItem(store.cacheKey);
              el.close(); store = null; location.reload();
            },
          }, 'Disconnect this device'))),
    ],
  });
}

// ---- "Save this page" ----

function quickAdd() {
  if (!store || !location.hash.startsWith('#add=')) return;
  let url, title;
  try { [url, title] = JSON.parse(decodeURIComponent(location.hash.slice(5))).map(String); } catch { return; } finally { history.replaceState(null, '', location.pathname); }
  const open = () => {
    if (!store.loaded || (!store.canEdit && store.status === 'syncing')) return false;
    const twin = store.doc.bookmarks.find((b) => urlKey(b.url) === urlKey(url));
    const finish = async () => { await store.sync(); if (!store.dirty && !store.error) setTimeout(() => window.close(), 600); };
    if (twin) { editBookmark(twin.id, {}, finish); toast('Already saved. You can change it here.'); } else editBookmark(null, { url, title }, finish);
    return true;
  };
  if (open()) return;
  const wait = () => { if (open()) store.removeEventListener('change', wait); };
  store.addEventListener('change', wait);
}

// ---- go: last, once everything above exists ----

const saved = readLocal(CONNECTION, null);
if (saved) start(new Store({ remote: new GitHubFile({ ...saved, api: API }), storage: localStorage }));
else showConnect();
