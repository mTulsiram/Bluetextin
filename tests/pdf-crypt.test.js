'use strict';
// BTPdf passwords/encryption, crypto primitives, resizePages, drawPath/drawEllipse, LZW/RunLength.
// Everything is checked against independent references: Node's crypto module, a textbook RC4, a
// reference implementation of the PDF key algorithms written below, and macOS CoreGraphics
// (sips, or the cgpdftoraster CUPS filter) as an outside renderer. macOS-only checks skip elsewhere.
const test = require('node:test');
const assert = require('node:assert');
const nodeCrypto = require('crypto');
const zlib = require('zlib');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const BTPdf = require('../assets/js/pdf-core.js');

const C = BTPdf.crypto;
const latin = (u) => Buffer.from(u).toString('latin1');
const hex = (u) => Buffer.from(u).toString('hex');
const bin = (s) => Buffer.from(s, 'latin1');

// ---------- independent reference implementations ----------
function refRc4(key, data) { // textbook RC4
  const s = Array.from({ length: 256 }, (_, i) => i); let j = 0;
  for (let i = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) % 256; [s[i], s[j]] = [s[j], s[i]]; }
  const out = Buffer.alloc(data.length); let i = 0; j = 0;
  for (let k = 0; k < data.length; k++) { i = (i + 1) % 256; j = (j + s[i]) % 256; [s[i], s[j]] = [s[j], s[i]]; out[k] = data[k] ^ s[(s[i] + s[j]) % 256]; }
  return out;
}
const md5 = (b) => nodeCrypto.createHash('md5').update(b).digest();
const sha = (alg, b) => nodeCrypto.createHash(alg).update(b).digest();
function aes(encrypt, key, iv, data, pad) {
  const name = 'aes-' + key.length * 8 + '-cbc';
  const c = encrypt ? nodeCrypto.createCipheriv(name, key, iv) : nodeCrypto.createDecipheriv(name, key, iv);
  c.setAutoPadding(pad);
  return Buffer.concat([c.update(data), c.final()]);
}
const PAD = Buffer.from('28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A', 'hex');
const padPw = (pw) => Buffer.concat([pw.subarray(0, 32), PAD]).subarray(0, 32);
const xorAll = (key, i) => Buffer.from(key.map((b) => b ^ i));
function refFileKey(pw, O, P, id0, R, n, encMeta) { // Algorithm 2
  const p = Buffer.alloc(4); p.writeInt32LE(P);
  let h = md5(Buffer.concat([padPw(pw), O.subarray(0, 32), p, id0, R >= 4 && !encMeta ? Buffer.from([255, 255, 255, 255]) : Buffer.alloc(0)]));
  if (R >= 3) for (let i = 0; i < 50; i++) h = md5(h.subarray(0, n));
  return h.subarray(0, n);
}
function refO(ownerPw, userPw, R, n) { // Algorithm 3
  let h = md5(padPw(ownerPw.length ? ownerPw : userPw));
  if (R >= 3) for (let i = 0; i < 50; i++) h = md5(h);
  const key = h.subarray(0, n);
  let x = refRc4(key, padPw(userPw));
  if (R >= 3) for (let i = 1; i <= 19; i++) x = refRc4(xorAll(key, i), x);
  return x;
}
function refU(key, id0, R) { // Algorithms 4 and 5
  if (R === 2) return refRc4(key, PAD);
  let x = refRc4(key, md5(Buffer.concat([PAD, id0])));
  for (let i = 1; i <= 19; i++) x = refRc4(xorAll(key, i), x);
  return Buffer.concat([x, Buffer.alloc(16, 0xAB)]);
}
function refObjKey(key, num, gen, isAes) { // Algorithm 1
  const b = Buffer.concat([key, Buffer.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, gen & 255, (gen >> 8) & 255]), isAes ? Buffer.from('sAlT') : Buffer.alloc(0)]);
  return md5(b).subarray(0, Math.min(key.length + 5, 16));
}
function refHash(pw, salt, udata, R) { // Algorithm 2.A (R5) / 2.B (R6), written differently from pdf-core
  let k = sha('sha256', Buffer.concat([pw, salt, udata]));
  if (R === 5) return k;
  let round = 0, e;
  do {
    const k1 = Buffer.concat(new Array(64).fill(Buffer.concat([pw, k, udata])));
    e = aes(true, k.subarray(0, 16), k.subarray(16, 32), k1, false);
    const mod = BigInt('0x' + e.subarray(0, 16).toString('hex')) % BigInt(3);
    k = sha(mod === BigInt(0) ? 'sha256' : mod === BigInt(1) ? 'sha384' : 'sha512', e);
    round++;
  } while (round < 64 || e[e.length - 1] > round - 32);
  return k.subarray(0, 32);
}
function refEncrypt(kind, fileKey, num, gen, data) {
  if (kind === 'Identity') return data;
  if (kind === 'RC4') return refRc4(refObjKey(fileKey, num, gen, false), data);
  const iv = nodeCrypto.randomBytes(16);
  const key = kind === 'AESV3' ? fileKey : refObjKey(fileKey, num, gen, true);
  return Buffer.concat([iv, aes(true, key, iv, data, true)]);
}

