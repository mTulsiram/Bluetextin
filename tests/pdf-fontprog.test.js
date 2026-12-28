'use strict';
// Tests for assets/js/pdf-fontprog.js (BTFontProg). Synthesized TrueType, CFF (name-keyed and
// CID-keyed) and Type 1 fonts always run; system fonts and PDFs found on macOS are optional and
// skip cleanly when missing.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const F = require('../assets/js/pdf-fontprog.js');

// ---------- helpers ----------
const readIf = (p) => { try { return new Uint8Array(fs.readFileSync(p)); } catch (e) { return null; } };
const be16 = (v) => [(v >> 8) & 255, v & 255];
const be32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const latin = (s) => Array.from(Buffer.from(s, 'latin1'));
const P = (s) => s.split(';').map((t) => t.trim()).filter(Boolean).map((t) => { const a = t.split(/\s+/); return [a[0], ...a.slice(1).map(Number)]; });
const fmtPath = (p) => (p ? p.map((c) => c.map((v) => (typeof v === 'number' ? +v.toFixed(4) : v)).join(' ')).join('; ') : String(p));
function assertPath(actual, expected, msg) {
  if (typeof expected === 'string') expected = P(expected);
  assert.ok(Array.isArray(actual), msg + ': no path');
  const ok = actual.length === expected.length && actual.every((c, i) => c[0] === expected[i][0] && c.length === expected[i].length &&
    c.every((v, k) => k === 0 || Math.abs(v - expected[i][k]) < 1e-6));
  assert.ok(ok, msg + '\n  got:      ' + fmtPath(actual) + '\n  expected: ' + fmtPath(expected));
}
function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
function drawAll(fp, max) {          // every glyph and width call must be safe
  const n = Math.min(fp.numGlyphs, max || 100000);
  let paths = 0;
  for (let g = 0; g < n; g++) {
    const p = fp.glyphPath(g);
    if (p) { paths++; for (const c of p) for (let k = 1; k < c.length; k++) assert.ok(Number.isFinite(c[k])); }
    const w = fp.advanceWidth(g);
    assert.ok(w === null || Number.isFinite(w));
  }
  return paths;
}

// ---------- Type 1 builder ----------
const T1OPS = { hstem: [1], vstem: [3], vmoveto: [4], rlineto: [5], hlineto: [6], vlineto: [7], rrcurveto: [8], closepath: [9],
  callsubr: [10], return: [11], hsbw: [13], endchar: [14], rmoveto: [21], hmoveto: [22], vhcurveto: [30], hvcurveto: [31],
  dotsection: [12, 0], vstem3: [12, 1], hstem3: [12, 2], seac: [12, 6], sbw: [12, 7], div: [12, 12], callothersubr: [12, 16],
  pop: [12, 17], setcurrentpoint: [12, 33] };
function t1num(v) {
  if (v >= -107 && v <= 107) return [v + 139];
  if (v >= 108 && v <= 1131) { v -= 108; return [(v >> 8) + 247, v & 255]; }
  if (v >= -1131 && v <= -108) { v = -v - 108; return [(v >> 8) + 251, v & 255]; }
  return [255, ...be32(v)];
}
function t1cs(src) {
  const out = [];
  for (const t of src.trim().split(/\s+/)) {
    if (/^-?\d+$/.test(t)) out.push(...t1num(+t));
    else if (T1OPS[t]) out.push(...T1OPS[t]);
    else throw new Error('unknown Type 1 operator ' + t);
  }
  return out;
}
function crypt(plain, key) {
  let r = key;
  const out = [];
  for (const p of plain) { const c = (p ^ (r >> 8)) & 255; out.push(c); r = ((c + r) * 52845 + 22719) & 0xffff; }
  return out;
}
const T1_SUBRS = [
  '3 0 callothersubr pop pop setcurrentpoint return',   // 0: end flex
  '0 1 callothersubr return',                           // 1: start flex
  '0 2 callothersubr return',                           // 2: add flex point
  'return',                                             // 3
  '1 3 callothersubr pop callsubr return',              // 4: hint replacement
  '0 40 hstem 0 30 vstem return',                       // 5: hints
  '0 100 rlineto return',                               // 6: drawing subroutine
];
const T1_GLYPHS = {
  '.notdef': '0 500 hsbw endchar',
  space: '0 250 hsbw endchar',
  A: '20 700 hsbw 0 0 rmoveto 300 700 rlineto 300 -700 rlineto closepath endchar',
  acute: '50 400 hsbw 100 600 rmoveto 100 100 rlineto -50 0 rlineto closepath endchar',
  Aacute: '20 700 hsbw 50 150 50 65 194 seac',
  B: '0 600 hsbw 100 0 rmoveto 6 callsubr 1 callsubr 100 0 rmoveto 2 callsubr 0 20 rmoveto 2 callsubr 50 0 rmoveto 2 callsubr ' +
     '50 0 rmoveto 2 callsubr 50 0 rmoveto 2 callsubr 50 0 rmoveto 2 callsubr 0 -20 rmoveto 2 callsubr 50 400 100 0 callsubr ' +
     '0 -100 rlineto closepath endchar',
  C: '10 0 500 0 sbw 0 100 hstem 0 50 vstem 0 100 200 100 300 100 hstem3 dotsection 5 4 callsubr 1000 4 div 0 rmoveto ' +
     '0 100 rlineto 7 8 2 19 callothersubr pop pop rlineto closepath endchar',
  D: '0 70000 hsbw 1200 -1200 rmoveto 100 hlineto 100 vlineto 50 0 50 50 0 50 rrcurveto 30 40 50 60 hvcurveto ' +
     '10 20 30 40 vhcurveto -500 hlineto closepath endchar',
  E: '0 300 hsbw 0 10 20 10 30 10 vstem3 50 hmoveto 60 vmoveto 10 hlineto 20 vlineto closepath 30 hmoveto 5 vlineto 5 hlineto closepath endchar',
};
const T1_EXPECT = {
  '.notdef': '', space: '',
  A: 'M 20 0; L 320 700; L 620 0; Z',
  acute: 'M 150 600; L 250 700; L 200 700; Z',
  Aacute: 'M 20 0; L 320 700; L 620 0; Z; M 270 650; L 370 750; L 320 750; Z',
  B: 'M 100 0; L 100 100; C 200 120 250 120 300 120; C 350 120 400 120 400 100; L 400 0; Z',
  C: 'M 260 0; L 260 100; L 267 108; Z',
  D: 'M 1200 -1200; L 1300 -1200; L 1300 -1100; C 1350 -1100 1400 -1050 1400 -1000; C 1430 -1000 1470 -950 1470 -890; ' +
     'C 1470 -880 1490 -850 1530 -850; L 1030 -850; Z',
  E: 'M 50 60; L 60 60; L 60 80; Z; M 90 80; L 90 85; L 95 85; Z',          // closepath keeps the current point
};
const T1_WIDTHS = { '.notdef': 500, space: 250, A: 700, acute: 400, Aacute: 700, B: 600, C: 500, D: 70000, E: 300 };
// form: 'pdf' (binary eexec), 'hex', 'pfb', 'plain' (no eexec at all)
function buildType1(o) {
  o = o || {};
  const lenIV = o.lenIV === undefined ? 4 : o.lenIV, glyphs = o.glyphs || T1_GLYPHS, subrs = o.subrs || T1_SUBRS;
  const cs = (src) => { const b = t1cs(src); return lenIV < 0 ? b : crypt([0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77].slice(0, lenIV).concat(b), 4330); };
  const clearText = '%!PS-AdobeFont-1.0: TestT1 001.000\n%%Title: TestT1 (mentions eexec in a comment)\n11 dict begin\n' +
    '/FontInfo 2 dict dup begin\n/FullName (Test T1) readonly def\nend readonly def\n/FontName /TestT1 def\n' +
    '/Encoding 256 array\n0 1 255 {1 index exch /.notdef put} for\n' +
    'dup 32 /space put\ndup 65 /A put\ndup 66 /B put\ndup 67/C put\ndup 68 /D put\ndup 193 /Aacute put\ndup 194 /acute put\nreadonly def\n' +
    '/PaintType 0 def\n/FontType 1 def\n/FontMatrix [' + (o.matrix || '0.001 0 0 0.001 0 0') + '] readonly def\n' +
    '/FontBBox {-10 -250 1000 950} readonly def\n' + (o.weights ? '/WeightVector [' + o.weights + '] def\n' : '') +
    'currentdict end\n' + (o.form === 'plain' ? '' : 'currentfile eexec\n');
  const priv = [];
  const str = (s) => { for (const c of latin(s)) priv.push(c); };
  const bin = (b) => { for (const c of b) priv.push(c); };
  str('dup /Private 9 dict dup begin\n/RD{string currentfile exch readstring pop}executeonly def\n/ND{noaccess def}executeonly def\n' +
    '/NP{noaccess put}executeonly def\n' + (lenIV !== 4 ? '/lenIV ' + lenIV + ' def\n' : '') + '/MinFeature{16 16}def\n/password 5839 def\n');
  str('/Subrs ' + subrs.length + ' array\n');
  subrs.forEach((s, i) => { const b = cs(s); str('dup ' + i + ' ' + b.length + ' RD '); bin(b); str(' NP\n'); });
  str('ND\n2 index /CharStrings ' + Object.keys(glyphs).length + ' dict dup begin\n');
  for (const [name, src] of Object.entries(glyphs)) { const b = cs(src); str('/' + name + ' ' + b.length + ' -| '); bin(b); str(' |-\n'); }
  str('end\nend\nreadonly put\nnoaccess put\ndup/FontName get exch definefont pop\nmark currentfile closefile\n');
  const clear = latin(clearText);
  let body = priv;
  if (o.form !== 'plain') {
    body = crypt([0xd5, 0x9b, 0x7a, 0xc8].concat(priv), 55665);
    assert.ok(!body.slice(0, 4).every((c) => /[0-9a-fA-F]/.test(String.fromCharCode(c))), 'binary eexec must not look like hex');
  }
  const trailer = latin('\n' + ('0'.repeat(64) + '\n').repeat(8) + 'cleartomark\n');
  if (o.form === 'pfb') {
    const seg = (t, d) => [0x80, t, d.length & 255, (d.length >> 8) & 255, (d.length >> 16) & 255, (d.length >>> 24) & 255, ...d];
    return { bytes: Uint8Array.from([...seg(1, clear), ...seg(2, body), ...seg(1, trailer), 0x80, 3]) };
  }
  if (o.form === 'hex') body = latin(Buffer.from(body).toString('hex').toUpperCase().replace(/(.{64})/g, '$1\r\n'));
  return { bytes: Uint8Array.from([...clear, ...body, ...trailer]), length1: clear.length, length2: body.length };
}

