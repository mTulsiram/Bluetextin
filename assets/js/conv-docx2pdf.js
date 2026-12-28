/*
 * conv-docx2pdf.js - BTConvDocxPdf: Word (DOCX model) to PDF conversion helpers for the Word to PDF tool page.
 * Everything runs in the browser; files never leave the device. Plain ES2020, no modules.
 * Exposes window.BTConvDocxPdf (and module.exports under Node). Needs BTLayout (pdf-layout.js) at call time.
 *
 *   await BTConvDocxPdf.convert(model, {pageSize: 'auto'|'A4'|'Letter', margins?: number | {top,right,bottom,left} (pt),
 *       headerFooter: true, footnotes?: 'page'|'end'}) -> {doc: PdfDoc, stats}
 *       model = BTDocx.read() result (the model is not modified). 'auto' keeps the page size of every section;
 *       A4 / Letter replace it (landscape stays landscape). margins replace all margins of all sections.
 *       headerFooter:false leaves out headers and footers. stats = BTLayout stats plus {paragraphs, tables, images,
 *       sections, words, pageSize}.
 *   BTConvDocxPdf.toHtml(model, {title?}) -> string   a self-contained HTML document (images as data: URIs, @page rules)
 *       for the browser's own print-to-PDF engine. Headers and footers are not part of it (the browser adds its own).
 *   BTConvDocxPdf.applyOptions(model, opts) -> model copy   (page size / margins / header-footer changes only)
 *   BTConvDocxPdf.describe(model) -> {paragraphs, tables, images, sections, words}
 *   BTConvDocxPdf.escapeHtml(s)
 */
