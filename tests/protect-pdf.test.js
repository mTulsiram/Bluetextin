'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const BTPdf = require('../assets/js/pdf-core.js');

const FIX = 'tests/render/fixtures/acetate.pdf';
const perms = (print, copy, edit, forms) => ({ print, printHighRes: print, copy, modify: edit, annotate: edit, assemble: edit, fillForms: forms, accessibility: true });

for (const alg of ['AES-256', 'AES-128']) {
  test('protect ' + alg + ': password required, permissions kept', { skip: !fs.existsSync(FIX) }, async () => {
    const doc = await BTPdf.load(new Uint8Array(fs.readFileSync(FIX)));
    const out = await doc.save({ encrypt: { userPassword: 'Secret123!', algorithm: alg, permissions: perms(true, false, false, true) } });
    await assert.rejects(() => BTPdf.load(out), (e) => e.needsPassword === true);
    await assert.rejects(() => BTPdf.load(out, { password: 'wrong' }), (e) => e.code === 'BAD_PASSWORD');
    const d2 = await BTPdf.load(out, { password: 'Secret123!' });
    assert.strictEqual(d2.pageCount, doc.pageCount);
    assert.strictEqual(d2.encryption.algorithm, alg);
    assert.strictEqual(d2.encryption.permissions.copy, false);
    assert.strictEqual(d2.encryption.permissions.print, true);
    assert.strictEqual(d2.encryption.permissions.modify, false);
  });
}
