'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const O = require('../assets/js/office-core.js');
const X = require('../assets/js/office-xlsx.js');

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const MC = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="x14ac xr xr2 xr3" xmlns:x14ac="http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';

function pkg(files) { return O.zip(Object.entries(files).map(([name, data]) => ({ name, data }))); }
const near = (a, b, eps = 0.003) => Array.isArray(a) && a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= eps);

// A workbook shaped like real Excel 365 output: themed styles, shared strings with rich text and phonetic runs,
// shared formulas, cells without r attributes, hidden/veryHidden sheets, a chart sheet and a missing part.
function excelLikeWorkbook() {
  return pkg({
    '[Content_Types].xml': HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
    '_rels/.rels': HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' + REL + 'officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': HEAD + '<workbook ' + NS + ' ' + MC + '><fileVersion appName="xl" lastEdited="7" lowestEdited="7" rupBuild="27425"/><workbookPr defaultThemeVersion="166925"/>' +
      '<bookViews><workbookView xWindow="-120" yWindow="-120" windowWidth="29040" windowHeight="15840" activeTab="1"/></bookViews><sheets>' +
      '<sheet name="Data" sheetId="1" r:id="rId1"/><sheet name="Hidden" sheetId="2" state="hidden" r:id="rId2"/><sheet name="Secret" sheetId="3" state="veryHidden" r:id="rId3"/>' +
      '<sheet name="Chart1" sheetId="4" r:id="rId4"/><sheet name="Missing" sheetId="5" r:id="rId9"/></sheets>' +
      '<definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">Data!$A$1:$E$20</definedName><definedName name="_xlnm.Print_Titles" localSheetId="0">Data!$1:$1</definedName><definedName name="Total">Data!$B$2</definedName></definedNames><calcPr calcId="191029"/></workbook>',
    'xl/_rels/workbook.xml.rels': HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="' + REL + 'worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="' + REL + 'worksheet" Target="worksheets/sheet2.xml"/>' +
      '<Relationship Id="rId3" Type="' + REL + 'worksheet" Target="/xl/worksheets/sheet3.xml"/><Relationship Id="rId4" Type="' + REL + 'chartsheet" Target="chartsheets/sheet1.xml"/>' +
      '<Relationship Id="rId9" Type="' + REL + 'worksheet" Target="worksheets/nope.xml"/>' +
      '<Relationship Id="rId5" Type="' + REL + 'theme" Target="theme/theme1.xml"/><Relationship Id="rId6" Type="' + REL + 'styles" Target="styles.xml"/><Relationship Id="rId7" Type="' + REL + 'sharedStrings" Target="sharedStrings.xml"/></Relationships>',
    'xl/theme/theme1.xml': HEAD + '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme"><a:themeElements><a:clrScheme name="Office">' +
      '<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>' +
      '<a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4>' +
      '<a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme></a:themeElements></a:theme>',
    'xl/styles.xml': HEAD + '<styleSheet ' + NS + ' ' + MC + '>' +
      '<numFmts count="3"><numFmt numFmtId="164" formatCode="0.000"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="166" formatCode="[Red]0.00;[Blue]\\-0.00"/></numFmts>' +
      '<fonts count="6" x14ac:knownFonts="1">' +
      '<font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>' +
      '<font><b/><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>' +
      '<font><i/><u/><sz val="14"/><color rgb="FFFF0000"/><name val="Arial"/><family val="2"/></font>' +
      '<font><sz val="11"/><color theme="4" tint="-0.249977111117893"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>' +
      '<font><strike/><sz val="9"/><color indexed="10"/><name val="Times New Roman"/></font>' +
      '<font><b val="0"/><u val="none"/><sz val="11"/><color auto="1"/><name val="Calibri"/></font></fonts>' +
      '<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor theme="0" tint="-0.14999847407452621"/><bgColor indexed="64"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/><bgColor indexed="64"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor indexed="13"/><bgColor indexed="64"/></patternFill></fill></fills>' +
      '<borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border>' +
      '<border><left style="thin"><color indexed="64"/></left><right style="thin"><color indexed="64"/></right><top style="thin"><color indexed="64"/></top><bottom style="thin"><color indexed="64"/></bottom><diagonal/></border>' +
      '<border><left/><right/><top style="double"><color auto="1"/></top><bottom style="medium"><color rgb="FFFF0000"/></bottom><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="12">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
      '<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
      '<xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
      '<xf numFmtId="4" fontId="2" fillId="3" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>' +
      '<xf numFmtId="164" fontId="3" fillId="0" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>' +
      '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
      '<xf numFmtId="166" fontId="4" fillId="4" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1" indent="2"/></xf>' +
      '<xf numFmtId="49" fontId="5" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>' +
      '<xf numFmtId="0" fontId="0" fillId="4" borderId="0" xfId="0" applyFill="1"/>' +
      '<xf numFmtId="20" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right"/></xf>' +
      '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>',
    'xl/sharedStrings.xml': HEAD + '<sst ' + NS + ' count="12" uniqueCount="8"><si><t>Name</t></si><si><t>Amount</t></si>' +
      '<si><r><t xml:space="preserve">Rich </t></r><r><rPr><b/><sz val="11"/><color rgb="FFFF0000"/><rFont val="Calibri"/><family val="2"/><scheme val="minor"/></rPr><t>text</t></r></si>' +
      '<si><t>東京</t><rPh sb="0" eb="2"><t>トウキョウ</t></rPh><phoneticPr fontId="1"/></si><si><t xml:space="preserve">  padded  </t></si>' +
      '<si><t>Line1_x000D_\nLine2</t></si><si><t>Date</t></si><si><t>Pct</t></si></sst>',
    'xl/worksheets/sheet1.xml': HEAD + '<worksheet ' + NS + ' ' + MC + '><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:F12"/>' +
      '<sheetViews><sheetView showGridLines="0" tabSelected="1" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="B3" sqref="B3"/></sheetView></sheetViews>' +
      '<sheetFormatPr defaultRowHeight="15" x14ac:dyDescent="0.25"/>' +
      '<cols><col min="1" max="1" width="20.7109375" customWidth="1"/><col min="2" max="2" width="12" customWidth="1"/><col min="3" max="3" width="5" hidden="1" customWidth="1"/><col min="5" max="7" width="15.5" customWidth="1"/></cols>' +
      '<sheetData>' +
      '<row r="1" spans="1:5" x14ac:dyDescent="0.25"><c r="A1" s="1" t="s"><v>0</v></c><c r="B1" s="1" t="s"><v>1</v></c><c r="C1" s="1" t="s"><v>6</v></c><c r="D1" s="1" t="s"><v>7</v></c><c r="E1" s="1" t="s"><v>3</v></c></row>' +
      '<row r="2" spans="1:5"><c r="A2" t="s"><v>2</v></c><c r="B2" s="4"><v>1234.5</v></c><c r="C2" s="2"><v>45306</v></c><c r="D2" s="3"><v>0.1234</v></c>' +
      '<c r="E2" t="inlineStr"><is><r><t xml:space="preserve">inline </t></r><r><rPr><b/></rPr><t>&lt;b&gt;</t></r></is></c></row>' +
      '<row spans="1:5"><c t="str"><f>A2&amp;"!"</f><v>Rich text!</v></c><c s="5"><f>B2*2</f><v>2469</v></c><c t="b"><v>1</v></c><c t="e"><f>1/0</f><v>#DIV/0!</v></c></row>' +
      '<row r="5" ht="30" customHeight="1"><c r="A5"><f t="shared" ref="A5:A7" si="0">B2+$B$2+C$2</f><v>47775</v></c></row>' +
      '<row r="6" hidden="1"><c r="A6"><f t="shared" si="0"/><v>1</v></c></row>' +
      '<row r="7"><c r="A7"><f t="shared" si="0"/><v>2</v></c></row>' +
      '<row r="8"><c r="B8" s="7"><v>-3.5</v></c><c r="C8" s="7"><v>2</v></c><c r="D8" s="6" t="d"><v>2024-01-15T12:00:00</v></c><c r="E8" s="11"><v>0.75</v></c></row>' +
      '<row r="9"><c r="A9" s="8" t="s"><v>4</v></c><c r="B9" s="9"><v>42</v></c><c r="C9" t="s"><v>5</v></c></row>' +
      '<row r="10"><c r="F10" s="10"/></row>' +
      '<row r="12"><c r="A12"><f>SUM(B2:B3)</f></c></row>' +
      '</sheetData><mergeCells count="1"><mergeCell ref="A10:C11"/></mergeCells>' +
      '<hyperlinks><hyperlink ref="A2" r:id="rId1"/><hyperlink ref="B2" location="Hidden!A1" display="Go"/></hyperlinks>' +
      '<printOptions horizontalCentered="1" gridLines="1"/><pageMargins left="0.5" right="0.5" top="1" bottom="1" header="0.3" footer="0.3"/>' +
      '<pageSetup paperSize="9" scale="85" fitToHeight="0" orientation="landscape" r:id="rId2"/><drawing r:id="rId3"/></worksheet>',
    'xl/worksheets/_rels/sheet1.xml.rels': HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' + REL + 'hyperlink" Target="https://example.com/a?b=1" TargetMode="External"/></Relationships>',
    'xl/worksheets/sheet2.xml': HEAD + '<worksheet ' + NS + '><sheetData><row r="1"><c r="A1"><v>42</v></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet3.xml': HEAD + '<worksheet ' + NS + '><sheetData/></worksheet>',
    'xl/chartsheets/sheet1.xml': HEAD + '<chartsheet ' + NS + '><sheetPr/><sheetViews><sheetView workbookViewId="0"/></sheetViews><drawing r:id="rId1"/></chartsheet>',
  });
}

