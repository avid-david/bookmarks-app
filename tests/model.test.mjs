import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyDoc, normalize, parseDoc, serializeDoc, linkKind, urlKey, folderPath, descendants, query,
  saveItem, removeBookmarks, patchBookmarks, removeFolder, removeFolderWithContents, removeCategory, renameTag,
} from '../src/model.js';

const doc = () => parseDoc(JSON.stringify({
  version: 1,
  settings: { sort: 'title' },
  categories: [{ id: 'c1', name: 'Electronics', color: 'green' }],
  folders: [
    { id: 'f1', name: 'Lighting/Sound', parent: null },
    { id: 'f2', name: 'DMX', parent: 'f1' },
    { id: 'f3', name: 'Shops', parent: null },
  ],
  bookmarks: [
    { id: 'a', title: 'Káričky pre deti', url: 'https://www.toys.sk/x', folder: 'f3', category: null, tags: ['shop'], added: '2024-01-01T00:00:00Z' },
    { id: 'b', title: 'DMX guide', url: 'https://example.com/dmx', folder: 'f2', category: 'c1', tags: ['Guide', 'light'], added: '2025-01-01T00:00:00Z' },
    { id: 'c', title: 'Flags', url: 'chrome://flags', folder: null, category: null, tags: [], added: '2023-01-01T00:00:00Z' },
  ],
}));
const ids = (list) => list.map((b) => b.id).join('');