// ---------- CFF builder ----------
const T2OPS = { hstem: [1], vstem: [3], vmoveto: [4], rlineto: [5], hlineto: [6], vlineto: [7], rrcurveto: [8], callsubr: [10],
  return: [11], endchar: [14], hstemhm: [18], hintmask: [19], cntrmask: [20], rmoveto: [21], hmoveto: [22], vstemhm: [23],
  rcurveline: [24], rlinecurve: [25], vvcurveto: [26], hhcurveto: [27], callgsubr: [29], vhcurveto: [30], hvcurveto: [31],
  and: [12, 3], or: [12, 4], not: [12, 5], abs: [12, 9], add: [12, 10], sub: [12, 11], div: [12, 12], neg: [12, 14], eq: [12, 15],
  drop: [12, 18], put: [12, 20], get: [12, 21], ifelse: [12, 22], mul: [12, 24], sqrt: [12, 26], dup: [12, 27], exch: [12, 28],
  index: [12, 29], roll: [12, 30], hflex: [12, 34], flex: [12, 35], hflex1: [12, 36], flex1: [12, 37] };
function t2num(v) {
  if (Number.isInteger(v)) {
    if (v >= -107 && v <= 107) return [v + 139];
    if (v >= 108 && v <= 1131) { v -= 108; return [(v >> 8) + 247, v & 255]; }
    if (v >= -1131 && v <= -108) { v = -v - 108; return [(v >> 8) + 251, v & 255]; }
    if (v >= -32768 && v <= 32767) return [28, ...be16(v)];
  }
  return [255, ...be32(Math.round(v * 65536))];
}
function t2cs(src) {
  const out = [];
  for (const t of src.trim().split(/\s+/)) {
    if (/^-?\d+(\.\d+)?$/.test(t)) out.push(...t2num(+t));
    else if (t.startsWith('mask:')) out.push(...Buffer.from(t.slice(5), 'hex'));
    else if (T2OPS[t]) out.push(...T2OPS[t]);
    else throw new Error('unknown Type 2 operator ' + t);
  }
  return out;
}
function dictInt(v) {
  if (v >= -107 && v <= 107) return [v + 139];
  if (v >= 108 && v <= 1131) { v -= 108; return [(v >> 8) + 247, v & 255]; }
  if (v >= -1131 && v <= -108) { v = -v - 108; return [(v >> 8) + 251, v & 255]; }
  if (v >= -32768 && v <= 32767) return [28, ...be16(v)];
  return [29, ...be32(v)];
}
const dictOff = (v) => [29, ...be32(v)];                  // fixed size, so offsets can be patched
function dictNum(v) {
  if (Number.isInteger(v)) return dictInt(v);
  const nib = [];
  for (const ch of String(v)) nib.push(ch === '.' ? 0xa : ch === '-' ? 0xe : +ch);
  nib.push(0xf);
  if (nib.length & 1) nib.push(0xf);
  const out = [30];
  for (let i = 0; i < nib.length; i += 2) out.push((nib[i] << 4) | nib[i + 1]);
  return out;
}
function cffIndex(items) {
  if (!items.length) return [0, 0];
  const out = [...be16(items.length), 4];
  let o = 1;
  out.push(...be32(o));
  for (const it of items) { o += it.length; out.push(...be32(o)); }
  for (const it of items) out.push(...it);
  return out;
}
// o: {name, strings, charset: bytes|0|1|2, encoding: bytes|0|1|undefined, charstrings: [src], charstringType, subrs, gsubrs,
//     priv: {dflt, nom}, fontMatrix, cid: {fds: [{priv, subrs, matrix}], fdselect: bytes}}
function buildCFF(o) {
  const enc = (src) => (o.charstringType === 1 ? t1cs(src) : t2cs(src));
  const hdr = [1, 0, 4, 4], nameIdx = cffIndex([latin(o.name || 'TestCFF')]), strIdx = cffIndex((o.strings || []).map(latin));
  const gsubrIdx = cffIndex((o.gsubrs || []).map(enc)), csIdx = cffIndex(o.charstrings.map(enc));
  const privBlock = (pv, subrs) => {
    const sIdx = subrs && subrs.length ? cffIndex(subrs.map(enc)) : null;
    const mk = (so) => { const d = []; if (pv.dflt != null) d.push(...dictInt(pv.dflt), 20); if (pv.nom != null) d.push(...dictInt(pv.nom), 21); if (sIdx) d.push(...dictOff(so), 19); return d; };
    const d = mk(mk(0).length);
    return { size: d.length, all: sIdx ? d.concat(sIdx) : d };
  };
  const topFor = (offs) => {
    const d = [];
    if (o.cid) d.push(...dictInt(391), ...dictInt(392), ...dictInt(0), 12, 30);
    if (o.fontMatrix) { for (const v of o.fontMatrix) d.push(...dictNum(v)); d.push(12, 7); }
    if (o.charstringType) d.push(...dictInt(o.charstringType), 12, 6);
    d.push(...dictInt(-100), ...dictInt(-200), ...dictInt(1000), ...dictInt(900), 5);
    d.push(...dictOff(offs.charset), 15);
    if (offs.encoding != null) d.push(...dictOff(offs.encoding), 16);
    d.push(...dictOff(offs.charstrings), 17);
    if (o.cid) d.push(...dictOff(offs.fdarray), 12, 36, ...dictOff(offs.fdselect), 12, 37);
    else d.push(...dictOff(offs.privSize), ...dictOff(offs.priv), 18);
    return d;
  };
  const top0 = topFor({ charset: 0, encoding: o.encoding == null ? null : 0, charstrings: 0, fdarray: 0, fdselect: 0, privSize: 0, priv: 0 });
  let pos = hdr.length + nameIdx.length + cffIndex([top0]).length + strIdx.length + gsubrIdx.length;
  const offs = {}, tail = [];
  const place = (bytes) => { const at = pos; tail.push(bytes); pos += bytes.length; return at; };
  offs.charset = Array.isArray(o.charset) ? place(o.charset) : (o.charset || 0);
  offs.encoding = Array.isArray(o.encoding) ? place(o.encoding) : (o.encoding == null ? null : o.encoding);
  offs.charstrings = place(csIdx);
  if (o.cid) {
    const blocks = o.cid.fds.map((fd) => privBlock(fd.priv, fd.subrs)), at = blocks.map((bl) => place(bl.all));
    const fdDicts = o.cid.fds.map((fd, i) => {
      const d = [];
      if (fd.matrix) { for (const v of fd.matrix) d.push(...dictNum(v)); d.push(12, 7); }
      d.push(...dictOff(blocks[i].size), ...dictOff(at[i]), 18);
      return d;
    });
    offs.fdarray = place(cffIndex(fdDicts));
    offs.fdselect = place(o.cid.fdselect);
  } else {
    const bl = privBlock(o.priv || {}, o.subrs);
    offs.privSize = bl.size; offs.priv = place(bl.all);
  }
  const top = topFor(offs);
  assert.strictEqual(top.length, top0.length);
  return Uint8Array.from([...hdr, ...nameIdx, ...cffIndex([top]), ...strIdx, ...gsubrIdx, ...tail.flat()]);
}
const CFF_GLYPHS = [
  ['.notdef', 'endchar', '', 500],
  ['space', '-350 endchar', '', 250],
  ['A', '100 20 0 rmoveto 300 700 rlineto 300 -700 rlineto endchar', 'M 20 0; L 320 700; L 620 0; Z', 700],
  ['acute', '-200 150 600 rmoveto 100 100 rlineto -50 0 rlineto endchar', 'M 150 600; L 250 700; L 200 700; Z', 400],
  ['Aacute', '100 120 50 65 194 endchar', 'M 20 0; L 320 700; L 620 0; Z; M 270 650; L 370 750; L 320 750; Z', 700],
  ['B', '0 10 20 10 hstemhm 30 10 40 10 hintmask mask:f0 0 0 rmoveto 100 0 50 50 0 100 rrcurveto 10 20 30 40 hvcurveto ' +
    '50 60 70 80 90 vhcurveto 5 10 20 30 40 hhcurveto 7 11 12 13 14 vvcurveto 10 0 0 10 1 2 3 4 5 6 rlinecurve ' +
    '1 2 3 4 5 6 -20 0 rcurveline endchar',
  'M 0 0; C 100 0 150 50 150 150; C 160 150 180 180 180 220; C 180 270 240 340 320 430; C 330 435 350 465 390 465; ' +
    'C 397 476 409 489 409 503; L 419 503; L 419 513; C 420 515 423 519 428 525; C 429 527 432 531 437 537; L 417 537; Z', 500],
  ['C', '40 50 hmoveto 10 20 30 40 50 60 70 80 90 100 110 120 50 flex 10 20 30 40 50 60 70 hflex 1 2 3 4 5 6 7 8 9 hflex1 ' +
    '1 1 1 1 1 1 1 1 1 1 5 flex1 endchar',
  'M 50 0; C 60 20 90 60 140 120; C 210 200 300 300 410 420; C 420 420 440 450 480 450; C 530 450 590 420 660 420; ' +
    'C 661 422 664 426 669 426; C 675 426 682 434 691 420; C 692 421 693 422 694 423; C 695 424 696 425 691 430; Z', 640],
  ['D', '10 20 rmoveto -107 callsubr -107 callgsubr 3 4 add 10 2 sub rlineto 6 2 div 5 neg rlineto 2 3 mul 9 sqrt rlineto ' +
    '1 2 exch rlineto 5 6 1 index drop rlineto 42 3 put 3 get 0 rlineto 1 2 3 4 ifelse 0 rlineto -3 abs 0 rlineto ' +
    '1 2 3 3 1 roll rlineto 1 0 and 1 0 or rlineto 0 not 0 rlineto 2 dup rlineto endchar',
  'M 10 20; L 110 20; L 110 120; L 117 128; L 120 123; L 126 126; L 128 127; L 133 133; L 175 133; L 176 133; L 179 133; ' +
    'L 182 134; L 182 135; L 183 135; L 185 137; Z', 500],
  ['myglyph', '0.5 0.25 rmoveto 100.5 0 rlineto endchar', 'M 0.5 0.25; L 101 0.25; Z', 500],
  ['E', '1 2 3 4 hstem 5 6 vstem cntrmask mask:e0 hintmask mask:e0 10 vmoveto 20 vlineto 30 hlineto 5 6 7 hlineto 8 9 vlineto endchar',
    'M 0 10; L 0 30; L 30 30; L 35 30; L 35 36; L 42 36; L 42 44; L 51 44; Z', 500],
];
const CFF_SIDS = [1, 34, 125, 171, 35, 36, 37, 391, 38];
function buildNameKeyedCFF(variant) {
  const charset1 = [1, ...[[1, 0], [34, 0], [125, 0], [171, 0], [35, 2], [391, 0], [38, 0]].flatMap(([f, n]) => [...be16(f), n])];
  return buildCFF({
    name: 'TestCFF', strings: ['myglyph'],
    charset: variant === 'alt' ? charset1 : [0, ...CFF_SIDS.flatMap(be16)],                  // format 1 / format 0
    encoding: variant === 'alt' ? [0, 4, 32, 65, 66, 193]                                     // format 0
      : [0x81, 3, 32, 0, 65, 1, 193, 0, 1, 200, ...be16(391)],                               // format 1 + supplement
    charstrings: CFF_GLYPHS.map((g) => g[1]), priv: { dflt: 500, nom: 600 },
    subrs: ['100 0 rlineto return'], gsubrs: ['0 100 rlineto return'],
  });
}
function buildCIDCFF(fdselectFormat) {
  const fdselect = fdselectFormat === 0 ? [0, 0, 0, 0, 1, 1, 1] : [3, ...be16(2), ...be16(0), 0, ...be16(3), 1, ...be16(6)];
  return buildCFF({
    name: 'TestCID', strings: ['Adobe', 'Identity'],
    charset: [2, ...be16(100), ...be16(3), ...be16(5000), ...be16(0)],                       // format 2: gids 1-4 -> 100-103, 5 -> 5000
    charstrings: ['endchar', '10 10 rmoveto -107 callsubr 50 0 rlineto endchar', '200 0 0 rmoveto 100 100 rlineto endchar',
      '0 0 rmoveto -107 callsubr 0 50 rlineto endchar', '30 0 10 hstem 20 10 hintmask mask:c0 5 5 rmoveto 10 hlineto endchar', 'endchar'],
    cid: {
      fds: [{ priv: { dflt: 1000, nom: 0 }, subrs: ['0 100 rlineto return'] },
        { priv: { dflt: 500, nom: 100 }, subrs: ['100 0 rlineto return'], matrix: [0.002, 0, 0, 0.002, 0, 0] }],
      fdselect,
    },
  });
}

