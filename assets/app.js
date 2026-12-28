// Manga Tracker — Gemini Edition Front-End
// Connects to GitHub Contents API + Companion Chrome Extension Bridge (Auto-Sync every 4h).

import { decodePayload, mergeSeries, titleKey } from './sync.js?v=4';

const WORKFLOW_FILE = 'check.yml';
const SYNC_ONLY_HOST = /(^|\.)black-manga\.com$/i;
const AUTO_RELOAD_MS = 5 * 60 * 1000;
const collator = new Intl.Collator('th', { numeric: true, sensitivity: 'base' });

const $ = (sel) => document.querySelector(sel);
const els = {
  lastCheck: $('#last-check'),
  btnExtSync: $('#btn-ext-sync'),
  extDot: $('#ext-dot'),
  extSyncLabel: $('#ext-sync-label'),
  syncBar: $('#sync-progress-bar'),
  syncText: $('#sync-progress-text'),
  syncPct: $('#sync-progress-pct'),
  syncFill: $('#sync-progress-fill'),
  btnRefresh: $('#btn-refresh'),
  btnTheme: $('#btn-theme'),
  btnSettings: $('#btn-settings'),
  banner: $('#banner'),
  addForm: $('#add-form'),
  addUrl: $('#add-url'),
  addSubmit: $('#add-submit'),
  addError: $('#add-error'),
  statReadingNew: $('#stat-reading-new'),
  statReadingChapters: $('#stat-reading-chapters'),
  statCaught: $('#stat-caught'),
  statUnstarted: $('#stat-unstarted'),
  statTotal: $('#stat-total'),
  statTotalChapters: $('#stat-total-chapters'),
  search: $('#search'),
  sortSelect: $('#sort-select'),
  sortAnnouncer: $('#sort-announcer'),
  cardsView: $('#cards-view'),
  tableView: $('#table-view'),
  table: $('#manga-table'),
  tableBody: $('#table-body'),
  empty: $('#empty'),
  toast: $('#toast'),
  // Dialogs
  progressDialog: $('#progress-dialog'),
  progressForm: $('#progress-form'),
  progressTitle: $('#progress-dialog-title'),
  progressSub: $('#progress-dialog-sub'),
  progressCover: $('#progress-cover'),
  progressInput: $('#progress-input'),
  progressError: $('#progress-error'),
  chapterCount: $('#chapter-list-count'),
  chapterSearch: $('#chapter-search'),
  chapterListBox: $('#chapter-list-box'),
  extDialog: $('#extension-dialog'),
  extConnectedPanel: $('#ext-connected-panel'),
  extInstallPanel: $('#ext-install-panel'),
  extLastSync: $('#ext-last-sync'),
  extIntervalLabel: $('#ext-interval-label'),
  extIntervalSelect: $('#ext-interval-select'),
  extRunNow: $('#ext-run-now'),
  settingsDialog: $('#settings-dialog'),
  settingsForm: $('#settings-form'),
  settingsError: $('#settings-error'),
  syncDialog: $('#sync-dialog'),
  syncForm: $('#sync-form'),
  syncList: $('#sync-list'),
  syncError: $('#sync-error'),
};

// ---------- Storage & Formatting Helpers ----------

const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch { /* ignore private mode */ }
  },
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));
const fmtNum = (n) => (Number.isInteger(n) ? String(n) : String(+Number(n).toFixed(2)));
const urlKey = (u) => {
  try { return decodeURIComponent(u).toLowerCase().replace(/\/+$/, ''); }
  catch { return String(u || '').toLowerCase(); }
};

function splitBilingualTitle(raw) {
  const full = String(raw || '').trim();
  const thaiIdx = full.search(/[\u0E00-\u0E7F]/);
  if (thaiIdx > 2) {
    const en = full.slice(0, thaiIdx).trim();
    const th = full.slice(thaiIdx).trim();
    if (en && th) return { main: en, sub: th };
  }
  return { main: full, sub: '' };
}

function monogram(title) {
  const clean = String(title || 'M').replace(/[^A-Za-z0-9\u0E00-\u0E7F]/g, '').trim();
  return (clean.slice(0, 2) || 'MT').toUpperCase();
}

