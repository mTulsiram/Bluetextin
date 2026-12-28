// Tests for assets/js/office-engine.js (OfficeEngine): CSV parsing and CSV to XML, invoice maths (GST/VAT, discounts,
// rounding), amounts in words, text wrapping, colours, ZIP writing and diagram geometry/layout/SVG export.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const os = require('os');

const win = {};
new Function('window', fs.readFileSync(path.join(__dirname, '../assets/js/office-engine.js'), 'utf8'))(win);
const OE = win.OfficeEngine;

// ---------- CSV ----------
test('parseCSV: quoted commas, doubled quotes, line breaks inside quotes, CRLF and BOM', () => {
  const r = OE.parseCSV('\uFEFFname,note\r\n"Smith, John","He said ""hi"""\r\n"multi\nline",x\r\n');
  assert.equal(r.delimiter, ',');
  assert.deepEqual(r.rows, [['name', 'note'], ['Smith, John', 'He said "hi"'], ['multi\nline', 'x']]);
  assert.deepEqual(r.errors, []);
});

test('parseCSV: empty fields, blank lines, trailing delimiter, lone CR, spaces around quotes', () => {
  assert.deepEqual(OE.parseCSV('a,,c\n\n1,2,\r3,"",5').rows, [['a', '', 'c'], ['1', '2', ''], ['3', '', '5']]);
  assert.deepEqual(OE.parseCSV('a, "b, c" ,d').rows, [['a', 'b, c', 'd']]);
  assert.deepEqual(OE.parseCSV('5\'10",tall').rows, [['5\'10"', 'tall']]); // quote inside an unquoted value is literal
  assert.deepEqual(OE.parseCSV('a\n\nb', { skipEmpty: false }).rows, [['a'], [''], ['b']]);
  assert.deepEqual(OE.parseCSV('').rows, []);
});

test('parseCSV: reports an unclosed quote', () => {
  const r = OE.parseCSV('a,b\n"oops,1\n2,3');
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /^Line 2:/);
  assert.deepEqual(r.rows, [['a', 'b'], ['oops,1\n2,3']]);
});

test('detectDelimiter: comma, semicolon with decimal commas, tab (Excel paste), pipe, quoted delimiters ignored', () => {
  assert.equal(OE.detectDelimiter('name,salary\nJohn,5000'), ',');
  assert.equal(OE.detectDelimiter('name;price\nApple;1,50\nPear;2,10'), ';');
  assert.equal(OE.detectDelimiter('Name\tNote\nJohn\tHello, world\nAnn\tHi'), '\t');
  assert.equal(OE.detectDelimiter('a|b|c\n1|2|3'), '|');
  assert.equal(OE.detectDelimiter('"x;y;z",b\n"1;2;3",c'), ',');
  assert.equal(OE.detectDelimiter('single column\nvalue'), ',');
  assert.deepEqual(OE.parseCSV('name;price\nApple;1,50').rows, [['name', 'price'], ['Apple', '1,50']]);
});

test('xmlName and xmlEscape', () => {
  assert.equal(OE.xmlName('first name'), 'first_name');
  assert.equal(OE.xmlName('Unit Price ($)'), 'Unit_Price');
  assert.equal(OE.xmlName('2024 sales'), '_2024_sales');
  assert.equal(OE.xmlName('xmlData'), '_xmlData');
  assert.equal(OE.xmlName('Prénom'), 'Prénom');
  assert.equal(OE.xmlName('नाम'), 'नाम'); // combining vowel signs are kept
  assert.equal(OE.xmlName('  ', 'column3'), 'column3');
  assert.equal(OE.xmlName('###', 'c'), 'c');
  assert.equal(OE.xmlEscape('a < b & c > "d"'), 'a &lt; b &amp; c &gt; "d"');
  assert.equal(OE.xmlEscape('x"\ny', true), 'x&quot;&#10;y');
  assert.equal(OE.xmlEscape('bell\u0007'), 'bell');
});

