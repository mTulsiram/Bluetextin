// Tests for assets/js/tools-handler.js (the coding tools engine, window.BTCoding).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

// Load it the way the browser does: a plain script that sets window.BTCoding.
const window = {};
new Function('window', fs.readFileSync(path.join(__dirname, '../assets/js/tools-handler.js'), 'utf8'))(window);
const C = window.BTCoding;

test('engine loads without a DOM and binds no tool buttons', () => {
  assert.equal(typeof C, 'object');
  assert.deepEqual(Object.keys(C.ui), []); // DOM helpers only exist in a browser
  const src = fs.readFileSync(path.join(__dirname, '../assets/js/tools-handler.js'), 'utf8');
  assert.ok(!/getElementById\("(?:b64|md5|regex|htmlm|url|shadow|jwt|md|rgba|uuid)-/.test(src), 'no page-specific bindings');
});

// ------------------------------------------------------------------- MD5
test('md5: RFC 1321 test suite', () => {
  const vectors = {
    '': 'd41d8cd98f00b204e9800998ecf8427e',
    'a': '0cc175b9c0f1b6a831c399e269772661',
    'abc': '900150983cd24fb0d6963f7d28e17f72',
    'message digest': 'f96b697d7cb7938d525a2f31aaf161d0',
    'abcdefghijklmnopqrstuvwxyz': 'c3fcd3d76192e4007dfb496cca67e13b',
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789': 'd174ab98d277d9f5a5611c2c9f419d9f',
    '12345678901234567890123456789012345678901234567890123456789012345678901234567890': '57edf4a22be3c955ac49da2e2107b67a',
  };
  for (const [input, hex] of Object.entries(vectors)) assert.equal(C.md5(input), hex, JSON.stringify(input));
  assert.equal(C.md5('The quick brown fox jumps over the lazy dog'), '9e107d9d372bb6826bd81d3542a419d6');
});

test('md5: hashes text as UTF-8 and bytes as bytes, matching node:crypto', () => {
  for (const s of ['José', 'नमस्ते', '日本語のテキスト', '😀 emoji', 'é'.repeat(100), '\u0000\u00ff']) {
    assert.equal(C.md5(s), crypto.createHash('md5').update(s, 'utf8').digest('hex'), s);
  }
  assert.equal(C.md5('José'), '301509102ebca4759d86a5ade3960059');
  for (let len = 0; len <= 200; len++) {
    const bytes = crypto.randomBytes(len);
    assert.equal(C.md5(new Uint8Array(bytes)), crypto.createHash('md5').update(bytes).digest('hex'), 'length ' + len);
  }
});

test('md5: incremental updates in odd chunk sizes give the one-shot hash', () => {
  const data = new Uint8Array(crypto.randomBytes(100000));
  const h = C.createMd5();
  for (let i = 0; i < data.length; i += 997) h.update(data.subarray(i, i + 997));
  assert.equal(h.hex(), crypto.createHash('md5').update(data).digest('hex'));
});

// ---------------------------------------------------------------- Base64
test('base64: matches Buffer for random bytes; URL-safe variant; decode rules', () => {
  for (let len = 0; len < 70; len++) {
    const b = crypto.randomBytes(len);
    const std = C.base64Encode(new Uint8Array(b));
    assert.equal(std, b.toString('base64'));
    assert.equal(C.base64Encode(new Uint8Array(b), true), b.toString('base64url'));
    assert.deepEqual(Buffer.from(C.base64Decode(std)), b);
    assert.deepEqual(Buffer.from(C.base64Decode(b.toString('base64url'))), b);
  }
  assert.equal(C.base64Encode('José ✓'), Buffer.from('José ✓').toString('base64'));
  assert.equal(C.utf8Decode(C.base64Decode('Sm9zw6kg4pyT')), 'José ✓');
  assert.equal(C.utf8Decode(C.base64Decode('SGVs\nbG8=  ')), 'Hello'); // whitespace ignored
  assert.throws(() => C.base64Decode('abc$'), /not a Base64 character/);
  assert.throws(() => C.base64Decode('abcde'), /wrong length/);
});

// ------------------------------------------------------------------- JWT
test('jwtDecode: Base64URL parts are decoded as UTF-8 (José stays José)', () => {
  const enc = (o) => C.base64Encode(JSON.stringify(o), true);
  const token = enc({ alg: 'HS256', typ: 'JWT' }) + '.' + enc({ name: 'José', city: 'München', emoji: '😀', exp: 1700000000, iat: 1690000000 }) + '.c2lnbmF0dXJl';
  const r = C.jwtDecode('Bearer ' + token);
  assert.equal(r.kind, 'JWS');
  assert.equal(r.header.alg, 'HS256');
  assert.equal(r.payload.name, 'José');
  assert.equal(r.payload.city, 'München');
  assert.equal(r.payload.emoji, '😀');
  assert.equal(r.times.exp.toISOString(), '2023-11-14T22:13:20.000Z');
  assert.equal(r.signatureBytes, 9);
  assert.throws(() => C.jwtDecode('abc.def'), /three parts/);
  assert.throws(() => C.jwtDecode('a$b.c.d'), /not Base64URL/);
  const jwe = C.jwtDecode(enc({ alg: 'RSA-OAEP', enc: 'A256GCM' }) + '.a.b.c.d');
  assert.equal(jwe.kind, 'JWE');
  assert.equal(jwe.header.enc, 'A256GCM');
});

// ---------------------------------------------------------- text <-> hex
test('textToHex / hexToText use UTF-8 bytes by default', () => {
  assert.equal(C.textToHex('Hi'), '48 69');
  assert.equal(C.textToHex('é'), 'c3 a9');
  assert.equal(C.textToHex('€'), 'e2 82 ac');
  assert.equal(C.textToHex('😀'), 'f0 9f 98 80');
  assert.equal(C.textToHex('Hi', { sep: '', upper: true }), '4869');
  assert.equal(C.textToHex('Hi', { prefix: '0x', sep: ', ' }), '0x48, 0x69');
  assert.equal(C.textToHex('😀', { encoding: 'utf16' }), 'd83d de00');
  assert.equal(C.textToHex('A😀', { encoding: 'codepoint' }), 'U+0041 U+1F600');
  assert.equal(C.hexToText('48 69').text, 'Hi');
  assert.equal(C.hexToText('0x4a,0x6f,0x73,0xc3,0xa9').text, 'José');
  assert.equal(C.hexToText('\\xf0\\x9f\\x98\\x80').text, '😀');
  assert.equal(C.hexToText('d83d de00', 'utf16').text, '😀');
  assert.equal(C.hexToText('U+1F600 U+0041', 'codepoint').text, '😀A');
  const bad = C.hexToText('c3');
  assert.equal(bad.valid, false);
  assert.throws(() => C.hexToText('abc'), /Odd number/);
  assert.throws(() => C.hexToText('zz'), /not a hex digit/);
});

// ----------------------------------------------------------------- regex
test('regexMatches: empty matches advance instead of looping forever', () => {
  const pick = (r) => r.matches.map((m) => [m.index, m.text]);
  assert.deepEqual(pick(C.regexMatches('a*', 'g', 'baaac')), [...'baaac'.matchAll(/a*/g)].map((m) => [m.index, m[0]]));
  assert.deepEqual(C.regexMatches('^', 'gm', 'a\nb\n').matches.map((m) => m.index), [0, 2, 4]);
  assert.deepEqual(C.regexMatches('\\b', 'g', 'hi there').matches.map((m) => m.index), [0, 2, 3, 8]);
  assert.deepEqual(C.regexMatches('', 'gu', '😀a').matches.map((m) => m.index), [0, 2, 3]); // u: whole code points
  const capped = C.regexMatches('', 'g', 'x'.repeat(5000), 1000);
  assert.equal(capped.matches.length, 1000);
  assert.equal(capped.truncated, true);
});

test('regexMatches: groups, named groups, positions and first-match mode', () => {
  const r = C.regexMatches('(?<year>\\d{4})-(\\d\\d)', 'gd', 'on 2024-05 and 1999-12');
  assert.equal(r.groupCount, 2);
  assert.deepEqual(r.matches[0], { index: 3, end: 10, text: '2024-05', groups: ['2024', '05'], named: { year: '2024' }, groupIndices: [[3, 7], [8, 10]] });
  assert.equal(r.matches[1].index, 15);
  assert.equal(C.regexMatches('x', '', 'axbx').matches.length, 1);
  assert.deepEqual(C.regexMatches('(a)|(b)', 'g', 'b').matches[0].groups, [null, 'b']);
  assert.throws(() => C.regexMatches('(', 'g', 'x'), /Unterminated group/);
  assert.throws(() => C.regexMatches('a', 'gq', 'x'), /flags/i);
});

test('regexWorkerSource: the worker code runs regexMatches and replace', () => {
  let posted;
  const self = { postMessage: (m) => { posted = m; } };
  vm.runInNewContext(C.regexWorkerSource(), { self });
  self.onmessage({ data: { id: 7, pattern: '\\d+', flags: 'g', text: 'a1b22', limit: 10, replacement: '#' } });
  assert.equal(posted.ok, true);
  assert.equal(posted.result.replaced, 'a#b#');
  assert.equal(JSON.stringify(posted.result.matches.map((m) => m.text)), '["1","22"]'); // object from another realm
  self.onmessage({ data: { id: 8, pattern: '[', flags: 'g', text: '', limit: 10 } });
  assert.equal(posted.ok, false);
});

// ------------------------------------------------------------------ cron
test('describeCron: plain-English descriptions', () => {
  const cases = {
    '* * * * *': 'Every minute.',
    '*/15 9-17 * * 1-5': 'Every 15 minutes, between 09:00 and 17:59, Monday through Friday.',
    '0 9 * * 1-5': 'At 09:00, Monday through Friday.',
    '0 0 1 * *': 'At 00:00, on day 1 of the month.',
    '5 4 * * sun': 'At 04:05, on Sunday.',
    '23 0-20/2 * * *': 'Every 2nd hour from 00:00 through 20:00, at minute 23.',
    '0 0,12 1 */2 *': 'At 00:00 and 12:00, on day 1 of the month, in January, March, May, July, September and November.',
    '0 */2 * * *': 'Every 2 hours, on the hour.',
    '30 * * * *': 'At minute 30 of every hour.',
    '0 0 * * 0#2': 'At 00:00, on the second Sunday of the month.',
    '0 0 L * *': 'At 00:00, on the last day of the month.',
    '0 0 1,15 * 1': 'At 00:00, on days 1 and 15 of the month, or on Monday (either one is enough).',
    '*/7 * * * *': 'Every 7th minute (minutes 0, 7, 14, ... 56).',
    '@daily': 'At 00:00.',
    '@yearly': 'At 00:00, on January 1.',
    '@reboot': 'Runs once, when the cron service starts (usually at system boot).',
    '*/5 * * * * *': 'Every 5 seconds.',
    '30 0 9 * * *': 'At 09:00:30.',
    '0 18 ? * MON-FRI *': 'At 18:00, Monday through Friday.',
    '0 0 12 ? * 2-6 2027': 'At 12:00, Monday through Friday, only in 2027.',
  };
  for (const [expr, text] of Object.entries(cases)) assert.equal(C.describeCron(expr), text, expr);
});

test('parseCron: formats, names, 7 = Sunday, and clear errors', () => {
  assert.equal(C.parseCron('* * * * *').format, 'unix');
  assert.equal(C.parseCron('0 */5 * * * *').format, 'spring');
  assert.equal(C.parseCron('0 10 * * ? *').format, 'aws');
  assert.equal(C.parseCron('0 0 1 1 * 2030').format, 'aws');
  assert.equal(C.parseCron('0 12 ? * MON *').format, 'aws');
  assert.equal(C.parseCron('0 0 12 * * ? 2027').format, 'quartz');
  assert.deepEqual(C.parseCron('0 0 * * 7').fields.dow.values, [0]);
  assert.deepEqual(C.parseCron('0 0 * * MON-FRI').fields.dow.values, [1, 2, 3, 4, 5]);
  assert.deepEqual(C.parseCron('0 0 * * FRI-SUN').fields.dow.values, [0, 5, 6]);
  assert.deepEqual(C.parseCron('0 0 12 ? * 2-6', { format: 'quartz' }).fields.dow.values, [1, 2, 3, 4, 5]); // Quartz: 1 = Sunday
  assert.deepEqual(C.parseCron('0 0 1 jan,jul *').fields.month.values, [1, 7]);
  const errors = {
    '0 0 30 2 *': /never occurs in February/, '60 * * * *': /Minute 60 is out of range/, '* * *': /has 3/,
    '5-1 * * * *': /runs backwards/, '*/0 * * * *': /at least 1/, '@daily2': /Unknown shortcut/, '? * * * *': /only allowed/,
    '0 0 32 * *': /out of range/, 'a b c d e': /not a valid value/,
  };
  for (const [expr, re] of Object.entries(errors)) assert.throws(() => C.parseCron(expr), re, expr);
});

test('parseCron: AWS cron(...) wrapper is accepted', () => {
  const p = C.parseCron('cron(0 12 * * ? *)');
  assert.equal(p.format, 'aws');
  assert.deepEqual(C.cronNextRuns(p, { from: Date.UTC(2026, 11, 28), utc: true, count: 2 }).map((d) => d.toISOString()),
    ['2026-12-28T12:00:00.000Z', '2026-12-29T12:00:00.000Z']);
  assert.equal(C.describeCron(C.parseCron('cron(0 10 ? * MON-FRI *)')), 'At 10:00, Monday through Friday.');
});

test('cronNextRuns: correct next times (UTC), special days and impossible dates', () => {
  const from = Date.UTC(2026, 11, 28, 8, 50, 0); // Monday 28 Dec 2026, 08:50 UTC
  const runs = (e, n) => C.cronNextRuns(e, { from, utc: true, count: n || 5 }).map((d) => d.toISOString());
  assert.deepEqual(runs('*/15 9-17 * * 1-5'), ['2026-12-28T09:00:00.000Z', '2026-12-28T09:15:00.000Z', '2026-12-28T09:30:00.000Z', '2026-12-28T09:45:00.000Z', '2026-12-28T10:00:00.000Z']);
  assert.deepEqual(runs('0 0 1 1 *', 2), ['2027-01-01T00:00:00.000Z', '2028-01-01T00:00:00.000Z']);
  assert.deepEqual(runs('0 0 29 2 *', 2), ['2028-02-29T00:00:00.000Z', '2032-02-29T00:00:00.000Z']);
  assert.deepEqual(runs('0 0 L * *', 3), ['2026-12-31T00:00:00.000Z', '2027-01-31T00:00:00.000Z', '2027-02-28T00:00:00.000Z']);
  assert.deepEqual(runs('0 0 * * 1#2', 3), ['2027-01-11T00:00:00.000Z', '2027-02-08T00:00:00.000Z', '2027-03-08T00:00:00.000Z']);
  assert.deepEqual(runs('0 0 * * 5L', 2), ['2027-01-29T00:00:00.000Z', '2027-02-26T00:00:00.000Z']);
  assert.deepEqual(runs('0 0 LW * *', 3), ['2026-12-31T00:00:00.000Z', '2027-01-29T00:00:00.000Z', '2027-02-26T00:00:00.000Z']);
  assert.deepEqual(runs('0 12 15W * ?', 2), ['2027-01-15T12:00:00.000Z', '2027-02-15T12:00:00.000Z']);
  // day-of-month OR day-of-week when both are restricted (classic cron)
  assert.deepEqual(runs('0 0 13 * 5', 4), ['2027-01-01T00:00:00.000Z', '2027-01-08T00:00:00.000Z', '2027-01-13T00:00:00.000Z', '2027-01-15T00:00:00.000Z']);
  assert.deepEqual(runs('*/20 * * * * *', 3), ['2026-12-28T08:50:20.000Z', '2026-12-28T08:50:40.000Z', '2026-12-28T08:51:00.000Z']);
  assert.deepEqual(runs('0 0 12 * * ? 2027', 1), ['2027-01-01T12:00:00.000Z']);
  assert.deepEqual(runs('@reboot'), []);
  assert.deepEqual(runs('0 0 1 1 * 2020'), []); // year already past
  // Local time: every run is on a whole minute and in the future.
  const local = C.cronNextRuns('30 2 * * *', { from: Date.now(), count: 3 });
  assert.equal(local.length, 3);
  local.forEach((d) => { assert.equal(d.getMinutes(), 30); assert.equal(d.getSeconds(), 0); assert.ok(+d > Date.now()); });
});

// ----------------------------------------------------------- JSON Schema
const personSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  required: ['name', 'age', 'email'],
  additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 1 },
    age: { type: 'integer', minimum: 0, maximum: 150 },
    email: { type: 'string', format: 'email' },
    tags: { type: 'array', items: { type: 'string' }, uniqueItems: true, maxItems: 3 },
    address: { $ref: '#/definitions/address' },
  },
  definitions: { address: { type: 'object', required: ['zip'], properties: { zip: { type: 'string', pattern: '^\\d{5}$' } } } },
};