function relTime(value) {
  if (!value) return '';
  const now = new Date();
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.split('-').map(Number);
    const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(y, m - 1, d)) / 86400000);
    if (days <= 0) return 'วันนี้';
    if (days === 1) return 'เมื่อวาน';
    if (days < 30) return `${days} วันที่แล้ว`;
    return new Date(y, m - 1, d).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' });
  }
  const t = new Date(value);
  if (Number.isNaN(t.getTime())) return '';
  const mins = Math.round((now - t) / 60000);
  if (mins < 1) return 'เมื่อสักครู่';
  if (mins < 60) return `${mins} นาทีที่แล้ว`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} ชม.ที่แล้ว`;
  const days = Math.round(hrs / 24);
  if (days === 1) return 'เมื่อวาน';
  if (days < 30) return `${days} วันที่แล้ว`;
  return t.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' });
}

const toSortableTime = (value) => (
  value ? new Date(value.length === 10 ? `${value}T00:00:00` : value).getTime() || 0 : 0
);

let toastTimer;
function toast(msg, ms = 3400) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, ms);
}

// ---------- Color Scheme Toggle (Modern Web Guidance 3-state + 2-state header toggle) ----------

function getMetaColorScheme() {
  return document.querySelector('meta[name="color-scheme"]');
}

function getStoredColorScheme() {
  try {
    const v = localStorage.getItem('color-scheme');
    return (v === 'light' || v === 'dark') ? v : null;
  } catch {
    return null;
  }
}

function setColorSchemeMode(mode) {
  const meta = getMetaColorScheme();
  try {
    if (mode === 'light' || mode === 'dark') {
      localStorage.setItem('color-scheme', mode);
      localStorage.setItem('mt-theme', JSON.stringify(mode));
      meta.content = mode;
    } else {
      localStorage.removeItem('color-scheme');
      localStorage.removeItem('mt-theme');
      meta.content = 'light dark';
    }
  } catch {
    meta.content = (mode === 'light' || mode === 'dark') ? mode : 'light dark';
  }
}

function toggleHeaderTheme() {
  const stored = getStoredColorScheme();
  const sysDark = matchMedia('(prefers-color-scheme: dark)').matches;
  const currentRendered = stored ?? (sysDark ? 'dark' : 'light');
  const target = currentRendered === 'dark' ? 'light' : 'dark';
  const sysMode = sysDark ? 'dark' : 'light';
  if (target === sysMode) {
    setColorSchemeMode('system');
  } else {
    setColorSchemeMode(target);
  }
}

window.addEventListener('storage', (e) => {
  if (e.key === 'color-scheme') {
    const v = e.newValue;
    getMetaColorScheme().content = (v === 'light' || v === 'dark') ? v : 'light dark';
  }
});

// ---------- Light-Dismiss Fallback for <dialog closedby="any"> ----------

if (!('closedBy' in HTMLDialogElement.prototype)) {
  for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
    let pressedOutside = false;
    const isOutside = (ev) => {
      const r = dialog.getBoundingClientRect();
      return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
    };
    dialog.addEventListener('pointerdown', (ev) => {
      pressedOutside = ev.target === dialog && isOutside(ev);
    });
    dialog.addEventListener('pointerup', (ev) => {
      if (pressedOutside && ev.target === dialog && isOutside(ev)) dialog.close();
      pressedOutside = false;
    });
  }
}

document.addEventListener('click', (e) => {
  const closeBtn = e.target.closest('[data-close-dialog]');
  if (closeBtn) {
    const dlg = document.getElementById(closeBtn.dataset.closeDialog);
    dlg?.close();
  }
});

// ---------- GitHub Config & Contents API ----------

function detectRepo() {
  const host = location.hostname;
  if (!host.endsWith('.github.io')) return {};
  const owner = host.replace(/\.github\.io$/, '');
  const first = location.pathname.split('/').filter(Boolean)[0];
  return { owner, repo: first || host };
}

let config = { branch: 'main', ...detectRepo(), ...store.get('mt-config', {}) };
const repoReady = () => Boolean(config.owner && config.repo);
const canWrite = () => repoReady() && Boolean(config.token);

async function gh(path, { method = 'GET', body, accept = 'application/vnd.github+json', auth = true } = {}) {
  const headers = { Accept: accept, 'X-GitHub-Api-Version': '2022-11-28' };
  if (auth && config.token) headers.Authorization = `Bearer ${config.token}`;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers,
    body: body && JSON.stringify(body),
    cache: 'no-store',
  });
  if (!res.ok) {
    const err = new Error(`GitHub ${res.status}`);
    err.status = res.status;
    try { err.detail = (await res.json()).message; } catch { /* ignore */ }
    throw err;
  }
  return res;
}

const repoPath = (p = '') => `/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}${p}`;

function b64ToUtf8(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

function utf8ToB64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

const contentsUrl = (file, kind) =>
  repoPath(`/contents/${file}?ref=${encodeURIComponent(config.branch || 'main')}&_=${kind}${Date.now()}`);

async function getFileWithSha(file) {
  try {
    const res = await gh(contentsUrl(file, 'meta'));
    const json = await res.json();
    if (!json.sha) throw new Error(`อ่านข้อมูล ${file} ไม่สำเร็จ`);
    if (json.encoding === 'none' || !json.content) {
      const blob = await gh(repoPath(`/git/blobs/${json.sha}`), { accept: 'application/vnd.github.raw+json' });
      return { sha: json.sha, value: await blob.json() };
    }
    return { sha: json.sha, value: JSON.parse(b64ToUtf8(json.content)) };
  } catch (err) {
    if (err.status === 404) return { sha: undefined, value: null };
    throw err;
  }
}

async function mutateFile(file, fn, message) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { sha, value } = await getFileWithSha(file);
    const next = fn(value);
    try {
      await gh(repoPath(`/contents/${file}`), {
        method: 'PUT',
        body: {
          message,
          content: utf8ToB64(JSON.stringify(next, null, 1) + '\n'),
          sha,
          branch: config.branch || 'main',
        },
      });
      return next;
    } catch (err) {
      if ((err.status === 409 || err.status === 422) && attempt < 2) continue;
      throw err;
    }
  }
}

async function readJsonFile(file) {
  if (repoReady()) {
    try {
      const res = await gh(contentsUrl(file, 'raw'), { accept: 'application/vnd.github.raw+json' });
      return await res.json();
    } catch (err) {
      if (err.status === 404) return null;
      if (err.status === 401) throw new Error('GitHub Token ไม่ถูกต้องหรือหมดอายุ');
    }
  }
  const res = await fetch(`./${file}?_=${Date.now()}`, { cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  return res.json();
}

// ---------- Application State ----------

const state = {
  series: [],
  progress: {},
  data: {},
  loaded: false,
  loading: false,
  lastLoad: 0,
  filter: store.get('mt-filter-v2', 'all'),
  view: store.get('mt-view-v2', 'cards'),
  sortMode: store.get('mt-sort-v2', 'smart'),
  tableSort: store.get('mt-table-sort-v2', { key: 'unread', dir: 'descending' }),
  query: '',
  ext: {
    installed: false,
    syncing: false,
    lastSyncAt: null,
    intervalMinutes: 240,
    progress: null,
  },
};

function derive(item) {
  const d = state.data[item.url];
  const chapters = d?.chapters || [];
  const latest = chapters[0] || null;
  const hasProgress = Object.prototype.hasOwnProperty.call(state.progress, item.url) && state.progress[item.url] != null;
  const read = hasProgress ? Number(state.progress[item.url]) : 0;
  const started = hasProgress && read > 0;
  const unread = chapters.filter((c) => c.num > read);
  const next = unread.length ? unread[unread.length - 1] : null;
  const status = chapters.length ? 'ok' : d?.error ? 'error' : 'pending';
  const rawTitle = d?.title || urlKey(d?.seriesUrl || item.url).replace(/^https?:\/\/[^/]+\//, '').replace(/-/g, ' ');
  const { main: mainTitle, sub: subTitle } = splitBilingualTitle(rawTitle);
  const site = d?.site || new URL(d?.seriesUrl || item.url).hostname.replace(/^www\./, '');
  const updated = latest?.date || latest?.firstSeen || d?.lastChange || d?.syncedAt || item.addedAt;
  const pct = latest && latest.num > 0 ? Math.min(100, Math.max(0, Math.round((read / latest.num) * 100))) : 0;

  let bucket = 'pending';
  if (status === 'ok') {
    if (!started) bucket = 'unstarted';
    else if (unread.length > 0) bucket = 'reading-new';
    else bucket = 'caught';
  }

  return {
    ...item,
    d,
    chapters,
    latest,
    read,
    started,
    unread,
    next,
    status,
    bucket,
    title: rawTitle,
    mainTitle,
    subTitle,
    site,
    cover: d?.cover || null,
    seriesLink: d?.seriesUrl || item.url,
    updated,
    updatedTs: toSortableTime(updated),
    pct,
  };
}

function latestSyncedTimestamp() {
  let maxTs = 0;
  for (const d of Object.values(state.data)) {
    const ts = toSortableTime(d?.syncedAt || d?.lastChange);
    if (ts > maxTs) maxTs = ts;
  }
  return maxTs ? new Date(maxTs).toISOString() : null;
}

// ---------- Data Loading ----------

async function load({ quiet = false } = {}) {
  if (state.loading) return;
  state.loading = true;
  els.btnRefresh.classList.add('spin');
  try {
    const [series, progress, data, manual] = await Promise.all([
      readJsonFile('series.json'),
      readJsonFile('progress.json'),
      readJsonFile('data.json'),
      readJsonFile('manual.json'),
    ]);
    state.series = series?.series || [];
    state.progress = progress || {};
    state.data = { ...(data?.series || {}), ...(manual || {}) };
    state.loaded = true;
    state.lastLoad = Date.now();
    renderBanner();
    render();
    updateLastCheckLabel();
    syncConfigToExtension();
  } catch (err) {
    renderBanner(`โหลดข้อมูลไม่สำเร็จ: ${err.message}`);
    if (!state.loaded) render();
    if (!quiet) toast('โหลดข้อมูลไม่สำเร็จ');
  } finally {
    state.loading = false;
    els.btnRefresh.classList.remove('spin');
  }
}

async function updateLastCheckLabel() {
  const extSync = state.ext.lastSyncAt || latestSyncedTimestamp();
  if (state.ext.installed) {
    const hrs = Math.round((state.ext.intervalMinutes || 240) / 60);
    els.lastCheck.textContent = extSync
      ? `ซิงก์ล่าสุด ${relTime(extSync)} · Auto-Sync ทุก ${hrs} ชม.`
      : `เชื่อมต่อ Chrome Extension แล้ว · Auto-Sync ทุก ${hrs} ชม.`;
    return;
  }
  if (extSync) {
    els.lastCheck.textContent = `ข้อมูลอัปเดตล่าสุด ${relTime(extSync)}`;
    return;
  }
  if (!repoReady()) {
    els.lastCheck.textContent = 'โหมดไฟล์ในเครื่อง (Local Preview)';
    return;
  }
  try {
    const res = await gh(repoPath(`/actions/workflows/${WORKFLOW_FILE}/runs?per_page=1`));
    const run = (await res.json()).workflow_runs?.[0];
    if (run) {
      els.lastCheck.textContent = `เช็คล่าสุด ${relTime(run.updated_at)}`;
    }
  } catch {
    els.lastCheck.textContent = '';
  }
}

// ---------- Rendering ----------

function renderBanner(error) {
  const b = els.banner;
  if (error) {
    b.innerHTML = `<span>${esc(error)}</span><button type="button" class="btn-tonal sm" data-banner-act="settings">ตั้งค่า</button>`;
    b.hidden = false;
    return;
  }
  if (!repoReady()) {
    b.innerHTML = `<span>เปิดดูในโหมด Local Preview — เชื่อมต่อ GitHub เพื่อให้บันทึกตอนที่อ่านและดูผ่านมือถือได้</span>
      <button type="button" class="btn-tonal sm" data-banner-act="settings">เชื่อมต่อ GitHub</button>`;
    b.hidden = false;
    return;
  }
  if (!config.token) {
    b.innerHTML = `<span>โหมดอ่านอย่างเดียว — ใส่ GitHub Token เพื่อบันทึกตอนที่อ่านและซิงก์อัตโนมัติ</span>
      <button type="button" class="btn-gemini sm" style="height:32px;font-size:0.82rem" data-banner-act="settings">ใส่ Token</button>`;
    b.hidden = false;
    return;
  }
  b.hidden = true;
}

function smartCompare(a, b) {
  const rank = (x) => {
    if (x.bucket === 'reading-new') return 0;
    if (x.bucket === 'unstarted') return 1;
    if (x.bucket === 'pending' || x.bucket === 'error') return 2;
    return 3; // caught
  };
  const rDiff = rank(a) - rank(b);
  if (rDiff !== 0) return rDiff;
  if (b.updatedTs !== a.updatedTs) return b.updatedTs - a.updatedTs;
  return collator.compare(a.mainTitle, b.mainTitle);
}

function sortItems(list, mode) {
  const copy = [...list];
  if (mode === 'smart') return copy.sort(smartCompare);
  if (mode === 'updated') return copy.sort((a, b) => (b.updatedTs - a.updatedTs) || collator.compare(a.mainTitle, b.mainTitle));
  if (mode === 'unread') return copy.sort((a, b) => (b.unread.length - a.unread.length) || smartCompare(a, b));
  if (mode === 'latest') return copy.sort((a, b) => ((b.latest?.num ?? -1) - (a.latest?.num ?? -1)) || collator.compare(a.mainTitle, b.mainTitle));
  if (mode === 'title') return copy.sort((a, b) => collator.compare(a.mainTitle, b.mainTitle));
  return copy;
}

function renderCardHtml(x) {
  let badgeHtml = '';
  if (x.bucket === 'reading-new') {
    badgeHtml = `<span class="cover-badge badge-new">+${x.unread.length} ตอนใหม่</span>`;
  } else if (x.bucket === 'caught') {
    badgeHtml = `<span class="cover-badge badge-caught">✓ ทันแล้ว</span>`;
  } else if (x.bucket === 'unstarted') {
    badgeHtml = `<span class="cover-badge badge-unset">${x.chapters.length} ตอน</span>`;
  }

  const coverInner = x.cover
    ? `<img src="${esc(x.cover)}" alt="${esc(x.mainTitle)}" loading="lazy" referrerpolicy="no-referrer" data-fallback="${esc(monogram(x.mainTitle))}">`
    : `<div class="cover-fallback">${esc(monogram(x.mainTitle))}</div>`;

  let primaryBtn = `<a class="btn-tonal btn-read-main" href="${esc(x.seriesLink)}" target="_blank" rel="noopener">เปิดหน้าเรื่อง</a>`;
  let quickCaughtBtn = '';

  if (x.status === 'ok') {
    if (x.bucket === 'reading-new' && x.next?.url) {
      primaryBtn = `<a class="btn-gemini btn-read-main" href="${esc(x.next.url)}" target="_blank" rel="noopener" data-act="read" data-num="${x.next.num}">อ่านต่อ ตอนที่ ${fmtNum(x.next.num)}</a>`;
      quickCaughtBtn = `<button type="button" class="card-icon-act" data-act="caught-up" title="ทำเครื่องหมายว่าอ่านทันตอนที่ ${fmtNum(x.latest.num)} แล้ว" aria-label="อ่านทันแล้ว">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>
      </button>`;
    } else if (x.bucket === 'unstarted') {
      const firstCh = x.chapters[x.chapters.length - 1];
      primaryBtn = firstCh?.url
        ? `<a class="btn-tonal btn-read-main" href="${esc(firstCh.url)}" target="_blank" rel="noopener" data-act="read" data-num="${firstCh.num}">เริ่มอ่าน ตอนที่ ${fmtNum(firstCh.num)}</a>`
        : `<a class="btn-tonal btn-read-main" href="${esc(x.seriesLink)}" target="_blank" rel="noopener">เปิดหน้าเรื่อง</a>`;
      quickCaughtBtn = `<button type="button" class="card-icon-act" data-act="caught-up" title="ตั้งว่าอ่านทันตอนล่าสุด (${fmtNum(x.latest.num)}) แล้ว" aria-label="ตั้งว่าอ่านทันตอนล่าสุด">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>
      </button>`;
    } else if (x.latest?.url) {
      primaryBtn = `<a class="btn-tonal btn-read-main" href="${esc(x.latest.url)}" target="_blank" rel="noopener">ดูตอนล่าสุด (${fmtNum(x.latest.num)})</a>`;
    }
  }

  const readLabel = x.started ? `อ่านถึง ${fmtNum(x.read)}` : 'ยังไม่ระบุตอน';
  const latestLabel = x.latest ? `ล่าสุด ${fmtNum(x.latest.num)}` : 'รอซิงก์';

  return `
    <article class="manga-card${x.bucket === 'reading-new' ? ' is-ready' : ''}" data-url="${esc(x.url)}">
      <a class="cover-wrap" href="${esc(x.seriesLink)}" target="_blank" rel="noopener" tabindex="-1">
        ${coverInner}
        ${badgeHtml}
      </a>
      <div class="card-body">
        <div class="card-head">
          <a class="card-title-link" href="${esc(x.seriesLink)}" target="_blank" rel="noopener" title="${esc(x.title)}">${esc(x.mainTitle)}</a>
          ${x.subTitle ? `<div class="card-subtitle" title="${esc(x.subTitle)}">${esc(x.subTitle)}</div>` : ''}
          <div class="card-meta">
            <span class="site-tag">${esc(x.site)}</span>
            ${x.updated ? `<span>${esc(relTime(x.updated))}</span>` : ''}
          </div>
        </div>

        <div class="progress-row">
          <div class="progress-labels">
            <button type="button" class="progress-text-btn" data-act="edit" title="แก้ไขตอนที่อ่านถึง หรือเลือกตอน">${esc(readLabel)}</button>
            <span class="muted-text">${esc(latestLabel)}</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill${x.bucket === 'caught' ? ' done' : ''}" style="width:${x.pct}%"></div>
          </div>
        </div>

        <div class="card-actions">
          ${primaryBtn}
          ${quickCaughtBtn}
          <button type="button" class="card-icon-act" data-act="edit" title="เลือกตอน / แก้เลขตอนที่อ่าน" aria-label="เลือกตอนหรือแก้ไขความคืบหน้า">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>
            </svg>
          </button>
        </div>
      </div>
    </article>`;
}

function createOrUpdateTableRow(existingRow, x, index) {
  const tr = existingRow || document.createElement('tr');
  tr.dataset.url = x.url;
  tr.className = x.bucket === 'reading-new' ? 'row-ready' : '';

  const statusVal = x.bucket === 'reading-new' ? x.unread.length : x.bucket === 'unstarted' ? 0.5 : 0;
  let statusPill = '<span class="tbl-pill unset">รอข้อมูล</span>';
  if (x.bucket === 'reading-new') {
    statusPill = `<button type="button" class="tbl-pill new" data-act="caught-up" title="คลิกเพื่อบันทึกว่าอ่านทันแล้ว">+${x.unread.length} ตอนใหม่</button>`;
  } else if (x.bucket === 'caught') {
    statusPill = `<span class="tbl-pill caught">✓ อ่านทันแล้ว</span>`;
  } else if (x.bucket === 'unstarted') {
    statusPill = `<button type="button" class="tbl-pill unset" data-act="edit">ตั้งตอนที่อ่าน</button>`;
  }

  let readAction = `<a class="btn-tonal sm" href="${esc(x.seriesLink)}" target="_blank" rel="noopener">เปิด</a>`;
  if (x.bucket === 'reading-new' && x.next?.url) {
    readAction = `<a class="btn-gemini" style="height:32px;padding:0 12px;font-size:0.8rem" href="${esc(x.next.url)}" target="_blank" rel="noopener" data-act="read" data-num="${x.next.num}">อ่าน ${fmtNum(x.next.num)}</a>`;
  } else if (x.bucket === 'unstarted' && x.chapters.length) {
    const firstCh = x.chapters[x.chapters.length - 1];
    if (firstCh?.url) {
      readAction = `<a class="btn-tonal sm" href="${esc(firstCh.url)}" target="_blank" rel="noopener" data-act="read" data-num="${firstCh.num}">เริ่มตอน ${fmtNum(firstCh.num)}</a>`;
    }
  }

  const thumbHtml = x.cover
    ? `<img class="tbl-thumb" src="${esc(x.cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
    : `<span class="tbl-thumb cover-fallback" style="font-size:0.75rem">${esc(monogram(x.mainTitle))}</span>`;

  tr.innerHTML = `
    <td class="col-no num" data-value="${index + 1}">${index + 1}</td>
    <td data-value="${esc(x.mainTitle)}">
      <div class="tbl-series">
        ${thumbHtml}
        <div class="tbl-titles">
          <a href="${esc(x.seriesLink)}" target="_blank" rel="noopener" title="${esc(x.title)}">${esc(x.mainTitle)}</a>
          <small>${esc(x.subTitle || x.site)}</small>
        </div>
      </div>
    </td>
    <td class="num" data-value="${x.started ? x.read : -1}">
      <button type="button" class="progress-text-btn" data-act="edit">${x.started ? fmtNum(x.read) : '–'}</button>
    </td>
    <td class="num" data-value="${x.latest?.num ?? -1}">${x.latest ? fmtNum(x.latest.num) : '–'}</td>
    <td class="num" data-value="${statusVal}">${statusPill}</td>
    <td class="col-updated" data-value="${x.updatedTs}">${x.updated ? esc(relTime(x.updated)) : '–'}</td>
    <td class="col-actions">
      <div class="tbl-actions">
        ${readAction}
        <button type="button" class="btn-tonal sm" data-act="edit" title="เลือกตอน / แก้ไข">แก้ไข</button>
      </div>
    </td>`;
  return tr;
}

