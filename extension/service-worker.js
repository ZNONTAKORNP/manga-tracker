// Manga Tracker — Manifest V3 Service Worker
// Strictly stateless across restarts: all mutable state lives in chrome.storage.local / chrome.storage.session.

const ALARM_NAME = 'mt-auto-sync';
const DEFAULT_INTERVAL_MINUTES = 240; // 4 hours
const DEFAULT_CONFIG = {
  owner: 'ZNONTAKORNP',
  repo: 'manga-tracker',
  branch: 'main',
  token: '',
};

const THAI_MONTHS = [
  'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
  'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม',
];

function urlKey(u) {
  try {
    return decodeURIComponent(u).toLowerCase().replace(/\/+$/, '');
  } catch {
    return String(u || '').toLowerCase().replace(/\/+$/, '');
  }
}

function titleKey(title) {
  const key = String(title || '').split(/[\u0E00-\u0E7F]/)[0]
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, '')
    .trim()
    .replace(/^the /, '')
    .replace(/ /g, '');
  return key.length >= 4 ? key : null;
}

function fmtNum(n) {
  return Number.isInteger(n) ? String(n) : String(+Number(n).toFixed(2));
}

function parseThaiDate(s) {
  const m = String(s || '').trim().match(/^(\S+)\s+(\d{1,2}),\s*(\d{4})$/);
  if (!m) return null;
  const month = THAI_MONTHS.indexOf(m[1]);
  if (month < 0) return null;
  const year = Number(m[3]) > 2400 ? Number(m[3]) - 543 : Number(m[3]);
  return `${year}-${String(month + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------- Storage Helpers ----------

async function getConfig() {
  const { mtConfig } = await chrome.storage.local.get('mtConfig');
  return { ...DEFAULT_CONFIG, ...(mtConfig || {}) };
}

async function getSyncMeta() {
  const local = await chrome.storage.local.get({
    mtIntervalMinutes: DEFAULT_INTERVAL_MINUTES,
    mtLastSyncAt: null,
  });
  const session = await chrome.storage.session.get({
    syncState: 'idle',
    syncProgress: null,
  });
  const config = await getConfig();
  return {
    installed: true,
    syncing: session.syncState === 'syncing',
    progress: session.syncProgress,
    lastSyncAt: local.mtLastSyncAt,
    intervalMinutes: local.mtIntervalMinutes || DEFAULT_INTERVAL_MINUTES,
    config,
  };
}

async function ensureAlarm(periodInMinutes) {
  const existing = await chrome.alarms.get(ALARM_NAME);
  const target = Number(periodInMinutes) || DEFAULT_INTERVAL_MINUTES;
  if (!existing || existing.periodInMinutes !== target) {
    await chrome.alarms.clear(ALARM_NAME);
    await chrome.alarms.create(ALARM_NAME, { periodInMinutes: target });
  }
}

// ---------- GitHub Contents API ----------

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

async function ghRequest(cfg, path, { method = 'GET', body, accept = 'application/vnd.github+json' } = {}) {
  const headers = {
    Accept: accept,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
  if (body) headers['Content-Type'] = 'application/json';

  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  if (!res.ok) {
    let detail = '';
    try {
      const errJson = await res.json();
      detail = errJson.message || '';
    } catch { /* ignore */ }
    const err = new Error(detail || `GitHub HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res;
}

function repoBase(cfg, suffix = '') {
  return `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}${suffix}`;
}

