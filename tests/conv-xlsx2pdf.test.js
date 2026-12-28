'use strict';
// Tests for assets/js/conv-xlsx2pdf.js (BTConvXlsxPdf). Run: node --test tests/conv-xlsx2pdf.test.js
const test = require('node:test');
const assert = require('node:assert');
const BTPdf = require('../assets/js/pdf-core.js');
const BTRender = require('../assets/js/pdf-render.js');
const BTXlsx = require('../assets/js/office-xlsx.js');
const Conv = require('../assets/js/conv-xlsx2pdf.js');

async function wbOf(def) { return BTXlsx.read(await BTXlsx.write(def)); }
async function reload(res) { return BTPdf.load(await res.doc.save()); }
async function pageText(doc, i) {
  const tc = await BTRender.getTextContent(doc, i);
  return tc.items.map((x) => x.str).join(' ');
}
function pageSizes(doc) {
  const out = [];
  for (let i = 0; i < doc.pages.length; i++) { const v = BTRender.viewport(doc, i, {}); out.push([Math.round(v.width), Math.round(v.height)]); }
  return out;
}
function simple(rows, extra) { return Object.assign({ sheets: [{ name: 'Data', rows }] }, extra); }
const bigRows = (n, cols) => Array.from({ length: n }, (_, r) => Array.from({ length: cols }, (_, c) => (r === 0 ? 'Col' + c : 'r' + r + 'c' + c)));

test('sheetInfo lists sheets with sizes', async () => {
  const wb = await wbOf({ sheets: [{ name: 'A', rows: [[1, 2], [3, 4]] }, { name: 'B', rows: [['x']], hidden: true }] });
  const info = Conv.sheetInfo(wb);
  assert.strictEqual(info.length, 2);
  assert.deepStrictEqual([info[0].name, info[0].rows, info[0].cols, info[0].hidden], ['A', 2, 2, false]);
  assert.strictEqual(info[1].hidden, true);
});

test('converts a small sheet: text, formats and page size', async () => {
  const wb = await wbOf({ sheets: [{ name: 'D', colWidths: [14, 14], rows: [[{ v: 'Name', bold: true }, { v: 'Amount', bold: true }], ['Apples', { v: 1234.5, numFmt: '#,##0.00' }], ['Pears', { v: new Date(2024, 2, 5), numFmt: 'yyyy-mm-dd' }]] }] });
  const res = await Conv.convert(wb, {});
  assert.strictEqual(res.stats.pages, 1);
  const doc = await reload(res);
  assert.deepStrictEqual(pageSizes(doc)[0], [595, 842]);
  const t = await pageText(doc, 0);
  assert.match(t, /Apples/); assert.match(t, /1,234\.50/); assert.match(t, /2024-03-05/);
});

test('Letter page size and forced orientation', async () => {
  const wb = await wbOf(simple([['a', 'b']]));
  let doc = await reload(await Conv.convert(wb, { pageSize: 'Letter', orientation: 'portrait' }));
  assert.deepStrictEqual(pageSizes(doc)[0], [612, 792]);
  doc = await reload(await Conv.convert(wb, { pageSize: 'Letter', orientation: 'landscape' }));
  assert.deepStrictEqual(pageSizes(doc)[0], [792, 612]);
});

test('auto orientation: landscape only for wide sheets', async () => {
  const narrow = await wbOf(simple(bigRows(3, 3)));
  const wide = await wbOf(simple(bigRows(3, 14)));
  assert.deepStrictEqual(pageSizes(await reload(await Conv.convert(narrow, { orientation: 'auto' })))[0], [595, 842]);
  assert.deepStrictEqual(pageSizes(await reload(await Conv.convert(wide, { orientation: 'auto' })))[0], [842, 595]);
});

test('fit width keeps a moderately wide sheet on one page; fit none splits columns in order', async () => {
  const wb = await wbOf(simple(bigRows(4, 14)));
  const fitted = await Conv.convert(wb, { fit: 'width', orientation: 'portrait' });
  assert.strictEqual(fitted.stats.pages, 1);
  const none = await Conv.convert(wb, { fit: 'none', orientation: 'portrait' });
  assert.ok(none.stats.pages >= 2);
  const doc = await reload(none);
  const first = await pageText(doc, 0), second = await pageText(doc, 1);
  assert.match(first, /Col0/); assert.doesNotMatch(first, /Col13/);
  assert.match(second, /Col13/); assert.doesNotMatch(second, /Col0\b/);
});

test('very wide sheet is shrunk at most to 50% and then split over pages', async () => {
  const wb = await wbOf(simple(bigRows(3, 60)));
  const res = await Conv.convert(wb, { fit: 'width', orientation: 'landscape' });
  assert.ok(res.stats.pages >= 2 && res.stats.pages <= 6, 'pages ' + res.stats.pages);
  const doc = await reload(res);
  const all = [];
  for (let i = 0; i < doc.pages.length; i++) all.push(await pageText(doc, i));
  assert.match(all[0], /Col0/); assert.match(all[all.length - 1], /Col59/);
});

test('long sheet paginates and repeats the header row', async () => {
  const wb = await wbOf(simple(bigRows(120, 3)));
  const on = await reload(await Conv.convert(wb, { repeatHeader: true }));
  assert.ok(on.pages.length >= 2);
  for (let i = 0; i < on.pages.length; i++) assert.match(await pageText(on, i), /Col0/, 'header on page ' + i);
  const off = await reload(await Conv.convert(wb, { repeatHeader: false }));
  assert.doesNotMatch(await pageText(off, 1), /Col0/);
  assert.match(await pageText(off, 0), /Col0/);
});