// ---------- TrueType builder ----------
function simpleGlyph(contours) {
  const pts = contours.flat(), xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const out = [...be16(contours.length), ...be16(Math.min(...xs)), ...be16(Math.min(...ys)), ...be16(Math.max(...xs)), ...be16(Math.max(...ys))];
  let end = -1;
  for (const c of contours) { end += c.length; out.push(...be16(end)); }
  out.push(0, 2, 0xb0, 0x00);                                       // two bytes of (ignored) instructions
  const flags = [], xb = [], yb = [];
  let px = 0, py = 0;
  for (const [x, y, on] of pts) {
    let f = on ? 1 : 0;
    const dx = x - px, dy = y - py;
    px = x; py = y;
    if (dx === 0) f |= 0x10; else if (Math.abs(dx) < 256) { f |= 0x02 | (dx > 0 ? 0x10 : 0); xb.push(Math.abs(dx)); } else xb.push(...be16(dx));
    if (dy === 0) f |= 0x20; else if (Math.abs(dy) < 256) { f |= 0x04 | (dy > 0 ? 0x20 : 0); yb.push(Math.abs(dy)); } else yb.push(...be16(dy));
    flags.push(f);
  }
  for (let i = 0; i < flags.length;) {                               // REPEAT-compressed flags
    let j = i + 1;
    while (j < flags.length && flags[j] === flags[i]) j++;
    if (j - i > 1) out.push(flags[i] | 8, j - i - 1); else out.push(flags[i]);
    i = j;
  }
  out.push(...xb, ...yb);
  return out;
}
function compositeGlyph(bbox, comps) {
  const out = [...be16(-1), ...bbox.flatMap(be16)];
  comps.forEach((c, i) => {
    let fl = (c.flags || 0) | (i < comps.length - 1 ? 0x20 : 0);
    const xy = !!(fl & 2), words = xy ? (c.a1 < -128 || c.a1 > 127 || c.a2 < -128 || c.a2 > 127) : (c.a1 > 255 || c.a2 > 255);
    if (words) fl |= 1;
    out.push(...be16(fl), ...be16(c.gid));
    if (words) out.push(...be16(c.a1), ...be16(c.a2)); else out.push(c.a1 & 255, c.a2 & 255);
    for (const s of c.scale || []) out.push(...be16(Math.round(s * 16384)));
  });
  return out;
}
const BOX = [[[0, 0, 1], [0, 700, 1], [500, 700, 1], [500, 0, 1]]];
const TT_GLYPHS = [
  // [post name, glyph bytes|null, advance, lsb, expected path]
  ['.notdef', simpleGlyph(BOX), 500, 0, 'M 0 0; L 0 700; L 500 700; L 500 0; Z'],
  ['space', null, 250, 0, ''],
  ['A', simpleGlyph([[[100, 0, 0], [0, 100, 0], [100, 200, 0], [200, 100, 0]], [[300, 0, 1], [310, 0, 1], [320, 0, 1], [330, 0, 1], [330, 10, 1]]]), 400, 0,
    'M 150 50; Q 100 0 50 50; Q 0 100 50 150; Q 100 200 150 150; Q 200 100 150 50; Z; M 300 0; L 310 0; L 320 0; L 330 0; L 330 10; Z'],
  ['myB', simpleGlyph([[[0, 0, 0], [100, 100, 1], [200, 0, 0], [100, -100, 1]]]), 300, 0, 'M 100 -100; Q 0 0 100 100; Q 200 0 100 -100; Z'],
  ['comp1', compositeGlyph([50, -70, 1100, 760], [{ gid: 0, flags: 2, a1: 50, a2: 60 }, { gid: 3, flags: 2 | 8, a1: 1000, a2: -20, scale: [0.5] }]), 1200, 50,
    'M 50 60; L 50 760; L 550 760; L 550 60; Z; M 1050 -70; Q 1000 -20 1050 30; Q 1100 -20 1050 -70; Z'],
  ['comp2', compositeGlyph([-100, 0, 1000, 1400], [{ gid: 0, flags: 2, a1: 0, a2: 0 }, { gid: 0, flags: 0, a1: 2, a2: 0 },
    { gid: 3, flags: 2 | 0x80, a1: 0, a2: 0, scale: [0, 1, -1, 0] }]), 1000, -100,
  'M 0 0; L 0 700; L 500 700; L 500 0; Z; M 500 700; L 500 1400; L 1000 1400; L 1000 700; Z; M 100 100; Q 0 0 -100 100; Q 0 200 100 100; Z'],
  ['comp3', compositeGlyph([0, 0, 100, 100], [{ gid: 7, flags: 2 | 0x200, a1: 0, a2: 0 }]), 200, 999, 'M 30 0; L 30 100; L 130 100; L 130 0; Z'],
  ['shifted', simpleGlyph([[[0, 0, 1], [0, 100, 1], [100, 100, 1], [100, 0, 1]]]), 150, 30, 'M 30 0; L 30 100; L 130 100; L 130 0; Z'],
  ['comp4', compositeGlyph([0, 0, 500, 700], [{ gid: 0, flags: 2, a1: 0, a2: 0 }]), 600, 25, 'M 25 0; L 25 700; L 525 700; L 525 0; Z'],
  ['cyclic', compositeGlyph([0, 0, 10, 10], [{ gid: 9, flags: 2, a1: 0, a2: 0 }]), 100, 0, ''],
  ['badref', compositeGlyph([0, 0, 10, 10], [{ gid: 999, flags: 2, a1: 0, a2: 0 }]), 100, 0, ''],
  ['scaledoff', compositeGlyph([15, 5, 765, 355], [{ gid: 0, flags: 2 | 0x40 | 0x800, a1: 10, a2: 10, scale: [1.5, 0.5] }]), 1100, 15,
    'M 15 5; L 15 355; L 765 355; L 765 5; Z'],
];
function cmapTable() {
  const sub = [];
  const f4 = () => {
    const ends = [0x20, 0x42, 0xffff], starts = [0x20, 0x41, 0xffff], deltas = [(1 - 0x20) & 0xffff, 0, 1], ros = [0, 4, 0], gia = [2, 3];
    const body = [...be16(0), ...be16(6), ...be16(4), ...be16(1), ...be16(2), ...ends.flatMap(be16), 0, 0, ...starts.flatMap(be16),
      ...deltas.flatMap(be16), ...ros.flatMap(be16), ...gia.flatMap(be16)];
    return [...be16(4), ...be16(body.length + 4), ...body];
  };
  const f0 = () => { const a = new Array(256).fill(0); a[0x41] = 2; a[0x42] = 3; return [...be16(0), ...be16(262), ...be16(0), ...a]; };
  const f12 = (fmt, groups) => [...be16(fmt), 0, 0, ...be32(16 + 12 * groups.length), ...be32(0), ...be32(groups.length), ...groups.flat().flatMap(be32)];
  const f6 = () => [...be16(6), ...be16(14), ...be16(0), ...be16(0x41), ...be16(2), ...be16(2), ...be16(3)];
  const f10 = () => [...be16(10), 0, 0, ...be32(24), ...be32(0), ...be32(0x10000), ...be32(2), ...be16(4), ...be16(5)];
  const f14 = () => [...be16(14), ...be32(10), ...be32(0)];
  const f2 = () => {
    const keys = new Array(256).fill(0); keys[0x81] = 8;
    const subs = [...be16(0x41), ...be16(2), ...be16(0), ...be16(10), ...be16(0x40), ...be16(2), ...be16(0), ...be16(6)];
    const body = [...be16(0), ...keys.flatMap(be16), ...subs, ...[2, 3, 6, 7].flatMap(be16)];
    return [...be16(2), ...be16(body.length + 4), ...body];
  };
  const tables = [[0, 3, f4()], [0, 5, f14()], [0, 6, f12(13, [[0x3000, 0x30ff, 5]])], [1, 0, f0()], [1, 1, f6()], [1, 3, f2()], [1, 4, f10()],
    [3, 1, f4()], [3, 10, f12(12, [[0x20, 0x20, 1], [0x41, 0x42, 2], [0x1f600, 0x1f601, 4]])]];
  let off = 4 + 8 * tables.length;
  const recs = [];
  for (const [p, e, d] of tables) { recs.push(...be16(p), ...be16(e), ...be32(off)); sub.push(...d); off += d.length; }
  return [...be16(0), ...be16(tables.length), ...recs, ...sub];
}
function buildTrueType(o) {
  o = o || {};
  const glyf = [], loca = [];
  for (const g of TT_GLYPHS) { loca.push(glyf.length); if (g[1]) { glyf.push(...g[1]); while (glyf.length % 4) glyf.push(0); } }
  loca.push(glyf.length);
  const n = TT_GLYPHS.length, nH = n - 1;                         // the last glyph uses the compressed lsb array
  const longLoca = o.loca !== 'short';
  const head = [...be32(0x10000), ...be32(0x10000), ...be32(0), ...be32(0x5f0f3cf5), ...be16(0), ...be16(o.upm || 1000), ...new Array(16).fill(0),
    ...be16(-100), ...be16(-100), ...be16(1100), ...be16(1400), ...be16(0), ...be16(8), ...be16(2), ...be16(o.lie ? 1 : (longLoca ? 1 : 0)), ...be16(0)];
  const hhea = [...be32(0x10000), ...be16(800), ...be16(-200), ...be16(0), ...new Array(24).fill(0), ...be16(nH)];
  const hmtx = [];
  TT_GLYPHS.forEach((g, i) => { if (i < nH) hmtx.push(...be16(g[2]), ...be16(g[3])); else hmtx.push(...be16(g[3])); });
  const custom = TT_GLYPHS.slice(3).map((g) => g[0]);
  const post = [...be32(0x20000), ...new Array(28).fill(0), ...be16(n), ...be16(0), ...be16(3), ...be16(36), ...custom.map((_, i) => be16(258 + i)).flat(),
    ...custom.flatMap((s) => [s.length, ...latin(s)])];
  const nameStr = Array.from(Buffer.from('TestTT', 'utf16le').swap16());
  const name = [...be16(0), ...be16(1), ...be16(18), ...be16(3), ...be16(1), ...be16(0x409), ...be16(6), ...be16(nameStr.length), ...be16(0), ...nameStr];
  const tables = {
    head, hhea, hmtx, post, name, cmap: cmapTable(), glyf,
    loca: longLoca ? loca.flatMap(be32) : loca.flatMap((v) => be16(v / 2)),
    maxp: [...be32(0x5000), ...be16(n)],
  };
  const tags = Object.keys(tables).sort(), nt = tags.length, dir = [...be32(0x10000), ...be16(nt), ...be16(128), ...be16(3), ...be16(nt * 16 - 128)];
  const body = [];
  for (const t of tags) {
    dir.push(...latin(t), ...be32(0), ...be32(12 + 16 * nt + body.length), ...be32(tables[t].length));
    body.push(...tables[t]);
    while (body.length % 4) body.push(0);
  }
  return Uint8Array.from([...dir, ...body]);
}
function buildTTC(a, b) {                                           // two complete fonts in one collection
  const hdr = 12 + 8, out = [...latin('ttcf'), ...be32(0x10000), ...be32(2), ...be32(hdr), ...be32(hdr + a.length)];
  const rebase = (f, base) => {
    const c = Uint8Array.from(f), n = (c[4] << 8) | c[5];
    for (let i = 0; i < n; i++) { const r = 12 + 16 * i + 8, v = ((c[r] << 24) | (c[r + 1] << 16) | (c[r + 2] << 8) | c[r + 3]) + base; c.set(be32(v), r); }
    return Array.from(c);
  };
  return Uint8Array.from([...out, ...rebase(a, hdr), ...rebase(b, hdr + a.length)]);
}