// Reorder existing <tr> elements using moveBefore (with appendChild fallback) per Modern Web Guidance
function reorderTableDom(orderedRows) {
  const move = typeof els.tableBody.moveBefore === 'function'
    ? (row) => els.tableBody.moveBefore(row, null)
    : (row) => els.tableBody.appendChild(row);
  for (const row of orderedRows) {
    move(row);
  }
}

function render() {
  if (!state.loaded) return;

  const all = state.series.map(derive);
  const readingNew = all.filter((x) => x.bucket === 'reading-new');
  const caught = all.filter((x) => x.bucket === 'caught');
  const unstarted = all.filter((x) => x.bucket === 'unstarted');

  const unreadStartedTotal = readingNew.reduce((sum, x) => sum + x.unread.length, 0);
  const totalKnownChapters = all.reduce((sum, x) => sum + x.chapters.length, 0);

  els.statReadingNew.textContent = String(readingNew.length);
  els.statReadingChapters.textContent = unreadStartedTotal > 0 ? `เรื่อง (+${unreadStartedTotal} ตอนใหม่)` : 'เรื่อง';
  els.statCaught.textContent = String(caught.length);
  els.statUnstarted.textContent = String(unstarted.length);
  els.statTotal.textContent = String(all.length);
  els.statTotalChapters.textContent = `เรื่อง (${totalKnownChapters.toLocaleString()} ตอน)`;

  $('#count-all').textContent = String(all.length);
  $('#count-reading-new').textContent = String(readingNew.length);
  $('#count-caught').textContent = String(caught.length);
  $('#count-unstarted').textContent = String(unstarted.length);

  document.querySelectorAll('.chip[data-filter]').forEach((chip) => {
    const active = chip.dataset.filter === state.filter;
    chip.classList.toggle('on', active);
    chip.setAttribute('aria-selected', String(active));
  });

  document.querySelectorAll('.view-btn[data-view]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.view === state.view));
  });
  els.sortSelect.value = state.sortMode;

  let filtered = all;
  if (state.filter === 'reading-new') filtered = readingNew;
  else if (state.filter === 'caught') filtered = caught;
  else if (state.filter === 'unstarted') filtered = unstarted;

  const q = state.query.trim().toLowerCase();
  if (q) {
    filtered = filtered.filter((x) => `${x.title} ${x.site}`.toLowerCase().includes(q));
  }

  const sorted = sortItems(filtered, state.sortMode);

  if (!sorted.length) {
    els.cardsView.hidden = true;
    els.tableView.hidden = true;
    els.empty.hidden = false;
    if (!all.length) {
      els.empty.innerHTML = '<h3>เริ่มต้นติดตามมังงะเรื่องแรก</h3><p>วางลิงก์หน้าเรื่องหรือลิงก์ตอนที่อ่านล่าสุดในช่องด้านบนได้เลย</p>';
    } else if (state.filter === 'reading-new' && !q) {
      els.empty.innerHTML = '<h3>อ่านทันครบทุกเรื่องที่กำลังติดตามแล้ว! 🎉</h3><p>เมื่อมีตอนใหม่ออก ระบบ Auto-Sync ทุก 4 ชม. จะนำมาแสดงที่นี่ให้อัตโนมัติ</p>';
    } else {
      els.empty.innerHTML = '<h3>ไม่พบรายการที่ตรงกับเงื่อนไข</h3><p>ลองเปลี่ยนตัวกรองหรือคำค้นหาดูอีกครั้ง</p>';
    }
    return;
  }

  els.empty.hidden = true;

  if (state.view === 'cards') {
    els.tableView.hidden = true;
    els.cardsView.hidden = false;
    els.cardsView.innerHTML = sorted.map(renderCardHtml).join('');
  } else {
    els.cardsView.hidden = true;
    els.tableView.hidden = false;

    const existingByUrl = new Map(
      [...els.tableBody.querySelectorAll('tr[data-url]')].map((tr) => [tr.dataset.url, tr])
    );
    const wantedUrls = new Set(sorted.map((x) => x.url));
    for (const [u, tr] of existingByUrl.entries()) {
      if (!wantedUrls.has(u)) tr.remove();
    }

    const rows = sorted.map((x, idx) => {
      const existing = existingByUrl.get(x.url);
      const tr = createOrUpdateTableRow(existing, x, idx);
      if (!existing) els.tableBody.appendChild(tr);
      return tr;
    });

    if (state.tableSort?.key) {
      applyTableSortOrder(rows, state.tableSort.key, state.tableSort.dir, false);
    } else {
      reorderTableDom(rows);
    }
  }
}

