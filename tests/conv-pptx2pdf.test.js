'use strict';
// Tests for assets/js/conv-pptx2pdf.js (BTConvPptxPdf). Run: node --test tests/conv-pptx2pdf.test.js
const test = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const O = require('../assets/js/office-core.js');
const BTPdf = require('../assets/js/pdf-core.js');
const BTPptx = require('../assets/js/office-pptx.js');
const BTLayout = require('../assets/js/pdf-layout.js');
const C = require('../assets/js/conv-pptx2pdf.js');

function png1x1() {
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(O.crc32(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 6;
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.from([0, 255, 0, 0, 255]))), chunk('IEND', Buffer.alloc(0))]));
}
async function sample() {
  return BTPptx.write({
    slideWidth: 960, slideHeight: 540,
    slides: [
      { background: [0.9, 0.95, 1], images: [{ bytes: png1x1(), mime: 'image/png', x: 700, y: 40, w: 200, h: 120 }],
        shapes: [{ geometry: 'roundRect', x: 40, y: 200, w: 300, h: 120, fill: [0.2, 0.4, 0.8], line: { color: [0, 0, 0], width: 2 } },
          { geometry: 'ellipse', x: 400, y: 200, w: 120, h: 120, fill: [0.9, 0.3, 0.2] }],
        texts: [{ x: 40, y: 30, w: 600, h: 80, paragraphs: [{ text: 'Quarterly Review', size: 40, bold: true }] },
          { x: 40, y: 340, w: 600, h: 150, paragraphs: [{ text: 'First point', bullet: true, size: 24 }, { text: 'Second point', bullet: true, size: 24 }] }] },
      { hidden: true, texts: [{ x: 40, y: 40, w: 500, h: 60, paragraphs: [{ text: 'Secret hidden slide', size: 30 }] }] },
      { texts: [{ x: 40, y: 40, w: 500, h: 60, paragraphs: [{ text: 'Third slide', size: 30, align: 'center' }] }] },
    ],
  });
}
async function pdfText(doc, i) {
  const p = doc.getPageDict(i), c = doc.resolve(p.get('Contents')); let out = '';
  for (const s of Array.isArray(c) ? c : [c]) { const st = doc.resolve(s); if (st instanceof BTPdf.PdfStream) out += Buffer.from(await BTPdf.decodeStream(st, (v) => doc.resolve(v))).toString('latin1'); }
  return out;
}

test('converts slides to pages at slide size, skipping hidden ones', async () => {
  const bytes = await sample();
  const { doc, stats } = await C.convert(await BTPptx.read(bytes));
  assert.strictEqual(stats.pages, 2);
  assert.strictEqual(stats.slides, 3);
  assert.strictEqual(stats.hiddenSkipped, 1);
  const re = await BTPdf.load(await doc.save());
  assert.strictEqual(re.pageCount, 2);
  const mb = re.getPageDict(0).get('MediaBox').map((v) => re.resolve(v));
  assert.ok(Math.abs(mb[2] - 960) < 0.5 && Math.abs(mb[3] - 540) < 0.5);
  assert.match(await pdfText(re, 0), /Quarterly|Tj|TJ/);
});

test('includeHidden adds the hidden slide; accepts raw bytes', async () => {
  const bytes = await sample();
  const { stats } = await C.convert(bytes, { includeHidden: true });
  assert.strictEqual(stats.pages, 3);
  assert.strictEqual(stats.hiddenSkipped, 0);
});

test('onSlide can cancel and reports progress', async () => {
  const pres = await BTPptx.read(await sample());
  const seen = [];
  const r = await C.convert(pres, { onSlide: async (i, n) => { seen.push([i, n]); return i < 1; } });
  assert.deepStrictEqual(seen, [[0, 2], [1, 2]]);
  assert.strictEqual(r.stats.cancelled, true);
});

test('unsupported charts and embedded objects become placeholders', () => {
  const box = { x: 10, y: 10, w: 200, h: 100, rot: 0, flipH: false, flipV: false, geometry: 'rect', adjust: null, fill: null, fillAlpha: 1, line: null, source: 'slide', id: 1, name: '', alt: '' };
  const pres = { slideWidth: 960, slideHeight: 540, warnings: [], slides: [{ number: 1, index: 0, hidden: false, background: {}, shapes: [
    Object.assign({}, box, { type: 'chart', name: 'Chart 1', chart: { kind: 'scatter', title: 'Growth', series: [{ name: 'a', categories: [], values: [1, 2] }] } }),
    Object.assign({}, box, { type: 'chart', name: 'Chart 2', chart: { kind: 'bar', title: 'Sales', series: [{ name: 's', categories: ['a'], values: [3] }] } }),
    Object.assign({}, box, { type: 'shape', name: 'Video 4', unsupported: 'object' }),
    Object.assign({}, box, { type: 'group', children: [Object.assign({}, box, { type: 'chart', alt: 'Empty chart', chart: { kind: null, series: [] } })] }),
  ] }] };
  const p = C.prepare(pres, {});
  assert.deepStrictEqual(p.placeholders.map((x) => [x.slide, x.kind, x.title]), [[1, 'chart', 'Growth'], [1, 'object', 'Video 4'], [1, 'chart', 'Empty chart']]);
  assert.strictEqual(p.pres.slides[0].shapes[1].type, 'chart'); // bar chart is drawn by the layout engine
  assert.strictEqual(p.pres.slides[0].shapes[0].type, 'shape');
  assert.strictEqual(pres.slides[0].shapes[0].type, 'chart'); // input not mutated
});

