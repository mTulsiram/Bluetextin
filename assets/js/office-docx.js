/*
 * office-docx.js - BTDocx: dependency-free Word (DOCX) reader and writer for BlueTEXT tool pages.
 * Everything runs in the browser; files never leave the user's device. Plain ES2020, no modules.
 * Uses BTOffice (office-core.js) for ZIP and XML, resolved lazily at call time.
 * Exposes window.BTDocx (and module.exports under Node).
 *
 * API
 *   await BTDocx.read(bytes: Uint8Array|ArrayBuffer) -> DocModel
 *       Accepts .docx .docm .dotx .dotm (main part found through the _rels/.rels officeDocument
 *       relationship, then [Content_Types].xml, then word/document.xml). A main part that is a
 *       building-block glossary (w:glossaryDocument) is read as one body of all its building blocks.
 *       Throws Error (err.code 'NOT_DOCX') when the package holds no Word document;
 *       BTOffice.unzip errors (err.code 'BAD_ZIP') pass through. Everything else is tolerated:
 *       a broken object is skipped and described in model.warnings.
 *   await BTDocx.write(model) -> Uint8Array (a .docx package that opens in Microsoft Word)
 *   BTDocx.imageSize(bytes) -> {width, height, dpiX, dpiY} | null   (PNG, JPEG, GIF, BMP header sniffing; px)
 *   BTDocx.formatNumber(n, numFmt) -> string   ('decimal', 'lowerLetter', 'upperRoman', ...)
 *   BTDocx.symbolToUnicode(code, fontName) -> string   (Symbol / Wingdings private-use chars -> Unicode)
 *
 * DocModel (all lengths in points, colours [r,g,b] with components 0..1)
 *   { page: Page (settings of the first section), body: Block[], sections: Page[] (one per section,
 *     each with .start = index of its first block in body), footnotes?: Block[] (footnotes, then
 *     endnotes; each block has .note = 'footnote'|'endnote' and .noteNumber), properties: {title, subject, creator,
 *     keywords, description, lastModifiedBy, created, modified}, warnings: string[] }
 *   Page = { width, height, orientation: 'portrait'|'landscape',
 *     margins: {top, right, bottom, left, header, footer, gutter},
 *     columns: {count, space, separator}, startType: 'nextPage'|'continuous'|'evenPage'|'oddPage'|'nextColumn',
 *     titlePage: boolean, pageNumberStart: number|null,
 *     header?: Block[], footer?: Block[]               (default header / footer, inherited from earlier sections)
 *     headerFirst?, footerFirst? (only when titlePage), headerEven?, footerEven? (only with even/odd headers) }
 *     Header/footer PAGE fields become the text '{page}', NUMPAGES / SECTIONPAGES become '{pages}'.
 *   Block =
 *     { type: 'paragraph', runs: Run[], align: 'left'|'center'|'right'|'justify',
 *       indent: {left, right, firstLine, hanging}, spacing: {before, after, line, lineRule},
 *          lineRule 'auto' -> line is a multiple of single spacing (1, 1.15, 2 ...); 'exact'/'atLeast' -> line is in pt
 *       headingLevel: 0-6 (outlineLvl, 'heading N' / Title styles), style: styleId, styleName,
 *       list: null | {level, format (numFmt: 'bullet', 'decimal', 'lowerLetter', ...), marker ('1.', 'a)', '•'),
 *                     value, numId, lvlText, suffix: 'tab'|'space'|'nothing'},
 *       pageBreakBefore, keepNext, keepLines, contextualSpacing, shading: [r,g,b]|null,
 *       borders?: {top, right, bottom, left, between} (each null | {style, width, color, space}),
 *       tabs?: [{pos, align, leader}], markSize (pt; paragraph-mark font size, useful for empty paragraphs),
 *       bookmarks?: string[], textBox?: true (content of a text box, placed after its anchor paragraph),
 *       floating?: true }
 *   | { type: 'table', grid: [pt...], rows: Row[], borders: {top, left, bottom, right, insideH, insideV} (table level),
 *       align: 'left'|'center'|'right', indent, width (pt|null), cellMargins: {top, left, bottom, right}, style }
 *       Row  = { height (pt|null), heightRule: 'atLeast'|'exact'|'auto', header: boolean, cantSplit, cells: Cell[] }
 *       Cell = { blocks: Block[], width (pt), gridSpan, vMerge: 'restart'|'continue'|null (Word convention: a merged
 *                cell is a 'restart' cell plus one empty 'continue' cell in each row below; no rowSpan is given),
 *                shading: [r,g,b]|null, borders: {top, right, bottom, left} (EFFECTIVE borders: cell, table style and
 *                table borders already combined; null = no border), vAlign: 'top'|'middle'|'bottom', placeholder?: true }
 *       Rows always cover the whole grid (gridBefore / gridAfter become empty placeholder cells).
 *   | { type: 'pageBreak' }        (a page break inside a paragraph splits it: before, pageBreak, after)
 *   | { type: 'section', page: Page, startType }   (section break: page settings for what follows)
 *   Run = { text, bold, italic, underline, strike, size, color, font, highlight, vertAlign: 'superscript'|'subscript'|null,
 *           caps, link: string|null ('https://...' or '#bookmark'),
 *           smallCaps?, underlineStyle? ('double', 'wave', ...), doubleStrike?,
 *           tab?: true (text '\t'), break?: 'line'|'column' (text ''),
 *           image?: {bytes, mime, width, height, floating, alt?, crop?: {l, t, r, b} (fractions),
 *                    anchor?: {h, v: {from, offset, align}, wrap, behind} (floating images)},
 *           note?: {type: 'footnote'|'endnote', number} (reference marks, superscript) }
 *     Runs with identical formatting are merged. Hidden text (vanish), deleted / moved-from text and field
 *     instructions are dropped; field results are kept. Symbol / Wingdings characters are mapped to Unicode.
 *     Drop caps are joined to the paragraph they start. Charts and SmartArt are skipped (with a warning).
 *
 * Writer model: the same shape (a read() result can be written back). Accepted shortcuts:
 *   paragraph {text} instead of runs; plain strings as blocks, runs or table cells; a run with text and break
 *   writes the text, then the break; run colour as [r,g,b] 0..1, 0..255 or '#RRGGBB'; highlight as a colour or a
 *   Word highlight name ('yellow'); list: {level, format: 'bullet'|'decimal'|'lowerLetter'|'upperLetter'|
 *   'lowerRoman'|'upperRoman'|..., marker?, lvlText?, start?, id?}. Consecutive list paragraphs form one list
 *   (numbering restarts after any other block); list.id (or list.numId from read()) keeps one list going across
 *   interruptions; a different format or bullet at the same level starts a new list.
 *   Tables: cells {text} or {blocks}, rowSpan/colSpan instead of vMerge/gridSpan; table.borders {width, color}
 *   (all sides), per side {top, left, bottom, right, insideH, insideV}, or null (none); without any border
 *   information the 'Table Grid' style is used. Word requires a paragraph after a table that ends a cell or
 *   the document, so one is added there.
 *   page.header / page.footer (and headerFirst / headerEven / footer...) as Block[] or a string (centred
 *   paragraph); '{page}' / '{pages}' in header / footer text become PAGE / NUMPAGES fields.
 *   model.properties {title, subject, creator, keywords, description}.
 *   Images: PNG, JPEG, GIF, BMP, TIFF, EMF, WMF, always inline; width/height in pt (default: natural size at
 *   the image's DPI, capped to the text width); other formats (WebP, SVG) are skipped.
 *   model.footnotes: blocks with .note/.noteNumber that match a body run's .note {type, number} become real
 *   footnotes / endnotes; any other note blocks are appended at the end of the document after a separator line.
 */
