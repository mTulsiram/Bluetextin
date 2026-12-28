'use strict';
/*
 * synth.js - synthetic PDFs for the renderer fixtures (tests/render/make-fixtures.js).
 * Each generator returns {name, note, bytes: Buffer, scale?, password?, refBytes?: Buffer, pages?: number[]}
 *   scale     render scale used for the reference and by the harness (default: picked from the page size)
 *   password  user password needed to open the file
 *   refBytes  a PDF to render for the reference instead of bytes (e.g. annotations flattened into the page
 *             content, because CoreGraphics' drawPDFPage does not draw annotations)
 *   pages     1-based pages to make references for (default: page 1)
 * Output goes only to the gitignored tests/render/fixtures/ (system fonts and ICC profiles are embedded there).
 */
const fs = require('fs');
const zlib = require('zlib');
const BTPdf = require('../../assets/js/pdf-core.js');
const { jpegEncode, ccittEncode } = require('./encoders.js');

// ---------- tiny PDF writer: objs = {num: 'dict or other object' | {dict: '...', stream: Buffer|string}} ----------
function buildPdf(objs, trailerExtra) {
  const parts = [Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1')], offs = {};
  let off = parts[0].length;
  const nums = Object.keys(objs).map(Number).sort((a, b) => a - b);
  for (const n of nums) {
    const o = objs[n]; offs[n] = off;
    let chunk;
    if (typeof o === 'string') chunk = Buffer.from(`${n} 0 obj\n${o}\nendobj\n`, 'latin1');
    else {
      const data = Buffer.isBuffer(o.stream) || o.stream instanceof Uint8Array ? Buffer.from(o.stream) : Buffer.from(String(o.stream), 'latin1');
      chunk = Buffer.concat([Buffer.from(`${n} 0 obj\n<< ${o.dict || ''} /Length ${data.length} >>\nstream\n`, 'latin1'), data, Buffer.from('\nendstream\nendobj\n', 'latin1')]);
    }
    parts.push(chunk); off += chunk.length;
  }
  const max = nums[nums.length - 1];
  let x = `xref\n0 ${max + 1}\n0000000000 65535 f \n`;
  for (let n = 1; n <= max; n++) x += offs[n] != null ? String(offs[n]).padStart(10, '0') + ' 00000 n \n' : '0000000000 00001 f \n';
  parts.push(Buffer.from(x + `trailer\n<< /Size ${max + 1} /Root 1 0 R ${trailerExtra || ''} >>\nstartxref\n${off}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(parts);
}
// one page document; res = resources dictionary body; extra objects from 10 up
function onePage(w, h, content, res, objs, pageExtra, catalogExtra) {
  return buildPdf(Object.assign({
    1: `<< /Type /Catalog /Pages 2 0 R ${catalogExtra || ''} >>`,
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << ${res || ''} >> /Contents 4 0 R ${pageExtra || ''} >>`,
    4: { stream: content },
  }, objs || {}));
}
const k = 0.5523;
const circle = (cx, cy, r) => `${cx + r} ${cy} m ${cx + r} ${cy + k * r} ${cx + k * r} ${cy + r} ${cx} ${cy + r} c ${cx - k * r} ${cy + r} ${cx - r} ${cy + k * r} ${cx - r} ${cy} c ` +
  `${cx - r} ${cy - k * r} ${cx - k * r} ${cy - r} ${cx} ${cy - r} c ${cx + k * r} ${cy - r} ${cx + r} ${cy - k * r} ${cx + r} ${cy} c h`;
const star = (cx, cy, r) => { const p = []; for (let i = 0; i < 5; i++) { const a = Math.PI / 2 + i * 4 * Math.PI / 5; p.push(`${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)} ${i ? 'l' : 'm'}`); } return p.join(' ') + ' h'; };
const fn2 = (c0, c1, n) => `<< /FunctionType 2 /Domain [0 1] /C0 [${c0}] /C1 [${c1}] /N ${n || 1} >>`;
const flate = (b) => zlib.deflateSync(Buffer.from(b));
const hex = (b) => Buffer.from(b).toString('hex');
const HELV = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
const HELVB = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
function grid(label) { return `q 0.85 G 0.4 w ${label || ''} Q`; }
function cellLabel(x, y, s) { return `BT /F0 7 Tf 0.3 g ${x} ${y} Td (${s.replace(/[()\\]/g, '')}) Tj ET`; }

