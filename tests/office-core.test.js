'use strict';
const test = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const O = require('../assets/js/office-core.js');

test('inflateRaw matches zlib for text, binary, stored and fixed blocks', () => {
  const text = Buffer.from('<w:p><w:r><w:t>Hello hello hello world</w:t></w:r></w:p>'.repeat(500));
  const rnd = Buffer.alloc(70000); for (let i = 0; i < rnd.length; i++) rnd[i] = (i * 2654435761 >>> 13) & 255;
  for (const [data, level] of [[text, 9], [text, 1], [rnd, 6], [rnd, 0], [Buffer.from('a'), 6], [Buffer.alloc(0), 6]]) {
    const z = zlib.deflateRawSync(data, { level });
    assert.deepStrictEqual(Buffer.from(O.inflateRaw(new Uint8Array(z))), data);
  }
  // fixed Huffman block (zlib uses it for short inputs)
  const short = Buffer.from('abcabcabcabcabcabc');
  assert.strictEqual(Buffer.from(O.inflateRaw(zlib.deflateRawSync(short))).toString(), 'abcabcabcabcabcabc');
});

test('zip -> unzip round trip (compressed and stored), UTF-8 names', async () => {
  const entries = [
    { name: '[Content_Types].xml', data: '<?xml version="1.0"?><Types/>' },
    { name: 'word/document.xml', data: '<w:document>' + 'x'.repeat(5000) + '</w:document>' },
    { name: 'word/media/ünï.png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]) },
  ];
  for (const compress of [true, false]) {
    const z = await O.zip(entries, { compress });
    const files = await O.unzip(z);
    assert.strictEqual(files.size, 3);
    assert.strictEqual(O.utf8(files.get('word/document.xml')).length, 'x'.repeat(5000).length + 25);
    assert.deepStrictEqual(Array.from(files.get('word/media/ünï.png')), [0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    assert.strictEqual(O.mime(files.get('word/media/ünï.png')), 'image/png');
  }
  await assert.rejects(O.unzip(new Uint8Array(100)), /ZIP/);
});

test('parseXml: attributes, entities, CDATA, comments, prefixes, whitespace rules', () => {
  const x = O.parseXml('\uFEFF<?xml version="1.0" encoding="UTF-8"?>\n<!-- c --><w:document xmlns:w="u"><w:body>\n  <w:p w:rsidR="00A1"><w:r><w:t xml:space="preserve"> A &amp; B &#x263A; &#65; </w:t></w:r>' +
    '<w:r><w:t>  </w:t></w:r></w:p><x a=\'1\' b="2"/><y><![CDATA[<raw>]]></y></w:body></w:document>');
  const body = O.find(x, 'w:body');
  assert.ok(body);
  assert.strictEqual(O.kids(body).length, 3);
  const ts = O.findAll(x, '*:t');
  assert.strictEqual(ts.length, 2);
  assert.strictEqual(O.text(ts[0]), ' A & B \u263A A ');
  assert.strictEqual(O.text(ts[1]), '  ');
  assert.strictEqual(O.attr(O.find(x, '*:p'), '*:rsidR'), '00A1');
  assert.strictEqual(O.attr(O.find(x, 'x'), 'b'), '2');
  assert.strictEqual(O.text(O.find(x, 'y')), '<raw>');
  assert.strictEqual(O.path(x, 'w:document/w:body/w:p/w:r/w:t'), ts[0]);
  assert.strictEqual(O.esc('a<b>&"c"\u0001'), 'a&lt;b&gt;&amp;&quot;c&quot;');
});

test('rels resolves relative, absolute and external targets', async () => {
  const files = new Map([
    ['word/_rels/document.xml.rels', O.utf8Bytes('<Relationships><Relationship Id="rId1" Type="t/image" Target="media/image1.png"/>' +
      '<Relationship Id="rId2" Type="t/x" Target="../customXml/item1.xml"/><Relationship Id="rId3" Type="t/h" Target="https://example.com/a%20b" TargetMode="External"/>' +
      '<Relationship Id="rId4" Type="t/abs" Target="/word/styles.xml"/></Relationships>')],
  ]);
  const r = O.rels(files, 'word/document.xml');
  assert.strictEqual(r.get('rId1').target, 'word/media/image1.png');
  assert.strictEqual(r.get('rId2').target, 'customXml/item1.xml');
  assert.strictEqual(r.get('rId3').target, 'https://example.com/a%20b');
  assert.strictEqual(r.get('rId3').external, true);
  assert.strictEqual(r.get('rId4').target, 'word/styles.xml');
  assert.deepStrictEqual(O.hexToRgb('FF0000'), [1, 0, 0]);
  assert.strictEqual(O.units.emuToPt(12700), 1);
});
