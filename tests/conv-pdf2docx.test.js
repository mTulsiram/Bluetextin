'use strict';
// Tests for assets/js/conv-pdf2docx.js (BTConvPdfDocx). Run: node --test tests/conv-pdf2docx.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const BTPdf = require('../assets/js/pdf-core.js');
require('../assets/js/pdf-fontprog.js');
require('../assets/js/pdf-fonts.js');
require('../assets/js/pdf-image.js');
require('../assets/js/pdf-render.js');
const BTOffice = require('../assets/js/office-core.js');
const BTDocx = require('../assets/js/office-docx.js');
const BTLayout = require('../assets/js/pdf-layout.js');
const Conv = require('../assets/js/conv-pdf2docx.js');

const FIX = path.join(__dirname, 'render', 'fixtures');
const hasFix = (n) => fs.existsSync(path.join(FIX, n));
const opts = (o) => Object.assign({ yieldFn: () => Promise.resolve() }, o);
async function loadFix(n) { return BTPdf.load(new Uint8Array(fs.readFileSync(path.join(FIX, n)))); }
const paras = (m) => m.body.filter((b) => b.type === 'paragraph');
const ptext = (b) => b.runs.map((r) => r.text || '').join('');
const LOREM = 'The quick brown fox jumps over the lazy dog while the sun is setting behind the distant hills and the evening air grows cool. ';

async function makePdf(build, pageOpts) {
  const L = BTLayout.create(Object.assign({ pageSize: 'A4', margins: 72, size: 11 }, pageOpts || {}));
  await build(L);
  const doc = await L.finish();
  return BTPdf.load(await doc.save());
}
// small RGB PNG made by the converter's own encoder
async function samplePng(w, h) {
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; px[i] = x * 255 / w; px[i + 1] = y * 255 / h; px[i + 2] = 128; px[i + 3] = 255; }
  return Conv._internal.encodePng(px, w, h, true);
}

