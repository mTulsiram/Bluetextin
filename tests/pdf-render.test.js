'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const BTPdf = require('../assets/js/pdf-core.js');
const BTRender = require('../assets/js/pdf-render.js');
const { MockCanvas, MockPath } = require('./render/mock-canvas.js');

// ---------- helpers ----------
function makePdf(objs) {
  const parts = [Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  let off = parts[0].length; const offs = {};
  const nums = Object.keys(objs).map(Number).sort((a, b) => a - b);
  for (const n of nums) {
    const o = objs[n]; offs[n] = off; let chunk;
    if (typeof o === 'string') chunk = Buffer.from(`${n} 0 obj\n${o}\nendobj\n`, 'latin1');
    else {
      const data = Buffer.isBuffer(o.stream) ? o.stream : Buffer.from(o.stream, 'latin1');
      chunk = Buffer.concat([Buffer.from(`${n} 0 obj\n<< ${o.dict || ''} /Length ${data.length} >>\nstream\n`, 'latin1'), data, Buffer.from('\nendstream\nendobj\n', 'latin1')]);
    }
    parts.push(chunk); off += chunk.length;
  }
  const size = Math.max(...nums) + 1;
  let x = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let n = 1; n < size; n++) x += offs[n] != null ? String(offs[n]).padStart(10, '0') + ' 00000 n \n' : '0000000000 00001 f \n';
  x += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${off}\n%%EOF\n`;
  parts.push(Buffer.from(x, 'latin1'));
  return new Uint8Array(Buffer.concat(parts));
}
const HELV = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 32 /LastChar 126 /Widths [' + Array.from({ length: 95 }, (_, i) => (i === 0 ? 250 : 500)).join(' ') + '] >>';
// one 200 x 100 page; font F1 = Helvetica whose glyphs are all 0.5 em wide (space 0.25 em)
function onePage(content, o) {
  o = o || {};
  return makePdf(Object.assign({
    1: o.catalog || '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: `<< /Type /Page /Parent 2 0 R /MediaBox ${o.mediaBox || '[0 0 200 100]'} /Resources << /Font << /F1 9 0 R ${o.fonts || ''} >> ${o.res || ''} >> /Contents 4 0 R ${o.extra || ''} >>`,
    4: { stream: content },
    9: HELV,
  }, o.objs || {}));
}
const factory = (w, h) => new MockCanvas(w, h);
async function render(bytes, opts) {
  const doc = await BTPdf.load(bytes);
  const cv = new MockCanvas();
  const r = await BTRender.renderPage(doc, 0, cv, Object.assign({ canvasFactory: factory, Path2D: MockPath }, opts || {}));
  return { r, log: cv.ctx.log, doc, cv };
}
const near = (a, b, eps) => Math.abs(a - b) <= (eps == null ? 1e-6 : eps);
function assertBox(box, exp, eps, msg) {
  assert.ok(box, (msg || 'box') + ' missing');
  for (let i = 0; i < 4; i++) assert.ok(near(box[i], exp[i], eps), `${msg || 'box'}: got [${box.map((v) => +v.toFixed(3))}] expected [${exp}]`);
}
const ofOp = (log, op) => log.filter((e) => e.op === op);
// device-space box of a drawImage call (drawImage(src, 0, 0, sw, sh) under transform t)
function imageBox(e) {
  const t = e.t, w = e.args[2], h = e.args[3];
  const pts = [[0, 0], [w, 0], [0, h], [w, h]].map(([x, y]) => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]]);
  return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
}
const realPdf = (p) => (fs.existsSync(p) ? new Uint8Array(fs.readFileSync(p)) : null);

// ---------- lexer ----------
test('lexContent: numbers, names, strings, hex, arrays, dicts, keywords, comments', () => {
  const src = String.raw`-.5 4. +3 .25 1rg /A#20B /F1 12 Tf (a\(b\)c\\\053\0x\12y (nest) li\
ne) Tj <48 65 6C6c6F> Tj <4> Tj [1 (x) [2 3] << /K /V /N 12 0 R >>] TJ true false null /Tag BMC % comment ) [ <<
T* (a) ' 1 2 (b) " d0 W* EMC`;
  const ops = BTRender.lexContent(src);
  assert.deepStrictEqual(ops.map((o) => o.op), ['rg', 'Tf', 'Tj', 'Tj', 'Tj', 'TJ', 'BMC', 'T*', "'", '"', 'd0', 'W*', 'EMC']);
  assert.deepStrictEqual(ops[0].args, [-0.5, 4, 3, 0.25, 1]);
  assert.deepStrictEqual(ops[1].args.map((a) => (a instanceof BTPdf.PdfName ? a.name : a)), ['A B', 'F1', 12]);
  assert.strictEqual(Buffer.from(ops[2].args[0].bytes).toString('latin1'), 'a(b)c\\+\u0000x\ny (nest) line');
  assert.strictEqual(Buffer.from(ops[3].args[0].bytes).toString('latin1'), 'Hello');
  assert.ok(ops[3].args[0].hex);
  assert.deepStrictEqual(Array.from(ops[4].args[0].bytes), [0x40]);
  const tj = ops[5].args[0];
  assert.strictEqual(tj[0], 1);
  assert.strictEqual(Buffer.from(tj[1].bytes).toString('latin1'), 'x');
  assert.deepStrictEqual(tj[2], [2, 3]);
  assert.ok(tj[3] instanceof Map && tj[3].get('K').name === 'V' && tj[3].get('N') instanceof BTPdf.PdfRef && tj[3].get('N').num === 12);
  assert.deepStrictEqual(ops[6].args.slice(0, 3), [true, false, null]);
  assert.strictEqual(ops[9].args.length, 3);
  // CR LF inside a literal string becomes LF; unknown escapes drop the backslash
  assert.strictEqual(Buffer.from(BTRender.lexContent('(a\r\nb\\qc) Tj')[0].args[0].bytes).toString('latin1'), 'a\nbqc');
  // exponent and repeated signs tolerated, stray delimiters skipped, unterminated array gives the operator back
  const o2 = BTRender.lexContent('1e2 --3 ] >> } 4 w [ (x) Tj');
  assert.deepStrictEqual(o2.map((o) => o.op), ['w', 'Tj']);
  assert.deepStrictEqual(o2[0].args, [100, -3, 4]);
  assert.ok(Array.isArray(o2[1].args[0]));
});