// ---------- tests: tables and helpers ----------
test('standard tables: CFF strings, encodings, Macintosh names', () => {
  assert.strictEqual(F.STANDARD_STRINGS.length, 391);
  assert.deepStrictEqual([F.STANDARD_STRINGS[0], F.STANDARD_STRINGS[1], F.STANDARD_STRINGS[34], F.STANDARD_STRINGS[171], F.STANDARD_STRINGS[228],
    F.STANDARD_STRINGS[229], F.STANDARD_STRINGS[379], F.STANDARD_STRINGS[390]], ['.notdef', 'space', 'A', 'Aacute', 'zcaron', 'exclamsmall', '001.000', 'Semibold']);
  assert.strictEqual(F.STANDARD_ENCODING.length, 256);
  assert.deepStrictEqual([F.STANDARD_ENCODING[32], F.STANDARD_ENCODING[39], F.STANDARD_ENCODING[65], F.STANDARD_ENCODING[96], F.STANDARD_ENCODING[194],
    F.STANDARD_ENCODING[225], F.STANDARD_ENCODING[251], F.STANDARD_ENCODING[128]], ['space', 'quoteright', 'A', 'quoteleft', 'acute', 'AE', 'germandbls', '']);
  assert.strictEqual(F.EXPERT_ENCODING.length, 256);
  assert.deepStrictEqual([F.EXPERT_ENCODING[33], F.EXPERT_ENCODING[48], F.EXPERT_ENCODING[97], F.EXPERT_ENCODING[201], F.EXPERT_ENCODING[219], F.EXPERT_ENCODING[255]],
    ['exclamsmall', 'zerooldstyle', 'Asmall', 'onesuperior', 'nineinferior', 'Ydieresissmall']);
  assert.strictEqual(F.MAC_GLYPH_NAMES.length, 258);
  assert.deepStrictEqual([F.MAC_GLYPH_NAMES[3], F.MAC_GLYPH_NAMES[36], F.MAC_GLYPH_NAMES[257]], ['space', 'A', 'dcroat']);
});