test('reads an Excel-shaped workbook: sheets, visibility, print settings, widths and heights', async () => {
  const wb = await X.read(await excelLikeWorkbook());
  assert.strictEqual(wb.format, 'xlsx');
  assert.strictEqual(wb.date1904, false);
  assert.strictEqual(wb.activeSheet, 1);
  assert.deepStrictEqual(wb.sheets.map((s) => [s.name, s.hidden, s.state, s.kind]), [
    ['Data', false, 'visible', 'worksheet'], ['Hidden', true, 'hidden', 'worksheet'], ['Secret', true, 'veryHidden', 'worksheet'],
    ['Chart1', false, 'visible', 'chartsheet'], ['Missing', false, 'visible', 'worksheet']]);
  assert.ok(wb.warnings.some((w) => /Missing/.test(w)), 'missing part warned');
  assert.ok(wb.warnings.some((w) => /chart sheet/.test(w)), 'chart sheet warned');
  assert.ok(wb.warnings.some((w) => /without a saved result/.test(w)), 'uncached formula warned');
  const s = wb.sheets[0];
  assert.strictEqual(s.rows.length, 12);
  assert.ok(s.rows.every((r) => r.length === 6), 'rectangular rows');
  assert.deepStrictEqual(s.merges, [{ r0: 9, c0: 0, r1: 10, c1: 2 }]);
  assert.deepStrictEqual(s.colWidths, [20.7109375, 12, 0, 9.140625, 15.5, 15.5]);
  assert.strictEqual(s.colWidthsPt[3], 48); // default column = 64 px
  assert.strictEqual(s.rowHeights[4], 30);
  assert.strictEqual(s.rowHeights[5], 0);
  assert.strictEqual(s.rowHeights[0], null);
  assert.strictEqual(s.showGridLines, false);
  assert.strictEqual(s.printGridLines, true);
  assert.strictEqual(s.centerHorizontally, true);
  assert.strictEqual(s.orientation, 'landscape');
  assert.strictEqual(s.fitToPage, true);
  assert.strictEqual(s.fitToWidth, 1);
  assert.strictEqual(s.fitToHeight, 0);
  assert.strictEqual(s.scale, 85);
  assert.strictEqual(s.paperSize, 9);
  assert.deepStrictEqual(s.paper, { width: 595.28, height: 841.89 });
  assert.deepStrictEqual(s.margins, { left: 36, right: 36, top: 72, bottom: 72, header: 21.6, footer: 21.6 });
  assert.deepStrictEqual(s.printArea, { r0: 0, c0: 0, r1: 19, c1: 4 });
  assert.deepStrictEqual(s.printTitles, { rows: [0, 0], cols: null });
  assert.deepStrictEqual(s.frozen, { rows: 1, cols: 0 });
  assert.strictEqual(s.hasDrawings, true);
  assert.deepStrictEqual(s.dimension, { r0: 0, c0: 0, r1: 11, c1: 5 });
  assert.strictEqual(wb.sheets[1].rows[0][0].v, 42);
  assert.deepStrictEqual(wb.sheets[2].rows, []);
});

