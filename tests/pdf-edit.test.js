'use strict';
const test = require('node:test');
const assert = require('node:assert');
const B = require('../assets/js/pdf-core.js');
const E = require('../assets/js/pdf-edit.js');

function pngBytes() { // 2x1 RGBA via embedRgba is not a PNG; build a tiny PNG with deflate
  const zlib = require('zlib');
  const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
  const crc = (b) => { let c = 0xFFFFFFFF; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]); const o = Buffer.alloc(4); o.writeUInt32BE(d.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(b)); return Buffer.concat([o, b, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = (a) => Buffer.concat([Buffer.from([0]), Buffer.from(a)]);
  const data = zlib.deflateSync(Buffer.concat([row([255, 0, 0, 0, 255, 0]), row([0, 0, 255, 255, 255, 0])]));
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', data), chunk('IEND', Buffer.alloc(0))]));
}

test('fontName maps family, bold and italic', () => {
  assert.strictEqual(E.fontName('Helvetica'), 'Helvetica');
  assert.strictEqual(E.fontName('Helvetica', true, true), 'Helvetica-BoldOblique');
  assert.strictEqual(E.fontName('Times', false, true), 'Times-Italic');
  assert.strictEqual(E.fontName('Times', true, false), 'Times-Bold');
  assert.strictEqual(E.fontName('Courier', true, false), 'Courier-Bold');
  assert.strictEqual(E.fontName('Courier', false, true), 'Courier-Oblique');
  assert.strictEqual(E.fontName('Nope'), 'Helvetica');
});

test('badChars finds characters outside Windows-1252 only', () => {
  assert.deepStrictEqual(E.badChars('Café ñ € “quoted” ? ©'), []);
  assert.deepStrictEqual(E.badChars('Привет, 你好 ΑΒ'), ['П', 'р', 'и', 'в', 'е', 'т', '你', '好', 'Α', 'Β']);
  assert.deepStrictEqual(E.badChars(''), []);
});

test('textSize uses font metrics and line height', () => {
  const s = E.textSize({ text: 'Hello\nWorld!!', size: 10, font: 'Courier' });
  assert.strictEqual(s.w, 7 * 6); assert.ok(Math.abs(s.h - 24) < 1e-9);
});

test('smoothOps and arrowGeom', () => {
  assert.deepStrictEqual(E.smoothOps([[1, 2]]), [['M', 1, 2], ['L', 1, 2]]);
  const ops = E.smoothOps([[0, 0], [10, 0], [10, 10], [20, 10]]);
  assert.strictEqual(ops[0][0], 'M'); assert.strictEqual(ops[1][0], 'Q'); assert.strictEqual(ops[ops.length - 1][0], 'L');
  const g = E.arrowGeom({ x1: 0, y1: 0, x2: 100, y2: 0, width: 2 });
  assert.deepStrictEqual(g.head[0], [100, 0]);
  assert.ok(g.head[1][0] < 100 && g.head[2][0] < 100 && g.head[1][1] * g.head[2][1] < 0);
});

test('apply draws every object type and the result re-loads', async () => {
  const doc = B.createDocument(); doc.addPage(300, 400);
  const png = pngBytes();
  const objs = [
    { type: 'text', x: 20, y: 20, size: 18, font: 'Times', bold: true, italic: false, color: '#ff0000', text: 'Hello World\nSecond line' },
    { type: 'whiteout', x: 10, y: 60, w: 100, h: 20 },
    { type: 'rect', x: 10, y: 90, w: 80, h: 40, color: '#0000ff', width: 2, fill: '#ffff00' },
    { type: 'ellipse', x: 100, y: 90, w: 80, h: 40, color: '#00aa00', width: 2, fill: null },
    { type: 'line', x1: 10, y1: 150, x2: 150, y2: 170, color: '#000000', width: 3 },
    { type: 'arrow', x1: 10, y1: 200, x2: 150, y2: 220, color: '#aa00aa', width: 2 },
    { type: 'pen', points: [[10, 250], [20, 240], [30, 260], [50, 250]], color: '#123456', width: 3 },
    { type: 'highlight', x: 10, y: 280, w: 120, h: 14, color: '#ffeb3b', opacity: 0.4 },
    { type: 'image', x: 150, y: 280, w: 40, h: 40, imageId: 'im1' },
    { type: 'text', x: 5, y: 5, size: 10, text: '   ' },
    { type: 'rect', x: 0, y: 0, w: 5, h: 5, color: '#000', width: 0, fill: null },
  ];
  const stats = await E.apply(doc, [objs], { images: { im1: { bytes: png, mime: 'image/png' } } });
  assert.strictEqual(stats.drawn, 9); assert.strictEqual(stats.skipped, 2);
  const out = await doc.save();
  const re = await B.load(out);
  assert.strictEqual(re.pageCount, 1);
  const bytes = Buffer.from(out).toString('latin1');
  assert.ok(/Times-Bold/.test(bytes));
  assert.strictEqual(re.listImages().length, 1);
});

test('apply keeps existing content, rotated pages and reports unsupported characters', async () => {
  const base = B.createDocument(); base.addPage(200, 300);
  base.drawText(0, { text: 'Original', x: 20, y: 250, size: 20 });
  const doc = await B.load(await base.save());
  doc.rotatePages([0], 90);
  const stats = await E.apply(doc, { 0: [{ type: 'text', x: 10, y: 10, size: 12, text: 'Привет a', font: 'Helvetica', color: '#000000' }] });
  assert.deepStrictEqual(stats.badChars.length, 6); assert.strictEqual(stats.badCount, 6);
  const re = await B.load(await doc.save());
  assert.strictEqual(re.getPages()[0].width, 300);
  // original content stream is kept (wrapped), not replaced: 3 content streams (q, original, our drawing)
  assert.match(Buffer.from(await re.save()).toString('latin1'), /\/Contents \[\d+ 0 R \d+ 0 R \d+ 0 R\]/);
  assert.match(Buffer.from(await re.save()).toString('latin1'), /\/Rotate 90/);
});

test('apply positions in displayed coordinates (y flipped)', async () => {
  const doc = B.createDocument(); doc.addPage(100, 200);
  await E.apply(doc, [[{ type: 'whiteout', x: 10, y: 20, w: 30, h: 40 }]]);
  const txt = Buffer.from(await doc.save({ compress: false })).toString('latin1');
  assert.match(txt, /10 140 30 40 re/);
});
