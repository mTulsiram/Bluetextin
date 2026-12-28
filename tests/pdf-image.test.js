'use strict';
// Tests for assets/js/pdf-image.js (BTPdfImage). Test data is built here with small encoders
// (LZW, PNG/TIFF predictors, CCITT G3/G4, baseline JPEG) so no binary fixtures are needed.
const test = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const B = require('../assets/js/pdf-core.js');
const I = require('../assets/js/pdf-image.js');

const N = B.N;
const bytes = (s) => new Uint8Array(Buffer.from(s, 'latin1'));
const str = (u) => Buffer.from(u).toString('latin1');
const hexStr = (arr) => new B.PdfString(Uint8Array.from(arr), true);
const stream = (entries, data) => new B.PdfStream(new Map(entries), data instanceof Uint8Array ? data : bytes(data));
const flate = (u) => new Uint8Array(zlib.deflateSync(u));
const near = (a, b, tol, msg) => { for (let i = 0; i < b.length; i++) assert.ok(Math.abs(a[i] - b[i]) <= tol, `${msg || ''} got [${Array.from(a)}] expected [${b}] (tolerance ${tol})`); };
const doc0 = { resolve: (v) => v }; // stand-in doc for direct objects
function lcg(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return (s >>> 1) / 0x80000000; }; }

// ---------- encoders used to build test data ----------
function lzwEncode(data, early, resetAt) {
  // MSB-first LZW with clear codes; code widths follow the decoder's view of the table
  early = early === 0 ? 0 : 1; resetAt = resetAt || 4000;
  const out = []; let acc = 0, nb = 0;
  const put = (code, len) => { acc = acc * Math.pow(2, len) + code; nb += len; while (nb >= 8) { const sh = Math.pow(2, nb - 8); out.push(Math.floor(acc / sh) & 255); acc %= sh; nb -= 8; } };
  let dict = new Map(), next = 258, decNext = 258, len = 9, firstSinceClear = true, w = -1;
  const emit = (code) => { put(code, len); if (!firstSinceClear) decNext++; firstSinceClear = false; while (decNext + early >= (1 << len) && len < 12) len++; };
  put(256, 9);
  for (const b of data) {
    if (w < 0) { w = b; continue; }
    const key = w * 256 + b, c = dict.get(key);
    if (c !== undefined) { w = c; continue; }
    emit(w);
    dict.set(key, next++);
    w = b;
    if (next >= resetAt) { put(256, len); dict = new Map(); next = 258; decNext = 258; len = 9; firstSinceClear = true; }
  }
  if (w >= 0) emit(w);
  put(257, len);
  if (nb) put(0, 8 - nb);
  return Uint8Array.from(out);
}
function pngPredict(raw, rowBytes, bpp, types) {
  const rows = raw.length / rowBytes, out = new Uint8Array(rows * (rowBytes + 1));
  for (let y = 0; y < rows; y++) {
    const t = types[y % types.length], r = y * rowBytes, o = y * (rowBytes + 1);
    out[o] = t;
    for (let i = 0; i < rowBytes; i++) {
      const a = i >= bpp ? raw[r + i - bpp] : 0, b = y ? raw[r - rowBytes + i] : 0, c = i >= bpp && y ? raw[r - rowBytes + i - bpp] : 0;
      let p = 0;
      if (t === 1) p = a; else if (t === 2) p = b; else if (t === 3) p = (a + b) >> 1;
      else if (t === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[o + 1 + i] = (raw[r + i] - p) & 255;
    }
  }
  return out;
}
function packSamples(vals, bpc, w, h, nc) {
  const rowBytes = Math.ceil(w * nc * bpc / 8), out = new Uint8Array(rowBytes * h);
  for (let y = 0; y < h; y++) {
    let bit = 0;
    for (let i = 0; i < w * nc; i++) {
      const v = vals[y * w * nc + i];
      if (bpc === 16) { out[y * rowBytes + 2 * i] = v >> 8; out[y * rowBytes + 2 * i + 1] = v & 255; }
      else if (bpc === 8) out[y * rowBytes + i] = v;
      else { out[y * rowBytes + (bit >> 3)] |= v << (8 - bpc - (bit & 7)); bit += bpc; }
    }
  }
  return out;
}
function tiffPredict(vals, bpc, w, h, nc) { // differences per component, then packed
  const max = Math.pow(2, bpc), d = vals.slice();
  for (let y = 0; y < h; y++) for (let x = w - 1; x > 0; x--) for (let c = 0; c < nc; c++) { const i = (y * w + x) * nc + c; d[i] = ((vals[i] - vals[i - nc]) % max + max) % max; }
  return packSamples(d, bpc, w, h, nc);
}
// CCITT T.4/T.6 encoder (bits: 1 = black)
const CC = (() => {
  const W = '00110101 000111 0111 1000 1011 1100 1110 1111 10011 10100 00111 01000 001000 000011 110100 110101 101010 101011 0100111 0001100 0001000 0010111 0000011 0000100 0101000 0101011 0010011 0100100 0011000 00000010 00000011 00011010 00011011 00010010 00010011 00010100 00010101 00010110 00010111 00101000 00101001 00101010 00101011 00101100 00101101 00000100 00000101 00001010 00001011 01010010 01010011 01010100 01010101 00100100 00100101 01011000 01011001 01011010 01011011 01001010 01001011 00110010 00110011 00110100'.split(' ');
  const K = '0000110111 010 11 10 011 0011 0010 00011 000101 000100 0000100 0000101 0000111 00000100 00000111 000011000 0000010111 0000011000 0000001000 00001100111 00001101000 00001101100 00000110111 00000101000 00000010111 00000011000 000011001010 000011001011 000011001100 000011001101 000001101000 000001101001 000001101010 000001101011 000011010010 000011010011 000011010100 000011010101 000011010110 000011010111 000001101100 000001101101 000011011010 000011011011 000001010100 000001010101 000001010110 000001010111 000001100100 000001100101 000001010010 000001010011 000000100100 000000110111 000000111000 000000100111 000000101000 000001011000 000001011001 000000101011 000000101100 000001011010 000001100110 000001100111'.split(' ');
  const WM = '11011 10010 010111 0110111 00110110 00110111 01100100 01100101 01101000 01100111 011001100 011001101 011010010 011010011 011010100 011010101 011010110 011010111 011011000 011011001 011011010 011011011 010011000 010011001 010011010 011000 010011011'.split(' ');
  const KM = '0000001111 000011001000 000011001001 000001011011 000000110011 000000110100 000000110101 0000001101100 0000001101101 0000001001010 0000001001011 0000001001100 0000001001101 0000001110010 0000001110011 0000001110100 0000001110101 0000001110110 0000001110111 0000001010010 0000001010011 0000001010100 0000001010101 0000001011010 0000001011011 0000001100100 0000001100101'.split(' ');
  const EX = '00000001000 00000001100 00000001101 000000010010 000000010011 000000010100 000000010101 000000010110 000000010111 000000011100 000000011101 000000011110 000000011111'.split(' ');
  return { W, K, WM, KM, EX, V: { '-3': '0000010', '-2': '000010', '-1': '010', 0: '1', 1: '011', 2: '000011', 3: '0000011' }, EOL: '000000000001' };
})();
function ccittEncode(bits, w, h, o) {
  o = o || {}; const K = o.K === undefined ? -1 : o.K; const out = []; let cur = 0, n = 0;
  const put = (code) => { for (const ch of code) { cur = (cur << 1) | (ch === '1' ? 1 : 0); if (++n === 8) { out.push(cur); cur = 0; n = 0; } } };
  const align = () => { while (n) put('0'); };
  const run = (len, black) => {
    while (len >= 2560) { put(CC.EX[12]); len -= 2560; }
    if (len >= 64) { const m = len - (len % 64); put(m <= 1728 ? (black ? CC.KM : CC.WM)[m / 64 - 1] : CC.EX[(m - 1792) / 64]); len -= m; }
    put((black ? CC.K : CC.W)[len]);
  };
  const changes = (line) => { const c = []; let prev = 0; for (let i = 0; i < w; i++) if (line[i] !== prev) { c.push(i); prev = line[i]; } return c; };
  const next = (list, after) => { for (const p of list) if (p > after) return p; return w; };
  let ref = new Uint8Array(w);
  for (let y = 0; y < h; y++) {
    const row = bits.subarray(y * w, (y + 1) * w), twoD = K < 0 || (K > 0 && y % K !== 0);
    if (K >= 0 && o.eol) put(CC.EOL);
    if (K > 0) put(twoD ? '0' : '1');
    if (twoD) {
      const cc = changes(row), rc = changes(ref);
      let a0 = -1, color = 0;
      while (a0 < w) {
        const a1 = next(cc, a0);
        let b1 = w; for (const p of rc) if (p > a0 && ref[p] !== color) { b1 = p; break; }
        const b2 = next(rc, b1);
        if (b2 < a1) { put('0001'); a0 = b2; }
        else if (Math.abs(a1 - b1) <= 3) { put(CC.V[a1 - b1]); a0 = a1; color ^= 1; }
        else { const a2 = next(cc, a1); put('001'); run(a1 - Math.max(a0, 0), color); run(a2 - a1, color ^ 1); a0 = a2; }
      }
    } else {
      let x = 0, color = 0;
      while (x < w) { let e = x; while (e < w && row[e] === color) e++; run(e - x, color); x = e; color ^= 1; }
    }
    if (o.align) align();
    ref = row;
  }
  if (o.eofb) { if (K < 0) { put(CC.EOL); put(CC.EOL); } else for (let i = 0; i < 6; i++) { put(CC.EOL); if (K > 0) put('1'); } }
  align();
  return Uint8Array.from(out);
}
function bilevel(w, h, seed) {
  const r = lcg(seed), b = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = (x - w / 2) ** 2 + (y - h / 2) ** 2 < (Math.min(w, h) / 3) ** 2 ? 1 : 0;
    if (y % 17 < 2) v ^= 1;
    if (x > w - 10 && y < h / 2) v = 1;
    if (r() < 0.03) v ^= 1;
    b[y * w + x] = v;
  }
  return b;
}
function unpackBits(data, w, h, blackIs1) {
  const rb = (w + 7) >> 3, out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const bit = (data[y * rb + (x >> 3)] >> (7 - (x & 7))) & 1; out[y * w + x] = blackIs1 ? bit : 1 - bit; }
  return out;
}
// Baseline JPEG encoder with fixed-length Huffman codes (valid per ITU T.81, just not compact)
function jpegEncode(pix, w, h, nc, o) {
  o = o || {};
  const q = o.q || 1, samp = o.sampling || Array.from({ length: nc }, () => [1, 1]);
  const hmax = Math.max(...samp.map((s) => s[0])), vmax = Math.max(...samp.map((s) => s[1]));
  const src = new Float64Array(w * h * nc);
  for (let i = 0; i < w * h; i++) {
    if (o.ycc) {
      let r = pix[i * nc], g = pix[i * nc + 1], b = pix[i * nc + 2];
      if (nc === 4) { r = 255 - r; g = 255 - g; b = 255 - b; }
      src[i * nc] = 0.299 * r + 0.587 * g + 0.114 * b;
      src[i * nc + 1] = -0.168736 * r - 0.331264 * g + 0.5 * b + 128;
      src[i * nc + 2] = 0.5 * r - 0.418688 * g - 0.081312 * b + 128;
      if (nc === 4) src[i * 4 + 3] = pix[i * 4 + 3];
    } else for (let c = 0; c < nc; c++) src[i * nc + c] = pix[i * nc + c];
  }
  const mcusX = Math.ceil(w / (8 * hmax)), mcusY = Math.ceil(h / (8 * vmax));
  const planes = samp.map(([sh, sv], c) => {
    const pw = mcusX * sh * 8, ph = mcusY * sv * 8, fx = hmax / sh, fy = vmax / sv, cw = Math.ceil(w * sh / hmax), ch = Math.ceil(h * sv / vmax);
    const p = new Float64Array(pw * ph);
    for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
      const cx = Math.min(x, cw - 1), cy = Math.min(y, ch - 1); let s = 0, n = 0;
      for (let dy = 0; dy < fy; dy++) for (let dx = 0; dx < fx; dx++) { s += src[(Math.min(h - 1, cy * fy + dy) * w + Math.min(w - 1, cx * fx + dx)) * nc + c]; n++; }
      p[y * pw + x] = s / n;
    }
    return { p, pw, sh, sv };
  });
  const ZZ = []; for (let s = 0; s < 15; s++) { if (s & 1) { for (let r = Math.max(0, s - 7); r <= Math.min(s, 7); r++) ZZ.push(r * 8 + s - r); } else { for (let r = Math.min(s, 7); r >= Math.max(0, s - 7); r--) ZZ.push(r * 8 + s - r); } }
  const COS = []; for (let x = 0; x < 8; x++) for (let u = 0; u < 8; u++) COS[x * 8 + u] = Math.cos((2 * x + 1) * u * Math.PI / 16);
  const acVals = [0x00, 0xF0]; for (let r = 0; r < 16; r++) for (let s = 1; s <= 10; s++) acVals.push((r << 4) | s);
  const acCode = {}; acVals.forEach((v, i) => { acCode[v] = i; });
  const data = []; let acc = 0, nb = 0;
  const put = (val, n) => { for (let i = n - 1; i >= 0; i--) { acc = (acc << 1) | ((val >> i) & 1); if (++nb === 8) { data.push(acc); if (acc === 0xFF) data.push(0); acc = 0; nb = 0; } } };
  const cat = (v) => { let a = Math.abs(v), s = 0; while (a) { s++; a >>= 1; } return s; };
  const putVal = (v, s) => { if (s) put(v >= 0 ? v : v + (1 << s) - 1, s); };
  const preds = new Array(nc).fill(0);
  const block = (c, bx, by) => {
    const P = planes[c], F = new Float64Array(64);
    for (let v = 0; v < 8; v++) for (let u = 0; u < 8; u++) {
      let s = 0;
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) s += (P.p[(by * 8 + y) * P.pw + bx * 8 + x] - 128) * COS[x * 8 + u] * COS[y * 8 + v];
      F[v * 8 + u] = 0.25 * (u ? 1 : Math.SQRT1_2) * (v ? 1 : Math.SQRT1_2) * s;
    }
    const Q = ZZ.map((k) => Math.round(F[k] / q));
    const diff = Q[0] - preds[c]; preds[c] = Q[0]; const s0 = cat(diff); put(s0, 4); putVal(diff, s0);
    let run = 0;
    for (let k = 1; k < 64; k++) {
      if (!Q[k]) { run++; continue; }
      while (run > 15) { put(acCode[0xF0], 8); run -= 16; }
      const s = cat(Q[k]); put(acCode[(run << 4) | s], 8); putVal(Q[k], s); run = 0;
    }
    if (run) put(acCode[0], 8);
  };
  const ri = o.ri || 0, total = nc === 1 ? Math.ceil(w / 8) * Math.ceil(h / 8) : mcusX * mcusY;
  for (let m = 0, rst = 0; m < total; m++) {
    if (ri && m && m % ri === 0) { while (nb) put(1, 1); data.push(0xFF, 0xD0 + (rst++ & 7)); preds.fill(0); }
    if (nc === 1) { const bpl = Math.ceil(w / 8); block(0, m % bpl, Math.floor(m / bpl)); }
    else { const mx = m % mcusX, my = Math.floor(m / mcusX); for (let c = 0; c < nc; c++) for (let v = 0; v < planes[c].sv; v++) for (let hh = 0; hh < planes[c].sh; hh++) block(c, mx * planes[c].sh + hh, my * planes[c].sv + v); }
  }
  while (nb) put(1, 1);
  const seg = (m, body) => [0xFF, m, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
  const out = [0xFF, 0xD8];
  if (o.adobe !== undefined && o.adobe >= 0) out.push(...seg(0xEE, [0x41, 0x64, 0x6F, 0x62, 0x65, 0, 100, 0, 0, 0, 0, o.adobe]));
  out.push(...seg(0xDB, [0, ...new Array(64).fill(q)]));
  out.push(...seg(0xC0, [8, h >> 8, h & 255, w >> 8, w & 255, nc, ...samp.flatMap(([sh, sv], i) => [i + 1, (sh << 4) | sv, 0])]));
  const counts = (len, n) => { const c = new Array(16).fill(0); c[len - 1] = n; return c; };
  out.push(...seg(0xC4, [0x00, ...counts(4, 12), 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 0x10, ...counts(8, acVals.length), ...acVals]));
  if (ri) out.push(...seg(0xDD, [ri >> 8, ri & 255]));
  out.push(...seg(0xDA, [nc, ...Array.from({ length: nc }, (_, i) => [i + 1, 0]).flat(), 0, 63, 0]));
  return Uint8Array.from(out.concat(data, [0xFF, 0xD9]));
}
const psnr = (a, b) => { let se = 0; for (let i = 0; i < a.length; i++) { const e = a[i] - b[i]; se += e * e; } return se ? 10 * Math.log10(255 * 255 / (se / a.length)) : 99; };
function smoothImage(w, h, nc) {
  const p = new Uint8Array(w * h * nc);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < nc; c++) p[(y * w + x) * nc + c] = Math.round(127.5 + 120 * Math.sin((x * (c + 1) * 0.6 + y * (3 - c) * 0.5) / 30));
  return p;
}
const imgDict = (w, h, entries) => new Map([['Type', N('XObject')], ['Subtype', N('Image')], ['Width', w], ['Height', h], ...entries]);
const decode = (img, opts) => I.decodeImage(doc0, img, opts || {});

