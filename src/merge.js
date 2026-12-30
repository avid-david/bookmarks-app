// Three-way merge: combines the edits made here and elsewhere since both last matched `base`.
import { byId, normalize } from './model.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function mergeFields(base = {}, local, remote) {
  const out = { ...remote };
  for (const key of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
    if (key === 'tags' || (key === 'categories' && 'url' in remote)) {
      const b = base[key] ?? [], l = local[key] ?? [], r = remote[key] ?? [];
      out[key] = [...r.filter((t) => l.includes(t) || !b.includes(t)), ...l.filter((t) => !r.includes(t) && !b.includes(t))];
    } else if (!same(local[key], base[key])) {
      if (local[key] === undefined) delete out[key]; else out[key] = local[key];
    }
  }
  return out;
}

function mergeList(base, local, remote) {
  const [b, l, r] = [base, local, remote].map((list) => new Map(list.map((x) => [x.id, x])));
  // On one side only: either new there, or deleted on the other side. An edit beats a delete.
  const stays = (x) => !b.has(x.id) || !same(b.get(x.id), x);
  const out = remote.filter((x) => l.has(x.id) || stays(x)).map((x) => (l.has(x.id) ? mergeFields(b.get(x.id), l.get(x.id), x) : x));
  // What is only here goes after the item it follows here, so undoing a removal puts things back in their place.
  let at = 0;
  for (const x of local) {
    if (r.has(x.id)) at = out.findIndex((y) => y.id === x.id) + 1 || at;
    else if (stays(x)) out.splice(at++, 0, x);
  }
  return out;
}

export function merge(base, local, remote) {
  const doc = {
    ...mergeFields({ ...base }, { ...local }, { ...remote }),
    settings: mergeFields(base.settings, local.settings, remote.settings),
  };
  for (const list of ['categories', 'bookmarks']) doc[list] = mergeList(base[list], local[list], remote[list]);

  // Bring back a category that one side removed while the other side put something in it.
  const restore = (id) => {
    if (id === null || byId(doc.categories, id)) return;
    const found = [local, remote, base].map((d) => byId(d.categories, id)).find(Boolean);
    if (!found) return;
    doc.categories.push(found);
    restore(found.parent);
  };
  for (const b of doc.bookmarks) b.categories?.forEach(restore);
  for (const c of [...doc.categories]) restore(c.parent);
  return normalize(doc);
}