test('pathBBox, transformPath and detect', () => {
  const p = P('M 0 0; L 10 0; Q 20 5 10 10; C 5 15 0 12 0 10; Z');
  assert.deepStrictEqual(F.pathBBox(p), [0, 0, 20, 15]);
  assert.strictEqual(F.pathBBox([]), null);
  assert.strictEqual(F.pathBBox(null), null);
  assertPath(F.transformPath(p, [2, 0, 0, 3, 1, 1]), 'M 1 1; L 21 1; Q 41 16 21 31; C 11 46 1 37 1 31; Z', 'transform');
  assert.strictEqual(F.detect(buildTrueType()), 'truetype');
  assert.strictEqual(F.detect(buildNameKeyedCFF()), 'cff');
  assert.strictEqual(F.detect(buildType1().bytes), 'type1');
  assert.strictEqual(F.detect(buildType1({ form: 'pfb' }).bytes), 'type1');
  assert.strictEqual(F.detect(Uint8Array.from(latin('OTTO\0\0\0\0'))), 'opentype');
  assert.strictEqual(F.detect(Uint8Array.from(latin('ttcf\0\0\0\0'))), 'ttc');
  assert.strictEqual(F.detect(new Uint8Array(10)), null);
  assert.strictEqual(F.detect(null), null);
});

// ---------- synthesized TrueType ----------
test('TrueType: tables, glyf simple/composite outlines, metrics, post names, name table', () => {
  const fp = F.parse(buildTrueType(), 'truetype');
  assert.ok(fp);
  assert.strictEqual(fp.format, 'truetype');
  assert.strictEqual(fp.unitsPerEm, 1000);
  assert.deepStrictEqual(fp.fontMatrix, [0.001, 0, 0, 0.001, 0, 0]);
  assert.strictEqual(fp.numGlyphs, TT_GLYPHS.length);
  assert.strictEqual(fp.isCIDKeyed, false);
  assert.strictEqual(fp.name, 'TestTT');
  assert.deepStrictEqual(fp.bbox, [-100, -100, 1100, 1400]);
  assert.strictEqual(fp.builtinEncoding, null);
  TT_GLYPHS.forEach((g, gid) => {
    assertPath(fp.glyphPath(gid), g[4], 'glyph ' + g[0]);
    assert.strictEqual(fp.nameForGid(gid), g[0]);
    assert.strictEqual(fp.gidForName(g[0]), gid);
    assert.strictEqual(fp.advanceWidth(gid), gid === TT_GLYPHS.length - 1 ? TT_GLYPHS[gid - 1][2] : g[2], 'advance ' + g[0]);
  });
  assert.ok(fp.warnings.some((w) => /cyclic/.test(w)), 'cyclic composite reported: ' + fp.warnings);
  assert.strictEqual(fp.glyphPath(1).length, 0);                      // blank glyph -> []
  assert.strictEqual(fp.glyphPath(2), fp.glyphPath(2));                // cached
  for (const bad of [-1, 12, 1e9, 1.5, NaN, '2', null, undefined]) { assert.strictEqual(fp.glyphPath(bad), null); assert.strictEqual(fp.advanceWidth(bad), null); }
  assert.strictEqual(fp.gidForName('nope'), -1);
  assert.strictEqual(fp.gidForName(42), -1);
  assert.strictEqual(fp.gidForCid(3), 3);
  assert.strictEqual(fp.gidForCid(12), -1);
  assert.strictEqual(fp.gidForCode(65), -1);
});

test('TrueType: cmap formats 0, 2, 4, 6, 10, 12, 13 (format 14 skipped), unicodeToGid and gidToUnicode', () => {
  const fp = F.parse(buildTrueType(), 'auto');
  assert.deepStrictEqual(fp.cmapTables.map((t) => [t.platformId, t.encodingId, t.format]),
    [[0, 3, 4], [0, 6, 13], [1, 0, 0], [1, 1, 6], [1, 3, 2], [1, 4, 10], [3, 1, 4], [3, 10, 12]]);
  const c = (p, e) => fp.cmap(p, e);
  assert.deepStrictEqual([0x20, 0x41, 0x42, 0x43, 0x1f, 0xffff, 0x10000].map(c(3, 1)), [1, 2, 3, 0, 0, 0, 0]);
  assert.deepStrictEqual([0x20, 0x41, 0x42].map(c(0, 3)), [1, 2, 3]);
  assert.deepStrictEqual([0x41, 0x42, 0x43, 300, -1].map(c(1, 0)), [2, 3, 0, 0, 0]);
  assert.deepStrictEqual([0x40, 0x41, 0x42, 0x43].map(c(1, 1)), [0, 2, 3, 0]);
  assert.deepStrictEqual([0x41, 0x42, 0x8140, 0x8141, 0x8142, 0x81, 0x8240].map(c(1, 3)), [2, 3, 6, 7, 0, 0, 0]);
  assert.deepStrictEqual([0xffff, 0x10000, 0x10001, 0x10002].map(c(1, 4)), [0, 4, 5, 0]);
  assert.deepStrictEqual([0x2fff, 0x3000, 0x3077, 0x30ff, 0x3100].map(c(0, 6)), [0, 5, 5, 5, 0]);
  assert.deepStrictEqual([0x20, 0x41, 0x42, 0x1f600, 0x1f601, 0x1f602].map(c(3, 10)), [1, 2, 3, 4, 5, 0]);
  assert.strictEqual(fp.cmap(0, 5), null);
  assert.strictEqual(fp.cmap(9, 9), null);
  assert.strictEqual(fp.unicodeToGid(0x41), 2);
  assert.strictEqual(fp.unicodeToGid(0x1f601), 5);
  assert.strictEqual(fp.unicodeToGid(0x3050), 5);                     // via (0,6) format 13
  assert.strictEqual(fp.unicodeToGid(0x43), -1);
  assert.strictEqual(fp.unicodeToGid(-5), -1);
  assert.strictEqual(fp.gidToUnicode(2), 0x41);
  assert.strictEqual(fp.gidToUnicode(1), 0x20);
  assert.strictEqual(fp.gidToUnicode(4), 0x1f600);
  assert.strictEqual(fp.gidToUnicode(5), 0x3000);                     // lowest of the many-to-one group
  assert.strictEqual(fp.gidToUnicode(0), undefined);
  assert.strictEqual(fp.gidToUnicode(99), undefined);
});