// =====================================================================================
test('ASCIIHex, ASCII85 and RunLength known vectors', () => {
  assert.strictEqual(str(I.asciiHex(bytes('48 65 6c\n6C 6F>ignored'))), 'Hello');
  assert.deepStrictEqual(Array.from(I.asciiHex(bytes('A1B'))), [0xA1, 0xB0]); // odd digit count: last nibble padded
  assert.strictEqual(str(I.ascii85(bytes('<~87cURD]i,"Ebo80~>'))), 'Hello World!');
  assert.strictEqual(str(I.ascii85(bytes('87cU\nRD]i,"Ebo80~>'))), 'Hello World!');
  assert.deepStrictEqual(Array.from(I.ascii85(bytes('z!!~>'))), [0, 0, 0, 0, 0]);
  assert.deepStrictEqual(Array.from(I.ascii85(bytes('s8W-!~>'))), [255, 255, 255, 255]);
  assert.strictEqual(str(I.ascii85(bytes('9jqo^~>'))), 'Man ');
  assert.strictEqual(str(I.ascii85(bytes('9jqo~>'))), 'Man');
  assert.strictEqual(str(I.runLength(Uint8Array.from([2, 65, 66, 67, 253, 90, 128, 1, 2]))), 'ABCZZZZ');
  assert.strictEqual(str(I.runLength(Uint8Array.from([0, 88, 255, 89, 129, 90]))), 'XYY' + 'Z'.repeat(128));
  assert.strictEqual(I.runLength(Uint8Array.from([5, 1])).length, 1); // truncated literal run
});

test('LZW: specification example and round trips', () => {
  // PDF 32000-1 7.4.4.2: "-----A---B" -> 80 0B 60 50 22 0C 0C 85 01
  assert.strictEqual(str(I.lzw(Uint8Array.from([0x80, 0x0B, 0x60, 0x50, 0x22, 0x0C, 0x0C, 0x85, 0x01]))), '-----A---B');
  const rnd = lcg(3), data = new Uint8Array(30000);
  for (let i = 0; i < data.length; i++) data[i] = i % 500 < 250 ? (i * 7) & 255 : Math.floor(rnd() * 6) + 65;
  for (const early of [1, 0]) {
    for (const reset of [4000, 600]) {
      const enc = lzwEncode(data, early, reset);
      assert.deepStrictEqual(Buffer.from(I.lzw(enc, early)), Buffer.from(data), `EarlyChange ${early}, reset ${reset}`);
    }
  }
  // garbage never throws and never loops forever
  const junk = new Uint8Array(5000); const r = lcg(9); for (let i = 0; i < junk.length; i++) junk[i] = r() * 256;
  assert.ok(I.lzw(junk) instanceof Uint8Array);
});

test('decodeStreamEx: filter chains, DecodeParms arrays, abbreviations and image codecs', async () => {
  const text = 'q 1 0 0 1 0 0 cm BT /F1 12 Tf (Hello) Tj ET Q '.repeat(30);
  const a85 = (u) => { let s = ''; for (let i = 0; i < u.length; i += 4) { const n = Math.min(4, u.length - i); let v = 0; for (let k = 0; k < 4; k++) v = v * 256 + (k < n ? u[i + k] : 0); const ch = []; for (let k = 0; k < 5; k++) { ch.unshift(String.fromCharCode(33 + (v % 85))); v = Math.floor(v / 85); } s += ch.slice(0, n + 1).join(''); } return s + '~>'; };
  // [/ASCII85Decode /FlateDecode] with [null <</Predictor 12 ...>>]
  const raw = bytes(text.slice(0, 400));
  const rows = pngPredict(raw, 20, 1, [0, 1, 2, 3, 4]);
  const s1 = stream([['Filter', [N('ASCII85Decode'), N('FlateDecode')]], ['DecodeParms', [null, new Map([['Predictor', 12], ['Columns', 20]])]]], a85(flate(rows)));
  let r = await I.decodeStreamEx(doc0, s1);
  assert.strictEqual(str(r.data), text.slice(0, 400)); assert.strictEqual(r.codec, null);
  // abbreviations (inline image style) and LZW with EarlyChange 0
  const s2 = stream([['F', [N('AHx'), N('LZW')]], ['DP', [null, new Map([['EarlyChange', 0]])]]], Buffer.from(lzwEncode(bytes(text), 0)).toString('hex') + '>');
  r = await I.decodeStreamEx(doc0, s2);
  assert.strictEqual(str(r.data), text);
  // RunLength
  r = await I.decodeStreamEx(doc0, stream([['Filter', N('RL')]], Uint8Array.from([1, 79, 75, 128])));
  assert.strictEqual(str(r.data), 'OK');
  // stops at the image codec with its parms; earlier filters applied
  const jpegish = Uint8Array.from([0xFF, 0xD8, 0xFF, 0xD9]);
  r = await I.decodeStreamEx(doc0, stream([['Filter', [N('A85'), N('DCT')]], ['DecodeParms', [null, new Map([['ColorTransform', 0]])]]], a85(jpegish)));
  assert.strictEqual(r.codec, 'DCTDecode'); assert.deepStrictEqual(Array.from(r.data), Array.from(jpegish)); assert.strictEqual(r.parms.get('ColorTransform'), 0);
  for (const f of ['JPXDecode', 'JBIG2Decode', 'CCITTFaxDecode']) assert.strictEqual((await I.decodeStreamEx(doc0, stream([['Filter', N(f)]], 'xx'))).codec, f);
  r = await I.decodeStreamEx(doc0, stream([['Filter', N('CCF')], ['DecodeParms', new Map([['K', -1]])]], 'xx'));
  assert.strictEqual(r.codec, 'CCITTFaxDecode'); assert.strictEqual(r.parms.get('K'), -1);
  // string data, no filter
  r = await I.decodeStreamEx(doc0, new B.PdfStream(new Map(), 'abc'));
  assert.strictEqual(str(r.data), 'abc');
  // corrupt Flate: partial data and a warning, no throw
  const good = flate(bytes(text));
  const bad = good.slice(0, good.length >> 1);
  r = await I.decodeStreamEx(doc0, stream([['Filter', N('FlateDecode')]], bad));
  assert.ok(r.warnings.length === 0 || r.data.length > 0);
  r = await I.decodeStreamEx(doc0, stream([['Filter', N('FlateDecode')]], 'not flate at all'));
  assert.ok(r.warnings.length > 0);
  // unknown filter throws with a code; references resolve through doc
  await assert.rejects(I.decodeStreamEx(doc0, stream([['Filter', N('Bogus')]], 'x')), (e) => e.code === 'UNSUPPORTED_FILTER');
  const d = B.createDocument();
  const lenRef = d.add(3), fRef = d.add(N('ASCIIHexDecode'));
  const sref = d.add(new B.PdfStream(new Map([['Filter', fRef], ['Length', lenRef]]), bytes('414243>')));
  assert.strictEqual(str((await I.decodeStreamEx(d, sref)).data), 'ABC');
});

test('predictors: PNG (every row filter, 1-16 bits) and TIFF predictor 2', () => {
  const rnd = lcg(11);
  for (const [colors, bpc, cols] of [[3, 8, 17], [1, 8, 33], [4, 8, 5], [1, 1, 37], [1, 4, 9], [3, 16, 7], [2, 2, 13]]) {
    const rowBytes = Math.ceil(colors * bpc * cols / 8), rows = 9, raw = new Uint8Array(rowBytes * rows);
    for (let i = 0; i < raw.length; i++) raw[i] = (i % 31 < 20 ? i * 3 : rnd() * 256) & 255;
    const bpp = Math.max(1, Math.ceil(colors * bpc / 8));
    const enc = pngPredict(raw, rowBytes, bpp, [0, 1, 2, 3, 4, 4, 3, 2, 1]);
    for (const pred of [10, 11, 12, 13, 14, 15]) assert.deepStrictEqual(Buffer.from(I.predictor(enc, { Predictor: pred, Colors: colors, BitsPerComponent: bpc, Columns: cols })), Buffer.from(raw), `PNG ${colors}x${bpc} pred ${pred}`);
  }
  for (const [nc, bpc] of [[3, 8], [1, 8], [3, 16], [1, 1], [2, 2], [1, 4], [3, 4]]) {
    const w = 11, h = 5, max = Math.pow(2, bpc), vals = [];
    for (let i = 0; i < w * h * nc; i++) vals.push(Math.floor(rnd() * max));
    const enc = tiffPredict(vals, bpc, w, h, nc);
    assert.deepStrictEqual(Buffer.from(I.predictor(enc, { Predictor: 2, Colors: nc, BitsPerComponent: bpc, Columns: w })), Buffer.from(packSamples(vals, bpc, w, h, nc)), `TIFF ${nc}x${bpc}`);
  }
  // no predictor: unchanged; truncated PNG rows don't throw
  const x = Uint8Array.from([1, 2, 3]);
  assert.strictEqual(I.predictor(x, { Predictor: 1 }), x);
  assert.ok(I.predictor(Uint8Array.from([2, 1, 2, 3, 2, 9]), { Predictor: 12, Columns: 4 }).length >= 4);
});

