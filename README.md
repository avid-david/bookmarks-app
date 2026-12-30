# Bookmarks

A bookmark manager that keeps everything in one file, `bookmarks.json`, in your own private GitHub repo. Search, categories, tags, nested folders, bulk edits and undo, on any device with a browser. It opens offline, read-only.

This repo holds only the page. It contains no bookmarks.

## Connect a device
1. Open the page and follow the link to create a fine-grained GitHub access key.
2. Give it access to your bookmarks repo only, with **Contents: Read and write**.
3. Paste it in. It is stored in that browser and sent only to GitHub.

Use a separate key per device, so you can revoke one without touching the others.

## The file
One record per line, so you can edit it by hand and read its history. Only `url` is required for a bookmark; missing fields are filled in. If the file is broken, the app says so and does not overwrite it.

## Good to know
- Edits are merged field by field when two devices save at once. If one deletes what the other edited, the edit wins.
- Drag bookmarks onto a folder or category in the sidebar to move them. Tick several, in different folders if you like, to drag them together; rest on a closed folder to open it.
- Clicking a folder, category or tag in the sidebar switches to it. Shift+click combines it with what is showing.
- Ctrl+click, Shift+click, Ctrl+A, Ctrl+Z, Ctrl+Y, Delete, Esc and / work in the list. Undo covers changes made since the page was opened.
- A bookmark saved without a title is marked `titlePending`, and the commit message says "Look up titles". A workflow in the bookmarks repo can act on that and fill in the page's title; this repo does not include one.
- Deleting a folder either moves its contents to the parent folder or deletes them too. Undo brings everything back.
- Pages under the same `github.io` address share browser storage, so do not publish code you don't trust there.

## Develop
No dependencies or build step.

    npm test
    npm run dev    # http://localhost:8787 with a pretend GitHub; the key is "test-key"
