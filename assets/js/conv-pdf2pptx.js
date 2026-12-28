/*
 * conv-pdf2pptx.js - BTConvPdfPptx: turn a PDF into a PowerPoint (.pptx) where every page is one slide that
 * shows the page as a picture. Optionally the page text goes into the speaker notes so it can be copied.
 * Plain ES2020, no modules, no dependencies of its own. Files never leave the browser.
 * Exposes window.BTConvPdfPptx (and module.exports under Node).
 *
 * Uses, resolved lazily at call time: BTRender (pdf-render.js) and BTPptx (office-pptx.js).
 *
 * API
 *   await BTConvPdfPptx.convert(doc: BTPdf PdfDoc, opts?) -> {bytes: Uint8Array, stats}
 *     opts.scale     pixels per PDF point for the slide pictures (default 2 = about 144 dpi, 0.5..4)
 *     opts.notes     'text' (default: page text as speaker notes) | 'none'
 *     opts.format    'jpeg' (default, smaller) | 'png' (sharper for flat graphics, bigger)
 *     opts.quality   JPEG quality 0.5..1 (default 0.9)
 *     opts.title     presentation title (optional)
 *     opts.onProgress(done, total)   called after every page
 *     opts.isCancelled()             return true to stop; convert() then throws an Error with code 'CANCELLED'
 *     opts.yieldFn()                 awaited between pages (default: nothing; pages pass BTPdfUI.nextFrame)
 *     opts.renderImage(doc, i, {scale, format, quality}) -> {bytes, mime, width, height, scale}
 *         default: browser canvas through BTRender.renderPage (white background, canvas released afterwards)
 *     opts.getText(doc, i) -> string      default: BTRender.getTextContent + groupLines (invisible OCR text included)
 *   stats = {pages, slideWidth, slideHeight (pt), mixedSizes (pages whose size differs from page 1),
 *            pagesWithText, pagesWithoutText, textChars, imageBytes, scale (smallest scale used), reducedPages
 *            (pages rendered at a lower scale because they are very large), shrunk (slide size was cut to fit
 *            PowerPoint's 56 inch limit), warnings: string[]}
 *   Pure helpers: slideSize(pages), fitBox(pw, ph, sw, sh), cleanNotes(text), linesToText(lines), clampScale(s)
 */
