import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyDoc, normalize, parseDoc, serializeDoc, linkKind, urlKey, categoryPath, descendants, query,
  saveItem, removeBookmarks, patchBookmarks, removeCategory, removeCategoryWithContents, renameTag,
} from '../src/model.js';

const doc = () => parseDoc(JSON.stringify({
  version: 1,
  settings: { sort: 'title' },
  categories: [
    { id: 'f1', name: 'Lighting/Sound', color: 'yellow', parent: null },
    { id: 'f2', name: 'DMX', color: 'green', parent: 'f1' },
    { id: 'f3', name: 'Shops', color: 'red', parent: null },
  ],
  bookmarks: [
    { id: 'a', title: 'Káričky pre deti', url: 'https://www.toys.sk/x', category: 'f3', tags: ['shop'], added: '2024-01-01T00:00:00Z' },
    { id: 'b', title: 'DMX guide', url: 'https://example.com/dmx', category: 'f2', tags: ['Guide', 'light'], added: '2025-01-01T00:00:00Z' },
    { id: 'c', title: 'Flags', url: 'chrome://flags', category: null, tags: [], added: '2023-01-01T00:00:00Z' },
  ],
}));
const ids = (list) => list.map((b) => b.id).join('');

test('search ignores accents and case, and needs every word', () => {
  assert.equal(ids(query(doc(), { text: 'karicky' })), 'a');
  assert.equal(ids(query(doc(), { text: 'KÁRIČKY deti' })), 'a');
  assert.equal(ids(query(doc(), { text: 'karicky dmx' })), '');
});
test('search covers address, category, parent category and tags', () => {
  assert.equal(ids(query(doc(), { text: 'toys.sk' })), 'a');
  assert.equal(ids(query(doc(), { text: 'lighting' })), 'b');
  assert.equal(ids(query(doc(), { text: 'dmx' })), 'b');
  assert.equal(ids(query(doc(), { text: 'guide light' })), 'b');
});
test('filters combine; a category includes its subcategories; null means none', () => {
  assert.equal(ids(query(doc(), { category: 'f1' })), 'b');
  assert.equal(ids(query(doc(), { category: null })), 'c');
  assert.equal(ids(query(doc(), { category: 'f1', tags: ['light'] })), 'b');
  assert.equal(ids(query(doc(), { category: 'f1', tags: ['shop'] })), '');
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
test('category names may contain slashes', () => {
  assert.deepEqual(categoryPath(doc(), 'f2'), ['Lighting/Sound', 'DMX']);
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
  const d = parseDoc('\uFEFF{"bookmarks":[{"url":"https://x.y","category":"gone","tags":["a","a"," "]},{"title":"no address"}],"categories":[{"id":"p","name":"P","parent":"q"},{"id":"q","name":"Q","parent":"p"}]}');
  assert.equal(d.bookmarks.length, 1);
  assert.equal(d.bookmarks[0].title, 'https://x.y');
  assert.deepEqual(d.bookmarks[0].categories, []);
  assert.deepEqual(d.bookmarks[0].tags, ['a']);
  assert.ok(d.bookmarks[0].id);
  assert.ok(d.categories.some((c) => c.parent === null), 'category loop is broken');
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
  saveItem(d, 'bookmarks', { id: 'n', title: 'N', url: 'https://n.n', category: null, tags: [], added: '' });
  removeBookmarks(d, ['a']); patchBookmarks(d, ['a', 'b'], { category: 'f1', addTags: ['z'] });
  removeCategory(d, 'f1'); removeCategoryWithContents(d, 'f1'); renameTag(d, 'light', 'lamp');
  assert.equal(serializeDoc(d), before);
});
test('bulk edit moves, categorises and tags', () => {
  const d = patchBookmarks(doc(), ['a', 'b'], { category: 'f1', addTags: ['z', 'shop'], removeTags: ['light'] });
  assert.deepEqual(d.bookmarks.map((b) => b.categories), [['f1'], ['f1'], []]);
  assert.deepEqual(d.bookmarks[0].tags, ['shop', 'z']);
  assert.deepEqual(d.bookmarks[1].tags, ['Guide', 'z', 'shop']);
});
test('removing a category moves its contents up, never deletes bookmarks', () => {
  const d = removeCategory(doc(), 'f1');
  assert.equal(d.categories.find((f) => f.id === 'f2').parent, null);
  const e = removeCategory(doc(), 'f2');
  assert.deepEqual(e.bookmarks.find((b) => b.id === 'b').categories, ['f1']);
  assert.equal(e.bookmarks.length, 3);
});
test('renaming a tag can merge or remove it', () => {
  assert.deepEqual(renameTag(doc(), 'light', 'Guide').bookmarks[1].tags, ['Guide']);
  assert.deepEqual(renameTag(doc(), 'light', null).bookmarks[1].tags, ['Guide']);
});
test('removing a category with its contents takes the subcategories and nothing else', () => {
  const b = (id, category) => ({ id, title: id, url: `https://${id}.x`, category });
  const d = normalize({ categories: [{ id: 'f', name: 'F', parent: null }, { id: 'g', name: 'G', parent: 'f' }, { id: 'h', name: 'H', parent: null }], bookmarks: [b('1', 'f'), b('2', 'g'), b('3', 'h'), b('4', null)] });
  const after = removeCategoryWithContents(d, 'f');
  assert.equal(after.categories.map((f) => f.id).join(''), 'h');
  assert.equal(after.bookmarks.map((x) => x.id).join(''), '34');
});
test('a version 1 file loses its folders, keeps every bookmark and its category', () => {
  const d = parseDoc('{"version":1,"categories":[{"id":"c","name":"C","color":"red"}],"folders":[{"id":"f","name":"F","parent":null}],"bookmarks":[{"id":"1","url":"https://a.b","folder":"f","category":"c"},{"id":"2","url":"https://b.c","folder":"f","category":null}]}');
  assert.deepEqual(d.bookmarks.map((b) => [b.id, b.categories, 'folder' in b, 'category' in b]), [['1', ['c'], false, false], ['2', [], false, false]]);
  assert.deepEqual([d.version, d.categories[0].parent, 'folders' in d, d.settings.sort], [3, null, false, 'brave']);
  assert.ok(!serializeDoc(d).includes('folder'));
});
test('a bookmark can be in several categories', () => {
  let d = patchBookmarks(doc(), ['a'], { alsoIn: 'f2' });
  assert.deepEqual(d.bookmarks[0].categories, ['f3', 'f2']);
  assert.deepEqual([{ category: 'f1' }, { category: 'f3' }, { text: 'dmx karicky' }].map((q) => ids(query(d, { ...q, sort: 'brave' }))), ['ab', 'a', 'a']);
  // Moving out of one category leaves the others; without one, it replaces them all.
  assert.deepEqual(patchBookmarks(d, ['a'], { category: 'f1', from: new Set(['f3']) }).bookmarks[0].categories, ['f2', 'f1']);
  assert.deepEqual(patchBookmarks(d, ['a'], { category: 'f1' }).bookmarks[0].categories, ['f1']);
  assert.deepEqual(patchBookmarks(d, ['a'], { category: null, from: new Set(['f3']) }).bookmarks[0].categories, []);
  // Deleting one of its categories with the contents keeps it in the other.
  d = removeCategoryWithContents(d, 'f1');
  assert.deepEqual(d.bookmarks.map((b) => [b.id, b.categories]), [['a', ['f3']], ['c', []]]);
});
test('Brave order is the order of the file', () => {
  assert.equal(ids(query(doc(), { sort: 'brave' })), 'abc');
  assert.equal(emptyDoc().settings.sort, 'brave');
});
