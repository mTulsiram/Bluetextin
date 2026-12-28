'use strict';
// Tests for assets/js/pdf-layout.js (BTLayout). Run: node --test tests/pdf-layout.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const zlib = require('zlib');
const BTPdf = require('../assets/js/pdf-core.js');
const BTLayout = require('../assets/js/pdf-layout.js');

// ---------- helpers ----------
async function roundTrip(doc) { return BTPdf.load(await doc.save()); }
async function contentOf(doc, i) {
  const p = doc.getPageDict(i);
  const c = doc.resolve(p.get('Contents'));
  let out = '';
  for (const s of Array.isArray(c) ? c : [c]) {
    const st = doc.resolve(s);
    if (st instanceof BTPdf.PdfStream) out += Buffer.from(await BTPdf.decodeStream(st, (v) => doc.resolve(v))).toString('latin1') + '\n';
  }
  return out;
}
const WIN = (() => {
  try { return new TextDecoder('windows-1252'); } catch (e) { /* Node without ICU */ }
  const hi = '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178';
  return { decode: (b) => Array.from(b, (c) => (c >= 0x80 && c < 0xA0 ? hi[c - 0x80] : String.fromCharCode(c))).join('') };
})();
function unescapeLit(s) {
  const bytes = [];
  s.replace(/\\([0-7]{1,3}|[\s\S])|([\s\S])/g, (m, e, ch) => {
    if (ch !== undefined) bytes.push(ch.charCodeAt(0) & 255);
    else bytes.push(/^[0-7]+$/.test(e) ? parseInt(e, 8) & 255 : e === 'n' ? 10 : e.charCodeAt(0) & 255);
    return '';
  });
  return WIN.decode(new Uint8Array(bytes));
}
// text of every BT..ET block (one per laid-out line), in content order
function lines(content) {
  const out = [];
  const re = /BT\b([\s\S]*?)\bET/g;
  let m;
  while ((m = re.exec(content))) {
    const parts = [];
    const sre = /\(((?:\\[\s\S]|[^\\)])*)\)\s*Tj/g;
    let t;
    while ((t = sre.exec(m[1]))) parts.push(unescapeLit(t[1]));
    out.push(parts.join(''));
  }
  return out;
}
async function pageTexts(doc) {
  const out = [];
  for (let i = 0; i < doc.pageCount; i++) out.push(lines(await contentOf(doc, i)));
  return out;
}
function png(w, h, f) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 4 + 1) + 1 + x * 4; const v = f(x, y); raw[o] = v[0]; raw[o + 1] = v[1]; raw[o + 2] = v[2]; raw[o + 3] = v[3]; }
  const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const crc = Buffer.alloc(4); crc.writeUInt32BE(BTPdf.crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= (eps || 0.01), (msg || '') + ` expected ${b}, got ${a}`);
const LOREM = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.';

// ---------- fonts and metrics ----------
test('fontName maps families to the 12 standard fonts', () => {
  const f = BTLayout.fontName;
  const cases = [
    ['Arial', false, false, 'Helvetica'], ['Calibri', true, false, 'Helvetica-Bold'], ['Aptos', false, true, 'Helvetica-Oblique'],
    ['Segoe UI', true, true, 'Helvetica-BoldOblique'], ['Verdana'], ['Tahoma'], ['Roboto'], ['Open Sans'], ['Century Gothic'],
    ['Franklin Gothic Book'], ['Avenir Book'], ['sans-serif'], ['Microsoft Sans Serif'], ['Noto Sans'],
    ['Times New Roman', false, false, 'Times-Roman'], ['Cambria', true, false, 'Times-Bold'], ['Georgia', false, true, 'Times-Italic'],
    ['Garamond', true, true, 'Times-BoldItalic'], ['Book Antiqua', false, false, 'Times-Roman'], ['Palatino Linotype', false, false, 'Times-Roman'],
    ['serif', false, false, 'Times-Roman'], ['Roboto Slab', false, false, 'Times-Roman'], ['Noto Serif', false, false, 'Times-Roman'],
    ['Courier New', false, false, 'Courier'], ['Consolas', true, false, 'Courier-Bold'], ['Menlo', false, true, 'Courier-Oblique'],
    ['monospace', true, true, 'Courier-BoldOblique'], ['Noto Sans Mono', false, false, 'Courier'], ['SFMono-Regular', false, false, 'Courier'],
    ['Helvetica-BoldOblique', false, false, 'Helvetica-BoldOblique'], ['Times-Roman', true, false, 'Times-Bold'], ['Courier-Oblique', false, false, 'Courier-Oblique'],
    ['TimesNewRomanPS-BoldItalicMT', false, false, 'Times-BoldItalic'], ['Arial-BoldMT', false, false, 'Helvetica-Bold'], ['Arial Black', false, false, 'Helvetica-Bold'],
    ['"Cambria", Georgia, serif', false, false, 'Times-Roman'], ['Wingdings', false, false, 'Helvetica'], [null, false, false, 'Helvetica'], ['', true, false, 'Helvetica-Bold'],
  ];
  for (const [fam, b, i, want] of cases) assert.strictEqual(f(fam, b, i), want || 'Helvetica', String(fam));
  for (const n of BTLayout.FONTS) assert.ok(BTPdf.FONTS.includes(n), n);
});

test('measure uses exact AFM widths (ASCII matches BTPdf, italics and WinAnsi upper half are right)', () => {
  for (const font of ['Helvetica', 'Helvetica-Bold', 'Times-Roman', 'Times-Bold', 'Courier']) {
    const s = 'The quick brown fox jumps over the lazy dog 0123456789 !?&%$';
    near(BTLayout.measure(s, font, 11), BTPdf.widthOf(s, font, 11), 1e-9, font);
  }
  near(BTLayout.measure('m', 'Times-Italic', 10), 7.22, 1e-9);        // Times-Roman 'm' is 7.78
  near(BTLayout.measure('a', 'Times-BoldItalic', 10), 5.0, 1e-9);
  near(BTLayout.measure('\u2022', 'Helvetica', 10), 3.5, 1e-9);       // bullet 350
  near(BTLayout.measure('\u2014', 'Times-Roman', 10), 10, 1e-9);      // emdash 1000
  near(BTLayout.measure('\u2019', 'Helvetica', 10), 2.22, 1e-9);      // quoteright 222
  near(BTLayout.measure('\u00e9t\u00e9', 'Helvetica', 10), 5.56 * 2 + 2.78, 1e-9);
  near(BTLayout.measure('ab', 'Arial', 10), BTPdf.widthOf('ab', 'Helvetica', 10), 1e-9);
  assert.strictEqual(BTLayout.measure('', 'Courier', 12), 0);
  near(BTLayout.lineHeight('Helvetica', 10), 11.5, 0.01);
  assert.ok(BTLayout.metrics('Times-Roman').ascent > 0.8);
});

