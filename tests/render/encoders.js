'use strict';
/*
 * encoders.js - tiny test-only encoders used by make-fixtures.js to build synthetic PDFs:
 *   jpegEncode(pix, w, h, nc, {q, sampling, adobe, ri, ycc, jfif, ids}) -> Uint8Array   baseline JPEG
 *   ccittEncode(bits (Uint8Array w*h, 1 = black), w, h, {K, eol, align, eofb}) -> Uint8Array   CCITT G3/G4
 * Written for this project's image tests (original code, no third-party sources).
 */
// Baseline JPEG with fixed-length Huffman codes (valid per ITU T.81). pix: interleaved samples (nc per pixel).
// o: {q: quant step (1..64), sampling: [[h,v]...], adobe: -1|0|1|2 (APP14 transform flag), ri: restart interval (MCUs),
//     ycc: convert RGB->YCbCr (3 comps) or CMYK->YCCK (4 comps) before coding, jfif: add an APP0 marker, ids}
function jpegEncode(pix, w, h, nc, o) {
  o = o || {};
  const q = o.q || 2, samp = o.sampling || Array.from({ length: nc }, () => [1, 1]);
  const hmax = Math.max(...samp.map((s) => s[0])), vmax = Math.max(...samp.map((s) => s[1]));
  // colour transform
  const src = new Float64Array(w * h * nc);
  for (let i = 0; i < w * h; i++) {
    if (o.ycc && (nc === 3 || nc === 4)) {
      let r = pix[i * nc], g = pix[i * nc + 1], b = pix[i * nc + 2];
      if (nc === 4) { r = 255 - r; g = 255 - g; b = 255 - b; } // YCCK: C,M,Y stored as inverted RGB
      src[i * nc] = 0.299 * r + 0.587 * g + 0.114 * b;
      src[i * nc + 1] = -0.168736 * r - 0.331264 * g + 0.5 * b + 128;
      src[i * nc + 2] = 0.5 * r - 0.418688 * g - 0.081312 * b + 128;
      if (nc === 4) src[i * 4 + 3] = pix[i * 4 + 3];
    } else for (let c = 0; c < nc; c++) src[i * nc + c] = pix[i * nc + c];
  }
  const mcuW = 8 * hmax, mcuH = 8 * vmax, mcusX = Math.ceil(w / mcuW), mcusY = Math.ceil(h / mcuH);
  // component planes (subsampled by box average), padded to whole MCUs by edge replication
  const planes = samp.map(([sh, sv], c) => {
    const pw = mcusX * sh * 8, ph = mcusY * sv * 8, fx = hmax / sh, fy = vmax / sv, cw = Math.ceil(w * sh / hmax), chh = Math.ceil(h * sv / vmax);
    const p = new Float64Array(pw * ph);
    for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
      const cx = Math.min(x, cw - 1), cy = Math.min(y, chh - 1); let s = 0, n = 0;
      for (let dy = 0; dy < fy; dy++) for (let dx = 0; dx < fx; dx++) { const X = Math.min(w - 1, cx * fx + dx), Y = Math.min(h - 1, cy * fy + dy); s += src[(Y * w + X) * nc + c]; n++; }
      p[y * pw + x] = s / n;
    }
    return { p, pw, ph, sh, sv };
  });
  const ZZ = []; for (let s = 0; s < 15; s++) { if (s & 1) { for (let r = Math.max(0, s - 7); r <= Math.min(s, 7); r++) ZZ.push(r * 8 + s - r); } else { for (let r = Math.min(s, 7); r >= Math.max(0, s - 7); r--) ZZ.push(r * 8 + s - r); } }
  const COS = []; for (let x = 0; x < 8; x++) for (let u = 0; u < 8; u++) COS[x * 8 + u] = Math.cos((2 * x + 1) * u * Math.PI / 16);
  const fdct = (blk) => { const F = new Float64Array(64); for (let v = 0; v < 8; v++) for (let u = 0; u < 8; u++) { let s = 0; for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) s += blk[y * 8 + x] * COS[x * 8 + u] * COS[y * 8 + v]; F[v * 8 + u] = 0.25 * (u ? 1 : Math.SQRT1_2) * (v ? 1 : Math.SQRT1_2) * s; } return F; };
  // fixed-length Huffman tables
  const dcVals = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], acVals = [0x00, 0xF0]; for (let r = 0; r < 16; r++) for (let s = 1; s <= 10; s++) acVals.push((r << 4) | s);
  const dcCode = {}, acCode = {}; dcVals.forEach((v, i) => { dcCode[v] = i; }); acVals.forEach((v, i) => { acCode[v] = i; });
  const bytes = []; let acc = 0, nb = 0;
  const put = (val, n) => { for (let i = n - 1; i >= 0; i--) { acc = (acc << 1) | ((val >> i) & 1); if (++nb === 8) { bytes.push(acc); if (acc === 0xFF) bytes.push(0); acc = 0; nb = 0; } } };
  const flush = () => { while (nb) put(1, 1); };
  const cat = (v) => { let a = Math.abs(v), s = 0; while (a) { s++; a >>= 1; } return s; };
  const putVal = (v, s) => { if (s) put(v >= 0 ? v : v + (1 << s) - 1, s); };
  const preds = new Array(nc).fill(0);
  const codeBlock = (c, bx, by) => {
    const P = planes[c], blk = new Float64Array(64);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) blk[y * 8 + x] = P.p[(by * 8 + y) * P.pw + bx * 8 + x] - 128;
    const F = fdct(blk), Q = ZZ.map((k) => Math.round(F[k] / q));
    const diff = Q[0] - preds[c]; preds[c] = Q[0]; const s0 = cat(diff); put(dcCode[s0], 4); putVal(diff, s0);
    let run = 0;
    for (let k = 1; k < 64; k++) {
      if (!Q[k]) { run++; continue; }
      while (run > 15) { put(acCode[0xF0], 8); run -= 16; }
      const s = cat(Q[k]); put(acCode[(run << 4) | s], 8); putVal(Q[k], s); run = 0;
    }
    if (run) put(acCode[0], 8);
  };
  const ri = o.ri || 0; let mcuCount = 0, rst = 0;
  const totalMcus = nc === 1 ? Math.ceil(w / 8) * Math.ceil(h / 8) : mcusX * mcusY;
  for (let m = 0; m < totalMcus; m++) {
    if (ri && m && m % ri === 0) { flush(); bytes.push(0xFF, 0xD0 + (rst++ & 7)); preds.fill(0); }
    if (nc === 1) { const bpl = Math.ceil(w / 8); codeBlock(0, m % bpl, Math.floor(m / bpl)); }
    else { const mx = m % mcusX, my = Math.floor(m / mcusX); for (let c = 0; c < nc; c++) for (let v = 0; v < planes[c].sv; v++) for (let hh = 0; hh < planes[c].sh; hh++) codeBlock(c, mx * planes[c].sh + hh, my * planes[c].sv + v); }
    mcuCount++;
  }
  flush();
  const seg = (m, body) => [0xFF, m, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
  const out = [0xFF, 0xD8];
  if (o.jfif) out.push(...seg(0xE0, [0x4A, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]));
  if (o.adobe !== undefined && o.adobe >= 0) out.push(...seg(0xEE, [0x41, 0x64, 0x6F, 0x62, 0x65, 0, 100, 0, 0, 0, 0, o.adobe]));
  out.push(...seg(0xDB, [0, ...new Array(64).fill(q)]));
  const ids = o.ids || Array.from({ length: nc }, (_, i) => i + 1);
  out.push(...seg(0xC0, [8, h >> 8, h & 255, w >> 8, w & 255, nc, ...samp.flatMap(([sh, sv], i) => [ids[i], (sh << 4) | sv, 0])]));
  const counts = (len, n) => { const c = new Array(16).fill(0); c[len - 1] = n; return c; };
  out.push(...seg(0xC4, [0x00, ...counts(4, 12), ...dcVals, 0x10, ...counts(8, acVals.length), ...acVals]));
  if (ri) out.push(...seg(0xDD, [ri >> 8, ri & 255]));
  out.push(...seg(0xDA, [nc, ...ids.flatMap((id) => [id, 0x00]), 0, 63, 0]));
  return Uint8Array.from(out.concat(bytes, [0xFF, 0xD9]));
}
const WT = {}, BT = {}, WM = {}, BM = {}, EXT = {};
const W = '00110101 000111 0111 1000 1011 1100 1110 1111 10011 10100 00111 01000 001000 000011 110100 110101 101010 101011 0100111 0001100 0001000 0010111 0000011 0000100 0101000 0101011 0010011 0100100 0011000 00000010 00000011 00011010 00011011 00010010 00010011 00010100 00010101 00010110 00010111 00101000 00101001 00101010 00101011 00101100 00101101 00000100 00000101 00001010 00001011 01010010 01010011 01010100 01010101 00100100 00100101 01011000 01011001 01011010 01011011 01001010 01001011 00110010 00110011 00110100'.split(' ');
const Bk = '0000110111 010 11 10 011 0011 0010 00011 000101 000100 0000100 0000101 0000111 00000100 00000111 000011000 0000010111 0000011000 0000001000 00001100111 00001101000 00001101100 00000110111 00000101000 00000010111 00000011000 000011001010 000011001011 000011001100 000011001101 000001101000 000001101001 000001101010 000001101011 000011010010 000011010011 000011010100 000011010101 000011010110 000011010111 000001101100 000001101101 000011011010 000011011011 000001010100 000001010101 000001010110 000001010111 000001100100 000001100101 000001010010 000001010011 000000100100 000000110111 000000111000 000000100111 000000101000 000001011000 000001011001 000000101011 000000101100 000001011010 000001100110 000001100111'.split(' ');
const WMk = '11011 10010 010111 0110111 00110110 00110111 01100100 01100101 01101000 01100111 011001100 011001101 011010010 011010011 011010100 011010101 011010110 011010111 011011000 011011001 011011010 011011011 010011000 010011001 010011010 011000 010011011'.split(' ');
const BMk = '0000001111 000011001000 000011001001 000001011011 000000110011 000000110100 000000110101 0000001101100 0000001101101 0000001001010 0000001001011 0000001001100 0000001001101 0000001110010 0000001110011 0000001110100 0000001110101 0000001110110 0000001110111 0000001010010 0000001010011 0000001010100 0000001010101 0000001011010 0000001011011 0000001100100 0000001100101'.split(' ');
const EX = '00000001000 00000001100 00000001101 000000010010 000000010011 000000010100 000000010101 000000010110 000000010111 000000011100 000000011101 000000011110 000000011111'.split(' ');
W.forEach((c, i) => { WT[i] = c; }); Bk.forEach((c, i) => { BT[i] = c; });
WMk.forEach((c, i) => { WM[64 * (i + 1)] = c; }); BMk.forEach((c, i) => { BM[64 * (i + 1)] = c; });
EX.forEach((c, i) => { EXT[1792 + 64 * i] = c; });
const V = { '-3': '0000010', '-2': '000010', '-1': '010', '0': '1', '1': '011', '2': '000011', '3': '0000011' };
const EOL = '000000000001';
class BitWriter {
  constructor() { this.bytes = []; this.cur = 0; this.n = 0; }
  put(code) { for (const ch of code) { this.cur = (this.cur << 1) | (ch === '1' ? 1 : 0); if (++this.n === 8) { this.bytes.push(this.cur); this.cur = 0; this.n = 0; } } }
  align() { while (this.n) this.put('0'); }
  done() { this.align(); return Uint8Array.from(this.bytes); }
}
function putRun(bw, len, black) {
  while (len >= 2560) { bw.put(EXT[2560]); len -= 2560; }
  if (len >= 64) { const m = len - (len % 64); bw.put(m <= 1728 ? (black ? BM : WM)[m] : EXT[m]); len -= m; }
  bw.put((black ? BT : WT)[len]);
}
function changes(line, w) { const c = []; let prev = 0; for (let i = 0; i < w; i++) if (line[i] !== prev) { c.push(i); prev = line[i]; } return c; }
function encode1D(bw, row, w) {
  let x = 0, color = 0;
  while (x < w) { let e = x; while (e < w && row[e] === color) e++; putRun(bw, e - x, color); x = e; color ^= 1; }
  if (color === 1 && x === w && w > 0 && row[w - 1] === 0) { /* unreachable */ }
}
function encode2D(bw, cur, ref, w) {
  const cc = changes(cur, w), rc = changes(ref, w);
  const next = (list, after) => { for (const p of list) if (p > after) return p; return w; };
  let a0 = -1, color = 0;
  while (a0 < w) {
    const a1 = next(cc, a0);
    let b1 = w; for (const p of rc) if (p > a0 && ref[p] !== color) { b1 = p; break; }
    const b2 = next(rc, b1);
    if (b2 < a1) { bw.put('0001'); a0 = b2; }
    else if (Math.abs(a1 - b1) <= 3) { bw.put(V[String(a1 - b1)]); a0 = a1; color ^= 1; }
    else { const a2 = next(cc, a1); bw.put('001'); putRun(bw, a1 - Math.max(a0, 0), color); putRun(bw, a2 - a1, color ^ 1); a0 = a2; }
  }
}
function ccittEncode(bits, w, h, o) {
  o = o || {}; const K = o.K === undefined ? -1 : o.K; const bw = new BitWriter();
  let ref = new Uint8Array(w);
  for (let y = 0; y < h; y++) {
    const row = bits.subarray(y * w, (y + 1) * w);
    const twoD = K < 0 || (K > 0 && y % K !== 0);
    if (K >= 0 && o.eol) { bw.put(EOL); if (K > 0) bw.put(twoD ? '0' : '1'); }
    else if (K > 0) bw.put(twoD ? '0' : '1');
    if (twoD) encode2D(bw, row, ref, w); else encode1D(bw, row, w);
    if (o.align) bw.align();
    ref = row;
  }
  if (o.eofb) {
    if (K < 0) { bw.put(EOL); bw.put(EOL); }
    else for (let i = 0; i < 6; i++) { bw.put(EOL); if (K > 0) bw.put('1'); }
  }
  return bw.done();
}
module.exports = { jpegEncode, ccittEncode };
