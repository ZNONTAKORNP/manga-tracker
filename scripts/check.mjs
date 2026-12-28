// Reads series.json, fetches every series page, and writes data.json (or manual.json with --sync-manual).
// Runs in GitHub Actions on a schedule, or locally on Mac (--sync-manual); no dependencies beyond Node 20+.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, domainToUnicode } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERIES_FILE = path.join(ROOT, 'series.json');
const DATA_FILE = path.join(ROOT, 'data.json');
const MANUAL_FILE = path.join(ROOT, 'manual.json');
const SYNC_MANUAL = process.argv.includes('--sync-manual');
const DELAY_MS = SYNC_MANUAL ? 500 : 1200;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

const THAI_MONTHS = [
  'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
  'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม',
];
const EN_MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function fetchHtml(url, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': UA,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'th,en-US;q=0.9,en;q=0.8',
        },
        redirect: 'follow',
      });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      return { html: await res.text(), finalUrl: res.url };
    } catch (err) {
      lastErr = err;
      if (err.status === 403 || err.status === 404) break;
      await sleep(1500 * (i + 1));
    }
  }
  throw lastErr;
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseDate(text) {
  const m = String(text || '').trim().match(/^(\S+)\s+(\d{1,2}),\s*(\d{4})$/);
  if (!m) return null;
  let month = THAI_MONTHS.indexOf(m[1]);
  if (month < 0) month = EN_MONTHS.indexOf(m[1].toLowerCase());
  if (month < 0) return null;
  let year = Number(m[3]);
  if (year > 2400) year -= 543;
  return `${year}-${String(month + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}

const siteName = (url) => domainToUnicode(new URL(url).hostname).replace(/^www\./, '');

function findCanonical(html, fallbackUrl) {
  const m = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i)
    || html.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i);
  if (!m) return fallbackUrl;
  try {
    return new URL(m[1], fallbackUrl).href;
  } catch {
    return fallbackUrl;
  }
}

function findSeriesUrl(html, baseUrl) {
  const allc = html.match(/class=["'][^"']*\ballc\b[^"']*["'][^>]*>[\s\S]*?href=["']([^"']+)["']/i);
  if (allc) {
    try { return new URL(allc[1], baseUrl).href; } catch { /* ignore */ }
  }
  const crumbs = [...html.matchAll(/itemprop=["']item["'][^>]+href=["']([^"']+)["']/gi)].map((m) => m[1]);
  if (crumbs.length >= 2) {
    const candidate = crumbs[crumbs.length - 1];
    try {
      const u = new URL(candidate, baseUrl);
      if (u.pathname !== '/' && u.href !== baseUrl) return u.href;
    } catch { /* ignore */ }
  }
  return null;
}

function extractCover(html, baseUrl) {
  const thumbBlock = (html.match(/class=["'][^"']*\bthumb\b[^"']*["'][\s\S]*?<img\b([^>]+)>/i) || [])[1];
  if (thumbBlock) {
    for (const attr of ['data-upfl-src', 'data-src', 'data-lazy-src', 'src']) {
      const val = (thumbBlock.match(new RegExp(`\\b${attr}=["']([^"']+)["']`, 'i')) || [])[1];
      if (val && !val.startsWith('data:')) {
        try {
          const u = new URL(decodeEntities(val), baseUrl);
          if (/^https?:$/.test(u.protocol)) return u.href;
        } catch { /* ignore */ }
      }
    }
  }
  const og = (html.match(/property=["']og:image["'][^>]+content=["']([^"']+)["']/i)
    || html.match(/content=["']([^"']+)["'][^>]+property=["']og:image["']/i) || [])[1];
  if (og) {
    try {
      const u = new URL(decodeEntities(og), baseUrl);
      if (/^https?:$/.test(u.protocol)) return u.href;
    } catch { /* ignore */ }
  }
  return null;
}

function parseSeries(html, pageUrl) {
  const titleRaw = (html.match(/<h1[^>]*class=["'][^"']*entry-title[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i)
    || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1];
  const cover = extractCover(html, pageUrl);

  const listStart = html.indexOf('id="chapterlist"');
  if (listStart < 0) throw new Error('เว็บนี้ยังไม่รองรับ (ไม่พบรายการตอนแบบธีม MangaReader)');
  const listHtml = html.slice(listStart);

  const chapters = [];
  const liRe = /<li\b[^>]*\bdata-num=["']([^"']+)["'][^>]*>([\s\S]*?)<\/li>/gi;
  let m;
  while ((m = liRe.exec(listHtml))) {
    const num = parseFloat(m[1]);
    if (Number.isNaN(num)) continue;
    const body = m[2];
    const rawHref = (body.match(/href=["']([^"']+)["']/i) || [])[1];
    const name = (body.match(/class=["'][^"']*chapternum[^"']*["'][^>]*>([\s\S]*?)<\/span>/i) || [])[1];
    const dateText = (body.match(/class=["'][^"']*chapterdate[^"']*["'][^>]*>([\s\S]*?)<\/span>/i) || [])[1];
    if (!rawHref) continue;
    let url;
    try { url = new URL(decodeEntities(rawHref), pageUrl).href; } catch { continue; }
    chapters.push({
      num,
      name: name ? decodeEntities(name.replace(/<[^>]+>/g, '')) : `ตอนที่ ${num}`,
      url,
      date: dateText ? parseDate(decodeEntities(dateText.replace(/<[^>]+>/g, ''))) : null,
    });
  }
  if (!chapters.length) throw new Error('ไม่พบตอนใดๆ ในหน้าเรื่อง');

  const seen = new Set();
  const unique = chapters
    .sort((a, b) => b.num - a.num)
    .filter((c) => (seen.has(c.num) ? false : seen.add(c.num)));

  return {
    title: titleRaw ? decodeEntities(titleRaw.replace(/<[^>]+>/g, '')) : null,
    cover,
    chapters: unique,
  };
}

async function checkOne(inputUrl, prev, now) {
  const initialUrl = prev?.seriesUrl || inputUrl;
  let { html, finalUrl } = await fetchHtml(initialUrl);
  let seriesUrl = finalUrl;

  if (!html.includes('id="chapterlist"')) {
    const parentUrl = findSeriesUrl(html, finalUrl);
    if (!parentUrl) throw new Error('หาหน้ารวมของเรื่องจากลิงก์นี้ไม่เจอ (เว็บนี้อาจยังไม่รองรับ)');
    await sleep(DELAY_MS);
    const parentRes = await fetchHtml(parentUrl);
    html = parentRes.html;
    seriesUrl = parentRes.finalUrl;
  }

  seriesUrl = findCanonical(html, seriesUrl);
  const parsed = parseSeries(html, seriesUrl);

  const prevSeen = new Map((prev?.chapters || []).map((c) => [c.num, c.firstSeen ?? null]));
  const isFirstCheck = !prev?.chapters?.length;
  const chapters = parsed.chapters.map((c) => ({
    ...c,
    firstSeen: prevSeen.has(c.num) ? prevSeen.get(c.num) : (isFirstCheck ? null : now),
  }));

  const newCount = isFirstCheck ? 0 : chapters.filter((c) => !prevSeen.has(c.num)).length;
  return {
    seriesUrl,
    site: siteName(seriesUrl),
    title: parsed.title || prev?.title || seriesUrl,
    cover: parsed.cover || prev?.cover || null,
    chapters,
    lastChange: newCount || isFirstCheck ? now : (prev?.lastChange ?? now),
    syncedAt: now,
    error: null,
    newCount,
  };
}

async function main() {
  const allSeries = (await readJson(SERIES_FILE, { series: [] })).series || [];
  const data = await readJson(DATA_FILE, { series: {} });
  const manual = await readJson(MANUAL_FILE, {});
  const now = new Date().toISOString();

  if (SYNC_MANUAL) {
    const nextManual = { ...manual };
    for (const [i, item] of allSeries.entries()) {
      const url = item.url;
      const prev = manual[url] || data.series?.[url];
      try {
        const { newCount, ...result } = await checkOne(url, prev, now);
        nextManual[url] = result;
        console.log(`✓ [${i + 1}/${allSeries.length}] ${result.title} — ล่าสุด ${result.chapters[0].num} (${result.chapters.length} ตอน)${newCount ? ` [+${newCount} ใหม่]` : ''}`);
      } catch (err) {
        console.warn(`✗ [${i + 1}/${allSeries.length}] ${url} — ${err.message || err}`);
      }
      if (i < allSeries.length - 1) await sleep(DELAY_MS);
    }
    await writeFile(MANUAL_FILE, JSON.stringify(nextManual, null, 1) + '\n');
    console.log('manual.json updated');
    return;
  }

  const seriesList = allSeries.filter((s) => !s.manual);
  const prevSeries = data.series || {};
  const next = {};

  for (const [i, item] of seriesList.entries()) {
    const url = item.url;
    const prev = prevSeries[url];
    try {
      const { newCount, ...result } = await checkOne(url, prev, now);
      next[url] = result;
      console.log(`✓ ${result.title} — ล่าสุด ${result.chapters[0].num}${newCount ? ` (+${newCount} ใหม่)` : ''}`);
    } catch (err) {
      const error = String(err.message || err);
      next[url] = { ...(prev || {}), error, errorAt: prev?.error === error ? prev.errorAt : now };
      console.warn(`✗ ${url} — ${err.message || err}`);
    }
    if (i < seriesList.length - 1) await sleep(DELAY_MS);
  }

  const failed = Object.values(next).filter((s) => s.error).length;
  if (failed) console.log(`::warning::ดึงข้อมูลไม่ได้ ${failed} จาก ${seriesList.length} เรื่อง`);

  const out = JSON.stringify({ series: next }, null, 1) + '\n';
  const before = await readFile(DATA_FILE, 'utf8').catch(() => '');
  if (out !== before) {
    await writeFile(DATA_FILE, out);
    console.log('data.json updated');
  } else {
    console.log('no changes');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
