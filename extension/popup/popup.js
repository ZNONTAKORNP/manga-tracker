// Manga Tracker Extension Popup Controller (async/await, zero inline scripts)

const $ = (sel) => document.querySelector(sel);

function fmtNum(n) {
  return Number.isInteger(n) ? String(n) : String(+Number(n).toFixed(2));
}

function splitMainTitle(raw) {
  const full = String(raw || '').trim();
  const idx = full.search(/[\u0E00-\u0E7F]/);
  return idx > 2 ? full.slice(0, idx).trim() : full;
}

function relTime(iso) {
  if (!iso) return 'ยังไม่เคยซิงก์';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'เมื่อสักครู่';
  if (mins < 60) return `${mins} นาทีที่แล้ว`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} ชม.ที่แล้ว`;
  return `${Math.round(hrs / 24)} วันที่แล้ว`;
}

function timeUntil(msTimestamp) {
  if (!msTimestamp) return '';
  const mins = Math.max(1, Math.round((msTimestamp - Date.now()) / 60000));
  if (mins < 60) return `รอบถัดไปในอีก ${mins} นาที`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `รอบถัดไปในอีก ${hrs} ชม. ${rem} นาที` : `รอบถัดไปในอีก ${hrs} ชม.`;
}

function renderPopup(data) {
  const { meta, nextAlarmTime, snapshot } = data;
  $('#interval-select').value = String(meta.intervalMinutes || 240);
  $('#pop-sub').textContent = meta.lastSyncAt
    ? `ซิงก์ล่าสุด ${relTime(meta.lastSyncAt)}`
    : `พร้อมซิงก์อัตโนมัติ (${snapshot.series.length} เรื่อง)`;

  $('#next-alarm-info').textContent = timeUntil(nextAlarmTime);
  $('#token-warning').hidden = Boolean(meta.config?.token);

  const syncBtn = $('#btn-sync-now');
  const progWrap = $('#pop-progress-wrap');
  if (meta.syncing) {
    syncBtn.disabled = true;
    syncBtn.textContent = 'กำลังซิงก์…';
    progWrap.hidden = false;
    const cur = meta.progress?.current ?? 0;
    const tot = meta.progress?.total ?? (snapshot.series.length || 1);
    const pct = Math.round((cur / tot) * 100);
    $('#pop-progress-text').textContent = `(${cur}/${tot}) ${meta.progress?.title || 'กำลังเช็ค…'}`;
    $('#pop-progress-fill').style.width = `${pct}%`;
  } else {
    syncBtn.disabled = false;
    syncBtn.textContent = 'ซิงก์ตอนนี้';
    progWrap.hidden = true;
  }

  const readyItems = [];
  for (const s of snapshot.series || []) {
    const d = snapshot.data?.[s.url];
    const chapters = d?.chapters || [];
    const hasRead = Object.prototype.hasOwnProperty.call(snapshot.progress || {}, s.url)
      && Number(snapshot.progress[s.url]) > 0;
    if (!hasRead || !chapters.length) continue;
    const read = Number(snapshot.progress[s.url]);
    const unread = chapters.filter((c) => c.num > read);
    if (unread.length > 0) {
      readyItems.push({
        url: s.url,
        title: splitMainTitle(d.title || s.url),
        cover: d.cover || null,
        read,
        latest: chapters[0].num,
        unreadCount: unread.length,
        nextCh: unread[unread.length - 1],
      });
    }
  }

  $('#ready-badge').textContent = String(readyItems.length);
  const listEl = $('#ready-list');
  listEl.innerHTML = '';

  if (!readyItems.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-note';
    empty.textContent = 'อ่านทันครบทุกเรื่องที่กำลังอ่านแล้ว 🎉';
    listEl.appendChild(empty);
    return;
  }

  for (const item of readyItems) {
    const row = document.createElement('div');
    row.className = 'ready-item';

    if (item.cover) {
      const img = document.createElement('img');
      img.className = 'ready-thumb';
      img.src = item.cover;
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      row.appendChild(img);
    }

    const info = document.createElement('div');
    info.className = 'ready-info';
    const t = document.createElement('div');
    t.className = 'ready-title';
    t.textContent = item.title;
    const m = document.createElement('div');
    m.className = 'ready-meta';
    m.textContent = `อ่านถึง ${fmtNum(item.read)} / ${fmtNum(item.latest)} (+${item.unreadCount} ตอน)`;
    info.append(t, m);

    const btn = document.createElement('a');
    btn.className = 'btn-tonal';
    btn.href = item.nextCh.url;
    btn.target = '_blank';
    btn.rel = 'noopener';
    btn.textContent = `อ่าน ${fmtNum(item.nextCh.num)}`;
    btn.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({
        type: 'SET_PROGRESS_FROM_POPUP',
        url: item.url,
        num: item.nextCh.num,
      });
    });

    row.append(info, btn);
    listEl.appendChild(row);
  }
}

async function refreshSnapshot() {
  const res = await chrome.runtime.sendMessage({ type: 'GET_POPUP_SNAPSHOT' });
  if (res?.ok) renderPopup(res);
}

$('#btn-sync-now').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'TRIGGER_SYNC_ALL' });
  await refreshSnapshot();
});

$('#interval-select').addEventListener('change', async (e) => {
  await chrome.runtime.sendMessage({
    type: 'SET_SYNC_INTERVAL',
    intervalMinutes: Number(e.target.value) || 240,
  });
  await refreshSnapshot();
});

$('#btn-save-token').addEventListener('click', async () => {
  const token = $('#token-input').value.trim();
  if (!token) return;
  await chrome.runtime.sendMessage({
    type: 'SAVE_CONFIG_FROM_POPUP',
    config: { token },
  });
  $('#token-input').value = '';
  await refreshSnapshot();
});

// Request optional host permission for the user's currently active manga tab
let activeTabOriginPattern = null;
(async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.url && /^https:\/\//.test(tab.url)) {
      const u = new URL(tab.url);
      activeTabOriginPattern = `${u.origin}/*`;
    }
  } catch { /* ignore */ }
})();

$('#btn-grant-host').addEventListener('click', async () => {
  // IMPORTANT: Call chrome.permissions.request with NO preceding await in the click handler to preserve user gesture!
  if (!activeTabOriginPattern) {
    $('#grant-msg').textContent = 'เปิดแท็บเว็บมังงะ https ก่อน';
    return;
  }
  try {
    const granted = await chrome.permissions.request({ origins: [activeTabOriginPattern] });
    $('#grant-msg').textContent = granted ? 'อนุญาตเว็บนี้แล้ว ✓' : 'ยกเลิก';
  } catch {
    $('#grant-msg').textContent = 'อนุญาตอยู่แล้ว ✓';
  }
});

// Poll progress smoothly while popup stays open during active sync
setInterval(async () => {
  const state = await chrome.runtime.sendMessage({ type: 'GET_EXT_STATE' });
  if (state?.syncing) await refreshSnapshot();
}, 1000);

document.addEventListener('DOMContentLoaded', refreshSnapshot);