test('csvToXml: elements, duplicate/blank headers, ragged rows, attributes, no header', () => {
  const r = OE.csvToXml('name,name,,age\n"Smith, John",J,x,40\nAnn');
  assert.deepEqual(r.names, ['name', 'name_2', 'column3', 'age']);
  assert.equal(r.rows, 2);
  assert.equal(r.xml, [
    '<?xml version="1.0" encoding="UTF-8"?>', '<root>',
    '  <row>', '    <name>Smith, John</name>', '    <name_2>J</name_2>', '    <column3>x</column3>', '    <age>40</age>', '  </row>',
    '  <row>', '    <name>Ann</name>', '    <name_2></name_2>', '    <column3></column3>', '    <age></age>', '  </row>', '</root>'].join('\n'));
  const a = OE.csvToXml('id,label\n1,"a ""b"" <c>"', { mode: 'attributes', root: 'items', row: 'item', declaration: false });
  assert.equal(a.xml, '<items>\n  <item id="1" label="a &quot;b&quot; &lt;c&gt;"/>\n</items>');
  const n = OE.csvToXml('1;2\n3;4', { header: false, indent: '' , declaration: false });
  assert.equal(n.delimiter, ';');
  assert.equal(n.xml, '<root><row><column1>1</column1><column2>2</column2></row><row><column1>3</column1><column2>4</column2></row></root>');
  assert.equal(OE.csvToXml('only,header').xml, '<?xml version="1.0" encoding="UTF-8"?>\n<root></root>');
  assert.equal(OE.csvToXml(' a , b \n 1 , 2 ', { trim: false, declaration: false }).xml.includes('<a> 1 </a>'), true);
});

// ---------- money ----------
test('roundHalf / toMinor are decimal-safe and round half away from zero', () => {
  assert.equal(OE.toMinor(1.005, 2), 101);
  assert.equal(OE.toMinor(1.5 * 3.33, 2), 500); // 4.995 -> 5.00
  assert.equal(OE.toMinor(0.1 + 0.2, 2), 30);
  assert.equal(OE.toMinor(-2.345, 2), -235);
  assert.equal(OE.toMinor(1234.5, 0), 1235);
  assert.equal(OE.toMinor('19.99', 2), 1999);
  assert.equal(OE.toMinor('abc', 2), 0);
  assert.equal(OE.roundHalf(20254.5), 20255);
  assert.equal(OE.roundHalf(-0.4), 0);
  assert.equal(OE.currencyDigits('JPY'), 0); assert.equal(OE.currencyDigits('KWD'), 3); assert.equal(OE.currencyDigits('inr'), 2);
  assert.deepEqual(OE.allocate(200, [100000, 100000]), [100, 100]);
  assert.deepEqual(OE.allocate(10, [1, 1, 1]), [4, 3, 3]);
  assert.deepEqual(OE.allocate(0, [5, 5]), [0, 0]);
});

test('invoiceTotals: GST within a state (CGST + SGST) rounds each half separately', () => {
  const t = OE.invoiceTotals({ currency: 'INR', taxMode: 'gst', items: [{ qty: 2, rate: 500, tax: 18 }, { qty: 1, rate: 1250.5, tax: 18 }] });
  assert.equal(t.subtotal, 225050);
  assert.deepEqual(t.taxes, [{ label: 'CGST', rate: 9, base: 225050, amount: 20255 }, { label: 'SGST', rate: 9, base: 225050, amount: 20255 }]);
  assert.equal(t.taxTotal, 40510);
  assert.equal(t.total, 265560); // ₹2,655.60
  assert.equal(OE.invoiceTotals({ currency: 'INR', taxMode: 'gst', roundTotal: true, paid: 1000, items: [{ qty: 2, rate: 500, tax: 18 }, { qty: 1, rate: 1250.5, tax: 18 }] }).roundOff, 40);
  const r = OE.invoiceTotals({ currency: 'INR', taxMode: 'gst', roundTotal: true, paid: 1000, items: [{ qty: 2, rate: 500, tax: 18 }, { qty: 1, rate: 1250.5, tax: 18 }] });
  assert.equal(r.total, 265600); assert.equal(r.paid, 100000); assert.equal(r.balance, 165600);
});