test('encode: WinAnsi mapping, equivalents and unsupported counting', () => {
  let e = BTLayout.encode('Caf\u00e9 \u20ac5 \u201cq\u201d \u2013 \u2026');
  assert.strictEqual(e.unsupported, 0);
  assert.deepStrictEqual(Array.from(e.codes.slice(0, 5)), [67, 97, 102, 0xE9, 32]);
  assert.ok(e.codes.includes(0x80) && e.codes.includes(0x93) && e.codes.includes(0x96) && e.codes.includes(0x85));
  e = BTLayout.encode('\ufb01x\u00a0y\u2009z\u200bw');                 // ligature, nbsp, thin space, zero-width space: not counted
  assert.strictEqual(e.unsupported, 0);
  e = BTLayout.encode('e\u0301');                                       // combining acute -> NFC e-acute
  assert.deepStrictEqual(Array.from(e.codes), [0xE9]);
  e = BTLayout.encode('\u0141\u00f3d\u017a \u4e2d\u6587 \u041f\u0440\u0438 \ud83d\ude00');
  assert.strictEqual(e.unsupported, 8);                                // L-stroke, z-acute, 2 CJK, 3 Cyrillic, 1 emoji
  assert.strictEqual(String.fromCharCode.apply(null, e.codes.slice(0, 4)), 'L\u00f3dz');
  assert.ok(e.samples.includes('\u4e2d') && e.samples.includes('\ud83d\ude00'));
  assert.ok(e.codes.includes(63));
});

test('wrapText breaks at a known width, keeps spaces right, splits over-long words', () => {
  const w = BTLayout.measure('alpha beta', 'Helvetica', 11);
  assert.deepStrictEqual(BTLayout.wrapText('alpha beta alpha beta gamma', 'Helvetica', 11, w), ['alpha beta', 'alpha beta', 'gamma']);
  assert.deepStrictEqual(BTLayout.wrapText('alpha beta alpha beta', 'Helvetica', 11, w - 0.05), ['alpha', 'beta', 'alpha', 'beta']);
  assert.deepStrictEqual(BTLayout.wrapText('a  b', 'Helvetica', 11, 1000), ['a  b']);
  assert.deepStrictEqual(BTLayout.wrapText('one\ntwo\n', 'Helvetica', 11, 1000), ['one', 'two', '']);
  const long = BTLayout.wrapText('x'.repeat(100), 'Courier', 10, 60);   // 6pt per char -> 10 per line
  assert.strictEqual(long.length, 10);
  assert.ok(long.every((l) => l === 'xxxxxxxxxx'));
  const url = BTLayout.wrapText('https://example.com/some/long/path/segments/here', 'Courier', 10, 150);
  assert.strictEqual(url.join(''), 'https://example.com/some/long/path/segments/here');
  assert.ok(url.slice(0, -1).every((l) => l.endsWith('/')), url.join('|'));
  assert.deepStrictEqual(BTLayout.wrapText('well-known words', 'Helvetica', 11, BTLayout.measure('well-kno', 'Helvetica', 11)), ['well-', 'known', 'words']);
  const shy = BTLayout.wrapText('Donau\u00addampf\u00adschiff', 'Helvetica', 11, BTLayout.measure('Donaudampf-', 'Helvetica', 11) + 0.1);
  assert.deepStrictEqual(shy, ['Donaudampf-', 'schiff']);
});

// ---------- documents ----------
test('basic document round-trips: pages, fonts, text operators, info', async () => {
  const L = BTLayout.create({ title: 'Layout test', author: 'BlueTEXT' });
  L.addParagraph('Plain string paragraph');
  L.addParagraph({ runs: [{ text: 'Bold ', bold: true }, { text: 'serif italic', family: 'Georgia', italic: true }, { text: ' mono', font: 'Courier New' }], spacing: { before: 6, after: 6 } });
  const doc = await L.finish();
  assert.strictEqual(L.stats.pages, 1);
  assert.strictEqual(L.doc, doc);
  const d2 = await roundTrip(doc);
  assert.strictEqual(d2.pageCount, 1);
  assert.deepStrictEqual(d2.getPages()[0].box.map((v) => Math.round(v * 100) / 100), [0, 0, 595.28, 841.89]);
  assert.strictEqual(d2.getInfo().Title, 'Layout test');
  const c = await contentOf(d2, 0);
  assert.deepStrictEqual(lines(c), ['Plain string paragraph', 'Bold serif italic mono']);
  assert.strictEqual((c.match(/\bBT\b/g) || []).length, 2, 'one BT..ET per line');
  const fonts = d2.resolve(d2.resolve(d2.getPageDict(0).get('Resources')).get('Font'));
  const names = Array.from(fonts.values()).map((r) => d2.resolve(r).get('BaseFont').name).sort();
  assert.deepStrictEqual(names, ['Courier', 'Helvetica', 'Helvetica-Bold', 'Times-Italic']);
  // first baseline: top margin + line box (1.15 x single spacing) - descent
  const m = /BT ([\d.]+) ([\d.]+) Td/.exec(c);
  near(+m[1], 72, 0.001);
  near(+m[2], 841.89 - 72 - (11 * 1.15 * 1.15 - 11 * 0.245), 0.01);
});