test('placeholders render with their title in the PDF', async () => {
  const pres = { slideWidth: 960, slideHeight: 540, warnings: [], slides: [{ number: 1, index: 0, hidden: false, background: {}, shapes: [
    { type: 'shape', unsupported: 'object', name: 'Movie clip', alt: '', source: 'slide', x: 100, y: 100, w: 300, h: 150, rot: 0, flipH: false, flipV: false, geometry: 'rect', adjust: null, fill: null, fillAlpha: 1, line: null },
  ] }] };
  const { doc, stats } = await C.convert(pres);
  assert.strictEqual(stats.placeholders.length, 1);
  const txt = await pdfText(await BTPdf.load(await doc.save()), 0);
  assert.ok(txt.includes('(Embedded object: Movie clip) Tj'));
  assert.ok(txt.includes('[4 3] 0 d')); // dashed outline
});

test('embedded object in a real file is read as a marked box (reader) and listed', async () => {
  const bytes = await sample();
  const files = await O.unzip(bytes);
  const name = [...files.keys()].find((k) => /^ppt\/slides\/slide1\.xml$/.test(k));
  let xml = O.utf8(files.get(name));
  const frame = '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="90" name="Embedded Movie"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="1270000" y="1270000"/><a:ext cx="3810000" cy="2540000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole"/></a:graphic></p:graphicFrame>';
  xml = xml.replace('</p:spTree>', frame + '</p:spTree>');
  files.set(name, O.utf8Bytes(xml));
  const out = await O.zip([...files].map(([n, d]) => ({ name: n, data: d })));
  const { stats } = await C.convert(out);
  assert.ok(stats.placeholders.some((p) => p.kind === 'object' && p.title === 'Embedded Movie'), JSON.stringify(stats.placeholders));
  assert.ok(stats.warnings.some((w) => /embedded objects/i.test(w)));
});

test('stats expose unsupported characters', async () => {
  const bytes = await BTPptx.write({ slides: [{ texts: [{ x: 10, y: 10, w: 400, h: 60, paragraphs: [{ text: 'Привет мир', size: 24 }] }] }] });
  const { stats } = await C.convert(bytes);
  assert.ok(stats.unsupportedChars > 0);
});

test('toHtml: one section per visible slide, escaped text, sized @page', async () => {
  const pres = await BTPptx.read(await sample());
  const html = C.toHtml(pres, { title: 'A <b>deck</b>' });
  assert.strictEqual((html.match(/<section class="slide"/g) || []).length, 2);
  assert.ok(/@page\{size:960pt 540pt/.test(html));
  assert.ok(html.includes('Quarterly Review') && html.includes('Third slide'));
  assert.ok(!html.includes('Secret hidden slide'));
  assert.ok(html.includes('A &lt;b&gt;deck&lt;/b&gt;'));
  assert.ok(html.includes('data:image/png;base64,'));
  assert.ok(C.toHtml(pres, { includeHidden: true }).includes('Secret hidden slide'));
  assert.ok(html.includes('border-radius'));
});

test('toHtml handles tables, groups and custom paths without throwing', () => {
  const box = { x: 10, y: 10, w: 300, h: 100, rot: 15, flipH: true, flipV: false, geometry: 'rect', adjust: null, fill: [1, 0, 0], fillAlpha: 0.5, line: null, source: 'slide', id: 1, name: '', alt: '' };
  const cell = (t) => ({ text: t, paragraphs: [], fill: [0.9, 0.9, 0.9], gridSpan: 1, rowSpan: 1, margins: {}, borders: {} });
  const pres = { slideWidth: 720, slideHeight: 405, slides: [{ hidden: false, background: { color: [1, 1, 1] }, shapes: [
    Object.assign({}, box, { type: 'table', table: { cols: [100, 100], rows: [{ height: 20, cells: [cell('A<1>'), cell('B')] }] } }),
    Object.assign({}, box, { type: 'group', children: [Object.assign({}, box, { type: 'shape', geometry: 'custom', path: [{ w: 100, h: 100, fill: true, stroke: true, cmds: [['M', 0, 0], ['L', 100, 0], ['L', 50, 100], ['Z']] }] })] }),
    Object.assign({}, box, { type: 'line', points: [0, 0, 100, 100], line: { color: [0, 0, 0], width: 2 } }),
  ] }] };
  const html = C.toHtml(pres);
  assert.ok(html.includes('A&lt;1&gt;') && html.includes('<path d="M 0 0L 300 0L 150 100Z"'));
});

test('outputName', () => {
  assert.strictEqual(C.outputName('My Deck.final.pptx'), 'My Deck.final.pdf');
  assert.strictEqual(C.outputName(''), 'presentation.pdf');
});
