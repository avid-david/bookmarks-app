// Runs in the background: keeps Brave's bookmarks and bookmarks.json in step.
import { GitHubFile, SyncError } from '../src/sync.js';
import { parseDoc, serializeDoc } from '../src/model.js';
import { applyToApp, applyToBrave, describe, inBraveOrder, plan, removesALot, stateFromImport } from './brave.js';

const saved = chrome.storage.local;
let running = null, again = false, timer;

const digest = async (value) => {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
};

/** status.kind: connect | paused | working | review | ok | error */
async function report(kind, more = {}) {
  await saved.set({ status: { kind, at: Date.now(), ...more } });
  await chrome.action.setBadgeText({ text: kind === 'review' || kind === 'error' ? '!' : '' });
}

function sync(approved) {
  if (running) { if (approved) return running.then(() => sync(approved)); again = true; return running; }
  running = run(approved)
    .catch((e) => (e.kind === 'offline' || e.kind === 'busy' ? undefined : report('error', { message: e.message })))
    .finally(() => { running = null; if (again) { again = false; soon(); } });
  return running;
}
function soon() { clearTimeout(timer); timer = setTimeout(() => sync(), 2000); }

async function run(approved) {
  const { connection, paused, status, ...stored } = await saved.get(['connection', 'state', 'repo', 'paused', 'status']);
  if (!connection) return report('connect');
  if (paused) return report('paused');
  const file = new GitHubFile(connection);
  const state = stored.repo === file.name ? stored.state : null; // another repo starts afresh
  for (let attempt = 1; ; attempt++) {
    const read = await file.read();
    if (!read) throw new SyncError('missing', 'There is no bookmarks.json in the repo yet.');
    const doc = parseDoc(read.text);
    const tree = await chrome.bookmarks.getTree();
    const base = state ?? await fromImport(file, tree);
    const p = plan(doc, tree, base);

    // Nothing is changed on either side before a first or an unusually large clean-up has been seen and approved.
    const changes = p.app.length + p.brave.length;
    if (changes && (!state || removesALot(p))) {
      const groups = describe(p, doc);
      const key = await digest(groups);
      if (approved !== key) return !approved && status?.kind === 'review' && status.key === key ? undefined : report('review', { key, groups, first: !state, outdated: !!approved });
      await saved.set({ backup: { at: Date.now(), tree } });
    }
    if (changes) await report('working');
    if (!state) await saved.set({ state: base, repo: file.name }); // so that an interrupted first sync carries on with the same rules

    // Once there is nothing else to do, take over the order Brave shows them in.
    const next = changes || !state ? applyToApp(doc, p.app) : inBraveOrder(doc, tree, state);
    if (next !== doc) {
      try { await file.write(serializeDoc(next), read.sha, changes ? 'Sync from Brave' : 'Order as in Brave'); } catch (e) {
        if (!state) await saved.remove('state');
        if (e.kind === 'conflict' && attempt < 5) continue;
        throw e; // Brave has not been touched
      }
    }
    const done = await applyToBrave(chrome.bookmarks, p, next);
    if (changes || !state || JSON.stringify(done.state) !== JSON.stringify(state)) await saved.set({ state: done.state, repo: file.name });
    if (changes || !state) again = true;
    const problems = done.problems.length ? done.problems : changes ? [] : status?.problems ?? [];
    return report('ok', { changed: changes ? Date.now() : status?.changed, problems });
  }
}

async function fromImport(file, tree) {
  const first = await file.readFirst();
  let doc = null;
  try { doc = first && parseDoc(first.text); } catch { /* not a bookmarks file yet: combine both sides */ }
  return stateFromImport(doc, tree);
}

for (const event of ['onCreated', 'onRemoved', 'onChanged', 'onMoved']) chrome.bookmarks[event].addListener(() => { if (running) again = true; else soon(); });
chrome.alarms.onAlarm.addListener(() => sync());
const wake = () => { chrome.alarms.create('sync', { periodInMinutes: 0.5 }); sync(); };
chrome.runtime.onStartup.addListener(wake);
chrome.runtime.onInstalled.addListener(({ reason }) => { wake(); if (reason === 'install') chrome.runtime.openOptionsPage(); });
saved.onChanged.addListener((c) => { if ('connection' in c || 'paused' in c) soon(); });

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message.type === 'sync') soon();
  if (message.type === 'now') sync().then(() => reply(true));
  if (message.type === 'approve') sync(message.key).then(() => reply(true));
  return message.type !== 'sync';
});
