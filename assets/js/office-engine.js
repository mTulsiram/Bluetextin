/*
 * office-engine.js - OfficeEngine: pure helpers for the BlueTEXT office tool pages (CSV to XML converter, invoice
 * generator, mind map / flowchart maker, presentation maker). Plain ES2020, no modules, no dependencies, no DOM.
 * Exposes window.OfficeEngine (and module.exports under Node). Tested in tests/engines.test.js and tests/office-engine.test.js.
 *
 *   diffText(a, b) -> {added, removed, same}   (length difference only)
 *   CSV / XML
 *     detectDelimiter(text) -> ',' | '\t' | ';' | '|'   (the one that splits the first lines most consistently)
 *     parseCSV(text, {delimiter = 'auto', skipEmpty = true}) -> {rows: string[][], delimiter, errors: string[]}
 *         RFC 4180: quoted fields, "" escapes, delimiters and line breaks inside quotes, CRLF/LF/CR, BOM.
 *         Lenient: spaces before an opening quote and after a closing quote are ignored.
 *     xmlName(text, fallback) -> valid XML element/attribute name    xmlEscape(text, inAttribute) -> escaped text
 *     csvToXml(textOrRows, {delimiter, header = true, root = 'root', row = 'row', mode = 'elements'|'attributes',
 *         trim = true, declaration = true, indent = '  '}) -> {xml, rows, columns, names, delimiter, errors}
 *   Money and invoices (amounts are integer minor units: paise, cents...)
 *     currencyDigits(code) -> 0 | 2 | 3      roundHalf(x) -> integer, half away from zero, decimal-safe (1.005 -> 1.01)
 *     toMinor(amount, digits) / fromMinor(minor, digits)
 *     invoiceTotals({currency, taxMode: 'none'|'gst'|'igst'|'vat'|'sales'|'tax', taxLabel, items: [{qty, rate, tax}],
 *         discount: {type: 'percent'|'amount', value}, roundTotal, paid})
 *       -> {digits, items: [{amount, taxRate, taxable}], subtotal, discount, taxable, taxes: [{label, rate, base, amount}],
 *           taxTotal, roundOff, total, paid, balance}
 *         Line amount = qty x rate rounded to the currency's minor unit; the discount is taken off before tax and
 *         spread over the lines; tax is worked out per rate (GST: CGST + SGST at half the rate each, or IGST).
 *     formatMoney(minor, currency, {locale, display: 'symbol'|'code'}) -> '₹1,23,456.00'   formatPlain(minor, currency)
 *     numberToWords(n, indian) -> 'One Lakh Twenty Three Thousand ...' | 'One Hundred Twenty-Three Thousand ...'
 *     amountInWords(minor, currency) -> 'Rupees Two Thousand ... and Sixty Paise Only'
 *     isWinAnsi(text) -> true when the standard PDF fonts (WinAnsiEncoding) can draw every character
 *   Text, colours, files
 *     wrapText(text, maxWidth, measure(str) -> width) -> string[]   (keeps line breaks, splits over-long words)
 *     textColorFor(hex) -> '#0f172a' | '#ffffff' (higher contrast)    shadeColor(hex, -1..1) -> darker/lighter hex
 *     crc32(bytes) -> number      zipStore([{name, data: Uint8Array|string, date?}]) -> Uint8Array (stored ZIP, UTF-8 names)
 *   Diagrams: doc = {nodes: [{id, x, y (centre), w, h, text, shape, fill}], edges: [{id, from, to, arrow: 'end'|'both'|'none',
 *             style: 'solid'|'dashed', curve: 'curved'|'straight'|'elbow', color, label}]}
 *     SHAPES                                 shape ids: rounded, rect, pill, ellipse, diamond, parallelogram, hexagon, text
 *     nodeSize(text, shape, measure) -> {w, h, lines}
 *     shapePath(shape, w, h) -> SVG path data centred on 0,0
 *     boundaryPoint(node, towardX, towardY) -> {x, y}   where the ray from the node centre leaves its outline
 *     edgeGeometry(a, b, curve, {startArrow, endArrow}) -> {d, x1, y1, x2, y2, startAngle, endAngle, mx, my (label point)}
 *     arrowPoints(x, y, angle, size) -> SVG polygon points of an arrow head with its tip at x, y
 *     layoutTree(doc, rootId, {hGap, vGap, sides: 'both'|'right'}) -> {id: {x, y}}   tidy mind-map layout around the root
 *     diagramBounds(doc) -> {x, y, w, h}
 *     diagramMarkup(doc, {measure, hit}) -> SVG elements for edges then nodes (data-id on each group)
 *     diagramSvg(doc, {padding = 24, background, measure, fontFamily}) -> standalone SVG document string
 */
