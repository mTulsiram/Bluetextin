/*
 * conv-xlsx2pdf.js - BTConvXlsxPdf: Excel / CSV workbook -> PDF for the "Excel to PDF" tool page.
 * Plain ES2020, no modules, no dependencies of its own. Runs in the browser (files never leave it) and under Node.
 * Built on BTLayout.xlsxToPdf (pdf-layout.js); the workbook comes from BTXlsx.read (office-xlsx.js). Both are resolved
 * lazily at call time. Exposes window.BTConvXlsxPdf (and module.exports under Node).
 *
 * API
 *   BTConvXlsxPdf.sheetInfo(workbook) -> [{index, name, hidden, chart, rows, cols, printArea: bool, empty: bool, pictures: bool}]
 *   await BTConvXlsxPdf.convert(workbook, {
 *       sheets: number[]            workbook sheet indexes to print, in output order (default: all visible worksheets),
 *       orientation: 'auto'|'portrait'|'landscape'|'sheet'   (default 'auto': landscape when the sheet is wider than a portrait page;
 *                                     'sheet' = use what the file says),
 *       pageSize: 'A4'|'Letter'     (default 'A4'; replaces the paper size stored in the file),
 *       fit: 'width'|'none'         (default 'width': shrink to the page width, never below 50%, then split the columns over
 *                                     several pages; 'none': 100%, columns split over pages),
 *       gridlines: bool             (draw light cell borders; default false),
 *       repeatHeader: bool          (repeat the first row of the printed range at the top of every page; default true. The
 *                                     file's own print-title rows are always used when present and this is true),
 *       onProgress(done, total), shouldCancel() -> bool, yieldFn() -> Promise (called between sheets so a page stays responsive)
 *   }) -> {doc: PdfDoc (call doc.save()), stats: {pages, sheets, unsupportedChars, unsupportedSamples, warnings}}
 *       Rejects with err.code 'NO_SHEETS' (nothing selected), 'NO_CONTENT' (every selected sheet is empty), 'CANCELLED'.
 *   BTConvXlsxPdf.toHtml(workbook, {sheets, orientation, pageSize, fit, gridlines, repeatHeader, title}) -> string
 *       A complete, self-contained HTML document (no scripts, no external references) for the browser's own
 *       "print / save as PDF" dialog, which uses the real fonts of the device. Same selection, print area, hidden rows and
 *       columns, merges, widths, fills, borders and fonts as above; header rows repeat on every printed page.
 *   BTConvXlsxPdf.PAGE_SIZES -> {A4: [w, h], Letter: [w, h]} (pt, portrait)
 *   BTConvXlsxPdf.sheetBounds(sheet, usePrintArea = true) -> {r0, c0, r1, c1, rows: number[], cols: number[]} visible rows / columns
 */