test('search ignores accents and case, and needs every word', () => {
  assert.equal(ids(query(doc(), { text: 'karicky' })), 'a');
  assert.equal(ids(query(doc(), { text: 'KÁRIČKY deti' })), 'a');
  assert.equal(ids(query(doc(), { text: 'karicky dmx' })), '');
});
test('search covers address, folder, category and tags', () => {
  assert.equal(ids(query(doc(), { text: 'toys.sk' })), 'a');
  assert.equal(ids(query(doc(), { text: 'lighting' })), 'b');
  assert.equal(ids(query(doc(), { text: 'electronics' })), 'b');
  assert.equal(ids(query(doc(), { text: 'guide light' })), 'b');
});
test('filters combine; a folder includes its subfolders; null means none', () => {
  assert.equal(ids(query(doc(), { folder: 'f1' })), 'b');
  assert.equal(ids(query(doc(), { folder: null })), 'c');
  assert.equal(ids(query(doc(), { category: 'c1', tags: ['light'] })), 'b');
  assert.equal(ids(query(doc(), { category: 'c1', tags: ['shop'] })), '');
});
test('sorts by title, date and site', () => {
  assert.equal(ids(query(doc(), { sort: 'title' })), 'bca');
  assert.equal(ids(query(doc(), { sort: 'added-desc' })), 'bac');
  assert.equal(ids(query(doc(), { sort: 'added-asc' })), 'cab');
  assert.equal(ids(query(doc(), { sort: 'site' })), 'cba');
  assert.equal(ids(query(doc(), { sort: 'title-desc' })), 'acb');
  assert.equal(ids(query(doc(), { sort: 'site-desc' })), 'abc');
});
test('only safe schemes become links', () => {
  assert.equal(linkKind('https://a.b'), 'open');
  for (const u of ['javascript:alert(1)', ' JavaScript:alert(1)', 'java\nscript:alert(1)', 'data:text/html,x', 'chrome://flags', 'nonsense']) assert.equal(linkKind(u), 'copy', u);
});
test('urlKey treats trivially different addresses as the same', () => {
  assert.equal(urlKey('http://www.Example.com/a/'), urlKey('https://example.com/a'));
  assert.notEqual(urlKey('https://example.com/?id=1'), urlKey('https://example.com/?id=2'));
  assert.notEqual(urlKey('https://example.com/#/one'), urlKey('https://example.com/#/two'));
});
test('folder names may contain slashes', () => {
  assert.deepEqual(folderPath(doc(), 'f2'), ['Lighting/Sound', 'DMX']);
  assert.deepEqual([...descendants(doc(), 'f1')], ['f1', 'f2']);
});
test('file survives a round trip, one bookmark per line, unknown fields kept', () => {
  const d = saveItem(doc(), 'bookmarks', { id: 'a', custom: 1 });
  const text = serializeDoc(d);
  assert.deepEqual(parseDoc(text), d);
  assert.equal(text.split('\n').filter((l) => l.includes('"url"')).length, 3);
  assert.match(text, /"custom": ?1/);
  assert.deepEqual(parseDoc(serializeDoc(emptyDoc())), emptyDoc());
});
test('hand-edited files are repaired where safe and refused where not', () => {
  const d = parseDoc('\uFEFF{"bookmarks":[{"url":"https://x.y","folder":"gone","tags":["a","a"," "]},{"title":"no address"}],"folders":[{"id":"p","name":"P","parent":"q"},{"id":"q","name":"Q","parent":"p"}]}');
  assert.equal(d.bookmarks.length, 1);
  assert.equal(d.bookmarks[0].title, 'https://x.y');
  assert.equal(d.bookmarks[0].folder, null);
  assert.deepEqual(d.bookmarks[0].tags, ['a']);
  assert.ok(d.bookmarks[0].id);
  assert.ok(d.folders.some((f) => f.parent === null), 'folder loop is broken');
  assert.throws(() => parseDoc('{"bookmarks": ['), /not valid/);
  assert.throws(() => parseDoc('[]'), /not a bookmarks file/);
  assert.throws(() => parseDoc('{"version":99,"bookmarks":[]}'), /newer version/);
});
test('duplicate ids in a hand-edited file do not hide a bookmark', () => {
  const d = parseDoc('{"bookmarks":[{"id":"x","url":"https://a.a"},{"id":"x","url":"https://b.b"}]}');
  assert.equal(new Set(d.bookmarks.map((b) => b.id)).size, 2);
});
test('edits never change the original document', () => {
  const d = doc(); const before = serializeDoc(d);
  saveItem(d, 'bookmarks', { id: 'n', title: 'N', url: 'https://n.n', folder: null, category: null, tags: [], added: '' });
  removeBookmarks(d, ['a']); patchBookmarks(d, ['a', 'b'], { folder: 'f1', addTags: ['z'] });
  removeFolder(d, 'f1'); removeCategory(d, 'c1'); renameTag(d, 'light', 'lamp');
  assert.equal(serializeDoc(d), before);
});
test('bulk edit moves, categorises and tags', () => {
  const d = patchBookmarks(doc(), ['a', 'b'], { folder: 'f1', category: 'c1', addTags: ['z', 'shop'], removeTags: ['light'] });
  assert.deepEqual(d.bookmarks.map((b) => b.folder), ['f1', 'f1', null]);
  assert.deepEqual(d.bookmarks[0].tags, ['shop', 'z']);
  assert.deepEqual(d.bookmarks[1].tags, ['Guide', 'z', 'shop']);
});
test('removing a folder moves its contents up, never deletes bookmarks', () => {
  const d = removeFolder(doc(), 'f1');
  assert.equal(d.folders.find((f) => f.id === 'f2').parent, null);
  const e = removeFolder(doc(), 'f2');
  assert.equal(e.bookmarks.find((b) => b.id === 'b').folder, 'f1');
  assert.equal(e.bookmarks.length, 3);
});
test('removing a category clears it; renaming a tag can merge or remove it', () => {
  assert.equal(removeCategory(doc(), 'c1').bookmarks[1].category, null);
  assert.deepEqual(renameTag(doc(), 'light', 'Guide').bookmarks[1].tags, ['Guide']);
  assert.deepEqual(renameTag(doc(), 'light', null).bookmarks[1].tags, ['Guide']);
});
test('removing a folder with its contents takes the subfolders and nothing else', () => {
  const b = (id, folder) => ({ id, title: id, url: `https://${id}.x`, folder });
  const d = normalize({ folders: [{ id: 'f', name: 'F', parent: null }, { id: 'g', name: 'G', parent: 'f' }, { id: 'h', name: 'H', parent: null }], bookmarks: [b('1', 'f'), b('2', 'g'), b('3', 'h'), b('4', null)] });
  const after = removeFolderWithContents(d, 'f');
  assert.equal(after.folders.map((f) => f.id).join(''), 'h');
  assert.equal(after.bookmarks.map((x) => x.id).join(''), '34');
});
