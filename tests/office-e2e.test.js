'use strict';
// End-to-end tests for the Office readers/writers and the layout engine:
//   DOCX model -> BTLayout -> PDF, XLSX sheet -> BTLayout table -> PDF, PPTX slides -> text boxes, pictures and shapes -> PDF,
//   real Office files installed on this Mac (skipped when missing), and strict package checks for the three writers
//   (well-formed XML, content types, relationships, schema element order, the semantics Excel and PowerPoint insist on).
// Run: node --test tests/office-e2e.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const cp = require('child_process');
const BTPdf = require('../assets/js/pdf-core.js');
const O = require('../assets/js/office-core.js');
const D = require('../assets/js/office-docx.js');
const X = require('../assets/js/office-xlsx.js');
const PP = require('../assets/js/office-pptx.js');
const L = require('../assets/js/pdf-layout.js');

const WORD = '/Applications/Microsoft Word.app/Contents/Resources/';
const THEMES = '/Applications/Microsoft PowerPoint.app/Contents/Resources/Office Themes/';
const SYS_JPEG = '/Applications/GarageBand.app/Contents/Resources/glossary-background-01.jpg';

// =====================================================================================
// PDF inspection: a small interpreter for the content streams BTLayout and the converters write
// =====================================================================================
const WIN1252 = new TextDecoder('windows-1252');
function lex(src) {
  const ops = [];
  let args = [], i = 0;
  const n = src.length;
  const ws = (c) => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
  const delim = (c) => ws(c) || c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 47 || c === 37 || c === 123 || c === 125;
  const stack = [];
  const push = (v) => { if (stack.length) stack[stack.length - 1].push(v); else args.push(v); };
  while (i < n) {
    const c = src.charCodeAt(i);
    if (ws(c)) { i++; continue; }
    if (c === 37) { while (i < n && src[i] !== '\n' && src[i] !== '\r') i++; continue; }
    if (c === 47) { let j = i + 1; while (j < n && !delim(src.charCodeAt(j))) j++; push({ name: src.slice(i + 1, j) }); i = j; continue; }
    if (c === 40) {
      let depth = 1, j = i + 1;
      const out = [];
      while (j < n && depth) {
        const ch = src[j];
        if (ch === '\\') {
          const e = src[j + 1];
          if (/[0-7]/.test(e)) { let k = j + 1, o = ''; while (k < j + 4 && /[0-7]/.test(src[k])) o += src[k++]; out.push(parseInt(o, 8) & 255); j = k; continue; }
          const map = { n: 10, r: 13, t: 9, b: 8, f: 12 };
          if (e === '\r' || e === '\n') { j += e === '\r' && src[j + 2] === '\n' ? 3 : 2; continue; }
          out.push(map[e] != null ? map[e] : e.charCodeAt(0)); j += 2; continue;
        }
        if (ch === '(') depth++;
        else if (ch === ')') { depth--; if (!depth) break; }
        out.push(ch.charCodeAt(0) & 255); j++;
      }
      push({ str: new Uint8Array(out) }); i = j + 1; continue;
    }
    if (c === 60 && src[i + 1] !== '<') {
      const j = src.indexOf('>', i);
      const hex = src.slice(i + 1, j).replace(/\s+/g, '');
      const out = new Uint8Array(Math.ceil(hex.length / 2));
      for (let k = 0; k < out.length; k++) out[k] = parseInt((hex.substr(k * 2, 2) + '0').slice(0, 2), 16);
      push({ str: out }); i = j + 1; continue;
    }
    if (c === 91) { stack.push([]); i++; continue; }
    if (c === 93) { const a = stack.pop() || []; push(a); i++; continue; }
    if (c === 60 || c === 62) { i += 2; continue; }   // dictionaries are not used by these writers
    let j = i;
    while (j < n && !delim(src.charCodeAt(j))) j++;
    if (j === i) { i++; continue; }
    const tok = src.slice(i, j);
    i = j;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok)) push(+tok);
    else if (tok === 'true' || tok === 'false') push(tok === 'true');
    else { ops.push({ op: tok, args }); args = []; }
  }
  return ops;
}
const mul = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
function interpret(src, fonts) {
  const page = { texts: [], rects: [], images: [], shadings: 0, gstates: [], strokes: 0, ops: 0 };
  let ctm = [1, 0, 0, 1, 0, 0], fill = [0, 0, 0], stack = [];
  let tm = null, tlm = null, font = '', size = 12, tz = 100, tc = 0, tw = 0, ts = 0, path = [];
  for (const { op, args } of lex(src)) {
    page.ops++;
    const a = args;
    switch (op) {
      case 'q': stack.push({ ctm, fill, font, size, tz, tc, tw, ts }); break;
      case 'Q': { const s = stack.pop(); if (s) ({ ctm, fill, font, size, tz, tc, tw, ts } = s); break; }
      case 'cm': ctm = mul(a.slice(0, 6), ctm); break;
      case 'g': fill = [a[0], a[0], a[0]]; break;
      case 'rg': fill = a.slice(0, 3); break;
      case 'BT': tm = tlm = [1, 0, 0, 1, 0, 0]; break;
      case 'Td': tlm = mul([1, 0, 0, 1, a[0], a[1]], tlm); tm = tlm; break;
      case 'Tf': font = fonts.get(a[0].name) || a[0].name; size = a[1]; break;
      case 'Tz': tz = a[0]; break;
      case 'Tc': tc = a[0]; break;
      case 'Tw': tw = a[0]; break;
      case 'Ts': ts = a[0]; break;
      case 'Tj': {
        const codes = a[0].str, wd = L.metrics(font).widths;
        let adv = 0;
        for (const ch of codes) adv += ((wd[ch] || 0) * size + tc + (ch === 32 ? tw : 0)) * tz / 100;
        const m = mul(tm, ctm), [x, y] = apply(m, 0, ts), [x2, y2] = apply(m, adv, ts);
        const sc = Math.hypot(m[0], m[1]);
        page.texts.push({ str: WIN1252.decode(codes), x, y, x2, y2, w: Math.hypot(x2 - x, y2 - y), size: size * Math.hypot(ctm[2], ctm[3]), font, color: fill.slice(), tz, angle: Math.atan2(m[1], m[0]) * 180 / Math.PI, scale: sc });
        tm = mul([1, 0, 0, 1, adv, 0], tm);
        break;
      }
      case 're': path.push(a.slice(0, 4)); break;
      case 'f': case 'f*': case 'B': case 'b': case 'B*':
        for (const r of path) { const [x0, y0] = apply(ctm, r[0], r[1]), [x1, y1] = apply(ctm, r[0] + r[2], r[1] + r[3]); page.rects.push({ x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0), color: fill.slice() }); }
        path = []; break;
      case 'S': case 's': page.strokes++; path = []; break;
      case 'n': path = []; break;
      case 'Do': page.images.push({ name: a[0].name, ctm: ctm.slice() }); break;
      case 'sh': page.shadings++; break;
      case 'gs': page.gstates.push(a[0].name); break;
      default: break;
    }
  }
  return page;
}
async function inspect(doc) {
  const bytes = await doc.save();
  const pdf = await BTPdf.load(bytes);
  const pages = [];
  const geo = pdf.getPages();
  for (let i = 0; i < pdf.pageCount; i++) {
    const pd = pdf.getPageDict(i);
    const res = pdf.resolve(pd.get('Resources'));
    const fonts = new Map();
    const fd = res instanceof Map ? pdf.resolve(res.get('Font')) : null;
    if (fd instanceof Map) for (const [k, v] of fd) { const f = pdf.resolve(v); fonts.set(k, f instanceof Map && f.get('BaseFont') ? f.get('BaseFont').name : '?'); }
    let contents = pdf.resolve(pd.get('Contents'));
    if (!Array.isArray(contents)) contents = contents ? [contents] : [];
    let src = '';
    for (const c of contents) src += Buffer.from(await BTPdf.decodeStream(pdf.resolve(c), (v) => pdf.resolve(v))).toString('latin1') + '\n';
    const p = interpret(src, fonts);
    p.width = geo[i].width; p.height = geo[i].height; p.src = src;
    const annots = pdf.resolve(pd.get('Annots'));
    p.links = (Array.isArray(annots) ? annots : []).map((x) => pdf.resolve(x)).filter((x) => x instanceof Map).map((x) => {
      const act = pdf.resolve(x.get('A'));
      return act instanceof Map && act.get('URI') ? Buffer.from(pdf.resolve(act.get('URI')).bytes).toString('latin1') : null;
    }).filter(Boolean);
    p.xobjects = 0;
    const xo = res instanceof Map ? pdf.resolve(res.get('XObject')) : null;
    if (xo instanceof Map) p.xobjects = xo.size;
    const eg = res instanceof Map ? pdf.resolve(res.get('ExtGState')) : null;
    p.softMasks = 0;
    if (eg instanceof Map) for (const v of eg.values()) { const g = pdf.resolve(v); if (g instanceof Map && g.get('SMask')) p.softMasks++; }
    pages.push(p);
  }
  return { bytes, pdf, pages };
}
// text of a page as lines (top to bottom), items on one baseline joined
function lines(page) {
  const items = page.texts.slice().sort((a, b) => b.y - a.y || a.x - b.x);
  const out = [];
  for (const it of items) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.y - it.y) < 2.5) { last.items.push(it); last.text += (it.x - last.end > 1 ? ' ' : '') + it.str; last.end = it.x2; }
    else out.push({ y: it.y, items: [it], text: it.str, end: it.x2 });
  }
  return out;
}
const pageText = (p) => lines(p).map((l) => l.text).join('\n');
const allText = (r) => r.pages.map(pageText).join('\n');
const find = (p, s) => p.texts.find((t) => t.str.includes(s));

// =====================================================================================
// small helpers: images, packages, OOXML validation
// =====================================================================================
function png(w, h, rgb) {
  const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
  const crc = (b) => { let c = 0xFFFFFFFF; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const p = y * (w * 3 + 1) + 1 + x * 3; raw[p] = rgb ? rgb[0] : (x * 255 / w) | 0; raw[p + 1] = rgb ? rgb[1] : (y * 255 / h) | 0; raw[p + 2] = rgb ? rgb[2] : 128; }
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}
const pkg = (files) => O.zip(Object.entries(files).map(([name, data]) => ({ name, data })));
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
async function glossaryAsDocument(file) {
  // building blocks live in word/glossary/document.xml; Word inserts them with the target document's Normal style,
  // the glossary's own Normal style is a 1638pt placeholder
  const files = await O.unzip(new Uint8Array(fs.readFileSync(file)));
  files.set('_rels/.rels', O.utf8Bytes('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' + REL + 'officeDocument" Target="word/glossary/document.xml"/></Relationships>'));
  const st = files.get('word/glossary/styles.xml');
  if (st) files.set('word/glossary/styles.xml', O.utf8Bytes(O.utf8(st).replace(/<w:sz w:val="3276"\/><w:szCs w:val="3276"\/>/g, '')));
  return O.zip(Array.from(files, ([name, data]) => ({ name, data })));
}

