/*
 * conv-pdf2docx.js - BTConvPdfDocx: converts a loaded PDF into a Word (.docx) file for the BlueTEXT "PDF to Word"
 * tool page. Runs entirely in the browser; files never leave the device. Plain ES2020, no modules.
 * Exposes window.BTConvPdfDocx (and module.exports under Node).
 *
 * Uses, resolved lazily at call time: BTPdf (pdf-core.js), BTRender (pdf-render.js), BTDocx (office-docx.js, plus
 * BTOffice) and, in the browser, BTPdfUI.nextFrame.
 *
 * API
 *   await BTConvPdfDocx.convert(doc: BTPdf PdfDoc, {mode: 'text' | 'image', onProgress(done, total), signal, yieldFn,
 *       renderPage, encodeImage}) -> {bytes: Uint8Array, stats, preview, warnings, model}
 *     mode 'text' (default): editable text. Text runs are read with BTRender.getTextContent and grouped into lines
 *       (BTRender.groupLines); lines become paragraphs (joined by line spacing, indentation and line length;
 *       hyphenated line ends are repaired), headings come from font size relative to the body size, bold / italic /
 *       size / font family come from the PDF fonts, bullets and numbered lists are recognised, rows of text whose
 *       parts line up in columns become tables, two-column page layouts are read column by column, repeated page
 *       headers / footers (and page numbers) go to the Word header / footer, images from BTRender.getImages are
 *       placed inline at their vertical position, and every PDF page starts a new Word page. Page size and margins
 *       come from the PDF.
 *     mode 'image': every page is rendered to a picture and placed full-page ("exact look, not editable").
 *     stats = {pages, paragraphs, images, textChars, scanned: boolean, tables, lists, headings, emptyPages,
 *       skippedImages, rotatedTextItems}.
 *       scanned = (almost) no text on most pages but big images (or images in JPEG 2000 / JBIG2 form that cannot be
 *       decoded): the text would need OCR, which is not available.
 *     preview = the first ~2500 characters of extracted text (paragraphs separated by blank lines).
 *     signal: {aborted: boolean} (AbortSignal works); a cancelled job rejects with err.code 'CANCELLED'.
 *     renderPage(doc, pageIndex, {width, height}) -> {bytes, mime} (image mode; default renders with BTRender in the
 *       browser: JPEG at about 144 dpi), encodeImage(rgba, w, h, opaque) -> {bytes, mime} (text mode; default PNG,
 *       JPEG through a canvas for large opaque pictures in the browser).
 *   Colours are not carried over (text is black), nor are links, vector drawings, form fields or text over pictures.
 *   BTConvPdfDocx._internal exposes pure helpers for tests (buildLines, layoutPage, encodePng, ...).
 */
