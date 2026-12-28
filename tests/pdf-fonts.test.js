'use strict';
// Tests for assets/js/pdf-fonts.js (BTFonts). Uses real system fonts and PDFs from this Mac when they exist
// (each such test skips cleanly otherwise). If assets/js/pdf-fontprog.js is not there yet, a small
// TrueType-only stand-in for BTFontProg is installed so the PDF-level logic can still be tested.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const BTPdf = require('../assets/js/pdf-core.js');

let REAL_FP = null;
try { REAL_FP = require('../assets/js/pdf-fontprog.js'); } catch (e) { REAL_FP = null; }
if (!REAL_FP) globalThis.BTFontProg = stubFontProg();
const BTFonts = require('../assets/js/pdf-fonts.js');

const N = BTPdf.N;
const SUPP = '/System/Library/Fonts/Supplemental/';
const exists = (p) => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } };
const bin = (s) => Uint8Array.from(Buffer.from(s, 'latin1'));
const str = (s) => new BTPdf.PdfString(bin(s), false);
const dict = (o) => new Map(Object.entries(o));
const stream = (o, data) => new BTPdf.PdfStream(dict(o), typeof data === 'string' ? bin(data) : data);
const text = (glyphs) => glyphs.map((g) => g.unicode).join('');
const close = (a, b, eps) => Math.abs(a - b) <= (eps || 1e-6);

// ---------- minimal sfnt reader (test helper + BTFontProg stand-in) ----------
function sfnt(bytes) {
  const b = bytes, u16 = (p) => (b[p] << 8) | b[p + 1], i16 = (p) => { const v = u16(p); return v & 0x8000 ? v - 0x10000 : v; };
  const u32 = (p) => ((b[p] << 24) >>> 0) + (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3];
  const tag = u32(0);
  if (tag !== 0x00010000 && tag !== 0x74727565 && tag !== 0x4F54544F) return null;
  const t = {};
  for (let i = 0, n = u16(4); i < n; i++) { const r = 12 + i * 16; t[String.fromCharCode(b[r], b[r + 1], b[r + 2], b[r + 3])] = { off: u32(r + 8), len: u32(r + 12) }; }
  if (!t.head || !t.maxp || !t.hhea || !t.hmtx || !t.cmap) return null;
  const upm = u16(t.head.off + 18), locFmt = i16(t.head.off + 50), numGlyphs = u16(t.maxp.off + 4), nhm = u16(t.hhea.off + 34);
  const cmaps = [];
  for (let i = 0, n = u16(t.cmap.off + 2); i < n; i++) {
    const r = t.cmap.off + 4 + i * 8, so = t.cmap.off + u32(r + 4), fmt = u16(so), m = new Map();
    if (fmt === 4) {
      const seg = u16(so + 6) >> 1, ec = so + 14, sc = ec + seg * 2 + 2, dl = sc + seg * 2, ro = dl + seg * 2;
      for (let s = 0; s < seg; s++) {
        const e = u16(ec + 2 * s), st = u16(sc + 2 * s), d = i16(dl + 2 * s), r2 = u16(ro + 2 * s);
        for (let c = st; c <= e && c < 0xFFFF; c++) { let g = r2 ? u16(ro + 2 * s + r2 + 2 * (c - st)) : c; if (!r2 || g) g = (g + d) & 0xFFFF; if (g) m.set(c, g); }
      }
    } else if (fmt === 0) { for (let c = 0; c < 256; c++) if (b[so + 6 + c]) m.set(c, b[so + 6 + c]); }
    else if (fmt === 6) { const fc = u16(so + 6); for (let k = 0, ec = u16(so + 8); k < ec; k++) { const g = u16(so + 10 + 2 * k); if (g) m.set(fc + k, g); } }
    else if (fmt === 12) { for (let k = 0, ng = u32(so + 12); k < ng; k++) { const r3 = so + 16 + 12 * k, s0 = u32(r3), e0 = u32(r3 + 4), g0 = u32(r3 + 8); for (let c = s0; c <= e0 && c - s0 < 0x10000; c++) m.set(c, g0 + c - s0); } }
    cmaps.push({ platformId: u16(r), encodingId: u16(r + 2), format: fmt, map: m });
  }
  const names = [];
  if (t.post && u32(t.post.off) === 0x20000) {
    const n = u16(t.post.off + 32); let q = t.post.off + 34 + 2 * n; const extra = [];
    while (q < t.post.off + t.post.len) { const l = b[q]; extra.push(Buffer.from(b.subarray(q + 1, q + 1 + l)).toString('latin1')); q += 1 + l; }
    for (let i = 0; i < n; i++) { const ix = u16(t.post.off + 34 + 2 * i); names[i] = ix >= 258 ? extra[ix - 258] || '' : STD_POST[ix] || ''; } // first 98 Mac names suffice here
  }
  const adv = (g) => u16(t.hmtx.off + 4 * Math.min(g, nhm - 1));
  const loca = (g) => (t.loca ? (locFmt ? u32(t.loca.off + 4 * g) : u16(t.loca.off + 2 * g) * 2) : 0);
  function glyphPath(gid, depth) {
    if (!t.glyf || gid < 0 || gid >= numGlyphs) return null;
    const s = loca(gid), e = loca(gid + 1);
    if (e <= s) return [];
    const p0 = t.glyf.off + s, nc = i16(p0), out = [];
    if (nc < 0) { // composite: components with x/y offsets
      let p = p0 + 10, more = true;
      while (more && (depth || 0) < 4) {
        const fl = u16(p), cg = u16(p + 2); p += 4;
        let dx, dy; if (fl & 1) { dx = i16(p); dy = i16(p + 2); p += 4; } else { dx = (b[p] << 24) >> 24; dy = (b[p + 1] << 24) >> 24; p += 2; }
        if (fl & 8) p += 2; else if (fl & 0x40) p += 4; else if (fl & 0x80) p += 8;
        for (const c of glyphPath(cg, (depth || 0) + 1) || []) out.push(c.map((v, i) => (i === 0 ? v : i % 2 ? v + dx : v + dy)));
        more = !!(fl & 0x20);
      }
      return out;
    }
    const ends = []; for (let i = 0; i < nc; i++) ends.push(u16(p0 + 10 + 2 * i));
    const np = nc ? ends[nc - 1] + 1 : 0; let p = p0 + 10 + 2 * nc; p += 2 + u16(p);
    const flags = [];
    while (flags.length < np) { const f = b[p++]; flags.push(f); if (f & 8) { let r = b[p++]; while (r-- > 0) flags.push(f); } }
    const xs = [], ys = []; let v = 0;
    for (const f of flags) { if (f & 2) { v += f & 16 ? b[p] : -b[p]; p++; } else if (!(f & 16)) { v += i16(p); p += 2; } xs.push(v); }
    v = 0;
    for (const f of flags) { if (f & 4) { v += f & 32 ? b[p] : -b[p]; p++; } else if (!(f & 32)) { v += i16(p); p += 2; } ys.push(v); }
    let st = 0;
    for (const en of ends) { out.push(['M', xs[st], ys[st]]); for (let i = st + 1; i <= en; i++) out.push(['L', xs[i], ys[i]]); out.push(['Z']); st = en + 1; }
    return out;
  }
  return { upm, numGlyphs, cmaps, names, adv, glyphPath, cff: tag === 0x4F54544F };
}
const STD_POST = ['.notdef', '.null', 'nonmarkingreturn', 'space'].concat(
  'exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore grave a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde'.split(' '));