test('colour spaces: device, calibrated, ICCBased, named resources and fallbacks', async () => {
  const gray = await I.colorSpace(doc0, N('DeviceGray'));
  assert.strictEqual(gray.numComps, 1); assert.deepStrictEqual(gray.toRgb([0.5]), [128, 128, 128]); assert.deepStrictEqual(gray.initialColor(), [0]);
  const rgb = await I.colorSpace(doc0, N('RGB'));
  assert.strictEqual(rgb.name, 'DeviceRGB'); assert.deepStrictEqual(rgb.toRgb([1, 0, 0.5]), [255, 0, 128]); assert.deepStrictEqual(rgb.toRgb([2, -1, NaN]), [255, 0, 0]);
  const out = [9, 9, 9, 9, 9]; rgb.toRgb([0, 1, 0], out, 2); assert.deepStrictEqual(out, [9, 9, 0, 255, 0]);
  const cmyk = await I.colorSpace(doc0, N('DeviceCMYK'));
  assert.deepStrictEqual(cmyk.initialColor(), [0, 0, 0, 1]); assert.deepStrictEqual(cmyk.defaultDecode(8), [0, 1, 0, 1, 0, 1, 0, 1]);
  assert.deepStrictEqual(cmyk.toRgb([0, 0, 0, 0]), [255, 255, 255]); assert.deepStrictEqual(cmyk.toRgb([1, 1, 1, 1]), [0, 0, 0]);
  near(cmyk.toRgb([1, 0, 0, 0]), [0, 163, 218], 3, 'cyan'); near(cmyk.toRgb([0, 1, 0, 0]), [216, 18, 126], 3, 'magenta');
  near(cmyk.toRgb([0, 0, 1, 0]), [255, 241, 1], 3, 'yellow'); near(cmyk.toRgb([0, 0, 0, 1]), [26, 25, 25], 3, 'black');
  near(cmyk.toRgb([0, 0, 0, 0.6]), [119, 119, 118], 3, '60% black');
  const k = cmyk.toRgb([0.6, 0.4, 0.4, 0.8]); assert.ok(k[0] < 45 && k[1] < 50 && k[2] < 50, 'dark CMYK stays dark, not muddy grey');
  assert.deepStrictEqual(I.cmykToRgb(0, 0, 0, 0), [255, 255, 255]);
  // CalRGB / CalGray: Gamma and Matrix to XYZ, Bradford-adapted to D65 sRGB (an sRGB-like matrix with gamma 2.2 is ~identity)
  const srgbM = [0.4124, 0.2126, 0.0193, 0.3576, 0.7152, 0.1192, 0.1805, 0.0722, 0.9505];
  const calRgb = await I.colorSpace(doc0, [N('CalRGB'), new Map([['WhitePoint', [0.9505, 1, 1.089]], ['Gamma', [2.2, 2.2, 2.2]], ['Matrix', srgbM]])]);
  assert.strictEqual(calRgb.name, 'CalRGB'); assert.strictEqual(calRgb.numComps, 3);
  near(calRgb.toRgb([1, 0, 0]), [255, 0, 0], 2, 'CalRGB red'); near(calRgb.toRgb([0.5, 0.5, 0.5]), [128, 128, 128], 2, 'CalRGB grey'); near(calRgb.toRgb([1, 1, 1]), [255, 255, 255], 1, 'CalRGB white');
  const calLin = await I.colorSpace(doc0, [N('CalRGB'), new Map([['WhitePoint', [0.9505, 1, 1.089]], ['Matrix', srgbM]])]);
  near(calLin.toRgb([0.5, 0.5, 0.5]), [188, 188, 188], 2, 'CalRGB gamma 1: linear light 0.5 is sRGB 188');
  const calGray = await I.colorSpace(doc0, [N('CalGray'), new Map()]);
  assert.strictEqual(calGray.numComps, 1); near(calGray.toRgb([0.5]), [188, 188, 188], 2, 'CalGray gamma 1');
  near((await I.colorSpace(doc0, [N('CalGray'), new Map([['WhitePoint', [0.9505, 1, 1.089]], ['Gamma', 2.2]])])).toRgb([0.5]), [128, 128, 128], 2, 'CalGray gamma 2.2');
  assert.strictEqual((await I.colorSpace(doc0, N('CalRGB'))).name, 'DeviceRGB', 'bare /CalRGB name without a dictionary');
  // ICCBased: N, Alternate, Range
  const icc3 = await I.colorSpace(doc0, [N('ICCBased'), stream([['N', 3]], 'profile')]);
  assert.strictEqual(icc3.name, 'ICCBased'); assert.strictEqual(icc3.numComps, 3); assert.deepStrictEqual(icc3.toRgb([0, 0.5, 1]), [0, 128, 255]);
  const icc4 = await I.colorSpace(doc0, [N('ICCBased'), stream([['N', 4], ['Alternate', N('DeviceCMYK')]], 'p')]);
  assert.strictEqual(icc4.numComps, 4); assert.strictEqual(icc4.kind, 'cmyk');
  const iccAlt = await I.colorSpace(doc0, [N('ICCBased'), stream([['N', 1], ['Alternate', [N('CalGray'), new Map()]]], 'p')]);
  assert.strictEqual(iccAlt.numComps, 1);
  const iccRange = await I.colorSpace(doc0, [N('ICCBased'), stream([['N', 1], ['Range', [0, 2]]], 'p')]);
  assert.deepStrictEqual(iccRange.toRgb([1]), [128, 128, 128]); assert.deepStrictEqual(iccRange.defaultDecode(8), [0, 2]);
  const iccLab = await I.colorSpace(doc0, [N('ICCBased'), stream([['N', 3], ['Range', [0, 100, -128, 127, -128, 127]]], 'p')]);
  assert.strictEqual(iccLab.kind, 'lab'); assert.deepStrictEqual(iccLab.toRgb([100, 0, 0]), [255, 255, 255]);
  const hdr = new Uint8Array(128); hdr.set(bytes('CMYK'), 16);
  assert.strictEqual((await I.colorSpace(doc0, [N('ICCBased'), stream([], hdr)])).numComps, 4, 'N missing: read the profile header');
  // names through resources (also via refs) and nesting
  const d = B.createDocument();
  const sepRef = d.add([N('Separation'), N('Spot'), N('DeviceRGB'), new Map([['FunctionType', 2], ['Domain', [0, 1]], ['C0', [1, 1, 1]], ['C1', [1, 0, 0]], ['N', 1]])]);
  const res = new Map([['ColorSpace', new Map([['CS0', N('DeviceRGB')], ['CS1', sepRef], ['Loop', N('Loop')], ['A', N('B')], ['B', N('A')]])]]);
  assert.strictEqual((await I.colorSpace(d, N('CS0'), res)).name, 'DeviceRGB');
  const sep = await I.colorSpace(d, N('CS1'), d.add(res));
  assert.deepStrictEqual(sep.toRgb([1]), [255, 0, 0]); assert.deepStrictEqual(sep.toRgb([0]), [255, 255, 255]); assert.deepStrictEqual(sep.toRgb([0.5]), [255, 128, 128]);
  assert.strictEqual(await I.colorSpace(d, sepRef), await I.colorSpace(d, sepRef), 'cached by reference');
  // fallbacks never throw
  for (const bad of [N('Nope'), N('Loop'), N('A'), [N('Weird')], [], null, 42, [N('ICCBased'), 7], [N('Indexed'), N('DeviceRGB'), 1, 5]]) {
    const cs = await I.colorSpace(d, bad, res);
    assert.ok(cs && typeof cs.toRgb === 'function' && cs.fallback, 'fallback for ' + JSON.stringify(bad));
    assert.strictEqual(cs.toRgb([0, 0, 0]).length, 3);
  }
  const fb = await I.colorSpace(doc0, [N('ICCBased'), stream([['N', 4], ['Alternate', N('Bogus')], ['Filter', N('Bogus')]], 'p')]);
  assert.strictEqual(fb.numComps, 4);
  const auto = await I.colorSpace(doc0, N('Unknown'));
  assert.deepStrictEqual(auto.toRgb([0, 0, 0, 1]), cmyk.toRgb([0, 0, 0, 1]), 'unknown space converts by component count');
});

// minimal ICC v2 profiles: matrix/TRC RGB (sRGB primaries adapted to D50, curv gamma) and TRC gray
function iccProfile(space, gamma) {
  const tags = [];
  const xyz = (x, y, z) => { const b = Buffer.alloc(20); b.write('XYZ ', 0, 'latin1'); [x, y, z].forEach((v, i) => b.writeInt32BE(Math.round(v * 65536), 8 + 4 * i)); return b; };
  const curv = (g) => {
    if (g === 'srgb') { // parametric curve type 3: the sRGB transfer function
      const b = Buffer.alloc(32); b.write('para', 0, 'latin1'); b.writeUInt16BE(3, 8);
      [2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045].forEach((v, i) => b.writeInt32BE(Math.round(v * 65536), 12 + 4 * i));
      return b;
    }
    const b = Buffer.alloc(14); b.write('curv', 0, 'latin1'); b.writeUInt32BE(1, 8); b.writeUInt16BE(Math.round(g * 256), 12); return b;
  };
  if (space === 'GRAY') tags.push(['kTRC', curv(gamma)]);
  else tags.push(['rXYZ', xyz(0.4361, 0.2225, 0.0139)], ['gXYZ', xyz(0.3851, 0.7169, 0.0971)], ['bXYZ', xyz(0.1431, 0.0606, 0.7141)], ['rTRC', curv(gamma)], ['gTRC', curv(gamma)], ['bTRC', curv(gamma)]);
  let off = 132 + tags.length * 12;
  const table = Buffer.alloc(4 + tags.length * 12), bodies = [];
  table.writeUInt32BE(tags.length, 0);
  tags.forEach(([sig, data], i) => { table.write(sig, 4 + i * 12, 'latin1'); table.writeUInt32BE(off, 8 + i * 12); table.writeUInt32BE(data.length, 12 + i * 12); bodies.push(data); off += data.length + ((4 - data.length % 4) % 4); bodies.push(Buffer.alloc((4 - data.length % 4) % 4)); });
  const hdr = Buffer.alloc(128);
  hdr.write('mntr', 12, 'latin1'); hdr.write(space === 'GRAY' ? 'GRAY' : 'RGB ', 16, 'latin1'); hdr.write('XYZ ', 20, 'latin1'); hdr.write('acsp', 36, 'latin1');
  const all = Buffer.concat([hdr, table, ...bodies]); all.writeUInt32BE(all.length, 0);
  return new Uint8Array(all);
}
test('colour spaces: ICC matrix/TRC profiles are converted to sRGB (gamma 1.8 RGB and gray); sRGB-like profiles stay device', async () => {
  const rgb18 = await I.colorSpace(doc0, [N('ICCBased'), stream([['N', 3]], iccProfile('RGB ', 1.8))]);
  assert.strictEqual(rgb18.kind, 'icc'); assert.strictEqual(rgb18.numComps, 3);
  near(rgb18.toRgb([0.5, 0.5, 0.5]), [146, 146, 146], 2, 'gamma 1.8 grey 0.5 is lighter than DeviceRGB');
  near(rgb18.toRgb([1, 1, 1]), [255, 255, 255], 1, 'white'); near(rgb18.toRgb([0, 0, 0]), [0, 0, 0], 1, 'black');
  near(rgb18.toRgb([1, 0, 0]), [255, 0, 0], 3, 'red primary');
  const srgbLike = await I.colorSpace(doc0, [N('ICCBased'), stream([['N', 3]], iccProfile('RGB ', 'srgb'))]);
  assert.strictEqual(srgbLike.kind, 'rgb', 'an sRGB profile keeps the DeviceRGB fast paths');
  const rgb22 = await I.colorSpace(doc0, [N('ICCBased'), stream([['N', 3]], iccProfile('RGB ', 2.2))]);
  near(rgb22.toRgb([0.2, 0.2, 0.2]), [47, 47, 47], 2, 'pure gamma 2.2 differs from the sRGB curve in the shadows');
  const g18 = await I.colorSpace(doc0, [N('ICCBased'), stream([['N', 1]], iccProfile('GRAY', 1.8))]);
  assert.strictEqual(g18.kind, 'icc'); near(g18.toRgb([0.5]), [146, 146, 146], 2, 'gamma 1.8 gray');
  // images through the per-channel table fast path agree with toRgb
  const px = new Uint8Array([0, 64, 128, 255, 200, 100]);
  const img = await I.decodeImage(doc0, { dict: new Map([['W', 2], ['H', 1], ['BPC', 8], ['CS', [N('ICCBased'), stream([['N', 3]], iccProfile('RGB ', 1.8))]]]), data: px }, { inline: true });
  assert.strictEqual(img.kind, 'rgba');
  near(Array.from(img.rgba.subarray(0, 3)), rgb18.toRgb([0, 64 / 255, 128 / 255]), 1, 'image pixel 0');
  near(Array.from(img.rgba.subarray(4, 7)), rgb18.toRgb([1, 200 / 255, 100 / 255]), 1, 'image pixel 1');
  // a broken profile falls back to the device space
  const bad = await I.colorSpace(doc0, [N('ICCBased'), stream([['N', 3]], new Uint8Array(200))]);
  assert.strictEqual(bad.kind, 'rgb');
  // system profiles (when present): Generic RGB (gamma 1.8) is converted, sRGB is not
  const sys = '/System/Library/ColorSync/Profiles/';
  if (fs.existsSync(sys + 'Generic RGB Profile.icc')) {
    const gen = await I.colorSpace(doc0, [N('ICCBased'), stream([['N', 3]], new Uint8Array(fs.readFileSync(sys + 'Generic RGB Profile.icc')))]);
    assert.strictEqual(gen.kind, 'icc'); near(gen.toRgb([0.375, 0.375, 0.375]), [115, 115, 115], 3, 'Generic RGB grey');
    const srgb = await I.colorSpace(doc0, [N('ICCBased'), stream([['N', 3]], new Uint8Array(fs.readFileSync(sys + 'sRGB Profile.icc')))]);
    assert.strictEqual(srgb.kind, 'rgb');
  }
});