// ---------- images: every bit depth, colour space, filter, alpha form; inline images; transforms ----------
async function images() {
  const N = BTPdf.N, H = (bytes) => new BTPdf.PdfString(Uint8Array.from(bytes), true);
  const doc = BTPdf.createDocument(); doc.addPage(612, 792);
  const W = 48, Hh = 32;
  function pack(vals, bpc, w, h, nc) {
    const rowBytes = Math.ceil(w * nc * bpc / 8), out = new Uint8Array(rowBytes * h);
    for (let y = 0; y < h; y++) {
      let bit = 0;
      for (let i = 0; i < w * nc; i++) {
        const v = vals[y * w * nc + i];
        if (bpc === 16) { out[y * rowBytes + i * 2] = v >> 8; out[y * rowBytes + i * 2 + 1] = v & 255; } else if (bpc === 8) out[y * rowBytes + i] = v;
        else { out[y * rowBytes + (bit >> 3)] |= v << (8 - bpc - (bit & 7)); bit += bpc; }
      }
    }
    return out;
  }
  function samples(w, h, nc, bpc, f) { const m = (1 << bpc) - 1, v = []; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < nc; c++) v.push(Math.round(m * f(x / (w - 1), y / (h - 1), c))); return v; }
  const smooth = (x, y, c) => [x, y, (x + y) / 2, Math.abs(x - y)][c % 4];
  const cases = [];
  function add(name, entries, data, o) {
    o = o || {};
    const d = new Map([['Type', N('XObject')], ['Subtype', N('Image')], ['Width', o.w || W], ['Height', o.h || Hh]]);
    for (const [kk, v] of entries) d.set(kk, v);
    cases.push({ name, ref: doc.add(new BTPdf.PdfStream(d, data)), fill: o.fill });
  }
  const fl = [['Filter', N('FlateDecode')]], fz = (u) => new Uint8Array(zlib.deflateSync(u));
  const bc = (bpc, cs) => [['BitsPerComponent', bpc], ['ColorSpace', cs]];
  for (const bpc of [1, 2, 4, 8, 16]) add('gray' + bpc, [...bc(bpc, N('DeviceGray')), ...fl], fz(pack(samples(W, Hh, 1, bpc, (x, y) => (bpc === 1 ? ((x * 7 + y * 3) % 1 > 0.5 ? 1 : 0) : x)), bpc, W, Hh, 1)));
  for (const bpc of [1, 2, 4, 8, 16]) add('rgb' + bpc, [...bc(bpc, N('DeviceRGB')), ...fl], fz(pack(samples(W, Hh, 3, bpc, smooth), bpc, W, Hh, 3)));
  for (const bpc of [8, 16]) add('cmyk' + bpc, [...bc(bpc, N('DeviceCMYK')), ...fl], fz(pack(samples(W, Hh, 4, bpc, (x, y, c) => [x, y, 1 - x, x * y * 0.6][c]), bpc, W, Hh, 4)));
  add('gray decode', [...bc(8, N('DeviceGray')), ['Decode', [1, 0]], ...fl], fz(pack(samples(W, Hh, 1, 8, (x) => x), 8, W, Hh, 1)));
  add('rgb decode', [...bc(8, N('DeviceRGB')), ['Decode', [1, 0, 0, 1, 1, 0]], ...fl], fz(pack(samples(W, Hh, 3, 8, smooth), 8, W, Hh, 3)));
  const pal16 = []; for (let i = 0; i < 16; i++) pal16.push(i * 16, 255 - i * 16, (i * 73) & 255);
  add('indexed4', [...bc(4, [N('Indexed'), N('DeviceRGB'), 15, H(pal16)]), ...fl], fz(pack(samples(W, Hh, 1, 4, (x, y) => x * 0.7 + y * 0.3), 4, W, Hh, 1)));
  const pal256 = []; for (let i = 0; i < 256; i++) pal256.push(i, (i * 3) & 255, 255 - i);
  const lut = doc.add(new BTPdf.PdfStream(new Map([['Filter', N('FlateDecode')]]), fz(Uint8Array.from(pal256))));
  add('indexed8 lut stream', [...bc(8, [N('Indexed'), N('DeviceRGB'), 255, lut]), ...fl], fz(pack(samples(W, Hh, 1, 8, (x) => x), 8, W, Hh, 1)));
  add('indexed2 cmyk', [...bc(2, [N('Indexed'), N('DeviceCMYK'), 3, H([0, 0, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 0, 255])]), ...fl], fz(pack(samples(W, Hh, 1, 2, (x) => x), 2, W, Hh, 1)));
  add('indexed1 hival1', [...bc(1, [N('Indexed'), N('DeviceRGB'), 1, H([255, 200, 0, 0, 60, 140])]), ...fl], fz(pack(samples(W, Hh, 1, 1, (x, y) => ((x * 6 | 0) + (y * 4 | 0)) % 2), 1, W, Hh, 1)));
  const t2 = new Map([['FunctionType', 2], ['Domain', [0, 1]], ['C0', [0, 0, 0, 0]], ['C1', [0, 0.6, 1, 0]], ['N', 1]]);
  add('separation', [...bc(8, [N('Separation'), N('Orange'), N('DeviceCMYK'), t2]), ...fl], fz(pack(samples(W, Hh, 1, 8, (x) => x), 8, W, Hh, 1)));
  const ps2 = doc.add(new BTPdf.PdfStream(new Map([['FunctionType', 4], ['Domain', [0, 1, 0, 1]], ['Range', [0, 1, 0, 1, 0, 1, 0, 1]]]), Buffer.from('{ 2 copy add 2 div 0 4 1 roll }')));
  add('devicen', [...bc(8, [N('DeviceN'), [N('A'), N('B')], N('DeviceCMYK'), ps2]), ...fl], fz(pack(samples(W, Hh, 2, 8, (x, y, c) => (c ? y : x)), 8, W, Hh, 2)));
  add('lab', [...bc(8, [N('Lab'), new Map([['WhitePoint', [0.9642, 1, 0.8249]], ['Range', [-100, 100, -100, 100]]])]), ...fl], fz(pack(samples(W, Hh, 3, 8, (x, y, c) => [0.4 + 0.6 * x, y, 1 - y][c]), 8, W, Hh, 3)));
  try {
    const icc = fs.readFileSync('/System/Library/ColorSync/Profiles/sRGB Profile.icc');
    const iccRef = doc.add(new BTPdf.PdfStream(new Map([['N', 3], ['Alternate', N('DeviceRGB')], ['Filter', N('FlateDecode')]]), fz(icc)));
    add('icc srgb', [...bc(8, [N('ICCBased'), iccRef]), ...fl], fz(pack(samples(W, Hh, 3, 8, smooth), 8, W, Hh, 3)));
  } catch (e) { /* profile not on this machine */ }
  const sm = (w, h, f, extra) => doc.add(new BTPdf.PdfStream(new Map([['Type', N('XObject')], ['Subtype', N('Image')], ['Width', w], ['Height', h], ['BitsPerComponent', 8], ['ColorSpace', N('DeviceGray')], ['Filter', N('FlateDecode')], ...(extra || [])]), fz(pack(samples(w, h, 1, 8, f), 8, w, h, 1))));
  add('smask', [...bc(8, N('DeviceRGB')), ['SMask', sm(W, Hh, (x, y) => y)], ...fl], fz(pack(samples(W, Hh, 3, 8, smooth), 8, W, Hh, 3)));
  add('smask 2x', [...bc(8, N('DeviceRGB')), ['SMask', sm(W * 2, Hh * 2, (x, y) => ((x * 4 | 0) % 2 ? y : 1 - y))], ...fl], fz(pack(samples(W, Hh, 3, 8, smooth), 8, W, Hh, 3)));
  add('smask matte', [...bc(8, N('DeviceRGB')), ['SMask', sm(W, Hh, (x, y) => y, [['Matte', [1, 1, 1]]])], ...fl], fz(pack(samples(W, Hh, 3, 8, (x, y, c) => 1 - y * (1 - smooth(x, y, c))), 8, W, Hh, 3)));
  add('mask colorkey', [...bc(4, N('DeviceRGB')), ['Mask', [0, 7, 0, 15, 5, 15]], ...fl], fz(pack(samples(W, Hh, 3, 4, smooth), 4, W, Hh, 3)));
  const stencil = doc.add(new BTPdf.PdfStream(new Map([['Type', N('XObject')], ['Subtype', N('Image')], ['Width', W * 2], ['Height', Hh * 2], ['ImageMask', true], ['Filter', N('FlateDecode')]]),
    fz(pack(samples(W * 2, Hh * 2, 1, 1, (x, y) => ((x - 0.5) ** 2 + (y - 0.5) ** 2 < 0.12 ? 0 : 1)), 1, W * 2, Hh * 2, 1))));
  add('mask stencil', [...bc(8, N('DeviceRGB')), ['Mask', stencil], ...fl], fz(pack(samples(W, Hh, 3, 8, smooth), 8, W, Hh, 3)));
  add('imagemask', [['ImageMask', true], ...fl], fz(pack(samples(W, Hh, 1, 1, (x, y) => ((x * 5 | 0) + (y * 3 | 0)) % 2), 1, W, Hh, 1)), { fill: [0, 0, 1] });
  add('imagemask decode', [['ImageMask', true], ['Decode', [1, 0]], ...fl], fz(pack(samples(W, Hh, 1, 1, (x, y) => ((x * 5 | 0) + (y * 3 | 0)) % 2), 1, W, Hh, 1)), { fill: [1, 0, 0] });
  const raw = pack(samples(W, Hh, 3, 8, smooth), 8, W, Hh, 3);
  { // LZW + PNG Up predictor
    const rowB = W * 3, pred = new Uint8Array((rowB + 1) * Hh);
    for (let y = 0; y < Hh; y++) { pred[y * (rowB + 1)] = 2; for (let i = 0; i < rowB; i++) pred[y * (rowB + 1) + 1 + i] = (raw[y * rowB + i] - (y ? raw[(y - 1) * rowB + i] : 0)) & 255; }
    const codes = [256], dict = new Map(); let next = 258, w = '';
    for (const b of pred) { const wc = w + String.fromCharCode(b); if (w === '' || dict.has(wc)) { w = wc; continue; } codes.push(w.length === 1 ? w.charCodeAt(0) : dict.get(w)); if (next < 4000) dict.set(wc, next++); w = String.fromCharCode(b); }
    codes.push(w.length === 1 ? w.charCodeAt(0) : dict.get(w)); codes.push(257);
    let len = 9, acc = 0, nb = 0, tableNext = 258, first = true; const out = [];
    for (const c of codes) {
      acc = acc * Math.pow(2, len) + c; nb += len;
      while (nb >= 8) { const s = Math.pow(2, nb - 8); out.push(Math.floor(acc / s) & 255); acc %= s; nb -= 8; }
      if (c === 256) { len = 9; tableNext = 258; first = true; continue; }
      if (!first) tableNext++; first = false;
      if (tableNext + 1 >= (1 << len) && len < 12) len++;
    }
    if (nb) out.push((acc * Math.pow(2, 8 - nb)) & 255);
    add('lzw predictor', [...bc(8, N('DeviceRGB')), ['Filter', N('LZWDecode')], ['DecodeParms', new Map([['Predictor', 12], ['Colors', 3], ['Columns', W]])]], Uint8Array.from(out));
  }
  { const rl = []; for (let i = 0; i < raw.length; i += 100) { const n = Math.min(100, raw.length - i); rl.push(n - 1, ...raw.subarray(i, i + n)); } rl.push(128);
    add('runlength ahx', [...bc(8, N('DeviceRGB')), ['Filter', [N('ASCIIHexDecode'), N('RunLengthDecode')]]], Buffer.from(Buffer.from(rl).toString('hex') + '>')); }
  { const bits = new Uint8Array(W * Hh); for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) bits[y * W + x] = ((x - 24) ** 2 + (y - 16) ** 2 < 120) || y % 6 === 0 ? 1 : 0;
    add('ccitt g4', [...bc(1, N('DeviceGray')), ['Filter', N('CCITTFaxDecode')], ['DecodeParms', new Map([['K', -1], ['Columns', W], ['Rows', Hh]])]], ccittEncode(bits, W, Hh, { K: -1, eofb: true }));
    add('ccitt g3 blackis1', [...bc(1, N('DeviceGray')), ['Decode', [1, 0]], ['Filter', N('CCITTFaxDecode')], ['DecodeParms', new Map([['K', 0], ['Columns', W], ['BlackIs1', true]])]], ccittEncode(bits, W, Hh, { K: 0, eol: true, eofb: true }));
    add('ccitt g3 2d', [...bc(1, N('DeviceGray')), ['Filter', N('CCITTFaxDecode')], ['DecodeParms', new Map([['K', 2], ['Columns', W], ['Rows', Hh]])]], ccittEncode(bits, W, Hh, { K: 2 }));
    add('ccitt imagemask', [['ImageMask', true], ['Filter', N('CCITTFaxDecode')], ['DecodeParms', new Map([['K', -1], ['Columns', W]])]], ccittEncode(bits, W, Hh, { K: -1 }), { fill: [0, 0.5, 0] }); }
  const g8 = Uint8Array.from(samples(W, Hh, 1, 8, (x, y) => x * 0.8 + y * 0.2)), c3 = Uint8Array.from(samples(W, Hh, 3, 8, smooth));
  const c4 = Uint8Array.from(samples(W, Hh, 4, 8, (x, y, c) => [x, y, 1 - x, x * y * 0.5][c])), c4inv = c4.map((v) => 255 - v);
  add('jpeg gray', [...bc(8, N('DeviceGray')), ['Filter', N('DCTDecode')]], jpegEncode(g8, W, Hh, 1, { q: 1 }));
  add('jpeg rgb', [...bc(8, N('DeviceRGB')), ['Filter', N('DCTDecode')]], jpegEncode(c3, W, Hh, 3, { q: 1, ycc: true, jfif: true }));
  add('jpeg rgb 420', [...bc(8, N('DeviceRGB')), ['Filter', N('DCTDecode')]], jpegEncode(c3, W, Hh, 3, { q: 2, ycc: true, jfif: true, sampling: [[2, 2], [1, 1], [1, 1]] }));
  add('jpeg cmyk', [...bc(8, N('DeviceCMYK')), ['Filter', N('DCTDecode')]], jpegEncode(c4, W, Hh, 4, { q: 1, adobe: 0 }));
  add('jpeg cmyk inverted', [...bc(8, N('DeviceCMYK')), ['Decode', [1, 0, 1, 0, 1, 0, 1, 0]], ['Filter', N('DCTDecode')]], jpegEncode(c4inv, W, Hh, 4, { q: 1, adobe: 0 }));
  add('jpeg ycck', [...bc(8, N('DeviceCMYK')), ['Filter', N('DCTDecode')]], jpegEncode(c4, W, Hh, 4, { q: 1, adobe: 2, ycc: true }));
  add('jpeg + smask', [...bc(8, N('DeviceRGB')), ['Filter', N('DCTDecode')], ['SMask', sm(W, Hh, (x) => 1 - x)]], jpegEncode(c3, W, Hh, 3, { q: 1, ycc: true }));
  let ops = '0.92 g 0 0 612 792 re f\n';
  cases.forEach((c, i) => {
    const x = 16 + (i % 10) * 59, y = 792 - 56 - Math.floor(i / 10) * 50, nmr = doc.useImage(0, { id: c.ref.num });
    ops += `q ${c.fill ? c.fill.join(' ') + ' rg ' : ''}${W} 0 0 ${Hh} ${x} ${y} cm /${nmr} Do Q\n`;
  });
  // transforms of one image: rotated, flipped, skewed; up- and down-scaling
  const img = doc.add(new BTPdf.PdfStream(new Map([['Type', N('XObject')], ['Subtype', N('Image')], ['Width', W], ['Height', Hh], ...bc(8, N('DeviceRGB')), ...fl]), fz(raw)));
  const tiny = doc.add(new BTPdf.PdfStream(new Map([['Type', N('XObject')], ['Subtype', N('Image')], ['Width', 4], ['Height', 4], ...bc(8, N('DeviceRGB'))]), Uint8Array.from(samples(4, 4, 3, 8, smooth))));
  const tinyI = doc.add(new BTPdf.PdfStream(new Map([['Type', N('XObject')], ['Subtype', N('Image')], ['Width', 4], ['Height', 4], ['Interpolate', true], ...bc(8, N('DeviceRGB'))]), Uint8Array.from(samples(4, 4, 3, 8, smooth))));
  const bw = 400, bh = 400, bigData = new Uint8Array(bw * bh * 3);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { const o = (y * bw + x) * 3, v = ((x >> 1) + (y >> 1)) & 1 ? 255 : 0; bigData[o] = v; bigData[o + 1] = (x * 255 / bw) | 0; bigData[o + 2] = 255 - v; }
  const big = doc.add(new BTPdf.PdfStream(new Map([['Type', N('XObject')], ['Subtype', N('Image')], ['Width', bw], ['Height', bh], ...bc(8, N('DeviceRGB')), ...fl]), fz(bigData)));
  const u = (r) => doc.useImage(0, { id: r.num });
  const y0 = 440;
  ops += `q 48 0 0 32 30 ${y0} cm /${u(img)} Do Q\n`;
  ops += `q ${48 * 0.866} ${48 * 0.5} ${-32 * 0.5} ${32 * 0.866} 130 ${y0} cm /${u(img)} Do Q\n`;
  ops += `q -48 0 0 32 250 ${y0} cm /${u(img)} Do Q\n`;
  ops += `q 48 0 0 -32 270 ${y0 + 32} cm /${u(img)} Do Q\n`;
  ops += `q 48 0 16 32 340 ${y0} cm /${u(img)} Do Q\n`;
  ops += `q 0 32 -48 0 470 ${y0} cm /${u(img)} Do Q\n`;
  ops += `q 64 0 0 64 30 ${y0 - 90} cm /${u(tiny)} Do Q q 64 0 0 64 110 ${y0 - 90} cm /${u(tinyI)} Do Q\n`;
  ops += `q 40 0 0 40 200 ${y0 - 90} cm /${u(big)} Do Q q 80 0 0 80 260 ${y0 - 90} cm /${u(big)} Do Q\n`;
  // inline images: abbreviations, filters, Indexed, ImageMask
  const ii = Buffer.from(samples(4, 3, 3, 8, smooth));
  const parts = [Buffer.from(ops + `q 48 0 0 36 30 250 cm BI /W 4 /H 3 /CS /RGB /BPC 8 ID `, 'latin1'), ii, Buffer.from(' EI Q\n', 'latin1')];
  parts.push(Buffer.from(`q 0.8 0 0 rg 48 0 0 36 100 250 cm BI /W 8 /H 6 /IM true /D [1 0] ID `, 'latin1'), Buffer.from([0x81, 0x42, 0x24, 0x18, 0x24, 0x42]), Buffer.from(' EI Q\n', 'latin1'));
  parts.push(Buffer.from(`q 48 0 0 36 170 250 cm BI /W 6 /H 4 /CS /G /BPC 4 /F /AHx ID ${'0f1e2d3c4b5a'.repeat(2)}${'69788796a5b4'.repeat(2)}> EI Q\n`, 'latin1'));
  parts.push(Buffer.from(`q 48 0 0 36 240 250 cm BI /W 4 /H 2 /CS [/I /RGB 3 <ff000000ff000000ffffff00>] /BPC 2 ID `, 'latin1'), Buffer.from([0x1B, 0xE4]), Buffer.from(' EI Q\n', 'latin1'));
  parts.push(Buffer.from(`q 48 0 0 36 310 250 cm BI /W 4 /H 3 /CS /RGB /BPC 8 /F [/AHx /Fl] ID ${hex(flate(ii))}> EI Q\n`, 'latin1'));
  parts.push(Buffer.from(`q 48 0 0 36 380 250 cm BI /W 4 /H 3 /CS /RGB /BPC 8 /F /Fl /DP << /Predictor 15 /Colors 3 /Columns 4 >> ID `, 'latin1'));
  { const pr = []; for (let y = 0; y < 3; y++) { pr.push(1); for (let i = 0; i < 12; i++) pr.push((ii[y * 12 + i] - (i >= 3 ? ii[y * 12 + i - 3] : 0)) & 255); } parts.push(flate(Buffer.from(pr)), Buffer.from(' EI Q\n', 'latin1')); }
  const content = Buffer.concat(parts);
  const pd = doc.getPageDict(0);
  const cref = doc.add(new BTPdf.PdfStream(new Map(), new Uint8Array(content)));
  pd.set('Contents', cref);
  doc.addContent(0, ''); // keeps resources consistent
  pd.set('Contents', cref);
  const bytes = Buffer.from(await doc.save({ compress: false }));
  return { name: 'synth-images', note: 'every image kind: bit depths, Indexed, Separation, DeviceN, Lab, ICC, SMask, Matte, colour-key and stencil masks, ImageMask, LZW/RunLength/AHx, CCITT G3/G4, JPEG gray/RGB/CMYK/YCCK, inline images, transforms', bytes };
}