test('lexContent: inline images (binary data containing EI, /L, DCT, EOF)', () => {
  const lex = (...parts) => BTRender.lexContent(new Uint8Array(Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : Buffer.from(p))))));
  // raw data whose length is computable from /W /H /BPC /CS, containing "EI "
  let ops = lex('q BI /W 4 /H 1 /CS /G /BPC 8 ID ', [0x45, 0x49, 0x20, 0x41], ' EI Q');
  assert.deepStrictEqual(ops.map((o) => o.op), ['q', 'BI', 'Q']);
  assert.deepStrictEqual(Array.from(ops[1].data), [0x45, 0x49, 0x20, 0x41]);
  assert.strictEqual(ops[1].dict.get('W'), 4);
  assert.strictEqual(ops[1].dict.get('CS').name, 'G');
  // filtered data (length unknown): candidate "EI" followed by binary or by a non-operator is rejected
  ops = lex('BI /W 10 /H 10 /F /Fl ID ', [1, 2, 0x45, 0x49, 0x20, 0x80, 0x81, 0x45, 0x49, 0x0a, 9], ' EI Q');
  assert.deepStrictEqual(ops.map((o) => o.op), ['BI', 'Q']);
  assert.deepStrictEqual(Array.from(ops[0].data), [1, 2, 0x45, 0x49, 0x20, 0x80, 0x81, 0x45, 0x49, 0x0a, 9]);
  ops = lex('BI /W 10 /H 10 /F /Fl ID ', 'abc EI xyz EI 1 0 0 rg');
  assert.deepStrictEqual(ops.map((o) => o.op), ['BI', 'rg']);
  assert.strictEqual(Buffer.from(ops[0].data).toString('latin1'), 'abc EI xyz');
  // explicit /L
  ops = lex('BI /W 1 /H 1 /F /Fl /L 5 ID ', [9, 0x45, 0x49, 0x20, 9], ' EI n');
  assert.deepStrictEqual(Array.from(ops[0].data), [9, 0x45, 0x49, 0x20, 9]);
  assert.strictEqual(ops[1].op, 'n');
  // DCT: end at the JPEG EOI marker
  ops = lex('BI /W 1 /H 1 /CS /G /BPC 8 /F /DCT ID ', [0xFF, 0xD8, 0x45, 0x49, 0x20, 0x51, 0xFF, 0xD9], '\nEI Q');
  assert.deepStrictEqual(Array.from(ops[0].data), [0xFF, 0xD8, 0x45, 0x49, 0x20, 0x51, 0xFF, 0xD9]);
  // EI at end of stream
  ops = lex('BI /W 2 /H 1 /F /AHx ID 00ff> EI');
  assert.strictEqual(Buffer.from(ops[0].data).toString('latin1'), '00ff>');
  // missing EI: data runs to the end, no exception
  ops = lex('BI /W 2 /H 1 /F /Fl ID xx');
  assert.strictEqual(ops.length, 1);
});

test('lexContent: garbage and deep nesting do not throw or hang', () => {
  const junk = new Uint8Array(20000); for (let i = 0; i < junk.length; i++) junk[i] = (i * 7919 + 13) & 255;
  assert.ok(Array.isArray(BTRender.lexContent(junk)));
  assert.ok(Array.isArray(BTRender.lexContent('['.repeat(5000) + ' 1 ' + ']'.repeat(5000) + ' Tj')));
  assert.ok(Array.isArray(BTRender.lexContent('<<'.repeat(3000) + ' /A 1 ')));
  assert.deepStrictEqual(BTRender.lexContent(''), []);
});

// ---------- viewport ----------
test('viewport: CropBox intersection, /Rotate, extra rotation, scale, inverse', async () => {
  const doc = await BTPdf.load(onePage('', { mediaBox: '[0 0 300 200]', extra: '/CropBox [10 20 210 170] /Rotate 90' }));
  const v = BTRender.viewport(doc, 0, { scale: 2 });
  assert.deepStrictEqual([v.width, v.height, v.rotation, v.scale], [300, 400, 90, 2]);
  const chk = (p, q) => assert.ok(near(p[0], q[0]) && near(p[1], q[1]), `${p} vs ${q}`);
  chk(v.toDevice(10, 20), [0, 0]); // bottom-left of the crop box -> top-left (page turned clockwise)
  chk(v.toDevice(10, 170), [300, 0]);
  chk(v.toDevice(210, 170), [300, 400]);
  chk(v.toPdf(300, 400), [210, 170]);
  const v2 = BTRender.viewport(doc, 0, { rotation: 90 });
  assert.strictEqual(v2.rotation, 180);
  chk(v2.toDevice(210, 20), [0, 0]);
  const v3 = BTRender.viewport(doc, 0, { rotation: 180 });
  assert.strictEqual(v3.rotation, 270);
  chk(v3.toDevice(210, 170), [0, 0]);
  assert.deepStrictEqual([v3.width, v3.height], [150, 200]);
  const big = await BTPdf.load(onePage('', { mediaBox: '[0 0 300 200]', extra: '/CropBox [-50 -50 500 500]' }));
  assert.deepStrictEqual(BTRender.viewport(big, 0).box, [0, 0, 300, 200]);
  const v0 = BTRender.viewport(big, 0);
  chk(v0.toDevice(0, 200), [0, 0]);
});

// ---------- canvas rendering (recording mock context) ----------
test('renderPage: fills, even-odd, clip + restore, strokes, hairlines, dashes, alpha and blend', async () => {
  const content = 'q 1 0 0 rg 10 10 20 30 re f Q 0 0 1 rg 0 0 50 50 re 10 10 30 30 re f* ' +
    'q 0 0 100 50 re W n 2 w 1 J 2 j [4 2] 1 d 1 0 0 RG 0 0 m 100 0 l S Q ' +
    '0 w 0 0 0 RG 0 0 m 10 10 l S /GS1 gs 0 1 0 rg 0 0 10 10 re f';
  const { r, log } = await render(onePage(content, { res: '/ExtGState << /GS1 << /ca 0.5 /CA 0.25 /BM /Multiply >> >>' }), { scale: 2 });
  assert.deepStrictEqual([r.width, r.height, r.scale], [400, 200, 2]);
  assert.deepStrictEqual(log[0], { op: 'fillRect', box: [0, 0, 400, 200], style: '#ffffff', t: [1, 0, 0, 1, 0, 0] });
  const fills = ofOp(log, 'fill');
  assert.strictEqual(fills.length, 3);
  assertBox(fills[0].box, [20, 120, 60, 180], 1e-9, 'red rect');
  assert.deepStrictEqual([fills[0].style, fills[0].rule], ['#ff0000', 'nonzero']);
  assert.deepStrictEqual([fills[1].style, fills[1].rule], ['#0000ff', 'evenodd']);
  assert.deepStrictEqual([fills[2].style, fills[2].alpha, fills[2].blend], ['#00ff00', 0.5, 'multiply']);
  const clipAt = log.findIndex((e) => e.op === 'clip');
  assert.ok(clipAt > 0 && log[clipAt - 1][0] === 'save', 'save before clip');
  assertBox(log[clipAt].box, [0, 100, 200, 200], 1e-9, 'clip');
  const strokes = ofOp(log, 'stroke');
  assert.strictEqual(strokes.length, 2);
  assert.deepStrictEqual([strokes[0].lineWidth, strokes[0].dash, strokes[0].dashOffset, strokes[0].cap, strokes[0].join, strokes[0].style], [2, [4, 2], 1, 'round', 'bevel', '#ff0000']);
  assert.deepStrictEqual(strokes[0].t, [2, 0, 0, -2, 0, 200]);
  assert.ok(log.indexOf(strokes[0]) < log.findIndex((e) => e[0] === 'restore'), 'restore after the clipped stroke');
  // hairline: stroked in device space, 1 px
  assert.deepStrictEqual([strokes[1].lineWidth, strokes[1].t], [1, [1, 0, 0, 1, 0, 0]]);
  assertBox(strokes[1].box, [0, 180, 20, 200], 1e-9, 'hairline');
});