test('colour spaces: Lab with white points and Range', async () => {
  const lab = (wp, range) => I.colorSpace(doc0, [N('Lab'), new Map([['WhitePoint', wp], ...(range ? [['Range', range]] : [])])]);
  const d65 = await lab([0.9505, 1, 1.089], [-128, 127, -128, 127]);
  assert.strictEqual(d65.numComps, 3); assert.deepStrictEqual(d65.range, [0, 100, -128, 127, -128, 127]); assert.deepStrictEqual(d65.defaultDecode(8), [0, 100, -128, 127, -128, 127]);
  // sRGB primaries expressed in CIE L*a*b* (D65)
  near(d65.toRgb([53.24, 80.09, 67.2]), [255, 0, 0], 2, 'red');
  near(d65.toRgb([87.73, -86.18, 83.18]), [0, 255, 0], 2, 'green');
  near(d65.toRgb([32.3, 79.19, -107.86]), [0, 0, 255], 2, 'blue');
  near(d65.toRgb([50, 0, 0]), [119, 119, 119], 1, 'mid grey');
  const d50 = await lab([0.9642, 1, 0.8249]);
  assert.deepStrictEqual(d50.toRgb([100, 0, 0]), [255, 255, 255]); assert.deepStrictEqual(d50.toRgb([0, 0, 0]), [0, 0, 0]);
  near(d50.toRgb([54.29, 80.81, 69.89]), [255, 0, 0], 3, 'red (D50, Bradford adapted)');
  near(d50.toRgb([50, 0, -40]), [80, 121, 186], 4, 'matches the macOS CoreGraphics rendering');
  // a*/b* clamp to Range (default -100..100); initial colour inside the range
  assert.deepStrictEqual(d50.toRgb([50, 500, 0]), d50.toRgb([50, 100, 0]));
  const r2 = await lab([0.9642, 1, 0.8249], [10, 50, -5, 5]);
  assert.deepStrictEqual(r2.initialColor(), [0, 10, 0]);
});

test('colour spaces: Indexed with string and stream lookups', async () => {
  const pal = hexStr([255, 0, 0, 0, 255, 0, 0, 0, 255]);
  const ix = await I.colorSpace(doc0, [N('Indexed'), N('DeviceRGB'), 2, pal]);
  assert.strictEqual(ix.name, 'Indexed'); assert.strictEqual(ix.numComps, 1); assert.strictEqual(ix.base.name, 'DeviceRGB');
  assert.deepStrictEqual(ix.toRgb([1]), [0, 255, 0]); assert.deepStrictEqual(ix.toRgb([7]), [0, 0, 255], 'index clamps to hival');
  assert.deepStrictEqual(ix.defaultDecode(4), [0, 15]); assert.deepStrictEqual(ix.defaultDecode(8), [0, 255]);
  const ixs = await I.colorSpace(doc0, [N('I'), N('G'), 3, stream([['Filter', N('FlateDecode')]], flate(Uint8Array.from([0, 85, 170, 255])))]);
  assert.deepStrictEqual(ixs.toRgb([2]), [170, 170, 170]);
  const ixc = await I.colorSpace(doc0, [N('Indexed'), N('DeviceCMYK'), 1, hexStr([0, 0, 0, 0, 0, 0, 0, 255])]);
  assert.deepStrictEqual(ixc.toRgb([0]), [255, 255, 255]); assert.deepStrictEqual(ixc.toRgb([1]), I.cmykToRgb(0, 0, 0, 1));
  const short = await I.colorSpace(doc0, [N('Indexed'), N('DeviceRGB'), 3, hexStr([10, 20, 30])]);
  assert.deepStrictEqual(short.toRgb([3]), [0, 0, 0], 'short lookup table pads with zeros');
  const labBase = await I.colorSpace(doc0, [N('Indexed'), [N('Lab'), new Map([['WhitePoint', [0.9642, 1, 0.8249]]])], 0, hexStr([255, 128, 128])]);
  near(labBase.toRgb([0]), [255, 255, 255], 2, 'lookup bytes map onto the base Range');
});

test('colour spaces: Separation and DeviceN with Type 2 and Type 4 tint transforms', async () => {
  const t2 = new Map([['FunctionType', 2], ['Domain', [0, 1]], ['C0', [0, 0, 0, 0]], ['C1', [0, 0.6, 1, 0]], ['N', 1]]);
  const sep = await I.colorSpace(doc0, [N('Separation'), N('Orange'), N('DeviceCMYK'), t2]);
  assert.strictEqual(sep.numComps, 1); assert.deepStrictEqual(sep.initialColor(), [1]); assert.strictEqual(sep.colorant, 'Orange');
  assert.deepStrictEqual(sep.toRgb([0]), [255, 255, 255]); near(sep.toRgb([1]), I.cmykToRgb(0, 0.6, 1, 0), 1);
  near(sep.toRgb([0.37]), I.cmykToRgb(0, 0.6 * 0.37, 0.37, 0), 2);
  const ps = stream([['FunctionType', 4], ['Domain', [0, 1]], ['Range', [0, 1, 0, 1, 0, 1]]], '{ dup 0.5 mul exch 1 exch sub dup mul 0.2 }');
  const sep4 = await I.colorSpace(doc0, [N('Separation'), N('Spot'), N('DeviceRGB'), ps]);
  near(sep4.toRgb([0.5]), [64, 64, 51], 1); near(sep4.toRgb([1]), [128, 0, 51], 1);
  const all = await I.colorSpace(doc0, [N('Separation'), N('All'), N('DeviceGray'), new Map([['FunctionType', 2], ['Domain', [0, 1]], ['C0', [1]], ['C1', [0]], ['N', 1]])]);
  assert.deepStrictEqual(all.toRgb([1]), [0, 0, 0]); assert.ok(!all.invisible);
  const none = await I.colorSpace(doc0, [N('Separation'), N('None'), N('DeviceGray'), new Map([['FunctionType', 2], ['Domain', [0, 1]], ['N', 1]])]);
  assert.strictEqual(none.invisible, true);
  const broken = await I.colorSpace(doc0, [N('Separation'), N('X'), N('DeviceCMYK'), 'not a function']);
  assert.deepStrictEqual(broken.toRgb([1]), [0, 0, 0]); assert.deepStrictEqual(broken.toRgb([0]), [255, 255, 255]);
  // DeviceN: 2 colorants -> CMYK through a PostScript function, and through an array of Type 2 functions
  const ps2 = stream([['FunctionType', 4], ['Domain', [0, 1, 0, 1]], ['Range', [0, 1, 0, 1, 0, 1, 0, 1]]], '{ 2 copy add 2 div 0 4 1 roll }');
  const dn = await I.colorSpace(doc0, [N('DeviceN'), [N('A'), N('B')], N('DeviceCMYK'), ps2]);
  assert.strictEqual(dn.numComps, 2); assert.deepStrictEqual(dn.initialColor(), [1, 1]); assert.deepStrictEqual(dn.colorants, ['A', 'B']);
  near(dn.toRgb([0.2, 0.6]), I.cmykToRgb(0, 0.2, 0.6, 0.4), 1);
  assert.deepStrictEqual(dn.toRgb([0.2, 0.6]), dn.toRgb([0.2, 0.6]), 'cached result is identical');
  const dn3 = await I.colorSpace(doc0, [N('DeviceN'), [N('Cyan'), N('Magenta'), N('Yellow')], N('DeviceCMYK'), stream([['FunctionType', 4], ['Domain', [0, 1, 0, 1, 0, 1]], ['Range', [0, 1, 0, 1, 0, 1, 0, 1]]], '{0}'), new Map()]);
  near(dn3.toRgb([1, 0, 0]), I.cmykToRgb(1, 0, 0, 0), 1);
  const dnNone = await I.colorSpace(doc0, [N('DeviceN'), [N('None'), N('None')], N('DeviceGray'), ps2]);
  assert.strictEqual(dnNone.invisible, true);
  // Pattern with and without an underlying space
  const pat = await I.colorSpace(doc0, N('Pattern'));
  assert.ok(pat.isPattern); assert.strictEqual(pat.base, null); assert.deepStrictEqual(pat.initialColor(), []);
  const upat = await I.colorSpace(doc0, [N('Pattern'), N('DeviceRGB')]);
  assert.ok(upat.isPattern); assert.strictEqual(upat.base.name, 'DeviceRGB'); assert.strictEqual(upat.numComps, 3); assert.deepStrictEqual(upat.toRgb([0, 0, 1]), [0, 0, 255]);
});

test('functions: Type 0 sampled (1-D linear, 2-D multilinear, odd sample sizes)', async () => {
  const f1 = await I.fn(doc0, stream([['FunctionType', 0], ['Domain', [0, 1]], ['Range', [0, 1, 0, 1, 0, 1]], ['Size', [3]], ['BitsPerSample', 8]], Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255])));
  assert.strictEqual(f1.nIn, 1); assert.strictEqual(f1.nOut, 3);
  near(f1([0]), [1, 0, 0], 1e-9); near(f1([0.5]), [0, 1, 0], 1e-9); near(f1([0.75]), [0, 0.5, 0.5], 1e-6); near(f1([7]), [0, 0, 1], 1e-9, 'input clamps to Domain');
  // 2 inputs: bilinear on a 2x2 grid, Encode/Decode
  const f2 = await I.fn(doc0, stream([['FunctionType', 0], ['Domain', [0, 1, 0, 1]], ['Range', [0, 10]], ['Size', [2, 2]], ['BitsPerSample', 8], ['Decode', [0, 10]]], Uint8Array.from([0, 255, 255, 0])));
  near(f2([0, 0]), [0], 1e-9); near(f2([1, 0]), [10], 1e-9); near(f2([0.5, 0.5]), [5], 1e-6); near(f2([0.25, 0]), [2.5], 1e-6);
  const f2e = await I.fn(doc0, stream([['FunctionType', 0], ['Domain', [0, 1, 0, 1]], ['Range', [0, 1]], ['Size', [2, 2]], ['BitsPerSample', 8], ['Encode', [1, 0, 0, 1]]], Uint8Array.from([0, 255, 255, 0])));
  near(f2e([0, 0]), [1], 1e-9, 'reversed Encode');
  // 12-, 16-, 1-, 32-bit samples
  const s12 = Uint8Array.from([0x00, 0x0F, 0xFF]); // samples 0x000, 0xFFF
  near((await I.fn(doc0, stream([['FunctionType', 0], ['Domain', [0, 1]], ['Range', [0, 1]], ['Size', [2]], ['BitsPerSample', 12]], s12)))([1]), [1], 1e-6);
  near((await I.fn(doc0, stream([['FunctionType', 0], ['Domain', [0, 1]], ['Range', [0, 1]], ['Size', [2]], ['BitsPerSample', 16]], Uint8Array.from([0, 0, 0x80, 0]))))([1]), [0x8000 / 65535], 1e-6);
  near((await I.fn(doc0, stream([['FunctionType', 0], ['Domain', [0, 1]], ['Range', [0, 1]], ['Size', [4]], ['BitsPerSample', 1]], Uint8Array.from([0b01100000]))))([1 / 3]), [1], 1e-6);
  near((await I.fn(doc0, stream([['FunctionType', 0], ['Domain', [0, 1]], ['Range', [0, 1]], ['Size', [2]], ['BitsPerSample', 32]], Uint8Array.from([0, 0, 0, 0, 255, 255, 255, 255]))))([0.5]), [0.5], 1e-6);
  // Size 1 in one dimension, 3 inputs
  const f3 = await I.fn(doc0, stream([['FunctionType', 0], ['Domain', [0, 1, 0, 1, 0, 1]], ['Range', [0, 1]], ['Size', [2, 1, 2]], ['BitsPerSample', 8]], Uint8Array.from([0, 255, 255, 255])));
  near(f3([0, 0.5, 0]), [0], 1e-9); near(f3([0.5, 0.9, 0]), [0.5], 1e-6); near(f3([0, 0, 1]), [1], 1e-9);
  await assert.rejects(I.fn(doc0, new Map([['FunctionType', 0], ['Domain', [0, 1]], ['Range', [0, 1]], ['Size', [2]]])), /stream/);
  await assert.rejects(I.fn(doc0, stream([['FunctionType', 0], ['Domain', [0, 1]], ['Range', [0, 1]], ['Size', [2]], ['BitsPerSample', 7]], 'xx')));
});