test('TrueType: short loca, wrong indexToLocFormat, collections (.ttc) and opts.index', () => {
  const short = F.parse(buildTrueType({ loca: 'short' }), 'truetype');
  assertPath(short.glyphPath(4), TT_GLYPHS[4][4], 'short loca');
  const lie = F.parse(buildTrueType({ loca: 'short', lie: true }), 'truetype');
  assertPath(lie.glyphPath(5), TT_GLYPHS[5][4], 'corrected loca format');
  assert.ok(lie.warnings.some((w) => /indexToLocFormat/.test(w)));
  const ttc = buildTTC(buildTrueType(), buildTrueType({ upm: 2048 }));
  assert.strictEqual(F.detect(ttc), 'ttc');
  const a = F.parse(ttc, 'truetype'), b = F.parse(ttc, 'truetype', { index: 1 }), c = F.parse(ttc, 'auto', { index: 7 });
  assert.strictEqual(a.unitsPerEm, 1000);
  assert.strictEqual(b.unitsPerEm, 2048);
  assert.deepStrictEqual(b.fontMatrix, [1 / 2048, 0, 0, 1 / 2048, 0, 0]);
  assertPath(b.glyphPath(5), TT_GLYPHS[5][4], 'ttc font 2');
  assert.strictEqual(c.unitsPerEm, 1000);
  assert.ok(c.warnings.some((w) => /index/.test(w)));
});

// ---------- synthesized CFF ----------
test('CFF (Type1C): charset format 0, Encoding format 1 + supplements, Type 2 operators, seac, widths', () => {
  const bytes = buildNameKeyedCFF();
  const fp = F.parse(bytes, 'cff');
  assert.ok(fp);
  assert.strictEqual(fp.format, 'cff');
  assert.strictEqual(fp.name, 'TestCFF');
  assert.strictEqual(fp.isCIDKeyed, false);
  assert.strictEqual(fp.numGlyphs, CFF_GLYPHS.length);
  assert.strictEqual(fp.unitsPerEm, 1000);
  assert.deepStrictEqual(fp.fontMatrix, [0.001, 0, 0, 0.001, 0, 0]);
  assert.deepStrictEqual(fp.bbox, [-100, -200, 1000, 900]);
  assert.deepStrictEqual(fp.cmapTables, []);
  assert.strictEqual(fp.cmap(3, 1), null);
  assert.strictEqual(fp.unicodeToGid(0x41), -1);
  CFF_GLYPHS.forEach(([name, , path, width], gid) => {
    assert.strictEqual(fp.nameForGid(gid), name);
    assert.strictEqual(fp.gidForName(name), gid);
    assertPath(fp.glyphPath(gid), path, 'CFF glyph ' + name);
    assert.strictEqual(fp.advanceWidth(gid), width, 'width of ' + name);
  });
  const enc = fp.builtinEncoding;
  assert.strictEqual(enc.length, 256);
  assert.deepStrictEqual([enc[32], enc[65], enc[66], enc[193], enc[200], enc[67]], ['space', 'A', 'acute', 'Aacute', 'myglyph', undefined]);
  assert.deepStrictEqual([32, 65, 66, 193, 200, 67, 300, -1].map((c) => fp.gidForCode(c)), [1, 2, 3, 4, 8, -1, -1, -1]);
  assert.strictEqual(fp.gidForCid(2), 2);
  assert.deepStrictEqual(fp.warnings, []);
  const alt = F.parse(buildNameKeyedCFF('alt'), 'cff');                // charset format 1, Encoding format 0
  CFF_GLYPHS.forEach(([name, , path], gid) => { assert.strictEqual(alt.nameForGid(gid), name); assertPath(alt.glyphPath(gid), path, 'alt ' + name); });
  assert.deepStrictEqual([32, 65, 66, 193, 200].map((c) => alt.gidForCode(c)), [1, 2, 3, 4, -1]);
});

test('CFF: predefined Expert / ExpertSubset charsets and subroutine biases 1131 and 32768', () => {
  const expert = F.parse(buildCFF({ name: 'Ex', charset: 1, priv: {}, charstrings: new Array(166).fill('endchar') }), 'cff');
  assert.deepStrictEqual([0, 2, 12, 165].map((g) => expert.nameForGid(g)), ['.notdef', 'exclamsmall', 'comma', 'Ydieresissmall']);
  assert.strictEqual(expert.gidForName('Ydieresissmall'), 165);
  const subset = F.parse(buildCFF({ name: 'ExS', charset: 2, priv: {}, charstrings: new Array(87).fill('endchar') }), 'cff');
  assert.deepStrictEqual([2, 40, 86].map((g) => subset.nameForGid(g)), ['dollaroldstyle', 'ff', 'commainferior']);
  for (const [n, bias] of [[1240, 1131], [33900, 32768]]) {
    const subrs = new Array(n).fill('return');
    subrs[0] = '0 100 rlineto return';
    subrs[n - 1] = '100 0 rlineto return';
    const fp = F.parse(buildCFF({ name: 'Bias', charset: 0, priv: {}, subrs, gsubrs: subrs.slice(0, 3),
      charstrings: ['endchar', '0 0 rmoveto ' + (-bias) + ' callsubr ' + (n - 1 - bias) + ' callsubr -107 callgsubr endchar'] }), 'cff');
    assertPath(fp.glyphPath(1), 'M 0 0; L 0 100; L 100 100; L 100 200; Z', 'bias ' + bias);
  }
});

test('CFF: CharstringType 1, predefined ISOAdobe charset and Standard encoding', () => {
  const bytes = buildCFF({
    name: 'T1InCFF', charset: 0, encoding: 0, charstringType: 1, priv: {}, subrs: ['0 100 rlineto return'],
    charstrings: ['0 500 hsbw endchar', '0 250 hsbw endchar', '20 600 hsbw 0 0 rmoveto 100 0 rlineto 0 callsubr closepath endchar'],
  });
  const fp = F.parse(bytes, 'auto');
  assert.ok(fp);
  assert.deepStrictEqual([0, 1, 2].map((g) => fp.nameForGid(g)), ['.notdef', 'space', 'exclam']);
  assertPath(fp.glyphPath(2), 'M 20 0; L 120 0; L 120 100; Z', 'Type 1 charstring in CFF');
  assert.deepStrictEqual([0, 1, 2].map((g) => fp.advanceWidth(g)), [500, 250, 600]);
  assert.strictEqual(fp.builtinEncoding[33], 'exclam');
  assert.strictEqual(fp.gidForCode(33), 2);
  assert.strictEqual(fp.gidForCode(32), 1);
  assert.strictEqual(fp.gidForCode(65), -1);                           // 'A' is not in the font
});

test('CFF CID-keyed: ROS, charset format 2, FDSelect formats 0 and 3, per-FD Private/Subrs/FontMatrix, hintmask width', () => {
  for (const fmt of [3, 0]) {
    const fp = F.parse(buildCIDCFF(fmt), 'cff');
    assert.ok(fp, 'FDSelect format ' + fmt);
    assert.strictEqual(fp.isCIDKeyed, true);
    assert.strictEqual(fp.numGlyphs, 6);
    assert.deepStrictEqual(fp.fontMatrix, [0.001, 0, 0, 0.001, 0, 0]);
    assert.deepStrictEqual([0, 100, 101, 102, 103, 5000, 1, 99, 104, 4999, 65536].map((c) => fp.gidForCid(c)), [0, 1, 2, 3, 4, 5, -1, -1, -1, -1, -1]);
    assert.strictEqual(fp.nameForGid(1), null);
    assert.strictEqual(fp.gidForName('A'), -1);
    assert.strictEqual(fp.builtinEncoding, null);
    assert.strictEqual(fp.gidForCode(65), -1);
    assertPath(fp.glyphPath(0), '', 'cid 0');
    assertPath(fp.glyphPath(1), 'M 10 10; L 10 110; L 60 110; Z', 'FD 0 local subr');
    assertPath(fp.glyphPath(2), 'M 0 0; L 100 100; Z', 'FD 0 width');
    assertPath(fp.glyphPath(3), 'M 0 0; L 200 0; L 200 100; Z', 'FD 1 subr, mapped through its FontMatrix');
    assertPath(fp.glyphPath(4), 'M 10 10; L 30 10; Z', 'FD 1 hintmask');
    assert.deepStrictEqual([0, 1, 2, 3, 4, 5].map((g) => fp.advanceWidth(g)), [1000, 1000, 200, 1000, 260, 1000]);
  }
});

// ---------- synthesized Type 1 ----------
function checkType1(fp, label) {
  assert.ok(fp, label + ': parsed');
  assert.strictEqual(fp.format, 'type1');
  assert.strictEqual(fp.name, 'TestT1');
  assert.strictEqual(fp.numGlyphs, Object.keys(T1_GLYPHS).length);
  assert.strictEqual(fp.isCIDKeyed, false);
  assert.deepStrictEqual(fp.bbox, [-10, -250, 1000, 950]);
  Object.keys(T1_GLYPHS).forEach((name, gid) => {
    assert.strictEqual(fp.gidForName(name), gid, label + ' ' + name);
    assert.strictEqual(fp.nameForGid(gid), name);
    assertPath(fp.glyphPath(gid), T1_EXPECT[name], label + ' glyph ' + name);
    assert.strictEqual(fp.advanceWidth(gid), T1_WIDTHS[name], label + ' width ' + name);
  });
  const enc = fp.builtinEncoding;
  assert.strictEqual(enc.length, 256);
  assert.deepStrictEqual([enc[32], enc[65], enc[67], enc[193], enc[194], enc[66], enc[0], enc[69]], ['space', 'A', 'C', 'Aacute', 'acute', 'B', undefined, undefined]);
  assert.strictEqual(fp.gidForCode(193), fp.gidForName('Aacute'));
  assert.strictEqual(fp.gidForCode(66), fp.gidForName('B'));
  assert.strictEqual(fp.gidForCode(69), -1);
  assert.strictEqual(fp.gidForCid(3), 3);
  assert.strictEqual(fp.cmap(3, 1), null);
}