(function (root) {
  'use strict';

  const SIZES = { a4: [595.28, 841.89], letter: [612, 792] };
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // ---------------------------------------------------------------- options
  function normMargins(m) {
    if (typeof m === 'number' && isFinite(m) && m >= 0) return { top: m, right: m, bottom: m, left: m };
    if (isObj(m)) {
      const o = {};
      for (const k of ['top', 'right', 'bottom', 'left']) if (typeof m[k] === 'number' && isFinite(m[k]) && m[k] >= 0) o[k] = m[k];
      return Object.keys(o).length ? o : null;
    }
    return null;
  }
  function adjustPage(pg, opts, size, margins) {
    if (!isObj(pg)) return pg;
    const p = Object.assign({}, pg);
    if (size) {
      const land = num(pg.width, 0) > num(pg.height, 1) || pg.orientation === 'landscape';
      p.width = land ? size[1] : size[0];
      p.height = land ? size[0] : size[1];
    }
    if (margins || p.margins) {
      const m = Object.assign({}, isObj(pg.margins) ? pg.margins : {});
      if (margins) { Object.assign(m, margins); m.gutter = 0; }
      // keep at least 72 pt (1 in) of text width and 72 pt of text height
      const w = num(p.width, 595.28), h = num(p.height, 841.89);
      const side = (a, b) => { const t = num(m[a], 72) + num(m[b], 72); if (t > w - 72) { const f = (w - 72) / t; m[a] = num(m[a], 72) * f; m[b] = num(m[b], 72) * f; } };
      const vert = (a, b) => { const t = num(m[a], 72) + num(m[b], 72); if (t > h - 72) { const f = (h - 72) / t; m[a] = num(m[a], 72) * f; m[b] = num(m[b], 72) * f; } };
      if (margins) { side('left', 'right'); vert('top', 'bottom'); }
      p.margins = m;
    }
    if (opts.headerFooter === false) for (const k of ['header', 'footer', 'headerFirst', 'footerFirst', 'headerEven', 'footerEven']) delete p[k];
    return p;
  }
  function applyOptions(model, opts) {
    opts = isObj(opts) ? opts : {};
    model = isObj(model) ? model : {};
    const key = String(opts.pageSize || 'auto').toLowerCase();
    const size = SIZES[key] || null;
    const margins = normMargins(opts.margins);
    if (!size && !margins && opts.headerFooter !== false) return model;
    const out = Object.assign({}, model);
    out.page = adjustPage(model.page, opts, size, margins);
    if (Array.isArray(model.sections)) out.sections = model.sections.map((p) => adjustPage(p, opts, size, margins));
    if (Array.isArray(model.body)) {
      out.body = model.body.map((b) => (isObj(b) && b.type === 'section' ? Object.assign({}, b, { page: adjustPage(b.page, opts, size, margins) }) : b));
    }
    return out;
  }

  // ---------------------------------------------------------------- stats
  function describe(model) {
    const d = { paragraphs: 0, tables: 0, images: 0, sections: 1, words: 0 };
    const walk = (blocks, depth) => {
      if (!Array.isArray(blocks) || depth > 8) return;
      for (const b of blocks) {
        if (!isObj(b)) continue;
        if (b.type === 'table') {
          d.tables++;
          for (const r of b.rows || []) for (const c of (r && r.cells) || []) if (c && !c.placeholder) walk(c.blocks, depth + 1);
        } else if (b.type === 'section') d.sections++;
        else if (Array.isArray(b.runs)) {
          d.paragraphs++;
          for (const r of b.runs) {
            if (!isObj(r)) continue;
            if (r.image) d.images++;
            if (typeof r.text === 'string' && r.text) { const m = r.text.match(/\S+/g); if (m) d.words += m.length; }
          }
        }
      }
    };
    walk(isObj(model) ? model.body : null, 0);
    return d;
  }

  async function convert(model, opts) {
    const L = root.BTLayout || (typeof require === 'function' ? require('./pdf-layout.js') : null);
    if (!L) throw new Error('BTLayout is not loaded');
    opts = isObj(opts) ? opts : {};
    const m = applyOptions(model, opts);
    const lo = {};
    if (opts.footnotes) lo.footnotes = opts.footnotes;
    const res = await L.docxToPdf(m, lo);
    const info = describe(model);
    const key = String(opts.pageSize || 'auto').toLowerCase();
    res.stats = Object.assign(res.stats || {}, info, { pageSize: SIZES[key] ? (key === 'a4' ? 'A4' : 'Letter') : 'auto' });
    return res;
  }

  // ---------------------------------------------------------------- HTML print view
  function b64(bytes) {
    if (typeof Buffer !== 'undefined' && Buffer.from) return Buffer.from(bytes.buffer ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : bytes).toString('base64');
    let s = '';
    const CH = 0x8000;
    for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    return btoa(s);
  }
  const rgb = (c) => {
    if (!Array.isArray(c) || c.length < 3) return null;
    const v = c.map((x) => Math.max(0, Math.min(255, Math.round((x <= 1 ? x * 255 : x)))));
    return 'rgb(' + v.join(',') + ')';
  };
  const pt = (n) => (Math.round(n * 100) / 100) + 'pt';
  const IMG_MIME = { 'image/png': 1, 'image/jpeg': 1, 'image/jpg': 1, 'image/gif': 1, 'image/bmp': 1, 'image/webp': 1 };

  function fontStack(name) {
    const n = String(name || '').replace(/[^\w \-]/g, '').trim();
    const low = n.toLowerCase();
    let fb = 'sans-serif';
    if (/times|cambria|georgia|garamond|palatino|book|serif(?!.*sans)|minion|century|didot|baskerville/.test(low)) fb = 'serif';
    else if (/courier|consolas|mono|lucida console|menlo/.test(low)) fb = 'monospace';
    return (n ? '"' + n + '", ' : '') + fb;
  }
  function borderCss(b) {
    if (!isObj(b) || b.style === 'none') return 'none';
    const w = Math.max(0.5, Math.min(6, num(b.width, 0.5)));
    const st = b.style === 'dashed' || b.style === 'dash' ? 'dashed' : b.style === 'dotted' || b.style === 'dot' ? 'dotted' : b.style === 'double' ? 'double' : 'solid';
    return pt(st === 'double' ? Math.max(3, w * 3) : w) + ' ' + st + ' ' + (rgb(b.color) || '#000');
  }
  function safeUrl(u) {
    const s = String(u || '').trim();
    return /^(https?:|mailto:)/i.test(s) ? s : null;
  }

  function runHtml(r) {
    if (!isObj(r)) return '';
    if (r.image && r.image.bytes) {
      const mime = String(r.image.mime || '').toLowerCase();
      if (!IMG_MIME[mime]) return '';
      const w = num(r.image.width, 0), h = num(r.image.height, 0);
      const st = (w > 0 ? 'width:' + pt(w) + ';' : '') + (h > 0 ? 'height:' + pt(h) + ';' : '') + 'max-width:100%;';
      return '<img alt="' + escapeHtml(r.image.alt || '') + '" style="' + st + '" src="data:' + mime + ';base64,' + b64(r.image.bytes) + '">';
    }
    if (r.break === 'line' || r.break === 'column') return '<br>';
    if (r.break === 'page') return '<span class="pb"></span>';
    let inner;
    if (r.tab) inner = '<span class="tab"></span>';
    else {
      const txt = String(r.text == null ? '' : r.text);
      if (!txt) return '';
      inner = escapeHtml(txt).replace(/\t/g, '<span class="tab"></span>').replace(/\n/g, '<br>');
    }
    const st = [];
    if (r.font) st.push('font-family:' + fontStack(r.font));
    if (r.size > 0) st.push('font-size:' + pt(r.size));
    const col = rgb(r.color); if (col) st.push('color:' + col);
    if (r.bold) st.push('font-weight:bold');
    if (r.italic) st.push('font-style:italic');
    const dec = [];
    if (r.underline) dec.push('underline');
    if (r.strike || r.doubleStrike) dec.push('line-through');
    if (dec.length) st.push('text-decoration:' + dec.join(' ') + (r.underlineStyle === 'double' ? ' double' : ''));
    const hl = rgb(r.highlight); if (hl) st.push('background:' + hl);
    if (r.caps) st.push('text-transform:uppercase');
    if (r.smallCaps) st.push('font-variant:small-caps');
    if (r.vertAlign === 'superscript') st.push('vertical-align:super;font-size:' + (r.size > 0 ? pt(r.size * 0.65) : '65%'));
    else if (r.vertAlign === 'subscript') st.push('vertical-align:sub;font-size:' + (r.size > 0 ? pt(r.size * 0.65) : '65%'));
    let html = st.length ? '<span style="' + st.join(';') + '">' + inner + '</span>' : inner;
    const url = safeUrl(r.link);
    if (url) html = '<a href="' + escapeHtml(url) + '" rel="noopener noreferrer">' + html + '</a>';
    return html;
  }

  function paraHtml(b, ctx) {
    const st = [];
    if (b.align === 'center' || b.align === 'right' || b.align === 'justify') st.push('text-align:' + b.align);
    const ind = isObj(b.indent) ? b.indent : {};
    let left = num(ind.left, 0), right = num(ind.right, 0), first = num(ind.firstLine, 0), hang = num(ind.hanging, 0);
    if (b.list && !hang && !first) hang = 18;
    if (b.list && left < hang) left = hang;
    if (left) st.push('margin-left:' + pt(left));
    if (right) st.push('margin-right:' + pt(right));
    if (hang) st.push('text-indent:-' + pt(hang)); else if (first) st.push('text-indent:' + pt(first));
    const sp = isObj(b.spacing) ? b.spacing : {};
    st.push('margin-top:' + pt(Math.max(0, num(sp.before, 0))), 'margin-bottom:' + pt(Math.max(0, num(sp.after, 0))));
    if (typeof sp.line === 'number' && sp.line > 0) {
      if (sp.lineRule === 'exact' || sp.lineRule === 'atLeast') st.push('line-height:' + pt(sp.line));
      else { const f = sp.line > 10 ? sp.line / 100 : sp.line; st.push('line-height:' + Math.round(f * 1.17 * 100) / 100); }
    }
    const bg = rgb(b.shading); if (bg) st.push('background:' + bg);
    if (isObj(b.borders)) for (const s of ['top', 'right', 'bottom', 'left']) if (b.borders[s]) st.push('border-' + s + ':' + borderCss(b.borders[s]) + ';padding-' + s + ':' + pt(Math.max(1, num(b.borders[s].space, 1))));
    if (b.pageBreakBefore) st.push('break-before:page');
    if (b.keepNext) st.push('break-after:avoid');
    if (b.keepLines) st.push('break-inside:avoid');
    let inner = '';
    if (b.list && b.list.marker) {
      inner += '<span class="mk" style="min-width:' + pt(hang || 18) + '">' + escapeHtml(b.list.marker) + (b.list.suffix === 'space' ? ' ' : '') + '</span>';
    }
    const runs = Array.isArray(b.runs) ? b.runs : (typeof b.text === 'string' ? [{ text: b.text }] : []);
    for (const r of runs) inner += runHtml(r);
    if (!inner) { inner = '<br>'; if (b.markSize > 0) st.push('font-size:' + pt(b.markSize)); }
    const lvl = Math.round(num(b.headingLevel, 0));
    const tag = lvl >= 1 && lvl <= 6 ? 'h' + lvl : 'p';
    return '<' + tag + (tag === 'p' ? '' : ' class="hd"') + ' style="' + st.join(';') + '">' + inner + '</' + tag + '>';
  }

  function tableHtml(t, ctx, depth) {
    const grid = Array.isArray(t.grid) && t.grid.length ? t.grid : null;
    const rows = Array.isArray(t.rows) ? t.rows : [];
    const tb = isObj(t.borders) ? t.borders : {};
    // rowSpan from vMerge
    const spans = rows.map((r) => (r.cells || []).map(() => 1));
    const colAt = (r) => { let c = 0; return (r.cells || []).map((cell) => { const s = c; c += Math.max(1, num(cell && cell.gridSpan, 1)); return s; }); };
    const starts = rows.map(colAt);
    for (let i = 0; i < rows.length; i++) {
      (rows[i].cells || []).forEach((cell, k) => {
        if (!cell || cell.vMerge !== 'restart') return;
        const col = starts[i][k];
        for (let j = i + 1; j < rows.length; j++) {
          const idx = starts[j].indexOf(col);
          const c2 = idx >= 0 ? rows[j].cells[idx] : null;
          if (c2 && c2.vMerge === 'continue') { spans[j][idx] = 0; spans[i][k]++; } else break;
        }
      });
    }
    const total = grid ? grid.reduce((a, b) => a + b, 0) : 0;
    let h = '<table class="tb" style="' + (total ? 'width:' + pt(Math.min(total, ctx.textWidth || total)) + ';' : '') +
      (t.align === 'center' ? 'margin-left:auto;margin-right:auto;' : t.align === 'right' ? 'margin-left:auto;' : num(t.indent, 0) ? 'margin-left:' + pt(t.indent) + ';' : '') + '">';
    if (grid) h += '<colgroup>' + grid.map((w) => '<col style="width:' + pt(w) + '">').join('') + '</colgroup>';
    const cm = isObj(t.cellMargins) ? t.cellMargins : {};
    const pad = pt(num(cm.top, 0)) + ' ' + pt(num(cm.right, 5.4)) + ' ' + pt(num(cm.bottom, 0)) + ' ' + pt(num(cm.left, 5.4));
    rows.forEach((r, i) => {
      const rs = [];
      if (num(r.height, 0) > 0) rs.push('height:' + pt(r.height));
      if (r.cantSplit) rs.push('break-inside:avoid');
      h += '<tr' + (rs.length ? ' style="' + rs.join(';') + '"' : '') + '>';
      (r.cells || []).forEach((cell, k) => {
        if (!isObj(cell) || spans[i][k] === 0) return;
        const cs = Math.max(1, num(cell.gridSpan, 1));
        const st = ['padding:' + pad];
        const bd = isObj(cell.borders) ? cell.borders : {};
        for (const s of ['top', 'right', 'bottom', 'left']) st.push('border-' + s + ':' + borderCss(cell.placeholder ? null : bd[s]));
        const bg = rgb(cell.shading); if (bg) st.push('background:' + bg);
        if (cell.vAlign === 'middle' || cell.vAlign === 'bottom') st.push('vertical-align:' + cell.vAlign);
        h += '<td' + (cs > 1 ? ' colspan="' + cs + '"' : '') + (spans[i][k] > 1 ? ' rowspan="' + spans[i][k] + '"' : '') + ' style="' + st.join(';') + '">';
        h += cell.placeholder ? '' : blocksHtml(cell.blocks, ctx, depth + 1);
        h += '</td>';
      });
      h += '</tr>';
    });
    return h + '</table>';
  }

  function blocksHtml(blocks, ctx, depth) {
    let h = '';
    if (!Array.isArray(blocks) || depth > 6) return h;
    for (const b of blocks) {
      if (typeof b === 'string') { h += '<p>' + escapeHtml(b) + '</p>'; continue; }
      if (!isObj(b)) continue;
      if (b.type === 'table') h += tableHtml(b, ctx, depth);
      else if (b.type === 'pageBreak') h += '<div class="pb"></div>';
      else if (b.type === 'section') h += ctx.onSection ? ctx.onSection(b) : '';
      else if (b.type === 'paragraph' || Array.isArray(b.runs)) h += paraHtml(b, ctx);
    }
    return h;
  }

  function pageCss(pg, name) {
    pg = isObj(pg) ? pg : {};
    const m = isObj(pg.margins) ? pg.margins : {};
    const w = num(pg.width, 595.28), hh = num(pg.height, 841.89);
    return '@page ' + (name ? name + ' ' : '') + '{size:' + pt(w) + ' ' + pt(hh) + ';margin:' + pt(num(m.top, 72)) + ' ' + pt(num(m.right, 72)) + ' ' + pt(num(m.bottom, 72)) + ' ' + pt(num(m.left, 72) + num(m.gutter, 0)) + '}';
  }

  function toHtml(model, opts) {
    model = isObj(model) ? model : {};
    opts = isObj(opts) ? opts : {};
    const props = isObj(model.properties) ? model.properties : {};
    const title = String(opts.title || props.title || 'Document');
    const first = isObj(model.page) ? model.page : {};
    const body = Array.isArray(model.body) ? model.body : [];
    const multi = body.some((b) => isObj(b) && b.type === 'section');
    const css = [pageCss(first, multi ? 'sec0' : '')];
    let n = 0;
    const m0 = isObj(first.margins) ? first.margins : {};
    const ctx = { textWidth: num(first.width, 595.28) - num(m0.left, 72) - num(m0.right, 72) - num(m0.gutter, 0) };
    let html = '';
    if (multi) {
      ctx.onSection = (b) => {
        n++;
        css.push(pageCss(b.page, 'sec' + n));
        return '</div><div style="page:sec' + n + '">';
      };
      html = '<div style="page:sec0">' + blocksHtml(body, ctx, 0) + '</div>';
    } else html = blocksHtml(body, ctx, 0);
    const notes = Array.isArray(model.footnotes) ? model.footnotes : [];
    if (notes.length) html += '<hr class="fn">' + blocksHtml(notes, ctx, 0);
    return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + escapeHtml(title) + '</title><style>' + css.join('\n') +
      '\nhtml,body{margin:0;padding:0}body{font-family:Calibri,Carlito,"Segoe UI",Arial,sans-serif;font-size:11pt;line-height:1.2;color:#000;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact;overflow-wrap:break-word}' +
      '\np,.hd{margin:0;white-space:pre-wrap}.hd{font:inherit;font-weight:normal}img{vertical-align:baseline}a{color:#0563c1}' +
      '\n.tab{display:inline-block;width:36pt}.mk{display:inline-block;text-indent:0;white-space:pre}.pb{display:block;break-after:page;height:0}' +
      '\n.tb{border-collapse:collapse;table-layout:fixed;margin:0}.tb td{vertical-align:top;overflow-wrap:anywhere}.tb p{white-space:pre-wrap}' +
      '\nhr.fn{width:30%;margin:18pt 0 6pt 0;border:0;border-top:.5pt solid #000}' +
      '</style></head><body>' + html + '</body></html>';
  }

  const api = { convert, toHtml, applyOptions, describe, escapeHtml };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.BTConvDocxPdf = api;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
