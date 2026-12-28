'use strict';
const test = require('node:test');
const assert = require('node:assert');
const L = require('../scripts/locales.js');

const PAGE = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="description" content="Split a PDF."><title>Split PDF | BlueTEXT.in</title>
<style>.a{color:red}</style></head><body><!-- HEADER_START --><nav>Home</nav><!-- HEADER_END -->
<main><h1 class="x">Split PDF</h1><p>Pick <strong>pages</strong> to keep.</p>
<label id="drop"><svg viewBox="0 0 1 1"><path d="M0 0"/></svg> Choose a file</label>
<button title="Don't wait" aria-label='Start "now"'>Start</button><select><option>All pages</option></select>
<ul><li><a href="/pages/tools/pdf/merge-pdf">Merge PDF</a></li></ul>
<div>Loose text here</div></main>
<script>(function(){ 'use strict'; var s = document.querySelector('input[name="m"]:checked');
  say('Pages start at 1.'); say("It's done: " + n + ' files'); var re = /it's/g; var t = \`Total \${n}\`; })();</script>
<script data-inline="js/app.js">say('engine text must not change');</script></body></html>`;

test('extract finds units, text nodes, attributes and UI strings only', () => {
  const sk = L.extract(PAGE);
  assert.strictEqual(sk.title, 'Split PDF');
  assert.ok(sk.html['Pick <strong>pages</strong> to keep.']);
  assert.ok(sk.html['⟦0⟧ Choose a file']);
  assert.ok(sk.html['All pages']);
  assert.ok(sk.html['Loose text here']);
  assert.ok(sk.attr["Don't wait"] && sk.attr['Start "now"']);
  assert.deepStrictEqual(Object.keys(sk.js).sort(), ["It's done: ", 'Pages start at 1.', ' files'].sort());
  assert.ok(!sk.html['Home'], 'header region is protected');
});

test('translate replaces text, keeps icons, scripts stay valid, engine blocks untouched', () => {
  const tr = L.translate(PAGE, {
    title: 'Dividir PDF', description: 'Divide un PDF.',
    html: { 'Split PDF': 'Dividir PDF', 'Pick <strong>pages</strong> to keep.': 'Elige las <strong>páginas</strong>.', '⟦0⟧ Choose a file': '⟦0⟧ Elige un archivo', 'Start': 'Empezar', 'All pages': 'Todas', 'Loose text here': 'Texto suelto' },
    attr: { "Don't wait": "No 'esperes'", 'Start "now"': 'Empieza "ya"' },
    js: { 'Pages start at 1.': 'Las páginas empiezan en 1.', "It's done: ": "Listo: 'ok' ", ' files': ' archivos' },
  }, 'es', 'pages/tools/pdf/split-pdf.html', []);
  const h = tr.html;
  assert.match(h, /<html lang="es">/);
  assert.match(h, /<title>Dividir PDF \| BlueTEXT.in<\/title>/);
  assert.match(h, /content="Divide un PDF."/);
  assert.match(h, /<h1 class="x">Dividir PDF<\/h1>/);
  assert.match(h, /<label id="drop"><svg viewBox="0 0 1 1"><path d="M0 0"\/><\/svg> Elige un archivo<\/label>/);
  assert.match(h, /title="No 'esperes'"/);
  assert.match(h, /aria-label='Empieza "ya"'/);
  assert.match(h, /<option>Todas<\/option>/);
  assert.match(h, /say\('Las páginas empiezan en 1.'\)/);
  assert.match(h, /say\("Listo: 'ok' " \+ n \+ ' archivos'\)/);
  assert.match(h, /say\('engine text must not change'\)/);
  assert.match(h, /<!-- HEADER_START --><nav>Home<\/nav>/);
  const code = h.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.doesNotThrow(() => new Function('say', 'n', code));
  assert.strictEqual(tr.missing.html.size, 1); // "Merge PDF" link text was not translated
  assert.ok(tr.missing.html.has('<a href="/pages/tools/pdf/merge-pdf">Merge PDF</a>'));
});

test('scanJs leaves regex literals, comments and templates with expressions alone', () => {
  const src = "var a = /'x'/g; // 'comment'\nvar b = 'y' / 2; var c = `t ${a}`; var d = \"q\\\"z\";";
  const seen = [];
  L.scanJs(src, (v) => { seen.push(v); return null; });
  assert.deepStrictEqual(seen, ['y', 'q"z']);
});