function stubFontProg() {
  return {
    parse(bytes, kind) {
      let f = null;
      try { f = bytes && bytes.length > 12 ? sfnt(bytes) : null; } catch (e) { f = null; }
      if (!f) return null;
      const find = (p, e) => f.cmaps.find((c) => c.platformId === p && c.encodingId === e);
      const uni = find(3, 10) || find(3, 1) || f.cmaps.find((c) => c.platformId === 0);
      let rev = null;
      return {
        format: f.cff ? 'cff' : 'truetype', unitsPerEm: f.upm, fontMatrix: [1 / f.upm, 0, 0, 1 / f.upm, 0, 0], numGlyphs: f.numGlyphs, isCIDKeyed: false,
        gidForName: (n) => f.names.indexOf(n), gidForCid: (c) => (c < f.numGlyphs ? c : -1), gidForCode: () => -1,
        nameForGid: (g) => f.names[g] || null,
        cmap: (p, e) => { const c = find(p, e); return c ? (code) => c.map.get(code) || 0 : null; },
        cmapTables: f.cmaps.map((c) => ({ platformId: c.platformId, encodingId: c.encodingId, format: c.format })),
        unicodeToGid: (u) => (uni && uni.map.get(u)) || -1,
        gidToUnicode: (g) => { if (!rev) { rev = new Map(); if (uni) for (const [c, gg] of uni.map) if (!rev.has(gg)) rev.set(gg, c); } return rev.get(g); },
        builtinEncoding: null,
        glyphPath: (g) => (f.cff ? null : f.glyphPath(g)),
        advanceWidth: (g) => (g >= 0 && g < f.numGlyphs ? f.adv(g) : null),
      };
    },
  };
}

// ---------- building PDFs ----------
function toUnicodeCMap(lines) {
  return '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n' +
    '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n' + lines + '\nendcmap\n' +
    'CMapName currentdict /CMap defineresource pop\nend\nend\n';
}
const h4 = (n) => n.toString(16).toUpperCase().padStart(4, '0');
// Saves and re-loads, so everything goes through the real parser and Flate-compressed streams.
async function roundTrip(doc, fonts) {
  const i = doc.addPage(300, 300);
  doc.getPageDict(i).set('Resources', new Map([['Font', new Map(Object.entries(fonts))]]));
  const out = await BTPdf.load(await doc.save());
  const fd = out.resolve(out.resolve(out.getPageDict(0).get('Resources')).get('Font'));
  return { doc: out, font: (k) => BTFonts.load(out, fd.get(k)) };
}

test('encodings, glyph names and standard metrics', () => {
  const E = BTFonts.ENCODINGS;
  for (const k of ['StandardEncoding', 'WinAnsiEncoding', 'MacRomanEncoding', 'MacExpertEncoding', 'PDFDocEncoding', 'SymbolSetEncoding', 'ZapfDingbatsEncoding']) assert.strictEqual(E[k].length, 256, k);
  assert.strictEqual(E.StandardEncoding[0x27], 'quoteright');
  assert.strictEqual(E.WinAnsiEncoding[0x80], 'Euro');
  assert.strictEqual(E.WinAnsiEncoding[0x27], 'quotesingle');
  assert.strictEqual(E.MacRomanEncoding[0xCA], 'space');
  assert.strictEqual(E.PDFDocEncoding[0xA0], 'Euro');
  assert.strictEqual(E.SymbolSetEncoding[0x61], 'alpha');
  assert.strictEqual(E.ZapfDingbatsEncoding[0x21], 'a1');
  assert.strictEqual(E.MacExpertEncoding[0x61], 'Asmall');
  const u = BTFonts.glyphNameToUnicode;
  const cases = { A: 'A', uni0041: 'A', u1F600: '\u{1F600}', uni00410042: 'AB', f_f_i: 'ffi', 'a.sc': 'a', fi: 'fi', ffl: 'ffl', nbspace: '\u00A0', sfthyphen: '\u00AD',
    dotlessi: '\u0131', afii10017: '\u0410', afii10071: '\u0451', Asmall: 'a', zerooldstyle: '0', Euro: '\u20AC', alpha: '\u03B1', quoteright: '\u2019',
    'uni0066_uni0069': 'fi', notaname: '', '.notdef': '', uniD800: '', u110000: '' };
  for (const [n, v] of Object.entries(cases)) assert.strictEqual(u(n), v, n);
  assert.strictEqual(u('a19'), '', 'ZapfDingbats names are font specific');
  assert.strictEqual(u('a19', 'ZapfDingbats'), '\u2713');
  const sw = BTFonts.standardWidth;
  assert.strictEqual(sw('Helvetica', 'A'), 667);
  assert.strictEqual(sw('Helvetica-BoldOblique', 'a'), 556);
  assert.strictEqual(sw('Arial,Bold', 'b'), 611);
  assert.strictEqual(sw('ArialMT', 'W'), 944);
  assert.strictEqual(sw('Arial-BoldMT', 'W'), 944);
  assert.strictEqual(sw('TimesNewRomanPSMT', 'W'), 944);
  assert.strictEqual(sw('TimesNewRoman,Bold', 'A'), 722);
  assert.strictEqual(sw('Times-Italic', 'A'), 611);
  assert.strictEqual(sw('Times-BoldItalic', 'A'), 667);
  assert.strictEqual(sw('CourierNewPSMT', 'x'), 600);
  assert.strictEqual(sw('Courier-Bold', 'Euro'), 600);
  assert.strictEqual(sw('Symbol', 'alpha'), 631);
  assert.strictEqual(sw('ZapfDingbats', 'a1'), 974);
  assert.strictEqual(sw('Helvetica-Narrow', 'A'), 547);
  assert.strictEqual(sw('Georgia', 'A'), undefined);
  assert.strictEqual(sw('Helvetica', 'alpha'), undefined);
  assert.strictEqual(BTFonts.standardFontName('ABCDEF+Arial-BoldItalicMT'), 'Helvetica-BoldOblique');
  assert.strictEqual(BTFonts.standardFontName('CourierNewPS-ItalicMT'), 'Courier-Oblique');
  assert.strictEqual(BTFonts.standardFontName('Wingdings'), null);
});