function applyTableSortOrder(rowsInput, key, direction, announce = true) {
  const headers = [...els.table.tHead.rows[0].cells];
  const th = headers.find((h) => h.dataset.sort === key);
  if (!th) return;

  for (const h of headers) h.removeAttribute('aria-sort');
  th.setAttribute('aria-sort', direction);

  const colIdx = th.cellIndex;
  const type = th.dataset.type;
  const factor = direction === 'ascending' ? 1 : -1;
  const rows = [...rowsInput];
  const valMap = new Map(rows.map((r) => [
    r,
    type === 'number' ? Number(r.cells[colIdx].dataset.value ?? 0) : (r.cells[colIdx].dataset.value ?? ''),
  ]));

  rows.sort((a, b) => {
    const va = valMap.get(a);
    const vb = valMap.get(b);
    return factor * (type === 'number' ? va - vb : collator.compare(String(va), String(vb)));
  });

  reorderTableDom(rows);
  rows.forEach((r, idx) => {
    r.cells[0].textContent = String(idx + 1);
  });

  if (announce) {
    const colLabel = th.querySelector('button')?.textContent.trim() || key;
    const dirTh = direction === 'ascending' ? 'น้อยไปมาก' : 'มากไปน้อย';
    els.sortAnnouncer.textContent = `เรียงตารางตาม ${colLabel} แบบ${dirTh} ทั้งหมด ${rows.length} เรื่อง`;
  }
}

