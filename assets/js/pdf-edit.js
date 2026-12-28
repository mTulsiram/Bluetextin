/*
 * pdf-edit.js - BTPdfEdit: pure "apply page edits to a PdfDoc" logic for the PDF Editor page.
 * Plain ES2020, no modules, no dependencies besides BTPdf (pdf-core.js). Exposes window.BTPdfEdit
 * (and module.exports under Node).
 *
 * Edit objects use DISPLAYED-page coordinates in PDF points with the origin at the TOP-LEFT
 * (y grows downwards), exactly what the on-screen overlay uses. Colours are '#rrggbb'.
 *
 *   {type:'text', x, y, size, font:'Helvetica'|'Times'|'Courier', bold, italic, color, text}
 *        (x, y = top-left of the text box; first baseline = y + size; line height = 1.2 * size)
 *   {type:'whiteout', x, y, w, h}                      white rectangle
 *   {type:'rect'|'ellipse', x, y, w, h, color, width, fill|null}   color = outline, width 0 = no outline
 *   {type:'line'|'arrow', x1, y1, x2, y2, color, width}
 *   {type:'pen', points:[[x,y],...], color, width}     freehand, drawn as a smoothed curve
 *   {type:'highlight', x, y, w, h, color, opacity}     translucent rectangle (default opacity 0.4)
 *   {type:'image', x, y, w, h, imageId}                imageId looks up opts.images[imageId] = {bytes, mime}
 *
 *   BTPdfEdit.apply(doc, pages, {images}) -> Promise<{drawn, skipped, badChars: [chars], badCount}>
 *        pages: array indexed by page index (or {pageIndex: [objects]}); each entry is an object array, painted in order.
 *   BTPdfEdit.fontName(font, bold, italic) -> BTPdf standard font name
 *   BTPdfEdit.textLines(text) / textSize(obj) -> {w, h} / badChars(text) -> distinct chars that become '?'
 *   BTPdfEdit.smoothOps(points) -> [['M',x,y],['Q',cx,cy,x,y],...,['L',x,y]]   (same coordinates as input)
 *   BTPdfEdit.arrowGeom(obj) -> {shaft:[x1,y1,x2,y2], head:[[x,y],[x,y],[x,y]]}
 *   BTPdfEdit.hexToRgb('#ff0000') -> [1,0,0]
 */