test('ToUnicode and embedded CMap parsing: bfchar, bfrange (array form), surrogates, codespaces, usecmap', () => {
  const cm = BTFonts.parseCMap(bin(toUnicodeCMap(
    '3 beginbfchar\n<0001> <0041>\n<0002> <D835DC00>\n<0003> <006600660069>\nendbfchar\n' +
    '2 beginbfrange\n<0010> <0012> <0061>\n<0020> <0022> [<0058> <0059> <FEFF005A>]\nendbfrange\n' +
    '1 beginbfrange\n<0030> <0031> <D83DDE00>\nendbfrange\n1 beginbfchar\n<0040> /eacute\nendbfchar')));
  assert.strictEqual(cm.codespace.length, 1);
  assert.strictEqual(cm.codespace[0].n, 2);
  const g = (c) => cm.unicode.get(c);
  assert.strictEqual(g(1), 'A');
  assert.strictEqual(g(2), '\u{1D400}');
  assert.strictEqual(g(3), 'ffi');
  assert.deepStrictEqual([g(0x10), g(0x11), g(0x12)], ['a', 'b', 'c']);
  assert.deepStrictEqual([g(0x20), g(0x21)], ['X', 'Y']);
  assert.strictEqual(g(0x22), '\uFEFFZ'); // raw; BOM is stripped when glyphs are built
  assert.deepStrictEqual([g(0x30), g(0x31)], ['\u{1F600}', '\u{1F601}']);
  assert.strictEqual(g(0x40), '\u00E9');
  // missing end operators, garbage and a huge range must not hang
  const t0 = Date.now();
  const bad = BTFonts.parseCMap(bin('beginbfchar <01> <0041> <02> beginbfrange <0000> <FFFFFFFF> <0041> endbfrange ) ] >> } garbage <zz> 12 begincodespacerange <00> endcodespacerange'));
  assert.ok(Date.now() - t0 < 1000);
  assert.strictEqual(bad.unicode.get(1), 'A');
  assert.strictEqual(bad.uniRanges.length, 1);
  const cs = new BTFonts._Codespace([{ n: 1, lo: [0], hi: [0x80] }, { n: 2, lo: [0x81, 0x40], hi: [0x9F, 0xFC] }]);
  const bytes = Uint8Array.from([0x41, 0x81, 0x40, 0x9F, 0xFC, 0x81, 0x20, 0xFF]);
  const codes = []; for (let i = 0; i < bytes.length;) { cs.read(bytes, i); codes.push([cs.code, cs.len]); i += cs.len; }
  assert.deepStrictEqual(codes, [[0x41, 1], [0x8140, 2], [0x9FFC, 2], [0x8120, 2], [0xFF, 1]]);
});

test('simple TrueType font with WinAnsiEncoding (FontFile2)', async (t) => {
  const file = SUPP + 'Arial.ttf';
  if (!exists(file)) { t.skip('Arial.ttf not available'); return; }
  const bytes = new Uint8Array(fs.readFileSync(file));
  const sf = sfnt(bytes), c31 = sf.cmaps.find((c) => c.platformId === 3 && c.encodingId === 1).map;
  const win = BTFonts.ENCODINGS.WinAnsiEncoding, widths = [];
  for (let c = 32; c <= 255; c++) { const u = BTFonts.glyphNameToUnicode(win[c]); const gid = u ? c31.get(u.codePointAt(0)) || 0 : 0; widths.push(Math.round(sf.adv(gid) * 1000 / sf.upm)); }
  const doc = BTPdf.createDocument();
  const ff = doc.add(stream({ Length1: bytes.length }, bytes));
  const fdesc = doc.add(dict({ Type: N('FontDescriptor'), FontName: N('ABCDEF+ArialMT'), Flags: 32, FontBBox: [-665, -325, 2000, 1040], ItalicAngle: 0, Ascent: 905, Descent: -212, CapHeight: 716, StemV: 80, FontFile2: ff }));
  const font = doc.add(dict({ Type: N('Font'), Subtype: N('TrueType'), BaseFont: N('ABCDEF+ArialMT'), FirstChar: 32, LastChar: 255, Widths: widths, Encoding: N('WinAnsiEncoding'), FontDescriptor: fdesc }));
  const { font: get } = await roundTrip(doc, { F1: font });
  const f = await get('F1');
  assert.deepStrictEqual(f.warnings, []);
  assert.strictEqual(f.subtype, 'TrueType');
  assert.strictEqual(f.name, 'ArialMT');
  assert.ok(f.embedded);
  assert.ok(!f.serif && !f.monospace && !f.bold && !f.italic);
  assert.match(f.fallbackFamily, /^"Arial"/);
  assert.match(f.fallbackFamily, /sans-serif$/);
  assert.ok(close(f.ascent, 0.905) && close(f.descent, -0.212));
  const gs = f.decode(bin('Hello World \x93\x80\xE9'));
  assert.strictEqual(gs.length, 15);
  assert.strictEqual(text(gs), 'Hello World \u201C\u20AC\u00E9');
  assert.deepStrictEqual(gs.map((g) => g.isSpace), [false, false, false, false, false, true, false, false, false, false, false, true, false, false, false]);
  assert.ok(close(gs[0].width, 0.722), 'H width ' + gs[0].width);
  assert.ok(close(gs[5].width, 0.278));
  assert.strictEqual(gs[0].gid, c31.get(0x48));
  assert.strictEqual(gs[14].gid, c31.get(0xE9));
  assert.ok(close(f.spaceWidth, 0.278));
  const pathH = f.getPath(gs[0]);
  assert.ok(Array.isArray(pathH) && pathH.length > 3, 'H has an outline');
  assert.strictEqual(pathH[0][0], 'M');
  const xs = pathH.filter((c) => c.length > 1).map((c) => c[c.length - 2]);
  assert.ok(Math.max(...xs) < 1 && Math.max(...xs) > 0.4, 'outline is in text space (em units)');
  assert.deepStrictEqual(f.getPath(gs[5]), []);
  assert.strictEqual(f.getPath(gs[0]), pathH, 'paths are cached');
  assert.strictEqual(f.decode(bin('H'))[0], gs[0], 'glyphs are cached');
  assert.ok(Object.isFrozen(gs[0]));
  assert.strictEqual(await get('F1'), f, 'fonts are cached per document');
});