test('reads cell values, types, formulas, shared strings and formatted text', async () => {
  const wb = await X.read(await excelLikeWorkbook());
  const R = wb.sheets[0].rows;
  const at = (ref) => { const p = X.parseRef(ref); return R[p.r][p.c]; };
  assert.deepStrictEqual(R[0].map((c) => c && c.text), ['Name', 'Amount', 'Date', 'Pct', '東京', null]);
  assert.strictEqual(at('A2').text, 'Rich text');
  assert.strictEqual(at('A2').link, 'https://example.com/a?b=1');
  assert.strictEqual(at('B2').link, '#Hidden!A1');
  assert.strictEqual(at('B2').text, '1,234.50');
  assert.strictEqual(at('B2').t, 'n');
  assert.strictEqual(at('C2').t, 'd');
  assert.strictEqual(at('C2').v, 45306);
  assert.strictEqual(at('C2').text, '1/15/2024');
  assert.strictEqual(at('D2').text, '12.34%');
  assert.strictEqual(at('E2').text, 'inline <b>');
  assert.deepStrictEqual([at('A3').v, at('A3').t, at('A3').f], ['Rich text!', 's', 'A2&"!"']);
  assert.deepStrictEqual([at('B3').v, at('B3').text, at('B3').f], [2469, '2469.000', 'B2*2']);
  assert.deepStrictEqual([at('C3').v, at('C3').t, at('C3').text], [true, 'b', 'TRUE']);
  assert.deepStrictEqual([at('D3').v, at('D3').t, at('D3').text, at('D3').f], ['#DIV/0!', 'e', '#DIV/0!', '1/0']);
  assert.deepStrictEqual([at('A5').f, at('A6').f, at('A7').f], ['B2+$B$2+C$2', 'B3+$B$2+C$2', 'B4+$B$2+C$2']);
  assert.deepStrictEqual([at('B8').text, at('B8').color], ['-3.50', [0, 0, 1]]);
  assert.deepStrictEqual([at('C8').text, at('C8').color], ['2.00', [1, 0, 0]]);
  assert.deepStrictEqual([at('D8').t, at('D8').v, at('D8').text], ['d', 45306.5, '2024-01-15']);
  assert.strictEqual(at('E8').text, '18:00');
  assert.strictEqual(at('A9').text, '  padded  ');
  assert.strictEqual(at('B9').text, '42');
  assert.strictEqual(at('C9').text, 'Line1\r\nLine2');
  assert.deepStrictEqual([at('F10').v, at('F10').text], [null, '']);
  assert.deepStrictEqual([at('A12').v, at('A12').f, at('A12').text], [null, 'SUM(B2:B3)', '']);
  assert.strictEqual(at('A4'), null);
});

