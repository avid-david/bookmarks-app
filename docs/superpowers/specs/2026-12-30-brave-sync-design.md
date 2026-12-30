# Brave add-on: two-way sync, Ctrl+D, bookmark manager

**Goal.** Adding, removing, moving or renaming in the app does the same in Brave, and the other way round. Ctrl+D and Brave's bookmark manager page use the app.

**Approaches.** Editing Brave's `Bookmarks` file: Brave overwrites it while open, and it can break Brave Sync. A one-time clean-up: not a sync. **Chosen: a browser add-on** using the bookmarks API. The repo's folder is the add-on, so it runs the app itself, with no copies and no build.

**Parts.** `extension/brave.js`: the rules, no browser needed to test them. `background.js`: runs them on bookmark events and every 30 seconds. `sync.html`: status, list to approve, backup, shortcut. `add.html`: passes the current tab to the app's own "Add bookmark" window.

**Rules**
- Categories are Brave folders. New top-level ones go on the bookmarks bar. Brave's three fixed folders all mean "no category"; new bookmarks without one go to Other bookmarks. Tags, notes and colours exist only in the app.
- The add-on remembers, for each pair, what both sides looked like after the last sync. Whatever differs is a change and is copied across. If both changed the same thing, the app wins. An edit beats a removal.
- A bookmark in several categories is one record in the app and one copy per folder in Brave. Title and address are shared by all copies; each copy's folder is one category. The same address and title in a second folder counts as another category.
- Order goes one way: once there is nothing else to sync, the file takes over the order Brave shows.
- Folders are removed innermost first, with the call that refuses if they are not empty.

**First sync.** The oldest version of `bookmarks.json` is the import from Brave, so it shows which side removed or added something. Brave's old folders give way to the categories; bookmarks added to an old folder since then arrive without a category. This is used only if at least half of the import is still in Brave; otherwise both sides are combined and nothing is removed.

**Safety**
- The first sync changes nothing until the full list has been shown and approved, and a backup saved. If the list has changed since, it is shown again.
- Later, a sync that would remove more than 20 bookmarks and over 30% of one side waits for approval.
- The app's file is saved first. If that fails, Brave is left alone. Interrupted syncs can be repeated without duplicates.

**Limits.** Brave does not let an add-on take Ctrl+D by itself; the user assigns it once. The star in the address bar cannot be replaced. With Brave Sync on, install on one computer only.
