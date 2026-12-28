'use strict';
const test = require('node:test');
const assert = require('node:assert');
const U = require('../assets/js/pdf-ui.js');

test('parseRanges: lists, open ranges, dedupe, errors', () => {
  assert.deepStrictEqual(U.parseRanges('1-3, 5', 10).pages, [0, 1, 2, 4]);
  assert.deepStrictEqual(U.parseRanges('8-', 10).pages, [7, 8, 9]);
  assert.deepStrictEqual(U.parseRanges('-2', 10).pages, [0, 1]);
  assert.deepStrictEqual(U.parseRanges('2 2 1', 3).pages, [1, 0]);
  assert.match(U.parseRanges('', 3).error, /at least one page/);
  assert.match(U.parseRanges('4', 3).error, /does not exist/);
  assert.match(U.parseRanges('3-1', 3).error, /backwards/);
  assert.match(U.parseRanges('a', 3).error, /Could not understand/);
});

test('helpers', () => {
  assert.strictEqual(U.fmtBytes(1536), '1.5 KB');
  assert.strictEqual(U.baseName('report.final.pdf'), 'report.final');
  assert.match(U.errorText({ code: 'ENCRYPTED', unsupported: true }), /certificate/);
  assert.strictEqual(U.t('rangeOut', { x: 9, n: 3 }), 'Page 9 does not exist. This PDF has 3 pages.');
});

test('openPdf returns the document for an unencrypted PDF', async () => {
  const B = require('../assets/js/pdf-core.js');
  const d = B.createDocument(); d.addPage();
  const r = await U.openPdf(await d.save());
  assert.strictEqual(r.doc.pageCount, 1);
  assert.strictEqual(r.password, null);
});