test('renderPage: text drawn with fillText at PDF positions; Tz, Tc, Tw, Ts, TL, render modes', async () => {
  const content = 'BT /F1 10 Tf 20 50 Td (AB) Tj 0 0 1 rg [(C) -1000 (D)] TJ ET ' +
    'BT /F1 10 Tf 50 Tz 2 Tc 20 30 Td (AB) Tj ET ' +
    'BT /F1 10 Tf 100 Tz 0 Tc 3 Tw 20 20 Td (A B) Tj ET ' +
    'BT /F1 10 Tf 5 Ts 12 TL 100 80 Td (A) Tj T* (B) Tj ET ' +
    'BT /F1 10 Tf 3 Tr 150 10 Td (I) Tj 1 Tr (S) Tj 7 Tr (X) Tj ET';
  const { log } = await render(onePage(content));
  const t = ofOp(log, 'fillText');
  const at = (s) => t.filter((e) => e.text === s).map((e) => e.at.map((v) => +v.toFixed(4)));
  assert.deepStrictEqual(at('A').slice(0, 1), [[20, 50]]);
  assert.deepStrictEqual(at('B')[0], [25, 50]);
  assert.deepStrictEqual(at('C'), [[30, 50]]);
  assert.deepStrictEqual(at('D'), [[45, 50]]); // C (5) + 1 em TJ adjustment (10)
  assert.strictEqual(t.find((e) => e.text === 'C').style, '#0000ff');
  // horizontal scaling 50% with 2pt char spacing: B at 20 + (5 + 2) * 0.5
  assert.deepStrictEqual(at('B')[1], [23.5, 70]);
  // the fallback text is stretched so the advance equals the PDF width (mock measures 0.55 em)
  const a0 = t.find((e) => e.text === 'A');
  assert.ok(near(a0.t[0] * 100 * 0.55, 5, 1e-9) && near(a0.t[3], 0.1, 1e-12));
  // word spacing applies to the space (code 32): B at 20 + 5 + 2.5 + 3
  assert.deepStrictEqual(at('B')[2], [30.5, 80]);
  // rise and T* leading
  assert.deepStrictEqual(at('A')[3], [100, 15]);
  assert.deepStrictEqual(at('B')[3], [100, 27]);
  // Tr 3 invisible, Tr 7 clip only: not drawn; Tr 1 uses strokeText
  assert.strictEqual(at('I').length, 0);
  assert.strictEqual(at('X').length, 0);
  assert.strictEqual(ofOp(log, 'strokeText').length, 1);
});

test('renderPage: Form XObject matrix + BBox clip; recursion and cross-references do not hang', async () => {
  const objs = {
    5: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 10 10] /Matrix [2 0 0 2 50 20] /Resources << >>', stream: '1 0 0 rg 0 0 20 20 re f' },
    6: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 100 100]', stream: '0 1 0 rg 1 1 2 2 re f /Fs Do /Fb Do' }, // self + B (shared page resources)
    7: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 100 100]', stream: '0 0 1 rg 3 3 2 2 re f /Fs Do' },
  };
  const { log, r } = await render(onePage('/Fm1 Do /Fs Do', { res: '/XObject << /Fm1 5 0 R /Fs 6 0 R /Fb 7 0 R >>', objs }));
  const fills = ofOp(log, 'fill');
  assertBox(fills[0].box, [50, 40, 90, 80], 1e-9, 'form fill');
  const clip = ofOp(log, 'clip')[0];
  assertBox(clip.box, [50, 60, 70, 80], 1e-9, 'form bbox clip');
  assert.ok(log.indexOf(clip) < log.indexOf(fills[0]));
  // Fs draws once, then Fb draws once (its nested Fs is stopped as recursion)
  assert.deepStrictEqual(fills.slice(1).map((f) => f.style), ['#00ff00', '#0000ff']);
  assert.ok(r.warnings.some((w) => /recursion/.test(w)));
  // balanced save/restore
  const saves = log.filter((e) => e[0] === 'save').length, restores = log.filter((e) => e[0] === 'restore').length;
  assert.strictEqual(saves, restores);
});

test('renderPage: transparency group with constant alpha is composited offscreen', async () => {
  const objs = { 5: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 50 50] /Group << /S /Transparency >>', stream: '1 0 0 rg 0 0 40 40 re f 0 0 1 rg 10 10 40 40 re f' } };
  const { log } = await render(onePage('/GS1 gs /Fm1 Do', { res: '/XObject << /Fm1 5 0 R >> /ExtGState << /GS1 << /ca 0.5 >> >>', objs }));
  const draws = ofOp(log, 'drawImage');
  assert.strictEqual(draws.length, 1);
  assert.strictEqual(draws[0].alpha, 0.5);
  const inner = draws[0].img.ctx.log.filter((e) => e.op === 'fill');
  assert.deepStrictEqual(inner.map((f) => f.alpha), [1, 1], 'group content is opaque inside the group');
  assertBox([draws[0].args[0], draws[0].args[1], draws[0].args[0] + draws[0].img.width, draws[0].args[1] + draws[0].img.height], [0, 50, 50, 100], 1e-9, 'group placement');
});

test('optional content: hidden OCG / OCMD content and XObjects are skipped in rendering and text', async () => {
  const objs = {
    6: '<< /Type /OCG /Name (On) >>', 7: '<< /Type /OCG /Name (Off) >>', 8: '<< /Type /OCMD /OCGs [6 0 R 7 0 R] /P /AllOn >>',
    10: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 50 50] /OC 7 0 R', stream: '1 1 0 rg 0 0 5 5 re f' },
    11: '<< /Type /OCMD /OCGs 7 0 R /P /AllOff >>',
  };
  const catalog = '<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [6 0 R 7 0 R] /D << /OFF [7 0 R] >> >> >>';
  const content = '/OC /oc1 BDC 1 0 0 rg 0 0 10 10 re f EMC /OC /oc2 BDC 0 1 0 rg 0 0 10 10 re f /OC /oc1 BDC 0 1 1 rg 1 1 1 1 re f EMC EMC ' +
    '/OC /md BDC 0 0 1 rg 0 0 10 10 re f EMC /OC /md2 BDC 1 0 1 rg 0 0 10 10 re f EMC /Fm Do ' +
    '/OC /oc2 BDC BT /F1 10 Tf 10 10 Td (hidden) Tj ET EMC /OC << /Type /OCMD /OCGs [6 0 R] >> BDC BT /F1 10 Tf 10 30 Td (shown) Tj ET EMC';
  const bytes = onePage(content, { catalog, res: '/Properties << /oc1 6 0 R /oc2 7 0 R /md 8 0 R /md2 11 0 R >> /XObject << /Fm 10 0 R >>', objs });
  const { log } = await render(bytes);
  assert.deepStrictEqual(ofOp(log, 'fill').map((f) => f.style), ['#ff0000', '#ff00ff']);
  const doc = await BTPdf.load(bytes);
  const tc = await BTRender.getTextContent(doc, 0);
  assert.deepStrictEqual(tc.items.map((i) => i.str), ['shown']);
});

