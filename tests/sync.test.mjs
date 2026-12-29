import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHubFile, Store } from '../src/sync.js';
import { emptyDoc, parseDoc, serializeDoc, saveItem, removeBookmarks } from '../src/model.js';
import { MockGitHub, TEST_KEY } from '../dev/mock-github.mjs';

const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
const bm = (id, extra) => ({ id, title: id, url: `https://${id}.x`, folder: null, category: null, tags: [], added: '', ...extra });
const add = (id, extra) => (d) => saveItem(d, 'bookmarks', bm(id, extra));
const seed = (...list) => serializeDoc(list.reduce((d, id) => add(id)(d), emptyDoc()));
const device = (gh, storage = mem(), token = TEST_KEY) =>
  new Store({ storage, delay: 1e6, wait: async () => {}, remote: new GitHubFile({ owner: 'o', repo: 'r', token, api: 'https://api.test', fetch: gh.fetch }) });
const inFile = (gh) => parseDoc(gh.text).bookmarks.map((b) => b.id).sort().join('');

test('reads the file, saves an edit with a readable message', async () => {
  const gh = new MockGitHub(seed('a')); const s = device(gh);
  await s.sync(); assert.equal(s.doc.bookmarks.length, 1);
  s.change('Add “b”', add('b', { title: 'Žltý kôň 🐎' })); await s.sync();
  assert.equal(inFile(gh), 'ab');
  assert.equal(parseDoc(gh.text).bookmarks[1].title, 'Žltý kôň 🐎');
  assert.deepEqual(gh.messages, ['Add “b”']);
  assert.equal(s.status, 'saved');
});
test('reads files over 1 MB', async () => {
  const gh = new MockGitHub(serializeDoc(add('a', { note: 'x'.repeat(1.2e6) })(emptyDoc()))); const s = device(gh);
  await s.sync(); assert.equal(s.doc.bookmarks[0].note.length, 1.2e6);
});
test('two devices saving at once keep both edits', async () => {
  const gh = new MockGitHub(seed('a')); const one = device(gh); const two = device(gh);
  await one.sync(); await two.sync();
  one.change('1', add('b')); two.change('2', add('c'));
  await one.sync(); await two.sync(); assert.equal(inFile(gh), 'abc');
  await one.sync(); assert.equal(one.doc.bookmarks.length, 3);
});
test('an edit made while a save is running is not lost', async () => {
  const gh = new MockGitHub(seed('a')); const s = device(gh); await s.sync();
  s.change('1', add('b'));
  gh.beforeWrite = () => { gh.beforeWrite = null; s.change('2', add('c')); };
  await s.sync(); await s.sync();
  assert.equal(inFile(gh), 'abc'); assert.equal(s.doc.bookmarks.length, 3);
});
test('an old copy returned just after a save does not revert the edit', async () => {
  const gh = new MockGitHub(seed('a')); const s = device(gh); await s.sync();
  const old = gh.text; s.change('1', add('b')); await s.sync();
  gh.stale = old; await s.sync();
  assert.equal(s.doc.bookmarks.length, 2); gh.stale = null; assert.equal(inFile(gh), 'ab');
});
test('offline: opens from the stored copy, refuses edits, recovers', async () => {
  const gh = new MockGitHub(seed('a')); const storage = mem(); await device(gh, storage).sync();
  gh.offline = true; const s = device(gh, storage);
  assert.equal(s.doc.bookmarks.length, 1);
  await s.sync(); assert.equal(s.status, 'offline'); assert.equal(s.canEdit, false);
  assert.equal(s.change('x', add('b')), false); assert.equal(s.doc.bookmarks.length, 1);
  gh.offline = false; await s.sync(); assert.equal(s.canEdit, true);
});
test('an edit caught by a lost connection is kept across a restart and sent later', async () => {
  const gh = new MockGitHub(seed('a')); const storage = mem(); const s = device(gh, storage); await s.sync();
  s.change('Add', add('b')); gh.offline = true; await s.sync(); assert.equal(s.dirty, true);
  gh.offline = false; const again = device(gh, storage); assert.equal(again.dirty, true);
  await again.sync(); assert.equal(inFile(gh), 'ab'); assert.equal(again.dirty, false);
});
test('a save whose reply was lost is not applied twice', async () => {
  const gh = new MockGitHub(seed('a')); const s = device(gh); await s.sync();
  s.change('Add', add('b')); gh.dropReply = true; await s.sync(); await s.sync();
  assert.equal(inFile(gh), 'ab'); assert.equal(s.dirty, false);
});
test('a broken file is reported and never overwritten', async () => {
  const gh = new MockGitHub('{"bookmarks": ['); const s = device(gh); await s.sync();
  assert.equal(s.status, 'error'); assert.match(s.error.message, /not valid/); assert.equal(s.canEdit, false);
  assert.equal(s.change('x', add('b')), false); await s.sync(); assert.equal(gh.text, '{"bookmarks": [');
});
test('a file broken after loading is not overwritten by a pending edit', async () => {
  const gh = new MockGitHub(seed('a')); const s = device(gh); await s.sync();
  s.change('Add', add('b')); gh.text = 'oops'; await s.sync();
  assert.equal(gh.text, 'oops'); assert.equal(s.status, 'error'); assert.equal(s.dirty, true);
});
test('a rejected key is reported and keeps the pending edit', async () => {
  const gh = new MockGitHub(seed('a')); const storage = mem(); const s = device(gh, storage); await s.sync();
  s.change('Add', add('b')); const bad = device(gh, storage, 'expired'); await bad.sync();
  assert.equal(bad.error.kind, 'key'); assert.equal(bad.dirty, true);
});
test('an empty repo starts a new file on the first edit', async () => {
  const gh = new MockGitHub(null); const s = device(gh); await s.sync();
  assert.equal(s.canEdit, true); assert.equal(gh.text, null);
  s.change('Add', add('a')); await s.sync(); assert.equal(inFile(gh), 'a');
});
test('undo reverses the last change and keeps edits from elsewhere', async () => {
  const gh = new MockGitHub(seed('a')); const one = device(gh); const two = device(gh); await one.sync(); await two.sync();
  one.change('Delete “a”', (d) => removeBookmarks(d, ['a'])); await one.sync();
  await two.sync(); two.change('Add', add('b')); await two.sync(); await one.sync();
  assert.equal(one.undo(), 'Delete “a”'); await one.sync(); assert.equal(inFile(gh), 'ab');
  assert.equal(one.undo(), null);
});
test('works when browser storage is full', async () => {
  const gh = new MockGitHub(seed('a')); const s = device(gh, { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem() {} });
  await s.sync(); s.change('Add', add('b')); await s.sync(); assert.equal(inFile(gh), 'ab');
});