test('Type0 / CIDFontType2 Identity-H with CIDToGIDMap Identity and ToUnicode', async (t) => {
  const file = SUPP + 'Times New Roman.ttf';
  if (!exists(file)) { t.skip('Times New Roman.ttf not available'); return; }
  const bytes = new Uint8Array(fs.readFileSync(file));
  const sf = sfnt(bytes), c31 = sf.cmaps.find((c) => c.platformId === 3 && c.encodingId === 1).map;
  const chars = Array.from(new Set('Hello, Wörld ŁĘ'));
  const gidOf = (ch) => c31.get(ch.codePointAt(0));
  let bf = chars.length + ' beginbfchar\n' + chars.map((ch) => '<' + h4(gidOf(ch)) + '> <' + h4(ch.codePointAt(0)) + '>').join('\n') + '\nendbfchar\n';
  bf += '3 beginbfchar\n<FFF0> <D835DC00>\n<FFF1> <006600660069>\n<FFF2> <2F42>\nendbfchar\n1 beginbfrange\n<FFE0> <FFE2> [<0041> <0042> <0043>]\nendbfrange';
  const W = []; for (const ch of chars) W.push(gidOf(ch), [Math.round(sf.adv(gidOf(ch)) * 1000 / sf.upm)]);
  const doc = BTPdf.createDocument();
  const ff = doc.add(stream({}, bytes));
  const fdesc = doc.add(dict({ Type: N('FontDescriptor'), FontName: N('XYZABC+TimesNewRomanPSMT'), Flags: 34, FontBBox: [-568, -307, 2000, 1007], ItalicAngle: 0, Ascent: 891, Descent: -216, CapHeight: 662, StemV: 82, FontFile2: ff }));
  const cid = doc.add(dict({ Type: N('Font'), Subtype: N('CIDFontType2'), BaseFont: N('XYZABC+TimesNewRomanPSMT'), CIDSystemInfo: dict({ Registry: str('Adobe'), Ordering: str('Identity'), Supplement: 0 }), FontDescriptor: fdesc, DW: 1000, W, CIDToGIDMap: N('Identity') }));
  const tu = doc.add(stream({}, toUnicodeCMap(bf)));
  const font = doc.add(dict({ Type: N('Font'), Subtype: N('Type0'), BaseFont: N('XYZABC+TimesNewRomanPSMT'), Encoding: N('Identity-H'), DescendantFonts: [cid], ToUnicode: tu }));
  const c2g = new Uint8Array(8); c2g[2] = gidOf('A') >> 8; c2g[3] = gidOf('A') & 255; c2g[4] = gidOf('B') >> 8; c2g[5] = gidOf('B') & 255;
  const cid2 = doc.add(dict({ Type: N('Font'), Subtype: N('CIDFontType2'), BaseFont: N('XYZABC+TimesNewRomanPSMT'), CIDSystemInfo: dict({ Registry: str('Adobe'), Ordering: str('Identity'), Supplement: 0 }), FontDescriptor: fdesc, CIDToGIDMap: doc.add(stream({}, c2g)) }));
  const font2 = doc.add(dict({ Type: N('Font'), Subtype: N('Type0'), BaseFont: N('XYZABC+TimesNewRomanPSMT'), Encoding: N('Identity-H'), DescendantFonts: [cid2] }));
  const { font: get } = await roundTrip(doc, { F2: font, F2b: font2 });
  const f = await get('F2');
  assert.deepStrictEqual(f.warnings, []);
  assert.strictEqual(f.subtype, 'Type0');
  assert.ok(f.composite && f.embedded && !f.vertical && f.serif);
  assert.match(f.fallbackFamily, /^"Times New Roman"/);
  const s = 'Hello, Wörld ŁĘ';
  const codes = []; for (const ch of s) codes.push(gidOf(ch) >> 8, gidOf(ch) & 255);
  codes.push(0xFF, 0xF0, 0xFF, 0xF1, 0xFF, 0xE1, 0x41); // + surrogate pair, multi-char value, array bfrange, dangling byte
  const gs = f.decode(Uint8Array.from(codes));
  assert.strictEqual(gs.length, s.length + 4);
  assert.strictEqual(text(gs.slice(0, s.length)), s);
  assert.strictEqual(gs[s.length].unicode, '\u{1D400}');
  assert.strictEqual(gs[s.length + 1].unicode, 'ffi');
  assert.strictEqual(gs[s.length + 2].unicode, 'B');
  assert.strictEqual(gs[s.length + 3].code, 0x41);
  assert.strictEqual(f.decode(Uint8Array.from([0xFF, 0xF2]))[0].unicode, '\u6587', 'Kangxi radical normalised');
  for (let i = 0; i < s.length; i++) {
    assert.strictEqual(gs[i].gid, gidOf(s[i]));
    assert.strictEqual(gs[i].cid, gidOf(s[i]));
    assert.ok(close(gs[i].width, Math.round(sf.adv(gidOf(s[i])) * 1000 / sf.upm) / 1000));
    assert.strictEqual(gs[i].isSpace, false, 'two-byte codes never get word spacing');
  }
  assert.ok(close(gs[s.length].width, 1), 'DW for CIDs without W');
  assert.ok(f.getPath(gs[0]).length > 3);
  assert.strictEqual(gs[6].unicode, ' ');
  assert.deepStrictEqual(f.getPath(gs[6]), [], 'space has no outline');
  assert.ok(f.getPath(gs[5]).length > 3, 'comma has one');
  // the same program behind a CIDToGIDMap stream (CID 1 -> 'A', CID 2 -> 'B', CID 3 -> beyond the map)
  const g2 = await get('F2b');
  const mg = g2.decode(Uint8Array.from([0, 1, 0, 2, 0, 3, 0x12, 0x34]));
  assert.deepStrictEqual(mg.map((g) => g.gid), [gidOf('A'), gidOf('B'), -1, -1]);
  assert.deepStrictEqual(mg.map((g) => g.cid), [1, 2, 3, 0x1234]);
  assert.ok(g2.getPath(mg[0]).length > 3);
  assert.strictEqual(g2.getPath(mg[2]), null);
  assert.strictEqual(g2.program, f.program, 'one parsed program per FontFile stream');
  assert.ok(close(f.spaceWidth, gs[6].width));
});