test('resolves styles: fonts, theme/indexed colours with tint, fills, borders and alignment', async () => {
  const wb = await X.read(await excelLikeWorkbook());
  const R = wb.sheets[0].rows;
  const st = (ref) => { const p = X.parseRef(ref); return R[p.r][p.c].style; };
  const h = st('A1');
  assert.strictEqual(h.bold, true);
  assert.ok(near(h.fill, [0.85, 0.85, 0.85]), 'white with -15% tint');
  assert.strictEqual(h.align, 'center');
  assert.strictEqual(h.vAlign, 'middle');
  assert.deepStrictEqual(h.border.top, { style: 'thin', color: [0, 0, 0], width: 0.5 });
  assert.strictEqual(h.color && h.color.join(), '0,0,0');
  const b2 = st('B2');
  assert.deepStrictEqual([b2.italic, b2.underline, b2.size, b2.font, b2.align, b2.numFmt], [true, true, 14, 'Arial', 'right', '#,##0.00']);
  assert.deepStrictEqual(b2.color, [1, 0, 0]);
  assert.deepStrictEqual(b2.fill, [1, 1, 0]);
  const b3 = st('B3');
  assert.ok(near(b3.color, [0.1843, 0.3294, 0.5882], 0.01), 'accent1 darker 25%: ' + b3.color);
  assert.deepStrictEqual(b3.border.top, { style: 'double', color: [0, 0, 0], width: 1.5 });
  assert.deepStrictEqual(b3.border.bottom, { style: 'medium', color: [1, 0, 0], width: 1 });
  assert.strictEqual(b3.border.left, null);
  const b8 = st('B8');
  assert.deepStrictEqual([b8.strike, b8.size, b8.font], [true, 9, 'Times New Roman']);
  assert.deepStrictEqual(b8.color, [1, 0, 0]);
  assert.deepStrictEqual(b8.fill, [1, 1, 0]);
  const a9 = st('A9');
  assert.deepStrictEqual([a9.wrap, a9.vAlign, a9.indent, a9.align], [true, 'top', 2, 'left']);
  const b9 = st('B9');
  assert.deepStrictEqual([b9.bold, b9.underline, b9.color, b9.numFmt], [false, false, null, '@']);
  assert.strictEqual(st('A3').align, 'left');
  assert.strictEqual(st('C3').align, 'center');
  assert.strictEqual(st('D3').align, 'center');
  assert.strictEqual(st('E8').align, 'right');
  assert.strictEqual(st('B2').vAlign, 'bottom');
  assert.strictEqual(st('A2'), st('A3'), 'styles are shared objects');
});

