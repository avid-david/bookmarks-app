// Ctrl+D or the toolbar button: opens the app's own "Add bookmark" window, filled in with the current tab.
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const nothingToSave = !tab?.url || /^(chrome|brave):\/\/newtab|^about:blank/.test(tab.url) || tab.url.startsWith(location.origin);
location.replace(`../index.html${nothingToSave ? '' : `#add=${encodeURIComponent(JSON.stringify([tab.url, tab.title || '']))}`}`);