function xmlProblems(xml) {
  const errs = [];
  let i = xml.charCodeAt(0) === 0xFEFF ? 1 : 0;
  if (xml.startsWith('<?xml', i)) i = xml.indexOf('?>', i) + 2;
  const stack = [], scopes = [new Set(['xml'])];
  let roots = 0;
  const NAME = /^[A-Za-z_][\w.-]*(:[A-Za-z_][\w.-]*)?$/;
  const badEnt = (s) => /&(?!(amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);)/.test(s);
  const badChar = (s) => /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/.test(s);
  while (i < xml.length && errs.length < 10) {
    const lt = xml.indexOf('<', i);
    const text = xml.slice(i, lt < 0 ? xml.length : lt);
    if (text) { if (!stack.length && text.trim()) errs.push('text outside the root'); if (badEnt(text)) errs.push('bad entity in text'); if (badChar(text)) errs.push('control character in text'); }
    if (lt < 0) break;
    if (xml.startsWith('<!--', lt)) { i = xml.indexOf('-->', lt) + 3; continue; }
    if (xml.startsWith('<?', lt)) { i = xml.indexOf('?>', lt) + 2; continue; }
    if (xml.startsWith('<![CDATA[', lt)) { i = xml.indexOf(']]>', lt) + 3; continue; }
    let j = lt + 1, q = null;
    for (; j < xml.length; j++) { const ch = xml[j]; if (q) { if (ch === q) q = null; } else if (ch === '"' || ch === "'") q = ch; else if (ch === '>') break; else if (ch === '<') { errs.push('< inside a tag'); break; } }
    let tag = xml.slice(lt + 1, j); i = j + 1;
    if (tag[0] === '/') { const nm = tag.slice(1).trim(); const top = stack.pop(); scopes.pop(); if (top !== nm) errs.push('</' + nm + '> closes <' + top + '>'); continue; }
    const self = tag.endsWith('/'); if (self) tag = tag.slice(0, -1);
    const nm = /^\S+/.exec(tag)[0];
    if (!NAME.test(nm)) errs.push('bad element name ' + nm);
    const decl = new Set(scopes[scopes.length - 1]);
    const attrs = [], re = /\s+([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/y;
    re.lastIndex = nm.length;
    let mm, end = nm.length;
    while ((mm = re.exec(tag))) { attrs.push([mm[1], mm[3] != null ? mm[3] : mm[4]]); end = re.lastIndex; }
    if (tag.slice(end).trim()) errs.push('bad attributes in <' + nm + '>');
    const seen = new Set();
    for (const [k, v] of attrs) {
      if (seen.has(k)) errs.push('duplicate attribute ' + k); seen.add(k);
      if (!NAME.test(k)) errs.push('bad attribute name ' + k);
      if (v.includes('<') || badEnt(v) || badChar(v)) errs.push('bad attribute value ' + k);
      if (k.startsWith('xmlns:')) decl.add(k.slice(6));
    }
    const pre = (s) => (s.includes(':') ? s.split(':')[0] : null);
    if (pre(nm) && !decl.has(pre(nm))) errs.push('undeclared prefix ' + nm);
    for (const [k] of attrs) if (pre(k) && pre(k) !== 'xmlns' && pre(k) !== 'xml' && !decl.has(pre(k))) errs.push('undeclared attribute prefix ' + k);
    if (!stack.length) roots++;
    if (!self) { stack.push(nm); scopes.push(decl); }
  }
  if (stack.length) errs.push('unclosed ' + stack.join(' > '));
  if (roots !== 1) errs.push(roots + ' root elements');
  return errs;
}
// child element order from the transitional schemas ('|' = alternatives at one position)
const ORDER_W = {
  'w:pPr': 'pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange',
  'w:rPr': 'ins del moveFrom moveTo rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath',
  'w:tblPr': 'tblStyle tblpPr tblOverlap bidiVisual tblStyleRowBandSize tblStyleColBandSize tblW jc tblCellSpacing tblInd tblBorders shd tblLayout tblCellMar tblLook tblCaption tblDescription',
  'w:tcPr': 'cnfStyle tcW gridSpan hMerge vMerge tcBorders shd noWrap tcMar textDirection tcFitText vAlign hideMark',
  'w:trPr': 'cnfStyle divId gridBefore gridAfter wBefore wAfter cantSplit trHeight tblHeader tblCellSpacing jc hidden ins del trPrChange',
  'w:sectPr': 'headerReference|footerReference footnotePr endnotePr type pgSz pgMar paperSrc pgBorders lnNumType pgNumType cols formProt vAlign noEndnote titlePg textDirection bidi rtlGutter docGrid printerSettings',
  'w:pBdr': 'top left bottom right between bar', 'w:tblBorders': 'top left bottom right insideH insideV', 'w:tcBorders': 'top left bottom right insideH insideV tl2br tr2bl',
  'w:tblCellMar': 'top left bottom right', 'w:tbl': 'tblPr tblGrid tr', 'w:tr': 'tblPrEx trPr tc',
  'w:lvl': 'start numFmt lvlRestart pStyle isLgl suff lvlText lvlPicBulletId legacy lvlJc pPr rPr',
  'w:abstractNum': 'nsid multiLevelType tmpl name styleLink numStyleLink lvl', 'w:numbering': 'numPicBullet abstractNum num numIdMacAtCleanup',
  'w:num': 'abstractNumId lvlOverride', 'w:styles': 'docDefaults latentStyles style', 'w:docDefaults': 'rPrDefault pPrDefault',
  'w:style': 'name aliases basedOn next link autoRedefine hidden uiPriority semiHidden unhideWhenUsed qFormat locked personal personalCompose personalReply rsid pPr rPr tblPr trPr tcPr tblStylePr',
  'w:font': 'altName panose1 charset family notTrueType pitch sig',
  'w:footnotePr': 'pos numFmt numStart numRestart footnote', 'w:endnotePr': 'pos numFmt numStart numRestart endnote',   // settings.xml lists the separator notes
  'wp:inline': 'wp:extent wp:effectExtent wp:docPr wp:cNvGraphicFramePr a:graphic', 'pic:pic': 'pic:nvPicPr pic:blipFill pic:spPr', 'pic:nvPicPr': 'pic:cNvPr pic:cNvPicPr',
  'pic:blipFill': 'a:blip a:srcRect a:tile|a:stretch', 'pic:spPr': 'a:xfrm a:custGeom|a:prstGeom a:noFill|a:solidFill|a:gradFill|a:blipFill|a:pattFill|a:grpFill a:ln a:effectLst|a:effectDag a:scene3d a:sp3d a:extLst',
};
const ORDER_X = {
  worksheet: 'sheetPr dimension sheetViews sheetFormatPr cols sheetData sheetCalcPr sheetProtection protectedRanges scenarios autoFilter sortState dataConsolidate customSheetViews mergeCells phoneticPr conditionalFormatting dataValidations hyperlinks printOptions pageMargins pageSetup headerFooter rowBreaks colBreaks customProperties cellWatches ignoredErrors smartTags drawing legacyDrawing legacyDrawingHF drawingHF picture oleObjects controls webPublishItems tableParts extLst',
  workbook: 'fileVersion fileSharing workbookPr workbookProtection bookViews sheets functionGroups externalReferences definedNames calcPr oleSize customWorkbookViews pivotCaches smartTagPr smartTagTypes webPublishing fileRecoveryPr webPublishObjects extLst',
  styleSheet: 'numFmts fonts fills borders cellStyleXfs cellXfs cellStyles dxfs tableStyles colors extLst', xf: 'alignment protection extLst', c: 'f v is extLst', row: 'c extLst',
  sheetView: 'pane selection pivotSelection extLst', border: 'start|left end|right top bottom diagonal vertical horizontal', patternFill: 'fgColor bgColor',
  font: 'b i strike condense extend outline shadow u vertAlign sz color name family charset scheme', si: 't r rPh phoneticPr', r: 'rPr t', sheetPr: 'tabColor outlinePr pageSetUpPr',
};
const ORDER_P = {
  'p:presentation': 'sldMasterIdLst notesMasterIdLst handoutMasterIdLst sldIdLst sldSz notesSz smartTags embeddedFontLst custShowLst photoAlbum custDataLst kinsoku defaultTextStyle modifyVerifier extLst',
  'p:sld': 'cSld clrMapOvr transition timing extLst', 'p:sldLayout': 'cSld clrMapOvr transition timing hf extLst', 'p:sldMaster': 'cSld clrMap sldLayoutIdLst transition timing hf txStyles extLst',
  'p:notesMaster': 'cSld clrMap hf notesStyle extLst', 'p:notes': 'cSld clrMapOvr extLst', 'p:cSld': 'bg spTree custDataLst controls extLst', 'p:bg': 'bgPr|bgRef',
  'p:spTree': 'nvGrpSpPr grpSpPr sp|grpSp|graphicFrame|cxnSp|pic|contentPart|mc:AlternateContent extLst', 'p:grpSp': 'nvGrpSpPr grpSpPr sp|grpSp|graphicFrame|cxnSp|pic|contentPart|mc:AlternateContent extLst',
  'p:sp': 'nvSpPr spPr style txBody extLst', 'p:nvSpPr': 'cNvPr cNvSpPr nvPr', 'p:pic': 'nvPicPr blipFill spPr style extLst', 'p:nvPicPr': 'cNvPr cNvPicPr nvPr',
  'p:cxnSp': 'nvCxnSpPr spPr style extLst', 'p:graphicFrame': 'nvGraphicFramePr xfrm a:graphic extLst', 'p:nvPr': 'ph audioCd|wavAudioFile|audioFile|videoFile|quickTimeFile custDataLst extLst',
  'p:blipFill': 'a:blip a:srcRect a:tile|a:stretch', 'p:txStyles': 'titleStyle bodyStyle otherStyle extLst', 'p:txBody': 'a:bodyPr a:lstStyle a:p',
  'p:presentationPr': 'prnPr showPr clrMru extLst', 'p:viewPr': 'normalViewPr slideViewPr outlineViewPr notesTextViewPr sorterViewPr notesViewPr gridSpacing extLst',
  'p:spPr': 'a:xfrm a:custGeom|a:prstGeom a:noFill|a:solidFill|a:gradFill|a:blipFill|a:pattFill|a:grpFill a:ln a:effectLst|a:effectDag a:scene3d a:sp3d a:extLst',
  'p:grpSpPr': 'a:xfrm a:noFill|a:solidFill|a:gradFill|a:blipFill|a:pattFill|a:grpFill a:effectLst|a:effectDag a:scene3d a:extLst',
  'p:bgPr': 'a:noFill|a:solidFill|a:gradFill|a:blipFill|a:pattFill|a:grpFill a:effectLst|a:effectDag a:extLst', 'a:xfrm': 'a:off a:ext a:chOff a:chExt',
  'a:ln': 'a:noFill|a:solidFill|a:gradFill|a:pattFill a:prstDash|a:custDash a:round|a:bevel|a:miter a:headEnd a:tailEnd a:extLst',
  'a:bodyPr': 'a:prstTxWarp a:noAutofit|a:normAutofit|a:spAutoFit a:scene3d a:sp3d a:flatTx a:extLst', 'a:p': 'a:pPr a:r|a:br|a:fld a:endParaRPr', 'a:r': 'a:rPr a:t',
  'a:pPr': 'a:lnSpc a:spcBef a:spcAft a:buClrTx|a:buClr a:buSzTx|a:buSzPct|a:buSzPts a:buFontTx|a:buFont a:buNone|a:buAutoNum|a:buChar|a:buBlip a:tabLst a:defRPr a:extLst',
  'a:rPr': 'a:ln a:noFill|a:solidFill|a:gradFill|a:blipFill|a:pattFill|a:grpFill a:effectLst|a:effectDag a:highlight a:uLnTx|a:uLn a:uFillTx|a:uFill a:latin a:ea a:cs a:sym a:hlinkClick a:hlinkMouseOver a:rtl a:extLst',
  'a:lstStyle': 'a:defPPr a:lvl1pPr a:lvl2pPr a:lvl3pPr a:lvl4pPr a:lvl5pPr a:lvl6pPr a:lvl7pPr a:lvl8pPr a:lvl9pPr a:extLst',
  'a:theme': 'a:themeElements a:objectDefaults a:extraClrSchemeLst a:custClrLst a:extLst', 'a:themeElements': 'a:clrScheme a:fontScheme a:fmtScheme a:extLst',
  'a:clrScheme': 'a:dk1 a:lt1 a:dk2 a:lt2 a:accent1 a:accent2 a:accent3 a:accent4 a:accent5 a:accent6 a:hlink a:folHlink a:extLst',
  'a:fontScheme': 'a:majorFont a:minorFont a:extLst', 'a:majorFont': 'a:latin a:ea a:cs a:font a:extLst', 'a:minorFont': 'a:latin a:ea a:cs a:font a:extLst',
  'a:fmtScheme': 'a:fillStyleLst a:lnStyleLst a:effectStyleLst a:bgFillStyleLst', 'a:tbl': 'a:tblPr a:tblGrid a:tr', 'a:tr': 'a:tc a:extLst', 'a:tc': 'a:txBody a:tcPr a:extLst',
};
ORDER_P['a:defRPr'] = ORDER_P['a:endParaRPr'] = ORDER_P['a:rPr'];
for (let k = 1; k <= 9; k++) ORDER_P['a:lvl' + k + 'pPr'] = ORDER_P['a:pPr'];
ORDER_P['a:defPPr'] = ORDER_P['a:pPr'];
function orderProblems(node, out, kind) {
  for (const c of node.children) {
    if (typeof c === 'string') continue;
    const key = kind === 'xlsx' ? O.local(c.name) : c.name;
    const rule = kind === 'xlsx' ? ORDER_X[key] : kind === 'docx' ? ORDER_W[key] : ORDER_P[key];
    if (rule) {
      const pfx = key.includes(':') ? key.split(':')[0] + ':' : '';
      const seq = rule.split(' ').map((s) => s.split('|').map((x) => (kind === 'xlsx' || x.includes(':') ? x : pfx + x)));
      let pos = 0;
      for (const k of c.children) {
        if (typeof k === 'string') continue;
        const nm = kind === 'xlsx' ? O.local(k.name) : k.name;
        const idx = seq.findIndex((alts) => alts.includes(nm));
        if (idx < 0) { out.push(key + ' has unexpected child ' + nm); continue; }
        if (idx < pos) out.push(key + ': ' + nm + ' is out of order');
        pos = idx;
      }
    }
    orderProblems(c, out, kind);
  }
  return out;
}
async function packageCheck(bytes, kind) {
  const files = await O.unzip(bytes);
  const problems = [], xml = new Map();
  const names = Array.from(files.keys());
  if (names[0] !== '[Content_Types].xml') problems.push('[Content_Types].xml is not the first entry');
  const ct = O.contentTypes(files);
  for (const [name, data] of files) {
    if (name !== '[Content_Types].xml' && !name.endsWith('.rels')) {
      const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
      if (!ct.overrides['/' + name] && !ct.defaults[ext]) problems.push('no content type for ' + name);
    }
    if (/\.(xml|rels)$/i.test(name)) {
      const text = O.utf8(data);
      for (const e of xmlProblems(text)) problems.push(name + ': ' + e);
      const x = O.parseXml(text);
      xml.set(name, x);
      for (const e of orderProblems(x, [], kind)) problems.push(name + ': ' + e);
    }
  }
  for (const p of Object.keys(ct.overrides)) if (!files.has(p.slice(1))) problems.push('content type override for a missing part ' + p);
  for (const name of names.filter((n) => n.endsWith('.rels'))) {
    const src = name.replace(/(^|\/)_rels\/([^/]*)\.rels$/, '$1$2');
    if (src && !files.has(src)) problems.push(name + ': relationships of a missing part');
    const ids = new Set();
    for (const r of O.rels(files, src).values()) {
      if (ids.has(r.id)) problems.push(name + ': duplicate id ' + r.id); ids.add(r.id);
      if (!/^http:\/\/schemas\.(openxmlformats\.org|microsoft\.com)\//.test(r.type)) problems.push(name + ': odd relationship type ' + r.type);
      if (!r.external && !files.has(r.target)) problems.push(name + ': missing target ' + r.target);
      if (r.external && !/^[a-z][a-z0-9+.-]*:[^\s"<>]*$/i.test(r.target)) problems.push(name + ': invalid external URI ' + r.target);
    }
  }
  for (const [name, x] of xml) {
    if (name.endsWith('.rels') || name === '[Content_Types].xml') continue;
    const rels = O.rels(files, name);
    const walk = (n, d) => { if (d > 200) return; for (const c of n.children) { if (typeof c === 'string') continue; for (const k in c.attrs) if (/^r:(id|embed|link|pict|dm|lo|qs|cs)$/.test(k) && !rels.has(c.attrs[k])) problems.push(name + ': dangling ' + k + '=' + c.attrs[k]); walk(c, d + 1); } };
    walk(x, 0);
  }
  const main = Array.from(O.rels(files, '').values()).find((r) => /officeDocument$/.test(r.type));
  if (!main) problems.push('no officeDocument relationship');
  const res = { files, xml, problems, main: main ? main.target : null };
  if (kind === 'xlsx') problems.push(...xlsxSemantics(res));
  if (kind === 'pptx') problems.push(...pptxSemantics(res));
  if (kind === 'docx') problems.push(...docxSemantics(res));
  return res;
}
function docxSemantics(pkgRes) {
  const { xml, main } = pkgRes, out = [];
  if (!xml.get(main)) return ['main document missing'];
  const ids = (part, tag, attr) => new Set(xml.get(part) ? O.findAll(xml.get(part), tag).map((s) => O.attr(s, attr)) : []);
  const styleIds = ids('word/styles.xml', 'w:style', 'w:styleId'), numIds = ids('word/numbering.xml', 'w:num', 'w:numId');
  const docPr = [];
  for (const [name, x] of xml) {
    if (!/^word\/(document|header\d+|footer\d+|footnotes|endnotes)\.xml$/.test(name)) continue;
    for (const s of O.findAll(x, 'w:pStyle').concat(O.findAll(x, 'w:rStyle'), O.findAll(x, 'w:tblStyle'))) if (!styleIds.has(O.attr(s, 'w:val'))) out.push(name + ': unknown style ' + O.attr(s, 'w:val'));
    for (const s of O.findAll(x, 'w:numId')) if (O.attr(s, 'w:val') !== '0' && !numIds.has(O.attr(s, 'w:val'))) out.push(name + ': unknown numId ' + O.attr(s, 'w:val'));
    for (const s of O.findAll(x, 'wp:docPr')) docPr.push(O.attr(s, 'id'));
    for (const c of O.findAll(x, 'w:tc')) { const ks = c.children.filter((k) => typeof k !== 'string' && k.name !== 'w:tcPr'); if (!ks.length || ks[ks.length - 1].name !== 'w:p') out.push(name + ': a table cell must end with a paragraph'); }
  }
  if (new Set(docPr).size !== docPr.length) out.push('duplicate wp:docPr ids');
  const body = O.find(xml.get(main), 'w:body');
  const els = body ? body.children.filter((k) => typeof k !== 'string') : [];
  if (!els.length || els[els.length - 1].name !== 'w:sectPr') out.push('the body must end with sectPr');
  return out;
}
function xlsxSemantics(pkgRes) {
  const { files, xml, main } = pkgRes, out = [];
  const Lc = (n) => O.local(n.name);
  const kids = (n, nm) => (n ? n.children.filter((c) => typeof c !== 'string' && (!nm || Lc(c) === nm)) : []);
  const kid = (n, nm) => kids(n, nm)[0] || null;
  const rootOf = (x) => (x ? x.children.find((c) => typeof c !== 'string') : null);
  const wb = rootOf(xml.get(main));
  if (!wb) return ['workbook part missing'];
  const wbRels = O.rels(files, main);
  const sheets = kids(kid(wb, 'sheets'), 'sheet');
  if (!sheets.length) out.push('workbook has no sheets');
  const names = new Set(), sheetIds = new Set();
  for (const s of sheets) {
    const nm = s.attrs.name || '', id = s.attrs.sheetId;
    if (!nm || nm.length > 31 || /[[\]:*?/\\]/.test(nm) || /^'|'$/.test(nm) || /^history$/i.test(nm)) out.push('invalid sheet name ' + JSON.stringify(nm));
    if (names.has(nm.toLowerCase())) out.push('duplicate sheet name ' + nm); names.add(nm.toLowerCase());
    if (!(+id >= 1) || sheetIds.has(id)) out.push('bad or duplicate sheetId ' + id); sheetIds.add(id);
    const rel = wbRels.get(s.attrs['r:id']);
    if (!rel || !/worksheet$/.test(rel.type)) out.push('sheet ' + nm + ' does not point to a worksheet');
  }
  let stylesName = null, sstName = null;
  for (const r of wbRels.values()) { if (/\/styles$/.test(r.type)) stylesName = r.target; if (/\/sharedStrings$/.test(r.type)) sstName = r.target; }
  const st = rootOf(stylesName && xml.get(stylesName));
  let nXf = 0, nSst = 0;
  if (!st) out.push('no styles part');
  else {
    const counted = (nm) => { const n = kid(st, nm); const list = kids(n); if (n && n.attrs.count != null && +n.attrs.count !== list.length) out.push(nm + ' count ' + n.attrs.count + ' != ' + list.length); return list; };
    const fonts = counted('fonts'), fills = counted('fills'), borders = counted('borders'), csx = counted('cellStyleXfs'), xfs = counted('cellXfs');
    counted('numFmts'); counted('cellStyles');
    nXf = xfs.length;
    if (!fonts.length || !borders.length || !csx.length || !xfs.length) out.push('styles need a font, a border, a cellStyleXf and a cellXf');
    const pf = (f) => { const p = kid(f, 'patternFill'); return p ? p.attrs.patternType : null; };
    if (fills.length < 2 || pf(fills[0]) !== 'none' || pf(fills[1]) !== 'gray125') out.push('fills must start with none and gray125');
    const fmtIds = new Set(kids(kid(st, 'numFmts'), 'numFmt').map((n) => { if (+n.attrs.numFmtId < 164) out.push('custom numFmtId below 164'); return n.attrs.numFmtId; }));
    for (const x of xfs.concat(csx)) {
      const a = x.attrs;
      if (+a.fontId >= fonts.length || +a.fillId >= fills.length || +a.borderId >= borders.length) out.push('xf refers to a missing font/fill/border');
      if (a.numFmtId != null && +a.numFmtId >= 164 && !fmtIds.has(a.numFmtId)) out.push('xf uses undefined numFmtId ' + a.numFmtId);
    }
  }
  const sst = rootOf(sstName && xml.get(sstName));
  if (sst) { nSst = kids(sst, 'si').length; if (sst.attrs.uniqueCount != null && +sst.attrs.uniqueCount !== nSst) out.push('sst uniqueCount mismatch'); }
  const ref = (s) => { const m = /^([A-Z]{1,3})(\d+)$/.exec(s || ''); if (!m) return null; let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64; return { r: +m[2], c }; };
  for (const s of sheets) {
    const rel = wbRels.get(s.attrs['r:id']), ws = rootOf(rel && xml.get(rel.target));
    if (!ws) continue;
    let lastR = 0;
    for (const row of kids(kid(ws, 'sheetData'), 'row')) {
      const r = +row.attrs.r;
      if (!(r > lastR) || r > 1048576) out.push(s.attrs.name + ': rows out of order at ' + r);
      lastR = r;
      let lastC = 0;
      for (const c of kids(row, 'c')) {
        const p = ref(c.attrs.r);
        if (!p || p.r !== r) { out.push(s.attrs.name + ': cell ' + c.attrs.r + ' outside row ' + r); continue; }
        if (!(p.c > lastC) || p.c > 16384) out.push(s.attrs.name + ': cells out of order at ' + c.attrs.r);
        lastC = p.c;
        const t = c.attrs.t || 'n', v = kid(c, 'v'), vt = v ? O.text(v) : null;
        if (!/^(n|s|b|e|str|inlineStr|d)$/.test(t)) out.push('bad cell type ' + t);
        if (t === 's' && !(vt != null && +vt >= 0 && +vt < nSst)) out.push(s.attrs.name + ': shared string index out of range at ' + c.attrs.r);
        if (t === 'n' && vt != null && !isFinite(+vt)) out.push(s.attrs.name + ': non-numeric value at ' + c.attrs.r);
        if (t === 'b' && vt != null && vt !== '0' && vt !== '1') out.push(s.attrs.name + ': bad boolean at ' + c.attrs.r);
        if (c.attrs.s != null && +c.attrs.s >= nXf) out.push(s.attrs.name + ': style index out of range at ' + c.attrs.r);
      }
    }
    const mc = kid(ws, 'mergeCells');
    if (mc) {
      const list = kids(mc, 'mergeCell');
      if (mc.attrs.count != null && +mc.attrs.count !== list.length) out.push(s.attrs.name + ': mergeCells count');
      const boxes = list.map((m) => (m.attrs.ref || '').split(':').map(ref));
      boxes.forEach((b, i) => {
        if (!b[0] || !b[1] || b[1].r < b[0].r || b[1].c < b[0].c || (b[0].r === b[1].r && b[0].c === b[1].c)) out.push(s.attrs.name + ': bad merge ' + list[i].attrs.ref);
        for (let j = 0; j < i; j++) { const o = boxes[j]; if (b[0] && b[1] && o[0] && o[1] && !(b[1].r < o[0].r || o[1].r < b[0].r || b[1].c < o[0].c || o[1].c < b[0].c)) out.push(s.attrs.name + ': overlapping merges'); }
      });
    }
  }
  return out;
}
function pptxSemantics(pkgRes) {
  const { files, xml, main } = pkgRes, out = [];
  const kids = (n, nm) => (n ? n.children.filter((c) => typeof c !== 'string' && (!nm || c.name === nm)) : []);
  const kid = (n, nm) => kids(n, nm)[0] || null;
  const root = kid(xml.get(main), 'p:presentation');
  if (!root) return ['presentation part missing'];
  const prels = O.rels(files, main);
  const types = Array.from(prels.values()).map((r) => r.type.replace(/.*\//, ''));
  for (const t of ['slideMaster', 'theme', 'presProps', 'viewProps', 'tableStyles']) if (!types.includes(t)) out.push('presentation lacks a ' + t + ' relationship');
  const big = new Set();
  for (const m of kids(kid(root, 'p:sldMasterIdLst'), 'p:sldMasterId')) {
    if (!(+m.attrs.id >= 2147483648) || big.has(m.attrs.id)) out.push('bad slide master id ' + m.attrs.id); big.add(m.attrs.id);
    const rel = prels.get(m.attrs['r:id']), master = rel && xml.get(rel.target);
    if (!master) { out.push('slide master missing'); continue; }
    const mrels = O.rels(files, rel.target);
    if (!Array.from(mrels.values()).some((r) => /\/theme$/.test(r.type))) out.push('slide master has no theme');
    for (const l of kids(kid(kid(master, 'p:sldMaster'), 'p:sldLayoutIdLst'), 'p:sldLayoutId')) {
      if (!(+l.attrs.id >= 2147483648) || big.has(l.attrs.id)) out.push('bad or reused layout id ' + l.attrs.id); big.add(l.attrs.id);
      const lr = mrels.get(l.attrs['r:id']);
      if (!lr || !/slideLayout$/.test(lr.type)) { out.push('layout id points nowhere'); continue; }
      const back = Array.from(O.rels(files, lr.target).values()).find((r) => /slideMaster$/.test(r.type));
      if (!back || back.target !== rel.target) out.push(lr.target + ' does not point back to its master');
    }
  }
  const sz = kid(root, 'p:sldSz');
  if (!sz || !(+sz.attrs.cx >= 914400 && +sz.attrs.cx <= 51206400 && +sz.attrs.cy >= 914400 && +sz.attrs.cy <= 51206400)) out.push('slide size out of range');
  if (!kid(root, 'p:notesSz')) out.push('notesSz missing');
  const sids = new Set(), hasNotesMaster = types.includes('notesMaster');
  for (const s of kids(kid(root, 'p:sldIdLst'), 'p:sldId')) {
    if (!(+s.attrs.id >= 256 && +s.attrs.id < 2147483648) || sids.has(s.attrs.id)) out.push('bad slide id ' + s.attrs.id); sids.add(s.attrs.id);
    const rel = prels.get(s.attrs['r:id']);
    if (!rel || !/\/slide$/.test(rel.type)) { out.push('slide id points nowhere'); continue; }
    const srels = Array.from(O.rels(files, rel.target).values());
    if (srels.filter((r) => /slideLayout$/.test(r.type)).length !== 1) out.push(rel.target + ' needs exactly one layout');
    const notes = srels.find((r) => /notesSlide$/.test(r.type));
    if (notes) {
      if (!hasNotesMaster) out.push('notes slide without a notes master');
      const back = Array.from(O.rels(files, notes.target).values());
      if (!back.some((r) => /\/slide$/.test(r.type) && r.target === rel.target) || !back.some((r) => /notesMaster$/.test(r.type))) out.push(notes.target + ' must point to its slide and the notes master');
    }
  }
  for (const [name, x] of xml) {
    if (!/^ppt\/(slides|slideLayouts|slideMasters|notesSlides|notesMasters)\/[^/]+\.xml$/.test(name)) continue;
    const seen = new Set();
    const walk = (n, d) => { if (d > 100) return; for (const c of n.children) { if (typeof c === 'string') continue; if (c.name === 'p:cNvPr') { const id = c.attrs.id; if (!(+id >= 1) || seen.has(id)) out.push(name + ': bad or duplicate shape id ' + id); seen.add(id); } walk(c, d + 1); } };
    walk(x, 0);
  }
  return out;
}

// =====================================================================================
// DOCX -> BTLayout -> PDF
// =====================================================================================
const IMG = png(120, 60);
function reportModel() {
  const rows = [{ header: true, cells: [{ text: 'Item', shading: [0.2, 0.3, 0.5] }, { text: 'Qty' }, { text: 'Price' }] }];
  for (let i = 1; i <= 70; i++) rows.push({ cells: [{ text: 'Item ' + i }, { text: String(i * 3) }, { text: (i * 1.25).toFixed(2) }] });
  rows.splice(3, 0, { cells: [{ text: 'Merged across two columns', colSpan: 2 }, { text: 'tall', rowSpan: 2, vAlign: 'middle' }] }, { cells: [{ text: 'a' }, { text: 'b' }] });
  return {
    properties: { title: 'Quarterly report', creator: 'BlueTEXT tests' },
    page: { width: 612, height: 792, margins: { top: 72, right: 72, bottom: 72, left: 72, header: 36, footer: 36 },
      header: [{ type: 'paragraph', align: 'right', runs: [{ text: 'Quarterly report header', size: 9 }] }], footer: 'Page {page} of {pages}' },
    body: [
      { type: 'paragraph', headingLevel: 1, runs: [{ text: 'Quarterly report' }] },
      { type: 'paragraph', align: 'justify', runs: [{ text: 'Sales grew in every region. ' }, { text: 'Bold words', bold: true }, { text: ' and ' }, { text: 'a link', link: 'https://example.com/report' },
        { text: '. More text follows so that the paragraph wraps over several lines and the justification has something to stretch. '.repeat(3) }] },
      { type: 'paragraph', list: { level: 0, format: 'bullet' }, runs: [{ text: 'First bullet' }] },
      { type: 'paragraph', list: { level: 1, format: 'bullet' }, runs: [{ text: 'Nested bullet' }] },
      { type: 'paragraph', list: { level: 0, format: 'decimal' }, runs: [{ text: 'Step one' }] },
      { type: 'paragraph', list: { level: 0, format: 'decimal' }, runs: [{ text: 'Step two' }] },
      { type: 'paragraph', runs: [{ text: 'Picture: ' }, { text: '', image: { bytes: IMG, mime: 'image/png', width: 120, height: 60 } }] },
      { type: 'table', grid: [200, 100, 100], rows },
      { type: 'pageBreak' },
      { type: 'paragraph', headingLevel: 2, runs: [{ text: 'Appendix' }] },
      { type: 'section', page: { width: 842, height: 595, orientation: 'landscape', margins: { top: 54, right: 54, bottom: 54, left: 54, header: 30, footer: 30 }, footer: 'Landscape {page}' } },
      { type: 'paragraph', runs: [{ text: 'Wide landscape section' }] },
    ],
  };
}

test('DOCX model -> BTDocx.write -> read -> BTLayout.docxToPdf: page sizes, headings, lists, tables, images, headers and footers', async () => {
  const bytes = await D.write(reportModel());
  const model = await D.read(bytes);
  const t0 = Date.now();
  const { doc, stats } = await L.docxToPdf(model);
  const ms = Date.now() - t0;
  assert.ok(ms < 3000, 'layout took ' + ms + ' ms');
  const r = await inspect(doc);
  const n = r.pages.length;
  assert.ok(n >= 3, 'pages: ' + n);
  assert.deepStrictEqual([r.pages[0].width, r.pages[0].height], [612, 792]);
  assert.deepStrictEqual([r.pages[n - 1].width, r.pages[n - 1].height], [842, 595], 'the last section is landscape A4');
  assert.strictEqual(stats.pages, n);
  const p1 = pageText(r.pages[0]);
  for (const s of ['Quarterly report', 'Sales grew', 'Bold words', 'First bullet', 'Nested bullet', 'Step one', 'Step two', 'Item 1']) assert.ok(p1.includes(s), s);
  // heading: Word's Heading 1 style (16pt, theme blue, Calibri Light)
  const h = find(r.pages[0], 'Quarterly report'), body = find(r.pages[0], 'Sales grew');
  assert.ok(h.size > body.size && h.color[2] > h.color[0] + 0.2, 'heading ' + h.size + ' ' + h.color);
  // list markers: bullet and numbers, nested items further right
  const bullets = r.pages[0].texts.filter((t) => t.str.startsWith('\u2022'));
  assert.ok(bullets.length >= 1, 'bullet marker');
  assert.ok(r.pages[0].texts.some((t) => /^1\./.test(t.str)) && r.pages[0].texts.some((t) => /^2\./.test(t.str)), 'numbered markers');
  assert.ok(find(r.pages[0], 'Nested bullet').x > find(r.pages[0], 'First bullet').x + 10, 'nested indent');
  // justified lines end at the right margin
  const justified = lines(r.pages[0]).filter((l) => l.text.includes('several lines') || l.text.includes('stretch'));
  assert.ok(justified.some((l) => Math.abs(l.end - (612 - 72)) < 1), 'a justified line ends at the margin');
  // header and footer on every page, with page numbers
  assert.ok(pageText(r.pages[0]).includes('Quarterly report header'));
  assert.ok(pageText(r.pages[0]).includes('Page 1 of ' + n));
  assert.ok(pageText(r.pages[n - 2]).includes('Page ' + (n - 1) + ' of ' + n));
  assert.ok(pageText(r.pages[n - 1]).includes('Landscape ' + n), 'the second section has its own footer');
  // the table header row repeats on the page where the table continues
  const cont = r.pages.findIndex((p, i) => i > 0 && pageText(p).includes('Item 40'));
  assert.ok(cont > 0 && pageText(r.pages[cont]).includes('Item\n') || lines(r.pages[cont]).some((l) => /^Item Qty Price$/.test(l.text)), 'header row repeated');
  // the merged cell spans two columns: its text is wider than one column without wrapping
  const merged = find(r.pages[0], 'Merged across two columns');
  assert.ok(merged && merged.w > 120, 'merged cell text on one line');
  // shading of the header cell, the picture and the link
  assert.ok(r.pages[0].rects.some((x) => Math.abs(x.color[0] - 0.2) < 0.01 && Math.abs(x.color[2] - 0.5) < 0.01), 'header cell shading');
  assert.ok(r.pages[0].images.length >= 1 && r.pages[0].xobjects >= 1, 'picture drawn');
  assert.ok(r.pages[0].links.includes('https://example.com/report'), 'link annotation');
  assert.strictEqual(r.pdf.getInfo().Title, 'Quarterly report');
  assert.strictEqual(stats.unsupportedChars, 0);
});

test('DOCX: footnotes at the bottom of their page, endnotes after the text, sections restarting page numbers', async () => {
  const long = 'Body text that fills the page with lines so that the footnote reference sits well inside the page. ';
  const model = {
    page: { width: 595.3, height: 841.9, margins: { top: 72, right: 72, bottom: 72, left: 72, header: 36, footer: 36 }, footer: '{page}' },
    body: [
      { type: 'paragraph', runs: [{ text: 'First claim' }, { text: '1', vertAlign: 'superscript', note: { type: 'footnote', number: 1 } }, { text: '. ' + long.repeat(6) }] },
      { type: 'paragraph', runs: [{ text: long.repeat(60) }] },
      { type: 'paragraph', runs: [{ text: 'Second claim' }, { text: '2', vertAlign: 'superscript', note: { type: 'footnote', number: 2 } }, { text: ' ends here.' }] },
      { type: 'section', startType: 'nextPage', page: { width: 595.3, height: 841.9, margins: { top: 72, right: 72, bottom: 72, left: 72 }, pageNumberStart: 1, footer: 'Appendix page {page}' } },
      { type: 'paragraph', runs: [{ text: 'Appendix text' }, { text: 'i', vertAlign: 'superscript', note: { type: 'endnote', number: 1 } }] },
    ],
    footnotes: [
      { type: 'paragraph', note: 'footnote', noteNumber: 1, runs: [{ text: '1', vertAlign: 'superscript', size: 9 }, { text: ' The first footnote.', size: 9 }] },
      { type: 'paragraph', note: 'footnote', noteNumber: 2, runs: [{ text: '2', vertAlign: 'superscript', size: 9 }, { text: ' The second footnote.', size: 9 }] },
      { type: 'paragraph', note: 'endnote', noteNumber: 1, runs: [{ text: 'i The only endnote.', size: 9 }] },
    ],
  };
  // through the writer and reader, so the notes are real Word footnotes
  const back = await D.read(await D.write(model));
  assert.ok(Array.isArray(back.footnotes) && back.footnotes.length >= 3, 'notes survive the round trip');
  for (const m of [model, back]) {
    const r = await inspect((await L.docxToPdf(m)).doc);
    const pageOf = (s) => r.pages.findIndex((p) => pageText(p).includes(s));
    const ref1 = pageOf('First claim'), note1 = pageOf('The first footnote.');
    assert.strictEqual(note1, ref1, 'footnote 1 on the page of its reference');
    const ref2 = pageOf('Second claim'), note2 = pageOf('The second footnote.');
    assert.ok(ref2 > ref1 && note2 === ref2, 'footnote 2 follows its reference to page ' + (ref2 + 1));
    const nt = find(r.pages[note1], 'The first footnote.'), last = lines(r.pages[ref1]).filter((l) => l.y > 100);
    assert.ok(nt.y < 72 + 80 && nt.y > 72 - 1, 'the footnote sits just above the bottom margin (y ' + nt.y.toFixed(1) + ')');
    assert.ok(last.every((l) => l.y > nt.y), 'body text stays above the footnotes');
    assert.ok(r.pages[note1].rects.some((x) => Math.abs(x.w - 144) < 0.5 && x.h <= 0.6), 'separator line');
    // the appendix restarts page numbering and the endnote follows the text
    const app = pageOf('Appendix text');
    assert.ok(pageText(r.pages[app]).includes('Appendix page 1'), pageText(r.pages[app]).slice(-60));
    assert.ok(pageOf('The only endnote.') >= app);
  }
});

test('DOCX: real Word templates and building blocks on this Mac lay out (skipped if Word is missing)', { skip: !fs.existsSync(WORD + 'QuickStyles') && 'Microsoft Word not installed' }, async () => {
  for (const f of fs.readdirSync(WORD + 'QuickStyles').filter((x) => /\.dotx$/i.test(x))) {
    const { doc, stats } = await L.docxToPdf(new Uint8Array(fs.readFileSync(WORD + 'QuickStyles/' + f)));
    assert.ok(doc.pageCount >= 1, f);
    assert.ok(stats.warnings.every((w) => !/could not be laid out|Layout error/.test(w)), f + ': ' + stats.warnings.join('; '));
  }
  const el = WORD + 'en.lproj/Document Elements/';
  if (!fs.existsSync(el)) return;
  const want = { 'Cover Pages.dotx': '[Document title]', 'Tables.dotx': 'The Greek alphabet', 'Headers.dotx': '', 'Footers.dotx': '', 'Bibliographies.dotx': '', 'Table of Contents.dotx': '', 'Equations.dotx': '', 'Watermarks.dotx': '' };
  for (const f of Object.keys(want)) {
    if (!fs.existsSync(el + f)) continue;
    const { doc, stats } = await L.docxToPdf(await glossaryAsDocument(el + f));
    assert.ok(doc.pageCount >= 1 && doc.pageCount < 60, f + ': ' + doc.pageCount + ' pages');
    if (want[f]) assert.ok(allText(await inspect(doc)).includes(want[f]), f);
    assert.ok(stats.warnings.every((w) => !/could not be laid out|Layout error/.test(w)), f + ': ' + stats.warnings.join('; '));
  }
});

// =====================================================================================
// XLSX sheet -> BTLayout table -> PDF
// =====================================================================================
async function salesWorkbook() {
  const rows = [
    [{ v: 'Regional sales', bold: true, size: 14, align: 'center' }, null, null, null, null],
    [{ v: 'Region', bold: true, fill: [0.85, 0.9, 1], border: 'thin' }, { v: 'Manager', bold: true, fill: [0.85, 0.9, 1], border: 'thin' },
      { v: 'Revenue', bold: true, fill: [0.85, 0.9, 1], border: 'thin', align: 'right' }, { v: 'Growth', bold: true, fill: [0.85, 0.9, 1], border: 'thin', align: 'right' },
      { v: 'Updated', bold: true, fill: [0.85, 0.9, 1], border: 'thin', align: 'right' }],
  ];
  for (let i = 0; i < 90; i++) {
    rows.push([{ v: 'Region ' + (i + 1), border: 'thin' }, { v: 'Manager ' + (i + 1), border: 'thin' }, { v: 1234.5 + i * 100, numFmt: '"$"#,##0.00', border: 'thin' },
      { v: (i % 7) / 40 - 0.05, numFmt: '0.0%', border: 'thin', color: i % 7 < 2 ? [0.8, 0, 0] : null }, { v: new Date(2024, 2, 15 + i), numFmt: 'yyyy-mm-dd', border: 'thin' }]);
  }
  rows.push([{ v: 'A long note in the first column that runs over the empty cells to its right without wrapping' }]);
  rows.push([{ v: 'Narrow', border: 'thin' }, { v: 'x' }, { v: 123456789.123, numFmt: '#,##0.00' }, null, null]);
  const bytes = await X.write({ sheets: [{ name: 'Sales', rows, colWidths: [14, 16, 14, 9, 12], merges: ['A1:E1'], freezeHeader: true }] });
  return X.read(bytes);
}

test('XLSX -> BTLayout table -> PDF: column widths, alignment, number formats, merged title, gridlines, repeated titles', async () => {
  const wb = await salesWorkbook();
  const sh = wb.sheets[0];
  sh.printTitles = { rows: [1, 1], cols: null };
  const { doc, stats } = await L.xlsxToPdf(wb, { gridlines: false });
  const r = await inspect(doc);
  assert.ok(r.pages.length >= 2, 'pages ' + r.pages.length);
  const p = r.pages[0], text = pageText(p);
  for (const s of ['Regional sales', 'Region 1', '$1,234.50', '$1,334.50', '-5.0%', '2.5%', '2024-03-15']) assert.ok(text.includes(s), s);
  // column positions follow the sheet's column widths (Excel width units -> points)
  const xA = find(p, 'Region 1').x, xB = find(p, 'Manager 1').x;
  assert.ok(Math.abs((xB - xA) - sh.colWidthsPt[0]) < 1.5, 'column A width ' + (xB - xA) + ' vs ' + sh.colWidthsPt[0]);
  // numbers are right aligned: their right ends line up on the column edge
  const r1 = find(p, '$1,234.50'), r2 = find(p, '$1,334.50');
  assert.ok(Math.abs(r1.x2 - r2.x2) < 0.6 && Math.abs(r1.x - r2.x) > 0.01 || Math.abs(r1.x2 - r2.x2) < 0.6, 'right aligned');
  const colC = xA - 2.25 + sh.colWidthsPt[0] + sh.colWidthsPt[1] + sh.colWidthsPt[2];   // right edge of column C
  assert.ok(Math.abs(r1.x2 - (colC - 2.25)) < 1, 'right edge ' + r1.x2 + ' vs ' + colC);
  // the merged title is centred over A..E
  const title = find(p, 'Regional sales'), total = sh.colWidthsPt.slice(0, 5).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs((title.x + title.x2) / 2 - (xA - 2.25 + total / 2)) < 2, 'title centred');
  // [Red]-style colour from the cell, fill of the header row
  assert.ok(p.texts.some((t) => t.str === '-5.0%' && t.color[0] > 0.7 && t.color[1] < 0.1), 'red number');
  assert.ok(p.rects.some((x) => Math.abs(x.color[0] - 0.85) < 0.01 && Math.abs(x.color[2] - 1) < 0.01), 'header fill');
  // print titles: the header row repeats on page 2
  assert.ok(lines(r.pages[1]).some((l) => l.text.startsWith('Region Manager Revenue')), 'repeated title row');
  // long text runs over empty cells on one line; a number too wide for its column becomes ###
  const note = r.pages.map((pp) => find(pp, 'A long note')).find(Boolean);
  assert.ok(note && note.str.includes('without wrapping') && note.w > sh.colWidthsPt[0] * 2, 'spilled text on one line');
  assert.ok(allText(r).includes('###'), 'too-wide number shows ###');
  // gridlines off: only the cell borders (black), on: light grey hairlines as well
  const grey = (pp) => pp.rects.filter((x) => Math.abs(x.color[0] - 0.7) < 0.01 && Math.abs(x.color[1] - 0.7) < 0.01).length;
  assert.strictEqual(grey(p), 0);
  const withGrid = await inspect((await L.xlsxToPdf(wb, { gridlines: true })).doc);
  assert.ok(grey(withGrid.pages[0]) > 0, 'gridlines drawn');
  assert.strictEqual(stats.unsupportedChars, 0);
});

test('XLSX: wide sheets print down then over, or fit to the page width; landscape and print areas are honoured', async () => {
  const rows = [];
  for (let r = 0; r < 30; r++) { const row = []; for (let c = 0; c < 24; c++) row.push(r === 0 ? 'Col' + (c + 1) : r * 100 + c); rows.push(row); }
  const wb = await X.read(await X.write({ sheets: [{ name: 'Wide', rows, colWidths: new Array(24).fill(10) }] }));
  // default: column groups on separate pages, every page starts with the first column of its group
  const plain = await inspect((await L.xlsxToPdf(wb)).doc);
  assert.ok(plain.pages.length >= 3, 'pages ' + plain.pages.length);
  assert.ok(pageText(plain.pages[0]).startsWith('Col1') && !pageText(plain.pages[0]).includes('Col24'));
  assert.ok(plain.pages.some((p) => /^Col\d+/.test(pageText(p)) && pageText(p).includes('Col24')));
  // fit to one page wide: one page, smaller text, the last column inside the margins
  wb.sheets[0].fitToPage = true; wb.sheets[0].fitToWidth = 1; wb.sheets[0].fitToHeight = 0;
  const fit = await inspect((await L.xlsxToPdf(wb)).doc);
  assert.strictEqual(fit.pages.length, 1);
  const last = find(fit.pages[0], 'Col24');
  assert.ok(last.size < 11 && last.x2 < fit.pages[0].width - 50.4 + 1, 'scaled text ' + last.size);
  // landscape orientation and a print area
  wb.sheets[0].orientation = 'landscape';
  wb.sheets[0].printArea = { r0: 0, c0: 0, r1: 9, c1: 3 };
  const land = await inspect((await L.xlsxToPdf(wb)).doc);
  assert.ok(land.pages[0].width > land.pages[0].height, 'landscape');
  const t = allText(land);
  assert.ok(t.includes('Col4') && !t.includes('Col5') && t.includes('903') && !t.includes('1003'), 'print area only');
});

test('XLSX: a hand-written Excel package with print settings, hidden rows and columns', async () => {
  const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const cells = (r, vals) => '<row r="' + r + '"' + (r === 3 ? ' hidden="1"' : r === 4 ? ' ht="40" customHeight="1"' : '') + '>' + vals.map((v, i) => '<c r="' + 'ABCD'[i] + r + '"><v>' + v + '</v></c>').join('') + '</row>';
  const bytes = await pkg({
    '[Content_Types].xml': HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
    '_rels/.rels': HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' + REL + 'officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': HEAD + '<workbook ' + NS + '><sheets><sheet name="Print" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' + REL + 'worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': HEAD + '<worksheet ' + NS + '><cols><col min="2" max="2" width="8" hidden="1" customWidth="1"/></cols><sheetData>' +
      cells(1, [11, 12, 13, 14]) + cells(2, [21, 22, 23, 24]) + cells(3, [31, 32, 33, 34]) + cells(4, [41, 42, 43, 44]) + '</sheetData>' +
      '<printOptions gridLines="1" horizontalCentered="1"/><pageMargins left="1" right="1" top="1" bottom="1" header="0.5" footer="0.5"/><pageSetup paperSize="1" orientation="landscape"/></worksheet>',
  });
  const wb = await X.read(bytes);
  assert.deepStrictEqual(wb.sheets[0].rowCustomHeight.slice(0, 4), [false, false, false, true]);
  const r = await inspect((await L.xlsxToPdf(bytes)).doc);
  const p = r.pages[0];
  assert.deepStrictEqual([p.width, p.height], [792, 612], 'Letter landscape');
  const t = pageText(p);
  assert.ok(t.includes('11') && t.includes('44') && !t.includes('12') && !t.includes('31'), 'hidden column B and row 3 are left out: ' + t);
  // centred horizontally between 72pt margins (numbers are right aligned: the last one ends at the table's right edge)
  const left = find(p, '11').x, right = find(p, '14').x2;
  const w = 3 * 48;   // three visible default-width columns
  assert.ok(Math.abs(right + 2.25 - (792 + w) / 2) < 1, 'centred table, right edge ' + right);
  assert.ok(p.rects.some((x) => Math.abs(x.color[0] - 0.7) < 0.01), 'gridlines');
  // the custom 40pt row keeps its height
  const y4 = find(p, '41').y, y2 = find(p, '21').y;
  assert.ok(y2 - y4 > 35, 'tall row ' + (y2 - y4));
  assert.ok(right > left);
});

// =====================================================================================
// PPTX slides -> text boxes, pictures and shapes -> PDF
// =====================================================================================
function deckModel() {
  return {
    slideWidth: 720, slideHeight: 405, title: 'Deck',
    slides: [
      { background: [0.95, 0.95, 1], notes: 'Speaker notes',
        texts: [{ x: 60, y: 40, w: 600, h: 70, anchor: 'ctr', paragraphs: [{ text: 'Launch plan', size: 40, bold: true, align: 'center', color: [0.1, 0.2, 0.5] }] },
          { x: 60, y: 130, w: 300, h: 200, paragraphs: [{ text: 'Fast', bullet: true, size: 20 }, { text: 'Private', bullet: true, size: 20 }, { text: 'Free', bullet: 'number', size: 20 }, { text: 'Visit site', size: 14, link: 'https://bluetext.in' }] },
          { x: 420, y: 300, w: 200, h: 40, rot: 30, paragraphs: [{ text: 'Rotated note', size: 16 }] }],
        images: [{ bytes: IMG, mime: 'image/png', x: 420, y: 130, w: 200, h: 100 }],
        shapes: [{ geometry: 'ellipse', x: 640, y: 330, w: 50, h: 50, fill: [1, 0.8, 0], line: { color: [0, 0, 0], width: 2 } },
          { geometry: 'roundRect', x: 20, y: 350, w: 120, h: 40, fill: [0, 0.27, 0.75], paragraphs: [{ text: 'Button', color: [1, 1, 1], size: 14, align: 'center' }] },
          { geometry: 'line', x1: 60, y1: 120, x2: 660, y2: 120, line: { color: [0.5, 0.5, 0.5], width: 1.5 } }] },
      { hidden: true, texts: [{ x: 0, y: 0, w: 200, h: 50, paragraphs: [{ text: 'Hidden slide' }] }] },
      { background: [0, 0, 0], texts: [{ x: 40, y: 40, w: 640, h: 300, anchor: 'b', paragraphs: [{ text: 'Thank you', size: 54, color: [1, 1, 1] }] }] },
    ],
  };
}

test('PPTX model -> BTPptx.write -> read -> BTLayout.pptxToPdf: one page per visible slide at slide size, text, pictures, shapes', async () => {
  const pres = await PP.read(await PP.write(deckModel()));
  assert.strictEqual(pres.slides.length, 3);
  const { doc, stats } = await L.pptxToPdf(pres);
  const r = await inspect(doc);
  assert.strictEqual(r.pages.length, 2, 'the hidden slide is left out');
  assert.deepStrictEqual([r.pages[0].width, r.pages[0].height], [720, 405]);
  const p = r.pages[0];
  // background, centred bold title, bullets, link, picture, shapes
  assert.ok(p.rects.some((x) => x.w >= 719 && x.h >= 404 && Math.abs(x.color[2] - 1) < 0.01 && x.color[0] > 0.9), 'background');
  const title = find(p, 'Launch plan');
  assert.ok(/Bold/.test(title.font) && Math.abs((title.x + title.x2) / 2 - 360) < 2, 'centred title at ' + ((title.x + title.x2) / 2).toFixed(1));
  assert.ok(title.y < 405 - 40 && title.y > 405 - 110, 'title inside its box');
  assert.ok(p.texts.some((t) => t.str.startsWith('\u2022')) && p.texts.some((t) => /^1\./.test(t.str)), 'bullet and number markers');
  assert.ok(p.links.includes('https://bluetext.in'));
  assert.ok(p.images.length >= 1, 'picture');
  const rot = find(p, 'Rotated note');
  assert.ok(Math.abs(rot.angle + 30) < 0.5, 'rotated clockwise by 30 degrees (angle ' + rot.angle.toFixed(1) + ')');
  assert.ok(find(p, 'Button') && p.strokes >= 2, 'shape text and outlines');
  assert.ok(pageText(r.pages[1]).includes('Thank you'));
  const ty = find(r.pages[1], 'Thank you').y;
  assert.ok(ty < 405 - 250, 'bottom-anchored text sits low on the slide (y ' + ty.toFixed(1) + ')');
  assert.strictEqual(stats.pages, 2);
  assert.ok(stats.warnings.length === 0, stats.warnings.join('; '));
});

test('PPTX: tables, charts, groups, gradients, custom geometry, crops, duotone pictures from slide models', async () => {
  const pres = {
    slideWidth: 960, slideHeight: 540,
    slides: [{ index: 0, hidden: false, notes: '', background: { color: null, image: null, gradient: { angle: 90, path: null, stops: [{ pos: 0, color: [1, 1, 1] }, { pos: 1, color: [0.2, 0.3, 0.6] }] } },
      shapes: [
        { type: 'table', x: 40, y: 40, w: 400, h: 120, rot: 0, flipH: false, flipV: false, geometry: 'rect', fill: null, fillAlpha: 1, line: null,
          table: { cols: [200, 200], rows: [
            { height: 40, cells: [{ text: 'Name', paragraphs: [{ runs: [{ text: 'Name', size: 18, bold: true, color: [1, 1, 1] }], align: 'left' }], fill: [0.27, 0.45, 0.77], gridSpan: 1, rowSpan: 1, hMerge: false, vMerge: false, anchor: 'ctr', borders: { l: null, r: null, t: null, b: { color: [1, 1, 1], width: 1 } } },
              { text: 'Score', paragraphs: [{ runs: [{ text: 'Score', size: 18, bold: true, color: [1, 1, 1] }], align: 'right' }], fill: [0.27, 0.45, 0.77], gridSpan: 1, rowSpan: 1, hMerge: false, vMerge: false, anchor: 'ctr' }] },
            { height: 40, cells: [{ text: 'Merged', paragraphs: [{ runs: [{ text: 'Merged row', size: 18 }] }], fill: [0.81, 0.84, 0.92], gridSpan: 2, rowSpan: 1, hMerge: false, vMerge: false, anchor: 't' },
              { text: '', paragraphs: [], fill: null, gridSpan: 1, rowSpan: 1, hMerge: true, vMerge: false }] }] } },
        { type: 'chart', x: 480, y: 40, w: 440, h: 300, rot: 0, flipH: false, flipV: false, geometry: 'rect', fill: null, fillAlpha: 1, line: null,
          chart: { kind: 'bar', barDir: 'col', title: 'Revenue by quarter', series: [{ name: '2024', categories: ['Q1', 'Q2', 'Q3', 'Q4'], values: [3, 5, 4, 7], color: [0.27, 0.45, 0.77] }, { name: '2025', categories: ['Q1', 'Q2', 'Q3', 'Q4'], values: [4, 6, 5, null], color: [0.93, 0.49, 0.19] }] } },
        { type: 'group', x: 40, y: 200, w: 300, h: 200, rot: 0, flipH: false, flipV: false, geometry: 'rect', fill: null, fillAlpha: 1, line: null, children: [
          { type: 'shape', x: 40, y: 200, w: 140, h: 90, rot: 0, flipH: false, flipV: false, geometry: 'custom', fill: [0.9, 0.2, 0.2], fillAlpha: 0.5, line: null,
            path: [{ w: 140, h: 90, fill: true, stroke: true, cmds: [['M', 0, 90], ['L', 70, 0], ['Q', 105, 45, 140, 90], ['Z']] }] },
          { type: 'shape', x: 200, y: 200, w: 140, h: 90, rot: 45, flipH: true, flipV: false, geometry: 'rightArrow', adjust: { adj1: 50000, adj2: 50000 }, fill: null, fillAlpha: 1, line: { color: [0, 0, 0], width: 3, dash: 'dash' },
            gradient: { angle: 0, path: null, stops: [{ pos: 0, color: [0, 1, 0] }, { pos: 0.5, color: [1, 1, 0] }, { pos: 1, color: [1, 0, 0] }] } },
          { type: 'image', x: 40, y: 310, w: 120, h: 90, rot: 0, flipH: false, flipV: true, geometry: 'ellipse', fill: null, fillAlpha: 1, line: { color: [0, 0, 0], width: 1 },
            image: { bytes: IMG, mime: 'image/png', crop: { l: 0.1, t: 0, r: 0.1, b: 0.2 } } },
          { type: 'image', x: 180, y: 310, w: 120, h: 90, rot: 0, flipH: false, flipV: false, geometry: 'rect', fill: null, fillAlpha: 1, line: null,
            image: { bytes: IMG, mime: 'image/png', crop: null, duotone: [[0.05, 0.1, 0.3], [0.6, 0.9, 1]] } }] },
        { type: 'line', x: 400, y: 420, w: 200, h: 0, rot: 0, flipH: false, flipV: false, geometry: 'straightConnector1', fill: null, fillAlpha: 1, points: [400, 420, 600, 420], line: { color: [0, 0, 0], width: 2, tailEnd: { type: 'triangle' } } },
        { type: 'text', x: 620, y: 380, w: 40, h: 140, rot: 0, flipH: false, flipV: false, geometry: 'rect', fill: null, fillAlpha: 1, line: null,
          text: { paragraphs: [{ runs: [{ text: 'Vertical', size: 14 }], align: 'left' }], anchor: 't', insets: { l: 2, t: 2, r: 2, b: 2 }, wrap: true, autofit: null, vertical: true, vert: 'vert' } },
        { type: 'text', x: 700, y: 400, w: 200, h: 40, rot: 0, flipH: false, flipV: false, geometry: 'rect', fill: null, fillAlpha: 1, line: null,
          text: { paragraphs: [{ runs: [{ text: 'Autofit text that is much too long for this small box and has to shrink', size: 24 }], align: 'left', lineSpacing: 1 }], anchor: 't', insets: { l: 7.2, t: 3.6, r: 7.2, b: 3.6 }, wrap: true, autofit: { fontScale: 0.8, lineReduction: 0.1 }, vertical: false } },
      ] }],
  };
  const { doc, stats } = await L.pptxToPdf(pres);
  const r = await inspect(doc);
  const p = r.pages[0], t = pageText(p);
  for (const s of ['Name', 'Score', 'Merged row', 'Revenue by quarter', '2024', '2025', 'Vertical']) assert.ok(t.includes(s), s);
  assert.ok(p.rects.some((x) => Math.abs(x.color[0] - 0.27) < 0.01 && Math.abs(x.w - 200) < 0.5), 'table cell fill');
  assert.ok(p.rects.some((x) => Math.abs(x.color[0] - 0.81) < 0.01 && Math.abs(x.w - 400) < 0.5), 'merged cell spans both columns');
  assert.ok(find(p, 'Score').x2 > find(p, 'Name').x2 + 150, 'right aligned header cell');
  assert.ok(p.rects.filter((x) => Math.abs(x.color[2] - 0.77) < 0.01 && x.h > 20 && x.w < 60).length >= 4, 'chart columns');
  assert.ok(p.shadings >= 2, 'background and arrow gradients are smooth shadings');
  assert.ok(p.softMasks >= 1, 'duotone picture uses a luminosity soft mask');
  assert.ok(p.images.length >= 1, 'cropped picture');
  assert.ok(Math.abs(Math.abs(find(p, 'Vertical').angle) - 90) < 0.5, 'vertical text turned 90 degrees');
  const auto = find(p, 'Autofit');
  assert.ok(auto.size < 24 * 0.8 + 0.01, 'autofit shrinks text (' + auto.size + ')');
  assert.ok(stats.warnings.every((w) => !/could not be drawn/.test(w)), stats.warnings.join('; '));
});

test('PPTX: every PowerPoint theme layout on this Mac renders (skipped if PowerPoint is missing)', { skip: !fs.existsSync(THEMES) && 'PowerPoint themes not installed' }, async () => {
  const files = fs.readdirSync(THEMES).filter((f) => /\.thmx$/i.test(f));
  assert.ok(files.length > 0);
  let pages = 0, masks = 0, failures = [];
  const t0 = Date.now();
  for (const f of files) {
    const pres = await PP.read(new Uint8Array(fs.readFileSync(THEMES + f)), { layouts: true });
    const { doc, stats } = await L.pptxToPdf({ slideWidth: pres.slideWidth, slideHeight: pres.slideHeight, slides: pres.layouts });
    assert.strictEqual(doc.pageCount, pres.layouts.length, f);
    pages += doc.pageCount;
    if (stats.warnings.some((w) => /could not be drawn|could not be embedded/.test(w))) failures.push(f + ': ' + stats.warnings.join('; '));
    if (f === 'Circuit.thmx') {
      const r = await inspect(doc);
      masks += r.pages[0].softMasks;
      assert.ok(/click to edit master title style/.test(pageText(r.pages[0]).replace(/\s+/g, ' ').toLowerCase()), f);
    }
  }
  assert.deepStrictEqual(failures, []);
  assert.ok(pages > 500, 'layouts ' + pages);
  if (files.includes('Circuit.thmx')) assert.ok(masks >= 1, 'the duotone background of Circuit is recoloured');
  assert.ok(Date.now() - t0 < 30000);
});

// =====================================================================================
// writers for strict consumers
// =====================================================================================
const NASTY = ['ctrl\x01\x02\x0B\x0C\x1Fchars', 'amp & lt < gt > quot " apos \'', 'emoji \uD83D\uDE00 and a lone \uD800 surrogate', '\uFFFE\uFFFF', ']]> end', 'tab\tand\nnewline\r\nCRLF', '  spaced  ', ''];

test('writers: DOCX packages pass strict checks (rich model, hostile text, real templates written back)', async () => {
  const rich = reportModel();
  rich.body.push({ type: 'paragraph', runs: NASTY.map((t) => ({ text: t, link: 'https://example.com/' + t })) });
  rich.footnotes = [{ type: 'paragraph', note: 'footnote', noteNumber: 1, runs: [{ text: 'note' }] }];
  rich.body[1].runs.push({ text: '1', vertAlign: 'superscript', note: { type: 'footnote', number: 1 } });
  for (const model of [rich, {}, { body: NASTY.map((t) => ({ type: 'paragraph', text: t })), page: { header: NASTY[0], footer: NASTY[1] } }]) {
    const { files, problems } = await packageCheck(await D.write(model), 'docx');
    assert.deepStrictEqual(problems, []);
    for (const p of ['word/document.xml', 'word/styles.xml', 'word/settings.xml', 'word/fontTable.xml', 'docProps/core.xml', 'docProps/app.xml']) assert.ok(files.has(p), p);
  }
  if (fs.existsSync(WORD + 'QuickStyles')) {
    for (const f of fs.readdirSync(WORD + 'QuickStyles').filter((x) => /\.dotx$/i.test(x))) {
      const m = await D.read(new Uint8Array(fs.readFileSync(WORD + 'QuickStyles/' + f)));
      assert.deepStrictEqual((await packageCheck(await D.write(m), 'docx')).problems, [], f);
    }
  }
});

test('writers: XLSX packages pass strict checks (styles, shared strings, cell order, merges, sheet names)', async () => {
  const wb = await salesWorkbook();
  const back = { sheets: wb.sheets.map((s) => ({ name: s.name, colWidths: s.colWidths, merges: s.merges, rows: s.rows.map((row) => row.map((c) => (c ? { v: c.v, numFmt: c.style.numFmt, bold: c.style.bold, fill: c.style.fill, align: c.style.align, border: c.style.border.top ? 'thin' : undefined } : null))) })) };
  const hostile = { title: NASTY[1], sheets: [
    { name: 'A[b]:c*d?e/f\\g' + 'x'.repeat(40), rows: [NASTY, [NaN, Infinity, -Infinity, 1e308, -0, 5e-324, 123456789012345678], [true, false, null, undefined, new Date('invalid'), new Date(1899, 0, 1)], [{ v: 'f', f: 'SUM(A1:A2)&"' + NASTY[1] + '"' }]],
      merges: ['A1:B2', 'B2:C3', 'A1:A1', 'Z9:A1', { r0: 5, c0: 5, r1: 4, c1: 4 }, 'bad'], colWidths: [-5, 'x', 1e9, 0] },
    { name: 'A[b]:c*d?e/f\\g' + 'x'.repeat(40), rows: [[1]] }, { name: '', rows: [] }, { name: 'History', rows: [[1]] }, { name: "'quoted'", rows: [[1]] }] };
  for (const model of [back, hostile, { sheets: [] }, {}]) {
    const { files, problems } = await packageCheck(await X.write(model), 'xlsx');
    assert.deepStrictEqual(problems, []);
    for (const p of ['xl/workbook.xml', 'xl/styles.xml', 'xl/_rels/workbook.xml.rels', 'docProps/core.xml']) assert.ok(files.has(p), p);
  }
  // overlapping merges are dropped (Excel reports such files as corrupt); reversed corners are normalised
  const re = await X.read(await X.write(hostile));
  const ms = re.sheets[0].merges.map((m) => [m.r0, m.c0, m.r1, m.c1]);
  assert.deepStrictEqual(ms.slice(0, 2), [[0, 0, 1, 1], [4, 4, 5, 5]]);
  assert.ok(!ms.some((m) => m[0] === 1 && m[1] === 1) && !ms.some((m) => m[2] === 8 && m[3] === 25), 'B2:C3 and A1:Z9 overlap A1:B2');
  assert.deepStrictEqual(re.sheets.map((s) => s.name).slice(3), ['History_', 'quoted']);
});

test('writers: PPTX packages pass strict checks (ids, masters, layouts, notes, shapes, hostile input)', async () => {
  const hostile = { slideWidth: 1e9, slideHeight: -3, title: NASTY[1], slides: [{ background: 'nope', notes: NASTY.join('|'), images: [{ bytes: new Uint8Array([1, 2, 3]), x: NaN, y: 'a', w: -5, h: 1e12 }],
    shapes: [{ geometry: 'notAShape', x: 0, y: 0, w: 10, h: 10, fill: 'red' }, { geometry: 'line', x1: NaN }],
    texts: NASTY.map((t, i) => ({ x: i * 10, y: 0, w: 50, h: 20, paragraphs: [{ text: t, link: 'javascript:alert(1)' }, { runs: [{ text: t, color: '#zzzzzz', size: -4 }], bullet: 'number', level: 99 }] })) }, null, 'str', { texts: null, images: 'x' }] };
  for (const model of [deckModel(), hostile, {}, { slides: [] }]) {
    const { files, problems } = await packageCheck(await PP.write(model), 'pptx');
    assert.deepStrictEqual(problems, []);
    for (const p of ['ppt/presentation.xml', 'ppt/slideMasters/slideMaster1.xml', 'ppt/slideLayouts/slideLayout1.xml', 'ppt/theme/theme1.xml', 'ppt/presProps.xml', 'ppt/viewProps.xml', 'ppt/tableStyles.xml']) assert.ok(files.has(p), p);
  }
  const back = await PP.read(await PP.write(hostile));
  assert.ok(back.slides.length >= 1 && back.slideWidth <= 4032 && back.slideHeight > 0);
});

// =====================================================================================
// robustness, performance, rendering with macOS CoreGraphics
// =====================================================================================
test('converters never throw on odd models and always return at least one page', async () => {
  const odd = [null, undefined, 42, 'text', [], {}, { body: 'x' }, { body: [null, 7, 'loose', { type: 'section' }, { type: 'table', rows: 'no' }, { type: 'paragraph', runs: [{ text: 'x', footnote: 'loose note' }] }] },
    { page: { width: -5, height: 'x', margins: null, header: () => 'fn', footer: [null] }, body: [{ type: 'paragraph', runs: [{ text: 'y', note: { type: 'footnote', number: 99 } }] }], footnotes: [null, 'x', { note: 'footnote', noteNumber: 99, runs: null }] }];
  for (const m of odd) { const { doc } = await L.docxToPdf(m); assert.ok(doc.pageCount >= 1); await doc.save(); }
  const sheets = [null, {}, { sheets: [null, 'x', { name: 'E', rows: [] }, { name: 'B', rows: [[null, { text: 'x', style: null }], 'bad', [{ v: 1, t: 'n', text: '1', style: { numFmt: '0', border: 'x' } }]], merges: [null, { r0: 5, c0: 5, r1: 1, c1: 1 }], colWidthsPt: ['a'], printArea: { r0: 99, c0: 99, r1: 0, c1: 0 } }] }];
  for (const m of sheets) { const { doc } = await L.xlsxToPdf(m); assert.ok(doc.pageCount >= 1); await doc.save(); }
  let deep = { type: 'group', children: [] }, cur = deep;
  for (let i = 0; i < 100; i++) { const c = { type: 'group', children: [{ type: 'shape', geometry: 'star5', x: i, y: i, w: 10, h: 10, fill: [1, 0, 0] }] }; cur.children.push(c); cur = c; }
  const decks = [null, {}, { slides: [null, { shapes: [null, 'x', deep, { type: 'image', image: { bytes: new Uint8Array([0xFF, 0xD8, 1, 2]) }, x: 0, y: 0, w: 10, h: 10 },
    { type: 'text', text: { paragraphs: [null, { runs: [null, { text: 'ok' }] }] }, x: NaN, y: 0, w: 1e9, h: -4 }, { type: 'chart', chart: { kind: 'pie', series: [{ values: [1, -1, 'x', 2] }] }, x: 0, y: 0, w: 100, h: 100 },
    { type: 'table', table: { cols: [], rows: [] } }, { type: 'shape', geometry: 'cloud', x: 0, y: 0, w: 5, h: 5, fill: [0, 0, 0], path: [{ cmds: [['M'], ['C', 'a'], ['Z']] }] }] }] }];
  for (const m of decks) { const { doc } = await L.pptxToPdf(m); assert.ok(doc.pageCount >= 1); await doc.save(); }
  await assert.rejects(() => L.docxToPdf(new Uint8Array([1, 2, 3, 4])), (e) => !!e.code);
});

test('performance: long documents, big sheets and many slides convert quickly', async () => {
  const body = [];
  for (let i = 0; i < 1500; i++) body.push({ type: 'paragraph', headingLevel: i % 50 === 0 ? 1 : 0, runs: [{ text: 'Paragraph ' + i + ' with some ordinary sentence text that wraps across the line. ', size: i % 50 === 0 ? 16 : 11 }, { text: 'Bold', bold: true }] });
  const rows = [];
  for (let r = 0; r < 300; r++) rows.push({ cells: [0, 1, 2, 3].map((c) => ({ text: 'r' + r + 'c' + c })) });
  body.push({ type: 'table', grid: [100, 100, 100, 100], rows });
  let t0 = Date.now();
  const d = await L.docxToPdf({ body });
  const docMs = Date.now() - t0;
  assert.ok(d.doc.pageCount > 20);
  const sheet = [];
  for (let r = 0; r < 2000; r++) sheet.push([r, 'Name ' + r, r * 1.5, new Date(2024, 0, 1 + r), r % 2 === 0]);
  const wb = await X.read(await X.write({ sheets: [{ name: 'Big', rows: sheet }] }));
  t0 = Date.now();
  const x = await L.xlsxToPdf(wb);
  const xlMs = Date.now() - t0;
  assert.ok(x.doc.pageCount > 20);
  const slides = [];
  for (let i = 0; i < 60; i++) slides.push({ texts: [{ x: 50, y: 50, w: 600, h: 80, paragraphs: [{ text: 'Slide ' + i, size: 36 }] }, { x: 50, y: 150, w: 600, h: 300, paragraphs: [1, 2, 3, 4, 5].map((k) => ({ text: 'Point ' + k, bullet: true, size: 20 })) }], images: [{ bytes: IMG, x: 700, y: 50, w: 200, h: 100 }] });
  const pres = await PP.read(await PP.write({ slides }));
  t0 = Date.now();
  const s = await L.pptxToPdf(pres);
  const pMs = Date.now() - t0;
  assert.strictEqual(s.doc.pageCount, 60);
  const t1 = Date.now();
  const bytes = await s.doc.save();
  assert.ok(bytes.length < 2e6, 'one shared image: ' + bytes.length);
  assert.ok(docMs < 4000 && xlMs < 4000 && pMs < 4000 && Date.now() - t1 < 4000, 'docx ' + docMs + ' ms, xlsx ' + xlMs + ' ms, pptx ' + pMs + ' ms');
});

test('the PDFs render with macOS CoreGraphics (sips; skipped where it cannot run)', async (t) => {
  if (!fs.existsSync('/usr/bin/sips')) { t.skip('sips not available'); return; }
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'bt-e2e-'));
  const outs = [];
  try {
    const jobs = [['docx', (await L.docxToPdf(reportModel())).doc], ['xlsx', (await L.xlsxToPdf(await salesWorkbook())).doc], ['pptx', (await L.pptxToPdf(await PP.read(await PP.write(deckModel())))).doc]];
    for (const [name, doc] of jobs) {
      const pdf = path.join(dir, name + '.pdf'), png1 = path.join(dir, name + '.png');
      fs.writeFileSync(pdf, await doc.save());
      const r = cp.spawnSync('/usr/bin/sips', ['-s', 'format', 'png', pdf, '--out', png1], { encoding: 'utf8', timeout: 30000 });
      if (r.status !== 0 || !fs.existsSync(png1)) { t.skip('sips could not render here: ' + String(r.stderr || r.stdout || r.error).split('\n')[0]); return; }
      const b = fs.readFileSync(png1);
      assert.strictEqual(b.toString('latin1', 1, 4), 'PNG');
      outs.push([name, b.readUInt32BE(16), b.readUInt32BE(20)]);
    }
    assert.deepStrictEqual(outs.map((o) => o[0]), ['docx', 'xlsx', 'pptx']);
    assert.ok(outs[2][1] > outs[2][2], 'slides render wider than tall');
  } finally {
    for (const f of fs.readdirSync(dir)) { try { fs.unlinkSync(path.join(dir, f)); } catch (e) { /* ignore */ } }
    try { fs.rmdirSync(dir); } catch (e) { /* ignore */ }
  }
});

test('system JPEG pictures embed as DCT in all three converters (skipped if unavailable)', { skip: !fs.existsSync(SYS_JPEG) && 'no system JPEG' }, async () => {
  const jpg = new Uint8Array(fs.readFileSync(SYS_JPEG));
  const d = await inspect((await L.docxToPdf({ body: [{ type: 'paragraph', runs: [{ text: '', image: { bytes: jpg, mime: 'image/jpeg', width: 100, height: 60 } }] }] })).doc);
  const s = await inspect((await L.pptxToPdf({ slideWidth: 400, slideHeight: 300, slides: [{ shapes: [{ type: 'image', x: 0, y: 0, w: 400, h: 300, image: { bytes: jpg, mime: 'image/jpeg' } }] }] })).doc);
  for (const r of [d, s]) {
    assert.ok(r.pages[0].images.length >= 1);
    assert.ok(/DCTDecode/.test(Buffer.from(r.bytes).toString('latin1')), 'JPEG passed through');
  }
});
