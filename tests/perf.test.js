'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { minifyCss, ADSENSE_TAG, inlineHtml } = require('../scripts/build.js');
const { checkHtml } = require('../scripts/check-pages.js');

test('minifyCss keeps selectors, strings, urls and media queries intact', () => {
  const css = 'a  :hover > b , c{ color : red ; margin: 0 auto;}\n/* x */ @media (min-width: 600px) and (max-width:900px){ .x{content:"a  b ; }";background:url(data:image/svg+xml;utf8,<svg a="1"  b="2"/>)}} .y:not(.z)::after{width:calc( 100% - 10px )}';
  const m = minifyCss(css);
  assert.ok(m.includes('a :hover>b,c{'));
  assert.ok(m.includes('content:"a  b ; }"'));
  assert.ok(m.includes('url(data:image/svg+xml;utf8,<svg a="1"  b="2"/>)'));
  assert.ok(m.includes('@media (min-width:600px) and (max-width:900px)'));
  assert.ok(m.includes('calc( 100% - 10px )'));
  assert.ok(!m.includes('/*'));
});

test('AdSense loader waits for the page to finish loading and passes the page lint on game pages', () => {
  assert.match(ADSENSE_TAG, /addEventListener\("load"/);
  assert.match(ADSENSE_TAG, /setTimeout\(go,2500\)/);
  assert.deepEqual(checkHtml('pages/games/arcade/snake-canvas.html', ADSENSE_TAG), []);
  assert.deepEqual(checkHtml('index.html', ADSENSE_TAG), []);
  assert.equal(checkHtml('pages/tools/math/tip-calculator.html', ADSENSE_TAG).length, 1);
});

test('inlining re-adds exactly one AdSense loader to game pages, and none elsewhere', async () => {
  const src = async () => '';
  const game = '<html><head><title>x</title></head><body></body></html>';
  const once = await inlineHtml(game, 'pages/games/arcade/a.html', src);
  const twice = await inlineHtml(once, 'pages/games/arcade/a.html', src);
  assert.equal((twice.match(/data-bt-adsense/g) || []).length, 1);
  const tool = await inlineHtml(twice, 'pages/tools/math/a.html', src);
  assert.ok(!tool.includes('data-bt-adsense'));
});