test('invoiceTotals: IGST, mixed rates with a percentage discount spread before tax', () => {
  const ig = OE.invoiceTotals({ currency: 'INR', taxMode: 'igst', items: [{ qty: 2, rate: 500, tax: 18 }, { qty: 1, rate: 1250.5, tax: 18 }] });
  assert.deepEqual(ig.taxes, [{ label: 'IGST', rate: 18, base: 225050, amount: 40509 }]);
  assert.equal(ig.total, 265559);
  const m = OE.invoiceTotals({ currency: 'INR', taxMode: 'gst', discount: { type: 'percent', value: 10 }, items: [{ qty: 1, rate: 1000, tax: 5 }, { qty: 1, rate: 1000, tax: 12 }] });
  assert.equal(m.discount, 20000);
  assert.equal(m.taxable, 180000);
  assert.deepEqual(m.taxes.map((x) => [x.label, x.rate, x.base, x.amount]), [['CGST', 2.5, 90000, 2250], ['SGST', 2.5, 90000, 2250], ['CGST', 6, 90000, 5400], ['SGST', 6, 90000, 5400]]);
  assert.equal(m.total, 195300); // 1,800.00 + 153.00
});

test('invoiceTotals: VAT, sales tax, fixed discount, zero-decimal currency, no tax, odd input', () => {
  const v = OE.invoiceTotals({ currency: 'GBP', taxMode: 'vat', items: [{ qty: 3, rate: 19.99, tax: 20 }] });
  assert.equal(v.subtotal, 5997); assert.equal(v.taxes[0].amount, 1199); assert.equal(v.total, 7196); assert.equal(v.taxes[0].label, 'VAT');
  const s = OE.invoiceTotals({ currency: 'USD', taxMode: 'sales', discount: { type: 'amount', value: 15 }, items: [{ qty: 1, rate: 100, tax: 8.25 }, { qty: 2, rate: 25, tax: 0 }] });
  assert.equal(s.discount, 1500);
  assert.deepEqual(s.items.map((i) => i.taxable), [9000, 4500]);
  assert.deepEqual(s.taxes, [{ label: 'Sales tax', rate: 8.25, base: 9000, amount: 743 }]); // 90 x 8.25% = 7.425 -> 7.43
  assert.equal(s.total, 14243);
  const j = OE.invoiceTotals({ currency: 'JPY', taxMode: 'tax', taxLabel: 'Consumption tax', items: [{ qty: 3, rate: 333, tax: 10 }] });
  assert.equal(j.digits, 0); assert.equal(j.subtotal, 999); assert.deepEqual(j.taxes, [{ label: 'Consumption tax', rate: 10, base: 999, amount: 100 }]); assert.equal(j.total, 1099);
  const none = OE.invoiceTotals({ currency: 'EUR', taxMode: 'none', items: [{ qty: '1.5', rate: '3.33', tax: 20 }, { qty: 'x', rate: 5 }, null] });
  assert.equal(none.subtotal, 500); assert.deepEqual(none.taxes, []); assert.equal(none.total, 500);
  const big = OE.invoiceTotals({ currency: 'USD', discount: { type: 'amount', value: 999 }, items: [{ qty: 1, rate: 10 }] });
  assert.equal(big.discount, 1000); assert.equal(big.total, 0); // a discount never exceeds the subtotal
  assert.equal(OE.invoiceTotals({}).total, 0);
});

test('formatMoney uses Indian grouping for INR and the currency minor unit', () => {
  assert.equal(OE.formatMoney(12345678, 'INR'), '₹1,23,456.78');
  assert.equal(OE.formatMoney(12345678, 'USD'), '$123,456.78');
  assert.equal(OE.formatMoney(1099, 'JPY'), '¥1,099');
  assert.equal(OE.formatMoney(-150, 'EUR'), '-€1.50');
  assert.equal(OE.formatPlain(12345678, 'INR'), '1,23,456.78');
  assert.match(OE.formatMoney(100, 'INR', { display: 'code' }), /^INR\s1\.00$/);
});