test('validateJsonSchema: valid data passes, each rule reports a clear path', () => {
  assert.equal(C.validateJsonSchema(personSchema, { name: 'José', age: 30, email: 'jose@example.com', tags: ['a'], address: { zip: '12345' } }).valid, true);
  const r = C.validateJsonSchema(personSchema, { name: '', age: 30.5, email: 'nope', tags: ['a', 'a', 'b', 'c'], address: { zip: '1234' }, extra: 1 });
  assert.equal(r.valid, false);
  assert.deepEqual(r.errors.map((e) => [e.path, e.keyword]), [
    ['$.name', 'minLength'], ['$.age', 'type'], ['$.email', 'format'], ['$.tags', 'maxItems'],
    ['$.tags', 'uniqueItems'], ['$.address.zip', 'pattern'], ['$.extra', 'additionalProperties'],
  ]);
  assert.equal(r.errors[5].schemaPath, '#/definitions/address/properties/zip/pattern');
  assert.equal(r.errors[5].instancePath, '/address/zip');
  const missing = C.validateJsonSchema(personSchema, {});
  assert.deepEqual(missing.errors.map((e) => e.missing), ['name', 'age', 'email']);
});

test('validateJsonSchema: keywords', () => {
  const ok = (s, d) => C.validateJsonSchema(s, d).valid;
  assert.equal(ok({ type: ['string', 'null'] }, null), true);
  assert.equal(ok({ type: 'integer' }, 1.0), true);
  assert.equal(ok({ type: 'integer' }, 1.5), false);
  assert.equal(ok({ enum: ['a', { b: 1 }] }, { b: 1 }), true);
  assert.equal(ok({ const: [1, 2] }, [1, 2]), true);
  assert.equal(ok({ exclusiveMinimum: 0, exclusiveMaximum: 10, multipleOf: 0.1 }, 0.3), true);
  assert.equal(ok({ multipleOf: 0.1 }, 0.35), false);
  assert.equal(ok({ minimum: 5, exclusiveMinimum: true }, 5), false); // draft-04 boolean form
  assert.equal(ok({ maxLength: 2 }, '😀😀'), true); // length counts code points
  assert.equal(ok({ anyOf: [{ type: 'string' }, { minimum: 10 }] }, 5), false);
  assert.equal(ok({ oneOf: [{ type: 'number' }, { type: 'integer' }] }, 5), false); // matches both
  assert.equal(ok({ oneOf: [{ type: 'number' }, { type: 'integer' }] }, 5.5), true);
  assert.equal(ok({ not: { type: 'null' } }, null), false);
  assert.equal(ok({ allOf: [{ minLength: 2 }, { maxLength: 3 }] }, 'abcd'), false);
  const ifs = { if: { properties: { c: { const: 'US' } } }, then: { required: ['zip'] }, else: { required: ['postcode'] } };
  assert.equal(ok(ifs, { c: 'US', zip: '1' }), true);
  assert.equal(ok(ifs, { c: 'IN', zip: '1' }), false);
  assert.equal(ok({ items: [{ type: 'string' }, { type: 'number' }], additionalItems: false }, ['a', 1, true]), false);
  assert.equal(ok({ contains: { type: 'number' } }, ['a']), false);
  assert.equal(ok({ patternProperties: { '^x-': { type: 'string' } }, additionalProperties: false }, { 'x-a': 'ok' }), true);
  assert.equal(ok({ propertyNames: { pattern: '^[a-z]+$' } }, { Bad: 1 }), false);
  assert.equal(ok({ dependencies: { card: ['billing'] } }, { card: 1 }), false);
  assert.equal(ok({ minProperties: 2 }, { a: 1 }), false);
  assert.equal(ok({ properties: { a: false } }, { a: 1 }), false);
  assert.equal(ok(true, 'anything'), true);
  assert.equal(ok({ $schema: 'https://json-schema.org/draft/2020-12/schema', prefixItems: [{ type: 'string' }], items: false }, ['a', 2]), false);
  // draft-07 ignores keywords next to $ref; 2019-09 applies them
  assert.equal(ok({ definitions: { s: { type: 'string' } }, $ref: '#/definitions/s', maxLength: 2 }, 'abc'), true);
  assert.equal(ok({ $schema: 'https://json-schema.org/draft/2019-09/schema', $defs: { s: { type: 'string' } }, $ref: '#/$defs/s', maxLength: 2 }, 'abc'), false);
});