test('formatValue: Excel number format table', () => {
  const rows = [
    [1234.567, 'General', '1234.567'], [123456789012, 'General', '1.23457E+11'], [0.1 + 0.2, 'General', '0.3'], [1 / 3, 'General', '0.333333333'],
    [1e-10, 'General', '1E-10'], [-1234.5678901234, 'General', '-1234.56789'], [12345678901, 'General', '12345678901'],
    [1234.567, '0', '1235'], [1234.567, '0.00', '1234.57'], [1234567.891, '#,##0', '1,234,568'], [1234567.891, '#,##0.00', '1,234,567.89'],
    [0, '#,##0', '0'], [1.005, '0.00', '1.01'], [9.995, '0.00', '10.00'], [12, '00000', '00012'], [5, '#.##', '5.'], [0.5, '.00', '.50'],
    [0.256, '0%', '26%'], [0.12345, '0.00%', '12.35%'], [12345.678, '0.00E+00', '1.23E+04'], [0.00012, '0.00E+00', '1.20E-04'], [12345, '##0.0E+0', '12.3E+3'],
    [1.25, '# ?/?', '1 1/4'], [3.14159, '# ??/??', '3 14/99'], [0.5, '?/?', '1/2'], [2.3, '# ?/8', '2 2/8'], [0.75, '# ?/4', ' 3/4'],
    [1234.5, '"$"#,##0.00_);\\("$"#,##0.00\\)', '$1,234.50 '], [-1234.5, '"$"#,##0.00_);\\("$"#,##0.00\\)', '($1,234.50)'],
    [-1234.5, '#,##0.00;(#,##0.00)', '(1,234.50)'], [-5, '0', '-5'], [-5, '"$"#,##0', '-$5'],
    [1234.56, '#,##0.00 [$€-407]', '1,234.56 €'], [1234.56, '[$€-407] #,##0.00', '€ 1,234.56'], [1234.56, '[$-409]#,##0.00', '1,234.56'],
    [1234.5, '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)', ' $ 1,234.50 '],
    [0, '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)', ' $ -   '],
    [123456789, '000-00-0000', '123-45-6789'], [5551234567, '(###) ###-####', '(555) 123-4567'],
    [1234567, '#,##0,"K"', '1,235K'], [1234567, '0.0,,"M"', '1.2M'], [42, '0 "units"', '42 units'], [42, '\\#0', '#42'],
    [0, '0;-0;"zero"', 'zero'], [-7, '0;-0;"zero"', '-7'], [7, '0;;', '7'], [-7, '0;;', ''],
    [150, '[>100]"big";[<0]"neg";"small"', 'big'], [-3, '[>100]"big";[<0]"neg";"small"', 'neg'], [50, '[>100]"big";[<0]"neg";"small"', 'small'],
    [1500, '[>=1000]#,##0,"K";0', '2K'], [999, '[>=1000]#,##0,"K";0', '999'],
    // dates incl. the 1900 leap-year bug
    [1, 'yyyy-mm-dd', '1900-01-01'], [59, 'yyyy-mm-dd', '1900-02-28'], [60, 'yyyy-mm-dd', '1900-02-29'], [61, 'yyyy-mm-dd', '1900-03-01'],
    [0, 'm/d/yyyy', '1/0/1900'], [1, 'dddd', 'Sunday'], [61, 'ddd', 'Thu'], [45306, 'm/d/yyyy', '1/15/2024'], [45306, 'd-mmm-yy', '15-Jan-24'],
    [45306, 'dddd, mmmm d, yyyy', 'Monday, January 15, 2024'], [45306, 'mmmmm', 'J'], [45306, 'yy', '24'], [45306, '[$-F800]dddd, mmmm dd, yyyy', 'Monday, January 15, 2024'],
    [2958465, 'yyyy-mm-dd', '9999-12-31'], [-1, 'yyyy-mm-dd', '########'],
    // times
    [0.5, 'h:mm AM/PM', '12:00 PM'], [0.25, 'h:mm am/pm', '6:00 am'], [0.75, 'h:mm:ss', '18:00:00'], [0.75, 'hh:mm A/P', '06:00 P'],
    [45306.6, 'yyyy-mm-dd hh:mm', '2024-01-15 14:24'], [45306.6, 'm/d/yyyy h:mm', '1/15/2024 14:24'], [1.5, '[h]:mm', '36:00'], [1.5, '[h]:mm:ss', '36:00:00'],
    [0.0006944444, '[mm]:ss', '01:00'], [0.5123456, 'hh:mm:ss.00', '12:17:46.66'], [0.604166666666667, 'h:mm', '14:30'], [0.99999999, 'h:mm:ss', '0:00:00'],
    [45306.99999999, 'yyyy-mm-dd', '2024-01-15'], [0.000694444, 'mm:ss', '01:00'], [0.5, 'mmss.0', '0000.0'],
    // text sections and strings
    ['abc', '0.00;-0.00;0;"Text: "@', 'Text: abc'], ['abc', '@', 'abc'], ['abc', '0.00', 'abc'], [1234, '@', '1234'], ['x', '_(@_)', ' x '],
    [true, 'General', 'TRUE'], [false, '0.00', 'FALSE'], [null, '0.00', ''],
  ];
  for (const [v, f, want] of rows) assert.strictEqual(X.formatValue(v, f), want, JSON.stringify([v, f]));
  assert.strictEqual(X.formatValue(0, 'yyyy-mm-dd', true), '1904-01-01');
  assert.strictEqual(X.formatValue(0, 'dddd', true), 'Friday');
  assert.strictEqual(X.formatValue(1462, 'yyyy-mm-dd', true), '1908-01-02');
  assert.deepStrictEqual(X.formatValueEx(-2, '0;[Red]-0').color, [1, 0, 0]);
  assert.deepStrictEqual(X.formatValueEx(2, '[Color10]0').color, [0, 0.502, 0]);
  assert.strictEqual(X.formatValue(new Date(2024, 0, 15, 6, 30), 'yyyy-mm-dd hh:mm'), '2024-01-15 06:30');
  assert.strictEqual(X.isDateFormat('yyyy\\-mm\\-dd'), true);
  assert.strictEqual(X.isDateFormat('[Red]0.00'), false);
  assert.strictEqual(X.isDateFormat('[h]:mm'), true);
  assert.strictEqual(X.isDateFormat('0.00"m"'), false);
});