test('Type3 fonts: glyph procedures run under FontMatrix x Trm with the current fill colour (d1)', async () => {
  const objs = {
    5: '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /A 6 0 R /B 7 0 R >> ' +
      '/Encoding << /Type /Encoding /Differences [65 /A /B] >> /FirstChar 65 /LastChar 66 /Widths [1000 500] /Resources << >> >>',
    6: { stream: '1000 0 0 0 1000 1000 d1 0 1 0 rg 0 0 1000 1000 re f' },
    7: { stream: '500 0 d0 0 0 1 rg 0 0 500 500 re f' },
  };
  const bytes = onePage('BT /T3 20 Tf 1 0 0 rg 10 10 Td (AAB) Tj ET', { res: '/Font << /T3 5 0 R >>', objs });
  const { log } = await render(bytes);
  const fills = ofOp(log, 'fill');
  assert.strictEqual(fills.length, 3);
  assertBox(fills[0].box, [10, 70, 30, 90], 1e-9, 'glyph 1');
  assertBox(fills[1].box, [30, 70, 50, 90], 1e-9, 'glyph 2');
  assertBox(fills[2].box, [50, 80, 60, 90], 1e-9, 'glyph 3');
  assert.deepStrictEqual(fills.map((f) => f.style), ['#ff0000', '#ff0000', '#0000ff'], 'd1 ignores colour operators, d0 keeps them');
  const tc = await BTRender.getTextContent(await BTPdf.load(bytes), 0);
  assert.deepStrictEqual(tc.items.map((i) => [i.str, i.x, i.y, i.width, i.fontSize]), [['AAB', 10, 90, 50, 20]]);
});

test('images: inline image and image XObject are mapped onto the unit square (or a grey box without BTPdfImage)', async () => {
  const objs = { 5: { dict: '/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8', stream: Buffer.from([0, 255, 128, 64]) } };
  const content = Buffer.concat([Buffer.from('q 20 0 0 10 30 40 cm BI /W 2 /H 1 /CS /RGB /BPC 8 ID ', 'latin1'), Buffer.from([255, 0, 0, 0, 0, 255]), Buffer.from(' EI Q q 50 0 0 40 100 10 cm /Im1 Do Q', 'latin1')]);
  const bytes = onePage(content, { res: '/XObject << /Im1 5 0 R >>', objs });
  const { log } = await render(bytes);
  const boxes = log.filter((e) => e.op === 'drawImage' || (e.op === 'fillRect' && e.style === '#e3e3e3')).map((e) => (e.op === 'drawImage' ? imageBox(e) : e.box));
  assert.strictEqual(boxes.length, 2);
  assertBox(boxes[0], [30, 50, 50, 60], 1e-9, 'inline image');
  assertBox(boxes[1], [100, 50, 150, 90], 1e-9, 'image XObject');
  const doc = await BTPdf.load(bytes);
  const imgs = await BTRender.getImages(doc, 0);
  assert.deepStrictEqual(imgs.map((i) => [i.x, i.y, i.width, i.height, i.image.width, i.image.height]), [[30, 50, 20, 10, 2, 1], [100, 50, 50, 40, 2, 2]]);
});

test('annotations: appearance streams mapped BBox x Matrix -> Rect; Hidden, NoView, Popup and /AS handled', async () => {
  const objs = {
    5: '<< /Type /Annot /Subtype /Square /Rect [100 50 140 70] /AP << /N 6 0 R >> >>',
    6: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 20 10]', stream: '0 0 1 rg 0 0 20 10 re f' },
    7: '<< /Type /Annot /Subtype /Square /F 2 /Rect [0 0 10 10] /AP << /N 6 0 R >> >>',
    8: '<< /Type /Annot /Subtype /Popup /Rect [0 0 10 10] /AP << /N 6 0 R >> >>',
    10: '<< /Type /Annot /Subtype /Widget /Rect [10 10 30 30] /AS /Off /AP << /N << /On 11 0 R /Off 12 0 R >> >> >>',
    11: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 1 1]', stream: '1 0 0 rg 0 0 1 1 re f' },
    12: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 1 1] /Matrix [0 1 -1 0 0 0]', stream: '0 1 0 rg 0 0 1 1 re f' },
    13: '<< /Type /Annot /Subtype /Square /F 32 /Rect [0 0 10 10] /AP << /N 6 0 R >> >>',
  };
  const bytes = onePage('', { extra: '/Annots [5 0 R 7 0 R 8 0 R 10 0 R 13 0 R]', objs });
  const { log } = await render(bytes);
  const fills = ofOp(log, 'fill');
  assert.deepStrictEqual(fills.map((f) => f.style), ['#0000ff', '#00ff00']);
  assertBox(fills[0].box, [100, 30, 140, 50], 1e-9, 'annotation');
  assertBox(fills[1].box, [10, 70, 30, 90], 1e-9, 'rotated appearance state');
  const off = await render(bytes, { annotations: false });
  assert.strictEqual(ofOp(off.log, 'fill').length, 0);
});