test('Type 1: PDF FontFile (binary eexec, Length1/Length2), flex, seac, hint replacement, div, othersubrs, sbw', () => {
  const t = buildType1();
  const fp = F.parse(t.bytes, 'type1', { length1: t.length1, length2: t.length2 });
  checkType1(fp, 'pdf');
  assert.deepStrictEqual(fp.fontMatrix, [0.001, 0, 0, 0.001, 0, 0]);
  assert.strictEqual(fp.unitsPerEm, 1000);
  assert.deepStrictEqual(fp.warnings, []);
  checkType1(F.parse(t.bytes, 'type1', { length1: 5, length2: 3 }), 'wrong Length1');    // hints are only hints
  checkType1(F.parse(t.bytes, 'auto'), 'no Length1');
  checkType1(F.parse(t.bytes, 'truetype'), 'mislabelled kind');
});

test('Type 1: hex eexec, PFB segments, unencrypted program, lenIV 0 and -1, custom FontMatrix', () => {
  const hex = buildType1({ form: 'hex' });
  checkType1(F.parse(hex.bytes, 'type1', { length1: hex.length1, length2: hex.length2 }), 'hex');
  checkType1(F.parse(buildType1({ form: 'pfb' }).bytes, 'type1'), 'pfb');
  const plain = F.parse(buildType1({ form: 'plain' }).bytes, 'type1');
  checkType1(plain, 'plain');
  assert.ok(plain.warnings.some((w) => /clear text/.test(w)));
  checkType1(F.parse(buildType1({ lenIV: 0 }).bytes, 'type1'), 'lenIV 0');
  checkType1(F.parse(buildType1({ lenIV: -1 }).bytes, 'type1'), 'lenIV -1');
  const half = F.parse(buildType1({ matrix: '0.0005 0 0 0.0005 0 0' }).bytes, 'type1');
  assert.deepStrictEqual(half.fontMatrix, [0.0005, 0, 0, 0.0005, 0, 0]);
  assert.strictEqual(half.unitsPerEm, 2000);
  const odd = F.parse(buildType1({ matrix: '0 0 0 0 0 0' }).bytes, 'type1');   // degenerate matrix -> default
  assert.deepStrictEqual(odd.fontMatrix, [0.001, 0, 0, 0.001, 0, 0]);
});

test('Type 1: Multiple Master blend othersubrs (14, 15) use the WeightVector', () => {
  const glyphs = Object.assign({}, T1_GLYPHS, {
    E: '0 500 hsbw 100 40 2 14 callothersubr pop 0 rmoveto 0 100 rlineto 10 20 4 6 4 15 callothersubr pop pop rlineto closepath endchar',
  });
  const fp = F.parse(buildType1({ glyphs, weights: '0.25 0.75' }).bytes, 'type1');
  assertPath(fp.glyphPath(fp.gidForName('E')), 'M 130 0; L 130 100; L 143 124.5; Z', 'blend');
  const single = F.parse(buildType1({ glyphs }).bytes, 'type1');     // no WeightVector: first master
  assertPath(single.glyphPath(single.gidForName('E')), 'M 100 0; L 100 100; L 110 120; Z', 'no weights');
});

// ---------- robustness ----------
test('garbage, empty and truncated input returns null or a safe program, never throws', () => {
  for (const x of [null, undefined, 42, 'abc', {}, [], new Uint8Array(0), new Uint8Array(3), new Uint8Array(4096), Uint8Array.from(latin('%!PS-AdobeFont-1.0\n'))]) {
    assert.strictEqual(F.parse(x, 'auto'), null);
    assert.strictEqual(F.parse(x, 'type1'), null);
  }
  const r = rng(7), noise = new Uint8Array(20000);
  for (let i = 0; i < noise.length; i++) noise[i] = (r() * 256) | 0;
  for (const kind of ['auto', 'truetype', 'opentype', 'cff', 'type1', 'bogus']) assert.strictEqual(F.parse(noise, kind), null);
  const t1 = buildType1();
  const fonts = [['tt', buildTrueType()], ['cff', buildNameKeyedCFF()], ['cid', buildCIDCFF(3)], ['t1', t1.bytes], ['pfb', buildType1({ form: 'pfb' }).bytes]];
  for (const [label, bytes] of fonts) {
    for (let cut = 0; cut < bytes.length; cut += Math.max(1, Math.floor(bytes.length / 37))) {
      const fp = F.parse(bytes.subarray(0, cut), 'auto', { length1: t1.length1 });
      if (fp) { assert.ok(fp.numGlyphs > 0, label); drawAll(fp); }
    }
  }
});

test('fuzzed fonts (random byte corruption) never throw and stay bounded in time', () => {
  const r = rng(12345);
  const fonts = [buildTrueType(), buildNameKeyedCFF(), buildCIDCFF(3), buildType1().bytes, buildType1({ form: 'hex' }).bytes];
  const arial = readIf('/System/Library/Fonts/Supplemental/Arial.ttf');
  if (arial) fonts.push(arial.slice(0, 300000));
  const t0 = Date.now();
  for (const base of fonts) {
    for (let iter = 0; iter < 40; iter++) {
      const b = Uint8Array.from(base), flips = 1 + ((r() * 12) | 0);
      for (let k = 0; k < flips; k++) b[(r() * b.length) | 0] = (r() * 256) | 0;
      const fp = F.parse(b, 'auto');
      if (fp) { drawAll(fp, 400); fp.gidToUnicode(1); fp.unicodeToGid(0x41); fp.gidForName('A'); fp.gidForCid(5); fp.gidForCode(65); }
    }
  }
  assert.ok(Date.now() - t0 < 60000, 'fuzzing took too long');
});

test('subroutine recursion, endless charstrings and huge INDEX counts are capped', () => {
  // a CFF glyph that calls itself through a subroutine, and one with a self-recursive global subr
  const loop = buildCFF({ name: 'Loop', charset: 0, priv: {}, subrs: ['0 10 rlineto -107 callsubr return'], gsubrs: ['-107 callgsubr return'],
    charstrings: ['endchar', '0 0 rmoveto -107 callsubr endchar', '-107 callgsubr endchar'] });
  const fp = F.parse(loop, 'cff');
  assert.ok(fp);
  assert.ok(fp.glyphPath(1).length > 2);                              // bounded by the nesting limit
  assert.deepStrictEqual(fp.glyphPath(2), []);
  assert.ok(fp.warnings.length > 0);
  // a Type 1 glyph whose subr calls itself
  const t1 = F.parse(buildType1({ subrs: T1_SUBRS.concat(['0 5 rlineto 7 callsubr return']),
    glyphs: { '.notdef': '0 500 hsbw 0 0 rmoveto 7 callsubr closepath endchar' } }).bytes, 'type1');
  assert.ok(t1.glyphPath(0).length > 2);
  // INDEX claiming 65535 entries with a tiny buffer
  const bad = buildNameKeyedCFF();
  bad[8] = 0xff; bad[9] = 0xff;
  F.parse(bad, 'cff');
});

// ---------- system fonts (optional) ----------
const ARIAL = '/System/Library/Fonts/Supplemental/Arial.ttf';
test('system TrueType: Arial (cmap, post, composites, metrics, speed)', { skip: !readIf(ARIAL) && 'Arial.ttf not found' }, () => {
  const t0 = Date.now();
  const fp = F.parse(readIf(ARIAL), 'truetype');
  assert.ok(fp);
  assert.strictEqual(fp.format, 'truetype');
  assert.strictEqual(fp.unitsPerEm, 2048);
  assert.ok(fp.numGlyphs > 1000);
  assert.strictEqual(fp.name, 'ArialMT');
  assert.ok(fp.cmapTables.some((t) => t.platformId === 3 && t.encodingId === 1 && t.format === 4));
  const gA = fp.unicodeToGid(0x41);
  assert.ok(gA > 0);
  assert.strictEqual(fp.cmap(3, 1)(0x41), gA);
  assert.strictEqual(fp.gidForName('A'), gA);
  assert.strictEqual(fp.nameForGid(gA), 'A');
  assert.strictEqual(fp.gidToUnicode(gA), 0x41);
  assert.strictEqual(fp.advanceWidth(gA), 1366);
  const bA = F.pathBBox(fp.glyphPath(gA));
  assert.ok(bA[0] > -50 && bA[1] === 0 && bA[2] < 1400 && bA[3] > 1400 && bA[3] < 1500, 'A bbox ' + bA);
  const gAring = fp.unicodeToGid(0xc5), bAr = F.pathBBox(fp.glyphPath(gAring));      // composite: A + ring
  assert.ok(bAr[3] > bA[3] + 200 && bAr[0] === bA[0], 'Aring bbox ' + bAr);
  assert.ok(fp.glyphPath(gAring).filter((c) => c[0] === 'M').length >= 4);
  assert.deepStrictEqual(fp.glyphPath(fp.unicodeToGid(0x20)), []);
  let n = 0;
  for (let g = 0; g < fp.numGlyphs; g++) if (fp.glyphPath(g)) n++;
  assert.strictEqual(n, fp.numGlyphs);
  assert.ok(Date.now() - t0 < 3000, 'Arial: all glyphs took ' + (Date.now() - t0) + ' ms');
});