test('serial number helpers keep the 1900 leap-year bug and date1904', () => {
  assert.strictEqual(X.dateToSerial(new Date(1900, 0, 1)), 1);
  assert.strictEqual(X.dateToSerial(new Date(1900, 1, 28)), 59);
  assert.strictEqual(X.dateToSerial(new Date(1900, 2, 1)), 61);
  assert.strictEqual(X.dateToSerial(new Date(2024, 0, 15, 12)), 45306.5);
  assert.strictEqual(X.dateToSerial(new Date(1904, 0, 1), true), 0);
  const d = X.serialToDate(45306.75);
  assert.deepStrictEqual([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()], [2024, 0, 15, 18]);
  assert.strictEqual(X.serialToDate(0, true).getFullYear(), 1904);
  assert.deepStrictEqual(X.parseRef('$AB$12'), { r: 11, c: 27 });
  assert.deepStrictEqual(X.parseRange("'My Sheet'!B2:A1"), { r0: 0, c0: 0, r1: 1, c1: 1 });
  assert.strictEqual(X.colName(16383), 'XFD');
  assert.strictEqual(X.colIndex('XFD'), 16383);
  assert.strictEqual(X.parseRef('A0'), null);
});

test('parseCsv: delimiters, quotes, embedded newlines, CRLF and BOM', () => {
  assert.deepStrictEqual(X.parseCsv('a,b,c\r\n1,2,3\r\n'), [['a', 'b', 'c'], ['1', '2', '3']]);
  assert.deepStrictEqual(X.parseCsv('\uFEFFname;city\nAnn;"Paris; FR"\n'), [['name', 'city'], ['Ann', 'Paris; FR']]);
  assert.deepStrictEqual(X.parseCsv('a\tb\n"x\ty"\t"multi\nline"'), [['a', 'b'], ['x\ty', 'multi\nline']]);
  assert.deepStrictEqual(X.parseCsv('"say ""hi"""|2\n3|4'), [['say "hi"', '2'], ['3', '4']]);
  assert.deepStrictEqual(X.parseCsv('a,b,\n,,'), [['a', 'b', ''], ['', '', '']]);
  assert.deepStrictEqual(X.parseCsv('a,b\r\rc,d'), [['a', 'b'], [''], ['c', 'd']]);
  assert.deepStrictEqual(X.parseCsv('x,"unterminated\nquote'), [['x', 'unterminated\nquote']]);
  assert.deepStrictEqual(X.parseCsv('1,5;2,5\n3,1;4,2'), [['1,5', '2,5'], ['3,1', '4,2']], 'decimal commas with ; delimiter');
  assert.deepStrictEqual(X.parseCsv('a;b', { delimiter: ',' }), [['a;b']]);
  assert.deepStrictEqual(X.parseCsv(''), []);
  assert.deepStrictEqual(X.parseCsv('"a"x,b'), [['ax', 'b']]);
  assert.deepStrictEqual(X.parseCsv(new Uint8Array([0xEF, 0xBB, 0xBF, 0x61, 0x2C, 0xC3, 0xA9])), [['a', 'é']]);
  assert.strictEqual(X.detectDelimiter('a|b|c\n1|2|3'), '|');
  assert.strictEqual(X.detectDelimiter('name,desc\nfoo,"bar; baz"\nqux,quux'), ',');
  assert.strictEqual(X.toCsv([['a', 'b,c'], [1, 'say "x"'], [null, ' pad']]), 'a,"b,c"\r\n1,"say ""x"""\r\n," pad"');
  const big = 'h1,h2\n' + Array.from({ length: 20000 }, (_, i) => i + ',"v' + i + '"').join('\n');
  const t0 = Date.now(); const rows = X.parseCsv(big);
  assert.strictEqual(rows.length, 20001); assert.strictEqual(rows[20000][1], 'v19999');
  assert.ok(Date.now() - t0 < 2000, 'fast');
});

test('read() accepts CSV bytes and rejects binary .xls', async () => {
  const wb = await X.read(new TextEncoder().encode('Item,Qty,Code\nApple,3,007\nPear,10.5,x\n'));
  assert.strictEqual(wb.format, 'csv');
  const r = wb.sheets[0].rows;
  assert.deepStrictEqual(r.map((x) => x.map((c) => c && c.text)), [['Item', 'Qty', 'Code'], ['Apple', '3', '007'], ['Pear', '10.5', 'x']]);
  assert.deepStrictEqual([r[1][1].v, r[1][1].t, r[1][1].style.align, r[1][2].t], [3, 'n', 'right', 's']);
  const ole = new Uint8Array(512); ole.set([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]);
  await assert.rejects(X.read(ole), (e) => e.code === 'XLS_BINARY');
  await assert.rejects(X.read(new Uint8Array([0, 1, 2, 3, 0, 0])), (e) => e.code === 'NOT_XLSX');
});