(function (root) {
  'use strict';

  const L = () => (root && root.BTLayout) || require('./pdf-layout.js');
  const PAGE_SIZES = { A4: [595.28, 841.89], Letter: [612, 792] };
  const MIN_FIT_SCALE = 0.5;

  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function num(v, d) { const n = typeof v === 'number' ? v : parseFloat(v); return isFinite(n) ? n : d; }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function err(msg, code) { const e = new Error(msg); e.code = code; return e; }
  function sheetsOf(wb) { return isObj(wb) && Array.isArray(wb.sheets) ? wb.sheets : []; }
  function pageSizeOf(o) {
    const k = String(o && o.pageSize || 'A4').toLowerCase();
    return k === 'letter' ? 'Letter' : 'A4';
  }

  // ---------- geometry shared by the PDF and the HTML paths ----------
  function colPt(sh, c) {
    const pt = Array.isArray(sh.colWidthsPt) ? num(sh.colWidthsPt[c], NaN) : NaN;
    if (isFinite(pt)) return Math.max(0, pt);
    const u = Array.isArray(sh.colWidths) && sh.colWidths[c] != null ? num(sh.colWidths[c], 8.43) : num(sh.defaultColWidth, 8.43);
    return u > 0 ? Math.max(1, Math.floor(((256 * u + 18) / 256) * 7)) * 0.75 : 0;
  }
  function rowPt(sh, r) {
    const h = Array.isArray(sh.rowHeights) ? sh.rowHeights[r] : null;
    return h != null ? num(h, 15) : clamp(num(sh.defaultRowHeight, 15), 1, 409);
  }
  function usedCols(sh) {
    let n = 0;
    for (const r of Array.isArray(sh.rows) ? sh.rows : []) if (Array.isArray(r) && r.length > n) n = r.length;
    return n;
  }
  function sheetBounds(sh, usePrintArea) {
    const rows = Array.isArray(sh.rows) ? sh.rows : [];
    const nC = usedCols(sh);
    if (!rows.length || !nC) return { r0: 0, c0: 0, r1: -1, c1: -1, rows: [], cols: [] };
    let r0 = 0, c0 = 0, r1 = rows.length - 1, c1 = nC - 1;
    const pa = usePrintArea !== false && isObj(sh.printArea) ? sh.printArea : null;
    if (pa && num(pa.r0, 0) <= r1 && num(pa.c0, 0) <= c1) {
      r0 = clamp(Math.floor(num(pa.r0, 0)), 0, r1); r1 = clamp(Math.floor(num(pa.r1, r1)), r0, r1);
      c0 = clamp(Math.floor(num(pa.c0, 0)), 0, c1); c1 = clamp(Math.floor(num(pa.c1, c1)), c0, c1);
    }
    const rs = [], cs = [];
    for (let r = r0; r <= r1; r++) if (!(Array.isArray(sh.rowHeights) && sh.rowHeights[r] === 0)) rs.push(r);
    for (let c = c0; c <= c1; c++) if (colPt(sh, c) > 0.1) cs.push(c);
    return { r0, c0, r1, c1, rows: rs, cols: cs };
  }
  function cellBlank(cell) {
    if (!isObj(cell)) return true;
    const s = isObj(cell.style) ? cell.style : {};
    const b = isObj(s.border) ? s.border : {};
    return (cell.text == null || cell.text === '') && !s.fill && !(b.top || b.right || b.bottom || b.left);
  }

  function sheetInfo(wb) {
    return sheetsOf(wb).map((sh, index) => {
      const rows = Array.isArray(sh.rows) ? sh.rows.length : 0, cols = usedCols(sh);
      const chart = sh.kind === 'chartsheet';
      return { index, name: String(sh.name == null ? 'Sheet' + (index + 1) : sh.name), hidden: !!sh.hidden, chart, rows, cols,
        printArea: isObj(sh.printArea), empty: chart || !rows || !cols, pictures: !!sh.hasDrawings };
    });
  }

  function selection(wb, o) {
    const all = sheetsOf(wb);
    let idx;
    if (Array.isArray(o.sheets)) idx = o.sheets.filter((i) => Number.isInteger(i) && i >= 0 && i < all.length);
    else idx = all.map((s, i) => i).filter((i) => !all[i].hidden && all[i].kind !== 'chartsheet');
    return idx.filter((i, k) => idx.indexOf(i) === k);
  }

  // The first row of the printed range that holds something becomes the repeated header row.
  function headerRows(sh, o) {
    if (o.repeatHeader === false) return null;
    if (isObj(sh.printTitles) && Array.isArray(sh.printTitles.rows)) return sh.printTitles.rows;
    const b = sheetBounds(sh, true);
    for (const r of b.rows) {
      const row = sh.rows[r];
      if (Array.isArray(row) && row.some((c) => !cellBlank(c))) return [r, r];
    }
    return null;
  }

  // CSV columns are capped in width, so long text would be cut off: let such cells wrap onto several lines.
  function wrapCsvRows(sh) {
    const rows = Array.isArray(sh.rows) ? sh.rows : [];
    const cache = new Map();
    return rows.map((row) => Array.isArray(row) ? row.map((cell, c) => {
      if (!isObj(cell) || typeof cell.text !== 'string' || cell.text.length < 12) return cell;
      const w = colPt(sh, c);
      if (cell.text.length * 4.5 <= w) return cell;
      const st = isObj(cell.style) ? cell.style : {};
      if (st.wrap) return cell;
      let ns = cache.get(st);
      if (!ns) { ns = Object.assign({}, st, { wrap: true }); cache.set(st, ns); }
      return Object.assign({}, cell, { style: ns });
    }) : row);
  }

  // ---------- PDF ----------
  async function convert(workbook, o) {
    o = isObj(o) ? o : {};
    const all = sheetsOf(workbook);
    const idx = selection(workbook, o);
    if (!idx.length) throw err('No sheet is selected.', 'NO_SHEETS');
    const size = pageSizeOf(o);
    const fit = String(o.fit || 'width').toLowerCase() === 'none' ? 'none' : 'width';
    const stats = { pages: 0, sheets: 0, unsupportedChars: 0, unsupportedSamples: [], warnings: [] };
    const addWarn = (w) => { if (w && stats.warnings.indexOf(w) < 0 && stats.warnings.length < 200) stats.warnings.push(w); };
    const prepared = all.map((sh) => {
      const c = Object.assign({}, sh, { paper: null });
      if (workbook && workbook.format === 'csv') c.rows = wrapCsvRows(sh);
      const rows = headerRows(sh, o);
      if (rows) c.printTitles = { rows: rows.slice(), cols: isObj(sh.printTitles) ? sh.printTitles.cols : null };
      else if (o.repeatHeader === false) c.printTitles = null;
      return c;
    });
    const eng = {
      paper: size, fit, minScale: fit === 'width' ? MIN_FIT_SCALE : 1,
      orientation: String(o.orientation || 'auto').toLowerCase(),
      gridlines: !!o.gridlines, printArea: true, printTitles: o.repeatHeader !== false,
    };
    if (['auto', 'portrait', 'landscape', 'sheet'].indexOf(eng.orientation) < 0) eng.orientation = 'auto';
    const BTL = L();
    let doc = null;
    const total = idx.length;
    for (let k = 0; k < total; k++) {
      if (typeof o.shouldCancel === 'function' && o.shouldCancel()) throw err('Cancelled.', 'CANCELLED');
      if (typeof o.onProgress === 'function') o.onProgress(k, total);
      if (typeof o.yieldFn === 'function') await o.yieldFn();
      if (typeof o.shouldCancel === 'function' && o.shouldCancel()) throw err('Cancelled.', 'CANCELLED');
      const i = idx[k], sh = prepared[i];
      if (sh.kind === 'chartsheet') { addWarn('Sheet "' + sh.name + '" is a chart sheet; charts are not included.'); continue; }
      const b = sheetBounds(sh, true);
      if (!b.rows.length || !b.cols.length) { addWarn('Sheet "' + sh.name + '" is empty and was skipped.'); continue; }
      const one = Object.assign({}, eng, { sheets: [i], doc: doc || undefined });
      const res = await BTL.xlsxToPdf({ sheets: prepared, warnings: k === 0 && Array.isArray(workbook.warnings) ? workbook.warnings : [] }, one);
      doc = res.doc;
      const st = res.stats || {};
      stats.unsupportedChars += st.unsupportedChars || 0;
      for (const s of st.unsupportedSamples || []) if (stats.unsupportedSamples.indexOf(s) < 0 && stats.unsupportedSamples.length < 12) stats.unsupportedSamples.push(s);
      for (const w of st.warnings || []) addWarn(w);
      if ((st.pages || 0) > 0) stats.sheets++;
    }
    if (typeof o.onProgress === 'function') o.onProgress(total, total);
    stats.pages = doc && doc.pages ? doc.pages.length : 0;
    if (!doc || !stats.pages) throw err('The selected sheets have nothing to print.', 'NO_CONTENT');
    return { doc, stats };
  }

  // ---------- HTML for the browser's print dialog ----------
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])); }
  function rgb(c) {
    if (!Array.isArray(c) || c.length < 3) return null;
    const h = (v) => ('0' + clamp(Math.round(num(v, 0) * 255), 0, 255).toString(16)).slice(-2);
    return '#' + h(c[0]) + h(c[1]) + h(c[2]);
  }
  function fontFamily(f) {
    const n = String(f || 'Calibri').replace(/["'\\<>;{}]/g, '');
    const l = n.toLowerCase();
    const generic = /courier|consolas|mono|menlo/.test(l) ? 'monospace' : /times|georgia|cambria|garamond|serif|book/.test(l) && !/sans/.test(l) ? 'serif' : 'sans-serif';
    return '"' + n + '",' + generic;
  }
  function borderCss(side, b) {
    if (!isObj(b) || b.style === 'none') return '';
    const w = clamp(num(b.width, 0.75), 0.25, 3), st = /dash/.test(b.style) ? 'dashed' : /dot|hair/.test(b.style) ? 'dotted' : /double/.test(b.style) ? 'double' : 'solid';
    return 'border-' + side + ':' + (st === 'double' ? Math.max(3, w) : w) + 'pt ' + st + ' ' + (rgb(b.color) || '#000') + ';';
  }
  function cellCss(cell, grid) {
    const s = isObj(cell && cell.style) ? cell.style : {};
    const css = [];
    css.push('font-family:' + fontFamily(s.font) + ';font-size:' + clamp(num(s.size, 11), 1, 409) + 'pt;');
    if (s.bold) css.push('font-weight:700;');
    if (s.italic) css.push('font-style:italic;');
    const deco = [];
    if (s.underline) deco.push('underline');
    if (s.strike) deco.push('line-through');
    if (deco.length) css.push('text-decoration:' + deco.join(' ') + ';');
    const col = rgb(cell && cell.color) || rgb(s.color);
    if (col) css.push('color:' + col + ';');
    const fill = rgb(s.fill);
    if (fill) css.push('background:' + fill + ';');
    const al = s.align === 'justify' ? 'justify' : s.align === 'center' || s.align === 'right' ? s.align : 'left';
    css.push('text-align:' + al + ';');
    css.push('vertical-align:' + (s.vAlign === 'top' ? 'top' : s.vAlign === 'middle' ? 'middle' : 'bottom') + ';');
    if (s.wrap) css.push('white-space:pre-wrap;overflow-wrap:anywhere;'); else css.push('white-space:pre;overflow:hidden;');
    if (num(s.indent, 0) > 0) css.push('padding-' + (al === 'right' ? 'right' : 'left') + ':' + (2 + s.indent * 9) + 'pt;');
    const b = isObj(s.border) ? s.border : {};
    let any = false;
    for (const side of ['top', 'right', 'bottom', 'left']) { const t = borderCss(side, b[side]); if (t) { css.push(t); any = true; } }
    if (!any && grid) css.push('border:.25pt solid #b3b3b3;');
    return css.join('');
  }

  function toHtml(workbook, o) {
    o = isObj(o) ? o : {};
    const idx = selection(workbook, o);
    const size = pageSizeOf(o), paper = PAGE_SIZES[size];
    const fitW = String(o.fit || 'width').toLowerCase() !== 'none';
    const ori = String(o.orientation || 'auto').toLowerCase();
    const sections = [];
    const sheetCss = [];
    let n = 0;
    for (const i of idx) {
      const sh = sheetsOf(workbook)[i];
      if (!sh || sh.kind === 'chartsheet') continue;
      const b = sheetBounds(sh, true);
      if (!b.rows.length || !b.cols.length) continue;
      const rowsV = b.rows, colsV = b.cols;
      const vr = new Map(rowsV.map((r, k) => [r, k])), vc = new Map(colsV.map((c, k) => [c, k]));
      let totalW = 0;
      for (const c of colsV) totalW += colPt(sh, c);
      const mg = isObj(sh.margins) ? sh.margins : {};
      const mTop = clamp(num(mg.top, 54), 0, 200), mBot = clamp(num(mg.bottom, 54), 0, 200), mL = clamp(num(mg.left, 50.4), 0, 200), mR = clamp(num(mg.right, 50.4), 0, 200);
      let land = ori === 'landscape' || (ori === 'sheet' && sh.orientation === 'landscape');
      if (ori === 'auto' && (sh.orientation === 'landscape' || totalW > (paper[0] - mL - mR) * 1.05)) land = true;
      const pw = land ? paper[1] : paper[0], ph = land ? paper[0] : paper[1];
      const availW = Math.max(72, pw - mL - mR);
      const zoom = fitW ? clamp(availW / totalW, MIN_FIT_SCALE, 1) : 1;
      // merges
      const skip = new Set(), span = new Map();
      for (const m of Array.isArray(sh.merges) ? sh.merges : []) {
        if (!isObj(m)) continue;
        const rs = [], cs = [];
        for (let r = m.r0; r <= m.r1; r++) if (vr.has(r)) rs.push(vr.get(r));
        for (let c = m.c0; c <= m.c1; c++) if (vc.has(c)) cs.push(vc.get(c));
        if (!rs.length || !cs.length) continue;
        span.set(rs[0] + ',' + cs[0], { rs: rs.length, cs: cs.length, src: Array.isArray(sh.rows[m.r0]) ? sh.rows[m.r0][m.c0] : null });
        for (const r of rs) for (const c of cs) if (r !== rs[0] || c !== cs[0]) skip.add(r + ',' + c);
      }
      // header rows repeat on every printed page: the first rows of the body become <thead> when they open the table
      const hdr = headerRows(sh, o);
      let headCount = 0;
      if (hdr) {
        const first = rowsV.findIndex((r) => r >= hdr[0]);
        if (first === 0) while (headCount < rowsV.length && rowsV[headCount] <= hdr[1]) headCount++;
      }
      const grid = o.gridlines === true;
      let html = '<section class="sheet s' + n + '"><table style="width:' + totalW.toFixed(2) + 'pt;zoom:' + zoom.toFixed(4) + '"><colgroup>';
      for (const c of colsV) html += '<col style="width:' + colPt(sh, c).toFixed(2) + 'pt">';
      html += '</colgroup>';
      let body = '';
      const rowHtml = (k) => {
        const r = rowsV[k], row = Array.isArray(sh.rows[r]) ? sh.rows[r] : [];
        let t = '<tr style="height:' + rowPt(sh, r).toFixed(2) + 'pt">';
        for (let q = 0; q < colsV.length; q++) {
          if (skip.has(k + ',' + q)) continue;
          const sp = span.get(k + ',' + q);
          const cell = sp && isObj(sp.src) ? sp.src : row[colsV[q]];
          const txt = isObj(cell) && cell.text != null ? String(cell.text) : '';
          const css = cellCss(cell, grid);
          const a = (sp && sp.rs > 1 ? ' rowspan="' + sp.rs + '"' : '') + (sp && sp.cs > 1 ? ' colspan="' + sp.cs + '"' : '');
          const link = isObj(cell) && typeof cell.link === 'string' && /^(https?:|mailto:)/i.test(cell.link) ? cell.link : '';
          t += '<td' + a + ' style="' + css + '">' + (link ? '<a href="' + esc(link) + '">' + esc(txt) + '</a>' : esc(txt)) + '</td>';
        }
        return t + '</tr>';
      };
      if (headCount) { html += '<thead>'; for (let k = 0; k < headCount; k++) html += rowHtml(k); html += '</thead>'; }
      for (let k = headCount; k < rowsV.length; k++) body += rowHtml(k);
      html += '<tbody>' + body + '</tbody></table></section>';
      sections.push(html);
      if (!n) sheetCss.push('@page{size:' + pw.toFixed(2) + 'pt ' + ph.toFixed(2) + 'pt;margin:' + mTop.toFixed(1) + 'pt ' + mR.toFixed(1) + 'pt ' + mBot.toFixed(1) + 'pt ' + mL.toFixed(1) + 'pt;}');
      sheetCss.push('.s' + n + '{page:p' + n + ';}@page p' + n + '{size:' + pw.toFixed(2) + 'pt ' + ph.toFixed(2) + 'pt;margin:' + mTop.toFixed(1) + 'pt ' + mR.toFixed(1) + 'pt ' + mBot.toFixed(1) + 'pt ' + mL.toFixed(1) + 'pt;}');
      n++;
    }
    if (!sections.length) throw err('The selected sheets have nothing to print.', 'NO_CONTENT');
    const title = esc(o.title || 'Spreadsheet');
    return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + title + '</title><style>' +
      'html,body{margin:0;padding:0;background:#fff;color:#000;}' +
      'table{border-collapse:collapse;table-layout:fixed;}td{padding:1pt 2.25pt;line-height:1.2;box-sizing:border-box;}' +
      'td a{color:inherit;}' +
      'section.sheet{break-after:page;}section.sheet:last-child{break-after:auto;}thead{display:table-header-group;}tr{break-inside:avoid;}' +
      '*{-webkit-print-color-adjust:exact;print-color-adjust:exact;}' + sheetCss.join('') + '</style></head><body>' + sections.join('') + '</body></html>';
  }

  const api = { convert, toHtml, sheetInfo, sheetBounds, PAGE_SIZES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.BTConvXlsxPdf = api;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
