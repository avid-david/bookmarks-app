import test from 'node:test';
import assert from 'node:assert/strict';
import { merge } from '../src/merge.js';
import { parseDoc, saveItem, removeBookmarks, patchBookmarks, removeCategory } from '../src/model.js';

const base = parseDoc(JSON.stringify({
  settings: { sort: 'title', theme: 'auto' },
  categories: [{ id: 'f1', name: 'F1', color: 'red', parent: null }, { id: 'f2', name: 'F2', color: 'blue', parent: null }],
  bookmarks: ['a', 'b', 'c'].map((id) => ({ id, title: id, url: `https://${id}.x`, category: null, tags: ['t'], added: '' })),
}));
const get = (d, id) => d.bookmarks.find((b) => b.id === id);
const add = (d, id) => saveItem(d, 'bookmarks', { id, title: id, url: `https://${id}.x`, categories: [], tags: [], added: '' });

test('adds from both sides survive', () => {
  assert.deepEqual(merge(base, add(base, 'l'), add(base, 'r')).bookmarks.map((b) => b.id).sort(), ['a', 'b', 'c', 'l', 'r']);
});
test('different fields of one bookmark both survive; same field prefers local', () => {
  const l = saveItem(base, 'bookmarks', { id: 'a', title: 'local' });
  const r = saveItem(base, 'bookmarks', { id: 'a', title: 'remote', categories: ['f1'] });
  const m = get(merge(base, l, r), 'a');
  assert.equal(m.title, 'local'); assert.deepEqual(m.categories, ['f1']);
});
test('tags merge as a set', () => {
  const l = patchBookmarks(base, ['a'], { addTags: ['l'], removeTags: ['t'] });
  const r = patchBookmarks(base, ['a'], { addTags: ['r'] });
  assert.deepEqual(get(merge(base, l, r), 'a').tags.sort(), ['l', 'r']);
});
test('a delete applies from either side, but an edit beats a delete', () => {
  const del = removeBookmarks(base, ['a']);
  assert.equal(get(merge(base, del, base), 'a'), undefined);
  assert.equal(get(merge(base, base, del), 'a'), undefined);
  const edit = saveItem(base, 'bookmarks', { id: 'a', title: 'kept' });
  assert.equal(get(merge(base, del, edit), 'a').title, 'kept');
  assert.equal(get(merge(base, edit, del), 'a').title, 'kept');
});
test('settings merge per key', () => {
  const m = merge(base, { ...base, settings: { sort: 'site', theme: 'auto' } }, { ...base, settings: { sort: 'title', theme: 'dark' } });
  assert.deepEqual(m.settings, { sort: 'site', theme: 'dark' });
});
test('moving into a category the other device removed keeps the category', () => {
  const m = merge(base, patchBookmarks(base, ['a'], { category: 'f1' }), removeCategory(base, 'f1'));
  assert.deepEqual(get(m, 'a').categories, ['f1']);
  assert.ok(m.categories.some((f) => f.id === 'f1'));
});
test('two devices nesting categories in each other cannot make a loop', () => {
  const m = merge(base, saveItem(base, 'categories', { id: 'f1', parent: 'f2' }), saveItem(base, 'categories', { id: 'f2', parent: 'f1' }));
  assert.ok(m.categories.some((f) => f.parent === null));
});
test('works as undo: reverses one change and keeps later ones', () => {
  const after = removeBookmarks(base, ['a']);
  const later = add(after, 'z');
  assert.deepEqual(merge(after, base, later).bookmarks.map((b) => b.id), ['a', 'b', 'c', 'z']);
});
test('adding to different categories on two devices keeps both', () => {
  const m = merge(base, patchBookmarks(base, ['a'], { alsoIn: 'f1' }), patchBookmarks(base, ['a'], { alsoIn: 'f2' }));
  assert.deepEqual(get(m, 'a').categories.sort(), ['f1', 'f2']);
  assert.deepEqual(m.categories.map((c) => c.name), ['F1', 'F2']);
});