test('paragraph wrapping at an exact width, alignment and justification', async () => {
  const w = BTLayout.measure('alpha beta', 'Helvetica', 11);
  const L = BTLayout.create({ margins: { top: 72, bottom: 72, left: 100, right: 595.28 - 100 - w } });
  L.addParagraph({ text: 'alpha beta alpha beta gamma' });
  L.addParagraph({ text: 'alpha beta gamma', align: 'right' });
  L.addParagraph({ text: 'alpha beta gamma', align: 'center' });
  L.addParagraph({ text: 'alpha bet alpha beta gamma', align: 'justify' });
  const doc = await roundTrip(await L.finish());
  const c = await contentOf(doc, 0);
  assert.deepStrictEqual(lines(c), ['alpha beta', 'alpha beta', 'gamma', 'alpha beta', 'gamma', 'alpha beta', 'gamma', 'alpha bet', 'alpha beta', 'gamma']);
  const xs = Array.from(c.matchAll(/BT ([\d.]+) [\d.]+ Td/g)).map((m) => +m[1]);
  near(xs[0], 100, 0.01); near(xs[2], 100, 0.01);
  near(xs[3], 100, 0.01);                                                     // right: full line
  near(xs[4], 100 + w - BTLayout.measure('gamma', 'Helvetica', 11), 0.01);   // right: short line
  near(xs[6], 100 + (w - BTLayout.measure('gamma', 'Helvetica', 11)) / 2, 0.01); // center
  const blocks = c.match(/BT[\s\S]*?ET/g);
  const tw = /([\d.]+) Tw/.exec(blocks[7]);
  assert.ok(tw, 'justified line sets word spacing');
  near(+tw[1], w - BTLayout.measure('alpha bet', 'Helvetica', 11), 0.01);   // the single space absorbs the slack
  assert.ok(/(^|\s)0 Tw/.test(blocks[8]), 'a line that already fits resets the word spacing');
  assert.ok(!/Tw/.test(blocks[9]), 'last line of a justified paragraph is not stretched');
});

test('tabs: default stops every 36pt, right tab with dot leader, hanging-indent list marker', async () => {
  const L = BTLayout.create({ margins: 72 });
  L.addParagraph({ text: 'a\tb' });
  L.addParagraph({ text: 'Chapter\t12', tabs: [{ pos: 300, align: 'right', leader: 'dot' }] });
  L.addParagraph({ runs: [{ text: 'Item text' }], list: { marker: '\u2022', level: 0 } });
  L.addParagraph({ runs: [{ text: 'First' }], list: { level: 0, format: 'decimal' } });
  L.addParagraph({ runs: [{ text: 'Second' }], list: { level: 0, format: 'decimal' } });
  L.addParagraph({ runs: [{ text: 'Sub' }], list: { level: 1, format: 'lowerLetter' } });
  const doc = await roundTrip(await L.finish());
  const c = await contentOf(doc, 0);
  const blocks = c.match(/BT[\s\S]*?ET/g);
  const td = (b) => Array.from(b.matchAll(/(-?[\d.]+) (-?[\d.]+) Td/g)).map((m) => +m[1]);
  near(td(blocks[0])[1], 36, 0.01);                                           // 'b' starts at the 36pt stop
  const l1 = lines(blocks[1])[0];
  assert.ok(/^Chapter\.{5,}12$/.test(l1), l1);
  const t1 = td(blocks[1]);
  near(t1[0] + t1.slice(1).reduce((a, b) => a + b, 0) + BTLayout.measure('12', 'Helvetica', 11), 72 + 300, 0.01); // '12' ends at the stop
  assert.strictEqual(lines(blocks[2])[0], '\u2022Item text');
  const t2 = td(blocks[2]);
  near(t2[0], 72 + 18, 0.01);                                                 // marker at left - hanging
  near(t2[0] + t2[1], 72 + 36, 0.01);                                         // text at the left indent
  assert.deepStrictEqual(lines(c).slice(3), ['1.First', '2.Second', 'a.Sub']);
});

test('pagination: exact line heights give a predictable page count', async () => {
  const L = BTLayout.create({ margins: 72 });
  for (let i = 0; i < 100; i++) L.addParagraph({ text: 'Line ' + i, spacing: { lineExact: 20 } });
  const doc = await roundTrip(await L.finish());
  // content height 697.89 -> 34 lines of 20pt per page
  assert.strictEqual(doc.pageCount, 3);
  const pages = await pageTexts(doc);
  assert.deepStrictEqual(pages.map((p) => p.length), [34, 34, 32]);
  assert.strictEqual(pages[1][0], 'Line 34');
});

test('widow/orphan control and keepWithNext', async () => {
  // 30 filler lines of 20pt leave 97.89pt = 4 lines of 20pt on page 1
  const make = (n, extra) => {
    const L = BTLayout.create({ margins: 72 });
    for (let i = 0; i < 30; i++) L.addParagraph({ text: 'filler ' + i, spacing: { lineExact: 20 } });
    if (extra) extra(L);
    L.addParagraph({ text: Array.from({ length: n }, (_, k) => 'L' + k).join('\n'), spacing: { lineExact: 20 } });
    return L;
  };
  let doc = await roundTrip(await make(5).finish());               // 4 fit, 1 would be a widow -> 3 | 2
  let pages = await pageTexts(doc);
  assert.deepStrictEqual(pages[0].slice(30), ['L0', 'L1', 'L2']);
  assert.deepStrictEqual(pages[1], ['L3', 'L4']);
  doc = await roundTrip(await make(3, (L) => { for (let i = 0; i < 3; i++) L.addParagraph({ text: 'more', spacing: { lineExact: 20 } }); }).finish());
  pages = await pageTexts(doc);                                    // 1 line left: orphan -> whole paragraph moves
  assert.deepStrictEqual(pages[1], ['L0', 'L1', 'L2']);
  doc = await roundTrip(await make(6, (L) => { L.addParagraph({ text: 'HEADING', keepWithNext: true, spacing: { lineExact: 20 } }); L.addParagraph({ text: 'x', spacing: { lineExact: 20 } }); L.addParagraph({ text: 'y', spacing: { lineExact: 20 } }); }).finish());
  pages = await pageTexts(doc);                                    // heading fits but the next paragraph's first lines don't... both stay together
  const hp = pages.findIndex((p) => p.includes('HEADING'));
  assert.ok(hp >= 0 && pages[hp].indexOf('x') === pages[hp].indexOf('HEADING') + 1);
  const L2 = BTLayout.create({ margins: 72 });
  for (let i = 0; i < 33; i++) L2.addParagraph({ text: 'filler', spacing: { lineExact: 20 } });
  L2.addParagraph({ text: 'HEADING', keepWithNext: true, spacing: { lineExact: 20 } });
  L2.addParagraph({ text: 'body', spacing: { lineExact: 20 } });
  pages = await pageTexts(await roundTrip(await L2.finish()));
  assert.deepStrictEqual(pages[1], ['HEADING', 'body']);           // the heading moved to the next page
});