test('validateJsonSchema: $ref recursion, anchors, loops and schema problems', () => {
  const tree = { type: 'object', properties: { v: { type: 'number' }, children: { type: 'array', items: { $ref: '#' } } } };
  const r = C.validateJsonSchema(tree, { v: 1, children: [{ v: 2, children: [{ v: 'x' }] }] });
  assert.deepEqual(r.errors.map((e) => e.path), ['$.children[0].children[0].v']);
  assert.equal(C.validateJsonSchema({ $ref: '#' }, 5).valid, true); // terminates
  assert.equal(C.validateJsonSchema({ anyOf: [{ $ref: '#' }] }, 5).valid, true);
  assert.equal(C.validateJsonSchema({ definitions: { a: { $id: '#pos', minimum: 0 } }, $ref: '#pos' }, -1).valid, false);
  assert.equal(C.validateJsonSchema({ definitions: { 'a/b': { type: 'string' } }, $ref: '#/definitions/a~1b' }, 1).valid, false);
  const bad = C.validateJsonSchema({ $ref: '#/definitions/nope' }, 5);
  assert.equal(bad.valid, false);
  assert.match(bad.schemaProblems[0].message, /cannot be resolved/);
  assert.match(C.validateJsonSchema({ $ref: 'https://example.com/s.json' }, 1).schemaProblems[0].message, /external \$ref/);
  assert.match(C.validateJsonSchema({ type: 'strng' }, 'x').schemaProblems[0].message, /unknown type "strng"/);
  assert.match(C.validateJsonSchema({ pattern: '(' }, 'x').schemaProblems[0].message, /not a valid regular expression/);
  assert.deepEqual(C.validateJsonSchema({ format: 'phone' }, '1').unknownFormats, ['phone']);
  const quoted = C.validateJsonSchema({ properties: { 'a b': { items: { type: 'string' } } } }, { 'a b': ['x', 1] });
  assert.equal(quoted.errors[0].path, '$["a b"][1]');
});