test('functions: Type 2, Type 3 stitching, arrays and clamping', async () => {
  const e = await I.fn(doc0, new Map([['FunctionType', 2], ['Domain', [0, 1]], ['C0', [0, 1]], ['C1', [1, 0]], ['N', 2]]));
  near(e([0.5]), [0.25, 0.75], 1e-12); near(e([-1]), [0, 1], 1e-12);
  const def = await I.fn(doc0, new Map([['FunctionType', 2], ['Domain', [0, 1]], ['N', 1]]));
  near(def([0.3]), [0.3], 1e-12);
  const clamped = await I.fn(doc0, new Map([['FunctionType', 2], ['Domain', [0, 10]], ['C0', [0]], ['C1', [1]], ['N', 1], ['Range', [0, 0.5]]]));
  near(clamped([3]), [0.5], 1e-12);
  const st = await I.fn(doc0, new Map([['FunctionType', 3], ['Domain', [0, 1]], ['Bounds', [0.25, 0.5]], ['Encode', [0, 1, 1, 0, 0, 1]],
    ['Functions', [new Map([['FunctionType', 2], ['Domain', [0, 1]], ['C0', [0]], ['C1', [1]], ['N', 1]]), new Map([['FunctionType', 2], ['Domain', [0, 1]], ['C0', [10]], ['C1', [20]], ['N', 1]]), new Map([['FunctionType', 2], ['Domain', [0, 1]], ['C0', [100]], ['C1', [200]], ['N', 1]])]]]));
  near(st([0.125]), [0.5], 1e-12); near(st([0.25]), [20], 1e-12, 'a bound belongs to the next function'); near(st([0.375]), [15], 1e-12, 'reversed Encode');
  near(st([0.75]), [150], 1e-12); near(st([1]), [200], 1e-12);
  const arr = await I.fn(doc0, [new Map([['FunctionType', 2], ['Domain', [0, 1]], ['C0', [0]], ['C1', [1]], ['N', 1]]), new Map([['FunctionType', 2], ['Domain', [0, 1]], ['C0', [1]], ['C1', [0]], ['N', 1]])]);
  assert.strictEqual(arr.nOut, 2); near(arr([0.25]), [0.25, 0.75], 1e-12);
  await assert.rejects(I.fn(doc0, new Map([['FunctionType', 9]])));
  await assert.rejects(I.fn(doc0, 'nope'));
  // a function referencing itself is cut off instead of recursing forever
  const d = B.createDocument(); const ref = d.add(null);
  d.objects.set(ref.num, new Map([['FunctionType', 3], ['Domain', [0, 1]], ['Functions', [ref]], ['Encode', [0, 1]]]));
  await assert.rejects(I.fn(d, ref));
  // ... also when the cycle is reached after an await (second sub-function), which must not deadlock
  const ref2 = d.add(null), lin = new Map([['FunctionType', 2], ['Domain', [0, 1]], ['N', 1]]);
  d.objects.set(ref2.num, new Map([['FunctionType', 3], ['Domain', [0, 1]], ['Functions', [lin, ref2]], ['Bounds', [0.5]], ['Encode', [0, 1, 0, 1]]]));
  await assert.rejects(I.fn(d, ref2), /itself/);
  // colour spaces: Indexed -> DeviceN whose alternate is the Indexed again; two spaces naming each other
  const csRef = d.add(null);
  d.objects.set(csRef.num, [N('Indexed'), [N('DeviceN'), [N('A')], csRef, lin], 1, hexStr([0, 255])]);
  assert.deepStrictEqual((await I.colorSpace(d, csRef)).toRgb([1]), [0, 0, 0]);
  const a = d.add(null), b = d.add(null);
  d.objects.set(a.num, [N('Separation'), N('X'), b, lin]); d.objects.set(b.num, [N('Separation'), N('Y'), a, lin]);
  const both = await Promise.all([I.colorSpace(d, a), I.colorSpace(d, b)]);
  assert.ok(both.every((cs) => cs.numComps === 1));
});

test('functions: Type 4 PostScript calculator', async () => {
  const ps = async (code, nIn, nOut) => I.fn(doc0, stream([['FunctionType', 4], ['Domain', new Array(nIn).fill([-1000, 1000]).flat()], ['Range', new Array(nOut).fill([-1000, 1000]).flat()]], code));
  const run = async (code, input, nOut) => (await ps(code, input.length, nOut || 1))(input);
  near(await run('{ add }', [2, 3]), [5], 0); near(await run('{ sub }', [2, 3]), [-1], 0); near(await run('{ mul }', [2, 3]), [6], 0);
  near(await run('{ div }', [7, 2]), [3.5], 0); near(await run('{ idiv }', [7, 2]), [3], 0); near(await run('{ idiv }', [-7, 2]), [-3], 0);
  near(await run('{ mod }', [-7, 3]), [-1], 0); near(await run('{ neg abs }', [4]), [4], 0); near(await run('{ sqrt }', [16]), [4], 0);
  near(await run('{ exp }', [2, 10]), [1000], 0, 'clamped to Range'); near(await run('{ exp }', [2, 3]), [8], 1e-9);
  near(await run('{ ln }', [Math.E]), [1], 1e-12); near(await run('{ log }', [100]), [2], 1e-12);
  near(await run('{ sin }', [30]), [0.5], 1e-12); near(await run('{ cos }', [60]), [0.5], 1e-12);
  near(await run('{ atan }', [1, 1]), [45], 1e-9); near(await run('{ atan }', [-1, 0]), [270], 1e-9);
  near(await run('{ cvi }', [-2.7]), [-2], 0); near(await run('{ cvr }', [2.5]), [2.5], 0);
  near(await run('{ floor }', [-2.5]), [-3], 0); near(await run('{ ceiling }', [-2.5]), [-2], 0); near(await run('{ round }', [-2.5]), [-2], 0);
  near(await run('{ round }', [2.5]), [3], 0); near(await run('{ truncate }', [-2.7]), [-2], 0);
  near(await run('{ 3 bitshift }', [5]), [40], 0); near(await run('{ -2 bitshift }', [20]), [5], 0);
  near(await run('{ and }', [12, 10]), [8], 0); near(await run('{ or }', [12, 10]), [14], 0); near(await run('{ xor }', [12, 10]), [6], 0); near(await run('{ not }', [5]), [-6], 0);
  near(await run('{ gt { 1 } { 0 } ifelse }', [3, 2]), [1], 0); near(await run('{ lt { 1 } { 0 } ifelse }', [3, 2]), [0], 0);
  near(await run('{ eq }', [2, 2]), [1], 0, 'booleans become 1/0'); near(await run('{ ne }', [2, 2]), [0], 0); near(await run('{ ge }', [2, 2]), [1], 0); near(await run('{ le }', [3, 2]), [0], 0);
  near(await run('{ dup 2 gt exch 10 lt and { 7 } { 8 } ifelse }', [5]), [7], 0); near(await run('{ dup 2 gt exch 10 lt and { 7 } { 8 } ifelse }', [50]), [8], 0); near(await run('{ true false or { 7 } if }', [0], 1), [7], 0);
  near(await run('{ dup 0 lt { neg } if }', [-4]), [4], 0); near(await run('{ dup 0 lt { neg } if }', [4]), [4], 0);
  near(await run('{ exch }', [1, 2], 2), [2, 1], 0); near(await run('{ dup }', [5], 2), [5, 5], 0); near(await run('{ pop }', [1, 2]), [1], 0);
  near(await run('{ 2 copy }', [1, 2], 4), [1, 2, 1, 2], 0); near(await run('{ 2 index }', [1, 2, 3], 4), [1, 2, 3, 1], 0);
  near(await run('{ 3 1 roll }', [1, 2, 3], 3), [3, 1, 2], 0); near(await run('{ 3 -1 roll }', [1, 2, 3], 3), [2, 3, 1], 0);
  near(await run('{ 4 6 roll }', [1, 2, 3, 4], 4), [3, 4, 1, 2], 0);
  near(await run('{ 1 { 2 { 3 } { 4 } ifelse } if }', [0], 2), [0, 3], 0, 'nested procedures');
  near(await run('{ 16#1F 1.5e1 -.5 }', [0], 3), [31, 15, -0.5], 0, 'radix and exponent numbers');
  near(await run('{ %comment\n 1 add }', [1]), [2], 0);
  // errors: fall back to the Range minimum, never throw at evaluation time
  near(await run('{ pop pop pop }', [1]), [-1000], 0, 'stack underflow');
  near(await run('{ 1 0 idiv }', [0]), [0], 0); near(await run('{ 0 div }', [1]), [1000], 0, 'division by zero clamps');
  await assert.rejects(ps('{ frobnicate }', 1, 1)); await assert.rejects(ps('{ 1 { 2 } }', 1, 1)); await assert.rejects(ps('1 2 add', 1, 1));
  const many = await ps('{ ' + '1 '.repeat(150) + '}', 1, 1);
  near(many([0]), [-1000], 0, 'stack overflow');
});

test('CCITT: Group 4, Group 3 1-D and Group 3 2-D round trips with options', () => {
  for (const [w, h] of [[64, 40], [1728, 30], [3000, 12], [13, 7], [1, 3]]) {
    const bits = bilevel(w, h, w * 7 + h);
    const cases = [
      [{ K: -1, eofb: true }, { K: -1 }], [{ K: -1 }, { K: -1 }], [{ K: -1, align: true, eofb: true }, { K: -1, EncodedByteAlign: true }],
      [{ K: 0, eol: true, eofb: true }, { K: 0 }], [{ K: 0 }, { K: 0 }], [{ K: 0, eol: true, align: true, eofb: true }, { K: 0, EncodedByteAlign: true }],
      [{ K: 0, eol: true }, { K: 0, EndOfLine: true }], [{ K: 4, eol: true, eofb: true }, { K: 4 }], [{ K: 2, eol: true, align: true, eofb: true }, { K: 2, EncodedByteAlign: true }],
      [{ K: -1 }, { K: -1, BlackIs1: true }], [{ K: 0, eol: true }, { K: 0, EndOfBlock: false }],
    ];
    for (const [enc, dec] of cases) {
      const data = ccittEncode(bits, w, h, enc);
      const out = I.ccitt(data, Object.assign({ Columns: w, Rows: h }, dec));
      assert.strictEqual(out.length, ((w + 7) >> 3) * h);
      assert.deepStrictEqual(Buffer.from(unpackBits(out, w, h, dec.BlackIs1)), Buffer.from(bits), `${w}x${h} ${JSON.stringify(enc)} ${JSON.stringify(dec)}`);
    }
  }
  // without Rows the decoder stops at EOFB / RTC
  const bits = bilevel(100, 30, 5);
  assert.strictEqual(I.ccitt(ccittEncode(bits, 100, 30, { K: -1, eofb: true }), { K: -1, Columns: 100 }).length, 13 * 30);
  assert.strictEqual(I.ccitt(ccittEncode(bits, 100, 30, { K: 0, eol: true, eofb: true }), { K: 0, Columns: 100 }).length, 13 * 30);
  // default Columns is 1728; missing rows are white
  const one = I.ccitt(ccittEncode(new Uint8Array(1728), 1728, 1, { K: -1 }), { K: -1, Rows: 3 });
  assert.strictEqual(one.length, 216 * 3); assert.ok(one.every((b) => b === 255));
  // damaged data: no exceptions, no endless loops, the right amount of output
  const good = ccittEncode(bilevel(200, 50, 1), 200, 50, { K: 0, eol: true });
  const bad = good.slice(); for (let i = 40; i < 80; i++) bad[i] = 0xA5;
  const out = I.ccitt(bad, { K: 0, Columns: 200, Rows: 50 });
  assert.strictEqual(out.length, 25 * 50);
  const rnd = lcg(5), junk = new Uint8Array(3000); for (let i = 0; i < junk.length; i++) junk[i] = rnd() * 256;
  for (const K of [-1, 0, 3]) assert.ok(I.ccitt(junk, { K, Columns: 500 }) instanceof Uint8Array);
  assert.strictEqual(I.ccitt(new Uint8Array(0), { K: -1, Columns: 8, Rows: 2 }).length, 2);
});

test('CCITT: test encoder output matches macOS ImageIO (independent check of the code tables)', { skip: !(process.platform === 'darwin' && fs.existsSync('/usr/sbin/cupsfilter')) }, async (t) => {
  // TIFF (Compression 3/4) -> cupsfilter (ImageIO decodes it, CoreGraphics writes a Flate PDF) -> compare
  const tiff = (data, w, h, compression, t4) => {
    const entries = [[256, 4, w], [257, 4, h], [258, 3, 1], [259, 3, compression], [262, 3, 0], [266, 3, 1], [273, 4, 0], [277, 3, 1], [278, 4, h], [279, 4, data.length], compression === 3 ? [292, 4, t4] : [293, 4, 0]];
    const off = 8 + 2 + entries.length * 12 + 4, buf = Buffer.alloc(off + data.length);
    buf.write('II', 0, 'latin1'); buf.writeUInt16LE(42, 2); buf.writeUInt32LE(8, 4); buf.writeUInt16LE(entries.length, 8);
    entries.forEach(([tag, type, val], i) => { const p = 10 + i * 12; buf.writeUInt16LE(tag, p); buf.writeUInt16LE(type, p + 2); buf.writeUInt32LE(1, p + 4); if (type === 3) buf.writeUInt16LE(val, p + 8); else buf.writeUInt32LE(tag === 273 ? off : val, p + 8); });
    Buffer.from(data).copy(buf, off); return buf;
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'btccitt-'));
  for (const [w, h, comp, t4, enc] of [[3000, 24, 4, 0, { K: -1 }], [2000, 24, 3, 0, { K: 0, eol: true }], [1800, 24, 3, 1, { K: 4, eol: true }]]) {
    const bits = bilevel(w, h, w + h), file = path.join(dir, `t${comp}${t4}.tiff`);
    fs.writeFileSync(file, tiff(ccittEncode(bits, w, h, enc), w, h, comp, t4));
    let pdf;
    try { pdf = execFileSync('cupsfilter', ['-i', 'image/tiff', file], { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 }); } catch (e) { t.skip('cupsfilter could not convert'); return; }
    const doc = await B.load(pdf), im = doc.listImages()[0];
    const dec = await I.decodeImage(doc, doc.getObject(im.id), { resources: doc.getPageDict(0).get('Resources') });
    if (dec.kind !== 'rgba' || dec.width !== w || dec.height !== h) { t.skip('ImageIO output has a different layout on this macOS'); return; }
    let bad = 0;
    for (let i = 0; i < w * h; i++) if ((dec.rgba[i * 4] < 128 ? 1 : 0) !== bits[i]) bad++;
    assert.strictEqual(bad, 0, `ImageIO decoded our ${comp === 4 ? 'G4' : 'G3'} data differently`);
  }
});