test('spacing before is suppressed at the top of a page after a natural break, kept after an explicit one', async () => {
  const L = BTLayout.create({ margins: 72 });
  for (let i = 0; i < 34; i++) L.addParagraph({ text: 'f', spacing: { lineExact: 20 } });
  L.addParagraph({ text: 'natural', spacing: { lineExact: 20, before: 30 } });
  L.addPageBreak();
  L.addParagraph({ text: 'explicit', spacing: { lineExact: 20, before: 30 } });
  const doc = await roundTrip(await L.finish());
  assert.strictEqual(doc.pageCount, 3);
  const y = async (i) => +/BT [\d.]+ ([\d.]+) Td/.exec(await contentOf(doc, i))[1];
  const top = 841.89 - 72, base = 20 - 11 * 0.245;
  near(await y(1), top - base, 0.01);
  near(await y(2), top - 30 - base, 0.01);
});

test('tables: header rows repeat, rows stay in order, long rows split across pages', async () => {
  const L = BTLayout.create({ margins: 72 });
  const rows = [{ header: true, cells: [{ text: 'HEAD-A' }, { text: 'HEAD-B' }] }];
  for (let i = 0; i < 120; i++) rows.push({ cells: [{ text: 'r' + i }, { text: 'value ' + i }] });
  L.addTable({ columns: [100, 200], rows });
  const tall = Array.from({ length: 90 }, (_, k) => 'tall ' + k).join('\n');
  L.addTable({ columns: [300], rows: [{ header: true, cells: ['H2'] }, { cells: [tall] }] });
  const doc = await roundTrip(await L.finish());
  const pages = await pageTexts(doc);
  assert.ok(pages.length >= 5, 'pages ' + pages.length);
  const all = [].concat(...pages);
  for (let i = 0; i < 120; i++) assert.strictEqual(all.filter((t) => t === 'r' + i).length, 1, 'r' + i);
  for (let k = 0; k < 90; k++) assert.strictEqual(all.filter((t) => t === 'tall ' + k).length, 1, 'tall ' + k);
  assert.ok(all.indexOf('r119') < all.indexOf('tall 0'));
  const t1Pages = pages.filter((p) => p.some((t) => /^r\d+$/.test(t)));
  assert.ok(t1Pages.length >= 3);
  for (const p of t1Pages) assert.strictEqual(p.filter((t) => t === 'HEAD-A').length, 1);
  const t2Pages = pages.filter((p) => p.some((t) => /^tall /.test(t)));
  assert.ok(t2Pages.length >= 2, 'the tall row splits');
  for (const p of t2Pages) assert.ok(p.includes('H2'), 'header repeated above the split row');
  for (let k = 0; k < 89; k++) assert.ok(all.indexOf('tall ' + k) < all.indexOf('tall ' + (k + 1)));
});

test('tables: column scaling, colSpan, rowSpan, vMerge, nested tables, borders and fills', async () => {
  const L = BTLayout.create({ margins: 72 });
  L.addTable({
    columns: [400, 400], borders: { width: 1, color: [1, 0, 0] }, rows: [
      { cells: [{ text: 'wide span', colSpan: 2, fill: [0, 1, 0] }] },
      { cells: [{ text: 'tall', rowSpan: 2, vAlign: 'bottom' }, { text: 'r1' }] },
      { cells: [{ text: 'r2' }] },
      { cells: [{ blocks: [{ type: 'paragraph', runs: [{ text: 'docx cell' }] }], vMerge: 'restart' }, { content: [{ kind: 'table', columns: [50, 50], rows: [{ cells: ['n1', 'n2'] }] }] }] },
      { cells: [{ vMerge: 'continue' }, { text: 'after merge', borders: null }] },
    ],
  });
  L.addTable({ columns: [0.25, 0.75], borders: null, rows: [{ cells: ['quarter', 'three quarters'] }] });
  const doc = await roundTrip(await L.finish());
  const c = await contentOf(doc, 0);
  const t = lines(c);
  for (const s of ['wide span', 'tall', 'r1', 'r2', 'docx cell', 'n1', 'n2', 'after merge', 'quarter', 'three quarters']) assert.ok(t.includes(s), s);
  assert.ok(/1 0 0 rg\n[^\n]*re f/.test(c) || c.includes('1 0 0 rg'), 'red borders drawn');
  assert.ok(c.includes('0 1 0 rg'), 'green fill drawn');
  // two 400pt columns scaled to the 451.28pt content width
  const red = c.slice(c.indexOf('1 0 0 rg'));
  const rects = Array.from(red.matchAll(/(-?[\d.]+) (-?[\d.]+) ([\d.]+) ([\d.]+) re/g)).map((m) => m.slice(1).map(Number));
  const widest = Math.max(...rects.map((r) => r[2]));
  near(widest, 451.28 + 1, 0.05);
  // rowSpan cell bottom-aligned: 'tall' baseline is below 'r1'
  const ys = {};
  for (const m of c.matchAll(/BT ([\d.]+) ([\d.]+) Td[^\n]*?\(([^)]*)\) Tj/g)) ys[m[3]] = +m[2];
  assert.ok(ys.tall < ys.r1 && Math.abs(ys.tall - ys.r2) < 0.01, JSON.stringify(ys));
  // fraction columns
  const xq = +new RegExp('BT ([\\d.]+) [\\d.]+ Td[^\\n]*\\(three quarters\\)').exec(c)[1];
  near(xq, 72 + 0.25 * 451.28 + 4, 0.01);
});

test('images: embedded once, scaled to fit, aspect kept, moved to the next page when they do not fit', async () => {
  const L = BTLayout.create({ margins: 72 });
  const p = png(400, 200, (x, y) => [x % 256, y, 128, 255]);
  L.addImage({ bytes: p });                                   // 300x150pt natural (96 dpi) -> fits
  L.addImage({ bytes: p, width: 1000, align: 'center' });     // scaled to the content width
  L.addImage({ bytes: p, width: 200, height: 400 });          // does not fit after the others -> next page
  const img = await L.doc.embedPng(p);
  L.addParagraph({ runs: [{ text: 'inline ' }, { image: img, width: 20, height: 10 }, { text: ' after' }] });
  const doc = await roundTrip(await L.finish());
  assert.strictEqual(doc.pageCount, 2);
  const imgs = doc.listImages();
  assert.ok(imgs.length >= 2);
  assert.strictEqual(new Set(imgs.filter((i) => i.width === 400).map((i) => i.id)).size <= 2, true);
  const c0 = await contentOf(doc, 0), c1 = await contentOf(doc, 1);
  const cms = (c) => Array.from(c.matchAll(/q ([\d.]+) 0 0 ([\d.]+) (-?[\d.]+) (-?[\d.]+) cm \/\w+ Do Q/g)).map((m) => m.slice(1).map(Number));
  const a = cms(c0), b = cms(c1);
  assert.strictEqual(a.length, 2);
  near(a[0][0], 300, 0.01); near(a[0][1], 150, 0.01); near(a[0][2], 72, 0.01);
  near(a[1][0], 451.28, 0.01); near(a[1][1], 225.64, 0.01); near(a[1][2], 72, 0.01);
  assert.strictEqual(b.length, 2);
  near(b[0][0], 200, 0.01); near(b[0][1], 400, 0.01);
  near(b[0][3], 841.89 - 72 - 400, 0.01, 'placed at the top of page 2');
  near(b[1][0], 20, 0.01); near(b[1][1], 10, 0.01);
  assert.deepStrictEqual(lines(c1), ['inline  after']);
  const L2 = BTLayout.create({ margins: 72 });
  L2.addImage({ bytes: p, width: 100, height: 5000 });       // taller than a page: scaled down, aspect kept
  const c2 = await contentOf(await roundTrip(await L2.finish()), 0);
  const t = cms(c2)[0];
  near(t[1], 697.89, 0.01); near(t[0], 100 * 697.89 / 5000, 0.01);
});

