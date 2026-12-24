// Sync button: a bookmarklet the reader clicks on a manga site they have open.
// It reads that page only, then opens the tracker with the result in the URL hash.
// The GitHub token never leaves the tracker's own page.

const THAI_MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
  'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
const MAX_ITEMS = 300;
const MAX_CHAPTERS = 5000;

// Runs inside the manga site, so it must not reference anything outside itself.
function collectPage(target) {
  const path = (u) => {
    try {
      const x = new URL(u, location.href);
      return x.host === location.host && /^https?:$/.test(x.protocol) ? decodeURI(x.pathname) : null;
    } catch { return null; }
  };
  const num = (s) => {
    const m = String(s || '').match(/(?:ตอนที่|ตอน|chapter|ch\.?|ep\.?)\s*(\d+(?:\.\d+)?)/i) || String(s || '').match(/(\d+(?:\.\d+)?)/);
    return m ? Number(m[1]) : null;
  };
  const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const image = (el) => {
    if (!el) return null;
    const list = ['data-upfl-src', 'data-src', 'data-lazy-src', 'src'].map((a) => el.getAttribute(a));
    return list.find((s) => /^https:/.test(s || '')) || null;
  };

  let kind = 'list';
  let items = [];
  const rows = [...document.querySelectorAll('#chapterlist li[data-num]')];
  const parent = document.querySelector('.allc a[href]');
  if (rows.length) {
    kind = 'series';
    const ch = rows.map((li) => [
      parseFloat(li.dataset.num), path(li.querySelector('a[href]')?.href), text(li.querySelector('.chapterdate')),
    ]).filter((c) => c[0] >= 0 && c[1]);
    const canonical = document.querySelector('link[rel=canonical]');
    items = [{
      u: path(canonical ? canonical.href : location.href), t: text(document.querySelector('h1.entry-title, h1')),
      c: image(document.querySelector('.thumb img')), full: true, ch,
    }];
  } else if (parent) {
    kind = 'chapter';
    const select = document.querySelector('select#chapter');
    const options = select ? [...select.options].filter((o) => /^https?:/.test(o.value)) : [];
    const ch = options.map((o) => [num(o.textContent), path(o.value), '']).filter((c) => c[0] != null && c[1]);
    const here = path(location.href);
    const current = ch.find((c) => c[1] === here);
    const read = current ? current[0] : num(text(document.querySelector('h1')).replace(text(parent), ''));
    if (!current && read != null) ch.push([read, here, '']);
    items = [{ u: path(parent.href), t: text(parent), c: null, full: options.length > 1, r: read, ch }];
  } else {
    const found = {};
    document.querySelectorAll('.bs, .utao').forEach((card) => {
      const a = card.querySelector('a[href]');
      const u = a && path(a.href);
      if (!u) return;
      const item = found[u] || (found[u] = { u, t: a.title || text(card.querySelector('.tt, h4')), c: null, ch: [] });
      item.c = item.c || image(card.querySelector('img'));
      const links = [...card.querySelectorAll('li a[href]')].map((l) => [num(text(l.querySelector('.fivchap') || l)), path(l.href), '']);
      const latest = num(text(card.querySelector('.epxs')));
      if (latest != null) links.push([latest, null, '']);
      links.forEach((c) => {
        const same = item.ch.find((x) => x[0] === c[0]);
        if (same) same[1] = same[1] || c[1];
        else if (c[0] != null) item.ch.push(c);
      });
    });
    items = Object.values(found);
  }
  items = items.filter((i) => i.u && i.t && i.ch.length);
  if (!items.length) {
    alert('Manga Tracker: หน้านี้ไม่มีรายการการ์ตูนให้ซิงก์ ลองหน้าแรก หน้าเรื่อง หรือหน้าอ่านตอน');
    return;
  }
  const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, o: location.origin, k: kind, items }));
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  const url = `${target}#sync=${btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
  if (!window.open(url, 'manga-tracker')) location.href = url;
}

export const bookmarklet = (target) =>
  `javascript:${encodeURIComponent(`(${collectPage})(${JSON.stringify(target)});void 0`)}`;

function parseDate(s) {
  const m = String(s || '').match(/^(\S+)\s+(\d{1,2}),\s*(\d{4})$/);
  const month = m ? THAI_MONTHS.indexOf(m[1]) : -1;
  if (month < 0) return null;
  const year = Number(m[3]) > 2400 ? Number(m[3]) - 543 : Number(m[3]);
  return `${year}-${String(month + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}

// Any page can open the tracker with a #sync= hash, so nothing in it is trusted:
// links must stay on the site that sent them, and the reader confirms before saving.
export function decodePayload(encoded) {
  const bin = atob(encoded.replace(/-/g, '+').replace(/_/g, '/'));
  const raw = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
  const origin = new URL(raw.o);
  if (raw.v !== 1 || !/^https?:$/.test(origin.protocol) || !Array.isArray(raw.items)) throw new Error('bad payload');
  const link = (p) => {
    if (typeof p !== 'string') return null;
    const u = new URL(p, origin);
    return u.origin === origin.origin ? u.href : null;
  };
  const items = raw.items.slice(0, MAX_ITEMS).map((i) => {
    const seen = new Set();
    const chapters = (Array.isArray(i.ch) ? i.ch : []).slice(0, MAX_CHAPTERS)
      .filter((c) => Number.isFinite(c?.[0]) && c[0] >= 0 && !seen.has(c[0]) && seen.add(c[0]))
      .map((c) => ({ num: c[0], name: `ตอนที่ ${c[0]}`, url: link(c[1]), date: parseDate(c[2]) }))
      .sort((a, b) => b.num - a.num);
    return {
      seriesUrl: link(i.u),
      title: String(i.t || '').slice(0, 300),
      cover: /^https:\/\//.test(i.c || '') ? String(i.c) : null,
      full: i.full === true,
      read: Number.isFinite(i.r) ? i.r : null,
      chapters,
    };
  }).filter((i) => i.seriesUrl && i.title && i.chapters.length);
  if (!items.length) throw new Error('empty payload');
  return { site: origin.hostname.replace(/^www\./, ''), kind: raw.k === 'list' ? 'list' : 'single', items };
}

// Sites translate the Thai half of a title differently, so compare the English half.
export function titleKey(title) {
  const key = String(title || '').split(/[\u0E00-\u0E7F]/)[0].normalize('NFKD').toLowerCase()
    .replace(/[^a-z0-9 ]/g, '').trim().replace(/^the /, '').replace(/ /g, '');
  return key.length >= 4 ? key : null;
}

const hostOf = (u) => { try { return new URL(u).host; } catch { return null; } };

export function mergeSeries(prev, item, site, now) {
  const old = prev?.chapters || [];
  const moved = hostOf(prev?.seriesUrl) !== hostOf(item.seriesUrl);
  const byNum = new Map(old.map((c) => [c.num, c]));
  const fresh = item.chapters.map((c) => {
    const before = byNum.get(c.num);
    return {
      ...c,
      url: c.url || (moved ? null : before?.url) || null,
      date: c.date || before?.date || null,
      firstSeen: before ? (before.firstSeen ?? null) : (old.length ? now : null),
    };
  });

  let chapters = fresh;
  if (!item.full) {
    // A list page shows only the newest chapters: keep the ones already known and
    // fill the gap below, without links (a moved series' old links are dead).
    const all = new Map(old.map((c) => [c.num, moved ? { ...c, url: null } : c]));
    fresh.forEach((c) => all.set(c.num, c));
    const newest = Math.min(Math.max(...all.keys()), MAX_CHAPTERS);
    for (let n = Math.floor(old[0]?.num ?? 0) + 1; n < newest; n++) {
      if (!all.has(n)) all.set(n, { num: n, name: `ตอนที่ ${n}`, url: null, date: null, firstSeen: old.length ? now : null });
    }
    chapters = [...all.values()];
  }
  chapters.sort((a, b) => b.num - a.num);

  const added = chapters.filter((c) => !byNum.has(c.num)).length;
  return {
    seriesUrl: item.seriesUrl,
    site,
    title: prev?.title || item.title,
    cover: item.cover || prev?.cover || null,
    chapters,
    lastChange: added || !prev ? now : (prev.lastChange ?? now),
    syncedAt: now,
    error: null,
  };
}