test('validateJsonSchema: formats', () => {
  const check = (format, value) => C.validateJsonSchema({ format }, value).valid;
  assert.equal(check('date', '2024-02-29'), true);
  assert.equal(check('date', '2023-02-29'), false);
  assert.equal(check('date-time', '2024-05-01T23:59:60.5+05:30'), true);
  assert.equal(check('date-time', '2024-05-01T25:00:00Z'), false);
  assert.equal(check('time', '12:30:00Z'), true);
  assert.equal(check('time', '12:30:00'), false);
  assert.equal(check('email', 'a.b+c@sub.example.co'), true);
  assert.equal(check('email', 'nope@'), false);
  assert.equal(check('ipv4', '10.0.0.1'), true);
  assert.equal(check('ipv4', '256.1.1.1'), false);
  assert.equal(check('ipv6', '2001:db8::1'), true);
  assert.equal(check('ipv6', '::ffff:192.168.1.1'), true);
  assert.equal(check('ipv6', '1::2::3'), false);
  assert.equal(check('uri', 'https://example.com/a?b'), true);
  assert.equal(check('uri', 'example.com'), false);
  assert.equal(check('uuid', '123e4567-e89b-42d3-a456-426614174000'), true);
  assert.equal(check('hostname', '-bad-.com'), false);
  assert.equal(check('json-pointer', '/a/b~1c'), true);
  assert.equal(check('date', 5), true); // formats only apply to strings
});