(function (root) {
  'use strict';

  function diffText(a, b) {
    return { added: Math.max(0, b.length - a.length), removed: Math.max(0, a.length - b.length), same: a === b };
  }
  function toNum(x) {
    if (typeof x === 'number') return Number.isFinite(x) ? x : 0;
    const v = Number(String(x == null ? '' : x).trim());
    return Number.isFinite(v) ? v : 0;
  }

  // ---------- CSV ----------
  const DELIMS = [',', '\t', ';', '|'];
  function detectDelimiter(text) {
    text = String(text == null ? '' : text);
    const counts = { ',': [], '\t': [], ';': [], '|': [] };
    let cur = { ',': 0, '\t': 0, ';': 0, '|': 0 }, inQ = false, filled = false, lines = 0;
    const flush = () => {
      if (filled) { DELIMS.forEach((d) => counts[d].push(cur[d])); lines++; }
      cur = { ',': 0, '\t': 0, ';': 0, '|': 0 }; filled = false;
    };
    for (let i = 0, n = Math.min(text.length, 65536); i < n && lines < 20; i++) {
      const c = text[i];
      if (c === '"') { inQ = !inQ; filled = true; continue; }
      if (inQ) continue;
      if (c === '\n' || c === '\r') { flush(); continue; }
      if (Object.prototype.hasOwnProperty.call(cur, c)) cur[c]++;
      filled = true;
    }
    if (lines < 20) flush();
    let best = ',', bestScore = 0;
    DELIMS.forEach((d) => {
      const c = counts[d];
      if (!c.length) return;
      const freq = new Map();
      c.forEach((v) => freq.set(v, (freq.get(v) || 0) + 1));
      let mode = 0, modeN = 0;
      freq.forEach((k, v) => { if (k > modeN || (k === modeN && v > mode)) { mode = v; modeN = k; } });
      if (!mode) return;
      const score = modeN / c.length + Math.min(mode, 999) * 1e-6; // consistent first, then more columns
      if (score > bestScore) { best = d; bestScore = score; }
    });
    return best;
  }
  function parseCSV(text, opts) {
    opts = opts || {};
    text = String(text == null ? '' : text);
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    const d = opts.delimiter && opts.delimiter !== 'auto' ? opts.delimiter : detectDelimiter(text);
    const skipEmpty = opts.skipEmpty !== false;
    const rows = [], errors = [];
    let row = [], field = '', quoted = false, inQ = false, line = 1, quoteLine = 0, i = 0;
    const n = text.length;
    const endField = () => { row.push(field); field = ''; quoted = false; };
    const endRow = () => {
      endField();
      if (!(skipEmpty && row.length === 1 && row[0] === '')) rows.push(row);
      row = [];
    };
    while (i < n) {
      const c = text[i];
      if (inQ) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQ = false; i++;
          while (i < n && (text[i] === ' ' || (text[i] === '\t' && d !== '\t'))) i++;
          continue;
        }
        if (c === '\n') line++;
        field += c; i++;
        continue;
      }
      if (c === '"' && !quoted && /^[ \t]*$/.test(field)) { inQ = true; quoted = true; field = ''; quoteLine = line; i++; continue; }
      if (c === d) { endField(); i++; continue; }
      if (c === '\r' || c === '\n') { endRow(); if (c === '\r' && text[i + 1] === '\n') i++; i++; line++; continue; }
      field += c; i++;
    }
    if (inQ) errors.push('Line ' + quoteLine + ': a quoted value is never closed, so everything after it was read as one value.');
    if (field !== '' || quoted || row.length) endRow();
    return { rows: rows, delimiter: d, errors: errors };
  }
  function xmlName(s, fallback) {
    let t = String(s == null ? '' : s).trim().replace(/[^\p{L}\p{M}\p{N}_.-]+/gu, '_').replace(/_+$/, '');
    if (!t || /^_*$/.test(t)) t = fallback || 'item';
    if (!/^[\p{L}_]/u.test(t)) t = '_' + t;
    if (/^xml/i.test(t)) t = '_' + t;
    return t;
  }
  function xmlEscape(s, attr) {
    let t = String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    if (attr) t = t.replace(/"/g, '&quot;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;').replace(/\t/g, '&#9;');
    return t;
  }
  function csvToXml(input, opts) {
    opts = opts || {};
    const parsed = Array.isArray(input) ? { rows: input, delimiter: opts.delimiter || ',', errors: [] } : parseCSV(input, opts);
    const rows = parsed.rows, header = opts.header !== false, trim = opts.trim !== false;
    const ind = opts.indent === undefined ? '  ' : String(opts.indent), nl = ind ? '\n' : '';
    const rootTag = xmlName(opts.root, 'root'), rowTag = xmlName(opts.row, 'row');
    const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
    const head = header && rows.length ? rows[0] : [];
    const names = [], seen = new Set();
    for (let j = 0; j < width; j++) {
      const base = header ? xmlName(head[j], 'column' + (j + 1)) : 'column' + (j + 1);
      let name = base, k = 1;
      while (seen.has(name)) name = base + '_' + (++k);
      seen.add(name); names.push(name);
    }
    const body = header ? rows.slice(1) : rows;
    const out = [];
    if (opts.declaration !== false) out.push('<?xml version="1.0" encoding="UTF-8"?>');
    if (!body.length) out.push('<' + rootTag + '></' + rootTag + '>');
    else {
      out.push('<' + rootTag + '>');
      body.forEach((r) => {
        const val = (j) => { const v = r[j] == null ? '' : String(r[j]); return trim ? v.trim() : v; };
        if (opts.mode === 'attributes') {
          out.push(ind + '<' + rowTag + names.map((nm, j) => ' ' + nm + '="' + xmlEscape(val(j), true) + '"').join('') + '/>');
        } else {
          out.push(ind + '<' + rowTag + '>');
          names.forEach((nm, j) => out.push(ind + ind + '<' + nm + '>' + xmlEscape(val(j)) + '</' + nm + '>'));
          out.push(ind + '</' + rowTag + '>');
        }
      });
      out.push('</' + rootTag + '>');
    }
    return { xml: out.join(nl), rows: body.length, columns: width, names: names, delimiter: parsed.delimiter, errors: parsed.errors };
  }

  // ---------- money ----------
  const ZERO_DEC = ['JPY', 'KRW', 'VND', 'CLP', 'ISK', 'UGX', 'XAF', 'XOF', 'PYG', 'RWF', 'KMF', 'GNF', 'VUV', 'XPF', 'DJF', 'BIF'];
  const THREE_DEC = ['BHD', 'KWD', 'OMR', 'JOD', 'TND', 'IQD', 'LYD'];
  const INDIAN = ['INR', 'NPR', 'PKR', 'BDT'];
  function currencyDigits(code) {
    code = String(code || '').toUpperCase();
    return ZERO_DEC.indexOf(code) >= 0 ? 0 : THREE_DEC.indexOf(code) >= 0 ? 3 : 2;
  }
  function roundHalf(x) {
    x = Number(x);
    if (!Number.isFinite(x)) return 0;
    const r = Math.round(Number(Math.abs(x).toPrecision(12))); // toPrecision removes binary noise: 100.49999999999999 -> 100.5
    return x < 0 && r ? -r : r;
  }
  function toMinor(amount, digits) { return roundHalf(toNum(amount) * Math.pow(10, digits === undefined ? 2 : digits)); }
  function fromMinor(minor, digits) { return toNum(minor) / Math.pow(10, digits === undefined ? 2 : digits); }
  function allocate(total, weights) { // integer split of total in proportion to weights (largest remainder)
    const W = weights.reduce((a, b) => a + b, 0);
    if (!total || W <= 0) return weights.map(() => 0);
    const raw = weights.map((w) => total * w / W), base = raw.map(Math.floor);
    const rest = total - base.reduce((a, b) => a + b, 0);
    const order = raw.map((r, i) => [r - base[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    for (let k = 0; k < rest; k++) base[order[k % order.length][1]]++;
    return base;
  }
  function invoiceTotals(inv) {
    inv = inv || {};
    const dp = currencyDigits(inv.currency), f = Math.pow(10, dp);
    const mode = ['gst', 'igst', 'vat', 'sales', 'tax'].indexOf(inv.taxMode) >= 0 ? inv.taxMode : 'none';
    const items = (inv.items || []).map((it) => {
      const amount = toMinor(toNum(it && it.qty) * toNum(it && it.rate), dp);
      const rate = mode === 'none' ? 0 : Math.min(100, Math.max(0, toNum(it && it.tax)));
      return { amount: amount, taxRate: rate, taxable: amount };
    });
    const subtotal = items.reduce((a, it) => a + it.amount, 0);
    const dsc = inv.discount || {};
    let discount = dsc.type === 'amount' ? toMinor(dsc.value, dp) : roundHalf(subtotal * Math.min(100, Math.max(0, toNum(dsc.value))) / 100);
    discount = Math.max(0, Math.min(discount, Math.max(0, subtotal)));
    const share = allocate(discount, items.map((it) => Math.max(0, it.amount)));
    items.forEach((it, k) => { it.taxable = it.amount - share[k]; });
    const groups = new Map();
    items.forEach((it) => { if (it.taxRate > 0) groups.set(it.taxRate, (groups.get(it.taxRate) || 0) + it.taxable); });
    const taxes = [];
    Array.from(groups.keys()).sort((a, b) => a - b).forEach((rate) => {
      const base = groups.get(rate);
      if (mode === 'gst') {
        const half = rate / 2, amt = roundHalf(base * half / 100);
        taxes.push({ label: 'CGST', rate: half, base: base, amount: amt }, { label: 'SGST', rate: half, base: base, amount: amt });
      } else {
        const label = mode === 'igst' ? 'IGST' : mode === 'vat' ? 'VAT' : mode === 'sales' ? 'Sales tax' : (String(inv.taxLabel || '').trim() || 'Tax');
        taxes.push({ label: label, rate: rate, base: base, amount: roundHalf(base * rate / 100) });
      }
    });
    const taxTotal = taxes.reduce((a, t) => a + t.amount, 0);
    const taxable = subtotal - discount;
    let total = taxable + taxTotal, roundOff = 0;
    if (inv.roundTotal && f > 1) { const r = roundHalf(total / f) * f; roundOff = r - total; total = r; }
    const paid = toMinor(inv.paid, dp);
    return { digits: dp, items: items, subtotal: subtotal, discount: discount, taxable: taxable, taxes: taxes, taxTotal: taxTotal,
      roundOff: roundOff, total: total, paid: paid, balance: total - paid };
  }
  function formatPlain(minor, currency, opts) {
    const code = String(currency || 'USD').toUpperCase(), dp = currencyDigits(code), v = fromMinor(minor, dp);
    const locale = (opts && opts.locale) || (INDIAN.indexOf(code) >= 0 ? 'en-IN' : 'en-US');
    try { return new Intl.NumberFormat(locale, { minimumFractionDigits: dp, maximumFractionDigits: dp }).format(v); }
    catch (e) { return v.toFixed(dp); }
  }
  function formatMoney(minor, currency, opts) {
    opts = opts || {};
    const code = String(currency || 'USD').toUpperCase(), dp = currencyDigits(code), v = fromMinor(minor, dp);
    const locale = opts.locale || (INDIAN.indexOf(code) >= 0 ? 'en-IN' : 'en-US');
    try {
      return new Intl.NumberFormat(locale, { style: 'currency', currency: code, currencyDisplay: opts.display || 'symbol',
        minimumFractionDigits: dp, maximumFractionDigits: dp }).format(v);
    } catch (e) { return code + ' ' + formatPlain(minor, code, opts); }
  }
  const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen',
    'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  function words99(n, hy) { if (n < 20) return ONES[n]; const o = ONES[n % 10]; return TENS[Math.floor(n / 10)] + (o ? (hy ? '-' : ' ') + o : ''); }
  function words999(n, hy) {
    const h = Math.floor(n / 100), r = n % 100;
    return [h ? ONES[h] + ' Hundred' : '', r ? words99(r, hy) : ''].filter(Boolean).join(' ');
  }
  function numberToWords(n, indian) {
    n = Math.floor(Math.abs(toNum(n)));
    if (n === 0) return 'Zero';
    if (n > 999999999999999) return String(n);
    const parts = [];
    if (indian) {
      const crore = Math.floor(n / 1e7), rest = n % 1e7;
      if (crore) parts.push(numberToWords(crore, true) + ' Crore');
      const lakh = Math.floor(rest / 1e5), th = Math.floor((rest % 1e5) / 1000), r = rest % 1000;
      if (lakh) parts.push(words99(lakh, false) + ' Lakh');
      if (th) parts.push(words99(th, false) + ' Thousand');
      if (r) parts.push(words999(r, false));
    } else {
      const scales = ['', ' Thousand', ' Million', ' Billion', ' Trillion'], groups = [];
      while (n > 0) { groups.push(n % 1000); n = Math.floor(n / 1000); }
      for (let k = groups.length - 1; k >= 0; k--) if (groups[k]) parts.push(words999(groups[k], true) + scales[k]);
    }
    return parts.join(' ');
  }
  const DOLLAR = ['Dollar', 'Dollars', 'Cent', 'Cents'];
  const CURRENCY_WORDS = {
    INR: ['Rupee', 'Rupees', 'Paisa', 'Paise'], NPR: ['Rupee', 'Rupees', 'Paisa', 'Paisa'], PKR: ['Rupee', 'Rupees', 'Paisa', 'Paisa'],
    LKR: ['Rupee', 'Rupees', 'Cent', 'Cents'], BDT: ['Taka', 'Taka', 'Poisha', 'Poisha'], USD: DOLLAR, AUD: DOLLAR, CAD: DOLLAR,
    NZD: DOLLAR, SGD: DOLLAR, HKD: DOLLAR, EUR: ['Euro', 'Euros', 'Cent', 'Cents'], GBP: ['Pound', 'Pounds', 'Penny', 'Pence'],
    AED: ['Dirham', 'Dirhams', 'Fils', 'Fils'], SAR: ['Riyal', 'Riyals', 'Halala', 'Halalas'], QAR: ['Riyal', 'Riyals', 'Dirham', 'Dirhams'],
    JPY: ['Yen', 'Yen'], CNY: ['Yuan', 'Yuan', 'Fen', 'Fen'], ZAR: ['Rand', 'Rand', 'Cent', 'Cents'], CHF: ['Franc', 'Francs', 'Centime', 'Centimes'],
    MYR: ['Ringgit', 'Ringgit', 'Sen', 'Sen'], NGN: ['Naira', 'Naira', 'Kobo', 'Kobo'], KES: ['Shilling', 'Shillings', 'Cent', 'Cents'],
    PHP: ['Peso', 'Pesos', 'Centavo', 'Centavos'], IDR: ['Rupiah', 'Rupiah', 'Sen', 'Sen'],
  };
  function amountInWords(minor, currency) {
    const code = String(currency || '').toUpperCase(), dp = currencyDigits(code), f = Math.pow(10, dp);
    let m = Math.round(toNum(minor));
    const neg = m < 0; m = Math.abs(m);
    const major = Math.floor(m / f), sub = m % f, w = CURRENCY_WORDS[code], indian = INDIAN.indexOf(code) >= 0;
    let s;
    if (!w) s = numberToWords(major, indian) + ' ' + code + (sub ? ' and ' + sub + '/' + f : '');
    else {
      s = code === 'INR' ? 'Rupees ' + numberToWords(major, true) : numberToWords(major, indian) + ' ' + (major === 1 ? w[0] : w[1]);
      if (sub) s += ' and ' + (w[2] ? numberToWords(sub, indian) + ' ' + (sub === 1 ? w[2] : w[3]) : sub + '/' + f);
    }
    return (neg ? 'Minus ' : '') + s + ' Only';
  }
  const WIN_EXTRA = '\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u017D\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u017E\u0178';
  function isWinAnsi(s) {
    for (const ch of String(s == null ? '' : s)) {
      const c = ch.codePointAt(0);
      if (c === 9 || c === 10 || c === 13 || (c >= 32 && c <= 126) || (c >= 160 && c <= 255) || WIN_EXTRA.indexOf(ch) >= 0) continue;
      return false;
    }
    return true;
  }

  // ---------- text, colours, files ----------
  function wrapText(text, maxWidth, measure) {
    measure = measure || ((s) => s.length * 8);
    const out = [];
    String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n').forEach((para) => {
      const words = para.split(/[ \t]+/).filter(Boolean);
      if (!words.length) { out.push(''); return; }
      let line = '';
      words.forEach((word) => {
        const test = line ? line + ' ' + word : word;
        if (measure(test) <= maxWidth) { line = test; return; }
        if (line) out.push(line);
        if (measure(word) <= maxWidth) { line = word; return; }
        let chunk = '';
        for (const ch of word) {
          if (chunk && measure(chunk + ch) > maxWidth) { out.push(chunk); chunk = ch; } else chunk += ch;
        }
        line = chunk;
      });
      out.push(line);
    });
    return out;
  }
  function parseHex(hex) {
    let h = String(hex || '').trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(h)) h = h.replace(/./g, (c) => c + c);
    if (!/^[0-9a-f]{6}$/i.test(h)) return null;
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const toHex = (rgb) => '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  function luminance(rgb) {
    const l = rgb.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2];
  }
  function textColorFor(hex) {
    const rgb = parseHex(hex);
    if (!rgb) return '#0f172a';
    const L = luminance(rgb), dark = luminance([15, 23, 42]);
    return (L + 0.05) / (dark + 0.05) >= 1.05 / (L + 0.05) ? '#0f172a' : '#ffffff';
  }
  function shadeColor(hex, amount) {
    const rgb = parseHex(hex);
    if (!rgb) return hex;
    const a = Math.max(-1, Math.min(1, toNum(amount)));
    return toHex(rgb.map((v) => (a < 0 ? v * (1 + a) : v + (255 - v) * a)));
  }
  let CRC_TABLE = null;
  function crc32(bytes) {
    if (!CRC_TABLE) {
      CRC_TABLE = new Uint32Array(256);
      for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CRC_TABLE[n] = c >>> 0; }
    }
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function utf8(s) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s);
    const b = unescape(encodeURIComponent(s)), o = new Uint8Array(b.length);
    for (let i = 0; i < b.length; i++) o[i] = b.charCodeAt(i);
    return o;
  }
  function zipStore(files) {
    const parts = [], central = [];
    let offset = 0;
    const u16 = (v) => [v & 255, (v >>> 8) & 255], u32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
    (files || []).forEach((f) => {
      const name = utf8(String(f.name || 'file')), data = typeof f.data === 'string' ? utf8(f.data) : new Uint8Array(f.data || 0);
      const d = f.date instanceof Date ? f.date : new Date();
      const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
      const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
      const crc = crc32(data);
      const common = [].concat(u16(20), u16(0x0800), u16(0), u16(time), u16(date), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0));
      const local = new Uint8Array([].concat(u32(0x04034B50), common));
      parts.push(local, name, data);
      central.push(new Uint8Array([].concat(u32(0x02014B50), u16(20), common, u16(0), u16(0), u16(0), u32(0), u32(offset))), name);
      offset += local.length + name.length + data.length;
    });
    const cdSize = central.reduce((a, p) => a + p.length, 0), count = (files || []).length;
    const end = new Uint8Array([].concat(u32(0x06054B50), u16(0), u16(0), u16(count), u16(count), u32(cdSize), u32(offset), u16(0)));
    const all = parts.concat(central, [end]), out = new Uint8Array(all.reduce((a, p) => a + p.length, 0));
    let p = 0;
    all.forEach((x) => { out.set(x, p); p += x.length; });
    return out;
  }

  // ---------- diagrams ----------
  const FONT_SIZE = 15, LINE_H = 20, MAX_TEXT_W = 200;
  const SHAPES = ['rounded', 'rect', 'pill', 'ellipse', 'diamond', 'parallelogram', 'hexagon', 'text'];
  const approxMeasure = (s) => String(s).length * FONT_SIZE * 0.56;
  const r1 = (v) => Math.round(v * 10) / 10;
  function nodeSize(text, shape, measure) {
    measure = measure || approxMeasure;
    const lines = wrapText(text, MAX_TEXT_W, measure);
    const tw = lines.reduce((m, l) => Math.max(m, measure(l)), 0);
    let w = Math.max(96, Math.ceil(tw) + 32), h = Math.max(44, lines.length * LINE_H + 22);
    if (shape === 'ellipse') { w = Math.ceil(w * 1.3); h = Math.ceil(h * 1.35); }
    else if (shape === 'diamond') { w = Math.ceil(w * 1.6); h = Math.max(70, Math.ceil(h * 1.6)); }
    else if (shape === 'parallelogram' || shape === 'hexagon') w += 32;
    else if (shape === 'pill') w += 16;
    else if (shape === 'text') { w = Math.max(40, Math.ceil(tw) + 12); h = lines.length * LINE_H + 12; }
    return { w: w, h: h, lines: lines };
  }
  function shapePath(shape, w, h) {
    const hw = w / 2, hh = h / 2;
    const rr = (r) => {
      r = Math.min(r, hw, hh);
      return 'M' + r1(-hw + r) + ' ' + r1(-hh) + 'H' + r1(hw - r) + 'A' + r1(r) + ' ' + r1(r) + ' 0 0 1 ' + r1(hw) + ' ' + r1(-hh + r) +
        'V' + r1(hh - r) + 'A' + r1(r) + ' ' + r1(r) + ' 0 0 1 ' + r1(hw - r) + ' ' + r1(hh) + 'H' + r1(-hw + r) +
        'A' + r1(r) + ' ' + r1(r) + ' 0 0 1 ' + r1(-hw) + ' ' + r1(hh - r) + 'V' + r1(-hh + r) + 'A' + r1(r) + ' ' + r1(r) + ' 0 0 1 ' + r1(-hw + r) + ' ' + r1(-hh) + 'Z';
    };
    const poly = (pts) => 'M' + pts.map((p) => r1(p[0]) + ' ' + r1(p[1])).join('L') + 'Z';
    switch (shape) {
      case 'rect': case 'text': return rr(2);
      case 'pill': return rr(hh);
      case 'ellipse': return 'M' + r1(-hw) + ' 0A' + r1(hw) + ' ' + r1(hh) + ' 0 1 0 ' + r1(hw) + ' 0A' + r1(hw) + ' ' + r1(hh) + ' 0 1 0 ' + r1(-hw) + ' 0Z';
      case 'diamond': return poly([[0, -hh], [hw, 0], [0, hh], [-hw, 0]]);
      case 'parallelogram': { const s = Math.min(24, w * 0.2); return poly([[-hw + s, -hh], [hw, -hh], [hw - s, hh], [-hw, hh]]); }
      case 'hexagon': { const s = Math.min(22, w * 0.18); return poly([[-hw + s, -hh], [hw - s, -hh], [hw, 0], [hw - s, hh], [-hw + s, hh], [-hw, 0]]); }
      default: return rr(Math.min(14, hh * 0.6));
    }
  }
  function boundaryPoint(n, tx, ty) {
    const dx = tx - n.x, dy = ty - n.y, hw = n.w / 2, hh = n.h / 2;
    if (!dx && !dy) return { x: n.x, y: n.y };
    let t;
    if (n.shape === 'ellipse') t = 1 / Math.sqrt((dx * dx) / (hw * hw) + (dy * dy) / (hh * hh));
    else if (n.shape === 'diamond') t = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
    else {
      t = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
      if (n.shape === 'pill' && hw > hh && Math.abs(dx * t) > hw - hh) { // round end cap: ray against the circle
        const cx = (dx > 0 ? 1 : -1) * (hw - hh), a = dx * dx + dy * dy, b = -2 * dx * cx, c = cx * cx - hh * hh;
        t = (-b + Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a);
      }
    }
    return { x: n.x + dx * t, y: n.y + dy * t };
  }
  function edgeGeometry(a, b, curve, arrows) {
    arrows = arrows || {};
    const back = (p, ang, on) => (on ? { x: p.x - Math.cos(ang) * 6, y: p.y - Math.sin(ang) * 6 } : p);
    let p1, p2, startAngle, endAngle, d, mid;
    if (curve === 'curved' || curve === 'elbow') {
      const horiz = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
      if (horiz) {
        const s = b.x >= a.x ? 1 : -1;
        p1 = { x: a.x + s * a.w / 2, y: a.y }; p2 = { x: b.x - s * b.w / 2, y: b.y };
        startAngle = s > 0 ? Math.PI : 0; endAngle = s > 0 ? 0 : Math.PI;
      } else {
        const s = b.y >= a.y ? 1 : -1;
        p1 = { x: a.x, y: a.y + s * a.h / 2 }; p2 = { x: b.x, y: b.y - s * b.h / 2 };
        startAngle = s > 0 ? -Math.PI / 2 : Math.PI / 2; endAngle = s > 0 ? Math.PI / 2 : -Math.PI / 2;
      }
      const q1 = back(p1, startAngle, arrows.startArrow), q2 = back(p2, endAngle, arrows.endArrow);
      if (curve === 'elbow') {
        d = horiz ? 'M' + r1(q1.x) + ' ' + r1(q1.y) + 'H' + r1((p1.x + p2.x) / 2) + 'V' + r1(q2.y) + 'H' + r1(q2.x)
          : 'M' + r1(q1.x) + ' ' + r1(q1.y) + 'V' + r1((p1.y + p2.y) / 2) + 'H' + r1(q2.x) + 'V' + r1(q2.y);
        mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
      } else {
        const k = Math.max(24, (horiz ? Math.abs(p2.x - p1.x) : Math.abs(p2.y - p1.y)) / 2);
        const c1 = horiz ? { x: p1.x - Math.cos(startAngle) * k, y: p1.y } : { x: p1.x, y: p1.y - Math.sin(startAngle) * k };
        const c2 = horiz ? { x: p2.x - Math.cos(endAngle) * k, y: p2.y } : { x: p2.x, y: p2.y - Math.sin(endAngle) * k };
        d = 'M' + r1(q1.x) + ' ' + r1(q1.y) + 'C' + r1(c1.x) + ' ' + r1(c1.y) + ' ' + r1(c2.x) + ' ' + r1(c2.y) + ' ' + r1(q2.x) + ' ' + r1(q2.y);
        mid = { x: (p1.x + 3 * c1.x + 3 * c2.x + p2.x) / 8, y: (p1.y + 3 * c1.y + 3 * c2.y + p2.y) / 8 };
      }
    } else {
      p1 = boundaryPoint(a, b.x, b.y); p2 = boundaryPoint(b, a.x, a.y);
      endAngle = Math.atan2(p2.y - p1.y, p2.x - p1.x); startAngle = endAngle + Math.PI;
      const q1 = back(p1, startAngle, arrows.startArrow), q2 = back(p2, endAngle, arrows.endArrow);
      d = 'M' + r1(q1.x) + ' ' + r1(q1.y) + 'L' + r1(q2.x) + ' ' + r1(q2.y);
      mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
    }
    return { d: d, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, startAngle: startAngle, endAngle: endAngle, mx: mid.x, my: mid.y };
  }
  function arrowPoints(x, y, angle, size) {
    size = size || 12;
    const pt = (a) => r1(x - Math.cos(a) * size) + ',' + r1(y - Math.sin(a) * size);
    return r1(x) + ',' + r1(y) + ' ' + pt(angle - 0.42) + ' ' + pt(angle + 0.42);
  }
  function pickRoot(doc) {
    const deg = new Map(), incoming = new Map();
    doc.nodes.forEach((n) => { deg.set(n.id, 0); incoming.set(n.id, 0); });
    doc.edges.forEach((e) => {
      if (deg.has(e.from) && deg.has(e.to)) { deg.set(e.from, deg.get(e.from) + 1); deg.set(e.to, deg.get(e.to) + 1); incoming.set(e.to, incoming.get(e.to) + 1); }
    });
    let best = doc.nodes[0];
    doc.nodes.forEach((n) => {
      const score = (incoming.get(n.id) ? 0 : 1000) + deg.get(n.id), bs = (incoming.get(best.id) ? 0 : 1000) + deg.get(best.id);
      if (score > bs) best = n;
    });
    return best;
  }
  function layoutTree(doc, rootId, opts) {
    opts = opts || {};
    const hGap = opts.hGap || 70, vGap = opts.vGap || 18, pos = {};
    const nodes = (doc && doc.nodes) || [], byId = new Map(nodes.map((n) => [n.id, n]));
    if (!nodes.length) return pos;
    const rootNode = byId.get(rootId) || pickRoot(doc);
    const adj = new Map(nodes.map((n) => [n.id, []]));
    (doc.edges || []).forEach((e) => {
      if (byId.has(e.from) && byId.has(e.to) && e.from !== e.to) { adj.get(e.from).push(e.to); adj.get(e.to).push(e.from); }
    });
    const kids = new Map(), seen = new Set([rootNode.id]), order = [rootNode.id];
    for (let i = 0; i < order.length; i++) {
      const list = [];
      adj.get(order[i]).forEach((k) => { if (!seen.has(k)) { seen.add(k); list.push(k); order.push(k); } });
      kids.set(order[i], list);
    }
    const span = new Map();
    for (let i = order.length - 1; i >= 0; i--) {
      const id = order[i], list = kids.get(id);
      const sum = list.reduce((a, k, j) => a + span.get(k) + (j ? vGap : 0), 0);
      span.set(id, Math.max(byId.get(id).h, sum));
    }
    const stack = (list, parent, px, py, dir) => {
      const total = list.reduce((a, k, j) => a + span.get(k) + (j ? vGap : 0), 0);
      let y = py - total / 2;
      list.forEach((k) => {
        const n = byId.get(k), x = px + dir * (parent.w / 2 + hGap + n.w / 2), cy = y + span.get(k) / 2;
        pos[k] = { x: x, y: cy };
        stack(kids.get(k), n, x, cy, dir);
        y += span.get(k) + vGap;
      });
    };
    pos[rootNode.id] = { x: rootNode.x, y: rootNode.y };
    const first = kids.get(rootNode.id), right = [], left = [];
    let hr = 0, hl = 0;
    first.forEach((k) => {
      if (opts.sides === 'right' || hr <= hl) { right.push(k); hr += span.get(k) + vGap; } else { left.push(k); hl += span.get(k) + vGap; }
    });
    stack(right, rootNode, rootNode.x, rootNode.y, 1);
    stack(left, rootNode, rootNode.x, rootNode.y, -1);
    const placed = nodes.filter((n) => pos[n.id]);
    let bottom = -Infinity, x = Infinity;
    placed.forEach((n) => { bottom = Math.max(bottom, pos[n.id].y + n.h / 2); x = Math.min(x, pos[n.id].x - n.w / 2); });
    nodes.filter((n) => !pos[n.id]).forEach((n) => { pos[n.id] = { x: x + n.w / 2, y: bottom + 40 + n.h / 2 }; x += n.w + 24; });
    return pos;
  }
  function diagramBounds(doc) {
    const nodes = (doc && doc.nodes) || [];
    if (!nodes.length) return { x: 0, y: 0, w: 0, h: 0 };
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    nodes.forEach((n) => { x0 = Math.min(x0, n.x - n.w / 2); y0 = Math.min(y0, n.y - n.h / 2); x1 = Math.max(x1, n.x + n.w / 2); y1 = Math.max(y1, n.y + n.h / 2); });
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function safeColor(c, fallback) { return /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(String(c || '')) ? c : fallback; }
  function diagramMarkup(doc, opts) {
    opts = opts || {};
    const measure = opts.measure || approxMeasure, nodes = (doc && doc.nodes) || [], byId = new Map(nodes.map((n) => [n.id, n]));
    const out = [];
    ((doc && doc.edges) || []).forEach((e) => {
      const a = byId.get(e.from), b = byId.get(e.to);
      if (!a || !b || a === b) return;
      const arrow = e.arrow || 'end', color = safeColor(e.color, '#475569');
      const g = edgeGeometry(a, b, e.curve || 'curved', { endArrow: arrow !== 'none', startArrow: arrow === 'both' });
      out.push('<g class="mm-edge" data-id="' + esc(e.id) + '">');
      if (opts.hit) out.push('<path class="mm-hit" d="' + g.d + '" fill="none" stroke="transparent" stroke-width="16"/>');
      out.push('<path d="' + g.d + '" fill="none" stroke="' + color + '" stroke-width="2"' + (e.style === 'dashed' ? ' stroke-dasharray="7 5"' : '') + ' stroke-linecap="round" stroke-linejoin="round"/>');
      if (arrow !== 'none') out.push('<polygon points="' + arrowPoints(g.x2, g.y2, g.endAngle) + '" fill="' + color + '"/>');
      if (arrow === 'both') out.push('<polygon points="' + arrowPoints(g.x1, g.y1, g.startAngle) + '" fill="' + color + '"/>');
      const label = String(e.label || '').replace(/\s+/g, ' ').trim();
      if (label) {
        const lw = Math.ceil(measure(label) * 13 / FONT_SIZE) + 12;
        out.push('<rect x="' + r1(g.mx - lw / 2) + '" y="' + r1(g.my - 11) + '" width="' + lw + '" height="22" rx="5" fill="#ffffff" stroke="' + color + '"/>' +
          '<text x="' + r1(g.mx) + '" y="' + r1(g.my + 4.5) + '" text-anchor="middle" font-size="13" fill="#1f2937">' + esc(label) + '</text>');
      }
      out.push('</g>');
    });
    nodes.forEach((n) => {
      const shape = SHAPES.indexOf(n.shape) >= 0 ? n.shape : 'rounded', fill = safeColor(n.fill, '#ffffff');
      const lines = wrapText(n.text, MAX_TEXT_W, measure);
      const color = shape === 'text' ? '#0f172a' : textColorFor(fill), stroke = shadeColor(fill, fill.toLowerCase() === '#ffffff' ? -0.55 : -0.35);
      out.push('<g class="mm-node" data-id="' + esc(n.id) + '" transform="translate(' + r1(n.x) + ' ' + r1(n.y) + ')">');
      out.push('<path d="' + shapePath(shape, n.w, n.h) + '" fill="' + (shape === 'text' ? 'transparent' : fill) + '"' + (shape === 'text' ? '' : ' stroke="' + stroke + '" stroke-width="2"') + '/>');
      const y0 = -((lines.length - 1) * LINE_H) / 2 + FONT_SIZE * 0.35;
      out.push('<text text-anchor="middle" font-size="' + FONT_SIZE + '" fill="' + color + '">' +
        lines.map((l, i) => '<tspan x="0" y="' + r1(y0 + i * LINE_H) + '">' + esc(l) + '</tspan>').join('') + '</text>');
      out.push('</g>');
    });
    return out.join('');
  }
  function diagramSvg(doc, opts) {
    opts = opts || {};
    const pad = opts.padding === undefined ? 24 : opts.padding, b = diagramBounds(doc);
    const W = Math.max(1, Math.ceil(b.w + pad * 2)), H = Math.max(1, Math.ceil(b.h + pad * 2));
    const font = opts.fontFamily || "system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif";
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" font-family="' + esc(font) + '">' +
      (opts.background ? '<rect width="' + W + '" height="' + H + '" fill="' + safeColor(opts.background, '#ffffff') + '"/>' : '') +
      '<g transform="translate(' + r1(pad - b.x) + ' ' + r1(pad - b.y) + ')">' + diagramMarkup(doc, { measure: opts.measure }) + '</g></svg>';
  }

  const API = {
    diffText: diffText,
    detectDelimiter: detectDelimiter, parseCSV: parseCSV, xmlName: xmlName, xmlEscape: xmlEscape, csvToXml: csvToXml,
    currencyDigits: currencyDigits, roundHalf: roundHalf, toMinor: toMinor, fromMinor: fromMinor, allocate: allocate,
    invoiceTotals: invoiceTotals, formatMoney: formatMoney, formatPlain: formatPlain, numberToWords: numberToWords,
    amountInWords: amountInWords, isWinAnsi: isWinAnsi,
    wrapText: wrapText, textColorFor: textColorFor, shadeColor: shadeColor, crc32: crc32, zipStore: zipStore,
    SHAPES: SHAPES, nodeSize: nodeSize, shapePath: shapePath, boundaryPoint: boundaryPoint, edgeGeometry: edgeGeometry,
    arrowPoints: arrowPoints, layoutTree: layoutTree, diagramBounds: diagramBounds, diagramMarkup: diagramMarkup, diagramSvg: diagramSvg,
  };
  root.OfficeEngine = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
