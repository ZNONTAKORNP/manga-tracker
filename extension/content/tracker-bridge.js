// Content script injected on the Manga Tracker Web App (GitHub Pages & localhost).
// Relays config, sync triggers, and live sync progress between Web App and Service Worker.

async function pushStateToPage(extra = {}) {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'GET_EXT_STATE' });
    if (!res) return;
    window.postMessage({
      source: 'mt-extension',
      type: 'MT_EXT_STATE',
      ...res,
      ...extra,
    }, '*');
  } catch {
    // Extension context invalidated during reload
  }
}

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const msg = event.data;
  if (!msg || msg.source !== 'mt-webapp') return;

  (async () => {
    try {
      if (msg.type === 'MT_WEB_PING') {
        await pushStateToPage();
      } else if (msg.type === 'MT_WEB_CONFIG' && msg.config) {
        await chrome.runtime.sendMessage({ type: 'SAVE_CONFIG_FROM_WEB', config: msg.config });
        await pushStateToPage();
      } else if (msg.type === 'MT_WEB_TRIGGER_SYNC') {
        await chrome.runtime.sendMessage({ type: 'TRIGGER_SYNC_ALL' });
      } else if (msg.type === 'MT_WEB_SYNC_ONE' && msg.url) {
        await chrome.runtime.sendMessage({ type: 'TRIGGER_SYNC_ONE', url: msg.url });
      } else if (msg.type === 'MT_WEB_SET_INTERVAL' && msg.intervalMinutes) {
        await chrome.runtime.sendMessage({ type: 'SET_SYNC_INTERVAL', intervalMinutes: msg.intervalMinutes });
        await pushStateToPage();
      } else if (msg.type === 'MT_WEB_DATA_CHANGED') {
        await chrome.runtime.sendMessage({ type: 'REFRESH_BADGE_CACHE' });
      }
    } catch {
      // Ignore transient SW restarts
    }
  })();
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'EXT_STATE_BROADCAST') {
    window.postMessage({
      source: 'mt-extension',
      type: 'MT_EXT_STATE',
      ...message.state,
    }, '*');
  } else if (message?.type === 'EXT_REFRESH_WEBAPP') {
    window.postMessage({
      source: 'mt-extension',
      type: 'MT_EXT_REFRESH_DATA',
    }, '*');
  }
});

// Announce presence immediately on load
pushStateToPage();