test('date1904 workbooks, broken parts and garbage XML do not crash the reader', async () => {
  const bytes = await pkg({
    'xl/workbook.xml': '<workbook ' + NS + '><workbookPr date1904="1"/><sheets><sheet name="S" sheetId="1" r:id="rId1"/><sheet name="Broken" sheetId="2" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' + REL + 'worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="' + REL + 'worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/styles.xml': '<styleSheet ' + NS + '><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="15"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': '<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheetData><x:row><x:c s="1"><x:v>0</x:v></x:c><x:c t="s"><x:v>99</x:v></x:c><x:c s="77"><x:v>abc</x:v></x:c></x:row>' +
      '<x:row r="3"><x:c r="ZZZZ3"><x:v>1</x:v></x:c></x:row></x:sheetData></x:worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><row',
  });
  // the same package with a UTF-16LE encoded worksheet (byte order mark + UTF-16 text)
  const utf16 = (s) => { const u = new Uint8Array(2 + s.length * 2); u[0] = 0xFF; u[1] = 0xFE; for (let i = 0; i < s.length; i++) { u[2 + 2 * i] = s.charCodeAt(i) & 255; u[3 + 2 * i] = s.charCodeAt(i) >> 8; } return u; };
  const files16 = await O.unzip(bytes);
  files16.set('xl/worksheets/sheet2.xml', utf16('<?xml version="1.0" encoding="UTF-16"?><worksheet ' + NS + '><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Grüße</t></is></c></row></sheetData></worksheet>'));
  const wb16 = await X.read(await O.zip([...files16].map(([name, data]) => ({ name, data }))));
  assert.strictEqual(wb16.sheets[1].rows[0][0].text, 'Grüße');
  const wb = await X.read(bytes);
  assert.strictEqual(wb.date1904, true);
  assert.strictEqual(wb.sheets[0].rows[0][0].text, '1-Jan-04');
  assert.strictEqual(wb.sheets[0].rows[0][0].t, 'd');
  assert.strictEqual(wb.sheets[0].rows.length, 3);
  assert.strictEqual(wb.sheets[0].rows[0].length, 1, 'missing shared string and bad number are empty');
  assert.strictEqual(wb.sheets[0].rows[2][0].v, 1, 'bad cell reference falls back to the next column');
  assert.ok(wb.warnings.some((w) => /shared strings/.test(w)));
  assert.strictEqual(wb.sheets[1].name, 'Broken');
  await assert.rejects(X.read(await pkg({ 'word/document.xml': '<w:document/>' })), (e) => e.code === 'NOT_XLSX');
});

