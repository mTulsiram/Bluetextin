/*
 * pdf-layout.js - BTLayout: dependency-free flow layout engine that turns documents, tables and
 * text boxes into PDF pages with the 12 standard PDF fonts (WinAnsi text). Everything runs in the
 * browser; files never leave it. Plain ES2020, no modules. Exposes window.BTLayout (and
 * module.exports under Node). Built on BTPdf's public API (pdf-core.js), resolved at call time.
 *
 * Units are PDF points (1/72 in). Colours are [r,g,b] 0..1 ([0..255] and '#rrggbb' also accepted).
 *
 * API
 *   const L = BTLayout.create({doc? (PdfDoc, default new), pageWidth=595.28, pageHeight=841.89,
 *       pageSize?: 'A4'|'Letter'|..., orientation?: 'portrait'|'landscape', margins: number|{top,right,bottom,left} = 72,
 *       font='Helvetica' (family or standard name), size=11, color, lineHeight=1.15, align, defaultTab=36,
 *       pageNumberStart=1, suppressSpaceBefore='natural'|'always'|'never' (drop space-before at the top of pages that
 *       start by overflow - Word's behaviour - or on every page, or never), title?, author?, subject?, keywords?, creator?})
 *   L.doc                                PdfDoc being filled (embed images with L.doc.embedJpeg/embedPng/embedRgba)
 *   L.addParagraph(spec)                 spec = string | Paragraph (below)
 *   L.addImage({img | bytes (+mime), width, height (pt; scaled down to fit, aspect kept), align, spacing: {before, after}})
 *   L.addTable(spec)                     Table (below)
 *   L.addPageBreak()   L.addSpacer(h)   L.addRule({width (stroke, 0.75), color, length (pt or fraction), align, spacing})
 *   L.setPage({width, height, size, orientation, margins, headerDistance, footerDistance, header?, footer?})
 *                                        starts a new section on a new page (changes the current one while it is empty)
 *   L.setHeaderFooter({header?, footer?, headerDistance?, footerDistance?})   applies to the current and later sections.
 *       Values: string ('Page {page} of {pages}', centred, 9pt), Paragraph, array of block specs, or
 *       (page, total) => any of those; {page}/{pages} are substituted. Drawn after layout, so the total is known.
 *       Like Word, a header/footer taller than its margin pushes the body away (measured on the section's first pages).
 *   L.add(block)                         generic: block.kind|type = 'paragraph'|'image'|'table'|'pageBreak'|'spacer'|'rule'|'section'
 *                                        (BTDocx blocks are accepted as they are)
 *   await L.finish() -> PdfDoc           lays everything out (call doc.save() afterwards)
 *   L.stats -> {pages, unsupportedChars, unsupportedSamples: string[], warnings: string[]}
 *
 *   BTLayout.drawTextBox(doc, pageIndex, {x, y, w, h, paragraphs, vAlign='top'|'middle'|'bottom', autoFit=false,
 *       minScale=0.25, padding=0, rotate=0 (degrees counter-clockwise about the box centre; pass -rot for PowerPoint's
 *       clockwise rotation), wrap=true, clip=false, fill?, border?: {width, color}, font, size, color, lineHeight=1.0, stats?})
 *       -> {height, overflow, scale, lineCount, unsupportedChars, unsupportedSamples, warnings, error?}
 *       x/y/w/h are displayed-page points, origin bottom-left. Default line spacing in text boxes is 1.0 (single).
 *       Works on any page of any PdfDoc (rotated/cropped pages too); never throws - problems come back in error/warnings.
 *
 *   Office documents -> PDF (models from BTDocx / BTXlsx / BTPptx, or their file bytes: then that reader must be loaded;
 *   reader errors such as err.code 'BAD_ZIP' / 'NOT_DOCX' reject the promise). Each never throws on odd models and
 *   returns {doc: PdfDoc (call doc.save()), stats (pages, unsupportedChars, unsupportedSamples, warnings incl. the reader's)}.
 *   await BTLayout.docxToPdf(modelOrBytes, {doc?, notes=true, footnotes: 'page'|'end', fontMatch?})
 *       sections (page size, margins + gutter, header/footer distances, first-page and even headers, page number restarts;
 *       continuous breaks with the same page frame keep flowing), footnotes at the bottom of their page, endnotes after
 *       the text, tables/lists/images as L.add. Floating objects flow inline; multi-column sections use one column.
 *   await BTLayout.xlsxToPdf(workbookOrBytes, {doc?, sheets: 'visible'|'all'|index|name|[...], gridlines: 'auto'|true|false,
 *       fit: 'auto'|'width'|'page'|'none', orientation: 'sheet'|'portrait'|'landscape'|'auto', paper='A4' (when the sheet has
 *       none), printArea=true, printTitles=true, header?, footer?})
 *       each sheet one section: print area, hidden rows/columns left out, column widths and row heights (hand-set heights
 *       exact), merges, Excel-style overflow of text into empty neighbours, #### for numbers that do not fit, fit-to-page /
 *       scale, rows never split, print-title rows repeated, wide sheets printed down then over (column groups per page).
 *   await BTLayout.pptxToPdf(presOrBytes, {doc?, hidden=false, slides?: [indexes], onSlide?: async (i, n) => false to stop (stats.cancelled)})
 *       one page per slide at slide size: backgrounds (colour, gradient, picture incl. duotone), preset and custom
 *       geometry with fills (solid, gradient shadings, alpha) and outlines (dashes, arrowheads), pictures (crop, rotation,
 *       flips, clipped to their geometry, duotone/grayscale), text boxes (insets, anchoring, rotation, vertical text,
 *       saved autofit scale), tables, simple charts (bar/column/line/area/pie from cached data), groups.
 *   Font matching (fontMatch !== false, default): runs in common Office/system faces (Calibri, Cambria, Aptos, Georgia,
 *   Verdana, ...) are drawn with the standard font horizontally scaled (Tz) to that face's average width (separate factors
 *   for capitals) and laid out with its line height, so breaks match Word much more closely. A single word up to 6% too
 *   wide for its line is condensed instead of split.
 *   Additions to the specs below: Run.footnote: Block[] (drawn at the bottom of the page holding the reference),
 *   list.suffix 'tab'|'space'|'nothing', paragraph.markSize (empty-paragraph height), table.cellMargins (alias of
 *   cellPadding), cell.wrap: false (one line, clipped to the cell), setPage({pageNumberStart}) restarts {page},
 *   header/footer functions receive (page, total, {sectionPage, section, physicalPage}). Interlaced PNGs embed.
 *   BTLayout.fontName(family, bold, italic) -> one of BTPdf.FONTS (sans -> Helvetica, serif -> Times, mono -> Courier)
 *   BTLayout.measure(text, fontName, size=12) -> width in pt (full AFM metrics, incl. Times italics and codes 128-255)
 *   BTLayout.wrapText(text, fontName, size, width) -> string[]       greedy wrapping, same rules as paragraphs
 *   BTLayout.measureParagraphs(paragraphs, width) -> {height, lineCount, width}
 *   BTLayout.lineHeight(fontName, size, multiple=1) -> pt          BTLayout.metrics(fontName) -> {ascent, descent, lineGap, ...}
 *   BTLayout.encode(text) -> {codes: Uint8Array, unsupported, samples}   BTLayout.PAGE_SIZES, BTLayout.FONTS
 *
 * Paragraph: {runs: [Run] (or text), align: 'left'|'center'|'right'|'justify'|'distribute',
 *   indent: {left, right, firstLine, hanging}, spacing: {before, after, line (multiple of single spacing = the font's
 *   ascent + descent + line gap, about 1.15 x size, as in Word and PowerPoint; default 1.15; 115 is read as 1.15)
 *   | lineExact (pt) | lineAtLeast (pt)} (BTDocx form spacing.line + lineRule 'auto'|'exact'|'atLeast' also works),
 *   keepWithNext (alias keepNext), keepLines, pageBreakBefore, widowControl=true, contextualSpacing + style,
 *   list: {marker, level, format?: 'bullet'|'decimal'|'lowerLetter'|'upperLetter'|'lowerRoman'|'upperRoman', font?, size?, color?},
 *   shading: [r,g,b], border: {width, color, space} | {top, right, bottom, left} (consecutive equal borders join),
 *   tabs: [{pos, align: 'left'|'right'|'center'|'decimal', leader: 'dot'|'hyphen'|'underscore'|'middleDot'}], defaultTab,
 *   font/family, size, color, bold, italic (defaults for the runs)}
 * Run: {text, family|font, bold, italic, size=11, color, underline (true|'double'), strike, highlight: [r,g,b],
 *   vertAlign: 'superscript'|'subscript', link: url, caps, charSpacing (pt), tab: true, break: 'line'|'page',
 *   image: img|{bytes, mime}, width, height (inline picture)}.  '\t' = tab, '\n' = line break, U+00AD = soft hyphen.
 * Table: {columns: [pt...] (scaled down to fit; fractions <= 1 allowed), rows: [{cells: [Cell], header?, minHeight?,
 *   height?, heightRule?: 'exact', cantSplit?}], borders: {width, color} | {top,bottom,left,right,insideH,insideV} | null
 *   (default 0.5pt black grid), cellPadding: number|{top,right,bottom,left} (default 2/4), align, indent, width?, spacing,
 *   fit?: 'scale' (a table wider than the column shrinks text and padding uniformly instead of re-wrapping)}
 * Cell: {content: [Paragraph|image|table specs with a 'kind'] (or text), colSpan, rowSpan, fill, vAlign: 'top'|'middle'|'bottom',
 *   borders: {top,right,bottom,left: {width, color}|null}, padding, font/size/color/bold/italic/align (defaults for its text)}
 *   Slots covered by a rowSpan from above are left out of later rows (HTML convention) or given as vMerge: 'continue'
 *   (BTDocx aliases: blocks, gridSpan, vMerge, shading, grid). Header rows repeat on every page; rows split across pages.
 *
 * Text is WinAnsi (the standard fonts' encoding). Typographic equivalents (special spaces, non-breaking hyphens,
 * ligatures, common bullet glyphs) are mapped silently; Latin letters with unsupported accents fall back to the base
 * letter, a few symbols to ASCII ('->', '<='); anything else becomes '?'. Fallbacks and '?' are counted in
 * stats.unsupportedChars (with a few samples) so the UI can warn.
 */
