#!/usr/bin/env node
'use strict';
/*
 * make-corpus.js - a larger, unattended comparison set: page 1 of N PDFs picked evenly from a list of PDF paths,
 * copied into tests/render/fixtures/corpus/ (gitignored) with CoreGraphics references (out/btref, built by
 * make-fixtures.js) at the automatic fixture scale. Open the harness with ?index=corpus/index.json.
 *   find /Applications /Library /System/Library -name '*.pdf' > $TMPDIR/pdfs.txt
 *   node tests/render/make-corpus.js $TMPDIR/pdfs.txt [N=300]
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const BTPdf = require('../../assets/js/pdf-core.js');
const DIR = path.join(__dirname, 'fixtures', 'corpus'), BIN = path.join(__dirname, 'out', 'btref');
const list = fs.readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean), N = +process.argv[3] || 300;
function autoScale(w, h) { const m = Math.max(w, h); if (m < 300) return +Math.min(48, 600 / m).toPrecision(2); if (m > 1400) return +(1200 / m).toPrecision(2); return 1; }
(async () => {
  if (!fs.existsSync(BIN)) { console.error('run make-fixtures.js first (it builds out/btref)'); process.exit(1); }
  fs.mkdirSync(DIR, { recursive: true });
  const seen = new Set(), picked = [];
  const step = Math.max(1, list.length / N);
  for (let i = 0; i < list.length && picked.length < N; i += step) {
    const f = list[Math.floor(i)];
    let size = 0; try { size = fs.statSync(f).size; } catch (e) { continue; }
    if (size > 30e6 || seen.has(size + path.basename(f))) continue; // skip huge files and obvious duplicates
    seen.add(size + path.basename(f)); picked.push(f);
  }
  const fixtures = [];
  for (let i = 0; i < picked.length; i++) {
    const src = picked[i], name = 'c' + String(i).padStart(3, '0'), file = name + '.pdf';
    try {
      const bytes = fs.readFileSync(src);
      const doc = await BTPdf.load(new Uint8Array(bytes));
      const p = doc.getPages()[0], scale = autoScale(p.width, p.height);
      fs.writeFileSync(path.join(DIR, file), bytes);
      const png = path.join(DIR, name + '.p1.png');
      execFileSync(BIN, [path.join(DIR, file), '1', String(scale), png], { stdio: 'ignore', timeout: 60000 });
      fixtures.push({ name, file: 'corpus/' + file, source: src, kind: 'corpus', pages: doc.pageCount, scale, refs: fs.existsSync(png) ? { 1: 'corpus/' + name + '.p1.png' } : {} });
    } catch (e) { console.log('skip', src, e.message); }
  }
  fs.writeFileSync(path.join(DIR, 'index.json'), JSON.stringify({ created: new Date().toISOString(), fixtures }, null, 1));
  console.log('wrote', fixtures.length, 'corpus fixtures');
})();