test('numberToWords and amountInWords (Indian and international)', () => {
  assert.equal(OE.numberToWords(0), 'Zero');
  assert.equal(OE.numberToWords(15), 'Fifteen');
  assert.equal(OE.numberToWords(105), 'One Hundred Five');
  assert.equal(OE.numberToWords(123456, true), 'One Lakh Twenty Three Thousand Four Hundred Fifty Six');
  assert.equal(OE.numberToWords(10000000, true), 'One Crore');
  assert.equal(OE.numberToWords(1234567890, true), 'One Hundred Twenty Three Crore Forty Five Lakh Sixty Seven Thousand Eight Hundred Ninety');
  assert.equal(OE.numberToWords(1234567), 'One Million Two Hundred Thirty-Four Thousand Five Hundred Sixty-Seven');
  assert.equal(OE.numberToWords(1000000001), 'One Billion One');
  assert.equal(OE.amountInWords(265560, 'INR'), 'Rupees Two Thousand Six Hundred Fifty Five and Sixty Paise Only');
  assert.equal(OE.amountInWords(100000, 'INR'), 'Rupees One Thousand Only');
  assert.equal(OE.amountInWords(7196, 'GBP'), 'Seventy-One Pounds and Ninety-Six Pence Only');
  assert.equal(OE.amountInWords(101, 'USD'), 'One Dollar and One Cent Only');
  assert.equal(OE.amountInWords(1099, 'JPY'), 'One Thousand Ninety-Nine Yen Only');
  assert.equal(OE.amountInWords(150, 'XYZ'), 'One XYZ and 50/100 Only');
  assert.equal(OE.amountInWords(-500, 'EUR'), 'Minus Five Euros Only');
});

test('isWinAnsi tells which text the standard PDF fonts can draw', () => {
  assert.equal(OE.isWinAnsi('Café €10 – “quoted” £ ¥'), true);
  assert.equal(OE.isWinAnsi('₹ 100'), false);
  assert.equal(OE.isWinAnsi('नमस्ते'), false);
  assert.equal(OE.isWinAnsi('line\nbreak\ttab'), true);
});

// ---------- text, colours, files ----------
test('wrapText keeps line breaks and splits words that are too long', () => {
  const m = (s) => s.length * 10;
  assert.deepEqual(OE.wrapText('the quick brown fox', 100, m), ['the quick', 'brown fox']);
  assert.deepEqual(OE.wrapText('a\n\nb', 100, m), ['a', '', 'b']);
  assert.deepEqual(OE.wrapText('abcdefghijklmnop', 50, m), ['abcde', 'fghij', 'klmno', 'p']);
  assert.deepEqual(OE.wrapText('', 50, m), ['']);
  assert.deepEqual(OE.wrapText('  spaced   out  ', 200, m), ['spaced out']);
});

test('textColorFor and shadeColor', () => {
  assert.equal(OE.textColorFor('#ffffff'), '#0f172a');
  assert.equal(OE.textColorFor('#fef9c3'), '#0f172a');
  assert.equal(OE.textColorFor('#2563eb'), '#ffffff');
  assert.equal(OE.textColorFor('#000'), '#ffffff');
  assert.equal(OE.textColorFor('nope'), '#0f172a');
  assert.equal(OE.shadeColor('#ffffff', -0.5), '#808080');
  assert.equal(OE.shadeColor('#000000', 0.5), '#808080');
  assert.equal(OE.shadeColor('#336699', 0), '#336699');
});

