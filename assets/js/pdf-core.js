/*
 * pdf-core.js - BTPdf: dependency-free, client-side PDF engine for BlueTEXT tool pages.
 * Files never leave the browser. Plain ES2020, no modules. Exposes window.BTPdf
 * (and module.exports under node, where zlib is used instead of (De)CompressionStream).
 *
 * API (page arguments are always 0-based page INDEXES; coordinates are PDF points,
 * origin bottom-left of the page AS DISPLAYED, i.e. after /Rotate is applied):
 *
 *   await BTPdf.load(bytes: Uint8Array|ArrayBuffer) -> PdfDoc
 *       Throws Error('This PDF is password-protected/encrypted') (err.code='ENCRYPTED')
 *       or Error('Not a PDF file') (err.code='NOT_PDF'). Broken xref -> object scan fallback.
 *   BTPdf.createDocument() -> PdfDoc (empty, 0 pages)
 *   BTPdf.merge(docs: PdfDoc[]) -> PdfDoc            (sync; new doc with every page)
 *   BTPdf.extractPages(doc, indices) -> PdfDoc        (sync; new doc with those pages)
 *   BTPdf.widthOf(text, font='Helvetica', size=12) -> number (points)
 *   BTPdf.zip(files: [{name, data: Uint8Array|string, date?: Date}]) -> Uint8Array (stored ZIP)
 *   BTPdf.crc32(bytes) -> number
 *   await BTPdf.inflate(bytes) / await BTPdf.deflate(bytes) -> Uint8Array
 *   await BTPdf.decodePng(bytes) -> {width, height, rgba: Uint8Array}
 *   BTPdf.jpegInfo(bytes) -> {width, height, components} | null
 *   BTPdf.download(bytes, filename, mime='application/pdf')  (browser only)
 *   BTPdf.FONTS -> list of supported standard font names
 *
 * PdfDoc (sync unless marked async):
 *   doc.pageCount                       number
 *   doc.version                         header version string e.g. '1.7'
 *   doc.getPages() -> [{index, width, height, rotate, mediaWidth, mediaHeight, box:[x0,y0,x1,y1]}]
 *                     width/height = displayed size (swapped for 90/270 rotation)
 *   doc.getInfo() -> {Title, Author, Subject, Keywords, Creator, Producer, CreationDate, ModDate} (strings, '' if absent)
 *   doc.setInfo(obj)                    any of those keys; string|Date; null/'' removes
 *   doc.copyPages(srcDoc, indices?) -> number[]   appends copies (resources, annotations kept), returns new indexes
 *   doc.removePages(indices)            throws if it would remove every page? no - allowed (0 pages)
 *   doc.rotatePages(indices|null, deg)  adds deg (multiple of 90) to each page's rotation; null = all
 *   doc.setRotation(indices|null, deg)  sets absolute rotation
 *   doc.reorder(order: number[])        new page list = order.map(i => old[i]); subsets/duplicates allowed
 *   doc.insertBlankPage(index, w?, h?) -> index   w/h default to neighbour page size (else A4)
 *   doc.addPage(w=595.28, h=841.89) -> index
 *   doc.drawText(page, {text, x, y, size=12, font='Helvetica', color=[0,0,0], opacity=1, rotate=0, lineHeight=size*1.2})
 *       text may contain \n. Colors 0..1 (or 0..255, auto-detected). Non-WinAnsi chars become '?'.
 *   doc.drawRect(page, {x, y, w, h, color=[0,0,0]|null, borderColor=null, borderWidth=1, opacity=1})
 *   doc.drawLine(page, {x1, y1, x2, y2, color=[0,0,0], width=1, opacity=1})
 *   doc.embedJpeg(bytes) -> img {id, width, height}
 *   await doc.embedRgba(rgba, w, h) -> img     (Flate + SMask if any alpha < 255)
 *   await doc.embedPng(bytes) -> img
 *   doc.drawImage(page, img, {x=0, y=0, w=img.width, h=keeps aspect, opacity=1, rotate=0})
 *   doc.drawImageJpeg(page, bytes, opts) -> img
 *   await doc.drawImagePng(page, bytes, opts) -> img
 *   await doc.drawImageRgba(page, rgba, w, h, opts) -> img
 *   doc.listImages() -> [{page, name, id, width, height, filter, bytes, colorSpace, bpc, hasSMask, length}]
 *       bytes = raw (still-encoded) stream data; filter = 'DCTDecode'|'FlateDecode'|... or '' (array -> joined by ',')
 *   doc.replaceImageStream(id, {bytes, filter='DCTDecode', width, height, colorSpace='DeviceRGB', bpc=8})
 *   await doc.decodeStreamById(id) -> Uint8Array  (Flate/AHx/A85/LZW-free; throws for DCT etc)
 *   await doc.save({compress=true}) -> Uint8Array   clean full rewrite: renumbered, only reachable objects,
 *       classic xref table, new /ID. compress flate-encodes unfiltered streams.
 *   doc.getPageDict(i) / doc.resolve(v) / doc.getObject(num)  low-level access.
 *
 * Example:
 *   const a = await BTPdf.load(new Uint8Array(await fileA.arrayBuffer()));
 *   const b = await BTPdf.load(bytesB);
 *   const out = BTPdf.merge([a, b]);
 *   out.rotatePages([0], 90);
 *   out.drawText(0, {text: 'CONFIDENTIAL', x: 50, y: 50, size: 40, color: [1,0,0], opacity: 0.3, rotate: 45});
 *   const pdfBytes = await out.save();
 */
