// The add-on's own page: what the sync is doing, the list to approve, the backup, and the shortcut.
const saved = chrome.storage.local;
const send = (type, more) => chrome.runtime.sendMessage({ type, ...more });
const h = (tag, props = {}, ...children) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (v !== false) el.setAttribute(k, v === true ? '' : v);
  el.append(...children.flat().filter((c) => c || c === 0));
  return el;
};
const time = (at) => new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

/** The browser's usual bookmarks file, which Brave can import again. */
function backupHtml(tree) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const list = (nodes) => `<DL><p>\n${nodes.map((n) => (n.url === undefined
    ? `<DT><H3${n.folderType === 'bookmarks-bar' || n.id === '1' ? ' PERSONAL_TOOLBAR_FOLDER="true"' : ''}>${esc(n.title)}</H3>\n${list(n.children ?? [])}`
    : `<DT><A HREF="${esc(n.url)}" ADD_DATE="${Math.floor((n.dateAdded ?? 0) / 1000)}">${esc(n.title)}</A>\n`)).join('')}</DL><p>\n`;
  return `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n${list(tree[0].children)}`;
}
function download(tree, at) {
  const url = URL.createObjectURL(new Blob([backupHtml(tree)], { type: 'text/html' }));
  h('a', { href: url, download: `brave-bookmarks-${new Date(at).toISOString().slice(0, 16).replace(/[T:]/g, '-')}.html` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function review({ key, groups, first, outdated }) {
  const removed = groups.filter((g) => g.side === 'Brave' && g.title === 'Bookmarks removed').reduce((n, g) => n + g.lines.length, 0);
  const approve = h('button', {
    class: 'primary',
    onclick: async () => {
      approve.disabled = true; approve.textContent = 'Syncing…';
      download(await chrome.bookmarks.getTree(), Date.now());
      await send('approve', { key });
      render();
    },
  }, removed ? `Save a backup, then sync and remove ${removed.toLocaleString()} from Brave` : 'Save a backup, then sync');
  return [
    h('p', { class: 'state' }, outdated ? 'Something changed since you looked. Nothing was synced; here is the new list.' : first ? 'Ready for the first sync. Nothing has been changed yet.' : 'This would remove a large share of your bookmarks, so it is waiting for you.'),
    h('p', {}, 'Open each line to see exactly what would change. If Brave Sync is on, changes in Brave also reach your other devices with Brave.'),
    ['Brave', 'The app'].map((side) => {
      const mine = groups.filter((g) => g.side === side);
      return mine.length > 0 && [h('h3', {}, side), ...mine.map((g) => h('details', {}, h('summary', {}, `${g.title}: ${g.lines.length.toLocaleString()}`), h('ul', {}, g.lines.map((l) => h('li', {}, l)))))];
    }).flat(),
    h('div', { class: 'actions' }, approve, h('button', { onclick: () => send('now') }, 'Check again')),
  ];
}

async function render() {
  const { status = { kind: 'connect' }, connection, paused, backup } = await saved.get(['status', 'connection', 'paused', 'backup']);
  const shortcut = (await chrome.commands.getAll()).find((c) => c.name === '_execute_action')?.shortcut;
  const app = h('a', { class: 'button', href: '../index.html' }, connection ? 'Open my bookmarks' : 'Connect to your bookmarks');
  const pause = connection && h('button', { onclick: () => saved.set({ paused: !paused }) }, paused ? 'Resume syncing' : 'Pause syncing');
  const now = h('button', { onclick: () => send('now') }, 'Sync now');
  const states = {
    connect: () => [h('p', { class: 'state' }, 'Not connected yet.'), h('p', {}, 'Connect with an access key first, then come back here to see what would change.'), h('div', { class: 'actions' }, app)],
    paused: () => [h('p', { class: 'state' }, 'Paused. Changes are not being copied.'), h('div', { class: 'actions' }, pause, app)],
    working: () => [h('p', { class: 'state' }, 'Syncing…')],
    review: () => [...review(status), h('div', { class: 'actions' }, pause, app)],
    ok: () => [
      h('p', { class: 'state' }, 'Brave and the app are in step.'),
      h('p', {}, `Checked ${time(status.at)}.${status.changed ? ` Last change copied ${time(status.changed)}.` : ''}`),
      status.problems?.length > 0 && h('div', { class: 'error' }, h('p', {}, 'Brave could not take these:'), h('ul', {}, status.problems.map((x) => h('li', {}, x)))),
      h('div', { class: 'actions' }, now, pause, app)],
    error: () => [h('p', { class: 'state error' }, 'Syncing has stopped.'), h('p', {}, status.message), h('div', { class: 'actions' }, now, pause, app)],
  };
  document.querySelector('main').replaceChildren(...[
    h('h1', {}, 'Sync with Brave'),
    ...states[!connection ? 'connect' : status.kind === 'connect' ? 'working' : status.kind](),
    h('h2', {}, 'Ctrl+D'),
    shortcut
      ? h('p', {}, `${shortcut} saves the page you are on.`)
      : [h('p', {}, 'Brave keeps Ctrl+D for itself until you hand it over. On the page below, find “Bookmarks”, click the pencil next to “Activate the extension” and press Ctrl+D.'),
        h('div', { class: 'actions' }, h('button', { onclick: () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }) }, 'Set the shortcut'))],
    backup && [h('h2', {}, 'Backup'), h('p', {}, `Brave’s bookmarks as they were on ${time(backup.at)}, before the last large sync. To go back: pause syncing, then import the file in Brave.`),
      h('div', { class: 'actions' }, h('button', { onclick: () => download(backup.tree, backup.at) }, 'Download backup'))],
  ].flat().filter(Boolean));
}

saved.onChanged.addListener(render);
addEventListener('focus', render); // the shortcut may have been set meanwhile
render();