test('crc32 check value and a stored ZIP that unzip/Python can read', () => {
  assert.equal(OE.crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
  assert.equal(OE.crc32(new Uint8Array(0)), 0);
  const zip = OE.zipStore([{ name: 'slide-1.png', data: new Uint8Array([137, 80, 78, 71, 1, 2, 3]) }, { name: 'notes/ü.txt', data: 'héllo' }]);
  const dv = new DataView(zip.buffer);
  assert.equal(dv.getUint32(0, true), 0x04034B50);
  assert.equal(dv.getUint32(zip.length - 22, true), 0x06054B50);
  assert.equal(dv.getUint16(zip.length - 12, true), 2);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-zip-'));
  const file = path.join(dir, 'x.zip');
  fs.writeFileSync(file, zip);
  try {
    const out = execFileSync('python3', ['-I', '-c', 'import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nprint(z.testzip())\nprint("|".join(n+":"+z.read(n).hex() for n in z.namelist()))', file], { encoding: 'utf8' });
    assert.equal(out.trim(), 'None\nslide-1.png:89504e47010203|notes/ü.txt:68c3a96c6c6f');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e; // python3 missing: structure checks above still ran
  }
});

// ---------- diagrams ----------
test('boundaryPoint lands on rectangle, ellipse, diamond and pill outlines', () => {
  const rect = { x: 0, y: 0, w: 100, h: 40, shape: 'rect' };
  assert.deepEqual(OE.boundaryPoint(rect, 200, 0), { x: 50, y: 0 });
  assert.deepEqual(OE.boundaryPoint(rect, 0, -300), { x: 0, y: -20 });
  assert.deepEqual(OE.boundaryPoint(rect, 100, 100), { x: 20, y: 20 });
  const el = OE.boundaryPoint({ x: 10, y: 10, w: 100, h: 60, shape: 'ellipse' }, 110, 110);
  assert.ok(Math.abs(((el.x - 10) / 50) ** 2 + ((el.y - 10) / 30) ** 2 - 1) < 1e-9);
  const di = OE.boundaryPoint({ x: 0, y: 0, w: 100, h: 60, shape: 'diamond' }, 30, 30);
  assert.ok(Math.abs(Math.abs(di.x) / 50 + Math.abs(di.y) / 30 - 1) < 1e-9);
  const pill = OE.boundaryPoint({ x: 0, y: 0, w: 140, h: 40, shape: 'pill' }, 100, 40); // hits the right round cap
  assert.ok(Math.abs(Math.hypot(pill.x - 50, pill.y) - 20) < 1e-9);
  assert.deepEqual(OE.boundaryPoint(rect, 0, 0), { x: 0, y: 0 });
});

test('edgeGeometry: straight edges touch both outlines; curved/elbow edges use side midpoints', () => {
  const a = { x: 0, y: 0, w: 100, h: 40, shape: 'rect' }, b = { x: 300, y: 0, w: 100, h: 40, shape: 'rect' };
  const s = OE.edgeGeometry(a, b, 'straight');
  assert.equal(s.d, 'M50 0L250 0'); assert.equal(s.endAngle, 0);
  assert.equal(OE.edgeGeometry(a, b, 'straight', { endArrow: true }).d, 'M50 0L244 0'); // stops under the arrow head
  const c = OE.edgeGeometry(a, { x: 300, y: 120, w: 100, h: 40 }, 'curved');
  assert.equal(c.d, 'M50 0C150 0 150 120 250 120');
  const e = OE.edgeGeometry(a, { x: 40, y: 300, w: 100, h: 40 }, 'elbow');
  assert.equal(e.d, 'M0 20V150H40V280');
  assert.equal(e.endAngle, Math.PI / 2);
  assert.equal(OE.arrowPoints(10, 0, 0, 10).split(' ')[0], '10,0');
  // label points: straight midpoint, Bezier at t = 0.5, elbow middle segment
  assert.deepEqual([s.mx, s.my], [150, 0]);
  assert.deepEqual([c.mx, c.my], [150, 60]);
  assert.deepEqual([e.mx, e.my], [20, 150]);
});

test('nodeSize grows with text and shape; shapePath covers every shape', () => {
  const small = OE.nodeSize('Hi', 'rounded'), long = OE.nodeSize('A much longer idea that needs to wrap over several lines', 'rounded');
  assert.equal(small.w, 96); assert.equal(small.h, 44);
  assert.ok(long.lines.length > 1 && long.h > small.h && long.w <= 232);
  assert.ok(OE.nodeSize('Decide?', 'diamond').w > OE.nodeSize('Decide?', 'rect').w);
  for (const s of OE.SHAPES) assert.match(OE.shapePath(s, 120, 50), /^M[-\d. ]+.*Z$/);
});

test('layoutTree: balanced mind map with no overlaps; leftovers placed below', () => {
  const nodes = [{ id: 'r', x: 0, y: 0, w: 120, h: 50 }];
  const edges = [];
  for (let i = 1; i <= 6; i++) { nodes.push({ id: 'c' + i, x: 0, y: 0, w: 100, h: 44 }); edges.push({ from: 'r', to: 'c' + i }); }
  for (let i = 1; i <= 3; i++) { nodes.push({ id: 'g' + i, x: 0, y: 0, w: 90, h: 44 }); edges.push({ from: 'c1', to: 'g' + i }); }
  nodes.push({ id: 'lonely', x: 999, y: 999, w: 80, h: 44 });
  const pos = OE.layoutTree({ nodes, edges }, 'r');
  assert.deepEqual(pos.r, { x: 0, y: 0 });
  const right = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].filter((id) => pos[id].x > 0), left = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].filter((id) => pos[id].x < 0);
  assert.ok(right.length >= 2 && left.length >= 2, `${right} | ${left}`);
  for (const g of ['g1', 'g2', 'g3']) assert.ok(Math.abs(pos[g].x) > Math.abs(pos.c1.x)); // grandchildren further out
  const boxes = nodes.map((n) => ({ id: n.id, x0: pos[n.id].x - n.w / 2, x1: pos[n.id].x + n.w / 2, y0: pos[n.id].y - n.h / 2, y1: pos[n.id].y + n.h / 2 }));
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const A = boxes[i], B = boxes[j];
    assert.ok(A.x1 <= B.x0 || B.x1 <= A.x0 || A.y1 <= B.y0 || B.y1 <= A.y0, `${A.id} overlaps ${B.id}`);
  }
  assert.ok(pos.lonely.y > Math.max(...nodes.filter((n) => n.id !== 'lonely').map((n) => pos[n.id].y)));
  const one = OE.layoutTree({ nodes: [{ id: 'a', x: 5, y: 6, w: 10, h: 10 }, { id: 'b', x: 0, y: 0, w: 10, h: 10 }], edges: [{ from: 'a', to: 'b' }] }, null, { sides: 'right' });
  assert.deepEqual(one.a, { x: 5, y: 6 }); assert.ok(one.b.x > 5);
  assert.deepEqual(OE.layoutTree({ nodes: [], edges: [] }), {});
});

