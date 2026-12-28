#!/usr/bin/env node
'use strict';
/*
 * check-text.js - compares BTRender.getTextContent + groupLines with PDFKit's text for every fixture page that has
 * a text reference (fixtures/<name>.p<N>.txt, made by make-fixtures.js). Prints word-level LCS precision/recall/F1.
 *   node tests/render/check-text.js [--only a,b] [--show name:page] [--min 0.9]
 * Exit code 1 when a page's F1 is below --min (default: report only).
 */
const fs = require('fs');
const path = require('path');
const BTPdf = require('../../assets/js/pdf-core.js');
const BTRender = require('../../assets/js/pdf-render.js');
const TextSim = require('./textsim.js');
const FIX = path.join(__dirname, 'fixtures');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i < 0 ? d : args[i + 1]; };
const ONLY = (opt('--only', '') || '').split(',').filter(Boolean), SHOW = opt('--show', ''), MIN = +opt('--min', 0);
(async () => {
  const idx = JSON.parse(fs.readFileSync(path.join(FIX, 'index.json'), 'utf8'));
  let n = 0, sum = 0, fail = 0;
  for (const fx of idx.fixtures) {
    if (ONLY.length && !ONLY.includes(fx.name)) continue;
    const pages = Object.keys(fx.texts || {}).map(Number);
    if (!pages.length) continue;
    const doc = await BTPdf.load(new Uint8Array(fs.readFileSync(path.join(FIX, fx.file))), fx.password ? { password: fx.password } : undefined);
    for (const p of pages) {
      const ref = fs.readFileSync(path.join(FIX, fx.texts[p]), 'utf8');
      const t0 = Date.now();
      const tc = await BTRender.getTextContent(doc, p - 1);
      const mine = BTRender.groupLines(tc.items).map((l) => l.text).join('\n');
      const c = TextSim.compare(mine, ref);
      n++; sum += c.f1; if (c.f1 < MIN) fail++;
      console.log(`${(fx.name + ' p' + p).padEnd(28)} F1 ${(100 * c.f1).toFixed(1).padStart(5)}  P ${(100 * c.precision).toFixed(1).padStart(5)}  R ${(100 * c.recall).toFixed(1).padStart(5)}  bag ${(100 * c.bag).toFixed(1).padStart(5)}  words ${c.mine}/${c.ref}  ${Date.now() - t0} ms`);
      if (SHOW === fx.name + ':' + p) { console.log('--- mine ---\n' + mine + '\n--- PDFKit ---\n' + ref); }
    }
  }
  console.log(`${n} pages, mean F1 ${(100 * sum / Math.max(1, n)).toFixed(2)}%`);
  if (fail) process.exit(1);
})().catch((e) => { console.error(e); process.exit(2); });
