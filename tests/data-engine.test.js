const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const window = {};
new Function('window', fs.readFileSync(path.join(__dirname, '../assets/js/data-engine.js'), 'utf8'))(window);
const D = window.DataEngine;

test('parseCSV handles quoted commas, doubled quotes and line breaks', () => {
  const rows = D.parseCSV('id,name,note\n1,"Smith, John","He said ""hi""\nthen left"\n2,Asha,\n');
  assert.deepEqual(rows, [['id', 'name', 'note'], ['1', 'Smith, John', 'He said "hi"\nthen left'], ['2', 'Asha', '']]);
});

test('parseCSV: CRLF, blank lines, spaces before quotes, BOM', () => {
  assert.deepEqual(D.parseCSV('\ufeffa, "b, c" ,d\r\n\r\n1,2,3\r\n'), [['a', 'b, c', 'd'], ['1', '2', '3']]);
  assert.deepEqual(D.parseCSV(''), []);
  assert.equal(D.parseCSVDetailed('a,"b\n1,2').unclosedQuote, true);
});

test('detectDelimiter picks the consistent separator', () => {
  assert.equal(D.detectDelimiter('a;b;c\n1;"x;y";3'), ';');
  assert.equal(D.detectDelimiter('a\tb\n1\t2'), '\t');
  assert.equal(D.detectDelimiter('a|b|c\n1|2|3'), '|');
  assert.equal(D.detectDelimiter('a,b\n"1;2",3'), ',');
  assert.equal(D.detectDelimiter('single'), ',');
});

test('csvToJSON keys rows by header, infers types and keeps extra cells', () => {
  const r = D.csvToJSON('name,age,active,zip,big\nJohn,30,true,007,12345678901234567890\n"Doe, Jane",,FALSE,"42",1.5e3,extra', { inferTypes: true });
  assert.deepEqual(r.data, [
    { name: 'John', age: 30, active: true, zip: '007', big: '12345678901234567890' },
    { name: 'Doe, Jane', age: '', active: false, zip: '42', big: 1500, column_6: 'extra' }
  ]);
  assert.deepEqual(D.csvToJSON('a,b\n1,', { inferTypes: true, emptyAsNull: true }).data, [{ a: 1, b: null }]);
  assert.deepEqual(D.csvToJSON('a,b\n1,2', { header: false }).data, [['a', 'b'], ['1', '2']]);
  assert.deepEqual(D.headerNames(['id', '', 'id']), ['id', 'column_2', 'id_2']);
});

test('csvToSqlInsert: NULL for empty cells, escaping and number detection', () => {
  const r = D.csvToSqlInsert("id,name,email,joined,score\n1,O'Brien,ob@x.com,,007\n2,\"\",NULL,2024-01-02,3.5\n3,Zoë,\"a, b\",x,+919876543210", { table: 'users' });
  assert.equal(r.rowCount, 3);
  assert.equal(r.sql, [
    "INSERT INTO users (id, name, email, joined, score) VALUES (1, 'O''Brien', 'ob@x.com', NULL, '007');",
    "INSERT INTO users (id, name, email, joined, score) VALUES (2, '', NULL, '2024-01-02', 3.5);",
    "INSERT INTO users (id, name, email, joined, score) VALUES (3, 'Zoë', 'a, b', 'x', '+919876543210');"
  ].join('\n'));
});

test('csvToSqlInsert: dialect quoting, multi-row batches and short rows', () => {
  assert.equal(D.csvToSqlInsert('id,order,name\n1,2,"x\\y"\n', { table: 'my table', dialect: 'mysql', multiRow: true }).sql,
    "INSERT INTO `my table` (id, `order`, name) VALUES\n  (1, 2, 'x\\\\y');");
  assert.equal(D.csvToSqlInsert('id,name\n1,Zoë\n', { table: 'dbo.users', dialect: 'sqlserver' }).sql, "INSERT INTO dbo.users (id, name) VALUES (1, N'Zoë');");
  assert.equal(D.csvToSqlInsert('id,"first name"\n1\n', { table: 't', dialect: 'postgres' }).sql, 'INSERT INTO t (id, "first name") VALUES (1, NULL);');
  assert.equal(D.csvToSqlInsert('a\n\n', {}).rowCount, 0);
  assert.equal(D.csvToSqlInsert('a,b\n1,,\n', { emptyAs: 'empty' }).sql, "INSERT INTO table_name (a, b) VALUES (1, '');");
});

test('toYAML nests objects and lists of objects with correct indentation', () => {
  const yaml = D.toYAML({ name: 'web', ports: [{ name: 'http', port: 80 }, { name: 'https', port: 443 }], env: { PORT: '8080', DEBUG: 'false' }, tags: ['a', 'b'], empty: {}, none: [], nested: [[1, 2], [3]] });
  assert.equal(yaml, [
    'name: web',
    'ports:',
    '  - name: http',
    '    port: 80',
    '  - name: https',
    '    port: 443',
    'env:',
    '  PORT: "8080"',
    '  DEBUG: "false"',
    'tags:',
    '  - a',
    '  - b',
    'empty: {}',
    'none: []',
    'nested:',
    '  - - 1',
    '    - 2',
    '  - - 3',
    ''
  ].join('\n'));
});

