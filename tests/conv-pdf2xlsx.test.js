'use strict';
// Tests for assets/js/conv-pdf2xlsx.js (BTConvPdfXlsx). Run: node --test tests/conv-pdf2xlsx.test.js
const test = require('node:test');
const assert = require('node:assert');
const BTPdf = require('../assets/js/pdf-core.js');
const BTXlsx = require('../assets/js/office-xlsx.js');
const BTLayout = require('../assets/js/pdf-layout.js');
const C = require('../assets/js/conv-pdf2xlsx.js');

test('parseNumber: separators, currency, percent, negatives', () => {
  const p = (s, d) => C.parseNumber(s, d);
  assert.strictEqual(p('1,234.50').v, 1234.5);
  assert.strictEqual(p('1,234.50').numFmt, '#,##0.00');
  assert.strictEqual(p('1.234,50', 'comma').v, 1234.5);
  assert.strictEqual(p('1.234,50').v, 1234.5); // unambiguous even in dot mode
  assert.strictEqual(p('12,5', 'comma').v, 12.5);
  assert.strictEqual(p('1,234').v, 1234);
  assert.strictEqual(p('1.234', 'comma').v, 1234);
  assert.strictEqual(p('1.234', 'dot').v, 1.234);
  assert.strictEqual(p('1,234,567').v, 1234567);
  assert.strictEqual(p('12,34,567.00').v, 1234567);
  assert.strictEqual(p('1 234 567,89').v, 1234567.89);
  assert.strictEqual(p('$1,200.00').v, 1200);
  assert.strictEqual(p('$1,200.00').numFmt, '"$"#,##0.00');
  assert.strictEqual(p('€ 15').numFmt, '"€ "0');
  assert.strictEqual(p('15,50 €', 'comma').numFmt, '0.00" €"');
  assert.strictEqual(p('15,50 €', 'comma').v, 15.5);
  assert.strictEqual(p('12.5%').v, 0.125);
  assert.strictEqual(p('12.5%').numFmt, '0.0%');
  assert.strictEqual(p('(3.00)').v, -3);
  assert.strictEqual(p('(3.00)').numFmt, '0.00;(0.00)');
  assert.strictEqual(p('-7').v, -7);
  assert.strictEqual(p('\u22127.5').v, -7.5);
  assert.strictEqual(p('45-').v, -45);
  assert.strictEqual(p('($1,000)').v, -1000);
  assert.strictEqual(p('0.5').v, 0.5);
  assert.strictEqual(p('0,5', 'dot').v, 0.5);
});

test('parseNumber: leaves identifiers and prose as text', () => {
  for (const s of ['007', '02134', '9876543210', '1.2.3', 'abc', '12abc', '', '-', '—', 'N/A', '1,23,4', '1,2345,678', '12 34', '2024-01-05x', '+91 98765 43210']) {
    assert.strictEqual(C.parseNumber(s), null, s);
  }
  assert.strictEqual(C.parseNumber('2023').v, 2023);
});

test('parseDate: only unambiguous dates', () => {
  assert.strictEqual(C.parseDate('2024-03-15').iso, '2024-03-15');
  assert.strictEqual(C.parseDate('15/03/2024').iso, '2024-03-15');
  assert.strictEqual(C.parseDate('03/15/2024').iso, '2024-03-15');
  assert.strictEqual(C.parseDate('05/05/2024').iso, '2024-05-05');
  assert.strictEqual(C.parseDate('03/04/2024'), null);
  assert.strictEqual(C.parseDate('15 Jan 2024').iso, '2024-01-15');
  assert.strictEqual(C.parseDate('January 5, 2024').iso, '2024-01-05');
  assert.strictEqual(C.parseDate('31/02/2024'), null);
  assert.strictEqual(C.parseDate('15/03/24'), null);
  assert.strictEqual(C.parseDate('hello'), null);
});