test('encodePng writes a valid PNG that BTPdf can decode', async () => {
  const png = await samplePng(10, 6);
  assert.deepStrictEqual(Array.from(png.slice(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  const size = BTDocx.imageSize(png);
  assert.strictEqual(size.width, 10); assert.strictEqual(size.height, 6);
  const doc = await makePdf((L) => L.addParagraph('x'));
  const img = await doc.embedPng(png);
  assert.strictEqual(img.width, 10);
});

test('structure: headings, paragraphs, lists, alignment, page breaks', async () => {
  const doc = await makePdf(async (L) => {
    L.addParagraph({ runs: [{ text: 'Annual Report', size: 26, bold: true }], spacing: { after: 12 } });
    L.addParagraph({ runs: [{ text: 'Overview', size: 17, bold: true }], spacing: { before: 6, after: 6 } });
    for (let i = 0; i < 3; i++) L.addParagraph({ text: LOREM.repeat(3), spacing: { after: 8 } });
    L.addParagraph({ text: 'Centred line', align: 'center', spacing: { after: 8 } });
    for (const t of ['First point', 'Second point', 'Third point']) L.addParagraph({ text: t, list: { marker: '\u2022', level: 0, format: 'bullet' } });
    for (const t of ['Step one', 'Step two', 'Step three']) L.addParagraph({ text: t, list: { level: 0, format: 'decimal' } });
    L.addParagraph({ runs: [{ text: 'Mixed ' }, { text: 'bold', bold: true }, { text: ' and ' }, { text: 'italic', italic: true }, { text: ' text.' }], spacing: { before: 8 } });
    L.addPageBreak();
    L.addParagraph({ text: 'Second page text. ' + LOREM });
  });
  const r = await Conv.convert(doc, opts());
  assert.strictEqual(r.stats.pages, 2);
  assert.strictEqual(r.stats.scanned, false);
  assert.ok(r.stats.headings >= 2, 'headings ' + r.stats.headings);
  assert.ok(r.stats.lists >= 6, 'lists ' + r.stats.lists);
  const m = await BTDocx.read(r.bytes);
  const ps = paras(m);
  const h1 = ps.find((p) => ptext(p) === 'Annual Report');
  assert.ok(h1 && h1.headingLevel === 1, 'title is Heading 1');
  const h2 = ps.find((p) => ptext(p) === 'Overview');
  assert.ok(h2 && h2.headingLevel >= 1 && h2.headingLevel <= 3 && h2.headingLevel > h1.headingLevel);
  // each body paragraph is one paragraph (lines joined)
  const body = ps.filter((p) => ptext(p).startsWith('The quick brown fox'));
  assert.strictEqual(body.length, 3);
  assert.ok(!/\n/.test(ptext(body[0])));
  assert.ok(ptext(body[0]).length > 300);
  const centre = ps.find((p) => ptext(p) === 'Centred line');
  assert.strictEqual(centre.align, 'center');
  const bullets = ps.filter((p) => p.list && p.list.format === 'bullet');
  assert.deepStrictEqual(bullets.map(ptext), ['First point', 'Second point', 'Third point']);
  const nums = ps.filter((p) => p.list && p.list.format === 'decimal');
  assert.deepStrictEqual(nums.map(ptext), ['Step one', 'Step two', 'Step three']);
  const mixed = ps.find((p) => ptext(p).startsWith('Mixed bold'));
  assert.ok(mixed.runs.some((x) => x.bold && x.text === 'bold') && mixed.runs.some((x) => x.italic && x.text === 'italic'));
  // page break
  const second = ps.find((p) => ptext(p).startsWith('Second page text'));
  assert.ok(second.pageBreakBefore, 'page break before the second page');
  // page frame from the PDF
  assert.ok(Math.abs(m.page.width - 595.28) < 0.5 && Math.abs(m.page.height - 841.89) < 0.5);
  assert.ok(Math.abs(m.page.margins.left - 72) < 3, 'left margin ' + m.page.margins.left);
  assert.ok(r.preview.indexOf('Annual Report') === 0);
});

test('hyphenated line ends are repaired', async () => {
  const doc = await makePdf(async (L) => {
    L.addParagraph({ text: 'We discuss the inter\u00ADnational situa\u00ADtion of the economy and the environ\u00ADment in a long paragraph of words so that the text wraps over several lines in this narrow column ' + LOREM, spacing: { after: 4 } });
  }, { margins: 150 });
  const r = await Conv.convert(doc, opts());
  const m = await BTDocx.read(r.bytes);
  const t = ptext(paras(m)[0]);
  assert.ok(/We discuss the/.test(t));
  assert.ok(!/\u00AD/.test(t));
});

test('simple table detection', async () => {
  const doc = await makePdf(async (L) => {
    L.addParagraph({ text: 'Quarterly numbers follow.', spacing: { after: 10 } });
    L.addTable({
      columns: [150, 100, 100], borders: null,
      rows: [
        { cells: ['Region', 'Q1', 'Q2'] },
        { cells: ['North', '120', '135'] },
        { cells: ['South', '98', '101'] },
        { cells: ['East', '77', '82'] },
      ],
    });
    L.addParagraph({ text: 'End of the table.', spacing: { before: 14 } });
  });
  const r = await Conv.convert(doc, opts());
  assert.strictEqual(r.stats.tables, 1);
  const m = await BTDocx.read(r.bytes);
  const tb = m.body.find((b) => b.type === 'table');
  assert.ok(tb);
  assert.strictEqual(tb.rows.length, 4);
  assert.strictEqual(tb.grid.length, 3);
  const cell = (ri, ci) => tb.rows[ri].cells[ci].blocks.map(ptext).join('');
  assert.strictEqual(cell(0, 0), 'Region'); assert.strictEqual(cell(2, 0), 'South'); assert.strictEqual(cell(3, 2), '82');
  const idx = (f) => m.body.findIndex(f);
  assert.ok(idx((b) => b.type === 'paragraph' && ptext(b) === 'Quarterly numbers follow.') < idx((b) => b.type === 'table'));
  assert.ok(idx((b) => b.type === 'table') < idx((b) => b.type === 'paragraph' && ptext(b) === 'End of the table.'));
});

test('two-column page is read column by column', async () => {
  const left = 'Left column sentence number one flows down the first column and keeps going. ';
  const right = 'Right column sentence number two lives in the second column and also keeps going. ';
  const doc = await makePdf(async (L) => {
    // one text box per column on a fresh page
    L.addParagraph('x');
  });
  const pageH = 841.89;
  const mk = [];
  for (let i = 0; i < 12; i++) mk.push(left + 'L' + i); // distinct lines
  const mkr = [];
  for (let i = 0; i < 12; i++) mkr.push(right + 'R' + i);
  BTLayout.drawTextBox(doc, 0, { x: 54, y: pageH - 60 - 12 * 14, w: 240, h: 12 * 14 + 4, paragraphs: mk.map((t) => ({ text: t.slice(0, 34) + ' ' + t.slice(-3), spacing: { after: 0 } })), size: 10 });
  BTLayout.drawTextBox(doc, 0, { x: 310, y: pageH - 60 - 12 * 14, w: 240, h: 12 * 14 + 4, paragraphs: mkr.map((t) => ({ text: t.slice(0, 34) + ' ' + t.slice(-3), spacing: { after: 0 } })), size: 10 });
  const doc2 = await BTPdf.load(await doc.save());
  const r = await Conv.convert(doc2, opts());
  const m = await BTDocx.read(r.bytes);
  const txt = paras(m).map(ptext).join('\n');
  assert.ok(txt.indexOf('Left column sentence number one flows') < txt.indexOf('Right column sentence number two'));
  // all left text comes before any right text
  const lastLeft = txt.lastIndexOf('Left column'), firstRight = txt.indexOf('Right column');
  assert.ok(lastLeft < firstRight, 'column order ' + lastLeft + ' < ' + firstRight);
});

test('repeated header, footer and page numbers go to the Word header and footer', async () => {
  const doc = await makePdf(async (L) => {
    L.setHeaderFooter({ header: 'ACME Quarterly Report', footer: 'Page {page} of {pages}' });
    for (let p = 0; p < 4; p++) {
      L.addParagraph({ text: 'Section ' + (p + 1) + '. ' + LOREM.repeat(4) });
      if (p < 3) L.addPageBreak();
    }
  });
  const r = await Conv.convert(doc, opts());
  const m = await BTDocx.read(r.bytes);
  const body = paras(m).map(ptext).join('\n');
  assert.ok(!/ACME Quarterly/.test(body), 'header text removed from the body');
  assert.ok(!/Page \d of 4/.test(body), 'footer text removed from the body');
  assert.ok(m.page.header && /ACME Quarterly Report/.test(m.page.header.map(ptext).join('')));
  assert.ok(m.page.footer && /Page \{page\} of \{pages\}/.test(m.page.footer.map(ptext).join('')));
  assert.strictEqual(paras(m).filter((p) => p.pageBreakBefore).length, 3);
});

test('images are placed inline between the paragraphs', async () => {
  const png = await samplePng(60, 40);
  const doc = await makePdf(async (L) => {
    L.addParagraph({ text: 'Before the picture. ' + LOREM, spacing: { after: 10 } });
    const img = await L.doc.embedPng(png);
    L.addImage({ img, width: 180, height: 120, align: 'center', spacing: { after: 10 } });
    L.addParagraph({ text: 'After the picture. ' + LOREM });
  });
  const r = await Conv.convert(doc, opts());
  assert.strictEqual(r.stats.images, 1);
  const m = await BTDocx.read(r.bytes);
  const ps = paras(m);
  const ii = ps.findIndex((p) => p.runs.some((x) => x.image));
  assert.ok(ii > 0 && ii < ps.length - 1);
  assert.ok(/Before the picture/.test(ptext(ps[ii - 1])));
  assert.ok(/After the picture/.test(ptext(ps[ii + 1])));
  const im = ps[ii].runs.find((x) => x.image).image;
  assert.ok(Math.abs(im.width - 180) < 2 && Math.abs(im.height - 120) < 2, im.width + 'x' + im.height);
  assert.strictEqual(ps[ii].align, 'center');
});

test('scanned PDFs (a big picture, no text) are detected', async () => {
  const png = await samplePng(80, 100);
  const doc = await makePdf(async (L) => {
    const img = await L.doc.embedPng(png);
    L.addImage({ img, width: 450, height: 640 });
  }, { margins: 36 });
  const r = await Conv.convert(doc, opts());
  assert.strictEqual(r.stats.scanned, true);
  assert.strictEqual(r.stats.textChars, 0);
  assert.ok(r.warnings.includes('scanned'));
});

test('image mode: every page becomes one full-page picture', async () => {
  const doc = await makePdf(async (L) => {
    L.addParagraph('Page one'); L.addPageBreak(); L.addParagraph('Page two'); L.addPageBreak(); L.addParagraph('Page three');
  });
  const calls = [];
  const png = await samplePng(8, 8);
  const r = await Conv.convert(doc, opts({
    mode: 'image',
    renderPage: async (d, i, size) => { calls.push([i, size.width]); return { bytes: png, mime: 'image/png' }; },
  }));
  assert.strictEqual(calls.length, 3);
  assert.strictEqual(r.stats.images, 3);
  assert.strictEqual(r.stats.pages, 3);
  const m = await BTDocx.read(r.bytes);
  assert.strictEqual(m.page.margins.left, 0); assert.strictEqual(m.page.margins.top, 0);
  const ps = paras(m).filter((p) => p.runs.some((x) => x.image));
  assert.strictEqual(ps.length, 3);
  assert.ok(Math.abs(ps[0].runs.find((x) => x.image).image.width - 595.28 * (839.89 / 841.89)) < 1);
  assert.ok(ps[1].pageBreakBefore && ps[2].pageBreakBefore);
});

test('progress is reported and a cancelled job rejects with CANCELLED', async () => {
  const doc = await makePdf(async (L) => { for (let i = 0; i < 5; i++) { L.addParagraph('Page ' + i); if (i < 4) L.addPageBreak(); } });
  const seen = [];
  await Conv.convert(doc, opts({ onProgress: (d, t) => seen.push([d, t]) }));
  assert.ok(seen.length >= 5);
  assert.deepStrictEqual(seen[seen.length - 1], [10, 10]);
  const sig = { aborted: false };
  await assert.rejects(Conv.convert(doc, opts({ signal: sig, onProgress: (d) => { if (d >= 2) sig.aborted = true; } })), (e) => e.code === 'CANCELLED');
});

test('pages of different sizes become sections', async () => {
  const doc = await makePdf(async (L) => {
    L.addParagraph('Portrait page');
    L.setPage({ width: 842, height: 595, margins: 72 });
    L.addParagraph('Landscape page');
  });
  const r = await Conv.convert(doc, opts());
  const m = await BTDocx.read(r.bytes);
  assert.strictEqual(m.sections.length, 2);
  assert.ok(m.sections[1].width > m.sections[1].height);
});

test('real PDFs from the render fixtures convert and re-read', async (t) => {
  for (const n of ['fonts-license-en.pdf', 'google-slides.pdf', 'garageband-ack.pdf']) {
    if (!hasFix(n)) { t.diagnostic('missing fixture ' + n); continue; }
    const doc = await loadFix(n);
    const r = await Conv.convert(doc, opts());
    assert.ok(r.stats.paragraphs > 0 && r.stats.textChars > 50, n);
    assert.strictEqual(r.stats.scanned, false, n);
    const m = await BTDocx.read(r.bytes);
    assert.ok(m.body.length >= r.stats.paragraphs, n);
    // the text of the document survives (lines are joined, nothing important is dropped)
    const words = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length > 3);
    const src = [];
    const RND = require('../assets/js/pdf-render.js');
    for (let i = 0; i < Math.min(doc.pageCount, 3); i++) { const tc = await RND.getTextContent(doc, i); src.push(tc.items.map((x) => x.str).join(' ')); }
    const outSet = new Set(words(m.body.map((b) => (b.type === 'paragraph' ? ptext(b) : '')).join(' ')));
    const srcWords = words(src.join(' '));
    const hit = srcWords.filter((w) => outSet.has(w)).length / Math.max(1, srcWords.length);
    assert.ok(hit > 0.9, n + ' word recall ' + hit);
  }
});

test('a PDF without extractable text gives an empty document, not an error', async (t) => {
  if (!hasFix('applepay.pdf')) return t.skip('fixture missing');
  const doc = await loadFix('applepay.pdf');
  const r = await Conv.convert(doc, opts());
  assert.strictEqual(r.stats.textChars, 0);
  assert.ok(r.bytes.length > 1000);
});

test('pages whose text runs sideways are turned upright, not dropped', { skip: !hasFix('camtasia-eula-en.pdf') }, async () => {
  for (const rot of [90, 180, 270]) {
    const doc = await loadFix('camtasia-eula-en.pdf');
    doc.rotatePages([0, 1], rot);
    const r = await Conv.convert(doc, opts());
    assert.strictEqual(r.stats.rotatedTextItems, 0);
    assert.strictEqual(r.stats.turnedPages, 2);
    assert.strictEqual(r.stats.emptyPages, 0);
    assert.ok(r.stats.textChars > 30000, 'text kept for rotation ' + rot);
  }
});