test('patterns and shadings: axial gradient under the pattern matrix, tiling pattern cell, sh operator', async () => {
  const objs = {
    5: '<< /PatternType 2 /Matrix [1 0 0 1 10 0] /Shading << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 100 0] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [0 0 1] /N 1 >> /Extend [true false] >> >>',
    6: { dict: '/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10 /Resources << >>', stream: '0 1 0 rg 0 0 5 5 re f' },
    7: { dict: '/PatternType 1 /PaintType 2 /TilingType 1 /BBox [0 0 4 4] /XStep 4 /YStep 4', stream: '0 0 2 2 re f' },
  };
  const content = '/Pattern cs /P1 scn 0 0 100 50 re f /P2 scn 0 50 100 50 re f /CSp cs 1 0 0 /P3 scn 100 0 50 50 re f /Sh1 sh';
  const res = '/Pattern << /P1 5 0 R /P2 6 0 R /P3 7 0 R >> /ColorSpace << /CSp [/Pattern /DeviceRGB] >> /Shading << /Sh1 << /ShadingType 3 /ColorSpace /DeviceGray /Coords [0 0 0 0 0 10] /Function << /FunctionType 2 /Domain [0 1] /C0 [0] /C1 [1] /N 1 >> >> >>';
  const { log } = await render(onePage(content, { res, objs }));
  const fills = ofOp(log, 'fill');
  assert.strictEqual(fills.length, 3);
  if (typeof fills[0].style === 'object') { // BTPdfImage present: a real gradient
    assert.strictEqual(fills[0].style.kind, 'linear');
    assert.deepStrictEqual(fills[0].style.args, [0, 0, 100, 0]);
    assert.deepStrictEqual(fills[0].t, [1, 0, 0, -1, 10, 100], 'gradient interpreted in pattern space');
    assert.strictEqual(fills[0].style.stops[fills[0].style.stops.length - 1][1], 'rgba(0,0,0,0)', 'no extension at the end');
  } else assert.match(fills[0].style, /^#/);
  const tile = fills[1].style;
  assert.strictEqual(tile.kind, 'pattern');
  assert.deepStrictEqual([tile.img.width, tile.img.height], [10, 10]);
  assert.deepStrictEqual([tile.m.a, tile.m.b, tile.m.c, tile.m.d, tile.m.e, tile.m.f], [1, 0, 0, -1, 0, 100]);
  const cell = tile.img.ctx.log.filter((e) => e.op === 'fill');
  assert.deepStrictEqual(cell.map((f) => f.style), ['#00ff00']);
  assertBox(cell[0].box, [0, 0, 5, 5], 1e-9, 'cell content');
  // uncoloured pattern painted with the colour given to scn
  assert.deepStrictEqual(fills[2].style.img.ctx.log.filter((e) => e.op === 'fill').map((f) => f.style), ['#ff0000']);
  // sh paints the visible area
  const sh = log.filter((e) => e.op === 'fillRect').slice(1);
  assert.strictEqual(sh.length, 1);
  assertBox(sh[0].box, [0, 0, 200, 100], 1e-6, 'sh covers the page');
});

// ---------- text extraction ----------
test('getTextContent: runs, spaces from TJ gaps, splits, top-left origin, effective font size', async () => {
  const content = 'BT /F1 10 Tf 20 80 Td (Hello) Tj ( ) Tj (World) Tj ET ' +
    'BT /F1 10 Tf 20 60 Td [(Kern) -100 (ing) -300 (gap) -2000 (far)] TJ ET ' +
    'BT /F1 1 Tf 12 0 0 12 20 40 Tm (Big) Tj ET ' +
    'BT /F1 10 Tf 3 Tr 20 20 Td (Invisible) Tj ET ' +
    'BT /F1 10 Tf 0 1 -1 0 150 20 Tm (Up) Tj ET';
  const doc = await BTPdf.load(onePage(content));
  const tc = await BTRender.getTextContent(doc, 0);
  assert.deepStrictEqual([tc.width, tc.height], [200, 100]);
  const rows = tc.items.map((i) => [i.str, i.x, i.y, i.width, i.fontSize, i.angle]);
  assert.deepStrictEqual(rows, [
    ['Hello World', 20, 20, 52.5, 10, 0],
    ['Kerning gap', 20, 40, 54, 10, 0],
    ['far', 94, 40, 15, 10, 0],
    ['Big', 20, 60, 18, 12, 0],
    ['Invisible', 20, 80, 45, 10, 0],
    ['Up', 150, 80, 10, 10, 90],
  ]);
  assert.strictEqual(tc.items[0].fontName, 'Helvetica');
  const lines = BTRender.groupLines(tc.items);
  assert.deepStrictEqual(lines.map((l) => l.text), ['Hello World', 'Kerning gap far', 'Big', 'Invisible', 'Up']);
});

test('getTextContent: space glyphs only break words where a gap is visible; widths end at the last glyph', async () => {
  const objs = { 5: '<< /Type /Font /Subtype /Type1 /BaseFont /Other /FirstChar 32 /LastChar 126 /Widths [' + Array.from({ length: 95 }, (_, i) => (i === 0 ? 250 : 500)).join(' ') + '] >>' };
  // "fi" kerned back over a space glyph (as InDesign writes ligatures), then a trailing space before a font change
  const content = 'BT /F1 10 Tf 20 80 Td [(the fi) 250 ( ) (fth)] TJ ET BT /F1 10 Tf 20 60 Td (macOS ) Tj /F2 10 Tf (next) Tj ET';
  const doc = await BTPdf.load(onePage(content, { fonts: '/F2 5 0 R', objs }));
  const tc = await BTRender.getTextContent(doc, 0);
  assert.deepStrictEqual(tc.warnings.filter((w) => !/BTFonts|BTFontProg|fallback font/.test(w)), []);
  assert.deepStrictEqual(tc.items.map((i) => [i.str, i.x, i.width]), [['the fifth', 20, 42.5], ['macOS', 20, 25], ['next', 47.5, 20]]);
  assert.deepStrictEqual(BTRender.groupLines(tc.items).map((l) => l.text), ['the fifth', 'macOS next']);
});

test('getTextContent: rotated page, ligatures, ToUnicode, Type0 2-byte codes', async () => {
  const cmap = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfchar <0001> <0048> <0002> <FB01> endbfchar 1 beginbfrange <0003> <0004> <0061> endbfrange endcmap end end';
  const objs = {
    5: '<< /Type /Font /Subtype /Type0 /BaseFont /ABCDEF+Demo-Bold /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>',
    6: '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /ABCDEF+Demo-Bold /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 500 /W [1 [600]] >>',
    7: { stream: cmap },
  };
  const bytes = onePage('BT /F2 10 Tf 20 50 Td <0001000200030004> Tj ET', { res: '/Font << /F2 5 0 R >>', objs, extra: '/Rotate 90' });
  const tc = await BTRender.getTextContent(await BTPdf.load(bytes), 0);
  assert.deepStrictEqual([tc.width, tc.height], [100, 200]);
  assert.strictEqual(tc.items.length, 1);
  const it = tc.items[0];
  assert.strictEqual(it.str, 'Hfiab');
  assert.deepStrictEqual([it.x, it.y, it.width, it.angle], [50, 20, 21, -90]);
  assert.strictEqual(it.bold, true);
  assert.strictEqual(it.fontName, 'Demo-Bold');
});

test('groupLines: baseline tolerance, gaps, columns, ordering', () => {
  const it = (str, x, y, width, h) => ({ str, x, y, width, height: h || 10, fontSize: h || 10, angle: 0 });
  const lines = BTRender.groupLines([it('World', 60, 10, 30), it('Hello', 10, 10.5, 40), it('2', 90.5, 7, 4, 6), it('Line2', 10, 30, 30), it('Column', 300, 29.8, 40), it('', 0, 0, 0)]);
  assert.deepStrictEqual(lines.map((l) => l.text), ['Hello World2', 'Line2', 'Column']);
  assert.deepStrictEqual([lines[0].x0, lines[0].x1, lines[0].height], [10, 94.5, 10]);
  assert.deepStrictEqual(BTRender.groupLines([]), []);
});

test('Separation /None paints nothing; vertical (Identity-V) text advances downwards', async () => {
  const res = '/ColorSpace << /CS0 [/Separation /None /DeviceGray << /FunctionType 2 /Domain [0 1] /C0 [1] /C1 [0] /N 1 >>] >>';
  const { log } = await render(onePage('/CS0 cs 1 sc 0 0 10 10 re f 0 g 5 5 5 5 re f', { res }));
  assert.deepStrictEqual(ofOp(log, 'fill').map((f) => f.style), ['#000000']);
  const cmap = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfchar <0001> <0041> <0002> <0042> endbfchar endcmap end end';
  const objs = {
    5: '<< /Type /Font /Subtype /Type0 /BaseFont /Demo /Encoding /Identity-V /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>',
    6: '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Demo /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 >>',
    7: { stream: cmap },
  };
  const doc = await BTPdf.load(onePage('BT /F3 10 Tf 100 80 Td <00010002> Tj ET', { res: '/Font << /F3 5 0 R >>', objs }));
  const tc = await BTRender.getTextContent(doc, 0);
  assert.deepStrictEqual(tc.items.map((i) => [i.str, i.x, i.y, i.width, i.fontSize, i.angle]), [['AB', 95, 28.8, 20, 10, -90]]);
});

test('embedded TrueType glyphs are filled as cached outlines, with optional small-text darkening (needs BTFonts + BTFontProg)', async (t) => {
  if (!globalThis.BTFonts && !fs.existsSync(path.join(__dirname, '../assets/js/pdf-fontprog.js'))) { t.skip('font modules not available'); return; }
  const txt = path.join(os.tmpdir(), 'bt-render-glyphs.txt');
  fs.writeFileSync(txt, 'Hello outline\n');
  let pdf;
  try { pdf = execFileSync('/usr/sbin/cupsfilter', ['-m', 'application/pdf', txt], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 }); } catch (e) { pdf = null; }
  if (!pdf || pdf.slice(0, 5).toString() !== '%PDF-') { t.skip('cupsfilter unavailable'); return; }
  const doc = await BTPdf.load(new Uint8Array(pdf));
  const tc = await BTRender.getTextContent(doc, 0);
  const item = tc.items.find((i) => i.str.startsWith('Hello'));
  assert.ok(item, 'text item found');
  const draw = async (opts) => {
    const cv = new MockCanvas();
    await BTRender.renderPage(doc, 0, cv, Object.assign({ scale: 1, canvasFactory: factory, Path2D: MockPath }, opts));
    return cv.ctx.log;
  };
  const log = await draw({});
  const glyphFills = log.filter((e) => e.op === 'fill' && e.path === null && e.box);
  if (!glyphFills.length) { t.skip('BTFonts did not provide outlines for this font'); return; }
  assert.strictEqual(ofOp(log, 'fillText').length, 0, 'no CSS fallback needed for embedded glyphs');
  const first = glyphFills[0].box;
  assert.ok(Math.abs(first[0] - item.x) < item.fontSize * 0.3, `first glyph starts near the text item: ${first} vs ${item.x}`);
  assert.ok(first[3] <= item.y + item.fontSize * 0.3 && first[1] >= item.y - item.fontSize * 1.2, 'glyph sits on the baseline');
  const darkened = log.filter((e) => e.op === 'stroke' && e.box);
  assert.ok(darkened.length >= glyphFills.length / 2, 'small glyphs are darkened by default');
  const plain = await draw({ textDarkening: false });
  assert.strictEqual(plain.filter((e) => e.op === 'stroke').length, 0);
  assert.strictEqual(plain.filter((e) => e.op === 'fill' && e.path === null).length, glyphFills.length);
});