test('detectDecimal', () => {
  assert.strictEqual(C.detectDecimal(['1.234,50', '12,5', '3,00']), 'comma');
  assert.strictEqual(C.detectDecimal(['1,234.50', '12.5']), 'dot');
  assert.strictEqual(C.detectDecimal(['1.234', '5']), 'dot');
  assert.strictEqual(C.detectDecimal(['1.234.567', '2,5']), 'comma');
  assert.strictEqual(C.detectDecimal([]), 'dot');
});

// ----- analyzePage on synthetic runs -----
function run(str, x, y, o) { o = o || {}; return Object.assign({ str, x, y, width: str.length * 5, height: 10, fontSize: 10, bold: false, angle: 0 }, o); }
test('analyzePage: columns from lanes, right-aligned numbers, title and footer as text', () => {
  const items = [run('Sales report', 50, 40, { bold: true })];
  const rows = [['Item', 'Qty', 'Price'], ['Apple', '3', '1.50'], ['Banana split', '12', '10.25'], ['Kiwi', '100', '0.75']];
  rows.forEach((r, i) => {
    const y = 80 + i * 14;
    items.push(run(r[0], 50, y, { bold: i === 0 }));
    items.push(run(r[1], 250 - r[1].length * 5, y, { bold: i === 0 }));   // right aligned ends at 250
    items.push(run(r[2], 350 - r[2].length * 5, y, { bold: i === 0 }));   // right aligned ends at 350
  });
  items.push(run('Prepared by someone for somebody and a long sentence goes here', 50, 300));
  const a = C.analyzePage(items, 595);
  assert.deepStrictEqual(a.segments.map((s) => s.kind), ['text', 'table', 'text']);
  const t = a.segments[1];
  assert.strictEqual(t.rows.length, 4);
  assert.strictEqual(t.rows[0].length, 3);
  assert.deepStrictEqual(t.rows[2].map((c) => c.text), ['Banana split', '12', '10.25']);
});

test('analyzePage: spanning title cell, wrapped cell and rotated text', () => {
  const items = [];
  const data = [['A1', 'B1', 'C1'], ['A2', 'B2', 'C2'], ['A3', 'B3', 'C3'], ['A4', 'B4', 'C4'], ['A5', 'B5', 'C5'], ['A6', 'B6', 'C6'], ['A7', 'B7', 'C7'], ['A8', 'B8', 'C8'], ['A9', 'B9', 'C9'], ['A10', 'B10', 'C10']];
  data.forEach((r, i) => r.forEach((v, c) => items.push(run(v, 50 + c * 120, 100 + i * 14))));
  items.push(run('wrapped second line', 170, 100 + 4 * 14 + 7)); // between rows 5 and 6: own row, belongs to column B
  items.push(run('side', 20, 150, { angle: 90 }));
  const a = C.analyzePage(items, 595, { mergeWrapped: false });
  assert.strictEqual(a.rotatedSkipped, 1);
  const t = a.segments.find((s) => s.kind === 'table');
  assert.strictEqual(t.rows[0].length, 3);
  const wrap = t.rows.find((r) => r[1] && r[1].text === 'wrapped second line');
  assert.ok(wrap && !wrap[0] && !wrap[2]);
});

test('analyzePage: two numbers in one run are split', () => {
  const items = [run('Total', 50, 100), run('1,200.00 3,400.00', 200, 100), run('Net', 50, 114), run('2,100.00 9,900.00', 200, 114), run('Tax', 50, 128), run('4,500.00 7,250.00', 200, 128)];
  const t = C.analyzePage(items, 595).segments[0];
  assert.strictEqual(t.kind, 'table');
  assert.strictEqual(t.rows[0].length, 3);
  assert.strictEqual(t.rows[0][2].text, '3,400.00');
});

// ----- end to end through real PDFs -----
async function pdfFromRows(rows, opts) {
  const wb = { sheets: [{ name: 'S', rows }] };
  const bytes = await BTXlsx.write(wb);
  const { doc } = await BTLayout.xlsxToPdf(bytes, opts || {});
  return BTPdf.load(await doc.save());
}
const hdr = (a) => a.map((v) => ({ v, bold: true }));

