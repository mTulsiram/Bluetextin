'use strict';
// Tests for assets/js/office-docx.js (BTDocx). Run: node --test tests/office-docx.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const zlib = require('zlib');
const O = require('../assets/js/office-core.js');
const D = require('../assets/js/office-docx.js');

// ---------- helpers: hand-written packages that mimic Word output ----------
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';
const NS = 'xmlns:wpc="http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas" ' +
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:o="urn:schemas-microsoft-com:office:office" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" ' +
  'xmlns:v="urn:schemas-microsoft-com:vml" xmlns:wp14="http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:w10="urn:schemas-microsoft-com:office:word" ' +
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" ' +
  'xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" ' +
  'mc:Ignorable="w14 wp14"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const A_NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const PIC_NS = 'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const SECT = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/><w:cols w:space="708"/></w:sectPr>';

const docXml = (body, sect) => HEAD + '<w:document ' + NS + '><w:body>' + body + (sect === undefined ? SECT : sect) + '</w:body></w:document>';
const P = (inner, ppr) => '<w:p>' + (ppr ? '<w:pPr>' + ppr + '</w:pPr>' : '') + inner + '</w:p>';
const R = (text, rpr) => '<w:r>' + (rpr ? '<w:rPr>' + rpr + '</w:rPr>' : '') + '<w:t xml:space="preserve">' + text + '</w:t></w:r>';

const THEME = HEAD + '<a:theme ' + A_NS + ' name="Office Theme"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>' +
  '<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>' +
  '<a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:hlink><a:srgbClr val="0563C1"/></a:hlink></a:clrScheme>' +
  '<a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri Light" panose="020F0302020204030204"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>' +
  '<a:minorFont><a:latin typeface="Calibri" panose="020F0502020204030204"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>' +
  '<a:fmtScheme name="Office"/></a:themeElements></a:theme>';

const STYLES = HEAD + '<w:styles ' + NS + '><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:eastAsiaTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi" w:cstheme="minorBidi"/>' +
  '<w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US" w:eastAsia="en-US" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>' +
  '<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
  '<w:latentStyles w:defLockedState="0" w:defUIPriority="99" w:defSemiHidden="0" w:defUnhideWhenUsed="0" w:defQFormat="0" w:count="376"><w:lsdException w:name="Normal" w:uiPriority="0" w:qFormat="1"/></w:latentStyles>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
  '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style>' +
  '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/>' +
  '<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:link w:val="Heading1Char"/><w:uiPriority w:val="9"/><w:qFormat/>' +
  '<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="240" w:after="0"/><w:outlineLvl w:val="0"/></w:pPr>' +
  '<w:rPr><w:rFonts w:asciiTheme="majorHAnsi" w:eastAsiaTheme="majorEastAsia" w:hAnsiTheme="majorHAnsi" w:cstheme="majorBidi"/><w:b/><w:color w:val="2F5496" w:themeColor="accent1" w:themeShade="BF"/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:customStyle="1" w:styleId="MyHeading"><w:name w:val="My Heading"/><w:basedOn w:val="Heading1"/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:i/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="berschrift2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="26"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:rPr><w:sz w:val="56"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:customStyle="1" w:styleId="Body"><w:name w:val="Body"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="120" w:line="360" w:lineRule="exact"/>' +
  '<w:ind w:firstLine="360"/><w:jc w:val="both"/></w:pPr><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><w:color w:val="333333"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="ListBullet"><w:name w:val="List Bullet"/><w:basedOn w:val="Normal"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr><w:contextualSpacing/></w:pPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720"/><w:contextualSpacing/></w:pPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:basedOn w:val="Normal"/><w:pPr><w:tabs><w:tab w:val="center" w:pos="4513"/><w:tab w:val="right" w:pos="9026"/></w:tabs><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:style>' +
  '<w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="22"/><w:qFormat/><w:rPr><w:b/><w:bCs/></w:rPr></w:style>' +
  '<w:style w:type="character" w:customStyle="1" w:styleId="Emph"><w:name w:val="Emph"/><w:basedOn w:val="DefaultParagraphFont"/><w:rPr><w:i/><w:color w:val="FF0000"/></w:rPr></w:style>' +
  '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:basedOn w:val="DefaultParagraphFont"/><w:rPr><w:color w:val="0563C1" w:themeColor="hyperlink"/><w:u w:val="single"/></w:rPr></w:style>' +
  '<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>' +
  '<w:style w:type="table" w:styleId="GridTable4"><w:name w:val="Grid Table 4"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="49"/>' +
  '<w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:tblPr><w:tblStyleRowBandSize w:val="1"/><w:tblStyleColBandSize w:val="1"/><w:tblBorders>' +
  '<w:top w:val="single" w:sz="4" w:space="0" w:color="666666"/><w:left w:val="single" w:sz="4" w:space="0" w:color="666666"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="666666"/>' +
  '<w:right w:val="single" w:sz="4" w:space="0" w:color="666666"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="666666"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="666666"/></w:tblBorders></w:tblPr>' +
  '<w:tblStylePr w:type="firstRow"><w:rPr><w:b/><w:bCs/><w:color w:val="FFFFFF"/></w:rPr><w:tblPr/><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="000000"/></w:tcPr></w:tblStylePr>' +
  '<w:tblStylePr w:type="firstCol"><w:rPr><w:b/><w:bCs/></w:rPr></w:tblStylePr>' +
  '<w:tblStylePr w:type="band1Horz"><w:tblPr/><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="CCCCCC"/></w:tcPr></w:tblStylePr></w:style>' +
  '</w:styles>';

const NUMBERING = HEAD + '<w:numbering ' + NS + '>' +
  '<w:abstractNum w:abstractNumId="0" w15:restartNumberingAfterBreak="0" xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"><w:nsid w:val="1A2B3C4D"/><w:multiLevelType w:val="hybridMultilevel"/><w:tmpl w:val="0409000F"/>' +
  '<w:lvl w:ilvl="0" w:tplc="04090001"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="\uF0B7"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol" w:hint="default"/></w:rPr></w:lvl>' +
  '<w:lvl w:ilvl="1" w:tplc="04090003"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="o"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New" w:hint="default"/></w:rPr></w:lvl>' +
  '<w:lvl w:ilvl="2" w:tplc="04090005"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="\uF0A7"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="2160" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Wingdings" w:hAnsi="Wingdings" w:hint="default"/></w:rPr></w:lvl>' +
  '</w:abstractNum>' +
  '<w:abstractNum w:abstractNumId="1"><w:nsid w:val="2B3C4D5E"/><w:multiLevelType w:val="multilevel"/>' +
  '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="360" w:hanging="360"/></w:pPr></w:lvl>' +
  '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1.%2)"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="792" w:hanging="432"/></w:pPr></w:lvl>' +
  '<w:lvl w:ilvl="2"><w:start w:val="1"/><w:numFmt w:val="lowerRoman"/><w:lvlText w:val="(%3)"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="1224" w:hanging="504"/></w:pPr></w:lvl>' +
  '<w:lvl w:ilvl="3"><w:start w:val="5"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="%4"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="1728" w:hanging="648"/></w:pPr></w:lvl>' +
  '<w:lvl w:ilvl="4"><w:start w:val="1"/><w:numFmt w:val="upperLetter"/><w:lvlRestart w:val="0"/><w:lvlText w:val="%5."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="2232" w:hanging="792"/></w:pPr></w:lvl>' +
  '<w:lvl w:ilvl="5"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:isLgl/><w:lvlText w:val="%1.%2.%6"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="2736" w:hanging="936"/></w:pPr></w:lvl>' +
  '</w:abstractNum>' +
  '<w:abstractNum w:abstractNumId="2"><w:nsid w:val="3C4D5E6F"/><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/>' +
  '<mc:AlternateContent><mc:Choice Requires="w14"><w:numFmt w:val="custom" w:format="001, 002, 003, ..."/></mc:Choice><mc:Fallback><w:numFmt w:val="decimal"/></mc:Fallback></mc:AlternateContent>' +
  '<w:lvlText w:val="%1"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>' +
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>' +
  '<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>' +
  '<w:num w:numId="3"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>' +
  '<w:num w:numId="4"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="10"/></w:lvlOverride></w:num>' +
  '<w:num w:numId="5"><w:abstractNumId w:val="2"/></w:num>' +
  '</w:numbering>';

function png(w, h, dpi) {
  const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
  const crc = (b) => { let c = 0xFFFFFFFF; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const p = y * (w * 3 + 1) + 1 + x * 3; raw[p] = (x * 255 / w) | 0; raw[p + 1] = (y * 255 / h) | 0; raw[p + 2] = 128; }
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', ihdr)];
  if (dpi) { const ph = Buffer.alloc(9); const ppm = Math.round(dpi / 0.0254); ph.writeUInt32BE(ppm, 0); ph.writeUInt32BE(ppm, 4); ph[8] = 1; parts.push(chunk('pHYs', ph)); }
  parts.push(chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)));
  return new Uint8Array(Buffer.concat(parts));
}
function jpegHeader(w, h) {   // SOI, APP0 JFIF (72 dpi), SOF0, EOI: enough for size sniffing
  return new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 0x4A, 0x46, 0x49, 0x46, 0, 1, 1, 1, 0, 72, 0, 72, 0, 0,
    0xFF, 0xC0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0, 0xFF, 0xD9]);
}
function gifHeader(w, h) { return new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, w & 255, w >> 8, h & 255, h >> 8, 0, 0, 0, 0x3B, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]); }