test('diagramSvg: standalone, escaped, sized to the content', () => {
  const doc = { nodes: [{ id: 'a', x: 100, y: 50, w: 120, h: 44, text: 'Plan <A> & "B"', shape: 'rounded', fill: '#dbeafe' },
    { id: 'b', x: 400, y: 50, w: 100, h: 44, text: 'Done', shape: 'diamond', fill: '#2563eb' }],
  edges: [{ id: 'e1', from: 'a', to: 'b', arrow: 'both', style: 'dashed', curve: 'straight', color: '#ff0000' }, { id: 'e2', from: 'a', to: 'zzz' }] };
  doc.edges[0].label = 'Yes <go>';
  const svg = OE.diagramSvg(doc, { background: '#ffffff', padding: 20 });
  assert.ok(svg.includes('>Yes &lt;go&gt;</text>') && svg.includes('rx="5" fill="#ffffff" stroke="#ff0000"'));
  assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="450" height="84" viewBox="0 0 450 84"/); // nodes span x 40..450
  assert.ok(svg.includes('Plan &lt;A&gt; &amp; &quot;B&quot;'));
  assert.ok(svg.includes('stroke-dasharray="7 5"'));
  assert.equal((svg.match(/<polygon/g) || []).length, 2);
  assert.equal((svg.match(/class="mm-edge"/g) || []).length, 1); // edge to a missing node is skipped
  assert.ok(svg.includes('fill="#ffffff">') || svg.includes('fill="#ffffff"/>'));
  assert.ok(svg.includes('<rect width="450" height="84" fill="#ffffff"/>'));
  assert.ok(!OE.diagramMarkup(doc).includes('mm-hit') && OE.diagramMarkup(doc, { hit: true }).includes('mm-hit'));
  assert.deepEqual(OE.diagramBounds({ nodes: [] }), { x: 0, y: 0, w: 0, h: 0 });
  const bad = OE.diagramSvg({ nodes: [{ id: 'x"><script>', x: 0, y: 0, w: 50, h: 40, text: 't', fill: 'red;stroke:url(javascript:1)' }], edges: [] });
  assert.ok(!bad.includes('<script>') && !bad.includes('javascript'));
});