test('convert: spreadsheet PDF becomes typed cells (numbers, currency, percent, dates)', async () => {
  const rows = [hdr(['Product', 'Units', 'Revenue', 'Growth', 'Date'])];
  const names = ['Alpha', 'Beta gadget', 'Gamma', 'Delta', 'Epsilon', 'Zeta'];
  names.forEach((n, i) => rows.push([n, String(1000 * (i + 1) + 234), '$' + (i + 1) + ',250.50', (i * 2.5).toFixed(1) + '%', '2024-0' + (i + 1) + '-15']));
  rows.push(['Loss', '(5)', '($3.00)', '-1.5%', '15 Jan 2024']);
  const doc = await pdfFromRows(rows);
  const res = await C.convert(doc, { sheets: 'per-page' });
  assert.strictEqual(res.stats.tables, 1);
  assert.strictEqual(res.stats.headers, 1);
  const wb = await BTXlsx.read(res.bytes);
  assert.strictEqual(wb.sheets.length, 1);
  const sh = wb.sheets[0];
  assert.strictEqual(sh.name, 'Page 1');
  assert.deepStrictEqual(sh.rows[0].map((c) => c && c.v), ['Product', 'Units', 'Revenue', 'Growth', 'Date']);
  assert.strictEqual(sh.rows[0][0].style.bold, true);
  assert.strictEqual(sh.rows[1][0].v, 'Alpha');
  assert.strictEqual(sh.rows[1][1].v, 1234); assert.strictEqual(sh.rows[1][1].t, 'n');
  assert.strictEqual(sh.rows[1][2].v, 1250.5);
  assert.strictEqual(sh.rows[1][2].text, '$1,250.50');
  assert.strictEqual(sh.rows[2][3].v, 0.025);
  assert.strictEqual(sh.rows[1][4].t, 'd');
  assert.strictEqual(sh.rows[7][1].v, -5);
  assert.strictEqual(sh.rows[7][2].v, -3);
  assert.strictEqual(sh.rows[7][3].v, -0.015);
  assert.strictEqual(sh.rows[7][4].t, 'd');
  assert.ok(res.csv.startsWith('Product,Units,Revenue,Growth,Date\r\nAlpha,1234,"1250.5"') || res.csv.split('\r\n')[1].startsWith('Alpha,1234,1250.5,0.0%,2024-01-15'));
  assert.ok(res.stats.numbers >= 20 && res.stats.dates === 7);
  assert.strictEqual(res.tables[0].rows[1][2], '$1,250.50');
  assert.strictEqual(res.tables[0].cells[1][1], 1234);
});

test('convert: decimal comma documents and numbers:false', async () => {
  const rows = [hdr(['Artikel', 'Preis', 'Menge'])];
  for (let i = 1; i <= 5; i++) rows.push(['Ding ' + i, (i * 1234 + 0.5).toLocaleString('de-DE', { minimumFractionDigits: 2 }), String(i * 3)]);
  const doc = await pdfFromRows(rows);
  const r1 = await C.convert(doc, {});
  assert.strictEqual(r1.stats.decimal, 'comma');
  const s1 = (await BTXlsx.read(r1.bytes)).sheets[0];
  assert.strictEqual(s1.rows[1][1].v, 1234.5);
  const r2 = await C.convert(doc, { numbers: false });
  const s2 = (await BTXlsx.read(r2.bytes)).sheets[0];
  assert.strictEqual(s2.rows[1][1].v, '1.234,50');
  assert.strictEqual(s2.rows[1][2].v, '3');
});