(function (root) {
  'use strict';

  const OFF = () => (root && root.BTOffice) || (typeof require === 'function' ? require('./office-core.js') : null) ||
    (() => { throw new Error('office-docx.js needs office-core.js (BTOffice) to be loaded'); })();

  // ---------- namespaces ----------
  const NS_PREFIX = {
    'http://schemas.openxmlformats.org/wordprocessingml/2006/main': 'w',
    'http://purl.oclc.org/ooxml/wordprocessingml/main': 'w',
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships': 'r',
    'http://purl.oclc.org/ooxml/officeDocument/relationships': 'r',
    'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing': 'wp',
    'http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing': 'wp',
    'http://schemas.openxmlformats.org/drawingml/2006/main': 'a',
    'http://purl.oclc.org/ooxml/drawingml/main': 'a',
    'http://schemas.openxmlformats.org/drawingml/2006/picture': 'pic',
    'http://purl.oclc.org/ooxml/drawingml/picture': 'pic',
    'http://schemas.openxmlformats.org/markup-compatibility/2006': 'mc',
    'http://schemas.microsoft.com/office/word/2010/wordprocessingShape': 'wps',
    'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup': 'wpg',
    'http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas': 'wpc',
    'http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing': 'wp14',
    'http://schemas.microsoft.com/office/word/2010/wordml': 'w14',
    'urn:schemas-microsoft-com:vml': 'v',
    'urn:schemas-microsoft-com:office:office': 'o',
    'urn:schemas-microsoft-com:office:word': 'w10',
    'http://schemas.openxmlformats.org/officeDocument/2006/math': 'm',
    'http://purl.oclc.org/ooxml/officeDocument/math': 'm',
  };
  // mc:Choice Requires prefixes this reader understands (anything else -> mc:Fallback)
  const MC_OK = new Set(['w', 'r', 'wp', 'a', 'pic', 'wps', 'wpg', 'wpc', 'wp14', 'w14', 'w15', 'w16', 'w16se', 'w16cid',
    'w16cex', 'w16sdtdh', 'w16du', 'a14', 'v', 'o', 'w10', 'm', 'mc']);

  // mc:AlternateContent -> the first mc:Choice whose Requires prefixes are all understood, else mc:Fallback
  function chooseAC(ac) {
    for (const ch of ac.children) {
      if (typeof ch === 'string') continue;
      if (ch.name === 'mc:Choice') {
        const req = (ch.attrs.Requires || '').split(/\s+/).filter(Boolean);
        if (req.every((p) => MC_OK.has(p))) return ch;
      } else if (ch.name === 'mc:Fallback') return ch;
    }
    return null;
  }
  function needsNormalize(text) {
    const re = /xmlns(?::([A-Za-z_][\w.-]*))?\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m, n = 0;
    while ((m = re.exec(text)) && n++ < 5000) {
      const want = NS_PREFIX[m[2] != null ? m[2] : m[3]];
      if (want && want !== (m[1] || '')) return true;
    }
    return false;
  }
  // Rename elements / attributes to the canonical prefixes above (w:, r:, wp:, a: ...), so the
  // reader can compare names with ===. Only used for documents written with unusual prefixes.
  function normalizeTree(doc) {
    const canon = (name, scope, isElem) => {
      const k = name.indexOf(':');
      const pre = k < 0 ? '' : name.slice(0, k);
      if (k < 0 && !isElem) return name;
      const cp = NS_PREFIX[scope[pre]];
      if (cp == null || cp === pre) return name;
      return cp + ':' + (k < 0 ? name : name.slice(k + 1));
    };
    const stack = [[doc, Object.create(null)]];
    let guard = 0;
    while (stack.length && guard++ < 5e6) {
      const [node, parentScope] = stack.pop();
      let scope = parentScope;
      const at = node.attrs;
      for (const k in at) {
        if (k === 'xmlns' || k.startsWith('xmlns:')) {
          if (scope === parentScope) scope = Object.create(parentScope);
          scope[k === 'xmlns' ? '' : k.slice(6)] = at[k];
        }
      }
      if (node.name !== '#document') {
        node.name = canon(node.name, scope, true);
        const isW = node.name.startsWith('w:');
        let na = null;
        for (const k in at) {
          if (k === 'xmlns' || k.startsWith('xmlns:')) continue;
          let nk = k.indexOf(':') >= 0 ? canon(k, scope, false) : (isW ? 'w:' + k : k);
          if (nk !== k) { if (!na) na = Object.assign({}, at); delete na[k]; na[nk] = at[k]; }
        }
        if (na) node.attrs = na;
        if (node.name === 'mc:Choice' && node.attrs.Requires) {
          node.attrs.Requires = node.attrs.Requires.split(/\s+/).filter(Boolean)
            .map((p) => NS_PREFIX[scope[p]] || p).join(' ');
        }
      }
      const ch = node.children;
      for (let i = ch.length - 1; i >= 0; i--) if (typeof ch[i] !== 'string') stack.push([ch[i], scope]);
    }
    return doc;
  }

  // ---------- small XML helpers (exact, already-normalised names) ----------
  function kid(n, name) {
    if (!n) return null;
    const c = n.children;
    for (let i = 0; i < c.length; i++) { const x = c[i]; if (typeof x !== 'string' && x.name === name) return x; }
    return null;
  }
  function kids(n, name) {
    const out = []; if (!n) return out;
    const c = n.children;
    for (let i = 0; i < c.length; i++) { const x = c[i]; if (typeof x !== 'string' && (!name || x.name === name)) out.push(x); }
    return out;
  }
  function av(n, name) { if (!n) return null; const v = n.attrs[name]; return v === undefined ? null : v; }
  function wval(n) { return av(n, 'w:val'); }
  function txt(n) {
    if (!n) return '';
    if (typeof n === 'string') return n;
    let s = ''; const c = n.children;
    for (let i = 0; i < c.length; i++) s += typeof c[i] === 'string' ? c[i] : txt(c[i]);
    return s;
  }
  function findDeep(n, name, depth) {
    if (!n || (depth = depth || 0) > 60) return null;
    for (const c of n.children) {
      if (typeof c === 'string') continue;
      if (c.name === name) return c;
      const r = findDeep(c, name, depth + 1); if (r) return r;
    }
    return null;
  }
  // on/off: <w:b/> = true, w:val 0/false/off = false
  function onOff(n) {
    if (!n) return undefined;
    const v = n.attrs['w:val'];
    return !(v === '0' || v === 'false' || v === 'off');
  }
  function num(v) { if (v == null || v === '') return null; const n = parseFloat(v); return isFinite(n) ? n : null; }
  const UNIT_PT = { mm: 72 / 25.4, cm: 72 / 2.54, in: 72, pt: 1, pc: 12, pi: 12 };
  function measure(v, div) {   // twips (div 20), half-points (div 2) or eighths (div 8); universal measures ('1in') honoured
    if (v == null || v === '') return null;
    const n = parseFloat(v); if (!isFinite(n)) return null;
    const m = /(mm|cm|in|pt|pc|pi)\s*$/.exec(v);
    return m ? n * UNIT_PT[m[1]] : n / div;
  }
  const twip = (v) => measure(v, 20);
  const emu = (v) => { const n = num(v); return n == null ? null : n / 12700; };
  const round2 = (n) => Math.round(n * 100) / 100;

  // ---------- colours ----------
  function hex(v) {
    if (!v || v === 'auto') return null;
    if (!/^[0-9a-fA-F]{6}$/.test(v)) return null;
    return [parseInt(v.slice(0, 2), 16) / 255, parseInt(v.slice(2, 4), 16) / 255, parseInt(v.slice(4, 6), 16) / 255];
  }
  const HIGHLIGHT = {
    black: '000000', blue: '0000FF', cyan: '00FFFF', green: '00FF00', magenta: 'FF00FF', red: 'FF0000', yellow: 'FFFF00',
    white: 'FFFFFF', darkBlue: '000080', darkCyan: '008080', darkGreen: '008000', darkMagenta: '800080', darkRed: '800000',
    darkYellow: '808000', darkGray: '808080', lightGray: 'C0C0C0',
  };
  function tintShade(c, tint, shade) {
    if (!c) return c;
    let out = c;
    if (tint != null) { const t = tint / 255; out = out.map((x) => x * t + (1 - t)); }
    if (shade != null) { const s = shade / 255; out = out.map((x) => x * s); }
    return out;
  }
  const sameColor = (a, b) => a === b || (!!a && !!b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);

  // ---------- Symbol / Wingdings private-use characters ----------
  const GREEK_UP = 'ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ', GREEK_LO = 'αβχδεφγηιϕκλμνοπθρστυϖωξψζ';
  const SYMBOL = {
    0x22: '∀', 0x24: '∃', 0x27: '∋', 0x2A: '∗', 0x2D: '−', 0x40: '≅', 0x5C: '∴', 0x5E: '⊥', 0x60: '‾', 0x7E: '∼',
    0xA0: '€', 0xA1: 'ϒ', 0xA2: '′', 0xA3: '≤', 0xA4: '⁄', 0xA5: '∞', 0xA6: 'ƒ', 0xA7: '♣', 0xA8: '♦', 0xA9: '♥',
    0xAA: '♠', 0xAB: '↔', 0xAC: '←', 0xAD: '↑', 0xAE: '→', 0xAF: '↓', 0xB0: '°', 0xB1: '±', 0xB2: '″', 0xB3: '≥',
    0xB4: '×', 0xB5: '∝', 0xB6: '∂', 0xB7: '•', 0xB8: '÷', 0xB9: '≠', 0xBA: '≡', 0xBB: '≈', 0xBC: '…', 0xBD: '|',
    0xBE: '—', 0xBF: '↵', 0xC0: 'ℵ', 0xC1: 'ℑ', 0xC2: 'ℜ', 0xC3: '℘', 0xC4: '⊗', 0xC5: '⊕', 0xC6: '∅', 0xC7: '∩',
    0xC8: '∪', 0xC9: '⊃', 0xCA: '⊇', 0xCB: '⊄', 0xCC: '⊂', 0xCD: '⊆', 0xCE: '∈', 0xCF: '∉', 0xD0: '∠', 0xD1: '∇',
    0xD2: '®', 0xD3: '©', 0xD4: '™', 0xD5: '∏', 0xD6: '√', 0xD7: '⋅', 0xD8: '¬', 0xD9: '∧', 0xDA: '∨', 0xDB: '⇔',
    0xDC: '⇐', 0xDD: '⇑', 0xDE: '⇒', 0xDF: '⇓', 0xE0: '◊', 0xE1: '〈', 0xE2: '®', 0xE3: '©', 0xE4: '™', 0xE5: '∑',
    0xF1: '〉', 0xF2: '∫',
  };
  const WINGDINGS = {
    0x21: '✏', 0x22: '✂', 0x23: '✁', 0x28: '☎', 0x29: '✆', 0x2A: '✉', 0x36: '⌛', 0x37: '⌨', 0x3E: '✇', 0x3F: '✍',
    0x41: '✌', 0x45: '☜', 0x46: '☞', 0x47: '☝', 0x48: '☟', 0x4A: '☺', 0x4C: '☹', 0x4E: '☠', 0x52: '☼', 0x54: '❄',
    0x56: '✞', 0x58: '✠', 0x59: '✡', 0x5A: '☪', 0x5B: '☯', 0x5D: '☸', 0x6C: '●', 0x6D: '❍', 0x6E: '■', 0x6F: '□',
    0x70: '◻', 0x71: '❑', 0x72: '❒', 0x73: '⬧', 0x74: '⧫', 0x75: '◆', 0x76: '❖', 0x77: '⬥', 0x78: '⌧', 0x7A: '⌘',
    0x7B: '❀', 0x7C: '✿', 0x7D: '❝', 0x7E: '❞', 0x9E: '·', 0x9F: '•', 0xA0: '▪', 0xA1: '○', 0xA2: '⭕', 0xA4: '◉',
    0xA5: '◎', 0xA7: '▪', 0xA8: '◻', 0xAA: '✦', 0xAB: '★', 0xAC: '✶', 0xAD: '✴', 0xAE: '✹', 0xAF: '✵', 0xD5: '⌫',
    0xD6: '⌦', 0xD8: '➢', 0xDF: '⇦', 0xE0: '⇨', 0xE1: '⇧', 0xE2: '⇩', 0xE8: '➔', 0xEF: '⇦', 0xF0: '⇨', 0xF1: '⇧',
    0xF2: '⇩', 0xFB: '✗', 0xFC: '✓', 0xFD: '☒', 0xFE: '☑',
  };
  for (let i = 0; i < 10; i++) { WINGDINGS[0x81 + i] = String.fromCharCode(0x2460 + i); WINGDINGS[0x8C + i] = String.fromCharCode(0x2776 + i); }
  function symbolKind(font) {
    if (!font) return 0;
    const f = font.toLowerCase();
    if (f === 'symbol' || f.startsWith('symbol ')) return 1;
    if (f === 'wingdings' || f === 'wingdings 1') return 2;
    if (f.startsWith('wingdings') || f.startsWith('webdings') || f.startsWith('zapf dingbats')) return 3;
    return 0;
  }
  function symbolToUnicode(code, font) {
    const kind = symbolKind(font);
    const c = code >= 0xF000 && code <= 0xF0FF ? code - 0xF000 : code;
    if (kind === 1 && c < 0x100) {
      if (c >= 0x41 && c <= 0x5A) return GREEK_UP[c - 0x41];
      if (c >= 0x61 && c <= 0x7A) return GREEK_LO[c - 0x61];
      return SYMBOL[c] || (c >= 0x20 && c < 0x7F ? String.fromCharCode(c) : '•');
    }
    if (kind === 2 && c < 0x100) return WINGDINGS[c] || '•';
    if (kind === 3 && c < 0x100) return '•';
    if (code === 0xF0B7) return '•';
    if (code === 0xF0A7) return '▪';
    if (code === 0xF0D8) return '➢';
    if (code === 0xF0FC) return '✓';
    if (code >= 0xF000 && code <= 0xF0FF) return c >= 0x20 ? String.fromCharCode(c) : '';
    try { return String.fromCodePoint(code); } catch (e) { return ''; }
  }
  // map the characters of a run set in a symbol font
  function mapSymbolText(s, font) {
    let out = '';
    for (const ch of s) out += symbolToUnicode(ch.codePointAt(0), font);
    return out;
  }
  function bulletText(text, font) {
    if (!text) return '';
    const f = (font || '').toLowerCase();
    if (text === 'o' && f.startsWith('courier')) return '◦';
    if (symbolKind(font)) return mapSymbolText(text, font);
    let out = '';
    for (const ch of text) { const c = ch.codePointAt(0); out += c >= 0xF000 && c <= 0xF0FF ? symbolToUnicode(c, font) : ch; }
    return out;
  }

  // ---------- number formats ----------
  function roman(n) {
    if (n <= 0 || n >= 4000) return String(n);
    const v = [1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1], s = ['M', 'CM', 'D', 'CD', 'C', 'XC', 'L', 'XL', 'X', 'IX', 'V', 'IV', 'I'];
    let out = ''; for (let i = 0; i < v.length; i++) while (n >= v[i]) { out += s[i]; n -= v[i]; }
    return out;
  }
  function letters(n) {
    if (n <= 0) return String(n);
    return String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.min(Math.floor((n - 1) / 26) + 1, 30));
  }
  const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
    'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
  function cardinal(n) {
    if (n < 0 || n > 999999) return String(n);
    if (n < 20) return ONES[n];
    if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : '');
    if (n < 1000) return ONES[Math.floor(n / 100)] + ' hundred' + (n % 100 ? ' ' + cardinal(n % 100) : '');
    return cardinal(Math.floor(n / 1000)) + ' thousand' + (n % 1000 ? ' ' + cardinal(n % 1000) : '');
  }
  function ordinalWord(n) {
    const c = cardinal(n);
    const irregular = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };
    const m = /([a-z]+)$/.exec(c); if (!m) return c;
    const w = m[1];
    const ow = irregular[w] || (w.endsWith('y') ? w.slice(0, -1) + 'ieth' : w + 'th');
    return c.slice(0, c.length - w.length) + ow;
  }
  const ordSuffix = (n) => { const t = n % 100; if (t >= 11 && t <= 13) return 'th'; return ['th', 'st', 'nd', 'rd'][n % 10] || 'th'; };
  const digitsFrom = (n, zero) => String(n).replace(/[0-9]/g, (d) => String.fromCharCode(zero + +d));
  const CJK_DIGITS = '〇一二三四五六七八九';
  function cjkCounting(n) {   // 1..9999 as 一, 十, 二十一, 百五 ...
    if (n <= 0 || n > 9999) return String(n);
    let out = '';
    const units = [[1000, '千'], [100, '百'], [10, '十']];
    for (const [v, ch] of units) { const d = Math.floor(n / v) % 10; if (d) out += (d > 1 || v === 1000 ? CJK_DIGITS[d] : '') + ch; }
    if (n % 10) out += CJK_DIGITS[n % 10];
    return out;
  }
  const cap1 = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  function formatNumber(n, fmt) {
    n = Math.floor(+n || 0);
    switch (fmt) {
      case 'decimal': case undefined: case null: case '': return String(n);
      case 'decimalZero': return n >= 0 && n < 10 ? '0' + n : String(n);
      case 'lowerLetter': return letters(n);
      case 'upperLetter': return letters(n).toUpperCase();
      case 'lowerRoman': return roman(n).toLowerCase();
      case 'upperRoman': return roman(n);
      case 'ordinal': return n + ordSuffix(n);
      case 'cardinalText': return cap1(cardinal(n));
      case 'ordinalText': return cap1(ordinalWord(n));
      case 'decimalEnclosedCircle': case 'decimalEnclosedCircleChinese': return n >= 1 && n <= 20 ? String.fromCharCode(0x2460 + n - 1) : String(n);
      case 'decimalEnclosedParen': return n >= 1 && n <= 20 ? String.fromCharCode(0x2474 + n - 1) : '(' + n + ')';
      case 'decimalEnclosedFullstop': return n >= 1 && n <= 20 ? String.fromCharCode(0x2488 + n - 1) : n + '.';
      case 'decimalFullWidth': case 'decimalFullWidth2': return String(n).replace(/[0-9]/g, (d) => String.fromCharCode(0xFF10 + +d));
      case 'hindiNumbers': return digitsFrom(n, 0x0966);
      case 'thaiNumbers': return digitsFrom(n, 0x0E50);
      case 'ideographDigital': return String(n).replace(/[0-9]/g, (d) => CJK_DIGITS[+d]);
      case 'japaneseCounting': case 'chineseCounting': case 'chineseCountingThousand': case 'taiwaneseCounting': case 'koreanCounting': return cjkCounting(n);
      case 'ideographTraditional': return n >= 1 && n <= 10 ? '甲乙丙丁戊己庚辛壬癸'[n - 1] : String(n);
      case 'ideographZodiac': return n >= 1 && n <= 12 ? '子丑寅卯辰巳午未申酉戌亥'[n - 1] : String(n);
      case 'hex': return n.toString(16).toUpperCase();
      case 'numberInDash': return '- ' + n + ' -';
      case 'chicago': return ['*', '†', '‡', '§'][(Math.max(n, 1) - 1) % 4].repeat(Math.min(Math.floor((Math.max(n, 1) - 1) / 4) + 1, 10));
      case 'none': case 'bullet': return '';
      default: return String(n);
    }
  }

  // ---------- image header sniffing ----------
  function imageSize(b) {
    if (!b || b.length < 24) return null;
    const be16 = (p) => (b[p] << 8) | b[p + 1], be32 = (p) => ((b[p] << 24) >>> 0) + (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3];
    const le16 = (p) => b[p] | (b[p + 1] << 8), le32 = (p) => (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24));
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
      const out = { width: be32(16), height: be32(20), dpiX: 96, dpiY: 96 };
      let p = 8;
      for (let guard = 0; p + 12 <= b.length && guard < 10000; guard++) {
        const len = be32(p), type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
        if (type === 'pHYs' && len >= 9 && b[p + 16] === 1) {
          const x = be32(p + 8) * 0.0254, y = be32(p + 12) * 0.0254;
          if (x > 10 && y > 10) { out.dpiX = x; out.dpiY = y; }
        }
        if (type === 'IDAT' || type === 'IEND') break;
        p += 12 + len;
      }
      return out;
    }
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return { width: le16(6), height: le16(8), dpiX: 96, dpiY: 96 };
    if (b[0] === 0x42 && b[1] === 0x4d) {
      const out = { width: Math.abs(le32(18)), height: Math.abs(le32(22)), dpiX: 96, dpiY: 96 };
      if (b.length >= 46) { const x = le32(38) * 0.0254, y = le32(42) * 0.0254; if (x > 10 && y > 10) { out.dpiX = x; out.dpiY = y; } }
      return out;
    }
    if (b[0] === 0xff && b[1] === 0xd8) {
      let p = 2, dpiX = 96, dpiY = 96;
      for (let guard = 0; p + 9 < b.length && guard < 100000; guard++) {
        if (b[p] !== 0xff) { p++; continue; }
        const m = b[p + 1];
        if (m === 0xff) { p++; continue; }
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { p += 2; continue; }
        const len = be16(p + 2);
        if (m === 0xe0 && len >= 14 && b[p + 4] === 0x4a && b[p + 5] === 0x46) {   // JFIF density
          const unit = b[p + 11], x = be16(p + 12), y = be16(p + 14);
          if (unit === 1 && x > 10 && y > 10) { dpiX = x; dpiY = y; } else if (unit === 2 && x > 4 && y > 4) { dpiX = x * 2.54; dpiY = y * 2.54; }
        }
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { width: be16(p + 7), height: be16(p + 5), dpiX, dpiY };
        if (m === 0xda || m === 0xd9) break;
        p += 2 + len;
      }
    }
    return null;
  }

  // ---------- property parsing (pPr / rPr / borders / shading) ----------
  const THEME_COLOR = { dark1: 'dk1', light1: 'lt1', dark2: 'dk2', light2: 'lt2', text1: 'dk1', background1: 'lt1', text2: 'dk2',
    background2: 'lt2', hyperlink: 'hlink', followedHyperlink: 'folHlink' };
  function themeColor(name, tint, shade, R) {
    if (!name || !R || !R.theme) return null;
    const c = R.theme.colors[THEME_COLOR[name] || name];
    if (!c) return null;
    return tintShade(c, tint != null ? parseInt(tint, 16) : null, shade != null ? parseInt(shade, 16) : null);
  }
  function colorOf(n, attr, R) {   // w:color / border colour: explicit hex first, then theme colour; 'auto' -> null
    const v = av(n, attr);
    if (v && v !== 'auto') { const c = hex(v); if (c) return c; }
    const t = av(n, 'w:themeColor');
    if (t) return themeColor(t, av(n, 'w:themeTint'), av(n, 'w:themeShade'), R);
    return null;
  }
  function jcAlign(v) {
    switch (v) {
      case 'center': return 'center';
      case 'right': case 'end': return 'right';
      case 'both': case 'distribute': case 'justify': case 'mediumKashida': case 'highKashida': case 'lowKashida': case 'thaiDistribute': return 'justify';
      default: return 'left';
    }
  }
  const BORDER_SIDE = { 'w:top': 'top', 'w:left': 'left', 'w:start': 'left', 'w:bottom': 'bottom', 'w:right': 'right', 'w:end': 'right',
    'w:between': 'between', 'w:bar': 'bar', 'w:insideH': 'insideH', 'w:insideV': 'insideV' };
  function parseBorder(c, R) {
    const v = av(c, 'w:val');
    if (!v || v === 'nil' || v === 'none') return null;
    const sz = num(av(c, 'w:sz'));
    const width = sz != null && sz > 0 ? Math.min(sz / 8, 12) : 0.5;
    return { style: v, width: round2(Math.max(width, 0.25)), color: colorOf(c, 'w:color', R) || [0, 0, 0], space: num(av(c, 'w:space')) || 0 };
  }
  function parseBorders(n, R) {
    const o = {};
    for (const c of n.children) {
      if (typeof c === 'string') continue;
      const k = BORDER_SIDE[c.name]; if (k) o[k] = parseBorder(c, R);
    }
    return o;
  }
  function parseShd(c, R) {
    const val = av(c, 'w:val') || 'clear';
    if (val === 'nil') return null;
    let fill = hex(av(c, 'w:fill'));
    if (!fill && av(c, 'w:themeFill')) fill = themeColor(av(c, 'w:themeFill'), av(c, 'w:themeFillTint'), av(c, 'w:themeFillShade'), R);
    if (val === 'clear') return fill;
    const fg = colorOf(c, 'w:color', R);
    if (val === 'solid') return fg || [0, 0, 0];
    const m = /^pct(\d+)$/.exec(val);
    if (m) {
      const p = Math.min(+m[1], 100) / 100, bg = fill || [1, 1, 1], f = fg || [0, 0, 0];
      return [bg[0] * (1 - p) + f[0] * p, bg[1] * (1 - p) + f[1] * p, bg[2] * (1 - p) + f[2] * p];
    }
    return fill;
  }
  function parseTabs(n) {
    const out = [];
    for (const t of kids(n, 'w:tab')) out.push({ pos: twip(av(t, 'w:pos')) || 0, align: av(t, 'w:val') || 'left', leader: av(t, 'w:leader') || 'none' });
    return out;
  }
  function mergeTabs(base, add) {
    if (!base || !base.length) return add.filter((t) => t.align !== 'clear');
    const out = base.slice();
    for (const t of add) {
      const i = out.findIndex((x) => Math.abs(x.pos - t.pos) < 0.5);
      if (t.align === 'clear') { if (i >= 0) out.splice(i, 1); continue; }
      if (i >= 0) out[i] = t; else out.push(t);
    }
    return out.sort((a, b) => a.pos - b.pos);
  }
  const ONOFF_ATTR = (v) => v != null && !(v === '0' || v === 'false' || v === 'off');
  function parsePPr(n, R) {
    const d = {};
    for (const c of n.children) {
      if (typeof c === 'string') continue;
      switch (c.name) {
        case 'w:pStyle': d.styleId = wval(c); break;
        case 'w:keepNext': d.keepNext = onOff(c); break;
        case 'w:keepLines': d.keepLines = onOff(c); break;
        case 'w:pageBreakBefore': d.pageBreakBefore = onOff(c); break;
        case 'w:numPr': {
          const il = kid(c, 'w:ilvl'), ni = kid(c, 'w:numId');
          if (ni) d.numId = wval(ni);
          if (il) d.ilvl = Math.max(0, Math.min(8, num(wval(il)) || 0));
          break;
        }
        case 'w:pBdr': d.borders = parseBorders(c, R); break;
        case 'w:shd': d.shading = parseShd(c, R); break;
        case 'w:tabs': d.tabs = parseTabs(c); break;
        case 'w:spacing': {
          const a = c.attrs;
          if (a['w:before'] != null) { const v = twip(a['w:before']); if (v != null) d.before = v; }
          if (a['w:after'] != null) { const v = twip(a['w:after']); if (v != null) d.after = v; }
          if (a['w:beforeLines'] != null) { const v = num(a['w:beforeLines']); if (v != null) d.before = v * 0.12; }
          if (a['w:afterLines'] != null) { const v = num(a['w:afterLines']); if (v != null) d.after = v * 0.12; }
          if (a['w:beforeAutospacing'] != null) d.beforeAuto = ONOFF_ATTR(a['w:beforeAutospacing']);
          if (a['w:afterAutospacing'] != null) d.afterAuto = ONOFF_ATTR(a['w:afterAutospacing']);
          if (a['w:line'] != null) {
            const rule = a['w:lineRule'] === 'exact' || a['w:lineRule'] === 'atLeast' ? a['w:lineRule'] : 'auto';
            const v = rule === 'auto' ? num(a['w:line']) : twip(a['w:line']);
            if (v != null && v > 0) { d.line = v; d.lineRule = rule; }
          }
          break;
        }
        case 'w:ind': {
          const a = c.attrs;
          const L = a['w:left'] != null ? a['w:left'] : a['w:start'], Rt = a['w:right'] != null ? a['w:right'] : a['w:end'];
          if (L != null) { const v = twip(L); if (v != null) d.indLeft = v; }
          if (Rt != null) { const v = twip(Rt); if (v != null) d.indRight = v; }
          // w:first-line is the WordprocessingML 2003 spelling still written by macOS TextEdit
          const fl = a['w:firstLine'] != null ? a['w:firstLine'] : a['w:first-line'];
          if (a['w:hanging'] != null) { const v = twip(a['w:hanging']); if (v != null) { d.hanging = v; d.firstLine = 0; } }
          else if (fl != null) { const v = twip(fl); if (v != null) { d.firstLine = Math.max(0, v); d.hanging = Math.max(0, -v); } }
          break;
        }
        case 'w:contextualSpacing': d.contextual = onOff(c); break;
        case 'w:jc': d.align = jcAlign(wval(c)); break;
        case 'w:outlineLvl': { const v = num(wval(c)); if (v != null) d.outline = v; break; }
        case 'w:bidi': d.bidi = onOff(c); break;
        case 'w:rPr': d.markR = c; break;
        case 'w:sectPr': d.sectPr = c; break;
        case 'w:framePr': d.frame = true; d.dropCap = av(c, 'w:dropCap'); break;
        default: break;
      }
    }
    return d;
  }
  function mergeP(base, d) {
    const o = Object.assign({}, base);
    for (const k in d) {
      const v = d[k];
      if (v === undefined || k === 'markR' || k === 'sectPr' || k === 'styleId') continue;
      if (k === 'borders') o.borders = Object.assign({}, base.borders, v);
      else if (k === 'tabs') o.tabs = mergeTabs(base.tabs, v);
      else o[k] = v;
    }
    return o;
  }
  const THEME_FONT = { majorAscii: 'major', majorHAnsi: 'major', majorEastAsia: 'majorEA', majorBidi: 'majorCS',
    minorAscii: 'minor', minorHAnsi: 'minor', minorEastAsia: 'minorEA', minorBidi: 'minorCS' };
  function rFont(a, themeAttr, plainAttr, R) {
    const t = a[themeAttr];
    if (t && R && R.theme) { const f = R.theme[THEME_FONT[t]]; if (f) return f; }
    const p = a[plainAttr];
    return p || null;
  }
  function parseRPr(n, R) {
    const d = {};
    for (const c of n.children) {
      if (typeof c === 'string') continue;
      switch (c.name) {
        case 'w:rStyle': d.styleId = wval(c); break;
        case 'w:rFonts': {
          const a = c.attrs;
          const latin = rFont(a, 'w:asciiTheme', 'w:ascii', R) || rFont(a, 'w:hAnsiTheme', 'w:hAnsi', R);
          if (latin) d.font = latin;
          const ea = rFont(a, 'w:eastAsiaTheme', 'w:eastAsia', R); if (ea) d.fontEA = ea;
          const cs = rFont(a, 'w:cstheme', 'w:cs', R); if (cs) d.fontCS = cs;
          break;
        }
        case 'w:b': d.bold = onOff(c); break;
        case 'w:bCs': d.boldCs = onOff(c); break;
        case 'w:i': d.italic = onOff(c); break;
        case 'w:iCs': d.italicCs = onOff(c); break;
        case 'w:caps': d.caps = onOff(c); break;
        case 'w:smallCaps': d.smallCaps = onOff(c); break;
        case 'w:strike': d.strike = onOff(c); break;
        case 'w:dstrike': d.dstrike = onOff(c); break;
        case 'w:vanish': d.vanish = onOff(c); break;
        case 'w:specVanish': d.specVanish = onOff(c); break;
        case 'w:color': {
          const v = av(c, 'w:val');
          if (v === 'auto' && !av(c, 'w:themeColor')) d.color = null;
          else { const col = colorOf(c, 'w:val', R); if (col) d.color = col; else if (v === 'auto') d.color = null; }
          break;
        }
        case 'w:sz': { const v = measure(wval(c), 2); if (v) d.size = v; break; }
        case 'w:szCs': case 'w:sz-cs': { const v = measure(wval(c), 2); if (v) d.sizeCs = v; break; }
        case 'w:highlight': { const v = wval(c); d.highlight = v && v !== 'none' ? hex(HIGHLIGHT[v] || v) : null; break; }
        case 'w:u': d.u = wval(c) || 'single'; break;
        case 'w:shd': d.shade = parseShd(c, R); break;
        case 'w:vertAlign': { const v = wval(c); d.vertAlign = v === 'superscript' || v === 'subscript' ? v : null; break; }
        case 'w:rtl': d.rtl = onOff(c); break;
        case 'w:cs': d.cs = onOff(c); break;
        default: break;
      }
    }
    return d;
  }
  function mergeR(base, d) {
    const o = Object.assign({}, base);
    for (const k in d) { const v = d[k]; if (v !== undefined && k !== 'styleId') o[k] = v; }
    return o;
  }
  // character styles toggle (XOR) the on/off properties set by the paragraph level (ECMA-376 17.7.3)
  const TOGGLES = new Set(['bold', 'italic', 'caps', 'smallCaps', 'strike', 'dstrike', 'vanish', 'boldCs', 'italicCs']);
  function applyCharStyle(base, cs) {
    const o = Object.assign({}, base);
    for (const k in cs) {
      const v = cs[k];
      if (v === undefined || k === 'styleId') continue;
      if (TOGGLES.has(k)) { if (v) o[k] = !base[k]; } else o[k] = v;
    }
    return o;
  }

  // ---------- theme ----------
  function loadTheme(x) {
    const th = { major: null, minor: null, majorEA: null, minorEA: null, majorCS: null, minorCS: null, colors: {} };
    if (!x) return th;
    const fs = findDeep(x, 'a:fontScheme');
    if (fs) {
      for (const [k, tag] of [['major', 'a:majorFont'], ['minor', 'a:minorFont']]) {
        const f = kid(fs, tag); if (!f) continue;
        th[k] = av(kid(f, 'a:latin'), 'typeface') || null;
        th[k + 'EA'] = av(kid(f, 'a:ea'), 'typeface') || null;
        th[k + 'CS'] = av(kid(f, 'a:cs'), 'typeface') || null;
      }
    }
    const cs = findDeep(x, 'a:clrScheme');
    if (cs) {
      for (const c of kids(cs)) {
        const name = c.name.slice(c.name.indexOf(':') + 1);
        const s = kid(c, 'a:srgbClr'), sys = kid(c, 'a:sysClr');
        const v = s ? av(s, 'val') : sys ? (av(sys, 'lastClr') || (av(sys, 'val') === 'window' ? 'FFFFFF' : '000000')) : null;
        const col = hex(v); if (col) th.colors[name] = col;
      }
    }
    return th;
  }

  // ---------- styles ----------
  function loadStyles(x, R) {
    const S = { byId: new Map(), byName: new Map(), defP: {}, defR: {}, defaultPara: null, defaultChar: null, defaultTable: null,
      cP: new Map(), cR: new Map(), cT: new Map(), cH: new Map() };
    const root = x && (kid(x, 'w:styles') || null);
    if (!root) return S;
    const dd = kid(root, 'w:docDefaults');
    if (dd) {
      const rp = kid(kid(dd, 'w:rPrDefault'), 'w:rPr'); if (rp) S.defR = parseRPr(rp, R);
      const pp = kid(kid(dd, 'w:pPrDefault'), 'w:pPr'); if (pp) S.defP = mergeP({}, parsePPr(pp, R));
    }
    for (const s of kids(root, 'w:style')) {
      const id = av(s, 'w:styleId'); if (id == null || S.byId.has(id)) continue;
      const type = av(s, 'w:type') || 'paragraph';
      const st = { id, type, name: wval(kid(s, 'w:name')) || id, basedOn: wval(kid(s, 'w:basedOn')), isDefault: ONOFF_ATTR(av(s, 'w:default')), node: s };
      S.byId.set(id, st);
      if (!S.byName.has(st.name.toLowerCase())) S.byName.set(st.name.toLowerCase(), id);
      if (st.isDefault) {
        if (type === 'paragraph' && !S.defaultPara) S.defaultPara = id;
        else if (type === 'character' && !S.defaultChar) S.defaultChar = id;
        else if (type === 'table' && !S.defaultTable) S.defaultTable = id;
      }
    }
    if (!S.defaultPara && S.byId.has('Normal')) S.defaultPara = 'Normal';
    return S;
  }
  function styleChain(S, id) {
    const chain = [], seen = new Set();
    let cur = id;
    while (cur != null && !seen.has(cur) && chain.length < 32) {
      const st = S.byId.get(cur); if (!st) break;
      seen.add(cur); chain.unshift(st); cur = st.basedOn;
    }
    return chain;
  }
  function styleP(S, id, R) {
    if (id == null) return {};
    let p = S.cP.get(id); if (p) return p;
    p = {};
    for (const st of styleChain(S, id)) { const pp = kid(st.node, 'w:pPr'); if (pp) p = mergeP(p, parsePPr(pp, R)); }
    // numPr inside a style: keep numId / ilvl as resolved by the chain
    S.cP.set(id, p); return p;
  }
  function styleR(S, id, R) {
    if (id == null) return {};
    let r = S.cR.get(id); if (r) return r;
    r = {};
    for (const st of styleChain(S, id)) { const rp = kid(st.node, 'w:rPr'); if (rp) r = mergeR(r, parseRPr(rp, R)); }
    S.cR.set(id, r); return r;
  }
  // heading level of a paragraph style: outlineLvl through the chain, else 'heading N' / 'Title' names
  function styleHeading(S, id, R) {
    if (id == null) return 0;
    if (S.cH.has(id)) return S.cH.get(id);
    let h = 0;
    const p = styleP(S, id, R);
    if (p.outline != null && p.outline >= 0 && p.outline < 9) h = Math.min(6, p.outline + 1);
    else {
      for (const st of styleChain(S, id).reverse()) {
        const nm = st.name.toLowerCase(), m = /^heading\s*([1-9])$/.exec(nm) || /^heading([1-9])$/i.exec(st.id);
        if (m) { h = Math.min(6, +m[1]); break; }
        if (nm === 'title' || st.id === 'Title') { h = 1; break; }
      }
    }
    S.cH.set(id, h); return h;
  }
  // table style conditions are applied in this order (later wins): wholeTable, band1Vert/band2Vert, band1Horz/band2Horz,
  // firstCol, lastCol, firstRow, lastRow, nwCell, neCell, swCell, seCell (see table() below)
  function parseTblPr(n, R) {
    const o = {};
    if (!n) return o;
    for (const c of n.children) {
      if (typeof c === 'string') continue;
      switch (c.name) {
        case 'w:tblStyle': o.styleId = wval(c); break;
        case 'w:tblBorders': o.borders = parseBorders(c, R); break;
        case 'w:shd': o.shading = parseShd(c, R); break;
        case 'w:jc': { const v = wval(c); o.align = v === 'center' ? 'center' : (v === 'right' || v === 'end') ? 'right' : 'left'; break; }
        case 'w:tblInd': { const t = av(c, 'w:type'); if (!t || t === 'dxa') { const v = twip(av(c, 'w:w')); if (v != null) o.indent = v; } break; }
        case 'w:tblW': o.width = widthOf(c); break;
        case 'w:tblCellMar': o.cellMar = parseMargins(c); break;
        case 'w:tblLook': o.look = parseLook(c); break;
        case 'w:tblStyleRowBandSize': o.rowBand = Math.max(1, num(wval(c)) || 1); break;
        case 'w:tblStyleColBandSize': o.colBand = Math.max(1, num(wval(c)) || 1); break;
        case 'w:tblLayout': o.layout = av(c, 'w:type'); break;
        default: break;
      }
    }
    return o;
  }
  function widthOf(c) {   // tblW / tcW -> {pt} | {pct} | null
    const t = av(c, 'w:type') || 'dxa', w = av(c, 'w:w');
    if (t === 'dxa') { const v = twip(w); return v != null && v > 0 ? { pt: v } : null; }
    if (t === 'pct') { if (w && /%$/.test(w)) return { pct: parseFloat(w) / 100 }; const v = num(w); return v != null && v > 0 ? { pct: v / 5000 } : null; }
    return null;
  }
  function parseMargins(c) {
    const o = {};
    for (const k of kids(c)) {
      const side = BORDER_SIDE[k.name]; if (!side) continue;
      const t = av(k, 'w:type'); if (t && t !== 'dxa') continue;
      const v = twip(av(k, 'w:w')); if (v != null) o[side] = v;
    }
    return o;
  }
  function parseLook(c) {
    const a = c.attrs, v = parseInt(a['w:val'] || '0', 16) || 0;
    const flag = (name, bit, def) => a[name] != null ? ONOFF_ATTR(a[name]) : (a['w:val'] != null ? !!(v & bit) : def);
    return { firstRow: flag('w:firstRow', 0x20, true), lastRow: flag('w:lastRow', 0x40, false), firstCol: flag('w:firstColumn', 0x80, true),
      lastCol: flag('w:lastColumn', 0x100, false), noHBand: flag('w:noHBand', 0x200, false), noVBand: flag('w:noVBand', 0x400, true) };
  }
  function parseTcPr(n, R) {
    const o = {};
    if (!n) return o;
    for (const c of n.children) {
      if (typeof c === 'string') continue;
      switch (c.name) {
        case 'w:tcW': o.width = widthOf(c); break;
        case 'w:gridSpan': o.gridSpan = Math.max(1, Math.min(1000, num(wval(c)) || 1)); break;
        case 'w:vMerge': o.vMerge = wval(c) === 'restart' ? 'restart' : 'continue'; break;
        case 'w:hMerge': o.hMerge = wval(c) === 'restart' ? 'restart' : 'continue'; break;
        case 'w:tcBorders': o.borders = parseBorders(c, R); break;
        case 'w:shd': o.shading = parseShd(c, R); break;
        case 'w:vAlign': { const v = wval(c); o.vAlign = v === 'center' ? 'middle' : v === 'bottom' ? 'bottom' : 'top'; break; }
        case 'w:tcMar': o.margins = parseMargins(c); break;
        case 'w:noWrap': o.noWrap = onOff(c); break;
        case 'w:textDirection': o.textDirection = wval(c); break;
        default: break;
      }
    }
    return o;
  }
  function mergeT(base, d) {   // table-style part merge: borders per side, everything else replaced
    const o = Object.assign({}, base);
    for (const k in d) {
      if (d[k] === undefined) continue;
      if (k === 'borders') o.borders = Object.assign({}, base.borders, d.borders);
      else if (k === 'cellMar') o.cellMar = Object.assign({}, base.cellMar, d.cellMar);
      else o[k] = d[k];
    }
    return o;
  }
  function tableStyle(S, id, R) {
    if (id == null) return null;
    if (S.cT.has(id)) return S.cT.get(id);
    const ts = { tbl: {}, tc: {}, pP: {}, rP: {}, cond: {} };
    for (const st of styleChain(S, id)) {
      const n = st.node;
      const tp = kid(n, 'w:tblPr'); if (tp) ts.tbl = mergeT(ts.tbl, parseTblPr(tp, R));
      const cp = kid(n, 'w:tcPr'); if (cp) ts.tc = mergeT(ts.tc, parseTcPr(cp, R));
      const pp = kid(n, 'w:pPr'); if (pp) ts.pP = mergeP(ts.pP, parsePPr(pp, R));
      const rp = kid(n, 'w:rPr'); if (rp) ts.rP = mergeR(ts.rP, parseRPr(rp, R));
      for (const sp of kids(n, 'w:tblStylePr')) {
        const type = av(sp, 'w:type'); if (!type) continue;
        const c = ts.cond[type] || (ts.cond[type] = { tbl: {}, tc: {}, pP: {}, rP: {} });
        const a = kid(sp, 'w:tblPr'); if (a) c.tbl = mergeT(c.tbl, parseTblPr(a, R));
        const b = kid(sp, 'w:tcPr'); if (b) c.tc = mergeT(c.tc, parseTcPr(b, R));
        const p = kid(sp, 'w:pPr'); if (p) c.pP = mergeP(c.pP, parsePPr(p, R));
        const r = kid(sp, 'w:rPr'); if (r) c.rP = mergeR(c.rP, parseRPr(r, R));
      }
    }
    S.cT.set(id, ts); return ts;
  }

  // ---------- numbering ----------
  function parseLvl(l, R) {
    const rp = kid(l, 'w:rPr'), pp = kid(l, 'w:pPr');
    let fmtNode = kid(l, 'w:numFmt');
    if (!fmtNode) {   // Word 2010+ custom formats: mc:AlternateContent with a plain numFmt in the Fallback
      const ac = kid(l, 'mc:AlternateContent');
      if (ac) fmtNode = kid(chooseAC(ac), 'w:numFmt') || kid(kid(ac, 'mc:Fallback'), 'w:numFmt');
    }
    let fmt = wval(fmtNode) || 'decimal', pad = 0;
    if (fmt === 'custom') { const f = av(fmtNode, 'w:format') || ''; const m = /^(0+)1\b/.exec(f); pad = m ? m[1].length + 1 : 0; fmt = 'decimal'; }
    const st = kid(l, 'w:start'), lt = kid(l, 'w:lvlText'), rs = kid(l, 'w:lvlRestart');
    const rP = rp ? parseRPr(rp, R) : {};
    return {
      start: st ? (num(wval(st)) ?? 0) : 0, fmt, pad,
      text: lt ? (wval(lt) ?? '') : null,
      restart: rs ? num(wval(rs)) : null,
      isLgl: !!kid(l, 'w:isLgl') && onOff(kid(l, 'w:isLgl')),
      suff: wval(kid(l, 'w:suff')) || 'tab',
      pP: pp ? parsePPr(pp, R) : {}, rP, font: rP.font || null,
      pic: !!kid(l, 'w:lvlPicBulletId'),
    };
  }
  function loadNumbering(x, R) {
    const N = { abs: new Map(), nums: new Map(), state: new Map() };
    const root = x && kid(x, 'w:numbering');
    if (!root) return N;
    for (const a of kids(root, 'w:abstractNum')) {
      const id = av(a, 'w:abstractNumId'); if (id == null) continue;
      const levels = [];
      for (const l of kids(a, 'w:lvl')) {
        const il = num(av(l, 'w:ilvl')); if (il == null || il < 0 || il > 8) continue;
        try { levels[il] = parseLvl(l, R); } catch (e) { R.warn('numbering level skipped: ' + e.message); }
      }
      N.abs.set(id, { id, levels, numStyleLink: wval(kid(a, 'w:numStyleLink')) });
    }
    for (const n of kids(root, 'w:num')) {
      const id = av(n, 'w:numId'); if (id == null) continue;
      const ov = new Map();
      for (const o of kids(n, 'w:lvlOverride')) {
        const il = num(av(o, 'w:ilvl')); if (il == null || il < 0 || il > 8) continue;
        const so = kid(o, 'w:startOverride'), lv = kid(o, 'w:lvl');
        let lvl = null; try { lvl = lv ? parseLvl(lv, R) : null; } catch (e) { lvl = null; }
        ov.set(il, { start: so ? num(wval(so)) : (lvl && kid(lv, 'w:start') ? lvl.start : null), lvl });
      }
      N.nums.set(id, { id, absId: wval(kid(n, 'w:abstractNumId')), ov });
    }
    return N;
  }

  // ---------- reader ----------
  const EMPTY = Object.freeze({});
  function decodeText(raw, O) {
    if (raw.length >= 2 && ((raw[0] === 0xff && raw[1] === 0xfe) || (raw[0] === 0xfe && raw[1] === 0xff))) {
      const le = raw[0] === 0xff; let s = '';
      for (let i = 2; i + 1 < raw.length; i += 2) s += String.fromCharCode(le ? raw[i] | (raw[i + 1] << 8) : (raw[i] << 8) | raw[i + 1]);
      return s.replace(/^(<\?xml[^>]*?)encoding\s*=\s*["'][^"']*["']/, '$1');
    }
    return O.utf8(raw);
  }
  function makeRun(text, rp, link) {
    const cs = rp.rtl || rp.cs;
    const run = {
      text, bold: !!(cs && rp.boldCs !== undefined ? rp.boldCs : rp.bold), italic: !!(cs && rp.italicCs !== undefined ? rp.italicCs : rp.italic),
      underline: !!rp.u && rp.u !== 'none', strike: !!(rp.strike || rp.dstrike), size: (cs && rp.sizeCs) || rp.size || 10,
      color: rp.color || null, font: rp.font || null, highlight: rp.highlight || rp.shade || null,
      vertAlign: rp.vertAlign || null, caps: !!rp.caps, link: link || null,
    };
    if (rp.smallCaps) run.smallCaps = true;
    if (run.underline && rp.u !== 'single') run.underlineStyle = rp.u;
    if (rp.dstrike) run.doubleStrike = true;
    return run;
  }
  function sameRun(a, b) {
    return a.bold === b.bold && a.italic === b.italic && a.underline === b.underline && a.strike === b.strike && a.size === b.size &&
      sameColor(a.color, b.color) && a.font === b.font && sameColor(a.highlight, b.highlight) && a.vertAlign === b.vertAlign &&
      a.caps === b.caps && a.link === b.link && a.smallCaps === b.smallCaps && a.underlineStyle === b.underlineStyle &&
      a.doubleStrike === b.doubleStrike;
  }
  const plainRun = (r) => r && !r.tab && !r.break && !r.image && !r.note;
  function fieldInfo(instr) {
    const s = (instr || '').trim();
    const m = /^([A-Za-z]+)/.exec(s);
    const kw = m ? m[1].toUpperCase() : '';
    if (kw === 'PAGE') return { kind: 'page' };
    if (kw === 'NUMPAGES' || kw === 'SECTIONPAGES') return { kind: 'pages' };
    if (kw === 'HYPERLINK') {
      const toks = []; const re = /"([^"]*)"|(\S+)/g; let t; re.lastIndex = m[1].length;
      while ((t = re.exec(s)) && toks.length < 50) toks.push({ v: t[1] != null ? t[1] : t[2], q: t[1] != null });
      let url = null, anchor = null;
      for (let i = 0; i < toks.length; i++) {
        const k = toks[i];
        if (!k.q && /^\\[a-zA-Z]$/.test(k.v)) {
          const sw = k.v[1].toLowerCase();
          if (sw === 'l' && toks[i + 1]) { anchor = toks[++i].v; continue; }
          if ((sw === 'o' || sw === 't') && toks[i + 1]) { i++; continue; }
          continue;
        }
        if (url == null) url = k.v;
      }
      const link = (url || '') + (anchor ? '#' + anchor : '');
      return { kind: 'link', link: link || null };
    }
    return { kind: kw.toLowerCase() };
  }
  function parseCss(s) {
    const o = {};
    if (!s) return o;
    for (const part of s.split(';')) {
      const k = part.indexOf(':'); if (k < 0) continue;
      o[part.slice(0, k).trim().toLowerCase()] = part.slice(k + 1).trim();
    }
    return o;
  }
  function cssLen(v) {
    if (!v) return null;
    const m = /^(-?[\d.]+)\s*(pt|in|cm|mm|px|pc|emu)?$/i.exec(v.trim()); if (!m) return null;
    const n = parseFloat(m[1]); const u = (m[2] || 'px').toLowerCase();
    return u === 'px' ? n * 0.75 : u === 'emu' ? n / 12700 : n * UNIT_PT[u === 'pc' ? 'pc' : u];
  }

  function createReader(files, O) {
    const warnList = [], warnCount = new Map();
    const R = {
      theme: null,
      warn(msg) {
        msg = String(msg);
        const n = warnCount.get(msg) || 0; warnCount.set(msg, n + 1);
        if (!n && warnList.length < 200) warnList.push(msg);
      },
      warnings() { return warnList.map((m) => (warnCount.get(m) > 1 ? m + ' (x' + warnCount.get(m) + ')' : m)); },
    };
    let lower = null;
    function getFile(name) {
      if (!name) return null;
      const f = files.get(name); if (f) return f;
      if (!lower) { lower = new Map(); for (const k of files.keys()) lower.set(k.toLowerCase(), k); }
      const k = lower.get(name.toLowerCase());
      return k ? files.get(k) : null;
    }
    const xmlCache = new Map();
    function loadXml(name) {
      if (!name) return null;
      if (xmlCache.has(name)) return xmlCache.get(name);
      let x = null;
      const raw = getFile(name);
      if (raw) {
        try {
          const text = decodeText(raw, O);
          x = O.parseXml(text);
          if (needsNormalize(text)) normalizeTree(x);
        } catch (e) { R.warn('could not parse ' + name + ': ' + e.message); x = null; }
      }
      xmlCache.set(name, x); return x;
    }
    const relCache = new Map();
    function relsOf(part) {
      let r = relCache.get(part);
      if (!r) { try { r = O.rels(files, part); } catch (e) { R.warn('broken relationships for ' + part); r = new Map(); } relCache.set(part, r); }
      return r;
    }
    return { R, getFile, loadXml, relsOf };
  }

  async function read(input) {
    const O = OFF();
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const files = await O.unzip(bytes);
    const { R, getFile, loadXml, relsOf } = createReader(files, O);
    const notDocx = (msg) => { const e = new Error(msg || 'Not a Word document (.docx)'); e.code = 'NOT_DOCX'; return e; };

    // locate the main document part
    let main = null;
    for (const r of relsOf('').values()) if (/\/officeDocument$/.test(r.type) && !r.external && getFile(r.target)) { main = r.target; break; }
    if (!main) {
      const ct = O.contentTypes(files);
      for (const p in ct.overrides) if (/wordprocessingml\.(document|template)\.main\+xml|ms-word\.(document|template)\.macroEnabled/.test(ct.overrides[p] || '')) { main = p.replace(/^\//, ''); break; }
    }
    if (!main && getFile('word/document.xml')) main = 'word/document.xml';
    if (!main || !getFile(main)) {
      if (getFile('xl/workbook.xml')) throw notDocx('This is an Excel workbook, not a Word document');
      if (getFile('ppt/presentation.xml')) throw notDocx('This is a PowerPoint presentation, not a Word document');
      throw notDocx();
    }
    const docX = loadXml(main);
    const docRoot = docX && (kid(docX, 'w:document') || kid(docX, 'w:glossaryDocument'));
    if (!docRoot) throw notDocx();
    const mainRels = relsOf(main);
    const relOf = (rels, tail) => { for (const r of rels.values()) if (!r.external && r.type.endsWith('/' + tail)) return r.target; return null; };
    const partOf = (tail, fallback) => { const t = relOf(mainRels, tail); return t && getFile(t) ? t : (fallback && getFile(fallback) ? fallback : null); };

    R.theme = loadTheme(loadXml(partOf('theme', 'word/theme/theme1.xml')));
    const S = loadStyles(loadXml(partOf('styles', 'word/styles.xml')), R);
    const N = loadNumbering(loadXml(partOf('numbering', 'word/numbering.xml')), R);
    const settings = loadXml(partOf('settings', 'word/settings.xml'));
    const setRoot = settings && kid(settings, 'w:settings');
    const evenOdd = !!(setRoot && kid(setRoot, 'w:evenAndOddHeaders') && onOff(kid(setRoot, 'w:evenAndOddHeaders')));
    const notes = {
      footnote: { part: partOf('footnotes'), order: [], num: new Map(), fmt: 'decimal', start: 1, next: 0 },
      endnote: { part: partOf('endnotes'), order: [], num: new Map(), fmt: 'lowerRoman', start: 1, next: 0 },
    };
    if (setRoot) {
      for (const [type, tag] of [['footnote', 'w:footnotePr'], ['endnote', 'w:endnotePr']]) {
        const pr = kid(setRoot, tag); if (!pr) continue;
        const f = wval(kid(pr, 'w:numFmt')); if (f) notes[type].fmt = f;
        const s = num(wval(kid(pr, 'w:numStart'))); if (s != null) notes[type].start = s;
      }
    }

    // ----- numbering state -----
    function numLevel(numId, ilvl) {
      const nd = N.nums.get(numId); if (!nd) return null;
      let abs = N.abs.get(nd.absId);
      for (let guard = 0; abs && abs.numStyleLink && guard < 8; guard++) {
        const st = S.byId.get(abs.numStyleLink);
        const np = st && kid(kid(st.node, 'w:pPr'), 'w:numPr');
        const nid = np && wval(kid(np, 'w:numId'));
        const n2 = nid != null ? N.nums.get(nid) : null, a2 = n2 ? N.abs.get(n2.absId) : null;
        if (!a2 || a2 === abs) break;
        abs = a2;
      }
      if (!abs) return null;
      const lvlAt = (k) => { const o = nd.ov.get(k); return (o && o.lvl) || abs.levels[k] || null; };
      const lvl = lvlAt(ilvl);
      return lvl ? { abs, nd, lvl, lvlAt, ov: nd.ov.get(ilvl) } : null;
    }
    function listFor(numId, ilvl, L) {
      let st = N.state.get(L.abs.id);
      if (!st) { st = { counts: new Array(9).fill(null), applied: new Set() }; N.state.set(L.abs.id, st); }
      const key = numId + ':' + ilvl;
      let start = L.lvl.start;
      if (L.ov && L.ov.start != null) { start = L.ov.start; if (!st.applied.has(key)) { st.applied.add(key); st.counts[ilvl] = null; } }
      st.counts[ilvl] = st.counts[ilvl] == null ? start : st.counts[ilvl] + 1;
      for (let d = ilvl + 1; d < 9; d++) {
        const Ld = L.lvlAt(d);
        const limit = Ld && Ld.restart != null ? Ld.restart : d;
        if (ilvl < limit) st.counts[d] = null;
      }
      const lvl = L.lvl;
      let marker = '';
      if (lvl.pic) marker = '•';
      else if (lvl.fmt === 'bullet') marker = bulletText(lvl.text || '', lvl.font);
      else if (lvl.text) {
        marker = lvl.text.replace(/%([1-9])/g, (m, k) => {
          const li = +k - 1, Lk = L.lvlAt(li);
          let n = st.counts[li];
          if (n == null) n = Lk ? Lk.start : 1;
          const fmt = lvl.isLgl ? 'decimal' : (Lk ? Lk.fmt : 'decimal');
          let s = formatNumber(n, fmt);
          if (Lk && Lk.pad && fmt === 'decimal') s = s.padStart(Lk.pad, '0');
          return s;
        });
        if (symbolKind(lvl.font)) marker = mapSymbolText(marker, lvl.font);
      }
      return { level: ilvl, format: lvl.fmt, marker, value: st.counts[ilvl], numId, lvlText: lvl.text, suffix: lvl.suff };
    }

    // ----- stories -----
    function story(part, kind) {
      return { part, kind, rels: relsOf(part), fields: [], table: null, pageBreaks: kind === 'body', topLevel: kind === 'body',
        bookmarks: [], noteNumber: null, sectNodes: [], sectBlocks: [], finalSectPr: null };
    }
    const isHF = (ctx) => ctx.kind === 'header' || ctx.kind === 'footer';
    function visibleNow(ctx) { const F = ctx.fields; for (let i = 0; i < F.length; i++) if (F[i].phase === 'instr' || F[i].suppress) return false; return true; }
    function currentLink(st) {
      const F = st.ctx.fields;
      for (let i = F.length - 1; i >= 0; i--) if (F[i].phase === 'result' && F[i].info && F[i].info.kind === 'link' && F[i].info.link) return F[i].info.link;
      return st.link;
    }
    const baseRCache = new Map();
    function runProps(baseR, rPrNode) {
      const d = parseRPr(rPrNode, R);
      let rp = baseR;
      if (d.styleId != null && S.byId.has(d.styleId)) rp = applyCharStyle(rp, styleR(S, d.styleId, R));
      return mergeR(rp, d);
    }
    const symRpCache = new WeakMap();
    function emit(st, text, rp) {
      if (!text || !visibleNow(st.ctx)) return;
      const link = currentLink(st);
      const last = st.runs[st.runs.length - 1];
      if (last && st.lastRp === rp && last.link === link && plainRun(last)) { last.text += text; return; }
      const run = makeRun(text, rp, link);
      if (plainRun(last) && sameRun(last, run)) { last.text += text; st.lastRp = rp; return; }
      st.runs.push(run); st.lastRp = rp;
    }
    function emitText(st, s, rp) {
      if (!s) return;
      if (rp.font && symbolKind(rp.font)) {
        let r2 = symRpCache.get(rp);
        if (!r2) { r2 = Object.assign({}, rp, { font: null }); symRpCache.set(rp, r2); }
        emit(st, mapSymbolText(s, rp.font), r2); return;
      }
      if (/[\uF000-\uF0FF]/.test(s)) s = mapSymbolText(s, rp.font);
      emit(st, s, rp);
    }
    function special(st, rp, kind) {
      if (!visibleNow(st.ctx)) return;
      const run = makeRun(kind === 'tab' ? '\t' : '', rp, currentLink(st));
      if (kind === 'tab') run.tab = true; else run.break = kind;
      st.runs.push(run); st.lastRp = null;
    }
    function pagePlaceholder(st, rp, kind) { emit(st, kind === 'page' ? '{page}' : '{pages}', rp); }
    function tText(t) {
      let s = txt(t);
      if (t.attrs['xml:space'] !== 'preserve' && /[\r\n]/.test(s)) {
        s = s.replace(/^[ \t]*[\r\n]\s*/, '').replace(/\s*[\r\n][ \t]*$/, '').replace(/\s*[\r\n]\s*/g, ' ');
      }
      return s;
    }
    function fldChar(st, c, rp) {
      const F = st.ctx.fields, t = av(c, 'w:fldCharType');
      if (t === 'begin') F.push({ instr: '', phase: 'instr', info: null, paras: 0, suppress: false });
      else if (t === 'separate') {
        const f = F[F.length - 1];
        if (f && f.phase === 'instr') {
          f.phase = 'result'; f.info = fieldInfo(f.instr);
          if ((f.info.kind === 'page' || f.info.kind === 'pages') && isHF(st.ctx)) { pagePlaceholder(st, rp, f.info.kind); f.suppress = true; }
        }
      } else if (t === 'end') {
        const f = F.pop();
        if (f && f.phase === 'instr') {
          const info = fieldInfo(f.instr);
          if ((info.kind === 'page' || info.kind === 'pages') && isHF(st.ctx)) pagePlaceholder(st, rp, info.kind);
        }
      }
    }
    function fldSimple(c, st, depth) {
      const info = fieldInfo(av(c, 'w:instr') || '');
      const F = st.ctx.fields, keep = F.length;
      const f = { instr: '', phase: 'result', info, paras: 0, suppress: false };
      if ((info.kind === 'page' || info.kind === 'pages') && isHF(st.ctx)) {
        const r0 = kid(c, 'w:r'), rpr = r0 && kid(r0, 'w:rPr');
        pagePlaceholder(st, rpr ? runProps(st.baseR, rpr) : st.baseR, info.kind);
        f.suppress = true;
      }
      F.push(f);
      try { inline(c.children, st, depth + 1); } finally { F.length = keep; }
    }
    function noteRef(st, c, rp) {
      const type = c.name === 'w:footnoteReference' ? 'footnote' : 'endnote';
      const reg = notes[type], id = av(c, 'w:id');
      if (id == null) return;
      if (!reg.num.has(id)) {
        if (ONOFF_ATTR(av(c, 'w:customMarkFollows'))) reg.num.set(id, null);
        else reg.num.set(id, reg.start + reg.next++);
        reg.order.push(id);
      }
      const n = reg.num.get(id);
      if (n == null || !visibleNow(st.ctx)) return;
      const run = makeRun(formatNumber(n, reg.fmt), rp, null);
      run.vertAlign = 'superscript'; run.note = { type, number: n };
      st.runs.push(run); st.lastRp = null;
    }
    function mathText(m, st) {
      const parts = [];
      const walk = (n, d) => {
        if (d > 40) return;
        for (const c of n.children) {
          if (typeof c === 'string') continue;
          if (c.name === 'm:t' || c.name === 'w:t') parts.push(txt(c)); else walk(c, d + 1);
        }
      };
      walk(m, 0);
      if (parts.length) emitText(st, parts.join(''), st.baseR);
    }

    function inline(children, st, depth) {
      if (depth > 40) return;
      for (const c of children) {
        if (typeof c === 'string') continue;
        try {
          switch (c.name) {
            case 'w:r': runEl(c, st, depth); break;
            case 'w:hyperlink': {
              const id = av(c, 'r:id'), anchor = av(c, 'w:anchor');
              let url = null;
              if (id) {
                const rel = st.ctx.rels.get(id);
                if (rel) {
                  url = rel.target;
                  // some writers store '#bookmark' without TargetMode="External"; the path resolver prefixed it
                  if (!rel.external && url.indexOf('#') >= 0) url = url.slice(url.indexOf('#'));
                }
              }
              if (anchor) url = (url || '') + '#' + anchor;
              const prev = st.link; st.link = url || prev;
              inline(c.children, st, depth + 1);
              st.link = prev; break;
            }
            case 'w:fldSimple': fldSimple(c, st, depth); break;
            case 'w:sdt': { const sc = kid(c, 'w:sdtContent'); if (sc) inline(sc.children, st, depth + 1); break; }
            case 'w:smartTag': case 'w:customXml': case 'w:ins': case 'w:moveTo': case 'w:dir': case 'w:bdo':
              inline(c.children, st, depth + 1); break;
            case 'mc:AlternateContent': { const ch = chooseAC(c); if (ch) inline(ch.children, st, depth + 1); break; }
            case 'w:bookmarkStart': { const nm = av(c, 'w:name'); if (nm && nm !== '_GoBack') st.bookmarks.push(nm); break; }
            case 'm:oMath': case 'm:oMathPara': mathText(c, st); break;
            case 'w:subDoc': R.warn('sub-documents (master document links) are not included'); break;
            default: break;
          }
        } catch (e) { R.warn('inline content skipped (' + c.name + '): ' + e.message); }
      }
    }
    function runEl(r, st, depth) {
      const rPr = kid(r, 'w:rPr');
      const rp = rPr ? runProps(st.baseR, rPr) : st.baseR;
      runContent(r.children, st, rp, !!(rp.vanish || rp.specVanish), depth);
    }
    function runContent(children, st, rp, hidden, depth) {
      for (const c of children) {
        if (typeof c === 'string') continue;
        switch (c.name) {
          case 'w:t': if (!hidden) emitText(st, tText(c), rp); break;
          case 'w:tab': case 'w:ptab': if (!hidden) special(st, rp, 'tab'); break;
          case 'w:br': {
            if (hidden) break;
            const type = av(c, 'w:type');
            if (type === 'page') {
              if (st.ctx.pageBreaks && visibleNow(st.ctx)) { (st.pieces || (st.pieces = [])).push(st.runs); st.runs = []; st.lastRp = null; }
            } else special(st, rp, type === 'column' ? 'column' : 'line');
            break;
          }
          case 'w:cr': if (!hidden) special(st, rp, 'line'); break;
          case 'w:sym': {
            if (hidden) break;
            const code = parseInt(av(c, 'w:char') || '', 16);
            if (isFinite(code)) emit(st, symbolToUnicode(code, av(c, 'w:font')), rp);
            break;
          }
          case 'w:noBreakHyphen': if (!hidden) emit(st, '\u2011', rp); break;
          case 'w:softHyphen': if (!hidden) emit(st, '\u00AD', rp); break;
          case 'w:fldChar': fldChar(st, c, rp); break;
          case 'w:instrText': { const F = st.ctx.fields, f = F[F.length - 1]; if (f && f.phase === 'instr') f.instr += txt(c); break; }
          case 'w:drawing': if (!hidden && visibleNow(st.ctx)) { try { drawing(c, st, rp, depth + 1); } catch (e) { R.warn('drawing skipped: ' + e.message); } } break;
          case 'w:pict': case 'w:object': if (!hidden && visibleNow(st.ctx)) { try { vml(c, st, rp, depth + 1); } catch (e) { R.warn('picture skipped: ' + e.message); } } break;
          case 'mc:AlternateContent': { const ch = chooseAC(c); if (ch && depth < 40) runContent(ch.children, st, rp, hidden, depth + 1); break; }
          case 'w:footnoteReference': case 'w:endnoteReference': if (!hidden) noteRef(st, c, rp); break;
          case 'w:footnoteRef': case 'w:endnoteRef':
            if (!hidden && st.ctx.noteNumber) { const run = makeRun(st.ctx.noteNumber, rp, null); run.vertAlign = 'superscript'; if (visibleNow(st.ctx)) { st.runs.push(run); st.lastRp = null; } }
            break;
          case 'w:ruby': { const base = kid(c, 'w:rubyBase'); if (base && depth < 40) inline(base.children, st, depth + 1); break; }
          case 'w:pgNum': if (!hidden && isHF(st.ctx)) pagePlaceholder(st, rp, 'page'); break;
          default: break;
        }
      }
    }

    // ----- drawings -----
    function blipImage(blip, ctx) {
      if (!blip) return null;
      const id = av(blip, 'r:embed') || av(blip, 'r:link');
      if (!id) return null;
      const rel = ctx.rels.get(id);
      if (!rel) { R.warn('image relationship ' + id + ' is missing'); return null; }
      if (rel.external) { R.warn('linked (external) images are not included'); return null; }
      const bytes = getFile(rel.target);
      if (!bytes) { R.warn('image part ' + rel.target + ' is missing'); return null; }
      let mime = O.mime(bytes);
      if (mime === 'application/octet-stream') mime = O.mime(rel.target);
      return { bytes, mime };
    }
    function emitImage(st, rp, img, w, h, info, crop) {
      if (!visibleNow(st.ctx)) return;
      if (!(w > 0 && h > 0)) {
        const nat = imageSize(img.bytes);
        if (nat) { w = nat.width * 72 / nat.dpiX; h = nat.height * 72 / nat.dpiY; } else { w = w || 72; h = h || 72; }
      }
      const image = { bytes: img.bytes, mime: img.mime, width: round2(w), height: round2(h), floating: !!info.floating };
      if (info.alt) image.alt = info.alt;
      if (crop) image.crop = crop;
      if (info.anchor) image.anchor = info.anchor;
      const run = makeRun('', rp, currentLink(st)); run.image = image;
      st.runs.push(run); st.lastRp = null;
    }
    function srcCrop(bf) {
      const s = kid(bf, 'a:srcRect'); if (!s) return null;
      const f = (k) => (num(av(s, k)) || 0) / 100000;
      const c = { l: f('l'), t: f('t'), r: f('r'), b: f('b') };
      return c.l || c.t || c.r || c.b ? c : null;
    }
    function anchorInfo(a) {
      const pos = (tag) => {
        const p = kid(a, tag); if (!p) return null;
        const off = kid(p, 'wp:posOffset'), al = kid(p, 'wp:align');
        return { from: av(p, 'relativeFrom') || null, offset: off ? emu(txt(off)) : null, align: al ? txt(al).trim() : null };
      };
      const wrap = ['wp:wrapNone', 'wp:wrapSquare', 'wp:wrapTight', 'wp:wrapThrough', 'wp:wrapTopAndBottom'].find((t) => kid(a, t));
      return { h: pos('wp:positionH'), v: pos('wp:positionV'), wrap: wrap ? wrap.slice(7) : null, behind: ONOFF_ATTR(av(a, 'behindDoc')) };
    }
    function drawing(dr, st, rp, depth) {
      if (depth > 40) return;
      for (const c of dr.children) {
        if (typeof c === 'string') continue;
        if (c.name === 'mc:AlternateContent') { const ch = chooseAC(c); if (ch) drawing(ch, st, rp, depth + 1); continue; }
        if (c.name !== 'wp:inline' && c.name !== 'wp:anchor') continue;
        const floating = c.name === 'wp:anchor';
        const docPr = kid(c, 'wp:docPr');
        if (docPr && ONOFF_ATTR(av(docPr, 'hidden'))) continue;
        const ext = kid(c, 'wp:extent');
        const info = { floating, alt: docPr ? (av(docPr, 'descr') || av(docPr, 'title') || '') : '', anchor: floating ? anchorInfo(c) : null };
        const gd = kid(kid(c, 'a:graphic'), 'a:graphicData');
        if (gd) graphicData(gd, st, rp, emu(av(ext, 'cx')) || 0, emu(av(ext, 'cy')) || 0, info, depth + 1);
      }
    }
    function graphicData(gd, st, rp, w, h, info, depth) {
      if (depth > 40) return;
      for (const c of gd.children) {
        if (typeof c === 'string') continue;
        switch (c.name) {
          case 'pic:pic': picture(c, st, rp, w, h, info); break;
          case 'wps:wsp': shape(c, st, rp, w, h, info, depth + 1); break;
          case 'wpg:wgp': case 'wpg:grpSp': case 'wpc:wpc': group(c, st, rp, info, 1, 1, depth + 1); break;
          case 'mc:AlternateContent': { const ch = chooseAC(c); if (ch) graphicData(ch, st, rp, w, h, info, depth + 1); break; }
          default:
            if (/:chart$/.test(c.name) || /:chartex$/i.test(c.name)) R.warn('charts are not supported (skipped)');
            else if (/^dgm:/.test(c.name)) R.warn('SmartArt diagrams are not supported (skipped)');
            break;
        }
      }
    }
    function xfrmExt(node, prName) {
      const e = kid(kid(kid(node, prName), 'a:xfrm'), 'a:ext');
      return [emu(av(e, 'cx')) || 0, emu(av(e, 'cy')) || 0];
    }
    function group(g, st, rp, info, sx, sy, depth) {
      if (depth > 30) return;
      const x = kid(kid(g, 'wpg:grpSpPr'), 'a:xfrm');
      const ext = kid(x, 'a:ext'), ch = kid(x, 'a:chExt');
      const cx = num(av(ext, 'cx')), cy = num(av(ext, 'cy')), chx = num(av(ch, 'cx')), chy = num(av(ch, 'cy'));
      if (cx && chx) sx *= cx / chx;
      if (cy && chy) sy *= cy / chy;
      const sub = Object.assign({}, info, { floating: true });
      for (const c of g.children) {
        if (typeof c === 'string') continue;
        if (c.name === 'pic:pic') { const [w, h] = xfrmExt(c, 'pic:spPr'); picture(c, st, rp, w * sx, h * sy, sub); }
        else if (c.name === 'wps:wsp') { const [w, h] = xfrmExt(c, 'wps:spPr'); shape(c, st, rp, w * sx, h * sy, sub, depth + 1); }
        else if (c.name === 'wpg:grpSp' || c.name === 'wpg:wgp') group(c, st, rp, sub, sx, sy, depth + 1);
        else if (c.name === 'mc:AlternateContent') { const a = chooseAC(c); if (a) group(a, st, rp, sub, sx, sy, depth + 1); }
      }
    }
    function picture(pic, st, rp, w, h, info) {
      const bf = kid(pic, 'pic:blipFill');
      const img = blipImage(kid(bf, 'a:blip'), st.ctx);
      if (img) emitImage(st, rp, img, w, h, info, srcCrop(bf));
    }
    function shape(sp, st, rp, w, h, info, depth) {
      const bf = kid(kid(sp, 'wps:spPr'), 'a:blipFill');
      if (bf) { const img = blipImage(kid(bf, 'a:blip'), st.ctx); if (img) emitImage(st, rp, img, w, h, info, srcCrop(bf)); }
      const content = kid(kid(sp, 'wps:txbx'), 'w:txbxContent');
      if (content) textBox(content, st, depth + 1);
    }
    function textBox(content, st, depth) {
      if (depth > 40) return;
      const sub = Object.assign({}, st.ctx, { table: null, fields: [], pageBreaks: false, topLevel: false, bookmarks: [] });
      const out = [];
      walkBlocks(content.children, sub, out, depth + 1);
      for (const b of out) { b.textBox = true; if (st.ctx.kind === 'body') b.floating = true; }
      for (const b of out) st.floats.push(b);
    }
    function vml(node, st, rp, depth) {
      if (depth > 40) return;
      for (const c of node.children) {
        if (typeof c === 'string') continue;
        const n = c.name;
        if (n === 'v:group') { vml(c, st, rp, depth + 1); continue; }
        if (n === 'w:drawing') { drawing(c, st, rp, depth + 1); continue; }
        if (n === 'mc:AlternateContent') { const ch = chooseAC(c); if (ch) vml(ch, st, rp, depth + 1); continue; }
        if (!/^v:(shape|rect|roundrect|oval|image|line|polyline|arc|curve)$/.test(n)) continue;
        const css = parseCss(av(c, 'style'));
        if (css.visibility === 'hidden' || css.display === 'none') continue;
        const info = { floating: css.position === 'absolute', alt: av(c, 'alt') || '' };
        const w = cssLen(css.width) || 0, h = cssLen(css.height) || 0;
        const idata = kid(c, 'v:imagedata');
        const rid = idata ? (av(idata, 'r:id') || av(idata, 'o:relid') || av(idata, 'r:pict')) : (n === 'v:image' ? av(c, 'r:id') : null);
        if (rid) {
          const img = blipImage({ name: 'a:blip', attrs: { 'r:embed': rid }, children: [] }, st.ctx);
          if (img) emitImage(st, rp, img, w, h, info, null);
        }
        const content = kid(kid(c, 'v:textbox'), 'w:txbxContent');
        if (content) textBox(content, st, depth + 1);
      }
    }

    // ----- paragraphs -----
    function borderOut(b) {
      if (!b) return undefined;
      let any = false; const o = {};
      for (const k of ['top', 'right', 'bottom', 'left', 'between']) { o[k] = b[k] || null; if (o[k]) any = true; }
      return any ? o : undefined;
    }
    function paragraph(p, ctx, out, depth) {
      const pPr = kid(p, 'w:pPr');
      const d = pPr ? parsePPr(pPr, R) : EMPTY;
      const styleId = d.styleId != null && S.byId.has(d.styleId) ? d.styleId : S.defaultPara;
      const tbl = ctx.table;
      let pp = S.defP;
      if (tbl) pp = mergeP(pp, tbl.pP);
      pp = mergeP(pp, styleP(S, styleId, R));
      const numId = d.numId !== undefined ? d.numId : pp.numId;
      const ilvl = d.ilvl !== undefined ? d.ilvl : (pp.ilvl || 0);
      const L = numId != null && numId !== '0' ? numLevel(numId, ilvl) : null;
      if (L) pp = mergeP(pp, L.lvl.pP);
      pp = mergeP(pp, d);
      const bkey = (styleId || '') + '\u0001' + (tbl ? tbl.key : '');
      let baseR = baseRCache.get(bkey);
      if (!baseR) {
        baseR = S.defR;
        if (tbl) baseR = mergeR(baseR, tbl.rP);
        baseR = mergeR(baseR, styleR(S, styleId, R));
        baseRCache.set(bkey, baseR);
      }
      const markRp = d.markR ? runProps(baseR, d.markR) : baseR;
      const markGone = !!(d.markR && (kid(d.markR, 'w:del') || kid(d.markR, 'w:moveFrom') || markRp.vanish));
      const st = { ctx, runs: [], pieces: null, floats: [], bookmarks: ctx.bookmarks.splice(0), link: null, baseR, lastRp: null };
      inline(p.children, st, depth + 1);
      // fields whose instruction never ends (broken files) must not hide the rest of the document
      for (const f of ctx.fields) if (f.phase === 'instr' && ++f.paras > 2) { f.phase = 'result'; f.info = fieldInfo(f.instr); R.warn('unterminated field instruction ignored'); }
      const pieces = st.pieces ? st.pieces.concat([st.runs]) : [st.runs];
      // a drop cap is a framed paragraph holding the first letter(s): join it to the paragraph that follows
      if ((d.dropCap === 'drop' || d.dropCap === 'margin') && !st.pieces) {
        const t = st.runs.filter(plainRun).map((r) => r.text).join('');
        if (t) { ctx.dropCap = (ctx.dropCap || '') + t; for (const f of st.floats) out.push(f); return; }
      }
      if (ctx.dropCap) {
        const target = pieces.find((r) => r.length) || pieces[0];
        if (target.length && plainRun(target[0])) target[0].text = ctx.dropCap + target[0].text;
        else target.unshift(makeRun(ctx.dropCap, baseR, null));
        ctx.dropCap = null;
      }
      const empty = pieces.every((r) => r.length === 0);
      if (markGone && empty && !st.pieces && !(d.sectPr && ctx.topLevel)) { for (const f of st.floats) out.push(f); return; }
      let headingLevel;
      if (d.outline != null) headingLevel = d.outline >= 0 && d.outline < 9 ? Math.min(6, d.outline + 1) : 0;
      else headingLevel = styleHeading(S, styleId, R);
      const list = L && !(markRp.vanish && empty) ? listFor(numId, ilvl, L) : null;
      const st0 = styleId ? S.byId.get(styleId) : null;
      const lineRule = pp.line != null ? (pp.lineRule || 'auto') : 'auto';
      const make = (runs, first) => {
        const b = {
          type: 'paragraph', runs, align: pp.align || 'left',
          indent: { left: round2(pp.indLeft || 0), right: round2(pp.indRight || 0), firstLine: round2(pp.firstLine || 0), hanging: round2(pp.hanging || 0) },
          spacing: { before: round2(pp.beforeAuto ? 14 : (pp.before || 0)), after: round2(pp.afterAuto ? 14 : (pp.after || 0)),
            line: pp.line == null ? 1 : (lineRule === 'auto' ? Math.round(pp.line / 240 * 1000) / 1000 : round2(pp.line)), lineRule },
          headingLevel, style: styleId || 'Normal', styleName: st0 ? st0.name : (styleId || 'Normal'),
          list: first ? list : null, pageBreakBefore: first ? !!pp.pageBreakBefore : false, keepNext: !!pp.keepNext,
          keepLines: !!pp.keepLines, contextualSpacing: !!pp.contextual, shading: pp.shading || null,
          markSize: markRp.size || 10,
        };
        const bo = borderOut(pp.borders); if (bo) b.borders = bo;
        if (pp.tabs && pp.tabs.length) b.tabs = pp.tabs.map((t) => ({ pos: round2(t.pos), align: t.align, leader: t.leader }));
        if (first && st.bookmarks.length) b.bookmarks = st.bookmarks;
        if (pp.bidi) b.rtl = true;
        return b;
      };
      let first = true;
      for (let i = 0; i < pieces.length; i++) {
        if (i > 0) out.push({ type: 'pageBreak' });
        if (pieces[i].length === 0 && i < pieces.length - 1) continue;
        out.push(make(pieces[i], first)); first = false;
      }
      for (const f of st.floats) out.push(f);
      if (d.sectPr && ctx.topLevel) {
        ctx.sectNodes.push(d.sectPr);
        const sb = { type: 'section', page: null, startType: 'nextPage' };
        ctx.sectBlocks.push(sb); out.push(sb);
      }
    }
    function applyContextual(list) {
      let prev = null;
      for (const b of list) {
        if (b.type !== 'paragraph') { prev = null; continue; }
        if (prev && prev.style === b.style) {
          if (prev.contextualSpacing) prev.spacing.after = 0;
          if (b.contextualSpacing) b.spacing.before = 0;
        }
        prev = b;
      }
    }
    function walkBlocks(children, ctx, out, depth, nested) {
      if (depth > 60) { R.warn('content nested too deeply (skipped)'); return; }
      for (const c of children) {
        if (typeof c === 'string') continue;
        try {
          switch (c.name) {
            case 'w:p': paragraph(c, ctx, out, depth); break;
            case 'w:tbl': table(c, ctx, out, depth); break;
            case 'w:sdt': { const sc = kid(c, 'w:sdtContent'); if (sc) walkBlocks(sc.children, ctx, out, depth + 1, true); break; }
            case 'w:customXml': case 'w:ins': case 'w:moveTo': walkBlocks(c.children, ctx, out, depth + 1, true); break;
            case 'mc:AlternateContent': { const ch = chooseAC(c); if (ch) walkBlocks(ch.children, ctx, out, depth + 1, true); break; }
            case 'w:sectPr': if (ctx.topLevel) ctx.finalSectPr = c; break;
            case 'w:bookmarkStart': { const nm = av(c, 'w:name'); if (nm && nm !== '_GoBack') ctx.bookmarks.push(nm); break; }
            case 'w:altChunk': R.warn('embedded HTML/RTF chunks (altChunk) are not supported (skipped)'); break;
            default: break;
          }
        } catch (e) { R.warn('skipped a ' + c.name.replace(/^w:/, '') + ': ' + e.message); }
      }
      if (!nested) applyContextual(out);
    }

    // ----- tables -----
    const condCache = new Map();
    function collect(children, want, out, depth) {
      if (depth > 20) return out;
      for (const c of children) {
        if (typeof c === 'string') continue;
        if (c.name === want) out.push(c);
        else if (c.name === 'w:sdt') { const sc = kid(c, 'w:sdtContent'); if (sc) collect(sc.children, want, out, depth + 1); }
        else if (c.name === 'w:customXml' || c.name === 'w:ins' || c.name === 'w:moveTo') collect(c.children, want, out, depth + 1);
        else if (c.name === 'mc:AlternateContent') { const ch = chooseAC(c); if (ch) collect(ch.children, want, out, depth + 1); }
      }
      return out;
    }
    function table(tbl, ctx, out, depth) {
      if (depth > 50) { R.warn('tables nested too deeply (skipped)'); return; }
      const tp = parseTblPr(kid(tbl, 'w:tblPr'), R);
      const styleId = tp.styleId != null && S.byId.has(tp.styleId) ? tp.styleId : S.defaultTable;
      const ts = tableStyle(S, styleId, R) || { tbl: {}, tc: {}, pP: {}, rP: {}, cond: {} };
      const T = mergeT(ts.tbl, tp);
      const look = tp.look || ts.tbl.look || { firstRow: true, lastRow: false, firstCol: true, lastCol: false, noHBand: false, noVBand: true };
      const rowBand = T.rowBand || 1, colBand = T.colBand || 1;
      let grid = kids(kid(tbl, 'w:tblGrid'), 'w:gridCol').map((g) => Math.max(0, twip(av(g, 'w:w')) || 0));
      // pass 1: rows and cell skeletons
      const rows = [];
      for (const tr of collect(tbl.children, 'w:tr', [], 0)) {
        const trPr = kid(tr, 'w:trPr');
        if (trPr && (kid(trPr, 'w:del') || (kid(trPr, 'w:hidden') && onOff(kid(trPr, 'w:hidden'))))) continue;
        const gb = num(wval(kid(trPr, 'w:gridBefore'))) || 0, ga = num(wval(kid(trPr, 'w:gridAfter'))) || 0;
        const th = kid(trPr, 'w:trHeight');
        const ex = kid(tr, 'w:tblPrEx');
        const row = { tr, gb: Math.min(gb, 1000), ga: Math.min(ga, 1000), cells: [], ex: ex ? parseTblPr(ex, R) : null,
          height: th ? twip(wval(th)) : null, rule: th ? (av(th, 'w:hRule') || 'atLeast') : 'auto',
          header: !!(trPr && kid(trPr, 'w:tblHeader') && onOff(kid(trPr, 'w:tblHeader'))),
          cantSplit: !!(trPr && kid(trPr, 'w:cantSplit') && onOff(kid(trPr, 'w:cantSplit'))) };
        for (const tc of collect(tr.children, 'w:tc', [], 0)) {
          const pr = parseTcPr(kid(tc, 'w:tcPr'), R);
          if (pr.hMerge === 'continue' && row.cells.length) { row.cells[row.cells.length - 1].span += pr.gridSpan || 1; continue; }
          row.cells.push({ tc, pr, span: pr.gridSpan || 1 });
        }
        if (row.cells.length || row.gb || row.ga) rows.push(row);
      }
      const textW = Math.max(72, (curPage.width - curPage.margins.left - curPage.margins.right) || 450);
      if (!rows.length) return;
      let nCols = grid.length;
      for (const row of rows) { let n = row.gb + row.ga; for (const c of row.cells) n += c.span; if (n > nCols) nCols = n; }
      if (grid.length < nCols || grid.every((w) => !w)) {
        const avail = Math.max(72, (curPage.width - curPage.margins.left - curPage.margins.right) || 450);
        const known = grid.filter((w) => w > 0);
        const fill = known.length ? known.reduce((a, b) => a + b, 0) / known.length : avail / nCols;
        if (grid.every((w) => !w)) {
          // derive from the first row's cell widths when the grid is empty
          grid = new Array(nCols).fill(0);
          const r0 = rows[0]; let gi = r0.gb;
          for (const c of r0.cells) { const w = c.pr.width && c.pr.width.pt; for (let k = 0; k < c.span && gi + k < nCols; k++) grid[gi + k] = w ? w / c.span : 0; gi += c.span; }
          const rest = grid.filter((w) => !w).length, used = grid.reduce((a, b) => a + b, 0);
          for (let k = 0; k < nCols; k++) if (!grid[k]) grid[k] = rest ? Math.max(18, (avail - used) / rest) : fill;
        } else while (grid.length < nCols) grid.push(fill);
      }
      const colX = [0]; for (let k = 0; k < nCols; k++) colX.push(colX[k] + grid[k]);
      // pass 2: grid positions, vertical merges
      for (const row of rows) {
        let gi = row.gb; row.byCol = new Map();
        for (const c of row.cells) { c.c0 = gi; c.c1 = Math.min(nCols, gi + c.span) - 1; gi += c.span; if (!row.byCol.has(c.c0)) row.byCol.set(c.c0, c); }
      }
      const cellAt = (ri, c0) => { const r = rows[ri]; return r ? r.byCol.get(c0) || null : null; };
      for (let ri = 0; ri < rows.length; ri++) {
        for (const c of rows[ri].cells) {
          if (c.pr.vMerge === 'continue') {
            const above = cellAt(ri - 1, c.c0);
            if (!above || !above.vm) { if (above) { above.vm = 'restart'; } else { c.vm = null; continue; } }
            c.vm = 'continue';
          } else if (c.pr.vMerge === 'restart') c.vm = 'restart';
          else c.vm = c.vm || null;
        }
      }
      for (let ri = 0; ri < rows.length; ri++) {
        for (const c of rows[ri].cells) {
          if (c.vm !== 'restart') continue;
          let n = 1; while (n < 1000) { const b = cellAt(ri + n, c.c0); if (!b || b.vm !== 'continue') break; n++; }
          c.rowSpan = n;
        }
      }
      // pass 3: conditional formatting, content, borders
      const lastRow = rows.length - 1;
      const firstData = look.firstRow ? 1 : 0;
      const tblBorders = T.borders || {};
      const outRows = [];
      for (let ri = 0; ri < rows.length; ri++) {
        const row = rows[ri];
        const TB = row.ex && row.ex.borders ? Object.assign({}, tblBorders, row.ex.borders) : tblBorders;
        const cells = [];
        if (row.gb) cells.push(placeholderCell(grid, 0, row.gb));
        for (const c of row.cells) {
          const names = ['wholeTable'];
          if (!look.noVBand) { const ci = c.c0 - (look.firstCol ? 1 : 0); if (ci >= 0) names.push(Math.floor(ci / colBand) % 2 ? 'band2Vert' : 'band1Vert'); }
          if (!look.noHBand && ri >= firstData && !(look.lastRow && ri === lastRow)) names.push(Math.floor((ri - firstData) / rowBand) % 2 ? 'band2Horz' : 'band1Horz');
          if (look.firstCol && c.c0 === 0) names.push('firstCol');
          if (look.lastCol && c.c1 === nCols - 1) names.push('lastCol');
          if (look.firstRow && ri === 0) names.push('firstRow');
          if (look.lastRow && ri === lastRow) names.push('lastRow');
          if (look.firstRow && look.firstCol && ri === 0 && c.c0 === 0) names.push('nwCell');
          if (look.firstRow && look.lastCol && ri === 0 && c.c1 === nCols - 1) names.push('neCell');
          if (look.lastRow && look.firstCol && ri === lastRow && c.c0 === 0) names.push('swCell');
          if (look.lastRow && look.lastCol && ri === lastRow && c.c1 === nCols - 1) names.push('seCell');
          const conds = names.map((nm) => ts.cond[nm]).filter(Boolean);
          const key = (styleId || '') + '|' + names.filter((nm) => ts.cond[nm]).join(',');
          let tctx = condCache.get(key);
          if (!tctx) {
            let pP = ts.pP, rP = ts.rP;
            for (const cd of conds) { pP = mergeP(pP, cd.pP); rP = mergeR(rP, cd.rP); }
            tctx = { pP, rP, key };
            condCache.set(key, tctx);
          }
          // shading / vAlign / borders
          let shading = T.shading !== undefined ? T.shading : null, vAlign = ts.tc.vAlign || 'top';
          if (ts.tc.shading !== undefined) shading = ts.tc.shading;
          let span = c.rowSpan || 1;
          const bottomRow = ri + span - 1;
          const bd = {
            top: ri === 0 ? TB.top : TB.insideH, bottom: bottomRow >= lastRow ? TB.bottom : TB.insideH,
            left: c.c0 === 0 ? TB.left : TB.insideV, right: c.c1 >= nCols - 1 ? TB.right : TB.insideV,
          };
          const applyB = (b) => { if (!b) return; for (const k of ['top', 'bottom', 'left', 'right']) if (b[k] !== undefined) bd[k] = b[k]; };
          applyB(ts.tc.borders);
          for (const cd of conds) {
            if (cd.tc.shading !== undefined) shading = cd.tc.shading;
            if (cd.tc.vAlign) vAlign = cd.tc.vAlign;
            applyB(cd.tc.borders);
            const cb = cd.tc.borders;
            if (cb && cb.insideV !== undefined) { if (c.c0 > 0) bd.left = cb.insideV; if (c.c1 < nCols - 1) bd.right = cb.insideV; }
          }
          if (c.pr.shading !== undefined) shading = c.pr.shading;
          if (c.pr.vAlign) vAlign = c.pr.vAlign;
          applyB(c.pr.borders);
          const blocks = [];
          if (c.vm !== 'continue') {
            const cctx = Object.assign({}, ctx, { table: tctx, topLevel: false });
            walkBlocks(c.tc.children, cctx, blocks, depth + 1);
          }
          const w = c.pr.width && c.pr.width.pt ? c.pr.width.pt : colX[c.c1 + 1] - colX[c.c0];
          const cell = { blocks, width: round2(w), gridSpan: c.c1 - c.c0 + 1, vMerge: c.vm || null, shading: shading || null,
            borders: { top: bd.top || null, right: bd.right || null, bottom: bd.bottom || null, left: bd.left || null }, vAlign };
          if (c.pr.margins) cell.margins = c.pr.margins;
          cells.push(cell);
        }
        let covered = row.gb; for (const c of row.cells) covered = Math.max(covered, c.c1 + 1);
        if (covered < nCols) cells.push(placeholderCell(grid, covered, nCols - covered));
        outRows.push({ height: row.height != null ? round2(row.height) : null, heightRule: row.height != null ? row.rule : 'auto',
          header: row.header, cantSplit: row.cantSplit, cells });
      }
      const bout = {};
      for (const k of ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']) bout[k] = tblBorders[k] || null;
      out.push({ type: 'table', grid: grid.map(round2), rows: outRows, borders: bout, align: T.align || 'left', indent: round2(T.indent || 0),
        width: T.width ? (T.width.pt ? round2(T.width.pt) : round2(T.width.pct * textW)) : null,
        cellMargins: Object.assign({ top: 0, left: 5.4, bottom: 0, right: 5.4 }, T.cellMar || {}), style: styleId || null });
    }
    function placeholderCell(grid, start, n) {
      let w = 0; for (let k = start; k < start + n && k < grid.length; k++) w += grid[k];
      return { blocks: [], width: round2(w), gridSpan: n, vMerge: null, shading: null, borders: { top: null, right: null, bottom: null, left: null },
        vAlign: 'top', placeholder: true };
    }

    // ----- sections -----
    function parseSect(sp) {
      const pg = kid(sp, 'w:pgSz'), mar = kid(sp, 'w:pgMar'), cols = kid(sp, 'w:cols'), pn = kid(sp, 'w:pgNumType');
      let w = twip(av(pg, 'w:w')) || 595.3, h = twip(av(pg, 'w:h')) || 841.9;
      if (av(pg, 'w:orient') === 'landscape' && w < h) { const t = w; w = h; h = t; }
      const m = (k, def) => { const v = twip(av(mar, k)); return v == null ? def : Math.abs(v); };
      const refs = { header: {}, footer: {} };
      for (const c of kids(sp)) {
        if (c.name !== 'w:headerReference' && c.name !== 'w:footerReference') continue;
        const rel = mainCtx.rels.get(av(c, 'r:id'));
        if (rel && !rel.external) refs[c.name === 'w:headerReference' ? 'header' : 'footer'][av(c, 'w:type') || 'default'] = rel.target;
      }
      const tp = kid(sp, 'w:titlePg');
      return {
        page: {
          width: round2(w), height: round2(h), orientation: w > h ? 'landscape' : 'portrait',
          margins: { top: round2(m('w:top', 72)), right: round2(m('w:right', 72)), bottom: round2(m('w:bottom', 72)), left: round2(m('w:left', 72)),
            header: round2(m('w:header', 36)), footer: round2(m('w:footer', 36)), gutter: round2(m('w:gutter', 0)) },
          columns: { count: Math.max(1, Math.min(45, num(av(cols, 'w:num')) || 1)), space: round2(twip(av(cols, 'w:space')) ?? 36), separator: ONOFF_ATTR(av(cols, 'w:sep')) },
          startType: wval(kid(sp, 'w:type')) || 'nextPage', titlePage: !!tp && onOff(tp), pageNumberStart: num(av(pn, 'w:start')),
        },
        refs,
      };
    }
    const hfCache = new Map();
    function hfBlocks(part, kind) {
      if (hfCache.has(part)) return hfCache.get(part);
      const out = [];
      hfCache.set(part, out);
      const x = loadXml(part);
      const root = x && (kid(x, 'w:hdr') || kid(x, 'w:ftr'));
      if (root) walkBlocks(root.children, story(part, kind), out, 0);
      else R.warn('header/footer part ' + part + ' is missing');
      return out;
    }

    // ----- body -----
    const mainCtx = story(main, 'body');
    let curPage = { width: 595.3, height: 841.9, margins: { top: 72, right: 72, bottom: 72, left: 72 } };
    let bodyKids = [];
    if (docRoot.name === 'w:document') {
      const body = kid(docRoot, 'w:body');
      bodyKids = body ? body.children : [];
      // the page of the first section helps size tables with missing grids
      let firstSect = null;
      for (const c of bodyKids) { if (typeof c === 'string') continue; const sp = c.name === 'w:p' && kid(kid(c, 'w:pPr'), 'w:sectPr'); if (sp) { firstSect = sp; break; } }
      if (!firstSect) firstSect = kid(body, 'w:sectPr');
      if (firstSect) { try { curPage = parseSect(firstSect).page; } catch (e) { /* default page */ } }
    } else {
      for (const part of kids(kid(docRoot, 'w:docParts'), 'w:docPart')) {
        const b = kid(part, 'w:docPartBody'); if (b) bodyKids = bodyKids.concat(b.children.filter((c) => typeof c === 'string' || c.name !== 'w:sectPr'));
      }
    }
    const bodyBlocks = [];
    walkBlocks(bodyKids, mainCtx, bodyBlocks, 0);

    const sectNodes = mainCtx.sectNodes.concat([mainCtx.finalSectPr]);
    const sections = [];
    for (const sp of sectNodes) {
      let s;
      try { s = sp ? parseSect(sp) : null; } catch (e) { R.warn('section settings skipped: ' + e.message); s = null; }
      sections.push(s || { page: { width: 595.3, height: 841.9, orientation: 'portrait', margins: { top: 72, right: 72, bottom: 72, left: 72, header: 36, footer: 36, gutter: 0 },
        columns: { count: 1, space: 36, separator: false }, startType: 'nextPage', titlePage: false, pageNumberStart: null }, refs: { header: {}, footer: {} } });
    }
    const prev = { header: {}, footer: {} };
    for (const s of sections) {
      for (const kind of ['header', 'footer']) {
        for (const type of ['default', 'first', 'even']) {
          const t = s.refs[kind][type];
          if (t) prev[kind][type] = (() => { try { return hfBlocks(t, kind); } catch (e) { R.warn(kind + ' skipped: ' + e.message); return []; } })();
        }
        if (prev[kind].default) s.page[kind] = prev[kind].default;
        if (s.page.titlePage) s.page[kind + 'First'] = prev[kind].first || [];
        if (evenOdd) s.page[kind + 'Even'] = prev[kind].even || [];
      }
    }
    let idx = 0;
    sections[0].page.start = 0;
    for (let i = 0; i < mainCtx.sectBlocks.length; i++) {
      const sb = mainCtx.sectBlocks[i], next = sections[i + 1];
      sb.page = next.page; sb.startType = next.page.startType;
      idx = bodyBlocks.indexOf(sb, idx);
      next.page.start = idx + 1;
    }

    // ----- footnotes / endnotes -----
    const noteBlocks = [];
    for (const type of ['footnote', 'endnote']) {
      const reg = notes[type];
      if (!reg.order.length) continue;
      const x = reg.part ? loadXml(reg.part) : null;
      const root = x && kid(x, type === 'footnote' ? 'w:footnotes' : 'w:endnotes');
      if (!root) { R.warn(type + 's are referenced but missing'); continue; }
      const byId = new Map();
      for (const n of kids(root, 'w:' + type)) byId.set(av(n, 'w:id'), n);
      for (const id of reg.order) {
        const n = byId.get(id);
        if (!n) { R.warn(type + ' ' + id + ' is missing'); continue; }
        const ctx = story(reg.part, 'note');
        const no = reg.num.get(id);
        ctx.noteNumber = no == null ? '' : formatNumber(no, reg.fmt);
        const blocks = [];
        walkBlocks(n.children, ctx, blocks, 0);
        for (const b of blocks) { b.note = type; b.noteNumber = no; }
        for (const b of blocks) noteBlocks.push(b);
      }
    }

    // ----- document properties -----
    const properties = {};
    try {
      let coreName = null;
      for (const r of relsOf('').values()) if (/core-properties$/.test(r.type) && !r.external) { coreName = r.target; break; }
      const core = loadXml(coreName || 'docProps/core.xml');
      if (core) {
        for (const k of ['title', 'subject', 'creator', 'keywords', 'description', 'lastModifiedBy', 'created', 'modified']) {
          const n = O.find(core, '*:' + k); const v = n ? txt(n).trim() : '';
          if (v) properties[k] = v;
        }
      }
    } catch (e) { R.warn('document properties skipped'); }

    const model = { page: sections[0].page, body: bodyBlocks, sections: sections.map((s) => s.page), properties, warnings: R.warnings() };
    if (noteBlocks.length) model.footnotes = noteBlocks;
    return model;
  }

  // ---------- writer ----------
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
  const CT_W = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
  const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';
  const NS_DOC = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
    'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
    'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
    'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" ' +
    'xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" ' +
    'xmlns:w10="urn:schemas-microsoft-com:office:word"';
  const NS_W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const MEDIA = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/gif': 'gif', 'image/bmp': 'bmp', 'image/tiff': 'tiff', 'image/x-emf': 'emf', 'image/x-wmf': 'wmf' };
  const BORDER_STYLES = new Set(['single', 'thick', 'double', 'dotted', 'dashed', 'dotDash', 'dotDotDash', 'triple', 'thinThickSmallGap',
    'thickThinSmallGap', 'thinThickThinSmallGap', 'thinThickMediumGap', 'thickThinMediumGap', 'thinThickThinMediumGap', 'thinThickLargeGap',
    'thickThinLargeGap', 'thinThickThinLargeGap', 'wave', 'doubleWave', 'dashSmallGap', 'dashDotStroked', 'threeDEmboss', 'threeDEngrave', 'outset', 'inset']);
  const UNDERLINES = new Set(['single', 'words', 'double', 'thick', 'dotted', 'dottedHeavy', 'dash', 'dashedHeavy', 'dashLong', 'dashLongHeavy',
    'dotDash', 'dashDotHeavy', 'dotDotDash', 'dashDotDotHeavy', 'wave', 'wavyHeavy', 'wavyDouble']);
  const NUM_FORMATS = new Set(['decimal', 'decimalZero', 'lowerLetter', 'upperLetter', 'lowerRoman', 'upperRoman', 'ordinal', 'cardinalText',
    'ordinalText', 'decimalEnclosedCircle', 'decimalEnclosedParen', 'decimalEnclosedFullstop', 'chicago', 'none', 'hex', 'numberInDash']);
  const KNOWN_STYLES = new Set(['Normal', 'Title', 'Subtitle', 'ListParagraph', 'Quote', 'NoSpacing', 'Header', 'Footer', 'Caption']);
  const TAB_ALIGN = new Set(['left', 'center', 'right', 'decimal', 'bar', 'start', 'end', 'num', 'clear']);
  const TAB_LEADER = new Set(['none', 'dot', 'hyphen', 'underscore', 'heavy', 'middleDot']);

  const tw = (pt) => Math.round((+pt || 0) * 20);
  const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(+v || 0)));
  function colorHex(c) {
    if (c == null || c === false) return null;
    if (typeof c === 'string') {
      const s = c.trim().replace(/^#/, '');
      if (/^[0-9a-f]{6}$/i.test(s)) return s.toUpperCase();
      if (/^[0-9a-f]{3}$/i.test(s)) return s.split('').map((x) => x + x).join('').toUpperCase();
      return null;
    }
    if ((Array.isArray(c) || ArrayBuffer.isView(c)) && c.length >= 3) {
      const big = c[0] > 1 || c[1] > 1 || c[2] > 1;
      let out = '';
      for (let i = 0; i < 3; i++) out += clampInt(big ? c[i] : c[i] * 255, 0, 255).toString(16).padStart(2, '0');
      return out.toUpperCase();
    }
    return null;
  }
  function highlightName(hx) { for (const k in HIGHLIGHT) if (HIGHLIGHT[k] === hx) return k; return null; }
  function borderXml(tag, b) {
    if (!b) return '<w:' + tag + ' w:val="nil"/>';
    const style = BORDER_STYLES.has(b.style) ? b.style : 'single';
    const sz = clampInt((b.width != null ? +b.width : 0.5) * 8, 2, 96);
    return '<w:' + tag + ' w:val="' + style + '" w:sz="' + sz + '" w:space="' + clampInt(b.space || 0, 0, 31) + '" w:color="' + (colorHex(b.color) || 'auto') + '"/>';
  }
  function shdXml(c) { const h = colorHex(c); return h ? '<w:shd w:val="clear" w:color="auto" w:fill="' + h + '"/>' : ''; }
  const isCjkFont = (f) => /[^\x00-\x7f]/.test(f) || /mincho|gothic|simsun|simhei|song|kai|ming|batang|gulim|dotum|malgun|meiryo|yu (gothic|mincho)|hiragino|pingfang|heiti/i.test(f);
  function safeUrl(u) {
    // lone surrogates make encodeURI throw: drop them first
    let s = String(u || '').trim().replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '$1');
    if (!s) return null;
    try { s = encodeURI(decodeURI(s)); } catch (e) { try { s = encodeURI(s); } catch (e2) { return null; } }
    return s.replace(/#/g, (m, i) => (s.indexOf('#') === i ? m : '%23'));
  }
  const bookmarkName = (s) => String(s || '').replace(/[^A-Za-z0-9_]/g, '_').replace(/^([^A-Za-z_])/, '_$1').slice(0, 40) || '_bm';

  function stylesXml(fonts) {
    const body = fonts.body, head = fonts.heading;
    const rf = (f) => '<w:rFonts w:ascii="' + f + '" w:hAnsi="' + f + '" w:cs="' + f + '"/>';
    const heading = (n, size, color, extra) => '<w:style w:type="paragraph" w:styleId="Heading' + n + '"><w:name w:val="heading ' + n + '"/>' +
      '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/>' + (n > 1 ? '<w:unhideWhenUsed/>' : '') + '<w:qFormat/>' +
      '<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="' + (n === 1 ? 240 : 40) + '" w:after="0"/><w:outlineLvl w:val="' + (n - 1) + '"/></w:pPr>' +
      '<w:rPr>' + rf(head) + (extra || '') + '<w:color w:val="' + color + '"/><w:sz w:val="' + size + '"/><w:szCs w:val="' + size + '"/></w:rPr></w:style>';
    return XML_HEAD + '<w:styles ' + NS_W + '>' +
      '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="' + body + '" w:eastAsia="' + body + '" w:hAnsi="' + body + '" w:cs="Times New Roman"/>' +
      '<w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US" w:eastAsia="en-US" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>' +
      '<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
      '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style>' +
      '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/>' +
      '<w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/>' +
      '<w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>' +
      '<w:style w:type="numbering" w:default="1" w:styleId="NoList"><w:name w:val="No List"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/></w:style>' +
      heading(1, 32, '2F5496') + heading(2, 26, '2F5496') + heading(3, 24, '1F3763') + heading(4, 22, '2F5496', '<w:i/><w:iCs/>') +
      heading(5, 22, '2F5496') + heading(6, 22, '1F3763') +
      '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="10"/><w:qFormat/>' +
      '<w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:contextualSpacing/></w:pPr>' +
      '<w:rPr>' + rf(head) + '<w:spacing w:val="-10"/><w:kern w:val="28"/><w:sz w:val="56"/><w:szCs w:val="56"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="11"/><w:qFormat/>' +
      '<w:rPr><w:color w:val="5A5A5A"/><w:spacing w:val="15"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="34"/><w:qFormat/>' +
      '<w:pPr><w:ind w:left="720"/><w:contextualSpacing/></w:pPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="29"/><w:qFormat/>' +
      '<w:pPr><w:spacing w:before="200"/><w:ind w:left="864" w:right="864"/><w:jc w:val="center"/></w:pPr><w:rPr><w:i/><w:iCs/><w:color w:val="404040"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="NoSpacing"><w:name w:val="No Spacing"/><w:uiPriority w:val="1"/><w:qFormat/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="35"/><w:unhideWhenUsed/><w:qFormat/>' +
      '<w:pPr><w:spacing w:after="200" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:i/><w:iCs/><w:color w:val="44546A"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/>' +
      '<w:pPr><w:tabs><w:tab w:val="center" w:pos="4680"/><w:tab w:val="right" w:pos="9360"/></w:tabs><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/>' +
      '<w:pPr><w:tabs><w:tab w:val="center" w:pos="4680"/><w:tab w:val="right" w:pos="9360"/></w:tabs><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:style>' +
      '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="39"/>' +
      '<w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:tblPr><w:tblBorders>' +
      ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((s) => '<w:' + s + ' w:val="single" w:sz="4" w:space="0" w:color="auto"/>').join('') +
      '</w:tblBorders></w:tblPr></w:style>' +
      ['Footnote', 'Endnote'].map((n) => '<w:style w:type="paragraph" w:styleId="' + n + 'Text"><w:name w:val="' + n.toLowerCase() + ' text"/><w:basedOn w:val="Normal"/>' +
        '<w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>' +
        '<w:style w:type="character" w:styleId="' + n + 'Reference"><w:name w:val="' + n.toLowerCase() + ' reference"/><w:basedOn w:val="DefaultParagraphFont"/>' +
        '<w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>').join('') +
      '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/>' +
      '<w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>' +
      '</w:styles>';
  }
  const FONT_INFO = {
    'calibri': ['00', 'swiss', 'variable'], 'calibri light': ['00', 'swiss', 'variable'], 'arial': ['00', 'swiss', 'variable'],
    'helvetica': ['00', 'swiss', 'variable'], 'times new roman': ['00', 'roman', 'variable'], 'times': ['00', 'roman', 'variable'],
    'cambria': ['00', 'roman', 'variable'], 'georgia': ['00', 'roman', 'variable'], 'courier new': ['00', 'modern', 'fixed'],
    'courier': ['00', 'modern', 'fixed'], 'symbol': ['02', 'roman', 'variable'], 'wingdings': ['02', 'auto', 'variable'],
  };
  function fontTableXml(fonts) {
    let s = XML_HEAD + '<w:fonts ' + NS_W + '>';
    for (const f of fonts) {
      const info = FONT_INFO[f.toLowerCase()] || ['00', 'auto', 'variable'];
      s += '<w:font w:name="' + OFF().esc(f) + '"><w:charset w:val="' + info[0] + '"/><w:family w:val="' + info[1] + '"/><w:pitch w:val="' + info[2] + '"/></w:font>';
    }
    return s + '</w:fonts>';
  }
  const BULLETS = [['\uF0B7', 'Symbol'], ['o', 'Courier New'], ['\uF0A7', 'Wingdings']];
  const DEC_CYCLE = ['decimal', 'lowerLetter', 'lowerRoman'];
  function bulletFor(marker, level) {
    const m = marker ? Array.from(String(marker).trim())[0] : null;
    if (!m) return BULLETS[level % 3];
    if (m === '•' || m === '\uF0B7') return BULLETS[0];
    if (m === '◦' || m === 'o') return BULLETS[1];
    if (m === '▪' || m === '\uF0A7' || m === '§') return BULLETS[2];
    return [m, null];
  }

  const asBlock = (b) => (typeof b === 'string' || typeof b === 'number' ? { type: 'paragraph', text: String(b) } : b);
  function normPage(pg, base) {
    pg = pg || {};
    const b = base || { width: 595.28, height: 841.89, margins: { top: 72, right: 72, bottom: 72, left: 72, header: 36, footer: 36, gutter: 0 } };
    let w = Math.max(72, Math.min(1584, +pg.width || b.width)), h = Math.max(72, Math.min(1584, +pg.height || b.height));
    if ((pg.orientation === 'landscape' && w < h) || (pg.orientation === 'portrait' && w > h)) { const t = w; w = h; h = t; }
    const m = Object.assign({}, b.margins);
    const pm = typeof pg.margins === 'number' ? { top: pg.margins, right: pg.margins, bottom: pg.margins, left: pg.margins } : (pg.margins || {});
    for (const k of ['top', 'right', 'bottom', 'left', 'header', 'footer', 'gutter']) if (pm[k] != null && isFinite(+pm[k])) m[k] = Math.max(0, Math.min(1584, Math.abs(+pm[k])));
    if (m.left + m.right > w - 36) { const f = (w - 36) / (m.left + m.right); m.left *= f; m.right *= f; }
    if (m.top + m.bottom > h - 36) { const f = (h - 36) / (m.top + m.bottom); m.top *= f; m.bottom *= f; }
    const out = { width: w, height: h, margins: m, columns: pg.columns || null, pageNumberStart: pg.pageNumberStart != null ? pg.pageNumberStart : null,
      startType: pg.startType || 'nextPage', titlePage: !!pg.titlePage };
    for (const k of ['header', 'footer', 'headerFirst', 'footerFirst', 'headerEven', 'footerEven']) if (pg[k] != null) out[k] = pg[k];
    return out;
  }

  async function write(model) {
    const O = OFF();
    model = model || {};
    const W = { media: [], mediaKey: new Map(), docPrId: 0, fonts: new Set(['Calibri', 'Calibri Light', 'Times New Roman']), groups: new Map(),
      lists: [], hfParts: [], hfByBlocks: new Map(), bookmarkId: 0, bookmarkNames: new Set(), evenOdd: false, textWidth: 451 };
    const listAssign = new Map();
    // footnotes / endnotes from read(): blocks carry .note and .noteNumber, body reference runs carry .note
    const noteGroups = new Map(), noteLeftover = [], notesUsed = { footnote: [], endnote: [] };
    for (const raw of Array.isArray(model.footnotes) ? model.footnotes : []) {
      const b = asBlock(raw);
      if (!b || typeof b !== 'object') continue;
      if ((b.note === 'footnote' || b.note === 'endnote') && b.noteNumber != null) {
        const k = b.note + ':' + b.noteNumber;
        let g = noteGroups.get(k);
        if (!g) { g = { type: b.note, blocks: [], id: null }; noteGroups.set(k, g); }
        g.blocks.push(b);
      } else noteLeftover.push(b);
    }
    function newPart(name) {
      const P = { name, rels: [], n: 0, byKey: new Map() };
      P.add = (type, target, external) => {
        const key = type + '\u0001' + target;
        let id = P.byKey.get(key);
        if (!id) { id = 'rId' + (++P.n); P.rels.push({ id, type, target, external: !!external }); P.byKey.set(key, id); }
        return id;
      };
      return P;
    }
    const relsXml = (P) => XML_HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      P.rels.map((r) => '<Relationship Id="' + r.id + '" Type="' + r.type + '" Target="' + O.esc(r.target) + '"' + (r.external ? ' TargetMode="External"' : '') + '/>').join('') +
      '</Relationships>';
    const docPart = newPart('word/document.xml');

    // ----- lists -----
    function assignLists(blocks) {
      let cur = null;
      for (const b of blocks) {
        if (!b || typeof b !== 'object') continue;
        const type = b.type || (b.rows ? 'table' : 'paragraph');
        if (type === 'table') { cur = null; continue; }
        if (type !== 'paragraph') continue;
        const L = b.list;
        if (!L || typeof L !== 'object') { cur = null; continue; }
        const level = clampInt(L.level || 0, 0, 8);
        let fmt = L.format;
        if (fmt !== 'bullet' && !NUM_FORMATS.has(fmt)) fmt = fmt ? 'decimal' : (L.marker && /[0-9]/.test(L.marker) ? 'decimal' : 'bullet');
        const gid = L.id != null ? 'i' + L.id : (L.numId != null ? 'n' + L.numId : null);
        let g = gid ? W.groups.get(gid) : (cur && !cur.gid ? cur : null);
        const have = g && g.levels[level];
        if (have && (have.fmt !== fmt || (fmt === 'bullet' && bulletFor(have.marker, level)[0] !== bulletFor(L.marker, level)[0]) ||
          (fmt !== 'bullet' && have.lvlText && L.lvlText && have.lvlText !== L.lvlText))) g = null;
        if (!g) { g = { gid, numId: W.lists.length + 1, levels: [] }; W.lists.push(g); if (gid) W.groups.set(gid, g); }
        if (!g.levels[level]) {
          const start = L.start != null ? L.start : (L.value != null && fmt !== 'bullet' ? L.value : 1);
          g.levels[level] = { fmt, marker: L.marker, lvlText: L.lvlText, start, suffix: L.suffix };
        }
        listAssign.set(b, { numId: g.numId, level });
        cur = g;
      }
    }
    function lvlXml(k, L) {
      let text, font = null;
      if (L.fmt === 'bullet') { const bf = bulletFor(L.marker, k); text = bf[0]; font = bf[1]; if (font) W.fonts.add(font); }
      else {
        const t = typeof L.lvlText === 'string' && L.lvlText.length < 200 && !/%[^1-9]|%$/.test(L.lvlText) ? L.lvlText : null;
        text = t != null ? t : '%' + (k + 1) + '.';
      }
      return '<w:lvl w:ilvl="' + k + '"><w:start w:val="' + clampInt(L.start != null ? L.start : 1, 0, 32767) + '"/><w:numFmt w:val="' + L.fmt + '"/>' +
        (L.suffix === 'space' || L.suffix === 'nothing' ? '<w:suff w:val="' + L.suffix + '"/>' : '') +
        '<w:lvlText w:val="' + O.esc(text) + '"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="' + 720 * (k + 1) + '" w:hanging="360"/></w:pPr>' +
        (font ? '<w:rPr><w:rFonts w:ascii="' + font + '" w:hAnsi="' + font + '" w:hint="default"/></w:rPr>' : '') + '</w:lvl>';
    }
    function numberingXml() {
      let s = XML_HEAD + '<w:numbering ' + NS_W + '>';
      for (const g of W.lists) {
        const firstDef = g.levels.find(Boolean);
        const bullets = firstDef ? firstDef.fmt === 'bullet' : true;
        s += '<w:abstractNum w:abstractNumId="' + (g.numId - 1) + '"><w:multiLevelType w:val="hybridMultilevel"/>';
        for (let k = 0; k < 9; k++) s += lvlXml(k, g.levels[k] || { fmt: bullets ? 'bullet' : DEC_CYCLE[k % 3], start: 1 });
        s += '</w:abstractNum>';
      }
      for (const g of W.lists) s += '<w:num w:numId="' + g.numId + '"><w:abstractNumId w:val="' + (g.numId - 1) + '"/></w:num>';
      return s + '</w:numbering>';
    }

    // ----- images -----
    function imageXml(img, P) {
      const bytes = img && (img.bytes instanceof Uint8Array ? img.bytes : (img.bytes ? new Uint8Array(img.bytes) : null));
      if (!bytes || !bytes.length) return '';
      let mime = O.mime(bytes);
      if (!MEDIA[mime] && img.mime && MEDIA[img.mime]) mime = img.mime;
      const ext = MEDIA[mime];
      if (!ext) return '';
      let w = +img.width || 0, h = +img.height || 0;
      if (!(w > 0 && h > 0)) {
        const nat = imageSize(bytes);
        const nw = nat ? nat.width * 72 / nat.dpiX : 144, nh = nat ? nat.height * 72 / nat.dpiY : 144;
        if (w > 0) { h = w * nh / nw; } else if (h > 0) { w = h * nw / nh; } else { w = nw; h = nh; if (w > W.textWidth) { h *= W.textWidth / w; w = W.textWidth; } }
      }
      w = Math.max(1, Math.min(w, 1584)); h = Math.max(1, Math.min(h, 1584));
      let name = W.mediaKey.get(img.bytes);
      if (!name) { name = 'image' + (W.media.length + 1) + '.' + ext; W.media.push({ name, data: bytes, ext, mime }); W.mediaKey.set(img.bytes, name); }
      const rid = P.add(REL + 'image', 'media/' + name);
      const id = ++W.docPrId, cx = Math.round(w * 12700), cy = Math.round(h * 12700);
      const c = img.crop;
      const crop = c && (c.l || c.t || c.r || c.b) ? '<a:srcRect' + ['l', 't', 'r', 'b'].map((k) => (c[k] ? ' ' + k + '="' + clampInt(c[k] * 100000, -100000000, 100000) + '"' : '')).join('') + '/>' : '';
      return '<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="' + cx + '" cy="' + cy + '"/><wp:effectExtent l="0" t="0" r="0" b="0"/>' +
        '<wp:docPr id="' + id + '" name="Picture ' + id + '"' + (img.alt ? ' descr="' + O.esc(img.alt) + '"' : '') + '/>' +
        '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
        '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="' + id + '" name="' + name + '"/><pic:cNvPicPr/></pic:nvPicPr>' +
        '<pic:blipFill><a:blip r:embed="' + rid + '"/>' + crop + '<a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
        '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>' +
        '</a:graphicData></a:graphic></wp:inline></w:drawing>';
    }

    // ----- runs -----
    function rPrXml(r, inLink) {
      let a = '';
      if (inLink) a += '<w:rStyle w:val="Hyperlink"/>';
      if (r.font && typeof r.font === 'string') {
        const f = O.esc(r.font.trim().slice(0, 64));
        if (f) { W.fonts.add(r.font.trim().slice(0, 64)); a += '<w:rFonts w:ascii="' + f + '" w:hAnsi="' + f + '"' + (isCjkFont(f) ? ' w:eastAsia="' + f + '"' : '') + ' w:cs="' + f + '"/>'; }
      }
      if (r.bold) a += '<w:b/><w:bCs/>';
      if (r.italic) a += '<w:i/><w:iCs/>';
      if (r.caps) a += '<w:caps/>'; else if (r.smallCaps) a += '<w:smallCaps/>';
      if (r.strike) a += r.doubleStrike || r.strikeStyle === 'double' ? '<w:dstrike/>' : '<w:strike/>';
      const col = colorHex(r.color); if (col) a += '<w:color w:val="' + col + '"/>';
      if (+r.size > 0) { const hp = clampInt(r.size * 2, 2, 3276); a += '<w:sz w:val="' + hp + '"/><w:szCs w:val="' + hp + '"/>'; }
      let shd = '';
      if (r.highlight) {
        const nm = typeof r.highlight === 'string' && HIGHLIGHT[r.highlight] ? r.highlight : highlightName(colorHex(r.highlight));
        if (nm) a += '<w:highlight w:val="' + nm + '"/>';
        else { const hx = colorHex(r.highlight); if (hx) shd = '<w:shd w:val="clear" w:color="auto" w:fill="' + hx + '"/>'; }
      }
      if (r.underline) a += '<w:u w:val="' + (UNDERLINES.has(r.underlineStyle) ? r.underlineStyle : 'single') + '"/>';
      a += shd;
      const va = r.vertAlign === 'superscript' || r.vertAlign === 'subscript' ? r.vertAlign : (r.note ? 'superscript' : null);
      if (va) a += '<w:vertAlign w:val="' + va + '"/>';
      return a;
    }
    function textXml(text) {
      let s = '';
      for (const p of text.split(/([\t\n])/)) {
        if (p === '\t') s += '<w:tab/>';
        else if (p === '\n') s += '<w:br/>';
        else if (p) s += '<w:t xml:space="preserve">' + O.esc(p) + '</w:t>';
      }
      return s;
    }
    function runXml(r, P, ctx, inLink) {
      if (!r || typeof r !== 'object') return '';
      if (r.noteRef) return '<w:r><w:rPr><w:rStyle w:val="' + (r.noteRef === 'endnote' ? 'Endnote' : 'Footnote') + 'Reference"/></w:rPr><w:' + r.noteRef + 'Ref/></w:r>';
      if (r.note && (ctx.kind === 'body' || ctx.kind === 'cell')) {
        const g = noteGroups.get(r.note.type + ':' + r.note.number);
        if (g && g.id == null) {
          g.id = notesUsed[g.type].length + 1; notesUsed[g.type].push(g);
          return '<w:r><w:rPr><w:rStyle w:val="' + (g.type === 'endnote' ? 'Endnote' : 'Footnote') + 'Reference"/></w:rPr><w:' + g.type + 'Reference w:id="' + g.id + '"/></w:r>';
        }
      }
      const pr = rPrXml(r, inLink), rp = pr ? '<w:rPr>' + pr + '</w:rPr>' : '';
      if (r.image) { const d = imageXml(r.image, P); return d ? '<w:r>' + rp + d + '</w:r>' : ''; }
      let text = r.text == null ? '' : String(r.text);
      if (r.tab && (!text || text === '\t')) return '<w:r>' + rp + '<w:tab/></w:r>';
      text = text.replace(/\r\n?|[\u000B\u000C\u2028\u2029]/g, '\n');
      if (r.break) {   // a run that ends with a break (text first, as in BTLayout)
        const br = r.break === 'page' ? (ctx.kind === 'body' ? '<w:br w:type="page"/>' : '<w:br/>') : r.break === 'column' ? '<w:br w:type="column"/>' : '<w:br/>';
        return '<w:r>' + rp + (text ? textXml(text) : '') + br + '</w:r>';
      }
      if (!text) return '';
      if (ctx.kind === 'hf' && /\{pages?\}/.test(text)) {
        let s = '';
        for (const p of text.split(/(\{pages?\})/)) {
          if (p === '{page}' || p === '{pages}') s += '<w:fldSimple w:instr=" ' + (p === '{page}' ? 'PAGE' : 'NUMPAGES') + ' "><w:r>' + rp + '<w:t>1</w:t></w:r></w:fldSimple>';
          else if (p) s += '<w:r>' + rp + textXml(p) + '</w:r>';
        }
        return s;
      }
      return '<w:r>' + rp + textXml(text) + '</w:r>';
    }
    function runsXml(runs, P, ctx) {
      runs = runs.map((r) => (typeof r === 'string' || typeof r === 'number' ? { text: String(r) } : r));
      let s = '', i = 0;
      while (i < runs.length) {
        const r = runs[i];
        const link = r && typeof r.link === 'string' && r.link ? r.link : null;
        if (!link) { s += runXml(r, P, ctx, false); i++; continue; }
        let j = i, inner = '';
        while (j < runs.length && runs[j] && runs[j].link === link) { inner += runXml(runs[j], P, ctx, true); j++; }
        let open = null;
        if (link[0] === '#') open = '<w:hyperlink w:anchor="' + bookmarkName(link.slice(1)) + '" w:history="1">';
        else { const url = safeUrl(link); if (url) open = '<w:hyperlink r:id="' + P.add(REL + 'hyperlink', url, true) + '" w:history="1">'; }
        s += open && inner ? open + inner + '</w:hyperlink>' : inner;
        i = j;
      }
      return s;
    }

    // ----- paragraphs -----
    function styleIdFor(b, ctx) {
      if (b.style === 'Title') return 'Title';
      const h = Math.floor(+b.headingLevel || 0);
      if (h >= 1 && h <= 6) return 'Heading' + h;
      if (ctx.kind === 'hf') return ctx.hfKind === 'footer' ? 'Footer' : 'Header';
      if (ctx.kind === 'note' && !listAssign.has(b)) return ctx.noteType === 'endnote' ? 'EndnoteText' : 'FootnoteText';
      if (listAssign.has(b)) return 'ListParagraph';
      if (KNOWN_STYLES.has(b.style) && b.style !== 'Normal' && b.style !== 'Header' && b.style !== 'Footer') return b.style;
      return null;
    }
    function paraXml(b, P, ctx, breakBefore, sect) {
      let pPr = '';
      const sid = styleIdFor(b, ctx);
      if (sid) pPr += '<w:pStyle w:val="' + sid + '"/>';
      if (b.keepNext) pPr += '<w:keepNext/>';
      if (b.keepLines) pPr += '<w:keepLines/>';
      if (b.pageBreakBefore || breakBefore) pPr += '<w:pageBreakBefore/>';
      const li = listAssign.get(b);
      if (li) pPr += '<w:numPr><w:ilvl w:val="' + li.level + '"/><w:numId w:val="' + li.numId + '"/></w:numPr>';
      if (b.borders && typeof b.borders === 'object') {
        const bx = ['top', 'left', 'bottom', 'right', 'between'].filter((k) => b.borders[k]).map((k) => borderXml(k, b.borders[k])).join('');
        if (bx) pPr += '<w:pBdr>' + bx + '</w:pBdr>';
      }
      if (b.shading) pPr += shdXml(b.shading);
      const tabs = Array.isArray(b.tabs) ? b.tabs.filter((t) => t && typeof t === 'object' && isFinite(+t.pos)).slice(0, 64) : [];
      if (tabs.length) {
        pPr += '<w:tabs>' + tabs.map((t) => '<w:tab w:val="' + (t.align === 'start' ? 'left' : t.align === 'end' ? 'right' : TAB_ALIGN.has(t.align) ? t.align : 'left') + '"' +
          (t.leader && TAB_LEADER.has(t.leader) && t.leader !== 'none' ? ' w:leader="' + t.leader + '"' : '') + ' w:pos="' + clampInt(tw(t.pos), -31680, 31680) + '"/>').join('') + '</w:tabs>';
      }
      if (b.rtl) pPr += '<w:bidi/>';
      const sp = b.spacing;
      if (sp && typeof sp === 'object') {
        let at = '';
        if (sp.before != null) at += ' w:before="' + clampInt(tw(sp.before), 0, 31680) + '"';
        if (sp.after != null) at += ' w:after="' + clampInt(tw(sp.after), 0, 31680) + '"';
        if (sp.line != null && +sp.line > 0) {
          const rule = sp.lineRule === 'exact' || sp.lineRule === 'atLeast' ? sp.lineRule : 'auto';
          at += ' w:line="' + (rule === 'auto' ? clampInt(sp.line * 240, 12, 31680) : clampInt(tw(sp.line), 1, 31680)) + '" w:lineRule="' + rule + '"';
        }
        if (at) pPr += '<w:spacing' + at + '/>';
      }
      const ind = b.indent;
      if (ind && typeof ind === 'object') {
        let at = '';
        if (ind.left != null) at += ' w:left="' + clampInt(tw(ind.left), -31680, 31680) + '"';
        if (ind.right != null) at += ' w:right="' + clampInt(tw(ind.right), -31680, 31680) + '"';
        if (+ind.hanging > 0) at += ' w:hanging="' + clampInt(tw(ind.hanging), 0, 31680) + '"';
        else if (ind.firstLine != null && +ind.firstLine !== 0) at += ' w:firstLine="' + clampInt(tw(ind.firstLine), 0, 31680) + '"';
        if (at) pPr += '<w:ind' + at + '/>';
      }
      if (b.contextualSpacing) pPr += '<w:contextualSpacing/>';
      else if (b.contextualSpacing === false && (sid === 'ListParagraph' || sid === 'Title')) pPr += '<w:contextualSpacing w:val="0"/>';
      if (b.align) pPr += '<w:jc w:val="' + (b.align === 'center' ? 'center' : b.align === 'right' ? 'right' : b.align === 'justify' ? 'both' : 'left') + '"/>';
      if (+b.markSize > 0) { const hp = clampInt(b.markSize * 2, 2, 3276); pPr += '<w:rPr><w:sz w:val="' + hp + '"/><w:szCs w:val="' + hp + '"/></w:rPr>'; }
      if (sect) pPr += sect;
      let bm = '', bmEnd = '';
      if (Array.isArray(b.bookmarks)) {
        for (const nm of b.bookmarks.slice(0, 20)) {
          const name = bookmarkName(nm);
          if (W.bookmarkNames.has(name)) continue;
          W.bookmarkNames.add(name);
          const id = W.bookmarkId++; bm += '<w:bookmarkStart w:id="' + id + '" w:name="' + name + '"/>'; bmEnd += '<w:bookmarkEnd w:id="' + id + '"/>';
        }
      }
      const runs = Array.isArray(b.runs) ? b.runs : (b.text != null ? [{ text: String(b.text) }] : []);
      return '<w:p>' + (pPr ? '<w:pPr>' + pPr + '</w:pPr>' : '') + bm + runsXml(runs, P, ctx) + bmEnd + '</w:p>';
    }
    function blocksXml(blocks, P, ctx) {
      blocks = Array.isArray(blocks) ? blocks.map(asBlock) : [];
      assignLists(blocks);
      let s = '', brk = false, lastP = false;
      for (const b of blocks) {
        if (!b || typeof b !== 'object') continue;
        const type = b.type || (b.rows ? 'table' : 'paragraph');
        if (type === 'paragraph') { s += paraXml(b, P, ctx, brk && ctx.kind === 'body'); brk = false; lastP = true; }
        else if (type === 'table') { const x = tableXml(b, P, ctx); if (x) { s += x; lastP = false; } }
        else if (type === 'pageBreak') brk = true;
      }
      if (!lastP) s += '<w:p/>';
      return s;
    }

    // ----- tables -----
    function tableXml(t, P, ctx) {
      const depth = (ctx.depth || 0) + 1;
      if (depth > 20) return '';
      const rows = (Array.isArray(t.rows) ? t.rows : []).filter((r) => r && Array.isArray(r.cells) && r.cells.some(Boolean));
      if (!rows.length) return '';
      const useRowSpan = !rows.some((r) => r.cells.some((c) => c && (c.vMerge === 'restart' || c.vMerge === 'continue')));
      const layout = [], pending = [];
      let nCols = 0;
      for (const row of rows) {
        const out = []; let col = 0;
        const take = () => {
          for (let guard = 0; guard < 1000 && pending[col] && pending[col].left > 0; guard++) {
            const p = pending[col]; p.left--;
            out.push({ cell: null, span: p.span, vm: 'continue', src: p.src }); col += p.span;
          }
        };
        for (const raw of row.cells) {
          const c = typeof raw === 'string' || typeof raw === 'number' ? { text: String(raw) } : raw;
          if (!c || typeof c !== 'object') continue;
          if (useRowSpan) take();
          const span = clampInt(c.gridSpan || c.colSpan || 1, 1, 63);
          let vm = c.vMerge === 'restart' || c.vMerge === 'continue' ? c.vMerge : null;
          if (useRowSpan) { const rs = clampInt(c.rowSpan || 1, 1, 1000); if (rs > 1) { vm = 'restart'; pending[col] = { left: rs - 1, span, src: c }; } }
          out.push({ cell: c, span, vm }); col += span;
        }
        if (useRowSpan) {
          take();
          for (let k = col; k < pending.length; k++) {
            const p = pending[k]; if (!p || p.left <= 0) continue;
            if (k > col) { out.push({ cell: null, span: k - col, vm: null, filler: true }); col = k; }
            p.left--; out.push({ cell: null, span: p.span, vm: 'continue', src: p.src }); col += p.span; k = col - 1;
          }
        }
        layout.push(out);
        if (col > nCols) nCols = col;
      }
      // grid widths (pt)
      let grid = Array.isArray(t.grid) ? t.grid.map((g) => +g || 0) : [];
      if (grid.length > nCols) nCols = grid.length;
      if (grid.length < nCols || grid.some((g) => !(g > 0))) {
        const derived = new Array(nCols).fill(0);
        for (let i = 0; i < grid.length && i < nCols; i++) if (grid[i] > 0) derived[i] = grid[i];
        for (const out of layout) { let col = 0; for (const it of out) { if (it.cell && it.span === 1 && +it.cell.width > 0 && !derived[col]) derived[col] = +it.cell.width; col += it.span; } }
        const total = +t.width > 0 ? +t.width : W.textWidth;
        const known = derived.reduce((a, b) => a + b, 0), unknown = derived.filter((g) => !g).length;
        const each = unknown ? Math.max(18, (total - known) / unknown) : 0;
        grid = derived.map((g) => g || each);
      }
      const gridTw = grid.map((g) => clampInt(tw(g), 1, 31680));
      // table properties
      const hasCellBorders = rows.some((r) => r.cells.some((c) => c && c.borders && typeof c.borders === 'object'));
      const tb = t.borders;
      let tblBorders = '';
      if (tb === null) tblBorders = '<w:tblBorders>' + ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((k) => borderXml(k, null)).join('') + '</w:tblBorders>';
      else if (tb && typeof tb === 'object') {
        const sides = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'];
        const shorthand = !sides.some((k) => k in tb) && ('width' in tb || 'color' in tb || 'style' in tb);
        tblBorders = '<w:tblBorders>' + sides.map((k) => borderXml(k, shorthand ? tb : tb[k])).join('') + '</w:tblBorders>';
      }
      const useGrid = tb === undefined && !hasCellBorders;
      let tblPr = '<w:tblPr>' + (useGrid ? '<w:tblStyle w:val="TableGrid"/>' : '') +
        (+t.width > 0 ? '<w:tblW w:w="' + clampInt(tw(t.width), 0, 31680) + '" w:type="dxa"/>' : '<w:tblW w:w="0" w:type="auto"/>');
      if (t.align === 'center' || t.align === 'right') tblPr += '<w:jc w:val="' + t.align + '"/>';
      if (+t.indent) tblPr += '<w:tblInd w:w="' + clampInt(tw(t.indent), -31680, 31680) + '" w:type="dxa"/>';
      tblPr += tblBorders + '<w:tblLayout w:type="fixed"/>';
      const cm = t.cellMargins;
      if (cm && typeof cm === 'object') {
        const mar = (k) => clampInt(tw(cm[k] != null ? cm[k] : (k === 'left' || k === 'right' ? 5.4 : 0)), 0, 31680);
        tblPr += '<w:tblCellMar>' + ['top', 'left', 'bottom', 'right'].map((k) => '<w:' + k + ' w:w="' + mar(k) + '" w:type="dxa"/>').join('') + '</w:tblCellMar>';
      }
      tblPr += '<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>';
      let s = '<w:tbl>' + tblPr + '<w:tblGrid>' + gridTw.map((g) => '<w:gridCol w:w="' + g + '"/>').join('') + '</w:tblGrid>';
      const cctx = { kind: ctx.kind === 'hf' ? 'hf' : 'cell', hfKind: ctx.hfKind, depth };
      for (let ri = 0; ri < rows.length; ri++) {
        const row = rows[ri], out = layout[ri];
        let col = 0; for (const it of out) col += it.span;
        if (col < nCols) out.push({ cell: null, span: nCols - col, vm: null, filler: true });
        let trPr = '';
        if (row.cantSplit) trPr += '<w:cantSplit/>';
        if (+row.height > 0 && row.heightRule !== 'auto') trPr += '<w:trHeight w:val="' + clampInt(tw(row.height), 1, 31680) + '" w:hRule="' + (row.heightRule === 'exact' ? 'exact' : 'atLeast') + '"/>';
        if (row.header) trPr += '<w:tblHeader/>';
        s += '<w:tr>' + (trPr ? '<w:trPr>' + trPr + '</w:trPr>' : '');
        col = 0;
        for (const it of out) {
          const c = it.cell || (it.src && !it.filler ? it.src : null);
          let w = 0; for (let k = col; k < col + it.span && k < gridTw.length; k++) w += gridTw[k];
          col += it.span;
          let tcPr = '<w:tcW w:w="' + w + '" w:type="dxa"/>';
          if (it.span > 1) tcPr += '<w:gridSpan w:val="' + it.span + '"/>';
          if (it.vm === 'restart') tcPr += '<w:vMerge w:val="restart"/>'; else if (it.vm === 'continue') tcPr += '<w:vMerge/>';
          const bd = c && c.borders && typeof c.borders === 'object' ? c.borders : (it.filler && !useGrid ? { top: null, left: null, bottom: null, right: null } : null);
          if (bd) tcPr += '<w:tcBorders>' + ['top', 'left', 'bottom', 'right'].map((k) => borderXml(k, bd[k])).join('') + '</w:tcBorders>';
          if (c && c.shading) tcPr += shdXml(c.shading);
          const va = c && c.vAlign;
          if (va === 'middle' || va === 'center') tcPr += '<w:vAlign w:val="center"/>'; else if (va === 'bottom') tcPr += '<w:vAlign w:val="bottom"/>';
          let content = '<w:p/>';
          if (it.cell && it.vm !== 'continue') {
            const blocks = Array.isArray(c.blocks) ? c.blocks : Array.isArray(c.paragraphs) ? c.paragraphs : (c.text != null ? [{ type: 'paragraph', runs: [{ text: String(c.text) }] }] : []);
            content = blocksXml(blocks, P, cctx);
          }
          s += '<w:tc><w:tcPr>' + tcPr + '</w:tcPr>' + content + '</w:tc>';
        }
        s += '</w:tr>';
      }
      return s + '</w:tbl>';
    }

    // ----- headers, footers, sections -----
    function hfRef(src, kind, type) {
      const blocks = typeof src === 'string' ? [{ type: 'paragraph', align: 'center', runs: [{ text: src }] }] : src;
      if (!Array.isArray(blocks)) return '';
      let part = W.hfByBlocks.get(src);
      if (!part) {
        const n = W.hfParts.filter((p) => p.kind === kind).length + 1;
        const name = 'word/' + kind + n + '.xml', P = newPart(name);
        const tag = kind === 'header' ? 'w:hdr' : 'w:ftr';
        const xml = XML_HEAD + '<' + tag + ' ' + NS_DOC + '>' + blocksXml(blocks, P, { kind: 'hf', hfKind: kind, depth: 0 }) + '</' + tag + '>';
        part = { name, kind, xml, P };
        W.hfParts.push(part); W.hfByBlocks.set(src, part);
      }
      return '<w:' + kind + 'Reference w:type="' + type + '" r:id="' + docPart.add(REL + kind, part.name.slice(5)) + '"/>';
    }
    function sectXml(pg) {
      let s = '<w:sectPr>';
      for (const kind of ['header', 'footer']) {
        const cap = kind;
        if (pg[cap] != null) s += hfRef(pg[cap], kind, 'default');
        if (pg[cap + 'Even'] != null) { s += hfRef(pg[cap + 'Even'], kind, 'even'); W.evenOdd = true; }
        if (pg[cap + 'First'] != null) s += hfRef(pg[cap + 'First'], kind, 'first');
      }
      const st = pg.startType;
      if (st === 'continuous' || st === 'evenPage' || st === 'oddPage' || st === 'nextColumn') s += '<w:type w:val="' + st + '"/>';
      const m = pg.margins;
      s += '<w:pgSz w:w="' + tw(pg.width) + '" w:h="' + tw(pg.height) + '"' + (pg.width > pg.height ? ' w:orient="landscape"' : '') + '/>';
      s += '<w:pgMar w:top="' + tw(m.top) + '" w:right="' + tw(m.right) + '" w:bottom="' + tw(m.bottom) + '" w:left="' + tw(m.left) + '" w:header="' +
        tw(m.header != null ? m.header : 36) + '" w:footer="' + tw(m.footer != null ? m.footer : 36) + '" w:gutter="' + tw(m.gutter || 0) + '"/>';
      if (pg.pageNumberStart != null && isFinite(+pg.pageNumberStart)) s += '<w:pgNumType w:start="' + clampInt(pg.pageNumberStart, 0, 32767) + '"/>';
      const cols = pg.columns;
      s += '<w:cols w:space="' + clampInt(tw(cols && cols.space != null ? cols.space : 36), 0, 31680) + '"' +
        (cols && +cols.count > 1 ? ' w:num="' + clampInt(cols.count, 1, 45) + '"' + (cols.separator ? ' w:sep="1"' : '') : '') + '/>';
      if (pg.headerFirst != null || pg.footerFirst != null || pg.titlePage) s += '<w:titlePg/>';
      return s + '<w:docGrid w:linePitch="360"/></w:sectPr>';
    }

    // ----- body -----
    let cur = normPage(model.page);
    W.textWidth = Math.max(72, cur.width - cur.margins.left - cur.margins.right);
    const body = (Array.isArray(model.body) ? model.body : (Array.isArray(model.blocks) ? model.blocks : [])).map(asBlock);
    assignLists(body);
    const items = [];
    let brk = false;
    for (const b of body) {
      if (!b || typeof b !== 'object') continue;
      const type = b.type || (b.rows ? 'table' : 'paragraph');
      if (type === 'paragraph') { items.push({ p: b, brk }); brk = false; }
      else if (type === 'table') { if (brk) { items.push({ raw: '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' }); brk = false; } items.push({ t: b }); }
      else if (type === 'pageBreak') brk = true;
      else if (type === 'section') {
        const sx = sectXml(cur), last = items[items.length - 1];
        if (last && last.p && !last.sect) last.sect = sx; else items.push({ p: { type: 'paragraph', runs: [] }, sect: sx });
        const pg = Object.assign({}, b.page || {});
        if (b.startType && !pg.startType) pg.startType = b.startType;
        cur = normPage(pg, cur);
      }
    }
    if (brk) items.push({ raw: '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' });
    if (!items.length || items[items.length - 1].t) items.push({ p: { type: 'paragraph', runs: [] } });
    const bctx = { kind: 'body', depth: 0 };
    let bodyXml = '';
    for (const it of items) bodyXml += it.raw || (it.t ? tableXml(it.t, docPart, bctx) : paraXml(it.p, docPart, bctx, it.brk, it.sect));
    // note blocks that no body run refers to: append them after a separator line
    const leftover = noteLeftover.slice();
    for (const g of noteGroups.values()) if (g.id == null) for (const b of g.blocks) leftover.push(b);
    if (leftover.length) {
      bodyXml += paraXml({ type: 'paragraph', runs: [], spacing: { before: 12, after: 0 }, borders: { top: { style: 'single', width: 0.5, color: [0, 0, 0], space: 1 } } }, docPart, bctx) +
        blocksXml(leftover, docPart, { kind: 'cell', depth: 0 });
    }
    bodyXml += sectXml(cur);
    // footnotes.xml / endnotes.xml for the notes that are referenced
    const noteParts = [];
    for (const type of ['footnote', 'endnote']) {
      const used = notesUsed[type];
      if (!used.length) continue;
      const name = 'word/' + type + 's.xml', P = newPart(name);
      const sep = (id, kind) => '<w:' + type + ' w:type="' + kind + '" w:id="' + id + '"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:' + kind + '/></w:r></w:p></w:' + type + '>';
      let xml = XML_HEAD + '<w:' + type + 's ' + NS_DOC + '>' + sep(-1, 'separator') + sep(0, 'continuationSeparator');
      for (const g of used) {
        const blocks = g.blocks.slice();
        const fi = blocks.findIndex((b) => !b.type || b.type === 'paragraph');
        if (fi >= 0) {
          const p0 = blocks[fi], runs = Array.isArray(p0.runs) ? p0.runs.slice() : (p0.text != null ? [{ text: String(p0.text) }] : []);
          const mark = { noteRef: type };
          if (runs.length && runs[0] && runs[0].vertAlign === 'superscript' && /^\S{1,8}$/.test(runs[0].text || '')) runs[0] = mark;
          else runs.unshift(mark, { text: ' ' });
          blocks[fi] = Object.assign({}, p0, { runs });
        } else blocks.unshift({ type: 'paragraph', runs: [{ noteRef: type }] });
        xml += '<w:' + type + ' w:id="' + g.id + '">' + blocksXml(blocks, P, { kind: 'note', noteType: type, depth: 0 }) + '</w:' + type + '>';
      }
      noteParts.push({ type, name, xml: xml + '</w:' + type + 's>', P });
      docPart.add(REL + type + 's', type + 's.xml');
    }
    const documentXml = XML_HEAD + '<w:document ' + NS_DOC + '><w:body>' + bodyXml + '</w:body></w:document>';

    // ----- package -----
    docPart.add(REL + 'styles', 'styles.xml');
    docPart.add(REL + 'settings', 'settings.xml');
    docPart.add(REL + 'fontTable', 'fontTable.xml');
    if (!W.lists.length) {   // always ship a multi-level bullet list and a multi-level numbered list definition
      W.lists.push({ gid: null, numId: 1, levels: [{ fmt: 'bullet', start: 1 }] }, { gid: null, numId: 2, levels: [{ fmt: 'decimal', start: 1 }] });
    }
    docPart.add(REL + 'numbering', 'numbering.xml');
    const settingsXml = XML_HEAD + '<w:settings ' + NS_W + '><w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/>' +
      (W.evenOdd ? '<w:evenAndOddHeaders/>' : '') + '<w:characterSpacingControl w:val="doNotCompress"/>' +
      noteParts.map((n) => '<w:' + n.type + 'Pr><w:' + n.type + ' w:id="-1"/><w:' + n.type + ' w:id="0"/></w:' + n.type + 'Pr>').join('') +
      '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>';
    const props = model.properties || model.meta || {};
    const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    const dc = (tag, v) => (v ? '<' + tag + '>' + O.esc(String(v)) + '</' + tag + '>' : '');
    const coreXml = XML_HEAD + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
      'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" ' +
      'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' + dc('dc:title', props.title) + dc('dc:subject', props.subject) +
      dc('dc:creator', props.creator || props.author || 'BlueTEXT.in') + dc('cp:keywords', props.keywords) + dc('dc:description', props.description) +
      dc('cp:lastModifiedBy', props.lastModifiedBy || 'BlueTEXT.in') + '<cp:revision>1</cp:revision>' +
      '<dcterms:created xsi:type="dcterms:W3CDTF">' + now + '</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">' + now + '</dcterms:modified></cp:coreProperties>';
    const appXml = XML_HEAD + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" ' +
      'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>BlueTEXT.in</Application><DocSecurity>0</DocSecurity>' +
      '<ScaleCrop>false</ScaleCrop><LinksUpToDate>false</LinksUpToDate><SharedDoc>false</SharedDoc><HyperlinksChanged>false</HyperlinksChanged></Properties>';
    let ct = XML_HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>';
    const exts = new Map(); for (const m of W.media) exts.set(m.ext, m.mime);
    for (const [ext, mime] of exts) ct += '<Default Extension="' + ext + '" ContentType="' + mime + '"/>';
    const ov = (part, type) => '<Override PartName="/' + part + '" ContentType="' + type + '"/>';
    ct += ov('word/document.xml', CT_W + 'document.main+xml') + ov('word/styles.xml', CT_W + 'styles+xml') + ov('word/settings.xml', CT_W + 'settings+xml') +
      ov('word/fontTable.xml', CT_W + 'fontTable+xml') + ov('word/numbering.xml', CT_W + 'numbering+xml');
    for (const p of W.hfParts) ct += ov(p.name, CT_W + p.kind + '+xml');
    for (const n of noteParts) ct += ov(n.name, CT_W + n.type + 's+xml');
    ct += ov('docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml') +
      ov('docProps/app.xml', 'application/vnd.openxmlformats-officedocument.extended-properties+xml') + '</Types>';
    const rootRels = XML_HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="' + REL + 'officeDocument" Target="word/document.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
      '<Relationship Id="rId3" Type="' + REL + 'extended-properties" Target="docProps/app.xml"/></Relationships>';
    const entries = [
      { name: '[Content_Types].xml', data: ct },
      { name: '_rels/.rels', data: rootRels },
      { name: 'docProps/core.xml', data: coreXml },
      { name: 'docProps/app.xml', data: appXml },
      { name: 'word/document.xml', data: documentXml },
      { name: 'word/_rels/document.xml.rels', data: relsXml(docPart) },
      { name: 'word/styles.xml', data: stylesXml({ body: 'Calibri', heading: 'Calibri Light' }) },
      { name: 'word/settings.xml', data: settingsXml },
    ];
    entries.push({ name: 'word/numbering.xml', data: numberingXml() });
    entries.push({ name: 'word/fontTable.xml', data: fontTableXml(Array.from(W.fonts)) });
    for (const p of W.hfParts) {
      entries.push({ name: p.name, data: p.xml });
      if (p.P.rels.length) entries.push({ name: 'word/_rels/' + p.name.slice(5) + '.rels', data: relsXml(p.P) });
    }
    for (const n of noteParts) {
      entries.push({ name: n.name, data: n.xml });
      if (n.P.rels.length) entries.push({ name: 'word/_rels/' + n.name.slice(5) + '.rels', data: relsXml(n.P) });
    }
    for (const m of W.media) entries.push({ name: 'word/media/' + m.name, data: m.data });
    return O.zip(entries, { compress: true });
  }

  const BTDocx = { read, write, imageSize, formatNumber, symbolToUnicode };
  if (typeof module !== 'undefined' && module.exports) module.exports = BTDocx;
  if (root) root.BTDocx = BTDocx;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