// parts: {'word/document.xml': xml, ...}; rels: per part name -> [[id, typeTail, target, external?]]
async function makeDocx(parts, rels, opts) {
  opts = opts || {};
  const files = [];
  const ct = [];
  for (const name of Object.keys(parts)) {
    let type = 'application/xml';
    if (name === 'word/document.xml') type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
    else if (/word\/(header|footer)\d*\.xml$/.test(name)) type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.' + (name.includes('header') ? 'header' : 'footer') + '+xml';
    if (type !== 'application/xml') ct.push('<Override PartName="/' + name + '" ContentType="' + type + '"/>');
    files.push({ name, data: parts[name] });
  }
  files.unshift({ name: '[Content_Types].xml', data: HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>' + ct.join('') + '</Types>' });
  files.push({ name: '_rels/.rels', data: HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="' + REL + 'officeDocument" Target="' + (opts.main || 'word/document.xml') + '"/></Relationships>' });
  for (const part of Object.keys(rels || {})) {
    const k = part.lastIndexOf('/');
    files.push({ name: part.slice(0, k + 1) + '_rels/' + part.slice(k + 1) + '.rels', data: HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      rels[part].map(([id, type, target, ext]) => '<Relationship Id="' + id + '" Type="' + (type.includes('/') ? type : REL + type) + '" Target="' + O.esc(target) + '"' + (ext ? ' TargetMode="External"' : '') + '/>').join('') + '</Relationships>' });
  }
  return O.zip(files, { compress: true });
}
const stdRels = (extra) => [['rId1', 'styles', 'styles.xml'], ['rId2', 'numbering', 'numbering.xml'], ['rId3', 'theme', 'theme/theme1.xml']].concat(extra || []);
async function readDoc(body, extraParts, extraRels, sect) {
  const parts = Object.assign({ 'word/document.xml': docXml(body, sect), 'word/styles.xml': STYLES, 'word/numbering.xml': NUMBERING, 'word/theme/theme1.xml': THEME }, extraParts || {});
  const relMap = { 'word/document.xml': stdRels(extraRels && extraRels['word/document.xml']) };
  for (const k of Object.keys(extraRels || {})) if (k !== 'word/document.xml') relMap[k] = extraRels[k];
  return D.read(await makeDocx(parts, relMap));
}
const paras = (blocks) => blocks.filter((b) => b.type === 'paragraph');
const textOf = (b) => b.runs.map((r) => r.text).join('');
const near = (a, b, eps) => Math.abs(a - b) <= (eps || 0.01);
const rgb = (c) => (c ? c.map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('').toUpperCase() : null);

// ---------- reader ----------
test('styles: docDefaults, basedOn chains, theme fonts, character styles, heading levels', async () => {
  const m = await readDoc(
    P(R('Doc Title'), '<w:pStyle w:val="Title"/>') +
    P(R('Chapter'), '<w:pStyle w:val="MyHeading"/>') +
    P(R('Section'), '<w:pStyle w:val="berschrift2"/>') +
    P(R('Outline 3'), '<w:outlineLvl w:val="2"/>') +
    P(R('Plain ') + R('strong', '<w:rStyle w:val="Strong"/>') + R('auto', '<w:rStyle w:val="Emph"/><w:color w:val="auto"/>') + R('red', '<w:rStyle w:val="Emph"/>'), '<w:pStyle w:val="Body"/>') +
    P(R('Normal para')) +
    P(R('notbold', '<w:rStyle w:val="Strong"/>') + R(' bold'), '<w:pStyle w:val="Heading1"/>') +
    P(R('unknown style'), '<w:pStyle w:val="DoesNotExist"/>'));
  assert.deepStrictEqual(m.warnings, []);
  const ps = paras(m.body);
  assert.strictEqual(ps.length, 8);
  assert.strictEqual(ps[0].headingLevel, 1); assert.strictEqual(ps[0].style, 'Title');
  assert.strictEqual(ps[0].runs[0].size, 28); assert.strictEqual(ps[0].runs[0].font, 'Calibri');
  const h = ps[1];
  assert.strictEqual(h.headingLevel, 1); assert.strictEqual(h.align, 'center'); assert.strictEqual(h.styleName, 'My Heading');
  assert.ok(h.keepNext && h.keepLines);
  assert.strictEqual(h.spacing.before, 12); assert.strictEqual(h.spacing.after, 0);
  assert.deepStrictEqual([h.runs[0].bold, h.runs[0].italic, h.runs[0].size, h.runs[0].font, rgb(h.runs[0].color)], [true, true, 16, 'Calibri Light', '2F5496']);
  assert.strictEqual(ps[2].headingLevel, 2); assert.strictEqual(ps[2].runs[0].size, 13);
  assert.strictEqual(ps[3].headingLevel, 3);
  const b = ps[4];
  assert.strictEqual(b.align, 'justify'); assert.strictEqual(b.indent.firstLine, 18);
  assert.deepStrictEqual(b.spacing, { before: 6, after: 8, line: 18, lineRule: 'exact' });
  assert.deepStrictEqual(b.runs.map((r) => r.text), ['Plain ', 'strong', 'auto', 'red']);
  assert.strictEqual(b.runs[0].font, 'Georgia'); assert.strictEqual(rgb(b.runs[0].color), '333333');
  assert.strictEqual(b.runs[1].bold, true); assert.strictEqual(b.runs[0].bold, false);
  assert.strictEqual(b.runs[2].italic, true); assert.strictEqual(b.runs[2].color, null);
  assert.strictEqual(rgb(b.runs[3].color), 'FF0000');
  const n = ps[5];
  assert.strictEqual(n.style, 'Normal'); assert.strictEqual(n.headingLevel, 0); assert.strictEqual(n.list, null);
  assert.deepStrictEqual(n.spacing, { before: 0, after: 8, line: 1.079, lineRule: 'auto' });
  assert.strictEqual(n.runs[0].size, 11); assert.strictEqual(n.runs[0].font, 'Calibri'); assert.strictEqual(n.markSize, 11);
  // a character style toggles bold OFF inside a bold paragraph style (ECMA-376 17.7.3)
  assert.strictEqual(ps[6].runs[0].text, 'notbold'); assert.strictEqual(ps[6].runs[0].bold, false); assert.strictEqual(ps[6].runs[1].bold, true);
  assert.strictEqual(ps[7].style, 'Normal');
  assert.strictEqual(m.page.width, 595.3); assert.strictEqual(m.page.height, 841.9); assert.strictEqual(m.page.margins.left, 72);
});

test('paragraph properties, run properties and run content', async () => {
  const m = await readDoc(
    P(R('both'), '<w:jc w:val="both"/>') + P(R('distribute'), '<w:jc w:val="distribute"/>') + P(R('end'), '<w:jc w:val="end"/>') + P(R('start'), '<w:jc w:val="start"/>') +
    P(R('ind'), '<w:ind w:start="720" w:end="360" w:hanging="360"/>') +
    P(R('ind2'), '<w:ind w:left="1440" w:right="0" w:firstLine="720"/>') +
    P(R('atLeast'), '<w:spacing w:before="0" w:after="0" w:line="300" w:lineRule="atLeast"/>') +
    P(R('auto spacing'), '<w:spacing w:beforeAutospacing="1" w:afterAutospacing="1"/>') +
    P(R('kept'), '<w:keepNext/><w:pageBreakBefore/><w:pBdr><w:top w:val="single" w:sz="12" w:space="4" w:color="FF0000"/><w:bottom w:val="nil"/>' +
      '<w:between w:val="dashed" w:sz="4" w:space="1" w:color="auto"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="DDEEFF"/>') +
    P(R('pct'), '<w:shd w:val="pct50" w:color="000000" w:fill="FFFFFF"/>') +
    P(R('u', '<w:u w:val="double"/>') + R('s', '<w:strike/>') + R('ds', '<w:dstrike/>') + R('big', '<w:sz w:val="48"/><w:szCs w:val="20"/>') +
      R('hl', '<w:highlight w:val="yellow"/>') + R('shd', '<w:shd w:val="clear" w:color="auto" w:fill="00FF00"/>') + R('sup', '<w:vertAlign w:val="superscript"/>') +
      R('sub', '<w:vertAlign w:val="subscript"/>') + R('caps', '<w:caps/>') + R('sc', '<w:smallCaps/>') + R('hidden', '<w:vanish/>') +
      R('arabic', '<w:rtl/><w:sz w:val="20"/><w:szCs w:val="28"/>') + R('nob', '<w:b/><w:b w:val="0"/>') + R('font', '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/>')) +
    P('<w:r><w:t>a</w:t><w:tab/><w:t>b</w:t><w:br/><w:t>c</w:t><w:cr/><w:t>d</w:t><w:br w:type="column"/><w:sym w:font="Symbol" w:char="F061"/><w:noBreakHyphen/><w:softHyphen/>' +
      '<w:ptab w:relativeTo="margin" w:alignment="right" w:leader="none"/><w:t>e</w:t></w:r>' +
      '<w:r><w:rPr><w:rFonts w:ascii="Wingdings" w:hAnsi="Wingdings"/></w:rPr><w:t>\u00FC\uF0D8</w:t></w:r><w:r><w:sym w:font="Wingdings" w:char="F0FC"/></w:r>') +
    P('<w:r><w:t>before</w:t></w:r><w:r><w:br w:type="page"/></w:r><w:r><w:t>after</w:t></w:r>', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr>') +
    P('<w:r><w:lastRenderedPageBreak/><w:br w:type="page"/></w:r>') +
    P('<w:r><w:t>\n      pretty\n      printed\n    </w:t></w:r>') +
    P(R('O', '<w:sz w:val="120"/>'), '<w:framePr w:dropCap="drop" w:lines="3" w:wrap="around" w:vAnchor="text" w:hAnchor="text"/>') + P(R('nce upon a time')));
  assert.deepStrictEqual(m.warnings, []);
  const B = m.body;
  assert.strictEqual(textOf(B[18]), 'Once upon a time', 'drop cap joined to its paragraph');
  assert.deepStrictEqual(B.slice(0, 4).map((b) => b.align), ['justify', 'justify', 'right', 'left']);
  assert.deepStrictEqual(B[4].indent, { left: 36, right: 18, firstLine: 0, hanging: 18 });
  assert.deepStrictEqual(B[5].indent, { left: 72, right: 0, firstLine: 36, hanging: 0 });
  assert.deepStrictEqual(B[6].spacing, { before: 0, after: 0, line: 15, lineRule: 'atLeast' });
  assert.strictEqual(B[7].spacing.before, 14); assert.strictEqual(B[7].spacing.after, 14);
  const k = B[8];
  assert.ok(k.keepNext && k.pageBreakBefore);
  assert.deepStrictEqual(k.borders.top, { style: 'single', width: 1.5, color: [1, 0, 0], space: 4 });
  assert.strictEqual(k.borders.bottom, null); assert.strictEqual(k.borders.left, null);
  assert.deepStrictEqual(k.borders.between, { style: 'dashed', width: 0.5, color: [0, 0, 0], space: 1 });
  assert.strictEqual(rgb(k.shading), 'DDEEFF');
  assert.strictEqual(rgb(B[9].shading), '808080');
  const r = Object.fromEntries(B[10].runs.map((x) => [x.text, x]));
  assert.ok(!r.hidden, 'hidden text is dropped');
  assert.ok(r.u.underline); assert.strictEqual(r.u.underlineStyle, 'double');
  assert.ok(r.s.strike && !r.s.doubleStrike); assert.ok(r.ds.strike && r.ds.doubleStrike);
  assert.strictEqual(r.big.size, 24); assert.strictEqual(r.arabic.size, 14);
  assert.strictEqual(rgb(r.hl.highlight), 'FFFF00'); assert.strictEqual(rgb(r.shd.highlight), '00FF00');
  assert.strictEqual(r.sup.vertAlign, 'superscript'); assert.strictEqual(r.sub.vertAlign, 'subscript');
  assert.ok(r.caps.caps && !r.caps.smallCaps); assert.ok(r.sc.smallCaps);
  assert.strictEqual(r.nob.bold, false); assert.strictEqual(r.font.font, 'Arial');
  const c = B[11].runs;
  assert.deepStrictEqual(c.map((x) => x.text), ['a', '\t', 'b', '', 'c', '', 'd', '', '\u03B1\u2011\u00AD', '\t', 'e', '\u2713\u27A2', '\u2713']);
  assert.ok(c[1].tab && c[9].tab); assert.strictEqual(c[3].break, 'line'); assert.strictEqual(c[5].break, 'line'); assert.strictEqual(c[7].break, 'column');
  assert.strictEqual(c[11].font, null);
  // a page break inside a paragraph splits it; the list marker stays on the first half
  assert.strictEqual(textOf(B[12]), 'before'); assert.strictEqual(B[12].list.marker, '1.');
  assert.strictEqual(B[13].type, 'pageBreak');
  assert.strictEqual(textOf(B[14]), 'after'); assert.strictEqual(B[14].list, null);
  assert.strictEqual(B[15].type, 'pageBreak'); assert.strictEqual(B[16].type, 'paragraph'); assert.strictEqual(B[16].runs.length, 0);
  assert.strictEqual(textOf(B[17]), 'pretty printed');
  assert.strictEqual(B.length, 19);
});

test('numbering: bullets, multi-level counters, overrides, restarts, style lists', async () => {
  const L = (text, numId, ilvl, ppr) => P(R(text), (ppr || '') + '<w:numPr><w:ilvl w:val="' + ilvl + '"/><w:numId w:val="' + numId + '"/></w:numPr>');
  const m = await readDoc(
    L('b0', 1, 0) + L('b1', 1, 1) + L('b2', 1, 2) +
    L('n1', 2, 0) + L('n2', 2, 0) + L('n2a', 2, 1) + L('n2b', 2, 1) + L('n2b-i', 2, 2) + L('n3', 2, 0) + L('n3a', 2, 1) +
    L('n3-V', 2, 3) + L('n3-VI', 2, 3) + L('n3-A', 2, 4) + L('n4', 2, 0) + L('n4-B', 2, 4) + L('legal', 2, 5) +
    P(R('plain')) + L('n5', 2, 0) + L('r1', 3, 0) + L('r2', 3, 0) + L('ten', 4, 0) +
    P(R('style bullet'), '<w:pStyle w:val="ListBullet"/>') +
    P(R('no list'), '<w:pStyle w:val="ListBullet"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr>') +
    L('custom', 5, 0) + L('custom2', 5, 0) + L('missing', 99, 0));
  assert.deepStrictEqual(m.warnings, []);
  const by = Object.fromEntries(paras(m.body).map((p) => [textOf(p), p]));
  const mk = (t) => (by[t].list ? by[t].list.marker : null);
  assert.deepStrictEqual(['b0', 'b1', 'b2'].map(mk), ['\u2022', '\u25E6', '\u25AA']);
  assert.deepStrictEqual(['n1', 'n2', 'n2a', 'n2b', 'n2b-i', 'n3', 'n3a', 'n3-V', 'n3-VI', 'n3-A', 'n4', 'n4-B', 'legal'].map(mk),
    ['1.', '2.', '2.a)', '2.b)', '(i)', '3.', '3.a)', 'V', 'VI', 'A.', '4.', 'B.', '4.1.1']);
  assert.deepStrictEqual(['n5', 'r1', 'r2', 'ten', 'style bullet', 'no list', 'custom', 'custom2', 'missing'].map(mk),
    ['5.', '1.', '2.', '10.', '\u2022', null, '001', '002', null]);
  assert.strictEqual(by.b0.list.format, 'bullet'); assert.strictEqual(by.n2a.list.format, 'lowerLetter'); assert.strictEqual(by['n3-V'].list.format, 'upperRoman');
  assert.strictEqual(by.n2a.list.level, 1); assert.strictEqual(by.n2a.list.value, 1); assert.strictEqual(by.n2a.list.numId, '2');
  assert.deepStrictEqual(by.n1.indent, { left: 18, right: 0, firstLine: 0, hanging: 18 });
  assert.deepStrictEqual(by.b0.indent, { left: 36, right: 0, firstLine: 0, hanging: 18 });
  assert.deepStrictEqual(by['style bullet'].indent, { left: 36, right: 0, firstLine: 0, hanging: 18 });
  assert.strictEqual(by['style bullet'].spacing.after, 0, 'contextual spacing between same-style paragraphs');
  assert.strictEqual(by['no list'].spacing.before, 0);
});

test('fields, hyperlinks, content controls, tracked changes, alternate content, math', async () => {
  const fld = (instr, result) => '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve">' + instr + '</w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' + result + '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const m = await readDoc(
    P(R('See ') + '<w:hyperlink r:id="rIdLink" w:history="1"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t>site</w:t></w:r></w:hyperlink>' + R(' and ') +
      '<w:hyperlink w:anchor="_Toc1"><w:r><w:t>intro</w:t></w:r></w:hyperlink>') +
    P(fld(' HYPERLINK "https://example.org/x" \\o "tip" ', '<w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t>field link</w:t></w:r>') + R(' ') +
      fld(' HYPERLINK \\l "sec2" ', R('local'))) +
    P('<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> IF </w:instrText></w:r>' + fld(' MERGEFIELD x ', R('\u00ABx\u00BB')) +
      '<w:r><w:instrText xml:space="preserve"> = "1" "yes" "no" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + R('no') + '<w:r><w:fldChar w:fldCharType="end"/></w:r>') +
    P(R('Page ') + fld(' PAGE ', R('3')) + '<w:fldSimple w:instr=" DATE \\@ &quot;yyyy&quot; "><w:r><w:t xml:space="preserve"> 2024</w:t></w:r></w:fldSimple>') +
    P('<w:sdt><w:sdtPr><w:alias w:val="Title"/><w:id w:val="1"/></w:sdtPr><w:sdtContent>' + R('inside sdt') + '</w:sdtContent></w:sdt>') +
    P('<w:smartTag w:uri="urn:schemas-microsoft-com:office:smarttags" w:element="place"><w:smartTagPr><w:attr w:name="x" w:val="y"/></w:smartTagPr>' + R('Paris') + '</w:smartTag>' +
      '<w:customXml w:element="x">' + R(' cx') + '</w:customXml>' +
      '<w:ins w:id="1" w:author="A" w:date="2024-01-01T00:00:00Z">' + R(' inserted') + '</w:ins>' +
      '<w:del w:id="2" w:author="A" w:date="2024-01-01T00:00:00Z"><w:r><w:delText xml:space="preserve"> deleted</w:delText></w:r></w:del>' +
      '<w:moveFrom w:id="3" w:author="A">' + R(' movedaway') + '</w:moveFrom><w:moveTo w:id="4" w:author="A">' + R(' movedhere') + '</w:moveTo>') +
    P('<mc:AlternateContent><mc:Choice Requires="w99">' + R('new') + '</mc:Choice><mc:Fallback>' + R('old') + '</mc:Fallback></mc:AlternateContent>' +
      '<mc:AlternateContent><mc:Choice Requires="wps">' + R(' choice') + '</mc:Choice><mc:Fallback>' + R(' fallback') + '</mc:Fallback></mc:AlternateContent>') +
    P('<m:oMathPara><m:oMath><m:r><m:t>x</m:t></m:r><m:r><m:t>=1</m:t></m:r></m:oMath></m:oMathPara>') +
    '<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj></w:sdtPr><w:sdtContent>' + P(R('block sdt')) + '</w:sdtContent></w:sdt>' +
    '<w:customXml w:element="blk">' + P(R('block custom')) + '</w:customXml>' +
    P('<w:del w:id="9" w:author="A"><w:r><w:delText>gone</w:delText></w:r></w:del>', '<w:rPr><w:del w:id="10" w:author="A" w:date="2024-01-01T00:00:00Z"/></w:rPr>') +
    P(R('hidden', '<w:vanish/>'), '<w:rPr><w:vanish/></w:rPr>') +
    P('<w:bookmarkStart w:id="0" w:name="sec2"/>' + R('target') + '<w:bookmarkEnd w:id="0"/>'),
    null, { 'word/document.xml': [['rIdLink', 'hyperlink', 'https://example.com/a?b=1&c=2', true]] });
  assert.deepStrictEqual(m.warnings, []);
  const ps = paras(m.body);
  assert.deepStrictEqual(ps.map(textOf), ['See site and intro', 'field link local', 'no', 'Page 3 2024', 'inside sdt', 'Paris cx inserted movedhere',
    'old choice', 'x=1', 'block sdt', 'block custom', 'target']);
  const p0 = ps[0].runs;
  assert.strictEqual(p0[1].link, 'https://example.com/a?b=1&c=2'); assert.ok(p0[1].underline); assert.strictEqual(rgb(p0[1].color), '0563C1');
  assert.strictEqual(p0[0].link, null); assert.strictEqual(p0[3].link, '#_Toc1');
  assert.strictEqual(ps[1].runs[0].link, 'https://example.org/x'); assert.strictEqual(ps[1].runs[2].link, '#sec2');
  assert.deepStrictEqual(ps[10].bookmarks, ['sec2']);
});

test('table of contents: a field whose result spans paragraphs, with hyperlinks and PAGEREF fields', async () => {
  const fld = (instr, result) => '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve">' + instr + '</w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' + result + '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const tocPr = '<w:pStyle w:val="TOC1"/><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9350"/></w:tabs>';
  const entry = (anchor, text, page) => '<w:hyperlink w:anchor="' + anchor + '" w:history="1">' + R(text) + '<w:r><w:tab/></w:r>' + fld(' PAGEREF ' + anchor + ' \\h ', R(page)) + '</w:hyperlink>';
  const m = await readDoc(
    P('<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + entry('_Toc1', 'Introduction', '1'), tocPr) +
    P(entry('_Toc2', 'Results', '7'), tocPr) +
    P('<w:r><w:fldChar w:fldCharType="end"/></w:r>') +
    P('<w:bookmarkStart w:id="1" w:name="_Toc1"/>' + R('Introduction') + '<w:bookmarkEnd w:id="1"/>', '<w:pStyle w:val="Heading1"/>'));
  assert.deepStrictEqual(m.warnings, []);
  const ps = paras(m.body);
  assert.deepStrictEqual(ps.map(textOf), ['Introduction\t1', 'Results\t7', '', 'Introduction']);
  assert.ok(ps[0].runs.every((r) => r.link === '#_Toc1')); assert.ok(ps[1].runs.every((r) => r.link === '#_Toc2'));
  assert.deepStrictEqual(ps[0].tabs, [{ pos: 467.5, align: 'right', leader: 'dot' }]);
  assert.strictEqual(ps[3].headingLevel, 1); assert.deepStrictEqual(ps[3].bookmarks, ['_Toc1']);
});

const inlinePic = (rid, cx, cy, extra) => '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="' + cx + '" cy="' + cy + '"/><wp:effectExtent l="0" t="0" r="0" b="0"/>' +
  '<wp:docPr id="1" name="Picture 1" descr="A logo"/><wp:cNvGraphicFramePr><a:graphicFrameLocks ' + A_NS + ' noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
  '<a:graphic ' + A_NS + '><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic ' + PIC_NS + '><pic:nvPicPr><pic:cNvPr id="0" name="logo.png"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="' + rid + '"/>' + (extra || '') + '<a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm>' +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
const anchorPic = (rid) => '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="251659264" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
  '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>12700</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:align>top</wp:align></wp:positionV>' +
  '<wp:extent cx="2540000" cy="1270000"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="2" name="Picture 2"/><wp:cNvGraphicFramePr/>' +
  '<a:graphic ' + A_NS + '><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic ' + PIC_NS + '><pic:nvPicPr><pic:cNvPr id="0" name="b.jpeg"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="' + rid + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
const textBox = (text) => '<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
  '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
  '<wp:extent cx="1828800" cy="914400"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="3" name="Text Box 3"/><wp:cNvGraphicFramePr/>' +
  '<a:graphic ' + A_NS + '><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/>' +
  '<a:ext cx="1828800" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr><wps:txbx><w:txbxContent>' + P(R(text)) + P(R(text + ' 2')) +
  '</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape id="Text Box 3" o:spid="_x0000_s1026" ' +
  'type="#_x0000_t202" style="position:absolute;width:2in;height:1in"><v:textbox><w:txbxContent>' + P(R(text + ' (fallback)')) + '</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>';

test('drawings: inline and floating pictures, VML pictures, text boxes, broken images', async () => {
  const pngBytes = png(40, 20), jpg = jpegHeader(100, 50);
  const m = await readDoc(
    P(R('Logo: ') + inlinePic('rIdImg1', 1270000, 635000, '<a:srcRect l="10000" r="5000"/>')) +
    P(anchorPic('rIdImg2') + R('floating')) +
    P(R('Anchor') + textBox('Box text')) +
    P(R('after box')) +
    P('<w:r><w:pict><v:shapetype id="_x0000_t75" coordsize="21600,21600" o:spt="75"/><v:shape id="_x0000_i1025" type="#_x0000_t75" style="width:72pt;height:36pt">' +
      '<v:imagedata r:id="rIdImg1" o:title=""/></v:shape></w:pict></w:r>') +
    P('<w:r><w:pict><v:rect style="position:absolute;margin-left:0;width:100pt;height:50pt"><v:textbox><w:txbxContent>' + P(R('VML box')) + '</w:txbxContent></v:textbox></v:rect></w:pict></w:r>') +
    P(inlinePic('rIdMissing', 127000, 127000) + inlinePic('rIdBroken', 127000, 127000) + inlinePic('rIdExt', 127000, 127000) + R('still here')) +
    P('<w:r><w:drawing><wp:inline><wp:extent cx="0" cy="0"/><wp:docPr id="9" name="x"/><a:graphic ' + A_NS + '><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      '<pic:pic ' + PIC_NS + '><pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'),
    { 'word/media/image1.png': pngBytes, 'word/media/image2.jpeg': jpg },
    { 'word/document.xml': [['rIdImg1', 'image', 'media/image1.png'], ['rIdImg2', 'image', 'media/image2.jpeg'], ['rIdBroken', 'image', 'media/nothere.png'],
      ['rIdExt', 'image', 'http://example.com/x.png', true]] });
  const B = m.body;
  const img0 = B[0].runs[1].image;
  assert.strictEqual(B[0].runs[0].text, 'Logo: ');
  assert.deepStrictEqual([img0.width, img0.height, img0.floating, img0.alt, img0.mime, img0.bytes.length], [100, 50, false, 'A logo', 'image/png', pngBytes.length]);
  assert.deepStrictEqual(img0.crop, { l: 0.1, t: 0, r: 0.05, b: 0 });
  const img1 = B[1].runs[0].image;
  assert.deepStrictEqual([img1.width, img1.height, img1.floating, img1.mime], [200, 100, true, 'image/jpeg']);
  assert.deepStrictEqual(img1.anchor.h, { from: 'column', offset: 1, align: null }); assert.strictEqual(img1.anchor.v.align, 'top'); assert.strictEqual(img1.anchor.wrap, 'Square');
  assert.strictEqual(textOf(B[1]), 'floating');
  // text box content follows its anchor paragraph (the VML fallback is not duplicated)
  assert.strictEqual(textOf(B[2]), 'Anchor');
  assert.deepStrictEqual(B.slice(3, 5).map((b) => [textOf(b), b.textBox, b.floating]), [['Box text', true, true], ['Box text 2', true, true]]);
  assert.strictEqual(textOf(B[5]), 'after box'); assert.ok(!B[5].textBox);
  const v = B[6].runs[0].image; assert.deepStrictEqual([v.width, v.height, v.mime], [72, 36, 'image/png']);
  assert.strictEqual(B[7].runs.length, 0); assert.strictEqual(textOf(B[8]), 'VML box'); assert.ok(B[8].textBox);
  assert.strictEqual(textOf(B[9]), 'still here');
  assert.ok(m.warnings.some((w) => /rIdMissing is missing/.test(w)), m.warnings.join('; '));
  assert.ok(m.warnings.some((w) => /nothere\.png is missing/.test(w)));
  assert.ok(m.warnings.some((w) => /linked \(external\) images/.test(w)));
  const nat = B[10].runs[0].image; assert.deepStrictEqual([nat.width, nat.height], [30, 15]);
});

test('tables: grid, spans, vertical merges, borders, shading, table styles, nested tables', async () => {
  const bdr = '<w:tblBorders><w:top w:val="single" w:sz="8" w:space="0" w:color="FF0000"/><w:left w:val="nil"/><w:bottom w:val="single" w:sz="8" w:space="0" w:color="auto"/>' +
    '<w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:insideH w:val="dotted" w:sz="4" w:space="0" w:color="00FF00"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="0000FF"/></w:tblBorders>';
  const tc = (inner, tcpr) => '<w:tc>' + (tcpr ? '<w:tcPr>' + tcpr + '</w:tcPr>' : '') + inner + '</w:tc>';
  const tbl = '<w:tbl><w:tblPr><w:tblStyle w:val="GridTable4"/><w:tblW w:w="0" w:type="auto"/><w:jc w:val="center"/><w:tblInd w:w="144" w:type="dxa"/>' + bdr +
    '<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="3000"/><w:gridCol w:w="4000"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:tblHeader/><w:trHeight w:val="400" w:hRule="exact"/></w:trPr>' + tc(P(R('Head AB')), '<w:tcW w:w="5000" w:type="dxa"/><w:gridSpan w:val="2"/>') +
      tc(P(R('Head C')), '<w:tcW w:w="4000" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="FFFF00"/>') + '</w:tr>' +
    '<w:tr>' + tc(P(R('Merged')), '<w:tcW w:w="2000" w:type="dxa"/><w:vMerge w:val="restart"/><w:vAlign w:val="center"/>') +
      tc(P(R('B2')), '<w:tcBorders><w:top w:val="double" w:sz="12" w:space="0" w:color="123456"/><w:bottom w:val="nil"/></w:tcBorders>') +
      tc(P(R('C2')) + '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="1000"/></w:tblGrid><w:tr>' + tc(P(R('inner'))) + '</w:tr></w:tbl>' + P('')) + '</w:tr>' +
    '<w:tr>' + tc(P(''), '<w:vMerge/>') + tc(P(R('B3'))) + tc(P(R('C3')), '<w:vAlign w:val="bottom"/>') + '</w:tr>' +
    '<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>' + tc(P(R('gb')), '<w:gridSpan w:val="2"/>') + '</w:tr>' +
    '<w:sdt><w:sdtPr/><w:sdtContent><w:tr>' + tc(P(R('sdt row'))) + '</w:tr></w:sdtContent></w:sdt>' +
    '</w:tbl>';
  const m = await readDoc(P(R('Before')) + tbl + P(R('After')));
  assert.deepStrictEqual(m.warnings, []);
  const t = m.body[1];
  assert.strictEqual(t.type, 'table');
  assert.deepStrictEqual(t.grid, [100, 150, 200]);
  assert.strictEqual(t.align, 'center'); assert.strictEqual(t.indent, 7.2); assert.strictEqual(t.style, 'GridTable4');
  assert.deepStrictEqual(t.borders.top, { style: 'single', width: 1, color: [1, 0, 0], space: 0 });
  assert.strictEqual(t.borders.left, null); assert.strictEqual(t.borders.right, null);
  assert.strictEqual(t.borders.insideH.style, 'dotted'); assert.strictEqual(rgb(t.borders.insideV.color), '0000FF');
  assert.deepStrictEqual(t.cellMargins, { top: 0, left: 5.4, bottom: 0, right: 5.4 });
  assert.strictEqual(t.rows.length, 5);
  const [r0, r1, r2, r3, r4] = t.rows;
  assert.ok(r0.header); assert.strictEqual(r0.height, 20); assert.strictEqual(r0.heightRule, 'exact');
  assert.deepStrictEqual(r0.cells.map((c) => [c.gridSpan, c.width, rgb(c.shading)]), [[2, 250, '000000'], [1, 200, 'FFFF00']]);
  const headRun = r0.cells[0].blocks[0].runs[0];
  assert.deepStrictEqual([headRun.text, headRun.bold, rgb(headRun.color)], ['Head AB', true, 'FFFFFF']);
  assert.strictEqual(r0.cells[0].blocks[0].spacing.after, 0, 'table style paragraph properties apply');
  assert.strictEqual(r0.cells[0].borders.left, null); assert.strictEqual(rgb(r0.cells[0].borders.top.color), 'FF0000');
  assert.strictEqual(rgb(r0.cells[0].borders.right.color), '0000FF');
  const merged = r1.cells[0];
  assert.deepStrictEqual([merged.vMerge, merged.vAlign, rgb(merged.shading)], ['restart', 'middle', 'CCCCCC']);
  assert.ok(!('rowSpan' in merged), 'Word convention only: restart + continue cells');
  assert.strictEqual(merged.blocks[0].runs[0].bold, true, 'first column is bold');
  assert.strictEqual(merged.borders.bottom.style, 'dotted', 'merged cell bottom border comes from the last row it spans');
  const b2 = r1.cells[1];
  assert.deepStrictEqual(b2.borders.top, { style: 'double', width: 1.5, color: [0x12 / 255, 0x34 / 255, 0x56 / 255], space: 0 });
  assert.strictEqual(b2.borders.bottom, null);
  const c2 = r1.cells[2];
  assert.deepStrictEqual(c2.blocks.map((b) => b.type), ['paragraph', 'table', 'paragraph']);
  assert.strictEqual(textOf(c2.blocks[1].rows[0].cells[0].blocks[0]), 'inner');
  assert.deepStrictEqual(r2.cells.map((c) => [c.vMerge, c.blocks.length]), [['continue', 0], [null, 1], [null, 1]]);
  assert.strictEqual(r2.cells[2].vAlign, 'bottom'); assert.strictEqual(r2.cells[1].shading, null);
  assert.deepStrictEqual(r3.cells.map((c) => [c.gridSpan, !!c.placeholder, c.width]), [[1, true, 100], [2, false, 350]]);
  assert.deepStrictEqual(r4.cells.map((c) => [c.gridSpan, !!c.placeholder]), [[1, false], [2, true]]);
  assert.strictEqual(textOf(r4.cells[0].blocks[0]), 'sdt row');
  assert.strictEqual(textOf(m.body[2]), 'After');
});

test('sections, page setup, headers and footers with PAGE / NUMPAGES fields', async () => {
  const hdr = (inner) => HEAD + '<w:hdr ' + NS + '>' + inner + '</w:hdr>';
  const ftr = (inner) => HEAD + '<w:ftr ' + NS + '>' + inner + '</w:ftr>';
  const pageFld = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE \\* MERGEFORMAT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    '<w:r><w:rPr><w:noProof/></w:rPr><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const sect1 = '<w:sectPr><w:headerReference w:type="default" r:id="rIdH1"/><w:headerReference w:type="first" r:id="rIdH2"/><w:footerReference w:type="default" r:id="rIdF1"/>' +
    '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="708" w:footer="708" w:gutter="0"/><w:cols w:space="708"/><w:titlePg/></w:sectPr>';
  const sect2 = '<w:sectPr><w:footerReference w:type="even" r:id="rIdF2"/><w:type w:val="continuous"/><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>' +
    '<w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="0" w:footer="0" w:gutter="0"/><w:pgNumType w:start="5"/><w:cols w:num="2" w:space="360" w:sep="1"/></w:sectPr>';
  const m = await readDoc(P(R('Section one')) + P(R('End of one'), sect1) + P(R('Section two')),
    {
      'word/header1.xml': hdr(P(R('Page ') + pageFld + R(' of ') + '<w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>9</w:t></w:r></w:fldSimple>', '<w:pStyle w:val="Header"/>')),
      'word/header2.xml': hdr(P(R('First page header') + inlinePic('rIdHImg', 254000, 254000))),
      'word/footer1.xml': ftr(P(R('Footer A'))),
      'word/footer2.xml': ftr(P(R('Even footer') + '<w:r><w:br w:type="page"/></w:r>')),
      'word/settings.xml': HEAD + '<w:settings ' + NS + '><w:zoom w:percent="100"/><w:evenAndOddHeaders/><w:defaultTabStop w:val="720"/></w:settings>',
      'word/media/image1.png': png(8, 8),
    },
    {
      'word/document.xml': [['rIdH1', 'header', 'header1.xml'], ['rIdH2', 'header', 'header2.xml'], ['rIdF1', 'footer', 'footer1.xml'], ['rIdF2', 'footer', 'footer2.xml'], ['rIdSet', 'settings', 'settings.xml']],
      'word/header2.xml': [['rIdHImg', 'image', 'media/image1.png']],
    }, sect2);
  assert.deepStrictEqual(m.warnings, []);
  assert.strictEqual(m.sections.length, 2);
  const p1 = m.page;
  assert.deepStrictEqual([p1.width, p1.height, p1.orientation, p1.margins.left, p1.margins.right, p1.margins.header, p1.titlePage], [612, 792, 'portrait', 90, 90, 35.4, true]);
  assert.deepStrictEqual(p1.header.map(textOf), ['Page {page} of {pages}']);
  assert.deepStrictEqual(p1.footer.map(textOf), ['Footer A']);
  assert.strictEqual(textOf(p1.headerFirst[0]), 'First page header');
  assert.strictEqual(p1.headerFirst[0].runs[1].image.width, 20);
  assert.deepStrictEqual(p1.footerEven, []); assert.deepStrictEqual(p1.headerEven, []);
  const B = m.body;
  assert.deepStrictEqual(B.map((b) => b.type), ['paragraph', 'paragraph', 'section', 'paragraph']);
  const p2 = B[2].page;
  assert.strictEqual(p2, m.sections[1]); assert.strictEqual(B[2].startType, 'continuous');
  assert.deepStrictEqual([p2.width, p2.height, p2.orientation, p2.pageNumberStart, p2.titlePage], [841.9, 595.3, 'landscape', 5, false]);
  assert.deepStrictEqual(p2.columns, { count: 2, space: 18, separator: true });
  assert.strictEqual(p2.header, p1.header, 'headers are inherited from the previous section');
  assert.deepStrictEqual(p2.footerEven.map(textOf), ['Even footer'], 'page breaks are ignored in footers');
  assert.ok(!('headerFirst' in p2));
  assert.strictEqual(m.sections[0].start, 0); assert.strictEqual(p2.start, 3);
});

test('footnotes and endnotes are numbered in reference order', async () => {
  const notes = (tag, items) => HEAD + '<w:' + tag + 's ' + NS + '><w:' + tag + ' w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:' + tag + '>' +
    '<w:' + tag + ' w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:' + tag + '>' +
    items.map(([id, text]) => '<w:' + tag + ' w:id="' + id + '"><w:p><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:' + tag + 'Ref/></w:r>' + R(' ' + text) + '</w:p></w:' + tag + '>').join('') +
    '</w:' + tag + 's>';
  const ref = (tag, id) => '<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:' + tag + 'Reference w:id="' + id + '"/></w:r>';
  const m = await readDoc(P(R('Claim') + ref('footnote', 2) + R(' and more') + ref('footnote', 1) + R('.') + ref('endnote', 1)),
    { 'word/footnotes.xml': notes('footnote', [[1, 'Second note'], [2, 'First note']]), 'word/endnotes.xml': notes('endnote', [[1, 'End note']]) },
    { 'word/document.xml': [['rIdFn', 'footnotes', 'footnotes.xml'], ['rIdEn', 'endnotes', 'endnotes.xml']] });
  assert.deepStrictEqual(m.warnings, []);
  const runs = m.body[0].runs;
  assert.deepStrictEqual(runs.map((r) => r.text), ['Claim', '1', ' and more', '2', '.', 'i']);
  assert.deepStrictEqual(runs[1].note, { type: 'footnote', number: 1 }); assert.strictEqual(runs[1].vertAlign, 'superscript');
  assert.deepStrictEqual(runs[5].note, { type: 'endnote', number: 1 });
  assert.deepStrictEqual(m.footnotes.map((b) => [textOf(b), b.note, b.noteNumber]), [['1 First note', 'footnote', 1], ['2 Second note', 'footnote', 2], ['i End note', 'endnote', 1]]);
  assert.strictEqual(m.footnotes[0].runs[0].vertAlign, 'superscript');
  // written back as real footnotes / endnotes
  const bytes = await D.write(m);
  const { files, problems } = await validatePackage(bytes);
  assert.deepStrictEqual(problems, []);
  assert.ok(files.has('word/footnotes.xml') && files.has('word/endnotes.xml'));
  const back = await D.read(bytes);
  assert.deepStrictEqual(back.warnings, []);
  assert.deepStrictEqual(back.body[0].runs.map((r) => r.text), ['Claim', '1', ' and more', '2', '.', 'i']);
  assert.deepStrictEqual(back.footnotes.map((b) => [textOf(b), b.note]), [['1 First note', 'footnote'], ['2 Second note', 'footnote'], ['i End note', 'endnote']]);
  // note blocks without a matching reference are kept at the end of the document
  const loose = await D.read(await D.write({ body: [{ text: 'Body' }], footnotes: [{ type: 'paragraph', runs: [{ text: 'Loose note' }] }] }));
  assert.deepStrictEqual(paras(loose.body).map(textOf).filter(Boolean), ['Body', 'Loose note']);
});

test('robustness: odd namespaces, broken parts, unterminated fields, wrong file types', async () => {
  // default namespace instead of the usual w: prefix
  const dflt = HEAD + '<document xmlns="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<body><p><pPr><jc val="center"/></pPr><r><rPr><b/></rPr><t>Default ns</t></r><hyperlink rel:id="rId9"><r><t> link</t></r></hyperlink></p></body></document>';
  let m = await D.read(await makeDocx({ 'word/document.xml': dflt }, { 'word/document.xml': [['rId9', 'hyperlink', 'https://x.test/', true]] }));
  assert.strictEqual(textOf(m.body[0]), 'Default ns link'); assert.strictEqual(m.body[0].align, 'center'); assert.strictEqual(m.body[0].runs[0].bold, true);
  assert.strictEqual(m.body[0].runs[1].link, 'https://x.test/');
  // custom prefix, no styles / numbering / theme parts, numbering reference to a missing part
  const odd = HEAD + '<ns0:document xmlns:ns0="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><ns0:body><ns0:p><ns0:pPr><ns0:pStyle ns0:val="Heading1"/>' +
    '<ns0:numPr><ns0:ilvl ns0:val="0"/><ns0:numId ns0:val="3"/></ns0:numPr></ns0:pPr><ns0:r><ns0:t>Odd prefix</ns0:t></ns0:r></ns0:p></ns0:body></ns0:document>';
  m = await D.read(await makeDocx({ 'word/document.xml': odd }));
  assert.strictEqual(textOf(m.body[0]), 'Odd prefix'); assert.strictEqual(m.body[0].list, null);
  assert.strictEqual(m.page.width, 595.3, 'default page when there is no sectPr');
  // unterminated field instruction: later text must not disappear
  m = await readDoc(P('<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \\o </w:instrText></w:r>') + P(R('one')) + P(R('two')) + P(R('three')) + P(R('four')));
  assert.ok(paras(m.body).map(textOf).includes('four'));
  assert.ok(m.warnings.some((w) => /unterminated field/.test(w)));
  // broken XML in one part, a missing style part referenced by rels, garbage image bytes
  m = await D.read(await makeDocx({ 'word/document.xml': docXml(P(R('ok')) + '<w:p><w:r><w:t>unclosed</w:r></w:p>' + P(R('still ok'))), 'word/styles.xml': '<w:styles><w:style' },
    { 'word/document.xml': [['rId1', 'styles', 'styles.xml'], ['rId2', 'numbering', 'missing.xml']] }));
  assert.ok(paras(m.body).map(textOf).includes('ok'));
  // macOS TextEdit style: no styles part, WordprocessingML 2003 attribute spellings, unusual rPr order
  const textEdit = HEAD + '<w:document xmlns:ve="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    '<w:p><w:pPr><w:ind w:left="720" w:first-line="-720"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Times" w:hAnsi="Times" w:cs="Times"/><w:sz w:val="24"/><w:sz-cs w:val="24"/><w:b/></w:rPr>' +
    '<w:t xml:space="preserve"></w:t><w:tab/><w:t xml:space="preserve">\u2022</w:t><w:tab/><w:t xml:space="preserve">apple</w:t></w:r></w:p>' +
    '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>';
  m = await D.read(await makeDocx({ 'word/document.xml': textEdit }));
  assert.deepStrictEqual(m.warnings, []);
  assert.deepStrictEqual(m.body[0].indent, { left: 36, right: 0, firstLine: 0, hanging: 36 });
  assert.strictEqual(textOf(m.body[0]), '\t\u2022\tapple'); assert.ok(m.body[0].runs[0].bold); assert.strictEqual(m.body[0].runs[0].font, 'Times');
  assert.deepStrictEqual([m.page.width, m.page.margins.header], [612, 36]);
  // not a Word document
  const xlsx = await O.zip([{ name: '[Content_Types].xml', data: '<Types/>' }, { name: 'xl/workbook.xml', data: '<workbook/>' }]);
  await assert.rejects(D.read(xlsx), (e) => e.code === 'NOT_DOCX');
  await assert.rejects(D.read(new Uint8Array(64)), (e) => e.code === 'BAD_ZIP');
  // officeDocument relationship pointing at a missing part falls back to word/document.xml
  const files = await O.unzip(await makeDocx({ 'word/document.xml': docXml(P(R('fallback main'))) }, {}, { main: 'word/nothere.xml' }));
  m = await D.read(await O.zip(Array.from(files, ([name, data]) => ({ name, data }))));
  assert.strictEqual(textOf(m.body[0]), 'fallback main');
  // deeply nested content controls and tables do not overflow the stack
  let deep = P(R('deep'));
  for (let i = 0; i < 200; i++) deep = '<w:sdt><w:sdtContent>' + deep + '</w:sdtContent></w:sdt>';
  let nest = P(R('cell'));
  for (let i = 0; i < 80; i++) nest = '<w:tbl><w:tblGrid><w:gridCol w:w="100"/></w:tblGrid><w:tr><w:tc>' + nest + P('') + '</w:tc></w:tr></w:tbl>';
  m = await readDoc(deep + nest + P(R('end')));
  assert.strictEqual(textOf(m.body[m.body.length - 1]), 'end');
  assert.ok(m.warnings.some((w) => /nested too deeply/.test(w)));
});

// ---------- writer ----------
// strict well-formedness check (tags, quoting, entities, duplicate attributes, declared prefixes, one root)
function xmlProblems(xml) {
  const errs = [];
  let i = xml.charCodeAt(0) === 0xFEFF ? 1 : 0;
  if (xml.startsWith('<?xml', i)) i = xml.indexOf('?>', i) + 2;
  const stack = [], scopes = [new Set(['xml'])];
  let roots = 0;
  const NAME = /^[A-Za-z_][\w.-]*(:[A-Za-z_][\w.-]*)?$/;
  const badEnt = (s) => /&(?!(amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);)/.test(s);
  while (i < xml.length && errs.length < 10) {
    const lt = xml.indexOf('<', i);
    const text = xml.slice(i, lt < 0 ? xml.length : lt);
    if (text) { if (!stack.length && text.trim()) errs.push('text outside the root'); if (badEnt(text)) errs.push('bad entity in text'); if (text.includes(']]>')) errs.push(']]> in text'); }
    if (lt < 0) break;
    if (xml.startsWith('<!--', lt)) { i = xml.indexOf('-->', lt) + 3; continue; }
    if (xml.startsWith('<?', lt)) { i = xml.indexOf('?>', lt) + 2; continue; }
    let j = lt + 1, q = null;
    for (; j < xml.length; j++) { const ch = xml[j]; if (q) { if (ch === q) q = null; } else if (ch === '"' || ch === "'") q = ch; else if (ch === '>') break; else if (ch === '<') { errs.push('< inside a tag'); break; } }
    let tag = xml.slice(lt + 1, j); i = j + 1;
    if (tag[0] === '/') { const nm = tag.slice(1).trim(); const top = stack.pop(); scopes.pop(); if (top !== nm) errs.push('</' + nm + '> closes <' + top + '>'); continue; }
    const self = tag.endsWith('/'); if (self) tag = tag.slice(0, -1);
    const nm = /^\S+/.exec(tag)[0];
    if (!NAME.test(nm)) errs.push('bad element name ' + nm);
    const decl = new Set(scopes[scopes.length - 1]);
    const attrs = []; const re = /\s+([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/y; re.lastIndex = nm.length;
    let mm;
    while ((mm = re.exec(tag))) attrs.push([mm[1], mm[3] != null ? mm[3] : mm[4]]);
    if (tag.slice(re.lastIndex || nm.length).trim() && !attrs.length) errs.push('bad attributes in <' + nm + '>');
    const seen = new Set();
    for (const [k, v] of attrs) {
      if (seen.has(k)) errs.push('duplicate attribute ' + k); seen.add(k);
      if (!NAME.test(k)) errs.push('bad attribute name ' + k);
      if (v.includes('<') || badEnt(v)) errs.push('bad attribute value ' + k);
      if (k.startsWith('xmlns:')) decl.add(k.slice(6));
    }
    const pre = (n) => (n.includes(':') ? n.split(':')[0] : null);
    if (pre(nm) && !decl.has(pre(nm))) errs.push('undeclared prefix ' + nm);
    for (const [k] of attrs) if (pre(k) && pre(k) !== 'xmlns' && !decl.has(pre(k))) errs.push('undeclared attribute prefix ' + k);
    if (!stack.length) roots++;
    if (!self) { stack.push(nm); scopes.push(decl); }
  }
  if (stack.length) errs.push('unclosed ' + stack.join(' > '));
  if (roots !== 1) errs.push(roots + ' root elements');
  return errs;
}
// child element order rules from the WordprocessingML schema (transitional)
const ORDER = {
  'w:pPr': 'pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange',
  'w:rPr': 'ins del moveFrom moveTo rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath',
  'w:tblPr': 'tblStyle tblpPr tblOverlap bidiVisual tblStyleRowBandSize tblStyleColBandSize tblW jc tblCellSpacing tblInd tblBorders shd tblLayout tblCellMar tblLook tblCaption tblDescription',
  'w:tcPr': 'cnfStyle tcW gridSpan hMerge vMerge tcBorders shd noWrap tcMar textDirection tcFitText vAlign hideMark',
  'w:sectPr': 'headerReference|footerReference footnotePr endnotePr type pgSz pgMar paperSrc pgBorders lnNumType pgNumType cols formProt vAlign noEndnote titlePg textDirection bidi rtlGutter docGrid printerSettings',
  'w:pBdr': 'top left bottom right between bar', 'w:tblBorders': 'top left bottom right insideH insideV', 'w:tcBorders': 'top left bottom right insideH insideV tl2br tr2bl',
  'w:tblCellMar': 'top left bottom right', 'w:tbl': 'tblPr tblGrid tr', 'w:tr': 'tblPrEx trPr tc',
  'w:lvl': 'start numFmt lvlRestart pStyle isLgl suff lvlText lvlPicBulletId legacy lvlJc pPr rPr',
  'w:abstractNum': 'nsid multiLevelType tmpl name styleLink numStyleLink lvl', 'w:numbering': 'numPicBullet abstractNum num numIdMacAtCleanup',
  'w:num': 'abstractNumId lvlOverride', 'w:styles': 'docDefaults latentStyles style', 'w:docDefaults': 'rPrDefault pPrDefault',
  'w:style': 'name aliases basedOn next link autoRedefine hidden uiPriority semiHidden unhideWhenUsed qFormat locked personal personalCompose personalReply rsid pPr rPr tblPr trPr tcPr tblStylePr',
  'w:font': 'altName panose1 charset family notTrueType pitch sig',
  'w:settings': 'writeProtection view zoom removePersonalInformation removeDateAndTime doNotDisplayPageBoundaries displayBackgroundShape printPostScriptOverText printFractionalCharacterWidth printFormsData embedTrueTypeFonts embedSystemFonts saveSubsetFonts saveFormsData mirrorMargins alignBordersAndEdges bordersDoNotSurroundHeader bordersDoNotSurroundFooter gutterAtTop hideSpellingErrors hideGrammaticalErrors activeWritingStyle proofState formsDesign attachedTemplate linkStyles stylePaneFormatFilter stylePaneSortMethod documentType mailMerge revisionView trackRevisions doNotTrackMoves doNotTrackFormatting documentProtection autoFormatOverride styleLockTheme styleLockQFSet defaultTabStop autoHyphenation consecutiveHyphenLimit hyphenationZone doNotHyphenateCaps showEnvelope summaryLength clickAndTypeStyle defaultTableStyle evenAndOddHeaders bookFoldRevPrinting bookFoldPrinting bookFoldPrintingSheets drawingGridHorizontalSpacing drawingGridVerticalSpacing displayHorizontalDrawingGridEvery displayVerticalDrawingGridEvery doNotUseMarginsForDrawingGridOrigin drawingGridHorizontalOrigin drawingGridVerticalOrigin doNotShadeFormData noPunctuationKerning characterSpacingControl printTwoOnOne strictFirstAndLastChars noLineBreaksAfter noLineBreaksBefore savePreviewPicture doNotValidateAgainstSchema saveInvalidXml ignoreMixedContent alwaysShowPlaceholderText doNotDemarcateInvalidXml saveXmlDataOnly useXSLTWhenSaving saveThroughXslt showXMLTags alwaysMergeEmptyNamespace updateFields hdrShapeDefaults footnotePr endnotePr compat docVars rsids mathPr attachedSchema themeFontLang clrSchemeMapping doNotIncludeSubdocsInStats doNotAutoCompressPictures forceUpgrade captions readModeInkLockDown smartTagType schemaLibrary shapeDefaults doNotEmbedSmartTags decimalSymbol listSeparator',
  'wp:inline': 'wp:extent wp:effectExtent wp:docPr wp:cNvGraphicFramePr a:graphic', 'pic:pic': 'pic:nvPicPr pic:blipFill pic:spPr',
  'pic:blipFill': 'a:blip a:srcRect a:tile a:stretch',
};
function orderProblems(node, out) {
  for (const c of node.children) {
    if (typeof c === 'string') continue;
    const rule = ORDER[c.name];
    if (rule) {
      const seq = rule.split(' ').map((s) => s.split('|').map((x) => (x.includes(':') ? x : 'w:' + x)));
      let pos = 0;
      for (const k of c.children) {
        if (typeof k === 'string') continue;
        let idx = seq.findIndex((alts) => alts.includes(k.name));
        if (idx < 0) { out.push(c.name + ' has unexpected child ' + k.name); continue; }
        if (idx < pos) out.push(c.name + ': ' + k.name + ' is out of order');
        pos = idx;
      }
    }
    if (c.name === 'w:p' || c.name === 'w:r') {
      const els = c.children.filter((k) => typeof k !== 'string');
      const pr = c.name === 'w:p' ? 'w:pPr' : 'w:rPr';
      els.forEach((k, n) => { if (k.name === pr && n > 0) out.push(pr + ' is not the first child of ' + c.name); });
    }
    if (c.name === 'w:tc' || c.name === 'w:hdr' || c.name === 'w:ftr') {
      const blocks = c.children.filter((k) => typeof k !== 'string' && k.name !== 'w:tcPr');
      if (!blocks.length || blocks[blocks.length - 1].name !== 'w:p') out.push(c.name + ' must end with a paragraph');
    }
    if (c.name === 'w:body') { const els = c.children.filter((k) => typeof k !== 'string'); if (!els.length || els[els.length - 1].name !== 'w:sectPr') out.push('body must end with sectPr'); }
    orderProblems(c, out);
  }
  return out;
}
async function validatePackage(bytes) {
  const files = await O.unzip(bytes);
  const problems = [];
  const names = Array.from(files.keys());
  assert.strictEqual(names[0], '[Content_Types].xml', 'content types come first');
  const ct = O.contentTypes(files);
  const xmlParts = new Map();
  for (const [name, data] of files) {
    if (name !== '[Content_Types].xml' && !name.endsWith('.rels')) {
      const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
      if (!ct.overrides['/' + name] && !ct.defaults[ext]) problems.push('no content type for ' + name);
    }
    if (/\.(xml|rels)$/.test(name)) {
      const text = O.utf8(data);
      for (const e of xmlProblems(text)) problems.push(name + ': ' + e);
      const x = O.parseXml(text); xmlParts.set(name, x);
      for (const e of orderProblems(x, [])) problems.push(name + ': ' + e);
    }
  }
  for (const p of Object.keys(ct.overrides)) if (!files.has(p.slice(1))) problems.push('content type override for a missing part ' + p);
  // every relationship target exists, every r:id / r:embed resolves
  for (const name of names.filter((n) => n.endsWith('.rels'))) {
    const src = name.replace(/(^|\/)_rels\/([^/]*)\.rels$/, '$1$2');
    const rels = O.rels(files, src);
    const ids = new Set();
    for (const r of rels.values()) {
      if (ids.has(r.id)) problems.push(name + ': duplicate id ' + r.id); ids.add(r.id);
      if (!/^http:\/\/schemas\.openxmlformats\.org\//.test(r.type)) problems.push(name + ': odd relationship type ' + r.type);
      if (!r.external && !files.has(r.target)) problems.push(name + ': missing target ' + r.target);
      if (r.external && !/^[a-z][a-z0-9+.-]*:[^\s"<>]*$/i.test(r.target)) problems.push(name + ': invalid external URI ' + r.target);
    }
  }
  for (const [name, x] of xmlParts) {
    if (!/^word\/[^/]+\.xml$/.test(name)) continue;
    const rels = O.rels(files, name);
    const walk = (n) => { for (const c of n.children) { if (typeof c === 'string') continue; for (const k of ['r:id', 'r:embed']) if (c.attrs[k] && !rels.has(c.attrs[k])) problems.push(name + ': dangling ' + k + '=' + c.attrs[k]); walk(c); } };
    walk(x);
  }
  // style and numbering references resolve
  const styleIds = new Set(O.findAll(xmlParts.get('word/styles.xml'), 'w:style').map((s) => O.attr(s, 'w:styleId')));
  const numIds = new Set(O.findAll(xmlParts.get('word/numbering.xml'), 'w:num').map((s) => O.attr(s, 'w:numId')));
  const docPrIds = [];
  for (const [name, x] of xmlParts) {
    if (!/^word\/(document|header\d+|footer\d+)\.xml$/.test(name)) continue;
    for (const s of O.findAll(x, 'w:pStyle').concat(O.findAll(x, 'w:rStyle'), O.findAll(x, 'w:tblStyle'))) if (!styleIds.has(O.attr(s, 'w:val'))) problems.push(name + ': unknown style ' + O.attr(s, 'w:val'));
    for (const s of O.findAll(x, 'w:numId')) if (!numIds.has(O.attr(s, 'w:val'))) problems.push(name + ': unknown numId ' + O.attr(s, 'w:val'));
    for (const s of O.findAll(x, 'wp:docPr')) docPrIds.push(O.attr(s, 'id'));
  }
  if (new Set(docPrIds).size !== docPrIds.length) problems.push('duplicate wp:docPr ids');
  return { files, problems };
}

const SAMPLE_PNG = png(40, 20);
function richModel() {
  return {
    properties: { title: 'Round trip & <test>', creator: 'Tester', subject: 'BTDocx' },
    page: { width: 612, height: 792, margins: { top: 72, right: 54, bottom: 72, left: 54 }, header: [{ type: 'paragraph', runs: [{ text: 'Header text' }] }], footer: 'Page {page} of {pages}' },
    body: [
      { type: 'paragraph', headingLevel: 1, runs: [{ text: 'Heading One' }] },
      { type: 'paragraph', headingLevel: 3, text: 'Heading Three' },
      { type: 'paragraph', align: 'justify', spacing: { before: 6, after: 12, line: 1.5, lineRule: 'auto' }, indent: { left: 36, firstLine: 18 }, keepNext: true,
        runs: [{ text: 'Bold ', bold: true }, { text: 'italic ', italic: true, color: [1, 0, 0] }, { text: 'link', link: 'https://example.com/a b?x=1&y=2' },
          { text: '\tafter tab' }, { text: ' sup', vertAlign: 'superscript', size: 8 }, { text: ' hl', highlight: [1, 1, 0] }, { text: ' shd', highlight: '#FFCC99' },
          { text: ' under', underline: true, underlineStyle: 'double' }, { text: ' strike', strike: true }, { text: ' font', font: 'Courier New', size: 14 },
          { text: ' caps', caps: true }, { text: ' sub', vertAlign: 'subscript' }, { text: ' anchor', link: '#target' }, { text: '\nline two' }] },
      { type: 'paragraph', align: 'center', shading: [0.9, 0.9, 1], borders: { top: { style: 'single', width: 1, color: [0, 0, 1], space: 2 }, bottom: null },
        spacing: { line: 20, lineRule: 'exact' }, indent: { left: 18, hanging: 9 }, runs: [{ text: 'centered & <escaped> "quotes"' }], bookmarks: ['target'] },
      { type: 'paragraph', list: { level: 0, format: 'bullet' }, runs: [{ text: 'Bullet 1' }] },
      { type: 'paragraph', list: { level: 1, format: 'decimal' }, runs: [{ text: 'Nested number' }] },
      { type: 'paragraph', list: { level: 1, format: 'decimal' }, runs: [{ text: 'Nested number 2' }] },
      { type: 'paragraph', list: { level: 0, format: 'bullet', marker: '\u27A2' }, runs: [{ text: 'Bullet 2' }] },
      { type: 'paragraph', text: 'plain' },
      { type: 'paragraph', list: { level: 0, format: 'decimal' }, runs: [{ text: 'One' }] },
      { type: 'paragraph', list: { level: 0, format: 'decimal' }, runs: [{ text: 'Two' }] },
      { type: 'paragraph', list: { level: 0, format: 'upperRoman', start: 4 }, runs: [{ text: 'Roman four' }] },
      { type: 'pageBreak' },
      { type: 'paragraph', text: 'After the break' },
      { type: 'table', grid: [100, 100, 200], borders: { width: 1, color: [0.2, 0.2, 0.2] }, align: 'center', rows: [
        { header: true, cells: [{ text: 'A' }, { text: 'B', shading: [0.8, 0.8, 1] }, { text: 'C' }] },
        { height: 30, cells: [{ text: 'span2', gridSpan: 2 }, { text: 'tall', rowSpan: 2, vAlign: 'middle' }] },
        { cells: [{ text: 'x', borders: { top: null, left: { style: 'double', width: 1.5, color: [1, 0, 0] }, bottom: null, right: null } },
          { blocks: [{ type: 'paragraph', runs: [{ text: 'img ' }, { text: '', image: { bytes: SAMPLE_PNG, mime: 'image/png', width: 40, height: 20 } }] },
            { type: 'table', rows: [{ cells: [{ text: 'nested' }] }] }] }] },
      ] },
      { type: 'section', page: { width: 792, height: 612, orientation: 'landscape', header: 'Landscape header', footer: [{ type: 'paragraph', runs: [{ text: '{page}' }] }] } },
      { type: 'paragraph', runs: [{ text: 'Landscape section' }, { text: '', image: { bytes: SAMPLE_PNG } }, { text: '', image: { bytes: jpegHeader(300, 150), width: 90 } },
        { text: '', image: { bytes: gifHeader(16, 8) } }, { text: '', image: { bytes: new Uint8Array([1, 2, 3, 4, 5, 6]) } }] },
      { type: 'table', rows: [{ cells: [{ text: 'last table' }] }] },
    ],
  };
}

test('writer: valid package (well-formed XML, schema order, relationships, content types, references)', async () => {
  const bytes = await D.write(richModel());
  const { files, problems } = await validatePackage(bytes);
  assert.deepStrictEqual(problems, []);
  for (const p of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/_rels/document.xml.rels', 'word/styles.xml', 'word/numbering.xml', 'word/settings.xml',
    'word/fontTable.xml', 'docProps/core.xml', 'docProps/app.xml', 'word/header1.xml', 'word/footer1.xml', 'word/header2.xml', 'word/footer2.xml', 'word/media/image1.png']) assert.ok(files.has(p), p);
  const styles = O.utf8(files.get('word/styles.xml'));
  for (const id of ['Normal', 'Heading1', 'Heading6', 'Title', 'ListParagraph', 'TableGrid', 'Hyperlink']) assert.ok(styles.includes('w:styleId="' + id + '"'), id);
  const doc = O.utf8(files.get('word/document.xml'));
  assert.ok(doc.includes('&amp; &lt;escaped&gt; &quot;quotes&quot;'));
  assert.ok(!files.has('word/media/image4.png'), 'unsupported image bytes are skipped');
  const media = Array.from(files.keys()).filter((n) => n.startsWith('word/media/'));
  assert.deepStrictEqual(media.sort(), ['word/media/image1.png', 'word/media/image2.jpeg', 'word/media/image3.gif'], 'the same image bytes are stored once');
  const ftr = O.utf8(files.get('word/footer1.xml'));
  assert.ok(/<w:fldSimple w:instr=" PAGE ">/.test(ftr) && /<w:fldSimple w:instr=" NUMPAGES ">/.test(ftr));
  // an empty model still makes a valid document
  const empty = await validatePackage(await D.write({}));
  assert.deepStrictEqual(empty.problems, []);
});

test('writer: loose or broken model input never throws and still gives a valid package', async () => {
  const weird = {
    page: { width: 'x', height: -5, margins: 36, header: 7, footer: [null, 'footer string', { runs: 'nope' }] },
    body: ['plain string', 42, null, undefined, { type: 'mystery' }, { runs: [null, 'loose', 5, { text: null }, { text: 'x', size: NaN, color: 'nope', font: 42, highlight: 'pink' }] },
      { type: 'paragraph', tabs: [null, { pos: 'x' }, { pos: 72, align: 'weird', leader: 'stars' }], borders: 'none', spacing: 'wide', indent: [1, 2], list: 'yes', bookmarks: [null, 'a b', 'a b'] },
      { type: 'table', rows: 'nope' }, { type: 'table', rows: [null, { cells: null }, { cells: [null, 'str cell', { text: 'ok', gridSpan: 1e9, rowSpan: -3, borders: 'x' }] }] },
      { type: 'paragraph', runs: [{ text: '', image: { bytes: 'not bytes' } }, { text: '', image: { bytes: new Uint8Array(0) } }, { text: '', image: null }] },
      { type: 'section', page: null }, { type: 'section' }, { type: 'pageBreak' }, { type: 'pageBreak' }],
    footnotes: [null, 'loose note', { note: 'footnote', noteNumber: 3, runs: [{ text: 'orphan' }] }],
    properties: { title: { toString() { return 'obj title'; } } },
  };
  const bytes = await D.write(weird);
  const { problems } = await validatePackage(bytes);
  assert.deepStrictEqual(problems, []);
  const m = await D.read(bytes);
  const texts = [];
  const walk = (bs) => { for (const b of bs) { if (b.type === 'paragraph') { if (textOf(b)) texts.push(textOf(b)); } else if (b.type === 'table') for (const r of b.rows) for (const c of r.cells) walk(c.blocks); } };
  walk(m.body);
  for (const t of ['plain string', '42', 'loose5x', 'str cell', 'ok', 'loose note', 'orphan']) assert.ok(texts.some((x) => x.includes(t)), t + ' in ' + JSON.stringify(texts));
  assert.strictEqual(m.page.margins.left, 36);
  assert.deepStrictEqual(m.page.footer.map(textOf), ['footer string', '']);
});

test('writer -> reader round trip keeps text, formatting, lists, tables, images and sections', async () => {
  const m = await D.read(await D.write(richModel()));
  assert.deepStrictEqual(m.warnings, []);
  assert.strictEqual(m.properties.title, 'Round trip & <test>'); assert.strictEqual(m.properties.creator, 'Tester');
  assert.deepStrictEqual([m.page.width, m.page.height, m.page.margins.left, m.page.margins.right, m.page.margins.top], [612, 792, 54, 54, 72]);
  assert.deepStrictEqual(m.page.header.map(textOf), ['Header text']); assert.deepStrictEqual(m.page.footer.map(textOf), ['Page {page} of {pages}']);
  const B = m.body;
  const ps = paras(B);
  const find = (t) => ps.find((p) => textOf(p).startsWith(t));
  assert.strictEqual(find('Heading One').headingLevel, 1); assert.strictEqual(find('Heading Three').headingLevel, 3);
  const rich = find('Bold');
  assert.strictEqual(rich.align, 'justify'); assert.deepStrictEqual(rich.spacing, { before: 6, after: 12, line: 1.5, lineRule: 'auto' });
  assert.deepStrictEqual([rich.indent.left, rich.indent.firstLine], [36, 18]); assert.ok(rich.keepNext);
  const r = Object.fromEntries(rich.runs.filter((x) => !x.tab && !x.break).map((x) => [x.text.trim(), x]));
  assert.ok(r.Bold.bold); assert.ok(r.italic.italic); assert.strictEqual(rgb(r.italic.color), 'FF0000');
  assert.strictEqual(r.link.link, 'https://example.com/a%20b?x=1&y=2'); assert.ok(r.link.underline);
  assert.strictEqual(r.sup.vertAlign, 'superscript'); assert.strictEqual(r.sup.size, 8); assert.strictEqual(r.sub.vertAlign, 'subscript');
  assert.strictEqual(rgb(r.hl.highlight), 'FFFF00'); assert.strictEqual(rgb(r.shd.highlight), 'FFCC99');
  assert.strictEqual(r.under.underlineStyle, 'double'); assert.ok(r.strike.strike);
  assert.deepStrictEqual([r.font.font, r.font.size], ['Courier New', 14]); assert.ok(r.caps.caps); assert.strictEqual(r.anchor.link, '#target');
  assert.ok(rich.runs.some((x) => x.tab)); assert.ok(rich.runs.some((x) => x.break === 'line'));
  assert.deepStrictEqual(rich.runs.slice(-3).map((x) => [x.text, x.break || null]), [[' anchor', null], ['', 'line'], ['line two', null]]);
  const c = find('centered');
  assert.strictEqual(textOf(c), 'centered & <escaped> "quotes"');
  assert.strictEqual(c.align, 'center'); assert.strictEqual(rgb(c.shading), 'E6E6FF'); assert.deepStrictEqual(c.borders.top, { style: 'single', width: 1, color: [0, 0, 1], space: 2 });
  assert.deepStrictEqual(c.spacing.line, 20); assert.strictEqual(c.spacing.lineRule, 'exact'); assert.deepStrictEqual([c.indent.left, c.indent.hanging], [18, 9]);
  assert.deepStrictEqual(c.bookmarks, ['target']);
  const mk = (t) => find(t).list && find(t).list.marker;
  assert.deepStrictEqual(['Bullet 1', 'Nested number', 'Nested number 2', 'Bullet 2', 'plain', 'One', 'Two', 'Roman four'].map(mk), ['\u2022', '1.', '2.', '\u27A2', null, '1.', '2.', 'IV.']);
  assert.strictEqual(find('Bullet 1').list.format, 'bullet'); assert.strictEqual(find('Nested number').list.level, 1);
  const iBreak = B.findIndex((b) => b.type === 'paragraph' && textOf(b) === 'After the break');
  assert.ok(B[iBreak].pageBreakBefore);
  const t = B.find((b) => b.type === 'table');
  assert.deepStrictEqual(t.grid, [100, 100, 200]); assert.strictEqual(t.align, 'center');
  assert.ok(t.rows[0].header); assert.strictEqual(t.rows[1].height, 30);
  assert.deepStrictEqual(t.rows.map((row) => row.cells.map((cell) => [cell.gridSpan, cell.vMerge, cell.blocks.map((b) => (b.type === 'table' ? 'T' : textOf(b))).join('/')])),
    [[[1, null, 'A'], [1, null, 'B'], [1, null, 'C']], [[2, null, 'span2'], [1, 'restart', 'tall']], [[1, null, 'x'], [1, null, 'img /T/'], [1, 'continue', '']]]); // Word needs a paragraph after a nested table
  assert.strictEqual(t.rows[1].cells[1].vAlign, 'middle');
  assert.strictEqual(rgb(t.rows[0].cells[1].shading), 'CCCCFF');
  assert.deepStrictEqual(t.rows[0].cells[0].borders.top, { style: 'single', width: 1, color: [0.2, 0.2, 0.2], space: 0 });
  assert.strictEqual(t.rows[2].cells[0].borders.left.style, 'double'); assert.strictEqual(t.rows[2].cells[0].borders.top, null);
  const img = t.rows[2].cells[1].blocks[0].runs[1].image;
  assert.deepStrictEqual([img.width, img.height, img.mime, img.bytes.length], [40, 20, 'image/png', SAMPLE_PNG.length]);
  const sec = B.find((b) => b.type === 'section');
  assert.deepStrictEqual([sec.page.width, sec.page.height, sec.page.orientation], [792, 612, 'landscape']);
  assert.deepStrictEqual(sec.page.header.map(textOf), ['Landscape header']); assert.strictEqual(sec.page.header[0].align, 'center');
  assert.deepStrictEqual(sec.page.footer.map(textOf), ['{page}']);
  const land = find('Landscape section');
  assert.deepStrictEqual(land.runs.filter((x) => x.image).map((x) => [x.image.mime, x.image.width, x.image.height]),
    [['image/png', 30, 15], ['image/jpeg', 90, 45], ['image/gif', 12, 6]]);
  assert.strictEqual(B[B.length - 1].type, 'paragraph', 'a final paragraph follows a closing table');
});

test('reader -> writer -> reader keeps the content of a Word-like document', async () => {
  const src = await readDoc(P(R('Title text'), '<w:pStyle w:val="Title"/>') + P(R('H1'), '<w:pStyle w:val="Heading1"/>') +
    P(R('item a'), '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr>') + P(R('item b'), '<w:numPr><w:ilvl w:val="1"/><w:numId w:val="2"/></w:numPr>') +
    P(R('item c'), '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr>') + P(R('bullet'), '<w:pStyle w:val="ListBullet"/>') +
    P(R('Body ') + R('bold', '<w:b/>') + R(' link', '<w:color w:val="0000FF"/>'), '<w:pStyle w:val="Body"/>') +
    P(R('Anchor') + textBox('Box')) +
    '<w:tbl><w:tblPr><w:tblStyle w:val="GridTable4"/><w:tblLook w:val="04A0"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
    '<w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr>' + P(R('m')) + '</w:tc><w:tc>' + P(R('r1')) + '</w:tc></w:tr>' +
    '<w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr>' + P('') + '</w:tc><w:tc>' + P(R('r2')) + '</w:tc></w:tr></w:tbl>' + P(R('end')));
  const back = await D.read(await D.write(src));
  assert.deepStrictEqual(back.warnings, []);
  const flat = (blocks, out) => { for (const b of blocks) { if (b.type === 'paragraph') { const t = textOf(b); if (t) out.push(t); } else if (b.type === 'table') for (const row of b.rows) for (const c of row.cells) flat(c.blocks, out); } return out; };
  assert.deepStrictEqual(flat(back.body, []), flat(src.body, []));
  const pick = (m) => paras(m.body).filter((p) => p.runs.length).map((p) => [textOf(p), p.headingLevel, p.align, p.list && p.list.marker, p.spacing.before, p.spacing.after, p.indent.left, p.indent.hanging, p.runs.map((x) => [x.bold, x.italic, x.size, rgb(x.color), x.font].join())]);
  assert.deepStrictEqual(pick(back), pick(src));
  const t1 = src.body.find((b) => b.type === 'table'), t2 = back.body.find((b) => b.type === 'table');
  assert.deepStrictEqual(t2.rows.map((r) => r.cells.map((c) => [c.vMerge, rgb(c.shading), c.borders.top && c.borders.top.style])), t1.rows.map((r) => r.cells.map((c) => [c.vMerge, rgb(c.shading), c.borders.top && c.borders.top.style])));
  assert.deepStrictEqual(t2.grid, t1.grid);
});

test('real Word templates on this Mac: read every QuickStyles .dotx and the building-block glossaries, write them back', async (t) => {
  const base = '/Applications/Microsoft Word.app/Contents/Resources/';
  const quick = base + 'QuickStyles/';
  if (!fs.existsSync(quick)) { t.skip('Microsoft Word is not installed'); return; }
  const templates = fs.readdirSync(quick).filter((f) => /\.dot[xm]$/i.test(f));
  assert.ok(templates.length > 0);
  for (const f of templates) {
    const m = await D.read(fs.readFileSync(quick + f));
    assert.ok(Array.isArray(m.body) && m.page.width > 0, f);
    const { problems } = await validatePackage(await D.write(m));
    assert.deepStrictEqual(problems, [], f);
  }
  const glossaries = [];
  for (const l of fs.readdirSync(base)) {
    const dir = base + l + '/Document Elements/';
    if (l.endsWith('.lproj') && fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) if (/\.dotx$/i.test(f)) glossaries.push(dir + f);
  }
  let blocks = 0;
  for (const p of glossaries.filter((p, i) => /\/(en|ja|de)\.lproj\//.test(p) || i % 7 === 0)) {
    const files = await O.unzip(fs.readFileSync(p));
    // promote the building-block (glossary) part to the main document
    files.set('_rels/.rels', O.utf8Bytes('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' + REL + 'officeDocument" Target="word/glossary/document.xml"/></Relationships>'));
    const m = await D.read(await O.zip(Array.from(files, ([name, data]) => ({ name, data }))));
    blocks += m.body.length;
    const bytes = await D.write(m);
    const { problems } = await validatePackage(bytes);
    assert.deepStrictEqual(problems, [], p);
    const back = await D.read(bytes);
    const flat = (bs, out) => { for (const b of bs) { if (b.type === 'paragraph') { const s = textOf(b); if (s.trim()) out.push(s); } else if (b.type === 'table') for (const row of b.rows) for (const c of row.cells) flat(c.blocks, out); } return out; };
    assert.deepStrictEqual(flat(back.body, []), flat(m.body, []), p);
  }
  assert.ok(glossaries.length === 0 || blocks > 0);
});

test('performance: large documents stay fast', async () => {
  let body = '';
  for (let i = 0; i < 20000; i++) body += P(R('Paragraph number ' + i + ' with some text. ') + R('Bold part ' + i, '<w:b/>'), i % 10 === 0 ? '<w:pStyle w:val="Heading1"/>' : '');
  let rows = '';
  for (let r = 0; r < 300; r++) { rows += '<w:tr>'; for (let c = 0; c < 8; c++) rows += '<w:tc>' + P(R('r' + r + 'c' + c)) + '</w:tc>'; rows += '</w:tr>'; }
  body += '<w:tbl><w:tblPr><w:tblStyle w:val="GridTable4"/></w:tblPr><w:tblGrid>' + '<w:gridCol w:w="1000"/>'.repeat(8) + '</w:tblGrid>' + rows + '</w:tbl>';
  const pkg = await makeDocx({ 'word/document.xml': docXml(body), 'word/styles.xml': STYLES, 'word/theme/theme1.xml': THEME }, { 'word/document.xml': [['rId1', 'styles', 'styles.xml'], ['rId3', 'theme', 'theme/theme1.xml']] });
  let t0 = Date.now();
  const m = await D.read(pkg);
  const readMs = Date.now() - t0;
  assert.strictEqual(m.body.length, 20001);
  t0 = Date.now();
  const out = await D.write(m);
  const writeMs = Date.now() - t0;
  assert.ok(out.length > 10000);
  assert.ok(readMs < 8000 && writeMs < 8000, 'read ' + readMs + ' ms, write ' + writeMs + ' ms');
});

test('helpers: number formats, symbol fonts, image sizes', () => {
  assert.deepStrictEqual([1, 4, 9, 14, 40, 1999].map((n) => D.formatNumber(n, 'upperRoman')), ['I', 'IV', 'IX', 'XIV', 'XL', 'MCMXCIX']);
  assert.deepStrictEqual([1, 26, 27, 28].map((n) => D.formatNumber(n, 'lowerLetter')), ['a', 'z', 'aa', 'bb']);
  assert.deepStrictEqual([1, 2, 3, 11, 22, 103].map((n) => D.formatNumber(n, 'ordinal')), ['1st', '2nd', '3rd', '11th', '22nd', '103rd']);
  assert.strictEqual(D.formatNumber(21, 'cardinalText'), 'Twenty-one'); assert.strictEqual(D.formatNumber(12, 'ordinalText'), 'Twelfth');
  assert.strictEqual(D.formatNumber(5, 'decimalZero'), '05'); assert.strictEqual(D.formatNumber(3, 'decimalEnclosedCircle'), '\u2462');
  assert.strictEqual(D.formatNumber(6, 'chicago'), '\u2020\u2020'); assert.strictEqual(D.formatNumber(7, 'none'), '');
  assert.deepStrictEqual([1, 10, 11, 21, 105, 2024].map((n) => D.formatNumber(n, 'japaneseCounting')), ['一', '十', '十一', '二十一', '百五', '二千二十四']);
  assert.strictEqual(D.formatNumber(42, 'hindiNumbers'), '\u096A\u0968'); assert.strictEqual(D.formatNumber(7, 'unknownFormat'), '7');
  assert.strictEqual(D.symbolToUnicode(0xF0B7, 'Symbol'), '\u2022'); assert.strictEqual(D.symbolToUnicode(0xF0A7, 'Wingdings'), '\u25AA');
  assert.strictEqual(D.symbolToUnicode(0xF061, 'Symbol'), '\u03B1'); assert.strictEqual(D.symbolToUnicode(0xF0B7, null), '\u2022');
  assert.strictEqual(D.symbolToUnicode(0x41, 'Arial'), 'A');
  assert.deepStrictEqual(D.imageSize(png(10, 7, 300)), { width: 10, height: 7, dpiX: 299.9994, dpiY: 299.9994 });
  assert.deepStrictEqual(D.imageSize(jpegHeader(640, 480)), { width: 640, height: 480, dpiX: 72, dpiY: 72 });
  assert.deepStrictEqual(D.imageSize(gifHeader(3, 2)), { width: 3, height: 2, dpiX: 96, dpiY: 96 });
  assert.strictEqual(D.imageSize(new Uint8Array(30)), null);
});

test('macOS textutil can open a written document (skipped elsewhere)', async (t) => {
  if (!fs.existsSync('/usr/bin/textutil')) { t.skip('textutil not available'); return; }
  const os = require('os'), path = require('path'), cp = require('child_process');
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'btdocx-'));
  const file = path.join(dir, 'check.docx');
  fs.writeFileSync(file, await D.write(richModel()));
  let out;
  try { out = cp.execFileSync('/usr/bin/textutil', ['-convert', 'txt', '-stdout', file], { encoding: 'utf8', timeout: 20000 }); }
  catch (e) { t.skip('textutil could not run here: ' + e.message.split('\n')[0]); return; }
  finally { try { fs.unlinkSync(file); fs.rmdirSync(dir); } catch (e) { /* ignore */ } }
  for (const s of ['Heading One', 'Bold italic link', 'Bullet 1', 'span2', 'nested', 'Landscape section']) assert.ok(out.includes(s), s);
});