// ---------- shadings: axial/radial, Extend, Domain, function types 0/2/3/4, colour spaces, patterns, clips ----------
function shadings() {
  const cells = [], shRes = [], patRes = [], objs = {};
  let on = 20;
  const obj = (v) => { objs[on] = v; return `${on++} 0 R`; };
  const sampled = obj({ dict: '/FunctionType 0 /Domain [0 1] /Range [0 1 0 1 0 1 0 1] /Size [4] /BitsPerSample 8', stream: Buffer.from([255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 255]) });
  const ps = obj({ dict: '/FunctionType 4 /Domain [0 1] /Range [0 1]', stream: '{ 1 exch sub dup mul }' });
  const stitch = `<< /FunctionType 3 /Domain [0 1] /Functions [${fn2('1 0 0', '1 1 0')} ${fn2('0 0.6 0', '0 0 1')}] /Bounds [0.5] /Encode [0 1 0 1] >>`;
  const cellAt = (i) => [20 + (i % 4) * 145, 940 - 160 - Math.floor(i / 4) * 152];
  const add = (label, mk) => { const i = cells.length, [x, y] = cellAt(i); cells.push({ label, x, y, ops: mk(x, y, i) }); };
  const sh = (i, d) => { shRes.push(`/Sh${i} ${d}`); return `/Sh${i}`; };
  const pat = (i, d) => { patRes.push(`/P${i} ${d}`); return `/P${i}`; };
  const rect = (x, y) => `${x} ${y} 130 130 re`;
  const ax = (x, y, ext, extra) => `<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [${x + 25} ${y + 65} ${x + 105} ${y + 65}] /Function ${fn2('1 0 0', '0 0 1')} /Extend [${ext}] ${extra || ''} >>`;
  add('axial no extend', (x, y, i) => `q ${rect(x, y)} W n ${sh(i, ax(x, y, 'false false'))} sh Q`);
  add('axial extend', (x, y, i) => `q ${rect(x, y)} W n ${sh(i, ax(x, y, 'true true'))} sh Q`);
  add('axial extend start', (x, y, i) => `q ${rect(x, y)} W n ${sh(i, ax(x, y, 'true false'))} sh Q`);
  add('axial diagonal stitched', (x, y, i) => `q ${rect(x, y)} W n ${sh(i, `<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [${x + 10} ${y + 10} ${x + 120} ${y + 120}] /Function ${stitch} /Extend [true true] >>`)} sh Q`);
  add('radial concentric', (x, y, i) => `q ${rect(x, y)} W n ${sh(i, `<< /ShadingType 3 /ColorSpace /DeviceRGB /Coords [${x + 65} ${y + 65} 10 ${x + 65} ${y + 65} 60] /Function ${fn2('1 1 0', '0.6 0 0.6')} /Extend [true true] >>`)} sh Q`);
  add('radial focal', (x, y, i) => `q ${rect(x, y)} W n ${sh(i, `<< /ShadingType 3 /ColorSpace /DeviceRGB /Coords [${x + 45} ${y + 85} 0 ${x + 65} ${y + 65} 60] /Function ${fn2('1 1 1', '0 0.4 0')} /Extend [false false] >>`)} sh Q`);
  add('radial r0>r1', (x, y, i) => `q ${rect(x, y)} W n ${sh(i, `<< /ShadingType 3 /ColorSpace /DeviceRGB /Coords [${x + 65} ${y + 65} 55 ${x + 65} ${y + 65} 15] /Function ${fn2('0 0 1', '1 1 1')} /Extend [true false] >>`)} sh Q`);
  add('radial cone', (x, y, i) => `q ${rect(x, y)} W n ${sh(i, `<< /ShadingType 3 /ColorSpace /DeviceRGB /Coords [${x + 30} ${y + 30} 10 ${x + 95} ${y + 95} 30] /Function ${fn2('1 0.5 0', '0 0.5 1')} /Extend [false true] >>`)} sh Q`);
  add('pattern matrix star', (x, y, i) => `q /Pattern cs ${pat(i, `<< /PatternType 2 /Matrix [0.7071 0.7071 -0.7071 0.7071 ${x + 65} ${y + 65}] /Shading << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [-50 0 50 0] /Function ${fn2('0 0.7 0', '1 0 1')} /Extend [true true] >> >>`)} scn ${star(x + 65, y + 65, 62)} f Q`);
  add('pattern stroke', (x, y, i) => `q /Pattern CS ${pat(i, `<< /PatternType 2 /Shading << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [${x} ${y} ${x + 130} ${y + 130}] /Function ${fn2('1 0 0', '0 0 0')} /Extend [true true] >> >>`)} SCN 14 w 1 J ${x + 15} ${y + 20} m ${x + 60} ${y + 110} l ${x + 115} ${y + 30} l S Q`);
  add('pattern text', (x, y, i) => `q /Pattern cs ${pat(i, `<< /PatternType 2 /Shading << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [${x} ${y + 40} ${x + 130} ${y + 90}] /Function ${stitch} /Extend [true true] >> >>`)} scn BT /F1 54 Tf ${x + 2} ${y + 45} Td (Grad) Tj ET Q`);
  add('cmyk sampled fn', (x, y, i) => `q ${rect(x, y)} W n ${sh(i, `<< /ShadingType 2 /ColorSpace /DeviceCMYK /Coords [${x} ${y} ${x + 130} ${y}] /Function ${sampled} /Extend [true true] >>`)} sh Q`);
  add('separation', (x, y, i) => `q ${rect(x, y)} W n ${sh(i, `<< /ShadingType 2 /ColorSpace [/Separation /Spot /DeviceCMYK ${fn2('0 0 0 0', '0 0.8 1 0')}] /Coords [${x} ${y} ${x} ${y + 130}] /Function ${fn2('0', '1')} /Extend [true true] >>`)} sh Q`);
  add('gray type4 fn', (x, y, i) => `q ${rect(x, y)} W n ${sh(i, `<< /ShadingType 2 /ColorSpace /DeviceGray /Coords [${x} ${y} ${x + 130} ${y}] /Function ${ps} /Extend [true true] >>`)} sh Q`);
  add('domain .25-.75', (x, y, i) => `q ${rect(x, y)} W n ${sh(i, `<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [${x + 20} ${y} ${x + 110} ${y}] /Domain [0.25 0.75] /Function ${fn2('0 0 0', '0 1 1')} /Extend [true true] >>`)} sh Q`);
  add('background', (x, y, i) => `q /Pattern cs ${pat(i, `<< /PatternType 2 /Shading << /ShadingType 2 /ColorSpace /DeviceRGB /Background [1 0.9 0.6] /Coords [${x + 40} ${y} ${x + 90} ${y}] /Function ${fn2('0 0 1', '1 0 0')} >> >>`)} scn ${rect(x, y)} f Q`);
  add('bbox', (x, y, i) => `q ${rect(x, y)} W n ${sh(i, `<< /ShadingType 3 /ColorSpace /DeviceRGB /BBox [${x + 20} ${y + 20} ${x + 110} ${y + 80}] /Coords [${x + 65} ${y + 65} 0 ${x + 65} ${y + 65} 70] /Function ${fn2('1 1 1', '0 0 0.5')} /Extend [true true] >>`)} sh Q`);
  add('sh in circle clip', (x, y, i) => `q ${circle(x + 65, y + 65, 55)} W n ${sh(i, `<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [${x} ${y + 130} ${x + 130} ${y}] /Function ${stitch} /Extend [true true] >>`)} sh Q`);
  add('sh in text clip', (x, y, i) => `q BT /F1 72 Tf 7 Tr ${x} ${y + 40} Td (Sh) Tj ET ${sh(i, `<< /ShadingType 3 /ColorSpace /DeviceRGB /Coords [${x + 65} ${y + 65} 0 ${x + 65} ${y + 65} 80] /Function ${fn2('1 0 0', '0 0 1')} /Extend [true true] >>`)} sh Q`);
  add('alpha over shading', (x, y, i) => `q ${rect(x, y)} W n ${sh(i, ax(x, y, 'true true'))} sh /GA gs 1 1 1 rg ${x + 20} ${y + 20} 90 90 re f Q`);
  add('scaled ctm shading', (x, y, i) => `q 1 0 0 0.5 ${x} ${y + 30} cm 0 0 130 130 re W n ${sh(i, `<< /ShadingType 3 /ColorSpace /DeviceRGB /Coords [65 65 0 65 65 65] /Function ${fn2('0 1 0', '0 0 0')} /Extend [false false] >>`)} sh Q`);
  let content = '';
  for (const c of cells) content += `q 0.7 G 0.5 w ${c.x - 0.5} ${c.y - 0.5} 131 131 re S Q\n${c.ops}\n${cellLabel(c.x, c.y - 9, c.label)}\n`;
  const res = `/Font << /F0 10 0 R /F1 11 0 R >> /Shading << ${shRes.join(' ')} >> /Pattern << ${patRes.join(' ')} >> /ExtGState << /GA << /ca 0.5 >> >>`;
  return { name: 'synth-shading', note: 'axial/radial shadings: Extend, Domain, focal and cone radials, stitching/sampled/PostScript functions, CMYK/Separation/Gray, shading patterns (matrix, stroke, text), Background, BBox, clips', bytes: onePage(612, 940, content, res, Object.assign({ 10: HELV, 11: HELVB }, objs)) };
}

// ---------- mesh and function-based shadings (types 1, 4, 5, 6, 7) ----------
function meshes() {
  const objs = {};
  const be16 = (v) => [(v >> 8) & 255, v & 255];
  const q = (v, lo, hi) => Math.max(0, Math.min(65535, Math.round((v - lo) / (hi - lo) * 65535)));
  // type 4: two triangles, free-form (flag, x, y, r, g, b)
  const t4 = [];
  for (const [f, x, y, c] of [[0, 30, 600, [255, 0, 0]], [0, 250, 600, [0, 255, 0]], [0, 140, 760, [0, 0, 255]], [1, 250, 760, [255, 255, 0]]]) t4.push(f, ...be16(q(x, 0, 612)), ...be16(q(y, 0, 792)), ...c);
  objs[20] = { dict: '/ShadingType 4 /ColorSpace /DeviceRGB /BitsPerCoordinate 16 /BitsPerComponent 8 /BitsPerFlag 8 /Decode [0 612 0 792 0 1 0 1 0 1]', stream: Buffer.from(t4) };
  // type 5: 3 x 3 lattice
  const t5 = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) { const x = 330 + c * 120 + (r === 1 ? 20 : 0), y = 600 + r * 80; t5.push(...be16(q(x, 0, 612)), ...be16(q(y, 0, 792)), (c * 120) & 255, (r * 120) & 255, 200 - c * 60); }
  objs[21] = { dict: '/ShadingType 5 /ColorSpace /DeviceRGB /BitsPerCoordinate 16 /BitsPerComponent 8 /VerticesPerRow 3 /Decode [0 612 0 792 0 1 0 1 0 1]', stream: Buffer.from(t5) };
  // type 6: one Coons patch (12 points, 4 colours)
  const pts = [[40, 320], [80, 420], [160, 300], [260, 360], [280, 440], [240, 520], [250, 560], [160, 600], [100, 500], [40, 560], [20, 480], [60, 400]];
  const t6 = [0]; for (const [x, y] of pts) t6.push(...be16(q(x, 0, 612)), ...be16(q(y, 0, 792))); t6.push(255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 200, 0);
  objs[22] = { dict: '/ShadingType 6 /ColorSpace /DeviceRGB /BitsPerCoordinate 16 /BitsPerComponent 8 /BitsPerFlag 8 /Decode [0 612 0 792 0 1 0 1 0 1]', stream: Buffer.from(t6) };
  // type 7: one tensor patch (16 points)
  const p7 = [[340, 320], [360, 400], [360, 480], [340, 560], [420, 580], [500, 580], [580, 560], [560, 480], [560, 400], [580, 320], [500, 300], [420, 300], [420, 380], [420, 500], [500, 500], [500, 380]];
  const t7 = [0]; for (const [x, y] of p7) t7.push(...be16(q(x, 0, 612)), ...be16(q(y, 0, 792))); t7.push(0, 128, 255, 255, 255, 255, 255, 0, 128, 0, 0, 0);
  objs[23] = { dict: '/ShadingType 7 /ColorSpace /DeviceRGB /BitsPerCoordinate 16 /BitsPerComponent 8 /BitsPerFlag 8 /Decode [0 612 0 792 0 1 0 1 0 1]', stream: Buffer.from(t7) };
  objs[24] = { dict: '/FunctionType 4 /Domain [0 1 0 1] /Range [0 1 0 1 0 1]', stream: '{ 2 copy mul }' };
  objs[25] = `<< /ShadingType 1 /ColorSpace /DeviceRGB /Domain [0 1 0 1] /Matrix [200 0 0 200 200 60] /Function 24 0 R >>`;
  const content = ['q 0 0 0 RG 0.5 w 20 590 572 180 re S 20 290 572 290 re S 190 50 230 230 re S Q',
    'q 20 590 300 180 re W n /S4 sh Q', 'q 320 590 272 180 re W n /S5 sh Q', 'q 20 290 290 290 re W n /S6 sh Q', 'q 320 290 272 290 re W n /S7 sh Q', 'q 200 60 200 200 re W n /S1 sh Q',
    cellLabel(24, 580, 'type 4 triangles'), cellLabel(324, 580, 'type 5 lattice'), cellLabel(24, 280, 'type 6 Coons'), cellLabel(324, 280, 'type 7 tensor'), cellLabel(194, 40, 'type 1 function')].join('\n');
  return { name: 'synth-mesh', note: 'mesh shadings (free-form, lattice, Coons, tensor) and function-based shading', bytes: onePage(612, 792, content, '/Font << /F0 10 0 R >> /Shading << /S1 25 0 R /S4 20 0 R /S5 21 0 R /S6 22 0 R /S7 23 0 R >>', Object.assign({ 10: HELV }, objs)) };
}