test('sheet selection and order; hidden sheets only when picked', async () => {
  const wb = await wbOf({ sheets: [{ name: 'One', rows: [['first-sheet']] }, { name: 'Two', rows: [['second-sheet']] }, { name: 'Three', rows: [['third-hidden']], hidden: true }] });
  let doc = await reload(await Conv.convert(wb, {}));
  assert.strictEqual(doc.pages.length, 2);
  doc = await reload(await Conv.convert(wb, { sheets: [1] }));
  assert.strictEqual(doc.pages.length, 1);
  assert.match(await pageText(doc, 0), /second-sheet/);
  doc = await reload(await Conv.convert(wb, { sheets: [2, 0] }));
  assert.match(await pageText(doc, 0), /third-hidden/); assert.match(await pageText(doc, 1), /first-sheet/);
  await assert.rejects(Conv.convert(wb, { sheets: [] }), (e) => e.code === 'NO_SHEETS');
});

test('empty sheet gives NO_CONTENT', async () => {
  const wb = await wbOf({ sheets: [{ name: 'Empty', rows: [] }] });
  await assert.rejects(Conv.convert(wb, {}), (e) => e.code === 'NO_CONTENT');
});

test('merged cells and fills do not break conversion', async () => {
  const wb = await wbOf({ sheets: [{ name: 'M', rows: [[{ v: 'Title merged', bold: true, fill: '#FFFF00', align: 'center' }, null, null], ['a', 'b', 'c']], merges: ['A1:C1'] }] });
  const res = await Conv.convert(wb, { gridlines: true });
  const doc = await reload(res);
  const t = await pageText(doc, 0);
  assert.match(t, /Title merged/); assert.match(t, /\bc\b/);
});

test('CSV input, quoted fields', async () => {
  const wb = await BTXlsx.read(new TextEncoder().encode('id,name,note\n1,"Smith, Jo","said ""hi"""\n2,Lee,ok\n'));
  assert.strictEqual(wb.format, 'csv');
  const doc = await reload(await Conv.convert(wb, {}));
  const t = await pageText(doc, 0);
  assert.match(t, /Smith, Jo/); assert.match(t, /said "hi"/);
});

test('print area limits what is printed', async () => {
  const wb = await wbOf(simple(bigRows(5, 4)));
  wb.sheets[0].printArea = { r0: 0, c0: 0, r1: 2, c1: 1 };
  const t = await pageText(await reload(await Conv.convert(wb, {})), 0);
  assert.match(t, /r1c1/); assert.doesNotMatch(t, /r3c0/); assert.doesNotMatch(t, /Col3/);
});

test('characters outside Windows-1252 are counted', async () => {
  const wb = await wbOf(simple([['Привет', 'ok']]));
  const res = await Conv.convert(wb, {});
  assert.ok(res.stats.unsupportedChars > 0);
});

test('progress, cancel and yield hooks', async () => {
  const wb = await wbOf({ sheets: [{ name: 'A', rows: [['a']] }, { name: 'B', rows: [['b']] }] });
  const seen = []; let yields = 0;
  await Conv.convert(wb, { onProgress: (d, t) => seen.push(d + '/' + t), yieldFn: async () => { yields++; } });
  assert.deepStrictEqual(seen, ['0/2', '1/2', '2/2']); assert.strictEqual(yields, 2);
  await assert.rejects(Conv.convert(wb, { shouldCancel: () => true }), (e) => e.code === 'CANCELLED');
});

test('toHtml: structure, escaping, merges, header, page size', async () => {
  const wb = await wbOf({ sheets: [{ name: 'S<1>', rows: [[{ v: 'Head <b>', bold: true, fill: '#FF0000' }, 'x'], ['1 & 2', { v: 5, numFmt: '0.00' }]], merges: [] },
    { name: 'S2', rows: bigRows(2, 14) }] });
  const html = Conv.toHtml(wb, { pageSize: 'Letter', gridlines: true });
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /Head &lt;b&gt;/); assert.match(html, /1 &amp; 2/); assert.match(html, />5\.00</);
  assert.match(html, /<thead>/); assert.match(html, /font-weight:700/); assert.match(html, /background:#ff0000/);
  assert.match(html, /size:612\.00pt 792\.00pt/);   // first sheet portrait Letter
  assert.match(html, /size:792\.00pt 612\.00pt/);   // second sheet is wide: landscape
  assert.doesNotMatch(html, /<script|https?:\/\//);
  const merged = await wbOf({ sheets: [{ name: 'M', rows: [['T', null], ['a', 'b']], merges: ['A1:B1'] }] });
  assert.match(Conv.toHtml(merged, {}), /colspan="2"/);
});

test('CSV long text wraps instead of being cut off', async () => {
  const X = require('../assets/js/office-xlsx.js'), R = require('../assets/js/pdf-render.js'), P = require('../assets/js/pdf-core.js');
  const csv = 'id,desc\n1,"' + 'alpha beta gamma '.repeat(40) + 'ENDWORD"\n';
  const wb = await X.read(new TextEncoder().encode(csv));
  const r = await require('../assets/js/conv-xlsx2pdf.js').convert(wb, {});
  const d = await P.load(await r.doc.save());
  let txt = '';
  for (let i = 0; i < d.pages.length; i++) { const tc = await R.getTextContent(d, i); txt += (tc.items || []).map((x) => x.str).join(' '); }
  assert.ok(txt.includes('ENDWORD'));
});