test('jsonErrorPosition: line and column from JSON.parse errors', () => {
  const text = '{\n"a": 1,\n}';
  let err;
  try { JSON.parse(text); } catch (e) { err = e; }
  assert.deepEqual(C.jsonErrorPosition(text, err), { line: 3, column: 1 });
  assert.deepEqual(C.jsonErrorPosition(text, new SyntaxError('Unexpected token } in JSON at position 10')), { line: 3, column: 1 });
  assert.equal(C.jsonErrorMessage(text, new SyntaxError('Unexpected token } in JSON at position 10')), 'line 3, column 1: Unexpected token }');
  assert.match(C.jsonErrorMessage(text, err), /^line 3, column 1: [^(]+$/);
});

// ------------------------------------------------------------------ YAML
test('parseYaml: maps, lists, scalars with types, comments', () => {
  assert.deepEqual(C.parseYaml('name: My App\nport: 8080\ndebug: true\nratio: 0.5\nnothing: ~\nempty:\nver: "1.10"\nyes: yes\nhex: 0x1F\noct: 0o17\nexp: 1.5e3\ndate: 2024-05-01\n'),
    { name: 'My App', port: 8080, debug: true, ratio: 0.5, nothing: null, empty: null, ver: '1.10', yes: 'yes', hex: 31, oct: 15, exp: 1500, date: '2024-05-01' });
  assert.deepEqual(C.parseYaml('server:\n  host: localhost\n  ports:\n    - 80\n    - 443\n'), { server: { host: 'localhost', ports: [80, 443] } });
  assert.deepEqual(C.parseYaml('key:\n- a\n- b\nother: 1\n'), { key: ['a', 'b'], other: 1 });
  assert.deepEqual(C.parseYaml('- name: x\n  age: 3\n- name: y\n'), [{ name: 'x', age: 3 }, { name: 'y' }]);
  assert.deepEqual(C.parseYaml('- - a\n  - b\n- - c\n'), [['a', 'b'], ['c']]);
  assert.deepEqual(C.parseYaml('# top\na: 1 # one\nb: "x # kept" # c\nc: a#b\n'), { a: 1, b: 'x # kept', c: 'a#b' });
  assert.deepEqual(C.parseYaml('url: http://example.com:8080/p?x=1\ntime: 12:30\n'), { url: 'http://example.com:8080/p?x=1', time: '12:30' });
  assert.deepEqual(C.parseYaml('desc: this is\n  a long\n  value\nnext: ok\n'), { desc: 'this is a long value', next: 'ok' });
  assert.deepEqual(C.parseYaml('"a b": 1\n\'c: d\': 2\n'), { 'a b': 1, 'c: d': 2 });
  assert.equal(C.parseYaml('# only a comment\n'), null);
  assert.equal(C.parseYaml('hello world\n'), 'hello world');
  assert.deepEqual(C.parseYaml('a: 1\r\nb:\r\n  - x\r\n'), { a: 1, b: ['x'] });
});

test('parseYaml: quoted strings, block scalars and flow collections', () => {
  assert.deepEqual(C.parseYaml("s1: 'it''s'\ns2: \"tab\\there \\u00e9 \\x41\"\ns3: \"multi\n  line\"\n"), { s1: "it's", s2: 'tab\there é A', s3: 'multi line' });
  assert.deepEqual(C.parseYaml('text: |\n  line 1\n  line 2\n\n  line 4\nnext: 1\n'), { text: 'line 1\nline 2\n\nline 4\n', next: 1 });
  assert.deepEqual(C.parseYaml('a: |-\n  x\n\nb: |+\n  y\n\nc: >-\n  z\n  w\n'), { a: 'x', b: 'y\n\n', c: 'z w' });
  // YAML 1.2 spec example 8.10 (folded scalar with more-indented lines)
  assert.equal(C.parseYaml('>\n\n folded\n line\n\n next\n line\n   * bullet\n\n   * list\n   * lines\n\n last\n line\n\n# Comment\n'),
    '\nfolded line\nnext line\n  * bullet\n\n  * list\n  * lines\n\nlast line\n');
  assert.deepEqual(C.parseYaml('a: {x: 1, y: [1, 2, {z: null}], "q k": \'v\'}\nb: [ ]\nc: { }\n'), { a: { x: 1, y: [1, 2, { z: null }], 'q k': 'v' }, b: [], c: {} });
  assert.deepEqual(C.parseYaml('list: [\n  one,\n  two, # c\n  three\n]\n'), { list: ['one', 'two', 'three'] });
});

test('parseYaml: block scalar chomping at the end of the input (matches PyYAML)', () => {
  const cases = [
    ['d: >+\n  y\n\n', 'y\n\n'], ['d: |+\n  y\n', 'y\n'], ['d: |+\n  y', 'y'], ['d: |\n  y', 'y'],
    ['d: |\n  y\n\n\n', 'y\n'], ['d: |+\n\n', '\n'], ['d: |\n', ''], ['d: >+\n  a\n  b\n\n\n', 'a b\n\n\n'],
    ['d: |-\n  y\n\n', 'y'], ['d: |+\r\n  y\r\n\r\n', 'y\n\n']
  ];
  for (const [src, want] of cases) assert.equal(C.parseYaml(src).d, want, JSON.stringify(src));
  assert.deepEqual(C.parseYaml('d: |+\n  y\n\ne: 1'), { d: 'y\n\n', e: 1 });
});

test('parseYaml: anchors, aliases, merge keys, tags, documents', () => {
  assert.deepEqual(C.parseYaml('base: &b\n  x: 1\n  y: 2\nderived:\n  <<: *b\n  y: 3\nlist: [*b]\n'),
    { base: { x: 1, y: 2 }, derived: { x: 1, y: 3 }, list: [{ x: 1, y: 2 }] });
  assert.deepEqual(C.parseYaml('a: &a {p: 1}\nb: &b {q: 2}\nc:\n  <<: [*a, *b]\n  r: 3\n').c, { p: 1, q: 2, r: 3 });
  assert.deepEqual(C.parseYaml('a: !!str 123\nb: !!int "42"\nc: !Ref MyBucket\n'), { a: '123', b: 42, c: 'MyBucket' });
  assert.deepEqual(C.parseYaml('---\na: 1\n---\nb: 2\n...\n'), [{ a: 1 }, { b: 2 }]);
  const gh = C.parseYaml('on:\n  push:\n    branches: [ main ]\njobs:\n  test:\n    steps:\n      - uses: actions/checkout@v4\n      - run: |\n          npm ci\n          npm test\n');
  assert.deepEqual(gh, { on: { push: { branches: ['main'] } }, jobs: { test: { steps: [{ uses: 'actions/checkout@v4' }, { run: 'npm ci\nnpm test\n' }] } } });
  const proto = C.parseYaml('__proto__: {polluted: true}\n');
  assert.equal({}.polluted, undefined);
  assert.deepEqual(Object.keys(proto), ['__proto__']);
});

test('parseYaml: errors name the line', () => {
  const errs = {
    'a:\n\tb: 1\n': /Line 2: Tabs/,
    'a: 1\na: 2\n': /Line 2: Duplicate key "a"/,
    'title: Hello: World\n': /Line 1: .*quotes/,
    'a: "abc\n': /never closed/,
    'a: [1, 2\n': /Unclosed \[/,
    'a: *nope\n': /Unknown alias \*nope/,
    'a: - x\n': /own line/,
    'a:\n  b: 1\n   c: 2\n': /Line 3/,
  };
  for (const [src, re] of Object.entries(errs)) assert.throws(() => C.parseYaml(src), re, JSON.stringify(src));
  const bomb = 'a: &a [x,x,x,x,x,x,x,x,x,x]\nb: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a,*a]\nc: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b,*b]\nd: &d [*c,*c,*c,*c,*c,*c,*c,*c,*c,*c]\ne: &e [*d,*d,*d,*d,*d,*d,*d,*d,*d,*d]\nf: &f [*e,*e,*e,*e,*e,*e,*e,*e,*e,*e]\ng: [*f,*f,*f,*f,*f,*f,*f,*f,*f,*f]\n';
  assert.throws(() => C.parseYaml(bomb), /too much/);
});

test('toYaml: output parses back to the same JSON', () => {
  const samples = [
    { name: 'My App', port: 8080, debug: true, none: null, ver: '1.10', yes: 'yes', num: '42', empty: '', sp: ' lead', colon: 'a: b', hash: 'x #y', dash: '-x' },
    { list: [1, 'two', { a: 1, b: [true, false] }, [], {}], nested: { deep: { deeper: [[1, 2], [3]] } } },
    { text: 'line 1\nline 2\n', text2: 'no newline\nend', text3: 'trailing\n\n', lead: '\n  indented', tab: 'a\tb', uni: 'José 😀', quote: 'say "hi"' },
    [{ name: 'x', tags: ['a', 'b'] }, { name: 'y' }], 'just a string', 42, null, [], {},
    { 'key with: colon': 1, '#hash': 2, true: 3, '': 4, 'multi\nline key': 5 },
  ];
  for (const s of samples) assert.deepEqual(C.parseYaml(C.toYaml(s)), s, JSON.stringify(s));
  assert.equal(C.toYaml({ a: [1, 2], b: { c: 'x' } }), 'a:\n  - 1\n  - 2\nb:\n  c: x\n');
  assert.equal(C.toYaml({ s: 'two\nlines' }), 's: |-\n  two\n  lines\n');
});

// ------------------------------------------------------------- XML / UA
function el(name, attrs, kids) { return { nodeType: 1, nodeName: name, attributes: Object.entries(attrs || {}).map(([k, v]) => ({ name: k, value: v })), childNodes: kids || [] }; }
function txt(v) { return { nodeType: 3, nodeValue: v }; }

test('xmlToJson: keeps attributes (also on text-only elements), arrays for repeats', () => {
  const doc = { nodeType: 9, documentElement: el('catalog', { xmlns: 'urn:x' }, [txt('\n  '),
    el('book', { id: 'b1' }, [el('title', {}, [txt('XML Guide')]), el('price', { currency: 'USD' }, [txt('10.50')]), el('tag', {}, [txt('a')]), el('tag', {}, [txt('b')]), el('empty')]),
    el('book', { id: 'b2' }, [el('title', {}, [txt(' Second ')]), txt('mixed text')])]) };
  assert.deepEqual(C.xmlToJson(doc), { catalog: { '@attributes': { xmlns: 'urn:x' }, book: [
    { '@attributes': { id: 'b1' }, title: 'XML Guide', price: { '@attributes': { currency: 'USD' }, '#text': '10.50' }, tag: ['a', 'b'], empty: '' },
    { '@attributes': { id: 'b2' }, title: 'Second', '#text': 'mixed text' }] } });
  const typed = C.xmlToJson(doc, { keepRoot: false, coerce: true });
  assert.equal(typed.book[0].price['#text'], 10.5);
  assert.ok(!('catalog' in typed));
});

test('parseUserAgent: browsers, versions, OS and devices', () => {
  const cases = [
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.2210.91', 'Microsoft Edge', '120.0.2210.91', 'Windows', '10 or 11', 'desktop'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36 OPR/105.0.0.0', 'Opera', '105.0.0.0', 'Windows', '10 or 11', 'desktop'],
    ['Mozilla/5.0 (Linux; Android 13; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0.0.0 Mobile Safari/537.36', 'Samsung Internet', '23.0', 'Android', '13', 'mobile'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0', 'Firefox', '121.0', 'Windows', '10 or 11', 'desktop'],
    ['Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0', 'Firefox', '121.0', 'Linux', 'Ubuntu', 'desktop'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36', 'Chrome', '120.0.0.0', 'Windows', '10 or 11', 'desktop'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15', 'Safari', '17.2', 'macOS', '10.15.7', 'desktop'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1', 'Mobile Safari', '17.2', 'iOS', '17.2', 'mobile'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1', 'Chrome', '120.0.6099.119', 'iOS', '17.2', 'mobile'],
    ['Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1', 'Mobile Safari', '16.6', 'iPadOS', '16.6', 'tablet'],
    ['Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.144 Mobile Safari/537.36', 'Chrome', '120.0.6099.144', 'Android', '14', 'mobile'],
    ['Mozilla/5.0 (Windows NT 6.1; WOW64; Trident/7.0; rv:11.0) like Gecko', 'Internet Explorer', '11.0', 'Windows', '7', 'desktop'],
    ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'Googlebot', '2.1', '', '', 'bot'],
    ['Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36', 'Chrome', '120.0.0.0', 'ChromeOS', '14541.0.0', 'desktop'],
    ['curl/8.4.0', 'curl', '8.4.0', '', '', 'script or command-line tool'],
  ];
  for (const [ua, b, bv, os, osv, type] of cases) {
    const r = C.parseUserAgent(ua);
    assert.deepEqual([r.browser.name, r.browser.version, r.os.name, r.os.version, r.device.type], [b, bv, os, osv, type], ua);
  }
  const s = C.parseUserAgent('Mozilla/5.0 (Linux; Android 13; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0.0.0 Mobile Safari/537.36');
  assert.deepEqual([s.device.vendor, s.device.model, s.engine.name], ['Samsung', 'SM-S911B', 'Blink']);
  const reduced = C.parseUserAgent('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36');
  assert.equal(reduced.device.model, '');
  assert.ok(reduced.notes.some((n) => /reduced user agent/.test(n)));
  assert.equal(C.parseUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0').engine.name, 'Gecko');
});

// ----------------------------------------------------- JS encoder / SQL / HTML
test('encodeJs: every mode runs exactly like the original code', () => {
  const code = 'var out = []; function greet(n) { return "Olá, " + n + "! 😀 \\"q\\"\\n"; }\nout.push(greet("José"), 6 * 7, `t${1 + 1}`, /a\\/b/.source);\n// comment\u2028done = true;';
  const reference = vm.createContext({});
  vm.runInContext(code, reference);
  for (const mode of ['hex', 'charcodes', 'base64']) {
    const encoded = C.encodeJs(code, mode);
    assert.ok(!encoded.includes('José') && !encoded.includes('greet'), mode + ' hides the source');
    const ctx = vm.createContext({ TextDecoder, atob });
    vm.runInContext(encoded, ctx);
    assert.equal(JSON.stringify(ctx.out), JSON.stringify(reference.out), mode);
    assert.equal(ctx.done, true, mode);
    assert.equal(C.decodeJs(encoded), code, mode + ' decodes back');
  }
  assert.equal(C.encodeJs('é€', 'hex'), 'eval("\\xe9\\u20ac");');
});

test('formatSql: clauses, lists, subqueries; strings and comments untouched', () => {
  const out = C.formatSql("select a, count(*) as n from users u left join orders o on o.user_id = u.id where u.active = 1 and o.total between 10 and 20 or u.name like 'select  x, y from z' group by a order by n desc limit 10;");
  assert.equal(out, [
    'SELECT', '  a,', '  count(*) AS n', 'FROM', '  users u', '  LEFT JOIN orders o ON o.user_id = u.id', 'WHERE', '  u.active = 1',
    '  AND o.total BETWEEN 10 AND 20', "  OR u.name LIKE 'select  x, y from z'", 'GROUP BY', '  a', 'ORDER BY', '  n DESC', 'LIMIT 10;'].join('\n'));
  assert.equal(C.formatSql('SELECT * FROM (select id from t) sub'), 'SELECT\n  *\nFROM\n  (\n    SELECT\n      id\n    FROM\n      t\n  ) sub');
  assert.equal(C.formatSql("insert into t (a, b) values (1, 'x, y'), (2, 'it''s')"), "INSERT INTO\n  t (a, b)\nVALUES\n  (1, 'x, y'),\n  (2, 'it''s')");
  assert.equal(C.formatSql('select "Weird  Name", `x` from [dbo].[T] -- note\nwhere c::int = -1', { keywordCase: 'lower', indent: 4 }),
    'select\n    "Weird  Name",\n    `x`\nfrom\n    [dbo].[T] -- note\nwhere\n    c::int = -1');
  const once = C.formatSql('select a,b from t where x=1 and y=2 order by a');
  assert.equal(C.formatSql(once), once);
});

test('minifyHtml / escapeHtml', () => {
  const html = '<!DOCTYPE html>\n<html>\n <head>\n  <title> My  page </title>\n  <script>\n   // keep me\n   var x = 1;\n  </script>\n </head>\n <body>\n  <!-- remove -->\n  <!--[if IE]>keep<![endif]-->\n  <p>Hello   <b>bold</b> <i>italic</i></p>\n  <pre>  keep   this\n  </pre>\n </body>\n</html>\n';
  assert.equal(C.minifyHtml(html), '<!DOCTYPE html><html><head><title>My page</title><script>\n   // keep me\n   var x = 1;\n  </script></head><body><!--[if IE]>keep<![endif]--><p>Hello <b>bold</b> <i>italic</i></p><pre>  keep   this\n  </pre></body></html>');
  assert.equal(C.minifyHtml(html, { removeComments: false, collapseWhitespace: false }), html);
  assert.ok(C.minifyHtml('<p>a</p><!-- x -->', { collapseWhitespace: false }) === '<p>a</p>');
  assert.equal(C.escapeHtml('<a href="x">Tom & Jerry\'s</a>'), '&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/a&gt;');
  assert.equal(C.escapeHtml('é😀<', { nonAscii: true }), '&#233;&#128512;&lt;');
  assert.equal(C.escapeHtml('<&"é😀', { nonAscii: true, numeric: true }), '&#60;&#38;&#34;&#233;&#128512;');
});

// -------------------------------------------------------------- Markdown
test('markdownToHtml: blocks', () => {
  const md = (s, o) => C.markdownToHtml(s, o);
  assert.equal(md('# Title\n## Sub ##\nSetext\n======\nAnother\n---'), '<h1>Title</h1>\n<h2>Sub</h2>\n<h1>Setext</h1>\n<h2>Another</h2>');
  assert.equal(md('line one  \nline two\\\nline three'), '<p>line one<br>\nline two<br>\nline three</p>');
  assert.equal(md('- one\n- two\n  - nested\n- three\n\n1. first\n2. second'),
    '<ul>\n<li>one</li>\n<li>two\n<ul>\n<li>nested</li>\n</ul></li>\n<li>three</li>\n</ul>\n<ol>\n<li>first</li>\n<li>second</li>\n</ol>');
  assert.equal(md('- a\n\n- b\n\n  more'), '<ul>\n<li><p>a</p></li>\n<li><p>b</p>\n<p>more</p></li>\n</ul>');
  assert.equal(md('5. five\n6. six'), '<ol start="5">\n<li>five</li>\n<li>six</li>\n</ol>');
  assert.equal(md('- [ ] todo\n- [x] done'), '<ul>\n<li><input type="checkbox" disabled> todo</li>\n<li><input type="checkbox" disabled checked> done</li>\n</ul>');
  assert.equal(md('```js\nconst x = 1 < 2;\n```\n\n    indented'), '<pre><code class="language-js">const x = 1 &lt; 2;\n</code></pre>\n<pre><code>indented\n</code></pre>');
  assert.equal(md('> quoted **text**\n> more\n\nafter'), '<blockquote>\n<p>quoted <strong>text</strong>\nmore</p>\n</blockquote>\n<p>after</p>');
  assert.equal(md('a\n\n***\n\nb'), '<p>a</p>\n<hr>\n<p>b</p>');
  assert.equal(md('| A | B |\n|:--|--:|\n| 1 | x \\| y |'),
    '<table>\n<thead>\n<tr><th style="text-align:left">A</th><th style="text-align:right">B</th></tr>\n</thead>\n<tbody>\n<tr><td style="text-align:left">1</td><td style="text-align:right">x | y</td></tr>\n</tbody>\n</table>');
});

test('markdownToHtml: inline, links and safety', () => {
  const md = (s, o) => C.markdownToHtml(s, o);
  assert.equal(md('**b**, *e*, _e_, ~~d~~, snake_case and `a*b`'), '<p><strong>b</strong>, <em>e</em>, <em>e</em>, <del>d</del>, snake_case and <code>a*b</code></p>');
  assert.equal(md('[x](https://e.com "T") ![i](a.png) <https://x.com> https://bare.io/p.'),
    '<p><a href="https://e.com" title="T">x</a> <img src="a.png" alt="i"> <a href="https://x.com">https://x.com</a> <a href="https://bare.io/p">https://bare.io/p</a>.</p>');
  assert.equal(md('[r][id]\n\n[id]: https://ref.io "R"'), '<p><a href="https://ref.io" title="R">r</a></p>');
  assert.equal(md('[w](https://en.wikipedia.org/wiki/A_(b))'), '<p><a href="https://en.wikipedia.org/wiki/A_(b)">w</a></p>');
  assert.equal(md('[c](javascript:alert(1)) ![d](data:text/html,x)'), '<p><a href="#">c</a> <img src="#" alt="d"></p>');
  assert.equal(md('\\*literal\\* 5 < 6 & 7'), '<p>*literal* 5 &lt; 6 &amp; 7</p>');
  assert.equal(md('a <b>raw</b>'), '<p>a <b>raw</b></p>');
  assert.equal(md('a <b>raw</b>', { keepHtml: false }), '<p>a &lt;b&gt;raw&lt;/b&gt;</p>');
});
