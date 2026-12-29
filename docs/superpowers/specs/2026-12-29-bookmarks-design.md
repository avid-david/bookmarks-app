# Bookmark manager: design

**Why:** get links out of a single browser and make a large, messy collection findable and editable from any device.

## Goals
- One file, `bookmarks.json`, holds every bookmark, folder, category and app setting.
- Computer and phone read and edit that same file.
- Search, sort, categories, tags, nested folders; add, edit, remove, undo; bulk move, tag, categorise, delete.
- First index comes from a Brave export, keeping folders and dates.

## Non-goals
- Ongoing two-way sync with Brave. Editing while offline. More than one user.

## Anti-goals
- Losing an edit because two devices saved at once.
- Any bookmark appearing in the public app repo.

## Approaches
| Option | Trade-off |
|---|---|
| **Private GitHub repo + static page (picked)** | Works anywhere, no server, full history. One access key per device. |
| Own server | File on own hardware; must stay on, VPN needed away from home. |
| Synced folder | Simplest; a phone page cannot save back to it. |

## Decided
- The page is public and empty. The data repo is private.
- One folder (nested), one category and any number of tags per bookmark.
- Edits are merged per field, not overwritten. Offline is read-only.
- Links a page cannot open (`chrome:`, `javascript:`) are kept with a copy button.
- "Save this page" button for the browser bar.

## Builder's calls
- Plain HTML, CSS and JavaScript modules. No framework, build step or dependencies.
- Folders have ids, because real folder names contain slashes.
- Deleting a folder moves its contents to the parent folder. It never deletes bookmarks.
- If one device deletes something another device edited, the edit wins.
- No site icons: fetching them would tell a third party which sites are saved.
- The access key and a copy of the file are stored in the browser. Settings live in the file.
- Category colours follow the resistor colour code: ten digits plus gold and silver.