test('OpenType/CFF font program (FontFile3 /OpenType) in a simple font', async (t) => {
  const file = SUPP + 'STIXGeneral.otf';
  if (!exists(file)) { t.skip('STIXGeneral.otf not available'); return; }
  const bytes = new Uint8Array(fs.readFileSync(file));
  const doc = BTPdf.createDocument();
  const ff = doc.add(stream({ Subtype: N('OpenType') }, bytes));
  const fdesc = doc.add(dict({ Type: N('FontDescriptor'), FontName: N('STIXGeneral-Regular'), Flags: 34, FontBBox: [0, -300, 1000, 900], ItalicAngle: 0, Ascent: 762, Descent: -238, StemV: 80, FontFile3: ff }));
  const font = doc.add(dict({ Type: N('Font'), Subtype: N('Type1'), BaseFont: N('STIXGeneral-Regular'), Encoding: N('WinAnsiEncoding'), FontDescriptor: fdesc }));
  const { font: get } = await roundTrip(doc, { F3: font });
  const f = await get('F3');
  const gs = f.decode(bin('Ag y\xE9'));
  assert.strictEqual(text(gs), 'Ag y\u00E9');
  assert.ok(f.serif);
  if (!REAL_FP) { t.diagnostic('pdf-fontprog.js not present: CFF outlines not checked'); return; }
  assert.deepStrictEqual(f.warnings, []);
  assert.ok(f.embedded);
  for (const g of [gs[0], gs[1], gs[3], gs[4]]) {
    assert.ok(g.gid > 0, 'gid for ' + g.unicode);
    const p = f.getPath(g);
    assert.ok(Array.isArray(p) && p.length > 3, 'outline for ' + g.unicode);
    assert.ok(p.every((c) => c.length === 1 || c.slice(1).every((v) => Math.abs(v) < 3)), 'text-space coordinates');
  }
  assert.deepStrictEqual(f.getPath(gs[2]), []);
  assert.ok(gs[0].width > 0.5 && gs[0].width < 0.9, 'width from the program when /Widths is missing: ' + gs[0].width);
});

test('non-embedded standard 14 fonts with /Differences, Symbol and ZapfDingbats', async () => {
  const doc = BTPdf.createDocument();
  const times = doc.add(dict({ Type: N('Font'), Subtype: N('Type1'), BaseFont: N('Times-Roman'), Encoding: dict({ Type: N('Encoding'), Differences: [65, N('B'), N('C'), 97, N('uni00E9'), N('fi'), 120, N('Alpha'), N('dotlessi')] }) }));
  const sym = doc.add(dict({ Type: N('Font'), Subtype: N('Type1'), BaseFont: N('Symbol'), Encoding: N('WinAnsiEncoding') }));
  const zapf = doc.add(dict({ Type: N('Font'), Subtype: N('Type1'), BaseFont: N('ZapfDingbats') }));
  const arial = doc.add(dict({ Type: N('Font'), Subtype: N('TrueType'), BaseFont: N('Arial,BoldItalic'), FirstChar: 65, LastChar: 66, Widths: [700, 650], Encoding: N('WinAnsiEncoding') }));
  const fdFlags = (flags, extra) => doc.add(dict(Object.assign({ Type: N('FontDescriptor'), FontName: N('X'), Flags: flags, ItalicAngle: 0, Ascent: 700, Descent: -300 }, extra || {})));
  const flagged = doc.add(dict({ Type: N('Font'), Subtype: N('TrueType'), BaseFont: N('Foo'), FirstChar: 32, LastChar: 32, Widths: [600], FontDescriptor: fdFlags(1 | 64 | (1 << 18)) }));
  const serifF = doc.add(dict({ Type: N('Font'), Subtype: N('TrueType'), BaseFont: N('ABCDEF+Bar'), FirstChar: 32, LastChar: 32, Widths: [250], FontDescriptor: fdFlags(2 | 32, { FontWeight: 700, ItalicAngle: -12 }) }));
  const named = doc.add(dict({ Type: N('Font'), Subtype: N('TrueType'), BaseFont: N('CenturyGothic-SemiboldItalic'), FirstChar: 32, LastChar: 32, Widths: [250], FontDescriptor: fdFlags(32) }));
  const { font: get } = await roundTrip(doc, { T: times, S: sym, Z: zapf, A: arial, FL: flagged, SE: serifF, NA: named });
  const fl = await get('FL');
  assert.deepStrictEqual([fl.monospace, fl.italic, fl.bold, fl.serif], [true, true, true, false]);
  assert.match(fl.fallbackFamily, /^"Foo", "Courier New".*monospace$/);
  assert.ok(close(fl.ascent, 0.7) && close(fl.descent, -0.3));
  const se = await get('SE');
  assert.deepStrictEqual([se.serif, se.bold, se.italic, se.monospace, se.name], [true, true, true, false, 'Bar']);
  assert.match(se.fallbackFamily, /serif$/);
  const na = await get('NA');
  assert.deepStrictEqual([na.serif, na.bold, na.italic], [false, true, true], 'name heuristics; Gothic is a sans');
  assert.match(na.fallbackFamily, /^"Century Gothic", "CenturyGothic", "Helvetica Neue"/);
  const t1 = await get('T');
  assert.strictEqual(t1.embedded, false);
  assert.ok(t1.serif && !t1.bold);
  assert.match(t1.fallbackFamily, /serif$/);
  const gs = t1.decode(bin('ABab Zxy'));
  assert.strictEqual(text(gs), 'BC\u00E9fi Z\u0391\u0131');
  assert.deepStrictEqual(gs.slice(0, 4).map((g) => g.width), [0.667, 0.667, 0.444, 0.556]);
  assert.ok(close(gs[4].width, 0.25) && gs[4].isSpace);
  assert.ok(close(gs[5].width, 0.611));
  assert.strictEqual(gs[0].gid, -1);
  assert.strictEqual(t1.getPath(gs[0]), null);
  const s = await get('S');
  const sg = s.decode(bin('abDm\xB7\xE5'));
  assert.strictEqual(text(sg), '\u03B1\u03B2\u0394\u03BC\u2022\u2211');
  assert.ok(close(sg[0].width, 0.631));
  assert.match(s.fallbackFamily, /Symbol/);
  const z = await get('Z');
  const zg = z.decode(bin('!34H\xAC'));
  assert.strictEqual(text(zg), '\u2701\u2713\u2714\u2605\u2460');
  assert.ok(close(zg[0].width, 0.974));
  const a = await get('A');
  assert.ok(a.bold && a.italic && !a.embedded);
  assert.strictEqual(a.fallbackWeight, 'bold');
  assert.strictEqual(a.fallbackStyle, 'italic');
  const ag = a.decode(bin('ABC'));
  assert.deepStrictEqual(ag.map((g) => g.width), [0.7, 0.65, 0], 'Widths, then MissingWidth (0) outside FirstChar..LastChar');
});

