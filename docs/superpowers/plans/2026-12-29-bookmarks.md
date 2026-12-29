# Bookmark Manager Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An installable web page that manages bookmarks stored in one JSON file in a private GitHub repo.

**Architecture:** Pure functions over an immutable document (`model.js`, `merge.js`), a store that caches locally and syncs through the GitHub contents API (`sync.js`), and a DOM layer (`app.js`).

**Tech Stack:** HTML, CSS, ES modules, `node --test`. No dependencies.

**Spec:** `docs/superpowers/specs/2026-12-29-bookmarks-design.md`

## Global Constraints
- No bookmark data, personal folder names or keys in this repo.
- Bookmark text only reaches the page through `textContent`. Only http, https, ftp and mailto become links.
- The access key is only ever sent to `https://api.github.com` (or the local test server on localhost).

## Review Focus
- Two devices save at once: both edits survive (sync test).
- GitHub returns an old copy just after a save: the edit is not reverted (sync test).
- The file was hand-edited and is broken: show an error, never overwrite it (sync test).
- Connection drops mid-save: the edit is kept and sent later (sync test).
- Search without accents finds accented Slovak titles (model test).

## Tasks

### Task 1: Document model
Files: `src/model.js`, `tests/model.test.mjs`
Produces: `emptyDoc()`, `parseDoc(text)`, `serializeDoc(doc)`, `linkKind(url)`, `urlKey(url)`, `folderPath(doc,id)`, `descendants(doc,id)`, `query(doc,{text,folder,category,tags,sort})`, `saveItem(doc,list,item)`, `removeBookmarks`, `patchBookmarks`, `removeFolder`, `removeCategory`, `renameTag`.
- [ ] Failing tests, implementation, passing tests, commit

### Task 2: Merge
Files: `src/merge.js`, `tests/merge.test.mjs`
Produces: `merge(base, local, remote) -> doc`
- [ ] Failing tests, implementation, passing tests, commit

### Task 3: Sync
Files: `src/sync.js`, `tests/sync.test.mjs`, `dev/mock-github.mjs`
Produces: `GitHubFile({owner,repo,token,fetch,api})` with `read()` and `write(text,sha,message)`; `Store({remote,storage})` with `change(label,fn)`, `undo()`, `sync()`.
- [ ] Failing tests, implementation, passing tests, commit

### Task 4: Brave import (private data repo)
Reads Brave's file without changing it; writes `bookmarks.json`. Check: link and folder counts match, every link has a category.
- [ ] Script, counts, commit

### Task 5: Interface
Files: `index.html`, `styles.css`, `src/app.js`, `sw.js`, `manifest.webmanifest`, `dev/server.mjs`
- [ ] Build, then drive every feature against the local test server at desktop and phone sizes

### Task 6: Publish
- [ ] Private data repo, public app repo, GitHub Pages, check the live page and the real API
