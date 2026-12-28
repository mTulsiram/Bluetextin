const test = require('node:test');
const assert = require('node:assert/strict');
const { inlineHtml, escapeInlineSource } = require('../scripts/build.js');

const SOURCES = {
  'css/main.css': 'body{color:red}',
  'js/app.js': 'console.log("app")',
  'js/util.js': 'var u=1;',
  'js/tools-handler.js': 'var th=1;',
};
const source = async (kind, name) => {
  const v = SOURCES[`${kind}/${name}`];
  if (v === undefined) throw new Error('missing ' + kind + '/' + name);
  return v;
};

const page = `<html><head>
<link rel="stylesheet" href="/assets/css/main.css">
</head><body>
<p>hi</p>
<script src="/assets/js/app.js" defer></script>
<script src="/assets/js/util.js"></script>
</body></html>`;

test('link stylesheet becomes inline <style data-inline>', async () => {
  const out = await inlineHtml(page, 'pages/x.html', source);
  assert.ok(out.includes('<style data-inline="css/main.css">\nbody{color:red}\n</style>'));
  assert.ok(!/<link[^>]*stylesheet/.test(out));
});

test('script src moves to end of body in original order', async () => {
  const out = await inlineHtml(page, 'pages/x.html', source);
  assert.ok(!/<script[^>]*src=/.test(out));
  const a = out.indexOf('<script data-inline="js/app.js">');
  const u = out.indexOf('<script data-inline="js/util.js">');
  const body = out.indexOf('</body>');
  assert.ok(a > out.indexOf('<p>hi</p>') && a < u && u < body);
  assert.ok(out.slice(u, body).endsWith('</script>\n'));
  assert.ok(!out.includes('tools-handler'));
});

test('tools-handler.js added for coding pages that use app.js', async () => {
  const out = await inlineHtml(page, 'pages/tools/coding/foo.html', source);
  const u = out.indexOf('js/util.js');
  const t = out.indexOf('<script data-inline="js/tools-handler.js">\nvar th=1;\n</script>');
  assert.ok(t > u);
  const noApp = page.replace(/<script src="\/assets\/js\/app.js" defer><\/script>\n/, '');
  assert.ok(!(await inlineHtml(noApp, 'pages/tools/coding/foo.html', source)).includes('tools-handler'));
});

test('second run is idempotent', async () => {
  for (const rel of ['pages/x.html', 'pages/tools/coding/foo.html']) {
    const once = await inlineHtml(page, rel, source);
    assert.equal(await inlineHtml(once, rel, source), once);
  }
});

test('re-run refreshes stale inline blocks', async () => {
  const once = await inlineHtml(page, 'pages/x.html', source);
  const stale = once.replace('body{color:red}', 'old').replace('var u=1;', 'old');
  assert.equal(await inlineHtml(stale, 'pages/x.html', source), once);
});

test('page without </body> gets scripts appended', async () => {
  const out = await inlineHtml('<p>x</p>\n<script src="/assets/js/util.js"></script>\n', 'a.html', source);
  assert.ok(out.endsWith('<script data-inline="js/util.js">\nvar u=1;\n</script>\n'));
});

test('page without shared assets is unchanged', async () => {
  const html = '<html><body><script>var x=1</script></body></html>';
  assert.equal(await inlineHtml(html, 'pages/y.html', source), html);
});

test('escapeInlineSource neutralises closing tags and trims', () => {
  assert.equal(escapeInlineSource('js', '  s="</script>";x="</SCRIPT"  \n'), 's="<\\/script>";x="<\\/script"'); // case-insensitive match, replaced lowercase
  assert.equal(escapeInlineSource('css', 'a{}/*</style>*/'), 'a{}'); // comments are dropped by the CSS compressor
  assert.equal(escapeInlineSource('css', 'a{content:"</style>"}'), 'a{content:"<\\/style>"}');
  assert.equal(escapeInlineSource('css', '</script>'), '</script>');
});

test('escaped JS source cannot close the inline block early', async () => {
  const src = async (k, n) => escapeInlineSource(k, 'document.write("</script>")');
  const out = await inlineHtml('<body>\n<script src="/assets/js/w.js"></script>\n</body>', 'p.html', src);
  assert.equal((out.match(/<\/script>/g) || []).length, 1);
});
