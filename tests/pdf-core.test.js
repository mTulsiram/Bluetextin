'use strict';
const test = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const BTPdf = require('../assets/js/pdf-core.js');

const bin = (s) => Buffer.from(s, 'latin1');
const text = (u) => Buffer.from(u).toString('latin1');


function buildClassic() {
  const content = 'BT /F1 12 Tf 20 20 Td (Hello) Tj ET';
  const objs = {
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 300 400] /Resources << /Font << /F1 5 0 R >> >> >>',
    3: '<< /Type /Page /Parent 2 0 R /Contents 6 0 R >>',
    4: '<< /Type /Page /Parent 2 0 R /Rotate 90 /MediaBox [0 0 500 200] /Contents 6 0 R >>',
    5: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    6: `<< /Length 8 0 R >>\nstream\n${content}\nendstream`,
    7: '<< /Title (Hand \\(made\\)) /Author <FEFF00410042> >>',
    8: String(content.length),
  };
  let s = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'; const offs = {};
  for (let n = 1; n <= 8; n++) { offs[n] = s.length; s += `${n} 0 obj\n${objs[n]}\nendobj\n`; }
  const x = s.length;
  s += 'xref\n0 9\n0000000000 65535 f \n';
  for (let n = 1; n <= 8; n++) s += String(offs[n]).padStart(10, '0') + ' 00000 n \n';
  s += `trailer\n<< /Size 9 /Root 1 0 R /Info 7 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return bin(s);
}

function buildXrefStream() {
  // objects 1..4 live inside object stream 5; xref stream is object 6
  const inner = {
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 7 0 R /Resources << >> >>',
    4: '<< /Producer (ObjStm test) >>',
  };
  let head = '', body = '';
  for (const n of [1, 2, 3, 4]) { head += `${n} ${body.length} `; body += inner[n] + '\n'; }
  const stmData = zlib.deflateSync(bin(head + body));
  let s = '%PDF-1.5\n%\xE2\xE3\xCF\xD3\n';
  const off5 = s.length;
  s += `5 0 obj\n<< /Type /ObjStm /N 4 /First ${head.length} /Filter /FlateDecode /Length ${stmData.length} >>\nstream\n`;
  let buf = Buffer.concat([bin(s), stmData, bin('\nendstream\nendobj\n')]);
  const off7 = buf.length;
  const c = '0 0 1 rg 10 10 50 50 re f';
  buf = Buffer.concat([buf, bin(`7 0 obj\n<< /Length ${c.length} >>\nstream\n${c}\nendstream\nendobj\n`)]);
  const off6 = buf.length;
  // rows: W [1 2 1], PNG Up predictor (12), Columns 4
  const rows = [[0, 0, 0], [2, 5, 0], [2, 5, 1], [2, 5, 2], [2, 5, 3], [1, off5, 0], [1, off6, 0], [1, off7, 0]];
  const raw = rows.map(([t, a, b]) => [t, (a >> 8) & 255, a & 255, b]);
  const filtered = [];
  raw.forEach((r, i) => { filtered.push(2); r.forEach((v, k) => filtered.push((v - (i ? raw[i - 1][k] : 0)) & 255)); });
  const xd = zlib.deflateSync(Buffer.from(filtered));
  buf = Buffer.concat([buf, bin(`6 0 obj\n<< /Type /XRef /Size 8 /W [1 2 1] /Root 1 0 R /Info 4 0 R /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 4 >> /Length ${xd.length} >>\nstream\n`), xd, bin(`\nendstream\nendobj\nstartxref\n${off6}\n%%EOF\n`)]);
  return new Uint8Array(buf);
}

function tinyPng() { // 2x2 RGBA, one transparent pixel
  const crc = (b) => { const v = Buffer.alloc(4); v.writeUInt32BE(BTPdf.crc32(b)); return v; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); return Buffer.concat([l, td, crc(td)]); };
  const ihdr = Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 6, 0, 0, 0]);
  const raw = Buffer.from([0, 255, 0, 0, 255, 0, 255, 0, 128, 1, 0, 0, 255, 255, 0, 0, 0, 0]);
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}
const tinyJpeg = () => new Uint8Array([0xFF, 0xD8, 0xFF, 0xC0, 0, 11, 8, 0, 3, 0, 4, 3, 1, 0x22, 0, 0xFF, 0xD9]);

function assertValid(bytes) {
  const s = text(bytes);
  assert.ok(s.startsWith('%PDF-'));
  const m = s.match(/startxref\s+(\d+)\s+%%EOF\s*$/);
  assert.ok(m, 'startxref present');
  assert.strictEqual(s.slice(+m[1], +m[1] + 4), 'xref');
  // every xref offset points at "N 0 obj"
  const xs = s.slice(+m[1]).split('\n');
  const [start, count] = xs[1].split(' ').map(Number);
  for (let i = 1; i < count; i++) {
    const line = xs[2 + i];
    if (line.includes(' n')) assert.ok(s.slice(+line.slice(0, 10)).startsWith(`${start + i} 0 obj`), 'offset ok for ' + (start + i));
  }
}

test('classic xref PDF: pages, inheritance, info, Length ref', async () => {
  const doc = await BTPdf.load(buildClassic());
  assert.strictEqual(doc.pageCount, 2);
  const p = doc.getPages();
  assert.deepStrictEqual([p[0].width, p[0].height, p[0].rotate], [300, 400, 0]);
  assert.deepStrictEqual([p[1].width, p[1].height, p[1].rotate], [200, 500, 90]);
  assert.strictEqual(doc.getInfo().Title, 'Hand (made)');
  assert.strictEqual(doc.getInfo().Author, 'AB');
  const out = await doc.save();
  assertValid(out);
  const again = await BTPdf.load(out);
  assert.strictEqual(again.pageCount, 2);
  assert.ok(again.resolve(again.getPageDict(0).get('Resources')).has('Font'));
});

test('xref stream + object stream + PNG predictor', async () => {
  const doc = await BTPdf.load(buildXrefStream());
  assert.strictEqual(doc.pageCount, 1);
  assert.strictEqual(doc.getInfo().Producer, 'ObjStm test');
  assert.strictEqual(doc.getPages()[0].width, 612);
  assertValid(await doc.save());
});

test('broken xref falls back to object scan', async () => {
  const b = Buffer.from(buildClassic());
  const s = text(b).replace(/startxref\n\d+/, 'startxref\n999999');
  const doc = await BTPdf.load(bin(s));
  assert.strictEqual(doc.pageCount, 2);
  // garbage offsets inside table
  const s2 = text(b).replace(/xref\n0 9\n0000000000 65535 f \n\d{10}/, 'xref\n0 9\n0000000000 65535 f \n0000000003');
  assert.strictEqual((await BTPdf.load(bin(s2))).pageCount, 2);
});

test('encrypted and non-PDF errors', async () => {
  const s = text(buildClassic()).replace('/Info 7 0 R', '/Info 7 0 R /Encrypt 5 0 R');
  await assert.rejects(BTPdf.load(bin(s)), /password-protected\/encrypted/);
  await assert.rejects(BTPdf.load(bin('hello world')), /Not a PDF/);
});

test('full round trip: merge, rotate, reorder, stamp, images, info', async () => {
  const a = await BTPdf.load(buildClassic());
  const b = await BTPdf.load(buildXrefStream());
  const c = BTPdf.createDocument();
  c.addPage(200, 200);
  c.drawText(0, { text: 'Created\nTwo lines', x: 10, y: 150, size: 14, font: 'Times-Roman', color: [0, 0, 255] });
  const doc = BTPdf.merge([a, b, c]);
  assert.strictEqual(doc.pageCount, 4);
  doc.rotatePages([0], 90);
  doc.rotatePages([1], 90); // 90 + 90
  doc.reorder([3, 2, 1, 0]);
  doc.insertBlankPage(1);
  assert.strictEqual(doc.pageCount, 5);
  doc.removePages([1]);
  for (let i = 0; i < doc.pageCount; i++) doc.drawText(i, { text: 'Page ' + (i + 1) + ' é—€', x: 20, y: 20, size: 10, font: 'Helvetica-Bold', opacity: 0.5, rotate: 30 });
  doc.drawRect(0, { x: 5, y: 5, w: 20, h: 20, color: [1, 0, 0], borderColor: [0, 0, 0] });
  doc.drawImageJpeg(1, tinyJpeg(), { x: 10, y: 10, w: 40 });
  await doc.drawImagePng(2, tinyPng(), { x: 10, y: 10, w: 20, h: 20 });
  doc.setInfo({ Title: 'Merged ✓', Author: 'Tester', CreationDate: new Date(0) });
  const out = await doc.save();
  assertValid(out);
  const r = await BTPdf.load(out);
  assert.strictEqual(r.pageCount, 4);
  assert.deepStrictEqual(r.getPages().map((p) => p.rotate), [0, 0, 180, 90]);
  assert.deepStrictEqual(r.getPages().map((p) => [p.width, p.height]), [[200, 200], [612, 792], [500, 200], [400, 300]]);
  assert.strictEqual(r.getInfo().Title, 'Merged ✓');
  assert.strictEqual(r.getInfo().CreationDate, 'D:19700101000000Z');
  const imgs = r.listImages();
  assert.strictEqual(imgs.length, 2);
  const jpg = imgs.find((x) => x.filter === 'DCTDecode');
  assert.deepStrictEqual([jpg.width, jpg.height, jpg.colorSpace, jpg.page], [4, 3, 'DeviceRGB', 1]);
  const png = imgs.find((x) => x.filter === 'FlateDecode');
  assert.ok(png.hasSMask);
  // overlay content wrapped and decodable
  const contents = r.resolve(r.getPageDict(3).get('Contents'));
  assert.ok(Array.isArray(contents) && contents.length >= 3);
  const last = await r.decodeStreamById(contents[contents.length - 1].num);
  assert.match(text(last), /^Q\n/);
  // replace image and save again
  r.replaceImageStream(png.id, { bytes: tinyJpeg(), filter: 'DCTDecode', width: 4, height: 3 });
  const r2 = await BTPdf.load(await r.save({ compress: false }));
  assert.strictEqual(r2.listImages().filter((x) => x.filter === 'DCTDecode').length, 2);
});

test('removed pages are not written; extractPages', async () => {
  const a = await BTPdf.load(buildClassic());
  const one = BTPdf.extractPages(a, [1]);
  const out = await one.save();
  const r = await BTPdf.load(out);
  assert.strictEqual(r.pageCount, 1);
  assert.strictEqual(r.getPages()[0].rotate, 90);
  assert.strictEqual((text(out).match(/\/Type\s*\/Page\b/g) || []).length, 1);
});

test('widthOf, zip, crc32', () => {
  assert.strictEqual(BTPdf.widthOf('A', 'Helvetica', 1000), 667);
  assert.strictEqual(BTPdf.widthOf('Hi', 'Courier', 10), 12);
  assert.strictEqual(BTPdf.widthOf('W', 'Times-Roman', 1000), 944);
  assert.strictEqual(BTPdf.crc32(Buffer.from('123456789')), 0xCBF43926);
  const z = BTPdf.zip([{ name: 'a.txt', data: 'hello' }, { name: 'b.pdf', data: new Uint8Array([1, 2, 3]) }]);
  assert.strictEqual(z[0], 0x50); assert.strictEqual(z[1], 0x4B);
  const s = text(z); assert.ok(s.includes('a.txt') && s.includes('hello'));
});

test('real third-party PDF from cupsfilter (skipped if unavailable)', async (t) => {
  let pdf;
  try { pdf = execFileSync('/usr/sbin/cupsfilter', ['-m', 'application/pdf', '/etc/hosts'], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 }); } catch (e) { pdf = null; }
  if (!pdf || pdf.slice(0, 5).toString() !== '%PDF-') { t.skip('cupsfilter unavailable'); return; }
  fs.writeFileSync(path.join(os.tmpdir(), 'bt-pdfcore-real.pdf'), pdf);
  const doc = await BTPdf.load(new Uint8Array(pdf));
  assert.ok(doc.pageCount >= 1);
  const m = BTPdf.merge([doc, doc]);
  m.rotatePages(null, 270);
  m.drawText(0, { text: 'Stamp', x: 30, y: 30, size: 30 });
  const out = await m.save();
  assertValid(out);
  const r = await BTPdf.load(out);
  assert.strictEqual(r.pageCount, doc.pageCount * 2);
  assert.ok(r.getPages().every((p) => p.rotate === 270));
});


// ---- passwords / encryption / resize / paths (details in tests/pdf-crypt.test.js) ----
test('unencrypted files: encryption is null and a password is ignored', async () => {
  const doc = await BTPdf.load(buildClassic(), { password: 'whatever' });
  assert.strictEqual(doc.encryption, null);
  assert.deepStrictEqual(doc.warnings, []);
  assert.strictEqual(doc.pageCount, 2);
  assert.strictEqual(BTPdf.createDocument().encryption, null);
  for (const k of ['md5', 'sha256', 'sha384', 'sha512', 'rc4', 'aesCbcEncrypt', 'aesCbcDecrypt', 'randomBytes']) assert.strictEqual(typeof BTPdf.crypto[k], 'function', k);
});

test('protect, then unlock: owner-only PDFs open without a password and save unencrypted', async () => {
  const a = await BTPdf.load(buildClassic());
  const locked = await a.save({ encrypt: { ownerPassword: 'boss', permissions: { modify: false } } });
  assert.match(text(locked), /\/Encrypt \d+ 0 R/);
  assertValid(locked);
  const b = await BTPdf.load(locked);
  assert.deepStrictEqual([b.encryption.algorithm, b.encryption.openedWith, b.encryption.permissions.modify], ['AES-256', 'empty', false]);
  assert.strictEqual(b.getInfo().Title, 'Hand (made)');
  const plain = await b.save();
  assert.ok(!/\/Encrypt/.test(text(plain)));
  assertValid(plain);
  const c = await BTPdf.load(plain);
  assert.strictEqual(c.encryption, null);
  assert.deepStrictEqual(c.getPages().map((p) => [p.width, p.height, p.rotate]), [[300, 400, 0], [200, 500, 90]]);
  const userLocked = await c.save({ encrypt: { userPassword: 'pw', algorithm: 'AES-128' } });
  await assert.rejects(BTPdf.load(userLocked), (e) => e.code === 'ENCRYPTED' && e.needsPassword === true && /password-protected/.test(e.message));
  await assert.rejects(BTPdf.load(userLocked, { password: 'nope' }), (e) => e.code === 'BAD_PASSWORD');
  assert.strictEqual((await BTPdf.load(userLocked, { password: 'pw' })).getInfo().Author, 'AB');
});

test('resizePages, drawPath and drawEllipse survive a save/load round trip', async () => {
  const doc = await BTPdf.load(buildClassic());
  doc.resizePages(null, { width: 595.28, height: 841.89 });
  doc.drawPath(1, { ops: [['M', 10, 10], ['L', 100, 10], ['L', 50, 80], ['Z']], fill: [0, 1, 0], stroke: [0, 0, 0] });
  doc.drawEllipse(0, { cx: 100, cy: 100, rx: 50, ry: 25, stroke: [1, 0, 0], width: 2 });
  const out = await doc.save();
  assertValid(out);
  const r = await BTPdf.load(out);
  assert.deepStrictEqual(r.getPages().map((p) => [p.width, p.height, p.rotate]), [[595.28, 841.89, 0], [595.28, 841.89, 90]]);
  const list = r.resolve(r.getPageDict(1).get('Contents'));
  assert.match(text(await r.decodeStreamById(list[list.length - 1].num)), /10 10 m 100 10 l 50 80 l h B Q/);
});