// Graceful cover image fallback
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img instanceof HTMLImageElement && img.dataset.fallback) {
    const div = document.createElement('div');
    div.className = 'cover-fallback';
    div.textContent = img.dataset.fallback;
    img.replaceWith(div);
  }
}, true);

// ---------- User Mutations (Progress, Add, Remove) ----------

function requireWrite() {
  if (canWrite()) return true;
  toast('กรุณาใส่ GitHub Token ในหน้าตั้งค่าก่อนบันทึกข้อมูล');
  openSettingsDialog();
  return false;
}

async function setProgress(url, num, { silent = false } = {}) {
  if (!requireWrite()) return;
  const before = state.progress[url];
  state.progress = { ...state.progress, [url]: num };
  render();
  try {
    state.progress = await mutateFile(
      'progress.json',
      (p) => ({ ...(p || {}), [url]: num }),
      `Read ${fmtNum(num)}`
    );
    render();
    notifyExtensionDataChanged();
    if (!silent) toast(`บันทึกแล้ว: อ่านถึงตอนที่ ${fmtNum(num)}`);
  } catch (err) {
    if (before === undefined) {
      const copy = { ...state.progress };
      delete copy[url];
      state.progress = copy;
    } else {
      state.progress = { ...state.progress, [url]: before };
    }
    render();
    toast(`บันทึกไม่สำเร็จ (${err.detail || err.message})`);
  }
}

function chapterFromUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const slug = decodeURIComponent(u.pathname).replace(/\/+$/, '');
    const m = slug.match(/(?:ตอนที่-|chapter-|ep-)(\d+(?:[.-]\d+)?)$/i) || slug.match(/-(\d+(?:\.\d+)?)$/);
    if (!m) return null;
    // Avoid mistaking "level-2" in series slug for chapter 2 when there's no chapter keyword
    if (/level-\d+$/i.test(slug) && !/ตอนที่|chapter/i.test(slug)) return null;
    return Number(m[1].replace('-', '.'));
  } catch {
    return null;
  }
}