test('write -> read round trip: values, dates, styles, merges, widths, freeze, names', async () => {
  const when = new Date(2024, 0, 15), stamp = new Date(2024, 0, 15, 14, 30);
  const bytes = await X.write({
    sheets: [
      { name: 'Sales/Q1: [draft]*?', freezeHeader: true, colWidths: [18, null, 12.5], rowHeights: [24],
        merges: [{ r0: 5, c0: 0, r1: 5, c1: 2 }, 'D6:E7'],
        rows: [
          [{ v: 'Item', bold: true, fill: [0.9, 0.9, 0.9], align: 'center', border: true }, { v: 'Qty', bold: true }, { v: 'When', bold: true }, { v: 'Share', bold: true }],
          ['Apple', 3, when, { v: 0.25, numFmt: '0%' }],
          ['Pear', 10.5, stamp, { v: 0.125, numFmt: '0.00%', color: '#FF0000', italic: true }],
          ['  spaced  ', true, null, { v: 1234.5, numFmt: '#,##0.00 [$€-407]' }],
          ['tab\there\nline2 _x0041_ \u0001ctl', false, '', { f: 'SUM(B2:B3)', v: 13.5 }],
          [{ v: 'Merged title', wrap: true, vAlign: 'middle' }],
        ] },
      { name: 'Sales/Q1: [draft]*?', rows: [['dup name']] },
      { name: 'x'.repeat(40), hidden: true, rows: [[NaN, Infinity, -0.5]] },
      { name: '', rows: [] },
    ],
  });
  const files = await O.unzip(bytes);
  for (const p of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/sharedStrings.xml', 'docProps/core.xml', 'docProps/app.xml', 'xl/worksheets/sheet4.xml']) {
    assert.ok(files.has(p), p);
  }
  const wbXml = O.utf8(files.get('xl/workbook.xml'));
  assert.match(wbXml, /fullCalcOnLoad="1"/);
  const wb = await X.read(bytes);
  assert.deepStrictEqual(wb.sheets.map((s) => s.name), ['Sales_Q1_ _draft___', 'Sales_Q1_ _draft___ (2)', 'x'.repeat(31), 'Sheet4']);
  assert.deepStrictEqual(wb.sheets.map((s) => s.hidden), [false, false, true, false]);
  const s = wb.sheets[0], R = s.rows;
  assert.deepStrictEqual(R[0].map((c) => c && c.text), ['Item', 'Qty', 'When', 'Share', null], 'merge D6:E7 widens the used range');
  assert.deepStrictEqual([R[0][0].style.bold, R[0][0].style.align, R[0][0].style.border.top.style], [true, 'center', 'thin']);
  assert.ok(near(R[0][0].style.fill, [0.9, 0.9, 0.9], 0.003));
  assert.deepStrictEqual([R[1][2].t, R[1][2].v, R[1][2].text], ['d', 45306, '1/15/2024']);
  assert.deepStrictEqual([R[2][2].t, R[2][2].text], ['d', '1/15/2024 14:30']);
  assert.strictEqual(R[1][3].text, '25%');
  assert.strictEqual(R[2][3].text, '12.50%');
  assert.deepStrictEqual([R[2][3].style.color, R[2][3].style.italic], [[1, 0, 0], true]);
  assert.strictEqual(R[3][0].text, '  spaced  ');
  assert.deepStrictEqual([R[3][1].v, R[4][1].v], [true, false]);
  assert.strictEqual(R[3][3].text, '1,234.50 €');
  assert.strictEqual(R[4][0].text, 'tab\there\nline2 _x0041_ \u0001ctl');
  assert.deepStrictEqual([R[4][3].f, R[4][3].v], ['SUM(B2:B3)', 13.5]);
  assert.deepStrictEqual([R[5][0].style.wrap, R[5][0].style.vAlign], [true, 'middle']);
  assert.deepStrictEqual(s.merges, [{ r0: 5, c0: 0, r1: 5, c1: 2 }, { r0: 5, c0: 3, r1: 6, c1: 4 }]);
  assert.deepStrictEqual(s.colWidths.slice(0, 3), [18, 9.140625, 12.5]);
  assert.strictEqual(s.rowHeights[0], 24);
  assert.deepStrictEqual(s.frozen, { rows: 1, cols: 0 });
  assert.deepStrictEqual(wb.sheets[2].rows[0].map((c) => c.text), ['#NUM!', '#NUM!', '-0.5']);
  assert.deepStrictEqual(wb.sheets[3].rows, []);
  // every part is well-formed enough for the strict-ish parser and declares its namespace
  for (const [name, data] of files) if (/\.(xml|rels)$/.test(name)) assert.ok(/^<\?xml[^>]*\?>\s*<[A-Za-z]/.test(O.utf8(data)), name);
});

test('large sheets stay fast (50k cells write + read)', async () => {
  const rows = [];
  for (let r = 0; r < 5000; r++) rows.push([r, 'row ' + r, r * 1.5, new Date(2024, 0, 1 + (r % 365)), r % 2 === 0, { v: r / 7, numFmt: '0.000' }, 'x', 'y', 'z', r]);
  const t0 = Date.now();
  const bytes = await X.write({ sheets: [{ name: 'Big', rows }] });
  const wb = await X.read(bytes);
  assert.strictEqual(wb.sheets[0].rows.length, 5000);
  assert.strictEqual(wb.sheets[0].rows[4999][1].text, 'row 4999');
  assert.strictEqual(wb.sheets[0].rows[7][5].text, '1.000');
  assert.ok(Date.now() - t0 < 8000, 'took ' + (Date.now() - t0) + 'ms');
});

// Real Excel output shipped with apps on this Mac (read-only; skipped when absent)
const REAL = [
  '/Applications/Microsoft Excel.app/Contents/Resources/nl.lproj/Add-Ins/Solver.xlam',
  '/Applications/Keynote Creator Studio.app/Contents/Resources/FontTemplate.xlsx',
  '/Applications/Numbers Creator Studio.app/Contents/Resources/FontTemplate.xlsx',
];
for (const file of REAL) {
  test('reads real file ' + file.split('/').slice(-1)[0], { skip: !fs.existsSync(file) && 'not installed' }, async () => {
    const wb = await X.read(new Uint8Array(fs.readFileSync(file)));
    assert.ok(wb.sheets.length >= 1);
    for (const s of wb.sheets) {
      assert.ok(Array.isArray(s.rows));
      for (const row of s.rows) for (const c of row) if (c) assert.strictEqual(typeof c.text, 'string');
    }
    if (/Solver/.test(file)) {
      assert.deepStrictEqual(wb.sheets.map((s) => s.name), ['Report', 'Language']);
      const lang = wb.sheets[1];
      const texts = lang.rows.flat().filter((c) => c && c.t === 's').map((c) => c.text);
      assert.ok(texts.length > 100, 'many strings');
      assert.ok(wb.sheets[0].rows.length >= 200);
    }
  });
}
