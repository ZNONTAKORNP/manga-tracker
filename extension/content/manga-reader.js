// Content script for MangaReader-based manga sites (black-manga.com, etc.).
// 1. On Chapter pages: automatically records the chapter being read (Zero-click progress!) + shows subtle Undo toast.
// 2. On Series pages: passively syncs fresh chapters + injects a sleek "+ ติดตามใน Manga Tracker" pill.

function cleanText(el) {
  return el ? el.textContent.replace(/\s+/g, ' ').trim() : '';
}

function parseChapterNumber(str) {
  const m = String(str || '').match(/(?:ตอนที่|ตอน|chapter|ch\.?|ep\.?)\s*(\d+(?:[.-]\d+)?)/i)
    || String(str || '').match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1].replace('-', '.')) : null;
}

function extractCoverUrl() {
  const img = document.querySelector('.thumb img, .thumbook img');
  if (img) {
    for (const attr of ['data-upfl-src', 'data-src', 'data-lazy-src', 'src']) {
      const val = img.getAttribute(attr);
      if (val && /^https?:\/\//.test(val)) return val;
    }
  }
  const og = document.querySelector('meta[property="og:image"]')?.content;
  return og && /^https?:\/\//.test(og) ? og : null;
}

function showGeminiToast(text, undoHandler = null) {
  requestAnimationFrame(() => {
    document.querySelector('.mt-gemini-toast')?.remove();
    const box = document.createElement('div');
    box.className = 'mt-gemini-toast';

    const icon = document.createElement('span');
    icon.className = 'mt-gemini-sparkle';
    icon.textContent = '✦';

    const label = document.createElement('span');
    label.textContent = text;

    box.append(icon, label);

    if (undoHandler) {
      const undoBtn = document.createElement('button');
      undoBtn.type = 'button';
      undoBtn.className = 'mt-gemini-undo';
      undoBtn.textContent = 'เลิกทำ';
      undoBtn.addEventListener('click', async () => {
        undoBtn.disabled = true;
        await undoHandler();
        box.remove();
      });
      box.appendChild(undoBtn);
    }

    document.body.appendChild(box);
    setTimeout(() => {
      box.classList.add('mt-hide');
      setTimeout(() => box.remove(), 350);
    }, 4500);
  });
}

async function handleSeriesPage(chapterRows) {
  const canonical = document.querySelector('link[rel="canonical"]')?.href || location.href;
  const title = cleanText(document.querySelector('h1.entry-title, h1'));
  const cover = extractCoverUrl();
  const seen = new Set();
  const chapters = [];

  for (const li of chapterRows) {
    const num = parseFloat(li.dataset.num);
    const href = li.querySelector('a[href]')?.href;
    if (!Number.isFinite(num) || !href || seen.has(num)) continue;
    seen.add(num);
    chapters.push({
      num,
      name: cleanText(li.querySelector('.chapternum')) || `ตอนที่ ${num}`,
      url: href,
      dateRaw: cleanText(li.querySelector('.chapterdate')),
    });
  }
  chapters.sort((a, b) => b.num - a.num);

  const payload = {
    seriesUrl: canonical,
    site: location.hostname.replace(/^www\./, ''),
    title,
    cover,
    chapters,
  };

  let status;
  try {
    status = await chrome.runtime.sendMessage({ type: 'SERIES_VISITED', payload });
  } catch {
    return;
  }
  if (!status) return;

  const heading = document.querySelector('h1.entry-title, h1');
  if (!heading) return;

  requestAnimationFrame(() => {
    document.querySelector('.mt-gemini-inline-wrap')?.remove();
    const wrap = document.createElement('div');
    wrap.className = 'mt-gemini-inline-wrap';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = status.tracked ? 'mt-gemini-pill tracked' : 'mt-gemini-pill';

    if (status.tracked) {
      const readText = status.read > 0 ? `อ่านถึงตอนที่ ${status.read}` : 'ยังไม่ได้ระบุตอนที่อ่าน';
      btn.textContent = `✦ ติดตามอยู่ · ${readText}`;
      btn.addEventListener('click', () => {
        window.open('https://znontakornp.github.io/manga-tracker/', '_blank', 'noopener');
      });
    } else {
      btn.textContent = '✦ + ติดตามใน Manga Tracker';
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = 'กำลังบันทึก…';
        try {
          const res = await chrome.runtime.sendMessage({ type: 'TRACK_SERIES_NOW', payload });
          if (res?.ok) {
            btn.className = 'mt-gemini-pill tracked';
            btn.textContent = '✦ ติดตามเรื่องนี้แล้ว!';
            showGeminiToast(`เพิ่ม "${title}" เข้า Manga Tracker แล้ว`);
          } else {
            btn.disabled = false;
            btn.textContent = '✦ + ติดตามใน Manga Tracker';
            showGeminiToast(res?.error || 'เพิ่มไม่สำเร็จ กรุณาใส่ GitHub Token ก่อน');
          }
        } catch {
          btn.disabled = false;
          btn.textContent = '✦ + ติดตามใน Manga Tracker';
        }
      });
    }

    wrap.appendChild(btn);
    heading.insertAdjacentElement('afterend', wrap);
  });
}

async function handleChapterPage(parentAnchor) {
  const seriesUrl = parentAnchor.href;
  const seriesTitle = cleanText(parentAnchor);
  let chapterNum = null;

  const select = document.querySelector('select#chapter');
  if (select && select.selectedOptions?.length) {
    chapterNum = parseChapterNumber(select.selectedOptions[0].textContent);
  }
  if (chapterNum == null) {
    const h1Text = cleanText(document.querySelector('h1.entry-title, h1')).replace(seriesTitle, '');
    chapterNum = parseChapterNumber(h1Text);
  }
  if (chapterNum == null) {
    const slug = decodeURIComponent(location.pathname).replace(/\/+$/, '');
    const m = slug.match(/(?:ตอนที่-|chapter-|ep-)(\d+(?:[.-]\d+)?)$/i) || slug.match(/-(\d+(?:\.\d+)?)$/);
    if (m) chapterNum = Number(m[1].replace('-', '.'));
  }
  if (chapterNum == null || !Number.isFinite(chapterNum)) return;

  // Wait 2 seconds to ensure genuine chapter reading rather than accidental tab bounce
  await new Promise((r) => setTimeout(r, 2000));

  try {
    const res = await chrome.runtime.sendMessage({
      type: 'CHAPTER_OPENED',
      payload: {
        seriesUrl,
        seriesTitle,
        chapterNum,
        chapterUrl: location.href,
      },
    });
    if (res?.updated) {
      showGeminiToast(
        `Manga Tracker · บันทึกอ่านถึงตอนที่ ${res.newRead} แล้ว`,
        async () => {
          await chrome.runtime.sendMessage({
            type: 'UNDO_PROGRESS',
            seriesKey: res.seriesKey,
            prevRead: res.prevRead,
          });
        }
      );
    }
  } catch {
    // Ignore when extension reloads
  }
}

(function initMangaReaderTracker() {
  const chapterRows = [...document.querySelectorAll('#chapterlist li[data-num]')];
  if (chapterRows.length > 0) {
    handleSeriesPage(chapterRows);
    return;
  }
  const parentAnchor = document.querySelector('.allc a[href]');
  if (parentAnchor) {
    handleChapterPage(parentAnchor);
  }
})();