async function readRepoJson(cfg, file) {
  try {
    const url = repoBase(cfg, `/contents/${file}?ref=${encodeURIComponent(cfg.branch || 'main')}&_=${Date.now()}`);
    const res = await ghRequest(cfg, url, { accept: 'application/vnd.github.raw+json' });
    return await res.json();
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

async function getFileWithSha(cfg, file) {
  try {
    const url = repoBase(cfg, `/contents/${file}?ref=${encodeURIComponent(cfg.branch || 'main')}&_=meta${Date.now()}`);
    const res = await ghRequest(cfg, url);
    const json = await res.json();
    if (!json.sha) throw new Error(`Missing SHA for ${file}`);
    if (json.encoding === 'none' || !json.content) {
      const blobRes = await ghRequest(cfg, repoBase(cfg, `/git/blobs/${json.sha}`), {
        accept: 'application/vnd.github.raw+json',
      });
      return { sha: json.sha, value: await blobRes.json() };
    }
    return { sha: json.sha, value: JSON.parse(b64ToUtf8(json.content)) };
  } catch (err) {
    if (err.status === 404) return { sha: undefined, value: null };
    throw err;
  }
}

async function mutateRepoFile(cfg, file, mutator, commitMessage) {
  if (!cfg.owner || !cfg.repo || !cfg.token) {
    throw new Error('ยังไม่ได้ตั้งค่า GitHub Token');
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const { sha, value } = await getFileWithSha(cfg, file);
    const next = mutator(value);
    if (next === undefined) return value;
    try {
      await ghRequest(cfg, repoBase(cfg, `/contents/${file}`), {
        method: 'PUT',
        body: {
          message: commitMessage,
          content: utf8ToB64(JSON.stringify(next, null, 1) + '\n'),
          sha,
          branch: cfg.branch || 'main',
        },
      });
      return next;
    } catch (err) {
      if ((err.status === 409 || err.status === 422) && attempt < 2) {
        await sleep(500 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
  throw new Error(`บันทึก ${file} ไม่สำเร็จหลังลองซ้ำ`);
}

async function loadAllRepoData(cfg) {
  const [seriesDoc, progressDoc, dataDoc, manualDoc] = await Promise.all([
    readRepoJson(cfg, 'series.json'),
    readRepoJson(cfg, 'progress.json'),
    readRepoJson(cfg, 'data.json'),
    readRepoJson(cfg, 'manual.json'),
  ]);
  const series = seriesDoc?.series || [];
  const progress = progressDoc || {};
  const combined = { ...(dataDoc?.series || {}), ...(manualDoc || {}) };
  await chrome.storage.local.set({
    mtCachedSnapshot: { series, progress, data: combined, fetchedAt: Date.now() },
  });
  await updateActionBadge(series, progress, combined);
  return { series, progress, dataDoc: dataDoc || { series: {} }, manual: manualDoc || {}, combined };
}

async function updateActionBadge(series, progress, combined) {
  let readySeriesCount = 0;
  for (const s of series) {
    const d = combined[s.url];
    const chapters = d?.chapters || [];
    const hasRead = Object.prototype.hasOwnProperty.call(progress, s.url) && Number(progress[s.url]) > 0;
    if (!hasRead || !chapters.length) continue;
    const read = Number(progress[s.url]);
    if (chapters[0].num > read) readySeriesCount++;
  }
  await chrome.action.setBadgeText({ text: readySeriesCount > 0 ? String(readySeriesCount) : '' });
  if (readySeriesCount > 0) {
    await chrome.action.setBadgeBackgroundColor({ color: '#2B7DE9' });
  }
}

// ---------- Broadcast to Open Tracker Tabs ----------

async function broadcastToTrackerTabs(type, payload = {}) {
  try {
    const tabs = await chrome.tabs.query({
      url: [
        'https://znontakornp.github.io/manga-tracker/*',
        'http://localhost/*',
        'http://127.0.0.1/*',
      ],
    });
    for (const tab of tabs) {
      if (!tab.id) continue;
      try {
        await chrome.tabs.sendMessage(tab.id, { type, ...payload });
      } catch { /* content script not ready yet */ }
    }
  } catch { /* ignore */ }
}

// ---------- Offscreen HTML Parser Management ----------

async function ensureOffscreenParser() {
  if (await chrome.offscreen.hasDocument()) return;
  const { creatingOffscreen } = await chrome.storage.session.get({ creatingOffscreen: false });
  if (creatingOffscreen) {
    await sleep(350);
    return;
  }
  await chrome.storage.session.set({ creatingOffscreen: true });
  try {
    if (!(await chrome.offscreen.hasDocument())) {
      await chrome.offscreen.createDocument({
        url: 'offscreen/offscreen.html',
        reasons: ['DOM_PARSER'],
        justification: 'Parse MangaReader series HTML to extract chapter lists and cover images in background sync.',
      });
    }
  } finally {
    await chrome.storage.session.set({ creatingOffscreen: false });
  }
}

async function parseHtmlViaOffscreen(html, url) {
  await ensureOffscreenParser();
  const res = await chrome.runtime.sendMessage({
    target: 'mt-offscreen',
    type: 'PARSE_MANGA_HTML',
    html,
    url,
  });
  if (!res?.ok) throw new Error(res?.error || 'แยกข้อมูล HTML ไม่สำเร็จ');
  return res.parsed;
}

// ---------- Tier 1 (Silent Fetch) + Tier 2 (Background Tab Session Warmup Fallback) ----------

async function scrapeSeriesViaBackgroundTab(targetUrl) {
  let tabId = null;
  try {
    const created = await chrome.tabs.create({ url: targetUrl, active: false });
    tabId = created.id;
    if (!tabId) throw new Error('เปิดแท็บเบื้องหลังไม่ได้');

    for (let i = 0; i < 24; i++) {
      await sleep(500);
      const t = await chrome.tabs.get(tabId);
      if (t.status === 'complete') break;
    }
    await sleep(600);

    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const clean = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
        const rows = [...document.querySelectorAll('#chapterlist li[data-num]')];
        if (!rows.length) {
          const parentHref = document.querySelector('.allc a[href]')?.href || null;
          return { kind: parentHref ? 'chapter' : 'unknown', parentUrl: parentHref };
        }
        const canonical = document.querySelector('link[rel="canonical"]')?.href || location.href;
        const img = document.querySelector('.thumb img, .thumbook img');
        let cover = null;
        if (img) {
          for (const attr of ['data-upfl-src', 'data-src', 'data-lazy-src', 'src']) {
            const v = img.getAttribute(attr);
            if (v && /^https?:\/\//.test(v)) { cover = v; break; }
          }
        }
        if (!cover) {
          cover = document.querySelector('meta[property="og:image"]')?.content || null;
        }
        const seen = new Set();
        const chapters = [];
        for (const li of rows) {
          const num = parseFloat(li.dataset.num);
          const href = li.querySelector('a[href]')?.href;
          if (!Number.isFinite(num) || !href || seen.has(num)) continue;
          seen.add(num);
          chapters.push({
            num,
            name: clean(li.querySelector('.chapternum')) || `ตอนที่ ${num}`,
            url: href,
            dateRaw: clean(li.querySelector('.chapterdate')),
          });
        }
        chapters.sort((a, b) => b.num - a.num);
        return {
          kind: 'series',
          seriesUrl: canonical,
          site: location.hostname.replace(/^www\./, ''),
          title: clean(document.querySelector('h1.entry-title, h1')),
          cover,
          chapters,
        };
      },
    });

    const out = results?.[0]?.result;
    if (!out) throw new Error('ไม่พบข้อมูลจากแท็บเบื้องหลัง');
    if (out.kind === 'series') {
      out.chapters = out.chapters.map((c) => ({
        num: c.num,
        name: c.name,
        url: c.url,
        date: parseThaiDate(c.dateRaw),
      }));
    }
    return out;
  } finally {
    if (tabId != null) {
      try { await chrome.tabs.remove(tabId); } catch { /* already closed */ }
    }
  }
}

async function fetchAndParseSeries(targetUrl) {
  let currentUrl = targetUrl;
  for (let hop = 0; hop < 2; hop++) {
    let parsed = null;
    try {
      const res = await fetch(currentUrl, {
        credentials: 'include',
        cache: 'no-store',
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      });
      if (res.status === 403 || res.status === 503) {
        parsed = await scrapeSeriesViaBackgroundTab(currentUrl);
      } else if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      } else {
        const html = await res.text();
        parsed = await parseHtmlViaOffscreen(html, res.url || currentUrl);
        if (parsed.kind === 'unknown') {
          // Could be a JS challenge page despite HTTP 200
          parsed = await scrapeSeriesViaBackgroundTab(currentUrl);
        }
      }
    } catch {
      parsed = await scrapeSeriesViaBackgroundTab(currentUrl);
    }

    if (parsed.kind === 'chapter' && parsed.parentUrl && hop === 0) {
      currentUrl = parsed.parentUrl;
      continue;
    }
    if (parsed.kind === 'series' && parsed.chapters?.length) {
      return parsed;
    }
    throw new Error('ไม่พบรายการตอนในหน้านี้');
  }
  throw new Error('ไม่พบหน้ารวมตอนของเรื่องนี้');
}

function mergeParsedIntoRecord(prev, parsed, now) {
  const oldChapters = prev?.chapters || [];
  const oldByNum = new Map(oldChapters.map((c) => [c.num, c]));
  const hadOld = oldChapters.length > 0;

  const chapters = parsed.chapters.map((c) => {
    const old = oldByNum.get(c.num);
    return {
      num: c.num,
      name: c.name || `ตอนที่ ${c.num}`,
      url: c.url || old?.url || null,
      date: c.date || old?.date || null,
      firstSeen: old ? (old.firstSeen ?? null) : (hadOld ? now : null),
    };
  }).sort((a, b) => b.num - a.num);

  const newChaptersCount = chapters.filter((c) => !oldByNum.has(c.num)).length;
  const coverChanged = Boolean(parsed.cover && !prev?.cover);

  return {
    changed: newChaptersCount > 0 || !hadOld || coverChanged,
    newChaptersCount,
    record: {
      seriesUrl: parsed.seriesUrl || prev?.seriesUrl,
      site: parsed.site || prev?.site || 'black-manga.com',
      title: prev?.title || parsed.title,
      cover: parsed.cover || prev?.cover || null,
      chapters,
      lastChange: newChaptersCount > 0 || !hadOld ? now : (prev?.lastChange || now),
      syncedAt: now,
      error: null,
    },
  };
}

// ---------- Full & Single Sync Runner (With Session State Lock) ----------

async function runSync({ onlyUrl = null } = {}) {
  const { syncState } = await chrome.storage.session.get({ syncState: 'idle' });
  if (syncState === 'syncing') return { skipped: true };

  const cfg = await getConfig();
  if (!cfg.owner || !cfg.repo) {
    return { ok: false, error: 'ยังไม่ได้ตั้งค่า GitHub Repository' };
  }

  await chrome.storage.session.set({
    syncState: 'syncing',
    syncProgress: { current: 0, total: 1, title: 'กำลังเตรียมรายการ…' },
  });
  await broadcastToTrackerTabs('EXT_STATE_BROADCAST', { state: await getSyncMeta() });

  let summaryMsg = 'ซิงก์ข้อมูลครบทุกเรื่องแล้ว';
  try {
    const { series, progress, manual, combined } = await loadAllRepoData(cfg);
    const targets = onlyUrl
      ? series.filter((s) => urlKey(s.url) === urlKey(onlyUrl))
      : series;

    const total = targets.length;
    const now = new Date().toISOString();
    const updates = {};
    let totalNewChapters = 0;
    let updatedSeriesCount = 0;

    for (let i = 0; i < targets.length; i++) {
      const item = targets[i];
      const prev = manual[item.url] || combined[item.url];
      const targetFetchUrl = prev?.seriesUrl || item.url;
      const labelTitle = prev?.title || targetFetchUrl;

      await chrome.storage.session.set({
        syncProgress: { current: i + 1, total, title: labelTitle },
      });
      await broadcastToTrackerTabs('EXT_STATE_BROADCAST', { state: await getSyncMeta() });

      try {
        const parsed = await fetchAndParseSeries(targetFetchUrl);
        const { changed, newChaptersCount, record } = mergeParsedIntoRecord(prev, parsed, now);
        if (changed) {
          updates[item.url] = record;
          updatedSeriesCount++;
          totalNewChapters += newChaptersCount;
        }
      } catch (err) {
        console.warn('[Manga Tracker Auto-Sync] Failed:', targetFetchUrl, err?.message || err);
      }

      if (i < targets.length - 1) await sleep(450);
    }

    if (updatedSeriesCount > 0 && cfg.token) {
      const nextManual = await mutateRepoFile(
        cfg,
        'manual.json',
        (m) => ({ ...(m || {}), ...updates }),
        totalNewChapters > 0
          ? `Auto-sync: +${totalNewChapters} new chapter(s) across ${updatedSeriesCount} series`
          : `Auto-sync: refresh metadata for ${updatedSeriesCount} series`
      );
      const nextCombined = { ...combined, ...nextManual };
      await chrome.storage.local.set({
        mtCachedSnapshot: { series, progress, data: nextCombined, fetchedAt: Date.now() },
      });
      await updateActionBadge(series, progress, nextCombined);
      summaryMsg = totalNewChapters > 0
        ? `ซิงก์สำเร็จ! พบตอนใหม่ +${totalNewChapters} ตอน`
        : `อัปเดตข้อมูลและรูปปก ${updatedSeriesCount} เรื่องเรียบร้อย`;
    } else if (updatedSeriesCount > 0 && !cfg.token) {
      summaryMsg = 'พบข้อมูลใหม่ แต่ยังไม่ได้ใส่ GitHub Token สำหรับบันทึก';
    } else {
      summaryMsg = 'เช็คครบทุกเรื่องแล้ว ยังไม่มีตอนใหม่ออกเพิ่ม';
    }

    await chrome.storage.local.set({ mtLastSyncAt: now });
    return { ok: true, updatedSeriesCount, totalNewChapters, summary: summaryMsg };
  } catch (err) {
    summaryMsg = `ซิงก์ไม่สำเร็จ: ${err?.message || err}`;
    return { ok: false, error: summaryMsg };
  } finally {
    await chrome.storage.session.set({ syncState: 'idle', syncProgress: null });
    const finalState = await getSyncMeta();
    await broadcastToTrackerTabs('EXT_STATE_BROADCAST', {
      state: { ...finalState, summary: summaryMsg },
    });
    await broadcastToTrackerTabs('EXT_REFRESH_WEBAPP');
  }
}

// ---------- Auto Reading Progress & Series Page Helpers ----------

function findTrackedEntry(series, combined, candidateSeriesUrl, candidateTitle) {
  const cUrlKey = urlKey(candidateSeriesUrl);
  const cTitleKey = titleKey(candidateTitle);
  for (const s of series) {
    const d = combined[s.url];
    if (urlKey(s.url) === cUrlKey || urlKey(d?.seriesUrl || '') === cUrlKey) {
      return { seriesItem: s, dataItem: d };
    }
  }
  if (cTitleKey) {
    for (const s of series) {
      const d = combined[s.url];
      if (titleKey(d?.title || '') === cTitleKey) {
        return { seriesItem: s, dataItem: d };
      }
    }
  }
  return null;
}

async function handleChapterOpened(payload) {
  const cfg = await getConfig();
  if (!cfg.owner || !cfg.repo || !cfg.token) return { tracked: false };

  const { series, progress, combined } = await loadAllRepoData(cfg);
  const match = findTrackedEntry(series, combined, payload.seriesUrl, payload.seriesTitle);
  if (!match) return { tracked: false };

  const key = match.seriesItem.url;
  const currentRead = Number(progress[key] ?? 0);
  const chapterNum = Number(payload.chapterNum);
  if (!Number.isFinite(chapterNum)) return { tracked: true, updated: false, currentRead };

  // Also ensure this chapter exists in manual.json if newer than known latest
  const latestKnown = match.dataItem?.chapters?.[0]?.num ?? 0;
  if (chapterNum > latestKnown && payload.chapterUrl) {
    const now = new Date().toISOString();
    await mutateRepoFile(cfg, 'manual.json', (m) => {
      const next = { ...(m || {}) };
      const prev = next[key] || match.dataItem || {
        seriesUrl: payload.seriesUrl,
        site: new URL(payload.seriesUrl).hostname.replace(/^www\./, ''),
        title: payload.seriesTitle || payload.seriesUrl,
        cover: null,
        chapters: [],
      };
      const exists = (prev.chapters || []).some((c) => c.num === chapterNum);
      const chapters = exists
        ? prev.chapters
        : [{ num: chapterNum, name: `ตอนที่ ${fmtNum(chapterNum)}`, url: payload.chapterUrl, date: null, firstSeen: now }, ...(prev.chapters || [])]
            .sort((a, b) => b.num - a.num);
      next[key] = { ...prev, chapters, lastChange: now, syncedAt: now };
      return next;
    }, `Discover chapter ${fmtNum(chapterNum)}`);
  }

  if (chapterNum <= currentRead) {
    return {
      tracked: true,
      updated: false,
      seriesKey: key,
      currentRead,
      seriesTitle: match.dataItem?.title || payload.seriesTitle,
    };
  }

  const nextProgress = await mutateRepoFile(
    cfg,
    'progress.json',
    (p) => ({ ...(p || {}), [key]: chapterNum }),
    `Auto-track read ${fmtNum(chapterNum)}`
  );

  await updateActionBadge(series, nextProgress, combined);
  await broadcastToTrackerTabs('EXT_REFRESH_WEBAPP');

  return {
    tracked: true,
    updated: true,
    seriesKey: key,
    prevRead: currentRead,
    newRead: chapterNum,
    seriesTitle: match.dataItem?.title || payload.seriesTitle,
  };
}

async function handleSeriesVisited(payload) {
  const cfg = await getConfig();
  if (!cfg.owner || !cfg.repo) return { tracked: false };

  const { series, progress, combined } = await loadAllRepoData(cfg);
  const match = findTrackedEntry(series, combined, payload.seriesUrl, payload.title);
  if (!match) {
    return { tracked: false, canWrite: Boolean(cfg.token) };
  }

  const key = match.seriesItem.url;
  const read = Number(progress[key] ?? 0);

  // Passively keep manual.json up to date when user visits a tracked series page!
  if (cfg.token && payload.chapters?.length) {
    const now = new Date().toISOString();
    const parsed = {
      seriesUrl: payload.seriesUrl,
      site: payload.site,
      title: payload.title,
      cover: payload.cover,
      chapters: payload.chapters.map((c) => ({
        num: c.num,
        name: c.name,
        url: c.url,
        date: parseThaiDate(c.dateRaw),
      })),
    };
    const { changed, record } = mergeParsedIntoRecord(match.dataItem, parsed, now);
    if (changed) {
      await mutateRepoFile(cfg, 'manual.json', (m) => ({ ...(m || {}), [key]: record }), `Passive sync ${payload.site}`);
      await broadcastToTrackerTabs('EXT_REFRESH_WEBAPP');
    }
  }

  return {
    tracked: true,
    canWrite: Boolean(cfg.token),
    seriesKey: key,
    read,
    latest: payload.chapters?.[0]?.num ?? match.dataItem?.chapters?.[0]?.num ?? null,
  };
}

async function handleTrackSeriesNow(payload) {
  const cfg = await getConfig();
  if (!cfg.token) throw new Error('กรุณาใส่ GitHub Token ในหน้าเว็บ Manga Tracker ก่อน');
  const now = new Date().toISOString();
  const href = payload.seriesUrl.endsWith('/') ? payload.seriesUrl : `${payload.seriesUrl}/`;

  await mutateRepoFile(cfg, 'series.json', (s) => {
    const list = s?.series || [];
    if (list.some((x) => urlKey(x.url) === urlKey(href))) return s;
    return { series: [...list, { url: href, addedAt: now, manual: true }] };
  }, 'Add series via Chrome Extension');

  if (payload.chapters?.length) {
    const record = {
      seriesUrl: href,
      site: payload.site,
      title: payload.title,
      cover: payload.cover || null,
      chapters: payload.chapters.map((c) => ({
        num: c.num,
        name: c.name,
        url: c.url,
        date: parseThaiDate(c.dateRaw),
        firstSeen: null,
      })).sort((a, b) => b.num - a.num),
      lastChange: now,
      syncedAt: now,
      error: null,
    };
    await mutateRepoFile(cfg, 'manual.json', (m) => ({ ...(m || {}), [href]: record }), `Initial sync ${payload.site}`);
  }

  await loadAllRepoData(cfg);
  await broadcastToTrackerTabs('EXT_REFRESH_WEBAPP');
  return { ok: true, seriesKey: href };
}

// ---------- Synchronous Top-Level Event Registration ----------

chrome.runtime.onInstalled.addListener((details) => {
  (async () => {
    const { mtIntervalMinutes = DEFAULT_INTERVAL_MINUTES } = await chrome.storage.local.get('mtIntervalMinutes');
    await ensureAlarm(mtIntervalMinutes);
    if (details.reason === 'install') {
      await chrome.storage.local.set({ mtIntervalMinutes: DEFAULT_INTERVAL_MINUTES });
    }
    const cfg = await getConfig();
    if (cfg.owner && cfg.repo) {
      try { await loadAllRepoData(cfg); } catch { /* offline or no token yet */ }
    }
  })();
});

chrome.runtime.onStartup.addListener(() => {
  (async () => {
    const { mtIntervalMinutes = DEFAULT_INTERVAL_MINUTES, mtLastSyncAt = null } =
      await chrome.storage.local.get(['mtIntervalMinutes', 'mtLastSyncAt']);
    await ensureAlarm(mtIntervalMinutes);

    const lastMs = mtLastSyncAt ? new Date(mtLastSyncAt).getTime() : 0;
    const dueMs = (Number(mtIntervalMinutes) || DEFAULT_INTERVAL_MINUTES) * 60 * 1000;
    if (Date.now() - lastMs >= dueMs) {
      await runSync();
    } else {
      const cfg = await getConfig();
      try { await loadAllRepoData(cfg); } catch { /* ignore */ }
    }
  })();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    runSync();
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.target === 'mt-offscreen') return undefined;

  (async () => {
    try {
      switch (message.type) {
        case 'GET_EXT_STATE': {
          sendResponse(await getSyncMeta());
          break;
        }
        case 'GET_POPUP_SNAPSHOT': {
          const meta = await getSyncMeta();
          const alarm = await chrome.alarms.get(ALARM_NAME);
          let { mtCachedSnapshot } = await chrome.storage.local.get('mtCachedSnapshot');
          if (!mtCachedSnapshot || Date.now() - (mtCachedSnapshot.fetchedAt || 0) > 60000) {
            try {
              const fresh = await loadAllRepoData(meta.config);
              mtCachedSnapshot = { series: fresh.series, progress: fresh.progress, data: fresh.combined };
            } catch { /* use cached */ }
          }
          sendResponse({
            ok: true,
            meta,
            nextAlarmTime: alarm?.scheduledTime || null,
            snapshot: mtCachedSnapshot || { series: [], progress: {}, data: {} },
          });
          break;
        }
        case 'SAVE_CONFIG_FROM_WEB':
        case 'SAVE_CONFIG_FROM_POPUP': {
          const prev = await getConfig();
          const merged = {
            owner: message.config.owner || prev.owner || DEFAULT_CONFIG.owner,
            repo: message.config.repo || prev.repo || DEFAULT_CONFIG.repo,
            branch: message.config.branch || prev.branch || 'main',
            token: message.config.token !== undefined ? message.config.token : prev.token,
          };
          await chrome.storage.local.set({ mtConfig: merged });
          try { await loadAllRepoData(merged); } catch { /* ignore */ }
          sendResponse({ ok: true, config: merged });
          break;
        }
        case 'SET_SYNC_INTERVAL': {
          const mins = Number(message.intervalMinutes) || DEFAULT_INTERVAL_MINUTES;
          await chrome.storage.local.set({ mtIntervalMinutes: mins });
          await ensureAlarm(mins);
          await broadcastToTrackerTabs('EXT_STATE_BROADCAST', { state: await getSyncMeta() });
          sendResponse({ ok: true, intervalMinutes: mins });
          break;
        }
        case 'TRIGGER_SYNC_ALL': {
          runSync();
          sendResponse({ ok: true, started: true });
          break;
        }
        case 'TRIGGER_SYNC_ONE': {
          runSync({ onlyUrl: message.url });
          sendResponse({ ok: true, started: true });
          break;
        }
        case 'REFRESH_BADGE_CACHE': {
          const cfg = await getConfig();
          await loadAllRepoData(cfg);
          sendResponse({ ok: true });
          break;
        }
        case 'CHAPTER_OPENED': {
          sendResponse(await handleChapterOpened(message.payload));
          break;
        }
        case 'UNDO_PROGRESS': {
          const cfg = await getConfig();
          await mutateRepoFile(cfg, 'progress.json', (p) => {
            const next = { ...(p || {}) };
            if (message.prevRead > 0) next[message.seriesKey] = message.prevRead;
            else delete next[message.seriesKey];
            return next;
          }, `Undo auto-track back to ${message.prevRead}`);
          await loadAllRepoData(cfg);
          await broadcastToTrackerTabs('EXT_REFRESH_WEBAPP');
          sendResponse({ ok: true });
          break;
        }
        case 'SERIES_VISITED': {
          sendResponse(await handleSeriesVisited(message.payload));
          break;
        }
        case 'TRACK_SERIES_NOW': {
          sendResponse(await handleTrackSeriesNow(message.payload));
          break;
        }
        case 'SET_PROGRESS_FROM_POPUP': {
          const cfg = await getConfig();
          await mutateRepoFile(
            cfg,
            'progress.json',
            (p) => ({ ...(p || {}), [message.url]: Number(message.num) }),
            `Read ${fmtNum(message.num)}`
          );
          await loadAllRepoData(cfg);
          await broadcastToTrackerTabs('EXT_REFRESH_WEBAPP');
          sendResponse({ ok: true });
          break;
        }
        default:
          sendResponse({ ok: false, error: 'Unknown message type' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err?.message || err) });
    }
  })();

  return true;
});