test('JPEG from the system embeds as DCT (skipped if unavailable)', async (t) => {
  const f = '/Applications/GarageBand.app/Contents/Resources/glossary-background-01.jpg';
  if (!fs.existsSync(f)) { t.skip('no system JPEG'); return; }
  const bytes = new Uint8Array(fs.readFileSync(f));
  const L = BTLayout.create();
  L.addImage({ bytes, width: 100 });
  L.addImage({ bytes, width: 50 });
  const doc = await roundTrip(await L.finish());
  const imgs = doc.listImages();
  assert.strictEqual(new Set(imgs.map((i) => i.id)).size, 1, 'identical bytes share one XObject');
  assert.strictEqual(imgs[0].filter, 'DCTDecode');
});

test('headers and footers: {page}/{pages}, functions, per-section settings', async () => {
  const L = BTLayout.create({ margins: 72 });
  L.setHeaderFooter({ header: (p, total) => (p === 1 ? null : { text: 'Header ' + p + '/' + total, align: 'right' }), footer: 'Page {page} of {pages}' });
  for (let i = 0; i < 80; i++) L.addParagraph({ text: 'Body ' + i, spacing: { lineExact: 20 } });
  L.setPage({ orientation: 'landscape' });
  L.addParagraph('Landscape body');
  const doc = await roundTrip(await L.finish());
  const n = doc.pageCount;
  assert.strictEqual(n, 4);
  const pages = await pageTexts(doc);
  for (let i = 0; i < n; i++) {
    assert.ok(pages[i].includes('Page ' + (i + 1) + ' of ' + n), 'footer on page ' + (i + 1));
    assert.strictEqual(pages[i].includes('Header ' + (i + 1) + '/' + n), i > 0);
  }
  const g = doc.getPages();
  assert.ok(g[3].width > g[3].height && g[0].width < g[0].height);
  const c = await contentOf(doc, 0);
  const fy = +new RegExp('BT [\\d.]+ ([\\d.]+) Td[^\\n]*\\(Page 1 of').exec(c)[1];
  assert.ok(fy > 20 && fy < 72, 'footer sits in the bottom margin: ' + fy);
});

test('unsupported characters are counted with samples; links become URI annotations', async () => {
  const L = BTLayout.create();
  L.addParagraph({ runs: [{ text: 'Greek \u03b1\u03b2\u03b3 and CJK \u65e5\u672c and ok \u00e9 ' }, { text: 'site', link: 'https://example.com/a b', underline: true }] });
  L.setHeaderFooter({ footer: '\u2603 {page}' });
  const doc = await roundTrip(await L.finish());
  assert.strictEqual(L.stats.unsupportedChars, 6);
  assert.deepStrictEqual(L.stats.unsupportedSamples.slice(0, 5), ['\u03b1', '\u03b2', '\u03b3', '\u65e5', '\u672c']);
  assert.ok(L.stats.unsupportedSamples.includes('\u2603'));
  const t = lines(await contentOf(doc, 0));
  assert.ok(t[0].startsWith('Greek ??? and CJK ?? and ok \u00e9 site'), t[0]);
  const annots = doc.resolve(doc.getPageDict(0).get('Annots'));
  assert.strictEqual(annots.length, 1);
  const a = doc.resolve(annots[0]);
  assert.strictEqual(a.get('Subtype').name, 'Link');
  const uri = Buffer.from(doc.resolve(a.get('A')).get('URI').bytes).toString('latin1');
  assert.strictEqual(uri, 'https://example.com/a%20b');
  const r = a.get('Rect');
  assert.ok(r[2] - r[0] > 10 && r[3] - r[1] > 8, JSON.stringify(r));
});

test('drawTextBox: wrapping, alignment, vertical anchoring, autoFit and rotation on an existing page', async () => {
  const doc = BTPdf.createDocument();
  doc.addPage(720, 540);
  const box = { x: 100, y: 100, w: 200, h: 120 };
  const r1 = BTLayout.drawTextBox(doc, 0, Object.assign({}, box, { paragraphs: [{ runs: [{ text: 'Top left', size: 20 }] }] }));
  assert.strictEqual(r1.overflow, false); assert.strictEqual(r1.scale, 1); assert.strictEqual(r1.lineCount, 1);
  near(r1.height, 20 * 1.15, 0.01);
  const r2 = BTLayout.drawTextBox(doc, 0, Object.assign({}, box, { vAlign: 'bottom', paragraphs: [{ runs: [{ text: 'Bottom right', size: 20 }], align: 'right' }] }));
  assert.strictEqual(r2.lineCount, 1);
  const big = { runs: [{ text: (LOREM + ' ').repeat(4), size: 24 }], align: 'justify' };
  const r3 = BTLayout.drawTextBox(doc, 0, Object.assign({}, box, { paragraphs: [big] }));
  assert.strictEqual(r3.overflow, true);
  const r4 = BTLayout.drawTextBox(doc, 0, Object.assign({}, box, { autoFit: true, vAlign: 'middle', paragraphs: [big] }));
  assert.ok(r4.scale < 0.5 && r4.scale > 0.1, 'scale ' + r4.scale);
  assert.strictEqual(r4.overflow, false);
  assert.ok(r4.height <= 120 + 0.01);
  const r5 = BTLayout.drawTextBox(doc, 0, { x: 400, y: 300, w: 100, h: 40, rotate: 90, wrap: false, paragraphs: ['No wrap even though this is long'] });
  assert.strictEqual(r5.lineCount, 1);
  const d2 = await roundTrip(doc);
  const c = await contentOf(d2, 0);
  const ys = Array.from(c.matchAll(/BT ([\d.]+) ([\d.]+) Td[^\n]*?\((Top left|Bottom right)\)/g)).map((m) => [m[3], +m[1], +m[2]]);
  near(ys[0][2], 100 + 120 - (20 * 1.15 - 20 * 0.245), 0.01);
  near(ys[1][2], 100 + 20 * 0.245, 0.01);
  near(ys[1][1] + BTLayout.measure('Bottom right', 'Helvetica', 20), 300, 0.01);
  assert.ok(/(^|\n)q 1 0 0 1 0 0 cm 0 1 -1 0 770 -130 cm/.test(c), 'rotation matrix about the box centre');
});

