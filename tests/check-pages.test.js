const test = require('node:test');
const assert = require('node:assert/strict');
const { checkHtml } = require('../scripts/check-pages.js');

const F = 'pages/tools/a.html';

test('clean self-contained page has no problems', () => {
  assert.deepEqual(checkHtml(F, '<html><head><style>a{}</style></head><body><script>var x=1</script></body></html>'), []);
});

test('stylesheet link is blocked, with line number', () => {
  const p = checkHtml(F, '<html>\n<link rel="stylesheet" href="/x.css">');
  assert.equal(p.length, 1);
  assert.match(p[0], /^pages\/tools\/a\.html:2: external stylesheet/);
});

test('script src is blocked', () => {
  assert.equal(checkHtml(F, '<script defer src="/x.js"></script>').length, 1);
});

test('/assets/js reference is blocked', () => {
  assert.match(checkHtml(F, 'fetch("/assets/js/app.js")')[0], /shared \/assets/);
});

test('dynamic import from https is blocked; relative import allowed', () => {
  assert.match(checkHtml(F, 'await import("https://esm.sh/x")')[0], /dynamic import/);
  assert.deepEqual(checkHtml(F, 'await import("./local.js")'), []);
});

test('runtime script src from another host is blocked', () => {
  assert.match(checkHtml(F, 's.src = "https://evil.example/x.js";')[0], /runtime <script>/);
});

test('remote stylesheet href is blocked', () => {
  assert.ok(checkHtml(F, '<link href="https://cdn.example/x.css">').some((p) => /another host/.test(p)));
});

test('AdSense is allowed only on index.html and game pages', () => {
  const ad = '<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-1"></script>';
  assert.deepEqual(checkHtml('index.html', ad), []);
  assert.equal(checkHtml(F, ad).length, 1);
  assert.equal(checkHtml('pages/index.html', ad).length, 1);
  assert.deepEqual(checkHtml('pages/games/arcade/snake-canvas.html', ad), []);
  assert.equal(checkHtml('pages/gamesx/a.html', ad).length, 1);
});

test('Razorpay widget allowed on any page', () => {
  assert.deepEqual(checkHtml(F, '<script src="https://cdn.razorpay.com/static/widget/subscription-button.js"></script>'), []);
});

test("home page may use privacy-friendly YouTube embeds and thumbnails", () => {
  const html = [
    '<img src="https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg" loading="lazy" alt="x" width="480" height="360">',
    '<iframe src="https://www.youtube-nocookie.com/embed/abcdefghijk?autoplay=1" title="x"></iframe>',
    'f.src = "https://www.youtube-nocookie.com/embed/" + id + "?autoplay=1";',
    'img.src = "https://i.ytimg.com/vi/" + id + "/hqdefault.jpg";',
  ].join("\n");
  assert.deepStrictEqual(checkHtml("index.html", html), []);
});
