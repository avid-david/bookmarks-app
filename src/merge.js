// Three-way merge: combines the edits made here and elsewhere since both last matched `base`.
import { byId, normalize } from './model.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function mergeFields(base = {}, local, remote) {
  const out = { ...remote };
  for (const key of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
    if (key === 'tags') {
      const b = base.tags ?? [], l = local.tags ?? [], r = remote.tags ?? [];
      out.tags = [...r.filter((t) => l.includes(t) || !b.includes(t)), ...l.filter((t) => !r.includes(t) && !b.includes(t))];
    } else if (!same(local[key], base[key])) {
      if (local[key] === undefined) delete out[key]; else out[key] = local[key];
    }
  }
  return out;
}

function mergeList(base, local, remote) {
  const [b, l, r] = [base, local, remote].map((list) => new Map(list.map((x) => [x.id, x])));
  const out = [];
  for (const id of new Set([...r.keys(), ...l.keys()])) {
    const [bx, lx, rx] = [b.get(id), l.get(id), r.get(id)];
    if (lx && rx) out.push(mergeFields(bx, lx, rx));
    else {
      // On one side only: either new there, or deleted on the other side. An edit beats a delete.
      const x = lx ?? rx;
      if (!bx || !same(bx, x)) out.push(x);
    }
  }
  return out;
}

export function merge(base, local, remote) {
  const doc = {
    ...mergeFields({ ...base }, { ...local }, { ...remote }),
    settings: mergeFields(base.settings, local.settings, remote.settings),
  };
  for (const list of ['categories', 'folders', 'bookmarks']) doc[list] = mergeList(base[list], local[list], remote[list]);

  // Bring back a folder or category that one side removed while the other side put something in it.
  const restore = (list, id) => {
    if (id === null || byId(doc[list], id)) return;
    const found = [local, remote, base].map((d) => byId(d[list], id)).find(Boolean);
    if (!found) return;
    doc[list].push(found);
    if (list === 'folders') restore('folders', found.parent);
  };
  for (const x of doc.bookmarks) { restore('folders', x.folder); restore('categories', x.category); }
  for (const f of [...doc.folders]) restore('folders', f.parent);
  return normalize(doc);
}