test('JPEG decoder: baseline grey/RGB/CMYK/YCCK, subsampling, restart intervals', () => {
  for (const [nc, o, min] of [[1, {}, 45], [1, { ri: 3 }, 45], [3, { ycc: true }, 45], [3, { ycc: true, sampling: [[2, 2], [1, 1], [1, 1]] }, 40],
    [3, { ycc: true, sampling: [[2, 1], [1, 1], [1, 1]], ri: 2 }, 40], [3, { ycc: true, sampling: [[1, 2], [1, 1], [1, 1]] }, 40], [3, { adobe: 0 }, 45],
    [3, { ycc: true, adobe: 1 }, 45], [4, { adobe: 0 }, 45], [4, {}, 45], [4, { ycc: true, adobe: 2 }, 42]]) {
    for (const [w, h] of [[37, 29], [8, 8], [3, 5], [64, 17]]) {
      const pix = smoothImage(w, h, nc), j = I.decodeJpeg(jpegEncode(pix, w, h, nc, o));
      assert.strictEqual(j.width, w); assert.strictEqual(j.height, h); assert.strictEqual(j.numComps, nc);
      assert.ok(psnr(pix, j.data) > min, `${nc} comps ${JSON.stringify(o)} ${w}x${h}: PSNR ${psnr(pix, j.data).toFixed(1)}`);
    }
  }
  // 3 components without markers are YCbCr; ColorTransform 0 turns the conversion off
  const pix = smoothImage(16, 16, 3), raw = jpegEncode(pix, 16, 16, 3, {});
  assert.ok(psnr(pix, I.decodeJpeg(raw, { colorTransform: 0 }).data) > 45);
  assert.ok(psnr(pix, I.decodeJpeg(raw).data) < 20);
  assert.strictEqual(I.decodeJpeg(jpegEncode(pix, 16, 16, 3, { adobe: 0 })).adobe, 0);
  // truncated data decodes what is there; garbage throws a clear error
  const full = jpegEncode(smoothImage(64, 64, 3), 64, 64, 3, { ycc: true }), cut = I.decodeJpeg(full.subarray(0, full.length >> 1));
  assert.strictEqual(cut.width, 64);
  assert.throws(() => I.decodeJpeg(bytes('no jpeg here')), /JPEG/);
  assert.throws(() => I.decodeJpeg(Uint8Array.from([0xFF, 0xD8, 0xFF, 0xC9, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0, 0xFF, 0xD9])), /Unsupported JPEG/);
});

test('decodeImage: 1/2/4/8/16-bit Gray, RGB, CMYK and Indexed with Decode arrays', async () => {
  const W = 9, H = 3;
  const vals = (nc, bpc) => { const m = Math.pow(2, bpc) - 1, v = []; for (let i = 0; i < W * H * nc; i++) v.push((i * 37 + 11) % (m + 1)); return v; };
  for (const bpc of [1, 2, 4, 8, 16]) {
    const v = vals(1, bpc), m = Math.pow(2, bpc) - 1;
    const img = await decode(stream([...imgDict(W, H, [['ColorSpace', N('DeviceGray')], ['BitsPerComponent', bpc]])], packSamples(v, bpc, W, H, 1)));
    assert.strictEqual(img.kind, 'rgba'); assert.strictEqual(img.rgba.length, W * H * 4);
    for (let i = 0; i < W * H; i++) { const g = bpc === 16 ? v[i] >> 8 : Math.round(v[i] * 255 / m); near([img.rgba[i * 4], img.rgba[i * 4 + 3]], [g, 255], 0, `gray ${bpc}`); }
    const inv = await decode(stream([...imgDict(W, H, [['ColorSpace', N('DeviceGray')], ['BitsPerComponent', bpc], ['Decode', [1, 0]]])], packSamples(v, bpc, W, H, 1)));
    for (let i = 0; i < W * H; i++) near([inv.rgba[i * 4]], [255 - (bpc === 16 ? v[i] >> 8 : Math.round(v[i] * 255 / m))], 1, `gray ${bpc} inverted`);
  }
  for (const bpc of [1, 2, 4, 8, 16]) {
    const v = vals(3, bpc), m = Math.pow(2, bpc) - 1;
    const img = await decode(stream([...imgDict(W, H, [['ColorSpace', N('DeviceRGB')], ['BitsPerComponent', bpc], ['Decode', [0, 1, 1, 0, 0, 1]]])], packSamples(v, bpc, W, H, 3)));
    for (let i = 0; i < W * H; i++) {
      const c = [0, 1, 2].map((k) => (bpc === 16 ? (v[i * 3 + k] >> 8) / 255 : v[i * 3 + k] / m));
      near(img.rgba.subarray(i * 4, i * 4 + 3), [Math.round(c[0] * 255), Math.round((1 - c[1]) * 255), Math.round(c[2] * 255)], 1, `rgb ${bpc}`);
    }
  }
  for (const bpc of [8, 16, 4]) {
    const v = vals(4, bpc), m = Math.pow(2, bpc) - 1;
    const img = await decode(stream([...imgDict(W, H, [['ColorSpace', N('DeviceCMYK')], ['BitsPerComponent', bpc]])], packSamples(v, bpc, W, H, 4)));
    for (let i = 0; i < W * H; i++) { const c = [0, 1, 2, 3].map((k) => (bpc === 16 ? (v[i * 4 + k] >> 8) / 255 : v[i * 4 + k] / m)); near(img.rgba.subarray(i * 4, i * 4 + 3), I.cmykToRgb(...c), 1, `cmyk ${bpc}`); }
  }
  const pal = []; for (let i = 0; i < 16; i++) pal.push(i * 16, 255 - i * 16, (i * 73) & 255);
  for (const bpc of [1, 2, 4, 8]) {
    const v = vals(1, bpc);
    const img = await decode(stream([...imgDict(W, H, [['ColorSpace', [N('Indexed'), N('DeviceRGB'), 15, hexStr(pal)]], ['BitsPerComponent', bpc]])], packSamples(v, bpc, W, H, 1)));
    for (let i = 0; i < W * H; i++) { const k = Math.min(15, v[i]); near(img.rgba.subarray(i * 4, i * 4 + 3), pal.slice(k * 3, k * 3 + 3), 0, `indexed ${bpc}`); }
  }
  const rev = await decode(stream([...imgDict(W, H, [['ColorSpace', [N('Indexed'), N('DeviceRGB'), 15, hexStr(pal)]], ['BitsPerComponent', 4], ['Decode', [15, 0]]])], packSamples(vals(1, 4), 4, W, H, 1)));
  const v4 = vals(1, 4);
  for (let i = 0; i < W * H; i++) near(rev.rgba.subarray(i * 4, i * 4 + 3), pal.slice((15 - v4[i]) * 3, (15 - v4[i]) * 3 + 3), 0, 'indexed with Decode [15 0]');
  // ICCBased with a non-default Range: samples go through the Range remap on every image path
  for (const bpc of [4, 8]) {
    const icc = [N('ICCBased'), stream([['N', 3], ['Range', [0, 2, 0, 2, 0, 2]]], 'p')], m = Math.pow(2, bpc) - 1;
    const im = await decode(stream([...imgDict(2, 1, [['ColorSpace', icc], ['BitsPerComponent', bpc]])], packSamples([m, m, m, 0, Math.round(m / 2), m], bpc, 2, 1, 3)));
    near(im.rgba, [255, 255, 255, 255, 0, Math.round(Math.round(m / 2) / m * 255), 255, 255], 1, 'ICC Range image ' + bpc);
  }
  // Separation and Lab images
  const sep = await decode(stream([...imgDict(2, 1, [['ColorSpace', [N('Separation'), N('S'), N('DeviceRGB'), new Map([['FunctionType', 2], ['Domain', [0, 1]], ['C0', [1, 1, 1]], ['C1', [0, 0, 1]], ['N', 1]])]], ['BitsPerComponent', 8]])], Uint8Array.from([0, 255])));
  near(sep.rgba, [255, 255, 255, 255, 0, 0, 255, 255], 0, 'separation image');
  const lab = await decode(stream([...imgDict(2, 1, [['ColorSpace', [N('Lab'), new Map([['WhitePoint', [0.9505, 1, 1.089]], ['Range', [-128, 127, -128, 127]]])]], ['BitsPerComponent', 8]])], Uint8Array.from([255, 128, 128, 0, 128, 128])));
  near(lab.rgba, [255, 255, 255, 255, 0, 0, 0, 255], 1, 'lab image (default Decode maps samples onto L 0..100, a/b Range)');
  // no ColorSpace: inferred from the data size; short data is padded
  const inferred = await decode(stream([...imgDict(2, 2, [['BitsPerComponent', 8]])], Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 9, 9, 9])));
  near(inferred.rgba.subarray(0, 4), [255, 0, 0, 255], 0);
  const short = await decode(stream([...imgDict(4, 4, [['ColorSpace', N('DeviceGray')], ['BitsPerComponent', 8]])], Uint8Array.from([10, 20])));
  assert.strictEqual(short.kind, 'rgba'); assert.ok(short.warnings.some((w) => /short/.test(w)));
  assert.strictEqual(short.interpolate, false);
  assert.strictEqual((await decode(stream([...imgDict(1, 1, [['ColorSpace', N('DeviceGray')], ['BitsPerComponent', 8], ['Interpolate', true]])], Uint8Array.from([1])))).interpolate, true);
});

