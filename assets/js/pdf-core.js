/*
 * pdf-core.js - BTPdf: dependency-free, client-side PDF engine for BlueTEXT tool pages.
 * Files never leave the browser. Plain ES2020, no modules. Exposes window.BTPdf
 * (and module.exports under node, where zlib is used instead of (De)CompressionStream).
 *
 * API (page arguments are always 0-based page INDEXES; coordinates are PDF points,
 * origin bottom-left of the page AS DISPLAYED, i.e. after /Rotate is applied):
 *
 *   await BTPdf.load(bytes: Uint8Array|ArrayBuffer, {password?: string|Uint8Array}?) -> PdfDoc   (a bare password string also works)
 *       Broken xref -> object scan fallback. Errors (err.code):
 *         'NOT_PDF'      Error('Not a PDF file')
 *         'ENCRYPTED'    err.needsPassword = true: a password is required and none (or '') was given
 *                        err.unsupported = true: other security handler (e.g. /Adobe.PubSec) or damaged /Encrypt
 *         'BAD_PASSWORD' the given password is neither the user nor the owner password (err.needsPassword = true)
 *       Encrypted files (standard security handler: RC4 40-128 bit, AES-128, AES-256 R5/R6) are decrypted
 *       while loading: the password is tried as user password, then as owner password; '' / no password
 *       opens files that only have an owner password. Afterwards the document behaves as unencrypted and
 *       doc.save() writes no /Encrypt (that is "Unlock PDF").
 *       doc.encryption = null | {filter: 'Standard', v, r, keyLength (bits), algorithm: 'RC4'|'AES-128'|'AES-256',
 *         permissions: {print, modify, copy, annotate, fillForms, accessibility, assemble, printHighRes},
 *         openedWith: 'empty'|'user'|'owner'}       (permissions as declared by the file's /P)
 *       doc.warnings: string[]  non-fatal problems (e.g. an object that could not be decrypted, kept as-is)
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
 *   await BTPdf.decodeStream(stream, resolve?) -> Uint8Array   filters: Flate (+predictors), ASCIIHex, ASCII85,
 *       LZW (+EarlyChange, predictors), RunLength, Crypt (no-op: data is decrypted on load);
 *       anything else throws err.code = 'UNSUPPORTED_FILTER'
 *   BTPdf.lzwDecode(bytes, earlyChange=1) / BTPdf.runLengthDecode(bytes) -> Uint8Array
 *   BTPdf.crypto = {md5, sha256, sha384, sha512, rc4, aesCbcEncrypt, aesCbcDecrypt, randomBytes}
 *       pure JS, synchronous, identical in Node and browsers; inputs Uint8Array (strings are UTF-8).
 *       md5(b)/sha256(b)/sha384(b)/sha512(b) -> digest; rc4(key, data) -> Uint8Array
 *       aesCbcEncrypt(key 16|24|32 bytes, iv 16 bytes|null (= zeros), data, pad = true) -> ciphertext (PKCS#7, no IV prefix)
 *       aesCbcDecrypt(key, iv|null, data, unpad = true) -> plaintext (bad padding is left in place)
 *       randomBytes(n) -> Uint8Array from crypto.getRandomValues / Node crypto (throws if neither exists)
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
 *   doc.drawPath(page, {ops: [['M',x,y], ['L',x,y], ['C',x1,y1,x2,y2,x,y], ['Q',cx,cy,x,y], ['Z']], fill: [r,g,b]|null,
 *       stroke: [r,g,b]|null (default black when there is no fill), width=1, opacity, fillOpacity, strokeOpacity,
 *       lineCap: 0|1|2, lineJoin: 0|1|2, dash: [on, off, ...], dashPhase=0, evenOdd=false})
 *   doc.drawEllipse(page, {cx, cy, rx, ry (or r), ...same style options as drawPath})   four Bezier arcs
 *   doc.resizePages(indices|null, {width, height (displayed size, pt), fit: 'fit'|'stretch'|'none' (default 'fit'),
 *       align: 'center'|'top-left' (default 'center'), margin=0})
 *       New MediaBox/CropBox; old content scaled into place by a q cm ... Q wrapper and clipped to the old
 *       visible box; /Rotate kept (the page stays the same way up); Trim/Bleed/ArtBox and /Thumb dropped;
 *       annotation /Rect, /QuadPoints, /L, /Vertices, /CL, /InkList mapped with the same matrix.
 *   doc.useFont(page, fontName) -> resource name   doc.useImage(page, img) -> name   doc.useAlpha(page, fill, stroke?) -> name|null
 *   doc.addContent(page, ops)           raw operators in displayed-page coordinates, wrapped in q ... Q
 *   BTPdf.winAnsiHex(text) -> '<hex>' string for Tj;  BTPdf.fmtNum(n);  BTPdf.winAnsi(text) -> codes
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
 *   await doc.decodeStreamById(id) -> Uint8Array  (filters as BTPdf.decodeStream; throws for DCT etc)
 *   await doc.save({compress=true, encrypt?}) -> Uint8Array   clean full rewrite: renumbered, only reachable
 *       objects, classic xref table, new /ID. compress flate-encodes unfiltered streams.
 *       encrypt: {userPassword='' (empty = opens without asking), ownerPassword (default: random),
 *                 algorithm: 'AES-256' (default; /V 5 /R 6, AESV3) | 'AES-128' (/V 4 /R 4, AESV2),
 *                 permissions: {print, modify, copy, annotate, fillForms, accessibility, assemble, printHighRes} (all default true),
 *                 encryptMetadata=true}
 *       All strings and streams are encrypted (not the /Encrypt dictionary or signature /Contents).
 *       Without encrypt the output is never encrypted, even if the loaded file was.
 *   doc.getPageDict(i) / doc.resolve(v) / doc.getObject(num)  low-level access.
 *
 * Example:
 *   const a = await BTPdf.load(new Uint8Array(await fileA.arrayBuffer()));
 *   const b = await BTPdf.load(bytesB);
 *   const out = BTPdf.merge([a, b]);
 *   out.rotatePages([0], 90);
 *   out.drawText(0, {text: 'CONFIDENTIAL', x: 50, y: 50, size: 40, color: [1,0,0], opacity: 0.3, rotate: 45});
 *   const pdfBytes = await out.save();
 *
 * Passwords:
 *   let doc;
 *   try { doc = await BTPdf.load(bytes); }                       // opens owner-password-only files directly
 *   catch (e) { if (e.needsPassword) doc = await BTPdf.load(bytes, {password: askUser()}); else throw e; }
 *                                                                // wrong password -> e.code 'BAD_PASSWORD'
 *   const unlocked = await doc.save();                           // Unlock PDF: no /Encrypt
 *   const locked = await doc.save({encrypt: {userPassword: 'open sesame', permissions: {copy: false}}}); // Protect PDF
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
  // LZWDecode (/EarlyChange 1 is the PDF default). Truncated or corrupt data returns what decoded so far.
  function lzwDecode(data, earlyChange) {
    data = data instanceof Uint8Array ? data : new Uint8Array(data || 0);
    const early = earlyChange === 0 ? 0 : 1;
    const prefix = new Int16Array(4096), suffix = new Uint8Array(4096), first = new Uint8Array(4096), len = new Uint16Array(4096);
    for (let i = 0; i < 256; i++) { prefix[i] = -1; suffix[i] = i; first[i] = i; len[i] = 1; }
    let out = new Uint8Array(Math.max(4096, data.length * 2)), op = 0; // grows by doubling
    let buf = 0, bits = 0, ip = 0, codeLen = 9, next = 258, prev = -1;
    const n = data.length;
    for (;;) {
      while (bits < codeLen && ip < n) { buf = (buf << 8) | data[ip++]; bits += 8; }
      if (bits < codeLen) break;
      const code = (buf >>> (bits - codeLen)) & ((1 << codeLen) - 1);
      bits -= codeLen; buf &= (1 << bits) - 1;
      if (code === 256) { codeLen = 9; next = 258; prev = -1; continue; }
      if (code === 257) break;
      let L;
      if (prev < 0) { if (code > 255) break; L = 1; } else if (code < next) L = len[code]; else if (code === next) L = len[prev] + 1; else break;
      if (op + L > out.length) { const o2 = new Uint8Array(Math.max(out.length * 2, op + L + 1024)); o2.set(out.subarray(0, op)); out = o2; }
      if (prev >= 0 && code === next) { // "KwKwK": previous string + its own first byte
        let c = prev; for (let k = op + L - 2; k >= op; k--) { out[k] = suffix[c]; c = prefix[c]; }
        out[op + L - 1] = first[prev];
      } else { let c = code; for (let k = op + L - 1; k >= op; k--) { out[k] = suffix[c]; c = prefix[c]; } }
      op += L;
      if (prev >= 0 && next < 4096) { prefix[next] = prev; suffix[next] = out[op - L]; first[next] = first[prev]; len[next] = len[prev] + 1; next++; }
      prev = code;
      const t = next + early;
      codeLen = t >= 2048 ? 12 : t >= 1024 ? 11 : t >= 512 ? 10 : 9;
    }
    return out.slice(0, op);
  }
  function runLengthDecode(d) {
    d = d instanceof Uint8Array ? d : new Uint8Array(d || 0);
    let out = new Uint8Array(Math.max(256, d.length * 2)), op = 0;
    for (let i = 0; i < d.length;) {
      const L = d[i++];
      if (L === 128) break;
      const cnt = L < 128 ? Math.min(L + 1, d.length - i) : 257 - L;
      if (L > 128 && i >= d.length) break;
      if (op + cnt > out.length) { const o2 = new Uint8Array(Math.max(out.length * 2, op + cnt + 256)); o2.set(out.subarray(0, op)); out = o2; }
      if (L < 128) { out.set(d.subarray(i, i + cnt), op); i += cnt; } else out.fill(d[i++], op, op + cnt);
      op += cnt;
    }
    return out.slice(0, op);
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
      else if (f === 'LZWDecode' || f === 'LZW') data = applyPredictor(lzwDecode(data, isDict(p) ? resolve(p.get('EarlyChange')) : 1), p);
      else if (f === 'RunLengthDecode' || f === 'RL') data = runLengthDecode(data);
      else if (f === 'Crypt') continue; // already decrypted when the file was loaded
      else { const e = new Error('Unsupported filter ' + f); e.code = 'UNSUPPORTED_FILTER'; throw e; }
    }
    return data;
  }

  // ---------- crypto: pure JS and synchronous, so Node and browsers produce identical bytes ----------
  const asBytes = (b) => (b instanceof Uint8Array ? b : typeof b === 'string' ? utf8(b) : new Uint8Array(b || 0));
  const rdBE = (b, i) => (b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3];
  function wrBE(b, i, v) { b[i] = v >>> 24; b[i + 1] = v >>> 16; b[i + 2] = v >>> 8; b[i + 3] = v; }
  function bytesEq(a, b) { if (!a || !b || a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; }
  const hexOf = (b) => { let s = ''; for (let i = 0; i < b.length; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16); return s; };

  const MD5_K = new Int32Array([
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8, 0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1, 0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391]);
  const MD5_S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  function md5(input) {
    const d = asBytes(input), n = d.length, words = (((n + 8) >>> 6) + 1) * 16, x = new Int32Array(words);
    for (let i = 0; i < n; i++) x[i >> 2] |= d[i] << ((i & 3) << 3);
    x[n >> 2] |= 0x80 << ((n & 3) << 3);
    x[words - 2] = n << 3; x[words - 1] = Math.floor(n / 0x20000000);
    let a0 = 0x67452301, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476;
    for (let blk = 0; blk < words; blk += 16) {
      let a = a0, b = b0, c = c0, dd = d0;
      for (let i = 0; i < 64; i++) {
        let f, g;
        if (i < 16) { f = (b & c) | (~b & dd); g = i; } else if (i < 32) { f = (dd & b) | (~dd & c); g = (5 * i + 1) & 15; } else if (i < 48) { f = b ^ c ^ dd; g = (3 * i + 5) & 15; } else { f = c ^ (b | ~dd); g = (7 * i) & 15; }
        const s = MD5_S[((i >> 4) << 2) | (i & 3)], t = (a + f + MD5_K[i] + x[blk + g]) | 0;
        a = dd; dd = c; c = b; b = (b + ((t << s) | (t >>> (32 - s)))) | 0;
      }
      a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + dd) | 0;
    }
    const out = new Uint8Array(16), h = [a0, b0, c0, d0];
    for (let i = 0; i < 16; i++) out[i] = h[i >> 2] >>> ((i & 3) << 3);
    return out;
  }
  // SHA-2 constants are computed (BigInt Newton roots) instead of typed in: no typo can hide in them.
  let SHA_C = null;
  function shaConsts() {
    if (SHA_C) return SHA_C;
    const primes = [];
    for (let c = 2; primes.length < 80; c++) { let p = true; for (const q of primes) { if (q * q > c) break; if (c % q === 0) { p = false; break; } } if (p) primes.push(c); }
    const B = BigInt, mask = (B(1) << B(64)) - B(1);
    const root = (v, k) => { // floor(v ** (1/k)), Newton from above
      const K = B(k), K1 = B(k - 1);
      let x = B(1) << B(Math.ceil(v.toString(2).length / k) + 1);
      for (;;) { const y = (K1 * x + v / (x ** K1)) / K; if (y >= x) return x; x = y; }
    };
    const frac64 = (p, k) => root(B(p) << B(64 * k), k) & mask; // first 64 bits of frac(p ** (1/k))
    const split = (vals) => { const a = new Int32Array(vals.length * 2); vals.forEach((v, i) => { a[2 * i] = Number(v >> B(32)) | 0; a[2 * i + 1] = Number(v & B(0xffffffff)) | 0; }); return a; };
    const K512 = split(primes.map((p) => frac64(p, 3))), IV512 = split(primes.slice(0, 8).map((p) => frac64(p, 2))), IV384 = split(primes.slice(8, 16).map((p) => frac64(p, 2)));
    const K256 = new Int32Array(64), IV256 = new Int32Array(8);
    for (let i = 0; i < 64; i++) K256[i] = K512[2 * i];
    for (let i = 0; i < 8; i++) IV256[i] = IV512[2 * i];
    SHA_C = { K512, IV512, IV384, K256, IV256 };
    return SHA_C;
  }
  function shaPad(d, block, lenBytes) { // message + 0x80 + zeros + big-endian bit length
    const n = d.length, total = Math.ceil((n + 1 + lenBytes) / block) * block, b = new Uint8Array(total);
    b.set(d); b[n] = 0x80;
    wrBE(b, total - 8, Math.floor(n / 0x20000000)); wrBE(b, total - 4, n << 3);
    return b;
  }
  function wordsOut(H, len) { const out = new Uint8Array(len); for (let i = 0; i < len; i++) out[i] = H[i >> 2] >>> (24 - ((i & 3) << 3)); return out; }
  function sha256(input) {
    const C = shaConsts(), K = C.K256, b = shaPad(asBytes(input), 64, 8), W = new Int32Array(64), H = Int32Array.from(C.IV256);
    for (let p = 0; p < b.length; p += 64) {
      for (let t = 0; t < 16; t++) W[t] = rdBE(b, p + 4 * t);
      for (let t = 16; t < 64; t++) {
        const x = W[t - 15], y = W[t - 2];
        W[t] = (W[t - 16] + (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + W[t - 7] + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10))) | 0;
      }
      let a = H[0], bb = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (let t = 0; t < 64; t++) {
        const t1 = (h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K[t] + W[t]) | 0;
        const t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & bb) ^ (a & c) ^ (bb & c))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + bb) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0; H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    return wordsOut(H, 32);
  }
  // SHA-512 family on (hi, lo) int32 pairs. 2^32 carries: sums stay exact in doubles.
  function sha512core(input, iv, outLen) {
    const K = shaConsts().K512, b = shaPad(asBytes(input), 128, 16), W = new Int32Array(160), H = Int32Array.from(iv), X = 4294967296;
    for (let p = 0; p < b.length; p += 128) {
      for (let t = 0; t < 32; t++) W[t] = rdBE(b, p + 4 * t);
      for (let t = 16; t < 80; t++) {
        let xh = W[2 * t - 30], xl = W[2 * t - 29];
        const s0h = ((xh >>> 1) | (xl << 31)) ^ ((xh >>> 8) | (xl << 24)) ^ (xh >>> 7);
        const s0l = ((xl >>> 1) | (xh << 31)) ^ ((xl >>> 8) | (xh << 24)) ^ ((xl >>> 7) | (xh << 25));
        xh = W[2 * t - 4]; xl = W[2 * t - 3];
        const s1h = ((xh >>> 19) | (xl << 13)) ^ ((xl >>> 29) | (xh << 3)) ^ (xh >>> 6);
        const s1l = ((xl >>> 19) | (xh << 13)) ^ ((xh >>> 29) | (xl << 3)) ^ ((xl >>> 6) | (xh << 26));
        const lo = (s1l >>> 0) + (W[2 * t - 13] >>> 0) + (s0l >>> 0) + (W[2 * t - 31] >>> 0);
        W[2 * t] = (s1h + W[2 * t - 14] + s0h + W[2 * t - 32] + ((lo / X) | 0)) | 0; W[2 * t + 1] = lo | 0;
      }
      let ah = H[0], al = H[1], bh = H[2], bl = H[3], ch = H[4], cl = H[5], dh = H[6], dl = H[7], eh = H[8], el = H[9], fh = H[10], fl = H[11], gh = H[12], gl = H[13], hh = H[14], hl = H[15];
      for (let t = 0; t < 80; t++) {
        const S1h = ((eh >>> 14) | (el << 18)) ^ ((eh >>> 18) | (el << 14)) ^ ((el >>> 9) | (eh << 23));
        const S1l = ((el >>> 14) | (eh << 18)) ^ ((el >>> 18) | (eh << 14)) ^ ((eh >>> 9) | (el << 23));
        const chh = (eh & fh) ^ (~eh & gh), chl = (el & fl) ^ (~el & gl);
        let lo = (hl >>> 0) + (S1l >>> 0) + (chl >>> 0) + (K[2 * t + 1] >>> 0) + (W[2 * t + 1] >>> 0);
        const t1h = (hh + S1h + chh + K[2 * t] + W[2 * t] + ((lo / X) | 0)) | 0, t1l = lo | 0;
        const S0h = ((ah >>> 28) | (al << 4)) ^ ((al >>> 2) | (ah << 30)) ^ ((al >>> 7) | (ah << 25));
        const S0l = ((al >>> 28) | (ah << 4)) ^ ((ah >>> 2) | (al << 30)) ^ ((ah >>> 7) | (al << 25));
        const mjh = (ah & bh) ^ (ah & ch) ^ (bh & ch), mjl = (al & bl) ^ (al & cl) ^ (bl & cl);
        lo = (S0l >>> 0) + (mjl >>> 0);
        const t2h = (S0h + mjh + ((lo / X) | 0)) | 0, t2l = lo | 0;
        hh = gh; hl = gl; gh = fh; gl = fl; fh = eh; fl = el;
        lo = (dl >>> 0) + (t1l >>> 0); eh = (dh + t1h + ((lo / X) | 0)) | 0; el = lo | 0;
        dh = ch; dl = cl; ch = bh; cl = bl; bh = ah; bl = al;
        lo = (t1l >>> 0) + (t2l >>> 0); ah = (t1h + t2h + ((lo / X) | 0)) | 0; al = lo | 0;
      }
      const v = [ah, al, bh, bl, ch, cl, dh, dl, eh, el, fh, fl, gh, gl, hh, hl];
      for (let i = 0; i < 16; i += 2) { const lo = (H[i + 1] >>> 0) + (v[i + 1] >>> 0); H[i] = (H[i] + v[i] + ((lo / X) | 0)) | 0; H[i + 1] = lo | 0; }
    }
    return wordsOut(H, outLen);
  }
  const sha512 = (input) => sha512core(input, shaConsts().IV512, 64);
  const sha384 = (input) => sha512core(input, shaConsts().IV384, 48);

  function rc4(key, data) {
    key = asBytes(key); data = asBytes(data);
    const S = new Uint8Array(256), kl = key.length || 1, out = new Uint8Array(data.length);
    for (let i = 0; i < 256; i++) S[i] = i;
    for (let i = 0, j = 0; i < 256; i++) { j = (j + S[i] + (key[i % kl] | 0)) & 255; const t = S[i]; S[i] = S[j]; S[j] = t; }
    for (let k = 0, i = 0, j = 0; k < data.length; k++) {
      i = (i + 1) & 255; j = (j + S[i]) & 255; const t = S[i]; S[i] = S[j]; S[j] = t;
      out[k] = data[k] ^ S[(S[i] + S[j]) & 255];
    }
    return out;
  }

  // AES (FIPS-197) with 32-bit T-tables; decryption uses the equivalent inverse cipher.
  let AES_T = null, AES_LAST = null;
  function aesTables() {
    if (AES_T) return AES_T;
    const sbox = new Uint8Array(256), inv = new Uint8Array(256), exp = new Uint8Array(256), log = new Uint8Array(256);
    const x2 = (a) => ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 255;
    for (let i = 0, x = 1; i < 255; i++) { exp[i] = x; log[x] = i; x ^= x2(x); } // powers of the generator 3
    const mul = (a, b) => (a && b ? exp[(log[a] + log[b]) % 255] : 0);
    for (let i = 0; i < 256; i++) {
      const v = i ? exp[(255 - log[i]) % 255] : 0; let s = v ^ 0x63;
      for (let k = 1; k <= 4; k++) s ^= ((v << k) | (v >>> (8 - k))) & 255;
      sbox[i] = s; inv[s] = i;
    }
    const T = { sbox, inv, x2 };
    for (let k = 0; k < 4; k++) { T['Te' + k] = new Int32Array(256); T['Td' + k] = new Int32Array(256); }
    for (let i = 0; i < 256; i++) {
      const s = sbox[i], e = (x2(s) << 24) | (s << 16) | (s << 8) | (x2(s) ^ s);
      const v = inv[i], d = (mul(v, 14) << 24) | (mul(v, 9) << 16) | (mul(v, 13) << 8) | mul(v, 11);
      for (let k = 0; k < 4; k++) { T['Te' + k][i] = k ? (e >>> (8 * k)) | (e << (32 - 8 * k)) : e; T['Td' + k][i] = k ? (d >>> (8 * k)) | (d << (32 - 8 * k)) : d; }
    }
    AES_T = T; return T;
  }
  function aesKey(key) { // expanded key schedule, one-entry cache (a document uses one key at a time)
    key = asBytes(key);
    if (AES_LAST && bytesEq(AES_LAST.raw, key)) return AES_LAST;
    const T = aesTables(), S = T.sbox, Nk = key.length >> 2;
    if ((Nk !== 4 && Nk !== 6 && Nk !== 8) || key.length & 3) throw new Error('AES key must be 16, 24 or 32 bytes');
    const Nr = Nk + 6, total = 4 * (Nr + 1), ek = new Int32Array(total), dk = new Int32Array(total);
    for (let i = 0; i < Nk; i++) ek[i] = rdBE(key, 4 * i);
    for (let i = Nk, rcon = 1; i < total; i++) {
      let t = ek[i - 1];
      if (i % Nk === 0) { t = ((S[(t >>> 16) & 255] << 24) | (S[(t >>> 8) & 255] << 16) | (S[t & 255] << 8) | S[t >>> 24]) ^ (rcon << 24); rcon = T.x2(rcon); }
      else if (Nk > 6 && i % Nk === 4) t = (S[t >>> 24] << 24) | (S[(t >>> 16) & 255] << 16) | (S[(t >>> 8) & 255] << 8) | S[t & 255];
      ek[i] = ek[i - Nk] ^ t;
    }
    for (let r = 0; r <= Nr; r++) {
      for (let c = 0; c < 4; c++) {
        const x = ek[4 * (Nr - r) + c];
        dk[4 * r + c] = r === 0 || r === Nr ? x : T.Td0[S[x >>> 24]] ^ T.Td1[S[(x >>> 16) & 255]] ^ T.Td2[S[(x >>> 8) & 255]] ^ T.Td3[S[x & 255]];
      }
    }
    AES_LAST = { raw: key.slice(), Nr, ek, dk }; return AES_LAST;
  }
  function aesEncBlock(K, st) {
    const T = AES_T, Te0 = T.Te0, Te1 = T.Te1, Te2 = T.Te2, Te3 = T.Te3, S = T.sbox, rk = K.ek;
    let s0 = st[0] ^ rk[0], s1 = st[1] ^ rk[1], s2 = st[2] ^ rk[2], s3 = st[3] ^ rk[3], k = 4;
    for (let r = 1; r < K.Nr; r++, k += 4) {
      const t0 = Te0[s0 >>> 24] ^ Te1[(s1 >>> 16) & 255] ^ Te2[(s2 >>> 8) & 255] ^ Te3[s3 & 255] ^ rk[k];
      const t1 = Te0[s1 >>> 24] ^ Te1[(s2 >>> 16) & 255] ^ Te2[(s3 >>> 8) & 255] ^ Te3[s0 & 255] ^ rk[k + 1];
      const t2 = Te0[s2 >>> 24] ^ Te1[(s3 >>> 16) & 255] ^ Te2[(s0 >>> 8) & 255] ^ Te3[s1 & 255] ^ rk[k + 2];
      s3 = Te0[s3 >>> 24] ^ Te1[(s0 >>> 16) & 255] ^ Te2[(s1 >>> 8) & 255] ^ Te3[s2 & 255] ^ rk[k + 3];
      s0 = t0; s1 = t1; s2 = t2;
    }
    st[0] = ((S[s0 >>> 24] << 24) | (S[(s1 >>> 16) & 255] << 16) | (S[(s2 >>> 8) & 255] << 8) | S[s3 & 255]) ^ rk[k];
    st[1] = ((S[s1 >>> 24] << 24) | (S[(s2 >>> 16) & 255] << 16) | (S[(s3 >>> 8) & 255] << 8) | S[s0 & 255]) ^ rk[k + 1];
    st[2] = ((S[s2 >>> 24] << 24) | (S[(s3 >>> 16) & 255] << 16) | (S[(s0 >>> 8) & 255] << 8) | S[s1 & 255]) ^ rk[k + 2];
    st[3] = ((S[s3 >>> 24] << 24) | (S[(s0 >>> 16) & 255] << 16) | (S[(s1 >>> 8) & 255] << 8) | S[s2 & 255]) ^ rk[k + 3];
  }
  function aesDecBlock(K, st) {
    const T = AES_T, Td0 = T.Td0, Td1 = T.Td1, Td2 = T.Td2, Td3 = T.Td3, S = T.inv, rk = K.dk;
    let s0 = st[0] ^ rk[0], s1 = st[1] ^ rk[1], s2 = st[2] ^ rk[2], s3 = st[3] ^ rk[3], k = 4;
    for (let r = 1; r < K.Nr; r++, k += 4) {
      const t0 = Td0[s0 >>> 24] ^ Td1[(s3 >>> 16) & 255] ^ Td2[(s2 >>> 8) & 255] ^ Td3[s1 & 255] ^ rk[k];
      const t1 = Td0[s1 >>> 24] ^ Td1[(s0 >>> 16) & 255] ^ Td2[(s3 >>> 8) & 255] ^ Td3[s2 & 255] ^ rk[k + 1];
      const t2 = Td0[s2 >>> 24] ^ Td1[(s1 >>> 16) & 255] ^ Td2[(s0 >>> 8) & 255] ^ Td3[s3 & 255] ^ rk[k + 2];
      s3 = Td0[s3 >>> 24] ^ Td1[(s2 >>> 16) & 255] ^ Td2[(s1 >>> 8) & 255] ^ Td3[s0 & 255] ^ rk[k + 3];
      s0 = t0; s1 = t1; s2 = t2;
    }
    st[0] = ((S[s0 >>> 24] << 24) | (S[(s3 >>> 16) & 255] << 16) | (S[(s2 >>> 8) & 255] << 8) | S[s1 & 255]) ^ rk[k];
    st[1] = ((S[s1 >>> 24] << 24) | (S[(s0 >>> 16) & 255] << 16) | (S[(s3 >>> 8) & 255] << 8) | S[s2 & 255]) ^ rk[k + 1];
    st[2] = ((S[s2 >>> 24] << 24) | (S[(s1 >>> 16) & 255] << 16) | (S[(s0 >>> 8) & 255] << 8) | S[s3 & 255]) ^ rk[k + 2];
    st[3] = ((S[s3 >>> 24] << 24) | (S[(s2 >>> 16) & 255] << 16) | (S[(s1 >>> 8) & 255] << 8) | S[s0 & 255]) ^ rk[k + 3];
  }
  function aesCbcEncInPlace(K, iv, buf) {
    const st = new Int32Array(4);
    let c0 = 0, c1 = 0, c2 = 0, c3 = 0;
    if (iv) { c0 = rdBE(iv, 0); c1 = rdBE(iv, 4); c2 = rdBE(iv, 8); c3 = rdBE(iv, 12); }
    for (let i = 0; i + 16 <= buf.length; i += 16) {
      st[0] = rdBE(buf, i) ^ c0; st[1] = rdBE(buf, i + 4) ^ c1; st[2] = rdBE(buf, i + 8) ^ c2; st[3] = rdBE(buf, i + 12) ^ c3;
      aesEncBlock(K, st);
      c0 = st[0]; c1 = st[1]; c2 = st[2]; c3 = st[3];
      wrBE(buf, i, c0); wrBE(buf, i + 4, c1); wrBE(buf, i + 8, c2); wrBE(buf, i + 12, c3);
    }
    return buf;
  }
  // aesCbcEncrypt(key 16|24|32 bytes, iv 16 bytes|null (= zeros), data, pad = true (PKCS#7)) -> ciphertext (no IV prefix)
  function aesCbcEncrypt(key, iv, data, pad) {
    const K = aesKey(key); data = asBytes(data);
    const n = data.length, padLen = pad === false ? 0 : 16 - (n % 16);
    if (pad === false && n % 16) throw new Error('AES-CBC without padding needs a multiple of 16 bytes');
    const out = new Uint8Array(n + padLen); out.set(data); out.fill(padLen, n);
    return aesCbcEncInPlace(K, iv ? asBytes(iv) : null, out);
  }
  // aesCbcDecrypt(key, iv|null, data, unpad = true) -> plaintext. A trailing partial block is ignored;
  // invalid padding is left in place (real-world files are often sloppy).
  function aesCbcDecrypt(key, iv, data, unpad) {
    const K = aesKey(key); data = asBytes(data);
    const n = data.length - (data.length % 16), out = new Uint8Array(n), st = new Int32Array(4);
    let p0 = 0, p1 = 0, p2 = 0, p3 = 0;
    if (iv) { iv = asBytes(iv); p0 = rdBE(iv, 0); p1 = rdBE(iv, 4); p2 = rdBE(iv, 8); p3 = rdBE(iv, 12); }
    for (let i = 0; i < n; i += 16) {
      const c0 = rdBE(data, i), c1 = rdBE(data, i + 4), c2 = rdBE(data, i + 8), c3 = rdBE(data, i + 12);
      st[0] = c0; st[1] = c1; st[2] = c2; st[3] = c3;
      aesDecBlock(K, st);
      wrBE(out, i, st[0] ^ p0); wrBE(out, i + 4, st[1] ^ p1); wrBE(out, i + 8, st[2] ^ p2); wrBE(out, i + 12, st[3] ^ p3);
      p0 = c0; p1 = c1; p2 = c2; p3 = c3;
    }
    if (unpad !== false && n) {
      const L = out[n - 1];
      if (L >= 1 && L <= 16) { let good = true; for (let k = n - L; k < n; k++) if (out[k] !== L) { good = false; break; } if (good) return out.subarray(0, n - L); }
    }
    return out;
  }
  function randomBytes(n) {
    const out = new Uint8Array(n);
    const c = (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.getRandomValues) ? globalThis.crypto : null;
    if (c) { for (let i = 0; i < n; i += 65536) c.getRandomValues(out.subarray(i, Math.min(n, i + 65536))); return out; }
    if (IS_NODE) { require('crypto').randomFillSync(out); return out; }
    throw new Error('No secure random number generator is available');
  }

  // ---------- standard security handler (PDF 32000-2 §7.6): passwords, keys, decryption ----------
  const PW_PAD = new Uint8Array([0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41, 0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08, 0x2E, 0x2E, 0x00, 0xB6, 0xD0, 0x68, 0x3E, 0x80, 0x2F, 0x0C, 0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A]);
  const EMPTY = new Uint8Array(0);
  const PDFDOC_80 = [0x2022, 0x2020, 0x2021, 0x2026, 0x2014, 0x2013, 0x0192, 0x2044, 0x2039, 0x203A, 0x2212, 0x2030, 0x201E, 0x201C, 0x201D, 0x2018, 0x2019, 0x201A, 0x2122, 0xFB01, 0xFB02, 0x0141, 0x0152, 0x0160, 0x0178, 0x017D, 0x0131, 0x0142, 0x0153, 0x0161, 0x017E];
  // PDFDocEncoding bytes for R2-R4 passwords; null if a character has no PDFDocEncoding code.
  function pdfDocBytes(s) {
    const out = [];
    for (const ch of String(s)) {
      const c = ch.codePointAt(0); let b = -1;
      if (c < 0x18 || (c >= 0x20 && c < 0x7F) || (c >= 0xA1 && c <= 0xFF && c !== 0xAD)) b = c;
      else if (c === 0x20AC) b = 0xA0;
      else { const k = PDFDOC_80.indexOf(c); if (k >= 0) b = 0x80 + k; }
      if (b < 0) return null;
      out.push(b);
    }
    return new Uint8Array(out);
  }
  function saslprep(s) { // RFC 4013 mapping + NFKC (enough for real passwords)
    s = String(s).replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, ' ').replace(/[\u00AD\u034F\u1806\u180B-\u180D\u200B-\u200D\u2060\uFE00-\uFE0F\uFEFF]/g, '');
    return s.normalize ? s.normalize('NFKC') : s;
  }
  // Password byte strings to try: R5/R6 use SASLprep'd UTF-8 (max 127 bytes); R2-R4 use PDFDocEncoding (max 32),
  // with Latin-1 and UTF-8 fallbacks because writers disagree.
  function pwCandidates(pw, r) {
    if (pw instanceof Uint8Array) return [pw.subarray(0, r >= 5 ? 127 : 32)];
    const s = pw == null ? '' : String(pw), list = [];
    if (r >= 5) list.push(utf8(saslprep(s)).subarray(0, 127), utf8(s).subarray(0, 127));
    else { const d = pdfDocBytes(s); if (d) list.push(d); list.push(utf8(s)); if (/^[\x00-\xff]*$/.test(s)) list.push(strBytes(s)); }
    const out = [];
    for (const b of list) { const t = b.subarray(0, r >= 5 ? 127 : 32); if (!out.some((x) => bytesEq(x, t))) out.push(t); }
    return out;
  }
  function padPw(pw) { const out = new Uint8Array(32), n = Math.min(32, pw.length); out.set(pw.subarray(0, n)); out.set(PW_PAD.subarray(0, 32 - n), n); return out; }
  const le32 = (v) => new Uint8Array([v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]);
  function xorKey(key, i, out) { for (let j = 0; j < key.length; j++) out[j] = key[j] ^ i; return out; }
  // Algorithm 2: file key (R2-R4). h = {r, n (key bytes), O, P, id0, encryptMetadata}
  function fileKeyR4(pw, h) {
    let k = md5(concat([padPw(pw), h.O.subarray(0, 32), le32(h.P), h.id0, h.r >= 4 && !h.encryptMetadata ? new Uint8Array([255, 255, 255, 255]) : EMPTY]));
    if (h.r >= 3) for (let i = 0; i < 50; i++) k = md5(k.subarray(0, h.n));
    return k.slice(0, h.n);
  }
  // Algorithms 4/5: the U value a file key produces (32 bytes for R2, the 16 significant bytes for R3+).
  function uValueR4(key, h) {
    if (h.r === 2) return rc4(key, PW_PAD);
    let x = rc4(key, md5(concat([PW_PAD, h.id0])));
    const k2 = new Uint8Array(key.length);
    for (let i = 1; i <= 19; i++) x = rc4(xorKey(key, i, k2), x);
    return x;
  }
  // Algorithm 3, steps a-d: the RC4 key made from the owner password.
  function ownerKeyR4(pw, h) { let k = md5(padPw(pw)); if (h.r >= 3) for (let i = 0; i < 50; i++) k = md5(k); return k.slice(0, h.n); }
  // Algorithm 2.A (R5: one SHA-256) and 2.B (R6: 64+ rounds of AES-128 + SHA-256/384/512).
  function hashR6(pw, salt, udata, r) {
    let K = sha256(concat([pw, salt, udata])), E = null;
    if (r < 6) return K;
    for (let i = 0; i < 64 || E[E.length - 1] > i - 32; i++) {
      const L = pw.length + K.length + udata.length, K1 = new Uint8Array(L * 64);
      K1.set(pw, 0); K1.set(K, pw.length); K1.set(udata, pw.length + K.length);
      for (let j = 1; j < 64; j++) K1.copyWithin(j * L, 0, L);
      E = aesCbcEncInPlace(aesKey(K.subarray(0, 16)), K.subarray(16, 32), K1);
      let sum = 0; for (let j = 0; j < 16; j++) sum += E[j]; // big-endian 128-bit number mod 3 == byte sum mod 3
      K = sum % 3 === 0 ? sha256(E) : sum % 3 === 1 ? sha384(E) : sha512(E);
    }
    return K.subarray(0, 32);
  }
  // Algorithm 1: per-object key (R2-R4); AES adds the 'sAlT' bytes and always uses all 16 MD5 bytes.
  function objectKey(fileKey, num, gen, aes) {
    const n = fileKey.length, k = new Uint8Array(n + (aes ? 9 : 5));
    k.set(fileKey); k[n] = num; k[n + 1] = num >> 8; k[n + 2] = num >> 16; k[n + 3] = gen; k[n + 4] = gen >> 8;
    if (aes) { k[n + 5] = 0x73; k[n + 6] = 0x41; k[n + 7] = 0x6C; k[n + 8] = 0x54; }
    const h = md5(k);
    return aes ? h : h.subarray(0, Math.min(n + 5, 16));
  }
  // PDF AES strings/streams: 16-byte IV + CBC data with PKCS#5 padding.
  const aesOpen = (key, data) => (data.length < 32 ? new Uint8Array(0) : aesCbcDecrypt(key, data.subarray(0, 16), data.subarray(16), true));
  function aesSeal(key, data, iv) { const c = aesCbcEncrypt(key, iv, data, true), out = new Uint8Array(16 + c.length); out.set(iv); out.set(c, 16); return out; }
  function permsFromP(P, r) {
    const b = (n) => (P & (1 << (n - 1))) !== 0;
    if (r <= 2) return { print: b(3), modify: b(4), copy: b(5), annotate: b(6), fillForms: b(6), accessibility: b(5), assemble: b(4), printHighRes: b(3) };
    return { print: b(3), modify: b(4), copy: b(5), annotate: b(6), fillForms: b(9), accessibility: b(10), assemble: b(11), printHighRes: b(3) && b(12) };
  }
  function pFromPerms(p) { // reserved bits 7-8 and 13-32 set; printHighRes requires print
    p = p || {}; const on = (k) => p[k] !== false;
    let v = 0xFFFFF0C0;
    if (on('print')) v |= 4; if (on('modify')) v |= 8; if (on('copy')) v |= 16; if (on('annotate')) v |= 32;
    if (on('fillForms')) v |= 256; if (on('accessibility')) v |= 512; if (on('assemble')) v |= 1024; if (on('print') && on('printHighRes')) v |= 2048;
    return v | 0;
  }
  function secError(msg, code, props) { const e = new Error(msg); e.code = code; return Object.assign(e, props || {}); }
  const unsupportedEnc = (why) => secError('This PDF is password-protected/encrypted with an unsupported or damaged security handler (' + why + ')', 'ENCRYPTED', { unsupported: true });
  // Signature /Contents are not encrypted (ISO 32000-2 §7.6.2); everything else in the dictionary is.
  function isSigDict(d) { const t = nameOf(d.get('Type')); return d.has('ByteRange') && d.get('Contents') instanceof PdfString && (!t || t === 'Sig' || t === 'DocTimeStamp'); }
  function cryptStrings(v, fn, depth) {
    if (depth > 64) return;
    if (v instanceof PdfString) { v.bytes = fn(v.bytes); return; }
    if (Array.isArray(v)) { for (const x of v) if (x instanceof PdfString || Array.isArray(x) || isDict(x)) cryptStrings(x, fn, depth + 1); return; }
    if (isDict(v)) { const sig = isSigDict(v); for (const [k, x] of v) { if (sig && k === 'Contents') continue; if (x instanceof PdfString || Array.isArray(x) || isDict(x)) cryptStrings(x, fn, depth + 1); } }
  }
  // Removes a leading /Crypt filter from a stream dictionary; returns its crypt filter name or null.
  function takeCryptFilter(d) {
    const f = d.get('Filter'), p = d.get('DecodeParms');
    const nm = (x) => (isDict(x) && nameOf(x.get('Name'))) || 'Identity';
    if (f instanceof PdfName) { if (f.name !== 'Crypt') return null; d.delete('Filter'); d.delete('DecodeParms'); return nm(p); }
    if (!Array.isArray(f) || nameOf(f[0]) !== 'Crypt') return null;
    const ps = Array.isArray(p) ? p : [p], name = nm(ps[0]), nf = f.slice(1), np = ps.slice(1, f.length);
    if (nf.length) d.set('Filter', nf); else d.delete('Filter');
    if (nf.length && np.some((x) => x != null)) d.set('DecodeParms', np); else d.delete('DecodeParms');
    return name;
  }

  // Opens an Encrypt dictionary with a password. res(v) resolves references in the raw file.
  // Returns {info, decrypt(obj, num, gen)} or throws ENCRYPTED / BAD_PASSWORD errors.
  function openSecurity(enc, ids, password, res) {
    const g = (k) => res(enc.get(k));
    const filter = nameOf(g('Filter')) || '';
    if (filter !== 'Standard') throw unsupportedEnc(filter ? '/' + filter : 'no /Filter');
    const V = Math.trunc(+g('V') || 0), R = Math.trunc(+g('R') || 0);
    if (V !== 1 && V !== 2 && V !== 4 && V !== 5) throw unsupportedEnc('/V ' + V);
    if (R < 2 || R > 6) throw unsupportedEnc('/R ' + R);
    const sb = (k) => { const v = g(k); return v instanceof PdfString ? v.bytes : EMPTY; };
    const O = sb('O'), U = sb('U'), OE = sb('OE'), UE = sb('UE'), P = (+g('P') || 0) | 0, encryptMetadata = g('EncryptMetadata') !== false;
    const id0 = Array.isArray(ids) && ids[0] instanceof PdfString ? ids[0].bytes : EMPTY;
    const CF = g('CF'), cfDict = (name) => (isDict(CF) && name ? res(CF.get(name)) : null);
    const method = (name) => {
      if (V < 4) return 'RC4';
      if (!name || name === 'Identity') return 'Identity';
      const d = cfDict(name), m = isDict(d) ? nameOf(res(d.get('CFM'))) : null;
      return m === 'V2' ? 'RC4' : m === 'AESV2' ? 'AES-128' : m === 'AESV3' ? 'AES-256' : 'Identity';
    };
    const stmName = V >= 4 ? nameOf(g('StmF')) || 'Identity' : null, strName = V >= 4 ? nameOf(g('StrF')) || 'Identity' : null;
    const stm = method(stmName), str = method(strName), eff = method(V >= 4 ? nameOf(g('EFF')) || stmName : null);
    let bits = 256;
    if (V < 5) {
      bits = +g('Length') || 0;
      if (!bits && V >= 4) { const d = cfDict(stmName) || cfDict(strName); bits = (isDict(d) && +res(d.get('Length'))) || 128; }
      if (!bits || V === 1) bits = 40;
      if (bits <= 16) bits *= 8; // some writers give bytes
      bits = Math.max(40, Math.min(128, Math.round(bits / 8) * 8));
    }
    const h = { r: R, n: R === 2 ? 5 : bits / 8, O, P, id0, encryptMetadata };
    const userKey = (pw) => {
      if (R <= 4) { const k = fileKeyR4(pw, h), u = uValueR4(k, h); return bytesEq(u, U.subarray(0, u.length)) ? k : null; }
      if (U.length < 48 || UE.length < 32 || !bytesEq(hashR6(pw, U.subarray(32, 40), EMPTY, R), U.subarray(0, 32))) return null;
      return aesCbcDecrypt(hashR6(pw, U.subarray(40, 48), EMPTY, R), null, UE.subarray(0, 32), false);
    };
    const ownerKey = (pw) => {
      if (R <= 4) { // Algorithm 7: decrypt O to recover the user password
        const key = ownerKeyR4(pw, h), k2 = new Uint8Array(key.length); let x = O.subarray(0, 32);
        if (R === 2) x = rc4(key, x); else for (let i = 19; i >= 0; i--) x = rc4(xorKey(key, i, k2), x);
        return userKey(x);
      }
      const u48 = U.subarray(0, 48);
      if (O.length < 48 || u48.length < 48 || OE.length < 32 || !bytesEq(hashR6(pw, O.subarray(32, 40), u48, R), O.subarray(0, 32))) return null;
      return aesCbcDecrypt(hashR6(pw, O.subarray(40, 48), u48, R), null, OE.subarray(0, 32), false);
    };
    const given = password != null && password !== '' && !(password instanceof Uint8Array && !password.length);
    const cands = pwCandidates(given ? password : '', R);
    let key = null, how = null;
    for (const pw of cands) { key = userKey(pw); if (key) { how = given ? 'user' : 'empty'; break; } }
    if (!key) for (const pw of cands) { key = ownerKey(pw); if (key) { how = 'owner'; break; } }
    if (!key) {
      if (given) throw secError('The password is incorrect', 'BAD_PASSWORD', { needsPassword: true });
      throw secError('This PDF is password-protected', 'ENCRYPTED', { needsPassword: true });
    }
    const used = [stm, str].filter((m) => m !== 'Identity');
    const algorithm = V === 5 || used.includes('AES-256') ? 'AES-256' : used.includes('AES-128') ? 'AES-128' : 'RC4';
    const info = { filter, v: V, r: R, keyLength: V === 5 ? 256 : h.n * 8, algorithm, permissions: permsFromP(P, R), openedWith: how };
    const decrypt = (v, num, gen) => {
      let kR = null, kA = null;
      const run = (m, b) => {
        if (m === 'Identity' || !b || !b.length) return b;
        if (m === 'RC4') return rc4(kR || (kR = objectKey(key, num, gen, false)), b);
        return aesOpen(m === 'AES-256' && key.length === 32 ? key : (kA || (kA = objectKey(key, num, gen, true))), b);
      };
      const strFn = (b) => run(str, b);
      if (v instanceof PdfStream) {
        const d = v.dict, type = nameOf(d.get('Type'));
        if (type === 'XRef') return; // cross-reference streams are never encrypted
        cryptStrings(d, strFn, 0);
        let m = type === 'EmbeddedFile' ? eff : stm;
        const cn = takeCryptFilter(d);
        if (cn !== null) m = method(cn); else if (type === 'Metadata' && !encryptMetadata) m = 'Identity';
        const data = typeof v.data === 'string' ? strBytes(v.data) : v.data, out = run(m, data);
        if (out !== data) { v.data = out; d.set('Length', out.length); }
        return;
      }
      cryptStrings(v, strFn, 0);
    };
    return { info, decrypt, encNum: -1 };
  }

  // Encryption for doc.save({encrypt}). AES-256 = /V 5 /R 6 (AESV3), AES-128 = /V 4 /R 4 (AESV2).
  function makeEncryptor(o, id0) {
    o = o && typeof o === 'object' ? o : {};
    const aes256 = !/128/.test(String(o.algorithm || ''));
    const user = o.userPassword == null ? '' : o.userPassword;
    const owner = o.ownerPassword == null || o.ownerPassword === '' ? hexOf(randomBytes(16)) : o.ownerPassword;
    const P = pFromPerms(o.permissions), em = o.encryptMetadata !== false;
    const d = new Map([['Filter', N('Standard')]]), str = (b) => new PdfString(b, true);
    const cf = (cfm, len) => new Map([['StdCF', new Map([['AuthEvent', N('DocOpen')], ['CFM', N(cfm)], ['Length', len]])]]);
    let key;
    if (aes256) {
      const up = pwCandidates(user, 6)[0], op = pwCandidates(owner, 6)[0], salts = randomBytes(32);
      const uv = salts.subarray(0, 8), uk = salts.subarray(8, 16), ov = salts.subarray(16, 24), ok = salts.subarray(24, 32);
      key = randomBytes(32);
      const U = concat([hashR6(up, uv, EMPTY, 6), uv, uk]), O = concat([hashR6(op, ov, U, 6), ov, ok]);
      const perms = new Uint8Array(16);
      perms.set(le32(P)); perms.fill(255, 4, 8); perms.set([em ? 84 : 70, 97, 100, 98], 8); perms.set(randomBytes(4), 12); // P, 0xFFFFFFFF, T|F, 'adb'
      [['V', 5], ['R', 6], ['Length', 256], ['CF', cf('AESV3', 32)], ['StmF', N('StdCF')], ['StrF', N('StdCF')], ['O', str(O)], ['U', str(U)],
        ['OE', str(aesCbcEncrypt(hashR6(op, ok, U, 6), null, key, false))], ['UE', str(aesCbcEncrypt(hashR6(up, uk, EMPTY, 6), null, key, false))],
        ['P', P], ['Perms', str(aesCbcEncrypt(key, null, perms, false))]].forEach(([k, v]) => d.set(k, v));
    } else {
      const enc4 = (s) => (s instanceof Uint8Array ? s.subarray(0, 32) : pdfDocBytes(s) || utf8(String(s)).subarray(0, 32));
      const up = enc4(user), op = enc4(owner), h = { r: 4, n: 16, P, id0, encryptMetadata: em };
      const okey = ownerKeyR4(op.length ? op : up, h), k2 = new Uint8Array(16);
      let O = rc4(okey, padPw(up));
      for (let i = 1; i <= 19; i++) O = rc4(xorKey(okey, i, k2), O);
      h.O = O; key = fileKeyR4(up, h);
      [['V', 4], ['R', 4], ['Length', 128], ['CF', cf('AESV2', 16)], ['StmF', N('StdCF')], ['StrF', N('StdCF')], ['O', str(O)],
        ['U', str(concat([uValueR4(key, h), new Uint8Array(16)]))], ['P', P]].forEach(([k, v]) => d.set(k, v));
    }
    if (!em) d.set('EncryptMetadata', false);
    let pool = EMPTY, pp = 0;
    const iv = () => { if (pp + 16 > pool.length) { pool = randomBytes(4096); pp = 0; } pp += 16; return pool.subarray(pp - 16, pp); };
    const seal = (b, num) => aesSeal(aes256 ? key : objectKey(key, num, 0, true), b, iv());
    return {
      dict: d, algorithm: aes256 ? 'AES-256' : 'AES-128',
      string: seal,
      stream: (b, num, sd) => (!em && nameOf(sd.get('Type')) === 'Metadata' ? b : seal(b, num)),
    };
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
  function fmtString(s, enc) {
    if (enc) return '<' + hexOf(enc(s.bytes)) + '>';
    const b = s.bytes; let printable = !s.hex;
    if (printable) for (const c of b) if (c < 32 || c > 126) { printable = false; break; }
    if (!printable) { let h = '<'; for (const c of b) h += c.toString(16).padStart(2, '0'); return h + '>'; }
    let o = '(';
    for (const c of b) { const ch = String.fromCharCode(c); o += (ch === '(' || ch === ')' || ch === '\\') ? '\\' + ch : ch; }
    return o + ')';
  }
  // enc (optional): bytes -> encrypted bytes for every string (signature /Contents excepted)
  function ser(v, mapRef, enc) {
    if (v === null || v === undefined) return 'null';
    if (typeof v === 'number') return fmtNum(v);
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (v instanceof PdfName) return fmtName(v.name);
    if (v instanceof PdfString) return fmtString(v, enc);
    if (v instanceof NewRef) return v.n + ' 0 R';
    if (v instanceof PdfRef) { const n = mapRef(v); return n ? n + ' 0 R' : 'null'; }
    if (Array.isArray(v)) return '[' + v.map((x) => ser(x, mapRef, enc)).join(' ') + ']';
    if (isDict(v)) {
      const sig = enc && isSigDict(v); let o = '<<';
      for (const [k, x] of v) { if (x === undefined) continue; o += fmtName(k) + ' ' + ser(x, mapRef, sig && k === 'Contents' ? null : enc); }
      return o + '>>';
    }
    if (v instanceof PdfStream) return ser(v.dict, mapRef, enc);
    return 'null';
  }
  // Affine matrices [a b c d e f] in PDF row-vector convention (p' = p x M).
  const matMul = (A, B) => [A[0] * B[0] + A[1] * B[2], A[0] * B[1] + A[1] * B[3], A[2] * B[0] + A[3] * B[2], A[2] * B[1] + A[3] * B[3], A[4] * B[0] + A[5] * B[2] + B[4], A[4] * B[1] + A[5] * B[3] + B[5]];
  function matInv(m) { const det = m[0] * m[3] - m[1] * m[2] || 1; return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det]; }
  // Displayed-page coordinates (origin bottom-left as shown, after /Rotate) -> user space of a page with this box.
  function visualMatrix(box, rot) {
    const x0 = box[0], y0 = box[1], W = box[2] - box[0], H = box[3] - box[1];
    if (rot === 90) return [0, 1, -1, 0, x0 + W, y0];
    if (rot === 180) return [-1, 0, 0, -1, x0 + W, y0 + H];
    if (rot === 270) return [0, -1, 1, 0, x0, y0 + H];
    return [1, 0, 0, 1, x0, y0];
  }

  // ---------- document ----------
  class PdfDoc {
    constructor() {
      this.objects = new Map(); this.maxNum = 0; this.pages = []; this.trailer = new Map(); this.version = '1.7';
      this.catalogRef = null; this._memos = new Map(); this._fontRefs = {};
      this.encryption = null; // set by load() for encrypted files: {filter, v, r, keyLength, algorithm, permissions, openedWith}
      this.warnings = [];     // non-fatal problems found while loading (e.g. an object that could not be decrypted)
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
    _visualM(i) { const g = this._geom(i); return visualMatrix(g.box, g.rot); }
    _visualCm(i) { return this._visualM(i).map(fmtNum).join(' ') + ' cm'; }
    _contentRefs(p) { // the page's content streams as a list of references
      const c = p.get('Contents'), rc = this.resolve(c);
      if (Array.isArray(rc)) return rc.filter((x) => x instanceof PdfRef || x instanceof PdfStream).map((x) => (x instanceof PdfStream ? this.add(x) : x));
      if (rc instanceof PdfStream) return [c instanceof PdfRef ? c : this.add(rc)];
      return [];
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
        const arr = this._contentRefs(p);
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
    // ----- public low-level content API (used by pdf-layout.js and the PDF editor) -----
    // Resource names for raw content operators on page i ('BTF1', 'BTIm2', 'BTGS3', ...).
    useFont(i, font) { const f = this._font(font || 'Helvetica'); return this._addRes(i, 'Font', f.name, () => f.ref); }
    useImage(i, img) { return this._addRes(i, 'XObject', 'i' + img.id, () => new PdfRef(img.id, 0)); }
    useAlpha(i, fill, stroke) {
      const f = fill == null ? 1 : Math.max(0, Math.min(1, +fill)), s = stroke == null ? f : Math.max(0, Math.min(1, +stroke));
      if (f >= 1 && s >= 1) return null;
      return this._addRes(i, 'ExtGState', 'a' + f + '/' + s, () => new Map([['Type', N('ExtGState')], ['ca', f], ['CA', s]]));
    }
    // Append raw operators in DISPLAYED-page coordinates (origin bottom-left of the page as shown,
    // after /Rotate and CropBox are applied). Wrapped in q ... Q; use the names returned above.
    addContent(i, ops) { this._append(i, 'q ' + this._visualCm(i) + ' ' + ops + ' Q'); }
    // Vector path in displayed-page coordinates. ops: ['M',x,y] ['L',x,y] ['C',x1,y1,x2,y2,x,y] ['Q',cx,cy,x,y] ['Z'].
    // stroke defaults to black when there is no fill; colours 0..1 (or 0..255).
    drawPath(i, o) {
      o = o || {};
      const F = fmtNum; let path = '', has = false, cx = 0, cy = 0, sx = 0, sy = 0;
      for (const op of Array.isArray(o.ops) ? o.ops : []) {
        if (!Array.isArray(op) || !op.length) continue;
        const c = op[0], a = op.slice(1).map((x) => +x || 0);
        if (c === 'M' || (c === 'L' && !has)) { path += F(a[0]) + ' ' + F(a[1]) + ' m '; cx = sx = a[0]; cy = sy = a[1]; has = true; continue; }
        if (c === 'Z') { if (has) { path += 'h '; cx = sx; cy = sy; } continue; }
        if (!has) { path += F(cx) + ' ' + F(cy) + ' m '; sx = cx; sy = cy; has = true; }
        if (c === 'L') { path += F(a[0]) + ' ' + F(a[1]) + ' l '; cx = a[0]; cy = a[1]; }
        else if (c === 'C') { path += a.slice(0, 6).map(F).join(' ') + ' c '; cx = a[4]; cy = a[5]; }
        else if (c === 'Q') { // quadratic -> cubic
          const q = [cx + (a[0] - cx) * 2 / 3, cy + (a[1] - cy) * 2 / 3, a[2] + (a[0] - a[2]) * 2 / 3, a[3] + (a[1] - a[3]) * 2 / 3, a[2], a[3]];
          path += q.map(F).join(' ') + ' c '; cx = a[2]; cy = a[3];
        }
      }
      const fill = o.fill || null, stroke = o.stroke === undefined ? (fill ? null : [0, 0, 0]) : (o.stroke || null);
      if (!path || (!fill && !stroke)) return;
      const eo = !!o.evenOdd, paint = fill && stroke ? (eo ? 'B*' : 'B') : fill ? (eo ? 'f*' : 'f') : 'S';
      let s = 'q ' + this._visualCm(i) + ' ';
      const gs = this.useAlpha(i, o.fillOpacity != null ? o.fillOpacity : o.opacity, o.strokeOpacity != null ? o.strokeOpacity : o.opacity);
      if (gs) s += fmtName(gs) + ' gs ';
      s += this._color(fill, 'rg') + this._color(stroke, 'RG');
      if (stroke) {
        s += F(o.width == null ? 1 : Math.max(0, +o.width || 0)) + ' w ';
        if (o.lineCap === 0 || o.lineCap === 1 || o.lineCap === 2) s += o.lineCap + ' J ';
        if (o.lineJoin === 0 || o.lineJoin === 1 || o.lineJoin === 2) s += o.lineJoin + ' j ';
        const dash = Array.isArray(o.dash) ? o.dash.map((x) => Math.max(0, +x || 0)) : [];
        if (dash.some((x) => x > 0)) s += '[' + dash.map(F).join(' ') + '] ' + F(+o.dashPhase || 0) + ' d ';
      }
      this._append(i, s + path + paint + ' Q');
    }
    // Ellipse (or circle with r) from four Bezier arcs; same styling options as drawPath.
    drawEllipse(i, o) {
      o = o || {};
      const cx = +o.cx || 0, cy = +o.cy || 0, rx = Math.abs(o.rx != null ? +o.rx || 0 : +o.r || 0), ry = Math.abs(o.ry != null ? +o.ry || 0 : o.r != null ? +o.r || 0 : rx);
      const k = 0.5522847498307936, kx = rx * k, ky = ry * k;
      const ops = [['M', cx + rx, cy], ['C', cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry], ['C', cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy],
        ['C', cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry], ['C', cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy], ['Z']];
      this.drawPath(i, Object.assign({}, o, { ops }));
    }
    // Changes the displayed page size to width x height (pt). The old content is scaled and positioned with a
    // q cm ... Q wrapper (and clipped to the old visible box); /Rotate is kept so the page stays the same way up.
    // fit: 'fit' (keep aspect, default) | 'stretch' | 'none';  align: 'center' (default) | 'top-left';  margin (pt).
    resizePages(indices, o) {
      o = o || {};
      const TW = +o.width, TH = +o.height;
      if (!(TW > 0 && TH > 0)) throw new RangeError('resizePages: width and height must be positive numbers');
      const fit = o.fit === 'stretch' || o.fit === 'none' ? o.fit : 'fit', topLeft = o.align === 'top-left', m = Math.max(0, +o.margin || 0);
      const doneAnnots = new Set(), donePages = new Set();
      for (const i of this._idx(indices)) {
        const p = this.getPageDict(i);
        if (donePages.has(p)) continue; // the same page listed twice is resized once
        donePages.add(p);
        const g = this._geom(i), sw = g.rot === 90 || g.rot === 270;
        const dw = sw ? g.H : g.W, dh = sw ? g.W : g.H, aw = Math.max(TW - 2 * m, 1), ah = Math.max(TH - 2 * m, 1);
        let sx = 1, sy = 1;
        if (fit === 'fit') sx = sy = Math.min(aw / dw, ah / dh); else if (fit === 'stretch') { sx = aw / dw; sy = ah / dh; }
        const ox = topLeft ? m : (TW - dw * sx) / 2, oy = topLeft ? TH - m - dh * sy : (TH - dh * sy) / 2;
        const tw = sw ? TH : TW, th = sw ? TW : TH;
        // old user space -> old displayed -> new displayed -> new user space
        const M = matMul(matMul(matInv(visualMatrix(g.box, g.rot)), [sx, 0, 0, sy, ox, oy]), visualMatrix([0, 0, tw, th], g.rot));
        const b = g.box, refs = this._contentRefs(p), fine = (v) => (Math.abs(v) < 1e-9 ? '0' : v.toFixed(9).replace(/\.?0+$/, ''));
        const pre = this.add(new PdfStream(new Map(), 'q ' + M.map(fine).join(' ') + ' cm ' + [b[0], b[1], b[2] - b[0], b[3] - b[1]].map(fmtNum).join(' ') + ' re W n\n'));
        p.set('Contents', [pre, ...refs, this.add(new PdfStream(new Map(), '\nQ\n'))]);
        delete p._btOverlay; delete p._btOwner; // later drawing goes outside the wrapper
        p.set('MediaBox', [0, 0, tw, th]); p.set('CropBox', [0, 0, tw, th]);
        ['TrimBox', 'BleedBox', 'ArtBox', 'Thumb'].forEach((k) => p.delete(k));
        const annots = this.resolve(p.get('Annots'));
        if (Array.isArray(annots)) for (const a of annots) { const ad = this.resolve(a); if (isDict(ad) && !doneAnnots.has(ad)) { doneAnnots.add(ad); this._mapAnnot(ad, M); } }
      }
    }
    _mapAnnot(ad, M) {
      const pt = (x, y) => [x * M[0] + y * M[2] + M[4], x * M[1] + y * M[3] + M[5]];
      const nums = (v) => { v = this.resolve(v); return Array.isArray(v) ? v.map((x) => +this.resolve(x) || 0) : null; };
      const pairs = (a) => { const out = []; for (let k = 0; k + 1 < a.length; k += 2) out.push(...pt(a[k], a[k + 1])); return out; };
      const r = nums(ad.get('Rect'));
      if (r && r.length >= 4) {
        const c = pairs([r[0], r[1], r[2], r[1], r[2], r[3], r[0], r[3]]), xs = [c[0], c[2], c[4], c[6]], ys = [c[1], c[3], c[5], c[7]];
        ad.set('Rect', [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
      }
      for (const k of ['QuadPoints', 'L', 'Vertices', 'CL']) { const a = nums(ad.get(k)); if (a) ad.set(k, pairs(a)); }
      const ink = this.resolve(ad.get('InkList'));
      if (Array.isArray(ink)) ad.set('InkList', ink.map((s) => pairs(nums(s) || [])));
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
      let fileId = null, encr = null;
      if (opts.encrypt) { fileId = randomBytes(16); encr = makeEncryptor(opts.encrypt, fileId); }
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
      if (encr && encr.algorithm === 'AES-256') { // AES-256 (R6) is PDF 2.0 / Adobe extension level 8 of PDF 1.7
        const ext = this._dictOf(cat.get('Extensions')), nx = ext ? new Map(ext) : new Map(), adbe = this._dictOf(nx.get('ADBE'));
        if (!adbe || !(+this.resolve(adbe.get('ExtensionLevel')) >= 8)) nx.set('ADBE', new Map([['BaseVersion', N('1.7')], ['ExtensionLevel', 8]]));
        cat.set('Extensions', nx);
      }
      const parts = []; let off = 0; const offsets = [];
      const push = (u) => { parts.push(u); off += u.length; };
      push(strBytes('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n'));
      const encFor = (n) => (encr ? (b) => encr.string(b, n) : null);
      const writeObj = async (n, v) => {
        offsets[n] = off;
        if (v instanceof PdfStream) {
          const d = new Map(v.dict); let data = typeof v.data === 'string' ? strBytes(v.data) : (v.data || new Uint8Array(0));
          if (compress && !d.has('Filter') && data.length > 32) { try { data = await deflate(data); d.set('Filter', N('FlateDecode')); d.delete('DecodeParms'); } catch (e) { /* keep raw */ } }
          if (encr) data = encr.stream(data, n, d);
          d.set('Length', data.length);
          push(strBytes(n + ' 0 obj\n' + ser(d, mapRef, encFor(n)) + '\nstream\n')); push(data); push(strBytes('\nendstream\nendobj\n'));
        } else push(strBytes(n + ' 0 obj\n' + ser(v, mapRef, encFor(n)) + '\nendobj\n'));
      };
      const kids = this.pages.map((r) => new NewRef(numMap.get(r.num)));
      // catalog first (may enqueue more), pages root
      const catStr = ser(cat, mapRef, encFor(catNum));
      await writeObj(pagesRoot, new Map([['Type', N('Pages')], ['Kids', kids], ['Count', kids.length]]));
      offsets[catNum] = off; push(strBytes(catNum + ' 0 obj\n' + catStr + '\nendobj\n'));
      let infoN = 0; const info = this.trailer.get('Info');
      if (info instanceof PdfRef) infoN = mapRef(info);
      for (let q = 0; q < queue.length; q++) {
        const old = queue[q]; let v = this.getObject(old);
        if (live.has(old) && isDict(v)) { v = new Map(v); v.set('Parent', new NewRef(pagesRoot)); }
        await writeObj(numMap.get(old), v);
      }
      let encNum = 0;
      if (encr) { encNum = next++; offsets[encNum] = off; push(strBytes(encNum + ' 0 obj\n' + ser(encr.dict, mapRef) + '\nendobj\n')); } // never encrypted itself
      const xref = off; let x = 'xref\n0 ' + next + '\n0000000000 65535 f\r\n';
      for (let n = 1; n < next; n++) x += offsets[n] == null ? '0000000000 00001 f\r\n' : String(offsets[n]).padStart(10, '0') + ' 00000 n\r\n';
      let id = fileId;
      if (!id) { try { id = randomBytes(16); } catch (e) { id = new Uint8Array(16); for (let k = 0; k < 16; k++) id[k] = Math.random() * 256 | 0; } }
      const ids = fmtString(new PdfString(id, true));
      x += 'trailer\n<</Size ' + next + ' /Root ' + catNum + ' 0 R' + (infoN ? ' /Info ' + infoN + ' 0 R' : '') + ' /ID [' + ids + ' ' + ids + ']' + (encNum ? ' /Encrypt ' + encNum + ' 0 R' : '') + '>>\nstartxref\n' + xref + '\n%%EOF\n';
      push(strBytes(x));
      return concat(parts);
    }
  }

  // ---------- loader ----------
  class Loader {
    constructor(buf) { this.buf = buf; this.entries = new Map(); this.cache = new Map(); this.scanTable = null; this.lenGuard = new Set(); this.lastGen = 0; }
    // the object's value, not decrypted (used for the /Encrypt dictionary)
    raw(num) {
      const e = this.entries.get(num); let v;
      if (e && e.type === 1) { try { v = this.parseAt(e.off, num); } catch (err) { v = undefined; } }
      if (v === undefined) { const t = this.scan().get(num); if (t != null) { try { v = this.parseAt(t, num); } catch (err) { v = undefined; } } }
      return v === undefined ? null : v;
    }
    parseAt(off, expectNum) {
      const v = this._parseAt(off, expectNum);
      if (v !== undefined) this.lastGen = this._gen; // set last: Length lookups parse other objects meanwhile
      return v;
    }
    _parseAt(off, expectNum) {
      const b = this.buf, lx = new Lexer(b, off);
      const num = lx.readInt(), gen = lx.readInt(), k = lx.kw();
      if (num === null || gen === null || k !== 'obj') return undefined;
      if (expectNum != null && num !== expectNum) return undefined;
      const myGen = gen;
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
      this._gen = myGen;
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
      let trailer = null, encTrailer = null; const seen = new Set(); let off = start;
      while (typeof off === 'number' && !seen.has(off) && off >= 0 && off < this.buf.length) {
        seen.add(off);
        const sec = await this.readXrefAt(off);
        const add = (list) => { for (const [n, e] of list) if (!this.entries.has(n)) this.entries.set(n, e); };
        add(sec.ent);
        if (!encTrailer && sec.trailer.has('Encrypt')) encTrailer = sec.trailer; // newest wins
        const xs = sec.trailer.get('XRefStm');
        if (typeof xs === 'number' && !seen.has(xs)) { seen.add(xs); try { add((await this.readXrefAt(xs)).ent); } catch (e) { /* ignore */ } }
        if (!trailer) trailer = sec.trailer;
        off = sec.trailer.get('Prev');
      }
      return { trailer, encTrailer };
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

  // Reads /Encrypt (never decrypted itself) and the file /ID from the raw file, then checks the password.
  function setupSecurity(ld, encT, idT, password) {
    const res = (v) => { for (let g = 0; v instanceof PdfRef && g < 16; g++) v = ld.raw(v.num); return v; };
    const ev = encT.get('Encrypt'), enc = res(ev);
    if (!isDict(enc)) throw unsupportedEnc('damaged /Encrypt dictionary');
    let ids = res((idT && idT.get('ID')) || encT.get('ID')), s;
    if (Array.isArray(ids)) ids = ids.map(res);
    try { s = openSecurity(enc, ids, password, res); } catch (e) {
      if (e && (e.code === 'ENCRYPTED' || e.code === 'BAD_PASSWORD')) throw e;
      throw unsupportedEnc('damaged /Encrypt dictionary: ' + (e && e.message));
    }
    s.encNum = ev instanceof PdfRef ? ev.num : -1;
    return s;
  }

  async function load(bytes, opts) {
    const password = typeof opts === 'string' || opts instanceof Uint8Array ? opts : opts && typeof opts === 'object' ? opts.password : undefined;
    if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    const head = indexOfBytes(bytes.subarray(0, 1024), strBytes('%PDF-'), 0);
    if (head < 0) { const e = new Error('Not a PDF file'); e.code = 'NOT_PDF'; throw e; }
    const doc = new PdfDoc();
    doc.version = (latin1(bytes, head + 5, Math.min(bytes.length, head + 8)).match(/^\d\.\d/) || ['1.7'])[0];
    let ld = new Loader(bytes), trailer = null, ok = false, sec = null;
    const warnings = doc.warnings;
    const fatal = (e) => e && (e.code === 'ENCRYPTED' || e.code === 'BAD_PASSWORD');
    const decrypt = (v, n, gen) => { // in place; a broken object is kept as-is with a warning
      if (!sec || n === sec.encNum) return;
      try { sec.decrypt(v, n, gen); } catch (err) { if (warnings.length < 100) warnings.push('Object ' + n + ' could not be decrypted: ' + err.message); }
    };

    // 1. xref chain
    try {
      const sx = lastIndexOfBytes(bytes, strBytes('startxref'));
      if (sx >= 0) {
        const lx = new Lexer(bytes, sx + 9); let off = lx.readInt();
        if (off !== null && head > 0 && !(startsAt(bytes, off, 'xref')) && startsAt(bytes, off + head, 'xref')) off += head;
        const r = await ld.readChain(off);
        trailer = r.trailer;
        if (r.encTrailer) sec = setupSecurity(ld, r.encTrailer, trailer, password);
        for (const [n, e] of ld.entries) {
          if (e.type !== 1) continue;
          let v;
          try { v = ld.parseAt(e.off, n); } catch (err) { v = undefined; }
          if (v === undefined) { const t = ld.scan().get(n); if (t != null) try { v = ld.parseAt(t, n); } catch (err) { v = undefined; } }
          if (v !== undefined) { decrypt(v, n, ld.lastGen); ld.cache.set(n, v); }
        }
        const stms = new Map();
        for (const [n, e] of ld.entries) if (e.type === 2) { if (!stms.has(e.stm)) stms.set(e.stm, new Set()); stms.get(e.stm).add(n); }
        for (const [sn, want] of stms) {
          try { for (const [n, v] of await ld.decodeObjStm(sn)) if (want.has(n) && !ld.cache.has(n)) ld.cache.set(n, v); } catch (err) { /* ignore */ }
        }
        const root = trailer && trailer.get('Root');
        if (root instanceof PdfRef && isDict(ld.cache.get(root.num))) ok = true;
      }
    } catch (e) { if (fatal(e)) throw e; ok = false; }

    // 2. fallback scan
    if (!ok) {
      ld = new Loader(bytes); trailer = null; sec = null; warnings.length = 0;
      const table = ld.scan(), gens = new Map();
      for (const [n, off] of table) { try { const v = ld.parseAt(off, n); if (v !== undefined) { ld.cache.set(n, v); gens.set(n, ld.lastGen); } } catch (e) { /* skip */ } }
      // trailer dictionaries: after the 'trailer' keyword, and cross-reference stream dictionaries
      const kw = [], xr = [], tp = strBytes('trailer'); let p = 0;
      while ((p = indexOfBytes(bytes, tp, p)) >= 0) {
        try { const lx = new Lexer(bytes, p + 7); const t = parseValue(lx); if (isDict(t)) kw.push(t); } catch (e) { /* skip */ }
        p += 7;
      }
      for (const [, v] of ld.cache) if (v instanceof PdfStream && nameOf(v.dict.get('Type')) === 'XRef') xr.push(v.dict);
      const encT = kw.filter((t) => t.has('Encrypt')).pop() || xr.filter((t) => t.has('Encrypt')).pop();
      if (encT) { // decrypt before object streams are unpacked: they are encrypted as a whole
        sec = setupSecurity(ld, encT, encT.has('ID') ? encT : kw.concat(xr).filter((t) => t.has('ID')).pop(), password);
        for (const [n, v] of ld.cache) decrypt(v, n, gens.get(n) || 0);
      }
      for (const [n, v] of Array.from(ld.cache)) {
        if (v instanceof PdfStream && nameOf(v.dict.get('Type')) === 'ObjStm') {
          try { for (const [m, val] of await ld.decodeObjStm(n)) if (!ld.cache.has(m)) ld.cache.set(m, val); } catch (e) { /* ignore */ }
        }
      }
      for (const t of kw) if (t.get('Root') instanceof PdfRef && isDict(ld.cache.get(t.get('Root').num))) trailer = t;
      if (!trailer) for (const t of xr) if (t.get('Root') instanceof PdfRef && isDict(ld.cache.get(t.get('Root').num))) { trailer = t; break; }
      if (!trailer) {
        for (const [n, v] of ld.cache) if (isDict(v) && nameOf(v.get('Type')) === 'Catalog') { trailer = new Map([['Root', new PdfRef(n, 0)]]); }
      }
      if (!trailer) throw new Error('Could not read this PDF (no document catalog found)');
    }

    for (const [n, v] of ld.cache) { doc.objects.set(n, v); if (n > doc.maxNum) doc.maxNum = n; }
    doc.encryption = sec ? sec.info : null;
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
    // helpers for raw content streams: winAnsi(text) -> byte codes ('?' for unsupported chars),
    // winAnsiHex(text) -> '<48656c6c6f>' ready for Tj, fmtNum(n) -> compact number string
    winAnsi, winAnsiHex: (t) => '<' + winAnsi(t).map((c) => c.toString(16).padStart(2, '0')).join('') + '>', fmtNum,
    lzwDecode, runLengthDecode,
    // pure-JS synchronous crypto (byte arrays in and out; strings are taken as UTF-8)
    crypto: { md5, sha256, sha384, sha512, rc4, aesCbcEncrypt, aesCbcDecrypt, randomBytes },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = BTPdf;
  if (root) root.BTPdf = BTPdf;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