test('Type3 font: FontMatrix, widths, charProcs by code', async () => {
  const doc = BTPdf.createDocument();
  const pa = doc.add(stream({}, '50 0 0 0 50 70 d1 0 0 50 70 re f'));
  const pb = doc.add(stream({}, '60 0 d0 0 0 m 60 70 l S'));
  const pc = doc.add(stream({}, '50 0 d0'));
  const font = doc.add(dict({ Type: N('Font'), Subtype: N('Type3'), FontBBox: [0, 0, 100, 100], FontMatrix: [0.01, 0, 0, 0.01, 0, 0], CharProcs: dict({ a: pa, b: pb, c97: pc }),
    Encoding: dict({ Type: N('Encoding'), Differences: [65, N('a'), N('b'), 67, N('c97')] }), FirstChar: 65, LastChar: 67, Widths: [50, 60, 50], Resources: dict({}) }));
  const { font: get } = await roundTrip(doc, { T3: font });
  const f = await get('T3');
  assert.strictEqual(f.subtype, 'Type3');
  assert.deepStrictEqual(f.fontMatrix, [0.01, 0, 0, 0.01, 0, 0]);
  const gs = f.decode(bin('ABCD'));
  assert.deepStrictEqual(gs.map((g) => g.width), [0.5, 0.6, 0.5, 0]);
  assert.deepStrictEqual(gs.slice(0, 2).map((g) => g.unicode), ['a', 'b']);
  assert.strictEqual(gs[2].unicode, 'a', 'Cdd glyph names read as decimal character codes');
  assert.strictEqual(gs[3].unicode, 'D', 'printable code fallback');
  assert.ok(f.type3 && f.type3.charProcs instanceof Map);
  assert.ok(f.type3.charProcs.get(65) instanceof BTPdf.PdfStream);
  assert.ok(f.type3.charProcs.get(67) instanceof BTPdf.PdfStream);
  assert.strictEqual(f.type3.charProcs.has(68), false);
  assert.ok(f.type3.resources instanceof Map);
  assert.strictEqual(f.getPath(gs[0]), null);
  assert.ok(close(f.ascent, 1) && close(f.descent, 0), 'ascent/descent from FontBBox x FontMatrix');
});

test('vertical CID fonts, predefined CJK CMaps and embedded encoding CMaps', async () => {
  const doc = BTPdf.createDocument();
  const csi = (o) => dict({ Registry: str('Adobe'), Ordering: str(o), Supplement: 6 });
  const desc = doc.add(dict({ Type: N('FontDescriptor'), FontName: N('KozMinPr6N-Regular'), Flags: 6, FontBBox: [-437, -340, 1147, 1317], ItalicAngle: 0, Ascent: 880, Descent: -120, StemV: 80 }));
  const vcid = doc.add(dict({ Type: N('Font'), Subtype: N('CIDFontType0'), BaseFont: N('KozMinPr6N-Regular'), CIDSystemInfo: csi('Japan1'), FontDescriptor: desc, DW: 1000, W: [1, [500]], W2: [1, [-900, 250, 880]], DW2: [880, -1000] }));
  const vert = doc.add(dict({ Type: N('Font'), Subtype: N('Type0'), BaseFont: N('KozMinPr6N-Regular-Identity-V'), Encoding: N('Identity-V'), DescendantFonts: [vcid] }));
  const ucs = doc.add(dict({ Type: N('Font'), Subtype: N('Type0'), BaseFont: N('KozMinPr6N-Regular-UniJIS-UCS2-H'), Encoding: N('UniJIS-UCS2-H'), DescendantFonts: [vcid] }));
  const u16 = doc.add(dict({ Type: N('Font'), Subtype: N('Type0'), BaseFont: N('Foo'), Encoding: N('UniJIS-UTF16-H'), DescendantFonts: [vcid] }));
  const sjis = doc.add(dict({ Type: N('Font'), Subtype: N('Type0'), BaseFont: N('MS-Mincho'), Encoding: N('90ms-RKSJ-H'), DescendantFonts: [vcid] }));
  const other = doc.add(dict({ Type: N('Font'), Subtype: N('Type0'), BaseFont: N('Bar'), Encoding: N('Adobe-Japan1-6'), DescendantFonts: [vcid] }));
  const cmapA = doc.add(stream({ Type: N('CMap'), CMapName: N('Test-A') }, '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Test-A def\n' +
    '2 begincodespacerange <00> <80> <8140> <9FFC> endcodespacerange\n1 begincidrange <20> <7E> 1 endcidrange\n1 begincidchar <8140> 633 endcidchar\n' +
    '1 beginnotdefrange <00> <1F> 0 endnotdefrange\nendcmap CMapName currentdict /CMap defineresource pop end end'));
  const cmapB = doc.add(stream({ Type: N('CMap'), CMapName: N('Test-B'), UseCMap: cmapA }, 'begincmap 1 begincidchar <8141> 634 endcidchar endcmap'));
  const cmapC = doc.add(stream({ Type: N('CMap'), CMapName: N('Test-C') }, '/Identity-H usecmap\n1 begincidchar <0041> 5 endcidchar\n/WMode 1 def'));
  const embB = doc.add(dict({ Type: N('Font'), Subtype: N('Type0'), BaseFont: N('EmbB'), Encoding: cmapB, DescendantFonts: [vcid] }));
  const embC = doc.add(dict({ Type: N('Font'), Subtype: N('Type0'), BaseFont: N('EmbC'), Encoding: cmapC, DescendantFonts: [vcid] }));
  const { font: get } = await roundTrip(doc, { V: vert, U: ucs, U16: u16, S: sjis, O: other, B: embB, C: embC });

  const v = await get('V');
  assert.ok(v.vertical && v.composite && !v.embedded);
  assert.strictEqual(v.cidOrdering, 'Japan1');
  assert.match(v.fallbackFamily, /Mincho/);
  const vg = v.decode(Uint8Array.from([0, 1, 0, 2]));
  assert.deepStrictEqual([vg[0].cid, vg[0].width, vg[0].w1, vg[0].vx, vg[0].vy], [1, 0.5, -0.9, 0.25, 0.88]);
  assert.deepStrictEqual([vg[1].cid, vg[1].width, vg[1].w1, vg[1].vx, vg[1].vy], [2, 1, -1, 0.5, 0.88]);

  const u = await get('U');
  assert.ok(!u.vertical);
  const ug = u.decode(Uint8Array.from([0x30, 0x42, 0x00, 0x41, 0x4E, 0x2D]));
  assert.strictEqual(text(ug), '\u3042A\u4E2D');
  assert.deepStrictEqual(ug.map((g) => g.width), [1, 0.5, 1]);
  assert.strictEqual(ug[0].cid, -1);

  const w = await get('U16');
  const wg = w.decode(Uint8Array.from([0xD8, 0x40, 0xDC, 0x0B, 0x00, 0x41]));
  assert.strictEqual(wg.length, 2);
  assert.strictEqual(wg[0].unicode, '\u{2000B}');
  assert.strictEqual(wg[1].unicode, 'A');

  const sj = await get('S');
  const sg = sj.decode(Uint8Array.from([0x41, 0x82, 0xA0, 0x20]));
  assert.deepStrictEqual(sg.map((g) => g.code), [0x41, 0x82A0, 0x20]);
  assert.strictEqual(sg[2].isSpace, true, 'single-byte code 32 gets word spacing');
  let sjisOk = false; try { sjisOk = new TextDecoder('shift_jis').decode(Uint8Array.from([0x82, 0xA0])) === '\u3042'; } catch (e) { sjisOk = false; }
  if (sjisOk) assert.strictEqual(text(sg), 'A\u3042 ');

  const o = await get('O');
  assert.ok(o.warnings.some((m) => /not built in/.test(m)));
  assert.strictEqual(o.decode(Uint8Array.from([1, 2, 3, 4])).length, 2);

  const b = await get('B');
  const bg = b.decode(Uint8Array.from([0x41, 0x81, 0x40, 0x81, 0x41, 0x05, 0x9F, 0xFC]));
  assert.deepStrictEqual(bg.map((g) => [g.code, g.cid]), [[0x41, 34], [0x8140, 633], [0x8141, 634], [0x05, 0], [0x9FFC, -1]]);
  assert.ok(close(bg[0].width, 1) && close(bg[1].width, 1));

  const c = await get('C');
  assert.ok(c.vertical);
  const cg = c.decode(Uint8Array.from([0x00, 0x41, 0x00, 0x42]));
  assert.deepStrictEqual(cg.map((g) => g.cid), [5, 0x42]);
});