test('toYAML quotes strings that YAML would read as another type', () => {
  for (const s of ['123', '1.5', 'true', 'False', 'no', 'on', 'y', 'null', '~', '', ' lead', 'trail ', 'a: b', 'x #y', '- dash', '#hash', '2024-01-02', '0x1F', '1:30', '.inf', '@at', '"q"']) {
    assert.ok(D.yamlNeedsQuotes(s), 'should quote ' + JSON.stringify(s));
  }
  for (const s of ['hello', 'it\'s ok', 'a:b', 'web-server', 'v1.2.3', 'C#']) assert.ok(!D.yamlNeedsQuotes(s), 'plain ' + s);
  assert.equal(D.toYAML({ s: 'line1\nline2\n', t: 'a\nb', u: '\n' }), 's: |\n  line1\n  line2\nt: |-\n  a\n  b\nu: "\\n"\n');
  assert.equal(D.toYAML(1e21), '1.0e+21\n');
  assert.equal(D.toYAML('plain'), 'plain\n');
  assert.equal(D.toYAML({ '1': 'x', 'a b': 1 }), '"1": x\na b: 1\n');
});

test('anonymize masks emails, phones, IPs, cards and titled names but not dates or IDs', () => {
  const r = D.anonymize('Mail john.doe@example.com or call +1 (555) 123-4567, 555-123-4567 or 9876543210 on 2024-01-15 at 10:30. ' +
    'Ref 12345678901234, INV-2024-000123. Server 192.168.1.10, ::1 and fe80::1ff:fe23:4567:890a; version 1.2.3.4.5; ' +
    'time 10:30:45; MAC 00:1A:2B:3C:4D:5E. Card 4111 1111 1111 1111. Mr. Smith met Dr. A. P. J. Abdul Kalam and Mrs O\'Brien. ' +
    'Sri Lanka. Price 3.14159. Pop 1,234,567. Dates 15.01.2024 and 01/15/2024. French 01 23 45 67 89. India +91 98765 43210.', { names: true });
  assert.equal(r.text, 'Mail [EMAIL] or call [PHONE], [PHONE] or [PHONE] on 2024-01-15 at 10:30. ' +
    'Ref 12345678901234, INV-2024-000123. Server [IP_ADDR], [IP_ADDR] and [IP_ADDR]; version 1.2.3.4.5; ' +
    'time 10:30:45; MAC 00:1A:2B:3C:4D:5E. Card [CARD]. Mr. [NAME] met Dr. [NAME] and Mrs [NAME]. ' +
    'Sri Lanka. Price 3.14159. Pop 1,234,567. Dates 15.01.2024 and 01/15/2024. French [PHONE]. India [PHONE].');
  assert.deepEqual(r.counts, { EMAIL: 1, IP_ADDR: 3, CARD: 1, PHONE: 5, NAME: 3 });
});

test('anonymize keeps spacing, numbers tokens and masks custom terms', () => {
  assert.equal(D.anonymize('call 9876543210 now').text, 'call [PHONE] now');
  assert.equal(D.anonymize('a@b.com and A@B.com and c@d.org', { numbered: true }).text, '[EMAIL_1] and [EMAIL_1] and [EMAIL_2]');
  assert.equal(D.anonymize('Asha met asha and ASHA at Acme Corp.', { terms: ['Asha', 'Acme Corp'], numbered: true }).text, '[REDACTED_1] met [REDACTED_1] and [REDACTED_1] at [REDACTED_2].');
  assert.equal(D.anonymize('Mr. Smith', { names: false }).text, 'Mr. Smith');
  assert.ok(D.luhn('4111111111111111'));
  assert.ok(!D.luhn('4111111111111112'));
  assert.ok(D.isLikelyPhone('+44 20 7946 0958'));
  assert.ok(!D.isLikelyPhone('2024-01-15'));
  assert.ok(!D.isLikelyPhone('1234567'));
});

test('hex helpers: parseHex, createHexDump with offsets, file signatures', () => {
  assert.deepEqual(Array.from(D.parseHex('0x48, 0x65 6c\\x6c 6F').bytes), [72, 101, 108, 108, 111]);
  assert.ok(D.parseHex('abc').error);
  assert.ok(D.parseHex('zz').error);
  assert.ok(D.looksLikeHex('48 65'));
  assert.ok(!D.looksLikeHex('hello'));
  const bytes = new TextEncoder().encode('Hello, World! This is a hex dump test.');
  assert.equal(D.createHexDump(bytes.buffer),
    '00000000  48 65 6c 6c 6f 2c 20 57 6f 72 6c 64 21 20 54 68   |Hello, World! Th|\n' +
    '00000010  69 73 20 69 73 20 61 20 68 65 78 20 64 75 6d 70   |is is a hex dump|\n' +
    '00000020  20 74 65 73 74 2e                                 | test.|\n');
  assert.equal(D.createHexDump(new Uint8Array([0, 255]), { base: 0x100000 }), '00100000  ' + '00 ff '.padEnd(48, ' ') + '  |..|\n');
  assert.equal(D.createHexDump(new Uint8Array(0)), '');
  assert.equal(D.detectFileType([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'PNG image');
  assert.equal(D.detectFileType(new TextEncoder().encode('%PDF-1.7')), 'PDF document');
  assert.equal(D.detectFileType([0x50, 0x4b, 0x03, 0x04]).indexOf('ZIP'), 0);
  assert.equal(D.detectFileType(new TextEncoder().encode('hello')), null);
});

test('review fixes: stacked titles, grouped amounts and a bare "=" in YAML', () => {
  assert.equal(D.anonymize('Lt. Col. Rao and Mr. Smith', { names: true }).text, 'Lt. Col. [NAME] and Mr. [NAME]');
  assert.equal(D.anonymize('Amount 10 000 000 paid', {}).text, 'Amount 10 000 000 paid');
  assert.equal(D.anonymize('Call +91 98765 43210', {}).text, 'Call [PHONE]');
  assert.equal(D.toYAML(['=']), '- "="\n');
});
