'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const BTPdf = require('../assets/js/pdf-core.js');
const BTPptx = require('../assets/js/office-pptx.js');
const C = require('../assets/js/conv-pdf2pptx.js');

// A 1x1 JPEG stand-in for a rendered page (Node has no canvas).
const JPG = Uint8Array.from(Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64'));
const fakeRender = (log) => async (doc, i, o) => { log && log.push([i, o.scale, o.format]); return { bytes: JPG, mime: 'image/jpeg', width: 10, height: 10, scale: o.scale }; };

function makeDoc() {
  const doc = BTPdf.createDocument();
  const a = doc.addPage(400, 300);
  doc.drawText(a, { text: 'Quarterly results\nRevenue grew', x: 40, y: 250, size: 18 });
  doc.addPage(400, 300); // no text
  const c = doc.addPage(200, 600);
  doc.drawText(c, { text: 'Tall page', x: 20, y: 500, size: 14 });
  return doc;
}

test('slideSize keeps page 1 and respects PowerPoint limits', () => {
  assert.deepStrictEqual(C.slideSize([{ width: 400, height: 300 }]), { width: 400, height: 300, shrunk: false });
  const big = C.slideSize([{ width: 8000, height: 4000 }]);
  assert.ok(big.shrunk && big.width === 4032 && big.height === 2016);
  const tiny = C.slideSize([{ width: 10, height: 20 }]);
  assert.ok(tiny.width >= 72 && tiny.height >= 72);
});

test('fitBox centres a different-sized page', () => {
  const b = C.fitBox(200, 600, 400, 300, 1);
  assert.ok(Math.abs(b.h - 300) < 1e-9 && Math.abs(b.w - 100) < 1e-9 && Math.abs(b.x - 150) < 1e-9 && b.y === 0);
  const same = C.fitBox(400, 300, 400, 300, 1);
  assert.deepStrictEqual(same, { x: 0, y: 0, w: 400, h: 300 });
});

test('cleanNotes / clampScale', () => {
  assert.strictEqual(C.cleanNotes('a \u0001b\r\n\r\n\r\n\r\nc  \n'), 'a b\n\nc');
  assert.strictEqual(C.clampScale(99), 4);
  assert.strictEqual(C.clampScale('x'), 2);
  assert.strictEqual(C.clampScale(0.1), 0.5);
});

test('convert: one slide per page, text in notes, re-read with BTPptx', async () => {
  const doc = makeDoc();
  const log = [], prog = [];
  const { bytes, stats } = await C.convert(doc, { scale: 3, renderImage: fakeRender(log), onProgress: (d, t) => prog.push([d, t]) });
  assert.deepStrictEqual(prog, [[1, 3], [2, 3], [3, 3]]);
  assert.deepStrictEqual(log.map((l) => l[1]), [3, 3, 3]);
  assert.strictEqual(stats.pages, 3);
  assert.strictEqual(stats.mixedSizes, 1);
  assert.strictEqual(stats.pagesWithText, 2);
  assert.strictEqual(stats.pagesWithoutText, 1);
  const p = await BTPptx.read(bytes);
  assert.strictEqual(p.slides.length, 3);
  assert.ok(Math.abs(p.slideWidth - 400) < 0.5 && Math.abs(p.slideHeight - 300) < 0.5);
  assert.match(p.slides[0].notes, /Quarterly results/);
  assert.match(p.slides[0].notes, /Revenue grew/);
  assert.strictEqual(p.slides[1].notes, '');
  assert.match(p.slides[2].notes, /Tall page/);
  const im = p.slides[0].shapes.filter((s) => s.type === 'image');
  assert.strictEqual(im.length, 1);
  assert.ok(Math.abs(im[0].w - 400) < 0.5 && Math.abs(im[0].h - 300) < 0.5);
  const im3 = p.slides[2].shapes.find((s) => s.type === 'image');
  assert.ok(Math.abs(im3.h - 300) < 0.5 && im3.w < 120);
});

test('convert: notes none, cancel, text errors become warnings', async () => {
  const doc = makeDoc();
  const r = await C.convert(doc, { notes: 'none', renderImage: fakeRender() });
  const p = await BTPptx.read(r.bytes);
  assert.ok(p.slides.every((s) => !s.notes));
  assert.strictEqual(r.stats.pagesWithText, 0);
  let n = 0;
  await assert.rejects(C.convert(doc, { renderImage: fakeRender(), isCancelled: () => n++ >= 1 }), (e) => e.code === 'CANCELLED');
  const w = await C.convert(doc, { renderImage: fakeRender(), getText: async () => { throw new Error('boom'); } });
  assert.strictEqual(w.stats.warnings.length, 3);
  assert.strictEqual(w.stats.pagesWithoutText, 3);
});

test('convert: pages rendered at lower scale are reported', async () => {
  const doc = makeDoc();
  const r = await C.convert(doc, { scale: 4, notes: 'none', renderImage: async (d, i, o) => ({ bytes: JPG, mime: 'image/jpeg', scale: i === 1 ? 1.5 : o.scale }) });
  assert.strictEqual(r.stats.reducedPages, 1);
  assert.strictEqual(r.stats.scale, 1.5);
});

test('convert: real system PDF text goes to notes', async (t) => {
  const dirs = ['tests/render/fixtures'];
  let file = null;
  for (const d of dirs) { try { const x = fs.readdirSync(d).find((n) => n.endsWith('.pdf')); if (x) { file = path.join(d, x); break; } } catch (e) {} }
  if (!file) return t.skip('no fixture');
  const doc = await BTPdf.load(new Uint8Array(fs.readFileSync(file)));
  const r = await C.convert(doc, { renderImage: fakeRender() });
  assert.strictEqual((await BTPptx.read(r.bytes)).slides.length, doc.pageCount);
});