(function (root) {
  'use strict';

  const MAX_SLIDE = 4032; // 56 inches in points (PowerPoint's limit)
  const MIN_SLIDE = 72;   // 1 inch

  const RENDER = () => (root && root.BTRender) || require('./pdf-render.js');
  const PPTX = () => (root && root.BTPptx) || require('./office-pptx.js');

  function clampScale(s) {
    s = Number(s);
    if (!isFinite(s) || s <= 0) s = 2;
    return Math.min(4, Math.max(0.5, s));
  }

  // One slide size for the whole deck: the size of page 1, kept inside PowerPoint's limits.
  function slideSize(pages) {
    let w = pages && pages[0] ? pages[0].width : 595.28, h = pages && pages[0] ? pages[0].height : 841.89;
    if (!(w > 0) || !(h > 0)) { w = 595.28; h = 841.89; }
    let shrunk = false;
    const big = Math.max(w, h);
    if (big > MAX_SLIDE) { const k = MAX_SLIDE / big; w *= k; h *= k; shrunk = true; }
    const small = Math.min(w, h);
    if (small < MIN_SLIDE) { const k = MIN_SLIDE / small; w *= k; h *= k; }
    if (Math.max(w, h) > MAX_SLIDE) { const k = MAX_SLIDE / Math.max(w, h); w *= k; h *= k; shrunk = true; }
    return { width: Math.round(w * 100) / 100, height: Math.round(h * 100) / 100, shrunk };
  }

  // Place a page picture of pw x ph points inside a slide of sw x sh points: same size when it fits the
  // slide (page 1 always does), otherwise shrunk to fit and centred.
  function fitBox(pw, ph, sw, sh, k) {
    const f = Math.min(1, sw / pw, sh / ph) * (k || 1);
    const w = pw * f, h = ph * f;
    return { x: (sw - w) / 2, y: (sh - h) / 2, w, h };
  }

  function cleanNotes(text) {
    return String(text == null ? '' : text)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function linesToText(lines) {
    return cleanNotes((lines || []).map((l) => l.text).join('\n'));
  }

  async function defaultGetText(doc, i) {
    const R = RENDER();
    const tc = await R.getTextContent(doc, i);
    return linesToText(R.groupLines(tc.items || []));
  }

  async function defaultRenderImage(doc, i, o) {
    const R = RENDER();
    if (typeof document === 'undefined') throw new Error('Rendering pages needs a browser canvas.');
    const canvas = document.createElement('canvas');
    try {
      const info = await R.renderPage(doc, i, canvas, { scale: o.scale, background: '#ffffff' });
      const png = o.format === 'png';
      const blob = await new Promise((res) => canvas.toBlob(res, png ? 'image/png' : 'image/jpeg', o.quality));
      if (!blob) throw new Error('The browser could not encode a slide picture. Try a lower quality.');
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return { bytes, mime: png ? 'image/png' : 'image/jpeg', width: info.width, height: info.height, scale: info.scale };
    } finally {
      canvas.width = 0; canvas.height = 0; // release the pixel memory right away
    }
  }

  function cancelledError() {
    const e = new Error('Cancelled'); e.code = 'CANCELLED'; return e;
  }

  async function convert(doc, opts) {
    opts = opts || {};
    if (!doc || typeof doc.getPages !== 'function') throw new Error('convert needs a loaded PDF document.');
    const pages = doc.getPages();
    if (!pages.length) throw new Error('This PDF has no pages.');
    const scale = clampScale(opts.scale);
    const notesOn = opts.notes !== 'none';
    const format = opts.format === 'png' ? 'png' : 'jpeg';
    const q = Math.min(1, Math.max(0.5, Number(opts.quality) || 0.9));
    const renderImage = opts.renderImage || defaultRenderImage;
    const getText = opts.getText || defaultGetText;
    const size = slideSize(pages);
    const stats = {
      pages: pages.length, slideWidth: size.width, slideHeight: size.height, mixedSizes: 0,
      pagesWithText: 0, pagesWithoutText: 0, textChars: 0, imageBytes: 0, scale: scale, reducedPages: 0,
      shrunk: size.shrunk, warnings: [],
    };
    const k0 = size.width / pages[0].width; // 1 unless the slide was shrunk/grown
    const slides = [];
    for (let i = 0; i < pages.length; i++) {
      if (opts.isCancelled && opts.isCancelled()) throw cancelledError();
      const pg = pages[i];
      if (Math.abs(pg.width - pages[0].width) > 1 || Math.abs(pg.height - pages[0].height) > 1) stats.mixedSizes++;
      const img = await renderImage(doc, i, { scale, format, quality: q });
      if (img.scale && img.scale < scale - 1e-6) {
        stats.reducedPages++;
        if (img.scale < stats.scale) stats.scale = img.scale;
      }
      stats.imageBytes += img.bytes.length;
      const box = fitBox(pg.width, pg.height, size.width, size.height, k0 > 0 ? k0 : 1);
      const slide = {
        background: [1, 1, 1],
        images: [{ bytes: img.bytes, mime: img.mime, x: box.x, y: box.y, w: box.w, h: box.h, alt: 'Page ' + (i + 1) + ' of the PDF' }],
      };
      if (notesOn) {
        let text = '';
        try { text = await getText(doc, i); } catch (e) {
          stats.warnings.push('Could not read the text of page ' + (i + 1) + ': ' + (e && e.message ? e.message : e));
        }
        text = cleanNotes(text);
        if (text) { slide.notes = text; stats.pagesWithText++; stats.textChars += text.length; } else stats.pagesWithoutText++;
      }
      slides.push(slide);
      if (opts.onProgress) opts.onProgress(i + 1, pages.length);
      if (opts.yieldFn) await opts.yieldFn();
    }
    if (opts.isCancelled && opts.isCancelled()) throw cancelledError();
    const wr = { slideWidth: size.width, slideHeight: size.height, slides };
    if (opts.title) wr.title = String(opts.title);
    const bytes = await PPTX().write(wr);
    return { bytes, stats };
  }

  const api = { convert, slideSize, fitBox, cleanNotes, linesToText, clampScale };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.BTConvPdfPptx = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