test('broken input never throws and degrades gracefully', async () => {
  const doc = BTPdf.createDocument();
  const junkFile = doc.add(stream({}, Uint8Array.from({ length: 300 }, (_, i) => (i * 37) & 255)));
  const fdesc = doc.add(dict({ Type: N('FontDescriptor'), FontName: N('Junk'), Flags: 32, FontFile2: junkFile }));
  const junk = doc.add(dict({ Type: N('Font'), Subtype: N('TrueType'), BaseFont: N('Junk'), FirstChar: 32, LastChar: 33, Widths: [250, N('x')], Encoding: N('WinAnsiEncoding'), FontDescriptor: fdesc }));
  const badTu = doc.add(stream({}, Uint8Array.from({ length: 500 }, (_, i) => (i * 101 + 7) & 255)));
  const t0 = doc.add(dict({ Type: N('Font'), Subtype: N('Type0'), BaseFont: N('NoKids'), Encoding: N('Identity-H'), ToUnicode: badTu }));
  const weird = doc.add(dict({ Type: N('Font'), Subtype: N('OpenType'), BaseFont: N('Weird'), Encoding: 42 }));
  const huge = doc.add(stream({}, toUnicodeCMap('1 beginbfrange\n<00000000> <FFFFFFFF> <0041>\nendbfrange')));
  const hugeFont = doc.add(dict({ Type: N('Font'), Subtype: N('Type0'), BaseFont: N('Huge'), Encoding: N('Identity-H'), DescendantFonts: [dict({ Subtype: N('CIDFontType2'), W: [N('x'), 5, [250], 10, 11, 500, 20, 2, 700, 99], DW: N('bad') })], ToUnicode: huge }));
  const bareCid = doc.add(dict({ Type: N('Font'), Subtype: N('CIDFontType2'), BaseFont: N('Bare'), DW: 600 }));
  const { doc: d2, font: get } = await roundTrip(doc, { J: junk, Z: t0, W: weird, H: hugeFont, C: bareCid });
  for (const v of [null, undefined, 42, new BTPdf.PdfRef(9999, 0), new Map(), 'string']) {
    const f = await BTFonts.load(d2, v);
    assert.ok(f && typeof f.decode === 'function');
    assert.ok(f.warnings.length > 0 || v instanceof Map);
    assert.strictEqual(text(f.decode(bin('Hi'))), 'Hi');
  }
  const fNoDoc = await BTFonts.load(null, dict({ Subtype: N('Type1'), BaseFont: N('Courier') }));
  assert.ok(fNoDoc.monospace);
  assert.strictEqual(fNoDoc.decode(bin('x'))[0].width, 0.6);

  const j = await get('J');
  assert.strictEqual(j.embedded, false);
  assert.ok(j.warnings.some((m) => /could not be parsed/.test(m)));
  assert.deepStrictEqual(j.decode(bin(' !\x93')).map((g) => [g.unicode, g.width]), [[' ', 0.25], ['!', 0], ['\u201C', 0]]);
  const z = await get('Z');
  assert.ok(z.warnings.some((m) => /DescendantFonts/.test(m)));
  assert.strictEqual(z.decode(Uint8Array.from([0, 65, 0, 66])).length, 2);
  const w = await get('W');
  assert.ok(w.warnings.length >= 1);
  const t1 = Date.now();
  const h = await get('H');
  const hg = h.decode(Uint8Array.from([0, 5, 0, 10, 0, 11, 0, 12]));
  assert.ok(Date.now() - t1 < 2000);
  assert.deepStrictEqual(hg.map((g) => g.unicode), ['F', 'K', 'L', 'M']);
  assert.deepStrictEqual(hg.map((g) => g.width), [0.25, 0.5, 0.5, 1], 'W entries, bad ranges skipped, DW default 1000');
  const c = await get('C');
  assert.ok(c.composite);
  assert.deepStrictEqual(c.decode(Uint8Array.from([0, 7])).map((g) => [g.cid, g.width]), [[7, 0.6]]);
});