// ---------- robustness ----------
test('robustness: broken operators, unbalanced q/Q, missing resources, operator budget', async () => {
  const content = 'Q Q q q 1 0 0 rg 0 0 5 5 re f Q (unterminated 1 2 xyz /NoFont 12 Tf (x) Tj /NoX Do /NoGS gs /NoCS cs 0.5 sc foo bar 1 2 3 cm 4 5 m';
  const { r, log } = await render(onePage(content + '\n' + 'q Q '.repeat(10)));
  assert.ok(Array.isArray(r.warnings));
  assert.strictEqual(log.filter((e) => e[0] === 'save').length, log.filter((e) => e[0] === 'restore').length);
  const many = await render(onePage('0 0 1 1 re f '.repeat(5000)), { maxOperators: 1000 });
  assert.ok(many.r.warnings.some((w) => /Operator limit/.test(w)));
  assert.ok(ofOp(many.log, 'fill').length < 600);
  // undecodable content stream
  const bad = makePdf({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 50 50] /Contents 4 0 R >>', 4: { dict: '/Filter /FlateDecode', stream: 'not deflate data' } });
  const b = await render(bad);
  assert.ok(b.r.warnings.length >= 1);
  const tc = await BTRender.getTextContent(await BTPdf.load(bad), 0);
  assert.deepStrictEqual(tc.items, []);
});

test('canvas size is clamped to 16384 px per side and ~16.7 megapixels', async () => {
  const doc = await BTPdf.load(onePage('', { mediaBox: '[0 0 2000 1000]' }));
  const cv = new MockCanvas();
  const r = await BTRender.renderPage(doc, 0, cv, { scale: 10, canvasFactory: factory, Path2D: MockPath });
  assert.ok(r.width <= 16384 && r.height <= 16384 && r.width * r.height <= 16777216);
  assert.ok(r.scale < 10 && r.scale > 2);
  assert.ok(r.warnings.some((w) => /Scale reduced/.test(w)));
  assert.deepStrictEqual([cv.width, cv.height], [r.width, r.height]);
});

test('fallback fonts work without BTFonts (Widths, Differences, ToUnicode)', async () => {
  BTRender._setModules({ fonts: null });
  try {
    const objs = { 5: '<< /Type /Font /Subtype /TrueType /BaseFont /Arial,Bold /FirstChar 65 /LastChar 66 /Widths [700 800] /Encoding << /Differences [65 /quoteright /B] >> >>' };
    const doc = await BTPdf.load(onePage('BT /F2 10 Tf 10 10 Td (AB) Tj ET', { res: '/Font << /F2 5 0 R >>', objs }));
    const tc = await BTRender.getTextContent(doc, 0);
    assert.deepStrictEqual(tc.items.map((i) => [i.str, i.width, i.bold]), [['\u2019B', 15, true]]);
  } finally { BTRender._setModules({}); }
  const map = BTRender._internal.parseToUnicode(Buffer.from('2 beginbfchar <20> <0020> <41> <00410042> endbfchar 1 beginbfrange <0100> <0102> [<0061> <0062> <D83DDE00>] endbfrange'));
  assert.deepStrictEqual([map.get(0x20), map.get(0x41), map.get(0x100), map.get(0x102)], [' ', 'AB', 'a', '\u{1F600}']);
});

// ---------- real PDFs from this Mac (skipped when absent) ----------
const REAL = [
  ['/Applications/Xcode.app/Contents/Resources/en.lproj/License.pdf', ['Xcode and Apple SDKs Agreement', 'PLEASE SCROLL DOWN AND READ ALL OF THE FOLLOWING TERMS']],
  ['/Applications/Camtasia.app/Contents/Resources/en.lproj/TechSmithEULA.pdf', ['SUBSCRIPTION END-USER LICENSE AGREEMENT', 'Effective Date']],
  ['/Applications/Camtasia.app/Contents/Resources/ja.lproj/TechSmithEULA.pdf', ['TechSmith', '使用許諾契']],
  ['/Applications/VirtualBox.app/Contents/MacOS/UserManual.pdf', ['User Guide']],
];
for (const [file, phrases] of REAL) {
  test('real PDF text: ' + path.basename(path.dirname(file)) + '/' + path.basename(file), async (t) => {
    const bytes = realPdf(file);
    if (!bytes) { t.skip('not installed'); return; }
    const doc = await BTPdf.load(bytes);
    const tc = await BTRender.getTextContent(doc, 0);
    const text = BTRender.groupLines(tc.items).map((l) => l.text).join('\n');
    for (const p of phrases) assert.ok(text.includes(p), `"${p}" not found in:\n${text.slice(0, 600)}`);
    // page renders on the mock canvas without throwing and draws something
    const cv = new MockCanvas();
    const r = await BTRender.renderPage(doc, 0, cv, { scale: 1, canvasFactory: factory, Path2D: MockPath });
    assert.ok(r.width > 100 && r.height > 100);
    assert.ok(cv.ctx.log.some((e) => e.op === 'fill' || e.op === 'fillText'));
  });
}

test('real PDF text: cupsfilter output (embedded TrueType) reads back in order', async (t) => {
  const words = ['Renderer', 'check:', 'quick', 'brown', 'fox', 'jumps', 'over', 'the', 'lazy', 'dog', '0123456789'];
  const txt = path.join(os.tmpdir(), 'bt-render-cups.txt');
  fs.writeFileSync(txt, words.slice(0, 2).join(' ') + '\n' + words.slice(2).join(' ') + '\n');
  let pdf;
  try { pdf = execFileSync('/usr/sbin/cupsfilter', ['-m', 'application/pdf', txt], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 }); } catch (e) { pdf = null; }
  if (!pdf || pdf.slice(0, 5).toString() !== '%PDF-') { t.skip('cupsfilter unavailable'); return; }
  const doc = await BTPdf.load(new Uint8Array(pdf));
  const tc = await BTRender.getTextContent(doc, 0);
  const text = BTRender.groupLines(tc.items).map((l) => l.text).join('\n');
  let at = -1;
  for (const w of words) { const i = text.indexOf(w, at + 1); assert.ok(i > at, `"${w}" missing or out of order in:\n${text}`); at = i; }
});