(function (root) {
  'use strict';

  const P = () => (root && root.BTPdf) || require('./pdf-core.js');

  // =====================================================================================
  // small helpers
  // =====================================================================================
  const EPS = 0.01;
  const MAX_PAGES = 20000;
  const NOTE_SEP = 12;   // footnote area: separator line and gap above the first note
  const SQUEEZE = 0.06;  // a single word up to 6% wider than its line is condensed rather than split
  const PAGE_SIZES = {
    A3: [841.89, 1190.55], A4: [595.28, 841.89], A5: [419.53, 595.28], A6: [297.64, 419.53], B5: [498.9, 708.66],
    LETTER: [612, 792], LEGAL: [612, 1008], TABLOID: [792, 1224], LEDGER: [1224, 792], EXECUTIVE: [521.86, 756],
  };

  function fmt(n) {
    if (typeof n !== 'number' || n !== n) return '0';
    if (n > 1e7) n = 1e7; else if (n < -1e7) n = -1e7;
    const r = Math.round(n * 1000) / 1000;
    return r === 0 ? '0' : String(r);
  }
  function num(v, d) {
    if (typeof v === 'string' && v.trim() !== '') v = +v;
    return typeof v === 'number' && isFinite(v) ? v : d;
  }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function newStats() { return { pages: 0, unsupportedChars: 0, unsupportedSamples: [], warnings: [] }; }
  function warn(stats, msg) {
    if (!stats || !stats.warnings) return;
    if (stats.warnings.length < 50 && stats.warnings.indexOf(msg) < 0) stats.warnings.push(msg);
  }

  const NAMED = {
    black: '000000', white: 'ffffff', red: 'ff0000', green: '00ff00', blue: '0000ff', yellow: 'ffff00', cyan: '00ffff',
    magenta: 'ff00ff', gray: '808080', grey: '808080', lightgray: 'c0c0c0', darkgray: '808080', darkblue: '000080',
    darkred: '800000', darkgreen: '008000', darkyellow: '808000', darkcyan: '008080', darkmagenta: '800080', orange: 'ffa500',
  };
  function parseColor(c) {
    if (c == null || c === false || c === '') return null;
    if (typeof c === 'string') {
      let s = c.trim().replace(/^#/, '');
      if (NAMED[s.toLowerCase()]) s = NAMED[s.toLowerCase()];
      if (/^[0-9a-f]{3}$/i.test(s)) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
      if (!/^[0-9a-f]{6}$/i.test(s)) return null;
      const v = parseInt(s, 16);
      return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
    }
    if (typeof c === 'number') { if (!isFinite(c)) return null; const g = clamp(c > 1 ? c / 255 : c, 0, 1); return [g, g, g]; }
    if (Array.isArray(c) || ArrayBuffer.isView(c)) {
      if (c.length === 1) return parseColor(+c[0]);
      if (c.length < 3) return null;
      let a = [+c[0], +c[1], +c[2]];
      if (!a.every((x) => isFinite(x))) return null;
      if (a[0] > 1 || a[1] > 1 || a[2] > 1) a = a.map((x) => x / 255);
      return a.map((x) => clamp(x, 0, 1));
    }
    if (isObj(c) && c.r != null) return parseColor([c.r, c.g, c.b]);
    return null;
  }
  function c3(x) { const r = Math.round(x * 1000) / 1000; return r === 0 ? '0' : String(r); }
  // fill-colour operator for a colour ('0 g' for black)
  function colorOp(c) {
    if (!c) return '0 g';
    const r = c3(c[0]), g = c3(c[1]), b = c3(c[2]);
    return r === g && g === b ? r + ' g' : r + ' ' + g + ' ' + b + ' rg';
  }
  function isImg(x) { return !!x && typeof x === 'object' && typeof x.id === 'number' && typeof x.width === 'number' && typeof x.height === 'number'; }

  // =====================================================================================
  // font metrics (Adobe Core14 AFM advance widths, 1/1000 em, for WinAnsi codes 32..255)
  // =====================================================================================
  const WIDTHS = {
    'Helvetica': [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584,0,556,0,222,556,333,1000,556,556,333,1000,667,333,1000,0,611,0,0,222,222,333,333,350,556,1000,333,1000,500,333,944,0,500,667,278,333,556,556,556,556,260,556,333,737,370,556,584,333,737,333,400,584,333,333,333,556,537,278,333,333,365,556,834,834,834,611,667,667,667,667,667,667,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,500,556,556,556,556,278,278,278,278,556,556,556,556,556,556,556,584,611,556,556,556,556,500,556,500],
    'Helvetica-Bold': [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584,0,556,0,278,556,500,1000,556,556,333,1000,667,333,1000,0,611,0,0,278,278,500,500,350,556,1000,333,1000,556,333,944,0,500,667,278,333,556,556,556,556,280,556,333,737,370,556,584,333,737,333,400,584,333,333,333,611,556,278,333,333,365,556,834,834,834,611,722,722,722,722,722,722,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,556,556,556,556,556,278,278,278,278,611,611,611,611,611,611,611,584,611,611,611,611,611,556,611,556],
    'Times-Roman': [250,333,408,500,500,833,778,180,333,333,500,564,250,333,250,278,500,500,500,500,500,500,500,500,500,500,278,278,564,564,564,444,921,722,667,667,722,611,556,722,722,333,389,722,611,889,722,722,556,722,667,556,611,722,722,944,722,722,611,333,278,333,469,500,333,444,500,444,500,444,333,500,500,278,278,500,278,778,500,500,500,500,333,389,278,500,500,722,500,500,444,480,200,480,541,0,500,0,333,500,444,1000,500,500,333,1000,556,333,889,0,611,0,0,333,333,444,444,350,500,1000,333,980,389,333,722,0,444,722,250,333,500,500,500,500,200,500,333,760,276,500,564,333,760,333,400,564,300,300,333,500,453,250,333,300,310,500,750,750,750,444,722,722,722,722,722,722,889,667,611,611,611,611,333,333,333,333,722,722,722,722,722,722,722,564,722,722,722,722,722,722,556,500,444,444,444,444,444,444,667,444,444,444,444,444,278,278,278,278,500,500,500,500,500,500,500,564,500,500,500,500,500,500,500,500],
    'Times-Bold': [250,333,555,500,500,1000,833,278,333,333,500,570,250,333,250,278,500,500,500,500,500,500,500,500,500,500,333,333,570,570,570,500,930,722,667,722,722,667,611,778,778,389,500,778,667,944,722,778,611,778,722,556,667,722,722,1000,722,722,667,333,278,333,581,500,333,500,556,444,556,444,333,500,556,278,333,556,278,833,556,500,556,556,444,389,333,556,500,722,500,500,444,394,220,394,520,0,500,0,333,500,500,1000,500,500,333,1000,556,333,1000,0,667,0,0,333,333,500,500,350,500,1000,333,1000,389,333,722,0,444,722,250,333,500,500,500,500,220,500,333,747,300,500,570,333,747,333,400,570,300,300,333,556,540,250,333,300,330,500,750,750,750,500,722,722,722,722,722,722,1000,722,667,667,667,667,389,389,389,389,722,722,778,778,778,778,778,570,778,722,722,722,722,722,611,556,500,500,500,500,500,500,722,444,444,444,444,444,278,278,278,278,500,556,500,500,500,500,500,570,500,556,556,556,556,500,556,500],
    'Times-Italic': [250,333,420,500,500,833,778,214,333,333,500,675,250,333,250,278,500,500,500,500,500,500,500,500,500,500,333,333,675,675,675,500,920,611,611,667,722,611,611,722,722,333,444,667,556,833,667,722,611,722,611,500,556,722,611,833,611,556,556,389,278,389,422,500,333,500,500,444,500,444,278,500,500,278,278,444,278,722,500,500,500,500,389,389,278,500,444,667,444,444,389,400,275,400,541,0,500,0,333,500,556,889,500,500,333,1000,500,333,944,0,556,0,0,333,333,556,556,350,500,889,333,980,389,333,667,0,389,556,250,389,500,500,500,500,275,500,333,760,276,500,675,333,760,333,400,675,300,300,333,500,523,250,333,300,310,500,750,750,750,500,611,611,611,611,611,611,889,667,611,611,611,611,333,333,333,333,722,667,722,722,722,722,722,675,722,722,722,722,722,556,611,500,500,500,500,500,500,500,667,444,444,444,444,444,278,278,278,278,500,500,500,500,500,500,500,675,500,500,500,500,500,444,500,444],
    'Times-BoldItalic': [250,389,555,500,500,833,778,278,333,333,500,570,250,333,250,278,500,500,500,500,500,500,500,500,500,500,333,333,570,570,570,500,832,667,667,667,722,667,667,722,778,389,500,667,611,889,722,722,611,722,667,556,611,722,667,889,667,611,611,333,278,333,570,500,333,500,500,444,500,444,333,500,556,278,278,500,278,778,556,500,500,500,389,389,278,556,444,667,500,444,389,348,220,348,570,0,500,0,333,500,500,1000,500,500,333,1000,556,333,944,0,611,0,0,333,333,500,500,350,500,1000,333,1000,389,333,722,0,389,611,250,389,500,500,500,500,220,500,333,747,266,500,606,333,747,333,400,570,300,300,333,576,500,250,333,300,300,500,750,750,750,500,667,667,667,667,667,667,944,667,667,667,667,667,389,389,389,389,722,722,722,722,722,722,722,570,722,722,722,722,722,611,611,500,500,500,500,500,500,500,722,444,444,444,444,444,278,278,278,278,500,556,500,500,500,500,500,570,500,556,556,556,556,444,500,444],
  };
  // [regular, bold, italic, bold italic] per class
  const FAMILIES = {
    sans: ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'],
    serif: ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic'],
    mono: ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique'],
  };
  const FONTS = {};
  (function buildFonts() {
    // ascent, descent, line gap (em; Arial / Times New Roman / Courier New, so single spacing matches Word), strike-out centre
    const VM = { sans: [0.905, 0.212, 0.033, 0.27], serif: [0.891, 0.216, 0.042, 0.24], mono: [0.833, 0.3, 0, 0.23] };
    for (const cls of Object.keys(FAMILIES)) {
      FAMILIES[cls].forEach((name, k) => {
        const bold = (k & 1) === 1, italic = (k & 2) === 2;
        const src = cls === 'mono' ? null : cls === 'sans' ? WIDTHS[bold ? 'Helvetica-Bold' : 'Helvetica'] : WIDTHS[name];
        const w = new Float64Array(256);
        for (let c = 32; c < 256; c++) w[c] = (src ? src[c - 32] : 600) / 1000;
        const m = VM[cls];
        FONTS[name] = { name, w, asc: m[0], desc: m[1], gap: m[2], strike: m[3], cls, bold, italic };
      });
    }
  })();

  const RE_MONO = /mono(?!type)|courier|consol|menlo|monaco|lucida console|lucida sans typewriter|source code|code pro|fira code|inconsolata|cascadia|jetbrains|\bhack\b|ocr[ -]?[ab]\b|typewriter|fixedsys|\bterminal\b|andale|letter gothic|prestige|\bpica\b/;
  const RE_SANS = /\bsans|gothic|grotes|arial|helvet|calibri|verdana|tahoma|segoe|aptos|franklin|futura|avenir|gill|myriad|frutiger|optima|univers|\bdin\b/;
  const RE_SERIF = /serif|times|roman|cambria|georgia|garamond|antiqua|palatino|palladio|baskerville|bodoni|didot|century|bookman|\bbook\b|constantia|minion|caslon|charter|merriweather|playfair|\blora\b|crimson|cormorant|gentium|sabon|plantin|perpetua|rockwell|cochin|hoefler|goudy|calisto|centaur|elephant|high tower|californian|batang|mincho|mingliu|simsun|songti|\bsong\b|kaiti|fangsong|bell mt|cooper|footlight|modern no|lucida bright|lucida fax|engravers|felix|bembo|iowan|new york|athelas|charis|tinos|sylfaen|utopia|joanna|janson|trajan|\bslab|sitka|\bstix|computer modern|latin modern|\bcmr|lmroman|nimbus rom|tex gyre (termes|pagella|schola|bonum)/;
  function classify(fam) {
    const out = { cls: 'sans', bold: false, italic: false };
    if (fam == null) return out;
    const list = String(fam).toLowerCase().split(',');
    let firstSeen = false;
    for (let f of list) {
      f = f.trim().replace(/^["']+|["']+$/g, '').trim();
      if (!f) continue;
      if (!firstSeen) {
        firstSeen = true;
        if (/bold|black|heavy|demi/.test(f)) out.bold = true;
        if (/italic|oblique|kursiv|(^|[-\s])it$/.test(f)) out.italic = true;
      }
      if (RE_MONO.test(f)) { out.cls = 'mono'; return out; }
      if (RE_SANS.test(f)) { out.cls = 'sans'; return out; }
      if (RE_SERIF.test(f)) { out.cls = 'serif'; return out; }
    }
    return out;
  }
  const FN_CACHE = new Map();
  function fontName(family, bold, italic) {
    const key = (family == null ? '' : String(family)) + '\u0000' + (bold ? 1 : 0) + (italic ? 1 : 0);
    let v = FN_CACHE.get(key);
    if (v === undefined) {
      const c = classify(family);
      v = FAMILIES[c.cls][((bold || c.bold) ? 1 : 0) | ((italic || c.italic) ? 2 : 0)];
      if (FN_CACHE.size > 4096) FN_CACHE.clear();
      FN_CACHE.set(key, v);
    }
    return v;
  }
  function fontOf(name) { return FONTS[name] || FONTS[fontName(name)]; }

  // Common Office / system faces drawn with a standard font: advance-width factors vs the standard font they map to
  // [lower-case text, capitals, lower-case bold, capitals bold], then ascent and descent + line gap (em). Widths are
  // frequency-weighted English text averages; the line metrics follow Word's single spacing (the larger of the hhea and
  // OS/2 win line heights). Measured from the fonts that ship with Microsoft Office and macOS. Glyphs are drawn
  // horizontally scaled (Tz) by the run's factor, so line breaks, table cells and text boxes fill up like the real font.
  const FACES = {
    'calibri': [0.929, 0.817, 0.876, 0.825, 0.952, 0.269], 'calibri light': [0.917, 0.808, 0.876, 0.825, 0.952, 0.269],
    'carlito': [0.929, 0.817, 0.876, 0.825, 0.952, 0.269], 'cambria': [1.072, 0.916, 1.083, 0.906, 0.95, 0.222],
    'caladea': [1.072, 0.916, 1.083, 0.906, 0.95, 0.222], 'candara': [0.963, 0.862, 0.903, 0.858, 0.952, 0.269],
    'consolas': [0.916, 0.916, 0.916, 0.916, 0.92, 0.251], 'constantia': [1.088, 0.995, 1.118, 0.975, 0.952, 0.269],
    'corbel': [0.936, 0.887, 0.903, 0.908, 0.952, 0.269], 'aptos': [0.976, 0.884, 0.95, 0.907, 0.939, 0.282],
    'aptos display': [0.976, 0.884, 0.95, 0.907, 0.939, 0.282], 'aptos narrow': [0.896, 0.808, 0.86, 0.812, 0.939, 0.282],
    'arial narrow': [0.82, 0.82, 0.82, 0.82, 0.936, 0.211], 'arial black': [1.153, 1.12, 1.153, 1.12, 1.101, 0.31],
    'verdana': [1.149, 1.033, 1.187, 1.128, 1.005, 0.21], 'tahoma': [1.005, 0.92, 1.059, 1.016, 1, 0.207],
    'trebuchet ms': [1.026, 0.875, 0.988, 0.908, 0.939, 0.222], 'georgia': [1.103, 1.028, 1.208, 1.09, 0.917, 0.219],
    'garamond': [0.966, 1.003, 0.99, 1.01, 0.862, 0.263], 'book antiqua': [1.114, 1.043, 1.077, 1.029, 0.96, 0.282],
    'bookman old style': [1.227, 1.08, 1.233, 1.06, 0.942, 0.232], 'century gothic': [1.106, 0.933, 1.016, 0.913, 1.006, 0.22],
    'century schoolbook': [1.16, 1.103, 1.229, 1.11, 0.986, 0.216], 'century': [1.16, 1.103, 1.229, 1.11, 0.986, 0.216],
    'gill sans mt': [0.922, 0.933, 0.978, 1.065, 0.929, 0.23], 'gill sans': [0.922, 0.933, 0.978, 1.065, 0.929, 0.23],
    'franklin gothic book': [0.957, 0.85, 0.918, 0.875, 0.917, 0.217], 'franklin gothic medium': [0.974, 0.865, 0.918, 0.875, 0.917, 0.217],
    'lucida sans': [1.109, 0.962, 1.089, 1.018, 0.967, 0.211], 'lucida sans unicode': [1.109, 0.962, 1.089, 1.018, 1.097, 0.44],
    'lucida console': [1.004, 1.004, 1.004, 1.004, 0.789, 0.211], 'palatino linotype': [1.114, 1.043, 1.077, 1.027, 1.05, 0.299],
    'palatino': [1.114, 1.043, 1.077, 1.027, 1.05, 0.299], 'comic sans ms': [1.061, 1.041, 1.023, 1.063, 1.102, 0.292],
    'impact': [0.935, 0.74, 0.861, 0.732, 1.009, 0.211], 'rockwell': [1.153, 0.987, 1.154, 1.025, 0.946, 0.229],
    'tw cen mt': [0.902, 0.828, 0.876, 0.851, 0.856, 0.233], 'perpetua': [0.898, 0.881, 1.001, 0.888, 0.82, 0.326],
    'goudy old style': [0.984, 0.987, 0.949, 0.96, 0.895, 0.305], 'news gothic mt': [1.066, 0.97, 1.001, 0.999, 0.983, 0.226],
    'microsoft sans serif': [0.998, 0.997, 0.919, 0.986, 0.922, 0.21], 'helvetica neue': [1.014, 0.971, 0.999, 0.998, 0.952, 0.241],
    'avenir': [1.014, 0.963, 0.998, 1.001, 1, 0.366], 'avenir next': [1.014, 0.963, 0.998, 1.001, 1, 0.366],
    'futura': [1.028, 0.984, 1.137, 1.064, 1.039, 0.289], 'optima': [0.977, 0.95, 0.917, 0.945, 0.919, 0.293], 'menlo': [1, 1, 1, 1, 0.928, 0.236],
  };
  // width factor of a run: lower-case and capital factors mixed by the share of capitals in its text
  function faceScale(face, bold, text) {
    const a = bold ? face[2] : face[0], b = bold ? face[3] : face[1];
    if (a === b) return a;
    let up = 0, lo = 0;
    for (let i = 0, n = Math.min(text.length, 400); i < n; i++) {
      const c = text.charCodeAt(i);
      if (c >= 65 && c <= 90) up++;
      else if ((c >= 97 && c <= 122) || (c >= 48 && c <= 57)) lo++;
      else if (c >= 0xC0 && c < 0x250) { if (c < 0xDF || (c >= 0x100 && (c & 1) === 0)) up++; else lo++; }
    }
    return up ? a + (b - a) * up / (up + lo) : a;
  }
  const FACE_CACHE = new Map();
  function faceOf(fam) {
    if (fam == null || fam === '') return null;
    const key = String(fam);
    let v = FACE_CACHE.get(key);
    if (v !== undefined) return v;
    let f = key.split(',')[0].trim().replace(/^["']+|["']+$/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
    v = FACES[f] || null;
    if (!v) {
      f = f.replace(/[ -](regular|bold|italic|oblique|semibold|demibold|medium|book|roman|normal)\b/g, '').trim();
      v = FACES[f] || null;
    }
    if (FACE_CACHE.size > 4096) FACE_CACHE.clear();
    FACE_CACHE.set(key, v);
    return v;
  }

  // =====================================================================================
  // text encoding (Unicode -> WinAnsi codes; 1..3 and 9/10 are layout markers)
  // =====================================================================================
  const OBJ = 1, SHY = 2, ZWSP = 3, TAB = 9, LF = 10;
  const WIN_EXTRA = new Map([[0x20AC, 0x80], [0x201A, 0x82], [0x0192, 0x83], [0x201E, 0x84], [0x2026, 0x85], [0x2020, 0x86],
    [0x2021, 0x87], [0x02C6, 0x88], [0x2030, 0x89], [0x0160, 0x8A], [0x2039, 0x8B], [0x0152, 0x8C], [0x017D, 0x8E], [0x2018, 0x91],
    [0x2019, 0x92], [0x201C, 0x93], [0x201D, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97], [0x02DC, 0x98], [0x2122, 0x99],
    [0x0161, 0x9A], [0x203A, 0x9B], [0x0153, 0x9C], [0x017E, 0x9E], [0x0178, 0x9F]]);
  const WIN_REV = new Array(256);
  for (let c = 32; c < 127; c++) WIN_REV[c] = String.fromCharCode(c);
  for (let c = 160; c < 256; c++) WIN_REV[c] = String.fromCharCode(c);
  WIN_EXTRA.forEach((code, u) => { WIN_REV[code] = String.fromCharCode(u); });
  function winCode(c) {
    if ((c >= 32 && c < 127) || (c >= 160 && c <= 255)) return c;
    const w = WIN_EXTRA.get(c);
    return w === undefined ? -1 : w;
  }
  // visually equivalent substitutions (not counted as unsupported)
  const EQUIV = new Map();
  function eq(list, to) { for (const u of list) EQUIV.set(u, to); }
  eq([0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2008, 0x2009, 0x200A, 0x205F, 0x3000, 0x1680], ' ');
  eq([0x2007, 0x202F], '\u00A0');
  eq([0x2010, 0x2011, 0x2043, 0x2212, 0xFE63, 0xFF0D], '-');
  eq([0x2012], '\u2013'); eq([0x2015], '\u2014');
  eq([0x2032, 0x02B9], "'"); eq([0x2033, 0x02BA], '"'); eq([0x02BC], '\u2019'); eq([0x201B], '\u2018'); eq([0x201F], '\u201C');
  eq([0x2024], '.'); eq([0x2044, 0x2215], '/'); eq([0x2236], ':'); eq([0x2027, 0x2219, 0x22C5, 0x30FB], '\u00B7'); eq([0x03BC], '\u00B5');
  eq([0x25CF, 0x25AA, 0x25A0, 0x25FC, 0x25FE, 0x2023, 0x25B8, 0x25BA, 0x25B6, 0x2794, 0x27A2, 0x2756, 0x25C6, 0x2B9A,
    0xF0B7, 0xF0A7, 0xF0A8, 0xF06E, 0xF075, 0xF076, 0xF0FC, 0xF0D8, 0xF0E0, 0xF0D7, 0xF0B2, 0xF09F, 0xF0A2], '\u2022');
  eq([0x25E6, 0x25CB, 0x26AC, 0x25A1, 0xF06F, 0xF071], 'o');
  eq([0xFB00], 'ff'); eq([0xFB01], 'fi'); eq([0xFB02], 'fl'); eq([0xFB03], 'ffi'); eq([0xFB04], 'ffl'); eq([0xFB05, 0xFB06], 'st');
  // readable approximations (counted as unsupported)
  const APPROX = new Map([[0x2190, '<-'], [0x2192, '->'], [0x2194, '<->'], [0x21D0, '<='], [0x21D2, '=>'], [0x21D4, '<=>'],
    [0x2264, '<='], [0x2265, '>='], [0x2260, '!='], [0x2248, '~'], [0x2261, '='], [0x221E, 'oo'], [0x2713, 'v'], [0x2714, 'v'],
    [0x2717, 'x'], [0x2718, 'x'], [0x2116, 'No'], [0x2105, 'c/o'], [0x2153, '1/3'], [0x2154, '2/3'], [0x215B, '1/8'],
    [0x0141, 'L'], [0x0142, 'l'], [0x0110, '\u00D0'], [0x0111, 'd'], [0x0131, 'i'], [0x0126, 'H'], [0x0127, 'h'], [0x0166, 'T'],
    [0x0167, 't'], [0x1E9E, 'SS'], [0x0138, 'k'], [0x013F, 'L'], [0x0140, 'l'], [0x014A, 'N'], [0x014B, 'n'], [0x017F, 's'],
    [0x2070, '0'], [0x2074, '4'], [0x2075, '5'], [0x2076, '6'], [0x2077, '7'], [0x2078, '8'], [0x2079, '9'],
    [0x2080, '0'], [0x2081, '1'], [0x2082, '2'], [0x2083, '3'], [0x2084, '4'], [0x2085, '5'], [0x2086, '6'], [0x2087, '7'],
    [0x2088, '8'], [0x2089, '9']]);
  const DECOMP = new Map();
  // 'ā' -> 'a', 'ế' -> 'ê': base letter (plus its first accent when that combination exists in WinAnsi)
  function latinFallback(cp) {
    if (DECOMP.has(cp)) return DECOMP.get(cp);
    let out = null;
    try {
      const d = String.fromCodePoint(cp).normalize('NFD');
      if (d.length > 1) {
        const base = d.charCodeAt(0);
        if (base < 0x250 && /^[\u0300-\u036f]+$/.test(d.slice(1))) {
          const two = (d[0] + d[1]).normalize('NFC');
          if (two.length === 1 && winCode(two.charCodeAt(0)) >= 0) out = two;
          else if (winCode(base) >= 0) out = d[0];
        }
      }
    } catch (e) { out = null; }
    if (DECOMP.size < 5000) DECOMP.set(cp, out);
    return out;
  }
  function ignorable(c) {
    return (c >= 0x200C && c <= 0x200F) || (c >= 0x202A && c <= 0x202E) || (c >= 0x2060 && c <= 0x2064) || (c >= 0x2066 && c <= 0x2069) ||
      c === 0xFEFF || (c >= 0xFE00 && c <= 0xFE0F) || (c >= 0xE0100 && c <= 0xE01EF) || (c >= 0xE0000 && c <= 0xE007F) ||
      c === 0x034F || c === 0x061C || c === 0x180E;
  }
  function noteBad(stats, ch) {
    if (!stats) return;
    stats.unsupportedChars++;
    const s = stats.unsupportedSamples;
    if (s.length < 12 && s.indexOf(ch) < 0) s.push(ch);
  }
  class ByteBuf {
    constructor(n) { this.a = new Uint8Array(n > 16 ? n : 16); this.n = 0; }
    push(c) {
      if (this.n === this.a.length) { const b = new Uint8Array(this.a.length * 2); b.set(this.a); this.a = b; }
      this.a[this.n++] = c;
    }
  }
  const HAS_MARKS = /[\u0300-\u036f]/;
  function encodeInto(str, buf, stats) {
    if (HAS_MARKS.test(str) && str.normalize) str = str.normalize('NFC');
    const n = str.length;
    for (let i = 0; i < n; i++) {
      let c = str.charCodeAt(i);
      if (c >= 32 && c < 127) { buf.push(c); continue; }
      if (c >= 160 && c <= 255) { buf.push(c === 0xAD ? SHY : c); continue; }
      if (c < 32) {
        if (c === 9) buf.push(TAB);
        else if (c === 10 || c === 11 || c === 12) buf.push(LF);
        else if (c === 13) { buf.push(LF); if (str.charCodeAt(i + 1) === 10) i++; }
        continue;
      }
      if (c >= 0xD800 && c <= 0xDBFF && i + 1 < n) {
        const d = str.charCodeAt(i + 1);
        if (d >= 0xDC00 && d <= 0xDFFF) { c = 0x10000 + ((c - 0xD800) << 10) + (d - 0xDC00); i++; }
      }
      const w = WIN_EXTRA.get(c);
      if (w !== undefined) { buf.push(w); continue; }
      if (c >= 0x7F && c <= 0x9F) { if (WIN_REV[c] !== undefined) buf.push(c); continue; } // C1 controls: mis-decoded cp1252
      if (c === 0x2028 || c === 0x2029) { buf.push(LF); continue; }
      if (c === 0x200B) { buf.push(ZWSP); continue; }
      if (ignorable(c)) continue;
      const e = EQUIV.get(c);
      if (e !== undefined) { for (let k = 0; k < e.length; k++) buf.push(winCode(e.charCodeAt(k))); continue; }
      if (c >= 0x300 && c <= 0x36F) { noteBad(stats, String.fromCharCode(c)); continue; } // stray combining mark
      let a = APPROX.get(c);
      if (a === undefined) a = (c >= 0xFF01 && c <= 0xFF5E) ? String.fromCharCode(c - 0xFEE0) : latinFallback(c);
      noteBad(stats, String.fromCodePoint(c));
      if (a) { for (let k = 0; k < a.length; k++) { const wc = winCode(a.charCodeAt(k)); buf.push(wc >= 0 ? wc : 63); } }
      else buf.push(63);
    }
  }
  function encode(text) {
    const st = newStats(), s = text == null ? '' : String(text), b = new ByteBuf(s.length + 8);
    encodeInto(s, b, st);
    return { codes: b.a.slice(0, b.n), unsupported: st.unsupportedChars, samples: st.unsupportedSamples };
  }
  function decodeCodes(a, k, e) {
    let s = '';
    for (let i = k; i < e; i++) { const c = a[i]; if (c >= 32) s += WIN_REV[c] || '?'; else if (c === TAB) s += '\t'; }
    return s;
  }
  function measure(text, font, size) {
    const f = fontOf(font);
    size = num(size, 12);
    const s = text == null ? '' : String(text);
    let w = 0, ascii = true;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c >= 32 && c < 127) w += f.w[c]; else { ascii = false; break; }
    }
    if (!ascii) {
      const b = new ByteBuf(s.length + 8);
      encodeInto(s, b, null);
      w = 0;
      for (let i = 0; i < b.n; i++) { const c = b.a[i]; w += c >= 32 ? f.w[c] : c === TAB ? f.w[32] : 0; }
    }
    return w * size;
  }
  function metrics(font) {
    const f = fontOf(font);
    return { name: f.name, ascent: f.asc, descent: f.desc, lineGap: f.gap, lineHeight: f.asc + f.desc + f.gap,
      underlinePosition: -0.1, underlineThickness: 0.05, strikeoutPosition: f.strike, widths: f.w };
  }
  function lineHeight(font, size, multiple) {
    const f = fontOf(font);
    return (f.asc + f.desc + f.gap) * num(size, 12) * num(multiple, 1);
  }

  // literal PDF string for codes [k, e)
  const ESC_TEST = /[()\\\x00-\x1f\x7f-\xff]/;
  const ESC_ALL = /[()\\\x00-\x1f\x7f-\xff]/g;
  function escOne(ch) {
    const n = ch.charCodeAt(0);
    if (n === 40 || n === 41 || n === 92) return '\\' + ch;
    return '\\' + ((n >> 6) & 7) + ((n >> 3) & 7) + (n & 7);
  }
  function lit(a, k, e) {
    let s = '';
    for (let i = k; i < e; i += 8192) s += String.fromCharCode.apply(null, a.subarray(i, Math.min(e, i + 8192)));
    return ESC_TEST.test(s) ? s.replace(ESC_ALL, escOne) : s;
  }

  // =====================================================================================
  // normalisation of input specs
  // =====================================================================================
  function normPad(v, def) {
    def = def || { t: 0, r: 0, b: 0, l: 0 };
    if (v == null) return { t: def.t, r: def.r, b: def.b, l: def.l };
    if (typeof v === 'number' || typeof v === 'string') { const n = Math.max(0, num(v, 0)); return { t: n, r: n, b: n, l: n }; }
    if (Array.isArray(v)) {
      const a = v.map((x) => Math.max(0, num(x, 0)));
      if (a.length === 1) return { t: a[0], r: a[0], b: a[0], l: a[0] };
      if (a.length === 2) return { t: a[0], r: a[1], b: a[0], l: a[1] };
      if (a.length === 3) return { t: a[0], r: a[1], b: a[2], l: a[1] };
      return { t: a[0] || 0, r: a[1] || 0, b: a[2] || 0, l: a[3] || 0 };
    }
    if (!isObj(v)) return { t: def.t, r: def.r, b: def.b, l: def.l };
    const g = (a, b, d) => Math.max(0, num(v[a] != null ? v[a] : v[b], d));
    return { t: g('top', 't', def.t), r: g('right', 'r', def.r), b: g('bottom', 'b', def.b), l: g('left', 'l', def.l) };
  }
  function normAlign(a, d) {
    const s = String(a == null ? '' : a).toLowerCase();
    if (s === 'center' || s === 'centre' || s === 'ctr' || s === 'middle') return 'center';
    if (s === 'right' || s === 'end' || s === 'r') return 'right';
    if (s === 'justify' || s === 'both' || s === 'just' || s === 'justified' || s === 'j') return 'justify';
    if (s === 'distribute' || s === 'dist' || s === 'thaidistribute' || s === 'lowkashida' || s === 'mediumkashida' || s === 'highkashida') return 'distribute';
    if (s === 'left' || s === 'start' || s === 'l') return 'left';
    return d || 'left';
  }
  function normVAlign(a) {
    const s = String(a == null ? '' : a).toLowerCase();
    if (s === 'middle' || s === 'center' || s === 'centre' || s === 'ctr') return 'middle';
    if (s === 'bottom' || s === 'b' || s === 'end') return 'bottom';
    return 'top';
  }
  // border side -> {w, op} | null (none) | undefined (inherit)
  function normSide(v, defW) {
    if (v === undefined) return undefined;
    if (v === null || v === false || v === 'none' || v === 'nil') return null;
    if (v === true) return { w: defW, op: '0 g' };
    if (typeof v === 'number') return v > 0 ? { w: Math.min(v, 30), op: '0 g' } : null;
    if (!isObj(v)) return undefined;
    const style = String(v.style || v.val || '').toLowerCase();
    if (style === 'none' || style === 'nil') return null;
    const w = num(v.width != null ? v.width : v.w != null ? v.w : v.size, defW);
    if (!(w > 0)) return null;
    return { w: Math.min(w, 30), op: colorOp(parseColor(v.color)) };
  }
  const SIDES = ['top', 'right', 'bottom', 'left'];
  function hasSideKeys(v) { return isObj(v) && (v.top !== undefined || v.bottom !== undefined || v.left !== undefined || v.right !== undefined || v.insideH !== undefined || v.insideV !== undefined); }
  function normParaBorder(bd) {
    if (!bd || typeof bd !== 'object') return null;
    const out = {};
    let any = false;
    const sideOf = (v, isV) => {
      const s = normSide(v, 0.5);
      if (!s) return null;
      const sp = Math.max(0, num(isObj(v) ? v.space : undefined, isV ? 1 : 4));
      return { w: s.w, op: s.op, sp };
    };
    if (hasSideKeys(bd)) {
      out.t = sideOf(bd.top, true); out.b = sideOf(bd.bottom, true); out.l = sideOf(bd.left, false); out.r = sideOf(bd.right, false);
    } else {
      out.t = sideOf(bd, true); out.b = sideOf(bd, true); out.l = sideOf(bd, false); out.r = sideOf(bd, false);
    }
    for (const k of ['t', 'r', 'b', 'l']) if (out[k]) any = true;
    return any ? out : null;
  }
  function sameSide(a, b) { return (!a && !b) || (!!a && !!b && a.w === b.w && a.op === b.op && a.sp === b.sp); }
  function sameBorder(A, B) {
    const a = A.border, b = B.border;
    return !!a && !!b && sameSide(a.t, b.t) && sameSide(a.b, b.b) && sameSide(a.l, b.l) && sameSide(a.r, b.r) &&
      Math.abs(A.left - B.left) < 0.01 && Math.abs(A.right - B.right) < 0.01;
  }
  const EMPTY_TABS = [];
  function normTabs(t) {
    if (!Array.isArray(t) || !t.length) return EMPTY_TABS;
    const out = [];
    for (const x of t) {
      if (x == null) continue;
      const o = typeof x === 'number' ? { pos: x } : x;
      if (!isObj(o)) continue;
      const pos = num(o.pos != null ? o.pos : o.position, NaN);
      if (!isFinite(pos)) continue;
      let al = String(o.align || o.val || o.alignment || 'left').toLowerCase();
      if (al === 'clear') continue;
      al = al === 'end' ? 'right' : al === 'start' ? 'left' : al === 'ctr' ? 'center' : al === 'dec' ? 'decimal' : al;
      if (al !== 'left' && al !== 'right' && al !== 'center' && al !== 'decimal') al = 'left';
      const ld = String(o.leader || '').toLowerCase();
      const leader = ld === 'dot' || ld === 'dots' ? 46 : ld === 'hyphen' ? 45 : (ld === 'underscore' || ld === 'heavy') ? 95 : ld === 'middledot' ? 0xB7 : 0;
      out.push({ pos, align: al, leader });
    }
    out.sort((a, b) => a.pos - b.pos);
    return out;
  }
  function roman(n) {
    if (!(n > 0) || n >= 4000) return String(n);
    const v = [1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1], s = ['m', 'cm', 'd', 'cd', 'c', 'xc', 'l', 'xl', 'x', 'ix', 'v', 'iv', 'i'];
    let o = '';
    for (let i = 0; i < v.length; i++) while (n >= v[i]) { o += s[i]; n -= v[i]; }
    return o;
  }
  function letters(n) { let o = ''; while (n > 0) { n--; o = String.fromCharCode(97 + (n % 26)) + o; n = Math.floor(n / 26); } return o || 'a'; }
  function autoMarker(list, lvl, ctx) {
    const f = String(list.format || list.numFmt || 'bullet').toLowerCase();
    if (f === 'none') return '';
    if (f === 'bullet') return ['\u2022', 'o', '-'][lvl % 3];
    const ctr = ctx.counters || (ctx.counters = []);
    ctr.length = Math.min(ctr.length, lvl + 1);
    ctr[lvl] = ctr[lvl] ? ctr[lvl] + 1 : Math.max(1, Math.floor(num(list.start, 1)));
    const n = ctr[lvl];
    if (f === 'lowerletter') return letters(n) + '.';
    if (f === 'upperletter') return letters(n).toUpperCase() + '.';
    if (f === 'lowerroman') return roman(n) + '.';
    if (f === 'upperroman') return roman(n).toUpperCase() + '.';
    return n + '.';
  }

  // run -> normalised run
  function mkRun(r, p, d, ctx) {
    const pick = (k) => (r[k] != null ? r[k] : p[k] != null ? p[k] : d[k]);
    const bold = !!pick('bold'), italic = !!pick('italic');
    const fam = r.font != null ? r.font : r.family != null ? r.family : r.fontFamily != null ? r.fontFamily
      : p.font != null ? p.font : p.family != null ? p.family : d.font;
    const font = fontName(fam, bold, italic), f = FONTS[font];
    const face = d.fontMatch === false ? null : faceOf(fam);
    let base = num(r.size != null ? r.size : r.fontSize, num(p.size != null ? p.size : p.fontSize != null ? p.fontSize : p.markSize, num(d.size, 11)));
    if (!(base > 0)) base = 11;
    base = clamp(base, 0.5, 1638);
    let size = base, rise = 0;
    const va = String(r.vertAlign || r.verticalAlign || '').toLowerCase();
    if (va.slice(0, 3) === 'sup') { rise = base * 0.33; size = base * 0.65; }
    else if (va.slice(0, 3) === 'sub') { rise = -base * 0.14; size = base * 0.65; }
    else {
      let bl = num(r.baseline, 0);
      if (bl) { if (Math.abs(bl) > 1) bl /= 100; rise = base * clamp(bl, -1, 1); size = base * 0.67; }
    }
    let text = r.text == null ? '' : String(r.text);
    if (r.tab === true && !text) text = '\t';
    if (r.break === 'line' || r.break === 'textWrapping' || r.break === true) text += '\n';
    if (r.caps || r.allCaps) text = text.toUpperCase();
    const hs = face ? faceScale(face, bold, text) : 1;
    const color = parseColor(pick('color'));
    const ulv = r.underline;
    const ul = (ulv === true || (typeof ulv === 'string' && ulv !== 'none' && ulv !== 'false' && ulv !== '')) ? ((String(ulv) + ' ' + (r.underlineStyle || '')).toLowerCase().indexOf('double') >= 0 ? 2 : 1) : 0;
    const hl = parseColor(r.highlight != null ? r.highlight : r.shading != null ? r.shading : r.background);
    let link = r.link != null ? r.link : r.href != null ? r.href : r.url;
    link = typeof link === 'string' && link.trim() ? link.trim() : (isObj(link) && typeof link.url === 'string' ? link.url : null);
    const run = {
      text, font, f, size, base, rise, bold, italic, colorArr: color, op: colorOp(color), ul, ulOp: r.underlineColor ? colorOp(parseColor(r.underlineColor)) : null,
      strike: !!(r.strike || r.strikethrough || r.dstrike || r.doubleStrike), hlOp: hl ? colorOp(hl) : null, link,
      cs: clamp(num(r.charSpacing, 0), -size / 2, size * 2), hs, obj: null, objW: 0, objH: 0, asc: 0, desc: 0, marker: false,
    };
    if (r.footnote != null && r.footnote !== false) run.fn = Array.isArray(r.footnote) ? r.footnote : [r.footnote];
    if (r.image != null && typeof r.image === 'object') {
      const im = imgOf(r.image, ctx);
      let w = num(r.width != null ? r.width : r.image.width, NaN), h = num(r.height != null ? r.height : r.image.height, NaN);
      const iw = im ? im.width : 100, ih = im ? im.height : 100;
      if (!(w > 0) && !(h > 0)) { w = iw * 0.75; h = ih * 0.75; } else if (!(w > 0)) w = h * iw / ih; else if (!(h > 0)) h = w * ih / iw;
      run.obj = im || { placeholder: true }; run.objW = clamp(w, 0.1, 14400); run.objH = clamp(h, 0.1, 14400); run.text = '';
      if (!im) warn(ctx && ctx.stats, 'An inline image could not be embedded; a placeholder box was drawn');
    }
    if (run.obj) { run.asc = run.objH + Math.max(rise, 0); run.desc = Math.max(0, -rise); }
    else if (face) { run.asc = face[4] * size + Math.max(rise, 0); run.desc = face[5] * size - Math.min(rise, 0); }
    else { run.asc = f.asc * size + Math.max(rise, 0); run.desc = (f.desc + f.gap) * size - Math.min(rise, 0); }
    return run;
  }
  function normRuns(spec, defs, ctx) {
    let src = spec.runs;
    if (!Array.isArray(src)) src = spec.text != null ? [{ text: spec.text }] : [];
    const out = [];
    for (let r of src) {
      if (r == null) continue;
      if (typeof r === 'string' || typeof r === 'number') r = { text: String(r) };
      if (!isObj(r)) continue;
      out.push(mkRun(r, spec, defs, ctx));
    }
    return out;
  }
  function normPara(spec, defs, ctx) {
    if (spec == null) spec = {};
    if (typeof spec === 'string' || typeof spec === 'number') spec = { text: String(spec) };
    const ind = isObj(spec.indent) ? spec.indent : {};
    const sp = isObj(spec.spacing) ? spec.spacing : {};
    const list = isObj(spec.list) ? spec.list : null;
    const lvl = list ? clamp(Math.floor(num(list.level, 0)), 0, 8) : 0;
    const left = clamp(num(ind.left, list ? 36 * (lvl + 1) : 0), -2000, 5000), right = clamp(num(ind.right, 0), -2000, 5000);
    let firstOff;
    const hang = num(ind.hanging, 0);
    if (hang) firstOff = -Math.abs(hang);
    else if (ind.firstLine != null) firstOff = num(ind.firstLine, 0);
    else firstOff = list ? -18 : 0;
    firstOff = clamp(firstOff, -5000, 5000);
    let lineMode = 'mult', lineVal = num(defs.line, 1.15);
    if (spec.lineHeight != null) lineVal = num(spec.lineHeight, lineVal);
    if (sp.lineExact != null) { lineMode = 'exact'; lineVal = num(sp.lineExact, 12); }
    else if (sp.lineAtLeast != null) { lineMode = 'atLeast'; lineVal = num(sp.lineAtLeast, 12); }
    else if (sp.line != null) {
      const rule = String(sp.lineRule || 'auto').toLowerCase(), v = num(sp.line, lineVal);
      if (rule === 'exact' || rule === 'exactly') { lineMode = 'exact'; lineVal = v; }
      else if (rule === 'atleast' || rule === 'at-least' || rule === 'at_least') { lineMode = 'atLeast'; lineVal = v; }
      else lineVal = v;
    }
    if (lineMode === 'mult' && lineVal > 10) lineVal /= 100;   // 115 (percent) -> 1.15
    lineVal = lineMode === 'mult' ? clamp(lineVal, 0.1, 10) : clamp(lineVal, 0.5, 5000);
    const runs = normRuns(spec, defs, ctx);
    let isList = false;
    if (list) {
      isList = true;
      const marker = list.marker != null ? String(list.marker) : autoMarker(list, lvl, ctx);
      if (marker) {
        const fr = runs.find((r) => !r.obj) || mkRun({}, spec, defs, ctx);
        const suff = String(list.suffix || list.suff || 'tab').toLowerCase();
        const mspec = {
          text: marker + (suff === 'space' ? ' ' : suff === 'nothing' || suff === 'none' ? '' : '\t'),
          font: list.font != null ? list.font : fr.font, bold: list.bold != null ? !!list.bold : false, italic: list.italic != null ? !!list.italic : false,
          size: num(list.size, fr.base), color: list.color != null ? list.color : fr.colorArr,
        };
        const mr = mkRun(mspec, {}, {}, ctx);
        mr.marker = true;
        runs.unshift(mr);
      }
    }
    let markRun = null;
    for (let k = runs.length - 1; k >= 0; k--) if (!runs[k].obj) { markRun = runs[k]; break; }
    if (!markRun) markRun = mkRun({}, spec, defs, ctx);
    return {
      runs, markRun, isList, align: normAlign(spec.align != null ? spec.align : spec.alignment, defs.align), left, right, firstOff,
      sb: Math.max(0, num(sp.before, num(spec.spaceBefore, 0))), sa: Math.max(0, num(sp.after, num(spec.spaceAfter, 0))),
      lineMode, lineVal,
      kwn: !!(spec.keepWithNext || spec.keepNext), keepLines: !!(spec.keepLines || spec.keepTogether), pbb: !!spec.pageBreakBefore,
      widow: spec.widowControl !== false,
      contextual: !!(spec.contextualSpacing || sp.contextual), style: spec.style ? String(spec.style) : '',
      shading: (() => { const c = parseColor(spec.shading != null ? spec.shading : spec.fill != null ? spec.fill : spec.background); return c ? colorOp(c) : null; })(),
      border: normParaBorder(spec.border != null ? spec.border : spec.borders),
      tabs: normTabs(spec.tabs), defTab: Math.max(1, num(spec.defaultTab, num(defs.defaultTab, 36))),
      enc: null,
    };
  }

  // =====================================================================================
  // paragraphs: encoding, line breaking, vertical metrics
  // =====================================================================================
  function encodePara(N, stats) {
    const runs = N.runs;
    let est = 8;
    for (const r of runs) est += r.text.length + 1;
    const buf = new ByteBuf(est);
    const starts = new Int32Array(runs.length + 1);
    for (let k = 0; k < runs.length; k++) {
      starts[k] = buf.n;
      const r = runs[k];
      if (r.obj) buf.push(OBJ); else if (r.text) encodeInto(r.text, buf, stats);
    }
    starts[runs.length] = buf.n;
    const n = buf.n, codes = buf.a;
    const runIdx = runs.length > 65535 ? new Uint32Array(n) : new Uint16Array(n);
    const pre = new Float64Array(n + 1);
    let acc = 0, hasTab = false;
    for (let k = 0; k < runs.length; k++) {
      const r = runs[k], w = r.f.w, sz = r.size * r.hs, cs = r.cs;
      for (let i = starts[k], e = starts[k + 1]; i < e; i++) {
        runIdx[i] = k;
        pre[i] = acc;
        const ch = codes[i];
        if (ch >= 32) acc += w[ch] * sz + cs;
        else if (ch === OBJ) acc += r.objW;
        else if (ch === TAB) hasTab = true;
      }
    }
    pre[n] = acc;
    return { n, codes, runIdx, pre, runs, starts, tabW: hasTab ? new Float64Array(n) : null, tabL: hasTab ? new Uint8Array(n) : null };
  }
  function isWordChar(d) { return (d >= 48 && d <= 57) || (d >= 65 && d <= 90) || (d >= 97 && d <= 122) || d >= 0xC0; }
  let TAB_STOP = 0, TAB_TO = 0;
  function tabTarget(enc, N, j, x, firstLine, s) {
    let stop = null;
    const tabs = N.tabs;
    for (let q = 0; q < tabs.length; q++) if (tabs[q].pos > x + 0.5) { stop = tabs[q]; break; }
    if (firstLine && N.firstOff < 0 && N.left > x + 0.5 && (!stop || N.left < stop.pos)) stop = { pos: N.left, align: 'left', leader: 0 };
    let pos, align = 'left';
    if (stop) { pos = stop.pos; align = stop.align; enc.tabL[j] = stop.leader; }
    else { const d = N.defTab; pos = (Math.floor((x + 0.5) / d) + 1) * d; enc.tabL[j] = 0; }
    let to = pos;
    if (align !== 'left') {
      const c = enc.codes, n = enc.n, pre = enc.pre;
      let e = j + 1;
      while (e < n && c[e] !== TAB && c[e] !== LF) e++;
      while (e > j + 1 && c[e - 1] === 32) e--;
      let w = (pre[e] - pre[j + 1]) * s;
      if (align === 'center') w /= 2;
      else if (align === 'decimal') { for (let q = j + 1; q < e; q++) if (c[q] === 46) { w = (pre[q] - pre[j + 1]) * s; break; } }
      to = Math.max(x, pos - w);
    }
    TAB_STOP = pos; TAB_TO = to;
  }
  function mkLine(enc, N, from, to, next, x0, xr, w, sp, lt, hy, forced, s) {
    let asc = 0, desc = 0;
    const runs = enc.runs, st = enc.starts;
    if (to > from) {
      const r0 = enc.runIdx[from], r1 = enc.runIdx[to - 1];
      for (let r = r0; r <= r1; r++) {
        if (st[r] === st[r + 1]) continue;
        const R = runs[r];
        if (R.asc > asc) asc = R.asc;
        if (R.desc > desc) desc = R.desc;
      }
    } else {
      const R = enc.n && from < enc.n ? runs[enc.runIdx[from]] : (enc.n ? runs[enc.runIdx[enc.n - 1]] : N.markRun);
      const M = R.obj ? N.markRun : R;
      asc = M.asc; desc = M.desc;
    }
    asc *= s; desc *= s;
    const nat = asc + desc;
    let h = N.lineMode === 'exact' ? N.lineVal * s : N.lineMode === 'atLeast' ? Math.max(nat, N.lineVal * s) : nat * N.lineVal;
    if (!(h > 0)) h = nat > 0 ? nat : 1;
    return { from, to, next, x0, xr, w, sp, lt, hy, forced, last: false, asc, desc, h, base: h - desc };
  }
  // Greedy line breaking. x positions are relative to the column's left edge.
  function breakLines(enc, N, width, s, noWrap) {
    const n = enc.n, c = enc.codes, pre = enc.pre;
    const lines = [];
    // indents that leave (almost) no room - e.g. a list inside a narrow table cell - are squeezed proportionally
    let left = N.left, right = N.right, firstOff = N.firstOff;
    const minW = Math.min(18, width * 0.5);
    if (width - left - right < minW) {
      const pos = Math.max(0, left) + Math.max(0, right);
      if (pos > 0) {
        const k = Math.max(0, Math.min(1, (width - minW - Math.min(0, left) - Math.min(0, right)) / pos));
        if (left > 0) left *= k;
        if (right > 0) right *= k;
      }
    }
    if (left + firstOff > width - right - minW) firstOff = Math.max(-left, width - right - minW - left);
    const firstX = left + firstOff, rightEdge = width - right;
    let i = 0, lineNo = 0;
    for (;;) {
      const x0 = lineNo === 0 ? firstX : left;
      let xr = rightEdge;
      if (xr < x0 + 1) xr = x0 + 1;
      const lim = noWrap ? Infinity : xr + EPS;
      let x = x0, xc = x0, ce = i, internal = 0, pending = 0, lastTab = -1;
      let bEnd = -1, bNext = -1, bX = 0, bSp = 0, bHy = false, bTab = -1;
      let end = -1, next = -1, wEnd = x0, sp = 0, lt = -1, hy = false, forced = false;
      let j = i;
      while (j < n) {
        const ch = c[j];
        if (ch === LF) { end = ce; next = j + 1; wEnd = xc; sp = internal; lt = lastTab; forced = true; break; }
        if (ch === 32) {
          let k = j + 1;
          while (k < n && c[k] === 32) k++;
          bEnd = ce; bNext = k; bX = xc; bSp = internal; bHy = false; bTab = lastTab;
          x += (pre[k] - pre[j]) * s; pending += k - j; j = k;
          continue;
        }
        if (ch === TAB) {
          tabTarget(enc, N, j, x, lineNo === 0, s);
          if (TAB_STOP > lim && ce > i) { end = ce; next = j; wEnd = xc; sp = internal; lt = lastTab; break; }
          let to = TAB_TO;
          if (!noWrap && to > xr) to = Math.max(x, xr);
          enc.tabW[j] = to - x;
          x = to; xc = x; ce = j + 1; internal = 0; pending = 0; lastTab = j;
          bEnd = ce; bNext = j + 1; bX = xc; bSp = 0; bHy = false; bTab = j;
          j++;
          continue;
        }
        if (ch === ZWSP) { bEnd = ce; bNext = j + 1; bX = xc; bSp = internal; bHy = false; bTab = lastTab; j++; continue; }
        if (ch === SHY) { j++; continue; }
        // a piece: word fragment up to the next break opportunity
        let k = j;
        if (ch === OBJ) k = j + 1;
        else {
          while (k < n) {
            const d = c[k];
            if (d < 33) break;
            k++;
            if ((d === 45 || d === 0x96 || d === 0x97) && k < n && c[k] > 32 && k - 1 > j && isWordChar(c[k - 2])) break;
          }
        }
        const w = (pre[k] - pre[j]) * s;
        if (x + w <= lim) {
          x += w; internal += pending; pending = 0; xc = x; ce = k; j = k;
          if (k < n) {
            const d = c[k];
            if (d === SHY) {
              const R = enc.runs[enc.runIdx[k]];
              const hw = (R.f.w[45] * R.size * R.hs + R.cs) * s;
              if (xc + hw <= lim) { bEnd = ce; bNext = k + 1; bX = xc + hw; bSp = internal; bHy = true; bTab = lastTab; }
              j = k + 1;
            } else if (d > 32 || d === OBJ || ch === OBJ) {
              bEnd = ce; bNext = k; bX = xc; bSp = internal; bHy = false; bTab = lastTab;
            }
          }
          continue;
        }
        // overflow
        if (bEnd > i) { end = bEnd; next = bNext; wEnd = bX; sp = bSp; lt = bTab; hy = bHy; break; }
        // a word a little too wide for the whole line is drawn slightly condensed instead of being split
        // (font widths are approximations; Word sizes autofit table columns to the longest word exactly)
        if (ch !== OBJ && !noWrap && x + w <= lim + (xr - x0) * SQUEEZE) {
          x += w; internal += pending; pending = 0; xc = x; ce = k; j = k;
          if (k < n && c[k] > 32) { bEnd = ce; bNext = k; bX = xc; bSp = internal; bHy = false; bTab = lastTab; }
          continue;
        }
        // no usable break opportunity: split inside the piece
        let m = j;
        while (m < k && x + (pre[m + 1] - pre[j]) * s <= lim) m++;
        if (m === j) {
          if (ce > i) { end = ce; next = j; wEnd = xc; sp = internal; lt = lastTab; break; }
          m = j + 1;
        } else if (m < k) {
          for (let q = m; q > j + ((m - j) >> 1); q--) {
            const d = c[q - 1];
            if (d === 47 || d === 45 || d === 46 || d === 95 || d === 63 || d === 38 || d === 61 || d === 44 || d === 59 || d === 58 || d === 92) { m = q; break; }
          }
        }
        x += (pre[m] - pre[j]) * s; internal += pending; pending = 0; xc = x; ce = m;
        end = m; next = m; wEnd = xc; sp = internal; lt = lastTab;
        break;
      }
      if (end < 0) { end = ce; next = n; wEnd = xc; sp = internal; lt = lastTab; }
      lines.push(mkLine(enc, N, i, end, next, x0, xr, wEnd - x0, sp, lt, hy, forced, s));
      i = next; lineNo++;
      if (i >= n && !forced) break;
      if (lines.length > n + 2) break;
    }
    lines[lines.length - 1].last = true;
    return lines;
  }
  function prepPara(N, width, s, ctx, noWrap) {
    if (!N.enc && !noWrap) {
      // inline pictures larger than the column (or taller than the page body) are scaled down to fit, aspect kept
      const maxH = isFinite(ctx.fullH) && ctx.fullH > 0 ? ctx.fullH * 0.9 / (N.lineMode === 'mult' ? Math.max(1, N.lineVal) : 1) : Infinity;
      for (const r of N.runs) {
        if (!r.obj || !(r.objW > 0 && r.objH > 0)) continue;
        const k = Math.min(width / (r.objW * s), maxH / (r.objH * s));
        if (k < 1 && k > 0) { r.objW *= k; r.objH *= k; r.asc = r.objH + Math.max(r.rise, 0); }
      }
    }
    const enc = N.enc || (N.enc = encodePara(N, ctx.stats));
    const lines = breakLines(enc, N, width, s, noWrap);
    let linesH = 0;
    for (let k = 0; k < lines.length; k++) linesH += lines[k].h;
    const bd = N.border;
    // footnotes: content drawn at the bottom of the page that holds the reference (run.footnote)
    let notes = null;
    for (let k = 0; k < N.runs.length; k++) if (N.runs[k].fn) (notes || (notes = [])).push({ c: enc.starts[k], list: N.runs[k].fn });
    if (notes && ctx.notes) ctx.notes.any = true;
    return {
      kind: 'para', N, enc, lines, s, width, linesH, noWrap: !!noWrap,
      sb: N.sb * s, sa: N.sa * s, bt: bd && bd.t ? bd.t.sp + bd.t.w : 0, bb: bd && bd.b ? bd.b.sp + bd.b.w : 0,
      kwn: N.kwn, pbb: N.pbb, keepLines: N.keepLines, widow: N.widow, joinPrev: false, joinNext: false, notes,
    };
  }
  // footnote lists referenced by the placed items (paragraph lines, table cells)
  function collectNotes(items, out, depth) {
    for (const it of items) {
      if (it.kind === 'para') {
        const b = it.b;
        if (!b.notes) continue;
        const L = b.lines, c0 = L[it.from] ? L[it.from].from : 0, c1 = it.to < L.length ? L[it.to].from : Infinity;
        for (const nt of b.notes) if (nt.c >= c0 && nt.c < c1 && out.indexOf(nt.list) < 0) out.push(nt.list);
      } else if (it.kind === 'table' && it.frag && depth < 8) {
        for (const rec of it.frag.cells) collectNotes(rec.items, out, depth + 1);
      }
    }
    return out;
  }

  // =====================================================================================
  // block preparation
  // =====================================================================================
  const BREAK = { kind: 'break' };
  function blockKind(spec) {
    if (spec == null) return 'none';
    if (typeof spec === 'string' || typeof spec === 'number') return 'paragraph';
    if (!isObj(spec)) return 'none';
    const k = String(spec.kind || spec.type || '').toLowerCase().replace(/[-_\s]/g, '');
    if (k === 'paragraph' || k === 'para' || k === 'p' || k === 'heading' || k === 'text') return 'paragraph';
    if (k === 'image' || k === 'img' || k === 'picture') return 'image';
    if (k === 'table') return 'table';
    if (k === 'pagebreak' || k === 'break') return 'pagebreak';
    if (k === 'spacer' || k === 'space') return 'spacer';
    if (k === 'rule' || k === 'hr' || k === 'line') return 'rule';
    if (k === 'section') return 'section';
    if (Array.isArray(spec.rows)) return 'table';
    if (isImg(spec.img) || spec.bytes || isImg(spec)) return 'image';
    return 'paragraph';
  }
  function imgOf(x, ctx) {
    if (!x || typeof x !== 'object') return null;
    if (isImg(x)) return x;
    if (isImg(x.img)) return x.img;
    if (ctx && ctx.cache && ctx.cache.obj && ctx.cache.obj.has(x)) return ctx.cache.obj.get(x) || null;
    if (ctx && ctx.doc && (x.bytes || x.data)) return embedJpegSync(ctx.doc, x, ctx);
    return null;
  }
  function embedJpegSync(doc, x, ctx) {
    let b = x.bytes || x.data;
    if (b instanceof ArrayBuffer) b = new Uint8Array(b);
    if (!(b instanceof Uint8Array) || b[0] !== 0xFF || b[1] !== 0xD8) return null;
    try {
      const im = doc.embedJpeg(b);
      if (ctx.cache && ctx.cache.obj) ctx.cache.obj.set(x, im);
      return im;
    } catch (e) { return null; }
  }
  function cellContent(sp) {
    const v = sp.content !== undefined ? sp.content : sp.blocks !== undefined ? sp.blocks : sp.paragraphs !== undefined ? sp.paragraphs
      : sp.text !== undefined ? [sp.text == null ? '' : String(sp.text)] : [];
    return Array.isArray(v) ? v : v == null ? [] : [v];
  }
  // paragraph with page breaks inside its runs -> [paragraph, BREAK, paragraph...]
  function splitBreaks(spec) {
    if (!isObj(spec) || !Array.isArray(spec.runs)) return [spec];
    const isBrk = (r) => isObj(r) && (r.break === 'page' || r.break === 'column' || r.pageBreak === true);
    if (!spec.runs.some(isBrk)) return [spec];
    const parts = [];
    let cur = [];
    for (const r of spec.runs) {
      if (isBrk(r)) {
        parts.push(cur, BREAK);
        cur = [];
        if (r.text) cur.push(Object.assign({}, r, { break: null, pageBreak: false }));
      } else cur.push(r);
    }
    parts.push(cur);
    const out = [];
    const lvl = isObj(spec.list) ? clamp(Math.floor(num(spec.list.level, 0)), 0, 8) : 0;
    const leftDef = isObj(spec.list) ? 36 * (lvl + 1) : 0;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (p === BREAK) { out.push(BREAK); continue; }
      const isFirst = i === 0, isLast = i === parts.length - 1;
      const empty = !p.some((r) => r != null && (typeof r === 'string' ? r.trim() : (isObj(r) && ((r.text && String(r.text).trim()) || r.image || r.tab))));
      if (empty) continue;
      const sp = Object.assign({}, spec, { runs: p });
      if (!isFirst) {
        const ind = Object.assign({}, spec.indent);
        if (ind.left == null) ind.left = leftDef;
        ind.firstLine = 0; ind.hanging = 0;
        sp.indent = ind; sp.list = null; sp.pageBreakBefore = false;
        sp.spacing = Object.assign({}, spec.spacing, { before: 0 });
      }
      if (!isLast) { sp.spacing = Object.assign({}, sp.spacing, { after: 0 }); sp.keepWithNext = false; sp.keepNext = false; }
      out.push(sp);
    }
    return out;
  }
  function linkParas(a, b) {
    if (a.N.style && a.N.style === b.N.style) { if (a.N.contextual) a.sa = 0; if (b.N.contextual) b.sb = 0; }
    if (a.N.border && b.N.border && sameBorder(a.N, b.N)) { a.joinNext = true; b.joinPrev = true; a.bb = 0; b.bt = 0; }
  }
  function prepBlocks(list, width, ctx) {
    const out = [];
    let prev = null;
    if (!Array.isArray(list)) list = list == null ? [] : [list];
    for (const el of list) {
      if (el == null) continue;
      const k = el.__k || blockKind(el), spec = el.__k ? el.spec : el;
      try {
        if (k === 'paragraph') {
          for (const part of splitBreaks(spec)) {
            if (part === BREAK) { out.push(BREAK); prev = null; continue; }
            const N = normPara(part, ctx.defs, ctx);
            if (!N.isList) ctx.counters = null;
            const b = prepPara(N, width, ctx.scale || 1, ctx, ctx.noWrap);
            if (prev) linkParas(prev, b);
            out.push(b); prev = b;
          }
          continue;
        }
        prev = null; ctx.counters = null;
        if (k === 'pagebreak') out.push(BREAK);
        else if (k === 'image') { const b = prepImage(spec, width, ctx); if (b) out.push(b); }
        else if (k === 'table') { const b = prepTable(spec, width, ctx); if (b) out.push(b); }
        else if (k === 'spacer') out.push({ kind: 'spacer', h: Math.max(0, num(spec.h != null ? spec.h : spec.height, 0)) * (ctx.scale || 1), sb: 0, sa: 0 });
        else if (k === 'rule') out.push(prepRule(spec, width));
      } catch (e) {
        warn(ctx.stats, 'Skipped a ' + k + ' that could not be laid out: ' + (e && e.message ? e.message : e));
      }
    }
    return out;
  }
  function spacingOf(spec, defB, defA) {
    const sp = isObj(spec.spacing) ? spec.spacing : {};
    return [Math.max(0, num(sp.before, num(spec.spaceBefore, defB))), Math.max(0, num(sp.after, num(spec.spaceAfter, defA)))];
  }
  function prepImage(spec, width, ctx) {
    const img = imgOf(spec, ctx);
    const hasSrc = img || spec.bytes || spec.data || spec.img;
    if (!hasSrc) { warn(ctx.stats, 'An image block without img/bytes was skipped'); return null; }
    if (img && ctx.doc && !validImg(ctx.doc, img)) { warn(ctx.stats, 'An image that belongs to another document was skipped'); return null; }
    let w = num(spec.width != null ? spec.width : spec.w, NaN), h = num(spec.height != null ? spec.height : spec.h, NaN);
    const iw = img ? img.width : 400, ih = img ? img.height : 300;
    if (!(w > 0) && !(h > 0)) { w = iw * 0.75; h = ih * 0.75; } else if (!(w > 0)) w = h * iw / ih; else if (!(h > 0)) h = w * ih / iw;
    const [sb, sa] = spacingOf(spec, 0, 0);
    if (w > width) { h *= width / w; w = width; }
    const maxH = ctx.fullH - sb;
    if (isFinite(maxH) && maxH > 1 && h > maxH) { w *= maxH / h; h = maxH; }
    w = Math.max(0.1, w); h = Math.max(0.1, h);
    const al = normAlign(spec.align, 'left');
    const x = al === 'center' ? (width - w) / 2 : al === 'right' ? width - w : clamp(num(spec.indent != null ? spec.indent : spec.x, 0), 0, Math.max(0, width - w));
    if (!img) warn(ctx.stats, 'An image could not be embedded; a placeholder box was drawn');
    return { kind: 'image', img, w, h, x, sb, sa };
  }
  function validImg(doc, img) {
    try { const o = doc.getObject(img.id); return !!o && typeof o === 'object' && o.dict instanceof Map; } catch (e) { return false; }
  }
  function prepRule(spec, width) {
    const t = clamp(num(spec.width != null ? spec.width : spec.thickness, 0.75), 0.1, 50);
    let len = num(spec.length, width);
    if (len > 0 && len <= 1) len *= width;
    len = clamp(len, 0.1, Math.max(0.1, width));
    const al = normAlign(spec.align, 'left');
    const x = al === 'center' ? (width - len) / 2 : al === 'right' ? width - len : 0;
    const [sb, sa] = spacingOf(spec, 6, 6);
    return { kind: 'rule', h: t, x, len, op: colorOp(parseColor(spec.color) || [0.6, 0.6, 0.6]), sb, sa };
  }

  // ---------- tables ----------
  const DEFAULT_PAD = { t: 2, r: 4, b: 2, l: 4 };
  function normTableBorders(b) {
    const all = (s) => ({ top: s, bottom: s, left: s, right: s, insideH: s, insideV: s });
    if (b === undefined) return all({ w: 0.5, op: '0 g' });
    if (b === null || b === false || b === 'none') return all(null);
    if (b === true) return all({ w: 0.5, op: '0 g' });
    if (typeof b === 'number') return all(b > 0 ? { w: Math.min(b, 30), op: '0 g' } : null);
    if (!isObj(b)) return all({ w: 0.5, op: '0 g' });
    if (!hasSideKeys(b)) return all(normSide(b, 0.5) || null);
    const g = (v) => { const s = normSide(v, 0.5); return s === undefined ? null : s; };
    return { top: g(b.top), bottom: g(b.bottom), left: g(b.left), right: g(b.right), insideH: g(b.insideH), insideV: g(b.insideV) };
  }
  function normCellBorders(b) {
    if (b === undefined) return {};
    if (b === null || b === false || b === 'none') return { top: null, right: null, bottom: null, left: null };
    if (!isObj(b)) return {};
    if (!hasSideKeys(b)) {
      if (b.width == null && b.w == null && b.size == null && b.color == null && b.style == null && b.val == null) return {};
      const s = normSide(b, 0.5);
      return s === undefined ? {} : { top: s, right: s, bottom: s, left: s };
    }
    return { top: normSide(b.top, 0.5), right: normSide(b.right, 0.5), bottom: normSide(b.bottom, 0.5), left: normSide(b.left, 0.5) };
  }
  function sideOf(T, ci, side, forceOuter) {
    if (ci < 0) return null;
    const cell = T.cells[ci], v = cell.bd[side];
    if (v !== undefined) return v;
    let outer = forceOuter;
    if (!outer) outer = side === 'top' ? cell.r === 0 : side === 'bottom' ? cell.r + cell.rs === T.nRows : side === 'left' ? cell.c === 0 : cell.c + cell.cs === T.nCols;
    return outer ? T.bd[side] : (side === 'top' || side === 'bottom') ? T.bd.insideH : T.bd.insideV;
  }
  function mergeSide(a, b) { if (!a) return b || null; if (!b) return a; return b.w > a.w ? b : a; }
  function prepTable(spec, availW, ctx) {
    const depth = (ctx.depth || 0) + 1;
    if (depth > 8) { warn(ctx.stats, 'Tables nested deeper than 8 levels were skipped'); return null; }
    const rowsIn = Array.isArray(spec.rows) ? spec.rows : [];
    const nR = rowsIn.length;
    if (!nR) return null;
    const cells = [], occRows = [], rowsN = [];
    const get = (r, c) => { const row = occRows[r]; return row && row[c] != null ? row[c] : -1; };
    const set = (r, c, v) => { (occRows[r] || (occRows[r] = []))[c] = v; };
    for (let r = 0; r < nR; r++) {
      let row = rowsIn[r];
      if (Array.isArray(row)) row = { cells: row };
      if (!isObj(row)) row = { cells: [] };
      if (!occRows[r]) occRows[r] = [];
      rowsN.push(row);
      const list = Array.isArray(row.cells) ? row.cells : [];
      let c = 0;
      for (let cell of list) {
        if (cell === undefined) continue;
        if (!isObj(cell)) cell = { content: cell == null ? [] : cell };
        let cs = clamp(Math.floor(num(cell.colSpan != null ? cell.colSpan : cell.gridSpan != null ? cell.gridSpan : cell.colspan, 1)), 1, 1000);
        while (get(r, c) >= 0) c++;
        const vm = cell.vMerge;
        if (vm === 'continue' && r > 0) {
          const above = get(r - 1, c);
          if (above >= 0) {
            const A = cells[above];
            if (A.r + A.rs === r && A.c === c) { A.rs++; for (let q = 0; q < A.cs; q++) set(r, A.c + q, above); c += A.cs; continue; }
          }
        }
        const rs = clamp(Math.floor(num(cell.rowSpan != null ? cell.rowSpan : cell.rowspan, 1)), 1, nR - r);
        const ci = cells.length;
        cells.push({ r, c, rs, cs, spec: cell });
        for (let q = r; q < r + rs; q++) for (let p = c; p < c + cs; p++) if (get(q, p) < 0) set(q, p, ci);
        c += cs;
      }
    }
    let nC = 0;
    for (const row of occRows) if (row && row.length > nC) nC = row.length;
    const colsIn = Array.isArray(spec.columns) ? spec.columns : Array.isArray(spec.grid) ? spec.grid : Array.isArray(spec.colWidths) ? spec.colWidths : [];
    if (colsIn.length > nC && nC > 0) nC = Math.min(colsIn.length, 1000);
    if (!nC) return null;
    // column widths
    let ws = new Array(nC), given = 0, missing = 0;
    for (let c = 0; c < nC; c++) { const v = num(colsIn[c], NaN); if (v > 0) { ws[c] = v; given += v; } else { ws[c] = NaN; missing++; } }
    if (given > 0 && given <= 1.0001 && ws.every((v) => isNaN(v) || v <= 1)) { for (let c = 0; c < nC; c++) if (!isNaN(ws[c])) ws[c] *= availW; given *= availW; }
    let target = num(spec.width, NaN);
    if (typeof spec.width === 'string' && /%\s*$/.test(spec.width)) target = availW * parseFloat(spec.width) / 100;
    if (!(target > 0)) target = NaN;
    if (missing) {
      const rest = Math.max(0, (isFinite(target) ? target : availW) - given);
      const each = Math.max(rest / missing, Math.min(24, availW / nC));
      for (let c = 0; c < nC; c++) if (isNaN(ws[c])) ws[c] = each;
    }
    let total = 0;
    for (let c = 0; c < nC; c++) { ws[c] = Math.max(ws[c], 0.5); total += ws[c]; }
    let k = isFinite(target) ? target / total : 1;
    if (total * k > availW) k = availW / total;
    // fit: 'scale' shrinks text and padding with the columns (spreadsheet "fit to width") instead of re-wrapping
    const fitScale = /^(scale|shrink)$/i.test(String(spec.fit || '')) && k < 1 ? k : 1;
    const colX = new Float64Array(nC + 1);
    for (let c = 0; c < nC; c++) colX[c + 1] = colX[c] + ws[c] * k;
    total = colX[nC];
    const al = normAlign(spec.align, 'left');
    const tx = al === 'center' ? (availW - total) / 2 : al === 'right' ? availW - total : clamp(num(spec.indent, 0), -availW / 2, Math.max(0, availW - total));
    const T = {
      kind: 'table', x: tx, width: total, colX, nRows: nR, nCols: nC, cells, rows: [], occ: new Int32Array(nR * nC).fill(-1),
      bd: normTableBorders(spec.borders), headerCount: 0, headerH: 0, totalH: 0, sb: 0, sa: 0, vE: null, hE: null,
    };
    [T.sb, T.sa] = spacingOf(spec, 0, 0);
    for (let r = 0; r < nR; r++) for (let c = 0; c < nC; c++) T.occ[r * nC + c] = get(r, c);
    // cells
    const padDef = normPad(spec.cellPadding != null ? spec.cellPadding : spec.padding != null ? spec.padding : spec.cellMargins, DEFAULT_PAD);
    const cellScale = (ctx.scale || 1) * fitScale;
    for (const cell of cells) {
      const sp = cell.spec;
      cell.cs = Math.min(cell.cs, nC - cell.c);
      if (cell.cs < 1) cell.cs = 1;
      cell.w = colX[Math.min(nC, cell.c + cell.cs)] - colX[Math.min(nC - 1, cell.c)];
      const pad = normPad(sp.padding != null ? sp.padding : sp.margins, padDef);
      if (fitScale < 1) { pad.t *= fitScale; pad.r *= fitScale; pad.b *= fitScale; pad.l *= fitScale; }
      if (pad.l + pad.r > cell.w - 2) { const f = Math.max(0, cell.w - 2) / Math.max(0.001, pad.l + pad.r); pad.l *= f; pad.r *= f; }
      cell.pad = pad;
      const cdefs = Object.assign({}, ctx.defs);
      for (const key of ['font', 'family', 'size', 'color', 'bold', 'italic']) if (sp[key] != null) cdefs[key === 'family' ? 'font' : key] = sp[key];
      if (sp.align != null) cdefs.align = normAlign(sp.align, cdefs.align);
      // wrap: false (spreadsheet cells) keeps each paragraph on one line and clips the text to the cell
      cell.clip = sp.wrap === false || sp.noWrap === true;
      const cctx = Object.assign({}, ctx, { defs: cdefs, fullH: Infinity, depth, counters: null, scale: cellScale, noWrap: cell.clip || !!ctx.noWrap });
      cell.blocks = prepBlocks(cellContent(sp), Math.max(1, cell.w - pad.l - pad.r), cctx);
      cell.natH = pad.t + pad.b + remainingH(cell.blocks, null);
      const fill = parseColor(sp.fill != null ? sp.fill : sp.shading != null ? sp.shading : sp.background);
      cell.fillOp = fill ? colorOp(fill) : null;
      cell.vAlign = normVAlign(sp.vAlign != null ? sp.vAlign : sp.verticalAlign != null ? sp.verticalAlign : sp.valign);
      cell.bd = normCellBorders(sp.borders);
    }
    // rows
    const scale = cellScale;
    for (let r = 0; r < nR; r++) {
      const row = rowsN[r];
      const exact = String(row.heightRule || row.hRule || '').toLowerCase() === 'exact' || row.exact === true;
      const minH = Math.max(0, num(row.minHeight, 0), exact ? 0 : num(row.height, 0)) * scale;
      const exH = exact ? Math.max(1, num(row.height, num(row.minHeight, 12))) * scale : 0;
      T.rows.push({ h: 0, minH, exact, exH, header: !!(row.header || row.isHeader || row.tblHeader), canSplit: !(row.cantSplit || row.keepTogether || exact), group: r });
    }
    for (const cell of cells) if (cell.rs === 1) T.rows[cell.r].h = Math.max(T.rows[cell.r].h, cell.natH);
    for (const row of T.rows) row.h = row.exact ? row.exH : Math.max(row.h, row.minH, 1);
    const spans = cells.filter((x) => x.rs > 1).sort((a, b) => (a.r + a.rs) - (b.r + b.rs));
    for (const cell of spans) {
      let sum = 0;
      for (let q = cell.r; q < cell.r + cell.rs; q++) sum += T.rows[q].h;
      const last = T.rows[cell.r + cell.rs - 1];
      if (cell.natH > sum && !last.exact) last.h += cell.natH - sum;
      for (let q = cell.r; q < cell.r + cell.rs; q++) T.rows[q].canSplit = false;
      T.rows[cell.r].group = Math.max(T.rows[cell.r].group, cell.r + cell.rs - 1);
    }
    for (let r = 0; r < nR; r++) { let g = T.rows[r].group; for (let q = r + 1; q <= g && q < nR; q++) g = Math.max(g, T.rows[q].group); T.rows[r].group = Math.min(g, nR - 1); }
    while (T.headerCount < nR && T.rows[T.headerCount].header) T.headerCount++;
    if (T.headerCount >= nR) T.headerCount = 0;
    for (let r = 0; r < T.headerCount; r++) T.headerH += T.rows[r].h;
    for (const row of T.rows) T.totalH += row.h;
    // edge styles
    T.vE = new Array(nR * (nC + 1));
    for (let r = 0; r < nR; r++) for (let c = 0; c <= nC; c++) {
      const L = c > 0 ? T.occ[r * nC + c - 1] : -1, R = c < nC ? T.occ[r * nC + c] : -1;
      T.vE[r * (nC + 1) + c] = L === R ? null : mergeSide(sideOf(T, L, 'right', false), sideOf(T, R, 'left', false));
    }
    T.hE = new Array((nR + 1) * nC);
    for (let r = 0; r <= nR; r++) for (let c = 0; c < nC; c++) {
      const A = r > 0 ? T.occ[(r - 1) * nC + c] : -1, B = r < nR ? T.occ[r * nC + c] : -1;
      T.hE[r * nC + c] = A === B ? null : mergeSide(sideOf(T, A, 'bottom', false), sideOf(T, B, 'top', false));
    }
    return T;
  }

  // =====================================================================================
  // flowing blocks into areas (pages, table cells, headers, text boxes)
  // st = {i: block index, line: next line of a split paragraph, sub: table state}
  // =====================================================================================
  function newState() { return { i: 0, line: 0, sub: null }; }
  function cloneState(s) {
    if (!s) return s;
    return { i: s.i, line: s.line, sub: s.sub ? cloneTS(s.sub) : null };
  }
  function cloneTS(t) {
    const cs = new Map();
    t.cs.forEach((v, k) => cs.set(k, cloneState(v)));
    return { r: t.r, cs, started: t.started, cont: t.cont };
  }
  function paraFull(b) { return b.bt + b.linesH + b.bb; }
  function remainingH(blocks, st) {
    let h = 0;
    for (let i = st ? st.i : 0; i < blocks.length; i++) {
      const b = blocks[i], partial = !!st && i === st.i;
      if (b.kind === 'para') {
        if (partial && st.line > 0) { for (let k = st.line; k < b.lines.length; k++) h += b.lines[k].h; h += b.bb + b.sa; }
        else h += b.sb + paraFull(b) + b.sa;
      } else if (b.kind === 'table') {
        h += (partial && st.sub && st.sub.started ? tableRemainingH(b, st.sub) : b.sb + b.totalH) + b.sa;
      } else if (b.kind === 'image' || b.kind === 'rule') h += b.sb + b.h + b.sa;
      else if (b.kind === 'spacer') h += b.h;
    }
    return h;
  }
  function tableRemainingH(T, ts) {
    let h = T.headerCount && ts.r >= T.headerCount ? T.headerH : 0;
    for (let r = ts.r; r < T.nRows; r++) h += ts.cont === r ? contNeed(T, ts, r) : T.rows[r].h;
    return h;
  }
  function contNeed(T, ts, r) {
    let need = 1;
    for (let c = 0; c < T.nCols; c++) {
      const ci = T.occ[r * T.nCols + c];
      if (ci < 0) continue;
      const cell = T.cells[ci];
      const h = cell.pad.t + cell.pad.b + remainingH(cell.blocks, ts.cs.get(ci) || null);
      if (h > need) need = h;
    }
    return need;
  }
  function firstPart(b) {
    if (b.kind === 'para') {
      const n = b.lines.length, k = Math.min(n, b.widow ? (n <= 3 ? n : 2) : 1);
      let h = b.sb + b.bt;
      for (let q = 0; q < k; q++) h += b.lines[q].h;
      return k >= n ? h + b.bb : h;
    }
    if (b.kind === 'table') return b.sb + b.headerH + (b.nRows > b.headerCount ? b.rows[b.headerCount].h : 0);
    if (b.kind === 'image' || b.kind === 'rule') return b.sb + b.h;
    return 0;
  }
  function chainNeed(blocks, i) {
    let need = 0;
    for (let n = 0; i < blocks.length && n < 64; i++, n++) {
      const b = blocks[i];
      if (b.kind === 'break' || (n > 0 && b.pbb)) break;   // a forced break ends the chain
      if (b.kind === 'para' && b.kwn) { need += b.sb + paraFull(b) + b.sa; continue; }
      need += firstPart(b);
      break;
    }
    return need;
  }
  function placePara(b, st, avail, fresh, o) {
    const lines = b.lines, n = lines.length, start = st.line, isFirst = start === 0;
    const sb = isFirst ? (fresh && o.suppressTop ? 0 : b.sb) : 0;
    const bt = isFirst ? b.bt : 0;
    const room = avail - sb - bt;
    let k = start, h = 0;
    while (k < n) {
      const lh = lines[k].h + (k === n - 1 ? b.bb : 0);
      if (h + lh > room + EPS) break;
      h += lh; k++;
    }
    let take = k - start;
    if (take < n - start) {
      if (b.keepLines && isFirst && !fresh && sb + paraFull(b) <= o.fullH + EPS) take = 0;
      else if (b.widow) {
        if (n - (start + take) === 1 && take > 0) take--;
        if (isFirst && take === 1 && n > 1) take = 0;
      }
      if (take === 0 && fresh) take = Math.max(1, k - start);
    }
    if (take <= 0) return null;
    const to = start + take, last = to === n;
    let lh = 0;
    for (let q = start; q < to; q++) lh += lines[q].h;
    st.line = last ? 0 : to;
    return { kind: 'para', b, from: start, to, first: isFirst, last, sb, h: sb + bt + lh + (last ? b.bb : 0), done: last };
  }
  function placeTable(T, st, avail, fresh, o) {
    const ts = st.sub || (st.sub = { r: 0, cs: new Map(), started: false, cont: -1 });
    const rowsOut = [];
    const sb = ts.started ? 0 : (fresh && o.suppressTop ? 0 : T.sb);
    let y = sb;
    const fullH = isFinite(o.fullH) ? o.fullH : Infinity;
    if (ts.started && T.headerCount > 0 && ts.r >= T.headerCount && T.headerH <= fullH * 0.5) {
      for (let r = 0; r < T.headerCount; r++) { rowsOut.push({ r, y: 0, h: T.rows[r].h, hdr: true, cont: false, split: false, force: false }); y += T.rows[r].h; }
    }
    const hdrH = T.headerCount > 0 && T.headerH <= fullH * 0.5 ? T.headerH : 0;
    let data = 0, placed = 0;
    while (ts.r < T.nRows) {
      const r = ts.r, row = T.rows[r], cont = ts.cont === r;
      const need = cont ? contNeed(T, ts, r) : row.h;
      const room = avail - y;
      const nothingYet = fresh && data === 0 && (r >= T.headerCount || T.headerCount === 0 ? true : placed === r);
      if (!cont && row.group > r) {
        let gH = 0;
        for (let q = r; q <= row.group; q++) gH += T.rows[q].h;
        if (gH > room + EPS && !nothingYet && gH <= fullH - hdrH - sb + EPS) break;
      }
      if (need <= room + EPS) {
        rowsOut.push({ r, y: 0, h: need, hdr: false, cont, split: false, force: false });
        y += need; ts.r++; if (cont) ts.cont = -1;
        placed++; if (r >= T.headerCount) data++;
        continue;
      }
      if (row.canSplit && room > 2) {
        if (nothingYet || splitWorthwhile(T, ts, r, room)) {
          rowsOut.push({ r, y: 0, h: room, hdr: false, cont, split: true, force: nothingYet });
          y += room; ts.cont = r; placed++; if (r >= T.headerCount) data++;
          break;
        }
      }
      if (nothingYet) {
        rowsOut.push({ r, y: 0, h: need, hdr: false, cont, split: false, force: true });
        y += need; ts.r++; if (cont) ts.cont = -1; placed++; if (r >= T.headerCount) data++;
        break;
      }
      break;
    }
    if (!placed || (!fresh && data === 0 && T.nRows > T.headerCount && ts.r <= T.headerCount && !ts.started)) {
      // nothing placed, or only header rows would stay behind on this page: move the table on
      ts.r = ts.started ? ts.r : 0;
      if (!ts.started) { ts.cs = new Map(); ts.cont = -1; }
      if (!placed || !ts.started) { if (!ts.started) st.sub = null; return null; }
    }
    ts.started = true;
    let yy = 0;
    for (const e of rowsOut) { e.y = yy; yy += e.h; }
    const frag = layoutFragment(T, ts, rowsOut);
    const done = ts.r >= T.nRows;
    if (done) st.sub = null;
    return { kind: 'table', b: T, frag, sb, h: y, done };
  }
  function splitWorthwhile(T, ts, r, room) {
    let any = false;
    for (let c = 0; c < T.nCols; c++) {
      const ci = T.occ[r * T.nCols + c];
      if (ci < 0 || (c > 0 && T.occ[r * T.nCols + c - 1] === ci)) continue;
      const cell = T.cells[ci];
      const s0 = ts.cs.get(ci);
      const st = s0 ? cloneState(s0) : newState();
      if (st.i >= cell.blocks.length) continue;
      const res = fillFlow(cell.blocks, st, room - cell.pad.t - cell.pad.b, { body: false, atTop: false, fullH: Infinity });
      if (res.items.length) any = true;
    }
    return any;
  }
  function layoutFragment(T, ts, rowsOut) {
    const recs = [];
    const nC = T.nCols;
    const seen = new Set();
    for (let k = 0; k < rowsOut.length; k++) {
      const e = rowsOut[k];
      for (let c = 0; c < nC; c++) {
        const ci = T.occ[e.r * nC + c];
        if (ci < 0) continue;
        const key = e.hdr ? -1 - ci : ci;
        if (seen.has(key)) continue;
        seen.add(key);
        const cell = T.cells[ci];
        let k2 = k;
        while (k2 + 1 < rowsOut.length && rowsOut[k2 + 1].hdr === e.hdr && rowsOut[k2 + 1].r === rowsOut[k2].r + 1 && rowsOut[k2 + 1].r <= cell.r + cell.rs - 1) k2++;
        const top = e.y, h = rowsOut[k2].y + rowsOut[k2].h - e.y;
        const firstHere = e.hdr || (e.r === cell.r && !e.cont && !ts.cs.has(ci));
        const lastHere = e.hdr || (rowsOut[k2].r === cell.r + cell.rs - 1 && !rowsOut[k2].split);
        const state = e.hdr ? newState() : (ts.cs.get(ci) || newState());
        const innerH = h - cell.pad.t - cell.pad.b;
        const force = e.force || rowsOut[k2].force || !rowsOut[k2].split;
        let res = { items: [], used: 0, done: state.i >= cell.blocks.length };
        if (state.i < cell.blocks.length) res = fillFlow(cell.blocks, state, innerH, { body: false, atTop: force, fullH: Infinity });
        if (!e.hdr) { if (lastHere) ts.cs.delete(ci); else ts.cs.set(ci, state); }
        let dy = 0;
        if (firstHere && lastHere && res.done && cell.vAlign !== 'top') {
          const free = innerH - res.used;
          if (free > 0) dy = cell.vAlign === 'middle' ? free / 2 : free;
        }
        recs.push({ ci, top, h, items: res.items, dy, clip: T.rows[cell.r].exact || cell.clip });
      }
    }
    return { rows: rowsOut, cells: recs };
  }
  // o: {body, atTop, suppressTop, fullH}
  function fillFlow(blocks, st, avail, o) {
    const items = [];
    let y = 0, guard = 0;
    while (st.i < blocks.length) {
      if (++guard > 1e6) break;
      const b = blocks[st.i];
      const fresh = o.atTop && items.length === 0 && y <= EPS;
      if (b.kind === 'break') {
        st.i++; st.line = 0; st.sub = null;
        if (o.body) return { items, used: y, done: st.i >= blocks.length, brk: true };
        continue;
      }
      if (st.line === 0 && !st.sub && o.body && !fresh) {
        if (b.pbb) return { items, used: y, done: false };
        if (b.kwn) {
          const need = chainNeed(blocks, st.i);
          if (need > avail - y + EPS && need <= o.fullH + EPS) return { items, used: y, done: false };
        }
      }
      let it = null;
      if (b.kind === 'para') it = placePara(b, st, avail - y, fresh, o);
      else if (b.kind === 'table') it = placeTable(b, st, avail - y, fresh, o);
      else if (b.kind === 'image' || b.kind === 'rule') {
        const sb = fresh && o.suppressTop ? 0 : b.sb;
        if (sb + b.h <= avail - y + EPS || fresh) it = { kind: b.kind, b, sb, h: sb + b.h, done: true };
      } else if (b.kind === 'spacer') {
        if (b.h <= avail - y + EPS) { y += b.h; st.i++; continue; }
        st.i++;
        y = Math.max(y, avail);
        return { items, used: y, done: st.i >= blocks.length };
      } else { st.i++; continue; }
      if (!it) return { items, used: y, done: false };
      it.y = y;
      items.push(it);
      y += it.h;
      if (!it.done) return { items, used: y, done: false };
      y += b.sa;
      st.i++; st.line = 0; st.sub = null;
    }
    return { items, used: y, done: true };
  }
  function flowHeight(blocks) {
    let h = remainingH(blocks, null);
    const last = blocks[blocks.length - 1];
    if (last && last.sa) h -= last.sa;
    return Math.max(0, h);
  }

  // =====================================================================================
  // drawing
  // =====================================================================================
  class Writer {
    constructor(doc, pi, stats) {
      this.doc = doc; this.pi = pi; this.stats = stats || null; this.ops = []; this.fonts = Object.create(null); this.imgs = Object.create(null);
      this.st = { font: '', size: -1, fill: '', tw: 0, tc: 0, ts: 0, tz: 1 };
      this.stack = []; this.links = []; this.xf = null;
    }
    fontRes(name) { let r = this.fonts[name]; if (!r) r = this.fonts[name] = this.doc.useFont(this.pi, name); return r; }
    imgRes(img) { let r = this.imgs[img.id]; if (!r) r = this.imgs[img.id] = this.doc.useImage(this.pi, img); return r; }
    fill(op, out) { if (op !== this.st.fill) { (out || this.ops).push(op); this.st.fill = op; } }
    tf(font, size, out) {
      if (font !== this.st.font || Math.abs(size - this.st.size) > 1e-4) { out.push('/' + this.fontRes(font) + ' ' + fmt(size) + ' Tf'); this.st.font = font; this.st.size = size; }
    }
    tw(v, out) { if (Math.abs(v - this.st.tw) > 1e-4) { out.push(fmt(v) + ' Tw'); this.st.tw = v; } }
    tc(v, out) { if (Math.abs(v - this.st.tc) > 1e-4) { out.push(fmt(v) + ' Tc'); this.st.tc = v; } }
    ts(v, out) { if (Math.abs(v - this.st.ts) > 1e-4) { out.push(fmt(v) + ' Ts'); this.st.ts = v; } }
    tz(v, out) { if (Math.abs(v - this.st.tz) > 1e-5) { out.push(fmt(v * 100) + ' Tz'); this.st.tz = v; } }
    rect(x, y, w, h, op) {
      if (!(w > 0 && h > 0)) return;
      this.fill(op);
      this.ops.push(fmt(x) + ' ' + fmt(y) + ' ' + fmt(w) + ' ' + fmt(h) + ' re f');
    }
    image(img, x, y, w, h) {
      if (!img || img.placeholder) { this.frame(x, y, w, h); return; }
      this.ops.push('q ' + fmt(w) + ' 0 0 ' + fmt(h) + ' ' + fmt(x) + ' ' + fmt(y) + ' cm /' + this.imgRes(img) + ' Do Q');
    }
    frame(x, y, w, h) {
      if (!(w > 0 && h > 0)) return;
      const t = Math.min(0.75, w / 4, h / 4);
      this.fill('0.94 g');
      this.ops.push(fmt(x) + ' ' + fmt(y) + ' ' + fmt(w) + ' ' + fmt(h) + ' re f');
      this.fill('0.7 g');
      this.ops.push([[x, y, w, t], [x, y + h - t, w, t], [x, y, t, h], [x + w - t, y, t, h]].map((a) => a.map(fmt).join(' ') + ' re').join(' ') + ' f');
    }
    save() { this.ops.push('q'); this.stack.push(Object.assign({}, this.st)); }
    restore() { this.ops.push('Q'); const s = this.stack.pop(); if (s) this.st = s; }
    link(x0, y0, x1, y1, uri) {
      const l = this.links[this.links.length - 1];
      if (l && l.uri === uri && Math.abs(l.y0 - y0) < 0.5 && Math.abs(l.y1 - y1) < 0.5 && Math.abs(l.x1 - x0) < 1.5) { l.x1 = Math.max(l.x1, x1); return; }
      this.links.push({ x0, y0, x1, y1, uri, xf: this.xf });
    }
    flush() {
      if (this.ops.length) { this.doc.addContent(this.pi, this.ops.join('\n')); this.ops = []; }
      if (this.links.length) { addLinks(this.doc, this.pi, this.links); this.links = []; }
    }
  }
  function safeUri(u) {
    u = String(u).trim();
    if (!u || u[0] === '#' || /^\s*(javascript|vbscript|data):/i.test(u)) return null;
    try { u = encodeURI(decodeURI(u)); } catch (e) { try { u = encodeURI(u); } catch (e2) { return null; } }
    return u.replace(/[^\x21-\x7e]/g, '');
  }
  function addLinks(doc, pi, links) {
    const BT = P();
    let geo = null;
    try { const g = doc.getPages()[pi]; if (g) geo = { box: g.box, rot: g.rotate }; } catch (e) { geo = null; }
    const toUser = (x, y) => {
      if (!geo) return [x, y];
      const b = geo.box, W = b[2] - b[0], H = b[3] - b[1];
      switch (geo.rot) {
        case 90: return [b[0] + W - y, b[1] + x];
        case 180: return [b[0] + W - x, b[1] + H - y];
        case 270: return [b[0] + y, b[1] + H - x];
        default: return [b[0] + x, b[1] + y];
      }
    };
    let page;
    try { page = doc.getPageDict(pi); } catch (e) { return; }
    let annots = doc.resolve(page.get('Annots'));
    annots = Array.isArray(annots) ? annots.slice() : [];
    for (const l of links) {
      const uri = safeUri(l.uri);
      if (!uri) continue;
      let pts = [[l.x0, l.y0], [l.x1, l.y0], [l.x1, l.y1], [l.x0, l.y1]];
      if (l.xf) { const m = l.xf; pts = pts.map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]); }
      pts = pts.map(([x, y]) => toUser(x, y));
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const rect = [Math.min.apply(null, xs), Math.min.apply(null, ys), Math.max.apply(null, xs), Math.max.apply(null, ys)].map((v) => Math.round(v * 100) / 100);
      const bytes = new Uint8Array(uri.length);
      for (let k = 0; k < uri.length; k++) bytes[k] = uri.charCodeAt(k) & 127;
      const action = new Map([['Type', BT.N('Action')], ['S', BT.N('URI')], ['URI', new BT.PdfString(bytes, false)]]);
      const a = new Map([['Type', BT.N('Annot')], ['Subtype', BT.N('Link')], ['Rect', rect], ['Border', [0, 0, 0]], ['A', action]]);
      annots.push(typeof doc.add === 'function' ? doc.add(a) : a);
    }
    if (annots.length) page.set('Annots', annots);
  }

  const SEGS = [];
  function seg(i, t, k, e, x, w, r, ws) {
    let g = SEGS[i];
    if (!g) g = SEGS[i] = { t: 0, k: 0, e: 0, x: 0, w: 0, r: null, ws: 0 };
    g.t = t; g.k = k; g.e = e; g.x = x; g.w = w; g.r = r; g.ws = ws;
  }
  function drawLine(W, b, L, colX, baseY) {
    const enc = b.enc;
    if (L.to <= L.from && !L.hy) return;
    const s = b.s, N = b.N, c = enc.codes, pre = enc.pre, ri = enc.runIdx, runs = enc.runs;
    let x = colX + L.x0, ws = 0;
    // a line holding one slightly too wide word (see SQUEEZE) is condensed to fit
    const room = L.xr - L.x0, sq = !b.noWrap && L.w > room + 0.05 && L.w > 0 ? Math.max(0.5, room / L.w) : 1;
    const extra = sq < 1 ? 0 : L.xr - L.x0 - L.w, al = N.align;
    if (al === 'center') x += extra / 2;
    else if (al === 'right') x += extra;
    else if (extra > 0.001 && L.sp > 0 && (al === 'distribute' || (al === 'justify' && !L.last && !L.forced))) ws = extra / L.sp;
    let ns = 0, k = L.from;
    while (k < L.to) {
      const ch = c[k], rk = ri[k], r = runs[rk];
      if (ch < 32) {
        if (ch === TAB) { const tw = (enc.tabW ? enc.tabW[k] : 0) * sq; seg(ns++, 1, k, k + 1, x, tw, r, 0); x += tw; }
        else if (ch === OBJ) { const w = r.objW * s; seg(ns++, 2, k, k + 1, x, w, r, 0); x += w; }
        k++;
        continue;
      }
      let e = k + 1;
      while (e < L.to && ri[e] === rk && c[e] >= 32) e++;
      const wsx = L.lt >= 0 && k < L.lt ? 0 : ws;
      let w = (pre[e] - pre[k]) * s * sq;
      if (wsx) { let nsp = 0; for (let q = k; q < e; q++) if (c[q] === 32) nsp++; w += nsp * wsx; }
      seg(ns++, 0, k, e, x, w, r, wsx);
      x += w; k = e;
    }
    if (L.hy && enc.n) {
      const r = runs[ri[Math.min(L.to, enc.n - 1)]];
      seg(ns++, 3, 0, 0, x, (r.f.w[45] * r.size * r.hs + r.cs) * s * sq, r, 0);
    }
    // 1. highlights (behind the text)
    let hx0 = 0, hx1 = 0, hy0 = 0, hy1 = 0, hop = null;
    for (let q = 0; q < ns; q++) {
      const g = SEGS[q], r = g.r;
      if (!r.hlOp || g.w <= 0) continue;
      const sz = r.size * s, y0 = baseY + r.rise * s - r.f.desc * sz, y1 = baseY + r.rise * s + r.f.asc * sz;
      if (hop === r.hlOp && Math.abs(hx1 - g.x) < 0.01) { hx1 = g.x + g.w; hy0 = Math.min(hy0, y0); hy1 = Math.max(hy1, y1); continue; }
      if (hop) W.rect(hx0, hy0, hx1 - hx0, hy1 - hy0, hop);
      hop = r.hlOp; hx0 = g.x; hx1 = g.x + g.w; hy0 = y0; hy1 = y1;
    }
    if (hop) W.rect(hx0, hy0, hx1 - hx0, hy1 - hy0, hop);
    // 2. text: one BT..ET per line, Td moves between segments, state changes only when needed
    let T = null, tdX = 0;
    for (let q = 0; q < ns; q++) {
      const g = SEGS[q], r = g.r;
      let str = null, gx = g.x;
      if (g.t === 0) str = lit(c, g.k, g.e);
      else if (g.t === 3) str = '-';
      else if (g.t === 1 && enc.tabL && enc.tabL[g.k] && g.w > 0) {
        const lc = enc.tabL[g.k], cw = (r.f.w[lc] * r.size * r.hs + r.cs) * s;
        if (cw > 0) {
          const gap = cw * 0.6, cnt = Math.floor((g.w - 2 * gap) / cw);
          if (cnt > 0) { const ch = String.fromCharCode(lc); str = (ESC_TEST.test(ch) ? escOne(ch) : ch).repeat(cnt); gx = g.x + g.w - gap - cnt * cw; }
        }
      }
      if (str === null) continue;
      if (!T) { T = ['BT ' + fmt(gx) + ' ' + fmt(baseY) + ' Td']; tdX = gx; }
      else if (Math.abs(gx - tdX) > 0.0005) { T.push(fmt(gx - tdX) + ' 0 Td'); tdX = gx; }
      W.tf(r.font, r.size * s, T);
      W.fill(r.op, T);
      W.tz(r.hs * sq, T);
      // Tc and Tw are scaled by Tz (horizontal scaling) too, so they are given in unscaled units
      W.tw(g.t === 0 ? g.ws / r.hs : W.st.tw, T);
      W.ts(r.rise * s, T);
      W.tc(r.cs * s / r.hs, T);
      T.push('(' + str + ') Tj');
    }
    if (T) { T.push('ET'); W.ops.push(T.join(' ')); }
    // 3. decorations, inline images, links
    let u = null;
    const flushU = () => {
      if (!u) return;
      if (u.dbl) { W.rect(u.x0, u.y + u.h * 0.9, u.x1 - u.x0, u.h * 0.7, u.op); W.rect(u.x0, u.y - u.h * 0.9, u.x1 - u.x0, u.h * 0.7, u.op); }
      else W.rect(u.x0, u.y, u.x1 - u.x0, u.h, u.op);
      u = null;
    };
    for (let q = 0; q < ns; q++) {
      const g = SEGS[q], r = g.r;
      const sz = r.size * s, by = baseY + r.rise * s;
      if (g.t === 2) { flushU(); W.image(r.obj, g.x, by, g.w, r.objH * s); }
      if (r.ul && g.w > 0 && g.t !== 2 && !r.marker) {
        const th = Math.max(0.35, 0.05 * sz), y = by - 0.1 * sz - th / 2, op = r.ulOp || r.op, dbl = r.ul === 2;
        if (u && u.op === op && u.dbl === dbl && Math.abs(u.y - y) < 0.01 && Math.abs(u.h - th) < 0.01 && Math.abs(u.x1 - g.x) < 0.01) u.x1 = g.x + g.w;
        else { flushU(); u = { x0: g.x, x1: g.x + g.w, y, h: th, op, dbl }; }
      } else flushU();
      if (r.strike && g.w > 0 && g.t !== 2) {
        const th = Math.max(0.35, 0.05 * sz);
        W.rect(g.x, by + r.f.strike * sz - th / 2, g.w, th, r.op);
      }
      if (r.link && g.w > 0) {
        const top = g.t === 2 ? by + r.objH * s : by + r.f.asc * sz, bot = g.t === 2 ? by : by - r.f.desc * sz;
        W.link(g.x, bot, g.x + g.w, top, r.link);
      }
    }
    flushU();
  }
  function drawPara(W, it, colX, top) {
    const b = it.b, N = b.N, lines = b.lines;
    let y = top - it.sb;
    const boxTop = it.first && b.joinPrev ? top : y;
    if (it.first) y -= b.bt;
    let lh = 0;
    for (let k = it.from; k < it.to; k++) lh += lines[k].h;
    let boxBot = y - lh - (it.last ? b.bb : 0);
    if (it.last && b.joinNext) boxBot -= b.sa;
    const bd = N.border;
    if (N.shading || bd) {
      const xl = colX + Math.min(N.left, N.left + N.firstOff) - (bd && bd.l ? bd.l.sp : 0);
      const xr = colX + b.width - N.right + (bd && bd.r ? bd.r.sp : 0);
      const drawTop = it.first && !b.joinPrev && bd && bd.t, drawBot = it.last && !b.joinNext && bd && bd.b;
      if (N.shading) {
        const t = drawTop ? boxTop - bd.t.w : boxTop, bt = drawBot ? boxBot + bd.b.w : boxBot;
        W.rect(xl, bt, xr - xl, t - bt, N.shading);
      }
      if (bd) {
        const lw = bd.l ? bd.l.w : 0, rw = bd.r ? bd.r.w : 0;
        if (drawTop) W.rect(xl - lw, boxTop - bd.t.w, xr - xl + lw + rw, bd.t.w, bd.t.op);
        if (drawBot) W.rect(xl - lw, boxBot, xr - xl + lw + rw, bd.b.w, bd.b.op);
        if (bd.l) W.rect(xl - lw, boxBot, lw, boxTop - boxBot, bd.l.op);
        if (bd.r) W.rect(xr, boxBot, rw, boxTop - boxBot, bd.r.op);
      }
    }
    for (let k = it.from; k < it.to; k++) {
      const L = lines[k];
      drawLine(W, b, L, colX, y - L.base);
      y -= L.h;
    }
  }
  function drawTable(W, T, frag, colX, top) {
    const left = colX + T.x;
    for (const rec of frag.cells) {
      const cell = T.cells[rec.ci];
      if (cell.fillOp) W.rect(left + T.colX[cell.c], top - rec.top - rec.h, cell.w, rec.h, cell.fillOp);
    }
    for (const rec of frag.cells) {
      if (!rec.items.length) continue;
      const cell = T.cells[rec.ci];
      const cx = left + T.colX[cell.c] + cell.pad.l, ctop = top - rec.top - cell.pad.t - rec.dy;
      if (rec.clip) {
        W.save();
        W.ops.push(fmt(left + T.colX[cell.c]) + ' ' + fmt(top - rec.top - rec.h) + ' ' + fmt(cell.w) + ' ' + fmt(rec.h) + ' re W n');
      }
      drawItems(W, rec.items, cx, ctop);
      if (rec.clip) W.restore();
    }
    drawTableBorders(W, T, frag, left, top);
  }
  function hStyle(T, a, b, c) {
    const nC = T.nCols;
    if (a && b && a.r + 1 === b.r && !a.split && !b.cont) return T.hE[b.r * nC + c];
    const A = a ? T.occ[a.r * nC + c] : -1, B = b ? T.occ[b.r * nC + c] : -1;
    return mergeSide(a ? sideOf(T, A, 'bottom', !b) : null, b ? sideOf(T, B, 'top', !a) : null);
  }
  function drawTableBorders(W, T, frag, left, top) {
    const rows = frag.rows, nC = T.nCols, cx = T.colX;
    if (!rows.length) return;
    const acc = new Map();
    const add = (op, x, y, w, h) => {
      if (!(w > 0 && h > 0)) return;
      let a = acc.get(op);
      if (!a) acc.set(op, a = []);
      a.push(fmt(x) + ' ' + fmt(y) + ' ' + fmt(w) + ' ' + fmt(h) + ' re');
    };
    const vw = (e, c) => { if (!e) return 0; const s = T.vE[e.r * (nC + 1) + c]; return s ? s.w : 0; };
    for (let c = 0; c <= nC; c++) {
      let run = null, y0 = 0, y1 = 0;
      for (let k = 0; k < rows.length; k++) {
        const e = rows[k], st = T.vE[e.r * (nC + 1) + c];
        const yt = top - e.y, yb = top - e.y - e.h;
        if (run && st && st.w === run.w && st.op === run.op && Math.abs(y0 - yt) < 0.01) { y0 = yb; continue; }
        if (run) add(run.op, left + cx[c] - run.w / 2, y0, run.w, y1 - y0);
        run = st; y1 = yt; y0 = yb;
      }
      if (run) add(run.op, left + cx[c] - run.w / 2, y0, run.w, y1 - y0);
    }
    for (let k = 0; k <= rows.length; k++) {
      const a = k > 0 ? rows[k - 1] : null, b = k < rows.length ? rows[k] : null;
      const y = b ? top - b.y : top - a.y - a.h;
      let run = null, c0 = 0;
      for (let c = 0; c <= nC; c++) {
        const st = c < nC ? hStyle(T, a, b, c) : null;
        if (run && st && st.w === run.w && st.op === run.op) continue;
        if (run) {
          const eL = Math.max(vw(a, c0), vw(b, c0)) / 2, eR = Math.max(vw(a, c), vw(b, c)) / 2;
          add(run.op, left + cx[c0] - eL, y - run.w / 2, cx[c] - cx[c0] + eL + eR, run.w);
        }
        run = st; c0 = c;
      }
    }
    for (const [op, list] of acc) { W.fill(op); W.ops.push(list.join(' ') + ' f'); }
  }
  function drawItems(W, items, x, top) {
    for (const it of items) {
      const y = top - it.y;
      try {
        if (it.kind === 'para') drawPara(W, it, x, y);
        else if (it.kind === 'table') drawTable(W, it.b, it.frag, x, y - it.sb);
        else if (it.kind === 'image') { const b = it.b; W.image(b.img || { placeholder: true }, x + b.x, y - it.sb - b.h, b.w, b.h); }
        else if (it.kind === 'rule') { const b = it.b; W.rect(x + b.x, y - it.sb - b.h, b.len, b.h, b.op); }
      } catch (e) { warn(W.stats, 'Part of a page could not be drawn: ' + (e && e.message ? e.message : e)); }
    }
  }

  // =====================================================================================
  // images given as bytes (embedded once per document; duplicates share one XObject)
  // =====================================================================================
  function sniff(b, mime) {
    if (b[0] === 0xFF && b[1] === 0xD8) return 'jpeg';
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return 'png';
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'gif';
    if (b[0] === 0x42 && b[1] === 0x4D) return 'bmp';
    if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45) return 'webp';
    const m = String(mime || '').toLowerCase();
    if (m.indexOf('svg') >= 0) return 'svg';
    let head = '';
    for (let i = 0; i < Math.min(b.length, 256); i++) head += String.fromCharCode(b[i]);
    if (/<svg[\s>]/i.test(head) || (/^\s*<\?xml/i.test(head) && /svg/i.test(head))) return 'svg';
    if (m.indexOf('emf') >= 0 || m.indexOf('wmf') >= 0) return 'metafile';
    return m.replace(/^image\//, '') || 'unknown';
  }
  async function decodeInBrowser(bytes, mime) {
    if (typeof Blob === 'undefined') return null;
    const blob = new Blob([bytes], { type: mime || '' });
    let src = null;
    if (typeof createImageBitmap === 'function') { try { src = await createImageBitmap(blob); } catch (e) { src = null; } }
    if (!src && typeof Image !== 'undefined' && typeof URL !== 'undefined' && URL.createObjectURL) {
      const url = URL.createObjectURL(blob);
      try {
        src = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = url; });
      } catch (e) { src = null; } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
    }
    if (!src) return null;
    let w = src.naturalWidth || src.width, h = src.naturalHeight || src.height;
    if (!(w > 0 && h > 0)) return null;
    const k = Math.min(1, Math.sqrt(24e6 / (w * h)));
    w = Math.max(1, Math.round(w * k)); h = Math.max(1, Math.round(h * k));
    let cv = null;
    if (typeof OffscreenCanvas !== 'undefined') cv = new OffscreenCanvas(w, h);
    else if (typeof document !== 'undefined') { cv = document.createElement('canvas'); cv.width = w; cv.height = h; }
    if (!cv) return null;
    const g = cv.getContext('2d');
    g.drawImage(src, 0, 0, w, h);
    return { rgba: g.getImageData(0, 0, w, h).data, width: w, height: h };
  }
  // Adam7-interlaced PNG -> the same picture as a non-interlaced PNG (BTPdf.embedPng reads only those); null if not applicable
  async function deinterlacePng(b) {
    const u32 = (p) => ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
    let p = 8, w = 0, h = 0, bd = 8, ct = 0, il = 0, len = 0;
    const idat = [], keep = [];
    for (let guard = 0; p + 8 <= b.length && guard < 100000; guard++) {
      const L = u32(p), type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
      if (p + 12 + L > b.length) break;
      const d = b.subarray(p + 8, p + 8 + L);
      if (type === 'IHDR') { w = u32(p + 8); h = u32(p + 12); bd = d[8]; ct = d[9]; il = d[12]; }
      else if (type === 'IDAT') { idat.push(d); len += L; }
      else if (type === 'PLTE' || type === 'tRNS') keep.push(b.subarray(p, p + 12 + L));
      else if (type === 'IEND') break;
      p += 12 + L;
    }
    const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct];
    if (il !== 1 || !ch || !(w > 0 && h > 0) || w * h > 40e6) return null;
    const BT = P(), all = new Uint8Array(len);
    let o = 0;
    for (const d of idat) { all.set(d, o); o += d.length; }
    const data = await BT.inflate(all);
    const bits = ch * bd, bpp = Math.max(1, bits >> 3), stride = Math.ceil(w * bits / 8);
    const out = new Uint8Array((stride + 1) * h);
    let pos = 0;
    for (const [x0, y0, dx, dy] of [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]) {
      const pw = Math.ceil((w - x0) / dx), ph = Math.ceil((h - y0) / dy);
      if (pw <= 0 || ph <= 0) continue;
      const ps = Math.ceil(pw * bits / 8);
      let prev = new Uint8Array(ps);
      for (let r = 0; r < ph; r++) {
        if (pos + 1 + ps > data.length) return null;
        const ft = data[pos], cur = data.slice(pos + 1, pos + 1 + ps);
        pos += 1 + ps;
        for (let i = 0; i < ps; i++) {
          const a = i >= bpp ? cur[i - bpp] : 0, up = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
          if (ft === 1) cur[i] = (cur[i] + a) & 255;
          else if (ft === 2) cur[i] = (cur[i] + up) & 255;
          else if (ft === 3) cur[i] = (cur[i] + ((a + up) >> 1)) & 255;
          else if (ft === 4) { const pp = a + up - c, pa = Math.abs(pp - a), pb = Math.abs(pp - up), pc = Math.abs(pp - c); cur[i] = (cur[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c)) & 255; }
        }
        const row = (y0 + r * dy) * (stride + 1) + 1;
        for (let i = 0; i < pw; i++) {
          const x = x0 + i * dx;
          if (bits >= 8) { for (let k = 0; k < bpp; k++) out[row + x * bpp + k] = cur[i * bpp + k]; }
          else {
            const sb = i * bits, v = (cur[sb >> 3] >> (8 - bits - (sb & 7))) & ((1 << bits) - 1), ob = x * bits;
            out[row + (ob >> 3)] |= v << (8 - bits - (ob & 7));
          }
        }
        prev = cur;
      }
    }
    const z = await BT.deflate(out);
    const chunk = (type, d) => {
      const c = new Uint8Array(12 + d.length);
      c[0] = d.length >>> 24; c[1] = (d.length >>> 16) & 255; c[2] = (d.length >>> 8) & 255; c[3] = d.length & 255;
      for (let i = 0; i < 4; i++) c[4 + i] = type.charCodeAt(i);
      c.set(d, 8);
      const crc = BT.crc32(c.subarray(4, 8 + d.length)) >>> 0;
      c[8 + d.length] = crc >>> 24; c[9 + d.length] = (crc >>> 16) & 255; c[10 + d.length] = (crc >>> 8) & 255; c[11 + d.length] = crc & 255;
      return c;
    };
    const hdr = b.slice(16, 29);
    hdr[12] = 0;
    const parts = [b.subarray(0, 8), chunk('IHDR', hdr)].concat(keep, [chunk('IDAT', z), chunk('IEND', new Uint8Array(0))]);
    const res = new Uint8Array(parts.reduce((s, x) => s + x.length, 0));
    o = 0;
    for (const x of parts) { res.set(x, o); o += x.length; }
    return res;
  }
  async function embedImage(doc, src, cache, stats) {
    if (!src || typeof src !== 'object') return null;
    if (isImg(src)) return src;
    if (isImg(src.img)) return src.img;
    let bytes = src instanceof Uint8Array ? src : src.bytes || src.data;
    if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
    if (!(bytes instanceof Uint8Array) || bytes.length < 4) return null;
    if (cache.weak && cache.weak.has(bytes)) return cache.weak.get(bytes);
    let key = '';
    try { key = bytes.length + ':' + P().crc32(bytes); } catch (e) { key = ''; }
    if (key && cache.map.has(key)) { const im = cache.map.get(key); if (cache.weak) cache.weak.set(bytes, im); return im; }
    const kind = sniff(bytes, src.mime);
    let img = null;
    try {
      if (kind === 'jpeg') img = doc.embedJpeg(bytes);
      else if (kind === 'png') {
        try { img = await doc.embedPng(bytes); } catch (e) {
          let fixed = null;
          try { fixed = await deinterlacePng(bytes); } catch (e2) { fixed = null; }
          if (fixed) { try { img = await doc.embedPng(fixed); } catch (e3) { img = null; } }
          if (!img) { const d = await decodeInBrowser(bytes, 'image/png'); if (d) img = await doc.embedRgba(d.rgba, d.width, d.height); }
        }
      }
      else if (kind !== 'metafile') { const d = await decodeInBrowser(bytes, src.mime || 'image/' + kind); if (d) img = await doc.embedRgba(d.rgba, d.width, d.height); }
    } catch (e) { img = null; }
    if (!img) warn(stats, 'An image (' + kind + ') could not be embedded; a placeholder box was drawn');
    if (key) cache.map.set(key, img);
    if (cache.weak) cache.weak.set(bytes, img);
    return img;
  }
  async function embedWalk(doc, x, cache, stats, depth) {
    if (!x || typeof x !== 'object' || depth > 16) return;
    if (Array.isArray(x)) { for (const y of x) await embedWalk(doc, y, cache, stats, depth + 1); return; }
    if (x.__k) { await embedWalk(doc, x.spec, cache, stats, depth + 1); return; }
    const k = blockKind(x);
    if (k === 'image') {
      if (!isImg(x) && !isImg(x.img) && !cache.obj.has(x)) cache.obj.set(x, await embedImage(doc, x, cache, stats));
      return;
    }
    if (k === 'table') {
      for (const row of Array.isArray(x.rows) ? x.rows : []) {
        const cells = Array.isArray(row) ? row : (isObj(row) && Array.isArray(row.cells) ? row.cells : []);
        for (const cell of cells) if (isObj(cell)) await embedWalk(doc, cellContent(cell), cache, stats, depth + 1);
      }
      return;
    }
    if (k === 'paragraph' && Array.isArray(x.runs)) {
      for (const r of x.runs) {
        if (isObj(r) && r.image && typeof r.image === 'object' && !isImg(r.image) && !isImg(r.image.img) && !cache.obj.has(r.image)) {
          cache.obj.set(r.image, await embedImage(doc, r.image, cache, stats));
        }
      }
    }
  }
  function newCache() {
    return { map: new Map(), weak: typeof WeakMap !== 'undefined' ? new WeakMap() : null, obj: typeof WeakMap !== 'undefined' ? new WeakMap() : new Map() };
  }

  // =====================================================================================
  // headers / footers
  // =====================================================================================
  function subst(s, page, total) {
    return String(s).replace(/\{page\}|\{PAGE\}/g, String(page)).replace(/\{pages\}|\{PAGES\}|\{total\}|\{NUMPAGES\}/g, String(total));
  }
  function substBlock(x, page, total, depth) {
    if (x == null || depth > 12) return x;
    if (typeof x === 'string' || typeof x === 'number') return subst(x, page, total);
    if (Array.isArray(x)) return x.map((y) => substBlock(y, page, total, depth + 1));
    if (!isObj(x)) return x;
    const k = blockKind(x);
    if (k === 'paragraph') {
      const o = Object.assign({}, x);
      if (o.text != null) o.text = subst(o.text, page, total);
      if (Array.isArray(o.runs)) o.runs = o.runs.map((r) => (typeof r === 'string' ? subst(r, page, total) : isObj(r) && r.text != null ? Object.assign({}, r, { text: subst(r.text, page, total) }) : r));
      return o;
    }
    if (k === 'table') {
      const o = Object.assign({}, x);
      o.rows = (Array.isArray(x.rows) ? x.rows : []).map((row) => {
        const cells = Array.isArray(row) ? row : isObj(row) && Array.isArray(row.cells) ? row.cells : [];
        const nc = cells.map((cell) => {
          if (!isObj(cell)) return substBlock(cell, page, total, depth + 1);
          const c2 = Object.assign({}, cell);
          for (const key of ['content', 'blocks', 'paragraphs', 'text']) if (c2[key] !== undefined) c2[key] = substBlock(c2[key], page, total, depth + 1);
          return c2;
        });
        return Array.isArray(row) ? nc : Object.assign({}, row, { cells: nc });
      });
      return o;
    }
    return x;
  }
  function normHF(v) {
    if (v == null || v === false || v === '') return null;
    return v;
  }

  // =====================================================================================
  // sections / pages
  // =====================================================================================
  function normPage(o, prev) {
    o = o || {};
    let w = num(o.width != null ? o.width : o.pageWidth, prev ? prev.width : 595.28);
    let h = num(o.height != null ? o.height : o.pageHeight, prev ? prev.height : 841.89);
    const sz = o.size != null ? o.size : o.pageSize;
    if (typeof sz === 'string' && PAGE_SIZES[sz.toUpperCase()]) { w = PAGE_SIZES[sz.toUpperCase()][0]; h = PAGE_SIZES[sz.toUpperCase()][1]; }
    else if (Array.isArray(sz) && sz.length >= 2) { w = num(sz[0], w); h = num(sz[1], h); }
    const orient = String(o.orientation || '').toLowerCase();
    if ((orient === 'landscape' && w < h) || (orient === 'portrait' && w > h)) { const t = w; w = h; h = t; }
    w = clamp(w, 36, 14400); h = clamp(h, 36, 14400);
    const m0 = prev ? prev.margins : { top: 72, right: 72, bottom: 72, left: 72 };
    const mv = o.margins != null ? o.margins : o.margin;
    let m;
    if (mv == null) m = Object.assign({}, m0);
    else if (typeof mv === 'number' || typeof mv === 'string') { const v = Math.max(0, num(mv, 72)); m = { top: v, right: v, bottom: v, left: v }; }
    else if (isObj(mv)) m = { top: Math.max(0, num(mv.top, m0.top)), right: Math.max(0, num(mv.right, m0.right)), bottom: Math.max(0, num(mv.bottom, m0.bottom)), left: Math.max(0, num(mv.left, m0.left)) };
    else m = Object.assign({}, m0);
    // keep a usable content area
    const fitM = (a, b, size) => { const minC = Math.min(36, size * 0.5); if (size - a - b < minC) { const k = Math.max(0, size - minC) / Math.max(0.001, a + b); return [a * k, b * k]; } return [a, b]; };
    [m.left, m.right] = fitM(m.left, m.right, w);
    [m.top, m.bottom] = fitM(m.top, m.bottom, h);
    const hd = num(o.headerDistance, prev && o.margins == null ? prev.headerDistance : Math.min(36, m.top / 2));
    const fd = num(o.footerDistance, prev && o.margins == null ? prev.footerDistance : Math.min(36, m.bottom / 2));
    return { width: w, height: h, margins: m, headerDistance: Math.max(0, hd), footerDistance: Math.max(0, fd) };
  }

  class Layout {
    constructor(opts) {
      opts = opts || {};
      this.doc = opts.doc || P().createDocument();
      this.stats = newStats();
      this.defs = {
        font: opts.font != null ? opts.font : opts.family != null ? opts.family : 'Helvetica', size: num(opts.size != null ? opts.size : opts.fontSize, 11),
        color: opts.color != null ? opts.color : null, line: num(opts.lineHeight != null ? opts.lineHeight : opts.line, 1.15),
        align: normAlign(opts.align, 'left'), defaultTab: num(opts.defaultTab, 36), bold: false, italic: false, fontMatch: opts.fontMatch !== false,
      };
      const info = {};
      for (const k of ['title', 'author', 'subject', 'keywords', 'creator']) if (opts[k] != null && opts[k] !== '') info[k[0].toUpperCase() + k.slice(1)] = String(opts[k]);
      this._info = info;
      this._pageStart = Math.floor(num(opts.pageNumberStart, 1));
      const ssb = String(opts.suppressSpaceBefore || 'natural').toLowerCase();
      this._ssb = ssb === 'always' || ssb === 'never' ? ssb : 'natural';
      this._sections = [{ page: normPage(opts, null), blocks: [], hf: null, numStart: null }];
      this._pages = [];
      this._done = false;
      this._cache = newCache();
    }
    get _cur() { return this._sections[this._sections.length - 1]; }
    _push(b) {
      if (this._done) throw new Error('BTLayout: finish() was already called');
      this._cur.blocks.push(b);
      return this;
    }
    addParagraph(spec) { return this._push({ __k: 'paragraph', spec: spec == null ? {} : spec }); }
    addImage(spec) { return this._push({ __k: 'image', spec: spec || {} }); }
    addTable(spec) { return this._push({ __k: 'table', spec: spec || {} }); }
    addPageBreak() { return this._push({ __k: 'pagebreak', spec: {} }); }
    addSpacer(h) { return this._push({ __k: 'spacer', spec: { h: Math.max(0, num(isObj(h) ? (h.height != null ? h.height : h.h) : h, 0)) } }); }
    addRule(spec) { return this._push({ __k: 'rule', spec: spec || {} }); }
    setPage(spec) {
      if (this._done) throw new Error('BTLayout: finish() was already called');
      spec = spec || {};
      const cur = this._cur, pg = normPage(spec, cur.page);
      let S = cur;
      if (!cur.blocks.length) cur.page = pg;
      else { S = { page: pg, blocks: [], hf: cur.hf, numStart: null }; this._sections.push(S); }
      const ns = num(spec.pageNumberStart, NaN);
      S.numStart = isFinite(ns) ? Math.floor(ns) : null;
      if (spec.header !== undefined || spec.footer !== undefined) {
        S.hf = Object.assign({}, S.hf || {});
        if (spec.header !== undefined) S.hf.header = normHF(spec.header);
        if (spec.footer !== undefined) S.hf.footer = normHF(spec.footer);
      }
      return this;
    }
    setHeaderFooter(spec) {
      spec = spec || {};
      const S = this._cur;
      S.hf = Object.assign({}, S.hf || {});
      if (spec.header !== undefined) S.hf.header = normHF(spec.header);
      if (spec.footer !== undefined) S.hf.footer = normHF(spec.footer);
      if (spec.headerDistance != null || spec.footerDistance != null) {
        S.page = Object.assign({}, S.page);
        if (spec.headerDistance != null) S.page.headerDistance = Math.max(0, num(spec.headerDistance, S.page.headerDistance));
        if (spec.footerDistance != null) S.page.footerDistance = Math.max(0, num(spec.footerDistance, S.page.footerDistance));
      }
      return this;
    }
    add(block) {
      if (block == null) return this;
      if (Array.isArray(block)) { for (const b of block) this.add(b); return this; }
      const k = blockKind(block);
      if (k === 'paragraph') return this.addParagraph(block);
      if (k === 'image') return this.addImage(block);
      if (k === 'table') return this.addTable(block);
      if (k === 'pagebreak') return this.addPageBreak();
      if (k === 'spacer') return this.addSpacer(block);
      if (k === 'rule') return this.addRule(block);
      if (k === 'section') return this.setPage(isObj(block.page) ? block.page : block);
      return this;
    }
    _ctx(fullH) {
      return { defs: this.defs, stats: this.stats, fullH, cache: this._cache, counters: null, depth: 0, scale: 1, doc: this.doc, notes: { any: false } };
    }
    // footnotes of one page: [{list, blocks, h}] with the blocks prepared once per list
    _notesFor(lists, cw) {
      const cache = this._noteCache || (this._noteCache = new Map());
      return lists.map((list) => {
        let e = cache.get(list);
        if (!e) {
          const ctx = this._ctx(Infinity);
          const blocks = prepBlocks(list, cw, ctx);
          e = { list, blocks, h: flowHeight(blocks) };
          cache.set(list, e);
        }
        return e;
      });
    }
    _notesHeight(entries) {
      let h = entries.length ? NOTE_SEP : 0;
      for (const e of entries) h += e.h + 2;
      return h;
    }
    _drawNotes(pg, entries, left, bottom) {
      const total = this._notesHeight(entries);
      let top = bottom + total;
      pg.W.rect(left, top - 6.5, 144, 0.5, '0 g');
      top -= NOTE_SEP;
      for (const e of entries) {
        const res = fillFlow(e.blocks, newState(), Infinity, { body: false, atTop: true, fullH: Infinity });
        drawItems(pg.W, res.items, left, top);
        top -= e.h + 2;
      }
    }
    _newPage(S) {
      const last = this._pages[this._pages.length - 1];
      if (last && last.reuse && last.S === S && !last.W.ops.length) { last.reuse = false; return last; }
      const pi = this.doc.addPage(S.page.width, S.page.height);
      const pg = { pi, n: this._pages.length + 1, S, W: new Writer(this.doc, pi, this.stats), reuse: false };
      this._pages.push(pg);
      return pg;
    }
    _layoutSection(S) {
      const pg0 = S.page, m = pg0.margins;
      const top = S.top != null ? S.top : m.top, bottom = S.bottom != null ? S.bottom : m.bottom;
      const cw = pg0.width - m.left - m.right, ch = Math.max(18, pg0.height - top - bottom);
      const ctx0 = this._ctx(ch);
      const blocks = prepBlocks(S.blocks, cw, ctx0);
      const hasNotes = ctx0.notes.any;
      const st = newState();
      let natural = false, guard = 0;
      for (;;) {
        const pg = this._newPage(S);
        const i0 = st.i, l0 = st.line, s0 = st.sub;
        const suppressTop = this._ssb === 'always' || (this._ssb === 'natural' && natural);
        const fo = { body: true, atTop: true, suppressTop, fullH: ch };
        const snap = hasNotes ? cloneState(st) : null;
        let res, notes = null;
        try {
          res = fillFlow(blocks, st, ch, fo);
          if (hasNotes) {
            // footnotes take room at the bottom: lay the page out again with less space until the set of notes is stable
            let lists = collectNotes(res.items, [], 0);
            for (let it = 0; lists.length && it < 4; it++) {
              const ent = this._notesFor(lists, cw);
              const st2 = cloneState(snap);
              const res2 = fillFlow(blocks, st2, Math.max(ch * 0.25, ch - this._notesHeight(ent)), fo);
              const l2 = collectNotes(res2.items, [], 0);
              res = res2; st.i = st2.i; st.line = st2.line; st.sub = st2.sub;
              if (l2.every((x) => lists.indexOf(x) >= 0) || it === 3) { lists = l2; break; }
              lists = lists.concat(l2.filter((x) => lists.indexOf(x) < 0));
            }
            if (lists.length) notes = this._notesFor(lists, cw);
          }
        } catch (e) {
          // one broken block must not lose the rest of the section: skip it and go on
          warn(this.stats, 'Skipped a block that could not be laid out: ' + (e && e.message ? e.message : e));
          st.i = Math.max(i0 + 1, st.i); st.line = 0; st.sub = null;
          res = { items: [], used: 0, done: st.i >= blocks.length, brk: false, skipped: true };
        }
        drawItems(pg.W, res.items, m.left, pg0.height - top);
        if (notes) { try { this._drawNotes(pg, notes, m.left, bottom); } catch (e) { warn(this.stats, 'Footnotes could not be drawn: ' + (e && e.message ? e.message : e)); } }
        if (st.i >= blocks.length) break;
        if (res.skipped) { pg.reuse = true; }
        natural = !res.brk;
        if (!res.items.length && !res.brk && st.i === i0 && st.line === l0 && st.sub === s0) {
          warn(this.stats, 'A block that could not be placed was skipped');
          st.i++; st.line = 0; st.sub = null;
          if (st.i >= blocks.length) break;
        }
        if (++guard >= MAX_PAGES) { warn(this.stats, 'Stopped after ' + MAX_PAGES + ' pages'); break; }
      }
    }
    // header/footer blocks for one page (null when there is none)
    async _hfBlocks(S, which, page, total, stats, info) {
      let v = S.hf ? S.hf[which] : null;
      if (v == null) return null;
      if (typeof v === 'function') v = v(page, total, info || { sectionPage: 1, section: this._sections.indexOf(S), physicalPage: 1 });
      if (v == null || v === '' || v === false) return null;
      let list = Array.isArray(v) ? v : [v];
      list = list.map((x) => (typeof x === 'string' || typeof x === 'number' ? { text: String(x), align: 'center', size: 9 } : x));
      list = substBlock(list, page, total, 0);
      await embedWalk(this.doc, list, this._cache, stats, 0);
      const P0 = S.page, m = P0.margins;
      const ctx = this._ctx(Infinity);
      ctx.stats = stats;
      const blocks = prepBlocks(list, P0.width - m.left - m.right, ctx);
      return blocks.length ? blocks : null;
    }
    // Like Word, a header/footer taller than its margin pushes the body away from it.
    async _measureHF(S) {
      S.top = S.page.margins.top; S.bottom = S.page.margins.bottom;
      if (!S.hf) return;
      const scratch = newStats();
      const p0 = S.numStart != null ? S.numStart : this._pageStart, si = this._sections.indexOf(S);
      for (const which of ['header', 'footer']) {
        let h = 0;
        for (let k = 0; k < 2; k++) {
          const page = p0 + k, info = { sectionPage: k + 1, section: si, physicalPage: page };
          try { const b = await this._hfBlocks(S, which, page, page + 1, scratch, info); if (b) h = Math.max(h, flowHeight(b)); } catch (e) { /* reported when drawn */ }
        }
        const P0 = S.page;
        if (which === 'header' && P0.headerDistance + h > S.top) S.top = Math.min(P0.headerDistance + h, P0.height - S.bottom - 36);
        if (which === 'footer' && P0.footerDistance + h > S.bottom) S.bottom = Math.min(P0.footerDistance + h, P0.height - S.top - 36);
      }
    }
    async _drawHF(pg, total) {
      const S = pg.S;
      if (!S.hf) return;
      const page = pg.num != null ? pg.num : pg.n + this._pageStart - 1;
      const info = { sectionPage: pg.sp || 1, section: this._sections.indexOf(S), physicalPage: pg.n };
      const P0 = S.page, m = P0.margins;
      for (const which of ['header', 'footer']) {
        try {
          const blocks = await this._hfBlocks(S, which, page, total, this.stats, info);
          if (!blocks) continue;
          const res = fillFlow(blocks, newState(), Infinity, { body: false, atTop: true, fullH: Infinity });
          const top = which === 'header' ? P0.height - P0.headerDistance : P0.footerDistance + flowHeight(blocks);
          drawItems(pg.W, res.items, m.left, top);
        } catch (e) {
          warn(this.stats, 'A ' + which + ' could not be drawn: ' + (e && e.message ? e.message : e));
        }
      }
    }
    async finish() {
      if (this._done) return this.doc;
      this._done = true;
      for (const S of this._sections) {
        await embedWalk(this.doc, S.blocks, this._cache, this.stats, 0);
        if (S.hf) for (const k of ['header', 'footer']) if (S.hf[k] && typeof S.hf[k] !== 'function') await embedWalk(this.doc, S.hf[k], this._cache, this.stats, 0);
      }
      for (const S of this._sections) {
        try { await this._measureHF(S); this._layoutSection(S); } catch (e) { warn(this.stats, 'Layout error: ' + (e && e.message ? e.message : e)); }
      }
      if (!this._pages.length) this._newPage(this._sections[0]);
      const total = this._pages.length + this._pageStart - 1;
      // page numbers: continue from the previous page unless a section restarts them (setPage({pageNumberStart}))
      let prevS = null, no = this._pageStart - 1, sp = 0;
      for (const pg of this._pages) {
        if (pg.S !== prevS) { prevS = pg.S; sp = 0; if (pg.S.numStart != null) no = pg.S.numStart - 1; }
        pg.num = ++no; pg.sp = ++sp;
      }
      for (const pg of this._pages) await this._drawHF(pg, total);
      for (const pg of this._pages) pg.W.flush();
      this.stats.pages = this._pages.length;
      if (Object.keys(this._info).length) { try { this.doc.setInfo(this._info); } catch (e) { /* ignore */ } }
      return this.doc;
    }
  }

  // =====================================================================================
  // absolutely positioned text boxes (slides)
  // =====================================================================================
  function drawTextBox(doc, pageIndex, o) {
    o = o || {};
    const stats = isObj(o.stats) && Array.isArray(o.stats.unsupportedSamples) ? o.stats : newStats();
    if (!Array.isArray(stats.warnings)) stats.warnings = [];
    const before = stats.unsupportedChars;
    try {
      return drawTextBoxImpl(doc, pageIndex, o, stats, before);
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      warn(stats, 'A text box could not be drawn: ' + msg);
      return { height: 0, overflow: false, scale: 1, lineCount: 0, unsupportedChars: stats.unsupportedChars - before,
        unsupportedSamples: stats.unsupportedSamples.slice(), warnings: stats.warnings.slice(), error: msg };
    }
  }
  function drawTextBoxImpl(doc, pageIndex, o, stats, before) {
    if (!doc || typeof doc.addContent !== 'function') throw new Error('drawTextBox needs a PdfDoc');
    if (!(pageIndex >= 0 && pageIndex < doc.pageCount)) throw new Error('Page index out of range: ' + pageIndex);
    const pad = normPad(o.padding != null ? o.padding : o.insets, null);
    const x = num(o.x, 0), y = num(o.y, 0), w = Math.max(1, num(o.w != null ? o.w : o.width, 200)), h = Math.max(0, num(o.h != null ? o.h : o.height, 100));
    const iw = Math.max(1, w - pad.l - pad.r), ih = Math.max(0, h - pad.t - pad.b);
    let list = o.paragraphs;
    if (list == null) list = o.text != null ? String(o.text).split(/\r\n|\r|\n/).map((t) => ({ text: t })) : [];
    if (!Array.isArray(list)) list = [list];
    const cache = newCache();
    const ctx = {
      defs: { font: o.font != null ? o.font : 'Helvetica', size: num(o.size, 11), color: o.color != null ? o.color : null,
        line: num(o.lineHeight, 1), align: normAlign(o.align, 'left'), defaultTab: num(o.defaultTab, 36), bold: !!o.bold, italic: !!o.italic,
        fontMatch: o.fontMatch !== false },
      stats, fullH: Infinity, cache, counters: null, depth: 0, scale: 1, noWrap: o.wrap === false, doc,
    };
    let blocks = prepBlocks(list, iw, ctx), H = flowHeight(blocks), scale = 1;
    if (o.autoFit && H > ih + EPS && ih > 0) {
      const scratch = newStats();
      const cx = Object.assign({}, ctx, { stats: scratch });
      let lo = clamp(num(o.minScale, 0.25), 0.05, 1), hi = 1, best = null, bestH = 0;
      for (let it = 0; it < 14 && hi - lo > 0.004; it++) {
        const mid = (lo + hi) / 2;
        cx.scale = mid; cx.counters = null;
        const b2 = prepBlocks(list, iw, cx), h2 = flowHeight(b2);
        if (h2 <= ih + EPS) { lo = mid; best = b2; bestH = h2; } else hi = mid;
      }
      if (!best) { cx.scale = lo; cx.counters = null; best = prepBlocks(list, iw, cx); bestH = flowHeight(best); }
      blocks = best; H = bestH; scale = lo;
    }
    const res = fillFlow(blocks, newState(), Infinity, { body: false, atTop: true, fullH: Infinity });
    const va = normVAlign(o.vAlign != null ? o.vAlign : o.anchor);
    const top = va === 'middle' ? y + h - pad.t - (ih - H) / 2 : va === 'bottom' ? y + pad.b + H : y + h - pad.t;
    const W = new Writer(doc, pageIndex, stats);
    const rot = num(o.rotate != null ? o.rotate : o.rotation, 0);
    if (rot) {
      const a = rot * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a), cx0 = x + w / 2, cy0 = y + h / 2;
      const m = [cs, sn, -sn, cs, cx0 - cs * cx0 + sn * cy0, cy0 - sn * cx0 - cs * cy0];
      W.ops.push(m.map(fmt).join(' ') + ' cm');
      W.xf = m;
    }
    const fill = parseColor(o.fill);
    if (fill) W.rect(x, y, w, h, colorOp(fill));
    if (o.clip) W.ops.push(fmt(x) + ' ' + fmt(y) + ' ' + fmt(w) + ' ' + fmt(h) + ' re W n');
    drawItems(W, res.items, x + pad.l, top);
    if (o.border) {
      const s = normSide(o.border === true ? {} : o.border, 0.75);
      if (s) {
        const t = s.w;
        W.fill(s.op);
        W.ops.push([[x, y, w, t], [x, y + h - t, w, t], [x, y, t, h], [x + w - t, y, t, h]].map((q) => q.map(fmt).join(' ') + ' re').join(' ') + ' f');
      }
    }
    W.flush();
    let lineCount = 0;
    for (const b of blocks) if (b.kind === 'para') lineCount += b.lines.length;
    return { height: H, overflow: H > ih + EPS, scale, lineCount, unsupportedChars: stats.unsupportedChars - before,
      unsupportedSamples: stats.unsupportedSamples.slice(), warnings: stats.warnings.slice() };
  }

  // =====================================================================================
  // measuring helpers
  // =====================================================================================
  function measureParagraphs(paragraphs, width, opts) {
    opts = opts || {};
    const ctx = {
      defs: { font: opts.font != null ? opts.font : 'Helvetica', size: num(opts.size, 11), color: null, line: num(opts.lineHeight, 1.15), align: 'left', defaultTab: 36 },
      stats: newStats(), fullH: Infinity, cache: newCache(), counters: null, depth: 0, scale: 1,
    };
    const blocks = prepBlocks(Array.isArray(paragraphs) ? paragraphs : [paragraphs], Math.max(1, num(width, 100)), ctx);
    let lineCount = 0, maxW = 0;
    for (const b of blocks) if (b.kind === 'para') { lineCount += b.lines.length; for (const L of b.lines) maxW = Math.max(maxW, L.w); }
    return { height: flowHeight(blocks), lineCount, width: maxW };
  }
  function wrapText(text, font, size, width) {
    const N = normPara({ runs: [{ text: text == null ? '' : String(text), font: font || 'Helvetica', size: num(size, 12) }] }, { font: 'Helvetica', size: 12, line: 1, align: 'left', defaultTab: 36 }, { stats: null });
    const enc = encodePara(N, null);
    const lines = breakLines(enc, N, Math.max(1, num(width, 100)), 1, false);
    return lines.map((L) => decodeCodes(enc.codes, L.from, L.to) + (L.hy ? '-' : ''));
  }

  // =====================================================================================
  // Office documents -> PDF: models from BTDocx / BTXlsx / BTPptx (or their file bytes, read with those
  // modules, which must be loaded then) laid out with this engine. See the API notes at the top.
  // =====================================================================================
  function officeModule(name, file) {
    let m = root && root[name];
    if (!m && typeof require === 'function') { try { m = require(file); } catch (e) { m = null; } }
    if (!m) throw new Error('BTLayout: ' + name + ' (' + file.slice(2) + ') must be loaded to read this file');
    return m;
  }
  function isBytes(x) { return x instanceof Uint8Array || x instanceof ArrayBuffer; }
  function readerWarnings(stats, list) { if (Array.isArray(list)) for (const w of list) if (typeof w === 'string' && w) warn(stats, w); }
  function faceWidth(text, fam, bold, italic, size) {
    const fc = faceOf(fam);
    return measure(text, fontName(fam, bold, italic), size) * (fc ? faceScale(fc, bold, String(text)) : 1);
  }

  // ---------- Word ----------
  function docxHF(pg, kind) {
    const arr = (v) => (Array.isArray(v) ? v : (typeof v === 'string' && v) ? [v] : null);
    const def = arr(pg[kind]);
    const first = pg.titlePage ? (arr(pg[kind + 'First']) || []) : null;
    const even = pg[kind + 'Even'] !== undefined ? (arr(pg[kind + 'Even']) || []) : null;
    if (!first && !even) return def && def.length ? def : null;
    return (page, total, info) => {
      if (first && info && info.sectionPage === 1) return first.length ? first : null;
      if (even && page % 2 === 0) return even.length ? even : null;
      return def && def.length ? def : null;
    };
  }
  function docxPage(pg) {
    pg = isObj(pg) ? pg : {};
    const m = isObj(pg.margins) ? pg.margins : {};
    const spec = {
      width: num(pg.width, 595.28), height: num(pg.height, 841.89),
      margins: { top: Math.abs(num(m.top, 72)), right: Math.max(0, num(m.right, 72)), bottom: Math.abs(num(m.bottom, 72)),
        left: Math.max(0, num(m.left, 72)) + Math.max(0, num(m.gutter, 0)) },
      headerDistance: Math.max(0, num(m.header, 36)), footerDistance: Math.max(0, num(m.footer, 36)),
      header: docxHF(pg, 'header'), footer: docxHF(pg, 'footer'),
    };
    const ns = num(pg.pageNumberStart, NaN);
    if (isFinite(ns)) spec.pageNumberStart = ns;
    return spec;
  }
  function sameFrame(a, b) {
    if (!isObj(a) || !isObj(b)) return false;
    const ma = isObj(a.margins) ? a.margins : {}, mb = isObj(b.margins) ? b.margins : {};
    const eq = (x, y) => Math.abs(num(x, 0) - num(y, 0)) < 0.5;
    return eq(a.width, b.width) && eq(a.height, b.height) && eq(ma.left, mb.left) && eq(ma.right, mb.right);
  }
  async function docxToPdf(input, opts) {
    opts = isObj(opts) ? opts : {};
    let model = input;
    if (isBytes(input)) model = await officeModule('BTDocx', './office-docx.js').read(input);
    if (!isObj(model)) model = {};
    const props = isObj(model.properties) ? model.properties : {};
    const L = new Layout({ doc: opts.doc, font: 'Calibri', size: 11, fontMatch: opts.fontMatch, title: props.title, author: props.creator,
      subject: props.subject, keywords: props.keywords, creator: opts.creator });
    readerWarnings(L.stats, model.warnings);
    let cur = isObj(model.page) ? model.page : {};
    L.setPage(docxPage(cur));
    const notes = docxNoteMap(model.footnotes, opts);
    const body = Array.isArray(model.body) ? model.body : [];
    for (const b of body) {
      if (isObj(b) && b.type === 'section') {
        const pg = isObj(b.page) ? b.page : {};
        // a continuous break with the same page frame keeps flowing (its own header/footer is not applied)
        if (String(b.startType || pg.startType || '') === 'continuous' && sameFrame(cur, pg)) { cur = pg; continue; }
        L.setPage(docxPage(pg));
        cur = pg;
        continue;
      }
      L.add(notes ? withNotes(b, notes, 0) : b);
    }
    if (notes) notes.foot.forEach((list, k) => { if (!notes.used.has(k)) for (const nb of list) notes.rest.push(nb); });
    if (notes && notes.rest.length) {
      // endnotes (and notes no body run refers to) follow the text, after a short separator line
      L.addRule({ length: 144, width: 0.5, color: [0, 0, 0], spacing: { before: 12, after: 6 } });
      for (const nb of notes.rest) L.add(nb);
    }
    const doc = await L.finish();
    return { doc, stats: L.stats };
  }
  // footnote blocks keyed by number; reference runs get .footnote (drawn at the bottom of their page)
  function docxNoteMap(list, opts) {
    if (!Array.isArray(list) || !list.length || opts.notes === false) return null;
    const foot = new Map(), rest = [];
    for (const b of list) {
      if (!isObj(b)) continue;
      if (b.note === 'footnote' && b.noteNumber != null && opts.footnotes !== 'end') {
        const k = String(b.noteNumber);
        if (!foot.has(k)) foot.set(k, []);
        foot.get(k).push(b);
      } else rest.push(b);
    }
    return { foot, used: new Set(), rest };
  }
  function withNotes(b, notes, depth) {
    if (!isObj(b) || depth > 8) return b;
    if (Array.isArray(b.runs)) {
      let out = null;
      for (let i = 0; i < b.runs.length; i++) {
        const r = b.runs[i];
        if (!isObj(r) || !isObj(r.note) || r.note.type !== 'footnote') continue;
        const k = String(r.note.number);
        const blocks = notes.foot.get(k);
        if (!blocks || notes.used.has(k)) continue;
        notes.used.add(k);
        if (!out) out = b.runs.slice();
        out[i] = Object.assign({}, r, { footnote: blocks });
      }
      return out ? Object.assign({}, b, { runs: out }) : b;
    }
    if (b.type === 'table' && Array.isArray(b.rows)) {
      let changed = false;
      const rows = b.rows.map((row) => {
        if (!isObj(row) || !Array.isArray(row.cells)) return row;
        const cells = row.cells.map((c) => {
          if (!isObj(c) || !Array.isArray(c.blocks)) return c;
          const nb = c.blocks.map((x) => withNotes(x, notes, depth + 1));
          if (nb.some((x, i) => x !== c.blocks[i])) { changed = true; return Object.assign({}, c, { blocks: nb }); }
          return c;
        });
        return cells.some((x, i) => x !== row.cells[i]) ? Object.assign({}, row, { cells }) : row;
      });
      return changed ? Object.assign({}, b, { rows }) : b;
    }
    return b;
  }

  // ---------- Excel ----------
  const XL_MAX_CELLS = 600000;
  function xlBorders(bd) {
    if (!isObj(bd)) return undefined;
    const o = {};
    let any = false;
    for (const s of SIDES) {
      const v = bd[s];
      if (isObj(v) && v.style !== 'none') { o[s] = { width: clamp(num(v.width, 0.75), 0.25, 3), color: v.color || [0, 0, 0] }; any = true; }
    }
    return any ? o : undefined;
  }
  function xlBlank(cell) {
    if (cell == null) return true;
    if (!isObj(cell)) return false;
    const s = isObj(cell.style) ? cell.style : {};
    return (cell.text == null || cell.text === '') && !s.fill && !xlBorders(s.border);
  }
  // text of a number that does not fit: shorter General digits, else ####
  function xlNumberFit(cell, text, avail, run) {
    const w = (t) => faceWidth(t, run.font, run.bold, run.italic, run.size);
    if (w(text) <= avail) return text;
    const s = isObj(cell.style) ? cell.style : {};
    if (typeof cell.v === 'number' && cell.t === 'n' && (!s.numFmt || /^general$/i.test(s.numFmt))) {
      const v = cell.v;
      for (let p = 10; p >= 1; p--) {
        let t = Math.abs(v) >= 1e11 || (Math.abs(v) < 1e-9 && v !== 0) ? v.toExponential(Math.max(0, p - 1)).replace(/\.?0+e/, 'E').replace(/E\+?(-?)(\d)$/, 'E$10$2').replace('e', 'E') : String(+v.toPrecision(p));
        if (/e/i.test(t) && !/E/.test(t)) t = t.toUpperCase();
        if (w(t) <= avail) return t;
      }
    }
    const hw = w('#');
    return '#'.repeat(Math.max(1, Math.floor(avail / Math.max(0.1, hw))));
  }
  function xlCellSpec(cell, wAvail, opts) {
    const s = isObj(cell.style) ? cell.style : {};
    const spec = { vAlign: s.vAlign || 'bottom', wrap: !!s.wrap };
    if (s.fill) spec.fill = s.fill;
    const bd = xlBorders(s.border);
    if (bd) spec.borders = bd;
    let text = cell.text != null ? String(cell.text) : cell.v != null ? String(cell.v) : '';
    if (!text) return spec;
    const run = { text, bold: !!s.bold, italic: !!s.italic, underline: s.underline ? (String(s.underline).indexOf('double') >= 0 ? 'double' : true) : false,
      strike: !!s.strike, size: clamp(num(s.size, 11), 1, 409), font: s.font || 'Calibri', color: cell.color || s.color || null };
    if (typeof cell.link === 'string' && cell.link) run.link = cell.link;
    const align = s.align || 'left';
    const ind = Math.max(0, num(s.indent, 0)) * 9;
    const avail = wAvail - ind;
    if (!s.wrap) {
      if (cell.t === 'n' || cell.t === 'd') run.text = text = xlNumberFit(cell, text, avail, run);
      else if (s.shrink) { const tw = faceWidth(text, run.font, run.bold, run.italic, run.size); if (tw > avail && avail > 0) run.size = Math.max(1, run.size * avail / tw); }
    }
    const para = { runs: [run], align, spacing: { before: 0, after: 0, line: 1 } };
    if (ind) para.indent = align === 'right' ? { right: ind } : { left: ind };
    spec.content = [para];
    return spec;
  }
  function xlSheet(sh, opts, stats) {
    const rows = Array.isArray(sh.rows) ? sh.rows : [];
    let nC = 0;
    for (const r of rows) if (Array.isArray(r) && r.length > nC) nC = r.length;
    if (!rows.length || !nC) return null;
    const lastR = rows.length - 1, lastC = nC - 1;
    let r0 = 0, c0 = 0, r1 = lastR, c1 = lastC;
    const pa = opts.printArea !== false && isObj(sh.printArea) ? sh.printArea : null;
    if (pa) {
      if (num(pa.r0, 0) > lastR || num(pa.c0, 0) > lastC) return null;
      r0 = clamp(Math.floor(num(pa.r0, 0)), 0, lastR); r1 = clamp(Math.floor(num(pa.r1, lastR)), r0, lastR);
      c0 = clamp(Math.floor(num(pa.c0, 0)), 0, lastC); c1 = clamp(Math.floor(num(pa.c1, lastC)), c0, lastC);
    }
    const cwPt = Array.isArray(sh.colWidthsPt) ? sh.colWidthsPt : [], cwU = Array.isArray(sh.colWidths) ? sh.colWidths : [];
    const defU = num(sh.defaultColWidth, 8.43);
    const colPt = (c) => {
      const v = num(cwPt[c], NaN);
      if (isFinite(v)) return Math.max(0, v);
      const u = num(cwU[c], defU);
      return u > 0 ? Math.max(1, Math.floor(((256 * u + 18) / 256) * 7)) * 0.75 : 0;
    };
    const rh = Array.isArray(sh.rowHeights) ? sh.rowHeights : [];
    const custom = Array.isArray(sh.rowCustomHeight) ? sh.rowCustomHeight : null;
    const defH = clamp(num(sh.defaultRowHeight, 15), 1, 409);
    const cols = [], colW = [];
    for (let c = c0; c <= c1; c++) { const w = colPt(c); if (w > 0.1) { cols.push(c); colW.push(w); } }
    // rows: print titles (repeated at the top of every page) and the printed range, hidden rows left out
    const titles = [];
    const pt = opts.printTitles !== false && isObj(sh.printTitles) && Array.isArray(sh.printTitles.rows) ? sh.printTitles.rows : null;
    if (pt) { const a = clamp(Math.floor(num(pt[0], 0)), 0, lastR), b = clamp(Math.floor(num(pt[1], a)), a, lastR); for (let r = a; r <= b && r - a < 1000; r++) titles.push(r); }
    const rowList = [];
    for (const r of titles) if (r < r0) rowList.push(r);
    for (let r = r0; r <= r1; r++) rowList.push(r);
    let rowsV = rowList.filter((r) => rh[r] !== 0);
    if (!rowsV.length || !cols.length) return null;
    if (rowsV.length * cols.length > XL_MAX_CELLS) {
      rowsV = rowsV.slice(0, Math.max(1, Math.floor(XL_MAX_CELLS / cols.length)));
      warn(stats, 'Sheet "' + sh.name + '" is very large; only its first ' + rowsV.length + ' rows were converted');
    }
    const nVR = rowsV.length, nVC = cols.length;
    const vrOf = new Map(), vcOf = new Map();
    rowsV.forEach((r, i) => vrOf.set(r, i));
    cols.forEach((c, i) => vcOf.set(c, i));
    const PAD = { top: 1, right: 2.25, bottom: 1, left: 2.25 };
    // anchors: visible slot -> {vr, vc, rs, cs, cell, spec}; merged areas and text that spills into empty neighbours span several slots
    const anchors = [], taken = new Uint8Array(nVR * nVC);
    for (const m of Array.isArray(sh.merges) ? sh.merges : []) {
      if (!isObj(m)) continue;
      const mr0 = num(m.r0, -1), mr1 = num(m.r1, -1), mc0 = num(m.c0, -1), mc1 = num(m.c1, -1);
      if (!(mr1 >= mr0 && mc1 >= mc0 && mr0 >= 0 && mc0 >= 0)) continue;
      const vrs = [], vcs = [];
      for (let r = Math.max(mr0, r0); r <= Math.min(mr1, r1); r++) if (vrOf.has(r)) vrs.push(vrOf.get(r));
      for (let c = Math.max(mc0, c0); c <= Math.min(mc1, c1); c++) if (vcOf.has(c)) vcs.push(vcOf.get(c));
      if (!vrs.length || !vcs.length) continue;
      const vr = vrs[0], vc = vcs[0], rs = vrs[vrs.length - 1] - vr + 1, cs = vcs[vcs.length - 1] - vc + 1;
      let clash = false;
      for (let a = vr; a < vr + rs && !clash; a++) for (let b = vc; b < vc + cs; b++) if (taken[a * nVC + b]) { clash = true; break; }
      if (clash) continue;
      for (let a = vr; a < vr + rs; a++) for (let b = vc; b < vc + cs; b++) taken[a * nVC + b] = 1;
      const src = Array.isArray(rows[mr0]) ? rows[mr0][mc0] : null;
      let w = 0;
      for (let b = vc; b < vc + cs; b++) w += colW[b];
      anchors.push({ vr, vc, rs, cs, spec: isObj(src) ? xlCellSpec(src, w - PAD.left - PAD.right, opts) : {} });
    }
    let rotated = false;
    for (let vr = 0; vr < nVR; vr++) {
      const row = Array.isArray(rows[rowsV[vr]]) ? rows[rowsV[vr]] : [];
      for (let vc = 0; vc < nVC; vc++) {
        if (taken[vr * nVC + vc]) continue;
        const cell = row[cols[vc]];
        if (!isObj(cell) || xlBlank(cell)) continue;
        const s = isObj(cell.style) ? cell.style : {};
        if (s.rotation) rotated = true;
        taken[vr * nVC + vc] = 1;
        let spec = xlCellSpec(cell, colW[vc] - PAD.left - PAD.right, opts);
        let a = vc, b = vc;
        // Excel lets text that does not fit run over empty neighbours (left aligned: to the right, right aligned: to the left)
        if (!s.wrap && !s.fill && !s.shrink && cell.t !== 'n' && cell.t !== 'd' && spec.content) {
          const r = spec.content[0].runs[0];
          let need = faceWidth(r.text, r.font, r.bold, r.italic, r.size) + PAD.left + PAD.right + num(s.indent, 0) * 9;
          let have = colW[vc];
          const al = spec.content[0].align;
          const free = (k) => k >= 0 && k < nVC && !taken[vr * nVC + k] && xlBlank(row[cols[k]]);
          let guard = 0;
          while (have < need - 0.5 && guard++ < 512) {
            const goR = al !== 'right' && free(b + 1), goL = (al === 'right' || al === 'center') && free(a - 1);
            if (al === 'center' && goR && goL) { b++; a--; have += colW[b] + colW[a]; }
            else if (goR) { b++; have += colW[b]; }
            else if (goL) { a--; have += colW[a]; }
            else break;
          }
          for (let k = a; k <= b; k++) taken[vr * nVC + k] = 1;
        }
        anchors.push({ vr, vc: a, rs: 1, cs: b - a + 1, spec });
      }
    }
    if (rotated) warn(stats, 'Rotated cell text on sheet "' + sh.name + '" is drawn horizontally');
    // page setup and scaling
    const paper = isObj(sh.paper) && num(sh.paper.width, 0) > 0 ? [num(sh.paper.width, 595.28), num(sh.paper.height, 841.89)]
      : (PAGE_SIZES[String(opts.paper || 'A4').toUpperCase()] || PAGE_SIZES.A4);
    const mg = isObj(sh.margins) ? sh.margins : {};
    const margins = { top: clamp(num(mg.top, 54), 0, 400), bottom: clamp(num(mg.bottom, 54), 0, 400), left: clamp(num(mg.left, 50.4), 0, 400), right: clamp(num(mg.right, 50.4), 0, 400) };
    const totalW = colW.reduce((x, y) => x + y, 0);
    let totalH = 0;
    for (const r of rowsV) totalH += rh[r] != null ? num(rh[r], defH) : defH;
    const orient = String(opts.orientation || 'sheet').toLowerCase();
    let land = orient === 'landscape' || (orient !== 'portrait' && sh.orientation === 'landscape');
    if (orient === 'auto' && !land && totalW > (paper[0] - margins.left - margins.right) * 1.05) land = true;
    const pw = land ? Math.max(paper[0], paper[1]) : Math.min(paper[0], paper[1]), ph = land ? Math.min(paper[0], paper[1]) : Math.max(paper[0], paper[1]);
    const availW = Math.max(36, pw - margins.left - margins.right), availH = Math.max(36, ph - margins.top - margins.bottom);
    const fit = String(opts.fit || 'auto').toLowerCase();
    let scale = 1, fw = 0, fh = 0;
    if (fit === 'width') fw = 1;
    else if (fit === 'page') { fw = 1; fh = 1; }
    else if (fit === 'auto') {
      if (sh.fitToPage || sh.fitToWidth != null || sh.fitToHeight != null) { fw = Math.max(0, num(sh.fitToWidth, 1)); fh = Math.max(0, num(sh.fitToHeight, 1)); }
      else if (num(sh.scale, 100) < 100) scale = clamp(num(sh.scale, 100), 10, 100) / 100;
    }
    if (fw > 0) scale = Math.min(scale, availW * fw / totalW);
    if (fh > 0) scale = Math.min(scale, availH * fh / totalH);
    scale = clamp(scale, clamp(num(opts.minScale, 0.1), 0.1, 1), 1); // opts.minScale: fit never shrinks below it; columns then split over pages
    // column groups that fit across a page (Excel prints down, then over)
    const budget = availW / scale, chunks = [];
    let a0 = 0, acc = 0;
    for (let vc = 0; vc < nVC; vc++) {
      if (vc > a0 && acc + colW[vc] > budget + 0.01) { chunks.push([a0, vc - 1]); a0 = vc; acc = 0; }
      acc += colW[vc];
    }
    chunks.push([a0, nVC - 1]);
    let grid = opts.gridlines;
    if (grid == null || grid === 'auto') grid = !!sh.printGridLines;
    const tableBorders = grid ? { width: 0.25, color: [0.7, 0.7, 0.7] } : null;
    // rows to repeat at the top of every page: the table is split before them (rows above print once), they become header rows
    let split = 0, nHead = 0;
    const first = rowsV.findIndex((r) => titles.indexOf(r) >= 0);
    if (first >= 0) {
      let k = first;
      while (k < nVR && titles.indexOf(rowsV[k]) >= 0) k++;
      const crosses = anchors.some((an) => an.rs > 1 && an.vr < first && an.vr + an.rs > first);
      if (!crosses && k < nVR) { split = first; nHead = k - first; }
    }
    const byRow = [];
    for (const an of anchors) (byRow[an.vr] || (byRow[an.vr] = [])).push(an);
    const groups = chunks.map(([ca, cb]) => {
      const slot = new Array(nVR);
      const cover = new Uint8Array(nVR * nVC);
      for (let vr = 0; vr < nVR; vr++) {
        for (const an of byRow[vr] || []) {
          if (an.vc > cb || an.vc + an.cs - 1 < ca) continue;
          const s0 = Math.max(an.vc, ca), cs = Math.min(an.vc + an.cs - 1, cb) - s0 + 1;
          const spec = s0 === an.vc ? an.spec : Object.assign({}, an.spec, { content: [] });
          (slot[vr] || (slot[vr] = new Map())).set(s0, Object.assign({}, spec, { colSpan: cs, rowSpan: an.rs }));
          for (let q = vr; q < vr + an.rs && q < nVR; q++) for (let p = s0; p < s0 + cs; p++) if (q !== vr || p !== s0) cover[q * nVC + p] = 1;
        }
      }
      const rowsOut = [];
      for (let vr = 0; vr < nVR; vr++) {
        const r = rowsV[vr], cells = [];
        for (let vc = ca; vc <= cb; vc++) {
          const sp = slot[vr] && slot[vr].get(vc);
          if (sp) cells.push(sp);
          else if (!cover[vr * nVC + vc]) cells.push(null);
        }
        const h = rh[r] != null && rh[r] > 0 ? num(rh[r], defH) : defH;
        // like Excel, a row is never split across pages
        const rowSpec = custom && custom[r] ? { cells, height: h, heightRule: 'exact', cantSplit: true } : { cells, minHeight: h, cantSplit: true };
        if (vr >= split && vr < split + nHead) rowSpec.header = true;
        rowsOut.push(rowSpec);
      }
      let w = 0;
      for (let vc = ca; vc <= cb; vc++) w += colW[vc];
      const table = (rs) => ({ kind: 'table', columns: colW.slice(ca, cb + 1), rows: rs, borders: tableBorders, cellPadding: PAD, fit: 'scale', width: w * scale,
        align: sh.centerHorizontally ? 'center' : 'left' });
      return split > 0 ? [table(rowsOut.slice(0, split)), table(rowsOut.slice(split))] : [table(rowsOut)];
    });
    return { page: { width: pw, height: ph, margins, headerDistance: clamp(num(mg.header, 21.6), 0, 200), footerDistance: clamp(num(mg.footer, 21.6), 0, 200) }, groups };
  }
  async function xlsxToPdf(input, opts) {
    opts = isObj(opts) ? opts : {};
    let wb = input;
    if (isBytes(input)) wb = await officeModule('BTXlsx', './office-xlsx.js').read(input);
    if (!isObj(wb)) wb = {};
    const L = new Layout({ doc: opts.doc, font: 'Calibri', size: 11, lineHeight: 1, suppressSpaceBefore: 'always', fontMatch: opts.fontMatch,
      title: opts.title, creator: opts.creator });
    readerWarnings(L.stats, wb.warnings);
    if (opts.header != null || opts.footer != null) L.setHeaderFooter({ header: opts.header, footer: opts.footer });
    const all = Array.isArray(wb.sheets) ? wb.sheets.filter(isObj) : [];
    const sel = opts.sheets;
    let list;
    if (Array.isArray(sel)) list = sel.map((k) => (typeof k === 'number' ? all[k] : all.find((s) => s.name === k))).filter(Boolean);
    else if (sel === 'all') list = all.filter((s) => s.kind !== 'chartsheet');
    else if (typeof sel === 'number' || typeof sel === 'string') list = [typeof sel === 'number' ? all[sel] : all.find((s) => s.name === sel)].filter(Boolean);
    else list = all.filter((s) => !s.hidden && s.kind !== 'chartsheet');
    for (const sh of list) {
      const name = String(sh.name == null ? '' : sh.name);
      let plan = null;
      try { plan = xlSheet(sh, opts, L.stats); } catch (e) { warn(L.stats, 'Sheet "' + name + '" could not be converted: ' + (e && e.message ? e.message : e)); continue; }
      if (!plan) { warn(L.stats, 'Sheet "' + name + '" is empty and was skipped'); continue; }
      L.setPage(plan.page);
      // column groups that do not fit across the page follow each other on new pages (down, then over)
      plan.groups.forEach((g, k) => { if (k) L.addPageBreak(); for (const t of g) L.addTable(t); });
      if (sh.hasDrawings) warn(L.stats, 'Pictures and charts on sheet "' + name + '" are not included');
    }
    const doc = await L.finish();
    return { doc, stats: L.stats };
  }

  // ---------- PowerPoint ----------
  // shape-local coordinates: x right, y down, origin at the top-left of the unrotated box (pt)
  // -> page coordinates (y up): rotate clockwise by rot about the box centre after flipping
  function slideMatrix(x, y, w, h, rot, fh, fv, H) {
    const t = rot * Math.PI / 180, cs = Math.cos(t), sn = Math.sin(t), fx = fh ? -1 : 1, fy = fv ? -1 : 1;
    const a = cs * fx, b = -sn * fx, c = -sn * fy, d = -cs * fy, cx = x + w / 2, cy = y + h / 2;
    return [a, b, c, d, cx - a * w / 2 - c * h / 2, H - cy - b * w / 2 - d * h / 2];
  }
  function cmOp(m) { return m.map((v) => fmt(Math.abs(v) < 1e-9 ? 0 : v)).join(' ') + ' cm'; }
  function pathOps(cmds) {
    const out = [];
    let cx = 0, cy = 0, sx = 0, sy = 0, n = 0;
    for (const c of cmds) {
      if (!Array.isArray(c) || ++n > 50000) continue;
      const v = (i) => num(c[i], 0);
      switch (c[0]) {
        case 'M': cx = sx = v(1); cy = sy = v(2); out.push(fmt(cx) + ' ' + fmt(cy) + ' m'); break;
        case 'L': cx = v(1); cy = v(2); out.push(fmt(cx) + ' ' + fmt(cy) + ' l'); break;
        case 'C': out.push([v(1), v(2), v(3), v(4), v(5), v(6)].map(fmt).join(' ') + ' c'); cx = v(5); cy = v(6); break;
        case 'Q': {
          const qx = v(1), qy = v(2), x = v(3), y = v(4);
          out.push([cx + 2 / 3 * (qx - cx), cy + 2 / 3 * (qy - cy), x + 2 / 3 * (qx - x), y + 2 / 3 * (qy - y), x, y].map(fmt).join(' ') + ' c');
          cx = x; cy = y; break;
        }
        case 'Z': out.push('h'); cx = sx; cy = sy; break;
        default: break;
      }
    }
    return out.join(' ');
  }
  const KAPPA = 0.5523;
  function ellipseCmds(cx, cy, rx, ry) {
    const kx = rx * KAPPA, ky = ry * KAPPA;
    return [['M', cx + rx, cy], ['C', cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry], ['C', cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy],
      ['C', cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry], ['C', cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy], ['Z']];
  }
  // rectangle with per-corner radii [tl, tr, br, bl] (and optional snipped corners)
  function cornerRect(w, h, rr, snip) {
    const q = (r) => clamp(r, 0, Math.min(w, h) / 2);
    const [tl, tr, br, bl] = rr.map(q);
    const k = 1 - KAPPA, c = [];
    c.push(['M', tl, 0], ['L', w - tr, 0]);
    if (tr) c.push(snip ? ['L', w, tr] : ['C', w - tr * k, 0, w, tr * k, w, tr]);
    c.push(['L', w, h - br]);
    if (br) c.push(snip ? ['L', w - br, h] : ['C', w, h - br * k, w - br * k, h, w - br, h]);
    c.push(['L', bl, h]);
    if (bl) c.push(snip ? ['L', 0, h - bl] : ['C', bl * k, h, 0, h - bl * k, 0, h - bl]);
    c.push(['L', 0, tl]);
    if (tl) c.push(snip ? ['L', tl, 0] : ['C', 0, tl * k, tl * k, 0, tl, 0]);
    c.push(['Z']);
    return c;
  }
  function polyCmds(pts) { const c = pts.map((p, i) => [i ? 'L' : 'M', p[0], p[1]]); c.push(['Z']); return c; }
  function starCmds(n, w, h, inner) {
    const pts = [];
    for (let i = 0; i < 2 * n; i++) {
      const a = -Math.PI / 2 + i * Math.PI / n, r = i % 2 ? inner : 1;
      pts.push([w / 2 + Math.cos(a) * r * w / 2, h / 2 + Math.sin(a) * r * h / 2]);
    }
    return polyCmds(pts);
  }
  // preset geometry -> path commands (shape-local pt); null for presets drawn as their box
  function presetCmds(g, w, h, adj) {
    const A = (name, def) => (isObj(adj) && adj[name] != null && isFinite(adj[name]) ? +adj[name] : def) / 100000;
    const ss = Math.min(w, h);
    switch (g) {
      case 'rect': case 'flowChartProcess': case 'frame': return null;
      case 'roundRect': case 'flowChartAlternateProcess': { const r = ss * clamp(A('adj', 16667), 0, 0.5); return cornerRect(w, h, [r, r, r, r]); }
      case 'round1Rect': { const r = ss * A('adj', 16667); return cornerRect(w, h, [0, r, 0, 0]); }
      case 'round2SameRect': { const r1 = ss * A('adj1', 16667), r2 = ss * A('adj2', 0); return cornerRect(w, h, [r1, r1, r2, r2]); }
      case 'round2DiagRect': { const r1 = ss * A('adj1', 16667), r2 = ss * A('adj2', 0); return cornerRect(w, h, [r1, r2, r1, r2]); }
      case 'snip1Rect': { const r = ss * A('adj', 16667); return cornerRect(w, h, [0, r, 0, 0], true); }
      case 'snip2SameRect': { const r1 = ss * A('adj1', 16667), r2 = ss * A('adj2', 0); return cornerRect(w, h, [r1, r1, r2, r2], true); }
      case 'snip2DiagRect': { const r1 = ss * A('adj1', 0), r2 = ss * A('adj2', 16667); return cornerRect(w, h, [r1, r2, r1, r2], true); }
      case 'flowChartTerminator': return cornerRect(w, h, [Math.min(w, h) / 2, Math.min(w, h) / 2, Math.min(w, h) / 2, Math.min(w, h) / 2]);
      case 'ellipse': case 'flowChartConnector': case 'circle': return ellipseCmds(w / 2, h / 2, w / 2, h / 2);
      case 'donut': { const t = ss * clamp(A('adj', 25000), 0, 0.5); return ellipseCmds(w / 2, h / 2, w / 2, h / 2).concat(ellipseCmds(w / 2, h / 2, Math.max(0, w / 2 - t), Math.max(0, h / 2 - t))); }
      case 'triangle': case 'flowChartExtract': { const a = clamp(A('adj', 50000), 0, 1); return polyCmds([[w * a, 0], [w, h], [0, h]]); }
      case 'flowChartMerge': return polyCmds([[0, 0], [w, 0], [w / 2, h]]);
      case 'rtTriangle': return polyCmds([[0, 0], [w, h], [0, h]]);
      case 'diamond': case 'flowChartDecision': return polyCmds([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]);
      case 'parallelogram': case 'flowChartInputOutput': { const a = Math.min(w, ss * clamp(A('adj', 25000), 0, 10)); return polyCmds([[a, 0], [w, 0], [w - a, h], [0, h]]); }
      case 'trapezoid': case 'flowChartManualOperation': { const a = Math.min(w / 2, ss * clamp(A('adj', 25000), 0, 10)); return polyCmds([[0, h], [a, 0], [w - a, 0], [w, h]]); }
      case 'pentagon': return polyCmds([[w / 2, 0], [w, h * 0.382], [w * 0.809, h], [w * 0.191, h], [0, h * 0.382]]);
      case 'hexagon': { const a = Math.min(w / 2, ss * clamp(A('adj', 25000), 0, 10)); return polyCmds([[0, h / 2], [a, 0], [w - a, 0], [w, h / 2], [w - a, h], [a, h]]); }
      case 'octagon': { const a = ss * clamp(A('adj', 29289), 0, 0.5); return polyCmds([[a, 0], [w - a, 0], [w, a], [w, h - a], [w - a, h], [a, h], [0, h - a], [0, a]]); }
      case 'homePlate': { const a = Math.min(w, ss * clamp(A('adj', 50000), 0, 10)); return polyCmds([[0, 0], [w - a, 0], [w, h / 2], [w - a, h], [0, h]]); }
      case 'chevron': { const a = Math.min(w, ss * clamp(A('adj', 50000), 0, 10)); return polyCmds([[0, 0], [w - a, 0], [w, h / 2], [w - a, h], [0, h], [a, h / 2]]); }
      case 'plus': case 'mathPlus': { const a = ss * clamp(A('adj', 25000), 0, 0.5); return polyCmds([[a, 0], [w - a, 0], [w - a, a], [w, a], [w, h - a], [w - a, h - a], [w - a, h], [a, h], [a, h - a], [0, h - a], [0, a], [a, a]]); }
      case 'rightArrow': case 'leftArrow': {
        const t = h * clamp(A('adj1', 50000), 0, 1) / 2, hd = Math.min(w, ss * clamp(A('adj2', 50000), 0, 10));
        const p = [[0, h / 2 - t], [w - hd, h / 2 - t], [w - hd, 0], [w, h / 2], [w - hd, h], [w - hd, h / 2 + t], [0, h / 2 + t]];
        return polyCmds(g === 'leftArrow' ? p.map(([x, y]) => [w - x, y]) : p);
      }
      case 'upArrow': case 'downArrow': {
        const t = w * clamp(A('adj1', 50000), 0, 1) / 2, hd = Math.min(h, ss * clamp(A('adj2', 50000), 0, 10));
        const p = [[w / 2 - t, h], [w / 2 - t, hd], [0, hd], [w / 2, 0], [w, hd], [w / 2 + t, hd], [w / 2 + t, h]];
        return polyCmds(g === 'downArrow' ? p.map(([x, y]) => [x, h - y]) : p);
      }
      case 'leftRightArrow': {
        const t = h * clamp(A('adj1', 50000), 0, 1) / 2, hd = Math.min(w / 2, ss * clamp(A('adj2', 50000), 0, 10));
        return polyCmds([[0, h / 2], [hd, 0], [hd, h / 2 - t], [w - hd, h / 2 - t], [w - hd, 0], [w, h / 2], [w - hd, h], [w - hd, h / 2 + t], [hd, h / 2 + t], [hd, h]]);
      }
      case 'star4': return starCmds(4, w, h, clamp(A('adj', 12500) * 2, 0.05, 1));
      case 'star5': return starCmds(5, w, h, clamp(A('adj', 19098) * 2, 0.05, 1));
      case 'star6': return starCmds(6, w, h, clamp(A('adj', 28868) * 2, 0.05, 1));
      case 'star7': return starCmds(7, w, h, clamp(A('adj', 34601) * 2, 0.05, 1));
      case 'star8': return starCmds(8, w, h, clamp(A('adj', 38250) * 2, 0.05, 1));
      case 'star10': return starCmds(10, w, h, clamp(A('adj', 42533) * 2, 0.05, 1));
      case 'star12': return starCmds(12, w, h, clamp(A('adj', 37500) * 2, 0.05, 1));
      case 'flowChartDocument': {
        const y = h * 0.83;
        return [['M', 0, 0], ['L', w, 0], ['L', w, y], ['C', w * 0.75, h * 0.72, w * 0.55, h * 0.83, w / 2, h * 0.9], ['C', w * 0.35, h * 1.02, w * 0.15, h * 1.0, 0, h * 0.92], ['Z']];
      }
      case 'can': case 'flowChartMagneticDisk': {
        const ry = Math.min(h / 2, ss * clamp(A('adj', 25000), 0, 0.5) / 2), k = ry * KAPPA * 2, kx = w / 2 * KAPPA;
        return [['M', 0, ry], ['C', 0, ry - k / 2, w / 2 - kx, 0, w / 2, 0], ['C', w / 2 + kx, 0, w, ry - k / 2, w, ry], ['L', w, h - ry],
          ['C', w, h - ry + k / 2, w / 2 + kx, h, w / 2, h], ['C', w / 2 - kx, h, 0, h - ry + k / 2, 0, h - ry], ['Z']];
      }
      default: return undefined;
    }
  }
  // the part of the box text is placed in (before insets), [l, t, r, b] in shape-local pt
  function textRect(g, w, h, adj) {
    switch (g) {
      case 'ellipse': case 'flowChartConnector': case 'circle': return [w * 0.1464, h * 0.1464, w * 0.8536, h * 0.8536];
      case 'diamond': case 'flowChartDecision': return [w / 4, h / 4, w * 3 / 4, h * 3 / 4];
      case 'triangle': { const a = clamp((isObj(adj) && adj.adj != null ? adj.adj : 50000) / 100000, 0, 1); return [w * a / 2, h / 2, w * (a + 1) / 2, h]; }
      case 'roundRect': { const r = Math.min(w, h) * clamp((isObj(adj) && adj.adj != null ? adj.adj : 16667) / 100000, 0, 0.5) * 0.2929; return [r, r, w - r, h - r]; }
      default: return [0, 0, w, h];
    }
  }
  // adds an object to a page resource category ('Shading', 'ExtGState', 'XObject') and returns its name
  function pageRes(doc, pi, cat, value) {
    const page = doc.getPageDict(pi);
    let rd = doc.resolve(page.get('Resources'));
    if (!(rd instanceof Map)) { rd = new Map(); page.set('Resources', rd); }
    let cd = doc.resolve(rd.get(cat));
    if (!(cd instanceof Map)) { cd = new Map(); rd.set(cat, cd); }
    let n = 1;
    while (cd.has('BTL' + n)) n++;
    cd.set('BTL' + n, value);
    return 'BTL' + n;
  }
  // ops painting the unit square of the current coordinates with an image recoloured by its luminance
  // (dark -> c0, light -> c1; DrawingML duotone and grayscale), using a luminosity soft mask
  function recolorOps(doc, pi, img, c0, c1) {
    const BT = P();
    const form = new BT.PdfStream(new Map([['Type', BT.N('XObject')], ['Subtype', BT.N('Form')], ['BBox', [0, 0, 1, 1]],
      ['Group', new Map([['S', BT.N('Transparency')], ['CS', BT.N('DeviceRGB')]])],
      ['Resources', new Map([['XObject', new Map([['Im', new BT.PdfRef(img.id, 0)]])]])]]), '/Im Do');
    const smask = new Map([['Type', BT.N('Mask')], ['S', BT.N('Luminosity')], ['G', doc.add(form)]]);
    const gs = pageRes(doc, pi, 'ExtGState', new Map([['Type', BT.N('ExtGState')], ['SMask', smask]]));
    return colorOp(c0) + ' 0 0 1 1 re f /' + gs + ' gs ' + colorOp(c1) + ' 0 0 1 1 re f';
  }
  // ops drawing an embedded picture into the unit square (image effects applied)
  function slideImageOps(doc, pi, img, im) {
    const duo = isObj(im) && Array.isArray(im.duotone) && im.duotone.length >= 2 ? [parseColor(im.duotone[0]), parseColor(im.duotone[1])] : null;
    if (duo && duo[0] && duo[1]) return recolorOps(doc, pi, img, duo[0], duo[1]);
    if (isObj(im) && im.grayscale) return recolorOps(doc, pi, img, [0, 0, 0], [1, 1, 1]);
    return '/' + doc.useImage(pi, img) + ' Do';
  }
  // a fill (solid colour or gradient) painted inside the current clipping path, in shape-local coordinates
  function gradientShading(doc, pi, g, w, h) {
    const stops = (Array.isArray(g.stops) ? g.stops : []).filter((s) => isObj(s) && parseColor(s.color)).map((s) => ({ t: clamp(num(s.pos, 0), 0, 1), c: parseColor(s.color) }))
      .sort((a, b) => a.t - b.t);
    if (!stops.length) return null;
    if (stops.length === 1) stops.push({ t: 1, c: stops[0].c });
    const BT = P();
    const fns = [], bounds = [], encode = [];
    for (let i = 0; i + 1 < stops.length; i++) {
      fns.push(new Map([['FunctionType', 2], ['Domain', [0, 1]], ['C0', stops[i].c.map((v) => Math.round(v * 1000) / 1000)], ['C1', stops[i + 1].c.map((v) => Math.round(v * 1000) / 1000)], ['N', 1]]));
      if (i > 0) bounds.push(Math.round(stops[i].t * 10000) / 10000);
      encode.push(0, 1);
    }
    const t0 = stops[0].t, t1 = stops[stops.length - 1].t;
    let fn;
    if (fns.length === 1) fn = fns[0];
    else fn = new Map([['FunctionType', 3], ['Domain', [t0, t1 > t0 ? t1 : t0 + 1]], ['Functions', fns], ['Bounds', bounds], ['Encode', encode]]);
    let sh;
    if (g.path === 'circle' || g.path === 'shape' || g.path === 'rect') {
      const r = Math.sqrt(w * w + h * h) / 2;
      sh = new Map([['ShadingType', 3], ['ColorSpace', BT.N('DeviceRGB')], ['Coords', [w / 2, h / 2, 0, w / 2, h / 2, r].map((v) => Math.round(v * 100) / 100)],
        ['Function', fn], ['Domain', [t0, t1 > t0 ? t1 : t0 + 1]], ['Extend', [true, true]]]);
    } else {
      // DrawingML 'lin ang': clockwise from the x axis in y-down coordinates; stops span the box's projection
      const a = num(g.angle, 90) * Math.PI / 180, dx = Math.cos(a), dy = Math.sin(a);
      const half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2, cx = w / 2, cy = h / 2;
      const span = t1 - t0 > 1e-6 ? t1 - t0 : 1;
      const p0 = [cx - dx * half + dx * 2 * half * t0, cy - dy * half + dy * 2 * half * t0], p1 = [cx - dx * half + dx * 2 * half * (t0 + span), cy - dy * half + dy * 2 * half * (t0 + span)];
      sh = new Map([['ShadingType', 2], ['ColorSpace', BT.N('DeviceRGB')], ['Coords', p0.concat(p1).map((v) => Math.round(v * 100) / 100)], ['Function', fn],
        ['Domain', [t0, t0 + span]], ['Extend', [true, true]]]);
    }
    try { return pageRes(doc, pi, 'Shading', typeof doc.add === 'function' ? doc.add(sh) : sh); } catch (e) { return null; }
  }
  function dashArray(d, w) {
    const s = String(d || '').toLowerCase();
    const u = Math.max(0.5, w);
    if (!s || s === 'solid') return null;
    if (s === 'dot' || s === 'sysdot') return [u, u];
    if (s === 'dash' || s === 'sysdash') return [4 * u, 3 * u];
    if (s === 'lgdash') return [8 * u, 3 * u];
    if (s === 'dashdot' || s === 'sysdashdot') return [4 * u, 3 * u, u, 3 * u];
    if (s === 'lgdashdot') return [8 * u, 3 * u, u, 3 * u];
    if (s === 'lgdashdotdot' || s === 'sysdashdotdot') return [8 * u, 3 * u, u, 3 * u, u, 3 * u];
    return [3 * u, 2 * u];
  }
  function strokeOps(doc, pi, line) {
    const c = parseColor(line.color) || [0, 0, 0], w = clamp(num(line.width, 0.75), 0.1, 200);
    const ops = [w > 0 ? fmt(w) + ' w' : '0.75 w', colorOp(c).replace(/ (g|rg)$/, (m) => (m === ' g' ? ' G' : ' RG'))];
    const cap = String(line.cap || '').toLowerCase();
    ops.push(cap === 'rnd' || cap === 'round' ? '1 J' : cap === 'sq' || cap === 'square' ? '2 J' : '0 J', '1 j');
    const da = dashArray(line.dash, w);
    if (da) ops.push('[' + da.map(fmt).join(' ') + '] 0 d');
    const al = num(line.alpha, 1);
    if (al < 0.999) { const gs = doc.useAlpha(pi, 1, clamp(al, 0, 1)); if (gs) ops.push('/' + gs + ' gs'); }
    return ops;
  }
  // fill and/or outline of a shape in its local coordinates (ops returned; the caller sets the matrix)
  function geometryOps(doc, pi, sh, w, h, stats, part) {
    let paths;
    if (Array.isArray(sh.path) && sh.path.length) paths = sh.path.map((p) => ({ cmds: Array.isArray(p.cmds) ? p.cmds : [], fill: p.fill !== false, stroke: p.stroke !== false }));
    else {
      let cmds = presetCmds(String(sh.geometry || 'rect'), w, h, sh.adjust);
      if (cmds === undefined) { warn(stats, 'Shape "' + sh.geometry + '" is drawn as a rectangle'); cmds = null; }
      paths = [{ cmds: cmds || [['M', 0, 0], ['L', w, 0], ['L', w, h], ['L', 0, h], ['Z']], fill: true, stroke: true }];
    }
    const ops = [];
    const fillC = parseColor(sh.fill), fa = clamp(num(sh.fillAlpha, 1), 0, 1);
    const grad = isObj(sh.gradient) && Array.isArray(sh.gradient.stops) && sh.gradient.stops.length ? sh.gradient : null;
    if (part !== 'stroke' && (fillC || grad) && fa > 0.001) {
      for (const p of paths) {
        if (!p.fill || !p.cmds.length) continue;
        const po = pathOps(p.cmds);
        const shName = grad ? gradientShading(doc, pi, grad, w, h) : null;
        const gs = fa < 0.999 ? doc.useAlpha(pi, fa, fa) : null;
        if (shName) ops.push('q ' + (gs ? '/' + gs + ' gs ' : '') + po + ' W n /' + shName + ' sh Q');
        else if (fillC) ops.push('q ' + (gs ? '/' + gs + ' gs ' : '') + colorOp(fillC) + ' ' + po + ' f Q');
      }
    }
    const ln = isObj(sh.line) ? sh.line : null;
    if (part !== 'fill' && ln && num(ln.width, 0.75) > 0 && parseColor(ln.color) && num(ln.alpha, 1) > 0.001) {
      const so = strokeOps(doc, pi, ln);
      for (const p of paths) if (p.stroke && p.cmds.length) ops.push('q ' + so.join(' ') + ' ' + pathOps(p.cmds) + ' S Q');
    }
    return ops;
  }
  function arrowHead(x1, y1, x2, y2, w, kind) {
    // a filled triangle at (x2, y2) pointing away from (x1, y1); sizes follow PowerPoint's medium arrow (3 x line width)
    const len = Math.hypot(x2 - x1, y2 - y1);
    if (!(len > 0)) return '';
    const ux = (x2 - x1) / len, uy = (y2 - y1) / len, s = Math.max(3 * w, 4.5), hw = s * 0.5;
    const bx = x2 - ux * s, by = y2 - uy * s;
    if (kind === 'oval') return pathOps(ellipseCmds(x2, y2, hw, hw)) + ' f';
    return [x2, y2, bx - uy * hw, by + ux * hw, bx + uy * hw, by - ux * hw].map(fmt).reduce((a, v, i) => a + v + (i % 2 ? (i === 1 ? ' m ' : ' l ') : ' '), '') + 'h f';
  }
  function lineShapeOps(doc, pi, sh, H) {
    const ln = isObj(sh.line) ? sh.line : null;
    if (!ln || !parseColor(ln.color) || !(num(ln.width, 0.75) > 0)) return [];
    let pts = Array.isArray(sh.points) && sh.points.length >= 4 ? sh.points.map((v) => num(v, 0)) : null;
    if (!pts) {
      const x = num(sh.x, 0), y = num(sh.y, 0), w = num(sh.w, 0), h = num(sh.h, 0);
      pts = [sh.flipH ? x + w : x, sh.flipV ? y + h : y, sh.flipH ? x : x + w, sh.flipV ? y : y + h];
    }
    const [x1, y1, x2, y2] = [pts[0], H - pts[1], pts[2], H - pts[3]];
    const w = clamp(num(ln.width, 0.75), 0.1, 200);
    const ops = ['q ' + strokeOps(doc, pi, ln).join(' ') + ' ' + [x1, y1].map(fmt).join(' ') + ' m ' + [x2, y2].map(fmt).join(' ') + ' l S'];
    const c = colorOp(parseColor(ln.color) || [0, 0, 0]);
    const head = (end, a, b) => { const k = String(isObj(end) ? end.type : end || '').toLowerCase(); return k && k !== 'none' ? c + ' ' + arrowHead(a[0], a[1], b[0], b[1], w, k) : ''; };
    const t = head(ln.tailEnd, [x1, y1], [x2, y2]), hd = head(ln.headEnd, [x2, y2], [x1, y1]);
    if (t) ops.push(t);
    if (hd) ops.push(hd);
    ops.push('Q');
    return [ops.join(' ')];
  }
  const SYMBOL_BULLETS = { 0x6C: '\u2022', 0x9F: '\u2022', 0xA1: 'o', 0x6D: 'o', 0x6F: 'o', 0x70: 'o', 0x71: 'o', 0x72: 'o', 0xA8: 'o', 0xD8: '\u00BB',
    0xE0: '\u00BB', 0xE8: '\u00BB', 0xF0: '\u00BB', 0xDF: '\u00AB', 0xEF: '\u00AB', 0x2D: '-', 0xB7: '\u2022', 0xAE: '\u00BB' };
  function slideBullet(ch, font) {
    const s = String(ch == null ? '' : ch);
    if (!s) return '\u2022';
    const f = String(font || '').toLowerCase(), c = s.codePointAt(0), k = c >= 0xF000 && c <= 0xF0FF ? c - 0xF000 : c;
    if (/^(wingdings|webdings|zapf|symbol|monotype sorts)/.test(f) || (c >= 0xF000 && c <= 0xF0FF)) return SYMBOL_BULLETS[k] || '\u2022';
    return encode(s).unsupported ? '\u2022' : s;
  }
  function isSymbolFont(f) { return /^(wingdings|webdings|zapf|symbol|monotype sorts)/i.test(String(f || '')); }
  function slidePara(p, fs, lr) {
    if (!isObj(p)) return { text: '' };
    const runs = [];
    for (const r of Array.isArray(p.runs) ? p.runs : []) {
      if (!isObj(r)) continue;
      runs.push({ text: r.text == null ? '' : String(r.text), size: num(r.size, 18) * fs, bold: !!r.bold, italic: !!r.italic, underline: !!r.underline,
        strike: !!r.strike, color: r.color || null, font: r.font || null, baseline: num(r.baseline, 0), highlight: r.highlight || null,
        link: typeof r.link === 'string' && r.link && r.link[0] !== '#' ? r.link : null });
    }
    const out = { runs, align: p.align || 'left', size: num(p.endSize, 18) * fs, indent: { left: num(p.marginLeft, 0), firstLine: num(p.indent, 0) },
      spacing: { before: num(p.spaceBefore, 0), after: num(p.spaceAfter, 0) } };
    if (p.lineSpacingExact != null && num(p.lineSpacingExact, 0) > 0) out.spacing.lineExact = num(p.lineSpacingExact, 12) * (fs < 1 ? Math.max(0.5, 1 - lr) : 1);
    else out.spacing.line = Math.max(0.3, num(p.lineSpacing, 1) - lr);
    const b = p.bullet;
    if (isObj(b) && runs.some((r) => r.text.trim())) {
      const first = runs.find((r) => r.text.trim()) || runs[0];
      const marker = b.text != null ? String(b.text) : slideBullet(b.char, b.font);
      out.list = { marker, level: num(p.level, 0), font: b.font && !isSymbolFont(b.font) ? b.font : first.font, color: b.color || first.color,
        size: b.size != null ? num(b.size, 18) * fs : first.size, bold: !!(b.text != null && first.bold) };
    }
    return out;
  }
  function drawSlideText(doc, pi, sh, H, stats) {
    const tb = sh.text;
    if (!isObj(tb) || !Array.isArray(tb.paragraphs) || !tb.paragraphs.some((p) => isObj(p) && Array.isArray(p.runs) && p.runs.some((r) => isObj(r) && r.text && String(r.text).trim()))) return;
    const af = isObj(tb.autofit) ? tb.autofit : null;
    const fs = af ? clamp(num(af.fontScale, 1), 0.05, 1) : 1, lr = af ? clamp(num(af.lineReduction, 0), 0, 0.8) : 0;
    const paragraphs = tb.paragraphs.map((p) => slidePara(p, fs, lr));
    const w = Math.max(0, num(sh.w, 0)), h = Math.max(0, num(sh.h, 0));
    const tr = textRect(String(sh.geometry || 'rect'), w, h, sh.adjust);
    const M = slideMatrix(num(sh.x, 0), num(sh.y, 0), w, h, num(sh.rot, 0), !!sh.flipH, !!sh.flipV, H);
    const lx = (tr[0] + tr[2]) / 2, ly = (tr[1] + tr[3]) / 2;
    const cx = M[0] * lx + M[2] * ly + M[4], cy = M[1] * lx + M[3] * ly + M[5];
    let tw = Math.max(1, tr[2] - tr[0]), th = Math.max(1, tr[3] - tr[1]);
    let rot = num(sh.rot, 0) + num(tb.rotation, 0) + (sh.flipV ? 180 : 0);
    const vert = String(tb.vert || 'horz');
    if (vert === 'vert' || vert === 'eaVert' || vert === 'wordArtVert' || vert === 'mongolianVert') { rot += 90; const t = tw; tw = th; th = t; }
    else if (vert === 'vert270' || vert === 'wordArtVertRtl') { rot += 270; const t = tw; tw = th; th = t; }
    const ins = isObj(tb.insets) ? tb.insets : {};
    const pad = { top: num(ins.t, 3.6), right: num(ins.r, 7.2), bottom: num(ins.b, 3.6), left: num(ins.l, 7.2) };
    drawTextBox(doc, pi, { x: cx - tw / 2, y: cy - th / 2, w: tw, h: th, paragraphs, vAlign: tb.anchor || 't', padding: pad, rotate: -rot,
      wrap: tb.wrap !== false, autoFit: !!af, minScale: 0.4, lineHeight: 1, size: 18, stats });
  }
  async function drawSlidePicture(doc, pi, sh, M, w, h, cache, stats) {
    const im = sh.image;
    const img = await embedImage(doc, im, cache, stats);
    const ops = [cmOp(M)];
    if (!img) {
      ops.push('0.94 g 0 0 ' + fmt(w) + ' ' + fmt(h) + ' re f 0.7 G 0.75 w 0 0 ' + fmt(w) + ' ' + fmt(h) + ' re S');
      doc.addContent(pi, ops.join(' '));
      return;
    }
    // pictures take the shape of their geometry (circle-cropped photos, picture-filled shapes)
    const geo = Array.isArray(sh.path) && sh.path.length ? sh.path[0].cmds : presetCmds(String(sh.geometry || 'rect'), w, h, sh.adjust);
    if (Array.isArray(geo) && geo.length) ops.push(pathOps(geo) + ' W n');
    const c = isObj(im.crop) ? im.crop : null;
    let l = c ? num(c.l, 0) : 0, t = c ? num(c.t, 0) : 0, r = c ? num(c.r, 0) : 0, b = c ? num(c.b, 0) : 0;
    if (1 - l - r < 0.001 || 1 - t - b < 0.001) { l = t = r = b = 0; }
    const fw = w / (1 - l - r), fh = h / (1 - t - b), ox = -l * fw, oy = -t * fh;
    const al = num(im.alpha, 1);
    if (al < 0.999) { const gs = doc.useAlpha(pi, clamp(al, 0, 1), 1); if (gs) ops.push('/' + gs + ' gs'); }
    if (l || t || r || b) ops.push('0 0 ' + fmt(w) + ' ' + fmt(h) + ' re W n');
    ops.push(cmOp([fw, 0, 0, -fh, ox, oy + fh]), slideImageOps(doc, pi, img, im));
    doc.addContent(pi, ops.join(' '));
  }
  function drawSlideTable(doc, pi, sh, H, stats) {
    const t = sh.table;
    const cols = (Array.isArray(t.cols) ? t.cols : []).map((v) => Math.max(0.5, num(v, 0)));
    const rowsIn = Array.isArray(t.rows) ? t.rows : [];
    if (!cols.length || !rowsIn.length) return;
    const side = (b) => (isObj(b) && num(b.width, 0) > 0 && parseColor(b.color) ? { width: num(b.width, 0.75), color: b.color } : null);
    const rows = rowsIn.map((row) => {
      const cells = [];
      for (const c of isObj(row) && Array.isArray(row.cells) ? row.cells : []) {
        if (!isObj(c)) { cells.push(null); continue; }
        if (c.hMerge || c.vMerge) continue;
        const paras = Array.isArray(c.paragraphs) && c.paragraphs.length ? c.paragraphs.map((p) => slidePara(p, 1, 0)) : [{ text: c.text == null ? '' : String(c.text) }];
        const m = isObj(c.margins) ? c.margins : {}, bd = isObj(c.borders) ? c.borders : {};
        cells.push({ content: paras, fill: num(c.fillAlpha, 1) > 0.01 ? c.fill || null : null, colSpan: Math.max(1, num(c.gridSpan, 1)), rowSpan: Math.max(1, num(c.rowSpan, 1)),
          vAlign: c.anchor || 't', padding: { top: num(m.t, 3.6), right: num(m.r, 7.2), bottom: num(m.b, 3.6), left: num(m.l, 7.2) },
          borders: { top: side(bd.t), right: side(bd.r), bottom: side(bd.b), left: side(bd.l) } });
      }
      return { cells, minHeight: Math.max(0, num(isObj(row) ? row.height : 0, 0)) };
    });
    const tw = cols.reduce((a, b) => a + b, 0);
    drawTextBox(doc, pi, { x: num(sh.x, 0), y: H - num(sh.y, 0) - num(sh.h, 0), w: Math.max(tw, num(sh.w, 0)), h: num(sh.h, 0), vAlign: 'top', lineHeight: 1, size: 18, stats,
      paragraphs: [{ kind: 'table', columns: cols, rows, borders: null, cellPadding: 0 }] });
  }
  function niceStep(max) {
    if (!(max > 0)) return 1;
    const raw = max / 5, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
  }
  // a simple rendition of a chart from its cached data: title, legend, bars / lines / pie slices
  function drawSlideChart(doc, pi, sh, H, stats) {
    const ch = isObj(sh.chart) ? sh.chart : {};
    const x = num(sh.x, 0), w = num(sh.w, 0), h = num(sh.h, 0), y0 = H - num(sh.y, 0) - h;
    const series = (Array.isArray(ch.series) ? ch.series : []).filter(isObj).slice(0, 24);
    const kind = String(ch.kind || '');
    let top = y0 + h - 4;
    if (ch.title) { drawTextBox(doc, pi, { x, y: top - 24, w, h: 24, paragraphs: [{ text: String(ch.title), align: 'center', size: 14 }], vAlign: 'middle', stats }); top -= 26; }
    const names = series.map((s) => String(s.name || ''));
    const pie = /^(pie|pie3D|doughnut|ofPie)$/.test(kind);
    const legendH = (pie ? (series[0] && Array.isArray(series[0].categories) ? 1 : 0) : names.length > 1 ? 1 : 0) ? 18 : 0;
    const ops = [];
    const pal = [[0.27, 0.45, 0.77], [0.93, 0.49, 0.19], [0.65, 0.65, 0.65], [1, 0.75, 0], [0.36, 0.61, 0.84], [0.44, 0.68, 0.28]];
    const colorOfSeries = (s, i) => parseColor(s.color) || pal[i % pal.length];
    const px = x + 8, py = y0 + 6 + legendH, pw = Math.max(10, w - 16), ph = Math.max(10, top - py - 4);
    const legend = [];
    if (pie && series.length) {
      const s = series[0], vals = (Array.isArray(s.values) ? s.values : []).map((v) => Math.max(0, num(v, 0)));
      const sum = vals.reduce((a, b) => a + b, 0);
      if (sum > 0) {
        const r = Math.min(pw, ph) / 2, cx = px + pw / 2, cy = py + ph / 2;
        let a = Math.PI / 2;
        vals.forEach((v, i) => {
          if (!(v > 0)) return;
          const da = -v / sum * 2 * Math.PI, n = Math.max(1, Math.ceil(Math.abs(da) / (Math.PI / 8)));
          const pts = [[cx, cy]];
          for (let k = 0; k <= n; k++) pts.push([cx + r * Math.cos(a + da * k / n), cy + r * Math.sin(a + da * k / n)]);
          const col = pal[i % pal.length];
          ops.push(colorOp(col) + ' ' + pts.map((p, k) => fmt(p[0]) + ' ' + fmt(p[1]) + (k ? ' l' : ' m')).join(' ') + ' h f');
          legend.push([String((s.categories || [])[i] || ''), col]);
          a += da;
        });
        if (kind === 'doughnut') ops.push('1 g ' + pathOps(ellipseCmds(cx, cy, r * 0.5, r * 0.5)) + ' f');
      }
    } else if (series.length) {
      const nCat = Math.max(1, ...series.map((s) => (Array.isArray(s.values) ? s.values.length : 0)));
      let max = 0, min = 0;
      for (const s of series) for (const v of s.values || []) { const n = num(v, 0); if (n > max) max = n; if (n < min) min = n; }
      const step = niceStep(Math.max(max - min, 1e-9)), hi = Math.ceil(max / step) * step || step, lo = Math.floor(min / step) * step;
      const horiz = kind === 'bar' && ch.barDir === 'bar';
      const val = (v) => (num(v, 0) - lo) / (hi - lo || 1);
      ops.push('0.85 G 0.5 w');
      for (let g = lo; g <= hi + step / 2; g += step) {
        const f = (g - lo) / (hi - lo || 1);
        if (horiz) ops.push(fmt(px + f * pw) + ' ' + fmt(py) + ' m ' + fmt(px + f * pw) + ' ' + fmt(py + ph) + ' l S');
        else ops.push(fmt(px) + ' ' + fmt(py + f * ph) + ' m ' + fmt(px + pw) + ' ' + fmt(py + f * ph) + ' l S');
      }
      const zero = val(0);
      if (/^(bar|bar3D)$/.test(kind)) {
        const band = (horiz ? ph : pw) / nCat, bw = band * 0.7 / series.length;
        series.forEach((s, si) => {
          const col = colorOfSeries(s, si);
          (s.values || []).forEach((v, ci) => {
            if (v == null) return;
            const a = band * ci + band * 0.15 + bw * si, f = val(v);
            if (horiz) ops.push(colorOp(col) + ' ' + [px + Math.min(zero, f) * pw, py + ph - a - bw, Math.abs(f - zero) * pw, bw].map(fmt).join(' ') + ' re f');
            else ops.push(colorOp(col) + ' ' + [px + a, py + Math.min(zero, f) * ph, bw, Math.abs(f - zero) * ph].map(fmt).join(' ') + ' re f');
          });
          legend.push([names[si], col]);
        });
      } else {
        series.forEach((s, si) => {
          const col = colorOfSeries(s, si), vals = Array.isArray(s.values) ? s.values : [];
          const pts = vals.map((v, ci) => (v == null ? null : [px + (nCat > 1 ? ci / (nCat - 1) : 0.5) * pw, py + val(v) * ph]));
          const path = pts.filter(Boolean).map((p, k) => fmt(p[0]) + ' ' + fmt(p[1]) + (k ? ' l' : ' m')).join(' ');
          if (!path) return;
          if (/^area/.test(kind)) ops.push(colorOp(col) + ' ' + path + ' ' + fmt(pts.filter(Boolean).slice(-1)[0][0]) + ' ' + fmt(py + zero * ph) + ' l ' + fmt(pts.filter(Boolean)[0][0]) + ' ' + fmt(py + zero * ph) + ' l h f');
          else ops.push(colorOp(col).replace(/ (g|rg)$/, (m) => (m === ' g' ? ' G' : ' RG')) + ' 2 w 1 j ' + path + ' S');
          legend.push([names[si], col]);
        });
        if (!/^(line|line3D|area|area3D|scatter|radar|stock)$/.test(kind)) warn(stats, 'A ' + (kind || 'chart') + ' chart is drawn as a line chart');
      }
      ops.push('0.5 G 0.75 w ' + (horiz ? fmt(px + zero * pw) + ' ' + fmt(py) + ' m ' + fmt(px + zero * pw) + ' ' + fmt(py + ph) + ' l S'
        : fmt(px) + ' ' + fmt(py + zero * ph) + ' m ' + fmt(px + pw) + ' ' + fmt(py + zero * ph) + ' l S'));
    }
    if (ops.length) doc.addContent(pi, ops.join('\n'));
    if (legendH && legend.length) {
      const paras = [{ runs: legend.slice(0, 12).flatMap(([t, col], i) => [{ text: (i ? '    ' : '') + '\u25A0 ', color: col, size: 9 }, { text: t, size: 9, color: [0.35, 0.35, 0.35] }]), align: 'center' }];
      drawTextBox(doc, pi, { x, y: y0 + 2, w, h: legendH, paragraphs: paras, vAlign: 'middle', stats });
    }
    if (!series.length) warn(stats, 'A chart without cached data was left empty');
  }
  async function drawSlideShape(doc, pi, sh, H, cache, stats, depth) {
    if (!isObj(sh) || depth > 40) return;
    if (sh.type === 'group') {
      for (const c of Array.isArray(sh.children) ? sh.children : []) await drawSlideShape(doc, pi, c, H, cache, stats, depth + 1);
      return;
    }
    const w = Math.max(0, num(sh.w, 0)), h = Math.max(0, num(sh.h, 0));
    try {
      if (sh.type === 'line') { const ops = lineShapeOps(doc, pi, sh, H); if (ops.length) doc.addContent(pi, ops.join('\n')); }
      else {
        const M = slideMatrix(num(sh.x, 0), num(sh.y, 0), w, h, num(sh.rot, 0), !!sh.flipH, !!sh.flipV, H);
        if (sh.type !== 'table' && sh.type !== 'chart') {
          const fillOps = geometryOps(doc, pi, sh, w, h, stats, 'fill');
          if (fillOps.length) doc.addContent(pi, cmOp(M) + '\n' + fillOps.join('\n'));
        }
        if (isObj(sh.image) && sh.type !== 'table' && sh.type !== 'chart') await drawSlidePicture(doc, pi, sh, M, w, h, cache, stats);
        if (sh.type === 'table' && isObj(sh.table)) drawSlideTable(doc, pi, sh, H, stats);
        if (sh.type === 'chart') drawSlideChart(doc, pi, sh, H, stats);
        if (sh.type !== 'table' && sh.type !== 'chart') {
          const strokeOps2 = geometryOps(doc, pi, sh, w, h, stats, 'stroke');
          if (strokeOps2.length) doc.addContent(pi, cmOp(M) + '\n' + strokeOps2.join('\n'));
        }
      }
      if (sh.text) drawSlideText(doc, pi, sh, H, stats);
    } catch (e) {
      warn(stats, 'A slide object could not be drawn: ' + (e && e.message ? e.message : e));
    }
  }
  async function pptxToPdf(input, opts) {
    opts = isObj(opts) ? opts : {};
    let pres = input;
    if (isBytes(input)) pres = await officeModule('BTPptx', './office-pptx.js').read(input);
    if (!isObj(pres)) pres = {};
    const doc = opts.doc || P().createDocument();
    const stats = newStats();
    readerWarnings(stats, pres.warnings);
    const W = clamp(num(pres.slideWidth, 960), 36, 14400), H = clamp(num(pres.slideHeight, 540), 36, 14400);
    let slides = (Array.isArray(pres.slides) ? pres.slides : []).filter(isObj);
    if (!opts.hidden) slides = slides.filter((s) => !s.hidden);
    if (Array.isArray(opts.slides)) slides = opts.slides.map((k) => slides[k]).filter(Boolean);
    const cache = newCache();
    let slideNo = 0;
    for (const sl of slides) {
      if (typeof opts.onSlide === 'function' && (await opts.onSlide(slideNo, slides.length)) === false) { stats.cancelled = true; break; }
      slideNo++;
      const pi = doc.addPage(W, H);
      stats.pages++;
      try {
        const bg = isObj(sl.background) ? sl.background : {};
        const bgImg = isObj(bg.image) && (bg.image.bytes || bg.image.data) ? await embedImage(doc, bg.image, cache, stats) : null;
        if (bgImg) {
          const al = num(bg.image.alpha, 1), gs = al < 0.999 ? doc.useAlpha(pi, clamp(al, 0, 1), 1) : null;
          if (parseColor(bg.color)) doc.addContent(pi, colorOp(parseColor(bg.color)) + ' 0 0 ' + fmt(W) + ' ' + fmt(H) + ' re f');
          doc.addContent(pi, (gs ? '/' + gs + ' gs ' : '') + fmt(W) + ' 0 0 ' + fmt(H) + ' 0 0 cm ' + slideImageOps(doc, pi, bgImg, bg.image));
        }
        else if (isObj(bg.gradient) && Array.isArray(bg.gradient.stops) && bg.gradient.stops.length) {
          const name = gradientShading(doc, pi, bg.gradient, W, H);
          if (name) doc.addContent(pi, cmOp([1, 0, 0, -1, 0, H]) + ' 0 0 ' + fmt(W) + ' ' + fmt(H) + ' re W n /' + name + ' sh');
        } else if (parseColor(bg.color)) doc.addContent(pi, colorOp(parseColor(bg.color)) + ' 0 0 ' + fmt(W) + ' ' + fmt(H) + ' re f');
        for (const sh of Array.isArray(sl.shapes) ? sl.shapes : []) await drawSlideShape(doc, pi, sh, H, cache, stats, 0);
      } catch (e) {
        warn(stats, 'Slide ' + (sl.number || pi + 1) + ' could not be drawn completely: ' + (e && e.message ? e.message : e));
      }
    }
    if (!slides.length) { doc.addPage(W, H); stats.pages++; }
    return { doc, stats };
  }

  const BTLayout = {
    create: (opts) => new Layout(opts),
    drawTextBox, fontName, measure, wrapText, measureParagraphs, lineHeight, metrics, encode, docxToPdf, xlsxToPdf, pptxToPdf,
    PAGE_SIZES, FONTS: [].concat(FAMILIES.sans, FAMILIES.serif, FAMILIES.mono), Layout,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = BTLayout;
  if (root) root.BTLayout = BTLayout;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