test('convert: per-page vs single sheet, continued table drops the repeated header', async () => {
  const rows = [hdr(['Name', 'Amount'])];
  for (let i = 1; i <= 120; i++) rows.push(['Row ' + i, String(i * 10)]);
  const wb = { sheets: [{ name: 'S', rows }] };
  const bytes = await BTXlsx.write(wb);
  const { doc: d } = await BTLayout.xlsxToPdf(bytes, {});
  const doc = await BTPdf.load(await d.save());
  assert.ok(doc.pageCount >= 2);
  const per = await C.convert(doc, { sheets: 'per-page' });
  const wp = await BTXlsx.read(per.bytes);
  assert.strictEqual(wp.sheets.length, doc.pageCount);
  const one = await C.convert(doc, { sheets: 'single' });
  const w1 = await BTXlsx.read(one.bytes);
  assert.strictEqual(w1.sheets.length, 1);
  const vals = w1.sheets[0].rows.map((r) => r[1] && r[1].v);
  assert.strictEqual(vals.filter((v) => v === 'Amount').length, 1);
  assert.strictEqual(vals.filter((v) => typeof v === 'number').length, 120);
  assert.strictEqual(w1.sheets[0].rows.filter((r) => !r.some(Boolean)).length, 0);
  assert.ok(one.csv.split('\r\n').length >= 121);
});

test('convert: pages option, progress, cancel and no text', async () => {
  const rows = [hdr(['A', 'B'])];
  for (let i = 1; i <= 100; i++) rows.push(['x' + i, String(i)]);
  const { doc: d } = await BTLayout.xlsxToPdf(await BTXlsx.write({ sheets: [{ name: 'S', rows }] }), {});
  const doc = await BTPdf.load(await d.save());
  const seen = [];
  const r = await C.convert(doc, { pages: [1], onProgress: (a, b) => seen.push([a, b]) });
  assert.deepStrictEqual(seen, [[1, 1]]);
  assert.strictEqual((await BTXlsx.read(r.bytes)).sheets[0].name, 'Page 2');
  await assert.rejects(C.convert(doc, { isCancelled: () => true }), (e) => e.code === 'CANCELLED');
  const blank = BTPdf.createDocument(); blank.addPage();
  const b2 = await BTPdf.load(await blank.save());
  await assert.rejects(C.convert(b2, {}), (e) => e.code === 'NO_TEXT');
});

test('analyzePage: wrapped cell lines are folded back into one cell (and can be switched off)', () => {
  const items = [];
  const ys = [100, 120, 132, 152, 172, 192];     // 132 is the wrapped second line of row 2
  const vals = [['Name', 'Notes', 'Qty'], ['Ann', 'first long note', '3'], [null, 'continues here', null], ['Bob', 'short', '4'], ['Cy', 'other', '5'], ['Di', 'last', '6']];
  vals.forEach((r, i) => r.forEach((v, c) => { if (v) items.push(run(v, 50 + c * 120, ys[i])); }));
  const t = C.analyzePage(items, 595).segments[0];
  assert.strictEqual(t.rows.length, 5);
  assert.strictEqual(t.rows[1][1].text, 'first long note continues here');
  const raw = C.analyzePage(items, 595, { mergeWrapped: false }).segments[0];
  assert.strictEqual(raw.rows.length, 6);
});

test('convert: pages rotated 90/180/270 are read upright', async () => {
  const rows = [hdr(['Item', 'Qty', 'Price'])];
  for (let i = 1; i <= 6; i++) rows.push(['Thing ' + i, String(i * 7), '$' + (i * 12.5).toFixed(2)]);
  const { doc: d } = await BTLayout.xlsxToPdf(await BTXlsx.write({ sheets: [{ name: 'S', rows }] }), {});
  const bytes = await d.save();
  for (const rot of [90, 180, 270]) {
    const doc = await BTPdf.load(bytes);
    doc.setRotation([0], rot);
    const res = await C.convert(await BTPdf.load(await doc.save()), {});
    assert.ok(res.csv.startsWith('Item,Qty,Price\r\nThing 1,7,12.5\r\n'), 'rotation ' + rot);
    assert.strictEqual(res.stats.rotatedSkipped, 0);
  }
});