async function addSeries(raw) {
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    els.addError.textContent = 'ลิงก์ไม่ถูกต้อง กรุณาคัดลอก URL เต็มจากแถบที่อยู่เบราว์เซอร์';
    els.addError.hidden = false;
    return;
  }
  if (!/^https?:$/.test(url.protocol)) {
    els.addError.textContent = 'ลิงก์ต้องขึ้นต้นด้วย http:// หรือ https://';
    els.addError.hidden = false;
    return;
  }
  url.hash = '';
  url.search = '';
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  const href = url.href;
  const key = urlKey(href);

  const dup = state.series.find(
    (s) => urlKey(s.url) === key || urlKey(state.data[s.url]?.seriesUrl || '') === key
  );
  if (dup) {
    els.addError.textContent = 'การ์ตูนเรื่องนี้อยู่ในรายการติดตามของคุณแล้ว';
    els.addError.hidden = false;
    return;
  }
  if (!requireWrite()) return;

  els.addSubmit.setAttribute('aria-busy', 'true');
  try {
    const ch = chapterFromUrl(href);
    if (ch != null) {
      state.progress = await mutateFile(
        'progress.json',
        (p) => ({ ...(p || {}), [href]: ch }),
        `Set initial progress ${fmtNum(ch)}`
      );
    }
    const syncOnly = SYNC_ONLY_HOST.test(url.hostname);
    const entry = { url: href, addedAt: new Date().toISOString(), ...(syncOnly && { manual: true }) };
    const saved = await mutateFile('series.json', (s) => {
      const list = s?.series || [];
      return { series: list.some((x) => urlKey(x.url) === key) ? list : [...list, entry] };
    }, 'Add series');
    state.series = saved.series;
    els.addUrl.value = '';
    render();

    if (state.ext.installed) {
      toast('เพิ่มเรื่องแล้ว กำลังดึงข้อมูลตอนและรูปปกอัตโนมัติ…');
      window.postMessage({ source: 'mt-webapp', type: 'MT_WEB_SYNC_ONE', url: href }, '*');
    } else if (syncOnly) {
      toast('เพิ่มเรื่องแล้ว ติดตั้ง Chrome Extension เพื่อให้ดึงตอนอัตโนมัติทุก 4 ชม.', 4500);
    } else {
      toast('เพิ่มเรื่องแล้ว ระบบกำลังดึงข้อมูลตอนล่าสุด…', 4200);
      setTimeout(() => load({ quiet: true }), 75000);
    }
  } catch (err) {
    els.addError.textContent = `เพิ่มไม่สำเร็จ (${err.detail || err.message})`;
    els.addError.hidden = false;
  } finally {
    els.addSubmit.removeAttribute('aria-busy');
  }
}

async function removeSeries(url) {
  const item = state.series.find((s) => s.url === url);
  if (!item || !requireWrite()) return;
  const title = state.data[url]?.title || url;
  if (!confirm(`ต้องการเลิกติดตาม "${title}" ใช่หรือไม่?`)) return;

  try {
    const saved = await mutateFile(
      'series.json',
      (s) => ({ series: (s?.series || []).filter((i) => i.url !== url) }),
      'Remove series'
    );
    state.series = saved.series;
    render();

    mutateFile('progress.json', (p) => { const n = { ...(p || {}) }; delete n[url]; return n; }, 'Remove progress')
      .then((p) => { state.progress = p; render(); })
      .catch(() => {});
    if (item.manual) {
      mutateFile('manual.json', (m) => { const n = { ...(m || {}) }; delete n[url]; return n; }, 'Remove manual data')
        .catch(() => {});
    }
    notifyExtensionDataChanged();
    toast(`เลิกติดตาม "${splitBilingualTitle(title).main}" แล้ว`);
  } catch (err) {
    toast(`ลบไม่สำเร็จ (${err.detail || err.message})`);
  }
}

// ---------- Progress & Chapter Picker Modal ----------

let activeProgressUrl = null;

function renderModalChapterList(x, query = '') {
  const q = query.trim().toLowerCase();
  const chapters = q
    ? x.chapters.filter((c) => `${c.num} ${c.name || ''}`.toLowerCase().includes(q))
    : x.chapters;

  els.chapterCount.textContent = String(x.chapters.length);
  if (!chapters.length) {
    els.chapterListBox.innerHTML = `<div class="ch-item"><span class="muted-text">ไม่พบตอนที่ค้นหา</span></div>`;
    return;
  }

  els.chapterListBox.innerHTML = chapters.slice(0, 250).map((c) => {
    const isCurrent = x.started && c.num === x.read;
    const isRead = x.started && c.num <= x.read;
    return `
      <div class="ch-item${isCurrent ? ' is-current' : isRead ? ' is-read' : ''}">
        <div class="ch-item-left">
          <strong>ตอนที่ ${fmtNum(c.num)}</strong>
          ${c.date ? `<small class="muted-text">${esc(relTime(c.date))}</small>` : ''}
        </div>
        <div class="ch-item-actions">
          <button type="button" class="btn-tonal sm" data-pick-ch="${c.num}">ตั้งอ่านถึง</button>
          ${c.url ? `<a class="btn-tonal sm" href="${esc(c.url)}" target="_blank" rel="noopener" data-open-ch="${c.num}">เปิดอ่าน</a>` : ''}
        </div>
      </div>`;
  }).join('');
}

function openProgressDialog(url) {
  const raw = state.series.find((s) => s.url === url);
  if (!raw) return;
  const x = derive(raw);
  activeProgressUrl = url;

  els.progressTitle.textContent = x.mainTitle;
  els.progressSub.textContent = x.subTitle
    ? `${x.subTitle} · ล่าสุดตอนที่ ${x.latest ? fmtNum(x.latest.num) : '–'}`
    : `${x.site} · ล่าสุดตอนที่ ${x.latest ? fmtNum(x.latest.num) : '–'}`;

  if (x.cover) {
    els.progressCover.src = x.cover;
    els.progressCover.hidden = false;
  } else {
    els.progressCover.hidden = true;
  }

  els.progressInput.value = x.started ? x.read : (x.latest?.num ?? 0);
  els.progressError.hidden = true;
  els.chapterSearch.value = '';
  renderModalChapterList(x, '');
  els.progressDialog.showModal();
}

$('#progress-dec').addEventListener('click', () => {
  const cur = Number(els.progressInput.value || 0);
  els.progressInput.value = String(Math.max(0, cur - 1));
});
$('#progress-inc').addEventListener('click', () => {
  const cur = Number(els.progressInput.value || 0);
  els.progressInput.value = String(cur + 1);
});
$('#progress-max').addEventListener('click', () => {
  const raw = state.series.find((s) => s.url === activeProgressUrl);
  if (!raw) return;
  const x = derive(raw);
  if (x.latest) els.progressInput.value = String(x.latest.num);
});

els.chapterSearch.addEventListener('input', () => {
  const raw = state.series.find((s) => s.url === activeProgressUrl);
  if (raw) renderModalChapterList(derive(raw), els.chapterSearch.value);
});

