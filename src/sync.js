// Keeps the document in step with bookmarks.json in a private GitHub repo.
import { byId, emptyDoc, parseDoc, serializeDoc } from './model.js';
import { merge } from './merge.js';

export class SyncError extends Error {
  /** kind: offline | key | access | missing | conflict | busy | file */
  constructor(kind, message) { super(message); this.kind = kind; }
}

const toBase64 = (text) => {
  const bytes = new TextEncoder().encode(text);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromBase64 = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), (c) => c.charCodeAt(0)));

export class GitHubFile {
  constructor({ owner, repo, token, path = 'bookmarks.json', api = 'https://api.github.com', fetch: f }) {
    this.name = `${owner}/${repo}`;
    this.path = path;
    this.token = token;
    this.root = `${api}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    this.fetch = f ?? ((...args) => fetch(...args));
  }

  async #call(path, options = {}) {
    let res, body;
    try {
      res = await this.fetch(this.root + path, {
        cache: 'no-cache', // the API allows 60 s of browser caching, which would hide other devices' edits
        ...options,
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${this.token}`, 'X-GitHub-Api-Version': '2022-11-28' },
      });
      body = await res.json();
    } catch {
      if (!res || res.ok) throw new SyncError('offline', 'No connection to GitHub.');
    }
    if (res.ok) return body;
    if (res.status === 401) throw new SyncError('key', 'GitHub did not accept the access key. It may have expired.');
    if (res.status === 404) throw new SyncError('missing', 'Not found.');
    if (res.status === 409 || res.status === 422) throw new SyncError('conflict', body?.message ?? 'The file changed.');
    if (res.status === 429 || res.status >= 500 || res.headers.get('x-ratelimit-remaining') === '0' || res.headers.get('retry-after')) {
      throw new SyncError('busy', 'GitHub is busy. This will be tried again shortly.');
    }
    throw new SyncError('access', `The access key is not allowed to change ${this.name}. It needs Contents: Read and write.`);
  }

  /** { text, sha }, or null when the repo has no bookmarks file yet. `ref` picks an older version. */
  async read(ref) {
    let file;
    try { file = await this.#call(`/contents/${this.path}${ref ? `?ref=${ref}` : ''}`); } catch (e) {
      if (e.kind !== 'missing') throw e;
      try { await this.#call(''); } catch (e2) {
        throw e2.kind === 'missing' ? new SyncError('access', `Can't see ${this.name}. Check the repo name, and that the access key includes this repo.`) : e2;
      }
      return null;
    }
    // Files over 1 MB come back without their content.
    if (file.encoding !== 'base64') file = { ...(await this.#call(`/git/blobs/${file.sha}`)), sha: file.sha };
    return { text: fromBase64(file.content), sha: file.sha };
  }

  /** The very first version of the file. */
  async readFirst() {
    let first = null;
    for (let page = 1; ; page++) {
      const list = await this.#call(`/commits?path=${this.path}&per_page=100&page=${page}`);
      first = list.at(-1)?.sha ?? first;
      if (list.length < 100) return first && this.read(first);
    }
  }

  async write(text, sha, message) {
    const body = JSON.stringify({ message, content: toBase64(text), ...(sha && { sha }) });
    return (await this.#call(`/contents/${this.path}`, { method: 'PUT', body })).content.sha;
  }
}

const STALE_MS = 60_000;

export class Store extends EventTarget {
  doc = emptyDoc(); // what the page shows
  dirty = false; // has edits GitHub does not have yet
  loaded = false; // there is a real document to show
  status = 'syncing'; // syncing | saved | offline | error
  error = null;
  #base = this.doc; // the last version known to be on GitHub
  #sha = null;
  #labels = [];
  #undo = [];
  #redo = [];
  #old = new Set(); // versions we replaced
  #lastWrite = -Infinity;
  #running = null;
  #timer;

  constructor({ remote, storage, delay = 1000, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
    super();
    Object.assign(this, { remote, storage, delay, wait, cacheKey: `bookmarks:cache:${remote.name}` });
    try {
      const c = JSON.parse(storage.getItem(this.cacheKey));
      if (c) {
        this.#base = parseDoc(c.base ?? c.doc);
        this.doc = c.base ? parseDoc(c.doc) : this.#base;
        this.#sha = c.sha;
        this.loaded = true;
        this.#check();
      }
    } catch { /* unreadable copy: load from GitHub instead */ }
  }

  get canEdit() { return this.loaded && !this.error; }
  get canUndo() { return this.canEdit && this.#undo.length > 0; }

  /** Apply an edit here at once and send it shortly after. Returns false if editing is not possible now. */
  change(label, fn) {
    if (!this.canEdit) return false;
    const before = this.doc;
    const after = fn(before);
    if (after === before) return false;
    this.#undo.push({ label, before, after });
    if (this.#undo.length > 50) this.#undo.shift();
    this.#redo = [];
    this.#edit(after, label);
    return true;
  }

  /** Reverse the latest edit without touching edits made since on other devices. Returns its label. */
  undo() { return this.#step(this.#undo, this.#redo, 'after', 'before', 'Undo'); }
  redo() { return this.#step(this.#redo, this.#undo, 'before', 'after', 'Redo'); }

  #step(from, to, base, target, word) {
    if (!this.canEdit || !from.length) return null;
    const entry = from.pop();
    to.push(entry);
    // A looked-up title is not somebody's edit, so it must not stop an added bookmark from being taken back.
    const settle = (doc) => ({
      ...doc,
      bookmarks: doc.bookmarks.map((b) => {
        const now = b.titlePending && byId(this.doc.bookmarks, b.id);
        return now && !now.titlePending ? { ...b, title: now.title, titlePending: undefined } : b;
      }),
    });
    this.#edit(merge(settle(entry[base]), settle(entry[target]), this.doc), `${word}: ${entry.label}`);
    return entry.label;
  }

  #edit(doc, label) {
    this.doc = doc;
    this.#labels.push(label);
    this.#check();
    this.#cache();
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.sync(), this.delay);
    this.#timer?.unref?.();
    this.#notify();
  }

  sync() {
    this.#running ??= this.#run().finally(() => { this.#running = null; });
    return this.#running;
  }

  async #run() {
    clearTimeout(this.#timer);
    this.status = 'syncing';
    this.#notify();
    try {
      await this.#exchange();
      this.error = null;
      this.status = 'saved';
    } catch (e) {
      this.error = e instanceof SyncError ? e : new SyncError('file', e.message);
      this.status = this.error.kind === 'offline' ? 'offline' : 'error';
    }
    this.#cache();
    this.#notify();
  }

  async #exchange() {
    // With edits waiting, try saving straight away; GitHub refuses if the file has moved on.
    let read = !this.dirty || !this.#sha || !!this.error;
    for (let attempt = 1; attempt <= 6; attempt++) {
      if (read) await this.#pull();
      if (!this.dirty) return;
      const sent = this.doc;
      const labels = this.#labels.splice(0);
      const message = labels.length > 1 ? `${labels.length} changes: ${labels.join('; ')}`.slice(0, 300) : labels[0] ?? 'Update bookmarks';
      try {
        // The title lookup in the data repo runs only for saves that ask for it.
        const ask = sent.bookmarks.some((b) => b.titlePending) ? '\n\nLook up titles' : '';
        const sha = await this.remote.write(serializeDoc(sent), this.#sha, message + ask);
        if (this.#sha) this.#old.add(this.#sha);
        this.#old.delete(sha);
        this.#lastWrite = Date.now();
        this.#sha = sha;
        this.#base = sent;
        this.#check();
        read = false;
      } catch (e) {
        this.#labels.unshift(...labels);
        if (e.kind !== 'conflict') throw e;
        read = true;
        await this.wait(300 * attempt);
      }
    }
    if (this.dirty) throw new SyncError('busy', 'Could not save yet. This will be tried again shortly.');
  }

  async #pull() {
    const file = await this.remote.read();
    if (!file) {
      if (this.#sha) throw new SyncError('file', `bookmarks.json is no longer in ${this.remote.name}. Restore it from the repo's history.`);
      this.loaded = true;
      return;
    }
    // Just after a save GitHub can briefly hand back the version we replaced. Merging that would revert the save.
    const stale = this.#old.has(file.sha) && Date.now() - this.#lastWrite < STALE_MS;
    if (file.sha !== this.#sha && !stale) {
      const remote = parseDoc(file.text);
      this.doc = this.dirty ? merge(this.#base, this.doc, remote) : remote;
      this.#base = remote;
      this.#sha = file.sha;
      this.#check();
    }
    this.loaded = true;
  }

  #check() {
    this.dirty = this.doc !== this.#base && serializeDoc(this.doc) !== serializeDoc(this.#base);
  }

  #cache() {
    if (!this.loaded) return;
    try {
      this.storage.setItem(this.cacheKey, JSON.stringify({ sha: this.#sha, doc: serializeDoc(this.doc), ...(this.dirty && { base: serializeDoc(this.#base) }) }));
    } catch { /* storage full or blocked: everything still works, just not offline */ }
  }

  #notify() { this.dispatchEvent(new Event('change')); }
}