test('decodeImage: SMask, Matte, colour-key Mask, stencil Mask and ImageMask', async () => {
  const W = 4, H = 2, rgb = Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30, 200, 100, 50, 0, 0, 0, 255, 255, 255, 1, 2, 3]);
  const sm = stream([...imgDict(W, H, [['ColorSpace', N('DeviceGray')], ['BitsPerComponent', 8]])], Uint8Array.from([0, 64, 128, 255, 255, 128, 64, 0]));
  let img = await decode(stream([...imgDict(W, H, [['ColorSpace', N('DeviceRGB')], ['BitsPerComponent', 8], ['SMask', sm]])], rgb));
  assert.deepStrictEqual(Array.from({ length: 8 }, (_, i) => img.rgba[i * 4 + 3]), [0, 64, 128, 255, 255, 128, 64, 0]);
  assert.deepStrictEqual(Array.from(img.rgba.subarray(0, 3)), [255, 0, 0]);
  // smaller SMask is stretched; a larger one makes the output larger
  const sm1 = stream([...imgDict(2, 1, [['ColorSpace', N('DeviceGray')], ['BitsPerComponent', 1], ['Decode', [1, 0]]])], Uint8Array.from([0b01000000]));
  img = await decode(stream([...imgDict(W, H, [['ColorSpace', N('DeviceRGB')], ['BitsPerComponent', 8], ['SMask', sm1]])], rgb));
  assert.deepStrictEqual(Array.from({ length: 8 }, (_, i) => img.rgba[i * 4 + 3]), [255, 255, 0, 0, 255, 255, 0, 0]);
  const big = stream([...imgDict(8, 4, [['ColorSpace', N('DeviceGray')], ['BitsPerComponent', 8]])], new Uint8Array(32).fill(77));
  img = await decode(stream([...imgDict(W, H, [['ColorSpace', N('DeviceRGB')], ['BitsPerComponent', 8], ['SMask', big]])], rgb));
  assert.strictEqual(img.width, 8); assert.strictEqual(img.height, 4); assert.strictEqual(img.rgba[3], 77); assert.deepStrictEqual(Array.from(img.rgba.subarray(4, 7)), [255, 0, 0]);
  // Matte: colours were pre-blended with the matte colour; undo it
  const smM = stream([...imgDict(2, 1, [['ColorSpace', N('DeviceGray')], ['BitsPerComponent', 8], ['Matte', [1, 1, 1]]])], Uint8Array.from([128, 255]));
  img = await decode(stream([...imgDict(2, 1, [['ColorSpace', N('DeviceRGB')], ['BitsPerComponent', 8], ['SMask', smM]])], Uint8Array.from([255, 128, 191, 0, 0, 0])));
  near(img.rgba.subarray(0, 4), [255, 0, 126, 128], 2, 'de-matted');
  // colour key: samples inside every range become transparent
  img = await decode(stream([...imgDict(W, H, [['ColorSpace', N('DeviceRGB')], ['BitsPerComponent', 8], ['Mask', [0, 20, 0, 30, 0, 40]]])], rgb));
  assert.deepStrictEqual(Array.from({ length: 8 }, (_, i) => img.rgba[i * 4 + 3]), [255, 255, 255, 0, 255, 0, 255, 0]);
  const ix = await decode(stream([...imgDict(4, 1, [['ColorSpace', [N('Indexed'), N('DeviceRGB'), 3, hexStr(new Array(12).fill(9))]], ['BitsPerComponent', 2], ['Mask', [2, 3]]])], Uint8Array.from([0b00011011])));
  assert.deepStrictEqual(Array.from({ length: 4 }, (_, i) => ix.rgba[i * 4 + 3]), [255, 255, 0, 0], 'colour key on indices');
  // stencil /Mask stream (twice the size): sample 1 = masked out
  const st = stream([...imgDict(8, 4, [['ImageMask', true]])], Uint8Array.from([0x0F, 0x0F, 0xF0, 0xF0]));
  img = await decode(stream([...imgDict(W, H, [['ColorSpace', N('DeviceRGB')], ['BitsPerComponent', 8], ['Mask', st]])], rgb));
  assert.strictEqual(img.width, 8);
  assert.deepStrictEqual([img.rgba[3], img.rgba[4 * 4 + 3], img.rgba[(2 * 8) * 4 + 3], img.rgba[(2 * 8 + 4) * 4 + 3]], [255, 0, 0, 255]);
  // ImageMask stencils: 0 = paint unless Decode [1 0]
  let m = await decode(stream([...imgDict(10, 2, [['ImageMask', true]])], Uint8Array.from([0b10110000, 0b11000000, 0xFF, 0x00])));
  assert.strictEqual(m.kind, 'mask'); assert.strictEqual(m.mask.length, 20);
  assert.deepStrictEqual(Array.from(m.mask), [0, 255, 0, 0, 255, 255, 255, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255]);
  m = await decode(stream([...imgDict(10, 2, [['ImageMask', true], ['Decode', [1, 0]], ['BitsPerComponent', 8]])], Uint8Array.from([0b10110000, 0b11000000, 0xFF, 0x00])));
  assert.deepStrictEqual(Array.from(m.mask.subarray(0, 10)), [255, 0, 255, 255, 0, 0, 0, 0, 255, 255]);
  // broken alpha sources are reported, not fatal
  img = await decode(stream([...imgDict(W, H, [['ColorSpace', N('DeviceRGB')], ['BitsPerComponent', 8], ['SMask', stream([['Width', 0]], 'x')], ['Mask', [1, 2]]])], rgb));
  assert.strictEqual(img.kind, 'rgba'); assert.ok(img.warnings.length > 0); assert.strictEqual(img.rgba[3], 255);
});

test('decodeImage: inline images with abbreviated keys and names', async () => {
  const pal = new B.PdfString(Uint8Array.from([0, 0, 0, 255, 255, 255]), true);
  const res = new Map([['ColorSpace', new Map([['CS0', [N('I'), N('RGB'), 1, pal]]])]]);
  let img = await I.decodeImage(doc0, { dict: new Map([['W', 8], ['H', 1], ['BPC', 1], ['CS', N('CS0')]]), data: Uint8Array.from([0b10100000]) }, { resources: res, inline: true });
  assert.strictEqual(img.kind, 'rgba'); assert.deepStrictEqual(Array.from({ length: 4 }, (_, i) => img.rgba[i * 4]), [255, 0, 255, 0]);
  img = await I.decodeImage(doc0, { dict: new Map([['W', 2], ['H', 1], ['BPC', 8], ['CS', [N('I'), N('G'), 1, new B.PdfString(Uint8Array.from([30, 200]), false)]], ['F', N('AHx')]]), data: bytes('0001>') }, { inline: true });
  assert.deepStrictEqual([img.rgba[0], img.rgba[4]], [30, 200]);
  img = await I.decodeImage(doc0, { dict: new Map([['W', 3], ['H', 1], ['BPC', 8], ['CS', N('CMYK')], ['D', [1, 0, 1, 0, 1, 0, 1, 0]], ['F', [N('A85'), N('Fl')]], ['DP', [null, null]]]), data: (() => { const z = flate(Uint8Array.from([255, 255, 255, 255, 255, 0, 255, 255, 0, 0, 0, 0])); let s = ''; for (let i = 0; i < z.length; i += 4) { const n = Math.min(4, z.length - i); let v = 0; for (let k = 0; k < 4; k++) v = v * 256 + (k < n ? z[i + k] : 0); const ch = []; for (let k = 0; k < 5; k++) { ch.unshift(String.fromCharCode(33 + (v % 85))); v = Math.floor(v / 85); } s += ch.slice(0, n + 1).join(''); } return bytes(s + '~>'); })() });
  near(img.rgba.subarray(0, 3), [255, 255, 255], 0); near(img.rgba.subarray(4, 7), I.cmykToRgb(0, 1, 0, 0), 0); near(img.rgba.subarray(8, 11), I.cmykToRgb(1, 1, 1, 1), 0);
  img = await I.decodeImage(doc0, { dict: new Map([['W', 8], ['H', 1], ['IM', true], ['D', [1, 0]]]), data: Uint8Array.from([0x0F]) });
  assert.strictEqual(img.kind, 'mask'); assert.deepStrictEqual(Array.from(img.mask), [0, 0, 0, 0, 255, 255, 255, 255]);
  img = await I.decodeImage(doc0, { dict: new Map([['W', 2], ['H', 1], ['BPC', 8], ['CS', N('G')], ['F', N('RL')], ['I', true]]), data: Uint8Array.from([255, 7, 128]) });
  assert.deepStrictEqual([img.rgba[0], img.rgba[4], img.interpolate], [7, 7, true]);
});

test('decodeImage: CCITT and DCT (Node decoder, CMYK/YCCK and Decode inversion), JPX/JBIG2 unsupported', async () => {
  const w = 40, h = 24, bits = bilevel(w, h, 3);
  let img = await decode(stream([...imgDict(w, h, [['ColorSpace', N('DeviceGray')], ['BitsPerComponent', 1], ['Filter', N('CCITTFaxDecode')], ['DecodeParms', new Map([['K', -1], ['Columns', w]])]])], ccittEncode(bits, w, h, { K: -1 })));
  for (let i = 0; i < w * h; i++) assert.strictEqual(img.rgba[i * 4], bits[i] ? 0 : 255);
  img = await decode(stream([...imgDict(w, h, [['ImageMask', true], ['Decode', [1, 0]], ['Filter', N('CCF')], ['DecodeParms', new Map([['K', 0], ['Columns', w], ['BlackIs1', true]])]])], ccittEncode(bits, w, h, { K: 0, eol: true })));
  for (let i = 0; i < w * h; i++) assert.strictEqual(img.mask[i], bits[i] ? 255 : 0);
  img = await decode(stream([...imgDict(w, h, [['ColorSpace', N('DeviceGray')], ['BitsPerComponent', 1], ['Filter', N('CCITTFaxDecode')], ['DecodeParms', new Map([['K', -1], ['Columns', w + 9]])]])], ccittEncode(bilevel(w + 9, h, 3), w + 9, h, { K: -1 })));
  assert.strictEqual(img.kind, 'rgba', 'Columns different from Width is re-packed');
  // DCT
  const g = smoothImage(w, h, 1), c3 = smoothImage(w, h, 3), c4 = smoothImage(w, h, 4);
  img = await decode(stream([...imgDict(w, h, [['ColorSpace', N('DeviceGray')], ['BitsPerComponent', 8], ['Filter', N('DCTDecode')]])], jpegEncode(g, w, h, 1)));
  assert.strictEqual(img.kind, 'rgba'); assert.ok(psnr(g, img.rgba.filter((_, i) => i % 4 === 0)) > 40);
  img = await decode(stream([...imgDict(w, h, [['ColorSpace', N('DeviceRGB')], ['BitsPerComponent', 8], ['Filter', N('DCTDecode')], ['SMask', stream([...imgDict(w, h, [['ColorSpace', N('DeviceGray')], ['BitsPerComponent', 8], ['Filter', N('DCTDecode')]])], jpegEncode(g, w, h, 1))]])], jpegEncode(c3, w, h, 3, { ycc: true })));
  assert.ok(psnr(c3, img.rgba.filter((_, i) => i % 4 !== 3)) > 40); assert.ok(Math.abs(img.rgba[3] - g[0]) <= 3, 'JPEG soft mask');
  const expectCmyk = (rgba, src) => { let worst = 0; for (let i = 0; i < w * h; i++) { const e = I.cmykToRgb(src[i * 4] / 255, src[i * 4 + 1] / 255, src[i * 4 + 2] / 255, src[i * 4 + 3] / 255); for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(e[k] - rgba[i * 4 + k])); } return worst; };
  const inv = c4.map((v) => 255 - v);
  for (const [o, data, dec, label] of [[{ adobe: 0 }, c4, null, 'raw CMYK'], [{ adobe: 0 }, inv, [1, 0, 1, 0, 1, 0, 1, 0], 'inverted + Decode'], [{ adobe: 2, ycc: true }, c4, null, 'YCCK'], [{ adobe: 2, ycc: true }, inv, [1, 0, 1, 0, 1, 0, 1, 0], 'YCCK inverted + Decode'], [{}, c4, null, 'no Adobe marker']]) {
    img = await decode(stream([...imgDict(w, h, [['ColorSpace', N('DeviceCMYK')], ['BitsPerComponent', 8], ['Filter', N('DCTDecode')], ...(dec ? [['Decode', dec]] : [])])], jpegEncode(data, w, h, 4, o)));
    assert.ok(expectCmyk(img.rgba, c4) <= 12, label + ': max error ' + expectCmyk(img.rgba, c4));
  }
  img = await decode(stream([...imgDict(w, h, [['ColorSpace', N('DeviceRGB')], ['BitsPerComponent', 8], ['Filter', N('DCTDecode')], ['DecodeParms', new Map([['ColorTransform', 0]])]])], jpegEncode(c3, w, h, 3, {})));
  assert.ok(psnr(c3, img.rgba.filter((_, i) => i % 4 !== 3)) > 40, 'ColorTransform 0');
  img = await decode(stream([...imgDict(w, h, [['ColorSpace', N('DeviceGray')], ['BitsPerComponent', 8], ['Filter', N('DCTDecode')]])], bytes('broken')));
  assert.strictEqual(img.kind, 'unsupported'); assert.match(img.reason, /JPEG/);
  for (const f of ['JPXDecode', 'JBIG2Decode']) {
    img = await decode(stream([...imgDict(5, 5, [['BitsPerComponent', 8], ['Filter', N(f)]])], 'xx'));
    assert.strictEqual(img.kind, 'unsupported'); assert.strictEqual(img.width, 5); assert.ok(img.reason);
  }
});

test('decodeImage: broken input never throws', async () => {
  const bad = [null, undefined, 42, 'x', {}, new Map(), stream([], 'x'), stream([['Width', -1], ['Height', 5]], 'x'), stream([['Width', 1e6], ['Height', 1e6]], 'x'),
    stream([...imgDict(2, 2, [['ColorSpace', N('DeviceRGB')], ['BitsPerComponent', 9]])], 'x'), stream([...imgDict(2, 2, [['Filter', N('Bogus')]])], 'x'),
    stream([...imgDict(2, 2, [['ColorSpace', N('Pattern')], ['BitsPerComponent', 8]])], new Uint8Array(12)),
    stream([...imgDict(2, 2, [['ColorSpace', [N('Indexed'), N('Pattern'), 1, 'x']], ['BitsPerComponent', 8]])], new Uint8Array(4)),
    stream([...imgDict(3, 3, [['BitsPerComponent', 8], ['Filter', N('FlateDecode')]])], 'garbage'), { dict: new Map([['W', 2]]), data: null }];
  for (const b of bad) {
    const r = await I.decodeImage(doc0, b, {});
    assert.ok(r && typeof r.kind === 'string' && Array.isArray(r.warnings), 'result for ' + String(b && b.dict ? [...b.dict.keys()] : b));
    if (r.kind === 'unsupported') assert.ok(r.reason);
  }
  const d = B.createDocument(); const ref = d.add(null); // SMask pointing at itself
  d.objects.set(ref.num, new B.PdfStream(new Map([...imgDict(1, 1, [['ColorSpace', N('DeviceGray')], ['BitsPerComponent', 8], ['SMask', ref]])]), Uint8Array.from([5])));
  const r = await I.decodeImage(d, ref, {});
  assert.strictEqual(r.kind, 'rgba');
});