test('drawTextBox works on rotated pages of a loaded PDF and maps links to user space', async () => {
  const src = BTPdf.createDocument();
  src.addPage(600, 400);
  src.rotatePages([0], 90);
  const doc = await roundTrip(src);
  const g = doc.getPages()[0];
  assert.strictEqual(g.width, 400);
  BTLayout.drawTextBox(doc, 0, { x: 10, y: 10, w: 200, h: 50, paragraphs: [{ runs: [{ text: 'link', link: 'https://example.org' }] }] });
  const d2 = await roundTrip(doc);
  const a = d2.resolve(d2.resolve(d2.getPageDict(0).get('Annots'))[0]);
  const r = a.get('Rect');
  // displayed (x, y) -> user (W - y, x) for /Rotate 90 on a 600x400 MediaBox
  assert.ok(r[0] > 500 && r[2] <= 590 && r[1] >= 10 && r[3] < 60, JSON.stringify(r));
});

test('paragraph borders, shading, highlight, underline, strike, super/subscript produce drawing operators', async () => {
  const L = BTLayout.create();
  L.addParagraph({ runs: [{ text: 'boxed' }], border: { width: 1, color: [0, 0, 1] }, shading: [0.9, 0.9, 0.9] });
  L.addParagraph({ runs: [{ text: 'joined' }], border: { width: 1, color: [0, 0, 1] }, shading: [0.9, 0.9, 0.9] });
  L.addParagraph({ runs: [{ text: 'hi', highlight: [1, 1, 0] }, { text: 'under', underline: true }, { text: 'gone', strike: true }, { text: 'x' }, { text: '2', vertAlign: 'superscript' }, { text: 'y' }, { text: 'i', vertAlign: 'subscript' }] });
  L.addRule({ width: 2, color: [1, 0, 0] });
  const doc = await roundTrip(await L.finish());
  const c = await contentOf(doc, 0);
  assert.ok(c.includes('0.9 g'), 'shading');
  assert.ok(c.includes('0 0 1 rg'), 'border colour');
  assert.ok(c.includes('1 1 0 rg'), 'highlight');
  assert.ok(/ Ts\b/.test(c) && /\b7\.15 Tf/.test(c), 'super/subscript: smaller size and rise');
  assert.ok(c.includes('1 0 0 rg'), 'rule');
  const t = lines(c);
  assert.deepStrictEqual(t.slice(0, 3), ['boxed', 'joined', 'hiundergonex2yi']);
  // the two bordered paragraphs form one box: exactly one top and one bottom border line across the width
  const fullWidth = Array.from(c.matchAll(/(-?[\d.]+) (-?[\d.]+) ([\d.]+) 1 re f/g)).filter((m) => +m[3] > 400);
  assert.strictEqual(fullWidth.length, 2, 'top border of the first + bottom border of the last paragraph');
});

test('sections, page breaks, spacers and page sizes', async () => {
  const L = BTLayout.create({ pageSize: 'Letter', margins: { top: 36, bottom: 36, left: 36, right: 36 } });
  L.setPage({ size: 'A5' });                         // nothing added yet: changes the first section
  L.addParagraph('A5 page');
  L.addPageBreak();
  L.addPageBreak();                                  // consecutive breaks make a blank page
  L.addParagraph('after two breaks');
  L.setPage({ width: 300, height: 300, margins: 20 });
  L.addSpacer(1000);                                 // a spacer never carries over
  L.addParagraph('square');
  L.addPageBreak();                                  // trailing break: no empty last page
  const doc = await roundTrip(await L.finish());
  const g = doc.getPages().map((p) => [Math.round(p.width), Math.round(p.height)]);
  assert.deepStrictEqual(g, [[420, 595], [420, 595], [420, 595], [300, 300], [300, 300]]);
  const pages = await pageTexts(doc);
  assert.deepStrictEqual(pages, [['A5 page'], [], ['after two breaks'], [], ['square']]);
});

test('BTDocx-style blocks are accepted through L.add', async () => {
  const L = BTLayout.create();
  L.add([
    { type: 'paragraph', runs: [{ text: 'Heading', bold: true, size: 16, font: 'Calibri Light', color: [0.2, 0.3, 0.5] }], align: 'left', indent: { left: 0, right: 0, firstLine: 0, hanging: 0 }, spacing: { before: 12, after: 6, line: 1.08, lineRule: 'auto' }, headingLevel: 1, style: 'Heading1', list: null, pageBreakBefore: false, keepNext: true, shading: null },
    { type: 'paragraph', runs: [{ text: 'Body with ' }, { text: 'link', link: 'https://example.com', color: [0, 0, 1], underline: true }, { text: '', break: 'line' }, { text: 'second line' }, { text: '', break: 'page' }, { text: 'after page break' }], spacing: { before: 0, after: 8, line: 14, lineRule: 'exact' } },
    { type: 'table', grid: [100, 100], rows: [{ height: 20, header: true, cells: [{ blocks: [{ type: 'paragraph', runs: [{ text: 'c1' }] }], width: 100, gridSpan: 1, vMerge: null, shading: [0.8, 0.8, 0.8], borders: null, vAlign: 'center' }, { blocks: [], width: 100, gridSpan: 1, vMerge: null, shading: null, borders: null, vAlign: null }] }], borders: { top: { width: 0.5, color: [0, 0, 0] }, bottom: { width: 0.5 }, left: null, right: null, insideH: null, insideV: null }, align: 'center', indent: 0 },
    { type: 'pageBreak' },
    { type: 'section', page: { width: 842, height: 595, margins: { top: 50, right: 50, bottom: 50, left: 50 } } },
    { type: 'paragraph', runs: [{ text: 'landscape' }] },
  ]);
  const doc = await roundTrip(await L.finish());
  const pages = await pageTexts(doc);
  assert.deepStrictEqual(pages.map((p) => p.join('|')), ['Heading|Body with link|second line', 'after page break|c1', 'landscape']);
  assert.ok(doc.getPages()[2].width > doc.getPages()[2].height);
});

