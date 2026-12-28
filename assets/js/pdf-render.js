/*
 * pdf-render.js - BTRender: PDF content-stream interpreter, canvas renderer and text / image
 * extraction for BlueTEXT tool pages. Plain ES2020, no modules, no dependencies. Files never leave
 * the browser. Exposes window.BTRender (and module.exports under Node).
 *
 * Uses, resolved lazily at call time (script order does not matter):
 *   BTPdf (pdf-core.js, required), BTFonts (pdf-fonts.js) and BTPdfImage (pdf-image.js) when present.
 *   Without BTFonts every font is a non-embedded Helvetica/Times/Courier look-alike drawn with fillText
 *   (Widths, simple Encoding/Differences and ToUnicode are still honoured). Without BTPdfImage images
 *   are light grey boxes, shadings use a grey approximation and only basic colour spaces are exact.
 *
 * API (page arguments are 0-based page INDEXES; "displayed" = after CropBox and /Rotate):
 *   BTRender.lexContent(bytes: Uint8Array|ArrayBuffer|string) -> Array<{op: string, args: any[]}>
 *       Operands use BTPdf types: numbers, booleans, null, BTPdf.PdfName, BTPdf.PdfString, arrays,
 *       Map (dictionaries). Inline images become {op: 'BI', args: [], dict: Map, data: Uint8Array}.
 *   BTRender.viewport(doc, pageIndex, {scale=1, rotation=0}) ->
 *       {width, height (device px), scale, rotation (total incl. /Rotate, multiple of 90),
 *        transform: [a,b,c,d,e,f] (PDF user space -> device px, y down), box: [x0,y0,x1,y1],
 *        toDevice(x, y) -> [x, y], toPdf(x, y) -> [x, y]}
 *   await BTRender.renderPage(doc, pageIndex, canvas, {scale=1, rotation=0, background='#ffffff'
 *       (null = transparent), annotations=true, intent='display'|'print'}) -> {width, height, scale, warnings}
 *       Sizes the canvas (canvas may be null: one is created). The canvas is clamped to 16384 px per side and
 *       ~16.7 megapixels by reducing the scale (the scale actually used is returned and a warning added).
 *       Extra options: textDarkening (default true; a number scales it, false = exact outlines): small glyphs
 *       get a hairline of their fill colour, like the stem darkening of native text rendering;
 *       snapText (default true): upright glyphs sit on whole device pixels vertically, like CoreGraphics
 *       and hinted system text (crisp baselines); false = exact sub-pixel positions;
 *       minLineWidth (device px, default 0 = exact widths like CoreGraphics; 1 = "enhance thin lines" like
 *       Acrobat/pdf.js); zero-width lines are always one-pixel hairlines;
 *       crispImages (default false): enlarged images are smoothed unless this is true (then only with /Interpolate);
 *       canvasFactory(w, h) -> canvas for offscreen work (default OffscreenCanvas or <canvas>);
 *       maxOperators (default 6,000,000, counted across nested forms, patterns and Type3 glyphs).
 *   await BTRender.getTextContent(doc, pageIndex, {splitGap?: em, default 1.5}) -> {width, height (displayed page, pt), items: TextItem[], warnings}
 *       TextItem {str, x, y (displayed-page pt, origin TOP-LEFT, y = baseline), width, height (= fontSize),
 *                 fontSize, fontName, bold, italic, angle (deg, counter-clockwise as displayed)}
 *       Glyphs of one run are merged; a space is inserted for gaps > ~0.2 em; runs split on gaps > ~1.5 em,
 *       font, size or direction changes. Invisible text (Tr 3) is included; hidden optional content is not.
 *   BTRender.groupLines(items) -> [{y, x0, x1, height, items, text}] top-to-bottom, left-to-right
 *       Items join a line when their baseline is within 0.6 x the smaller font size of the line's (text-length
 *       weighted) baseline, so super/subscripts stay in their line; parts more than 3 em apart become separate
 *       lines of the same row (columns).
 *   await BTRender.getImages(doc, pageIndex) -> [{x, y, width, height (displayed-page pt, top-left origin), image: DecodedImage}]
 *   await BTRender.renderToBlob(doc, pageIndex, {scale, type: 'image/png'|'image/jpeg', quality, background, rotation}) -> Blob (browser)
 *
 * How it works: an async preload pass walks the content (page, Form XObjects, patterns, Type3 glyph
 * procedures, annotation appearances) and loads every font, image, colour space, shading and pattern
 * it references into caches; then a synchronous interpreter executes the operators against a device
 * (CanvasDevice, TextDevice or ImageDevice). Each operator runs in try/catch (bad objects become
 * warnings), the total operator count is capped and Form/Type3/pattern recursion is bounded.
 * Soft masks (ExtGState /SMask, luminosity with /BC or alpha, /TR) draw into a page-size layer that is masked
 * and composited when the graphics state is restored (only the mask group's bounding box is processed).
 * Mesh shadings (types 4-7, Gouraud triangles from BTPdfImage) and function-based shadings (type 1) are
 * rasterised in device space for sh and for shading patterns.
 * Text clip modes (Tr 4-7) clip to glyph outlines; glyphs without outlines (non-embedded fonts, drawn with a CSS
 * font) clip through an alpha mask layer made from the drawn text, like a soft mask.
 * Approximations: overprint, knockout groups, transfer functions (other than a soft mask's /TR) and transparency
 * group colour spaces are ignored; transparency groups are composited offscreen only when drawn with constant
 * alpha < 1 or a blend mode; inside a mask layer, blend modes blend with the layer (transparent), not the page.
 */