(function (root) {
  'use strict';

  const IS_NODE = typeof process !== 'undefined' && process.versions && process.versions.node && typeof require === 'function';

  // ---------- primitive types ----------
  class PdfName { constructor(n) { this.name = n; } }
  const NAMES = new Map();
  function N(n) { let v = NAMES.get(n); if (!v) { v = new PdfName(n); NAMES.set(n, v); } return v; }
  class PdfRef { constructor(num, gen) { this.num = num; this.gen = gen || 0; } }
  class PdfString { constructor(bytes, hex) { this.bytes = bytes; this.hex = !!hex; } }
  class PdfStream { constructor(dict, data) { this.dict = dict; this.data = data; } }
  class Kw { constructor(v) { this.v = v; } }
  class NewRef { constructor(n) { this.n = n; } }

  const isDict = (v) => v instanceof Map;
  const nameOf = (v) => (v instanceof PdfName ? v.name : null);

  // ---------- byte helpers ----------
  function latin1(b, s, e) {
    let out = '';
    for (let i = s; i < e; i += 8192) out += String.fromCharCode.apply(null, b.subarray(i, Math.min(e, i + 8192)));
    return out;
  }
  function strBytes(s) { const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255; return u; }
  function concat(arrs) {
    let n = 0; for (const a of arrs) n += a.length;
    const o = new Uint8Array(n); let p = 0; for (const a of arrs) { o.set(a, p); p += a.length; } return o;
  }
  function indexOfBytes(buf, pat, from) {
    const f = pat[0], L = pat.length;
    outer: for (let i = from || 0; i <= buf.length - L; i++) {
      if (buf[i] !== f) continue;
      for (let j = 1; j < L; j++) if (buf[i + j] !== pat[j]) continue outer;
      return i;
    }
    return -1;
  }
  function lastIndexOfBytes(buf, pat, from) {
    const L = pat.length;
    outer: for (let i = Math.min(from == null ? buf.length - L : from, buf.length - L); i >= 0; i--) {
      for (let j = 0; j < L; j++) if (buf[i + j] !== pat[j]) continue outer;
      return i;
    }
    return -1;
  }
  const startsAt = (buf, pos, s) => { for (let i = 0; i < s.length; i++) if (buf[pos + i] !== s.charCodeAt(i)) return false; return true; };

  // ---------- compression ----------
  async function pipeStream(data, Ctor, fmt) {
    const ds = new Ctor(fmt);
    const w = ds.writable.getWriter();
    w.write(data).catch(() => {}); w.close().catch(() => {});
    const r = ds.readable.getReader(); const chunks = []; let err = null;
    try { for (;;) { const { done, value } = await r.read(); if (done) break; chunks.push(value); } } catch (e) { err = e; }
    return { out: concat(chunks), err };
  }
  async function inflate(data) {
    if (IS_NODE) {
      const zlib = require('zlib');
      try { return new Uint8Array(zlib.inflateSync(data)); } catch (e) {
        try { return new Uint8Array(zlib.inflateSync(data, { finishFlush: zlib.constants.Z_SYNC_FLUSH })); } catch (e2) {
          try { return new Uint8Array(zlib.inflateRawSync(data.subarray(2), { finishFlush: zlib.constants.Z_SYNC_FLUSH })); } catch (e3) { throw new Error('Corrupt Flate stream'); }
        }
      }
    }
    let r = await pipeStream(data, DecompressionStream, 'deflate');
    if (r.err && !r.out.length) r = await pipeStream(data.subarray(2), DecompressionStream, 'deflate-raw');
    if (r.err && !r.out.length) throw new Error('Corrupt Flate stream');
    return r.out;
  }
  async function deflate(data) {
    if (IS_NODE) return new Uint8Array(require('zlib').deflateSync(data));
    const r = await pipeStream(data, CompressionStream, 'deflate');
    if (r.err) throw r.err; return r.out;
  }

  function pngUnfilter(raw, stride, bpp) {
    const rows = Math.floor(raw.length / (stride + 1));
    const out = new Uint8Array(rows * stride);
    for (let y = 0; y < rows; y++) {
      const f = raw[y * (stride + 1)], s = y * (stride + 1) + 1, o = y * stride;
      for (let x = 0; x < stride; x++) {
        const v = raw[s + x];
        const a = x >= bpp ? out[o + x - bpp] : 0, b = y ? out[o - stride + x] : 0, c = (x >= bpp && y) ? out[o - stride + x - bpp] : 0;
        let r;
        switch (f) {
          case 1: r = v + a; break;
          case 2: r = v + b; break;
          case 3: r = v + ((a + b) >> 1); break;
          case 4: { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); break; }
          default: r = v;
        }
        out[o + x] = r & 255;
      }
    }
    return out;
  }
  function applyPredictor(data, parms) {
    if (!isDict(parms)) return data;
    const pred = parms.get('Predictor') || 1;
    if (pred < 2) return data;
    const colors = parms.get('Colors') || 1, bpc = parms.get('BitsPerComponent') || 8, cols = parms.get('Columns') || 1;
    const bpp = Math.max(1, (colors * bpc) >> 3), stride = Math.ceil(cols * colors * bpc / 8);
    if (pred >= 10) return pngUnfilter(data, stride, bpp);
    if (pred === 2 && bpc === 8) {
      const out = new Uint8Array(data);
      for (let r = 0; r + stride <= out.length; r += stride) for (let i = bpp; i < stride; i++) out[r + i] = (out[r + i] + out[r + i - bpp]) & 255;
      return out;
    }
    return data;
  }
  function asciiHex(d) {
    const out = []; let hi = -1;
    for (const c of d) {
      if (c === 62) break;
      const v = c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1;
      if (v < 0) continue;
      if (hi < 0) hi = v; else { out.push(hi * 16 + v); hi = -1; }
    }
    if (hi >= 0) out.push(hi * 16);
    return new Uint8Array(out);
  }
  function ascii85(d) {
    const out = []; let tup = [], i = 0;
    if (d[0] === 60 && d[1] === 126) i = 2;
    for (; i < d.length; i++) {
      const c = d[i];
      if (c === 126) break;
      if (c === 122 && !tup.length) { out.push(0, 0, 0, 0); continue; }
      if (c < 33 || c > 117) continue;
      tup.push(c - 33);
      if (tup.length === 5) { let v = 0; for (const t of tup) v = v * 85 + t; out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); tup = []; }
    }
    if (tup.length > 1) {
      const n = tup.length; while (tup.length < 5) tup.push(84);
      let v = 0; for (const t of tup) v = v * 85 + t;
      const b = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]; for (let k = 0; k < n - 1; k++) out.push(b[k]);
    }
    return new Uint8Array(out);
  }
  async function decodeStream(stream, resolve) {
    resolve = resolve || ((x) => x);
    let filters = resolve(stream.dict.get('Filter')), parms = resolve(stream.dict.get('DecodeParms') || stream.dict.get('DP'));
    let data = typeof stream.data === 'string' ? strBytes(stream.data) : stream.data;
    if (!filters) return data;
    if (!Array.isArray(filters)) { filters = [filters]; parms = [parms]; }
    if (!Array.isArray(parms)) parms = [parms];
    for (let i = 0; i < filters.length; i++) {
      const f = nameOf(resolve(filters[i])), p = resolve(parms[i]);
      if (f === 'FlateDecode' || f === 'Fl') data = applyPredictor(await inflate(data), p);
      else if (f === 'ASCIIHexDecode' || f === 'AHx') data = asciiHex(data);
      else if (f === 'ASCII85Decode' || f === 'A85') data = ascii85(data);
      else { const e = new Error('Unsupported filter ' + f); e.code = 'UNSUPPORTED_FILTER'; throw e; }
    }
    return data;
  }

  // ---------- lexer / parser ----------
  const WS = new Uint8Array(256); [0, 9, 10, 12, 13, 32].forEach((c) => { WS[c] = 1; });
  const DL = new Uint8Array(256); '()<>[]{}/%'.split('').forEach((c) => { DL[c.charCodeAt(0)] = 1; });

  class Lexer {
    constructor(buf, pos) { this.buf = buf; this.pos = pos || 0; }
    skipWS() {
      const b = this.buf; let p = this.pos;
      while (p < b.length) {
        const c = b[p];
        if (WS[c]) p++;
        else if (c === 37) { while (p < b.length && b[p] !== 10 && b[p] !== 13) p++; }
        else break;
      }
      this.pos = p;
    }
    regular() { const b = this.buf, s = this.pos; while (this.pos < b.length && !WS[b[this.pos]] && !DL[b[this.pos]]) this.pos++; return latin1(b, s, this.pos); }
    readInt() { this.skipWS(); const t = this.regular(); return /^[+-]?\d+$/.test(t) ? parseInt(t, 10) : null; }
    kw() { this.skipWS(); return this.regular(); }
  }

  function parseValue(lx, ctx) {
    lx.skipWS();
    const b = lx.buf, c = b[lx.pos];
    if (c === undefined) throw new Error('Unexpected EOF');
    if (c === 47) { // name
      lx.pos++; const s = lx.pos;
      while (lx.pos < b.length && !WS[b[lx.pos]] && !DL[b[lx.pos]]) lx.pos++;
      let n = latin1(b, s, lx.pos);
      if (n.indexOf('#') >= 0) n = n.replace(/#([0-9a-fA-F]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
      return N(n);
    }
    if (c === 40) return parseLiteral(lx);
    if (c === 60) {
      if (b[lx.pos + 1] === 60) { lx.pos += 2; return parseDict(lx, ctx); }
      lx.pos++; const s = lx.pos; while (lx.pos < b.length && b[lx.pos] !== 62) lx.pos++;
      const bytes = asciiHex(b.subarray(s, lx.pos)); lx.pos++;
      return new PdfString(bytes, true);
    }
    if (c === 91) {
      lx.pos++; const arr = [];
      for (;;) {
        lx.skipWS();
        if (lx.pos >= b.length) break;
        if (b[lx.pos] === 93) { lx.pos++; break; }
        if (startsAt(b, lx.pos, 'endobj')) break;
        const v = parseValue(lx, ctx);
        if (v instanceof Kw) continue;
        arr.push(v);
      }
      return arr;
    }
    if (DL[c]) { lx.pos++; return new Kw(String.fromCharCode(c)); }
    const t = lx.regular();
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) {
      const v = parseFloat(t);
      if (/^\d+$/.test(t)) { // possible ref
        const save = lx.pos; lx.skipWS();
        const s2 = lx.pos; const g = lx.regular();
        if (/^\d+$/.test(g)) {
          lx.skipWS();
          if (b[lx.pos] === 82 && (lx.pos + 1 >= b.length || WS[b[lx.pos + 1]] || DL[b[lx.pos + 1]])) { lx.pos++; return new PdfRef(v, parseInt(g, 10)); }
        }
        void s2; lx.pos = save;
      }
      return v;
    }
    if (t === 'true') return true;
    if (t === 'false') return false;
    if (t === 'null') return null;
    if (!t.length) { lx.pos++; return new Kw(''); }
    if (/^[+-]?[\d.]+/.test(t)) return parseFloat(t) || 0;
    return new Kw(t);
  }
  function parseLiteral(lx) {
    const b = lx.buf; lx.pos++; let depth = 1; const out = [];
    while (lx.pos < b.length) {
      let c = b[lx.pos++];
      if (c === 92) {
        c = b[lx.pos++];
        if (c === 110) out.push(10); else if (c === 114) out.push(13); else if (c === 116) out.push(9);
        else if (c === 98) out.push(8); else if (c === 102) out.push(12);
        else if (c === 13) { if (b[lx.pos] === 10) lx.pos++; }
        else if (c === 10) { /* continuation */ }
        else if (c >= 48 && c <= 55) {
          let v = c - 48;
          for (let k = 0; k < 2 && b[lx.pos] >= 48 && b[lx.pos] <= 55; k++) v = v * 8 + (b[lx.pos++] - 48);
          out.push(v & 255);
        } else if (c !== undefined) out.push(c);
        continue;
      }
      if (c === 40) depth++;
      else if (c === 41) { if (--depth === 0) break; }
      else if (c === 13) { if (b[lx.pos] === 10) lx.pos++; c = 10; }
      out.push(c);
    }
    return new PdfString(new Uint8Array(out), false);
  }
  function parseDict(lx, ctx) {
    const b = lx.buf, d = new Map();
    for (;;) {
      lx.skipWS();
      if (lx.pos >= b.length) break;
      if (b[lx.pos] === 62) { if (b[lx.pos + 1] === 62) { lx.pos += 2; break; } lx.pos++; continue; }
      if (startsAt(b, lx.pos, 'endobj') || startsAt(b, lx.pos, 'stream')) break;
      const k = parseValue(lx, ctx);
      if (!(k instanceof PdfName)) continue;
      lx.skipWS();
      if (b[lx.pos] === 62 && b[lx.pos + 1] === 62) { d.set(k.name, null); continue; }
      const v = parseValue(lx, ctx);
      if (v instanceof Kw) continue;
      d.set(k.name, v);
    }
    return d;
  }

  // ---------- text encoding ----------
  const WIN_EXTRA = { 0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02C6: 0x88, 0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C, 0x017D: 0x8E, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B, 0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F };
  function winAnsi(text) {
    const out = [];
    for (const ch of String(text)) {
      const c = ch.codePointAt(0);
      if (c === 9) { out.push(32); continue; }
      if ((c >= 32 && c < 127) || (c >= 0xA0 && c <= 0xFF)) out.push(c);
      else if (WIN_EXTRA[c]) out.push(WIN_EXTRA[c]);
      else if (c >= 32) out.push(63);
    }
    return out;
  }
  function textToPdfString(s) {
    s = String(s);
    if (/^[\x00-\x7e]*$/.test(s)) return new PdfString(strBytes(s), false);
    const out = [0xFE, 0xFF];
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); out.push(c >> 8, c & 255); }
    return new PdfString(new Uint8Array(out), true);
  }
  function pdfStringToText(v) {
    if (!(v instanceof PdfString)) return v == null ? '' : (v instanceof PdfName ? v.name : String(v));
    const b = v.bytes;
    if (b[0] === 0xFE && b[1] === 0xFF) { let s = ''; for (let i = 2; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1]); return s; }
    if (b[0] === 0xFF && b[1] === 0xFE) { let s = ''; for (let i = 2; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i + 1] << 8) | b[i]); return s; }
    if (b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF && typeof TextDecoder !== 'undefined') return new TextDecoder().decode(b.subarray(3));
    return latin1(b, 0, b.length);
  }
  function pdfDate(d) {
    const p = (n) => String(n).padStart(2, '0');
    return 'D:' + d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds()) + 'Z';
  }

  // ---------- fonts ----------
  const W_HELV = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
  const W_HELVB = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
  const W_TIMES = [250,333,408,500,500,833,778,180,333,333,500,564,250,333,250,278,500,500,500,500,500,500,500,500,500,500,278,278,564,564,564,444,921,722,667,667,722,611,556,722,722,333,389,722,611,889,722,722,556,722,667,556,611,722,722,944,722,722,611,333,278,333,469,500,333,444,500,444,500,444,333,500,500,278,278,500,278,778,500,500,500,500,333,389,278,500,500,722,500,500,444,480,200,480,541];
  const W_TIMESB = [250,333,555,500,500,1000,833,278,333,333,500,570,250,333,250,278,500,500,500,500,500,500,500,500,500,500,333,333,570,570,570,500,930,722,667,722,722,667,611,778,778,389,500,778,667,944,722,778,611,778,722,556,667,722,722,1000,722,722,667,333,278,333,581,500,333,500,556,444,556,444,333,500,556,278,333,556,278,833,556,500,556,556,444,389,333,556,500,722,500,500,444,394,220,394,520];
  const FONT_METRICS = {
    'Helvetica': [W_HELV, 556], 'Helvetica-Oblique': [W_HELV, 556], 'Helvetica-Bold': [W_HELVB, 556], 'Helvetica-BoldOblique': [W_HELVB, 556],
    'Times-Roman': [W_TIMES, 500], 'Times-Italic': [W_TIMES, 500], 'Times-Bold': [W_TIMESB, 500], 'Times-BoldItalic': [W_TIMESB, 500],
    'Courier': [null, 600], 'Courier-Bold': [null, 600], 'Courier-Oblique': [null, 600], 'Courier-BoldOblique': [null, 600],
  };
  function widthOf(text, font, size) {
    const m = FONT_METRICS[font] || FONT_METRICS.Helvetica; size = size == null ? 12 : size;
    let w = 0;
    for (const c of winAnsi(text)) w += m[0] && c >= 32 && c <= 126 ? m[0][c - 32] : m[1];
    return w * size / 1000;
  }

  // ---------- image helpers ----------
  function jpegInfo(b) {
    if (!b || b[0] !== 0xFF || b[1] !== 0xD8) return null;
    let p = 2, adobe = false;
    while (p + 4 < b.length) {
      if (b[p] !== 0xFF) { p++; continue; }
      const m = b[p + 1];
      if (m === 0xFF) { p++; continue; }
      if (m === 0xD8 || (m >= 0xD0 && m <= 0xD7) || m === 0x01) { p += 2; continue; }
      const len = (b[p + 2] << 8) | b[p + 3];
      if (m === 0xEE) adobe = true;
      if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
        return { height: (b[p + 5] << 8) | b[p + 6], width: (b[p + 7] << 8) | b[p + 8], components: b[p + 9], bpc: b[p + 4], adobe };
      }
      p += 2 + len;
    }
    return null;
  }
  async function decodePng(bytes) {
    const sig = [137, 80, 78, 71, 13, 10, 26, 10];
    for (let i = 0; i < 8; i++) if (bytes[i] !== sig[i]) throw new Error('Not a PNG file');
    const u32 = (p) => ((bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3]) >>> 0;
    let p = 8, w = 0, h = 0, bd = 8, ct = 0, il = 0, plte = null, trns = null; const idat = [];
    while (p + 8 <= bytes.length) {
      const L = u32(p), type = latin1(bytes, p + 4, p + 8), d = bytes.subarray(p + 8, p + 8 + L);
      if (type === 'IHDR') { w = u32(p + 8); h = u32(p + 12); bd = d[8]; ct = d[9]; il = d[12]; }
      else if (type === 'PLTE') plte = d; else if (type === 'tRNS') trns = d; else if (type === 'IDAT') idat.push(d);
      else if (type === 'IEND') break;
      p += 12 + L;
    }
    if (il) throw new Error('Interlaced PNG is not supported');
    const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct];
    if (!ch) throw new Error('Unsupported PNG color type');
    const bitsPP = ch * bd, bpp = Math.max(1, bitsPP >> 3), stride = Math.ceil(w * bitsPP / 8);
    const px = pngUnfilter(await inflate(concat(idat)), stride, bpp);
    const rgba = new Uint8Array(w * h * 4);
    const maxv = (1 << bd) - 1;
    const sample = (row, idx) => {
      if (bd === 8) return px[row + idx];
      if (bd === 16) return px[row + idx * 2];
      const bit = idx * bd, byte = px[row + (bit >> 3)];
      return (byte >> (8 - bd - (bit & 7))) & maxv;
    };
    const s16 = (row, idx) => (bd === 16 ? (px[row + idx * 2] << 8) | px[row + idx * 2 + 1] : sample(row, idx));
    for (let y = 0; y < h; y++) {
      const row = y * stride;
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4; let r, g, bl, a = 255;
        if (ct === 3) {
          const i = sample(row, x); r = plte[i * 3]; g = plte[i * 3 + 1]; bl = plte[i * 3 + 2];
          if (trns && i < trns.length) a = trns[i];
        } else if (ct === 0 || ct === 4) {
          const raw = sample(row, x * ch); const v = bd < 8 ? Math.round(raw * 255 / maxv) : raw;
          r = g = bl = v;
          if (ct === 4) a = sample(row, x * 2 + 1);
          else if (trns && trns.length >= 2 && s16(row, x) === ((trns[0] << 8) | trns[1])) a = 0;
        } else {
          r = sample(row, x * ch); g = sample(row, x * ch + 1); bl = sample(row, x * ch + 2);
          if (ct === 6) a = sample(row, x * ch + 3);
          else if (trns && trns.length >= 6 && s16(row, x * 3) === ((trns[0] << 8) | trns[1]) && s16(row, x * 3 + 1) === ((trns[2] << 8) | trns[3]) && s16(row, x * 3 + 2) === ((trns[4] << 8) | trns[5])) a = 0;
        }
        rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = bl; rgba[o + 3] = a;
      }
    }
    return { width: w, height: h, rgba };
  }

  // ---------- serialisation ----------
  function fmtNum(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '0';
    if (Number.isInteger(n)) return String(n);
    let s = n.toFixed(5).replace(/0+$/, '').replace(/\.$/, '');
    return s === '-0' ? '0' : s;
  }
  function fmtName(n) {
    let o = '/';
    for (let i = 0; i < n.length; i++) {
      const c = n.charCodeAt(i) & 255;
      if (c < 0x21 || c > 0x7e || '#()<>[]{}/%'.indexOf(n[i]) >= 0) o += '#' + c.toString(16).padStart(2, '0');
      else o += n[i];
    }
    return o;
  }
  function fmtString(s) {
    const b = s.bytes; let printable = !s.hex;
    if (printable) for (const c of b) if (c < 32 || c > 126) { printable = false; break; }
    if (!printable) { let h = '<'; for (const c of b) h += c.toString(16).padStart(2, '0'); return h + '>'; }
    let o = '(';
    for (const c of b) { const ch = String.fromCharCode(c); o += (ch === '(' || ch === ')' || ch === '\\') ? '\\' + ch : ch; }
    return o + ')';
  }
  function ser(v, mapRef) {
    if (v === null || v === undefined) return 'null';
    if (typeof v === 'number') return fmtNum(v);
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (v instanceof PdfName) return fmtName(v.name);
    if (v instanceof PdfString) return fmtString(v);
    if (v instanceof NewRef) return v.n + ' 0 R';
    if (v instanceof PdfRef) { const n = mapRef(v); return n ? n + ' 0 R' : 'null'; }
    if (Array.isArray(v)) return '[' + v.map((x) => ser(x, mapRef)).join(' ') + ']';
    if (isDict(v)) { let o = '<<'; for (const [k, x] of v) { if (x === undefined) continue; o += fmtName(k) + ' ' + ser(x, mapRef); } return o + '>>'; }
    if (v instanceof PdfStream) return ser(v.dict, mapRef);
    return 'null';
  }

  // ---------- document ----------
  class PdfDoc {
    constructor() {
      this.objects = new Map(); this.maxNum = 0; this.pages = []; this.trailer = new Map(); this.version = '1.7';
      this.catalogRef = null; this._memos = new Map(); this._fontRefs = {};
    }
    get pageCount() { return this.pages.length; }
    add(v) { const n = ++this.maxNum; this.objects.set(n, v); return new PdfRef(n, 0); }
    getObject(num) { const v = this.objects.get(num); return v === undefined ? null : v; }
    resolve(v) { let g = 0; while (v instanceof PdfRef && g++ < 32) v = this.getObject(v.num); return v === undefined ? null : v; }
    getPageDict(i) { const r = this.pages[i]; if (!r) throw new RangeError('Page index out of range: ' + i); return this.resolve(r); }
    _dictOf(v) { v = this.resolve(v); if (v instanceof PdfStream) return v.dict; return isDict(v) ? v : null; }

    _geom(i) {
      const p = this.getPageDict(i);
      const num = (a) => { a = this.resolve(a); return Array.isArray(a) && a.length >= 4 ? a.map((x) => +this.resolve(x) || 0) : null; };
      const mb = num(p.get('MediaBox')) || [0, 0, 612, 792];
      let box = num(p.get('CropBox')) || mb;
      box = [Math.min(box[0], box[2]), Math.min(box[1], box[3]), Math.max(box[0], box[2]), Math.max(box[1], box[3])];
      if (box[2] - box[0] < 1 || box[3] - box[1] < 1) box = [Math.min(mb[0], mb[2]), Math.min(mb[1], mb[3]), Math.max(mb[0], mb[2]), Math.max(mb[1], mb[3])];
      let rot = +this.resolve(p.get('Rotate')) || 0; rot = ((Math.round(rot / 90) * 90) % 360 + 360) % 360;
      const W = box[2] - box[0], H = box[3] - box[1];
      return { box, rot, W, H };
    }
    getPages() {
      return this.pages.map((_, i) => {
        const g = this._geom(i); const sw = g.rot === 90 || g.rot === 270;
        return { index: i, width: sw ? g.H : g.W, height: sw ? g.W : g.H, rotate: g.rot, mediaWidth: g.W, mediaHeight: g.H, box: g.box.slice() };
      });
    }

    // ----- info -----
    _infoDict(create) {
      let info = this.resolve(this.trailer.get('Info'));
      if (!isDict(info)) { if (!create) return null; info = new Map(); this.trailer.set('Info', this.add(info)); }
      else if (!(this.trailer.get('Info') instanceof PdfRef)) this.trailer.set('Info', this.add(info));
      return info;
    }
    getInfo() {
      const info = this._infoDict(false), out = {};
      for (const k of ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate']) out[k] = info ? pdfStringToText(this.resolve(info.get(k))) : '';
      return out;
    }
    setInfo(obj) {
      const info = this._infoDict(true);
      for (const k of Object.keys(obj || {})) {
        const v = obj[k];
        if (v === null || v === undefined || v === '') info.delete(k);
        else info.set(k, textToPdfString(v instanceof Date ? pdfDate(v) : v));
      }
    }

    // ----- page list operations -----
    _idx(indices) { if (indices == null) return this.pages.map((_, i) => i); return (Array.isArray(indices) ? indices : [indices]).filter((i) => i >= 0 && i < this.pages.length); }
    removePages(indices) { const s = new Set(this._idx(indices)); this.pages = this.pages.filter((_, i) => !s.has(i)); }
    rotatePages(indices, deg) {
      for (const i of this._idx(indices)) { const p = this.getPageDict(i); const cur = +this.resolve(p.get('Rotate')) || 0; p.set('Rotate', (((Math.round((cur + (+deg || 0)) / 90) * 90) % 360) + 360) % 360); }
    }
    setRotation(indices, deg) { for (const i of this._idx(indices)) this.getPageDict(i).set('Rotate', (((Math.round((+deg || 0) / 90) * 90) % 360) + 360) % 360); }
    _dupPage(ref) {
      const src = this.resolve(ref), d = new Map(src);
      d.delete('Annots'); d.delete('StructParents');
      return this.add(d);
    }
    reorder(order) {
      const seen = new Set(), out = [];
      for (const i of order) {
        const r = this.pages[i]; if (!r) continue;
        if (seen.has(r.num)) out.push(this._dupPage(r)); else { seen.add(r.num); out.push(r); }
      }
      this.pages = out;
    }
    _newPageDict(w, h) {
      const d = new Map([['Type', N('Page')], ['MediaBox', [0, 0, w, h]], ['Resources', new Map()]]);
      return this.add(d);
    }
    addPage(w, h) { this.pages.push(this._newPageDict(w || 595.28, h || 841.89)); return this.pages.length - 1; }
    insertBlankPage(index, w, h) {
      index = Math.max(0, Math.min(this.pages.length, index == null ? this.pages.length : index));
      if (!w || !h) {
        const nb = this.pages.length ? this.getPages()[Math.min(index, this.pages.length - 1)] : null;
        w = w || (nb ? nb.width : 595.28); h = h || (nb ? nb.height : 841.89);
      }
      this.pages.splice(index, 0, this._newPageDict(w, h)); return index;
    }

    // ----- copying across documents -----
    _clone(src, v, memo) {
      if (v instanceof PdfRef) {
        if (memo.has(v.num)) return memo.get(v.num);
        const obj = src.getObject(v.num);
        if (obj === null) return null;
        const d = obj instanceof PdfStream ? obj.dict : obj;
        if (isDict(d)) { const t = nameOf(d.get('Type')); if (t === 'Page' || t === 'Pages') return null; }
        const nr = new PdfRef(++this.maxNum, 0); memo.set(v.num, nr);
        this.objects.set(nr.num, this._clone(src, obj, memo));
        return nr;
      }
      if (Array.isArray(v)) return v.map((x) => this._clone(src, x, memo));
      if (isDict(v)) { const d = new Map(); for (const [k, x] of v) d.set(k, this._clone(src, x, memo)); return d; }
      if (v instanceof PdfStream) return new PdfStream(this._clone(src, v.dict, memo), v.data);
      return v;
    }
    copyPages(src, indices) {
      if (indices == null) indices = src.pages.map((_, i) => i);
      const out = [];
      if (src === this) { for (const i of indices) { if (!this.pages[i]) continue; this.pages.push(this._dupPage(this.pages[i])); out.push(this.pages.length - 1); } return out; }
      let memo = this._memos.get(src); if (!memo) { memo = new Map(); this._memos.set(src, memo); }
      for (const i of indices) {
        const sref = src.pages[i]; if (!sref) continue;
        const sp = src.resolve(sref);
        const nref = new PdfRef(++this.maxNum, 0);
        if (!memo.has(sref.num)) memo.set(sref.num, nref);
        const d = new Map();
        this.objects.set(nref.num, d);
        for (const [k, x] of sp) {
          if (k === 'Parent' || k === 'StructParents' || k === 'B') continue;
          d.set(k, this._clone(src, x, memo));
        }
        if (d.has('Annots')) {
          const a = this.resolve(d.get('Annots'));
          if (Array.isArray(a)) for (const an of a) { const ad = this.resolve(an); if (isDict(ad) && ad.has('P')) ad.set('P', nref); }
        }
        this.pages.push(nref); out.push(this.pages.length - 1);
      }
      return out;
    }

    // ----- drawing -----
    _visualCm(i) {
      const { box, rot, W, H } = this._geom(i), x0 = box[0], y0 = box[1];
      let m;
      if (rot === 90) m = [0, 1, -1, 0, x0 + W, y0];
      else if (rot === 180) m = [-1, 0, 0, -1, x0 + W, y0 + H];
      else if (rot === 270) m = [0, -1, 1, 0, x0, y0 + H];
      else m = [1, 0, 0, 1, x0, y0];
      return m.map(fmtNum).join(' ') + ' cm';
    }
    _resources(page) {
      let r = page.get('Resources'), rd = this.resolve(r);
      if (!isDict(rd)) { rd = new Map(); page.set('Resources', rd); }
      return rd;
    }
    _addRes(i, cat, key, makeValue) {
      const rd = this._resources(this.getPageDict(i));
      let cd = this.resolve(rd.get(cat));
      if (!isDict(cd)) { cd = new Map(); rd.set(cat, cd); }
      if (!cd._bt) cd._bt = {};
      if (cd._bt[key] && cd.has(cd._bt[key])) return cd._bt[key];
      const prefix = { Font: 'BTF', ExtGState: 'BTGS', XObject: 'BTIm' }[cat] || 'BTR';
      let n = 1; while (cd.has(prefix + n)) n++;
      cd.set(prefix + n, makeValue()); cd._bt[key] = prefix + n; return prefix + n;
    }
    _append(i, ops) {
      const p = this.getPageDict(i);
      if (!p._btOverlay || !this._ownsOverlay(p)) {
        const c = p.get('Contents'); let arr = [];
        const rc = this.resolve(c);
        if (Array.isArray(rc)) arr = rc.filter((x) => x instanceof PdfRef || x instanceof PdfStream).map((x) => (x instanceof PdfStream ? this.add(x) : x));
        else if (rc instanceof PdfStream) arr = [c instanceof PdfRef ? c : this.add(rc)];
        const ov = new PdfStream(new Map(), arr.length ? 'Q\n' : '');
        const list = [];
        if (arr.length) list.push(this.add(new PdfStream(new Map(), 'q\n')), ...arr);
        list.push(this.add(ov));
        p.set('Contents', list); p._btOverlay = ov; p._btOwner = this;
      }
      p._btOverlay.data += ops + '\n';
    }
    _ownsOverlay(p) { return p._btOwner === this; }
    _gs(i, opacity) {
      if (opacity == null || opacity >= 1) return '';
      const o = Math.max(0, +opacity);
      const n = this._addRes(i, 'ExtGState', 'a' + o, () => new Map([['Type', N('ExtGState')], ['ca', o], ['CA', o]]));
      return fmtName(n) + ' gs ';
    }
    _color(c, op) {
      if (!c) return '';
      let a = Array.isArray(c) ? c.slice(0, 3) : [0, 0, 0];
      if (a.some((x) => x > 1)) a = a.map((x) => x / 255);
      return a.map((x) => fmtNum(Math.max(0, Math.min(1, +x || 0)))).join(' ') + ' ' + op + ' ';
    }
    _font(name) {
      if (!FONT_METRICS[name]) name = 'Helvetica';
      if (!this._fontRefs[name] || !this.objects.has(this._fontRefs[name].num)) {
        this._fontRefs[name] = this.add(new Map([['Type', N('Font')], ['Subtype', N('Type1')], ['BaseFont', N(name)], ['Encoding', N('WinAnsiEncoding')]]));
      }
      return { name, ref: this._fontRefs[name] };
    }
    drawText(i, o) {
      o = o || {};
      const f = this._font(o.font || 'Helvetica'), size = +o.size || 12, lh = +o.lineHeight || size * 1.2;
      const fn = this._addRes(i, 'Font', f.name, () => f.ref);
      const a = (+o.rotate || 0) * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a);
      let ops = 'q ' + this._visualCm(i) + ' ' + this._gs(i, o.opacity) + this._color(o.color || [0, 0, 0], 'rg');
      ops += 'BT ' + fmtName(fn) + ' ' + fmtNum(size) + ' Tf ' + [cs, sn, -sn, cs, +o.x || 0, +o.y || 0].map(fmtNum).join(' ') + ' Tm ';
      String(o.text == null ? '' : o.text).split(/\r?\n/).forEach((line, k) => {
        if (k) ops += '0 ' + fmtNum(-lh) + ' Td ';
        ops += '<' + winAnsi(line).map((c) => c.toString(16).padStart(2, '0')).join('') + '> Tj ';
      });
      this._append(i, ops + 'ET Q');
    }
    drawRect(i, o) {
      o = o || {};
      let ops = 'q ' + this._visualCm(i) + ' ' + this._gs(i, o.opacity);
      const fill = o.color === undefined ? [0, 0, 0] : o.color, stroke = o.borderColor || null;
      ops += this._color(fill, 'rg') + this._color(stroke, 'RG') + (stroke ? fmtNum(o.borderWidth == null ? 1 : o.borderWidth) + ' w ' : '');
      ops += [o.x || 0, o.y || 0, o.w || 0, o.h || 0].map(fmtNum).join(' ') + ' re ' + (fill && stroke ? 'B' : fill ? 'f' : stroke ? 'S' : 'n') + ' Q';
      this._append(i, ops);
    }
    drawLine(i, o) {
      o = o || {};
      const ops = 'q ' + this._visualCm(i) + ' ' + this._gs(i, o.opacity) + this._color(o.color || [0, 0, 0], 'RG') + fmtNum(o.width == null ? 1 : o.width) + ' w ' +
        fmtNum(o.x1 || 0) + ' ' + fmtNum(o.y1 || 0) + ' m ' + fmtNum(o.x2 || 0) + ' ' + fmtNum(o.y2 || 0) + ' l S Q';
      this._append(i, ops);
    }
    embedJpeg(bytes) {
      bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      const info = jpegInfo(bytes); if (!info) throw new Error('Not a valid JPEG image');
      const cs = info.components === 1 ? 'DeviceGray' : info.components === 4 ? 'DeviceCMYK' : 'DeviceRGB';
      const d = new Map([['Type', N('XObject')], ['Subtype', N('Image')], ['Width', info.width], ['Height', info.height], ['ColorSpace', N(cs)], ['BitsPerComponent', 8], ['Filter', N('DCTDecode')]]);
      if (info.components === 4 && info.adobe) d.set('Decode', [1, 0, 1, 0, 1, 0, 1, 0]);
      const ref = this.add(new PdfStream(d, bytes));
      return { id: ref.num, width: info.width, height: info.height };
    }
    async embedRgba(rgba, w, h) {
      const n = w * h, rgb = new Uint8Array(n * 3), al = new Uint8Array(n); let hasA = false;
      for (let k = 0; k < n; k++) { rgb[k * 3] = rgba[k * 4]; rgb[k * 3 + 1] = rgba[k * 4 + 1]; rgb[k * 3 + 2] = rgba[k * 4 + 2]; al[k] = rgba[k * 4 + 3]; if (al[k] !== 255) hasA = true; }
      const base = (cs) => new Map([['Type', N('XObject')], ['Subtype', N('Image')], ['Width', w], ['Height', h], ['ColorSpace', N(cs)], ['BitsPerComponent', 8], ['Filter', N('FlateDecode')]]);
      const d = base('DeviceRGB');
      if (hasA) d.set('SMask', this.add(new PdfStream(base('DeviceGray'), await deflate(al))));
      const ref = this.add(new PdfStream(d, await deflate(rgb)));
      return { id: ref.num, width: w, height: h };
    }
    async embedPng(bytes) { const p = await decodePng(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)); return this.embedRgba(p.rgba, p.width, p.height); }
    drawImage(i, img, o) {
      o = o || {};
      let w = +o.w || 0, h = +o.h || 0;
      if (!w && !h) { w = img.width; h = img.height; } else if (!w) w = h * img.width / img.height; else if (!h) h = w * img.height / img.width;
      const nm = this._addRes(i, 'XObject', 'i' + img.id, () => new PdfRef(img.id, 0));
      const x = +o.x || 0, y = +o.y || 0, a = (+o.rotate || 0) * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a);
      const m = a ? [w * cs, w * sn, -h * sn, h * cs, x, y] : [w, 0, 0, h, x, y];
      this._append(i, 'q ' + this._visualCm(i) + ' ' + this._gs(i, o.opacity) + m.map(fmtNum).join(' ') + ' cm ' + fmtName(nm) + ' Do Q');
      return img;
    }
    drawImageJpeg(i, bytes, o) { return this.drawImage(i, this.embedJpeg(bytes), o); }
    async drawImagePng(i, bytes, o) { return this.drawImage(i, await this.embedPng(bytes), o); }
    async drawImageRgba(i, rgba, w, h, o) { return this.drawImage(i, await this.embedRgba(rgba, w, h), o); }

    // ----- images -----
    listImages() {
      const out = [];
      const walk = (res, pi, prefix, seen) => {
        res = this._dictOf(res); if (!res) return;
        const xo = this._dictOf(res.get('XObject')); if (!xo) return;
        for (const [name, v] of xo) {
          if (!(v instanceof PdfRef) || seen.has(v.num)) continue;
          const s = this.getObject(v.num); if (!(s instanceof PdfStream)) continue;
          const st = nameOf(s.dict.get('Subtype'));
          if (st === 'Image') {
            seen.add(v.num);
            let f = this.resolve(s.dict.get('Filter')); f = Array.isArray(f) ? f.map((x) => nameOf(this.resolve(x))).join(',') : (nameOf(f) || '');
            const csv = this.resolve(s.dict.get('ColorSpace'));
            const data = typeof s.data === 'string' ? strBytes(s.data) : s.data;
            out.push({ page: pi, name: prefix + name, id: v.num, width: +this.resolve(s.dict.get('Width')) || 0, height: +this.resolve(s.dict.get('Height')) || 0,
              filter: f, bytes: data, length: data.length, colorSpace: nameOf(csv) || (Array.isArray(csv) ? nameOf(this.resolve(csv[0])) || '' : ''),
              bpc: +this.resolve(s.dict.get('BitsPerComponent')) || 0, hasSMask: s.dict.has('SMask') });
          } else if (st === 'Form') { seen.add(v.num); walk(s.dict.get('Resources'), pi, prefix + name + '/', seen); }
        }
      };
      this.pages.forEach((r, pi) => walk(this.getPageDict(pi).get('Resources'), pi, '', new Set()));
      return out;
    }
    replaceImageStream(id, o) {
      const s = this.getObject(id); if (!(s instanceof PdfStream)) throw new Error('No image stream with id ' + id);
      const d = new Map(s.dict);
      ['Filter', 'DecodeParms', 'DP', 'Length', 'Decode', 'ImageMask'].forEach((k) => d.delete(k));
      if (o.width) d.set('Width', o.width); if (o.height) d.set('Height', o.height);
      d.set('ColorSpace', N(o.colorSpace || 'DeviceRGB')); d.set('BitsPerComponent', o.bpc || 8);
      const f = o.filter === undefined ? 'DCTDecode' : o.filter; if (f) d.set('Filter', N(f));
      this.objects.set(id, new PdfStream(d, o.bytes));
    }
    async decodeStreamById(id) { const s = this.getObject(id); if (!(s instanceof PdfStream)) throw new Error('Not a stream: ' + id); return decodeStream(s, (x) => this.resolve(x)); }

    // ----- save -----
    async save(opts) {
      opts = opts || {};
      const compress = opts.compress !== false;
      const live = new Set();
      for (let k = 0; k < this.pages.length; k++) { if (live.has(this.pages[k].num)) this.pages[k] = this._dupPage(this.pages[k]); live.add(this.pages[k].num); }
      const numMap = new Map(), queue = []; let next = 1;
      const pagesRoot = next++, catNum = next++;
      const mapRef = (r) => {
        if (numMap.has(r.num)) return numMap.get(r.num);
        const o = this.getObject(r.num); if (o === null) return 0;
        const d = o instanceof PdfStream ? o.dict : o;
        if (isDict(d)) { const t = nameOf(d.get('Type')); if ((t === 'Page' && !live.has(r.num)) || t === 'Pages' || t === 'Catalog') return t === 'Pages' ? pagesRoot : 0; }
        const n = next++; numMap.set(r.num, n); queue.push(r.num); return n;
      };
      for (const r of this.pages) mapRef(r);
      const oldCat = this._dictOf(this.catalogRef) || new Map();
      const cat = new Map(oldCat);
      ['StructTreeRoot', 'MarkInfo', 'Perms', 'Lang_'].forEach((k) => cat.delete(k));
      cat.set('Type', N('Catalog')); cat.set('Pages', new NewRef(pagesRoot));
      const parts = []; let off = 0; const offsets = [];
      const push = (u) => { parts.push(u); off += u.length; };
      push(strBytes('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n'));
      const writeObj = async (n, v) => {
        offsets[n] = off;
        if (v instanceof PdfStream) {
          const d = new Map(v.dict); let data = typeof v.data === 'string' ? strBytes(v.data) : (v.data || new Uint8Array(0));
          if (compress && !d.has('Filter') && data.length > 32) { try { data = await deflate(data); d.set('Filter', N('FlateDecode')); d.delete('DecodeParms'); } catch (e) { /* keep raw */ } }
          d.set('Length', data.length);
          push(strBytes(n + ' 0 obj\n' + ser(d, mapRef) + '\nstream\n')); push(data); push(strBytes('\nendstream\nendobj\n'));
        } else push(strBytes(n + ' 0 obj\n' + ser(v, mapRef) + '\nendobj\n'));
      };
      const kids = this.pages.map((r) => new NewRef(numMap.get(r.num)));
      // catalog first (may enqueue more), pages root
      const catStr = ser(cat, mapRef);
      await writeObj(pagesRoot, new Map([['Type', N('Pages')], ['Kids', kids], ['Count', kids.length]]));
      offsets[catNum] = off; push(strBytes(catNum + ' 0 obj\n' + catStr + '\nendobj\n'));
      let infoN = 0; const info = this.trailer.get('Info');
      if (info instanceof PdfRef) infoN = mapRef(info);
      for (let q = 0; q < queue.length; q++) {
        const old = queue[q]; let v = this.getObject(old);
        if (live.has(old) && isDict(v)) { v = new Map(v); v.set('Parent', new NewRef(pagesRoot)); }
        await writeObj(numMap.get(old), v);
      }
      const xref = off; let x = 'xref\n0 ' + next + '\n0000000000 65535 f\r\n';
      for (let n = 1; n < next; n++) x += offsets[n] == null ? '0000000000 00001 f\r\n' : String(offsets[n]).padStart(10, '0') + ' 00000 n\r\n';
      const id = new Uint8Array(16);
      if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(id); else for (let k = 0; k < 16; k++) id[k] = Math.random() * 256 | 0;
      const ids = fmtString(new PdfString(id, true));
      x += 'trailer\n<</Size ' + next + ' /Root ' + catNum + ' 0 R' + (infoN ? ' /Info ' + infoN + ' 0 R' : '') + ' /ID [' + ids + ' ' + ids + ']>>\nstartxref\n' + xref + '\n%%EOF\n';
      push(strBytes(x));
      return concat(parts);
    }
  }

  // ---------- loader ----------
  class Loader {
    constructor(buf) { this.buf = buf; this.entries = new Map(); this.cache = new Map(); this.scanTable = null; this.lenGuard = new Set(); }
    parseAt(off, expectNum) {
      const b = this.buf, lx = new Lexer(b, off);
      const num = lx.readInt(), gen = lx.readInt(), k = lx.kw();
      if (num === null || gen === null || k !== 'obj') return undefined;
      if (expectNum != null && num !== expectNum) return undefined;
      let v = parseValue(lx);
      if (isDict(v)) {
        lx.skipWS();
        if (startsAt(b, lx.pos, 'stream')) {
          let p = lx.pos + 6;
          if (b[p] === 13 && b[p + 1] === 10) p += 2; else if (b[p] === 10 || b[p] === 13) p++;
          let len = v.get('Length');
          if (len instanceof PdfRef) len = this.lengthOf(len);
          let end = -1;
          if (typeof len === 'number' && len >= 0 && p + len <= b.length) {
            const l2 = new Lexer(b, p + len); l2.skipWS();
            if (startsAt(b, l2.pos, 'endstream')) end = p + len;
          }
          if (end < 0) {
            let e = indexOfBytes(b, strBytes('endstream'), p);
            if (e < 0) e = b.length;
            end = e; if (b[end - 1] === 10) end--; if (b[end - 1] === 13) end--;
            if (end < p) end = p;
          }
          v = new PdfStream(v, b.subarray(p, end));
        }
      }
      return v;
    }
    lengthOf(ref) {
      if (this.cache.has(ref.num)) return this.cache.get(ref.num);
      if (this.lenGuard.has(ref.num)) return null;
      this.lenGuard.add(ref.num);
      const e = this.entries.get(ref.num);
      let v = null;
      try { if (e && e.type === 1) v = this.parseAt(e.off, ref.num); } catch (err) { v = null; }
      if (v === undefined || v === null) { const t = this.scan().get(ref.num); if (t != null) { try { v = this.parseAt(t, ref.num); } catch (err) { v = null; } } }
      this.lenGuard.delete(ref.num);
      return typeof v === 'number' ? v : null;
    }
    scan() {
      if (this.scanTable) return this.scanTable;
      const t = new Map(); const b = this.buf; const pat = strBytes('obj');
      let p = 0;
      while ((p = indexOfBytes(b, pat, p)) >= 0) {
        const after = b[p + 3];
        if (after === undefined || WS[after] || DL[after]) {
          // walk back: ws, gen digits, ws, num digits
          let q = p - 1; let ok = false;
          while (q >= 0 && WS[b[q]]) q--;
          const ge = q; while (q >= 0 && b[q] >= 48 && b[q] <= 57) q--;
          if (q < ge && q >= 0 && WS[b[q]]) {
            while (q >= 0 && WS[b[q]]) q--;
            const ne = q; while (q >= 0 && b[q] >= 48 && b[q] <= 57) q--;
            if (q < ne && (q < 0 || !(b[q] >= 48 && b[q] <= 57))) { ok = true; t.set(parseInt(latin1(b, q + 1, ne + 1), 10), q + 1); }
          }
          void ok;
        }
        p += 3;
      }
      this.scanTable = t; return t;
    }
    async readXrefAt(off) {
      const b = this.buf, lx = new Lexer(b, off); lx.skipWS();
      const ent = [];
      if (startsAt(b, lx.pos, 'xref')) {
        lx.pos += 4;
        for (;;) {
          lx.skipWS();
          if (lx.pos >= b.length || startsAt(b, lx.pos, 'trailer')) break;
          const start = lx.readInt(), count = lx.readInt();
          if (start === null || count === null) break;
          for (let i = 0; i < count; i++) {
            const o = lx.readInt(), g = lx.readInt(), t = lx.kw();
            if (o === null || g === null) break;
            if (t === 'n' && o > 0) ent.push([start + i, { type: 1, off: o }]); else ent.push([start + i, { type: 0 }]);
          }
        }
        lx.skipWS();
        if (!startsAt(b, lx.pos, 'trailer')) throw new Error('trailer missing');
        lx.pos += 7;
        const tr = parseValue(lx);
        if (!isDict(tr)) throw new Error('bad trailer');
        return { ent, trailer: tr };
      }
      const s = this.parseAt(lx.pos);
      if (!(s instanceof PdfStream) || nameOf(s.dict.get('Type')) !== 'XRef') throw new Error('bad xref');
      const data = await decodeStream(s);
      const W = s.dict.get('W'); const size = s.dict.get('Size') || 0;
      const idx = s.dict.get('Index') || [0, size];
      const rowLen = W[0] + W[1] + W[2]; let p = 0;
      const rd = (n) => { let v = 0; for (let k = 0; k < n; k++) v = v * 256 + data[p++]; return v; };
      for (let k = 0; k + 1 < idx.length; k += 2) {
        for (let i = 0; i < idx[k + 1] && p + rowLen <= data.length; i++) {
          const t = W[0] ? rd(W[0]) : 1, f2 = rd(W[1]), f3 = rd(W[2]);
          const num = idx[k] + i;
          if (t === 1) ent.push([num, { type: 1, off: f2 }]);
          else if (t === 2) ent.push([num, { type: 2, stm: f2, idx: f3 }]);
          else ent.push([num, { type: 0 }]);
        }
      }
      return { ent, trailer: s.dict };
    }
    async readChain(start) {
      let trailer = null; const seen = new Set(); let off = start; let encrypt = false;
      while (typeof off === 'number' && !seen.has(off) && off >= 0 && off < this.buf.length) {
        seen.add(off);
        const sec = await this.readXrefAt(off);
        const add = (list) => { for (const [n, e] of list) if (!this.entries.has(n)) this.entries.set(n, e); };
        add(sec.ent);
        if (sec.trailer.has('Encrypt')) encrypt = true;
        const xs = sec.trailer.get('XRefStm');
        if (typeof xs === 'number' && !seen.has(xs)) { seen.add(xs); try { add((await this.readXrefAt(xs)).ent); } catch (e) { /* ignore */ } }
        if (!trailer) trailer = sec.trailer;
        off = sec.trailer.get('Prev');
      }
      return { trailer, encrypt };
    }
    async decodeObjStm(num) {
      const s = this.cache.get(num);
      if (!(s instanceof PdfStream)) return [];
      const data = await decodeStream(s); const n = s.dict.get('N') || 0, first = s.dict.get('First') || 0;
      const lx = new Lexer(data, 0), heads = [];
      for (let i = 0; i < n; i++) { const a = lx.readInt(), o = lx.readInt(); if (a === null || o === null) break; heads.push([a, o]); }
      const out = [];
      for (let i = 0; i < heads.length; i++) {
        try { const l2 = new Lexer(data, first + heads[i][1]); out.push([heads[i][0], parseValue(l2), i]); } catch (e) { /* skip */ }
      }
      return out;
    }
  }

  function encErr() { const e = new Error('This PDF is password-protected/encrypted'); e.code = 'ENCRYPTED'; return e; }

  async function load(bytes) {
    if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    const head = indexOfBytes(bytes.subarray(0, 1024), strBytes('%PDF-'), 0);
    if (head < 0) { const e = new Error('Not a PDF file'); e.code = 'NOT_PDF'; throw e; }
    const doc = new PdfDoc();
    doc.version = (latin1(bytes, head + 5, Math.min(bytes.length, head + 8)).match(/^\d\.\d/) || ['1.7'])[0];
    let ld = new Loader(bytes), trailer = null, ok = false;

    // 1. xref chain
    try {
      const sx = lastIndexOfBytes(bytes, strBytes('startxref'));
      if (sx >= 0) {
        const lx = new Lexer(bytes, sx + 9); let off = lx.readInt();
        if (off !== null && head > 0 && !(startsAt(bytes, off, 'xref')) && startsAt(bytes, off + head, 'xref')) off += head;
        const r = await ld.readChain(off);
        if (r.encrypt) throw encErr();
        trailer = r.trailer;
        for (const [n, e] of ld.entries) {
          if (e.type !== 1) continue;
          let v;
          try { v = ld.parseAt(e.off, n); } catch (err) { v = undefined; }
          if (v === undefined) { const t = ld.scan().get(n); if (t != null) try { v = ld.parseAt(t, n); } catch (err) { v = undefined; } }
          if (v !== undefined) ld.cache.set(n, v);
        }
        const stms = new Map();
        for (const [n, e] of ld.entries) if (e.type === 2) { if (!stms.has(e.stm)) stms.set(e.stm, new Set()); stms.get(e.stm).add(n); }
        for (const [sn, want] of stms) {
          try { for (const [n, v] of await ld.decodeObjStm(sn)) if (want.has(n) && !ld.cache.has(n)) ld.cache.set(n, v); } catch (err) { /* ignore */ }
        }
        const root = trailer && trailer.get('Root');
        if (root instanceof PdfRef && isDict(ld.cache.get(root.num))) ok = true;
      }
    } catch (e) { if (e.code === 'ENCRYPTED') throw e; ok = false; }

    // 2. fallback scan
    if (!ok) {
      ld = new Loader(bytes); trailer = null;
      const table = ld.scan();
      for (const [n, off] of table) { try { const v = ld.parseAt(off, n); if (v !== undefined) ld.cache.set(n, v); } catch (e) { /* skip */ } }
      for (const [n, v] of Array.from(ld.cache)) {
        if (v instanceof PdfStream && nameOf(v.dict.get('Type')) === 'ObjStm') {
          try { for (const [m, val] of await ld.decodeObjStm(n)) if (!ld.cache.has(m)) ld.cache.set(m, val); } catch (e) { /* ignore */ }
        }
      }
      // trailers
      const tp = strBytes('trailer'); let p = 0;
      while ((p = indexOfBytes(bytes, tp, p)) >= 0) {
        try { const lx = new Lexer(bytes, p + 7); const t = parseValue(lx); if (isDict(t)) { if (t.has('Encrypt')) throw encErr(); if (t.get('Root') instanceof PdfRef && isDict(ld.cache.get(t.get('Root').num))) trailer = t; } } catch (e) { if (e.code === 'ENCRYPTED') throw e; }
        p += 7;
      }
      for (const [, v] of ld.cache) {
        if (v instanceof PdfStream && nameOf(v.dict.get('Type')) === 'XRef') {
          if (v.dict.has('Encrypt')) throw encErr();
          if (!trailer && v.dict.get('Root') instanceof PdfRef && isDict(ld.cache.get(v.dict.get('Root').num))) trailer = v.dict;
        }
      }
      if (!trailer) {
        for (const [n, v] of ld.cache) if (isDict(v) && nameOf(v.get('Type')) === 'Catalog') { trailer = new Map([['Root', new PdfRef(n, 0)]]); }
      }
      if (!trailer) throw new Error('Could not read this PDF (no document catalog found)');
    }

    for (const [n, v] of ld.cache) { doc.objects.set(n, v); if (n > doc.maxNum) doc.maxNum = n; }
    doc.trailer = new Map();
    if (trailer.get('Info') instanceof PdfRef) doc.trailer.set('Info', trailer.get('Info'));
    doc.catalogRef = trailer.get('Root');

    // pages
    const INH = ['Resources', 'MediaBox', 'CropBox', 'Rotate'];
    const seen = new Set();
    const walk = (ref, inh, depth) => {
      if (depth > 64) return;
      let node = ref instanceof PdfRef ? doc.getObject(ref.num) : ref;
      if (!isDict(node)) return;
      if (ref instanceof PdfRef) { if (seen.has(ref.num)) return; seen.add(ref.num); }
      const kids = doc.resolve(node.get('Kids'));
      const t = nameOf(node.get('Type'));
      if (t === 'Pages' || (t !== 'Page' && Array.isArray(kids))) {
        const ni = Object.assign({}, inh); for (const k of INH) if (node.has(k)) ni[k] = node.get(k);
        if (Array.isArray(kids)) for (const k of kids) walk(k, ni, depth + 1);
      } else {
        for (const k of INH) if (!node.has(k) && inh[k] !== undefined) node.set(k, inh[k]);
        doc.pages.push(ref instanceof PdfRef ? ref : doc.add(node));
      }
    };
    const cat = doc.resolve(doc.catalogRef);
    if (isDict(cat)) walk(cat.get('Pages'), {}, 0);
    if (!doc.pages.length) {
      const nums = Array.from(doc.objects.keys()).sort((a, b) => a - b);
      for (const n of nums) { const v = doc.objects.get(n); if (isDict(v) && nameOf(v.get('Type')) === 'Page') doc.pages.push(new PdfRef(n, 0)); }
    }
    return doc;
  }

  function createDocument() {
    const doc = new PdfDoc();
    doc.catalogRef = doc.add(new Map([['Type', N('Catalog')]]));
    return doc;
  }
  function merge(docs) { const out = createDocument(); for (const d of docs) out.copyPages(d); return out; }
  function extractPages(doc, indices) { const out = createDocument(); out.copyPages(doc, indices); const i = doc.getInfo(); if (i.Title) out.setInfo({ Title: i.Title }); return out; }

  // ---------- zip ----------
  let CRC_T = null;
  function crc32(b) {
    if (!CRC_T) { CRC_T = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CRC_T[n] = c >>> 0; } }
    let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC_T[(c ^ b[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function utf8(s) { if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s); return strBytes(unescape(encodeURIComponent(s))); }
  function zip(files) {
    const parts = [], central = []; let off = 0;
    const u16 = (v) => [v & 255, (v >>> 8) & 255], u32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
    for (const f of files) {
      const name = utf8(f.name), data = typeof f.data === 'string' ? utf8(f.data) : f.data, crc = crc32(data), d = f.date || new Date();
      const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
      const common = [].concat(u16(20), u16(0x0800), u16(0), u16(time), u16(date), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0));
      const local = new Uint8Array([].concat(u32(0x04034b50), common)); parts.push(local, name, data);
      central.push(new Uint8Array([].concat(u32(0x02014b50), u16(20), common, u16(0), u16(0), u16(0), u32(0), u32(off))), name);
      off += local.length + name.length + data.length;
    }
    const cd = concat(central);
    const end = new Uint8Array([].concat(u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(cd.length), u32(off), u16(0)));
    return concat(parts.concat([cd, end]));
  }
  function download(bytes, filename, mime) {
    const blob = new Blob([bytes], { type: mime || 'application/pdf' }); const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = filename || 'document.pdf'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  const BTPdf = {
    load, createDocument, merge, extractPages, widthOf, zip, crc32, inflate, deflate, decodePng, jpegInfo, download, decodeStream,
    FONTS: Object.keys(FONT_METRICS), PdfDoc, PdfName, PdfRef, PdfString, PdfStream, N, textToPdfString, pdfStringToText,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = BTPdf;
  if (root) root.BTPdf = BTPdf;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