// ---------- integration: glyph placement, thin lines, soft masks, mesh shadings, pattern text, line grouping ----------
test('upright glyphs sit on whole device pixels vertically (snapText); rotated text and snapText:false keep exact positions', async () => {
  const content = 'BT /F1 10 Tf 20 50.3 Td (Ab) Tj ET BT /F1 10 Tf 0.7071 0.7071 -0.7071 0.7071 100 40.3 Tm (C) Tj ET';
  const pdf = onePage(content);
  const ys = (log) => ofOp(log, 'fillText').map((e) => e.t[5]);
  const snapped = await render(pdf), exact = await render(pdf, { snapText: false });
  const a = ys(snapped.log), b = ys(exact.log);
  assert.strictEqual(a.length, 3);
  assert.ok(Number.isInteger(a[0]) && Number.isInteger(a[1]), 'baseline on a whole pixel: ' + a);
  assert.ok(Math.abs(a[0] - b[0]) < 1 && a[0] >= b[0], 'snapped downwards by less than a pixel (CoreGraphics floors y-up)');
  assert.ok(!Number.isInteger(b[0]), 'exact position when disabled');
  assert.strictEqual(a[2], b[2], 'rotated glyphs are not snapped');
  assert.deepStrictEqual(ofOp(snapped.log, 'fillText').map((e) => e.t[4]), ofOp(exact.log, 'fillText').map((e) => e.t[4]), 'x keeps sub-pixel precision');
});

test('thin strokes keep their width (minLineWidth 0 by default; 1 = enhance thin lines); zero width is a hairline; glyph strokes are not widened', async () => {
  const content = '0.3 w 0 0 m 100 0 l S 0 w 0 10 m 100 10 l S BT /F1 20 Tf 2 Tr 0.4 w 10 50 Td (A) Tj ET';
  const def = await render(onePage(content), { scale: 1 });
  const st = ofOp(def.log, 'stroke'), txt = ofOp(def.log, 'strokeText');
  assert.ok(Math.abs(st[0].lineWidth - 0.3) < 1e-9, 'exact 0.3 pt at scale 1');
  assert.deepStrictEqual([st[1].lineWidth, st[1].t], [1, [1, 0, 0, 1, 0, 0]], 'zero width: one device pixel');
  assert.strictEqual(txt.length, 1);
  const enh = await render(onePage(content), { scale: 1, minLineWidth: 1 });
  assert.deepStrictEqual([ofOp(enh.log, 'stroke')[0].lineWidth, ofOp(enh.log, 'stroke')[0].t], [1, [1, 0, 0, 1, 0, 0]], 'enhanced thin line');
});

test('soft masks (ExtGState /SMask): drawing goes to a layer, the mask group is rendered and applied with destination-in, then composited', async () => {
  const objs = {
    5: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 100 50] /Group << /S /Transparency /CS /DeviceGray >>', stream: '1 g 0 0 50 50 re f' },
    6: { dict: '/Type /XObject /Subtype /Form /BBox [0 0 100 50] /Group << /S /Transparency >>', stream: '0 0 0 1 k 0 0 100 50 re f' },
  };
  const content = '0 0 1 rg 0 0 200 100 re f q /SM1 gs 1 0 0 rg 20 20 100 50 re f Q 0 1 0 rg 150 0 10 10 re f q /SM2 gs /SM0 gs 1 1 0 rg 0 0 10 10 re f Q';
  const res = '/ExtGState << /SM1 << /SMask << /Type /Mask /S /Luminosity /G 5 0 R /BC [0] >> >> /SM2 << /SMask << /S /Alpha /G 6 0 R >> >> /SM0 << /SMask /None >> >>';
  const canvases = [];
  const fac = (w, h) => { const c = new MockCanvas(w, h); canvases.push(c); return c; };
  const doc = await BTPdf.load(onePage(content, { res, objs }));
  const cv = new MockCanvas();
  const r = await BTRender.renderPage(doc, 0, cv, { canvasFactory: fac, Path2D: MockPath });
  assert.deepStrictEqual(r.warnings, []);
  const main = cv.ctx.log;
  // the red rectangle is not drawn on the page canvas but on a full-size layer, composited afterwards
  assert.ok(!ofOp(main, 'fill').some((f) => f.style === '#ff0000'), 'masked content is not painted directly');
  const layer = canvases.find((c) => c.ctx && c.ctx.log.some((e) => e.op === 'fill' && e.style === '#ff0000'));
  assert.ok(layer, 'masked content went to a layer canvas');
  assert.deepStrictEqual([layer.width, layer.height], [200, 100]);
  const maskCv = canvases.find((c) => c !== layer && c.ctx && c.ctx.log.some((e) => e.op === 'fill' && e.style === '#ffffff'));
  assert.ok(maskCv, 'the mask group was rendered');
  const ml = maskCv.ctx.log;
  assert.ok(ml.some((e) => e.op === 'fillRect' && e.style === '#000000'), 'luminosity backdrop /BC painted first');
  assert.ok(ml.some((e) => e.op === 'getImageData') && ml.some((e) => e.op === 'putImageData'), 'luminosity turned into alpha');
  const din = layer.ctx.log.find((e) => e.op === 'drawImage' && e.blend === 'destination-in');
  assert.ok(din && din.img === maskCv, 'mask applied to the layer with destination-in');
  assert.deepStrictEqual(din.args, [0, 50, 100, 50, 0, 50, 100, 50], 'only the mask group bounding box (device space) is processed');
  const comp = main.findIndex((e) => e.op === 'drawImage' && e.img === layer);
  assert.ok(comp > 0, 'layer composited onto the page');
  const greenAt = main.findIndex((e) => e.op === 'fill' && e.style === '#00ff00');
  assert.ok(greenAt > comp, 'the mask ended with Q: later content is painted directly');
  // /SMask /None at the same level ends the alpha mask before the yellow fill
  assert.ok(ofOp(main, 'fill').some((f) => f.style === '#ffff00'), 'unmasked after /SMask /None');
});