els.chapterListBox.addEventListener('click', (e) => {
  const pickBtn = e.target.closest('[data-pick-ch]');
  if (pickBtn) {
    const num = Number(pickBtn.dataset.pickCh);
    els.progressDialog.close();
    setProgress(activeProgressUrl, num);
    return;
  }
  const openLink = e.target.closest('[data-open-ch]');
  if (openLink) {
    const num = Number(openLink.dataset.openCh);
    els.progressDialog.close();
    if (canWrite()) setProgress(activeProgressUrl, num, { silent: true });
  }
});

$('#progress-remove').addEventListener('click', () => {
  const target = activeProgressUrl;
  els.progressDialog.close();
  if (target) removeSeries(target);
});

els.progressForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const val = Number(els.progressInput.value);
  if (!Number.isFinite(val) || val < 0) {
    els.progressError.textContent = 'กรุณาระบุเลขตอนที่ถูกต้อง (ตั้งแต่ 0 ขึ้นไป)';
    els.progressError.hidden = false;
    return;
  }
  els.progressDialog.close();
  setProgress(activeProgressUrl, val);
});

// ---------- Settings Dialog ----------

function openSettingsDialog() {
  const f = els.settingsForm.elements;
  f.owner.value = config.owner || 'ZNONTAKORNP';
  f.repo.value = config.repo || 'manga-tracker';
  f.branch.value = config.branch || 'main';
  f.token.value = config.token || '';
  const storedScheme = getStoredColorScheme() || 'system';
  f.themeMode.value = storedScheme;
  els.settingsError.hidden = true;
  els.settingsDialog.showModal();
}

$('#settings-clear').addEventListener('click', () => {
  els.settingsForm.elements.token.value = '';
});

els.settingsForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = els.settingsForm.elements;
  setColorSchemeMode(f.themeMode.value);

  const next = {
    owner: f.owner.value.trim(),
    repo: f.repo.value.trim(),
    branch: f.branch.value.trim() || 'main',
    token: f.token.value.trim(),
  };
  if (!next.owner || !next.repo) {
    els.settingsError.textContent = 'กรุณาระบุ GitHub Owner และ Repository';
    els.settingsError.hidden = false;
    return;
  }

  const saveBtn = $('#settings-save');
  saveBtn.setAttribute('aria-busy', 'true');
  const prev = config;
  config = next;
  try {
    const res = await gh(repoPath(''));
    const repo = await res.json();
    if (next.token && !repo.permissions?.push) {
      throw Object.assign(new Error('Token นี้ไม่มีสิทธิ์เขียน Repository (ต้องเปิด Contents: Read and write)'), { friendly: true });
    }
    store.set('mt-config', next);
    syncConfigToExtension();
    els.settingsDialog.close();
    toast('บันทึกการตั้งค่าเรียบร้อยแล้ว');
    load();
  } catch (err) {
    config = prev;
    els.settingsError.textContent = err.friendly ? err.message
      : err.status === 401 ? 'Token ไม่ถูกต้องหรือหมดอายุ'
      : err.status === 404 ? 'ไม่พบ Repository นี้ หรือ Token ไม่มีสิทธิ์เข้าถึง'
      : `เชื่อมต่อไม่สำเร็จ (${err.message})`;
    els.settingsError.hidden = false;
  } finally {
    saveBtn.removeAttribute('aria-busy');
  }
});

// ---------- Companion Chrome Extension Bridge ----------

function syncConfigToExtension() {
  if (!repoReady()) return;
  window.postMessage({
    source: 'mt-webapp',
    type: 'MT_WEB_CONFIG',
    config: {
      owner: config.owner,
      repo: config.repo,
      branch: config.branch || 'main',
      token: config.token || '',
    },
  }, '*');
}

function notifyExtensionDataChanged() {
  window.postMessage({ source: 'mt-webapp', type: 'MT_WEB_DATA_CHANGED' }, '*');
}

function updateExtensionUi() {
  const { installed, syncing, progress, lastSyncAt, intervalMinutes } = state.ext;
  els.extDot.className = `status-dot${syncing ? ' syncing' : installed ? ' online' : ''}`;

  if (syncing) {
    els.btnExtSync.classList.add('spin');
    const cur = progress?.current ?? 0;
    const tot = progress?.total ?? state.series.length;
    const pct = tot > 0 ? Math.round((cur / tot) * 100) : 15;
    els.extSyncLabel.textContent = `กำลังซิงก์ ${cur}/${tot}…`;
    els.syncBar.hidden = false;
    els.syncText.textContent = progress?.title
      ? `กำลังเช็คตอนใหม่ (${cur}/${tot}): ${progress.title}`
      : `กำลังซิงก์ข้อมูลมังงะทั้ง ${tot} เรื่อง…`;
    els.syncPct.textContent = `${pct}%`;
    els.syncFill.style.width = `${pct}%`;
  } else {
    els.btnExtSync.classList.remove('spin');
    els.syncBar.hidden = true;
    const hrs = Math.round((intervalMinutes || 240) / 60);
    els.extSyncLabel.textContent = installed ? `Auto-Sync ${hrs} ชม.` : 'ตั้งค่า Auto-Sync';
  }

  els.extConnectedPanel.hidden = !installed;
  els.extInstallPanel.hidden = installed;
  if (installed) {
    const hrs = Math.round((intervalMinutes || 240) / 60);
    els.extIntervalLabel.textContent = `${hrs} ชั่วโมง`;
    els.extIntervalSelect.value = String(intervalMinutes || 240);
    els.extLastSync.textContent = lastSyncAt ? `ซิงก์ล่าสุด ${relTime(lastSyncAt)}` : 'พร้อมซิงก์';
    els.extRunNow.disabled = syncing;
  }
  updateLastCheckLabel();
}

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const msg = event.data;
  if (!msg || msg.source !== 'mt-extension') return;

  if (msg.type === 'MT_EXT_STATE') {
    const wasSyncing = state.ext.syncing;
    state.ext = {
      installed: true,
      syncing: Boolean(msg.syncing),
      lastSyncAt: msg.lastSyncAt || state.ext.lastSyncAt,
      intervalMinutes: msg.intervalMinutes || 240,
      progress: msg.progress || null,
    };
    // If Extension has a token and Web App doesn't yet, adopt it seamlessly!
    if (msg.config?.token && !config.token) {
      config = { ...config, ...msg.config };
      store.set('mt-config', config);
      renderBanner();
    }
    updateExtensionUi();
    if (wasSyncing && !state.ext.syncing) {
      load({ quiet: true });
      if (msg.summary) toast(msg.summary);
    }
  } else if (msg.type === 'MT_EXT_REFRESH_DATA') {
    load({ quiet: true });
  }
});

els.btnExtSync.addEventListener('click', () => {
  els.extDialog.showModal();
});