(function (root) {
  'use strict';

  const IS_NODE = typeof module !== 'undefined' && module.exports && typeof require === 'function';
  const P = () => (root && root.BTPdf) || (IS_NODE ? require('./pdf-core.js') : null);

  const LH = 1.2;

  function fontName(font, bold, italic) {
    const f = String(font || 'Helvetica');
    if (/^times/i.test(f)) return bold ? (italic ? 'Times-BoldItalic' : 'Times-Bold') : (italic ? 'Times-Italic' : 'Times-Roman');
    if (/^courier/i.test(f)) return 'Courier' + (bold ? (italic ? '-BoldOblique' : '-Bold') : (italic ? '-Oblique' : ''));
    return 'Helvetica' + (bold ? (italic ? '-BoldOblique' : '-Bold') : (italic ? '-Oblique' : ''));
  }
  function textLines(text) { return String(text == null ? '' : text).split(/\r\n|\r|\n/); }
  function textSize(o) {
    const size = +o.size || 12, lines = textLines(o.text), name = fontName(o.font, o.bold, o.italic), B = P();
    let w = 0;
    for (const l of lines) w = Math.max(w, B ? B.widthOf(l, name, size) : l.length * size * 0.5);
    return { w, h: lines.length * size * LH };
  }
  // Characters that BTPdf cannot encode (Windows-1252 only) and that would be written as '?'.
  function badChars(text) {
    const out = [], seen = new Set();
    for (const ch of String(text == null ? '' : text)) {
      const c = ch.codePointAt(0);
      if (c < 32 || ch === '?' || (c >= 32 && c < 127) || (c >= 0xA0 && c <= 0xFF)) continue;
      const B = P();
      if (B && B.winAnsi(ch)[0] !== 63) continue;
      if (!seen.has(ch)) { seen.add(ch); out.push(ch); }
    }
    return out;
  }
  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return [0, 0, 0];
    const n = parseInt(m[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  // Midpoint quadratic smoothing of a polyline.
  function smoothOps(pts) {
    const n = pts.length, ops = [];
    if (!n) return ops;
    ops.push(['M', pts[0][0], pts[0][1]]);
    if (n === 1) { ops.push(['L', pts[0][0], pts[0][1]]); return ops; }
    if (n === 2) { ops.push(['L', pts[1][0], pts[1][1]]); return ops; }
    for (let i = 1; i < n - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
      ops.push(['Q', pts[i][0], pts[i][1], mx, my]);
    }
    ops.push(['L', pts[n - 1][0], pts[n - 1][1]]);
    return ops;
  }
  function arrowGeom(o) {
    const w = +o.width || 1, dx = o.x2 - o.x1, dy = o.y2 - o.y1, len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    const hl = Math.min(len * 0.6, Math.max(9, w * 4.5)), hw = hl * 0.45;
    const bx = o.x2 - ux * hl, by = o.y2 - uy * hl;
    return {
      shaft: [o.x1, o.y1, bx + ux * hl * 0.3, by + uy * hl * 0.3],
      head: [[o.x2, o.y2], [bx - uy * hw, by + ux * hw], [bx + uy * hw, by - ux * hw]],
    };
  }

  async function apply(doc, pages, opts) {
    opts = opts || {};
    const images = opts.images || {}, B = P();
    const stats = { drawn: 0, skipped: 0, badChars: [], badCount: 0 };
    const bad = new Set(), embedded = new Map();
    const keys = Array.isArray(pages) ? pages.map((_, i) => i) : Object.keys(pages).map(Number);
    const info = doc.getPages();
    for (const pi of keys) {
      const list = pages[pi];
      if (!list || !list.length || pi < 0 || pi >= info.length) continue;
      const H = info[pi].height;
      const Y = (y) => H - y;
      for (const o of list) {
        const col = hexToRgb(o.color);
        switch (o.type) {
          case 'text': {
            if (!String(o.text || '').trim()) { stats.skipped++; continue; }
            const bc = badChars(o.text);
            for (const c of bc) bad.add(c);
            if (bc.length) for (const ch of String(o.text)) if (bc.indexOf(ch) >= 0) stats.badCount++;
            const size = +o.size || 12;
            doc.drawText(pi, { text: String(o.text), x: o.x, y: Y(o.y + size), size, font: fontName(o.font, o.bold, o.italic), color: col, lineHeight: size * LH });
            break;
          }
          case 'whiteout':
            doc.drawRect(pi, { x: o.x, y: Y(o.y + o.h), w: o.w, h: o.h, color: [1, 1, 1] });
            break;
          case 'highlight':
            doc.drawRect(pi, { x: o.x, y: Y(o.y + o.h), w: o.w, h: o.h, color: col, opacity: o.opacity == null ? 0.4 : o.opacity });
            break;
          case 'rect': {
            const fill = o.fill ? hexToRgb(o.fill) : null, bw = +o.width || 0;
            if (!fill && bw <= 0) { stats.skipped++; continue; }
            doc.drawRect(pi, { x: o.x, y: Y(o.y + o.h), w: o.w, h: o.h, color: fill, borderColor: bw > 0 ? col : null, borderWidth: bw });
            break;
          }
          case 'ellipse': {
            const fill = o.fill ? hexToRgb(o.fill) : null, bw = +o.width || 0;
            if (!fill && bw <= 0) { stats.skipped++; continue; }
            doc.drawEllipse(pi, { cx: o.x + o.w / 2, cy: Y(o.y + o.h / 2), rx: Math.max(0.01, o.w / 2), ry: Math.max(0.01, o.h / 2), fill, stroke: bw > 0 ? col : null, width: bw });
            break;
          }
          case 'line':
            doc.drawLine(pi, { x1: o.x1, y1: Y(o.y1), x2: o.x2, y2: Y(o.y2), color: col, width: +o.width || 1 });
            break;
          case 'arrow': {
            const g = arrowGeom(o), w = +o.width || 1;
            doc.drawLine(pi, { x1: g.shaft[0], y1: Y(g.shaft[1]), x2: g.shaft[2], y2: Y(g.shaft[3]), color: col, width: w });
            doc.drawPath(pi, { ops: [['M', g.head[0][0], Y(g.head[0][1])], ['L', g.head[1][0], Y(g.head[1][1])], ['L', g.head[2][0], Y(g.head[2][1])], ['Z']], fill: col, stroke: col, width: Math.min(w, 1), lineJoin: 1 });
            break;
          }
          case 'pen': {
            if (!o.points || !o.points.length) { stats.skipped++; continue; }
            const ops = smoothOps(o.points).map((op) => {
              const r = [op[0]];
              for (let i = 1; i < op.length; i += 2) r.push(op[i], Y(op[i + 1]));
              return r;
            });
            doc.drawPath(pi, { ops, fill: null, stroke: col, width: +o.width || 1, lineCap: 1, lineJoin: 1 });
            break;
          }
          case 'image': {
            const src = images[o.imageId];
            if (!src || !src.bytes) { stats.skipped++; continue; }
            let img = embedded.get(o.imageId);
            if (!img) {
              img = /jpe?g/i.test(src.mime || '') ? doc.embedJpeg(src.bytes) : await doc.embedPng(src.bytes);
              embedded.set(o.imageId, img);
            }
            doc.drawImage(pi, img, { x: o.x, y: Y(o.y + o.h), w: o.w, h: o.h });
            break;
          }
          default: stats.skipped++; continue;
        }
        stats.drawn++;
      }
    }
    stats.badChars = Array.from(bad);
    return stats;
  }

  const api = { apply, fontName, textLines, textSize, badChars, hexToRgb, smoothOps, arrowGeom, LINE_HEIGHT: LH };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.BTPdfEdit = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