// ---------- a reference writer for encrypted PDFs ----------
// o: {R, V, kind: 'RC4'|'AESV2'|'AESV3', bits, userPw, ownerPw, P, encMeta, objStm}
const PAGE_TEXT = 'BT /F1 24 Tf 72 700 Td (Hello encrypted world) Tj ET 1 0 0 rg 100 400 200 200 re f';
const XMP = '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"/><?xpacket end="w"?>';
function buildEncrypted(o) {
  const id0 = nodeCrypto.randomBytes(16), encMeta = o.encMeta !== false;
  let fileKey, encDict;
  if (o.R <= 4) {
    const n = o.R === 2 ? 5 : o.bits / 8, up = Buffer.from(o.userPw, 'latin1'), op = Buffer.from(o.ownerPw, 'latin1');
    const O = refO(op, up, o.R, n);
    fileKey = refFileKey(up, O, o.P, id0, o.R, n, encMeta);
    const U = refU(fileKey, id0, o.R);
    encDict = `<< /Filter /Standard /V ${o.V} /R ${o.R} /Length ${o.bits} /O <${hex(O)}> /U <${hex(U)}> /P ${o.P}` +
      (o.V === 4 ? ` /CF << /StdCF << /CFM /${o.kind === 'RC4' ? 'V2' : 'AESV2'} /AuthEvent /DocOpen /Length 16 >> >> /StmF /StdCF /StrF /StdCF` : '') +
      (encMeta ? '' : ' /EncryptMetadata false') + ' >>';
  } else {
    fileKey = nodeCrypto.randomBytes(32);
    const up = Buffer.from(o.userPw, 'utf8'), op = Buffer.from(o.ownerPw, 'utf8'), z = Buffer.alloc(0), iv0 = Buffer.alloc(16);
    const [uv, uk, ov, ok] = [0, 1, 2, 3].map(() => nodeCrypto.randomBytes(8));
    const U = Buffer.concat([refHash(up, uv, z, o.R), uv, uk]);
    const UE = aes(true, refHash(up, uk, z, o.R), iv0, fileKey, false);
    const O = Buffer.concat([refHash(op, ov, U, o.R), ov, ok]);
    const OE = aes(true, refHash(op, ok, U, o.R), iv0, fileKey, false);
    const perms = Buffer.alloc(16); perms.writeInt32LE(o.P, 0); perms.fill(0xFF, 4, 8); perms.write((encMeta ? 'T' : 'F') + 'adb', 8, 'latin1');
    const Perms = aes(true, fileKey, iv0, perms, false);
    // like real Acrobat files, O and U are padded to 127 bytes
    encDict = `<< /Filter /Standard /V 5 /R ${o.R} /Length 256 /CF << /StdCF << /CFM /AESV3 /AuthEvent /DocOpen /Length 32 >> >> /StmF /StdCF /StrF /StdCF` +
      ` /O <${hex(Buffer.concat([O, Buffer.alloc(79)]))}> /U <${hex(Buffer.concat([U, Buffer.alloc(79)]))}> /OE <${hex(OE)}> /UE <${hex(UE)}> /P ${o.P} /Perms <${hex(Perms)}>` +
      (encMeta ? '' : ' /EncryptMetadata false') + ' >>';
  }
  const strKind = o.kind, S = (num, s) => '<' + hex(refEncrypt(strKind, fileKey, num, 0, Buffer.from(s, 'latin1'))) + '>';
  const flate = zlib.deflateSync(Buffer.from('FLATE STREAM CONTENT '.repeat(20)));
  const objs = new Map([
    [1, `<< /Type /Catalog /Pages 2 0 R /Metadata 8 0 R >>`],
    [2, `<< /Type /Pages /Kids [3 0 R] /Count 1 >>`],
    [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> /Annots [<< /Type /Annot /Subtype /Text /Rect [10 10 30 30] /Contents ${S(3, 'Note (with parens)')} >>] >>`],
    [4, { dict: '<< >>', data: Buffer.from(PAGE_TEXT, 'latin1') }],
    [5, `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`],
    [7, encDict],
    [8, { dict: '<< /Type /Metadata /Subtype /XML >>', data: Buffer.from(XMP, 'latin1'), kind: encMeta ? strKind : 'Identity' }],
    [10, { dict: '<< /Filter /FlateDecode >>', data: flate }],
  ]);
  if (o.V >= 4) objs.set(9, { dict: '<< /Filter [/Crypt] /DecodeParms [<< /Name /Identity >>] >>', data: Buffer.from('IDENTITY DATA'), kind: 'Identity' });
  const info = `<< /Title ${o.objStm ? '(Secret Title)' : S(6, 'Secret Title')} /Author ${o.objStm ? '(Ref Writer \\(R' + o.R + '\\))' : S(6, 'Ref Writer (R' + o.R + ')')} >>`;
  if (!o.objStm) objs.set(6, info);
  else { // the Info dictionary sits inside an object stream that is encrypted as a whole
    const body = '6 0 ' + info;
    objs.set(11, { dict: `<< /Type /ObjStm /N 1 /First 4 >>`, data: Buffer.from(body, 'latin1') });
  }
  const parts = [bin('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n')]; let off = parts[0].length; const offs = new Map();
  for (const [num, v] of [...objs].sort((a, b) => a[0] - b[0])) {
    offs.set(num, off);
    let chunk;
    if (typeof v === 'string') chunk = bin(`${num} 0 obj\n${v}\nendobj\n`);
    else {
      const data = num === 7 ? v.data : refEncrypt(v.kind || strKind, fileKey, num, 0, v.data);
      chunk = Buffer.concat([bin(`${num} 0 obj\n${v.dict.replace(/>>$/, '')} /Length ${data.length} >>\nstream\n`), data, bin('\nendstream\nendobj\n')]);
    }
    parts.push(chunk); off += chunk.length;
  }
  const ids = `[<${hex(id0)}> <${hex(id0)}>]`;
  if (!o.objStm) {
    const size = Math.max(...objs.keys()) + 1;
    let x = `xref\n0 ${size}\n0000000000 65535 f \n`;
    for (let n = 1; n < size; n++) x += offs.has(n) ? String(offs.get(n)).padStart(10, '0') + ' 00000 n \n' : '0000000000 00001 f \n';
    parts.push(bin(x + `trailer\n<< /Size ${size} /Root 1 0 R /Info 6 0 R /Encrypt 7 0 R /ID ${ids} >>\nstartxref\n${off}\n%%EOF\n`));
  } else { // cross-reference stream (never encrypted), W [1 4 2]
    const xnum = 12, size = 13, rows = [];
    for (let n = 0; n < size; n++) {
      if (n === 6) rows.push([2, 11, 0]); else if (offs.has(n)) rows.push([1, offs.get(n), 0]); else if (n === xnum) rows.push([1, off, 0]); else rows.push([0, 0, 0]);
    }
    const raw = Buffer.alloc(rows.length * 7);
    rows.forEach(([t, f2, f3], i) => { raw[i * 7] = t; raw.writeUInt32BE(f2, i * 7 + 1); raw.writeUInt16BE(f3, i * 7 + 5); });
    parts.push(bin(`${xnum} 0 obj\n<< /Type /XRef /Size ${size} /W [1 4 2] /Root 1 0 R /Info 6 0 R /Encrypt 7 0 R /ID ${ids} /Length ${raw.length} >>\nstream\n`), raw, bin(`\nendstream\nendobj\nstartxref\n${off}\n%%EOF\n`));
  }
  return new Uint8Array(Buffer.concat(parts));
}

async function expectOpens(bytes, password, openedWith, R) {
  const doc = await BTPdf.load(bytes, password === undefined ? undefined : { password });
  assert.strictEqual(doc.encryption.openedWith, openedWith);
  assert.strictEqual(doc.encryption.r, R);
  assert.strictEqual(doc.getInfo().Title, 'Secret Title');
  assert.strictEqual(doc.getInfo().Author, 'Ref Writer (R' + R + ')');
  const page = doc.getPageDict(0);
  assert.strictEqual(latin(await doc.decodeStreamById(page.get('Contents').num)), PAGE_TEXT);
  const annot = doc.resolve(page.get('Annots'))[0];
  assert.strictEqual(BTPdf.pdfStringToText(annot.get('Contents')), 'Note (with parens)');
  assert.strictEqual(latin(await doc.decodeStreamById(8)), XMP);
  assert.strictEqual(latin(await doc.decodeStreamById(10)), 'FLATE STREAM CONTENT '.repeat(20));
  if (doc.getObject(9)) assert.strictEqual(latin(await doc.decodeStreamById(9)), 'IDENTITY DATA');
  assert.deepStrictEqual(doc.warnings, []);
  return doc;
}
async function expectError(promise, code, extra) {
  await assert.rejects(promise, (e) => {
    assert.strictEqual(e.code, code);
    for (const k of Object.keys(extra || {})) assert.strictEqual(e[k], extra[k], k);
    return true;
  });
}

// ---------- CoreGraphics (macOS) as an outside renderer ----------
const RASTER_PPD = ['*PPD-Adobe: "4.3"', '*FormatVersion: "4.3"', '*FileVersion: "1.0"', '*LanguageVersion: English', '*LanguageEncoding: ISOLatin1',
  '*PCFileName: "BTRAST.PPD"', '*Manufacturer: "BT"', '*Product: "(BT Raster)"', '*ModelName: "BT Raster"', '*ShortNickName: "BT Raster"', '*NickName: "BT Raster"',
  '*PSVersion: "(3010.000) 0"', '*LanguageLevel: "3"', '*ColorDevice: True', '*DefaultColorSpace: RGB', '*FileSystem: False', '*Throughput: "1"',
  '*LandscapeOrientation: Plus90', '*TTRasterizer: Type42', '*cupsVersion: 1.4', '*cupsFilter: "application/vnd.cups-raster 0 -"',
  '*OpenUI *PageSize/Media Size: PickOne', '*OrderDependency: 10 AnySetup *PageSize', '*DefaultPageSize: Letter',
  '*PageSize Letter/US Letter: "<</PageSize[612 792]/ImagingBBox null>>setpagedevice"', '*CloseUI: *PageSize',
  '*OpenUI *PageRegion: PickOne', '*OrderDependency: 10 AnySetup *PageRegion', '*DefaultPageRegion: Letter',
  '*PageRegion Letter/US Letter: "<</PageSize[612 792]/ImagingBBox null>>setpagedevice"', '*CloseUI: *PageRegion',
  '*DefaultImageableArea: Letter', '*ImageableArea Letter/US Letter: "0 0 612 792"', '*DefaultPaperDimension: Letter', '*PaperDimension Letter/US Letter: "612 792"',
  '*OpenUI *ColorModel/Color Mode: PickOne', '*OrderDependency: 10 AnySetup *ColorModel', '*DefaultColorModel: RGB',
  '*ColorModel RGB/Color: "<</cupsColorOrder 0/cupsColorSpace 1/cupsBitsPerColor 8>>setpagedevice"', '*CloseUI: *ColorModel',
  '*OpenUI *Resolution/Resolution: PickOne', '*OrderDependency: 10 AnySetup *Resolution', '*DefaultResolution: 72dpi',
  '*Resolution 72dpi/72 DPI: "<</HWResolution[72 72]>>setpagedevice"', '*CloseUI: *Resolution', ''].join('\n');
const HAS_CG = process.platform === 'darwin' && (fs.existsSync('/usr/bin/sips') || fs.existsSync('/usr/sbin/cupsfilter'));
// Renders page 1 of a Letter-size PDF with CoreGraphics: sips first (as documented), else the cgpdftoraster
// CUPS filter (sips cannot write its temporary file inside some sandboxes). Returns
// {via, width, height, px(x, y) -> [r, g, b]} with x, y in points from the top-left, or null when it fails.
async function coreGraphicsRender(pdfBytes, name) {
  if (!HAS_CG) return null;
  const pdf = path.join(os.tmpdir(), 'bt-pdfcrypt-' + name + '.pdf');
  fs.writeFileSync(pdf, pdfBytes);
  try {
    const png = path.join(os.tmpdir(), 'bt-pdfcrypt-' + name + '.png');
    fs.writeFileSync(png, '');
    execFileSync('/usr/bin/sips', ['-s', 'format', 'png', pdf, '--out', png], { stdio: 'ignore', timeout: 60000 });
    const img = await BTPdf.decodePng(new Uint8Array(fs.readFileSync(png)));
    const s = img.width / 612;
    return { via: 'sips', width: img.width, height: img.height, px: (x, y) => { const o = (Math.floor(y * s) * img.width + Math.floor(x * s)) * 4; return [img.rgba[o], img.rgba[o + 1], img.rgba[o + 2]]; } };
  } catch (e) { /* fall through to cgpdftoraster */ }
  try {
    const ppd = path.join(os.tmpdir(), 'bt-pdfcrypt-raster.ppd');
    fs.writeFileSync(ppd, RASTER_PPD);
    const r = execFileSync('/usr/sbin/cupsfilter', ['-p', ppd, '-m', 'application/vnd.cups-raster', pdf], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000, maxBuffer: 1 << 28 });
    if (r.length < 1800 || r.toString('latin1', 0, 4) !== '3SaR') return null;
    const u32 = (off) => r.readUInt32LE(4 + off), W = u32(372), H = u32(376), bpl = u32(392);
    if (u32(388) !== 24 || r.length < 1800 + bpl * H) return null;
    const data = r.subarray(1800, 1800 + bpl * H);
    return { via: 'cgpdftoraster', width: W, height: H, px: (x, y) => { const o = Math.floor(y * H / 792) * bpl + Math.floor(x * W / 612) * 3; return [data[o], data[o + 1], data[o + 2]]; } };
  } catch (e) { return null; }
}
const isRed = (p) => p[0] > 200 && p[1] < 90 && p[2] < 90;
const isBlue = (p) => p[2] > 200 && p[0] < 90 && p[1] < 120;
const isWhite = (p) => p[0] > 235 && p[1] > 235 && p[2] > 235;

function testDoc() {
  const doc = BTPdf.createDocument();
  doc.addPage(612, 792);
  doc.drawRect(0, { x: 100, y: 400, w: 200, h: 200, color: [1, 0, 0] });
  doc.drawText(0, { text: 'Top secret text', x: 72, y: 700, size: 24 });
  doc.drawEllipse(0, { cx: 450, cy: 200, rx: 100, ry: 60, fill: [0, 0, 1], stroke: [0, 0.5, 0], width: 4 });
  doc.setInfo({ Title: 'Secret ✓ title', Author: 'Tester' });
  return doc;
}
// minimal parser for BTPdf's own output: objects, stream data, trailer
function parseOwn(bytes) {
  const s = latin(bytes), objs = new Map(), re = /(\d+) 0 obj\n/g; let m;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length, end = s.indexOf('\nendobj', start), body = s.slice(start, end);
    const si = body.indexOf('\nstream\n');
    if (si < 0) objs.set(+m[1], { dict: body });
    else { const len = +body.match(/\/Length (\d+)/)[1]; objs.set(+m[1], { dict: body.slice(0, si), data: Buffer.from(bytes).subarray(start + si + 8, start + si + 8 + len) }); }
  }
  const tr = s.slice(s.lastIndexOf('trailer'));
  return { objs, trailer: tr, hexOf: (dict, key) => Buffer.from(dict.match(new RegExp('/' + key + ' <([0-9a-f]*)>'))[1], 'hex') };
}

// ======================================================================
test('MD5, SHA-256, SHA-384, SHA-512 match Node crypto', () => {
  for (const n of [0, 1, 3, 55, 56, 57, 63, 64, 65, 111, 112, 113, 127, 128, 129, 1000, 70000]) {
    const d = nodeCrypto.randomBytes(n);
    assert.strictEqual(hex(C.md5(d)), sha('md5', d).toString('hex'), 'md5 ' + n);
    assert.strictEqual(hex(C.sha256(d)), sha('sha256', d).toString('hex'), 'sha256 ' + n);
    assert.strictEqual(hex(C.sha384(d)), sha('sha384', d).toString('hex'), 'sha384 ' + n);
    assert.strictEqual(hex(C.sha512(d)), sha('sha512', d).toString('hex'), 'sha512 ' + n);
  }
  assert.strictEqual(hex(C.md5('abc')), '900150983cd24fb0d6963f7d28e17f72'); // strings are UTF-8
  assert.strictEqual(hex(C.sha256('')), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('AES-128/192/256-CBC match Node crypto (padding, no padding, bad padding, partial blocks)', () => {
  for (const kl of [16, 24, 32]) {
    for (const n of [0, 1, 15, 16, 17, 31, 32, 33, 100, 4096 + 7]) {
      const key = nodeCrypto.randomBytes(kl), iv = nodeCrypto.randomBytes(16), d = nodeCrypto.randomBytes(n);
      const ref = aes(true, key, iv, d, true);
      assert.strictEqual(hex(C.aesCbcEncrypt(key, iv, d)), ref.toString('hex'), `enc ${kl} ${n}`);
      assert.strictEqual(hex(C.aesCbcDecrypt(key, iv, ref)), d.toString('hex'), `dec ${kl} ${n}`);
      if (n % 16 === 0) {
        assert.strictEqual(hex(C.aesCbcEncrypt(key, iv, d, false)), aes(true, key, iv, d, false).toString('hex'));
        assert.strictEqual(hex(C.aesCbcDecrypt(key, null, aes(true, key, Buffer.alloc(16), d, false), false)), d.toString('hex'), 'null iv = zero iv');
      }
    }
  }
  const key = nodeCrypto.randomBytes(16), iv = nodeCrypto.randomBytes(16);
  const block = Buffer.from('0123456789abcdef0123456789abcd\x02\x05', 'latin1'); // invalid PKCS#7 padding
  const ct = aes(true, key, iv, block, false);
  assert.strictEqual(latin(C.aesCbcDecrypt(key, iv, ct)), latin(block), 'bad padding is kept');
  assert.strictEqual(C.aesCbcDecrypt(key, iv, Buffer.concat([ct, Buffer.from([1, 2, 3])]), false).length, 32, 'partial block ignored');
  assert.throws(() => C.aesCbcEncrypt(key, iv, Buffer.alloc(5), false), /multiple of 16/);
  assert.throws(() => C.aesCbcEncrypt(Buffer.alloc(10), iv, Buffer.alloc(16)), /16, 24 or 32/);
});

test('RC4 matches the textbook algorithm and published vectors; randomBytes', () => {
  assert.strictEqual(hex(C.rc4(Buffer.from('Key'), Buffer.from('Plaintext'))), 'bbf316e8d940af0ad3');
  assert.strictEqual(hex(C.rc4(Buffer.from('Secret'), Buffer.from('Attack at dawn'))), '45a01f645fc35b383552544b9bf5');
  for (const kl of [1, 5, 16, 32]) for (const n of [0, 1, 1000]) {
    const k = nodeCrypto.randomBytes(kl), d = nodeCrypto.randomBytes(n);
    assert.strictEqual(hex(C.rc4(k, d)), refRc4(k, d).toString('hex'));
  }
  const a = C.randomBytes(100000), b = C.randomBytes(32);
  assert.strictEqual(a.length, 100000);
  assert.ok(a.some((x) => x !== 0) && hex(a.subarray(0, 32)) !== hex(b));
});

test('crypto stays fast on large inputs', () => {
  const d = nodeCrypto.randomBytes(8 << 20), key = nodeCrypto.randomBytes(32), iv = nodeCrypto.randomBytes(16);
  const t = Date.now();
  const back = C.aesCbcDecrypt(key, iv, C.aesCbcEncrypt(key, iv, d));
  C.rc4(key, d); C.sha256(d); C.md5(d);
  assert.ok(Buffer.compare(Buffer.from(back), d) === 0);
  assert.ok(Date.now() - t < 5000, 'took ' + (Date.now() - t) + ' ms');
});

// ---------- files written by the reference implementation ----------
const CASES = [
  { name: 'R2 RC4 40-bit', R: 2, V: 1, kind: 'RC4', bits: 40 },
  { name: 'R3 RC4 128-bit', R: 3, V: 2, kind: 'RC4', bits: 128 },
  { name: 'R3 RC4 40-bit', R: 3, V: 1, kind: 'RC4', bits: 40 },
  { name: 'R4 RC4 crypt filter', R: 4, V: 4, kind: 'RC4', bits: 128 },
  { name: 'R4 AESV2', R: 4, V: 4, kind: 'AESV2', bits: 128, objStm: true },
  { name: 'R4 AESV2 EncryptMetadata false', R: 4, V: 4, kind: 'AESV2', bits: 128, encMeta: false },
  { name: 'R5 AESV3 (Adobe extension level 3)', R: 5, V: 5, kind: 'AESV3', bits: 256 },
  { name: 'R6 AESV3', R: 6, V: 5, kind: 'AESV3', bits: 256, objStm: true },
  { name: 'R6 AESV3 EncryptMetadata false', R: 6, V: 5, kind: 'AESV3', bits: 256, encMeta: false },
];
for (const c of CASES) {
  test('reference-encrypted file opens: ' + c.name, async () => {
    const P = -3904 | 4 | 32 | 256; // print, annotate, fill forms only
    const withUser = buildEncrypted(Object.assign({ userPw: 'userpw', ownerPw: 'ownerpw', P }, c));
    await expectError(BTPdf.load(withUser), 'ENCRYPTED', { needsPassword: true });
    await expectError(BTPdf.load(withUser, { password: 'wrong' }), 'BAD_PASSWORD', { needsPassword: true });
    const u = await expectOpens(withUser, 'userpw', 'user', c.R);
    await expectOpens(withUser, 'ownerpw', 'owner', c.R);
    const e = u.encryption;
    assert.strictEqual(e.filter, 'Standard');
    assert.strictEqual(e.v, c.V);
    assert.strictEqual(e.keyLength, c.R === 2 ? 40 : c.bits);
    assert.strictEqual(e.algorithm, c.kind === 'RC4' ? 'RC4' : c.kind === 'AESV2' ? 'AES-128' : 'AES-256');
    const p = e.permissions;
    assert.deepStrictEqual([p.print, p.modify, p.copy, p.annotate], [true, false, false, true]);
    if (c.R >= 3) assert.deepStrictEqual([p.fillForms, p.accessibility, p.assemble, p.printHighRes], [true, false, false, false]);
    else assert.deepStrictEqual([p.fillForms, p.assemble, p.printHighRes], [true, false, true]); // R2: bits 9-12 do not exist
    // empty user password: opens without asking
    const open = buildEncrypted(Object.assign({ userPw: '', ownerPw: 'ownerpw', P: -4 }, c));
    const d = await expectOpens(open, undefined, 'empty', c.R);
    assert.ok(Object.values(d.encryption.permissions).every(Boolean));
    await expectOpens(open, 'ownerpw', 'owner', c.R);
    await expectError(BTPdf.load(open, { password: 'not it' }), 'BAD_PASSWORD');
    // Unlock: saving writes a plain file
    const plain = await d.save();
    assert.ok(!/\/Encrypt/.test(latin(plain)));
    const again = await BTPdf.load(plain);
    assert.strictEqual(again.encryption, null);
    assert.strictEqual(again.getInfo().Title, 'Secret Title');
    assert.strictEqual(latin(await again.decodeStreamById(again.getPageDict(0).get('Contents').num)), PAGE_TEXT);
  });
}

test('passwords: Latin-1 for R2-R4, UTF-8 + SASLprep for R6, raw bytes accepted', async () => {
  const r4 = buildEncrypted({ R: 4, V: 4, kind: 'AESV2', bits: 128, userPw: 'pässwörd', ownerPw: 'öwner', P: -4 });
  await expectOpens(r4, 'pässwörd', 'user', 4);
  await expectOpens(r4, 'öwner', 'owner', 4);
  await expectOpens(r4, new Uint8Array(Buffer.from('pässwörd', 'latin1')), 'user', 4);
  const r6 = buildEncrypted({ R: 6, V: 5, kind: 'AESV3', bits: 256, userPw: 'pässwörd ✓ 密码', ownerPw: 'öwner', P: -4 });
  await expectOpens(r6, 'pässwörd ✓ 密码', 'user', 6);
  await expectOpens(r6, 'pa\u0308sswo\u0308rd ✓ 密码', 'user', 6); // decomposed umlauts: NFKC makes them equal
  await expectError(BTPdf.load(r6, { password: 'pässwörd' }), 'BAD_PASSWORD');
});

test('unsupported security handlers and damaged dictionaries', async () => {
  const good = latin(buildEncrypted({ R: 4, V: 4, kind: 'AESV2', bits: 128, userPw: '', ownerPw: 'x', P: -4 }));
  const pubsec = bin(good.replace('/Filter /Standard', '/Filter /Adobe.PubSec'));
  await expectError(BTPdf.load(pubsec), 'ENCRYPTED', { unsupported: true });
  await assert.rejects(BTPdf.load(pubsec), /password-protected\/encrypted/);
  await expectError(BTPdf.load(bin(good.replace('/V 4 /R 4', '/V 3 /R 4'))), 'ENCRYPTED', { unsupported: true });
  await expectError(BTPdf.load(bin(good.replace('/Encrypt 7 0 R', '/Encrypt 99 0 R'))), 'ENCRYPTED', { unsupported: true });
  // broken xref: the object-scan fallback still decrypts
  const broken = bin(good.replace(/startxref\n\d+/, 'startxref\n999999'));
  const d = await BTPdf.load(broken);
  assert.strictEqual(d.getInfo().Title, 'Secret Title');
  assert.strictEqual(d.encryption.openedWith, 'empty');
});

// ---------- encryption on save ----------
for (const algorithm of ['AES-256', 'AES-128']) {
  test('save({encrypt}) round trip: ' + algorithm, async () => {
    const doc = testDoc();
    const out = await doc.save({ encrypt: { userPassword: 'user 1', ownerPassword: 'owner 1', algorithm } });
    const s = latin(out);
    assert.ok(!/Secret|Tester|Top secret/.test(s), 'no plaintext left');
    assert.match(s, /trailer\n<<[^>]*\/ID \[<[0-9a-f]{32}> <[0-9a-f]{32}>\] \/Encrypt \d+ 0 R>>/);
    if (algorithm === 'AES-256') assert.match(s, /\/Extensions <<\/ADBE <<\/BaseVersion \/1\.7\/ExtensionLevel 8>>>>/);
    await expectError(BTPdf.load(out), 'ENCRYPTED', { needsPassword: true });
    await expectError(BTPdf.load(out, { password: 'user' }), 'BAD_PASSWORD');
    for (const [pw, how] of [['user 1', 'user'], ['owner 1', 'owner']]) {
      const r = await BTPdf.load(out, { password: pw });
      assert.strictEqual(r.encryption.openedWith, how);
      assert.strictEqual(r.encryption.algorithm, algorithm);
      assert.strictEqual(r.encryption.r, algorithm === 'AES-256' ? 6 : 4);
      assert.strictEqual(r.encryption.keyLength, algorithm === 'AES-256' ? 256 : 128);
      assert.strictEqual(r.getInfo().Title, 'Secret ✓ title');
      const content = r.resolve(r.getPageDict(0).get('Contents'));
      assert.match(latin(await r.decodeStreamById(content[content.length - 1].num)), / re f Q/);
    }
    // empty user password opens transparently; owner password still works
    const open = await doc.save({ encrypt: { ownerPassword: 'owner 1', algorithm } });
    const r = await BTPdf.load(open);
    assert.strictEqual(r.encryption.openedWith, 'empty');
    assert.strictEqual(r.getInfo().Author, 'Tester');
    assert.strictEqual((await BTPdf.load(open, { password: 'owner 1' })).encryption.openedWith, 'owner');
    // re-encrypt a decrypted document with the other algorithm
    const other = algorithm === 'AES-256' ? 'AES-128' : 'AES-256';
    const re = await BTPdf.load(await r.save({ encrypt: { userPassword: 'x', algorithm: other } }), { password: 'x' });
    assert.strictEqual(re.encryption.algorithm, other);
    assert.strictEqual(re.getInfo().Title, 'Secret ✓ title');
    // default owner password is random: the user password does not grant owner access
    const def = await doc.save({ encrypt: { userPassword: 'only' } });
    assert.strictEqual((await BTPdf.load(def, { password: 'only' })).encryption.openedWith, 'user');
    assert.strictEqual((await BTPdf.load(def, { password: 'only' })).encryption.algorithm, 'AES-256');
  });
}

test('permission bits are written and read back', async () => {
  const doc = testDoc();
  for (const algorithm of ['AES-256', 'AES-128']) {
    const all = (await BTPdf.load(await doc.save({ encrypt: { algorithm } }))).encryption.permissions;
    assert.ok(Object.values(all).every(Boolean));
    const permissions = { print: true, modify: false, copy: false, annotate: true, fillForms: false, accessibility: true, assemble: false, printHighRes: false };
    const out = await doc.save({ encrypt: { algorithm, permissions } });
    assert.deepStrictEqual((await BTPdf.load(out)).encryption.permissions, permissions);
    const P = +latin(out).match(/\/P (-?\d+)/)[1];
    assert.strictEqual(P, (0xFFFFF0C0 | 4 | 32 | 512) | 0);
    const none = await doc.save({ encrypt: { algorithm, permissions: { print: false, printHighRes: true } } });
    const np = (await BTPdf.load(none)).encryption.permissions;
    assert.strictEqual(np.print, false);
    assert.strictEqual(np.printHighRes, false, 'high-res printing needs printing');
    assert.strictEqual(np.copy, true);
  }
});

test('BTPdf output verified with the reference algorithms and Node AES', async () => {
  const doc = testDoc();
  // AES-128 (R4): O, U and the per-object keys
  let out = await doc.save({ encrypt: { userPassword: 'u1', ownerPassword: 'o1', algorithm: 'AES-128' } });
  let f = parseOwn(out);
  let encNum = +f.trailer.match(/\/Encrypt (\d+) 0 R/)[1], ed = f.objs.get(encNum).dict;
  const id0 = Buffer.from(f.trailer.match(/\/ID \[<([0-9a-f]+)>/)[1], 'hex'), P = +ed.match(/\/P (-?\d+)/)[1];
  assert.match(ed, /\/V 4\/R 4\/Length 128\/CF <<\/StdCF <<\/AuthEvent \/DocOpen\/CFM \/AESV2\/Length 16>>>>\/StmF \/StdCF\/StrF \/StdCF/);
  const O = f.hexOf(ed, 'O'), U = f.hexOf(ed, 'U');
  assert.strictEqual(hex(O), hex(refO(Buffer.from('o1'), Buffer.from('u1'), 4, 16)));
  const key = refFileKey(Buffer.from('u1'), O, P, id0, 4, 16, true);
  assert.strictEqual(hex(U.subarray(0, 16)), hex(refU(key, id0, 4).subarray(0, 16)));
  let checked = 0;
  for (const [num, o] of f.objs) {
    if (!o.data || !/FlateDecode/.test(o.dict)) continue;
    const plain = aes(false, refObjKey(key, num, 0, true), o.data.subarray(0, 16), o.data.subarray(16), true);
    const text = zlib.inflateSync(plain).toString('latin1');
    if (/BT \/BTF1/.test(text)) checked++;
  }
  assert.ok(checked >= 1, 'page overlay decrypted with Node AES');
  // AES-256 (R6): U/UE/O/OE/Perms and the file key
  out = await doc.save({ encrypt: { userPassword: 'u1', ownerPassword: 'o1', permissions: { copy: false } } });
  f = parseOwn(out);
  encNum = +f.trailer.match(/\/Encrypt (\d+) 0 R/)[1]; ed = f.objs.get(encNum).dict;
  assert.match(ed, /\/V 5\/R 6\/Length 256\/CF <<\/StdCF <<\/AuthEvent \/DocOpen\/CFM \/AESV3\/Length 32>>>>/);
  const U6 = f.hexOf(ed, 'U'), O6 = f.hexOf(ed, 'O'), UE = f.hexOf(ed, 'UE'), OE = f.hexOf(ed, 'OE'), Perms = f.hexOf(ed, 'Perms');
  assert.deepStrictEqual([U6.length, O6.length, UE.length, OE.length, Perms.length], [48, 48, 32, 32, 16]);
  const z = Buffer.alloc(0), iv0 = Buffer.alloc(16);
  assert.strictEqual(hex(refHash(Buffer.from('u1'), U6.subarray(32, 40), z, 6)), hex(U6.subarray(0, 32)), 'U validates');
  assert.strictEqual(hex(refHash(Buffer.from('o1'), O6.subarray(32, 40), U6, 6)), hex(O6.subarray(0, 32)), 'O validates');
  const fk = aes(false, refHash(Buffer.from('u1'), U6.subarray(40, 48), z, 6), iv0, UE, false);
  const fk2 = aes(false, refHash(Buffer.from('o1'), O6.subarray(40, 48), U6, 6), iv0, OE, false);
  assert.strictEqual(hex(fk), hex(fk2), 'UE and OE hold the same file key');
  const perms = aes(false, fk, iv0, Perms, false);
  assert.strictEqual(latin(perms.subarray(8, 12)), 'Tadb');
  assert.strictEqual(perms.readInt32LE(0), +ed.match(/\/P (-?\d+)/)[1]);
  assert.strictEqual(hex(perms.subarray(4, 8)), 'ffffffff');
  checked = 0;
  for (const [, o] of f.objs) {
    if (!o.data || !/FlateDecode/.test(o.dict)) continue;
    const text = zlib.inflateSync(aes(false, fk, o.data.subarray(0, 16), o.data.subarray(16), true)).toString('latin1');
    if (/BT \/BTF1/.test(text)) checked++;
  }
  assert.ok(checked >= 1);
  // strings are AES-256 with a random IV
  const infoNum = +f.trailer.match(/\/Info (\d+) 0 R/)[1], title = f.hexOf(f.objs.get(infoNum).dict, 'Title');
  assert.strictEqual(aes(false, fk, title.subarray(0, 16), title.subarray(16), true).toString('hex'), Buffer.concat([Buffer.from([0xFE, 0xFF]), Buffer.from('Secret ✓ title', 'utf16le').swap16()]).toString('hex'));
});

test('EncryptMetadata false leaves the XMP stream readable', async () => {
  const doc = testDoc();
  const meta = doc.add(new BTPdf.PdfStream(new Map([['Type', BTPdf.N('Metadata')], ['Subtype', BTPdf.N('XML')]]), XMP));
  doc.resolve(doc.catalogRef).set('Metadata', meta);
  for (const algorithm of ['AES-256', 'AES-128']) {
    const out = await doc.save({ compress: false, encrypt: { userPassword: 'pw', algorithm, encryptMetadata: false } });
    assert.ok(latin(out).includes(XMP));
    assert.match(latin(out), /\/EncryptMetadata false/);
    const r = await BTPdf.load(out, { password: 'pw' });
    assert.strictEqual(latin(await r.decodeStreamById(r.resolve(r.catalogRef).get('Metadata').num)), XMP);
    assert.strictEqual(r.getInfo().Title, 'Secret ✓ title');
  }
});

test('CoreGraphics renders our AES-256 and AES-128 files (empty user password) and refuses user-password ones', async (t) => {
  if (!HAS_CG) { t.skip('macOS CoreGraphics not available'); return; }
  const doc = testDoc();
  let rendered = 0;
  for (const algorithm of ['AES-256', 'AES-128']) {
    const out = await doc.save({ encrypt: { ownerPassword: 'owner pw', algorithm } });
    const img = await coreGraphicsRender(out, algorithm);
    if (!img) { t.diagnostic('CoreGraphics renderer could not run for ' + algorithm); continue; }
    t.diagnostic(algorithm + ' rendered via ' + img.via);
    assert.ok(isRed(img.px(200, 292)), 'red square: ' + img.px(200, 292));
    assert.ok(isBlue(img.px(450, 592)), 'blue ellipse: ' + img.px(450, 592));
    assert.ok(isWhite(img.px(360, 520)) && isWhite(img.px(545, 535)), 'outside the shapes is white');
    rendered++;
    const locked = await doc.save({ encrypt: { userPassword: 'user pw', ownerPassword: 'owner pw', algorithm } });
    const shown = await coreGraphicsRender(locked, algorithm + '-locked');
    assert.ok(!shown || !isRed(shown.px(200, 292)), 'CoreGraphics cannot show it without the password');
  }
  if (!rendered) t.skip('no CoreGraphics renderer could run here');
});

test('real AES-256 files from Acrobat (Camtasia EULAs) decrypt; CoreGraphics renders them identically', async (t) => {
  const dir = '/Applications/Camtasia.app/Contents/Resources/';
  const files = ['en', 'ja', 'zh'].map((l) => dir + l + '.lproj/TechSmithEULA.pdf').filter((f) => fs.existsSync(f));
  if (!files.length) { t.skip('Camtasia not installed'); return; }
  for (const f of files) {
    const bytes = new Uint8Array(fs.readFileSync(f));
    const doc = await BTPdf.load(bytes);
    assert.deepStrictEqual([doc.encryption.algorithm, doc.encryption.r, doc.encryption.openedWith], ['AES-256', 6, 'empty']);
    assert.strictEqual(doc.encryption.permissions.copy, false);
    assert.ok(doc.pageCount > 5);
    assert.deepStrictEqual(doc.warnings, []);
    const first = doc.resolve(doc.getPageDict(0).get('Contents'));
    assert.match(latin(await doc.decodeStreamById((Array.isArray(first) ? first[0] : doc.getPageDict(0).get('Contents')).num)), /^BT\b[\s\S]*Tf/);
    const plain = BTPdf.extractPages(doc, [0]);
    const out = await plain.save();
    assert.ok(!/\/Encrypt/.test(latin(out)));
    if (f.includes('/en.')) {
      const a = await coreGraphicsRender(bytes, 'eula-orig'), b = await coreGraphicsRender(out, 'eula-plain');
      if (!a || !b) { t.diagnostic('CoreGraphics renderer unavailable'); continue; }
      let diff = 0, ink = 0;
      for (let y = 0; y < 792; y += 2) for (let x = 0; x < 612; x += 2) { const p = a.px(x, y), q = b.px(x, y); if (Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]) > 30) diff++; if (p[0] < 128) ink++; }
      assert.ok(ink > 1000, 'text rendered');
      assert.ok(diff <= ink / 100, `rendering differs: ${diff} of ${ink} ink pixels`);
    }
  }
});

// ---------- resizePages ----------
// Independent model of /Rotate (ISO 32000 §7.7.3.3: the page is rotated clockwise when displayed):
// rotate the visible box and the point clockwise around the origin, then move the box to (0, 0).
function displayed(x, y, box, rot) {
  let pts = [[box[0], box[1]], [box[2], box[3]], [x, y]];
  for (let k = 0; k < rot / 90; k++) pts = pts.map(([px, py]) => [py, -px]);
  return [pts[2][0] - Math.min(pts[0][0], pts[1][0]), pts[2][1] - Math.min(pts[0][1], pts[1][1])];
}
const close = (a, b, what) => { assert.ok(Math.abs(a[0] - b[0]) < 1e-4 && Math.abs(a[1] - b[1]) < 1e-4, `${what}: ${a} vs ${b}`); }; // points
function buildPages() { // pages with /Rotate 0/90/180/270, offset Crop/Media boxes, annotations, Trim/Bleed boxes
  const doc = BTPdf.createDocument();
  const specs = [[[0, 0, 612, 792], null, 0], [[0, 0, 792, 612], null, 90], [[-50, 20, 550, 820], [0, 50, 500, 800], 180], [[10, 10, 410, 610], [20, 30, 400, 600], 270]];
  for (const [mb, cb, rot] of specs) {
    const i = doc.addPage(100, 100), p = doc.getPageDict(i);
    p.set('MediaBox', mb); if (cb) p.set('CropBox', cb); p.set('Rotate', rot);
    p.set('TrimBox', mb.slice()); p.set('BleedBox', mb.slice()); p.set('ArtBox', mb.slice());
    p.set('Contents', doc.add(new BTPdf.PdfStream(new Map(), '0 0 1 rg 100 100 50 50 re f')));
    const annot = new Map([['Type', BTPdf.N('Annot')], ['Subtype', BTPdf.N('Highlight')], ['Rect', [100, 100, 150, 160]], ['QuadPoints', [100, 160, 150, 160, 100, 100, 150, 100]]]);
    p.set('Annots', [doc.add(annot)]);
  }
  return doc;
}
function wrapperMatrix(doc, i) {
  const first = doc.resolve(doc.getPageDict(i).get('Contents'))[0];
  const m = latin(doc.resolve(first).data).match(/^q ((?:-?[\d.]+ ){6})cm /);
  return m[1].trim().split(' ').map(Number);
}
const apply = (M, x, y) => [x * M[0] + y * M[2] + M[4], x * M[1] + y * M[3] + M[5]];

test('resizePages keeps every rotation the same way up (fit, centre, margin) and maps annotations', async () => {
  const doc = buildPages();
  const before = doc.getPages();
  doc.resizePages(null, { width: 595, height: 842, margin: 36 });
  const after = doc.getPages();
  for (let i = 0; i < before.length; i++) {
    const b = before[i], a = after[i];
    assert.deepStrictEqual([a.width, a.height, a.rotate], [595, 842, b.rotate]);
    const p = doc.getPageDict(i);
    assert.ok(!p.has('TrimBox') && !p.has('BleedBox') && !p.has('ArtBox'));
    assert.deepStrictEqual(doc.resolve(p.get('MediaBox')), doc.resolve(p.get('CropBox')));
    const s = Math.min((595 - 72) / b.width, (842 - 72) / b.height), ox = (595 - b.width * s) / 2, oy = (842 - b.height * s) / 2;
    const M = wrapperMatrix(doc, i);
    for (const [x, y] of [[100, 100], [150, 150], [b.box[0], b.box[1]], [b.box[2], b.box[3]], [300, 400]]) {
      const d0 = displayed(x, y, b.box, b.rotate), want = [d0[0] * s + ox, d0[1] * s + oy];
      close(displayed(...apply(M, x, y), a.box, a.rotate), want, `page ${i} point ${x},${y}`);
    }
    const ad = doc.resolve(doc.resolve(p.get('Annots'))[0]), r = ad.get('Rect'), q = ad.get('QuadPoints');
    const want = [[100, 100], [150, 160]].map(([x, y]) => { const d0 = displayed(x, y, b.box, b.rotate); return [d0[0] * s + ox, d0[1] * s + oy]; });
    const got = [[r[0], r[1]], [r[2], r[3]]].map(([x, y]) => displayed(x, y, a.box, a.rotate));
    close([Math.min(got[0][0], got[1][0]), Math.min(got[0][1], got[1][1])], [Math.min(want[0][0], want[1][0]), Math.min(want[0][1], want[1][1])], 'annot rect min');
    close([Math.max(got[0][0], got[1][0]), Math.max(got[0][1], got[1][1])], [Math.max(want[0][0], want[1][0]), Math.max(want[0][1], want[1][1])], 'annot rect max');
    close(displayed(q[0], q[1], a.box, a.rotate), (() => { const d0 = displayed(100, 160, b.box, b.rotate); return [d0[0] * s + ox, d0[1] * s + oy]; })(), 'quadpoint');
  }
  // the old content is untouched, wrapped in q ... Q, and clipped to the old visible box
  const c = doc.resolve(doc.getPageDict(2).get('Contents'));
  assert.strictEqual(c.length, 3);
  assert.match(latin(doc.resolve(c[0]).data), / cm 0 50 500 750 re W n\n$/);
  assert.strictEqual(latin(doc.resolve(c[1]).data), '0 0 1 rg 100 100 50 50 re f');
  assert.strictEqual(latin(doc.resolve(c[2]).data), '\nQ\n');
  // drawing after a resize uses the new page and sits outside the wrapper
  doc.drawRect(1, { x: 10, y: 20, w: 30, h: 40, color: [1, 0, 0] });
  const out = await doc.save();
  const r = await BTPdf.load(out);
  assert.deepStrictEqual(r.getPages().map((p) => [p.width, p.height, p.rotate]), after.map((p) => [p.width, p.height, p.rotate]));
  const list = r.resolve(r.getPageDict(1).get('Contents'));
  assert.strictEqual(latin(await r.decodeStreamById(list[0].num)), 'q\n');
  assert.match(latin(await r.decodeStreamById(list[list.length - 1].num)), /^Q\nq 0 1 -1 0 842 0 cm/);
});

test('resizePages: stretch, none + top-left, selected pages only', async () => {
  const doc = buildPages();
  const before = doc.getPages();
  doc.resizePages([1], { width: 300, height: 200, fit: 'stretch' });
  doc.resizePages([3], { width: 1000, height: 900, fit: 'none', align: 'top-left', margin: 10 });
  const after = doc.getPages();
  assert.deepStrictEqual([after[0].width, after[0].height], [before[0].width, before[0].height], 'page 0 untouched');
  assert.deepStrictEqual([after[1].width, after[1].height, after[3].width, after[3].height], [300, 200, 1000, 900]);
  const M1 = wrapperMatrix(doc, 1), b1 = before[1];
  for (const [x, y] of [[0, 0], [792, 612], [100, 500]]) {
    const d0 = displayed(x, y, b1.box, b1.rotate);
    close(displayed(...apply(M1, x, y), after[1].box, after[1].rotate), [d0[0] * 300 / b1.width, d0[1] * 200 / b1.height], 'stretch');
  }
  const M3 = wrapperMatrix(doc, 3), b3 = before[3];
  for (const [x, y] of [[20, 30], [400, 600]]) {
    const d0 = displayed(x, y, b3.box, b3.rotate);
    close(displayed(...apply(M3, x, y), after[3].box, after[3].rotate), [d0[0] + 10, d0[1] + 900 - 10 - b3.height], 'none/top-left');
  }
  assert.throws(() => doc.resizePages(null, { width: 0, height: 10 }), RangeError);
  assert.strictEqual((await BTPdf.load(await doc.save())).pageCount, 4);
});

test('resizePages renders correctly in CoreGraphics (unrotated page)', async (t) => {
  if (!HAS_CG) { t.skip('macOS CoreGraphics not available'); return; }
  const doc = BTPdf.createDocument();
  doc.addPage(612, 792);
  doc.drawRect(0, { x: 0, y: 692, w: 100, h: 100, color: [1, 0, 0] }); // top-left corner
  doc.drawRect(0, { x: 512, y: 0, w: 100, h: 100, color: [0, 0, 1] }); // bottom-right corner
  doc.resizePages(null, { width: 612, height: 792, margin: 106 }); // scale 0.65357, centred
  const img = await coreGraphicsRender(await doc.save(), 'resize');
  if (!img) { t.skip('no CoreGraphics renderer could run here'); return; }
  const s = (612 - 212) / 612, oy = (792 - 792 * s) / 2; // content area: x 106..506, y 137.2..654.8 (from top)
  assert.ok(isRed(img.px(106 + 50 * s, oy + 50 * s)), 'red moved in: ' + img.px(106 + 50 * s, oy + 50 * s));
  assert.ok(isBlue(img.px(506 - 50 * s, 792 - oy - 50 * s)), 'blue moved in');
  assert.ok(isWhite(img.px(50, 50)) && isWhite(img.px(560, 740)), 'old corners are empty now');
});

// ---------- drawPath / drawEllipse ----------
test('drawPath and drawEllipse write valid vector content that reloads', async (t) => {
  const doc = BTPdf.createDocument();
  doc.addPage(612, 792);
  doc.drawPath(0, { ops: [['M', 50, 50], ['L', 250, 50], ['Q', 300, 150, 250, 250], ['C', 200, 300, 100, 300, 50, 250], ['Z']], fill: [0, 0, 255], stroke: [0, 0, 0], width: 3, lineCap: 1, lineJoin: 2, dash: [6, 3], evenOdd: true, fillOpacity: 0.5, strokeOpacity: 0.8 });
  doc.drawPath(0, { ops: [['M', 400, 700], ['L', 500, 750]] }); // stroke defaults to black
  doc.drawPath(0, { ops: [], fill: [1, 0, 0] }); // nothing to draw
  doc.drawEllipse(0, { cx: 400, cy: 400, rx: 120, ry: 80, fill: [1, 0, 0] });
  doc.drawEllipse(0, { cx: 100, cy: 600, r: 40, stroke: [0, 0.5, 0], width: 2, opacity: 0.5 });
  const r = await BTPdf.load(await doc.save());
  const list = r.resolve(r.getPageDict(0).get('Contents'));
  const ops = latin(await r.decodeStreamById(list[list.length - 1].num));
  assert.match(ops, /50 50 m 250 50 l 283\.33333 116\.66667 283\.33333 183\.33333 250 250 c 200 300 100 300 50 250 c h B\*/);
  assert.match(ops, /0 0 1 rg 0 0 0 RG 3 w 1 J 2 j \[6 3\] 0 d/);
  assert.match(ops, /400 700 m 500 750 l S/);
  assert.match(ops, /520 400 m 520 444\.18278 466\.27417 480 400 480 c/);
  assert.match(ops, /140 600 m .* c h S Q/);
  assert.strictEqual((ops.match(/ c /g) || []).length, 2 + 8);
  const gs = r.resolve(r.resolve(r.getPageDict(0).get('Resources')).get('ExtGState'));
  const alphas = Array.from(gs.values()).map((g) => [r.resolve(g).get('ca'), r.resolve(g).get('CA')]);
  assert.deepStrictEqual(alphas.sort(), [[0.5, 0.5], [0.5, 0.8]]);
  // rotated page: path coordinates are displayed-page coordinates
  doc.addPage(612, 792); doc.setRotation([1], 90);
  doc.drawPath(1, { ops: [['M', 10, 20], ['L', 30, 40]] });
  const l1 = doc.resolve(doc.getPageDict(1).get('Contents'));
  const m = latin(doc.resolve(l1[l1.length - 1]).data).match(/^q ((?:-?[\d.]+ ){6})cm/)[1].trim().split(' ').map(Number);
  close(displayed(...apply(m, 10, 20), [0, 0, 612, 792], 90), [10, 20], 'rotated drawPath');
  const img = await coreGraphicsRender(await doc.save(), 'paths');
  if (!img) { t.diagnostic('CoreGraphics renderer unavailable'); return; }
  assert.ok(isRed(img.px(400, 792 - 400)), 'ellipse centre red');
  assert.ok(isWhite(img.px(400 + 110, 792 - 470)), 'ellipse bounding-box corner stays white');
});

// ---------- LZW / RunLength ----------
function refLzw(data, early) { // reference encoder: Clear first, 9-12 bit codes, Clear when the table is full, EOD
  const out = []; let buf = 0, bits = 0;
  const emit = (code, len) => { buf = (buf << len) | code; bits += len; while (bits >= 8) { out.push((buf >>> (bits - 8)) & 255); bits -= 8; } buf &= (1 << bits) - 1; };
  const L = (n) => (n >= 2048 ? 12 : n >= 1024 ? 11 : n >= 512 ? 10 : 9);
  let dict, next;
  const reset = () => { dict = new Map(); for (let i = 0; i < 256; i++) dict.set(String.fromCharCode(i), i); next = 258; };
  reset(); emit(256, 9);
  let w = '';
  for (const byte of data) {
    const c = String.fromCharCode(byte);
    if (dict.has(w + c)) { w += c; continue; }
    emit(dict.get(w), L(next - 1 + early)); // the decoder lags one entry behind
    dict.set(w + c, next++);
    if (next === 4096) { emit(256, L(next - 1 + early)); reset(); }
    w = c;
  }
  if (w) { emit(dict.get(w), L(next - 1 + early)); next++; } // the decoder adds one more entry on reading it
  emit(257, L(next - 1 + early));
  if (bits) out.push((buf << (8 - bits)) & 255);
  return Buffer.from(out);
}
function refRunLength(data) {
  const out = []; let i = 0;
  while (i < data.length) {
    let run = 1; while (i + run < data.length && run < 128 && data[i + run] === data[i]) run++;
    if (run >= 2) { out.push(257 - run, data[i]); i += run; continue; }
    const start = i; while (i < data.length && i - start < 128 && !(i + 1 < data.length && data[i + 1] === data[i])) i++;
    if (i === start) i++;
    out.push(i - start - 1, ...data.subarray(start, i));
  }
  out.push(128);
  return Buffer.from(out);
}

test('LZWDecode (EarlyChange 0 and 1, table resets) and RunLengthDecode', async () => {
  const text = Buffer.from('TOBEORNOTTOBEORTOBEORNOT#'.repeat(50));
  const noise = nodeCrypto.randomBytes(30000); // forces 12-bit codes and table resets
  const mixed = Buffer.concat([noise, Buffer.alloc(5000, 7), text, nodeCrypto.randomBytes(9000)]);
  for (const data of [Buffer.alloc(0), Buffer.from('A'), Buffer.from('AAAAAAA'), text, mixed]) {
    for (const early of [1, 0]) {
      assert.strictEqual(hex(BTPdf.lzwDecode(refLzw(data, early), early)), hex(data), `lzw early=${early} n=${data.length}`);
    }
    const st = new BTPdf.PdfStream(new Map([['Filter', BTPdf.N('LZWDecode')]]), refLzw(data, 1));
    assert.strictEqual(hex(await BTPdf.decodeStream(st)), hex(data));
    const st0 = new BTPdf.PdfStream(new Map([['Filter', [BTPdf.N('LZW')]], ['DecodeParms', [new Map([['EarlyChange', 0]])]]]), refLzw(data, 0));
    assert.strictEqual(hex(await BTPdf.decodeStream(st0)), hex(data));
    const rl = new BTPdf.PdfStream(new Map([['Filter', [BTPdf.N('RunLengthDecode'), BTPdf.N('ASCIIHexDecode')]]]), refRunLength(Buffer.from(hex(data))));
    assert.strictEqual(hex(await BTPdf.decodeStream(rl)), hex(data));
  }
  // the classic example from the PDF specification (EarlyChange 1)
  assert.strictEqual(latin(BTPdf.lzwDecode(Buffer.from('800B6050220C0C8501', 'hex'))), '-----A---B');
  // LZW with a PNG predictor (Up), as image data uses it
  const rows = [[1, 2, 3], [1, 2, 3], [5, 5, 5]], raw = [];
  rows.forEach((r, i) => { raw.push(2); r.forEach((v, k) => raw.push((v - (i ? rows[i - 1][k] : 0)) & 255)); });
  const pred = new BTPdf.PdfStream(new Map([['Filter', BTPdf.N('LZWDecode')], ['DecodeParms', new Map([['Predictor', 12], ['Columns', 3]])]]), refLzw(Buffer.from(raw), 1));
  assert.deepStrictEqual(Array.from(await BTPdf.decodeStream(pred)), rows.flat());
  // truncated / corrupt input never throws or loops
  assert.ok(BTPdf.lzwDecode(refLzw(text, 1).subarray(0, 40)).length > 0);
  assert.ok(BTPdf.lzwDecode(nodeCrypto.randomBytes(5000)) instanceof Uint8Array);
  assert.strictEqual(latin(BTPdf.runLengthDecode(Buffer.from([2, 65, 66, 67, 254, 68, 128, 69]))), 'ABCDDD');
  assert.strictEqual(latin(BTPdf.runLengthDecode(Buffer.from([5, 65]))), 'A', 'truncated literal run');
  // a /Crypt filter left on a decrypted stream is a no-op
  const cr = new BTPdf.PdfStream(new Map([['Filter', [BTPdf.N('Crypt'), BTPdf.N('ASCIIHexDecode')]]]), Buffer.from('414243>'));
  assert.strictEqual(latin(await BTPdf.decodeStream(cr)), 'ABC');
});