test('system collections (.ttc): Helvetica / Times index selection', { skip: !readIf('/System/Library/Fonts/Helvetica.ttc') && 'Helvetica.ttc not found' }, () => {
  const b = readIf('/System/Library/Fonts/Helvetica.ttc');
  const reg = F.parse(b, 'auto', { index: 0 }), bold = F.parse(b, 'auto', { index: 1 });
  assert.ok(reg && bold);
  assert.notStrictEqual(reg.name, bold.name);
  const a1 = reg.advanceWidth(reg.unicodeToGid(0x41)), a2 = bold.advanceWidth(bold.unicodeToGid(0x41));
  assert.ok(a1 > 0 && a2 > 0 && a1 !== a2);
  assert.ok(F.pathBBox(bold.glyphPath(bold.unicodeToGid(0x48)))[3] > 1000);
});

const STIX = '/System/Library/Fonts/Supplemental/STIXGeneral.otf';
test('system OpenType CFF: STIXGeneral (charset names, hmtx, curves)', { skip: !readIf(STIX) && 'STIXGeneral.otf not found' }, () => {
  const fp = F.parse(readIf(STIX), 'opentype');
  assert.ok(fp);
  assert.strictEqual(fp.format, 'cff');
  assert.strictEqual(fp.unitsPerEm, 1000);
  assert.deepStrictEqual(fp.fontMatrix, [0.001, 0, 0, 0.001, 0, 0]);
  const gA = fp.unicodeToGid(0x41);
  assert.strictEqual(fp.gidForName('A'), gA);
  assert.strictEqual(fp.nameForGid(gA), 'A');
  const p = fp.glyphPath(gA);
  assert.ok(p.some((c) => c[0] === 'C'));
  const bb = F.pathBBox(p);
  assert.ok(bb[1] === 0 && bb[3] > 600 && bb[3] < 700, 'A bbox ' + bb);
  assert.strictEqual(fp.advanceWidth(gA), 722);
  const bAr = F.pathBBox(fp.glyphPath(fp.unicodeToGid(0xc5)));
  assert.ok(bAr[3] > bb[3] + 150);
  assert.strictEqual(drawAll(fp), fp.numGlyphs);
  assert.deepStrictEqual(fp.warnings, []);
});

test('system OpenType CFF: Noto *.otf fonts parse and draw', () => {
  let dir = [];
  try { dir = fs.readdirSync('/System/Library/Fonts/Supplemental').filter((f) => /^Noto.*\.otf$/.test(f)); } catch (e) { /* not macOS */ }
  if (!dir.length) return;
  for (const f of dir.slice(0, 4)) {
    const fp = F.parse(readIf('/System/Library/Fonts/Supplemental/' + f), 'auto');
    assert.ok(fp, f);
    assert.strictEqual(fp.format, 'cff');
    assert.ok(drawAll(fp) > fp.numGlyphs / 2, f);
    const any = fp.cmapTables.length ? fp.unicodeToGid(fp.gidToUnicode(5) || 0x41) : -1;
    assert.ok(any === -1 || fp.glyphPath(any));
  }
});

const HIRA = '/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc';
test('system CID-keyed CFF in a collection: Hiragino Sans', { skip: !fs.existsSync(HIRA) && 'Hiragino not found' }, () => {
  const t0 = Date.now();
  const fp = F.parse(readIf(HIRA), 'opentype', { index: 0 });
  assert.ok(fp);
  assert.ok(Date.now() - t0 < 1500, 'parse took ' + (Date.now() - t0) + ' ms');
  assert.strictEqual(fp.format, 'cff');
  assert.strictEqual(fp.isCIDKeyed, true);
  assert.ok(fp.numGlyphs > 20000);
  const g = fp.unicodeToGid(0x3042);                                   // あ is CID 843 in Adobe-Japan1
  assert.strictEqual(fp.gidForCid(843), g);
  const bb = F.pathBBox(fp.glyphPath(g));
  assert.ok(bb && bb[2] - bb[0] > 500 && bb[3] - bb[1] > 600, 'bbox ' + bb);
  assert.strictEqual(fp.advanceWidth(g), 1000);
  assert.strictEqual(fp.gidToUnicode(g), 0x3042);
  assert.strictEqual(fp.nameForGid(g), null);
  const t1 = Date.now();
  for (let i = 0; i < 2000; i++) assert.ok(fp.glyphPath((i * 7) % fp.numGlyphs));
  assert.ok(Date.now() - t1 < 4000, '2000 CJK glyphs took ' + (Date.now() - t1) + ' ms');
});

const SFINDIA = '/System/Library/Fonts/SFIndia.ttc';
test('system CFF2 variable font: default instance outlines (SF India)', { skip: !readIf(SFINDIA) && 'SFIndia.ttc not found' }, () => {
  const fp = F.parse(readIf(SFINDIA), 'auto', { index: 0 });
  assert.ok(fp);
  assert.strictEqual(fp.format, 'cff');
  assert.deepStrictEqual(fp.fontMatrix, [0.001, 0, 0, 0.001, 0, 0]);
  // glyph 6 (danda) as CoreText draws it at the default axis coordinates (wght 400, opsz 28)
  assertPath(fp.glyphPath(6), 'M 359 0; L 359 629; L 280 629; L 280 0; Z', 'CFF2 blend defaults');
  assert.strictEqual(fp.advanceWidth(6), 471);
  assert.strictEqual(drawAll(fp), fp.numGlyphs);
});

// ---------- embedded fonts in real PDFs (optional) ----------
const PDFS = [
  '/Applications/Microsoft Word.app/Contents/PlugIns/WordPDE.plugin/Contents/Resources/ja.lproj/PreviewNotAvailable.pdf',
  '/System/Library/ProductDocuments/RegulatoryCertifications/RegulatoryCertification-A2874-J433.lpdf/Contents/Resources/en.lproj/RegulatoryCertification-A2874-J433.pdf',
  '/System/Library/ProductDocuments/ProductGuides/ENERGY STAR.pdf',
  '/Applications/Keynote Creator Studio.app/Contents/Resources/Apple Creator Studio License Agreement.pdf',
  '/Applications/VirtualBox.app/Contents/MacOS/UserManual.pdf',
].filter((p) => fs.existsSync(p));
test('embedded font programs from PDFs on this machine parse and draw', { skip: !PDFS.length && 'no sample PDFs found' }, async () => {
  const BTPdf = require('../assets/js/pdf-core.js');
  const N = (v) => (v instanceof BTPdf.PdfName ? v.name : null);
  const kinds = {};
  for (const file of PDFS) {
    const doc = await BTPdf.load(readIf(file));
    for (const obj of doc.objects.values()) {
      if (!(obj instanceof Map) || N(obj.get('Type')) !== 'FontDescriptor') continue;
      for (const key of ['FontFile', 'FontFile2', 'FontFile3']) {
        const s = doc.resolve(obj.get(key));
        if (!(s instanceof BTPdf.PdfStream)) continue;
        const sub = N(doc.resolve(s.dict.get('Subtype')));
        const kind = key === 'FontFile' ? 'type1' : key === 'FontFile2' ? 'truetype' : sub === 'OpenType' ? 'opentype' : 'cff';
        const bytes = await BTPdf.decodeStream(s, (v) => doc.resolve(v));
        const fp = F.parse(bytes, kind, { length1: doc.resolve(s.dict.get('Length1')), length2: doc.resolve(s.dict.get('Length2')) });
        assert.ok(fp, 'parse ' + N(obj.get('FontName')) + ' in ' + file);
        const label = key + (sub ? '/' + sub : '');
        kinds[label] = (kinds[label] || 0) + 1;
        assert.strictEqual(drawAll(fp, 3000), Math.min(fp.numGlyphs, 3000), 'every glyph of ' + N(obj.get('FontName')));
      }
    }
  }
  assert.ok(Object.keys(kinds).length > 0, 'no embedded fonts found');
  if (process.env.FONTPROG_VERBOSE) console.log('embedded font programs checked:', kinds);
});
