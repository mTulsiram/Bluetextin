/*
 * office-core.js - BTOffice: ZIP + XML helpers for reading and writing Office Open XML files
 * (DOCX, XLSX, PPTX) in the browser. Plain ES2020, no modules, no dependencies.
 * Files never leave the browser. Exposes window.BTOffice (and module.exports under Node).
 *
 * API
 *   await BTOffice.unzip(bytes) -> Map<string, Uint8Array>    entry name -> uncompressed bytes (folders skipped)
 *   await BTOffice.zip(entries, {compress=true}) -> Uint8Array entries: [{name, data: Uint8Array|string}] (strings are UTF-8)
 *   BTOffice.inflateRaw(bytes) -> Uint8Array                  sync pure-JS raw DEFLATE decoder (fallback)
 *   await BTOffice.inflateRawAsync(bytes) -> Uint8Array       native (DecompressionStream / zlib) when available
 *   await BTOffice.deflateRaw(bytes) -> Uint8Array|null       native only; null when unavailable (caller stores)
 *   BTOffice.utf8(bytes) -> string        BTOffice.utf8Bytes(string) -> Uint8Array
 *   BTOffice.parseXml(text|bytes) -> XmlNode   root is {name:'#document', attrs:{}, children:[...]}
 *     XmlNode = {name: 'w:p', attrs: {'w:val': '1'}, children: Array<XmlNode|string>}
 *     Entities are decoded. Whitespace-only text is kept only inside text elements (t, instrText,
 *     delText) or under xml:space="preserve".
 *   Element helpers (name may be 'w:p', or '*:p' to match any prefix):
 *     BTOffice.kid(node, name) -> first matching child element | null
 *     BTOffice.kids(node, name?) -> matching child elements (all elements when name omitted)
 *     BTOffice.find(node, name) -> first matching descendant (depth-first) | null
 *     BTOffice.findAll(node, name) -> all matching descendants (document order)
 *     BTOffice.text(node) -> concatenated descendant text
 *     BTOffice.attr(node, name) -> attribute value | null   ('*:val' ignores the prefix)
 *     BTOffice.local(name) -> name without its prefix
 *     BTOffice.path(node, 'a:p/a:r/a:t') -> first element along a child path | null
 *   BTOffice.esc(text) -> XML-escaped text (safe for attribute values too)
 *   BTOffice.rels(files, partName) -> Map<rId, {id, type, target, external}>
 *     target is a resolved zip path ('word/media/image1.png') unless external (then the raw URL)
 *   BTOffice.resolve(baseDir, target) -> normalised zip path
 *   BTOffice.contentTypes(files) -> {defaults: {ext: type}, overrides: {'/word/document.xml': type}}
 *   BTOffice.mime(nameOrBytes) -> 'image/png' | 'image/jpeg' | 'image/gif' | 'image/bmp' | 'image/webp' |
 *     'image/svg+xml' | 'image/tiff' | 'image/x-emf' | 'image/x-wmf' | 'application/octet-stream'
 *   BTOffice.units = {emuToPt, ptToEmu, twipToPt, ptToTwip, halfPtToPt}   (1 pt = 12700 EMU = 20 twips)
 *   BTOffice.hexToRgb('FF8800') -> [1, 0.533, 0] (0..1) | null
 *   BTOffice.download(bytes, filename, mime)   (browser only)
 */
