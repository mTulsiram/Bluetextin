'use strict';
// Tests for assets/js/conv-docx2pdf.js. Run: node --test tests/conv-docx2pdf.test.js
const test = require('node:test');
const assert = require('node:assert');
const BTPdf = require('../assets/js/pdf-core.js');
const BTDocx = require('../assets/js/office-docx.js');
const BTLayout = require('../assets/js/pdf-layout.js');
const C = require('../assets/js/conv-docx2pdf.js');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function sample() {
  const bytes = await BTDocx.write({
    properties: { title: 'Sample <doc>' },
    page: { width: 595.28, height: 841.89, margins: { top: 72, right: 72, bottom: 72, left: 72, header: 36, footer: 36 }, footer: 'Page {page} of {pages}', header: 'Top header' },
    body: [
      { type: 'paragraph', headingLevel: 1, runs: [{ text: 'Heading One', bold: true, size: 20 }] },
      { type: 'paragraph', runs: [{ text: 'Hello ' }, { text: 'world', bold: true, italic: true, color: [1, 0, 0] }, { text: ' <script>alert(1)</script> & more.' }] },
      { type: 'paragraph', list: { level: 0, format: 'bullet' }, runs: [{ text: 'bullet item' }] },
      { type: 'paragraph', list: { level: 0, format: 'decimal' }, runs: [{ text: 'numbered item' }] },
      { type: 'table', rows: [{ cells: [{ text: 'A1' }, { text: 'B1' }] }, { cells: [{ text: 'A2', colSpan: 2 }] }] },
      { type: 'paragraph', runs: [{ text: 'link', link: 'https://example.com/?a=1&b=2' }, { text: ' bad', link: 'javascript:alert(1)' }] },
      { type: 'paragraph', runs: [{ image: { bytes: new Uint8Array(PNG), mime: 'image/png', width: 40, height: 40 } }] },
      { type: 'pageBreak' },
      { type: 'paragraph', runs: [{ text: 'Second page text' }] },
    ],
  });
  return BTDocx.read(bytes);
}
async function pageCount(doc) { return (await BTPdf.load(await doc.save())).pageCount; }

test('convert produces a PDF with stats', async () => {
  const model = await sample();
  const { doc, stats } = await C.convert(model, { pageSize: 'auto', headerFooter: true });
  const re = await BTPdf.load(await doc.save());
  assert.ok(re.pageCount >= 2);
  assert.strictEqual(stats.pages, re.pageCount);
  assert.ok(stats.words > 5 && stats.tables === 1 && stats.images === 1);
  assert.strictEqual(stats.pageSize, 'auto');
});

test('page size override keeps orientation and does not change the model', async () => {
  const model = await sample();
  const before = JSON.stringify(model.page);
  const { doc } = await C.convert(model, { pageSize: 'Letter' });
  const re = await BTPdf.load(await doc.save());
  const sz = re.getPageSize ? re.getPageSize(0) : null;
  if (sz) assert.ok(Math.abs((sz.width || sz[0]) - 612) < 1);
  assert.strictEqual(JSON.stringify(model.page), before);
  const m2 = C.applyOptions(model, { pageSize: 'A4', margins: 36 });
  assert.strictEqual(m2.page.margins.left, 36);
  assert.strictEqual(m2.page.margins.gutter, 0);
  const land = C.applyOptions({ page: { width: 792, height: 612, margins: {} }, body: [] }, { pageSize: 'A4' });
  assert.ok(land.page.width > land.page.height);
});

test('excessive margins are clamped', () => {
  const m = C.applyOptions({ page: { width: 300, height: 400, margins: {} }, body: [] }, { margins: 200 });
  assert.ok(300 - m.page.margins.left - m.page.margins.right >= 71);
});

test('headerFooter:false removes headers and footers', async () => {
  const model = await sample();
  const m = C.applyOptions(model, { headerFooter: false });
  assert.ok(!m.page.header && !m.page.footer);
  assert.ok(model.page.footer, 'original untouched');
  const a = await (await C.convert(model, { headerFooter: true })).doc.save();
  const b = await (await C.convert(model, { headerFooter: false })).doc.save();
  assert.ok(a.length > b.length);
});

test('replaced characters are reported', async () => {
  const model = { page: {}, body: [{ type: 'paragraph', runs: [{ text: 'Hello \u0928\u092e\u0938\u094d\u0924\u0947' }] }] };
  const { stats } = await C.convert(model, {});
  assert.ok(stats.unsupportedChars > 0);
});

test('toHtml escapes text, whitelists links and embeds images', async () => {
  const html = C.toHtml(await sample());
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(!html.includes('<script>alert'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('href="https://example.com/?a=1&amp;b=2"'));
  assert.ok(!/href="javascript/i.test(html));
  assert.ok(html.includes('data:image/png;base64,'));
  assert.ok(html.includes('<h1'));
  assert.ok(html.includes('colspan="2"'));
  assert.ok(html.includes('@page'));
  assert.ok(html.includes('Sample &lt;doc&gt;'));
  assert.ok(html.includes('break-after:page'));
});

test('toHtml handles vertical merges and sections', () => {
  const model = {
    page: { width: 595, height: 842, margins: { top: 50, left: 50, right: 50, bottom: 50 } },
    body: [
      { type: 'table', grid: [100, 100], rows: [
        { cells: [{ vMerge: 'restart', blocks: [{ type: 'paragraph', runs: [{ text: 'X' }] }] }, { blocks: [] }] },
        { cells: [{ vMerge: 'continue', blocks: [] }, { blocks: [] }] }] },
      { type: 'section', page: { width: 842, height: 595, margins: {} } },
      { type: 'paragraph', runs: [{ text: 'landscape' }] },
    ],
  };
  const html = C.toHtml(model);
  assert.ok(html.includes('rowspan="2"'));
  assert.ok(html.includes('@page sec1'));
  assert.ok(html.includes('page:sec1'));
});

test('toHtml and convert tolerate empty and odd models', async () => {
  assert.ok(C.toHtml(null).includes('<body>'));
  assert.ok(C.toHtml({ body: [null, 5, { type: 'x' }] }).includes('</html>'));
  const { doc } = await C.convert({}, {});
  assert.ok(await pageCount(doc) >= 1);
});