test('shading: mesh types 4-7 decode into Gouraud triangles (flags, lattices, Coons and tensor patches)', async () => {
  const be16 = (v) => [(v >> 8) & 255, v & 255];
  const dec = [['Decode', [0, 100, 0, 100, 0, 1, 0, 1, 0, 1]], ['ColorSpace', N('DeviceRGB')], ['BitsPerCoordinate', 16], ['BitsPerComponent', 8]];
  const v = (f, x, y, c) => (f === null ? [] : [f]).concat(be16(Math.round(x * 655.35)), be16(Math.round(y * 655.35)), c);
  // type 4: a triangle, then flag 1 (b, c, new) and flag 2 (a, c, new)
  const t4 = [].concat(v(0, 0, 0, [255, 0, 0]), v(0, 100, 0, [0, 255, 0]), v(0, 0, 100, [0, 0, 255]), v(1, 100, 100, [255, 255, 255]), v(2, 50, 120, [0, 0, 0]));
  const s4 = await I.shading(doc0, stream([['ShadingType', 4], ['BitsPerFlag', 8], ...dec], new Uint8Array(t4)));
  assert.ok(!s4.error, s4.error);
  assert.deepStrictEqual([s4.mesh.count, s4.mesh.tri.length / 3], [5, 3]);
  assert.deepStrictEqual(Array.from(s4.mesh.tri), [0, 1, 2, 1, 2, 3, 1, 3, 4]);
  assert.deepStrictEqual(Array.from(s4.mesh.colors.subarray(0, 6)), [255, 0, 0, 0, 255, 0]);
  near(s4.mesh.bbox, [0, 0, 100, 100], 0.01, 'bbox (the last vertex is clamped by Decode)');
  // type 5: 3 x 2 lattice -> 4 triangles
  const t5 = []; for (let r = 0; r < 2; r++) for (let c = 0; c < 3; c++) t5.push(...v(null, c * 50, r * 100, [c * 100, r * 200, 0]));
  const s5 = await I.shading(doc0, stream([['ShadingType', 5], ['VerticesPerRow', 3], ...dec], new Uint8Array(t5)));
  assert.deepStrictEqual([s5.mesh.count, s5.mesh.tri.length / 3], [6, 4]);
  // type 6: one Coons patch + one patch continuing from its edge (flag 1); with a Function: 1 colour component
  const ring = [[0, 0], [0, 33], [0, 66], [0, 100], [33, 100], [66, 100], [100, 100], [100, 66], [100, 33], [100, 0], [66, 0], [33, 0]];
  const t6 = [0]; for (const [x, y] of ring) t6.push(...be16(x * 300), ...be16(y * 300)); t6.push(0, 85, 170, 255);
  t6.push(1); for (const [x, y] of ring.slice(4)) t6.push(...be16((x + 100) * 300), ...be16(y * 300)); t6.push(0, 255);
  const fnd = [['Function', new Map([['FunctionType', 2], ['Domain', [0, 1]], ['C0', [0, 0, 0]], ['C1', [1, 1, 1]], ['N', 1]])], ['Decode', [0, 65535 / 300 * 1, 0, 65535 / 300, 0, 1]]];
  const s6 = await I.shading(doc0, stream([['ShadingType', 6], ['BitsPerFlag', 8], ['ColorSpace', N('DeviceRGB')], ['BitsPerCoordinate', 16], ['BitsPerComponent', 8], ...fnd], new Uint8Array(t6)));
  assert.ok(!s6.error, s6.error);
  const n = Math.round(Math.sqrt(s6.mesh.count / 2)) - 1;
  assert.ok(n >= 2 && s6.mesh.count === 2 * (n + 1) * (n + 1), 'two patches on an (n+1)^2 grid each');
  near(s6.mesh.bbox, [0, 0, 200, 100], 0.5, 'second patch shares the first patch edge');
  assert.deepStrictEqual(Array.from(s6.mesh.colors.subarray(0, 3)), [0, 0, 0], 'corner colour through the Function');
  // type 7 with garbage after the data, and broken streams, never throw
  const s7 = await I.shading(doc0, stream([['ShadingType', 7], ['BitsPerFlag', 8], ...dec], new Uint8Array(200).fill(7)));
  assert.ok(s7.mesh || s7.error || s7.approx, 'tensor patch data decoded or reported');
  const bad = await I.shading(doc0, stream([['ShadingType', 6], ['BitsPerFlag', 8], ...dec], new Uint8Array(3)));
  assert.ok(bad.error && Array.isArray(bad.approx));
});

test('shading: axial and radial with Extend, Domain, Background, BBox; other types approximate', async () => {
  const f = new Map([['FunctionType', 2], ['Domain', [0, 1]], ['C0', [1, 0, 0]], ['C1', [0, 0, 1]], ['N', 1]]);
  let sh = await I.shading(doc0, new Map([['ShadingType', 2], ['ColorSpace', N('DeviceRGB')], ['Coords', [0, 0, 100, 0]], ['Function', f], ['Extend', [true, false]], ['Background', [0, 1, 0]], ['BBox', [10, 20, 0, 5]]]));
  assert.strictEqual(sh.type, 2); assert.deepStrictEqual(sh.coords, [0, 0, 100, 0]); assert.deepStrictEqual(sh.domain, [0, 1]); assert.deepStrictEqual(sh.extend, [true, false]);
  assert.deepStrictEqual(sh.background, [0, 255, 0]); assert.deepStrictEqual(sh.bbox, [0, 5, 10, 20]);
  assert.deepStrictEqual(sh.colorAt(0), [255, 0, 0]); assert.deepStrictEqual(sh.colorAt(1), [0, 0, 255]); near(sh.colorAt(0.5), [128, 0, 128], 1);
  assert.deepStrictEqual(sh.colorAt(-3), [255, 0, 0]); near(sh.approx, [128, 0, 128], 1);
  const stops = sh.colorStops(3);
  assert.deepStrictEqual(stops.map((s) => s.offset), [0, 0.5, 1]); assert.deepStrictEqual(stops[2].color, [0, 0, 255]);
  // Domain other than [0 1], stitched function, CMYK, radial
  const st = new Map([['FunctionType', 3], ['Domain', [10, 20]], ['Bounds', [15]], ['Encode', [0, 1, 0, 1]], ['Functions', [
    new Map([['FunctionType', 2], ['Domain', [0, 1]], ['C0', [0, 0, 0, 0]], ['C1', [1, 0, 0, 0]], ['N', 1]]), new Map([['FunctionType', 2], ['Domain', [0, 1]], ['C0', [0, 0, 0, 0]], ['C1', [0, 0, 0, 1]], ['N', 1]])]]]);
  sh = await I.shading(doc0, new Map([['ShadingType', 3], ['ColorSpace', N('DeviceCMYK')], ['Coords', [0, 0, 0, 50, 50, 40]], ['Domain', [10, 20]], ['Function', st]]));
  assert.strictEqual(sh.type, 3); assert.deepStrictEqual(sh.extend, [false, false]); assert.strictEqual(sh.background, null);
  assert.deepStrictEqual(sh.colorAt(10), [255, 255, 255]); near(sh.colorAt(14.99), I.cmykToRgb(0.998, 0, 0, 0), 1, 'exact next to a hard edge'); near(sh.colorAt(15.001), I.cmykToRgb(0, 0, 0, 0.0002), 1); near(sh.colorAt(20), I.cmykToRgb(0, 0, 0, 1), 1);
  const edge = sh.colorStops(8).filter((s) => Math.abs(s.offset - 0.5) < 1e-6);
  assert.strictEqual(edge.length, 2, 'hard edge as two stops'); near(edge[0].color, I.cmykToRgb(1, 0, 0, 0), 2); near(edge[1].color, [255, 255, 255], 1);
  // shading pattern dictionary and references
  const d = B.createDocument(); const shRef = d.add(new Map([['ShadingType', 2], ['ColorSpace', N('DeviceGray')], ['Coords', [0, 0, 1, 1]], ['Function', d.add(new Map([['FunctionType', 2], ['Domain', [0, 1]], ['N', 1]]))]]));
  sh = await I.shading(d, d.add(new Map([['PatternType', 2], ['Shading', shRef]])));
  assert.strictEqual(sh.type, 2); near(sh.colorAt(0.5), [128, 128, 128], 1);
  // type 1 (function-based)
  sh = await I.shading(doc0, new Map([['ShadingType', 1], ['ColorSpace', N('DeviceGray')], ['Domain', [0, 1, 0, 1]], ['Matrix', [2, 0, 0, 2, 0, 0]], ['Function', stream([['FunctionType', 4], ['Domain', [0, 1, 0, 1]], ['Range', [0, 1]]], '{ mul }')]]));
  near(sh.approx, [64, 64, 64], 2); near(sh.colorAtXY(1, 0.5), [128, 128, 128], 1); assert.deepStrictEqual(sh.matrix, [2, 0, 0, 2, 0, 0]);
  // type 4 mesh: two vertices red, one blue -> average
  const mesh = Uint8Array.from([0, 0, 0, 255, 0, 0, /**/ 0, 10, 0, 255, 0, 0, /**/ 0, 0, 10, 0, 0, 255]); // flag x y r g b per vertex
  sh = await I.shading(doc0, stream([['ShadingType', 4], ['ColorSpace', N('DeviceRGB')], ['BitsPerCoordinate', 8], ['BitsPerComponent', 8], ['BitsPerFlag', 8], ['Decode', [0, 1, 0, 1, 0, 1, 0, 1, 0, 1]]], mesh.subarray(0, 18)));
  near(sh.approx, [170, 0, 85], 1);
  // type 5 lattice with a Function (one t per vertex), type 6 patch
  sh = await I.shading(doc0, stream([['ShadingType', 5], ['ColorSpace', N('DeviceGray')], ['BitsPerCoordinate', 8], ['BitsPerComponent', 8], ['VerticesPerRow', 2], ['Decode', [0, 1, 0, 1, 0, 1]], ['Function', new Map([['FunctionType', 2], ['Domain', [0, 1]], ['N', 1]])]], Uint8Array.from([0, 0, 0, 1, 0, 255, 0, 1, 0, 1, 1, 255])));
  near(sh.approx, [128, 128, 128], 1);
  const patch = new Uint8Array(1 + 24 + 4); patch.set([0], 0); patch.set([0, 255, 0, 255], 25);
  sh = await I.shading(doc0, stream([['ShadingType', 6], ['ColorSpace', N('DeviceGray')], ['BitsPerCoordinate', 8], ['BitsPerComponent', 8], ['BitsPerFlag', 8], ['Decode', [0, 1, 0, 1, 0, 1]]], patch));
  near(sh.approx, [128, 128, 128], 1);
  // broken shadings: approx + error, never throw
  for (const bad of [null, 5, new Map(), new Map([['ShadingType', 2], ['ColorSpace', N('DeviceRGB')], ['Coords', [0, 0, 1, 1]]]), new Map([['ShadingType', 9]]),
    new Map([['ShadingType', 3], ['ColorSpace', N('DeviceRGB')], ['Coords', [1]], ['Function', f], ['Background', [1, 1, 0]]]), stream([['ShadingType', 4], ['ColorSpace', N('DeviceRGB')]], 'x')]) {
    sh = await I.shading(doc0, bad);
    assert.ok(sh.error, 'error for ' + bad); assert.strictEqual(sh.approx.length, 3); assert.strictEqual(sh.colorAt(0.5).length, 3);
  }
  sh = await I.shading(doc0, new Map([['ShadingType', 3], ['ColorSpace', N('DeviceRGB')], ['Coords', [1]], ['Function', f], ['Background', [1, 1, 0]]]));
  assert.deepStrictEqual(sh.approx, [255, 255, 0], 'falls back to the Background colour');
});

const MAC_PDFS = ['/Applications/VirtualBox.app/Contents/MacOS/UserManual.pdf', '/System/Library/Frameworks/SecurityInterface.framework/Versions/A/Resources/key.pdf',
  '/System/Library/Audio/MIDI Devices/Generic/Images/InterfaceMIDI2.pdf', '/System/Library/Audio/MIDI Devices/Generic/Images/Keyboard.pdf'].filter((f) => fs.existsSync(f));
test('real PDFs on this machine: every image, colour space and shading decodes', { skip: MAC_PDFS.length ? false : 'no sample PDFs on this machine' }, async () => {
  for (const file of MAC_PDFS) {
    const doc = await B.load(fs.readFileSync(file));
    let images = 0;
    const seen = new Set();
    const walk = async (resources, depth) => {
      const r = doc.resolve(resources); if (!(r instanceof Map) || depth > 4) return;
      const xo = doc.resolve(r.get('XObject'));
      if (xo instanceof Map) for (const [, v] of xo) {
        if (!(v instanceof B.PdfRef) || seen.has(v.num)) continue; seen.add(v.num);
        const s = doc.getObject(v.num); if (!(s instanceof B.PdfStream)) continue;
        const st = s.dict.get('Subtype');
        if (st && st.name === 'Image') { const img = await I.decodeImage(doc, v, { resources: r }); images++; assert.ok(img.kind === 'rgba' || img.kind === 'mask', `${file}: ${img.reason}`); assert.deepStrictEqual(img.warnings, []); }
        else if (st && st.name === 'Form') await walk(s.dict.get('Resources'), depth + 1);
      }
      const csd = doc.resolve(r.get('ColorSpace'));
      if (csd instanceof Map) for (const [, v] of csd) assert.ok(!(await I.colorSpace(doc, v, r)).fallback);
      const shd = doc.resolve(r.get('Shading'));
      if (shd instanceof Map) for (const [, v] of shd) assert.ok(!(await I.shading(doc, v, r)).error);
    };
    for (let i = 0; i < Math.min(doc.pageCount, 60); i++) await walk(doc.getPageDict(i).get('Resources'), 0);
    assert.ok(images > 0 || file.includes('Keyboard'), file + ' has images');
  }
});
