# Bookmarks

A bookmark manager that keeps everything in one file, `bookmarks.json`, in your own private GitHub repo. Search, nested categories, tags, bulk edits and undo, on any device with a browser. It opens offline, read-only.

This repo holds only the page. It contains no bookmarks.

## Connect a device
1. Open the page and follow the link to create a fine-grained GitHub access key.
2. Give it access to your bookmarks repo only, with **Contents: Read and write**.
3. Paste it in. It is stored in that browser and sent only to GitHub.

Use a separate key per device, so you can revoke one without touching the others.

## In Brave
The same folder is also a browser add-on. In it, Ctrl+D saves the page you are on with its title, the bookmark manager page (Ctrl+Shift+O) is this app, and Brave's own bookmarks and folders stay in step with your categories, both ways.

1. Open `brave://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick this folder.
2. Connect with a separate access key, as on any other device.
3. Open **Settings → Sync and shortcut**. Read through what the first sync would change, then approve it. A backup is saved first.
4. Use the button there to give the add-on Ctrl+D. Brave does not hand it over by itself.

- Categories are Brave's folders on the bookmarks bar; tags and notes stay in the app. A bookmark without a category goes to "Other bookmarks".
- A bookmark in several categories has a copy in each of those folders. Renaming one renames all; removing one takes it out of that category.
- "Brave order", the default way to sort, follows the order in Brave. The app itself does not reorder anything in Brave.
- Changes made in Brave go out within seconds; changes made elsewhere arrive within about half a minute while Brave is open.
- If both sides changed the same thing, the app wins. An edit beats a removal. A sync that would remove more than 20 bookmarks and over 30% of one side waits for your approval.
- If you use Brave Sync, install the add-on on one computer only. Brave Sync passes the result on.
- The star in the address bar still opens Brave's own window. What you save there is synced too.

## The file
One record per line, so you can edit it by hand and read its history. Only `url` is required for a bookmark; missing fields are filled in. If the file is broken, the app says so and does not overwrite it.

## Good to know
- Edits are merged field by field when two devices save at once. If one deletes what the other edited, the edit wins.
- A bookmark can be in several categories. Drag bookmarks onto a category in the sidebar to move them, or hold Ctrl to add them to it as well. Dragged out of an open category, a bookmark leaves only that one. Tick several, in different categories if you like, to drag them together; rest on a closed category to open it.
- Clicking a category or tag in the sidebar switches to it. Shift+click, there or on a bookmark, combines it with what is showing.
- Shift+click on an empty part of a bookmark selects everything from the last one selected. Ctrl+click, Ctrl+A, Ctrl+Z, Ctrl+Y, Delete, Esc and / work in the list. Undo covers changes made since the page was opened.
- A bookmark saved without a title is marked `titlePending`, and the commit message says "Look up titles". A workflow in the bookmarks repo can act on that and fill in the page's title; this repo does not include one.
- Deleting a category either moves its contents to the category above or deletes them too, except bookmarks that are also in another category. Undo brings everything back.
- Pages under the same `github.io` address share browser storage, so do not publish code you don't trust there.

## Develop
No dependencies or build step.

    npm test
    npm run dev    # http://localhost:8787 with a pretend GitHub; the key is "test-key"