test('robustness: odd inputs never throw and every page is valid', async () => {
  const L = BTLayout.create({ margins: -5, size: NaN, font: {} });
  L.addParagraph(null);
  L.addParagraph({ runs: [null, 5, 'str', { text: null }, { text: 'NaN size', size: NaN, color: 'nope', font: 42 }, { image: {} }] });
  L.addParagraph({ runs: [{ text: 'x'.repeat(5000) }] });                     // one enormous word
  L.addParagraph({ runs: [{ text: 'huge', size: 5000 }] });                    // taller than the page
  L.addParagraph({ indent: { left: 10000 }, text: 'indent wider than the page' });
  L.addParagraph({ text: 'tabs\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\tend', tabs: [{ pos: 'x' }, null, { pos: 5000, align: 'right' }] });
  L.addTable({ rows: [] });
  L.addTable({ rows: [{ cells: [] }] });
  L.addTable({ columns: [-1, 'a'], rows: [{ cells: [{ text: 'a', colSpan: 99, rowSpan: 99 }] }, { cells: [{ text: 'b' }, { text: 'c' }, { text: 'd' }] }, null, [{ text: 'array row' }]] });
  let nested = { kind: 'table', rows: [{ cells: ['deep'] }] };
  for (let i = 0; i < 12; i++) nested = { kind: 'table', rows: [{ cells: [{ content: [nested] }] }] };
  L.addTable(nested);
  L.addTable({ columns: [100], rows: [{ height: 5, heightRule: 'exact', cells: [{ text: LOREM }] }] });
  L.addImage({});
  L.addImage({ bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) });
  L.addImage({ img: { id: 99999, width: 10, height: 10 } });
  L.addRule({ width: 'x', length: -3 });
  L.addSpacer(-10);
  L.add({ kind: 'mystery' });
  L.setHeaderFooter({ header: () => { throw new Error('boom'); }, footer: { runs: 'not an array' } });
  const doc = await L.finish();
  const d2 = await roundTrip(doc);
  assert.ok(d2.pageCount >= 3);
  for (let i = 0; i < d2.pageCount; i++) await contentOf(d2, i);
  assert.ok(L.stats.warnings.length > 0);
  const all = [].concat(...(await pageTexts(d2)));
  assert.strictEqual(all.join('').split('x').length - 1 >= 5000, true, 'the long word is kept, split over lines');
  assert.ok(!all.includes('deep') && L.stats.warnings.some((w) => /nested deeper/.test(w)), 'over-deep nesting is skipped with a warning');
  assert.ok(L.stats.warnings.some((w) => /header could not be drawn: boom/.test(w)));
  assert.throws(() => L.addParagraph('late'), /finish/);
  assert.strictEqual(await L.finish(), doc);
});

test('performance: a long document with a big table lays out quickly and compactly', async () => {
  const t0 = Date.now();
  const L = BTLayout.create();
  for (let i = 0; i < 1500; i++) L.addParagraph({ runs: [{ text: LOREM + ' ' + LOREM }, { text: ' bold ' + i, bold: true }], align: i % 2 ? 'justify' : 'left', spacing: { after: 4 } });
  const rows = [{ header: true, cells: ['#', 'Name', 'Value'] }];
  for (let i = 0; i < 2000; i++) rows.push({ cells: [String(i), 'Name ' + i, (i * 3.25).toFixed(2)] });
  L.addTable({ columns: [50, 250, 100], rows });
  const doc = await L.finish();
  const bytes = await doc.save();
  const ms = Date.now() - t0;
  assert.ok(ms < 15000, 'took ' + ms + 'ms');
  assert.ok(L.stats.pages > 100);
  const d2 = await BTPdf.load(bytes);
  const c = await contentOf(d2, 1);
  const bt = (c.match(/\bBT\b/g) || []).length, tf = (c.match(/ Tf\b/g) || []).length;
  assert.ok(bt > 30 && tf <= bt * 2 + 2, `BT ${bt}, Tf ${tf}`);
  assert.ok(bytes.length / L.stats.pages < 4000, 'bytes per page ' + Math.round(bytes.length / L.stats.pages));
});

test('measureParagraphs and drawTextBox share the paragraph model', () => {
  const m = BTLayout.measureParagraphs([{ runs: [{ text: 'a b c', size: 10 }], spacing: { after: 5 } }, { text: 'x' }], 1000);
  assert.strictEqual(m.lineCount, 2);
  near(m.height, 10 * 1.15 * 1.15 + 5 + 11 * 1.15 * 1.15, 0.01);
  assert.ok(m.width > 0);
});

test('tables: a table whose header and first row do not fit moves whole; nested tables and tall rowspans split cleanly', async () => {
  const L = BTLayout.create({ margins: 72 });
  for (let i = 0; i < 31; i++) L.addParagraph({ text: 'filler ' + i, spacing: { lineExact: 20 } });
  L.addTable({ columns: [200, 200], rows: [{ header: true, cells: ['TH1', 'TH2'] }, { cantSplit: true, cells: [Array.from({ length: 8 }, (_, k) => 'cell line ' + k).join('\n'), 'x'] }] });
  L.addTable({ columns: [200, 200], rows: [{ header: true, cells: ['SPLIT-H', 'SPLIT-H2'] }, { cells: [Array.from({ length: 50 }, (_, k) => 'split line ' + k).join('\n'), 'y'] }] });
  const inner = { kind: 'table', columns: [60, 160], rows: [] };
  for (let i = 0; i < 70; i++) inner.rows.push({ cells: ['n' + i, 'nested ' + i] });
  L.addTable({ columns: [120, 300], rows: [{ header: true, cells: ['OUTER-H', 'OUTER-H2'] }, { cells: ['left', { content: [{ text: 'before' }, inner, { text: 'after' }] }] }] });
  const rows = [{ cells: [{ text: 'SPANNING', rowSpan: 45 }, 's0'] }];
  for (let i = 1; i < 45; i++) rows.push({ cells: ['s' + i] });
  L.addTable({ columns: [150, 150], rows });
  const doc = await roundTrip(await L.finish());
  const pages = await pageTexts(doc);
  assert.ok(!pages[0].includes('TH1'), 'header row is not left alone at the bottom of page 1');
  assert.deepStrictEqual(pages[1].slice(0, 3), ['TH1', 'TH2', 'cell line 0']);
  const sp = pages.filter((p) => p.some((t) => /^split line /.test(t)));
  assert.ok(sp.length === 2 && sp.every((p) => p.includes('SPLIT-H')), 'a splittable row breaks under its (repeated) header');
  const all = [].concat(...pages);
  for (let i = 0; i < 70; i++) assert.strictEqual(all.filter((t) => t === 'n' + i).length, 1, 'n' + i);
  for (let i = 0; i < 45; i++) assert.strictEqual(all.filter((t) => t === 's' + i).length, 1, 's' + i);
  assert.strictEqual(all.filter((t) => t === 'SPANNING').length, 1);
  assert.ok(all.indexOf('before') < all.indexOf('n0') && all.indexOf('n69') < all.indexOf('after'));
  const outerPages = pages.filter((p) => p.some((t) => /^n\d+$/.test(t)));
  assert.ok(outerPages.length >= 2);
  for (const p of outerPages) assert.ok(p.includes('OUTER-H'), 'outer header repeated');
  const spanPages = pages.filter((p) => p.some((t) => /^s\d+$/.test(t)));
  assert.ok(spanPages.length >= 2, 'tall rowspan group split over pages');
});