(function (root) {
  'use strict';

  // ---------- sibling modules (lazy) ----------
  const IS_NODE = typeof process !== 'undefined' && !!(process.versions && process.versions.node) && typeof require === 'function';
  const nodeMods = {};
  const overrides = {};
  function mod(key, globalName, file) {
    if (Object.prototype.hasOwnProperty.call(overrides, key)) return overrides[key];
    if (root && root[globalName]) return root[globalName];
    if (!IS_NODE) return null;
    if (nodeMods[key] === undefined) { try { nodeMods[key] = require(file); } catch (e) { nodeMods[key] = null; } }
    return nodeMods[key];
  }
  const P = () => mod('pdf', 'BTPdf', './pdf-core.js');
  const F = () => mod('fonts', 'BTFonts', './pdf-fonts.js');
  const I = () => mod('image', 'BTPdfImage', './pdf-image.js');

  // ---------- small helpers ----------
  const IDENT = Object.freeze([1, 0, 0, 1, 0, 0]);
  const EMPTY = Object.freeze([]);
  function mul(m, n) { // m then n (PDF row-vector convention): result = m x n
    return [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
      m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
  }
  function inv(m) {
    const d = m[0] * m[3] - m[1] * m[2];
    if (!d || !isFinite(d)) return null;
    return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
  }
  function rectBounds(r, m) { // axis-aligned bounds of rect [x0,y0,x1,y1] mapped by m
    const xs = [], ys = [];
    for (const [x, y] of [[r[0], r[1]], [r[2], r[1]], [r[0], r[3]], [r[2], r[3]]]) { xs.push(m[0] * x + m[2] * y + m[4]); ys.push(m[1] * x + m[3] * y + m[5]); }
    return [Math.min.apply(null, xs), Math.min.apply(null, ys), Math.max.apply(null, xs), Math.max.apply(null, ys)];
  }
  const isNum = (v) => typeof v === 'number' && isFinite(v);
  const clamp01 = (v) => (v > 1 ? 1 : v > 0 ? v : 0);
  const round3 = (v) => Math.round(v * 1000) / 1000;
  const HEX2 = []; for (let i = 0; i < 256; i++) HEX2.push((i < 16 ? '0' : '') + i.toString(16));
  const c255 = (v) => (v >= 255 ? 255 : v > 0 ? Math.round(v) : 0);
  function css(c) { return c ? '#' + HEX2[c255(c[0])] + HEX2[c255(c[1])] + HEX2[c255(c[2])] : '#000000'; }
  function latin1(b, s, e) {
    let out = '';
    for (let i = s; i < e; i += 8192) out += String.fromCharCode.apply(null, b.subarray(i, Math.min(e, i + 8192)));
    return out;
  }
  function toBytes(x) {
    if (x instanceof Uint8Array) return x;
    if (x instanceof ArrayBuffer) return new Uint8Array(x);
    if (ArrayBuffer.isView(x)) return new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
    if (typeof x === 'string') { const u = new Uint8Array(x.length); for (let i = 0; i < x.length; i++) u[i] = x.charCodeAt(i) & 255; return u; }
    return new Uint8Array(0);
  }
  const nm = (v) => (v && typeof v === 'object' && typeof v.name === 'string' && !(v instanceof Map) ? v.name : null);
  function warn(env, msg) {
    if (!env || env.warnSet.has(msg)) return;
    env.warnSet.add(msg);
    if (env.warnings.length < 200) env.warnings.push(msg);
  }

  // ---------- content lexer ----------
  const CH = new Uint8Array(256); // 0 regular, 1 white-space, 2 delimiter
  [0, 9, 10, 12, 13, 32].forEach((c) => { CH[c] = 1; });
  '()<>[]{}/%'.split('').forEach((c) => { CH[c.charCodeAt(0)] = 2; });
  const HEXV = new Uint8Array(256).fill(255);
  for (let i = 0; i < 10; i++) HEXV[48 + i] = i;
  for (let i = 0; i < 6; i++) { HEXV[65 + i] = 10 + i; HEXV[97 + i] = 10 + i; }
  const OP_LIST = ['b', 'b*', 'B', 'B*', 'BDC', 'BI', 'BMC', 'BT', 'BX', 'c', 'cm', 'CS', 'cs', 'd', 'd0', 'd1', 'Do', 'DP', 'EI', 'EMC', 'ET', 'EX',
    'f', 'F', 'f*', 'G', 'g', 'gs', 'h', 'i', 'ID', 'j', 'J', 'K', 'k', 'l', 'm', 'M', 'MP', 'n', 'q', 'Q', 're', 'RG', 'rg', 'ri', 's', 'S',
    'SC', 'sc', 'SCN', 'scn', 'sh', 'T*', 'Tc', 'Td', 'TD', 'Tf', 'Tj', 'TJ', 'TL', 'Tm', 'Tr', 'Ts', 'Tw', 'Tz', 'v', 'w', 'W', 'W*', 'y', "'", '"'];
  const KNOWN_OPS = new Set(OP_LIST);
  const OPKEY = new Map(); // (len, up to 3 bytes) -> interned operator string
  const opKey = (len, a, b, c) => len * 16777216 + a * 65536 + b * 256 + c;
  for (const o of OP_LIST) OPKEY.set(opKey(o.length, o.charCodeAt(0), o.charCodeAt(1) || 0, o.charCodeAt(2) || 0), o);
  OPKEY.set(opKey(1, 82, 0, 0), 'R');
  const END = { t: 'end' }, OP = { t: 'op' }, NONE = { t: 'none' };
  let SCR = new Uint8Array(4096);

  class CLexer {
    constructor(b) { this.b = b; this.pos = 0; this.op = ''; this.tok = 0; const p = P(); this.N = p.N; this.PdfString = p.PdfString; this.PdfRef = p.PdfRef; this.PdfName = p.PdfName; }
    skip() {
      const b = this.b, n = b.length; let p = this.pos;
      while (p < n) {
        const c = b[p];
        if (CH[c] === 1) p++;
        else if (c === 37) { while (p < n && b[p] !== 10 && b[p] !== 13) p++; }
        else break;
      }
      this.pos = p;
    }
    next(depth) {
      this.skip();
      const b = this.b, p = this.pos;
      if (p >= b.length) return END;
      const c = b[p];
      this.tok = p;
      if ((c >= 48 && c <= 57) || c === 45 || c === 43 || c === 46) return this.number();
      if (c === 47) return this.name();
      if (c === 40) return this.literal();
      if (c === 60) { if (b[p + 1] === 60) { this.pos = p + 2; return depth > 100 ? NONE : this.collect(depth + 1, true); } return this.hex(); }
      if (c === 91) { this.pos = p + 1; return depth > 100 ? NONE : this.collect(depth + 1, false); }
      if (CH[c] === 2) { this.pos = (c === 62 && b[p + 1] === 62) ? p + 2 : p + 1; return NONE; }
      let e = p + 1; const n = b.length;
      while (e < n && CH[b[e]] === 0) e++;
      this.pos = e;
      const len = e - p;
      let s;
      if (len <= 3) {
        s = OPKEY.get(opKey(len, c, len > 1 ? b[p + 1] : 0, len > 2 ? b[p + 2] : 0));
        if (s === undefined) s = latin1(b, p, e);
      } else {
        s = latin1(b, p, e);
        if (s === 'true') return true;
        if (s === 'false') return false;
        if (s === 'null') return null;
      }
      this.op = s;
      return OP;
    }
    number() {
      const b = this.b, n = b.length, start = this.pos; let p = start, c = b[p], sign = 1;
      if (c === 43 || c === 45) {
        sign = c === 45 ? -1 : 1; p++;
        while (p < n && (b[p] === 45 || b[p] === 43)) p++;
        c = b[p];
      }
      let v = 0, digits = 0;
      while (c >= 48 && c <= 57) { v = v * 10 + (c - 48); digits++; c = b[++p]; }
      if (c === 46) {
        c = b[++p]; let f = 0, d = 1;
        while (c >= 48 && c <= 57) { if (d < 1e15) { f = f * 10 + (c - 48); d *= 10; } digits++; c = b[++p]; }
        v += f / d;
      }
      if ((c === 101 || c === 69) && digits) { // tolerate exponents written by some producers
        let q = p + 1, es = 1;
        if (b[q] === 45 || b[q] === 43) { es = b[q] === 45 ? -1 : 1; q++; }
        if (b[q] >= 48 && b[q] <= 57) {
          let ev = 0; while (b[q] >= 48 && b[q] <= 57) { if (ev < 1000) ev = ev * 10 + (b[q] - 48); q++; }
          v *= Math.pow(10, es * Math.min(ev, 300)); p = q;
        }
      }
      this.pos = p > start ? p : start + 1;
      return sign * v;
    }
    name() {
      const b = this.b, n = b.length, s = this.pos + 1; let p = s;
      while (p < n && CH[b[p]] === 0) p++;
      this.pos = p;
      let str = latin1(b, s, p);
      if (str.indexOf('#') >= 0) str = str.replace(/#([0-9a-fA-F]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
      return this.N(str);
    }
    literal() {
      const b = this.b, n = b.length; let p = this.pos + 1, depth = 1, o = 0, buf = SCR;
      while (p < n) {
        let c = b[p++];
        if (c === 92) {
          if (p >= n) break;
          c = b[p++];
          if (c === 110) c = 10; else if (c === 114) c = 13; else if (c === 116) c = 9; else if (c === 98) c = 8; else if (c === 102) c = 12;
          else if (c === 13) { if (b[p] === 10) p++; continue; }
          else if (c === 10) continue;
          else if (c >= 48 && c <= 55) {
            let v = c - 48;
            if (b[p] >= 48 && b[p] <= 55) { v = v * 8 + (b[p++] - 48); if (b[p] >= 48 && b[p] <= 55) v = v * 8 + (b[p++] - 48); }
            c = v & 255;
          }
        } else if (c === 40) depth++;
        else if (c === 41) { if (--depth === 0) break; }
        else if (c === 13) { if (b[p] === 10) p++; c = 10; }
        if (o >= buf.length) { const nb = new Uint8Array(buf.length * 2); nb.set(buf); buf = SCR = nb; }
        buf[o++] = c;
      }
      this.pos = p;
      return new this.PdfString(buf.slice(0, o), false);
    }
    hex() {
      const b = this.b, n = b.length; let p = this.pos + 1, o = 0, hi = -1, buf = SCR;
      while (p < n) {
        const c = b[p++];
        if (c === 62) break;
        const v = HEXV[c];
        if (v === 255) continue;
        if (hi < 0) hi = v;
        else {
          if (o >= buf.length) { const nb = new Uint8Array(buf.length * 2); nb.set(buf); buf = SCR = nb; }
          buf[o++] = hi * 16 + v; hi = -1;
        }
      }
      if (hi >= 0) { if (o >= buf.length) { const nb = new Uint8Array(buf.length * 2); nb.set(buf); buf = SCR = nb; } buf[o++] = hi * 16; }
      this.pos = p;
      return new this.PdfString(buf.slice(0, o), true);
    }
    // array ('[' ... ']') or dictionary ('<<' ... '>>'); "n g R" becomes a PdfRef
    collect(depth, isDict) {
      const items = [], b = this.b;
      for (;;) {
        this.skip();
        const p = this.pos;
        if (p >= b.length) break;
        if (!isDict && b[p] === 93) { this.pos = p + 1; break; }
        if (isDict && b[p] === 62 && b[p + 1] === 62) { this.pos = p + 2; break; }
        const v = this.next(depth);
        if (v === END) break;
        if (v === NONE) continue;
        if (v === OP) {
          const k = items.length;
          if (this.op === 'R' && k >= 2 && Number.isInteger(items[k - 1]) && Number.isInteger(items[k - 2])) { const g = items.pop(), num = items.pop(); items.push(new this.PdfRef(num, g)); continue; }
          if (KNOWN_OPS.has(this.op)) { this.pos = this.tok; break; } // unterminated: give the operator back
          continue;
        }
        if (items.length < 1000000) items.push(v);
      }
      if (!isDict) return items;
      const d = new Map();
      for (let i = 0; i + 1 < items.length;) {
        const k = items[i];
        if (k instanceof this.PdfName) { d.set(k.name, items[i + 1]); i += 2; } else i++;
      }
      return d;
    }
    inlineImage() {
      const items = [], b = this.b;
      for (;;) {
        const v = this.next(1);
        if (v === END) return null;
        if (v === NONE) continue;
        if (v === OP) { if (this.op === 'ID') break; if (this.op === 'EI') return null; continue; }
        items.push(v);
      }
      const dict = new Map();
      for (let i = 0; i + 1 < items.length;) {
        if (items[i] instanceof this.PdfName) { dict.set(items[i].name, items[i + 1]); i += 2; } else i++;
      }
      let s = this.pos;
      if (s < b.length && CH[b[s]] === 1) s++;
      const r = findInlineEnd(b, s, dict, this);
      this.pos = r.next;
      return { op: 'BI', args: [], dict, data: b.slice(s, Math.max(s, r.end)) };
    }
  }

  function eiAfter(b, p) { // white-space* "EI" (followed by white-space/delimiter/EOF) -> position after EI, else -1
    const n = b.length;
    while (p < n && CH[b[p]] === 1) p++;
    if (b[p] === 69 && b[p + 1] === 73 && (p + 2 >= n || CH[b[p + 2]] !== 0)) return p + 2;
    return -1;
  }
  function looksLikeOps(b, p) { // do the bytes after a candidate EI lex as operators?
    const n = Math.min(b.length, p + 256);
    let q = p;
    while (q < n && CH[b[q]] === 1) q++;
    if (q >= b.length) return true;
    for (let k = q; k < Math.min(n, q + 12); k++) { const c = b[k]; if (c > 126 || (c < 32 && CH[c] !== 1)) return false; }
    const lx = new CLexer(b.subarray(p, n));
    for (let k = 0; k < 10; k++) {
      const v = lx.next(90);
      if (v === END) return true;
      if (v === NONE) return false;
      if (v === OP) return KNOWN_OPS.has(lx.op) && lx.op !== 'ID' && lx.op !== 'EI';
    }
    return false;
  }
  function rawInlineLength(dict, lx) {
    const get = (a, b) => (dict.has(a) ? dict.get(a) : dict.get(b));
    const W = get('W', 'Width'), H = get('H', 'Height'), im = get('IM', 'ImageMask') === true;
    let bpc = im ? 1 : get('BPC', 'BitsPerComponent'), comps = 1;
    if (!im) {
      const cs = get('CS', 'ColorSpace');
      if (cs instanceof lx.PdfName) {
        const n = cs.name;
        if (n === 'G' || n === 'DeviceGray' || n === 'CalGray' || n === 'I' || n === 'Indexed') comps = 1;
        else if (n === 'RGB' || n === 'DeviceRGB' || n === 'CalRGB') comps = 3;
        else if (n === 'CMYK' || n === 'DeviceCMYK') comps = 4;
        else return -1;
      } else if (Array.isArray(cs) && cs[0] instanceof lx.PdfName && (cs[0].name === 'I' || cs[0].name === 'Indexed')) comps = 1;
      else return -1;
    }
    if (!(isNum(W) && isNum(H) && isNum(bpc) && W > 0 && H > 0 && bpc > 0)) return -1;
    return Math.ceil(W * comps * bpc / 8) * H;
  }
  function findInlineEnd(b, s, dict, lx) {
    const n = b.length;
    const get = (a, c) => (dict.has(a) ? dict.get(a) : dict.get(c));
    const L = get('L', 'Length');
    if (isNum(L) && L >= 0 && s + L <= n) { const r = eiAfter(b, s + L); if (r >= 0) return { end: s + L, next: r }; }
    let f = get('F', 'Filter');
    if (Array.isArray(f)) f = f.length ? f[0] : null;
    const fname = f instanceof lx.PdfName ? f.name : null;
    if (f == null) {
      const len = rawInlineLength(dict, lx);
      if (len >= 0 && s + len <= n) { const r = eiAfter(b, s + len); if (r >= 0) return { end: s + len, next: r }; }
    }
    const markerEnd = (pat) => { // end-of-data marker of the encoded data, then EI
      for (let p = s; p + pat.length <= n; p++) {
        let ok = true; for (let k = 0; k < pat.length; k++) if (b[p + k] !== pat[k]) { ok = false; break; }
        if (!ok) continue;
        const r = eiAfter(b, p + pat.length);
        if (r >= 0) return { end: p + pat.length, next: r };
      }
      return null;
    };
    let r = null;
    if (fname === 'DCT' || fname === 'DCTDecode') r = markerEnd([0xFF, 0xD9]);
    else if (fname === 'A85' || fname === 'ASCII85Decode') r = markerEnd([126, 62]);
    else if (fname === 'AHx' || fname === 'ASCIIHexDecode') r = markerEnd([62]);
    if (r) return r;
    // generic: "EI" followed by white-space/EOF whose following bytes lex as operators
    let firstWs = -1, firstAny = -1, best = -1;
    for (let p = s; p + 1 < n; p++) {
      if (b[p] !== 69 || b[p + 1] !== 73) continue;
      const after = p + 2;
      if (after < n && CH[b[after]] !== 1) continue;
      const pre = p > s && CH[b[p - 1]] === 1;
      if (firstAny < 0) firstAny = p;
      if (!looksLikeOps(b, after)) continue;
      if (pre) { best = p; break; }
      if (firstWs < 0) firstWs = p;
    }
    const at = best >= 0 ? best : firstWs >= 0 ? firstWs : firstAny;
    if (at < 0) return { end: n, next: n };
    return { end: at > s && CH[b[at - 1]] === 1 ? at - 1 : at, next: at + 2 };
  }

  function lexContent(input) {
    const b = toBytes(input);
    const lx = new CLexer(b);
    const out = [];
    let args = [];
    for (;;) {
      const v = lx.next(0);
      if (v === END) break;
      if (v === OP) {
        if (lx.op === 'BI') { const im = lx.inlineImage(); if (im) out.push(im); args = []; continue; }
        out.push({ op: lx.op, args });
        args = [];
        continue;
      }
      if (v === NONE) continue;
      if (args.length >= 4096) args.splice(0, 2048); // runaway operand list (garbage data)
      args.push(v);
    }
    return out;
  }

  // ---------- fallback colour spaces (BTPdfImage missing or failing) ----------
  function mkCS(name, n, toRgb, extra) {
    const cs = {
      name, numComps: n, isPattern: false, base: null, toRgb,
      initialColor: () => (n === 4 ? [0, 0, 0, 1] : new Array(n).fill(0)),
      defaultDecode: () => { const d = []; for (let i = 0; i < n; i++) d.push(0, 1); return d; },
    };
    return Object.assign(cs, extra || {});
  }
  const CS_GRAY = mkCS('DeviceGray', 1, (c) => { const v = clamp01(c[0]) * 255; return [v, v, v]; });
  const CS_RGB = mkCS('DeviceRGB', 3, (c) => [clamp01(c[0]) * 255, clamp01(c[1]) * 255, clamp01(c[2]) * 255]);
  const CS_CMYK = mkCS('DeviceCMYK', 4, (c) => { const k = 1 - clamp01(c[3]); return [(1 - clamp01(c[0])) * k * 255, (1 - clamp01(c[1])) * k * 255, (1 - clamp01(c[2])) * k * 255]; });
  const CS_PATTERN = mkCS('Pattern', 1, () => [0, 0, 0], { isPattern: true });
  const DEVICE_CS = { DeviceGray: 1, DeviceRGB: 1, DeviceCMYK: 1, Pattern: 1, G: 1, RGB: 1, CMYK: 1 };
  function labCS(d, R) {
    const arr = (k, def) => { const v = d instanceof Map ? R(d.get(k)) : null; return Array.isArray(v) && v.length >= def.length ? v.map((x) => +R(x)) : def; };
    const wp = arr('WhitePoint', [0.9505, 1, 1.089]), rg = arr('Range', [-100, 100, -100, 100]);
    const g = (x) => (x >= 6 / 29 ? x * x * x : (108 / 841) * (x - 4 / 29));
    const gam = (v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
    return mkCS('Lab', 3, (c) => {
      const L = Math.max(0, Math.min(100, c[0] || 0)), A = Math.max(rg[0], Math.min(rg[1], c[1] || 0)), B = Math.max(rg[2], Math.min(rg[3], c[2] || 0));
      const M = (L + 16) / 116, X = wp[0] * g(M + A / 500), Y = wp[1] * g(M), Z = wp[2] * g(M - B / 200);
      return [gam(clamp01(3.2406 * X - 1.5372 * Y - 0.4986 * Z)), gam(clamp01(-0.9689 * X + 1.8758 * Y + 0.0415 * Z)), gam(clamp01(0.0557 * X - 0.2040 * Y + 1.0570 * Z))];
    });
  }
  function simpleFn(doc, raw) { // fallback function evaluator: type 2 (exponential) only
    const R = (v) => doc.resolve(v), o = R(raw), d = o instanceof Map ? o : o && o.dict instanceof Map ? o.dict : null;
    if (!d || +R(d.get('FunctionType')) !== 2) return null;
    const c0 = (R(d.get('C0')) || [0]).map((x) => +R(x)), c1 = (R(d.get('C1')) || [1]).map((x) => +R(x)), N = +R(d.get('N')) || 1;
    return (inp) => { const t = clamp01(inp[0]); const f = Math.pow(t, N); return c0.map((v, i) => v + f * ((c1[i] == null ? 1 : c1[i]) - v)); };
  }
  async function fallbackCS(env, raw, res, depth) {
    const doc = env.doc, R = (v) => doc.resolve(v), v = R(raw);
    if (depth > 8) return CS_GRAY;
    const n = nm(v);
    if (n !== null) {
      if (n === 'DeviceGray' || n === 'G' || n === 'CalGray') return CS_GRAY;
      if (n === 'DeviceRGB' || n === 'RGB' || n === 'CalRGB') return CS_RGB;
      if (n === 'DeviceCMYK' || n === 'CMYK') return CS_CMYK;
      if (n === 'Pattern') return CS_PATTERN;
      const d = res instanceof Map ? R(res.get('ColorSpace')) : null;
      if (d instanceof Map && d.has(n)) return fallbackCS(env, d.get(n), res, depth + 1);
      return CS_GRAY;
    }
    if (!Array.isArray(v) || !v.length) return CS_GRAY;
    const fam = nm(R(v[0]));
    const PdfStream = P().PdfStream;
    switch (fam) {
      case 'DeviceGray': case 'CalGray': case 'G': return CS_GRAY;
      case 'DeviceRGB': case 'CalRGB': case 'RGB': return CS_RGB;
      case 'DeviceCMYK': case 'CMYK': return CS_CMYK;
      case 'ICCBased': { const s = R(v[1]); const N = s instanceof PdfStream ? +R(s.dict.get('N')) : 3; return N === 1 ? CS_GRAY : N === 4 ? CS_CMYK : CS_RGB; }
      case 'Lab': return labCS(R(v[1]), R);
      case 'Pattern': return mkCS('Pattern', 1, () => [0, 0, 0], { isPattern: true, base: v.length > 1 ? await fallbackCS(env, v[1], res, depth + 1) : null });
      case 'Indexed': case 'I': {
        const base = await fallbackCS(env, v[1], res, depth + 1), hival = Math.max(0, Math.min(255, (+R(v[2])) | 0));
        const look = R(v[3]);
        let bytes = new Uint8Array(0);
        if (look && look.bytes instanceof Uint8Array) bytes = look.bytes;
        else if (look instanceof PdfStream) { try { bytes = await decodeDoc(doc, look); } catch (e) { warn(env, 'Indexed lookup unreadable'); } }
        const nc = base.numComps || 1;
        return mkCS('Indexed', 1, (c) => {
          const i = Math.max(0, Math.min(hival, Math.round(c[0]) || 0)), comps = [];
          for (let k = 0; k < nc; k++) comps.push((bytes[i * nc + k] || 0) / 255);
          return base.toRgb(comps);
        }, { base, initialColor: () => [0], defaultDecode: (bpc) => [0, (1 << (bpc || 8)) - 1] });
      }
      case 'Separation': case 'DeviceN': {
        const names = fam === 'Separation' ? [nm(R(v[1]))] : (Array.isArray(R(v[1])) ? R(v[1]).map((x) => nm(R(x))) : ['?']);
        const nc = Math.max(1, names.length);
        const alt = await fallbackCS(env, v[2], res, depth + 1);
        let fn = null;
        const im = I();
        if (im && typeof im.fn === 'function') { try { fn = await im.fn(doc, v[3]); } catch (e) { fn = null; } }
        if (!fn) fn = simpleFn(doc, v[3]);
        return mkCS(fam, nc, (c) => {
          if (names[0] === 'None') return [255, 255, 255];
          if (fn) { try { const o = fn(c.slice(0, nc)); if (o && o.length >= alt.numComps) return alt.toRgb(o); } catch (e) { /* approximate below */ } }
          let t = 0; for (let k = 0; k < nc; k++) t = Math.max(t, clamp01(c[k] || 0));
          const g = (1 - t) * 255; return [g, g, g];
        }, { base: alt, initialColor: () => new Array(nc).fill(1), invisible: names[0] === 'None' && nc === 1 });
      }
    }
    return CS_GRAY;
  }

  // ---------- fallback fonts (BTFonts missing or failing) ----------
  const STD_NAMES = ('space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash ' +
    'zero one two three four five six seven eight nine colon semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z ' +
    'bracketleft backslash bracketright asciicircum underscore grave a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde').split(' ');
  const LATIN1_NAMES = ('nbspace exclamdown cent sterling currency yen brokenbar section dieresis copyright ordfeminine guillemotleft logicalnot sfthyphen registered macron ' +
    'degree plusminus twosuperior threesuperior acute mu paragraph periodcentered cedilla onesuperior ordmasculine guillemotright onequarter onehalf threequarters questiondown ' +
    'Agrave Aacute Acircumflex Atilde Adieresis Aring AE Ccedilla Egrave Eacute Ecircumflex Edieresis Igrave Iacute Icircumflex Idieresis ' +
    'Eth Ntilde Ograve Oacute Ocircumflex Otilde Odieresis multiply Oslash Ugrave Uacute Ucircumflex Udieresis Yacute Thorn germandbls ' +
    'agrave aacute acircumflex atilde adieresis aring ae ccedilla egrave eacute ecircumflex edieresis igrave iacute icircumflex idieresis ' +
    'eth ntilde ograve oacute ocircumflex otilde odieresis divide oslash ugrave uacute ucircumflex udieresis yacute thorn ydieresis').split(' ');
  const WIN_HI = { 128: 0x20AC, 130: 0x201A, 131: 0x0192, 132: 0x201E, 133: 0x2026, 134: 0x2020, 135: 0x2021, 136: 0x02C6, 137: 0x2030, 138: 0x0160, 139: 0x2039, 140: 0x0152, 142: 0x017D,
    145: 0x2018, 146: 0x2019, 147: 0x201C, 148: 0x201D, 149: 0x2022, 150: 0x2013, 151: 0x2014, 152: 0x02DC, 153: 0x2122, 154: 0x0161, 155: 0x203A, 156: 0x0153, 158: 0x017E, 159: 0x0178 };
  let GLYPH_UNI = null;
  function glyphUni(name, depth) {
    if (!name) return '';
    const fm = F();
    if (fm && typeof fm.glyphNameToUnicode === 'function') { try { const u = fm.glyphNameToUnicode(name); if (u) return u; } catch (e) { /* fall through */ } }
    if (!GLYPH_UNI) {
      GLYPH_UNI = new Map();
      STD_NAMES.forEach((n, i) => GLYPH_UNI.set(n, String.fromCharCode(32 + i)));
      LATIN1_NAMES.forEach((n, i) => { if (!GLYPH_UNI.has(n)) GLYPH_UNI.set(n, String.fromCharCode(0xA0 + i)); });
      const extra = { quoteright: 0x2019, quoteleft: 0x2018, quotedblleft: 0x201C, quotedblright: 0x201D, quotesinglbase: 0x201A, quotedblbase: 0x201E, bullet: 0x2022, endash: 0x2013,
        emdash: 0x2014, ellipsis: 0x2026, dagger: 0x2020, daggerdbl: 0x2021, perthousand: 0x2030, trademark: 0x2122, Euro: 0x20AC, florin: 0x0192, circumflex: 0x02C6, tilde: 0x02DC,
        Scaron: 0x0160, scaron: 0x0161, Zcaron: 0x017D, zcaron: 0x017E, OE: 0x0152, oe: 0x0153, Ydieresis: 0x0178, guilsinglleft: 0x2039, guilsinglright: 0x203A, fi: 0xFB01, fl: 0xFB02,
        ff: 0xFB00, ffi: 0xFB03, ffl: 0xFB04, minus: 0x2212, fraction: 0x2044, dotlessi: 0x0131, Lslash: 0x0141, lslash: 0x0142, ring: 0x02DA, caron: 0x02C7, breve: 0x02D8,
        dotaccent: 0x02D9, hungarumlaut: 0x02DD, ogonek: 0x02DB };
      for (const k in extra) GLYPH_UNI.set(k, String.fromCharCode(extra[k]));
    }
    const u = GLYPH_UNI.get(name);
    if (u) return u;
    const m = /^uni([0-9A-Fa-f]{4})/.exec(name) || /^u([0-9A-Fa-f]{4,6})$/.exec(name);
    if (m) { const cp = parseInt(m[1], 16); if (cp > 0 && cp < 0x110000 && !(cp >= 0xD800 && cp < 0xE000)) return String.fromCodePoint(cp); }
    const dot = name.indexOf('.');
    if (dot > 0 && (depth || 0) < 2) return glyphUni(name.slice(0, dot), (depth || 0) + 1);
    return '';
  }
  function parseToUnicode(bytes) {
    const s = latin1(bytes, 0, bytes.length), map = new Map();
    const clean = (h) => h.replace(/\s+/g, '');
    const hexStr = (h) => {
      h = clean(h); let out = '';
      if (h.length <= 2) return h ? String.fromCharCode(parseInt(h, 16)) : '';
      for (let i = 0; i + 3 < h.length; i += 4) out += String.fromCharCode(parseInt(h.substr(i, 4), 16));
      return out;
    };
    let m;
    const reChar = /beginbfchar([\s\S]*?)endbfchar/g;
    while ((m = reChar.exec(s))) {
      const re = /<([0-9A-Fa-f\s]*)>\s*(?:<([0-9A-Fa-f\s]*)>|\/([^\s<>[\]/]+))/g; let p;
      while ((p = re.exec(m[1]))) { const src = parseInt(clean(p[1]), 16); if (isFinite(src)) map.set(src, p[2] != null ? hexStr(p[2]) : glyphUni(p[3])); }
    }
    const reRange = /beginbfrange([\s\S]*?)endbfrange/g;
    while ((m = reRange.exec(s))) {
      const re = /<([0-9A-Fa-f\s]*)>\s*<([0-9A-Fa-f\s]*)>\s*(?:<([0-9A-Fa-f\s]*)>|\[([^\]]*)\])/g; let p;
      while ((p = re.exec(m[1]))) {
        const lo = parseInt(clean(p[1]), 16), hi = parseInt(clean(p[2]), 16);
        if (!(hi >= lo) || hi - lo > 65535) continue;
        if (p[3] != null) {
          const base = hexStr(p[3]); if (!base) continue;
          const head = base.slice(0, -1), last = base.charCodeAt(base.length - 1);
          for (let c = lo; c <= hi; c++) map.set(c, head + String.fromCharCode(last + (c - lo)));
        } else {
          const arr = p[4].match(/<[0-9A-Fa-f\s]*>/g) || [];
          arr.forEach((x, k) => { if (lo + k <= hi) map.set(lo + k, hexStr(x.slice(1, -1))); });
        }
      }
    }
    return map;
  }
  function cidWidths(w, R) {
    const m = new Map();
    if (!Array.isArray(w)) return m;
    for (let i = 0; i < w.length && m.size < 200000;) {
      const a = R(w[i]), b = R(w[i + 1]);
      if (Array.isArray(b)) { for (let k = 0; k < b.length && k < 65536; k++) { const v = R(b[k]); if (isNum(v)) m.set(a + k, v / 1000); } i += 2; }
      else { const c = R(w[i + 2]); if (isNum(a) && isNum(b) && isNum(c) && b >= a && b - a < 65536) for (let k = a; k <= b; k++) m.set(k, c / 1000); i += 3; }
    }
    return m;
  }
  function basicFont(reason) {
    const font = { subtype: 'Type1', baseFont: 'Helvetica', name: 'Helvetica', bold: false, italic: false, serif: false, monospace: false, symbolic: false,
      fallbackFamily: 'Helvetica, Arial, sans-serif', fallbackWeight: 'normal', fallbackStyle: 'normal', fontMatrix: [0.001, 0, 0, 0.001, 0, 0], vertical: false,
      embedded: false, warnings: reason ? [reason] : [], type3: null, getPath: () => null, _fallback: true };
    const uni = winAnsiTable();
    font.decode = (bytes) => {
      const out = [];
      for (let i = 0; i < bytes.length; i++) { const c = bytes[i]; out.push({ code: c, unicode: uni[c], width: stdWidth('Helvetica', uni[c]), isSpace: c === 32, gid: -1 }); }
      return out;
    };
    return font;
  }
  let WIN_TABLE = null;
  function winAnsiTable() {
    if (!WIN_TABLE) {
      WIN_TABLE = [];
      for (let c = 0; c < 256; c++) WIN_TABLE.push(c >= 32 && c < 127 ? String.fromCharCode(c) : c >= 160 ? String.fromCharCode(c) : WIN_HI[c] ? String.fromCharCode(WIN_HI[c]) : '');
    }
    return WIN_TABLE;
  }
  function stdWidth(fontName, ch) {
    if (!ch) return 0.5;
    try { const w = P().widthOf(ch, fontName, 1); return w > 0 ? w : 0.5; } catch (e) { return 0.5; }
  }
  async function fallbackFont(doc, raw, reason) {
    const R = (v) => doc.resolve(v), PdfStream = P().PdfStream;
    const d0 = R(raw), d = d0 instanceof Map ? d0 : new Map();
    const subtype = nm(R(d.get('Subtype'))) || 'Type1';
    const baseFont = nm(R(d.get('BaseFont'))) || (subtype === 'Type3' ? 'Type3' : 'Helvetica');
    const name = baseFont.replace(/^[A-Z]{6}\+/, '');
    let desc = R(d.get('FontDescriptor')), cid = null;
    if (subtype === 'Type0') {
      const df = R(d.get('DescendantFonts'));
      cid = R(Array.isArray(df) ? df[0] : df);
      if (!(cid instanceof Map)) cid = null; else desc = R(cid.get('FontDescriptor'));
    }
    if (!(desc instanceof Map)) desc = null;
    const flags = desc ? (+R(desc.get('Flags')) || 0) : 0;
    const bold = /bold|black|heavy|semibold|demibold/i.test(name) || !!(flags & 0x40000) || (desc ? +R(desc.get('FontWeight')) >= 600 : false);
    const italic = /italic|oblique/i.test(name) || !!(flags & 64) || (desc ? Math.abs(+R(desc.get('ItalicAngle')) || 0) > 0 : false);
    const monospace = /courier|mono|consol/i.test(name) || !!(flags & 1);
    const serif = !monospace && ((/times|serif|roman|georgia|garamond|minion|cambria|palatino|bookman|century/i.test(name) && !/sans/i.test(name)) || (!!(flags & 2) && !/sans|arial|helvetica|verdana|tahoma/i.test(name)));
    const std = monospace ? 'Courier' : serif ? (bold ? 'Times-Bold' : 'Times-Roman') : (bold ? 'Helvetica-Bold' : 'Helvetica');
    const font = { subtype, baseFont, name, bold, italic, serif, monospace, symbolic: !!(flags & 4),
      fallbackFamily: monospace ? '"Courier New", Courier, monospace' : serif ? '"Times New Roman", Times, serif' : 'Helvetica, Arial, sans-serif',
      fallbackWeight: bold ? 'bold' : 'normal', fallbackStyle: italic ? 'italic' : 'normal', fontMatrix: [0.001, 0, 0, 0.001, 0, 0], vertical: false,
      embedded: !!(desc && (desc.has('FontFile') || desc.has('FontFile2') || desc.has('FontFile3'))), warnings: reason ? [reason] : [], type3: null, getPath: () => null, _fallback: true };
    let toUni = null;
    const tu = R(d.get('ToUnicode'));
    if (tu instanceof PdfStream) { try { toUni = parseToUnicode(await decodeDoc(doc, tu)); } catch (e) { font.warnings.push('ToUnicode unreadable'); } }
    if (subtype === 'Type0') {
      const enc = nm(R(d.get('Encoding'))) || 'Identity-H';
      font.vertical = /-V$/.test(enc);
      const ucs2 = /UCS2|UTF16/.test(enc);
      const dw = cid ? +R(cid.get('DW')) : NaN, def = isFinite(dw) ? dw / 1000 : 1;
      const widths = cidWidths(cid ? R(cid.get('W')) : null, R);
      font.decode = (bytes) => {
        const out = [];
        for (let i = 0; i + 1 < bytes.length; i += 2) {
          const c = (bytes[i] << 8) | bytes[i + 1];
          let u = toUni ? toUni.get(c) : undefined;
          if (u === undefined) u = ucs2 && c ? String.fromCharCode(c) : '';
          const w = widths.get(c);
          out.push({ code: c, unicode: u, width: w === undefined ? def : w, isSpace: false, gid: c });
        }
        return out;
      };
      return font;
    }
    // simple fonts (Type1, TrueType, MMType1, Type3)
    const uni = winAnsiTable().slice(), names = new Array(256);
    const enc = R(d.get('Encoding'));
    if (enc instanceof Map) {
      const diffs = R(enc.get('Differences'));
      if (Array.isArray(diffs)) {
        let code = 0;
        for (const x of diffs) {
          const v = R(x);
          if (isNum(v)) code = v | 0;
          else { const n = nm(v); if (n !== null && code >= 0 && code < 256) { names[code] = n; uni[code] = glyphUni(n); } code++; }
        }
      }
    }
    const first = +R(d.get('FirstChar')) || 0, wArr = R(d.get('Widths'));
    const missing = desc ? (+R(desc.get('MissingWidth')) || 0) / 1000 : 0;
    let scale = 0.001;
    if (subtype === 'Type3') {
      const fmx = R(d.get('FontMatrix'));
      if (Array.isArray(fmx) && fmx.length >= 6 && fmx.every((x) => isNum(R(x)))) font.fontMatrix = fmx.slice(0, 6).map((x) => +R(x));
      scale = font.fontMatrix[0];
      const procs = R(d.get('CharProcs')), map = new Map();
      if (procs instanceof Map) for (let c = 0; c < 256; c++) if (names[c] && procs.has(names[c])) map.set(c, procs.get(names[c]));
      const res = R(d.get('Resources'));
      font.type3 = { charProcs: map, resources: res instanceof Map ? res : null };
    }
    const widthOf = (c) => {
      if (Array.isArray(wArr)) { const v = R(wArr[c - first]); if (isNum(v)) return v * scale; return subtype === 'Type3' ? 0 : missing; }
      return subtype === 'Type3' ? 0 : stdWidth(std, uni[c]);
    };
    const wcache = new Float64Array(256).fill(NaN);
    font.decode = (bytes) => {
      const out = [];
      for (let i = 0; i < bytes.length; i++) {
        const c = bytes[i];
        let w = wcache[c]; if (w !== w) w = wcache[c] = widthOf(c);
        let u = toUni ? toUni.get(c) : undefined;
        if (u === undefined) u = uni[c];
        out.push({ code: c, unicode: u, width: w, isSpace: c === 32, gid: -1 });
      }
      return out;
    };
    return font;
  }

  // ---------- caches, environment, resources ----------
  const DOCS = new WeakMap();
  const IMAGE_CACHE_BYTES = 160 * 1024 * 1024, LEX_CACHE_BYTES = 48 * 1024 * 1024;
  const MAX_FORM_DEPTH = 24, MAX_T3_DEPTH = 3, MAX_PATTERN_DEPTH = 4, MAX_STACK = 2048;
  const NO_RES = { none: true };
  function docCache(doc) {
    let c = DOCS.get(doc);
    if (!c) {
      c = { fonts: new WeakMap(), lexed: new WeakMap(), lexedBytes: 0, cs: new WeakMap(), shadings: new WeakMap(), images: new Map(), imageBytes: 0, inline: new WeakMap(), devCS: null };
      DOCS.set(doc, c);
    }
    return c;
  }
  async function decodeDoc(doc, stream, onWarn) { // BTPdf filters first; BTPdfImage adds LZW/RunLength and recovery
    try { return await P().decodeStream(stream, (v) => doc.resolve(v)); } catch (e) {
      const im = I();
      if (im && typeof im.decodeStreamEx === 'function') {
        const r = await im.decodeStreamEx(doc, stream);
        if (r && r.data && !r.codec) {
          if (onWarn) {
            if (r.warnings && r.warnings.length) r.warnings.slice(0, 3).forEach((w) => onWarn(String(w)));
            else if (!(e && e.code === 'UNSUPPORTED_FILTER') && !r.data.length) onWarn(String(e && e.message));
          }
          return r.data;
        }
      }
      throw e;
    }
  }
  async function streamBytesEnv(env, s) {
    try { return await decodeDoc(env.doc, s, (m) => warn(env, 'Content stream: ' + m)); } catch (e) { warn(env, 'A content stream could not be decoded (' + (e && e.message) + ')'); return new Uint8Array(0); }
  }
  function streamOps(env, s) {
    const dc = env.dc, c = dc.lexed.get(s);
    if (c && c.data === s.data) return c.p;
    const p = streamBytesEnv(env, s).then(lexContent);
    if (dc.lexedBytes < LEX_CACHE_BYTES) { dc.lexed.set(s, { data: s.data, p }); dc.lexedBytes += (s.data && s.data.length) || 0; }
    return p;
  }
  function toMatrix(v) { return Array.isArray(v) && v.length >= 6 && v.slice(0, 6).every(isNum) ? v.slice(0, 6) : null; }
  function toRect(v) {
    if (!Array.isArray(v) || v.length < 4 || !v.slice(0, 4).every(isNum)) return null;
    return [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.max(v[0], v[2]), Math.max(v[1], v[3])];
  }
  class ResCtx {
    constructor(env, res) { this.env = env; this.res = res; this.fonts = new Map(); this.xobjs = new Map(); this.cs = new Map(); this.pats = new Map(); this.shs = new Map(); this.gss = new Map(); }
    lookup(cat, name) {
      if (!this.res) return undefined;
      const d = this.env.doc.resolve(this.res.get(cat));
      return d instanceof Map ? d.get(name) : undefined;
    }
  }
  function makeEnv(doc, pageIndex, o) {
    const env = {
      doc, pageIndex, mode: o.mode, intent: o.intent === 'print' ? 'print' : 'display', warnings: o.warnings || [], warnSet: new Set(), dc: docCache(doc),
      rcs: new Map(), images: new Map(), inlines: new Map(), forms: new Map(), t3ops: new Map(), t3done: new Set(),
      budget: o.maxOps > 0 ? o.maxOps : 6000000, aborted: false, oc: null, cs: null, patternDepth: 0,
      wantFonts: o.mode !== 'images', wantImages: o.mode !== 'text', wantPaint: o.mode === 'render',
      createCanvas: o.createCanvas || null, Path2D: o.Path2D !== undefined ? o.Path2D : (typeof Path2D !== 'undefined' ? Path2D : null), basic: null,
      darken: 0.35 * (o.darken === undefined || o.darken === true ? 1 : +o.darken || 0), snap: o.snap !== false, crisp: !!o.crisp, minLine: o.minLine > 0 && o.minLine <= 4 ? +o.minLine : 0,
    };
    env.rc = (res) => { const k = res instanceof Map ? res : null; let r = env.rcs.get(k); if (!r) { r = new ResCtx(env, k); env.rcs.set(k, r); } return r; };
    env.ocVisible = (x) => ocVisible(env, x);
    env.basicFont = () => env.basic || (env.basic = basicFont('No font selected; using a fallback font'));
    return env;
  }
  function loadCS(env, raw, res) {
    const obj = env.doc.resolve(raw), dc = env.dc, key = obj && typeof obj === 'object' ? obj : null;
    if (key) { const c = dc.cs.get(key); if (c) return c; }
    const p = (async () => {
      const im = I();
      if (im && typeof im.colorSpace === 'function') {
        try { const cs = await im.colorSpace(env.doc, raw, res); if (cs && typeof cs.toRgb === 'function') return cs; } catch (e) { warn(env, 'Colour space: ' + (e && e.message)); }
      }
      return fallbackCS(env, raw, res, 0);
    })();
    if (key) dc.cs.set(key, p);
    return p;
  }
  async function deviceSpaces(env) {
    const dc = env.dc;
    if (!dc.devCS) {
      dc.devCS = (async () => {
        const N = P().N;
        const l = await Promise.all(['DeviceGray', 'DeviceRGB', 'DeviceCMYK', 'Pattern'].map((n) => loadCS(env, N(n), null).catch(() => null)));
        return { gray: l[0] || CS_GRAY, rgb: l[1] || CS_RGB, cmyk: l[2] || CS_CMYK, pattern: l[3] && l[3].isPattern ? l[3] : CS_PATTERN };
      })();
    }
    env.cs = await dc.devCS;
  }
  function imgBytes(img) { return img ? (img.width * img.height * (img.kind === 'mask' ? 1 : 4)) || 0 : 0; }
  function unsupportedImage(d, R, reason) {
    const g = (a, b) => R(d && d.has(a) ? d.get(a) : d ? d.get(b) : null);
    return { width: +g('Width', 'W') || 0, height: +g('Height', 'H') || 0, kind: 'unsupported', interpolate: false, reason };
  }
  async function decodeImageSafe(env, src, res, inline) {
    const im = I(), R = (v) => env.doc.resolve(v);
    if (!im || typeof im.decodeImage !== 'function') return unsupportedImage(src.dict, R, 'BTPdfImage not loaded');
    try {
      const r = await im.decodeImage(env.doc, src, { resources: res, inline: !!inline });
      if (r && r.kind) { if (r.kind === 'unsupported') warn(env, 'Image not drawn: ' + (r.reason || 'unsupported')); return r; }
    } catch (e) { warn(env, 'Image decode failed: ' + (e && e.message)); }
    return unsupportedImage(src.dict, R, 'decode failed');
  }
  async function loadImageCached(env, s, res) {
    const dc = env.dc, hit = dc.images.get(s);
    if (hit) { dc.images.delete(s); dc.images.set(s, hit); return hit.img; }
    const img = await decodeImageSafe(env, s, res, false);
    const size = imgBytes(img);
    if (size < IMAGE_CACHE_BYTES / 4 && !dc.images.has(s)) {
      dc.images.set(s, { img, size }); dc.imageBytes += size;
      for (const [k, v] of dc.images) { if (dc.imageBytes <= IMAGE_CACHE_BYTES) break; dc.images.delete(k); dc.imageBytes -= v.size; }
    }
    return img;
  }
  async function shadingSafe(env, raw, res) {
    const im = I(), R = (v) => env.doc.resolve(v);
    if (im && typeof im.shading === 'function') {
      try { const s = await im.shading(env.doc, raw, res); if (s) return s; } catch (e) { warn(env, 'Shading failed: ' + (e && e.message)); }
    }
    const obj = R(raw), d = obj && obj.dict instanceof Map ? obj.dict : obj;
    const type = d instanceof Map ? +R(d.get('ShadingType')) || 0 : 0;
    return { type, approx: [190, 190, 190], background: null, bbox: null, coords: null, domain: [0, 1], extend: [false, false], colorAt: null, _fallback: true };
  }
  async function createFont(doc, raw, dict) {
    const fm = F();
    let font = null, reason = 'BTFonts not loaded: drawn with a fallback font';
    if (fm && typeof fm.load === 'function') {
      try { font = await fm.load(doc, raw, { decode: (s) => decodeDoc(doc, s) }); reason = 'BTFonts.load returned no usable font'; } catch (e) { font = null; reason = 'BTFonts.load failed: ' + (e && e.message); }
    }
    if (font && typeof font.decode === 'function') return font;
    try { return await fallbackFont(doc, dict || raw, reason); } catch (e) { return basicFont(reason); }
  }

  // ---------- optional content ----------
  function ocState(env) {
    if (env.oc) return env.oc;
    const doc = env.doc, R = (v) => doc.resolve(v), st = { off: new Set() };
    try {
      const cat = R(doc.catalogRef), ocp = cat instanceof Map ? R(cat.get('OCProperties')) : null;
      if (ocp instanceof Map) {
        const list = (v) => { v = R(v); return Array.isArray(v) ? v.map(R).filter((x) => x instanceof Map) : []; };
        const all = list(ocp.get('OCGs')), d = R(ocp.get('D'));
        if (d instanceof Map) {
          if (nm(R(d.get('BaseState'))) === 'OFF') { for (const g of all) st.off.add(g); for (const g of list(d.get('ON'))) st.off.delete(g); }
          else for (const g of list(d.get('OFF'))) st.off.add(g);
        }
        if (env.intent === 'print') {
          for (const g of all) {
            const u = R(g.get('Usage')), pr = u instanceof Map ? R(u.get('Print')) : null, ps = pr instanceof Map ? nm(R(pr.get('PrintState'))) : null;
            if (ps === 'OFF') st.off.add(g); else if (ps === 'ON') st.off.delete(g);
          }
        }
      }
    } catch (e) { warn(env, 'Optional content: ' + (e && e.message)); }
    env.oc = st;
    return st;
  }
  function ocVisible(env, x) {
    const R = (v) => env.doc.resolve(v), d = R(x);
    if (!(d instanceof Map)) return true;
    const st = ocState(env);
    if (nm(R(d.get('Type'))) !== 'OCMD') return !st.off.has(d);
    const ev = (e, k) => {
      if (k > 20) return true;
      e = R(e);
      if (e instanceof Map) return !st.off.has(e);
      if (!Array.isArray(e) || !e.length) return true;
      const op = nm(R(e[0])), args = e.slice(1);
      if (op === 'Not') return !ev(args[0], k + 1);
      if (op === 'And') return args.every((a) => ev(a, k + 1));
      if (op === 'Or') return args.some((a) => ev(a, k + 1));
      return true;
    };
    const ve = R(d.get('VE'));
    if (Array.isArray(ve)) return ev(ve, 0);
    let groups = R(d.get('OCGs'));
    groups = (Array.isArray(groups) ? groups.map(R) : [groups]).filter((g) => g instanceof Map);
    if (!groups.length) return true;
    const on = groups.map((g) => !st.off.has(g));
    switch (nm(R(d.get('P'))) || 'AnyOn') {
      case 'AllOn': return on.every(Boolean);
      case 'AnyOff': return on.some((v) => !v);
      case 'AllOff': return on.every((v) => !v);
      default: return on.some(Boolean);
    }
  }

  // ---------- preload pass (async) ----------
  class Preloader {
    constructor(env) { this.env = env; this.pending = new Set(); this.scheduled = new Map(); }
    track(p) {
      if (!p || typeof p.then !== 'function') return;
      const q = p.then(null, (e) => warn(this.env, 'Load error: ' + ((e && e.message) || e)));
      this.pending.add(q);
      q.then(() => this.pending.delete(q));
    }
    async drain() { for (let g = 0; this.pending.size && g < 100000; g++) await Promise.all(Array.from(this.pending)); }
    memo(map, key, fn) {
      if (map.has(key)) return null;
      const p = Promise.resolve().then(fn).then((v) => { map.set(key, v || null); return v; }, (e) => { map.set(key, null); throw e; });
      map.set(key, p);
      return p;
    }
    schedule(stream, ops, res, depth) {
      if (depth > MAX_FORM_DEPTH) { warn(this.env, 'Content nested too deeply; inner content skipped'); return; }
      let s = this.scheduled.get(stream);
      if (!s) { s = new Set(); this.scheduled.set(stream, s); }
      const key = res || NO_RES;
      if (s.has(key)) return;
      s.add(key);
      this.content(ops, res, depth);
    }
    content(ops, res, depth) {
      const env = this.env, rc = env.rc(res), PdfName = P().PdfName;
      for (let i = 0; i < ops.length; i++) {
        const o = ops[i], a = o.args, last = a.length ? a[a.length - 1] : null;
        switch (o.op) {
          case 'Tf': if (env.wantFonts && a[0] instanceof PdfName) this.track(this.font(rc, a[0].name, depth)); break;
          case 'gs': if (last instanceof PdfName) this.track(this.extGState(rc, last.name, depth)); break;
          case 'Do': if (last instanceof PdfName) this.track(this.xobject(rc, last.name, depth)); break;
          case 'cs': case 'CS': if (last instanceof PdfName && !DEVICE_CS[last.name]) this.track(this.colorSpace(rc, last.name)); break;
          case 'scn': case 'SCN': if (env.wantPaint && last instanceof PdfName) this.track(this.pattern(rc, last.name, depth)); break;
          case 'sh': if (env.wantPaint && last instanceof PdfName) this.track(this.shading(rc, last.name)); break;
          case 'BI': if (env.wantImages) this.track(this.inline(o, rc.res)); break;
        }
      }
    }
    font(rc, name, depth) {
      return this.memo(rc.fonts, name, () => {
        const raw = rc.lookup('Font', name);
        if (raw === undefined) { warn(this.env, 'Font /' + name + ' is missing from the resources'); return null; }
        return this.loadFont(raw, rc.res, depth);
      });
    }
    async loadFont(raw, res, depth) {
      const env = this.env, dc = env.dc, dict = env.doc.resolve(raw);
      let font;
      if (dict instanceof Map) {
        let p = dc.fonts.get(dict);
        if (!p) { p = createFont(env.doc, raw, dict); dc.fonts.set(dict, p); }
        font = await p;
      } else font = await createFont(env.doc, raw, null);
      if (font && font.warnings && font.warnings.length) warn(env, 'Font ' + (font.name || font.baseFont || '?') + ': ' + font.warnings.slice(0, 3).join('; '));
      if (font && font.type3 && env.wantPaint) this.type3(font, res, depth);
      return font;
    }
    type3(font, res, depth) {
      const env = this.env, t3 = font.type3;
      if (env.t3done.has(font) || depth > MAX_FORM_DEPTH || !t3 || !t3.charProcs || typeof t3.charProcs.values !== 'function') return;
      env.t3done.add(font);
      const res3 = t3.resources instanceof Map ? t3.resources : res, PdfStream = P().PdfStream;
      for (const proc of t3.charProcs.values()) {
        const s = env.doc.resolve(proc);
        if (!(s instanceof PdfStream) || env.t3ops.has(s)) continue;
        env.t3ops.set(s, null);
        this.track(streamOps(env, s).then((ops) => { env.t3ops.set(s, ops); this.schedule(s, ops, res3, depth + 1); }));
      }
    }
    extGState(rc, name, depth) {
      return this.memo(rc.gss, name, async () => {
        const env = this.env, R = (v) => env.doc.resolve(v), d = R(rc.lookup('ExtGState', name));
        if (!(d instanceof Map)) { warn(env, 'ExtGState /' + name + ' is missing'); return null; }
        const e = { dict: d, font: null, fontSize: 0, smask: null };
        const f = R(d.get('Font'));
        if (env.wantFonts && Array.isArray(f) && f.length >= 2) { e.font = await this.loadFont(f[0], rc.res, depth); e.fontSize = +R(f[1]) || 0; }
        const sm = R(d.get('SMask'));
        if (env.wantPaint && sm instanceof Map) {
          try { e.smask = await this.softMask(sm, rc.res, depth); } catch (err) { warn(env, 'Soft mask: ' + ((err && err.message) || err)); }
        }
        return e;
      });
    }
    // ExtGState /SMask: the mask group (Form XObject), luminosity or alpha, backdrop /BC (in the group's colour
    // space) and transfer function /TR, ready for the synchronous interpreter
    async softMask(sm, res, depth) {
      const env = this.env, R = (v) => env.doc.resolve(v), PdfStream = P().PdfStream;
      const g = R(sm.get('G'));
      if (!(g instanceof PdfStream)) return null;
      const group = await this.formEntry(g, res, depth);
      if (!group) return null;
      const luminosity = nm(R(sm.get('S'))) !== 'Alpha';
      let bc = null;
      const bcv = R(sm.get('BC')), grp = R(g.dict.get('Group'));
      if (luminosity && Array.isArray(bcv) && bcv.length) {
        const comps = bcv.map((x) => +R(x) || 0);
        let cs = null;
        const csObj = grp instanceof Map ? grp.get('CS') : null;
        if (csObj != null) { try { cs = await loadCS(env, csObj, res); } catch (err) { cs = null; } }
        if (!cs) cs = comps.length >= 4 ? env.cs.cmyk : comps.length === 3 ? env.cs.rgb : env.cs.gray;
        try { const c = cs.toRgb(comps); bc = [c[0], c[1], c[2]]; } catch (err) { bc = null; }
      }
      let tr = null;
      const trv = R(sm.get('TR')), im = I();
      if (trv != null && nm(trv) !== 'Identity' && im && typeof im.fn === 'function') {
        try {
          const fn = await im.fn(env.doc, sm.get('TR'));
          tr = new Uint8Array(256);
          for (let i = 0; i < 256; i++) { const o = fn([i / 255]); tr[i] = c255(255 * clamp01(o && o.length ? o[0] : i / 255)); }
        } catch (err) { tr = null; warn(env, 'Soft mask transfer function ignored'); }
      }
      return { group, luminosity, bc, tr };
    }
    xobject(rc, name, depth) {
      return this.memo(rc.xobjs, name, async () => {
        const env = this.env, R = (v) => env.doc.resolve(v), s = R(rc.lookup('XObject', name));
        if (!(s instanceof P().PdfStream)) { warn(env, 'XObject /' + name + ' is missing'); return null; }
        const st = nm(R(s.dict.get('Subtype'))), oc = s.dict.has('OC') ? s.dict.get('OC') : null;
        if (st === 'Image') return { type: 'image', stream: s, oc, image: env.wantImages ? await this.image(s, rc.res) : null };
        if (st === 'Form') { const e = await this.formEntry(s, rc.res, depth); return e ? Object.assign({}, e, { oc }) : null; }
        return { type: st === 'PS' ? 'ps' : 'other', oc };
      });
    }
    formEntry(s, parentRes, depth) {
      const env = this.env, R = (v) => env.doc.resolve(v);
      const own = R(s.dict.get('Resources')), res = own instanceof Map ? own : parentRes;
      let byRes = env.forms.get(s);
      if (!byRes) { byRes = new Map(); env.forms.set(s, byRes); }
      const key = res || NO_RES;
      let p = byRes.get(key);
      if (!p) {
        p = streamOps(env, s).then((ops) => {
          const e = { type: 'form', stream: s, ops, res, matrix: toMatrix(R(s.dict.get('Matrix'))) || IDENT, bbox: toRect(R(s.dict.get('BBox'))), group: R(s.dict.get('Group')) || null };
          this.schedule(s, ops, res, depth + 1);
          return e;
        });
        byRes.set(key, p);
      }
      return p;
    }
    image(s, res) {
      const env = this.env;
      let p = env.images.get(s);
      if (!p) { p = loadImageCached(env, s, res); env.images.set(s, p); }
      return p;
    }
    inline(o, res) {
      const env = this.env;
      if (env.inlines.has(o)) return null;
      env.inlines.set(o, null);
      let p = env.dc.inline.get(o);
      if (!p) { p = decodeImageSafe(env, { dict: o.dict, data: o.data }, res, true); env.dc.inline.set(o, p); }
      return p.then((img) => { env.inlines.set(o, img); });
    }
    colorSpace(rc, name) {
      return this.memo(rc.cs, name, () => {
        const raw = rc.lookup('ColorSpace', name);
        if (raw === undefined) { warn(this.env, 'Colour space /' + name + ' is missing'); return null; }
        return loadCS(this.env, raw, rc.res);
      });
    }
    pattern(rc, name, depth) {
      return this.memo(rc.pats, name, async () => {
        const env = this.env, R = (v) => env.doc.resolve(v), PdfStream = P().PdfStream;
        const obj = R(rc.lookup('Pattern', name)), dict = obj instanceof PdfStream ? obj.dict : obj instanceof Map ? obj : null;
        if (!dict) { warn(env, 'Pattern /' + name + ' is missing'); return null; }
        const type = +R(dict.get('PatternType')), matrix = toMatrix(R(dict.get('Matrix'))) || IDENT;
        if (type === 2) return { patternType: 2, matrix, shading: await this.loadShading(dict.get('Shading'), rc.res) };
        if (type === 1 && obj instanceof PdfStream) {
          const ops = await streamOps(env, obj), own = R(dict.get('Resources')), res = own instanceof Map ? own : rc.res;
          const e = { patternType: 1, matrix, ops, res, rc: env.rc(res), stream: obj, paintType: +R(dict.get('PaintType')) === 2 ? 2 : 1,
            bbox: toRect(R(dict.get('BBox'))), xstep: +R(dict.get('XStep')) || 0, ystep: +R(dict.get('YStep')) || 0 };
          this.schedule(obj, ops, res, depth + 1);
          return e;
        }
        warn(env, 'Unsupported pattern type ' + type);
        return null;
      });
    }
    shading(rc, name) {
      return this.memo(rc.shs, name, () => {
        const raw = rc.lookup('Shading', name);
        if (raw === undefined) { warn(this.env, 'Shading /' + name + ' is missing'); return null; }
        return this.loadShading(raw, rc.res);
      });
    }
    loadShading(raw, res) {
      const env = this.env, obj = env.doc.resolve(raw);
      if (!obj || typeof obj !== 'object') return Promise.resolve(null);
      let p = env.dc.shadings.get(obj);
      if (!p) { p = shadingSafe(env, raw, res); env.dc.shadings.set(obj, p); }
      return p;
    }
  }

  // ---------- interpreter (sync) ----------
  const BLACK = Object.freeze([0, 0, 0]);
  const BLEND = { Normal: 'source-over', Compatible: 'source-over', Multiply: 'multiply', Screen: 'screen', Overlay: 'overlay', Darken: 'darken', Lighten: 'lighten',
    ColorDodge: 'color-dodge', ColorBurn: 'color-burn', HardLight: 'hard-light', SoftLight: 'soft-light', Difference: 'difference', Exclusion: 'exclusion',
    Hue: 'hue', Saturation: 'saturation', Color: 'color', Luminosity: 'luminosity' };
  function nums(a, k) { const n = a.length; if (n < k) return false; for (let i = n - k; i < n; i++) if (typeof a[i] !== 'number' || !isFinite(a[i])) return false; return true; }
  function num1(a) { const v = a[a.length - 1]; return typeof v === 'number' && isFinite(v) ? v : null; }

  class GState {
    constructor(cs) {
      this.ctm = IDENT; this.lineWidth = 1; this.lineCap = 0; this.lineJoin = 0; this.miterLimit = 10; this.dash = EMPTY; this.dashPhase = 0;
      this.fillCS = cs ? cs.gray : CS_GRAY; this.strokeCS = this.fillCS; this.fillColor = BLACK; this.strokeColor = BLACK; this.fillCss = '#000000'; this.strokeCss = '#000000';
      this.fillPat = null; this.strokePat = null; this.fillAlpha = 1; this.strokeAlpha = 1; this.blend = 'source-over';
      this.fillNone = false; this.strokeNone = false; // Separation/DeviceN /None: paint nothing
      this.font = null; this.fontSize = 0; this.charSpacing = 0; this.wordSpacing = 0; this.hScale = 1; this.leading = 0; this.render = 0; this.rise = 0;
    }
    clone() {
      const g = new GState(null);
      g.ctm = this.ctm; g.lineWidth = this.lineWidth; g.lineCap = this.lineCap; g.lineJoin = this.lineJoin; g.miterLimit = this.miterLimit; g.dash = this.dash; g.dashPhase = this.dashPhase;
      g.fillCS = this.fillCS; g.strokeCS = this.strokeCS; g.fillColor = this.fillColor; g.strokeColor = this.strokeColor; g.fillCss = this.fillCss; g.strokeCss = this.strokeCss;
      g.fillPat = this.fillPat; g.strokePat = this.strokePat; g.fillAlpha = this.fillAlpha; g.strokeAlpha = this.strokeAlpha; g.blend = this.blend;
      g.fillNone = this.fillNone; g.strokeNone = this.strokeNone;
      g.font = this.font; g.fontSize = this.fontSize; g.charSpacing = this.charSpacing; g.wordSpacing = this.wordSpacing; g.hScale = this.hScale; g.leading = this.leading;
      g.render = this.render; g.rise = this.rise;
      return g;
    }
  }

  class Interp {
    constructor(env, dev, ctm) {
      this.env = env; this.dev = dev;
      this.gs = new GState(env.cs); this.gs.ctm = ctm || IDENT;
      this.stack = []; this.floor = 0; this.overflow = 0;
      this.path = []; this.cx = 0; this.cy = 0; this.sx = 0; this.sy = 0; this.clipRule = 0;
      this.tm = [1, 0, 0, 1, 0, 0]; this.tlm = [1, 0, 0, 1, 0, 0]; this.trm = [0, 0, 0, 0, 0, 0];
      this.hidden = 0; this.mc = []; this.mcFloor = 0; this.compat = 0;
      this.forms = []; this.t3depth = 0; this.noColor = false; this.baseCtm = this.gs.ctm;
      this.layers = []; // active soft-mask layers: {depth (q level that set the mask), token}
      const p = P(); this.PdfName = p.PdfName; this.PdfString = p.PdfString; this.PdfStream = p.PdfStream;
    }
    runOps(ops, rc, baseCtm) {
      const env = this.env;
      const saveBase = this.baseCtm, saveFloor = this.floor, saveOverflow = this.overflow, saveMc = this.mcFloor;
      this.baseCtm = baseCtm || this.gs.ctm; this.floor = this.stack.length; this.overflow = 0; this.mcFloor = this.mc.length;
      this.path.length = 0; this.clipRule = 0;
      for (let i = 0, n = ops.length; i < n; i++) {
        if (env.aborted) break;
        if (--env.budget < 0) { env.aborted = true; warn(env, 'Operator limit reached: the rest of the page was not drawn'); break; }
        const o = ops[i];
        try { this.exec(o, rc); } catch (e) { warn(env, 'Error in operator ' + o.op + ': ' + ((e && e.message) || e)); }
      }
      while (this.stack.length > this.floor) this.restore();
      while (this.layers.length && this.layers[this.layers.length - 1].depth >= this.floor) this.endLayer(); // masks set in this stream
      while (this.mc.length > this.mcFloor) { if (this.mc.pop()) this.hidden--; }
      this.baseCtm = saveBase; this.floor = saveFloor; this.overflow = saveOverflow; this.mcFloor = saveMc;
      this.path.length = 0; this.clipRule = 0;
    }
    save(force) {
      if (!force && this.stack.length >= MAX_STACK) { this.overflow++; return; }
      this.stack.push(this.gs); this.gs = this.gs.clone(); this.dev.save();
    }
    restore(force) { // force: undo our own save(true) (Form/Type3), never consume skipped q's
      if (this.overflow && !force) { this.overflow--; return; }
      if (this.stack.length <= this.floor) return; // unbalanced Q
      // a soft mask belongs to the graphics state being discarded: composite its layer while the clips of this
      // level are still in effect on the parent canvas
      while (this.layers.length && this.layers[this.layers.length - 1].depth >= this.stack.length) this.endLayer();
      this.gs = this.stack.pop(); this.dev.restore();
    }
    setSMask(e) {
      const depth = this.stack.length, top = this.layers[this.layers.length - 1];
      if (top && top.depth === depth) this.endLayer(); // replaces a mask set at this level
      if (!e || !e.smask || !this.dev.beginSMask || this.hidden) return;
      const token = this.dev.beginSMask(this, e.smask, this.gs);
      if (token) this.layers.push({ depth, token });
    }
    pushLayer(token) { this.layers.push({ depth: this.stack.length, token }); } // a mask layer owned by this graphics state
    endLayer() {
      const l = this.layers.pop();
      if (l && this.dev.endSMask) { try { this.dev.endSMask(this, l.token); } catch (e) { warn(this.env, 'Soft mask failed: ' + ((e && e.message) || e)); } }
    }
    exec(o, rc) {
      const a = o.args, n = a.length, gs = this.gs;
      switch (o.op) {
        // path construction
        case 'm': if (nums(a, 2)) { const x = a[n - 2], y = a[n - 1]; this.path.push(0, x, y); this.cx = this.sx = x; this.cy = this.sy = y; } return;
        case 'l': if (nums(a, 2)) { const x = a[n - 2], y = a[n - 1]; this.path.push(1, x, y); this.cx = x; this.cy = y; } return;
        case 'c': if (nums(a, 6)) { const k = n - 6; this.path.push(2, a[k], a[k + 1], a[k + 2], a[k + 3], a[k + 4], a[k + 5]); this.cx = a[k + 4]; this.cy = a[k + 5]; } return;
        case 're': if (nums(a, 4)) { const k = n - 4; this.path.push(4, a[k], a[k + 1], a[k + 2], a[k + 3]); this.cx = this.sx = a[k]; this.cy = this.sy = a[k + 1]; } return;
        case 'h': if (this.path.length) { this.path.push(3); this.cx = this.sx; this.cy = this.sy; } return;
        case 'v': if (nums(a, 4)) { const k = n - 4; this.path.push(2, this.cx, this.cy, a[k], a[k + 1], a[k + 2], a[k + 3]); this.cx = a[k + 2]; this.cy = a[k + 3]; } return;
        case 'y': if (nums(a, 4)) { const k = n - 4; this.path.push(2, a[k], a[k + 1], a[k + 2], a[k + 3], a[k + 2], a[k + 3]); this.cx = a[k + 2]; this.cy = a[k + 3]; } return;
        // painting
        case 'f': case 'F': this.paint(1, false); return;
        case 'S': this.paint(0, true); return;
        case 'n': this.paint(0, false); return;
        case 'W': this.clipRule = 1; return;
        case 'W*': this.clipRule = 2; return;
        case 'f*': this.paint(2, false); return;
        case 'B': this.paint(1, true); return;
        case 'B*': this.paint(2, true); return;
        case 's': this.closePath(); this.paint(0, true); return;
        case 'b': this.closePath(); this.paint(1, true); return;
        case 'b*': this.closePath(); this.paint(2, true); return;
        // graphics state
        case 'q': this.save(false); return;
        case 'Q': this.restore(); return;
        case 'cm': if (nums(a, 6)) { const k = n - 6; gs.ctm = mul([a[k], a[k + 1], a[k + 2], a[k + 3], a[k + 4], a[k + 5]], gs.ctm); } return;
        case 'w': { const v = num1(a); if (v !== null) gs.lineWidth = Math.abs(v); return; }
        case 'J': { const v = num1(a); if (v !== null) gs.lineCap = Math.max(0, Math.min(2, v | 0)); return; }
        case 'j': { const v = num1(a); if (v !== null) gs.lineJoin = Math.max(0, Math.min(2, v | 0)); return; }
        case 'M': { const v = num1(a); if (v !== null && v > 0) gs.miterLimit = Math.max(1, v); return; }
        case 'd': if (n >= 2) this.setDash(a[n - 2], a[n - 1]); return;
        case 'gs': this.extGState(a, rc); return;
        case 'ri': case 'i': return;
        // colour
        case 'g': case 'G': { const v = num1(a); if (v === null || this.noColor) return; const c = clamp01(v) * 255; this.setRgb(o.op === 'g', this.env.cs.gray, [c, c, c]); return; }
        case 'rg': case 'RG': if (nums(a, 3) && !this.noColor) this.setRgb(o.op === 'rg', this.env.cs.rgb, [clamp01(a[n - 3]) * 255, clamp01(a[n - 2]) * 255, clamp01(a[n - 1]) * 255]); return;
        case 'k': case 'K': if (nums(a, 4) && !this.noColor) { const cs = this.env.cs.cmyk; this.setRgb(o.op === 'k', cs, this.toRgb(cs, a.slice(n - 4))); } return;
        case 'cs': case 'CS': if (!this.noColor) this.setColorSpace(o.op === 'cs', a[n - 1], rc); return;
        case 'sc': case 'scn': case 'SC': case 'SCN': if (!this.noColor) this.setColor(o.op === 'sc' || o.op === 'scn', a, rc); return;
        // text
        case 'BT': { const t = this.tm, l = this.tlm; t[0] = l[0] = 1; t[1] = l[1] = 0; t[2] = l[2] = 0; t[3] = l[3] = 1; t[4] = l[4] = 0; t[5] = l[5] = 0; this.dev.beginText(this); return; }
        case 'ET': this.dev.endText(this, gs); return;
        case 'Tf': this.setFont(a, rc); return;
        case 'Tj': { const s = a[n - 1]; if (s instanceof this.PdfString) this.show(s, rc); return; }
        case 'TJ': this.showTJ(a[n - 1], rc); return;
        case 'Td': if (nums(a, 2)) this.td(a[n - 2], a[n - 1]); return;
        case 'TD': if (nums(a, 2)) { gs.leading = -a[n - 1]; this.td(a[n - 2], a[n - 1]); } return;
        case 'Tm': if (nums(a, 6)) { const k = n - 6; for (let i = 0; i < 6; i++) { this.tm[i] = a[k + i]; this.tlm[i] = a[k + i]; } } return;
        case 'T*': this.td(0, -gs.leading); return;
        case 'Tc': { const v = num1(a); if (v !== null) gs.charSpacing = v; return; }
        case 'Tw': { const v = num1(a); if (v !== null) gs.wordSpacing = v; return; }
        case 'Tz': { const v = num1(a); if (v !== null) gs.hScale = v / 100; return; }
        case 'TL': { const v = num1(a); if (v !== null) gs.leading = v; return; }
        case 'Tr': { const v = num1(a); if (v !== null) gs.render = Math.max(0, Math.min(7, v | 0)); return; }
        case 'Ts': { const v = num1(a); if (v !== null) gs.rise = v; return; }
        case "'": { this.td(0, -gs.leading); const s = a[n - 1]; if (s instanceof this.PdfString) this.show(s, rc); return; }
        case '"': {
          if (n >= 3 && isNum(a[n - 3]) && isNum(a[n - 2])) { gs.wordSpacing = a[n - 3]; gs.charSpacing = a[n - 2]; }
          this.td(0, -gs.leading); const s = a[n - 1]; if (s instanceof this.PdfString) this.show(s, rc); return;
        }
        case 'd0': return;
        case 'd1': if (this.t3depth) this.noColor = true; return;
        // XObjects, images, shadings
        case 'Do': this.doXObject(a[n - 1], rc); return;
        case 'BI': this.inlineImage(o); return;
        case 'sh': this.shadingFill(a[n - 1], rc); return;
        // marked content and compatibility
        case 'BMC': this.mc.push(false); return;
        case 'BDC': this.beginMarked(a, rc); return;
        case 'EMC': if (this.mc.length > this.mcFloor && this.mc.pop()) this.hidden--; return;
        case 'MP': case 'DP': return;
        case 'BX': this.compat++; return;
        case 'EX': if (this.compat) this.compat--; return;
        case 'ID': case 'EI': return;
        default: if (!this.compat) warn(this.env, 'Unknown operator ' + o.op);
      }
    }
    closePath() { if (this.path.length) { this.path.push(3); this.cx = this.sx; this.cy = this.sy; } }
    paint(fill, stroke) {
      const clip = this.clipRule;
      this.clipRule = 0;
      if (this.path.length) {
        if (this.hidden) { fill = 0; stroke = false; }
        if (this.gs.fillNone) fill = 0;
        if (this.gs.strokeNone) stroke = false;
        if (fill || stroke || clip) this.dev.paintPath(this, this.path, this.gs, fill, stroke, clip);
      }
      this.path.length = 0;
    }
    clipRect(r) { this.path.length = 0; this.path.push(4, r[0], r[1], r[2] - r[0], r[3] - r[1]); this.clipRule = 1; this.paint(0, false); }
    setDash(arr, phase) {
      const gs = this.gs, R = (v) => this.env.doc.resolve(v);
      arr = R(arr);
      if (!Array.isArray(arr)) return;
      const d = []; let sum = 0, ok = true;
      for (const x of arr) { const v = R(x); if (!isNum(v) || v < 0) { ok = false; break; } d.push(v); sum += v; }
      gs.dash = ok && sum > 0 ? d : EMPTY;
      phase = R(phase);
      gs.dashPhase = isNum(phase) ? phase : 0;
    }
    extGState(a, rc) {
      const name = a[a.length - 1];
      if (!(name instanceof this.PdfName)) return;
      const e = rc.gss.get(name.name);
      if (!e || typeof e.then === 'function') { warn(this.env, 'ExtGState /' + name.name + ' is missing'); return; }
      const gs = this.gs, R = (v) => this.env.doc.resolve(v);
      for (const [k, raw] of e.dict) {
        const v = R(raw);
        switch (k) {
          case 'LW': if (isNum(v)) gs.lineWidth = Math.abs(v); break;
          case 'LC': if (isNum(v)) gs.lineCap = Math.max(0, Math.min(2, v | 0)); break;
          case 'LJ': if (isNum(v)) gs.lineJoin = Math.max(0, Math.min(2, v | 0)); break;
          case 'ML': if (isNum(v) && v > 0) gs.miterLimit = Math.max(1, v); break;
          case 'D': if (Array.isArray(v) && v.length >= 2) this.setDash(v[0], v[1]); break;
          case 'CA': if (isNum(v)) gs.strokeAlpha = clamp01(v); break;
          case 'ca': if (isNum(v)) gs.fillAlpha = clamp01(v); break;
          case 'BM': {
            const list = Array.isArray(v) ? v.map(R) : [v];
            for (const b of list) { const m = BLEND[nm(b)]; if (m) { gs.blend = m; break; } }
            break;
          }
          case 'Font': if (e.font) { gs.font = e.font; gs.fontSize = e.fontSize; } break;
          case 'SMask': if (this.dev.kind === 'canvas') this.setSMask(nm(v) === 'None' ? null : e); break;
        }
      }
    }
    toRgb(cs, comps) {
      let r;
      try { r = cs.toRgb(comps); } catch (e) { r = null; }
      return r && r.length >= 3 ? [r[0], r[1], r[2]] : [0, 0, 0];
    }
    setRgb(fill, cs, rgb) {
      const gs = this.gs, none = !!(cs && cs.invisible);
      if (fill) { gs.fillCS = cs; gs.fillColor = rgb; gs.fillCss = css(rgb); gs.fillPat = null; gs.fillNone = none; }
      else { gs.strokeCS = cs; gs.strokeColor = rgb; gs.strokeCss = css(rgb); gs.strokePat = null; gs.strokeNone = none; }
    }
    forceColor(rgb) {
      const gs = this.gs, c = css(rgb);
      gs.fillColor = gs.strokeColor = rgb; gs.fillCss = gs.strokeCss = c; gs.fillPat = gs.strokePat = null; gs.fillNone = gs.strokeNone = false;
      this.noColor = true;
    }
    setColorSpace(fill, name, rc) {
      if (!(name instanceof this.PdfName)) return;
      const c = this.env.cs;
      let cs;
      switch (name.name) {
        case 'DeviceGray': case 'G': cs = c.gray; break;
        case 'DeviceRGB': case 'RGB': cs = c.rgb; break;
        case 'DeviceCMYK': case 'CMYK': cs = c.cmyk; break;
        case 'Pattern': cs = c.pattern; break;
        default: cs = rc.cs.get(name.name);
      }
      if (!cs || typeof cs.toRgb !== 'function') { warn(this.env, 'Colour space /' + name.name + ' is not available'); return; }
      let rgb = [0, 0, 0];
      if (!cs.isPattern) { let init; try { init = cs.initialColor(); } catch (e) { init = [0]; } rgb = this.toRgb(cs, init); }
      this.setRgb(fill, cs, rgb);
    }
    setColor(fill, a, rc) {
      const gs = this.gs, cs = fill ? gs.fillCS : gs.strokeCS, n = a.length;
      if (!cs || !n) return;
      if (cs.isPattern) {
        const last = a[n - 1];
        if (!(last instanceof this.PdfName)) return;
        const pe = rc.pats.get(last.name);
        if (!pe || typeof pe.then === 'function') { if (this.env.wantPaint) warn(this.env, 'Pattern /' + last.name + ' is missing'); return; }
        let color = null;
        if (pe.patternType === 1 && pe.paintType === 2) {
          const comps = a.slice(0, n - 1).filter(isNum);
          color = cs.base && comps.length ? this.toRgb(cs.base, comps) : [0, 0, 0];
        }
        const fp = { entry: pe, color, base: this.baseCtm };
        const approx = css(color || (pe.shading && pe.shading.approx) || [128, 128, 128]);
        if (fill) { gs.fillPat = fp; gs.fillCss = approx; gs.fillNone = false; } else { gs.strokePat = fp; gs.strokeCss = approx; gs.strokeNone = false; }
        return;
      }
      const nc = cs.numComps || 1, comps = [];
      for (let i = Math.max(0, n - nc); i < n; i++) comps.push(isNum(a[i]) ? a[i] : 0);
      const rgb = this.toRgb(cs, comps), none = !!cs.invisible;
      if (fill) { gs.fillColor = rgb; gs.fillCss = css(rgb); gs.fillPat = null; gs.fillNone = none; } else { gs.strokeColor = rgb; gs.strokeCss = css(rgb); gs.strokePat = null; gs.strokeNone = none; }
    }
    // ----- text -----
    td(x, y) {
      const l = this.tlm, t = this.tm;
      l[4] += x * l[0] + y * l[2]; l[5] += x * l[1] + y * l[3];
      for (let i = 0; i < 6; i++) t[i] = l[i];
    }
    setFont(a, rc) {
      const gs = this.gs, n = a.length;
      if (n >= 2 && isNum(a[n - 1])) gs.fontSize = a[n - 1];
      const name = n >= 2 ? a[n - 2] : a[0];
      if (!this.env.wantFonts) return;
      if (!(name instanceof this.PdfName)) { gs.font = this.env.basicFont(); return; }
      const f = rc.fonts.get(name.name);
      if (!f || typeof f.then === 'function') { gs.font = this.env.basicFont(); warn(this.env, 'Font /' + name.name + ' is not available; using a fallback font'); return; }
      gs.font = f;
    }
    show(str, rc) {
      if (!this.env.wantFonts) return;
      const env = this.env, gs = this.gs, dev = this.dev;
      let font = gs.font;
      if (!font) { font = gs.font = env.basicFont(); warn(env, 'Text shown before a font was selected'); }
      let glyphs;
      try { glyphs = font.decode(str.bytes); } catch (e) { warn(env, 'Text decoding failed: ' + (e && e.message)); return; }
      if (!glyphs || !glyphs.length) return;
      const fs = gs.fontSize, th = gs.hScale, tc = gs.charSpacing, tw = gs.wordSpacing, rise = gs.rise, vertical = !!font.vertical;
      const m = gs.ctm, tm = this.tm, trm = this.trm, mode = gs.render, kind = dev.kind, type3 = !!font.type3;
      const A = tm[0] * m[0] + tm[1] * m[2], B = tm[0] * m[1] + tm[1] * m[3], C = tm[2] * m[0] + tm[3] * m[2], D = tm[2] * m[1] + tm[3] * m[3];
      let E = tm[4] * m[0] + tm[5] * m[2] + m[4], Fy = tm[4] * m[1] + tm[5] * m[3] + m[5];
      trm[0] = fs * th * A; trm[1] = fs * th * B; trm[2] = fs * C; trm[3] = fs * D;
      const draw = !this.hidden && (kind === 'text' || (kind === 'canvas' && mode !== 3));
      for (let i = 0, gn = glyphs.length; i < gn; i++) {
        const g = glyphs[i], w0 = isNum(g.width) ? g.width : 0;
        let ox = 0, oy = rise, adv;
        if (vertical) {
          const vx = isNum(g.vx) ? g.vx : w0 / 2, vy = isNum(g.vy) ? g.vy : 0.88, w1 = isNum(g.w1) ? g.w1 : -1;
          ox = -vx * fs * th; oy = rise - vy * fs;
          adv = w1 * fs + tc + (g.isSpace ? tw : 0);
        } else adv = (w0 * fs + tc + (g.isSpace ? tw : 0)) * th;
        trm[4] = E + ox * A + oy * C; trm[5] = Fy + ox * B + oy * D;
        const dx = vertical ? adv * C : adv * A, dy = vertical ? adv * D : adv * B;
        if (draw) {
          if (kind === 'text') dev.glyph(this, font, g, trm, dx, dy, gs);
          else if (type3) { if (mode !== 7) this.type3Glyph(font, g, rc); }
          else dev.glyph(this, font, g, trm, dx, dy, gs);
        }
        if (vertical) { tm[4] += adv * tm[2]; tm[5] += adv * tm[3]; } else { tm[4] += adv * tm[0]; tm[5] += adv * tm[1]; }
        E += dx; Fy += dy;
      }
    }
    showTJ(arr, rc) {
      if (!Array.isArray(arr)) { if (arr instanceof this.PdfString) this.show(arr, rc); return; }
      const gs = this.gs, tm = this.tm;
      for (let i = 0; i < arr.length; i++) {
        const el = arr[i];
        if (el instanceof this.PdfString) this.show(el, rc);
        else if (isNum(el)) {
          const t = -el / 1000 * gs.fontSize;
          if (gs.font && gs.font.vertical) { tm[4] += t * tm[2]; tm[5] += t * tm[3]; }
          else { const tx = t * gs.hScale; tm[4] += tx * tm[0]; tm[5] += tx * tm[1]; }
        }
      }
    }
    type3Glyph(font, g, rc) {
      const env = this.env;
      if (this.t3depth >= MAX_T3_DEPTH) return;
      const procs = font.type3.charProcs, proc = procs && typeof procs.get === 'function' ? procs.get(g.code) : null;
      if (!proc) return;
      const s = env.doc.resolve(proc), ops = s ? env.t3ops.get(s) : null;
      if (!ops) return;
      const res3 = font.type3.resources instanceof Map ? font.type3.resources : rc.res;
      const fm = Array.isArray(font.fontMatrix) && font.fontMatrix.length >= 6 ? font.fontMatrix : [0.001, 0, 0, 0.001, 0, 0];
      const trm = this.trm, ctm = mul(fm, [trm[0], trm[1], trm[2], trm[3], trm[4], trm[5]]);
      const savedTm = this.tm.slice(), savedTlm = this.tlm.slice(), savedTrm = trm.slice(), savedNoColor = this.noColor;
      this.t3depth++;
      this.save(true);
      this.gs.ctm = ctm;
      try { this.runOps(ops, env.rc(res3), ctm); } finally {
        this.restore(true);
        this.t3depth--;
        this.noColor = savedNoColor;
        for (let i = 0; i < 6; i++) { this.tm[i] = savedTm[i]; this.tlm[i] = savedTlm[i]; trm[i] = savedTrm[i]; }
      }
    }
    // ----- XObjects -----
    doXObject(name, rc) {
      if (!(name instanceof this.PdfName)) return;
      const x = rc.xobjs.get(name.name);
      if (!x || typeof x.then === 'function') { warn(this.env, 'XObject /' + name.name + ' is not available'); return; }
      if (x.oc && !this.env.ocVisible(x.oc)) return;
      if (x.type === 'image') { if (!this.hidden && x.image && this.dev.kind !== 'text') this.dev.image(this, x.image, this.gs); }
      else if (x.type === 'form') this.runForm(x);
    }
    runForm(x) {
      const env = this.env;
      if (this.forms.length >= MAX_FORM_DEPTH || this.forms.indexOf(x.stream) >= 0) { warn(env, 'Form XObject recursion stopped'); return; }
      this.forms.push(x.stream);
      this.save(true);
      const gs = this.gs, savedTm = this.tm.slice(), savedTlm = this.tlm.slice();
      try {
        gs.ctm = mul(x.matrix || IDENT, gs.ctm);
        if (x.bbox) this.clipRect(x.bbox);
        const grouped = x.group && this.dev.beginGroup ? this.dev.beginGroup(this, x, gs) : null;
        if (grouped) { gs.fillAlpha = 1; gs.strokeAlpha = 1; gs.blend = 'source-over'; }
        try { this.runOps(x.ops, env.rc(x.res), gs.ctm); } finally { if (grouped) this.dev.endGroup(this, grouped); }
      } finally {
        this.restore(true);
        this.forms.pop();
        for (let i = 0; i < 6; i++) { this.tm[i] = savedTm[i]; this.tlm[i] = savedTlm[i]; }
      }
    }
    inlineImage(o) {
      if (this.hidden || this.dev.kind === 'text') return;
      const img = this.env.inlines.get(o);
      if (img) this.dev.image(this, img, this.gs);
    }
    shadingFill(name, rc) {
      if (!(name instanceof this.PdfName) || this.hidden || this.dev.kind !== 'canvas') return;
      const sh = rc.shs.get(name.name);
      if (!sh || typeof sh.then === 'function') { warn(this.env, 'Shading /' + name.name + ' is not available'); return; }
      this.dev.shading(this, sh, this.gs);
    }
    beginMarked(a, rc) {
      let hide = false;
      const tag = a[0];
      if (tag instanceof this.PdfName && tag.name === 'OC' && a.length >= 2) {
        let p = a[1];
        if (p instanceof this.PdfName) p = rc.lookup('Properties', p.name);
        if (p !== undefined && p !== null) hide = !this.env.ocVisible(p);
      }
      this.mc.push(hide);
      if (hide) this.hidden++;
    }
  }

  // ---------- canvas device ----------
  const CAPS = ['butt', 'round', 'square'], JOINS = ['miter', 'round', 'bevel'];
  const GLYPHS = new WeakMap();      // PdfFont -> {ctor, map: Map(gid|-1-code -> Path2D | cmds | BLANK | null)}
  const BLANK = { blank: true };
  const RGBA_CANVAS = new WeakMap(); // DecodedImage -> canvas
  const MASK_CANVAS = new WeakMap(); // DecodedImage -> Map(colour -> canvas)
  const REDUCED = new WeakMap();     // image source -> [half, quarter, ...] canvases
  const MEASURE = new Map();         // css font -> Map(text -> width at 100px)
  function tracePath(ctx, p) {
    ctx.beginPath();
    for (let i = 0, n = p.length; i < n;) {
      switch (p[i]) {
        case 0: ctx.moveTo(p[i + 1], p[i + 2]); i += 3; break;
        case 1: ctx.lineTo(p[i + 1], p[i + 2]); i += 3; break;
        case 2: ctx.bezierCurveTo(p[i + 1], p[i + 2], p[i + 3], p[i + 4], p[i + 5], p[i + 6]); i += 7; break;
        case 3: ctx.closePath(); i += 1; break;
        case 4: ctx.rect(p[i + 1], p[i + 2], p[i + 3], p[i + 4]); i += 5; break;
        default: return;
      }
    }
  }
  function traceCmds(t, cmds) { // glyph outline commands onto a context or Path2D
    for (let i = 0; i < cmds.length; i++) {
      const c = cmds[i];
      switch (c[0]) {
        case 'M': t.moveTo(c[1], c[2]); break;
        case 'L': t.lineTo(c[1], c[2]); break;
        case 'Q': t.quadraticCurveTo(c[1], c[2], c[3], c[4]); break;
        case 'C': t.bezierCurveTo(c[1], c[2], c[3], c[4], c[5], c[6]); break;
        case 'Z': t.closePath(); break;
      }
    }
  }
  function matrixObj(m) {
    if (typeof DOMMatrix !== 'undefined') { try { return new DOMMatrix([m[0], m[1], m[2], m[3], m[4], m[5]]); } catch (e) { /* plain object below */ } }
    return { a: m[0], b: m[1], c: m[2], d: m[3], e: m[4], f: m[5] };
  }
  function setPatternTransform(pat, m) { if (pat && typeof pat.setTransform === 'function') { try { pat.setTransform(matrixObj(m)); } catch (e) { /* ignore */ } } }
  function addStops(g, sh) {
    const dom = Array.isArray(sh.domain) && sh.domain.length >= 2 ? sh.domain : [0, 1], ext = sh.extend || [false, false], N = 64;
    let stops = null;
    if (typeof sh.colorStops === 'function') { try { stops = sh.colorStops(N); } catch (e) { stops = null; } }
    if (!ext[0]) g.addColorStop(0, 'rgba(0,0,0,0)');
    if (Array.isArray(stops) && stops.length >= 2) {
      for (const s of stops) if (s && isNum(s.offset) && s.offset >= 0 && s.offset <= 1) g.addColorStop(s.offset, css(s.color || sh.approx || BLACK));
    } else {
      for (let i = 0; i <= N; i++) {
        const s = i / N; let rgb = null;
        try { rgb = sh.colorAt(dom[0] + (dom[1] - dom[0]) * s); } catch (e) { rgb = null; }
        g.addColorStop(s, css(rgb || sh.approx || BLACK));
      }
    }
    if (!ext[1]) g.addColorStop(1, 'rgba(0,0,0,0)');
  }
  function downsample(src, w, h, f, ch) { // box filter by an integer factor; ch = 4 (RGBA) or 1 (mask)
    const nw = Math.max(1, Math.floor(w / f)), nh = Math.max(1, Math.floor(h / f)), out = new Uint8ClampedArray(nw * nh * ch);
    const acc = new Float64Array(ch);
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        acc.fill(0); let n = 0;
        for (let yy = y * f, ye = Math.min(h, yy + f); yy < ye; yy++) for (let xx = x * f, xe = Math.min(w, xx + f); xx < xe; xx++) { const o = (yy * w + xx) * ch; for (let k = 0; k < ch; k++) acc[k] += src[o + k]; n++; }
        const o = (y * nw + x) * ch; for (let k = 0; k < ch; k++) out[o + k] = acc[k] / n;
      }
    }
    return { data: out, w: nw, h: nh };
  }
  const shrinkFactor = (w, h) => Math.max(1, Math.ceil(Math.max(w / 16384, h / 16384, Math.sqrt(w * h / 16e6))));
  // Gouraud-shaded triangles (mesh shadings, types 4-7, decoded by BTPdfImage) -> RGBA raster of W x H samples,
  // sample (px, py) = device point (X0 + (px + 0.5) f, Y0 + (py + 0.5) f). Shared edges are inclusive: no seams.
  function rasterMesh(mesh, M, X0, Y0, W, H, f) {
    const n = mesh.count, src = mesh.coords, col = mesh.colors, tri = mesh.tri, xs = new Float64Array(n), ys = new Float64Array(n);
    for (let i = 0; i < n; i++) { const x = src[i * 2], y = src[i * 2 + 1]; xs[i] = (M[0] * x + M[2] * y + M[4] - X0) / f; ys[i] = (M[1] * x + M[3] * y + M[5] - Y0) / f; }
    const img = new Uint8ClampedArray(W * H * 4);
    for (let t = 0, nt = tri.length; t < nt; t += 3) {
      const a = tri[t], b = tri[t + 1], c = tri[t + 2];
      const x0 = xs[a], y0 = ys[a], x1 = xs[b], y1 = ys[b], x2 = xs[c], y2 = ys[c];
      const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      if (!(Math.abs(area) > 1e-12)) continue;
      const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2) - 0.5)), maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2) - 0.5));
      const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2) - 0.5)), maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2) - 0.5));
      if (minX > maxX || minY > maxY) continue;
      const ia = 1 / area, r0 = col[a * 3], g0 = col[a * 3 + 1], b0 = col[a * 3 + 2], r1 = col[b * 3], g1 = col[b * 3 + 1], b1 = col[b * 3 + 2], r2 = col[c * 3], g2 = col[c * 3 + 1], b2 = col[c * 3 + 2];
      // barycentric weights are affine in the sample position: w = A + Bx * cx + By * cy
      const A0 = (x1 * y2 - x2 * y1) * ia, Bx0 = (y1 - y2) * ia, By0 = (x2 - x1) * ia;
      const A1 = (x2 * y0 - x0 * y2) * ia, Bx1 = (y2 - y0) * ia, By1 = (x0 - x2) * ia;
      const E = -1e-7;
      for (let py = minY; py <= maxY; py++) {
        const cy = py + 0.5;
        let w0 = A0 + Bx0 * (minX + 0.5) + By0 * cy, w1 = A1 + Bx1 * (minX + 0.5) + By1 * cy;
        for (let px = minX, o = (py * W + minX) * 4; px <= maxX; px++, o += 4, w0 += Bx0, w1 += Bx1) {
          const w2 = 1 - w0 - w1;
          if (w0 < E || w1 < E || w2 < E) continue;
          img[o] = w0 * r0 + w1 * r1 + w2 * r2; img[o + 1] = w0 * g0 + w1 * g1 + w2 * g2; img[o + 2] = w0 * b0 + w1 * b1 + w2 * b2; img[o + 3] = 255;
        }
      }
    }
    return img;
  }
  // function-based shading (type 1): colorAtXY sampled on the raster grid inside the shading's Domain
  function rasterFunction(sh, T, X0, Y0, W, H, f) {
    const Ti = inv(T), d = Array.isArray(sh.domain) && sh.domain.length >= 4 ? sh.domain : [0, 1, 0, 1], img = new Uint8ClampedArray(W * H * 4);
    if (!Ti) return img;
    for (let py = 0; py < H; py++) {
      const dy = Y0 + (py + 0.5) * f;
      for (let px = 0, o = py * W * 4; px < W; px++, o += 4) {
        const dx = X0 + (px + 0.5) * f, u = Ti[0] * dx + Ti[2] * dy + Ti[4], v = Ti[1] * dx + Ti[3] * dy + Ti[5];
        if (u < d[0] || u > d[1] || v < d[2] || v > d[3]) continue;
        let c = null;
        try { c = sh.colorAtXY(u, v); } catch (e) { c = null; }
        if (!c) continue;
        img[o] = c[0]; img[o + 1] = c[1]; img[o + 2] = c[2]; img[o + 3] = 255;
      }
    }
    return img;
  }

  class CanvasDevice {
    constructor(ctx, env, w, h) {
      this.kind = 'canvas'; this.ctx = ctx; this.env = env; this.w = w; this.h = h;
      this.saves = [0]; this.st = {}; this.textClip = null; this.textClipOk = true;
      this.grads = new Map(); this.tiles = new Map(); this.Path2D = env.Path2D; this.snapM = [0, 0, 0, 0, 0, 0]; this.textM = [0, 0, 0, 0, 0, 0];
      try { ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; } catch (e) { /* ignore */ }
    }
    // Upright, unrotated glyphs sit on whole device pixels vertically (like CoreGraphics, which floors the baseline
    // in its y-up space, and hinted system text): baselines and x-height edges stay crisp instead of straddling
    // two pixel rows. Horizontal positions keep their sub-pixel precision.
    snapT(t) {
      if (!this.env.snap || !(t[3] < 0) || (t[1] !== 0 && Math.abs(t[1]) > 1e-9 * Math.abs(t[0])) || (t[2] !== 0 && Math.abs(t[2]) > 1e-9 * Math.abs(t[3]))) return t;
      const s = this.snapM;
      s[0] = t[0]; s[1] = 0; s[2] = 0; s[3] = t[3]; s[4] = t[4]; s[5] = Math.ceil(t[5] - 1e-3);
      return s;
    }
    save() { this.saves.push(0); }
    restore() {
      const n = this.saves.length > 1 ? this.saves.pop() : 0;
      for (let i = 0; i < n; i++) this.ctx.restore();
      if (n) this.st = {};
    }
    restoreAll() {
      while (this.saves.length > 1) this.restore();
      for (let i = 0; i < this.saves[0]; i++) this.ctx.restore();
      this.saves[0] = 0; this.st = {};
    }
    pushClip() { this.ctx.save(); this.saves[this.saves.length - 1]++; }
    setAlpha(a) { if (this.st.alpha !== a) { this.ctx.globalAlpha = a; this.st.alpha = a; } }
    setBlend(b) { if (this.st.blend !== b) { this.ctx.globalCompositeOperation = b; this.st.blend = b; } }
    setFill(c) { if (this.st.fill !== c) { this.ctx.fillStyle = c; this.st.fill = c; } }
    setStroke(c) { if (this.st.stroke !== c) { this.ctx.strokeStyle = c; this.st.stroke = c; } }
    setT(m) { this.ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]); }
    // ----- paths -----
    paintPath(it, path, gs, fill, stroke, clip) {
      const ctx = this.ctx;
      this.setT(gs.ctm);
      tracePath(ctx, path);
      if (fill) this.fillCurrent(gs, fill === 2 ? 'evenodd' : 'nonzero');
      if (stroke) this.strokeCurrent(gs);
      if (clip) { this.pushClip(); ctx.clip(clip === 2 ? 'evenodd' : 'nonzero'); }
    }
    fillCurrent(gs, rule) {
      this.setAlpha(gs.fillAlpha); this.setBlend(gs.blend);
      if (!gs.fillPat) { this.setFill(gs.fillCss); this.ctx.fill(rule); return; }
      this.patternFill(gs.fillPat, gs.fillCss, rule);
    }
    patternFill(fp, approx, rule) { // fills the current path, whose points are already in device space
      const ctx = this.ctx, e = fp.entry;
      if (e.patternType === 2) {
        const sh = e.shading;
        if (!sh) return;
        const M = mul(e.matrix, fp.base);
        if (Array.isArray(sh.background)) { this.setFill(css(sh.background)); ctx.fill(rule); }
        const ras = sh.type === 2 || sh.type === 3 ? null : this.rasterShading(sh, M);
        if (ras) {
          ctx.save();
          try { ctx.clip(rule); ctx.setTransform(1, 0, 0, 1, 0, 0); this.drawRaster(ras); } finally { ctx.restore(); this.st = {}; }
          return;
        }
        const g = this.gradient(sh);
        if (g && inv(M)) { this.setT(M); ctx.fillStyle = g; this.st.fill = null; ctx.fill(rule); }
        else { this.setFill(css(sh.approx || [128, 128, 128])); ctx.fill(rule); }
        return;
      }
      const tile = this.tile(fp);
      if (tile) { ctx.setTransform(1, 0, 0, 1, 0, 0); setPatternTransform(tile.pattern, tile.matrix); ctx.fillStyle = tile.pattern; this.st.fill = null; ctx.fill(rule); }
      else { this.setFill(approx); ctx.fill(rule); }
    }
    strokeCurrent(gs) {
      const ctx = this.ctx, m = gs.ctm, sc = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
      if (!(sc > 0)) return;
      let lw = gs.lineWidth, dash = gs.dash, phase = gs.dashPhase, T = m;
      const minW = lw > 0 ? this.env.minLine : 1; // zero width: the thinnest line, one device pixel
      if (lw * sc < minW) { // thin line: drawn minW device pixels wide, dashes scaled to device space
        T = IDENT; lw = minW;
        if (dash.length) { dash = dash.map((v) => v * sc); phase *= sc; }
      }
      this.setT(T);
      ctx.lineWidth = lw; ctx.lineCap = CAPS[gs.lineCap]; ctx.lineJoin = JOINS[gs.lineJoin]; ctx.miterLimit = gs.miterLimit;
      ctx.setLineDash(dash); this.st.dash = dash; ctx.lineDashOffset = phase;
      this.setAlpha(gs.strokeAlpha); this.setBlend(gs.blend);
      const paint = gs.strokePat ? this.strokePaint(gs.strokePat, T) : null;
      if (paint) { ctx.strokeStyle = paint; this.st.stroke = null; } else this.setStroke(gs.strokeCss);
      ctx.stroke();
    }
    strokePaint(fp, T) {
      const e = fp.entry, Ti = inv(T);
      if (!Ti) return null;
      if (e.patternType === 2) return e.shading ? this.makeGradient(e.shading, mul(mul(e.matrix, fp.base), Ti)) : null;
      const tile = this.tile(fp);
      if (!tile) return null;
      setPatternTransform(tile.pattern, mul(tile.matrix, Ti));
      return tile.pattern;
    }
    gradient(sh) {
      let g = this.grads.get(sh);
      if (g === undefined) { g = this.makeGradient(sh, null); this.grads.set(sh, g); }
      return g;
    }
    makeGradient(sh, K) {
      if (typeof sh.colorAt !== 'function' || !Array.isArray(sh.coords)) return null;
      const c = sh.coords.slice(), ctx = this.ctx, ap = (x, y) => [K[0] * x + K[2] * y + K[4], K[1] * x + K[3] * y + K[5]];
      if (!c.every(isNum)) return null;
      let g = null;
      try {
        if (sh.type === 2 && c.length >= 4) {
          if (K) { const p0 = ap(c[0], c[1]), p1 = ap(c[2], c[3]); c[0] = p0[0]; c[1] = p0[1]; c[2] = p1[0]; c[3] = p1[1]; }
          g = ctx.createLinearGradient(c[0], c[1], c[2], c[3]);
        } else if (sh.type === 3 && c.length >= 6) {
          if (K) { const s = Math.sqrt(Math.abs(K[0] * K[3] - K[1] * K[2])), p0 = ap(c[0], c[1]), p1 = ap(c[3], c[4]); c[0] = p0[0]; c[1] = p0[1]; c[3] = p1[0]; c[4] = p1[1]; c[2] *= s; c[5] *= s; }
          g = ctx.createRadialGradient(c[0], c[1], Math.max(0, c[2]), c[3], c[4], Math.max(0, c[5]));
        }
        if (g) addStops(g, sh);
      } catch (e) { g = null; }
      return g;
    }
    tile(fp) {
      const e = fp.entry, M = mul(e.matrix, fp.base), xs = Math.abs(e.xstep), ys = Math.abs(e.ystep);
      if (!(xs > 0 && ys > 0 && isFinite(xs) && isFinite(ys))) return null;
      let w = Math.ceil(Math.hypot(M[0], M[1]) * xs), h = Math.ceil(Math.hypot(M[2], M[3]) * ys);
      if (!(w > 0 && h > 0)) return null;
      w = Math.max(1, Math.min(2048, w)); h = Math.max(1, Math.min(2048, h));
      const key = w + 'x' + h + (fp.color ? ':' + css(fp.color) : '');
      let byKey = this.tiles.get(e);
      if (!byKey) { byKey = new Map(); this.tiles.set(e, byKey); }
      let pat = byKey.get(key);
      if (pat === undefined) { pat = this.renderTile(e, fp, w, h, xs, ys); byKey.set(key, pat); }
      if (!pat) return null;
      const bx = e.bbox ? e.bbox[0] : 0, by = e.bbox ? e.bbox[1] : 0;
      return { pattern: pat, matrix: mul([xs / w, 0, 0, ys / h, bx, by], M) };
    }
    renderTile(e, fp, w, h, xs, ys) {
      const env = this.env;
      if (env.patternDepth >= MAX_PATTERN_DEPTH) { warn(env, 'Patterns nested too deeply'); return null; }
      const cv = env.createCanvas ? env.createCanvas(w, h) : null;
      if (!cv) { warn(env, 'Tiling pattern skipped: no offscreen canvas'); return null; }
      const bx = e.bbox ? e.bbox[0] : 0, by = e.bbox ? e.bbox[1] : 0, cm = [w / xs, 0, 0, h / ys, -bx * w / xs, -by * h / ys];
      const dev = new CanvasDevice(cv.getContext('2d'), env, w, h), sub = new Interp(env, dev, cm);
      if (e.paintType === 2) sub.forceColor(fp.color || BLACK);
      env.patternDepth++;
      try { if (e.bbox) sub.clipRect(e.bbox); sub.runOps(e.ops, e.rc || env.rc(e.res), cm); } catch (err) { warn(env, 'Pattern failed: ' + (err && err.message)); } finally { env.patternDepth--; dev.restoreAll(); }
      try { return this.ctx.createPattern(cv, 'repeat'); } catch (err) { return null; }
    }
    // ----- text -----
    beginText() { this.textClip = null; this.textClipOk = true; this.textClipRaster = null; }
    endText(it) {
      const tc = this.textClip, tr = this.textClipRaster;
      this.textClip = null; this.textClipRaster = null;
      // glyphs drawn with a CSS font (no outline) cannot become a clip path: the clip is an alpha mask layer
      // (text drawn with fillText), applied like a soft mask when this graphics state is restored
      if (tr && it && it.pushLayer && this.env.createCanvas) {
        const tok = this.beginLayer({ text: { path: this.textClipOk ? tc : null, glyphs: tr } }, [0, 0, this.w, this.h]);
        if (tok) { it.pushLayer(tok); return; }
      }
      if (!tc || !this.textClipOk) return;
      this.pushClip(); this.ctx.setTransform(1, 0, 0, 1, 0, 0); this.ctx.clip(tc);
    }
    glyphPath(font, g) {
      let c = GLYPHS.get(font);
      if (!c || c.ctor !== this.Path2D) { c = { ctor: this.Path2D, map: new Map() }; GLYPHS.set(font, c); }
      const key = isNum(g.gid) && g.gid >= 0 ? g.gid : -1 - (g.code | 0);
      let p = c.map.get(key);
      if (p === undefined) {
        p = null;
        if (typeof font.getPath === 'function' && !font._fallback) {
          let cmds = null;
          try { cmds = font.getPath(g); } catch (e) { cmds = null; }
          if (Array.isArray(cmds)) {
            if (!cmds.length) p = BLANK;
            else if (this.Path2D) { try { p = new this.Path2D(); traceCmds(p, cmds); } catch (e) { p = cmds; } }
            else p = cmds;
          }
        }
        c.map.set(key, p);
      }
      return p;
    }
    glyph(it, font, g, trm, dx, dy, gs) {
      const mode = gs.render, clip = mode >= 4;
      const fill = (mode === 0 || mode === 2 || mode === 4 || mode === 6) && !gs.fillNone, stroke = (mode === 1 || mode === 2 || mode === 5 || mode === 6) && !gs.strokeNone;
      const p = this.glyphPath(font, g);
      if (p === BLANK) return;
      trm = this.snapT(trm);
      if (p) {
        this.setT(trm);
        if (fill) {
          this.setAlpha(gs.fillAlpha); this.setBlend(gs.blend);
          if (gs.fillPat) this.patternGlyph(p, trm, gs);
          else {
            this.setFill(gs.fillCss); this.fillGlyph(p);
            if (this.env.darken && !stroke && gs.fillAlpha >= 1 && gs.blend === 'source-over') this.darkenGlyph(p, trm, gs);
          }
        }
        if (stroke) this.strokeGlyph(p, trm, gs);
        if (clip) this.addTextClip(p, trm);
      } else {
        if (clip) { const fg = this.fallbackGlyph(font, g, trm); if (fg) (this.textClipRaster || (this.textClipRaster = [])).push(fg); }
        if ((fill || stroke) && g.unicode) this.textGlyph(font, g, trm, gs, fill, stroke);
      }
    }
    // a glyph without an outline as CSS text: font key, string and the canvas matrix that stretches it to the PDF
    // advance width (shared by drawing and by raster text clips)
    fallbackGlyph(font, g, trm) {
      const str = g.unicode;
      if (!str || str === ' ' || str === '\u00a0' || str.charCodeAt(0) < 32) return null;
      const key = (font.fallbackStyle === 'italic' ? 'italic ' : '') + (font.fallbackWeight === 'bold' ? 'bold ' : '') + '100px ' + (font.fallbackFamily || 'sans-serif');
      let mm = MEASURE.get(key);
      if (!mm) { mm = new Map(); MEASURE.set(key, mm); }
      let mw = mm.get(str);
      if (mw === undefined) {
        const ctx = this.ctx;
        if (this.st.font !== key) { ctx.font = key; this.st.font = key; }
        try { mw = ctx.measureText(str).width; } catch (e) { mw = 0; }
        if (mm.size < 20000) mm.set(str, mw);
      }
      const sx = g.width > 0 && mw > 0 ? Math.max(0.3, Math.min(3, g.width * 100 / mw)) : 1;
      return { key, str, sx, G: [trm[0] * sx / 100, trm[1] * sx / 100, -trm[2] / 100, -trm[3] / 100, trm[4], trm[5]] };
    }
    fillGlyph(p) { const ctx = this.ctx; if (Array.isArray(p)) { ctx.beginPath(); traceCmds(ctx, p); ctx.fill(); } else ctx.fill(p); }
    // Small text: embolden the outline a little (like the stem darkening of native text rendering), so
    // 8-14 px glyphs drawn as exact outlines are not lighter and harder to read than system text.
    darkenGlyph(p, trm, gs) {
      const em = Math.sqrt(Math.abs(trm[0] * trm[3] - trm[1] * trm[2]));
      if (!(em > 2 && em < 32)) return;
      const ctx = this.ctx, w = this.env.darken * (0.55 - em / 64);
      if (w <= 0.02) return;
      ctx.lineWidth = w / em; ctx.lineJoin = 'round';
      if (this.st.dash !== EMPTY) { ctx.setLineDash(EMPTY); this.st.dash = EMPTY; }
      this.setStroke(gs.fillCss);
      if (Array.isArray(p)) { ctx.beginPath(); traceCmds(ctx, p); ctx.stroke(); } else ctx.stroke(p);
    }
    strokeGlyph(p, trm, gs) {
      const ctx = this.ctx, m = gs.ctm;
      const ts = Math.sqrt(Math.abs(trm[0] * trm[3] - trm[1] * trm[2])), cs = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
      if (!(ts > 0)) return;
      // the actual width (Word's "fake bold" strokes glyphs with ~0.03 em), only a zero width becomes a hairline
      let lw = gs.lineWidth * cs / ts;
      if (!(lw > 0)) lw = 1 / ts;
      this.setT(trm);
      ctx.lineWidth = lw; ctx.lineCap = CAPS[gs.lineCap]; ctx.lineJoin = JOINS[gs.lineJoin]; ctx.miterLimit = gs.miterLimit; ctx.setLineDash(EMPTY); this.st.dash = EMPTY;
      this.setAlpha(gs.strokeAlpha); this.setBlend(gs.blend);
      const paint = gs.strokePat ? this.strokePaint(gs.strokePat, trm) : null;
      if (paint) { ctx.strokeStyle = paint; this.st.stroke = null; } else this.setStroke(gs.strokeCss);
      if (Array.isArray(p)) { ctx.beginPath(); traceCmds(ctx, p); ctx.stroke(); } else ctx.stroke(p);
    }
    patternGlyph(p, trm, gs) {
      const ctx = this.ctx;
      ctx.save();
      try {
        this.setT(trm);
        if (Array.isArray(p)) { ctx.beginPath(); traceCmds(ctx, p); ctx.clip(); } else ctx.clip(p);
        const b = rectBounds([-0.5, -0.5, 1.5, 1.5], trm);
        ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.beginPath(); ctx.rect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
        this.patternFill(gs.fillPat, gs.fillCss, 'nonzero');
      } finally { ctx.restore(); this.st = {}; }
    }
    addTextClip(p, trm) {
      if (Array.isArray(p) || !this.Path2D) { this.textClipOk = false; return; }
      try {
        if (!this.textClip) this.textClip = new this.Path2D();
        this.textClip.addPath(p, matrixObj(trm));
      } catch (e) { this.textClipOk = false; }
    }
    textGlyph(font, g, trm, gs, fill, stroke) { // no outline: draw the Unicode text with a CSS font, stretched to the PDF advance
      const ctx = this.ctx, fg = this.fallbackGlyph(font, g, trm);
      if (!fg) return;
      const str = fg.str, key = fg.key, sx = fg.sx, G = fg.G;
      if (this.st.font !== key) { ctx.font = key; this.st.font = key; }
      this.setT(G);
      if (fill) {
        this.setAlpha(gs.fillAlpha); this.setBlend(gs.blend);
        const paint = gs.fillPat ? this.strokePaint(gs.fillPat, G) : null; // gradient / tile expressed in this glyph's space
        if (paint) { ctx.fillStyle = paint; this.st.fill = null; } else this.setFill(gs.fillCss);
        ctx.fillText(str, 0, 0);
      }
      if (stroke) {
        const ts = Math.sqrt(Math.abs(trm[0] * trm[3] - trm[1] * trm[2]) * sx) / 100, m = gs.ctm, cs = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
        ctx.lineWidth = ts > 0 ? (gs.lineWidth * cs > 0 ? gs.lineWidth * cs : 1) / ts : 1;
        ctx.setLineDash(EMPTY); this.st.dash = EMPTY; this.setAlpha(gs.strokeAlpha); this.setBlend(gs.blend);
        const paint = gs.strokePat ? this.strokePaint(gs.strokePat, G) : null;
        if (paint) { ctx.strokeStyle = paint; this.st.stroke = null; } else this.setStroke(gs.strokeCss);
        ctx.strokeText(str, 0, 0);
      }
    }
    // ----- images -----
    greyBox(m) { this.setT(m); this.setFill('#e3e3e3'); this.ctx.fillRect(0, 0, 1, 1); }
    image(it, img, gs) {
      const ctx = this.ctx, m = gs.ctm, w = img.width | 0, h = img.height | 0;
      this.setAlpha(gs.fillAlpha); this.setBlend(gs.blend);
      if (img.kind === 'unsupported' || !(w > 0 && h > 0)) { this.greyBox(m); return; }
      if (img.kind === 'mask' && gs.fillNone) return;
      if (img.kind === 'mask' && gs.fillPat) { this.maskWithPattern(img, gs); return; }
      let src = null;
      if (img.kind === 'bitmap') src = img.bitmap || null;
      else if (img.kind === 'rgba') src = this.rgbaCanvas(img);
      else if (img.kind === 'mask') src = this.maskCanvas(img, gs.fillColor, gs.fillCss);
      if (!src) { this.greyBox(m); return; }
      const dw = Math.hypot(m[0], m[1]), dh = Math.hypot(m[2], m[3]);
      if (!(dw > 0 && dh > 0)) return;
      const r = this.reduce(src, src.width || w, src.height || h, dw, dh);
      const sw = r.w, sh = r.h;
      ctx.setTransform(m[0] / sw, m[1] / sw, -m[2] / sh, -m[3] / sh, m[2] + m[4], m[3] + m[5]);
      // enlarged images are smoothed like Acrobat, Preview and CoreGraphics do (option crispImages: pixel-exact
      // enlargement unless the image asks for /Interpolate, like pdf.js)
      const smooth = !this.env.crisp || !!img.interpolate || !(dw > sw * 1.5 && dh > sh * 1.5);
      ctx.imageSmoothingEnabled = smooth;
      if (smooth) { try { ctx.imageSmoothingQuality = 'high'; } catch (e) { /* ignore */ } }
      ctx.drawImage(r.src, 0, 0, sw, sh);
    }
    rgbaCanvas(img) {
      let c = RGBA_CANVAS.get(img);
      if (c !== undefined) return c;
      c = null;
      let w = img.width | 0, h = img.height | 0, data = img.rgba;
      if (data && data.length >= w * h * 4 && this.env.createCanvas) {
        const f = shrinkFactor(w, h);
        if (f > 1) { const r = downsample(data, w, h, f, 4); data = r.data; w = r.w; h = r.h; }
        c = this.env.createCanvas(w, h);
        if (c) {
          const octx = c.getContext('2d');
          let id;
          if (typeof ImageData !== 'undefined' && data instanceof Uint8ClampedArray && data.length === w * h * 4) id = new ImageData(data, w, h);
          else { id = octx.createImageData(w, h); id.data.set(data.length === w * h * 4 ? data : data.subarray(0, w * h * 4)); }
          octx.putImageData(id, 0, 0);
        }
      }
      RGBA_CANVAS.set(img, c);
      return c;
    }
    maskCanvas(img, rgb, key) {
      let byColor = MASK_CANVAS.get(img);
      if (!byColor) { byColor = new Map(); MASK_CANVAS.set(img, byColor); }
      let c = byColor.get(key);
      if (c !== undefined) return c;
      c = null;
      let w = img.width | 0, h = img.height | 0, mask = img.mask;
      if (mask && mask.length >= w * h && this.env.createCanvas) {
        const f = shrinkFactor(w, h);
        if (f > 1) { const r = downsample(mask, w, h, f, 1); mask = r.data; w = r.w; h = r.h; }
        c = this.env.createCanvas(w, h);
        if (c) {
          const octx = c.getContext('2d'), id = octx.createImageData(w, h), d = id.data;
          const r = c255(rgb[0]), g = c255(rgb[1]), b = c255(rgb[2]), n = w * h;
          for (let i = 0, o = 0; i < n; i++, o += 4) { d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = mask[i]; }
          octx.putImageData(id, 0, 0);
        }
      }
      if (byColor.size < 16) byColor.set(key, c);
      return c;
    }
    maskWithPattern(img, gs) { // stencil mask painted with a pattern: pattern -> temp canvas, keep where the mask paints
      const env = this.env, ctx = this.ctx, m = gs.ctm, b = rectBounds([0, 0, 1, 1], m);
      const x0 = Math.max(0, Math.floor(b[0])), y0 = Math.max(0, Math.floor(b[1])), x1 = Math.min(this.w, Math.ceil(b[2])), y1 = Math.min(this.h, Math.ceil(b[3]));
      if (x1 <= x0 || y1 <= y0) return;
      const tmp = env.createCanvas ? env.createCanvas(x1 - x0, y1 - y0) : null, alpha = this.maskCanvas(img, [0, 0, 0], 'alpha');
      if (!tmp || !alpha) { const c = this.maskCanvas(img, gs.fillColor, gs.fillCss); if (c) this.image(null, { kind: 'bitmap', bitmap: c, width: c.width, height: c.height, interpolate: img.interpolate }, Object.assign(gs.clone(), { fillPat: null })); return; }
      const tctx = tmp.getContext('2d'), dev = new CanvasDevice(tctx, env, x1 - x0, y1 - y0);
      const fp = Object.assign({}, gs.fillPat, { base: mul(gs.fillPat.base, [1, 0, 0, 1, -x0, -y0]) });
      tctx.setTransform(1, 0, 0, 1, 0, 0); tctx.beginPath(); tctx.rect(0, 0, x1 - x0, y1 - y0);
      dev.patternFill(fp, gs.fillCss, 'nonzero');
      tctx.globalCompositeOperation = 'destination-in'; tctx.globalAlpha = 1;
      const sw = alpha.width, sh = alpha.height;
      tctx.imageSmoothingEnabled = !env.crisp || !!img.interpolate || !(Math.hypot(m[0], m[1]) > sw * 1.5 && Math.hypot(m[2], m[3]) > sh * 1.5);
      tctx.setTransform(m[0] / sw, m[1] / sw, -m[2] / sh, -m[3] / sh, m[2] + m[4] - x0, m[3] + m[5] - y0);
      tctx.drawImage(alpha, 0, 0);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(tmp, x0, y0);
    }
    reduce(src, sw, sh, dw, dh) { // successive halving for strong down-scaling (avoids aliasing)
      if (!(sw > dw * 2 && sh > dh * 2) || sw < 4 || sh < 4 || !this.env.createCanvas) return { src, w: sw, h: sh };
      let list = REDUCED.get(src);
      if (!list) { list = []; REDUCED.set(src, list); }
      let cur = src, w = sw, h = sh, k = 0;
      while (w > dw * 2 && h > dh * 2 && w >= 4 && h >= 4 && k < 12) {
        const nw = Math.ceil(w / 2), nh = Math.ceil(h / 2);
        let next = list[k];
        if (!next) {
          const c = this.env.createCanvas(nw, nh);
          if (!c) break;
          const cx = c.getContext('2d');
          cx.imageSmoothingEnabled = true;
          try { cx.imageSmoothingQuality = 'high'; } catch (e) { /* ignore */ }
          cx.drawImage(cur, 0, 0, w, h, 0, 0, nw, nh);
          next = list[k] = c;
        }
        cur = next; w = nw; h = nh; k++;
      }
      return { src: cur, w, h };
    }
    // ----- shadings (sh operator) -----
    shading(it, sh, gs) {
      const ctx = this.ctx, m = gs.ctm, mi = inv(m);
      if (!mi || (sh.colorSpace && sh.colorSpace.invisible)) return;
      this.setAlpha(gs.fillAlpha); this.setBlend(gs.blend);
      ctx.save();
      try {
        const bb = toRect(sh.bbox);
        if (bb) { this.setT(m); ctx.beginPath(); ctx.rect(bb[0], bb[1], bb[2] - bb[0], bb[3] - bb[1]); ctx.clip(); }
        const ras = sh.type === 2 || sh.type === 3 ? null : this.rasterShading(sh, m);
        if (ras) { ctx.setTransform(1, 0, 0, 1, 0, 0); this.drawRaster(ras); return; }
        const g = sh.type === 2 || sh.type === 3 ? this.gradient(sh) : null;
        this.setT(m);
        const r = rectBounds([0, 0, this.w, this.h], mi);
        ctx.fillStyle = g || css(sh.approx || [128, 128, 128]);
        ctx.fillRect(r[0], r[1], r[2] - r[0], r[3] - r[1]);
      } finally { ctx.restore(); this.st = {}; }
    }
    // mesh (4-7) and function-based (1) shadings: rasterised in device space (the visible part only, at most
    // ~16 megapixels; function shadings at most 65536 samples, smoothed when scaled up), cached per matrix
    rasterShading(sh, M) {
      if (sh.type === 1 ? typeof sh.colorAtXY !== 'function' : !(sh.mesh && sh.mesh.count)) return null;
      const env = this.env;
      if (!env.createCanvas) return null;
      const T = sh.type === 1 ? mul(Array.isArray(sh.matrix) && sh.matrix.length >= 6 ? sh.matrix : IDENT, M) : M;
      let b;
      if (sh.type === 1) { const d = Array.isArray(sh.domain) && sh.domain.length >= 4 ? sh.domain : [0, 1, 0, 1]; b = rectBounds([d[0], d[2], d[1], d[3]], T); }
      else b = rectBounds(sh.mesh.bbox, T);
      const x0 = Math.max(0, Math.floor(b[0])), y0 = Math.max(0, Math.floor(b[1])), x1 = Math.min(this.w, Math.ceil(b[2])), y1 = Math.min(this.h, Math.ceil(b[3]));
      if (!(x1 > x0 && y1 > y0)) return null;
      const key = T.map(round3).join(',') + '|' + x0 + ',' + y0 + ',' + x1 + ',' + y1;
      let byKey = this.rasters || (this.rasters = new Map()), hit = byKey.get(sh);
      if (hit && hit.key === key) return hit.ras;
      const area = (x1 - x0) * (y1 - y0), f = sh.type === 1 ? Math.max(1, Math.sqrt(area / 65536)) : Math.max(1, Math.sqrt(area / 16e6));
      const W = Math.max(1, Math.ceil((x1 - x0) / f)), H = Math.max(1, Math.ceil((y1 - y0) / f));
      let ras = null;
      try {
        const img = sh.type === 1 ? rasterFunction(sh, T, x0, y0, W, H, f) : rasterMesh(sh.mesh, T, x0, y0, W, H, f);
        const cv = env.createCanvas(W, H);
        if (cv) {
          const c2 = cv.getContext('2d');
          const id = typeof ImageData !== 'undefined' ? new ImageData(img, W, H) : (() => { const d = c2.createImageData(W, H); d.data.set(img); return d; })();
          c2.putImageData(id, 0, 0);
          ras = { canvas: cv, x: x0, y: y0, w: W * f, h: H * f, smooth: f > 1 };
        }
      } catch (e) { warn(env, 'Shading could not be drawn: ' + (e && e.message)); ras = null; }
      if (byKey.size > 32) byKey.clear();
      byKey.set(sh, { key, ras });
      return ras;
    }
    drawRaster(ras) {
      const ctx = this.ctx;
      ctx.imageSmoothingEnabled = ras.smooth;
      ctx.drawImage(ras.canvas, ras.x, ras.y, ras.w, ras.h);
    }
    // ----- soft masks: drawing goes to a full-size layer canvas (no coordinate changes); at the end the mask group
    // is rendered (luminosity over the backdrop /BC, or alpha), turned into alpha and applied with destination-in,
    // and the layer is composited onto the parent. Only the mask group's device bounding box is processed.
    takeCanvas(kind) { // kind 'mask': read back with getImageData, so its context is CPU-backed (willReadFrequently)
      const env = this.env, key = (kind || '') + this.w + 'x' + this.h, pool = env.pool || (env.pool = new Map());
      const list = pool.get(key);
      if (list && list.length) return list.pop();
      const cv = env.createCanvas ? env.createCanvas(this.w, this.h) : null;
      if (cv && kind === 'mask') { try { cv.getContext('2d', { willReadFrequently: true }); } catch (e) { /* default context */ } }
      if (cv) cv.btKind = kind || '';
      return cv;
    }
    giveCanvas(cv) {
      if (!cv) return;
      const env = this.env, key = (cv.btKind || '') + this.w + 'x' + this.h, pool = env.pool || (env.pool = new Map());
      let list = pool.get(key);
      if (!list) { list = []; pool.set(key, list); }
      if (list.length < 4) list.push(cv);
    }
    beginSMask(it, sm, gs) {
      if (!sm || !sm.group || !this.env.createCanvas) return null;
      const gm = mul(sm.group.matrix || IDENT, gs.ctm), bgLum = sm.luminosity && sm.bc ? 0.3 * sm.bc[0] + 0.59 * sm.bc[1] + 0.11 * sm.bc[2] : 0;
      const tok = this.beginLayer(sm, bgLum > 0.5 || !sm.group.bbox ? [0, 0, this.w, this.h] : rectBounds(sm.group.bbox, gm));
      if (tok) tok.ctm = gs.ctm;
      return tok;
    }
    beginLayer(sm, b) {
      const layer = this.takeCanvas();
      if (!layer) return null;
      const x0 = Math.max(0, Math.floor(b[0])), y0 = Math.max(0, Math.floor(b[1])), x1 = Math.min(this.w, Math.ceil(b[2])), y1 = Math.min(this.h, Math.ceil(b[3]));
      const lctx = layer.getContext('2d');
      lctx.setTransform(1, 0, 0, 1, 0, 0); lctx.globalAlpha = 1; lctx.globalCompositeOperation = 'source-over';
      if (x1 > x0 && y1 > y0) lctx.clearRect(x0, y0, x1 - x0, y1 - y0); // only this region is ever composited
      try { lctx.textAlign = 'left'; lctx.textBaseline = 'alphabetic'; } catch (e) { /* ignore */ }
      const tok = { ctx: this.ctx, st: this.st, saves: this.saves, layer, x0, y0, x1, y1, sm, ctm: IDENT, empty: !(x1 > x0 && y1 > y0) };
      this.ctx = lctx; this.st = {}; this.saves = [0];
      return tok;
    }
    endSMask(it, tok) {
      this.restoreAll();
      this.ctx = tok.ctx; this.st = tok.st; this.saves = tok.saves;
      const { layer, x0, y0, sm } = tok, w = tok.x1 - x0, h = tok.y1 - y0;
      if (!tok.empty) {
        const mcv = this.takeCanvas(sm.text ? '' : 'mask');
        if (mcv && sm.text) { // text clip: the glyphs' coverage is the mask (no read-back needed)
          const mctx = mcv.getContext('2d');
          mctx.setTransform(1, 0, 0, 1, 0, 0); mctx.globalAlpha = 1; mctx.globalCompositeOperation = 'source-over';
          mctx.clearRect(x0, y0, w, h);
          mctx.fillStyle = '#000000';
          if (sm.text.path) { try { mctx.fill(sm.text.path); } catch (e) { /* ignore */ } }
          let font = '';
          for (const fg of sm.text.glyphs) {
            if (fg.key !== font) { mctx.font = fg.key; font = fg.key; }
            mctx.setTransform(fg.G[0], fg.G[1], fg.G[2], fg.G[3], fg.G[4], fg.G[5]);
            mctx.fillText(fg.str, 0, 0);
          }
          mctx.setTransform(1, 0, 0, 1, 0, 0);
          this.applyLayer(tok, mcv);
        } else if (mcv) {
          const mctx = mcv.getContext('2d');
          mctx.setTransform(1, 0, 0, 1, 0, 0); mctx.globalAlpha = 1; mctx.globalCompositeOperation = 'source-over';
          mctx.clearRect(x0, y0, w, h);
          if (sm.luminosity) { mctx.fillStyle = css(sm.bc || BLACK); mctx.fillRect(x0, y0, w, h); }
          const dev = new CanvasDevice(mctx, this.env, this.w, this.h), sub = new Interp(this.env, dev, tok.ctm);
          try { sub.runForm(sm.group); } catch (e) { warn(this.env, 'Soft mask group failed: ' + (e && e.message)); }
          dev.restoreAll();
          const md = mctx.getImageData(x0, y0, w, h), d = md.data, tr = sm.tr;
          for (let i = 0; i < d.length; i += 4) {
            let a = sm.luminosity ? (0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]) * d[i + 3] / 255 : d[i + 3];
            if (tr) a = tr[a | 0];
            d[i] = 0; d[i + 1] = 0; d[i + 2] = 0; d[i + 3] = a;
          }
          mctx.putImageData(md, x0, y0);
          this.applyLayer(tok, mcv);
        }
        this.giveCanvas(mcv);
      }
      this.giveCanvas(layer);
    }
    applyLayer(tok, mcv) { // layer x mask alpha (destination-in), then composited onto the parent canvas
      const { layer, x0, y0 } = tok, w = tok.x1 - x0, h = tok.y1 - y0, lctx = layer.getContext('2d');
      lctx.setTransform(1, 0, 0, 1, 0, 0); lctx.globalAlpha = 1; lctx.globalCompositeOperation = 'destination-in';
      lctx.drawImage(mcv, x0, y0, w, h, x0, y0, w, h);
      lctx.globalCompositeOperation = 'source-over';
      const ctx = this.ctx;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      ctx.drawImage(layer, x0, y0, w, h, x0, y0, w, h);
      ctx.restore(); this.st = {};
    }
    // ----- transparency groups (only when the group has constant alpha < 1 or a blend mode) -----
    beginGroup(it, x, gs) {
      if (gs.fillAlpha >= 1 && gs.strokeAlpha >= 1 && gs.blend === 'source-over') return null;
      const R = (v) => this.env.doc.resolve(v), grp = R(x.group);
      if (!(grp instanceof Map) || nm(R(grp.get('S'))) !== 'Transparency' || !this.env.createCanvas) return null;
      const bb = x.bbox ? rectBounds(x.bbox, gs.ctm) : [0, 0, this.w, this.h];
      const x0 = Math.max(0, Math.floor(bb[0])), y0 = Math.max(0, Math.floor(bb[1])), x1 = Math.min(this.w, Math.ceil(bb[2])), y1 = Math.min(this.h, Math.ceil(bb[3]));
      if (!(x1 > x0 && y1 > y0) || (x1 - x0) * (y1 - y0) > 16e6) return null;
      const cv = this.env.createCanvas(x1 - x0, y1 - y0);
      if (!cv) return null;
      const tok = { ctx: this.ctx, st: this.st, saves: this.saves, w: this.w, h: this.h, cv, x0, y0, alpha: gs.fillAlpha, blend: gs.blend };
      this.ctx = cv.getContext('2d'); this.st = {}; this.saves = [0]; this.w = x1 - x0; this.h = y1 - y0;
      gs.ctm = mul(gs.ctm, [1, 0, 0, 1, -x0, -y0]);
      return tok;
    }
    endGroup(it, tok) {
      this.restoreAll();
      this.ctx = tok.ctx; this.st = tok.st; this.saves = tok.saves; this.w = tok.w; this.h = tok.h;
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.setAlpha(tok.alpha); this.setBlend(tok.blend);
      this.ctx.drawImage(tok.cv, tok.x0, tok.y0);
    }
  }

  // ---------- text device ----------
  const LIGS = { '\uFB00': 'ff', '\uFB01': 'fi', '\uFB02': 'fl', '\uFB03': 'ffi', '\uFB04': 'ffl', '\uFB05': 'st', '\uFB06': 'st' };
  function normText(s) {
    if (!s) return '';
    let plain = true;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c < 32 || c > 126) { plain = false; break; } }
    if (plain) return s;
    let out = '';
    for (const ch of s) {
      const c = ch.codePointAt(0);
      if (c < 32) { if (c === 9 || c === 10 || c === 13) out += ' '; continue; }
      if (c === 0xA0) out += ' ';
      else if (c === 0xAD) out += '-';
      else if (c >= 0xFB00 && c <= 0xFB06) out += LIGS[ch];
      else if (c !== 0xFEFF && c !== 0x200B) out += ch;
    }
    return out;
  }
  class TextDevice {
    constructor(env) { this.kind = 'text'; this.env = env; this.items = []; this.run = null; }
    save() {} restore() {} paintPath() {} beginText() {} endText() {} image() {} shading() {}
    glyph(it, font, g, trm, dx, dy) {
      const size = Math.hypot(trm[2], trm[3]);
      if (!(size > 0) || !isFinite(size)) return;
      const x = trm[4], y = trm[5];
      if (!isFinite(x) || !isFinite(y)) return;
      let ux = 1, uy = 0;
      if (font.vertical) { const l = Math.hypot(dx, dy); if (l > 0) { ux = dx / l; uy = dy / l; } else { ux = 0; uy = 1; } }
      else { const l = Math.hypot(trm[0], trm[1]); if (l > 0) { ux = trm[0] / l; uy = trm[1] / l; } }
      const str = normText(g.unicode), space = str === ' ' || (str === '' && !!g.isSpace) || (str.length > 0 && !str.trim());
      let r = this.run;
      if (r) {
        const rx = x - r.ex, ry = y - r.ey, along = rx * r.ux + ry * r.uy, perp = ry * r.ux - rx * r.uy, tol = Math.max(size, r.size);
        if (font !== r.font || Math.abs(size - r.size) > 0.05 * tol || ux * r.ux + uy * r.uy < 0.995 || Math.abs(perp) > 0.3 * tol || along > (this.splitGap || 1.5) * tol || along < -0.5 * tol) { this.flush(); r = null; }
        else if (str && !space) {
          // word break: a visible gap after the last inked glyph; an explicit space glyph needs less of it
          // (space glyphs that are kerned back over the previous glyph, e.g. after ligatures, add nothing)
          const gap = (x - r.ix) * r.ux + (y - r.iy) * r.uy;
          if (gap > (r.pending ? 0.08 : 0.2) * tol) r.str += ' ';
          r.pending = false;
        }
      }
      if (!r) {
        if (space || !str) return;
        r = this.run = { str: '', x, y, ux, uy, size, font, ex: x, ey: y, ix: x, iy: y, pending: false };
      }
      if (space) r.pending = true;
      else { r.str += str; r.ix = x + dx; r.iy = y + dy; } // glyphs without Unicode are still ink
      r.ex = x + dx; r.ey = y + dy;
    }
    flush() {
      const r = this.run;
      if (!r) return;
      this.run = null;
      const s = r.str.replace(/\s+$/, '');
      if (!s) return;
      const width = (r.ix - r.x) * r.ux + (r.iy - r.y) * r.uy;
      let angle = -Math.atan2(r.uy, r.ux) * 180 / Math.PI;
      if (Math.abs(angle) < 1e-9) angle = 0;
      const f = r.font;
      this.items.push({ str: s, x: round3(r.x), y: round3(r.y), width: round3(Math.max(0, width)), height: round3(r.size), fontSize: round3(r.size),
        fontName: (f && (f.name || f.baseFont)) || '', bold: !!(f && f.bold), italic: !!(f && f.italic), angle: round3(angle) });
    }
  }
  class ImageDevice {
    constructor(env) { this.kind = 'image'; this.env = env; this.out = []; }
    save() {} restore() {} paintPath() {} beginText() {} endText() {} glyph() {} shading() {}
    image(it, img, gs) {
      const b = rectBounds([0, 0, 1, 1], gs.ctm);
      this.out.push({ x: round3(b[0]), y: round3(b[1]), width: round3(b[2] - b[0]), height: round3(b[3] - b[1]), image: img });
    }
  }
  function groupLines(items) {
    const recs = [];
    for (const it of items || []) {
      if (!it || typeof it.str !== 'string' || !it.str.length || !isNum(it.x) || !isNum(it.y)) continue;
      const ang = isNum(it.angle) ? it.angle : 0, a = ang * Math.PI / 180, ux = Math.cos(a), uy = -Math.sin(a);
      const h = it.height > 0 ? it.height : (it.fontSize > 0 ? it.fontSize : 10);
      recs.push({ it, ab: Math.round(ang / 3), u: it.x * ux + it.y * uy, v: it.y * ux - it.x * uy, w: it.width > 0 ? it.width : 0, h, ux, uy });
    }
    recs.sort((p, q) => p.ab - q.ab || p.v - q.v || p.u - q.u);
    const raw = [];
    let cur = null;
    // a line: items whose baseline is within 0.6 x the smaller font size of the line's baseline (the text-length
    // weighted mean, so superscripts and subscripts join their line, but small text next to a large heading does not)
    for (const r of recs) {
      const n = r.it.str.length || 1;
      if (cur && cur.ab === r.ab && Math.abs(r.v - cur.v) <= 0.6 * Math.min(cur.h, r.h)) {
        cur.recs.push(r); cur.v = (cur.v * cur.n + r.v * n) / (cur.n + n); cur.n += n;
        if (n > cur.bestN) { cur.bestN = n; cur.h = r.h; }
      } else { cur = { ab: r.ab, v: r.v, h: r.h, n, bestN: n, recs: [r] }; raw.push(cur); }
    }
    const lines = [];
    for (const L of raw) {
      L.recs.sort((p, q) => p.u - q.u);
      let part = null, end = 0;
      const emit = () => { if (part) lines.push(part); };
      for (const r of L.recs) {
        const gap = part ? r.u - end : 0;
        if (part && gap > 3 * Math.max(part.height, r.h)) { emit(); part = null; }
        const x1 = r.it.x + r.w * r.ux, y1 = r.it.y + r.w * r.uy;
        if (!part) part = { y: r.it.y, x0: Math.min(r.it.x, x1), x1: Math.max(r.it.x, x1), height: r.h, items: [r.it], text: r.it.str };
        else {
          if (gap > 0.15 * Math.min(part.height, r.h) && !/\s$/.test(part.text) && !/^\s/.test(r.it.str)) part.text += ' ';
          part.text += r.it.str; part.items.push(r.it);
          part.x0 = Math.min(part.x0, r.it.x, x1); part.x1 = Math.max(part.x1, r.it.x, x1); if (r.h > part.height) part.height = r.h;
        }
        end = Math.max(part.items.length > 1 ? end : -Infinity, r.u + r.w);
      }
      emit();
    }
    // rows top-to-bottom, then left-to-right within a row
    lines.sort((p, q) => p.y - q.y);
    const out = [];
    for (let i = 0; i < lines.length;) {
      let j = i + 1;
      while (j < lines.length && Math.abs(lines[j].y - lines[i].y) <= 0.5 * Math.min(lines[i].height, lines[j].height)) j++;
      const row = lines.slice(i, j).sort((p, q) => p.x0 - q.x0);
      for (const l of row) out.push({ y: round3(l.y), x0: round3(l.x0), x1: round3(l.x1), height: round3(l.height), items: l.items, text: l.text });
      i = j;
    }
    return out;
  }

  // ---------- viewport and public API ----------
  function pageBox(doc, pageIndex) {
    const R = (v) => doc.resolve(v), page = doc.getPageDict(pageIndex);
    const rect = (v) => { v = R(v); return Array.isArray(v) ? toRect(v.slice(0, 4).map((x) => +R(x))) : null; };
    let mb = rect(page.get('MediaBox'));
    if (!mb || mb[2] - mb[0] < 1 || mb[3] - mb[1] < 1) mb = [0, 0, 612, 792];
    let box = mb;
    const cb = rect(page.get('CropBox'));
    if (cb) { const i = [Math.max(cb[0], mb[0]), Math.max(cb[1], mb[1]), Math.min(cb[2], mb[2]), Math.min(cb[3], mb[3])]; if (i[2] - i[0] >= 1 && i[3] - i[1] >= 1) box = i; }
    const rot = +R(page.get('Rotate')) || 0;
    return { page, box, rot };
  }
  function viewport(doc, pageIndex, opts) {
    opts = opts || {};
    const g = pageBox(doc, pageIndex), s = opts.scale > 0 && isFinite(opts.scale) ? +opts.scale : 1;
    const rot = (((Math.round((g.rot + (+opts.rotation || 0)) / 90) * 90) % 360) + 360) % 360;
    const [x0, y0, x1, y1] = g.box, W = x1 - x0, H = y1 - y0;
    let t;
    if (rot === 90) t = [0, s, s, 0, -y0 * s, -x0 * s];
    else if (rot === 180) t = [-s, 0, 0, s, x1 * s, -y0 * s];
    else if (rot === 270) t = [0, -s, -s, 0, y1 * s, x1 * s];
    else t = [s, 0, 0, -s, -x0 * s, y1 * s];
    t = t.map((v) => (v === 0 ? 0 : v)); // no -0
    const swap = rot === 90 || rot === 270, ti = inv(t);
    return {
      width: (swap ? H : W) * s, height: (swap ? W : H) * s, scale: s, rotation: rot, transform: t, box: g.box.slice(),
      toDevice: (x, y) => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]],
      toPdf: (x, y) => [ti[0] * x + ti[2] * y + ti[4], ti[1] * x + ti[3] * y + ti[5]],
    };
  }
  function defaultCanvasFactory() {
    if (typeof OffscreenCanvas !== 'undefined') return (w, h) => { try { return new OffscreenCanvas(Math.max(1, w | 0), Math.max(1, h | 0)); } catch (e) { return null; } };
    if (typeof document !== 'undefined' && document.createElement) return (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, w | 0); c.height = Math.max(1, h | 0); return c; };
    return null;
  }
  async function pageOps(env, page) {
    const R = (v) => env.doc.resolve(v), PdfStream = P().PdfStream, c = R(page.get('Contents'));
    const list = (Array.isArray(c) ? c.map(R) : [c]).filter((s) => s instanceof PdfStream);
    const parts = await Promise.all(list.map((s) => streamBytesEnv(env, s)));
    if (parts.length === 1) return lexContent(parts[0]);
    let n = 0; for (const p of parts) n += p.length + 1;
    const all = new Uint8Array(n); let o = 0;
    for (const p of parts) { all.set(p, o); o += p.length; all[o++] = 10; }
    return lexContent(all);
  }
  function collectAnnots(env, page, pre, pageRes) {
    const doc = env.doc, R = (v) => doc.resolve(v), PdfStream = P().PdfStream, out = [];
    const list = R(page.get('Annots'));
    if (!Array.isArray(list)) return out;
    let dr = null;
    try { const cat = R(doc.catalogRef), af = cat instanceof Map ? R(cat.get('AcroForm')) : null, d = af instanceof Map ? R(af.get('DR')) : null; if (d instanceof Map) dr = d; } catch (e) { dr = null; }
    for (const ref of list.slice(0, 5000)) {
      try {
        const a = R(ref);
        if (!(a instanceof Map)) continue;
        const st = nm(R(a.get('Subtype')));
        if (st === 'Popup') continue;
        const flags = +R(a.get('F')) || 0;
        if (env.intent === 'print' ? (!(flags & 4) || (flags & 2)) : ((flags & 2) || (flags & 32))) continue;
        const rv = R(a.get('Rect')), rect = Array.isArray(rv) ? toRect(rv.slice(0, 4).map((x) => +R(x))) : null;
        if (!rect) continue;
        const ap = R(a.get('AP'));
        if (!(ap instanceof Map)) continue;
        let n = R(ap.get('N'));
        if (n instanceof Map) { const as = nm(R(a.get('AS'))); n = as !== null ? R(n.get(as)) : (n.size === 1 ? R(n.values().next().value) : null); }
        if (!(n instanceof PdfStream)) continue;
        const item = { rect, oc: a.has('OC') ? a.get('OC') : null, entry: null };
        pre.track(pre.formEntry(n, st === 'Widget' && dr ? dr : pageRes, 0).then((e) => { item.entry = e; }));
        out.push(item);
      } catch (e) { warn(env, 'Annotation skipped: ' + (e && e.message)); }
    }
    return out;
  }
  async function prepare(doc, pageIndex, mode, opts) {
    const env = makeEnv(doc, pageIndex, { mode, intent: opts.intent, maxOps: opts.maxOperators, createCanvas: opts.createCanvas, Path2D: opts.Path2D, warnings: opts.warnings,
      darken: opts.textDarkening === false ? 0 : opts.textDarkening, snap: opts.snapText, crisp: opts.crispImages, minLine: opts.minLineWidth });
    await deviceSpaces(env);
    const page = doc.getPageDict(pageIndex), r0 = doc.resolve(page.get('Resources')), res = r0 instanceof Map ? r0 : null;
    const ops = await pageOps(env, page);
    const pre = new Preloader(env);
    pre.content(ops, res, 0);
    const annots = mode === 'render' && opts.annotations !== false ? collectAnnots(env, page, pre, res) : [];
    await pre.drain();
    return { env, page, res, ops, annots };
  }
  async function renderPage(doc, pageIndex, canvas, opts) {
    opts = opts || {};
    const warnings = [];
    let scale = opts.scale > 0 && isFinite(opts.scale) ? +opts.scale : 1;
    let vp = viewport(doc, pageIndex, { scale, rotation: opts.rotation });
    const MAX_SIDE = 16384, MAX_PIX = 16777216;
    const f = Math.min(1, MAX_SIDE / vp.width, MAX_SIDE / vp.height, Math.sqrt(MAX_PIX / Math.max(1, vp.width * vp.height)));
    if (f < 1) {
      scale *= f * 0.999;
      vp = viewport(doc, pageIndex, { scale, rotation: opts.rotation });
      warnings.push('Scale reduced to ' + round3(scale) + ' to stay within the canvas size limit');
    }
    const W = Math.max(1, Math.min(MAX_SIDE, Math.round(vp.width))), H = Math.max(1, Math.min(MAX_SIDE, Math.round(vp.height)));
    const createCanvas = opts.canvasFactory || defaultCanvasFactory();
    const prep = await prepare(doc, pageIndex, 'render', Object.assign({}, opts, { warnings, createCanvas }));
    const env = prep.env;
    if (!canvas) canvas = createCanvas ? createCanvas(W, H) : null;
    if (!canvas) throw new Error('renderPage needs a canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    if (opts.background === null || opts.background === 'transparent') ctx.clearRect(0, 0, W, H);
    else { ctx.fillStyle = opts.background || '#ffffff'; ctx.fillRect(0, 0, W, H); }
    const dev = new CanvasDevice(ctx, env, W, H);
    try { new Interp(env, dev, vp.transform).runOps(prep.ops, env.rc(prep.res), vp.transform); } catch (e) { warn(env, 'Page content failed: ' + (e && e.message)); }
    dev.restoreAll();
    for (const an of prep.annots) {
      if (!an.entry || env.aborted || (an.oc && !env.ocVisible(an.oc))) continue;
      try {
        const e = an.entry;
        if (!e.bbox) continue;
        const tb = rectBounds(e.bbox, e.matrix || IDENT), r = an.rect, bw = tb[2] - tb[0], bh = tb[3] - tb[1];
        const sx = bw > 0 ? (r[2] - r[0]) / bw : 1, sy = bh > 0 ? (r[3] - r[1]) / bh : 1;
        const A = [sx, 0, 0, sy, r[0] - tb[0] * sx, r[1] - tb[1] * sy], ctm = mul(A, vp.transform);
        new Interp(env, dev, ctm).runForm(e);
      } catch (err) { warn(env, 'Annotation failed: ' + (err && err.message)); }
      dev.restoreAll();
    }
    return { width: W, height: H, scale, warnings: env.warnings };
  }
  async function getTextContent(doc, pageIndex, opts) {
    opts = opts || {};
    const vp = viewport(doc, pageIndex, { scale: 1 });
    const prep = await prepare(doc, pageIndex, 'text', opts);
    const dev = new TextDevice(prep.env);
    if (opts.splitGap > 0) dev.splitGap = opts.splitGap; // em; runs split on larger gaps (default 1.5)
    try { new Interp(prep.env, dev, vp.transform).runOps(prep.ops, prep.env.rc(prep.res), vp.transform); } catch (e) { warn(prep.env, 'Text extraction failed: ' + (e && e.message)); }
    dev.flush();
    return { width: vp.width, height: vp.height, items: dev.items, warnings: prep.env.warnings };
  }
  async function getImages(doc, pageIndex, opts) {
    opts = opts || {};
    const vp = viewport(doc, pageIndex, { scale: 1 });
    const prep = await prepare(doc, pageIndex, 'images', opts);
    const dev = new ImageDevice(prep.env);
    try { new Interp(prep.env, dev, vp.transform).runOps(prep.ops, prep.env.rc(prep.res), vp.transform); } catch (e) { warn(prep.env, 'Image extraction failed: ' + (e && e.message)); }
    return dev.out;
  }
  async function renderToBlob(doc, pageIndex, opts) {
    opts = opts || {};
    const factory = opts.canvasFactory || defaultCanvasFactory(), canvas = factory ? factory(1, 1) : null;
    if (!canvas) throw new Error('renderToBlob needs a browser canvas');
    await renderPage(doc, pageIndex, canvas, opts);
    const type = opts.type || 'image/png', q = opts.quality;
    if (typeof canvas.convertToBlob === 'function') return canvas.convertToBlob({ type, quality: q });
    return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode the page image'))), type, q));
  }

  const BTRender = {
    lexContent, viewport, renderPage, getTextContent, groupLines, getImages, renderToBlob,
    // testing hook: force or clear sibling modules, e.g. BTRender._setModules({fonts: null}) -> fallback fonts
    _setModules(o) { for (const k of ['pdf', 'fonts', 'image']) { if (o && Object.prototype.hasOwnProperty.call(o, k)) overrides[k] = o[k]; else delete overrides[k]; } },
    _internal: { parseToUnicode, fallbackFont, normText },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = BTRender;
  if (root) root.BTRender = BTRender;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