els.extRunNow.addEventListener('click', () => {
  if (!requireWrite()) return;
  syncConfigToExtension();
  window.postMessage({ source: 'mt-webapp', type: 'MT_WEB_TRIGGER_SYNC' }, '*');
  els.extDialog.close();
  toast('เริ่มซิงก์ข้อมูลทุกเรื่องในพื้นหลังแล้ว…');
});

els.extIntervalSelect.addEventListener('change', () => {
  const mins = Number(els.extIntervalSelect.value) || 240;
  state.ext.intervalMinutes = mins;
  window.postMessage({ source: 'mt-webapp', type: 'MT_WEB_SET_INTERVAL', intervalMinutes: mins }, '*');
  updateExtensionUi();
  toast(`ตั้งเวลา Auto-Sync เป็นทุก ${Math.round(mins / 60)} ชั่วโมงแล้ว`);
});

// ---------- Legacy #sync= Hash Support ----------

let syncPayload = null;

function matchSeries(item) {
  const u = urlKey(item.seriesUrl);
  const key = titleKey(item.title);
  const tracked = state.series.map(derive);
  return tracked.find((x) => urlKey(x.seriesLink) === u)
    || (key && tracked.find((x) => titleKey(x.title) === key));
}

function openSyncFromHash() {
  const m = location.hash.match(/^#sync=([\w-]+)$/);
  if (!m) return;
  history.replaceState(null, '', location.pathname + location.search);
  try {
    syncPayload = decodePayload(m[1]);
  } catch {
    toast('ข้อมูลซิงก์ไม่ถูกต้อง');
    return;
  }
  if (!state.loaded) return;
  const { site, items } = syncPayload;
  $('#sync-dialog-title').textContent = `ซิงก์จาก ${site}`;
  $('#sync-note').textContent = `พบข้อมูล ${items.length} เรื่อง`;
  els.syncList.innerHTML = items.map((it, idx) => {
    const matched = matchSeries(it);
    return `<label style="display:flex;gap:8px;align-items:center;padding:6px 0">
      <input type="checkbox" name="pick" value="${idx}" data-url="${esc(matched?.url || it.seriesUrl)}" checked>
      <span><strong>${esc(it.title)}</strong> <small class="muted-text">(ล่าสุด ${fmtNum(it.chapters[0].num)})</small></span>
    </label>`;
  }).join('');
  els.syncDialog.showModal();
}

els.syncForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!syncPayload || !requireWrite()) return;
  const picks = [...els.syncList.querySelectorAll('[name=pick]:checked')].map((c) => ({
    url: c.dataset.url,
    item: syncPayload.items[Number(c.value)],
  }));
  if (!picks.length) return;
  const btn = $('#sync-save');
  btn.setAttribute('aria-busy', 'true');
  const now = new Date().toISOString();
  try {
    const manual = await mutateFile('manual.json', (m) => {
      const next = { ...(m || {}) };
      for (const { url, item } of picks) {
        next[url] = mergeSeries(next[url] || state.data[url], item, syncPayload.site, now);
      }
      return next;
    }, `Sync ${picks.length} series from ${syncPayload.site}`);
    state.data = { ...state.data, ...manual };
    els.syncDialog.close();
    render();
    toast(`ซิงก์สำเร็จ ${picks.length} เรื่อง`);
  } catch (err) {
    els.syncError.textContent = err.detail || err.message;
    els.syncError.hidden = false;
  } finally {
    btn.removeAttribute('aria-busy');
  }
});

window.addEventListener('hashchange', openSyncFromHash);

// ---------- Delegated Event Listeners ----------

function handleSeriesAction(e) {
  const actEl = e.target.closest('[data-act]');
  const container = e.target.closest('[data-url]');
  if (!actEl || !container) return;

  const url = container.dataset.url;
  const act = actEl.dataset.act;

  if (act === 'read') {
    const num = Number(actEl.dataset.num);
    if (canWrite()) setProgress(url, num, { silent: true });
    else toast('เปิดอ่านตอนใหม่แล้ว (ใส่ GitHub Token เพื่อให้จำตอนอัตโนมัติ)');
  } else if (act === 'caught-up') {
    const raw = state.series.find((s) => s.url === url);
    if (!raw) return;
    const x = derive(raw);
    if (x.latest) setProgress(url, x.latest.num);
  } else if (act === 'edit') {
    openProgressDialog(url);
  }
}

els.cardsView.addEventListener('click', handleSeriesAction);
els.tableBody.addEventListener('click', handleSeriesAction);

els.table.tHead.addEventListener('click', (e) => {
  const btn = e.target.closest('th[data-sort] > button');
  if (!btn) return;
  const th = btn.closest('th');
  const key = th.dataset.sort;
  const nextDir = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending';
  state.tableSort = { key, dir: nextDir };
  store.set('mt-table-sort-v2', state.tableSort);
  const rows = [...els.tableBody.querySelectorAll('tr[data-url]')];
  applyTableSortOrder(rows, key, nextDir, true);
});

document.querySelectorAll('.chip[data-filter]').forEach((chip) => {
  chip.addEventListener('click', () => {
    state.filter = chip.dataset.filter;
    store.set('mt-filter-v2', state.filter);
    render();
  });
});

document.querySelectorAll('[data-filter-jump]').forEach((card) => {
  card.addEventListener('click', () => {
    state.filter = card.dataset.filterJump;
    store.set('mt-filter-v2', state.filter);
    render();
  });
});

document.querySelectorAll('.view-btn[data-view]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.view = btn.dataset.view;
    store.set('mt-view-v2', state.view);
    render();
  });
});

els.sortSelect.addEventListener('change', () => {
  state.sortMode = els.sortSelect.value;
  store.set('mt-sort-v2', state.sortMode);
  state.tableSort = null;
  render();
});

els.search.addEventListener('input', () => {
  state.query = els.search.value;
  render();
});

els.addForm.addEventListener('submit', (e) => {
  e.preventDefault();
  els.addError.hidden = true;
  if (!els.addUrl.value.trim()) {
    els.addError.textContent = 'กรุณาวางลิงก์การ์ตูนก่อนกดติดตาม';
    els.addError.hidden = false;
    return;
  }
  addSeries(els.addUrl.value);
});
els.addUrl.addEventListener('input', () => { els.addError.hidden = true; });

els.banner.addEventListener('click', (e) => {
  if (e.target.closest('[data-banner-act="settings"]')) openSettingsDialog();
});

els.btnRefresh.addEventListener('click', () => load());
els.btnTheme.addEventListener('click', toggleHeaderTheme);
els.btnSettings.addEventListener('click', openSettingsDialog);

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && Date.now() - state.lastLoad > 60000) {
    load({ quiet: true });
  }
});
setInterval(() => {
  if (document.visibilityState === 'visible') load({ quiet: true });
}, AUTO_RELOAD_MS);

// ---------- Boot ----------

load().then(() => {
  openSyncFromHash();
  window.postMessage({ source: 'mt-webapp', type: 'MT_WEB_PING' }, '*');
});