test('mesh shadings (types 4-7) and function-based shadings (type 1) are rasterised (needs BTPdfImage)', async () => {
  const be16 = (v) => [(v >> 8) & 255, v & 255];
  const tri = [];
  for (const [x, y, c] of [[0, 0, [255, 0, 0]], [65535, 0, [0, 255, 0]], [0, 65535, [0, 0, 255]]]) tri.push(0, ...be16(x), ...be16(y), ...c);
  const objs = {
    5: { dict: '/ShadingType 4 /ColorSpace /DeviceRGB /BitsPerCoordinate 16 /BitsPerComponent 8 /BitsPerFlag 8 /Decode [0 100 0 100 0 1 0 1 0 1]', stream: Buffer.from(tri) },
    6: '<< /ShadingType 1 /ColorSpace /DeviceGray /Domain [0 1 0 1] /Matrix [50 0 0 50 120 10] /Function << /FunctionType 2 /Domain [0 1] /C0 [0] /C1 [1] /N 1 >> >>',
  };
  const canvases = [];
  const fac = (w, h) => { const c = new MockCanvas(w, h); canvases.push(c); return c; };
  const doc = await BTPdf.load(onePage('q 0 0 200 100 re W n /S4 sh /S1 sh Q', { res: '/Shading << /S4 5 0 R /S1 6 0 R >>', objs }));
  const cv = new MockCanvas();
  await BTRender.renderPage(doc, 0, cv, { canvasFactory: fac, Path2D: MockPath });
  const draws = ofOp(cv.ctx.log, 'drawImage');
  if (!draws.length) { assert.ok(ofOp(cv.ctx.log, 'fillRect').length >= 2, 'approximate fill without BTPdfImage'); return; }
  assert.strictEqual(draws.length, 2, 'one raster per shading');
  const tri4 = draws[0].img, data = tri4.imageData && tri4.imageData.data;
  assert.deepStrictEqual([draws[0].args[0], draws[0].args[1]], [0, 0], 'raster placed at the mesh bounding box');
  assert.deepStrictEqual([tri4.width, tri4.height], [100, 100]);
  const px = (x, y) => Array.from(data.subarray((y * 100 + x) * 4, (y * 100 + x) * 4 + 4));
  const nearRed = px(1, 98), nearGreen = px(97, 98), nearBlue = px(1, 2), outside = px(90, 10);
  assert.ok(nearRed[0] > 230 && nearRed[3] === 255, 'red corner (device bottom-left) ' + nearRed);
  assert.ok(nearGreen[1] > 200, 'green corner ' + nearGreen);
  assert.ok(nearBlue[2] > 200, 'blue corner (device top-left) ' + nearBlue);
  assert.strictEqual(outside[3], 0, 'outside the triangle stays transparent');
  const fn = draws[1].img.imageData.data;
  assert.ok(fn.length > 0 && fn[3] === 255, 'function shading samples painted');
});

test('non-embedded text filled with a shading pattern uses the gradient, not a flat colour', async () => {
  const objs = { 5: '<< /PatternType 2 /Shading << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 200 0] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [0 0 1] /N 1 >> /Extend [true true] >> >>' };
  const { log } = await render(onePage('/Pattern cs /P1 scn BT /F1 40 Tf 10 30 Td (Grad) Tj ET', { res: '/Pattern << /P1 5 0 R >>', objs }));
  const ft = ofOp(log, 'fillText');
  assert.strictEqual(ft.length, 4);
  if (typeof ft[0].style === 'object') assert.strictEqual(ft[0].style.kind, 'linear'); else assert.match(ft[0].style, /^#/);
});

test('groupLines: superscripts and subscripts join their line; small text next to a large heading does not swallow the next lines', () => {
  const it = (str, x, y, h) => ({ str, x, y, width: str.length * h * 0.5, height: h, fontSize: h, angle: 0 });
  const lines = BTRender.groupLines([it('Rise: base', 20, 100, 12), it('up', 85, 94, 12), it('down', 100, 104, 12), it('end', 130, 100, 12),
    it('Heading', 20, 200, 40), it('small one', 170, 200, 10), it('small two', 170, 212, 10)]);
  assert.deepStrictEqual(lines.map((l) => l.text), ['Rise: base up down end', 'Heading small one', 'small two']);
});

test('text clip modes with glyphs that have no outline (non-embedded fonts) clip to the glyph shapes through a text mask layer', async () => {
  const canvases = [];
  const fac = (w, h) => { const c = new MockCanvas(w, h); canvases.push(c); return c; };
  const doc = await BTPdf.load(onePage('q BT /F1 40 Tf 7 Tr 10 20 Td (CL) Tj ET 1 0 0 rg 0 0 200 100 re f Q 0 0 1 rg 0 0 5 5 re f'));
  const cv = new MockCanvas();
  const r = await BTRender.renderPage(doc, 0, cv, { canvasFactory: fac, Path2D: MockPath });
  assert.deepStrictEqual(r.warnings, []);
  const main = cv.ctx.log;
  assert.ok(!ofOp(main, 'fill').some((f) => f.style === '#ff0000'), 'clipped content is not painted directly');
  const layer = canvases.find((c) => c.ctx && c.ctx.log.some((e) => e.op === 'fill' && e.style === '#ff0000'));
  assert.ok(layer, 'clipped content drawn on a layer');
  const mask = canvases.find((c) => c.ctx && ofOp(c.ctx.log, 'fillText').length);
  assert.deepStrictEqual(ofOp(mask.ctx.log, 'fillText').map((e) => e.text), ['C', 'L'], 'the text itself is the mask');
  assert.ok(layer.ctx.log.some((e) => e.op === 'drawImage' && e.img === mask && e.blend === 'destination-in'));
  const comp = main.findIndex((e) => e.op === 'drawImage' && e.img === layer), blue = main.findIndex((e) => e.op === 'fill' && e.style === '#0000ff');
  assert.ok(comp > 0 && blue > comp, 'composited at Q; later content is not clipped');
});