(function (root) {
  'use strict';

  const IS_NODE = typeof module !== 'undefined' && !!module.exports && typeof require === 'function';
  function dep(name, file) {
    if (root && root[name]) return root[name];
    if (IS_NODE) { try { return require('./' + file); } catch (e) { /* fall through */ } }
    throw new Error(name + ' is not loaded (' + file + ' is required)');
  }
  const PDF = () => dep('BTPdf', 'pdf-core.js');
  const RND = () => dep('BTRender', 'pdf-render.js');
  const DOCX = () => dep('BTDocx', 'office-docx.js');

  // ---------- small helpers ----------
  const round1 = (v) => Math.round(v * 10) / 10;
  const half = (v) => Math.round(v * 2) / 2;
  function percentile(arr, p) {
    if (!arr.length) return 0;
    const a = arr.slice().sort((x, y) => x - y);
    return a[Math.min(a.length - 1, Math.max(0, Math.floor(p * (a.length - 1) + 0.5)))];
  }
  const median = (arr) => percentile(arr, 0.5);
  function cancelled(o) { if (o && o.signal && o.signal.aborted) { const e = new Error('Cancelled'); e.code = 'CANCELLED'; throw e; } }
  async function yieldNow(o) {
    if (o && typeof o.yieldFn === 'function') return o.yieldFn();
    if (root && root.BTPdfUI && root.BTPdfUI.nextFrame) return root.BTPdfUI.nextFrame();
    return new Promise((r) => setTimeout(r, 0));
  }

  const LIGATURES = { '\uFB00': 'ff', '\uFB01': 'fi', '\uFB02': 'fl', '\uFB03': 'ffi', '\uFB04': 'ffl', '\uFB05': 'ft', '\uFB06': 'st' };
  function normText(s) {
    return String(s == null ? '' : s)
      .replace(/[\uFB00-\uFB06]/g, (c) => LIGATURES[c])
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFE\uFFFF]/g, '')
      .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000\t\r\n]/g, ' ')
      .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
      .replace(/ {2,}/g, ' ');
  }

  function fontFamily(name) {
    let n = String(name || '').replace(/^[A-Z]{6}\+/, '').replace(/[-,_ ]?(Bold|Italic|Oblique|Regular|Roman|MT|PS|BoldItalic|BoldOblique|Medium|Light|Semibold|Demi|Heavy|Black)+$/gi, '');
  const l = n.toLowerCase();
    if (/helvetica|arial|liberation ?sans|nimbus ?sans/.test(l)) return 'Arial';
    if (/times|liberation ?serif|nimbus ?roman/.test(l)) return 'Times New Roman';
    if (/courier|consolas|menlo|monaco|lucida ?console|monospace|mono\b|code/.test(l)) return 'Courier New';
    const known = ['Calibri', 'Cambria', 'Georgia', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Garamond', 'Palatino', 'Century', 'Candara', 'Segoe UI', 'Comic Sans MS', 'Impact', 'Book Antiqua', 'Bookman', 'Arial Narrow'];
    const compact = l.replace(/[\s-]/g, '');
    for (const k of known) if (compact.indexOf(k.toLowerCase().replace(/\s/g, '')) === 0) return k;
    if (/serif/.test(l) && !/sans/.test(l)) return 'Times New Roman';
    if (/minion|baskerville|didot|bodoni|caslon|utopia|charter|plantin|sabon|lora|merriweather|playfair|crimson/.test(l)) return 'Times New Roman';
    return 'Arial';
  }

  // Pages whose text mostly runs sideways or upside down (scans saved turned, landscape pages drawn
  // on a portrait sheet): turn the text so it reads upright and swap the page size to match.
  function turnUpright(items, W, H) {
    const out = { items: items || [], width: W, height: H, turn: 0 };
    const w = { 0: 0, 90: 0, 180: 0, 270: 0 };
    let tot = 0;
    for (const it of out.items) {
      if (!it || typeof it.str !== 'string' || !it.str.trim()) continue;
      const a = (((+it.angle || 0) % 360) + 360) % 360;
      const q = (Math.round(a / 90) * 90) % 360;
      if (Math.abs(a - Math.round(a / 90) * 90) > 5) continue;
      w[q] += it.str.length; tot += it.str.length;
    }
    let best = 0;
    for (const k of [90, 180, 270]) if (w[k] > w[best]) best = k;
    if (!best || tot < 20 || w[best] < tot * 0.6) return out;
    const f = best === 90 ? (it) => ({ x: H - it.y, y: it.x }) : best === 270 ? (it) => ({ x: it.y, y: W - it.x }) : (it) => ({ x: W - it.x, y: H - it.y });
    out.items = out.items.map((it) => {
      const a = (((+it.angle || 0) % 360) + 360) % 360;
      if (Math.abs(a - best) > 5) return it.str && it.str.trim() ? Object.assign({}, it, { angle: 45 }) : it;
      const p = f(it);
      return Object.assign({}, it, { x: p.x, y: p.y, angle: 0 });
    });
    if (best !== 180) { out.width = H; out.height = W; }
    out.turn = best;
    return out;
  }

  // ---------- lines ----------
  const cjk = (c) => /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/.test(c || '');

  // BTRender text items (displayed page, y = baseline from the top) -> lines {x0, x1, y, size, runs, text, bold, italic}
  function buildLines(items, pageH) {
    const R = RND();
    const seen = new Set();
    const good = [];
    let rotated = 0;
    for (const it of items || []) {
      if (!it || typeof it.str !== 'string') continue;
      const s = normText(it.str);
      if (!s.trim()) continue;
      const ang = ((+it.angle || 0) % 360 + 360) % 360;
      if (ang > 5 && ang < 355) { rotated++; continue; }
      if (!(it.fontSize > 0) || !isFinite(it.x) || !isFinite(it.y)) continue;
      const key = Math.round(it.x / 2) + ',' + Math.round(it.y / 2) + ',' + s; // fake bold = same text drawn twice
      if (seen.has(key)) continue;
      seen.add(key);
      good.push(Object.assign({}, it, { str: s }));
    }
    const raw = R.groupLines(good);
    const lines = [];
    for (const g of raw) {
      const its = g.items.slice().sort((a, b) => a.x - b.x);
      const runs = [];
      let prevEnd = null, prevText = '';
      for (const it of its) {
        let t = it.str;
        const sz = it.fontSize;
        const fmtd = !!(it.bold || it.italic);
        const last = runs[runs.length - 1];
        let space = false;
        if (prevEnd != null && it.x - prevEnd > 0.12 * sz && !/\s$/.test(prevText) && !/^\s/.test(t)) space = true;
        if (/^ /.test(t) && last) { space = true; t = t.slice(1); }
        if (!t) { if (space && last) last.text += ' '; prevEnd = it.x + (it.width || 0); prevText = ' '; continue; }
        if (space && last) {
          // keep the blank out of bold / italic runs: put it on the plainer neighbour
          if ((last.bold || last.italic) && !fmtd) t = ' ' + t; else last.text += ' ';
        }
        const run = { text: t, bold: !!it.bold, italic: !!it.italic, size: sz, font: fontFamily(it.fontName) };
        const l2 = runs[runs.length - 1];
        if (l2 && l2.bold === run.bold && l2.italic === run.italic && Math.abs(l2.size - run.size) < 0.3 && l2.font === run.font) l2.text += t;
        else runs.push(run);
        prevEnd = it.x + (it.width || 0);
        prevText = it.str;
      }
      const ln = finishLine(runs, g.x0, g.x1, g.y);
      if (ln) lines.push(ln);
    }
    return { lines, rotated };
  }

  function finishLine(runs, x0, x1, y) {
    if (!runs.length) return null;
    runs = runs.map((r) => Object.assign({}, r));
    runs[0].text = runs[0].text.replace(/^\s+/, '');
    runs[runs.length - 1].text = runs[runs.length - 1].text.replace(/\s+$/, '');
    runs = runs.filter((r) => r.text.length);
    if (!runs.length) return null;
    const ln = { x0, x1, y, runs, textX: null };
    refreshLine(ln);
    return ln;
  }
  function refreshLine(ln) {
    let chars = 0, bold = 0, ital = 0;
    const sizes = new Map();
    let text = '';
    for (const r of ln.runs) {
      const n = r.text.replace(/\s/g, '').length;
      chars += n; if (r.bold) bold += n; if (r.italic) ital += n;
      const k = half(r.size);
      sizes.set(k, (sizes.get(k) || 0) + n + 0.001);
      text += r.text;
    }
    let best = 0, size = ln.runs[0].size;
    sizes.forEach((v, k) => { if (v > best) { best = v; size = k; } });
    ln.text = text; ln.chars = chars; ln.size = size;
    ln.bold = chars > 0 && bold >= chars; ln.italic = chars > 0 && ital >= chars;
    ln.boldChars = bold;
    return ln;
  }

  // ---------- list markers ----------
  const BULLET_STRONG = /^[\u2022\u25CF\u25E6\u25AA\u25AB\u25A0\u25A1\u25CB\u25CB\u2023\u2043\u2219\u00B7\u25BA\u25B6\u25C6\u25C7\u27A2\u2713\u2714\u2756\uF0B7\uF0A7\uF076\uF0D8\uF0FC\uF06E]\s*(?=\S)/;
  const BULLET_WEAK = /^[-\u2013\u2014*o]\s+(?=\S)/;
  function parseRoman(s) {
    const map = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
    let t = 0;
    s = s.toLowerCase();
    if (!/^[ivxlcdm]+$/.test(s)) return 0;
    for (let i = 0; i < s.length; i++) { const v = map[s[i]], nx = map[s[i + 1]] || 0; t += v < nx ? -v : v; }
    return t;
  }
  // returns {kind: 'bullet'|'bulletWeak'|'num', len, cands: [{fmt, val}]} or null
  function parseMarker(text) {
    let m = BULLET_STRONG.exec(text);
    if (m) return { kind: 'bullet', len: m[0].length, cands: [] };
    m = BULLET_WEAK.exec(text);
    if (m) return { kind: 'bulletWeak', len: m[0].length, ch: m[0].trim(), cands: [] };
    m = /^\(?(\d{1,3})[.)]\s+(?=\S)/.exec(text);
    if (m) return { kind: 'num', len: m[0].length, cands: [{ fmt: 'decimal', val: +m[1] }] };
    m = /^\(?([A-Za-z])[.)]\s+(?=\S)/.exec(text);
    if (m) {
      const c = m[1], cands = [{ fmt: c === c.toLowerCase() ? 'lowerLetter' : 'upperLetter', val: c.toLowerCase().charCodeAt(0) - 96 }];
      const rv = parseRoman(c);
      if (rv) cands.push({ fmt: c === c.toLowerCase() ? 'lowerRoman' : 'upperRoman', val: rv });
      return { kind: 'num', len: m[0].length, cands };
    }
    m = /^\(?([ivxlcdm]{2,6}|[IVXLCDM]{2,6})[.)]\s+(?=\S)/.exec(text);
    if (m) {
      const low = m[1] === m[1].toLowerCase(), rv = parseRoman(m[1]);
      if (rv) return { kind: 'num', len: m[0].length, cands: [{ fmt: low ? 'lowerRoman' : 'upperRoman', val: rv }] };
    }
    return null;
  }
  function bareMarker(text) {
    const t = text.trim();
    if (t.length > 4) return false;
    return BULLET_STRONG.test(t + ' x') || /^\(?(\d{1,3}|[A-Za-z]|[ivxlcdm]{2,6})[.)]$/.test(t) || /^[-\u2013\u2014*]$/.test(t);
  }
  function stripMarker(runs, n) {
    runs = runs.map((r) => Object.assign({}, r));
    while (n > 0 && runs.length) {
      const r = runs[0];
      if (r.text.length <= n) { n -= r.text.length; runs.shift(); } else { r.text = r.text.slice(n); n = 0; }
    }
    if (runs.length) runs[0].text = runs[0].text.replace(/^\s+/, '');
    return runs.filter((r) => r.text.length);
  }

  // ---------- region statistics ----------
  function regionStats(lines, fallbackL, fallbackR) {
    if (!lines.length) return { L: fallbackL, R: fallbackR };
    const long = lines.filter((l) => l.chars >= 18);
    const xs0 = (long.length >= 3 ? long : lines).map((l) => l.x0);
    const xs1 = (long.length >= 3 ? long : lines).map((l) => l.x1);
    return { L: percentile(xs0, 0.08), R: percentile(xs1, 0.95) };
  }

  // ---------- rows, tables ----------
  function buildRows(lines) {
    const sorted = lines.slice().sort((a, b) => a.y - b.y || a.x0 - b.x0);
    const rows = [];
    for (const l of sorted) {
      const row = rows[rows.length - 1];
      if (row && Math.abs(l.y - row.y) <= 0.4 * Math.min(l.size, row.size0)) { row.segs.push(l); row.y = (row.y * (row.segs.length - 1) + l.y) / row.segs.length; row.size0 = Math.min(row.size0, l.size); }
      else rows.push({ y: l.y, segs: [l], size0: l.size });
    }
    for (const row of rows) {
      row.segs.sort((a, b) => a.x0 - b.x0);
      if (row.segs.length >= 2 && bareMarker(row.segs[0].text) && row.segs[1].x0 - row.segs[0].x1 < 90) {
        const a = row.segs[0], b = row.segs[1];
        const merged = { x0: a.x0, x1: b.x1, y: b.y, runs: a.runs.concat([{ text: ' ', bold: false, italic: false, size: a.size, font: a.runs[0].font }], b.runs), textX: b.x0 };
        refreshLine(merged);
        row.segs.splice(0, 2, merged);
      }
      row.size = Math.max.apply(null, row.segs.map((s) => s.size));
      row.top = row.y - row.size * 0.8;
      row.bottom = row.y + row.size * 0.25;
      row.x0 = row.segs[0].x0;
      row.x1 = row.segs[row.segs.length - 1].x1;
    }
    return rows;
  }

  function unionIntervals(ivs, gap) {
    ivs = ivs.slice().sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const iv of ivs) {
      const last = out[out.length - 1];
      if (last && iv[0] - last[1] < gap) last[1] = Math.max(last[1], iv[1]); else out.push([iv[0], iv[1]]);
    }
    return out;
  }

  // find runs of rows that look like a table; returns [{from, to (inclusive), cols: [[x0, x1]...]}]
  function detectTables(rows) {
    const tabs = [];
    const isTab = (r) => r.segs.length >= 2 && r.segs.every((s) => s.chars <= 160);
    let i = 0;
    while (i < rows.length) {
      if (!isTab(rows[i])) { i++; continue; }
      let j = i;
      const gapOK = (a, b) => rows[b].y - rows[a].y <= 2.7 * Math.max(rows[a].size, rows[b].size);
      for (;;) {
        if (j + 1 < rows.length && isTab(rows[j + 1]) && gapOK(j, j + 1)) { j++; continue; }
        if (j + 2 < rows.length && rows[j + 1].segs.length === 1 && isTab(rows[j + 2]) && gapOK(j, j + 1) && gapOK(j + 1, j + 2)) { j += 2; continue; }
        break;
      }
      const tabRows = [];
      for (let k = i; k <= j; k++) if (isTab(rows[k])) tabRows.push(rows[k]);
      if (tabRows.length >= 2) {
        const ivs = [];
        for (const r of tabRows) for (const s of r.segs) ivs.push([s.x0, s.x1]);
        const cols = unionIntervals(ivs, 8);
        let ok = cols.length >= 2 && cols.length <= 16;
        if (ok) {
          // bridge rows must stay inside one column; otherwise the table ends before them
          let end = j;
          for (let k = i; k <= j; k++) {
            if (isTab(rows[k])) continue;
            const s = rows[k].segs[0];
            const inside = cols.some((c) => s.x0 >= c[0] - 2 && s.x1 <= c[1] + 2);
            if (!inside) { end = k - 1; break; }
          }
          while (end > i && !isTab(rows[end])) end--;
          if (end < j) { j = end; ok = j > i; }
        }
        if (ok) tabs.push({ from: i, to: j, cols });
      }
      i = Math.max(j + 1, i + 1);
    }
    return tabs;
  }

  function sameFmt(a, b) { return a.bold === b.bold && a.italic === b.italic && Math.abs(a.size - b.size) < 0.3 && a.font === b.font; }
  function mergeRuns(runs) {
    const out = [];
    for (const r of runs) {
      if (!r.text) continue;
      const last = out[out.length - 1];
      if (last && !last.image && !r.image && sameFmt(last, r)) last.text += r.text; else out.push(Object.assign({}, r));
    }
    return out;
  }
  const docRun = (r, o) => {
    const x = { text: r.text, bold: !!r.bold, italic: !!r.italic, size: half(r.size), font: r.font };
    if (o && o.black) x.color = [0, 0, 0];
    return x;
  };

  function tableBlock(rows, tb, bounds, ctx) {
    const cols = tb.cols;
    const colOf = (s) => {
      const mid = (s.x0 + s.x1) / 2;
      let best = 0, bd = Infinity;
      cols.forEach((c, k) => { const d = mid >= c[0] && mid <= c[1] ? 0 : Math.min(Math.abs(mid - c[0]), Math.abs(mid - c[1])); if (d < bd) { bd = d; best = k; } });
      return best;
    };
    const grid = [];
    let cells = [];
    for (let k = tb.from; k <= tb.to; k++) {
      const row = rows[k];
      const cs = cols.map(() => []);
      for (const s of row.segs) cs[colOf(s)].push(s);
      const filled = cs.map((c) => c.length > 0);
      const prev = grid[grid.length - 1];
      // a wrapped cell: first column empty, tight spacing -> continues the cells of the row above
      if (prev && !filled[0] && prev.filled[0] && k > tb.from && row.y - prev.y <= 1.35 * row.size && cols.length > 1) {
        cs.forEach((c, ci) => { if (c.length) prev.cells[ci] = prev.cells[ci].concat(c); });
        prev.cells.forEach((c, ci) => { if (filled[ci]) prev.filled[ci] = true; });
        prev.y = row.y; prev.size = row.size; prev.bottom = row.bottom;
        continue;
      }
      grid.push({ cells: cs, filled, y: row.y, size: row.size, top: row.top, bottom: row.bottom });
    }
    // right-aligned columns
    const colAlign = cols.map((c, ci) => {
      const xs = [];
      grid.forEach((g) => g.cells[ci].forEach((s) => xs.push(s)));
      if (xs.length < 2) return 'left';
      const maxX1 = Math.max.apply(null, xs.map((s) => s.x1)), minX0 = Math.min.apply(null, xs.map((s) => s.x0));
      const rightN = xs.filter((s) => maxX1 - s.x1 < 3).length, leftN = xs.filter((s) => s.x0 - minX0 < 3).length;
      if (rightN >= 0.7 * xs.length && leftN < 0.7 * xs.length) return 'right';
      return 'left';
    });
    const left = Math.max(bounds.L, Math.min(cols[0][0], bounds.L + 400));
    const right = Math.max(cols[cols.length - 1][1], left + 20);
    const edges = [left];
    for (let ci = 1; ci < cols.length; ci++) edges.push((cols[ci - 1][1] + cols[ci][0]) / 2);
    edges.push(right + 4);
    const widths = [];
    for (let ci = 0; ci < cols.length; ci++) widths.push(Math.max(12, round1(edges[ci + 1] - edges[ci])));
    const trows = grid.map((g, gi) => {
      let anyBold = false, allBold = true;
      const tcells = g.cells.map((segs, ci) => {
        const paras = [];
        // lines inside one cell: same row -> one paragraph; wrapped -> one paragraph per visual line
        const byY = [];
        segs.slice().sort((a, b) => a.y - b.y || a.x0 - b.x0).forEach((s) => {
          const l = byY[byY.length - 1];
          if (l && Math.abs(l[0].y - s.y) <= 0.4 * s.size) l.push(s); else byY.push([s]);
        });
        for (const grp of byY) {
          let runs = [];
          grp.forEach((s, si) => { if (si) runs.push({ text: ' ', bold: false, italic: false, size: s.size, font: s.runs[0].font }); runs = runs.concat(s.runs); });
          runs = mergeRuns(runs);
          if (runs.length) {
            runs.forEach((r) => { if (r.bold) anyBold = true; else if (r.text.trim()) allBold = false; });
            paras.push({ type: 'paragraph', runs: runs.map((r) => docRun(r)), align: colAlign[ci], spacing: { before: 0, after: 0 } });
            ctx.chars += runs.reduce((n, r) => n + r.text.length, 0);
          }
        }
        if (!paras.length) paras.push({ type: 'paragraph', runs: [], markSize: half(g.size), spacing: { before: 0, after: 0 } });
        return { blocks: paras, width: widths[ci] };
      });
      return { cells: tcells, header: gi === 0 && anyBold && allBold && grid.length > 1 };
    });
    return {
      type: 'table', grid: widths, rows: trows,
      borders: { width: 0.5, color: [0.75, 0.75, 0.75] },
      cellMargins: { top: 2, bottom: 2, left: 4, right: 4 },
      indent: Math.max(0, round1(left - bounds.L0)),
      _top: grid[0].top, _bottom: grid[grid.length - 1].bottom, _kind: 'table',
    };
  }

  // ---------- paragraphs ----------
  function lineClass(l, b) {
    const w = b.R - b.L;
    if (w <= 0) return 'left';
    const cx = (l.x0 + l.x1) / 2, cc = (b.L + b.R) / 2;
    const leftGap = l.x0 - b.L, rightGap = b.R - l.x1;
    if (Math.abs(cx - cc) <= Math.max(3, 0.012 * w) && leftGap > Math.max(1.5 * l.size, 0.1 * w) && rightGap > Math.max(1.5 * l.size, 0.1 * w)) return 'center';
    if (rightGap <= 2.5 && leftGap > 0.3 * w) return 'right';
    return 'left';
  }

  function joinLines(lines) {
    let runs = [];
    lines.forEach((ln, k) => {
      const lr = ln.runs.map((r) => Object.assign({}, r));
      if (k > 0 && runs.length) {
        const prev = runs[runs.length - 1], next = lr[0];
        const pt = prev.text, nt = next ? next.text : '';
        if (/\u00AD$/.test(pt)) prev.text = pt.slice(0, -1);
        else if (/[\p{L}][-\u2010\u2011]$/u.test(pt) && /^\p{Ll}/u.test(nt)) prev.text = pt.slice(0, -1);
        else if (cjk(pt.slice(-1)) && cjk(nt.charAt(0))) { /* no space between CJK lines */ }
        else if (!/\s$/.test(pt) && !/^\s/.test(nt)) prev.text = pt + ' ';
      }
      runs = runs.concat(lr);
    });
    return mergeRuns(runs);
  }

  // consecutive lines (reading order, no tables) -> paragraph descriptors
  function buildParagraphs(lines, bounds, ctx) {
    const dys = [];
    for (let i = 1; i < lines.length; i++) {
      const dy = lines[i].y - lines[i - 1].y;
      if (dy > 0.8 * lines[i].size && dy < 3.5 * lines[i].size) dys.push(dy);
    }
    const pitch = dys.length ? median(dys) : 0;
    const st = regionStats(lines, bounds.L, bounds.R);
    const L = bounds.L, Rr = st.R;
    const CB = { L: bounds.L0, R: bounds.R0 };
    const paras = [];
    let cur = null;
    const startPara = (ln) => { cur = { lines: [ln], marker: parseMarker(ln.text), cls: lineClass(ln, CB) }; paras.push(cur); };
    for (let i = 0; i < lines.length; i++) {
      const b = lines[i];
      if (!cur) { startPara(b); continue; }
      const a = cur.lines[cur.lines.length - 1];
      const dy = b.y - a.y;
      const first = cur.lines[0];
      const bCls = lineClass(b, CB);
      let brk = false;
      if (dy < 0.3 * Math.min(a.size, b.size)) brk = true;                                  // same row, other segment
      else if (dy > Math.max(pitch * 1.3, a.size * 1.5)) brk = true;                         // blank space
      else if (b.size / a.size >= 1.15 || a.size / b.size >= 1.15) brk = true;               // size change
      else if ((a.bold !== b.bold) && ((a.bold && a.x1 < Rr - 0.15 * (Rr - L)) || (b.bold && b.x1 < Rr - 0.15 * (Rr - L)))) brk = true; // short bold label / heading
      else if (cur.cls !== 'left' || bCls !== 'left') {
        // centred / right text: only join the lines of a block that fills the width
        if (cur.cls !== bCls || (a.x1 - a.x0) < 0.8 * (Rr - L)) brk = true;
      } else if (parseMarker(b.text) && (parseMarker(b.text).kind !== 'bulletWeak' || true)) {
        const mk = parseMarker(b.text);
        // a line that begins like a list item starts a new item, unless it is just a wrapped continuation of a hanging indent
        const tx = first.textX != null ? first.textX : null;
        const wrapped = cur.marker && tx != null && Math.abs(b.x0 - tx) < 0.8 * b.size && mk.kind === 'num' && false;
        if (!wrapped) brk = true;
      }
      if (!brk) {
        const mtx = cur.marker ? (first.textX != null ? first.textX : first.x0 + Math.min(40, (first.x1 - first.x0) * (cur.marker.len + 0.5) / Math.max(1, first.text.length))) : null;
        if (cur.marker && mtx != null && Math.abs(b.x0 - mtx) < 1.2 * b.size && cur.lines.length >= 1 && b.x0 > first.x0 + 0.4 * b.size) {
          // hanging indent of a list item: continues
        } else if (b.x0 - a.x0 >= 0.8 * b.size && !(cur.lines.length === 1 && cur.marker && b.x0 > first.x0)) brk = true;       // new first-line indent / indented block
        else if (cur.lines.length >= 2 && a.x0 - b.x0 >= 1.5 * b.size) brk = true;
        else if (cur.lines.length === 1 && a.x0 - b.x0 >= 2.5 * b.size && !cur.marker) brk = true;
      }
      if (!brk) {
        // the previous line ended early although the next word would have fitted: it is the end of a paragraph
        const word = (b.text.split(' ')[0] || '');
        const avg = (b.x1 - b.x0) / Math.max(1, b.text.length);
        const need = word.length * avg + 0.3 * b.size;
        if (Rr - a.x1 > need + 1.6 * b.size && a.chars >= 1) brk = true;
      }
      if (brk) startPara(b); else cur.lines.push(b);
    }
    // alignment + justify
    for (const p of paras) {
      const n = p.lines.length;
      p.align = p.cls === 'center' ? 'center' : p.cls === 'right' ? 'right' : 'left';
      if (p.align === 'left' && n >= 3) {
        const full = p.lines.slice(0, n - 1).filter((l) => Math.abs(l.x1 - Rr) <= 1.5).length;
        if (full === n - 1) p.align = 'justify';
      }
    }
    return { paras, pitch };
  }

  function paraBlock(p, pitch, bounds, ctx) {
    const lines = p.lines, first = lines[0];
    const runs = joinLines(lines);
    const textLen = runs.reduce((n, r) => n + r.text.length, 0);
    const size = (() => {
      const m = new Map();
      for (const l of lines) m.set(half(l.size), (m.get(half(l.size)) || 0) + l.chars);
      let best = 0, s = first.size;
      m.forEach((v, k) => { if (v > best) { best = v; s = k; } });
      return s;
    })();
    const pitchOf = lines.length >= 2 ? median(lines.slice(1).map((l, i) => l.y - lines[i].y)) : 0;
    const lineH = Math.max(size * 1.05, lines.length >= 2 ? pitchOf : (pitch > size * 0.9 && pitch < size * 3 ? pitch : size * 1.2));
    const blk = {
      type: 'paragraph', runs: runs.map((r) => docRun(r)), align: p.align,
      spacing: { before: 0, after: 0, line: round1(lineH), lineRule: 'exact' },
      _top: first.y - lineH * 0.8, _bottom: lines[lines.length - 1].y + lineH * 0.2, _size: size, _lines: lines.length,
      _x0: first.x0, _first: first, _marker: p.marker, _bold: lines.every((l) => l.bold), _len: textLen,
      _y0: first.y, _y1: lines[lines.length - 1].y, _pitch: lineH, _cls: p.cls,
    };
    // indents
    if (p.align === 'left' || p.align === 'justify') {
      const restX = lines.length >= 2 ? Math.min.apply(null, lines.slice(1).map((l) => l.x0)) : first.x0;
      const leftInd = restX - bounds.L;
      const firstInd = first.x0 - restX;
      const ind = {};
      if (leftInd > 4) ind.left = round1(leftInd);
      if (firstInd > 4 && lines.length >= 2) ind.firstLine = round1(firstInd);
      else if (firstInd < -4 && lines.length >= 2) ind.hanging = round1(-firstInd), ind.left = round1(Math.max(leftInd - firstInd, -firstInd));
      if (lines.length === 1 && leftInd > 4) ind.left = round1(leftInd);
      if (Object.keys(ind).length) blk.indent = ind;
    } else if (p.align === 'right' && false) { /* right aligned: no indent */ }
    return blk;
  }

  // headings, lists on the finished paragraph blocks of a region
  function classifyParagraphs(blocks, ctx) {
    const body = ctx.bodySize;
    for (const b of blocks) {
      if (b.type !== 'paragraph' || b._img) continue;
      const ratio = b._size / body;
      const text = b.runs.map((r) => r.text).join('');
      const isList = false;
      if (!isList && b._lines <= 4 && b._len <= 220 && ratio >= 1.15) {
        b.headingLevel = ratio >= 1.9 ? 1 : ratio >= 1.45 ? 2 : 3;
        b.keepNext = true;
        b._heading = true;
        b.runs.forEach((r) => { r.color = [0, 0, 0]; });
      } else if (ctx.boldRare && b._lines === 1 && b._bold && b._len <= 90 && ratio >= 0.95 && !/[.,;:]$/.test(text.trim()) && !parseMarker(text) && b.align !== 'right') {
        b.headingLevel = 4; b.keepNext = true; b._heading = true; b.runs.forEach((r) => { r.color = [0, 0, 0]; });
      }
    }
    // lists
    const n = blocks.length;
    const cand = blocks.map((b) => (b.type === 'paragraph' && !b._heading && !b._img && b._marker && (b.align === 'left' || b.align === 'justify')) ? b._marker : null);
    const accepted = new Array(n).fill(null);
    for (let i = 0; i < n; i++) {
      const m = cand[i];
      if (!m) continue;
      if (m.kind === 'bullet') { accepted[i] = { fmt: 'bullet' }; continue; }
      const nearL = (k) => { for (let d = 1; d <= 4; d++) { const j = i + k * d; if (j >= 0 && j < n && cand[j]) return cand[j]; } return null; };
      const pv = nearL(-1), nx = nearL(1);
      if (m.kind === 'bulletWeak') {
        if ((pv && pv.kind === 'bulletWeak' && pv.ch === m.ch) || (nx && nx.kind === 'bulletWeak' && nx.ch === m.ch)) accepted[i] = { fmt: 'bullet' };
        continue;
      }
      for (const c of m.cands) {
        const okPrev = pv && pv.kind === 'num' && pv.cands.some((p) => p.fmt === c.fmt && p.val === c.val - 1);
        const okNext = nx && nx.kind === 'num' && nx.cands.some((p) => p.fmt === c.fmt && p.val === c.val + 1);
        if (okPrev || okNext || (c.fmt === 'decimal' && c.val === 1 && false)) { accepted[i] = { fmt: c.fmt, val: c.val }; break; }
      }
    }
    // levels from marker x per run of list items
    let i = 0;
    while (i < n) {
      if (!accepted[i]) { i++; continue; }
      let j = i;
      while (j + 1 < n && accepted[j + 1]) j++;
      const xs = [];
      for (let k = i; k <= j; k++) { const x = round1(blocks[k]._x0); if (!xs.some((v) => Math.abs(v - x) < 6)) xs.push(x); }
      xs.sort((p, q) => p - q);
      for (let k = i; k <= j; k++) {
        const b = blocks[k], a = accepted[k];
        const lvl = Math.min(3, xs.findIndex((v) => Math.abs(v - b._x0) < 6));
        const prev = k > i ? blocks[k - 1].list : null;
        b.list = { level: Math.max(0, lvl), format: a.fmt };
        if (a.fmt !== 'bullet' && a.val != null && !(prev && prev.format === a.fmt && prev.level === b.list.level)) b.list.start = a.val;
        // strip the marker text
        const raw = b.runs.map((r) => r.text).join('');
        const mk = parseMarker(raw);
        if (mk) b.runs = stripMarker(b.runs, mk.len);
        delete b.indent;
        ctx.lists++;
      }
      i = j + 1;
    }
  }

  // ---------- one region (single column of reading flow) ----------
  function flowRegion(lines, images, bounds, allowTables, ctx) {
    const rows = buildRows(lines);
    const tabs = allowTables ? detectTables(rows) : [];
    const units = []; // {top, bottom, kind, rows | table}
    let ri = 0, ti = 0;
    while (ri < rows.length) {
      if (ti < tabs.length && tabs[ti].from === ri) { units.push({ kind: 'table', tb: tabs[ti], top: rows[ri].top }); ri = tabs[ti].to + 1; ti++; }
      else { units.push({ kind: 'row', row: rows[ri], top: rows[ri].top }); ri++; }
    }
    const imgs = images.slice().sort((a, b) => a.y - b.y);
    const out = [];
    let pending = [];
    const flush = () => {
      if (!pending.length) return;
      const flat = [];
      for (const r of pending) for (const s of r.segs) flat.push(s);
      const { paras, pitch } = buildParagraphs(flat, bounds, ctx);
      const blocks = paras.map((p) => paraBlock(p, pitch, bounds, ctx));
      classifyParagraphs(blocks, ctx);
      for (const b of blocks) out.push(b);
      pending = [];
    };
    let ii = 0;
    const emitImagesBefore = (top) => {
      while (ii < imgs.length && imgs[ii].y <= top + 1) {
        // images that share a row become one paragraph
        const grp = [imgs[ii++]];
        while (ii < imgs.length && Math.min(imgs[ii].y + imgs[ii].h, grp[0].y + grp[0].h) - Math.max(imgs[ii].y, grp[0].y) > 0.5 * Math.min(imgs[ii].h, grp[0].h)) grp.push(imgs[ii++]);
        flush();
        out.push(imageParagraph(grp, bounds, ctx));
      }
    };
    for (const u of units) {
      emitImagesBefore(u.top);
      if (u.kind === 'table') { flush(); out.push(tableBlock(rows, u.tb, bounds, ctx)); ctx.tables++; }
      else pending.push(u.row);
    }
    flush();
    emitImagesBefore(Infinity);
    return out;
  }

  function imageParagraph(grp, bounds, ctx) {
    grp.sort((a, b) => a.x - b.x);
    const avail = Math.max(40, bounds.R0 - bounds.L0);
    let total = grp.reduce((n, g) => n + g.w, 0) + 6 * (grp.length - 1);
    const k = total > avail ? avail / total : 1;
    const runs = [];
    grp.forEach((g, i) => {
      if (i) runs.push({ text: '  ', size: 3 });
      runs.push({ text: '', image: { bytes: g.bytes, mime: g.mime, width: round1(g.w * k), height: round1(g.h * k), alt: g.alt || 'Image' } });
      ctx.images++;
    });
    const x0 = grp[0].x, x1 = grp[grp.length - 1].x + grp[grp.length - 1].w;
    const cx = (x0 + x1) / 2, cc = (bounds.L0 + bounds.R0) / 2;
    let align = 'left';
    const blk = { type: 'paragraph', runs, spacing: { before: 0, after: 0, line: 1, lineRule: 'auto' }, _img: true };
    if (Math.abs(cx - cc) < 0.04 * avail && x0 - bounds.L0 > 10) align = 'center';
    else if (bounds.R0 - x1 < 6 && x0 - bounds.L0 > 0.25 * avail) align = 'right';
    else if (x0 - bounds.L0 > 10) blk.indent = { left: round1(Math.min(x0 - bounds.L0, avail * 0.8)) };
    blk.align = align;
    blk._top = grp[0].y;
    blk._bottom = Math.max.apply(null, grp.map((g) => g.y + g.h * k));
    blk._kind = 'image';
    return blk;
  }

  // ---------- page layout ----------
  function detectColumns(lines, imgs, bounds) {
    if (lines.length < 12) return null;
    const W = bounds.R - bounds.L;
    if (W < 200) return null;
    const total = lines.length;
    let best = null;
    let runStart = null;
    for (let x = bounds.L + 0.3 * W; x <= bounds.L + 0.7 * W; x += 2) {
      const cross = lines.filter((l) => l.x0 < x - 1 && l.x1 > x + 1).length;
      const ok = cross / total <= 0.12;
      if (ok && runStart == null) runStart = x;
      if ((!ok || x + 2 > bounds.L + 0.7 * W) && runStart != null) {
        const end = ok ? x : x - 2;
        if (end - runStart >= 10 && (!best || Math.abs((runStart + end) / 2 - (bounds.L + bounds.R) / 2) < Math.abs((best[0] + best[1]) / 2 - (bounds.L + bounds.R) / 2))) best = [runStart, end];
        runStart = null;
      }
    }
    if (!best) return null;
    const split = (best[0] + best[1]) / 2;
    const left = lines.filter((l) => (l.x0 + l.x1) / 2 < split && !(l.x0 < split - 1 && l.x1 > split + 1));
    const right = lines.filter((l) => (l.x0 + l.x1) / 2 >= split && !(l.x0 < split - 1 && l.x1 > split + 1));
    if (left.length < 5 || right.length < 5) return null;
    const mw = (a) => median(a.map((l) => l.x1 - l.x0));
    if (mw(left) < 0.3 * W || mw(right) < 0.3 * W) return null;
    return { split };
  }

  function layoutPage(lines, images, pg, ctx) {
    // pg: {width, height}; ctx.margins {left, right}; images [{x, y, w, h, bytes, mime}]
    const L0 = ctx.margins.left, R0 = pg.width - ctx.margins.right;
    const full = { L: L0, R: R0, L0, R0 };
    const cols = detectColumns(lines, images, full);
    let blocks = [];
    if (!cols) {
      blocks = flowRegion(lines, images, full, true, ctx);
      // use the page frame for alignment decisions
    } else {
      const split = cols.split;
      const crossing = (el) => el.x0 < split - 1 && el.x1 > split + 1;
      const els = lines.map((l) => ({ k: 'l', top: l.y - l.size * 0.8, x0: l.x0, x1: l.x1, v: l }))
        .concat(images.map((im) => ({ k: 'i', top: im.y, x0: im.x, x1: im.x + im.w, v: im })));
      els.sort((a, b) => a.top - b.top);
      const segs = [];
      for (const e of els) {
        const cross = crossing(e) || (e.k === 'i' && (e.x1 - e.x0) > 0.6 * (R0 - L0));
        const last = segs[segs.length - 1];
        if (cross) {
          if (last && last.t === 'full') last.els.push(e); else segs.push({ t: 'full', els: [e] });
        } else if (last && last.t === 'cols') last.els.push(e);
        else segs.push({ t: 'cols', els: [e] });
      }
      const leftB = regionStats(lines.filter((l) => (l.x0 + l.x1) / 2 < split), L0, split);
      const rightB = regionStats(lines.filter((l) => (l.x0 + l.x1) / 2 >= split), split, R0);
      for (const s of segs) {
        const ls = s.els.filter((e) => e.k === 'l').map((e) => e.v), is = s.els.filter((e) => e.k === 'i').map((e) => e.v);
        if (s.t === 'full') {
          blocks = blocks.concat(flowRegion(ls, is, Object.assign({}, full), true, ctx));
        } else {
          const side = (v) => ((v.x0 != null ? (v.x0 + v.x1) / 2 : v.x + v.w / 2) < split);
          const lb = { L: leftB.L, R: Math.min(split - 4, Math.max(leftB.R, leftB.L + 20)), L0, R0: split - 4 };
          const rb = { L: rightB.L, R: Math.max(rightB.R, rightB.L + 20), L0: rightB.L, R0 };
          blocks = blocks.concat(flowRegion(ls.filter(side), is.filter(side), lb, false, ctx));
          blocks = blocks.concat(flowRegion(ls.filter((l) => !side(l)), is.filter((v) => !side(v)), rb, false, ctx));
        }
      }
      ctx.columnsPages++;
    }
    spacePass(blocks, ctx);
    return blocks;
  }

  // spacing between blocks from the vertical distances in the PDF
  function spacePass(blocks, ctx) {
    const cap = (v) => Math.max(0, Math.min(72, round1(v)));
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i], nx = blocks[i + 1], pv = blocks[i - 1];
      if (b.type === 'table') continue;
      if (!b.spacing) b.spacing = {};
      if (nx && nx.type !== 'table' && b._bottom != null && nx._top != null && nx._top >= b._top) {
        if (!b._img && !nx._img) b.spacing.after = cap((nx._y0 - b._y1) - nx._pitch); // baseline distance = after + the next line box
        else b.spacing.after = cap(nx._top - b._bottom);
      } else if (nx && nx.type === 'table' && b._bottom != null) {
        b.spacing.after = cap(nx._top - b._bottom);
      }
      if (pv && pv.type === 'table' && b._top != null) b.spacing.before = cap(b._top - pv._bottom);
      if (!pv && b._top != null) b.spacing.before = cap(b._top - ctx.margins.top);
    }
  }

  // ---------- headers and footers ----------
  function detectHeaderFooter(pages) {
    const n = pages.length;
    const out = { header: null, footer: null };
    if (n < 2) return out;
    const groups = new Map();
    pages.forEach((pg, pi) => {
      pg.lines.forEach((l) => {
        const zone = l.y < 0.1 * pg.height ? 'h' : l.y > 0.9 * pg.height ? 'f' : null;
        if (!zone) return;
        const key = zone + '|' + l.text.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
        if (!key.slice(2)) return;
        let g = groups.get(key);
        if (!g) { g = { zone, occ: [] }; groups.set(key, g); }
        g.occ.push({ pi, l });
      });
    });
    const picked = { h: [], f: [] };
    groups.forEach((g) => {
      const pagesWith = new Set(g.occ.map((o) => o.pi));
      if (pagesWith.size < (n === 2 ? 2 : Math.max(3, Math.ceil(0.6 * n)))) return;
      if (pagesWith.size !== g.occ.length) return;
      // numbers must be the page number / page count (or constant)
      const tpls = g.occ.map((o) => {
        let usedPage = false, usedPages = false;
        const t = o.l.text.replace(/\d+/g, (d) => {
          if (!usedPage && +d === o.pi + 1) { usedPage = true; return '{page}'; }
          if (!usedPages && +d === n) { usedPages = true; return '{pages}'; }
          return d;
        });
        return t;
      });
      if (!tpls.every((t) => t === tpls[0])) return;
      picked[g.zone].push({ g, tpl: tpls[0] });
    });
    const build = (arr) => {
      if (!arr.length) return null;
      arr.sort((a, b) => a.g.occ[0].l.y - b.g.occ[0].l.y);
      return arr;
    };
    out.header = build(picked.h); out.footer = build(picked.f);
    return out;
  }

  // ---------- images ----------
  function crcTable() {
    if (crcTable.t) return crcTable.t;
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return (crcTable.t = t);
  }
  function crc32(buf, init) {
    const t = crcTable(); let c = ~(init || 0) >>> 0;
    c = (~(init || 0)) >>> 0;
    for (let i = 0; i < buf.length; i++) c = t[(c ^ buf[i]) & 255] ^ (c >>> 8);
    return (~c) >>> 0;
  }
  async function encodePng(rgba, w, h, opaque) {
    const bpp = opaque ? 3 : 4, stride = w * bpp;
    const raw = new Uint8Array((stride + 1) * h);
    let prev = new Uint8Array(stride), row = new Uint8Array(stride);
    for (let y = 0; y < h; y++) {
      const o = y * w * 4;
      if (opaque) for (let x = 0, p = 0; x < w; x++, p += 3) { row[p] = rgba[o + x * 4]; row[p + 1] = rgba[o + x * 4 + 1]; row[p + 2] = rgba[o + x * 4 + 2]; }
      else for (let i = 0; i < stride; i++) row[i] = rgba[o + i];
      const d = (stride + 1) * y;
      raw[d] = 2; // filter Up
      for (let i = 0; i < stride; i++) raw[d + 1 + i] = (row[i] - prev[i]) & 255;
      const t = prev; prev = row; row = t;
    }
    const z = await PDF().deflate(raw);
    const chunk = (type, data) => {
      const out = new Uint8Array(12 + data.length);
      const dv = new DataView(out.buffer);
      dv.setUint32(0, data.length);
      for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
      out.set(data, 8);
      dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
      return out;
    };
    const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
    dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = 8; ihdr[9] = opaque ? 2 : 6;
    const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', z), chunk('IEND', new Uint8Array(0))];
    let len = 0; parts.forEach((p) => { len += p.length; });
    const res = new Uint8Array(len); let o = 0;
    parts.forEach((p) => { res.set(p, o); o += p.length; });
    return res;
  }
  function downscale(rgba, w, h, nw, nh) {
    const out = new Uint8ClampedArray(nw * nh * 4);
    const sx = w / nw, sy = h / nh;
    for (let y = 0; y < nh; y++) {
      const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.min(h, Math.ceil((y + 1) * sy)));
      for (let x = 0; x < nw; x++) {
        const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.min(w, Math.ceil((x + 1) * sx)));
        let r = 0, g = 0, b = 0, a = 0, c = 0;
        for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const i = (yy * w + xx) * 4, al = rgba[i + 3]; r += rgba[i] * al; g += rgba[i + 1] * al; b += rgba[i + 2] * al; a += al; c++; }
        const o = (y * nw + x) * 4;
        if (a > 0) { out[o] = r / a; out[o + 1] = g / a; out[o + 2] = b / a; }
        out[o + 3] = a / c;
      }
    }
    return out;
  }
  async function bitmapToRgba(bmp) {
    const w = bmp.width, h = bmp.height;
    let c, ctx;
    if (typeof OffscreenCanvas !== 'undefined') { c = new OffscreenCanvas(w, h); ctx = c.getContext('2d'); }
    else if (typeof document !== 'undefined') { c = document.createElement('canvas'); c.width = w; c.height = h; ctx = c.getContext('2d'); }
    else return null;
    ctx.drawImage(bmp, 0, 0);
    return ctx.getImageData(0, 0, w, h).data;
  }
  async function canvasJpeg(rgba, w, h, q) {
    try {
      let c;
      if (typeof OffscreenCanvas !== 'undefined') c = new OffscreenCanvas(w, h);
      else if (typeof document !== 'undefined') { c = document.createElement('canvas'); c.width = w; c.height = h; } else return null;
      const ctx = c.getContext('2d');
      ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.length), w, h), 0, 0);
      const blob = c.convertToBlob ? await c.convertToBlob({ type: 'image/jpeg', quality: q }) : await new Promise((r) => c.toBlob(r, 'image/jpeg', q));
      if (!blob) return null;
      return new Uint8Array(await blob.arrayBuffer());
    } catch (e) { return null; }
  }
  async function defaultEncodeImage(rgba, w, h, opaque) {
    if (opaque && w * h >= 120000) {
      const j = await canvasJpeg(rgba, w, h, 0.88);
      if (j) return { bytes: j, mime: 'image/jpeg' };
    }
    return { bytes: await encodePng(rgba, w, h, opaque), mime: 'image/png' };
  }

  // decoded PDF image -> {bytes, mime} or null (unsupported)
  async function imageBytes(im, placedW, o) {
    const di = im.image;
    if (!di || di.kind === 'unsupported') return null;
    let rgba = null, w = di.width, h = di.height;
    if (di.kind === 'rgba' && di.rgba) rgba = di.rgba;
    else if (di.kind === 'mask' && di.mask) {
      rgba = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) rgba[i * 4 + 3] = di.mask[i];
    } else if (di.kind === 'bitmap' && di.bitmap) rgba = await bitmapToRgba(di.bitmap);
    if (!rgba || !(w > 0 && h > 0)) return null;
    const maxPx = Math.max(64, Math.round(placedW / 72 * 220));
    if (w > maxPx * 1.25) {
      const nw = maxPx, nh = Math.max(1, Math.round(h * nw / w));
      rgba = downscale(rgba, w, h, nw, nh); w = nw; h = nh;
    }
    let opaque = true;
    for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) { opaque = false; break; }
    const enc = (o && o.encodeImage) || defaultEncodeImage;
    return enc(rgba, w, h, opaque);
  }

  async function defaultRenderPage(doc, i, size) {
    const R = RND();
    let scale = 2;
    const px = size.width * size.height * scale * scale;
    if (px > 14e6) scale = Math.sqrt(14e6 / (size.width * size.height));
    const blob = await R.renderToBlob(doc, i, { scale, type: 'image/jpeg', quality: 0.88, background: '#ffffff' });
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/jpeg' };
  }

  // ---------- document level ----------
  // Word cannot show pages bigger than 22 inches (1584 pt) or smaller than 0.1 inch; keep the shape, shrink the size.
  function fitWordPage(w, h) {
    const k = Math.min(1, 1584 / Math.max(w, h, 1));
    return { width: Math.max(8, w * k), height: Math.max(8, h * k), k };
  }
  function pageObj(w, h, m) {
    { const f = fitWordPage(w, h); w = f.width; h = f.height; }
    return {
      width: round1(w), height: round1(h), orientation: w > h ? 'landscape' : 'portrait',
      margins: { top: m.top, right: m.right, bottom: m.bottom, left: m.left, header: m.header != null ? m.header : 24, footer: m.footer != null ? m.footer : 24, gutter: 0 },
      columns: { count: 1, space: 18, separator: false }, startType: 'nextPage', titlePage: false, pageNumberStart: null,
    };
  }

  async function convert(doc, opts) {
    opts = opts || {};
    const mode = opts.mode === 'image' ? 'image' : 'text';
    const R = RND(), D = DOCX();
    const n = doc.pageCount;
    const report = (done, total) => { if (opts.onProgress) { try { opts.onProgress(done, total); } catch (e) { /* ignore */ } } };
    const stats = { pages: n, paragraphs: 0, images: 0, textChars: 0, scanned: false, tables: 0, lists: 0, headings: 0, emptyPages: 0, skippedImages: 0, rotatedTextItems: 0, turnedPages: 0, turnedImages: 0 };
    const warnings = [];
    const infos = doc.getPages();
    const dims = infos.map((p) => ({ width: p.width, height: p.height }));

    if (mode === 'image') {
      const render = opts.renderPage || defaultRenderPage;
      const body = [];
      const model = { page: pageObj(dims[0].width, dims[0].height, { top: 0, right: 0, bottom: 0, left: 0, header: 0, footer: 0 }), body, properties: {}, warnings: [] };
      let prev = dims[0];
      for (let i = 0; i < n; i++) {
        cancelled(opts);
        const d = dims[i];
        const img = await render(doc, i, d);
        const fw = fitWordPage(d.width, d.height);
        const k = (fw.height - 2) / fw.height;
        const para = { type: 'paragraph', runs: [{ text: '', image: { bytes: img.bytes, mime: img.mime || 'image/jpeg', width: round1(fw.width * k), height: round1(fw.height - 2), alt: 'Page ' + (i + 1) } }], align: 'left', spacing: { before: 0, after: 0, line: 1, lineRule: 'auto' }, indent: { left: 0 }, markSize: 1 };
        if (i > 0) {
          if (Math.abs(d.width - prev.width) > 1 || Math.abs(d.height - prev.height) > 1) body.push({ type: 'section', page: pageObj(d.width, d.height, { top: 0, right: 0, bottom: 0, left: 0, header: 0, footer: 0 }), startType: 'nextPage' });
          else para.pageBreakBefore = true;
        }
        body.push(para);
        prev = d;
        stats.images++; stats.paragraphs++;
        report(i + 1, n);
        await yieldNow(opts);
      }
      const bytes = await D.write(model);
      return { bytes, stats, preview: '', warnings, model };
    }

    // ----- text mode: pass A, text of every page -----
    const pages = [];
    for (let i = 0; i < n; i++) {
      cancelled(opts);
      let tc = { items: [], width: dims[i].width, height: dims[i].height };
      try { tc = await R.getTextContent(doc, i); } catch (e) { warnings.push('Page ' + (i + 1) + ': text could not be read.'); }
      const tn = turnUpright(tc.items, tc.width || dims[i].width, tc.height || dims[i].height);
      const bl = buildLines(tn.items, tn.height);
      stats.rotatedTextItems += bl.rotated;
      if (tn.turn) stats.turnedPages++;
      pages.push({ width: tn.width, height: tn.height, lines: bl.lines, turn: tn.turn });
      report(i + 1, n * 2);
      await yieldNow(opts);
    }

    // headers / footers
    const hf = detectHeaderFooter(pages);
    const hfLines = new Set();
    for (const part of [hf.header, hf.footer]) if (part) for (const it of part) for (const o of it.g.occ) hfLines.add(o.l);
    pages.forEach((pg) => { pg.lines = pg.lines.filter((l) => !hfLines.has(l)); });

    // body size, margins
    const sizeChars = new Map();
    let allChars = 0, boldChars = 0;
    for (const pg of pages) for (const l of pg.lines) { const k = half(l.size); sizeChars.set(k, (sizeChars.get(k) || 0) + l.chars); allChars += l.chars; boldChars += l.boldChars; }
    let bodySize = 11, bestC = -1;
    sizeChars.forEach((v, k) => { if (v > bestC) { bestC = v; bodySize = k; } });
    const m = { l: [], r: [], t: [], b: [] };
    const allX0 = [], allX1 = [];
    for (const pg of pages) {
      if (pg.lines.length < 2) continue;
      for (const l of pg.lines) { allX0.push(l.x0); allX1.push(pg.width - l.x1); }
      m.t.push(Math.min.apply(null, pg.lines.map((l) => l.y - l.size)));
      m.b.push(pg.height - Math.max.apply(null, pg.lines.map((l) => l.y + l.size * 0.3)));
    }
    m.l = allX0; m.r = allX1;
    const p0 = pages.length ? { width: pages[0].width, height: pages[0].height } : dims[0];
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const margins = {
      left: round1(clamp(m.l.length ? percentile(m.l, 0.03) : 54, 18, p0.width * 0.35)),
      right: round1(clamp(m.r.length ? percentile(m.r, 0.02) : 54, 18, p0.width * 0.35)),
      top: round1(clamp(m.t.length ? percentile(m.t, 0.1) : 54, 18, p0.height * 0.3)),
      bottom: round1(clamp(m.b.length ? percentile(m.b, 0.1) : 54, 18, p0.height * 0.3)),
    };
    if (margins.left + margins.right > p0.width - 100) { margins.left = margins.right = 36; }
    let hdrBottom = 0, ftrTop = 0;
    if (hf.header) hdrBottom = Math.max.apply(null, hf.header.map((it) => it.g.occ[0].l.y + it.g.occ[0].l.size * 0.3));
    if (hf.footer) ftrTop = Math.min.apply(null, hf.footer.map((it) => it.g.occ[0].l.y - it.g.occ[0].l.size));
    const ctxBase = { bodySize, boldRare: allChars > 0 && boldChars / allChars < 0.4 };

    const body = [];
    const previewParts = [];
    let previewLen = 0;
    let scannedPages = 0, imagePagesSkipped = 0;
    let prevDim = null;
    let maxImages = 600;
    for (let i = 0; i < n; i++) {
      cancelled(opts);
      const pg = pages[i];
      const ctx = Object.assign({ margins: { left: margins.left, right: margins.right, top: margins.top }, chars: 0, tables: 0, lists: 0, images: 0, columnsPages: 0 }, ctxBase);
      // images
      let raw = [];
      try { raw = await R.getImages(doc, i); } catch (e) { warnings.push('Page ' + (i + 1) + ': images could not be read.'); }
      const imgs = [];
      let bigUnsupported = false, bigArea = 0;
      for (const im of raw) {
        if (!(im.width >= 4 && im.height >= 4)) continue;
        if (pg.turn) { stats.turnedImages++; continue; }   // coordinates are for the unturned page
        const area = (im.width * im.height) / (pg.width * pg.height);
        if (area >= 0.5) bigArea = Math.max(bigArea, area);
        if (im.image && im.image.kind === 'unsupported') { stats.skippedImages++; if (area >= 0.5) bigUnsupported = true; continue; }
        if (area >= 0.85 && pg.lines.length > 0) { imagePagesSkipped++; continue; }   // page-size backdrop under real text
        if (maxImages <= 0) { stats.skippedImages++; continue; }
        const enc = await imageBytes(im, im.width, opts);
        if (!enc) { stats.skippedImages++; continue; }
        maxImages--;
        imgs.push({ x: im.x, y: im.y, w: im.width, h: im.height, bytes: enc.bytes, mime: enc.mime });
      }
      const chars = pg.lines.reduce((s, l) => s + l.chars, 0);
      if (chars < 15 && (bigArea >= 0.5 || bigUnsupported)) scannedPages++;
      if (chars < 15 && !imgs.length) stats.emptyPages++;

      let blocks = layoutPage(pg.lines, imgs, pg, ctx);
      stats.tables += ctx.tables; stats.lists += ctx.lists;
      // section for a different page size
      const first = blocks[0];
      let newSection = null;
      if (i > 0 && prevDim && (Math.abs(pg.width - prevDim.width) > 1.5 || Math.abs(pg.height - prevDim.height) > 1.5)) {
        newSection = { type: 'section', page: pageObj(pg.width, pg.height, { top: margins.top, right: margins.right, bottom: margins.bottom, left: margins.left, header: 24, footer: 24 }), startType: 'nextPage' };
      }
      if (!blocks.length) blocks = [{ type: 'paragraph', runs: [], markSize: 10, spacing: { before: 0, after: 0 } }];
      if (newSection) body.push(newSection);
      else if (i > 0) {
        const b0 = blocks[0];
        if (b0.type === 'table') { const c = b0.rows[0] && b0.rows[0].cells[0] && b0.rows[0].cells[0].blocks[0]; if (c) c.pageBreakBefore = true; } else b0.pageBreakBefore = true;
      }
      for (const b of blocks) {
        if (b.type === 'paragraph') {
          if (!b._img) stats.paragraphs++;
          if (b.headingLevel) stats.headings++;
          if (!b._img) {
            const t = b.runs.map((r) => r.text).join('');
            stats.textChars += t.length;
            if (previewLen < 2600 && t.trim()) { previewParts.push(t); previewLen += t.length + 2; }
          }
        } else if (b.type === 'table') {
          for (const r of b.rows) {
            const t = r.cells.map((c) => c.blocks.map((p) => p.runs.map((x) => x.text).join('')).join(' ')).join(' | ');
            if (previewLen < 2600 && t.trim()) { previewParts.push(t); previewLen += t.length + 2; }
          }
        }
        for (const k of Object.keys(b)) if (k.charAt(0) === '_') delete b[k];
        body.push(b);
      }
      stats.images += ctx.images;
      prevDim = { width: pg.width, height: pg.height };
      report(n + i + 1, n * 2);
      await yieldNow(opts);
    }
    stats.textChars = body.reduce((s, b) => s + blockChars(b), 0);

    stats.scanned = n > 0 && scannedPages >= Math.max(1, Math.ceil(n * 0.5));
    if (stats.scanned) warnings.push('scanned');
    if (imagePagesSkipped) warnings.push('backdrop');
    if (stats.rotatedTextItems) warnings.push('rotated');
    if (stats.turnedImages) warnings.push('turned');

    const page = pageObj(p0.width, p0.height, { top: margins.top, right: margins.right, bottom: margins.bottom, left: margins.left, header: 24, footer: 24 });
    // header / footer
    const mkHF = (arr, kind) => {
      if (!arr) return null;
      return arr.map((it) => {
        const l = it.g.occ[0].l, pgi = it.g.occ[0].pi, pgx = pages[pgi];
        const cls = lineClass(l, { L: margins.left, R: pgx.width - margins.right });
        return { type: 'paragraph', align: cls === 'center' ? 'center' : cls === 'right' ? 'right' : 'left', runs: [{ text: it.tpl, size: half(l.size), font: l.runs[0].font, bold: l.bold, italic: l.italic }], spacing: { before: 0, after: 0 } };
      });
    };
    const hdr = mkHF(hf.header), ftr = mkHF(hf.footer);
    if (hdr) { page.header = hdr; page.margins.header = Math.max(12, round1(pages[hf.header[0].g.occ[0].pi].lines.length ? hf.header[0].g.occ[0].l.y - hf.header[0].g.occ[0].l.size : 24)); page.margins.top = Math.max(page.margins.top, round1(hdrBottom + 6)); }
    if (ftr) { page.footer = ftr; page.margins.footer = Math.max(12, round1(p0.height - ftrTop - 6)); page.margins.bottom = Math.max(page.margins.bottom, round1(p0.height - ftrTop + 6)); }
    const info = (doc.getInfo && doc.getInfo()) || {};
    const model = { page, body, properties: { title: info.Title || info.title || undefined, creator: 'BlueTEXT.in' }, warnings: [] };
    cancelled(opts);
    const bytes = await D.write(model);
    return { bytes, stats, preview: previewParts.join('\n\n').slice(0, 2600), warnings, model };
  }

  function blockChars(b) {
    if (b.type === 'paragraph') return (b.runs || []).reduce((s, r) => s + (r.image ? 0 : (r.text || '').length), 0);
    if (b.type === 'table') return b.rows.reduce((s, r) => s + r.cells.reduce((s2, c) => s2 + c.blocks.reduce((s3, p) => s3 + blockChars(p), 0), 0), 0);
    return 0;
  }

  const BTConvPdfDocx = {
    convert,
    _internal: { buildLines, layoutPage, flowRegion, buildRows, detectTables, detectColumns, detectHeaderFooter, parseMarker, encodePng, downscale, fontFamily, normText, joinLines, pageObj },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = BTConvPdfDocx;
  if (root) root.BTConvPdfDocx = BTConvPdfDocx;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
