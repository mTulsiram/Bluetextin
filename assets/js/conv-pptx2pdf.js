/*
 * conv-pptx2pdf.js - BTConvPptxPdf: PowerPoint presentation -> PDF (one page per slide, at slide size) and a
 * printable HTML slide view. Plain ES2020, no modules. Files never leave the browser.
 * Exposes window.BTConvPptxPdf (and module.exports under Node). Uses BTLayout (pdf-layout.js), resolved lazily.
 *
 * API
 *   await BTConvPptxPdf.convert(pres, {includeHidden=false, doc?, onSlide?: async (i, n) => false to cancel})
 *       pres = a BTPptx.read() model (or the file bytes when BTPptx is loaded) -> {doc: PdfDoc, stats}
 *       stats = {pages, slides (total in the file), hiddenSkipped, unsupportedChars, unsupportedSamples, warnings: string[],
 *                placeholders: [{slide (1-based), kind: 'chart'|'object', title}], cancelled?}
 *       Charts BTLayout cannot redraw (no data, or scatter/radar/bubble/stock/surface) and embedded objects with no
 *       preview (OLE, media) are replaced by a light dashed box carrying their title and listed in stats.placeholders.
 *       SmartArt is drawn from its saved drawing (or its text); simple bar/line/area/pie charts are redrawn from cached data.
 *   BTConvPptxPdf.toHtml(pres, {includeHidden=false, title?}) -> string   a complete HTML document with one absolutely
 *       positioned slide per printed page (@page = slide size), for the browser's Print > Save as PDF.
 *   BTConvPptxPdf.prepare(pres, {includeHidden}) -> {pres, placeholders, hiddenSkipped, total}
 *   BTConvPptxPdf.outputName(inputName) -> 'name.pdf'
 */