// ---------- tiling patterns ----------
function patterns() {
  const objs = {}, pats = [];
  let on = 20;
  const obj = (v) => { objs[on] = v; return `${on++} 0 R`; };
  const checker = (extra) => obj({ dict: `/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10 /Resources << >> ${extra || ''}`, stream: '1 0.8 0 rg 0 0 5 5 re f 5 5 5 5 re f 0.2 0.2 0.8 rg 5 0 5 5 re f 0 5 5 5 re f' });
  const hatch = (extra) => obj({ dict: `/PatternType 1 /PaintType 2 /TilingType 1 /BBox [0 0 8 8] /XStep 8 /YStep 8 /Resources << >> ${extra || ''}`, stream: '1.2 w 0 0 m 8 8 l S -4 4 m 4 12 l S 4 -4 m 12 4 l S' });
  pats.push(`/C1 ${checker()}`, `/C2 ${checker('/Matrix [1.732 1 -1 1.732 0 0]')}`);
  pats.push(`/C3 ${obj({ dict: '/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 18 /YStep 14 /Resources << >>', stream: '0 0.5 0.3 rg 0 0 10 10 re f' })}`);
  pats.push(`/C4 ${obj({ dict: '/PatternType 1 /PaintType 1 /TilingType 2 /BBox [-5 -5 5 5] /XStep 12 /YStep 12 /Resources << >>', stream: `0.8 0 0.2 rg ${circle(0, 0, 4.5)} f` })}`);
  pats.push(`/U1 ${hatch()}`, `/U2 ${hatch('/Matrix [2 0 0 2 0 0]')}`);
  const inner = checker('/Matrix [0.5 0 0 0.5 0 0]');
  pats.push(`/N1 ${obj({ dict: `/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 30 30] /XStep 30 /YStep 30 /Resources << /Pattern << /In ${inner} >> >>`, stream: '0.9 g 0 0 30 30 re f /Pattern cs /In scn 5 5 20 20 re f' })}`);
  const img = obj({ dict: '/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8', stream: Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0]) });
  pats.push(`/I1 ${obj({ dict: `/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 20 20] /XStep 22 /YStep 22 /Resources << /XObject << /Im ${img} >> >>`, stream: 'q 20 0 0 20 0 0 cm /Im Do Q' })}`);
  pats.push(`/R1 ${obj({ dict: `/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 60 60] /XStep 60 /YStep 60 /Resources << /Shading << /S << /ShadingType 3 /ColorSpace /DeviceRGB /Coords [30 30 0 30 30 30] /Function ${fn2('1 1 1', '0 0.5 0')} >> >> >>`, stream: '0 0 60 60 re W n /S sh' })}`);
  pats.push(`/X1 ${obj({ dict: '/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 16 16] /XStep -16 /YStep 16 /Resources << >>', stream: '0 0 0 rg 0 0 8 16 re f 1 0 0 rg 8 0 8 8 re f' })}`);
  const form = obj({ dict: `/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Matrix [1 0 0 1 0 0] /Resources << /Pattern << /C1 ${objs[20] ? '20 0 R' : ''} >> >>`, stream: '/Pattern cs /C1 scn 0 0 100 100 re f' });
  const stencil = obj({ dict: '/Type /XObject /Subtype /Image /Width 8 /Height 8 /ImageMask true /BitsPerComponent 1 /Decode [1 0]', stream: Buffer.from([0x3C, 0x7E, 0xFF, 0xE7, 0xE7, 0xFF, 0x7E, 0x3C]) });
  const cells = [
    ['coloured', (x, y) => `/Pattern cs /C1 scn ${x} ${y} 130 130 re f`],
    ['matrix rot30 x2', (x, y) => `/Pattern cs /C2 scn ${x} ${y} 130 130 re f`],
    ['steps > bbox', (x, y) => `/Pattern cs /C3 scn ${x} ${y} 130 130 re f`],
    ['tiling type 2 circles', (x, y) => `/Pattern cs /C4 scn ${circle(x + 65, y + 65, 62)} f`],
    ['uncoloured red', (x, y) => `/CSp cs 1 0 0 /U1 scn ${x} ${y} 130 130 re f`],
    ['uncoloured blue x2', (x, y) => `/CSp cs 0 0 1 /U2 scn ${x} ${y} 130 130 re f`],
    ['uncoloured cmyk', (x, y) => `/CSk cs 0 1 1 0 /U1 scn ${x} ${y} 130 130 re f`],
    ['pattern stroke', (x, y) => `/Pattern CS /C1 SCN 16 w ${x + 15} ${y + 15} m ${x + 115} ${y + 115} l ${x + 15} ${y + 115} m ${x + 115} ${y + 15} l S`],
    ['pattern text', (x, y) => `/Pattern cs /C2 scn BT /F1 60 Tf ${x} ${y + 40} Td (Pat) Tj ET`],
    ['pattern in form', (x, y) => `q 1.3 0 0 1.3 ${x} ${y} cm /Fm Do Q`],
    ['nested pattern', (x, y) => `/Pattern cs /N1 scn ${x} ${y} 130 130 re f`],
    ['image cells', (x, y) => `/Pattern cs /I1 scn ${x} ${y} 130 130 re f`],
    ['pattern alpha', (x, y) => `0 0 0 rg ${x + 30} ${y + 30} 70 70 re f /GA gs /Pattern cs /C1 scn ${x} ${y} 130 130 re f`],
    ['shading cells', (x, y) => `/Pattern cs /R1 scn ${x} ${y} 130 130 re f`],
    ['negative xstep', (x, y) => `/Pattern cs /X1 scn ${x} ${y} 130 130 re f`],
    ['stencil + pattern', (x, y) => `/Pattern cs /C2 scn q 130 0 0 130 ${x} ${y} cm /St Do Q`],
  ];
  // the form's /Pattern entry must point at the checker object (first object made above)
  objs[parseInt(form, 10)].dict = objs[parseInt(form, 10)].dict.replace('/C1  >>', '/C1 20 0 R >>');
  let content = '';
  cells.forEach(([label, mk], i) => { const x = 20 + (i % 4) * 145, y = 792 - 165 - Math.floor(i / 4) * 160; content += `q 0.7 G 0.5 w ${x - 0.5} ${y - 0.5} 131 131 re S Q\nq ${mk(x, y)} Q\n${cellLabel(x, y - 9, label)}\n`; });
  const res = `/Font << /F0 10 0 R /F1 11 0 R >> /Pattern << ${pats.join(' ')} >> /ColorSpace << /CSp [/Pattern /DeviceRGB] /CSk [/Pattern /DeviceCMYK] >> /XObject << /Fm ${form} /St ${stencil} >> /ExtGState << /GA << /ca 0.5 >> >>`;
  return { name: 'synth-patterns', note: 'tiling patterns: coloured/uncoloured, matrix, steps, TilingType 2, stroke, text, in forms, nested, images, alpha, shading cells, stencil masks', bytes: onePage(612, 792, content, res, Object.assign({ 10: HELV, 11: HELVB }, objs)) };
}

// ---------- Type3 fonts ----------
function type3() {
  const objs = {
    10: HELV,
    // T1: 1000-unit glyph space; a,b uncoloured (d1), c,d coloured (d0), e uses a form from the font resources, f strokes
    11: '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /a 20 0 R /b 21 0 R /c 22 0 R /d 23 0 R /e 24 0 R /f 25 0 R /space 26 0 R >> ' +
      '/Encoding << /Type /Encoding /Differences [32 /space 97 /a /b /c /d /e /f] >> /FirstChar 32 /LastChar 102 /Widths [500 ' + new Array(64).fill(0).join(' ') + ' 900 900 900 900 900 900] /Resources << /XObject << /G 27 0 R >> >> >>',
    20: { stream: '900 0 0 0 800 800 d1 50 50 700 700 re f' },
    21: { stream: '900 0 0 0 800 800 d1 50 50 m 750 50 l 400 750 l f' },
    22: { stream: '900 0 d0 1 0 0 rg 50 50 350 700 re f 0 0.6 0 rg 450 50 350 700 re f' },
    23: { stream: '900 0 d0 q 700 0 0 700 100 50 cm BI /W 2 /H 2 /CS /RGB /BPC 8 ID \xff\x00\x00\x00\x00\xff\x00\xff\x00\xff\xff\x00 EI Q' },
    24: { stream: '900 0 0 0 800 800 d1 q 7 0 0 7 50 50 cm /G Do Q' },
    25: { stream: '900 0 0 0 800 800 d1 60 w 1 J 100 100 m 700 700 l 100 700 m 700 100 l S' },
    26: { stream: '500 0 0 0 0 0 d1' },
    27: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 100 100]', stream: '0 0 m 100 0 l 50 100 l h f' },
    // T2: 10-unit glyph space with a skewed, flipped-y matrix
    12: '<< /Type /Font /Subtype /Type3 /FontBBox [0 -10 10 0] /FontMatrix [0.1 0 0.03 -0.1 0 0] /CharProcs << /A 30 0 R /B 31 0 R >> ' +
      '/Encoding << /Type /Encoding /Differences [65 /A /B] >> /FirstChar 65 /LastChar 66 /Widths [11 11] >>',
    30: { stream: '11 0 0 -10 10 0 d1 0 0 m 10 0 l 10 -10 l h f' },
    31: { stream: '11 0 0 -10 10 0 d1 1 w 0 0 m 10 -10 l S 5 -5 m 5 -9 l 9 -9 l f' },
  };
  const content = [
    'BT /F0 9 Tf 20 760 Td (T1: d1 square, d1 triangle, d0 coloured, d0 inline image, form glyph, stroked glyph) Tj ET',
    'BT /T1 36 Tf 0 0 1 rg 20 710 Td (abcdef) Tj ET',
    'BT /T1 18 Tf 0.6 0 0.6 rg 20 680 Td (ab cd ef) Tj 150 Tz (ab cd ef) Tj ET',
    'BT /T1 18 Tf 0 0.5 0.5 rg 5 Tc 20 652 Td (abc) Tj 0 Tc 20 Tw (a b c) Tj ET',
    'BT /T1 24 Tf 0.866 0.5 -0.5 0.866 330 640 Tm 0.8 0.3 0 rg (abcf) Tj ET',
    'BT /T1 24 Tf 20 610 Td [(a) -500 (b) 300 (c) -1000 (d)] TJ ET',
    'BT /T1 12 Tf 0 0 0 rg 20 590 Td (aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) Tj ET',
    'BT /T1 6 Tf 20 578 Td (abcdefabcdefabcdefabcdefabcdefabcdef) Tj ET',
    'BT /F0 9 Tf 20 540 Td (T2: 10-unit glyph space, skewed and y-flipped FontMatrix) Tj ET',
    'BT /T2 40 Tf 0.1 0.4 0.1 rg 20 490 Td (ABABAB) Tj ET',
    'q 0.5 0 0 0.5 300 480 cm BT /T2 60 Tf 0.7 0 0 rg 0 0 Td (BA) Tj ET Q',
  ].join('\n');
  return { name: 'synth-type3', note: 'Type3 fonts: d0/d1, inline image and form glyphs, stroked glyphs, Tz/Tc/Tw/TJ, rotated Tm, skewed FontMatrix', bytes: onePage(612, 792, content, '/Font << /F0 10 0 R /T1 11 0 R /T2 12 0 R >>', objs) };
}

