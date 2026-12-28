// Offscreen document strictly uses standard Web APIs (DOMParser) and chrome.runtime messaging only.

const THAI_MONTHS = [
  'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
  'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม',
];
const EN_MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];

function cleanText(el) {
  return el ? el.textContent.replace(/\s+/g, ' ').trim() : '';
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

function resolveHref(raw, baseUrl) {
  if (!raw) return null;
  try {
    const u = new URL(raw, baseUrl);
    return /^https?:$/.test(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
}

function extractCoverFromDoc(doc, baseUrl) {
  const img = doc.querySelector('.thumb img, .thumbook img');
  if (img) {
    for (const attr of ['data-upfl-src', 'data-src', 'data-lazy-src', 'src']) {
      const val = img.getAttribute(attr);
      if (val && !val.startsWith('data:')) {
        const full = resolveHref(val, baseUrl);
        if (full) return full;
      }
    }
  }
  const og = doc.querySelector('meta[property="og:image"]')?.getAttribute('content');
  if (og) {
    const full = resolveHref(og, baseUrl);
    if (full) return full;
  }
  return null;
}

function parseMangaHtml(html, baseUrl) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const rows = [...doc.querySelectorAll('#chapterlist li[data-num]')];

  if (!rows.length) {
    const parentLink = doc.querySelector('.allc a[href]')?.getAttribute('href');
    const parentUrl = resolveHref(parentLink, baseUrl);
    return {
      kind: parentUrl ? 'chapter' : 'unknown',
      parentUrl,
    };
  }

  const canonical = resolveHref(doc.querySelector('link[rel="canonical"]')?.getAttribute('href'), baseUrl) || baseUrl;
  const title = cleanText(doc.querySelector('h1.entry-title, h1'));
  const cover = extractCoverFromDoc(doc, canonical);
  const seen = new Set();
  const chapters = [];

  for (const li of rows) {
    const num = parseFloat(li.getAttribute('data-num'));
    if (!Number.isFinite(num) || seen.has(num)) continue;
    const href = resolveHref(li.querySelector('a[href]')?.getAttribute('href'), canonical);
    if (!href) continue;
    seen.add(num);
    const nameText = cleanText(li.querySelector('.chapternum')) || `ตอนที่ ${num}`;
    const dateText = cleanText(li.querySelector('.chapterdate'));
    chapters.push({
      num,
      name: nameText,
      url: href,
      date: parseDate(dateText),
    });
  }

  chapters.sort((a, b) => b.num - a.num);
  return {
    kind: 'series',
    seriesUrl: canonical,
    site: new URL(canonical).hostname.replace(/^www\./, ''),
    title,
    cover,
    chapters,
  };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== 'mt-offscreen') return undefined;
  if (message.type === 'PARSE_MANGA_HTML') {
    try {
      const parsed = parseMangaHtml(message.html, message.url);
      sendResponse({ ok: true, parsed });
    } catch (err) {
      sendResponse({ ok: false, error: String(err?.message || err) });
    }
  }
  return false;
});