// ---------- real PDFs from this Mac ----------
function lexContent(b) {
  const ops = [], stack = []; let args = [], p = 0;
  const n = b.length, ws = (c) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32, dl = (c) => '()<>[]{}/%'.indexOf(String.fromCharCode(c)) >= 0;
  const push = (v) => { if (stack.length) stack[stack.length - 1].push(v); else args.push(v); };
  while (p < n) {
    const c = b[p];
    if (ws(c)) { p++; continue; }
    if (c === 37) { while (p < n && b[p] !== 10 && b[p] !== 13) p++; continue; }
    if (c === 40) {
      const out = []; let depth = 1; p++;
      while (p < n) {
        let ch = b[p++];
        if (ch === 92) { ch = b[p++]; if (ch >= 48 && ch <= 55) { let v = ch - 48; for (let k = 0; k < 2 && b[p] >= 48 && b[p] <= 55; k++) v = v * 8 + b[p++] - 48; out.push(v & 255); } else if (ch === 110) out.push(10); else if (ch === 114) out.push(13); else if (ch === 116) out.push(9); else if (ch === 98) out.push(8); else if (ch === 102) out.push(12); else if (ch !== 10 && ch !== 13) out.push(ch); continue; }
        if (ch === 40) depth++; else if (ch === 41 && --depth === 0) break;
        out.push(ch);
      }
      push({ s: Uint8Array.from(out) }); continue;
    }
    if (c === 60 && b[p + 1] === 60) { let d = 0; do { if (b[p] === 60 && b[p + 1] === 60) { d++; p += 2; } else if (b[p] === 62 && b[p + 1] === 62) { d--; p += 2; } else p++; } while (d > 0 && p < n); push(null); continue; }
    if (c === 60) { const s = ++p; while (p < n && b[p] !== 62) p++; const h = Buffer.from(b.subarray(s, p)).toString('latin1').replace(/[^0-9a-fA-F]/g, ''); p++; push({ s: Uint8Array.from(Buffer.from(h.length % 2 ? h + '0' : h, 'hex')) }); continue; }
    if (c === 91) { stack.push([]); p++; continue; }
    if (c === 93) { p++; const a = stack.pop() || []; push(a); continue; }
    if (c === 47) { const s = ++p; while (p < n && !ws(b[p]) && !dl(b[p])) p++; push({ name: Buffer.from(b.subarray(s, p)).toString('latin1') }); continue; }
    if (dl(c)) { p++; continue; }
    const s = p; while (p < n && !ws(b[p]) && !dl(b[p])) p++;
    const tok = Buffer.from(b.subarray(s, p)).toString('latin1');
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok)) { push(+tok); continue; }
    if (tok === 'BI') { const ei = Buffer.from(b.subarray(p)).indexOf('EI', 0, 'latin1'); p = ei < 0 ? n : p + ei + 2; args = []; stack.length = 0; continue; }
    ops.push({ op: tok, args }); args = []; stack.length = 0;
  }
  return ops;
}
async function pageText(doc, i) {
  const page = doc.getPageDict(i), res = doc.resolve(page.get('Resources'));
  const fonts = res instanceof Map ? doc.resolve(res.get('Font')) : null;
  let contents = doc.resolve(page.get('Contents'));
  if (!Array.isArray(contents)) contents = contents ? [contents] : [];
  const parts = [];
  for (const c of contents) { const s = doc.resolve(c); if (s instanceof BTPdf.PdfStream) { try { parts.push(Buffer.from(await BTPdf.decodeStream(s, (v) => doc.resolve(v)))); } catch (e) { /* skip */ } } parts.push(Buffer.from('\n')); }
  let font = null, total = 0, known = 0, out = '', embedded = 0, outlined = 0;
  const loaded = new Map();
  for (const { op, args } of lexContent(new Uint8Array(Buffer.concat(parts)))) {
    if (op === 'Tf' && args[0] && args[0].name && fonts instanceof Map) {
      const k = args[0].name;
      if (!loaded.has(k)) loaded.set(k, await BTFonts.load(doc, fonts.get(k)));
      font = loaded.get(k);
    } else if (font && (op === 'Tj' || op === "'" || op === '"' || op === 'TJ')) {
      const items = op === 'TJ' ? (Array.isArray(args[0]) ? args[0] : []) : [args[args.length - 1]];
      for (const it of items) if (it && it.s) for (const g of font.decode(it.s)) {
        total++; if (g.unicode) known++; out += g.unicode;
        if (font.embedded) { embedded++; if (font.getPath(g)) outlined++; }
      }
    }
  }
  return { total, known, text: out, fonts: [...loaded.values()], embedded, outlined };
}
const REAL_PDFS = [
  ['/Library/Documentation/License.lpdf/Contents/Resources/English.lproj/License.pdf', 0.97, /software|license/i],
  ['/System/Library/ProductDocuments/ProductGuides/ENERGY STAR.pdf', 0.97, null],
  ['/Library/Documentation/License.lpdf/Contents/Resources/zh_HK.lproj/License.pdf', 0.97, null],
  ['/Applications/Microsoft Word.app/Contents/PlugIns/WordPDE.plugin/Contents/Resources/id.lproj/PreviewNotAvailable.pdf', 0.9, null],
  ['/Applications/Microsoft Word.app/Contents/PlugIns/WordPDE.plugin/Contents/Resources/ja.lproj/PreviewNotAvailable.pdf', 0, null],
  ['/Applications/VirtualBox.app/Contents/MacOS/UserManual.pdf', 0.99, /VirtualBox/],
  ['/Library/Documentation/License.lpdf/Contents/Resources/Japanese.lproj/License.pdf', 0, null],
];
for (const [file, minRatio, expect] of REAL_PDFS) {
  test('real PDF: ' + file.split('/').slice(-2).join('/'), async (t) => {
    if (!exists(file)) { t.skip('not available on this machine'); return; }
    let doc;
    try { doc = await BTPdf.load(new Uint8Array(fs.readFileSync(file))); } catch (e) { t.skip('pdf-core cannot open it: ' + e.message); return; }
    let total = 0, known = 0, txt = '', nfonts = 0, embedded = 0, outlined = 0;
    for (let i = 0; i < Math.min(doc.pageCount, 4); i++) {
      const r = await pageText(doc, i);
      total += r.total; known += r.known; txt += r.text; nfonts += r.fonts.length; embedded += r.embedded; outlined += r.outlined;
      for (const f of r.fonts) assert.ok(typeof f.fallbackFamily === 'string' && f.fallbackFamily.length > 0);
    }
    // every font resource on those pages loads and decodes all byte values
    for (let i = 0; i < Math.min(doc.pageCount, 4); i++) {
      const res = doc.resolve(doc.getPageDict(i).get('Resources')), fonts = res instanceof Map ? doc.resolve(res.get('Font')) : null;
      if (fonts instanceof Map) for (const [, ref] of fonts) { const f = await BTFonts.load(doc, ref); const all = new Uint8Array(512); for (let k = 0; k < 512; k++) all[k] = k & 255; f.decode(all); for (const g of f.decode(Uint8Array.from([0x41, 0x42, 0x43]))) f.getPath(g); }
    }
    t.diagnostic(`${nfonts} fonts, ${total} glyphs, ${total ? (100 * known / total).toFixed(1) : 0}% with Unicode, ${outlined}/${embedded} embedded glyphs with outlines`);
    if (REAL_FP && embedded) assert.ok(outlined / embedded >= 0.99, `outlines ${outlined}/${embedded}`);
    if (minRatio > 0) { assert.ok(total > 20, 'text found'); assert.ok(known / total >= minRatio, `unicode ratio ${known}/${total}`); }
    if (expect) assert.match(txt, expect);
  });
}