// ---------- /Rotate 0, 90, 180, 270 with CropBox offsets ----------
function rotations() {
  const objs = { 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [10 0 R 11 0 R 12 0 R 13 0 R] /Count 4 >>', 5: HELV, 6: HELVB,
    7: { dict: '/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8', stream: Buffer.from([255, 0, 0, 0, 160, 0, 0, 0, 255, 255, 200, 0]) } };
  [0, 90, 180, 270].forEach((rot, i) => {
    const content = [
      '0.95 0.95 1 rg 0 0 400 300 re f',
      '0 0 0 RG 1 w 22 32 356 256 re S',
      '1 0 0 rg 22 32 30 30 re f 0 0.6 0 rg 22 258 30 30 re f 0 0 1 rg 348 258 30 30 re f 1 0.6 0 rg 348 32 30 30 re f',
      `BT /F2 20 Tf 0 0 0 rg 70 240 Td (Rotate ${rot}: top-left text) Tj ET`,
      'BT /F1 12 Tf 70 220 Td (The green square is the top-left of the unrotated page.) Tj ET',
      '0.2 0.2 0.2 rg 200 60 m 230 110 l 212 110 l 212 170 l 188 170 l 188 110 l 170 110 l h f',
      'q 60 0 0 60 270 120 cm /Im Do Q',
      'q 0.5 w [4 2] 0 d 0 0 1 RG 0 0 m 400 300 l S Q',
    ].join('\n');
    objs[20 + i] = { stream: content };
    objs[10 + i] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /CropBox [20 30 380 290] /Rotate ${rot} /Contents ${20 + i} 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> /XObject << /Im 7 0 R >> >> >>`;
  });
  return { name: 'synth-rotate', note: '/Rotate 0/90/180/270 with an offset CropBox', bytes: buildPdf(objs), pages: [1, 2, 3, 4] };
}

// ---------- annotations with appearance streams (reference: the same appearances flattened into the page) ----------
function annotations() {
  const ap = {
    sq: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 100 60]', stream: '0.9 0.3 0.1 rg 0 0 100 60 re f 0 0 0 RG 2 w 3 3 94 54 re S' },
    rot: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 60 100] /Matrix [0 1 -1 0 0 0]', stream: '0.1 0.5 0.9 rg 0 0 60 100 re f 1 1 0 rg 5 5 20 20 re f' },
    on: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 40 40]', stream: '0 0 0 RG 1 w 0.5 0.5 39 39 re S 0 0.5 0 rg 8 20 m 16 8 l 32 34 l 28 37 l 16 16 l 11 24 l h f' },
    off: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 40 40]', stream: '0 0 0 RG 1 w 0.5 0.5 39 39 re S' },
    red: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 100 60]', stream: '1 0 0 rg 0 0 100 60 re f' },
    txt: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 280 60] /Resources << /Font << /Hv 5 0 R >> >>', stream: '1 1 0.8 rg 0 0 280 60 re f 0 0 0 RG 0.5 w 0.25 0.25 279.5 59.5 re S BT /Hv 14 Tf 0 0 0.5 rg 10 35 Td (FreeText appearance) Tj 0 -18 Td (second line, 14 pt Helvetica) Tj ET' },
    off2: { dict: '/Type /XObject /Subtype /Form /BBox [100 100 200 160]', stream: '0.5 0 0.5 rg 100 100 100 60 re f 1 1 1 rg 110 110 20 20 re f' },
    ink: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 150 80]', stream: '0 0.4 0 RG 3 w 1 J 1 j 10 10 m 40 70 l 70 10 l 100 70 l 140 10 l S' },
    scl: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 50 50]', stream: '0 0.7 0.7 rg 0 0 50 50 re f 0 0 0 rg 10 10 30 30 re f' },
  };
  // [rect, apKey, visible, extra annotation keys]
  const list = [
    [[20, 300, 120, 360], 'sq', true, '/Subtype /Square /F 4'],
    [[140, 300, 240, 360], 'rot', true, '/Subtype /Square /F 4'],
    [[260, 310, 300, 350], 'on', true, '/Subtype /Widget /FT /Btn /F 4 /AS /Yes', true],
    [[320, 310, 360, 350], 'off', true, '/Subtype /Widget /FT /Btn /F 4 /AS /Off', true],
    [[380, 300, 480, 360], 'red', false, '/Subtype /Square /F 6'],
    [[500, 300, 600, 360], 'red', false, '/Subtype /Square /F 36'],
    [[20, 200, 300, 260], 'txt', true, '/Subtype /FreeText /F 4 /DA (/Hv 14 Tf 0 g)'],
    [[20, 100, 120, 160], 'off2', true, '/Subtype /Square /F 4'],
    [[140, 90, 290, 170], 'ink', true, '/Subtype /Ink /F 4 /InkList [[150 100 180 160 210 100 240 160 280 100]]'],
    [[320, 100, 420, 200], 'scl', true, '/Subtype /Stamp /F 4'],
    [[440, 100, 540, 160], 'red', false, '/Subtype /Square /F 4 /OC 40 0 R'],
  ];
  const objs = { 5: HELV };
  let n = 50; const apRef = {};
  for (const [key, v] of Object.entries(ap)) { objs[n] = v; apRef[key] = n++; }
  objs[40] = '<< /Type /OCG /Name (Hidden layer) >>';
  const annots = [];
  list.forEach(([r, key, , extra, isWidget]) => {
    const apDict = isWidget ? `<< /N << /Yes ${apRef.on} 0 R /Off ${apRef.off} 0 R >> >>` : `<< /N ${apRef[key]} 0 R >>`;
    objs[n] = `<< /Type /Annot ${extra} /Rect [${r.join(' ')}] /AP ${apDict} >>`; annots.push(`${n++} 0 R`);
  });
  objs[n] = '<< /Type /Annot /Subtype /Link /Rect [440 200 590 260] /Border [0 0 0] /A << /S /URI /URI (https://example.com/) >> >>'; annots.push(`${n++} 0 R`);
  objs[n] = '<< /Type /Annot /Subtype /Popup /Rect [440 200 590 260] /Open true >>'; annots.push(`${n++} 0 R`);
  const bg = '0.85 G 0.5 w 0 0 m 612 400 l S 20 0 m 20 400 l S 0 20 m 612 20 l S\nBT /F1 9 Tf 20 380 Td (Annotations: Square, rotated Matrix, checkbox on/off, Hidden and NoView \\(not drawn\\), FreeText, BBox offset, Ink, Stamp, OC off \\(not drawn\\)) Tj ET';
  const catalog = `/OCProperties << /OCGs [40 0 R] /D << /OFF [40 0 R] >> >> /AcroForm << /Fields [] /DR << /Font << /Hv 5 0 R >> >> >>`;
  const bytes = onePage(612, 400, bg, '/Font << /F1 5 0 R >>', objs, `/Annots [${annots.join(' ')}]`, catalog);
  // reference: each visible appearance drawn by the page content with the spec's mapping (BBox x Matrix fitted to Rect)
  let flat = bg + '\n';
  const fobjs = { 5: HELV }, xres = [];
  let m = 50;
  list.forEach(([r, key, visible, , isWidget]) => {
    if (!visible) return;
    const k2 = isWidget ? (r[0] === 260 ? 'on' : 'off') : key, a = ap[k2];
    fobjs[m] = a; xres.push(`/X${m} ${m} 0 R`);
    const bb = a.dict.match(/\/BBox \[([^\]]+)\]/)[1].split(/\s+/).map(Number), mt = (a.dict.match(/\/Matrix \[([^\]]+)\]/) || [0, '1 0 0 1 0 0'])[1].split(/\s+/).map(Number);
    const pts = [[bb[0], bb[1]], [bb[2], bb[1]], [bb[0], bb[3]], [bb[2], bb[3]]].map(([x, y]) => [mt[0] * x + mt[2] * y + mt[4], mt[1] * x + mt[3] * y + mt[5]]);
    const x0 = Math.min(...pts.map((p) => p[0])), x1 = Math.max(...pts.map((p) => p[0])), y0 = Math.min(...pts.map((p) => p[1])), y1 = Math.max(...pts.map((p) => p[1]));
    const sx = (r[2] - r[0]) / (x1 - x0), sy = (r[3] - r[1]) / (y1 - y0);
    flat += `q ${r[0]} ${r[1]} ${r[2] - r[0]} ${r[3] - r[1]} re W n ${sx} 0 0 ${sy} ${r[0] - x0 * sx} ${r[1] - y0 * sy} cm /X${m} Do Q\n`;
    m++;
  });
  const refBytes = onePage(612, 400, flat, `/Font << /F1 5 0 R >> /XObject << ${xres.join(' ')} >>`, fobjs);
  return { name: 'synth-annots', note: 'annotation appearances (Square, rotated Matrix, checkbox /AS, FreeText, BBox offset, Ink, Stamp); Hidden, NoView, OC-off, Link and Popup not drawn', bytes, refBytes };
}

// ---------- paths: dashes, caps, joins, even-odd, clipping, widths, curves ----------
function paths() {
  const cells = [
    ['dashes', (x, y) => ['0 0 0 RG 3 w', `[6 3] 0 d ${x} ${y + 120} m ${x + 130} ${y + 120} l S`, `[6 3] 3 d ${x} ${y + 108} m ${x + 130} ${y + 108} l S`, `[1 2 3 4] 0 d ${x} ${y + 96} m ${x + 130} ${y + 96} l S`,
      `1 J [0 6] 0 d ${x + 3} ${y + 84} m ${x + 130} ${y + 84} l S`, `0 J [10 4 2 4] 0 d 1 w ${circle(x + 40, y + 40, 32)} S`, `2 J [8 8] 4 d 4 w ${x + 85} ${y + 10} 40 60 re S`].join(' ')],
    ['caps and joins', (x, y) => ['0.2 0.3 0.7 RG 10 w', `0 J 0 j ${x + 10} ${y + 120} m ${x + 60} ${y + 120} l S`, `1 J ${x + 70} ${y + 120} m ${x + 120} ${y + 120} l S`, `2 J ${x + 10} ${y + 96} m ${x + 60} ${y + 96} l S`,
      `0 J 0 j ${x + 10} ${y + 10} m ${x + 30} ${y + 70} l ${x + 50} ${y + 10} l S`, `1 j ${x + 50} ${y + 70} m ${x + 70} ${y + 10} l ${x + 90} ${y + 70} l S`, `2 j ${x + 90} ${y + 10} m ${x + 105} ${y + 70} l ${x + 120} ${y + 10} l S`,
      `0 j 1.5 M 0.8 0.2 0.2 RG 4 w ${x + 70} ${y + 80} m ${x + 95} ${y + 90} l ${x + 70} ${y + 86} l S`].join(' ')],
    ['nonzero vs even-odd', (x, y) => `0.2 0.5 0.9 rg ${star(x + 33, y + 95, 30)} f 0.9 0.4 0.2 rg ${star(x + 98, y + 95, 30)} f* 0.3 0.6 0.3 rg ${circle(x + 33, y + 32, 28)} ${circle(x + 33, y + 32, 14)} f 0.6 0.3 0.6 rg ${circle(x + 98, y + 32, 28)} ${circle(x + 98, y + 32, 14)} f*`],
    ['nested rects', (x, y) => `0 0 0.6 rg ${x + 5} ${y + 5} 120 120 re ${x + 125} ${y + 25} m ${x + 25} ${y + 25} l ${x + 25} ${y + 105} l ${x + 125} ${y + 105} l h f 0.6 0 0 rg ${x + 40} ${y + 40} 50 50 re ${x + 50} ${y + 50} 30 30 re f*`],
    ['rect clip', (x, y) => `q ${x + 20} ${y + 20} 90 90 re W n 0.1 0.6 0.4 rg ${circle(x + 65, y + 65, 65)} f Q 0 0 0 RG 0.5 w ${circle(x + 65, y + 65, 65)} S`],
    ['nested clips', (x, y) => `q ${circle(x + 65, y + 65, 60)} W n ${x} ${y + 40} 130 50 re W n 0.8 0.2 0.5 rg ${x} ${y} 130 130 re f Q`],
    ['even-odd clip', (x, y) => `q ${star(x + 65, y + 65, 62)} W* n 0.95 0.6 0 rg ${x} ${y} 130 130 re f 0 0 0 RG 2 w ${x} ${y} m ${x + 130} ${y + 130} l S Q`],
    ['clip restore', (x, y) => `q ${x} ${y} 40 40 re W n Q 0.4 0.4 0.4 rg ${x + 10} ${y + 10} 110 110 re f q ${x + 30} ${y + 30} 70 70 re W n 1 1 0 rg ${x} ${y} 130 130 re f Q`],
    ['line widths', (x, y) => `0 0 0 RG 0 w ${x} ${y + 125} m ${x + 130} ${y + 125} l S 0.1 w ${x} ${y + 115} m ${x + 130} ${y + 115} l S 0.5 w ${x} ${y + 105} m ${x + 130} ${y + 105} l S 1 w ${x} ${y + 92} m ${x + 130} ${y + 92} l S 4 w ${x} ${y + 76} m ${x + 130} ${y + 76} l S 20 w 0.5 G ${x + 10} ${y + 35} m ${x + 120} ${y + 35} l S`],
    ['curves v y s b b*', (x, y) => `0 0 0 RG 1.5 w ${x + 10} ${y + 120} m ${x + 60} ${y + 130} ${x + 120} ${y + 90} v S ${x + 10} ${y + 90} m ${x + 60} ${y + 60} ${x + 120} ${y + 80} y S 0.9 0.8 0.2 rg ${x + 10} ${y + 10} m ${x + 40} ${y + 70} l ${x + 70} ${y + 10} l b 0.2 0.8 0.8 rg ${x + 70} ${y + 10} m ${x + 130} ${y + 40} l ${x + 70} ${y + 70} l ${x + 130} ${y + 10} l b* ${x + 5} ${y + 75} m ${x + 25} ${y + 75} l ${x + 15} ${y + 85} l s`],
    ['negative rects', (x, y) => `0.3 0.3 0.8 rg ${x + 120} ${y + 120} -50 -50 re f 0.8 0.3 0.3 rg ${x + 10} ${y + 60} 50 -50 re f 0 0 0 RG 2 w ${x + 120} ${y + 10} -40 40 re S`],
    ['skewed stroke', (x, y) => `q 1 0 0.5 0.3 ${x + 10} ${y + 10} cm 0 0 0.5 RG 8 w 0 0 m 100 0 l 50 300 l h S Q`],
    ['dots: zero-length lines', (x, y) => `0 0 0 RG 1 J 12 w ${x + 20} ${y + 100} m ${x + 20} ${y + 100} l S 2 J ${x + 60} ${y + 100} m ${x + 60} ${y + 100} l S 0 J ${x + 100} ${y + 100} m ${x + 100} ${y + 100} l S 1 J 6 w [0 12] 0 d ${x + 10} ${y + 40} m ${x + 120} ${y + 40} l S`],
    ['fill + stroke B B*', (x, y) => `0.95 0.85 0.3 rg 0.4 0.2 0 RG 6 w ${star(x + 35, y + 65, 30)} B ${star(x + 98, y + 65, 30)} B*`],
    ['hairline dashes', (x, y) => `0 0 0 RG 0 w [2 2] 0 d ${x} ${y + 120} m ${x + 130} ${y + 120} l S [] 0 d ${circle(x + 65, y + 55, 50)} S`],
    ['clip by stroke-less path n', (x, y) => `q ${x + 10} ${y + 10} 110 110 re ${x + 40} ${y + 40} 50 50 re W* n 0 0.5 0 rg ${x} ${y} 130 130 re f Q`],
  ];
  let content = '';
  cells.forEach(([label, mk], i) => { const x = 20 + (i % 4) * 145, y = 792 - 165 - Math.floor(i / 4) * 165; content += `q 0.8 G 0.5 w ${x - 0.5} ${y - 0.5} 131 131 re S Q\nq ${mk(x, y)} Q\n${cellLabel(x, y - 9, label)}\n`; });
  return { name: 'synth-paths', note: 'dashes, caps, joins, miter limit, nonzero/even-odd fills and clips, nested clips, line widths and hairlines, v/y/s/b/b*, negative rects, skewed strokes', bytes: onePage(612, 792, content, '/Font << /F0 10 0 R >>', { 10: HELV }) };
}

// ---------- text: render modes, spacing, scaling, rise, TJ, matrices, standard 14 and an embedded TrueType ----------
function text() {
  const objs = {
    10: HELV, 11: HELVB,
    12: '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>',
    13: '<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>',
    14: '<< /Type /Font /Subtype /Type1 /BaseFont /Symbol >>',
    15: '<< /Type /Font /Subtype /Type1 /BaseFont /ZapfDingbats >>',
    16: '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Italic /Encoding /WinAnsiEncoding >>',
  };
  let ttRes = '';
  const ttfPath = '/System/Library/Fonts/Supplemental/Arial Rounded Bold.ttf';
  if (fs.existsSync(ttfPath)) {
    const ttf = fs.readFileSync(ttfPath), FP = require('../../assets/js/pdf-fontprog.js'), prog = FP.parse(new Uint8Array(ttf), 'truetype');
    const widths = [];
    for (let c = 32; c <= 126; c++) { const g = prog.unicodeToGid(c); widths.push(Math.round((g > 0 ? prog.advanceWidth(g) : prog.advanceWidth(0)) * 1000 / prog.unitsPerEm)); }
    objs[17] = `<< /Type /Font /Subtype /TrueType /BaseFont /ArialRoundedMTBold /FirstChar 32 /LastChar 126 /Widths [${widths.join(' ')}] /Encoding /WinAnsiEncoding /FontDescriptor 18 0 R >>`;
    objs[18] = '<< /Type /FontDescriptor /FontName /ArialRoundedMTBold /Flags 32 /FontBBox [-200 -250 1200 950] /ItalicAngle 0 /Ascent 946 /Descent -211 /CapHeight 716 /StemV 120 /FontFile2 19 0 R >>';
    objs[19] = { dict: `/Length1 ${ttf.length} /Filter /FlateDecode`, stream: flate(ttf) };
    ttRes = '/TT 17 0 R';
  }
  const tt = ttRes ? '/TT' : '/F1';
  const L = [];
  const modes = (font, y) => { for (let m = 0; m < 8; m++) L.push(`q BT ${font} 26 Tf ${m} Tr 1 0 0 rg 0 0 0.8 RG 0.8 w ${20 + m * 74} ${y} Td (M${m}) Tj ET ${m >= 4 ? `0 0.6 0 rg ${18 + m * 74} ${y - 6} 3 30 re ${26 + m * 74} ${y - 6} 3 30 re ${34 + m * 74} ${y - 6} 3 30 re ${42 + m * 74} ${y - 6} 3 30 re ${50 + m * 74} ${y - 6} 3 30 re f` : ''} Q`); };
  L.push('BT /F0 8 Tf 20 770 Td (Render modes 0-7 \\(fill red, stroke blue; 4-7 then clip green bars\\): Helvetica-Bold, then embedded TrueType) Tj ET');
  modes('/F1', 740); modes(tt, 700);
  L.push(`BT ${tt} 16 Tf 0 g 20 660 Td (Embedded TrueType: The quick brown fox jumps over the lazy dog 0123456789) Tj ET`);
  L.push('BT /F2 16 Tf 20 636 Td (Times-Roman: Sphinx of black quartz, judge my vow. \\(fi fl\\) \\226 \\227 \\223quotes\\224) Tj ET');
  L.push('BT /F6 16 Tf 20 614 Td (Times-Italic: Pack my box with five dozen liquor jugs.) Tj ET');
  L.push('BT /F3 14 Tf 20 594 Td (Courier-Bold: 0O1lI|{}[]) Tj ET');
  L.push('BT /F4 16 Tf 20 572 Td (abgdpqr \\245 \\326 \\362 \\326) Tj /F5 16 Tf 20 0 Td (\\064\\065\\066 \\154\\155\\156 \\161\\162) Tj ET');
  L.push('BT /F0 12 Tf 20 545 Td 4 Tc (Char spacing 4) Tj 0 Tc 200 0 Td 12 Tw (Word spacing 12 a b c) Tj 0 Tw ET');
  L.push('BT /F0 12 Tf 20 525 Td 50 Tz (Horizontal scale 50) Tj 150 Tz 150 0 Td (Horizontal scale 150) Tj 100 Tz ET');
  L.push('BT /F0 12 Tf 20 503 Td (Rise: base ) Tj 6 Ts (up ) Tj -4 Ts (down ) Tj 0 Ts (base) Tj ET');
  L.push('BT /F0 12 Tf 16 TL 300 503 Td (Leading T*) Tj T* (second line) Tj (third via quote) \' 2 1 (fourth via dquote) " ET');
  L.push('BT /F0 14 Tf 20 470 Td [(W) 120 (A) 80 (V) -300 (E kerning) 1500 (gap)] TJ ET');
  L.push('BT /F1 18 Tf 0.7071 0.7071 -0.7071 0.7071 60 330 Tm 0 0.4 0.8 rg (Rotated 45) Tj ET');
  L.push('BT /F1 18 Tf 1 0 0.35 1 200 400 Tm 0.6 0.2 0 rg (Skewed text) Tj ET');
  L.push('BT /F1 18 Tf -1 0 0 1 560 400 Tm (Mirrored) Tj ET');
  L.push('BT /F1 18 Tf 0 1 -1 0 590 250 Tm (Vertical up) Tj ET');
  L.push('BT /F0 4 Tf 200 360 Td (Tiny 4 pt text: the quick brown fox jumps over the lazy dog.) Tj ET');
  L.push('BT /F0 6 Tf 200 350 Td (Small 6 pt text: the quick brown fox jumps over the lazy dog.) Tj ET');
  L.push('BT /F0 8 Tf 200 338 Td (Small 8 pt text: the quick brown fox jumps over the lazy dog.) Tj ET');
  L.push(`BT ${tt} 110 Tf 0.85 0.85 0.95 rg 0.2 0.2 0.5 RG 1.5 w 2 Tr 150 200 Td (Big) Tj ET`);
  L.push('q /GA gs BT /F1 40 Tf 0 0.5 0 rg 20 120 Td (Alpha 0.5 text) Tj ET Q');
  L.push('q BT /F1 30 Tf 2 0 0 1 20 60 Tm 0.5 0 0.5 rg (Wide Tm) Tj ET Q');
  L.push(`BT ${tt} 10 Tf 0 g 300 120 Td 12 TL (Embedded TrueType at 10 pt, several lines of) Tj T* (ordinary body text to compare glyph shapes,) Tj T* (spacing and weight with the reference.) Tj ET`);
  const res = `/Font << /F0 10 0 R /F1 11 0 R /F2 12 0 R /F3 13 0 R /F4 14 0 R /F5 15 0 R /F6 16 0 R ${ttRes} >> /ExtGState << /GA << /ca 0.5 >> >>`;
  return { name: 'synth-text', note: 'text render modes 0-7 (standard and embedded TrueType), Tc/Tw/Tz/Ts/TL/T*/quote operators, TJ kerning, rotated/skewed/mirrored matrices, standard 14 fonts, tiny and huge text', bytes: onePage(612, 792, L.join('\n'), res, objs) };
}

// ---------- transparency: constant alpha, blend modes, groups, soft masks ----------
function blend() {
  const modes = ['Normal', 'Multiply', 'Screen', 'Overlay', 'Darken', 'Lighten', 'ColorDodge', 'ColorBurn', 'HardLight', 'SoftLight', 'Difference', 'Exclusion', 'Hue', 'Saturation', 'Color', 'Luminosity'];
  const gs = modes.map((m, i) => `/B${i} << /BM /${m} >>`).join(' ');
  let c = '';
  modes.forEach((m, i) => {
    const x = 20 + (i % 4) * 145, y = 792 - 150 - Math.floor(i / 4) * 120;
    c += `q 0.1 0.4 0.9 rg ${x} ${y} 60 90 re f 0.95 0.8 0.1 rg ${x + 60} ${y} 60 90 re f 0.5 g ${x} ${y + 30} 120 30 re f /B${i} gs 0.9 0.2 0.3 rg ${circle(x + 60, y + 45, 38)} f Q ${cellLabel(x, y - 9, m)}\n`;
  });
  const y = 120;
  c += `q 0 0 0 rg 20 ${y} 150 100 re f /A5 gs 1 0 0 rg ${circle(70, y + 50, 40)} f 0 0 1 rg ${circle(120, y + 50, 40)} f Q ${cellLabel(20, y - 9, 'ca 0.5 shapes')}\n`;
  c += `q 0 0 0 rg 200 ${y} 150 100 re f /A5 gs /Grp Do Q ${cellLabel(200, y - 9, 'group drawn at ca 0.5')}\n`;
  c += `q 0.2 0.6 0.2 rg 380 ${y} 150 100 re f /SM gs 0.9 0.1 0.1 rg 380 ${y} 150 100 re f Q ${cellLabel(380, y - 9, 'luminosity soft mask')}\n`;
  c += `q /A3 gs 0 0 0.6 RG 12 w 20 ${y - 60} m 560 ${y - 60} l S 0.6 0 0 RG 300 ${y - 90} m 300 ${y - 30} l S Q ${cellLabel(20, y - 100, 'CA 0.3 strokes')}\n`;
  const objs = {
    10: HELV,
    20: { dict: '/Type /XObject /Subtype /Form /BBox [200 120 350 220] /Group << /S /Transparency >>', stream: `1 0 0 rg ${circle(250, 170, 40)} f 0 0 1 rg ${circle(300, 170, 40)} f` },
    21: { dict: '/Type /XObject /Subtype /Form /BBox [380 120 530 220] /Group << /S /Transparency /CS /DeviceGray >> /Resources << /Shading << /S << /ShadingType 2 /ColorSpace /DeviceGray /Coords [380 0 530 0] /Function << /FunctionType 2 /Domain [0 1] /C0 [0] /C1 [1] /N 1 >> >> >> >>', stream: '/S sh' },
  };
  const res = `/Font << /F0 10 0 R >> /XObject << /Grp 20 0 R >> /ExtGState << ${gs} /A5 << /ca 0.5 /CA 0.5 >> /A3 << /CA 0.3 >> /SM << /SMask << /Type /Mask /S /Luminosity /G 21 0 R >> >> >>`;
  return { name: 'synth-blend', note: '16 blend modes, constant alpha, transparency group with alpha, stroke alpha, luminosity soft mask', bytes: onePage(612, 792, c, res, objs) };
}

// ---------- colour spaces for vector fills ----------
function colors() {
  const objs = { 10: HELV };
  let csRes = '/Sep1 [/Separation /Orange /DeviceCMYK ' + fn2('0 0 0 0', '0 0.6 1 0') + '] /Sep2 [/Separation /Teal /DeviceRGB 20 0 R] /SepAll [/Separation /All /DeviceCMYK ' + fn2('0 0 0 0', '0 0 0 1') + '] /SepNone [/Separation /None /DeviceCMYK ' + fn2('0 0 0 0', '1 0 0 0') + ']' +
    ' /DN [/DeviceN [/Cyan /Spot] /DeviceCMYK 21 0 R] /Lab [/Lab << /WhitePoint [0.9642 1 0.8249] /Range [-128 127 -128 127] >>] /CRGB [/CalRGB << /WhitePoint [0.9505 1 1.089] /Gamma [2.2 2.2 2.2] >>] /CGray [/CalGray << /WhitePoint [0.9505 1 1.089] /Gamma 2.2 >>]' +
    ' /Idx [/Indexed /DeviceRGB 1 <ff0000 00a000>] /Idx2 [/Indexed /DeviceRGB 1 <0000ff ffcc00>] /IdxK [/Indexed /DeviceCMYK 1 <00000000 00ff0000>]';
  objs[20] = { dict: '/FunctionType 4 /Domain [0 1] /Range [0 1 0 1 0 1]', stream: '{ dup 1 exch sub 0 exch 3 1 roll 0.5 mul }' };
  objs[21] = { dict: '/FunctionType 4 /Domain [0 1 0 1] /Range [0 1 0 1 0 1 0 1]', stream: '{ exch 0 3 1 roll 0 }' };
  try {
    const icc = fs.readFileSync('/System/Library/ColorSync/Profiles/sRGB Profile.icc'), gray = fs.readFileSync('/System/Library/ColorSync/Profiles/Generic Gray Gamma 2.2 Profile.icc');
    objs[22] = { dict: '/N 3 /Alternate /DeviceRGB /Filter /FlateDecode', stream: flate(icc) };
    objs[23] = { dict: '/N 1 /Alternate /DeviceGray /Filter /FlateDecode', stream: flate(gray) };
    csRes += ' /ICC3 [/ICCBased 22 0 R] /ICC1 [/ICCBased 23 0 R]';
  } catch (e) { /* no profiles */ }
  const rows = [
    ['DeviceGray', [0, 0.25, 0.5, 0.75, 1].map((v) => `${v} g`)],
    ['DeviceRGB', ['1 0 0 rg', '0 1 0 rg', '0 0 1 rg', '1 1 0 rg', '0.5 0.2 0.8 rg']],
    ['DeviceCMYK', ['1 0 0 0 k', '0 1 0 0 k', '0 0 1 0 k', '0 0 0 1 k', '0.6 0.4 0.4 1 k', '0.2 0.1 0 0 k', '0 0.5 1 0.2 k']],
    ['Separation', ['/Sep1 cs 1 sc', '/Sep1 cs 0.4 sc', '/Sep2 cs 1 scn', '/Sep2 cs 0.3 scn', '/SepAll cs 0.7 scn', '/SepNone cs 1 scn']],
    ['DeviceN', ['/DN cs 1 0 scn', '/DN cs 0 1 scn', '/DN cs 0.5 0.5 scn', '/DN cs 1 1 scn']],
    ['Lab', ['/Lab cs 50 0 0 sc', '/Lab cs 60 70 50 sc', '/Lab cs 70 -60 50 sc', '/Lab cs 40 20 -70 sc', '/Lab cs 95 0 0 sc']],
    ['Cal', ['/CRGB cs 1 0 0 sc', '/CRGB cs 0.5 0.5 0.5 sc', '/CGray cs 0.5 sc', '/CGray cs 0.2 sc']],
    ['ICCBased', ['/ICC3 cs 1 0.5 0 scn', '/ICC3 cs 0.2 0.4 0.6 scn', '/ICC1 cs 0.5 scn', '/ICC1 cs 0.8 scn']],
    ['Indexed', ['/Idx cs 0 sc', '/Idx cs 1 sc', '/Idx2 cs 0 sc', '/Idx2 cs 1 sc', '/IdxK cs 1 sc']],
    ['strokes', ['0 0 1 0 K 6 w', '0 0.8 0 RG 6 w', '/Sep1 CS 1 SCN 6 w', '/Lab CS 50 60 -40 SCN 6 w']],
  ];
  let c = '';
  rows.forEach(([label, cols], r) => {
    const y = 792 - 60 - r * 70;
    c += cellLabel(20, y + 52, label) + '\n';
    cols.forEach((op, i) => {
      const x = 20 + i * 80;
      c += label === 'strokes' ? `q ${op} ${x + 5} ${y + 5} 60 40 re S Q\n` : `q ${op} ${x} ${y} 70 45 re f Q q 0 G 0.3 w ${x} ${y} 70 45 re S Q\n`;
    });
  });
  return { name: 'synth-colors', note: 'vector fills and strokes in Gray/RGB/CMYK, Separation (All, None), DeviceN, Lab, CalRGB/CalGray, ICCBased, Indexed', bytes: onePage(612, 792, c, `/Font << /F0 10 0 R >> /ColorSpace << ${csRes} >>`, objs) };
}

// ---------- very large and very small pages ----------
function large() {
  const W = 14400, Hh = 14400;
  const c = [`0.9 0.95 1 rg 0 0 ${W} ${Hh} re f`, `0.2 0.4 0.8 rg ${circle(7200, 7200, 6000)} f`, `1 1 1 rg ${star(7200, 7200, 5000)} f`, `0 0 0 RG 100 w 400 400 13600 13600 re S`,
    'BT /F1 1600 Tf 0.8 0.1 0.1 rg 1500 1200 Td (200 inches) Tj ET', 'BT /F1 400 Tf 0 g 800 13200 Td (14400 x 14400 pt page) Tj ET'].join('\n');
  return { name: 'synth-large', note: 'largest page (14400 pt): canvas clamping', bytes: onePage(W, Hh, c, '/Font << /F1 10 0 R >>', { 10: HELVB }), scale: 0.04 };
}
function tiny() {
  const c = ['1 0.9 0.6 rg 0 0 4 3 re f', `0.1 0.5 0.2 rg ${circle(1.2, 1.5, 0.9)} f`, '0.8 0 0 RG 0.1 w 2.4 0.4 m 3.6 2.6 l S', 'BT /F1 1 Tf 0 0 1 rg 2.2 1.2 Td (Hi) Tj ET'].join('\n');
  return { name: 'synth-tiny', note: '4 x 3 pt page', bytes: onePage(4, 3, c, '/Font << /F1 10 0 R >>', { 10: HELVB }), scale: 150 };
}
// ---------- encrypted copies (opened with a user password) ----------
async function encrypted(srcBytes, algorithm) {
  const doc = await BTPdf.load(new Uint8Array(srcBytes));
  const bytes = Buffer.from(await doc.save({ encrypt: { userPassword: 'bluetext', ownerPassword: 'owner-secret', algorithm } }));
  return { name: 'synth-encrypted-' + algorithm.toLowerCase().replace(/[^a-z0-9]+/g, ''), note: algorithm + ' encrypted copy of synth-text, user password "bluetext"', bytes, password: 'bluetext' };
}
// ---------- RC4 128-bit (standard security handler R3) with a user password ----------
function rc4Encrypted() {
  const crypto = require('crypto');
  const md5 = (b) => crypto.createHash('md5').update(b).digest();
  const rc4 = (key, data) => {
    const S0 = Array.from({ length: 256 }, (_, i) => i); let j = 0;
    for (let i = 0; i < 256; i++) { j = (j + S0[i] + key[i % key.length]) & 255; const t = S0[i]; S0[i] = S0[j]; S0[j] = t; }
    const out = Buffer.alloc(data.length); let i = 0; j = 0;
    for (let n = 0; n < data.length; n++) { i = (i + 1) & 255; j = (j + S0[i]) & 255; const t = S0[i]; S0[i] = S0[j]; S0[j] = t; out[n] = data[n] ^ S0[(S0[i] + S0[j]) & 255]; }
    return out;
  };
  const PAD = Buffer.from('28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A', 'hex');
  const padPw = (pw) => Buffer.concat([Buffer.from(pw, 'latin1').subarray(0, 32), PAD]).subarray(0, 32);
  const id0 = md5(Buffer.from('bluetext rc4 fixture')), P = -3904, n = 16;
  let h = md5(padPw('owner-secret')); for (let i = 0; i < 50; i++) h = md5(h);
  const okey = h.subarray(0, n); let O = rc4(okey, padPw('bluetext'));
  for (let i = 1; i <= 19; i++) O = rc4(Buffer.from(okey.map((b) => b ^ i)), O);
  const pb = Buffer.alloc(4); pb.writeInt32LE(P);
  let fk = md5(Buffer.concat([padPw('bluetext'), O, pb, id0])); for (let i = 0; i < 50; i++) fk = md5(fk.subarray(0, n));
  fk = fk.subarray(0, n);
  let U = rc4(fk, md5(Buffer.concat([PAD, id0]))); for (let i = 1; i <= 19; i++) U = rc4(Buffer.from(fk.map((b) => b ^ i)), U);
  U = Buffer.concat([U, Buffer.alloc(16, 0)]);
  const objKey = (num) => md5(Buffer.concat([fk, Buffer.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, 0, 0])])).subarray(0, Math.min(n + 5, 16));
  const enc = (num, data) => rc4(objKey(num), Buffer.from(data));
  const img = Buffer.alloc(8 * 8 * 3); for (let i = 0; i < 64; i++) { img[i * 3] = (i * 37) & 255; img[i * 3 + 1] = (i * 11) & 255; img[i * 3 + 2] = 255 - ((i * 23) & 255); }
  const content = ['0.9 0.95 1 rg 36 36 540 720 re f', 'BT /F1 28 Tf 0.1 0.2 0.6 rg 72 700 Td (RC4 128-bit encrypted) Tj ET',
    'BT /F2 12 Tf 0 g 72 670 Td 16 TL (User password: bluetext. Strings, streams, fonts and images are encrypted.) Tj T* (Rendering needs the password to derive the RC4 file key.) Tj ET',
    'q 200 0 0 200 72 380 cm /Im Do Q', '1 0 0 RG 4 w 300 380 m 540 580 l S'].join('\n');
  const objs = {
    1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> /XObject << /Im 7 0 R >> >> >>',
    4: { dict: '', stream: enc(4, content) },
    5: HELVB, 6: HELV,
    7: { dict: '/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceRGB /BitsPerComponent 8', stream: enc(7, img) },
    20: `<< /Filter /Standard /V 2 /R 3 /Length 128 /O <${O.toString('hex')}> /U <${U.toString('hex')}> /P ${P} >>`,
  };
  const bytes = buildPdf(objs, `/Encrypt 20 0 R /ID [<${id0.toString('hex')}> <${id0.toString('hex')}>]`);
  return { name: 'synth-encrypted-rc4', note: 'RC4 128-bit (R3) encrypted, user password "bluetext"', bytes, password: 'bluetext' };
}
// ---------- damaged files: no exception, partial rendering ----------
function broken(srcBytes) {
  const b = Buffer.from(srcBytes);
  const s = b.toString('latin1');
  const x = s.lastIndexOf('startxref');
  const bad = Buffer.from(s.slice(0, x) + 'startxref\n999999\n%%EOF\n', 'latin1'); // wrong xref offset -> object scan
  return { name: 'synth-broken-xref', note: 'startxref points nowhere: object-scan recovery', bytes: bad };
}

// One 400 x 400 pt page exercising many renderer features in a 4 x 4 grid (row 4 = top):
// lines/caps/joins/dashes | nonzero vs even-odd | axial + radial shading patterns | coloured + uncoloured tiling
// text Tz/Ts/Tr       | text clip (Tr 7) + sh    | Type3 glyphs                   | transparency group, ca 0.5
// image (no interp.)  | stencil masks (colour, pattern) | Multiply blend          | rotated text, W* clip
// inline image        | annotation appearance    | sh clipped to a circle         | optional content (one OFF)
function featureGrid() {
  const circle = (cx, cy, r) => { const k = 0.5523 * r; return `${cx + r} ${cy} m ${cx + r} ${cy + k} ${cx + k} ${cy + r} ${cx} ${cy + r} c ${cx - k} ${cy + r} ${cx - r} ${cy + k} ${cx - r} ${cy} c ${cx - r} ${cy - k} ${cx - k} ${cy - r} ${cx} ${cy - r} c ${cx + k} ${cy - r} ${cx + r} ${cy - k} ${cx + r} ${cy} c`; };
  const inline = Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0, 0, 255, 255, 255, 0, 255]);
  const content = Buffer.concat([Buffer.from([
    'q 0.85 G 0.5 w 100 0 m 100 400 l 200 0 m 200 400 l 300 0 m 300 400 l 0 100 m 400 100 l 0 200 m 400 200 l 0 300 m 400 300 l S Q',
    // row 4
    'q 0 0 0 RG 4 w 0 J 10 390 m 90 390 l S 1 J 10 380 m 90 380 l S 2 J 10 370 m 90 370 l S',
    '1 w [6 3] 0 d 0 J 10 360 m 90 360 l S [] 0 d 0 w 10 352 m 90 352 l S',
    '6 w 0 j 10 308 m 25 340 l 40 308 l S 1 j 40 308 m 55 340 l 70 308 l S 2 j 68 308 m 80 340 l 92 308 l S Q',
    'q 0.2 0.5 0.9 rg 125 367 m 112.06 327.2 l 145.92 351.8 l 104.08 351.8 l 137.94 327.2 l h f',
    '0.9 0.4 0.2 rg 175 367 m 162.06 327.2 l 195.92 351.8 l 154.08 351.8 l 187.94 327.2 l h f* Q',
    'q /Pattern cs /P1 scn 205 305 90 30 re f /P2 scn ' + circle(250, 370, 25) + ' f Q',
    'q /Pattern cs /P3 scn 305 340 90 55 re f /CSu cs 0.8 0 0 /P4 scn 305 305 90 30 re f Q',
    // row 3
    'q BT /F1 14 Tf 0 0 0 rg 5 275 Td (Plain) Tj ET BT /F1 14 Tf 150 Tz 5 255 Td (Wide) Tj ET',
    'BT /F1 14 Tf 5 235 Td (Ri) Tj 5 Ts (se) Tj ET BT /F1 16 Tf 1 Tr 0.5 w 0 0 1 RG 5 212 Td (Out) Tj ET',
    'BT /F1 16 Tf 2 Tr 1 0 0 rg 0 0 0 RG 0.5 w 50 212 Td (FS) Tj ET Q',
    'q BT /F1 40 Tf 7 Tr 105 232 Td (CLIP) Tj ET /Sh1 sh Q',
    'q BT /T3 20 Tf 0.9 0.2 0.2 rg 205 240 Td (ABAB) Tj ET Q',
    'q /G1 gs /Fm1 Do Q',
    // row 2
    'q 80 0 0 80 10 110 cm /Im1 Do Q',
    'q 0 0.6 0 rg 40 0 0 40 105 150 cm /Im2 Do Q q /Pattern cs /P3 scn 40 0 0 40 150 110 cm /Im2 Do Q',
    'q 1 1 0 rg ' + circle(235, 150, 20) + ' f /G2 gs 0 1 1 rg ' + circle(262, 150, 20) + ' f Q',
    'q BT /F1 12 Tf 0.866 0.5 -0.5 0.866 305 105 Tm 0 0 0.6 rg (Rotated 30) Tj ET Q',
    'q 330 140 m 390 140 l 390 192 l 330 192 l h 345 155 m 375 155 l 375 177 l 345 177 l h W* n 0.6 0.3 0 rg 300 100 100 100 re f Q',
    // row 1
    'q 60 0 0 60 20 20 cm BI /W 3 /H 2 /CS /RGB /BPC 8 ID ',
  ].join('\n'), 'latin1'), inline, Buffer.from([
    ' EI Q',
    'q ' + circle(250, 50, 40) + ' W n /Sh2 sh Q',
    'q /OC /oc1 BDC 0 0 1 rg 310 10 35 80 re f EMC /OC /oc2 BDC 1 0 0 rg 355 10 35 80 re f EMC Q',
  ].join('\n'), 'latin1')]);
  const im1 = Buffer.from([255, 0, 0, 255, 128, 0, 255, 255, 0, 0, 160, 0, 0, 200, 200, 0, 0, 255, 120, 0, 200, 255, 255, 255, 40, 40, 40, 128, 128, 128,
    200, 200, 200, 255, 0, 255, 0, 0, 0, 90, 60, 30, 30, 90, 60, 60, 30, 90]);
  const im2 = Buffer.from([0x3C, 0x42, 0xA5, 0x81, 0xA5, 0x99, 0x42, 0x3C]);
  const fn = (c0, c1) => `<< /FunctionType 2 /Domain [0 1] /C0 [${c0}] /C1 [${c1}] /N 1 >>`;
  const objs = {
    1: '<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [18 0 R 19 0 R] /D << /OFF [19 0 R] >> >> >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Contents 4 0 R /Annots [20 0 R] /Resources << /Font << /F1 5 0 R /T3 6 0 R >> ' +
      '/Pattern << /P1 9 0 R /P2 10 0 R /P3 11 0 R /P4 12 0 R >> /ColorSpace << /CSu [/Pattern /DeviceRGB] >> /XObject << /Fm1 13 0 R /Im1 14 0 R /Im2 15 0 R >> ' +
      '/Shading << /Sh1 16 0 R /Sh2 17 0 R >> /ExtGState << /G1 22 0 R /G2 23 0 R >> /Properties << /oc1 18 0 R /oc2 19 0 R >> >> >>',
    4: { stream: content },
    5: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    6: '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /sq 7 0 R /tri 8 0 R >> ' +
      '/Encoding << /Type /Encoding /Differences [65 /sq /tri] >> /FirstChar 65 /LastChar 66 /Widths [1100 1100] /Resources << >> >>',
    7: { stream: '1000 0 0 0 1000 1000 d1 100 100 800 800 re f' },
    8: { stream: '1000 0 d0 0 0 1 rg 100 100 m 900 100 l 500 900 l f' },
    9: `<< /PatternType 2 /Shading << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [210 310 290 310] /Function ${fn('1 0 0', '0 0 1')} /Extend [false false] >> >>`,
    10: `<< /PatternType 2 /Shading << /ShadingType 3 /ColorSpace /DeviceRGB /Coords [250 370 0 250 370 25] /Function ${fn('1 1 1', '0 0.6 0')} /Extend [true true] >> >>`,
    11: { dict: '/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10 /Resources << >>', stream: '1 0.8 0 rg 0 0 5 5 re f 5 5 5 5 re f 0.2 0.2 0.8 rg 5 0 5 5 re f 0 5 5 5 re f' },
    12: { dict: '/PatternType 1 /PaintType 2 /TilingType 1 /BBox [0 0 8 8] /XStep 8 /YStep 8 /Resources << >>', stream: '1 w 0 0 m 8 8 l S' },
    13: { dict: '/Type /XObject /Subtype /Form /BBox [300 200 400 300] /Group << /S /Transparency >> /Resources << >>', stream: '1 0 0 rg 310 210 50 50 re f 0 0 1 rg 335 235 50 50 re f' },
    14: { dict: '/Type /XObject /Subtype /Image /Width 4 /Height 4 /ColorSpace /DeviceRGB /BitsPerComponent 8', stream: im1 },
    15: { dict: '/Type /XObject /Subtype /Image /Width 8 /Height 8 /ImageMask true /BitsPerComponent 1 /Decode [1 0]', stream: im2 },
    16: `<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [100 200 200 300] /Function ${fn('1 0.5 0', '0.5 0 1')} /Extend [true true] >>`,
    17: `<< /ShadingType 3 /ColorSpace /DeviceRGB /Coords [250 50 5 250 50 40] /Function ${fn('1 1 0', '1 0 0')} /Extend [true true] >>`,
    18: '<< /Type /OCG /Name (Shown) >>', 19: '<< /Type /OCG /Name (Hidden) >>',
    20: '<< /Type /Annot /Subtype /Square /Rect [110 10 190 90] /F 4 /AP << /N 21 0 R >> >>',
    21: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 80 80] /Resources << >>', stream: '0 0.5 0 RG 4 w 2 2 76 76 re S 0 0.8 0 rg 30 30 20 20 re f' },
    22: '<< /Type /ExtGState /ca 0.5 /CA 0.5 >>', 23: '<< /Type /ExtGState /BM /Multiply >>',
  };
  const parts = [Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1')], offs = {};
  let off = parts[0].length;
  const nums = Object.keys(objs).map(Number).sort((a, b) => a - b);
  for (const n of nums) {
    const o = objs[n]; offs[n] = off;
    const chunk = typeof o === 'string' ? Buffer.from(`${n} 0 obj\n${o}\nendobj\n`, 'latin1')
      : Buffer.concat([Buffer.from(`${n} 0 obj\n<< ${o.dict || ''} /Length ${Buffer.from(o.stream).length} >>\nstream\n`, 'latin1'), Buffer.from(o.stream), Buffer.from('\nendstream\nendobj\n', 'latin1')]);
    parts.push(chunk); off += chunk.length;
  }
  let x = `xref\n0 ${nums[nums.length - 1] + 1}\n0000000000 65535 f \n`;
  for (let n = 1; n <= nums[nums.length - 1]; n++) x += offs[n] != null ? String(offs[n]).padStart(10, '0') + ' 00000 n \n' : '0000000000 00001 f \n';
  parts.push(Buffer.from(x + `trailer\n<< /Size ${nums[nums.length - 1] + 1} /Root 1 0 R >>\nstartxref\n${off}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(parts);
}

module.exports = { buildPdf, onePage, circle, star, fn2, flate, hex, HELV, HELVB, grid, cellLabel, images, shadings, meshes, patterns, type3, rotations, annotations, paths, text, blend, colors, large, tiny, encrypted, rc4Encrypted, broken, featureGrid };