test('exact row heights clip their cells; keepLines moves a paragraph; charSpacing and percent line spacing', async () => {
  const L = BTLayout.create({ margins: 72 });
  L.addTable({ columns: [100], rows: [{ height: 10, heightRule: 'exact', cells: [LOREM] }] });
  for (let i = 0; i < 30; i++) L.addParagraph({ text: 'filler', spacing: { lineExact: 20 } });
  L.addParagraph({ text: 'k1\nk2\nk3\nk4\nk5\nk6', keepLines: true, spacing: { lineExact: 20 } });
  L.addParagraph({ runs: [{ text: 'spaced', charSpacing: 2 }], spacing: { line: 115 } });
  const doc = await roundTrip(await L.finish());
  const c0 = await contentOf(doc, 0);
  assert.ok(/ re W n\b/.test(c0), 'clip path for the exact-height row');
  const pages = await pageTexts(doc);
  assert.deepStrictEqual(pages[1].slice(0, 6), ['k1', 'k2', 'k3', 'k4', 'k5', 'k6']);
  const c1 = await contentOf(doc, 1);
  assert.ok(/\b2 Tc\b/.test(c1), 'character spacing');
  const y = Array.from(c1.matchAll(/BT [\d.]+ ([\d.]+) Td/g)).map((m) => +m[1]);
  near(y[5] - y[6], 20 - 20 + (11 * 1.15 * 1.15 - 11 * 0.245) + 11 * 0.245, 0.02, 'line: 115 is read as 1.15');
});

test('a header taller than the top margin pushes the body down (like Word)', async () => {
  const L = BTLayout.create({ margins: 72 });
  L.setHeaderFooter({ header: [{ text: 'H1' }, { text: 'H2' }, { text: 'H3' }, { text: 'H4' }], headerDistance: 36 });
  L.addParagraph({ text: 'body', spacing: { lineExact: 20 } });
  const doc = await roundTrip(await L.finish());
  const c = await contentOf(doc, 0);
  const ys = {};
  for (const m of c.matchAll(/BT [\d.]+ ([\d.]+) Td[^\n]*?\(([^)]*)\) Tj/g)) ys[m[2]] = +m[1];
  const headerBottom = 841.89 - 36 - 4 * 11 * 1.15 * 1.15;
  assert.ok(ys.H4 > ys.body, JSON.stringify(ys));
  near(ys.body, headerBottom - (20 - 11 * 0.245), 0.05);
});

test('drawTextBox never throws: bad page index or document returns an error result', () => {
  const doc = BTPdf.createDocument();
  doc.addPage();
  const r = BTLayout.drawTextBox(doc, 5, { x: 0, y: 0, w: 100, h: 100, paragraphs: ['x'] });
  assert.ok(r.error && /range/i.test(r.error));
  assert.ok(BTLayout.drawTextBox(null, 0, {}).error);
  const ok = BTLayout.drawTextBox(doc, 0, { x: 0, y: 0, w: 100, h: 100, text: 'line one\nline two', stats: null });
  assert.strictEqual(ok.lineCount, 2);
  assert.ok(!ok.error);
});

test('contextual spacing and list numbering restart after other content', async () => {
  const L = BTLayout.create({ margins: 72 });
  L.addParagraph({ text: 'a', style: 'List', contextualSpacing: true, spacing: { lineExact: 20, before: 10, after: 10 } });
  L.addParagraph({ text: 'b', style: 'List', contextualSpacing: true, spacing: { lineExact: 20, before: 10, after: 10 } });
  L.addParagraph({ text: 'c', style: 'Body', spacing: { lineExact: 20 } });
  L.addParagraph({ text: 'one', list: { format: 'decimal' } });
  L.addParagraph({ text: 'two', list: { format: 'upperRoman', level: 1 } });
  L.addParagraph({ text: 'three', list: { format: 'decimal' } });
  L.addParagraph('break');
  L.addParagraph({ text: 'again', list: { format: 'decimal' } });
  const doc = await roundTrip(await L.finish());
  const c = await contentOf(doc, 0);
  const y = Array.from(c.matchAll(/BT [\d.]+ ([\d.]+) Td/g)).map((m) => +m[1]);
  near(y[0] - y[1], 20, 0.01, 'no space between paragraphs of the same style');
  near(y[1] - y[2], 30, 0.01, 'space after the last one of the group');
  assert.deepStrictEqual(lines(c).slice(3), ['1.one', 'I.two', '2.three', 'break', '1.again']);
});

test("tables: fit: 'scale' shrinks text with the columns instead of re-wrapping", async () => {
  const cols = Array(10).fill(120);
  const make = async (fit) => {
    const L = BTLayout.create({ margins: 72 });
    L.addTable({ fit, columns: cols, rows: [{ cells: cols.map((_, i) => 'C' + i) }] });
    return contentOf(await roundTrip(await L.finish()), 0);
  };
  const plain = await make(undefined), scaled = await make('scale');
  const k = 451.28 / 1200;
  assert.ok(new RegExp('/\\w+ ' + (Math.round(11 * k * 1000) / 1000) + ' Tf').test(scaled), 'font scaled by ' + k);
  assert.ok(/\/\w+ 11 Tf/.test(plain));
  assert.strictEqual(lines(scaled).length, 10);
});