(function (root) {
  'use strict';

  const IS_NODE = typeof process !== 'undefined' && process.versions && process.versions.node && typeof require === 'function';

  // ---------- bytes and text ----------
  const TD = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;
  const TE = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  function utf8(bytes) {
    if (typeof bytes === 'string') return bytes;
    if (TD) return TD.decode(bytes);
    let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    try { return decodeURIComponent(escape(s)); } catch (e) { return s; }
  }
  function utf8Bytes(str) {
    if (TE) return TE.encode(str);
    const s = unescape(encodeURIComponent(str)); const u = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u;
  }
  function concat(arrs) {
    let n = 0; for (const a of arrs) n += a.length;
    const o = new Uint8Array(n); let p = 0; for (const a of arrs) { o.set(a, p); p += a.length; } return o;
  }

  // ---------- raw DEFLATE decoder (RFC 1951), puff-style ----------
  const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  const CLORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

  function huff(n) { return { count: new Int16Array(16), symbol: new Int16Array(n) }; }
  function construct(h, lengths, n) {
    h.count.fill(0);
    for (let s = 0; s < n; s++) h.count[lengths[s]]++;
    if (h.count[0] === n) return 0;
    let left = 1;
    for (let len = 1; len <= 15; len++) { left <<= 1; left -= h.count[len]; if (left < 0) return left; }
    const offs = new Int16Array(16);
    for (let len = 1; len < 15; len++) offs[len + 1] = offs[len] + h.count[len];
    for (let s = 0; s < n; s++) if (lengths[s] !== 0) h.symbol[offs[lengths[s]]++] = s;
    return left;
  }
  let FIXED = null;
  function fixedTables() {
    if (FIXED) return FIXED;
    const lens = new Uint8Array(288);
    for (let s = 0; s < 144; s++) lens[s] = 8;
    for (let s = 144; s < 256; s++) lens[s] = 9;
    for (let s = 256; s < 280; s++) lens[s] = 7;
    for (let s = 280; s < 288; s++) lens[s] = 8;
    const lc = huff(288); construct(lc, lens, 288);
    const dl = new Uint8Array(30).fill(5); const dc = huff(30); construct(dc, dl, 30);
    FIXED = { lc, dc }; return FIXED;
  }

  function inflateRaw(src) {
    src = src instanceof Uint8Array ? src : new Uint8Array(src);
    let pos = 0, bitbuf = 0, bitcnt = 0, op = 0;
    let out = new Uint8Array(Math.max(1024, src.length * 4));
    const grow = (need) => {
      if (op + need <= out.length) return;
      let len = out.length * 2; while (len < op + need) len *= 2;
      const o = new Uint8Array(len); o.set(out.subarray(0, op)); out = o;
    };
    const bits = (n) => {
      while (bitcnt < n) {
        if (pos >= src.length) throw new Error('inflate: unexpected end of data');
        bitbuf |= src[pos++] << bitcnt; bitcnt += 8;
      }
      const v = bitbuf & ((1 << n) - 1); bitbuf >>>= n; bitcnt -= n; return v;
    };
    const decode = (h) => {
      let code = 0, first = 0, index = 0;
      for (let len = 1; len <= 15; len++) {
        code |= bits(1);
        const count = h.count[len];
        if (code - count < first) return h.symbol[index + (code - first)];
        index += count; first += count; first <<= 1; code <<= 1;
      }
      throw new Error('inflate: invalid Huffman code');
    };
    const codes = (lc, dc) => {
      for (;;) {
        let sym = decode(lc);
        if (sym < 256) { grow(1); out[op++] = sym; continue; }
        if (sym === 256) return;
        sym -= 257;
        if (sym >= 29) throw new Error('inflate: invalid length symbol');
        const len = LBASE[sym] + bits(LEXT[sym]);
        const ds = decode(dc);
        if (ds >= 30) throw new Error('inflate: invalid distance symbol');
        const dist = DBASE[ds] + bits(DEXT[ds]);
        if (dist > op) throw new Error('inflate: distance too far back');
        grow(len);
        for (let k = 0; k < len; k++) { out[op] = out[op - dist]; op++; }
      }
    };
    let last;
    do {
      last = bits(1);
      const type = bits(2);
      if (type === 0) {
        bitbuf = 0; bitcnt = 0;
        if (pos + 4 > src.length) throw new Error('inflate: truncated stored block');
        const len = src[pos] | (src[pos + 1] << 8), nlen = src[pos + 2] | (src[pos + 3] << 8); pos += 4;
        if (len !== (~nlen & 0xffff)) throw new Error('inflate: stored block length mismatch');
        if (pos + len > src.length) throw new Error('inflate: truncated stored block');
        grow(len); out.set(src.subarray(pos, pos + len), op); op += len; pos += len;
      } else if (type === 1) {
        const f = fixedTables(); codes(f.lc, f.dc);
      } else if (type === 2) {
        const nlen = bits(5) + 257, ndist = bits(5) + 1, ncode = bits(4) + 4;
        if (nlen > 286 || ndist > 30) throw new Error('inflate: bad dynamic block counts');
        const lengths = new Uint8Array(320);
        for (let i = 0; i < ncode; i++) lengths[CLORDER[i]] = bits(3);
        const lencode = huff(19);
        if (construct(lencode, lengths, 19) !== 0) throw new Error('inflate: incomplete code-length code');
        let index = 0; lengths.fill(0);
        while (index < nlen + ndist) {
          let sym = decode(lencode);
          if (sym < 16) { lengths[index++] = sym; continue; }
          let len = 0, rep;
          if (sym === 16) { if (index === 0) throw new Error('inflate: repeat with no first length'); len = lengths[index - 1]; rep = 3 + bits(2); }
          else if (sym === 17) rep = 3 + bits(3);
          else rep = 11 + bits(7);
          if (index + rep > nlen + ndist) throw new Error('inflate: too many lengths');
          while (rep--) lengths[index++] = len;
        }
        if (lengths[256] === 0) throw new Error('inflate: no end-of-block code');
        const lc = huff(nlen), dc = huff(ndist);
        let err = construct(lc, lengths, nlen);
        if (err < 0 || (err > 0 && nlen - lc.count[0] !== 1)) throw new Error('inflate: bad literal/length code');
        err = construct(dc, lengths.subarray(nlen), ndist);
        if (err < 0 || (err > 0 && ndist - dc.count[0] !== 1)) throw new Error('inflate: bad distance code');
        codes(lc, dc);
      } else throw new Error('inflate: invalid block type');
    } while (!last);
    return out.slice(0, op);
  }

  async function pipe(data, Ctor, fmt) {
    const ds = new Ctor(fmt);
    const w = ds.writable.getWriter();
    w.write(data).catch(() => {}); w.close().catch(() => {});
    const r = ds.readable.getReader(); const chunks = [];
    for (;;) { const { done, value } = await r.read(); if (done) break; chunks.push(value); }
    return concat(chunks);
  }
  async function inflateRawAsync(bytes) {
    if (IS_NODE) { try { return new Uint8Array(require('zlib').inflateRawSync(bytes)); } catch (e) { return inflateRaw(bytes); } }
    if (typeof DecompressionStream !== 'undefined') {
      try { return await pipe(bytes, DecompressionStream, 'deflate-raw'); } catch (e) { /* fall through to JS */ }
    }
    return inflateRaw(bytes);
  }
  async function deflateRaw(bytes) {
    if (IS_NODE) return new Uint8Array(require('zlib').deflateRawSync(bytes, { level: 6 }));
    if (typeof CompressionStream !== 'undefined') {
      try { return await pipe(bytes, CompressionStream, 'deflate-raw'); } catch (e) { return null; }
    }
    return null;
  }

  // ---------- ZIP ----------
  let CRC_T = null;
  function crc32(b) {
    if (!CRC_T) { CRC_T = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CRC_T[n] = c >>> 0; } }
    let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC_T[(c ^ b[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  async function unzip(bytes) {
    bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = (p) => dv.getUint16(p, true), u32 = (p) => dv.getUint32(p, true);
    if (bytes.length < 22) throw zipErr('This file is too small to be a ZIP/Office file');
    let eocd = -1;
    for (let p = bytes.length - 22; p >= Math.max(0, bytes.length - 22 - 65535); p--) {
      if (bytes[p] === 0x50 && bytes[p + 1] === 0x4b && bytes[p + 2] === 5 && bytes[p + 3] === 6) { eocd = p; break; }
    }
    if (eocd < 0) throw zipErr('Not a ZIP/Office file (no central directory found)');
    let count = u16(eocd + 10), cdOff = u32(eocd + 16);
    if (count === 0xffff || cdOff === 0xffffffff) {
      const loc = eocd - 20;
      if (loc >= 0 && u32(loc) === 0x07064b50) {
        const z = Number(dv.getBigUint64(loc + 8, true));
        if (u32(z) === 0x06064b50) { count = Number(dv.getBigUint64(z + 32, true)); cdOff = Number(dv.getBigUint64(z + 48, true)); }
      }
    }
    const files = new Map();
    let p = cdOff;
    for (let i = 0; i < count; i++) {
      if (p + 46 > bytes.length || u32(p) !== 0x02014b50) break;
      const flags = u16(p + 8), method = u16(p + 10);
      let csize = u32(p + 20); const nlen = u16(p + 28), xlen = u16(p + 30), clen = u16(p + 32);
      let lho = u32(p + 42);
      const nameBytes = bytes.subarray(p + 46, p + 46 + nlen);
      const name = (flags & 0x800) ? utf8(nameBytes) : String.fromCharCode.apply(null, nameBytes);
      if (csize === 0xffffffff || lho === 0xffffffff) {
        let x = p + 46 + nlen; const xe = x + xlen;
        while (x + 4 <= xe) {
          const id = u16(x), sz = u16(x + 2);
          if (id === 1) {
            let q = x + 4;
            if (u32(p + 24) === 0xffffffff) q += 8;
            if (csize === 0xffffffff) { csize = Number(dv.getBigUint64(q, true)); q += 8; }
            if (lho === 0xffffffff) lho = Number(dv.getBigUint64(q, true));
          }
          x += 4 + sz;
        }
      }
      p += 46 + nlen + xlen + clen;
      if (name.endsWith('/')) continue;
      if (flags & 1) throw zipErr('This file is encrypted (password-protected). Remove the password in Office first.');
      if (u32(lho) !== 0x04034b50) continue;
      const start = lho + 30 + u16(lho + 26) + u16(lho + 28);
      const raw = bytes.subarray(start, Math.min(bytes.length, start + csize));
      let data;
      if (method === 0) data = raw.slice();
      else if (method === 8) data = await inflateRawAsync(raw);
      else continue; // unsupported compression; skip entry
      files.set(name.replace(/\\/g, '/').replace(/^\//, ''), data);
    }
    if (!files.size) throw zipErr('Not a ZIP/Office file (no readable entries)');
    return files;
  }
  function zipErr(msg) { const e = new Error(msg); e.code = 'BAD_ZIP'; return e; }

  async function zip(entries, opts) {
    const compress = !opts || opts.compress !== false;
    const parts = [], central = []; let off = 0;
    const d = new Date();
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const le = (n, v) => { const a = []; for (let i = 0; i < n; i++) a.push((v >>> (8 * i)) & 255); return a; };
    for (const f of entries) {
      const name = utf8Bytes(f.name);
      const data = typeof f.data === 'string' ? utf8Bytes(f.data) : (f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data));
      const crc = crc32(data);
      let body = data, method = 0;
      if (compress && data.length > 64) {
        const z = await deflateRaw(data);
        if (z && z.length < data.length) { body = z; method = 8; }
      }
      const common = [].concat(le(2, 20), le(2, 0x0800), le(2, method), le(2, time), le(2, date), le(4, crc), le(4, body.length), le(4, data.length), le(2, name.length), le(2, 0));
      const local = new Uint8Array([].concat(le(4, 0x04034b50), common));
      parts.push(local, name, body);
      central.push(new Uint8Array([].concat(le(4, 0x02014b50), le(2, 20), common, le(2, 0), le(2, 0), le(2, 0), le(4, 0), le(4, off))), name);
      off += local.length + name.length + body.length;
    }
    const cd = concat(central);
    const end = new Uint8Array([].concat(le(4, 0x06054b50), le(2, 0), le(2, 0), le(2, entries.length), le(2, entries.length), le(4, cd.length), le(4, off), le(2, 0)));
    return concat(parts.concat([cd, end]));
  }

  // ---------- XML ----------
  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  function decodeEntities(s) {
    if (s.indexOf('&') < 0) return s;
    return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (m, e) => {
      if (e[0] === '#') {
        const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        try { return String.fromCodePoint(cp); } catch (x) { return ''; }
      }
      return ENT[e];
    });
  }
  const TEXT_ELEMS = new Set(['t', 'instrText', 'delText', 'delInstrText']);
  function isWs(c) { return c === 32 || c === 9 || c === 10 || c === 13; }

  function parseXml(input) {
    const s = typeof input === 'string' ? input : utf8(input);
    const doc = { name: '#document', attrs: {}, children: [] };
    const stack = [doc]; let i = s.charCodeAt(0) === 0xFEFF ? 1 : 0; const n = s.length;
    const keepWs = (node) => TEXT_ELEMS.has(local(node.name)) || node.attrs['xml:space'] === 'preserve';
    const pushText = (raw) => {
      const top = stack[stack.length - 1];
      if (top === doc) return;
      let ws = true; for (let k = 0; k < raw.length; k++) if (!isWs(raw.charCodeAt(k))) { ws = false; break; }
      if (ws && !keepWs(top)) return;
      top.children.push(decodeEntities(raw));
    };
    while (i < n) {
      const lt = s.indexOf('<', i);
      if (lt < 0) { pushText(s.slice(i)); break; }
      if (lt > i) pushText(s.slice(i, lt));
      const c1 = s.charCodeAt(lt + 1);
      if (c1 === 33 /* ! */) {
        if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); i = e < 0 ? n : e + 3; continue; }
        if (s.startsWith('<![CDATA[', lt)) {
          const e = s.indexOf(']]>', lt + 9); const top = stack[stack.length - 1];
          if (top !== doc) top.children.push(s.slice(lt + 9, e < 0 ? n : e));
          i = e < 0 ? n : e + 3; continue;
        }
        let depth = 0, j = lt + 2;
        for (; j < n; j++) { const ch = s[j]; if (ch === '[') depth++; else if (ch === ']') depth--; else if (ch === '>' && depth <= 0) break; }
        i = j + 1; continue;
      }
      if (c1 === 63 /* ? */) { const e = s.indexOf('?>', lt + 2); i = e < 0 ? n : e + 2; continue; }
      if (c1 === 47 /* / */) {
        const e = s.indexOf('>', lt); const name = s.slice(lt + 2, e < 0 ? n : e).trim();
        for (let k = stack.length - 1; k > 0; k--) if (stack[k].name === name) { stack.length = k; break; }
        i = e < 0 ? n : e + 1; continue;
      }
      let j = lt + 1;
      while (j < n) { const ch = s.charCodeAt(j); if (isWs(ch) || ch === 62 || ch === 47) break; j++; }
      const node = { name: s.slice(lt + 1, j), attrs: {}, children: [] };
      let selfClose = false;
      for (;;) {
        while (j < n && isWs(s.charCodeAt(j))) j++;
        if (j >= n) break;
        const ch = s.charCodeAt(j);
        if (ch === 47) { selfClose = true; const e = s.indexOf('>', j); j = e < 0 ? n : e + 1; break; }
        if (ch === 62) { j++; break; }
        let k = j; while (k < n) { const c = s.charCodeAt(k); if (c === 61 || isWs(c) || c === 62 || c === 47) break; k++; }
        const an = s.slice(j, k); j = k;
        while (j < n && isWs(s.charCodeAt(j))) j++;
        if (s.charCodeAt(j) !== 61) { if (an) node.attrs[an] = ''; if (j === k) j++; continue; }
        j++; while (j < n && isWs(s.charCodeAt(j))) j++;
        const q = s[j];
        if (q === '"' || q === "'") { const e = s.indexOf(q, j + 1); node.attrs[an] = decodeEntities(s.slice(j + 1, e < 0 ? n : e)); j = e < 0 ? n : e + 1; }
        else { let e = j; while (e < n && !isWs(s.charCodeAt(e)) && s.charCodeAt(e) !== 62) e++; node.attrs[an] = decodeEntities(s.slice(j, e)); j = e; }
      }
      stack[stack.length - 1].children.push(node);
      if (!selfClose) stack.push(node);
      i = j;
    }
    return doc;
  }

  function local(name) { const k = name.indexOf(':'); return k < 0 ? name : name.slice(k + 1); }
  function match(node, name) {
    if (typeof node === 'string') return false;
    if (!name) return true;
    if (name.startsWith('*:')) return local(node.name) === name.slice(2);
    return node.name === name;
  }
  function kid(node, name) { if (!node) return null; for (const c of node.children) if (match(c, name)) return c; return null; }
  function kids(node, name) { if (!node) return []; return node.children.filter((c) => typeof c !== 'string' && match(c, name)); }
  function find(node, name) {
    if (!node) return null;
    for (const c of node.children) {
      if (typeof c === 'string') continue;
      if (match(c, name)) return c;
      const r = find(c, name); if (r) return r;
    }
    return null;
  }
  function findAll(node, name, out) {
    out = out || []; if (!node) return out;
    for (const c of node.children) {
      if (typeof c === 'string') continue;
      if (match(c, name)) out.push(c);
      findAll(c, name, out);
    }
    return out;
  }
  function text(node) {
    if (!node) return '';
    if (typeof node === 'string') return node;
    let s = ''; for (const c of node.children) s += typeof c === 'string' ? c : text(c); return s;
  }
  function attr(node, name) {
    if (!node || !node.attrs) return null;
    if (name.startsWith('*:')) {
      const want = name.slice(2);
      for (const k in node.attrs) if (local(k) === want) return node.attrs[k];
      return null;
    }
    return Object.prototype.hasOwnProperty.call(node.attrs, name) ? node.attrs[name] : null;
  }
  function path(node, p) {
    let cur = node;
    for (const part of p.split('/')) { cur = kid(cur, part); if (!cur) return null; }
    return cur;
  }
  function esc(t) {
    return String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
      // XML 1.0 forbids most control characters
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
  }

  // ---------- OPC packaging helpers ----------
  function resolve(baseDir, target) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return target;
    let t = target.replace(/\\/g, '/');
    try { t = decodeURIComponent(t); } catch (e) { /* keep as-is */ }
    const parts = t.startsWith('/') ? [] : (baseDir ? baseDir.split('/').filter(Boolean) : []);
    for (const seg of t.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') parts.pop(); else parts.push(seg);
    }
    return parts.join('/');
  }
  function rels(files, partName) {
    const k = partName.lastIndexOf('/');
    const dir = k < 0 ? '' : partName.slice(0, k), base = k < 0 ? partName : partName.slice(k + 1);
    const relName = (dir ? dir + '/' : '') + '_rels/' + base + '.rels';
    const out = new Map();
    const raw = files.get(relName); if (!raw) return out;
    const x = parseXml(raw);
    for (const r of findAll(x, '*:Relationship')) {
      const id = attr(r, 'Id'), target = attr(r, 'Target') || '', external = attr(r, 'TargetMode') === 'External';
      out.set(id, { id, type: attr(r, 'Type') || '', target: external ? target : resolve(dir, target), external });
    }
    return out;
  }
  function contentTypes(files) {
    const out = { defaults: {}, overrides: {} };
    const raw = files.get('[Content_Types].xml'); if (!raw) return out;
    const x = parseXml(raw);
    for (const d of findAll(x, '*:Default')) out.defaults[(attr(d, 'Extension') || '').toLowerCase()] = attr(d, 'ContentType');
    for (const o of findAll(x, '*:Override')) out.overrides[attr(o, 'PartName')] = attr(o, 'ContentType');
    return out;
  }
  const EXT_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jpe: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp',
    svg: 'image/svg+xml', tif: 'image/tiff', tiff: 'image/tiff', emf: 'image/x-emf', wmf: 'image/x-wmf' };
  function mime(x) {
    if (typeof x === 'string') { const m = /\.([a-z0-9]+)$/i.exec(x); return (m && EXT_MIME[m[1].toLowerCase()]) || 'application/octet-stream'; }
    const b = x;
    if (!b || b.length < 4) return 'application/octet-stream';
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
    if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
    if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
    if (b.length > 11 && b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) return 'image/webp';
    if ((b[0] === 0x49 && b[1] === 0x49) || (b[0] === 0x4d && b[1] === 0x4d)) return 'image/tiff';
    if (b[0] === 1 && b[1] === 0 && b[2] === 0 && b[3] === 0) return 'image/x-emf';
    if (b[0] === 0xd7 && b[1] === 0xcd) return 'image/x-wmf';
    if (b[0] === 0x3c) return 'image/svg+xml';
    return 'application/octet-stream';
  }
  function hexToRgb(h) {
    if (!h || typeof h !== 'string') return null;
    h = h.replace(/^#/, '');
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
    return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
  }
  const units = {
    emuToPt: (e) => (+e || 0) / 12700, ptToEmu: (p) => Math.round((+p || 0) * 12700),
    twipToPt: (t) => (+t || 0) / 20, ptToTwip: (p) => Math.round((+p || 0) * 20), halfPtToPt: (h) => (+h || 0) / 2,
  };
  function download(bytes, filename, type) {
    const blob = new Blob([bytes], { type: type || 'application/octet-stream' }); const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = filename || 'download'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  const BTOffice = {
    unzip, zip, inflateRaw, inflateRawAsync, deflateRaw, crc32, utf8, utf8Bytes, concat,
    parseXml, kid, kids, find, findAll, text, attr, local, path, esc, decodeEntities,
    rels, resolve, contentTypes, mime, hexToRgb, units, download,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = BTOffice;
  if (root) root.BTOffice = BTOffice;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