(function (root) {
  'use strict';

  const LAY = () => (root && root.BTLayout) || require('./pdf-layout.js');
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);

  const DRAWN_CHARTS = /^(bar|bar3D|line|line3D|area|area3D|pie|pie3D|doughnut)$/;

  // ---------- placeholders ----------
  function placeholderShape(src, kind, title) {
    const label = (kind === 'chart' ? 'Chart' : 'Embedded object') + (title ? ': ' + title : '');
    const run = { text: label, size: 14, bold: false, italic: false, underline: false, strike: false, color: [0.38, 0.4, 0.45], alpha: 1, font: 'Calibri', baseline: 0, caps: null, highlight: null, link: null };
    const para = { runs: [run], align: 'center', level: 0, indent: 0, marginLeft: 0, bullet: null, spaceBefore: 0, spaceAfter: 0, lineSpacing: 1, lineSpacingExact: null, endSize: 14, rtl: false };
    return {
      type: 'shape', id: src.id, name: src.name, alt: src.alt, source: src.source, x: src.x, y: src.y, w: src.w, h: src.h,
      rot: src.rot || 0, flipH: false, flipV: false, geometry: 'rect', adjust: null, fill: [0.95, 0.95, 0.96], fillAlpha: 1,
      line: { color: [0.7, 0.72, 0.76], alpha: 1, width: 1, dash: 'dash' },
      text: { paragraphs: [para], anchor: 'ctr', insets: { l: 7.2, t: 3.6, r: 7.2, b: 3.6 }, wrap: true, autofit: { fontScale: 1, lineReduction: 0 }, shrinkShape: false, vertical: false, vert: 'horz', rotation: 0, columns: 1 },
    };
  }
  function titleOf(sh) {
    const c = isObj(sh.chart) ? sh.chart : null;
    return String((c && c.title) || sh.alt || sh.name || '').trim().slice(0, 80);
  }
  function prepShapes(shapes, slideNo, out) {
    if (!Array.isArray(shapes)) return shapes;
    return shapes.map((sh) => {
      if (!isObj(sh)) return sh;
      if (sh.type === 'chart') {
        const ch = isObj(sh.chart) ? sh.chart : {};
        const hasData = Array.isArray(ch.series) && ch.series.some((s) => isObj(s) && Array.isArray(s.values) && s.values.length);
        if (!hasData || !DRAWN_CHARTS.test(String(ch.kind || ''))) {
          const title = titleOf(sh);
          out.push({ slide: slideNo, kind: 'chart', title });
          return placeholderShape(sh, 'chart', title);
        }
        return sh;
      }
      if (sh.unsupported === 'object' && sh.type === 'shape') {
        const title = titleOf(sh);
        out.push({ slide: slideNo, kind: 'object', title });
        return placeholderShape(sh, 'object', title);
      }
      if (sh.type === 'group' && Array.isArray(sh.children)) return Object.assign({}, sh, { children: prepShapes(sh.children, slideNo, out) });
      return sh;
    });
  }
  function prepare(pres, opts) {
    pres = isObj(pres) ? pres : {};
    const includeHidden = !!(opts && opts.includeHidden);
    const all = Array.isArray(pres.slides) ? pres.slides.filter(isObj) : [];
    const placeholders = [];
    let hiddenSkipped = 0;
    const slides = all.map((sl) => {
      if (sl.hidden && !includeHidden) { hiddenSkipped++; return sl; }
      return Object.assign({}, sl, { shapes: prepShapes(sl.shapes, sl.number || (sl.index || 0) + 1, placeholders) });
    });
    return { pres: Object.assign({}, pres, { slides }), placeholders, hiddenSkipped, total: all.length };
  }

  async function convert(input, opts) {
    opts = isObj(opts) ? opts : {};
    let pres = input;
    const isBytes = input instanceof Uint8Array || input instanceof ArrayBuffer;
    if (isBytes) pres = await ((root && root.BTPptx) || require('./office-pptx.js')).read(input instanceof Uint8Array ? input : new Uint8Array(input));
    const prep = prepare(pres, opts);
    const res = await LAY().pptxToPdf(prep.pres, { doc: opts.doc, hidden: !!opts.includeHidden, onSlide: opts.onSlide });
    const stats = res.stats;
    stats.slides = prep.total;
    stats.hiddenSkipped = prep.hiddenSkipped;
    stats.placeholders = prep.placeholders;
    return { doc: res.doc, stats };
  }

  function outputName(name) {
    const base = String(name || 'presentation').replace(/\.[^./\\]+$/, '').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'presentation';
    return base + '.pdf';
  }

  // =====================================================================================
  // HTML slide view (print fallback)
  // =====================================================================================
  const r2 = (v) => Math.round(v * 100) / 100;
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function rgb(c, a) {
    if (!Array.isArray(c)) return null;
    const v = (x) => Math.max(0, Math.min(255, Math.round((x <= 1 ? x * 255 : x))));
    return a != null && a < 1 ? 'rgba(' + v(c[0]) + ',' + v(c[1]) + ',' + v(c[2]) + ',' + r2(a) + ')' : 'rgb(' + v(c[0]) + ',' + v(c[1]) + ',' + v(c[2]) + ')';
  }
  function b64(bytes) {
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function dataUrl(img) {
    const bytes = img && (img.bytes || img.data);
    if (!(bytes instanceof Uint8Array) || bytes.length < 4) return null;
    const mime = /^image\/(png|jpe?g|gif|webp|bmp|svg\+xml)$/.test(img.mime || '') ? img.mime : (bytes[0] === 0x89 ? 'image/png' : bytes[0] === 0xff ? 'image/jpeg' : bytes[0] === 0x47 ? 'image/gif' : 'image/png');
    return 'data:' + mime + ';base64,' + b64(bytes);
  }
  function gradientCss(g) {
    if (!isObj(g) || !Array.isArray(g.stops) || !g.stops.length) return null;
    const stops = g.stops.map((s) => rgb(s.color || s.rgb, s.alpha) + ' ' + r2(num(s.pos, 0) * (num(s.pos, 0) <= 1 ? 100 : 1)) + '%').join(',');
    if (g.path) return 'radial-gradient(circle,' + stops + ')';
    return 'linear-gradient(' + r2(num(g.angle, 90) + 90) + 'deg,' + stops + ')';
  }
  function fillCss(sh) {
    const g = gradientCss(sh.gradient);
    if (g) return 'background:' + g + ';';
    const c = rgb(sh.fill, sh.fillAlpha);
    return c ? 'background:' + c + ';' : '';
  }
  function lineCss(ln) {
    if (!isObj(ln) || !ln.color) return '';
    const dash = /dash|sysDash/i.test(ln.dash || '') ? 'dashed' : /dot/i.test(ln.dash || '') ? 'dotted' : 'solid';
    return 'border:' + r2(Math.max(0.25, num(ln.width, 1))) + 'pt ' + dash + ' ' + rgb(ln.color, ln.alpha) + ';';
  }
  function runHtml(run, fs) {
    const t = String(run.text == null ? '' : run.text);
    if (!t) return '';
    const st = [];
    st.push('font-size:' + r2(num(run.size, 18) * fs) + 'pt');
    if (run.font) st.push('font-family:"' + String(run.font).replace(/["<>&]/g, '') + '",Arial,Helvetica,sans-serif');
    if (run.bold) st.push('font-weight:700');
    if (run.italic) st.push('font-style:italic');
    const dec = [run.underline ? 'underline' : '', run.strike ? 'line-through' : ''].filter(Boolean).join(' ');
    if (dec) st.push('text-decoration:' + dec);
    if (run.color) st.push('color:' + rgb(run.color, run.alpha));
    if (run.highlight) st.push('background:' + rgb(run.highlight));
    if (run.baseline) st.push('vertical-align:' + (run.baseline > 0 ? 'super' : 'sub') + ';font-size:' + r2(num(run.size, 18) * fs * 0.7) + 'pt');
    if (run.caps === 'small') st.push('font-variant:small-caps');
    return '<span style="' + st.join(';') + '">' + esc(t).replace(/\n/g, '<br>') + '</span>';
  }
  function paraHtml(p, fs) {
    const runs = Array.isArray(p.runs) ? p.runs : [];
    const first = runs.find((r) => r && r.text) || runs[0] || {};
    const size = num(first.size, num(p.endSize, 18)) * fs;
    const st = ['margin:0', 'padding:0'];
    st.push('text-align:' + (p.align === 'justify' ? 'justify' : p.align === 'center' ? 'center' : p.align === 'right' ? 'right' : 'left'));
    const ml = num(p.marginLeft, 0), ind = num(p.indent, 0);
    st.push('margin-left:' + r2(ml) + 'pt', 'text-indent:' + r2(ind) + 'pt');
    st.push('padding-top:' + r2(num(p.spaceBefore, 0)) + 'pt', 'padding-bottom:' + r2(num(p.spaceAfter, 0)) + 'pt');
    st.push('line-height:' + (p.lineSpacingExact ? r2(p.lineSpacingExact) + 'pt' : r2(num(p.lineSpacing, 1) * 1.2)));
    if (p.rtl) st.push('direction:rtl');
    let bullet = '';
    const b = p.bullet;
    if (isObj(b) && !b.picture) {
      const ch = b.autoNum ? (b.text || (b.index != null ? String(b.index) + '.' : '')) : (b.char || '\u2022');
      if (ch) {
        const w = Math.max(ind < 0 ? -ind : 0, size * 0.9);
        bullet = '<span style="display:inline-block;min-width:' + r2(w) + 'pt;text-indent:0;' + (b.color ? 'color:' + rgb(b.color) + ';' : '') + '">' + esc(ch) + '</span>';
      }
    }
    const body = runs.map((r) => (r ? runHtml(r, fs) : '')).join('');
    const inner = body || '&nbsp;';
    return '<div style="' + st.join(';') + ';font-size:' + r2(size) + 'pt">' + bullet + inner + '</div>';
  }
  function textHtml(tb, fixedBox) {
    if (!isObj(tb) || !Array.isArray(tb.paragraphs)) return '';
    const af = isObj(tb.autofit) ? tb.autofit : null;
    const fs = af ? Math.max(0.05, Math.min(1, num(af.fontScale, 1))) : 1;
    const ins = isObj(tb.insets) ? tb.insets : {};
    const jc = tb.anchor === 'ctr' ? 'center' : tb.anchor === 'b' ? 'flex-end' : 'flex-start';
    const st = 'position:absolute;inset:0;display:flex;flex-direction:column;justify-content:' + jc + ';box-sizing:border-box;padding:' +
      [num(ins.t, 3.6), num(ins.r, 7.2), num(ins.b, 3.6), num(ins.l, 7.2)].map((v) => r2(v) + 'pt').join(' ') +
      ';overflow:' + (fixedBox ? 'hidden' : 'visible') + (tb.wrap === false ? ';white-space:nowrap' : '') + ';';
    return '<div style="' + st + '">' + tb.paragraphs.map((p) => (isObj(p) ? paraHtml(p, fs) : '')).join('') + '</div>';
  }
  function boxStyle(sh) {
    const t = [];
    if (num(sh.rot, 0)) t.push('rotate(' + r2(sh.rot) + 'deg)');
    if (sh.flipH) t.push('scaleX(-1)');
    if (sh.flipV) t.push('scaleY(-1)');
    return 'position:absolute;box-sizing:border-box;left:' + r2(num(sh.x, 0)) + 'pt;top:' + r2(num(sh.y, 0)) + 'pt;width:' + r2(num(sh.w, 0)) + 'pt;height:' + r2(num(sh.h, 0)) + 'pt;' + (t.length ? 'transform:' + t.join(' ') + ';' : '');
  }
  function radiusCss(sh) {
    const g = String(sh.geometry || 'rect');
    if (g === 'ellipse') return 'border-radius:50%;';
    if (g === 'roundRect' || g === 'round2SameRect' || g === 'snipRoundRect') {
      const a = isObj(sh.adjust) ? Object.values(sh.adjust)[0] : null;
      const f = typeof a === 'number' ? (a > 1 ? a / 100000 : a) : 0.1667;
      return 'border-radius:' + r2(Math.min(sh.w, sh.h) * Math.min(0.5, Math.max(0, f))) + 'pt;';
    }
    return '';
  }
  function customSvg(sh) {
    if (!Array.isArray(sh.path) || !sh.path.length) return '';
    const w = Math.max(1, num(sh.w, 1)), h = Math.max(1, num(sh.h, 1));
    let out = '<svg viewBox="0 0 ' + r2(w) + ' ' + r2(h) + '" width="100%" height="100%" preserveAspectRatio="none" style="position:absolute;left:0;top:0;overflow:visible">';
    for (const p of sh.path) {
      const sx = w / (num(p.w, w) || w), sy = h / (num(p.h, h) || h);
      let d = '';
      for (const c of Array.isArray(p.cmds) ? p.cmds : []) {
        const k = c[0];
        if (k === 'Z') d += 'Z';
        else { d += k; for (let i = 1; i < c.length; i += 2) d += ' ' + r2(c[i] * sx) + ' ' + r2(c[i + 1] * sy); }
      }
      const fill = p.fill === false || !sh.fill ? 'none' : rgb(sh.fill, sh.fillAlpha);
      const stroke = p.stroke === false || !sh.line ? 'none' : rgb(sh.line.color, sh.line.alpha);
      out += '<path d="' + d + '" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + r2(sh.line ? num(sh.line.width, 1) : 0) + '"/>';
    }
    return out + '</svg>';
  }
  function tableHtml(sh) {
    const t = sh.table;
    if (!isObj(t) || !Array.isArray(t.rows)) return '';
    const cols = Array.isArray(t.cols) ? t.cols : [];
    let h = '<table style="border-collapse:collapse;table-layout:fixed;width:100%;height:100%"><colgroup>' + cols.map((c) => '<col style="width:' + r2(c) + 'pt">').join('') + '</colgroup>';
    for (const row of t.rows) {
      h += '<tr style="height:' + r2(num(row.height, 20)) + 'pt">';
      for (const c of Array.isArray(row.cells) ? row.cells : []) {
        if (c.hMerge || c.vMerge) continue;
        const m = isObj(c.margins) ? c.margins : {};
        const st = ['vertical-align:' + (c.anchor === 'ctr' ? 'middle' : c.anchor === 'b' ? 'bottom' : 'top'), 'overflow:hidden',
          'padding:' + [num(m.t, 3.6), num(m.r, 7.2), num(m.b, 3.6), num(m.l, 7.2)].map((v) => r2(v) + 'pt').join(' ')];
        const f = rgb(c.fill, c.fillAlpha); if (f) st.push('background:' + f);
        const bd = isObj(c.borders) ? c.borders : {};
        for (const [k, n] of [['l', 'left'], ['r', 'right'], ['t', 'top'], ['b', 'bottom']]) {
          const b = bd[k];
          st.push('border-' + n + ':' + (b && b.color ? r2(Math.max(0.25, num(b.width, 1))) + 'pt solid ' + rgb(b.color) : 'none'));
        }
        const paras = Array.isArray(c.paragraphs) && c.paragraphs.length ? c.paragraphs.map((p) => paraHtml(p, 1)).join('') : esc(c.text || '');
        h += '<td' + (c.gridSpan > 1 ? ' colspan="' + c.gridSpan + '"' : '') + (c.rowSpan > 1 ? ' rowspan="' + c.rowSpan + '"' : '') + ' style="' + st.join(';') + '">' + paras + '</td>';
      }
      h += '</tr>';
    }
    return h + '</table>';
  }
  function lineHtml(sh) {
    const p = Array.isArray(sh.points) ? sh.points : [num(sh.x, 0), num(sh.y, 0), num(sh.x, 0) + num(sh.w, 0), num(sh.y, 0) + num(sh.h, 0)];
    const ln = sh.line || {};
    const dash = /dash/i.test(ln.dash || '') ? ' stroke-dasharray="6 4"' : /dot/i.test(ln.dash || '') ? ' stroke-dasharray="1.5 3"' : '';
    return '<svg style="position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible" aria-hidden="true"><line x1="' + r2(p[0]) + 'pt" y1="' + r2(p[1]) + 'pt" x2="' + r2(p[2]) + 'pt" y2="' + r2(p[3]) + 'pt" stroke="' +
      (rgb(ln.color, ln.alpha) || '#000') + '" stroke-width="' + r2(num(ln.width, 1)) + 'pt"' + dash + '/></svg>';
  }
  function shapeHtml(sh) {
    if (!isObj(sh)) return '';
    if (sh.type === 'group') return (Array.isArray(sh.children) ? sh.children : []).map(shapeHtml).join('');
    if (sh.type === 'line') return lineHtml(sh);
    if (sh.type === 'chart') {
      const ph = placeholderShape(sh, 'chart', titleOf(sh));
      return shapeHtml(ph);
    }
    if (sh.unsupported === 'object') return shapeHtml(placeholderShape(sh, 'object', titleOf(sh)));
    let st = boxStyle(sh);
    let inner = '';
    if (sh.type === 'table') inner = tableHtml(sh);
    else {
      const custom = sh.geometry === 'custom' && Array.isArray(sh.path);
      if (!custom) st += fillCss(sh) + radiusCss(sh) + lineCss(sh.line);
      if (custom) inner += customSvg(sh);
      if (sh.image) {
        const u = dataUrl(sh.image);
        if (u) {
          const c = isObj(sh.image.crop) ? sh.image.crop : null;
          if (c && (c.l || c.t || c.r || c.b)) {
            const sx = 1 / Math.max(0.01, 1 - num(c.l, 0) - num(c.r, 0)), sy = 1 / Math.max(0.01, 1 - num(c.t, 0) - num(c.b, 0));
            inner += '<div style="position:absolute;inset:0;overflow:hidden;' + radiusCss(sh) + '"><img alt="" src="' + u + '" style="position:absolute;max-width:none;width:' + r2(sx * 100) + '%;height:' + r2(sy * 100) + '%;left:' + r2(-num(c.l, 0) * sx * 100) + '%;top:' + r2(-num(c.t, 0) * sy * 100) + '%"></div>';
          } else inner += '<img alt="" src="' + u + '" style="position:absolute;inset:0;width:100%;height:100%;' + radiusCss(sh) + '">';
        }
      }
      if (sh.text) inner += textHtml(sh.text, false);
    }
    return '<div style="' + st + '">' + inner + '</div>';
  }
  function toHtml(input, opts) {
    opts = isObj(opts) ? opts : {};
    const pres = isObj(input) ? input : {};
    const W = Math.max(36, num(pres.slideWidth, 960)), H = Math.max(36, num(pres.slideHeight, 540));
    const slides = (Array.isArray(pres.slides) ? pres.slides : []).filter((s) => isObj(s) && (opts.includeHidden || !s.hidden));
    let body = '';
    slides.forEach((sl, i) => {
      const bg = isObj(sl.background) ? sl.background : {};
      let bgCss = '';
      const gi = gradientCss(bg.gradient), bu = bg.image ? dataUrl(bg.image) : null;
      if (bu) bgCss = 'background:' + (rgb(bg.color) || '#fff') + ' url(' + bu + ') center/100% 100% no-repeat;';
      else if (gi) bgCss = 'background:' + gi + ';';
      else bgCss = 'background:' + (rgb(bg.color) || '#fff') + ';';
      body += '<section class="slide" style="width:' + r2(W) + 'pt;height:' + r2(H) + 'pt;' + bgCss + '" aria-label="Slide ' + (i + 1) + '">' +
        (Array.isArray(sl.shapes) ? sl.shapes : []).map(shapeHtml).join('') + '</section>\n';
    });
    return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc(opts.title || 'Presentation') + '</title><style>' +
      '@page{size:' + r2(W) + 'pt ' + r2(H) + 'pt;margin:0}html,body{margin:0;padding:0;background:#888}' +
      '.slide{position:relative;overflow:hidden;margin:0 auto 12pt;box-sizing:border-box;page-break-after:always;break-after:page;font-family:Calibri,Arial,Helvetica,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      '@media print{html,body{background:none}.slide{margin:0}}' +
      '</style></head><body>' + body + '</body></html>';
  }

  const BTConvPptxPdf = { convert, toHtml, prepare, outputName };
  if (typeof module !== 'undefined' && module.exports) module.exports = BTConvPptxPdf;
  if (root) root.BTConvPptxPdf = BTConvPptxPdf;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
