const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const b = require('../scripts/build.js');

const R = (p) => path.join(b.ROOT, p);

test('toCanonicalPath: root, directory index, nested page', () => {
  assert.equal(b.toCanonicalPath(R('index.html')), '/');
  assert.equal(b.toCanonicalPath(R('pages/tools/index.html')), '/pages/tools/');
  assert.equal(b.toCanonicalPath(R('pages/tools/coding/json-formatter.html')), '/pages/tools/coding/json-formatter');
  assert.equal(b.toCanonicalPath(R('about.html')), '/about');
});

test('escapeHtml escapes all five characters', () => {
  assert.equal(b.escapeHtml(`<a href="x">Tom & 'Jerry'</a>`),
    '&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;');
  assert.equal(b.escapeHtml(), '');
  assert.equal(b.escapeHtml(null), '');
  assert.equal(b.escapeHtml(42), '42');
});

test('escapeXml uses &apos;', () => {
  assert.equal(b.escapeXml(`<'&">`), '&lt;&apos;&amp;&quot;&gt;');
  assert.equal(b.escapeXml(undefined), '');
});

test('decodeEntities reverses common entities', () => {
  assert.equal(b.decodeEntities('a &amp; b &lt;c&gt; &quot;q&quot; &#39;s&#x27;&nbsp;!'), `a & b <c> "q" 's' !`);
  assert.equal(b.decodeEntities('&copy; stays'), '&copy; stays');
  assert.equal(b.decodeEntities(b.escapeHtml(`<x a="1">'&'</x>`)), `<x a="1">'&'</x>`);
});
