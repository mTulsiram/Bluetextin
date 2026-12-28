/*
 * office-xlsx.js - BTXlsx: read and write Excel workbooks (.xlsx/.xlsm/.xltx/.xlam) and CSV files in the browser.
 * Plain ES2020, no modules, no dependencies. Uses BTOffice (office-core.js), resolved lazily at call time.
 * Files never leave the browser. Exposes window.BTXlsx (and module.exports under Node).
 *
 * API
 *   await BTXlsx.read(bytes, opts?) -> Workbook       opts: {maxCells = 4e6 per sheet}
 *       Throws err.code 'XLS_BINARY' (old .xls or password-protected), 'XLSB' (binary .xlsb), 'NOT_XLSX'.
 *       Plain text input (not a ZIP) is read as CSV/TSV into a single sheet (Workbook.format = 'csv').
 *     Workbook = {date1904, sheets: Sheet[], activeSheet, warnings: string[], format: 'xlsx'|'csv'}
 *     Sheet = {name, hidden, state: 'visible'|'hidden'|'veryHidden', kind: 'worksheet'|'chartsheet',
 *       rows: Cell[][]   rows[r][c]: r 0 = Excel row 1, c 0 = column A. Rectangular, null = empty cell; trimmed to the
 *                        used range (cells with a value or a visible fill/border, plus merged areas).
 *       colWidths: number[] (Excel width units ~ characters incl. padding; 0 = hidden), colWidthsPt: number[] (points),
 *       rowHeights: (pt|null)[] (null = default height; 0 = hidden), defaultRowHeight (pt), defaultColWidth (units),
 *       rowCustomHeight: boolean[] (true = height set by hand, Excel clips the text; false = Excel's own fit to the content),
 *       merges: [{r0,c0,r1,c1}], showGridLines, printGridLines, orientation: 'portrait'|'landscape',
 *       fitToPage, fitToWidth, fitToHeight (numbers when fit-to-page is on, else null; 0 = automatic), scale (%),
 *       paperSize (Excel code|null), paper: {width, height} (pt, portrait)|null, margins: {left,right,top,bottom,header,footer} (pt),
 *       printArea: {r0,c0,r1,c1}|null, printTitles: {rows: [r0,r1]|null, cols: [c0,c1]|null}|null,
 *       frozen: {rows, cols}|null, centerHorizontally, centerVertically, rightToLeft, hasDrawings,
 *       dimension: {r0,c0,r1,c1}|null (the range the file declares; rows are computed from the actual cells)}
 *     Cell = {v: number|string|boolean|null, t: 'n'|'s'|'b'|'e'|'d', f?: string, text: string, style: Style,
 *             color?: [r,g,b] (from the number format, e.g. [Red]), link?: string}
 *       t 'd' = date/time: v is the serial number (date1904-aware); numbers with a date/time format are 'd' too.
 *       text = the value formatted like Excel shows it. Formulas keep their text in f and use the cached value.
 *     Style (shared between cells - do not mutate) = {bold, italic, underline, strike, size (pt), font (family name),
 *       color: [r,g,b]|null (0..1, null = automatic/black), fill: [r,g,b]|null,
 *       align: 'left'|'center'|'right'|'justify' (Excel 'general' resolved: numbers/dates right, text left, booleans/errors centre),
 *       vAlign: 'top'|'middle'|'bottom', wrap, indent (levels, 1 level ~ 3 characters), rotation (deg), shrink,
 *       border: {top,right,bottom,left: {style, color: [r,g,b], width (pt)}|null}, numFmt (format code)}
 *   await BTXlsx.write({sheets: [{name, rows, colWidths?, rowHeights?, merges?, freezeHeader?, hidden?}], date1904?, title?}) -> Uint8Array
 *       rows: Array<Array<value | {v, bold, italic, underline, strike, size, font, color, fill, align, vAlign, wrap, numFmt, border, f}>>
 *       value: number | string | boolean | Date | null. Dates become serial numbers (local time) with a date format.
 *       Colours: [r,g,b] 0..1 (0..255 accepted) or '#RRGGBB'. merges: [{r0,c0,r1,c1}] or 'A1:C2'.
 *       border: true | 'thin'|'medium'|'thick'|'dashed'|'dotted'|'double'|'hair' | {style, color}. f: formula text (no '=').
 *       Sheet names are sanitised (<= 31 chars, no []:*?/\) and made unique.
 *   BTXlsx.formatValue(v, numFmtCode, date1904?) -> string          v: number|string|boolean|Date|null
 *   BTXlsx.formatValueEx(v, numFmtCode, date1904?) -> {text, color: [r,g,b]|null}
 *   BTXlsx.parseCsv(text|bytes, {delimiter?}) -> string[][]         delimiter auto-detected from , ; tab | when omitted
 *   BTXlsx.detectDelimiter(text) -> string;  BTXlsx.toCsv(rows (Cell[][] or values), {delimiter=',', eol='\r\n'}) -> string
 *   BTXlsx.colName(0) -> 'A';  BTXlsx.colIndex('AA') -> 26;  BTXlsx.parseRef('$B$3') -> {r: 2, c: 1}
 *   BTXlsx.parseRange('A1:C3') -> {r0,c0,r1,c1};  BTXlsx.isDateFormat(code) -> boolean;  BTXlsx.BUILTIN_FORMATS (id -> code)
 *   BTXlsx.dateToSerial(date, date1904?) / BTXlsx.serialToDate(serial, date1904?)   (local time, 1900 leap-year bug kept)
 */
(function (root) {
  'use strict';

  const BTO = () => (root && root.BTOffice) || require('./office-core.js');

  const MAX_ROWS = 1048576, MAX_COLS = 16384;

  // ---------- generic helpers ----------
  function lname(n) { const k = n.indexOf(':'); return k < 0 ? n : n.slice(k + 1); }
  function child(node, name) {
    if (!node || !node.children) return null;
    const ch = node.children;
    for (let i = 0; i < ch.length; i++) { const c = ch[i]; if (typeof c !== 'string' && lname(c.name) === name) return c; }
    return null;
  }
  function children(node, name) {
    const out = [];
    if (!node || !node.children) return out;
    const ch = node.children;
    for (let i = 0; i < ch.length; i++) { const c = ch[i]; if (typeof c !== 'string' && (!name || lname(c.name) === name)) out.push(c); }
    return out;
  }
  function findEl(node, name, depth) {
    if (depth == null) depth = 48;
    if (!node || !node.children || depth <= 0) return null;
    for (const c of node.children) {
      if (typeof c === 'string') continue;
      if (lname(c.name) === name) return c;
      const r = findEl(c, name, depth - 1); if (r) return r;
    }
    return null;
  }
  function textOf(node, depth) {
    if (!node) return '';
    if (typeof node === 'string') return node;
    if (depth == null) depth = 32;
    let s = '';
    if (depth > 0) for (const c of node.children) s += typeof c === 'string' ? c : textOf(c, depth - 1);
    return s;
  }
  function attrL(node, name) {
    if (!node || !node.attrs) return null;
    if (Object.prototype.hasOwnProperty.call(node.attrs, name)) return node.attrs[name];
    for (const k in node.attrs) if (lname(k) === name) return node.attrs[k];
    return null;
  }
  function truthy(v) { if (v == null) return false; v = String(v).toLowerCase(); return v === '1' || v === 'true' || v === 'on'; }
  function boolEl(node) { if (!node) return false; const v = node.attrs.val; return v == null || truthy(v); }
  function num(v, d) { const n = parseFloat(v); return isFinite(n) ? n : d; }
  function toU8(b) {
    if (b instanceof Uint8Array) return b.constructor === Uint8Array ? b : new Uint8Array(b.buffer, b.byteOffset, b.byteLength); // Node Buffer -> plain view
    return b && b.buffer instanceof ArrayBuffer ? new Uint8Array(b.buffer, b.byteOffset || 0, b.byteLength) : new Uint8Array(b || 0);
  }
  function xerr(msg, code) { const e = new Error(msg); e.code = code; return e; }
  function warn(ctx, msg) { if (!ctx.warnSet.has(msg)) { ctx.warnSet.add(msg); if (ctx.warnings.length < 200) ctx.warnings.push(msg); } }
  const r4 = (v) => Math.round(v * 10000) / 10000;
  // XML parts are UTF-8 except for the rare UTF-16 part (with a byte order mark)
  function xmlSource(b) {
    if (b && b.length >= 2 && ((b[0] === 0xFF && b[1] === 0xFE) || (b[0] === 0xFE && b[1] === 0xFF))) return new TextDecoder(b[0] === 0xFF ? 'utf-16le' : 'utf-16be').decode(b.subarray(2));
    return b;
  }
  function parsePart(files, path) { return BTO().parseXml(xmlSource(files.get(path))); }
  function unescX(s) { return s.indexOf('_x') < 0 ? s : s.replace(/_x([0-9A-Fa-f]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16))); }

  // ---------- A1 references ----------
  function colName(c) {
    let s = ''; c = Math.floor(c) + 1;
    while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = (c - m - 1) / 26; }
    return s;
  }
  function colIndex(letters) {
    let c = 0; const s = String(letters || '').toUpperCase();
    if (!s) return -1;
    for (let i = 0; i < s.length; i++) { const ch = s.charCodeAt(i); if (ch < 65 || ch > 90) return -1; c = c * 26 + (ch - 64); }
    return c - 1;
  }
  // 'B12' / '$B$12' -> {r: 11, c: 1}; 'B' -> {r: -1, c: 1}; '12' -> {r: 11, c: -1}; invalid -> null
  function parseRef(ref) {
    if (typeof ref !== 'string') return null;
    const n = ref.length; let i = 0, c = 0, r = 0, nl = 0, nd = 0;
    if (i < n && ref.charCodeAt(i) === 36) i++;
    while (i < n) {
      let ch = ref.charCodeAt(i);
      if (ch >= 97 && ch <= 122) ch -= 32;
      if (ch < 65 || ch > 90) break;
      c = c * 26 + (ch - 64); nl++; i++;
    }
    if (i < n && ref.charCodeAt(i) === 36) i++;
    while (i < n) {
      const ch = ref.charCodeAt(i);
      if (ch < 48 || ch > 57) break;
      r = r * 10 + (ch - 48); nd++; i++;
    }
    if (i !== n || (!nl && !nd) || nl > 3 || nd > 7 || (nd && r < 1)) return null;
    return { r: nd ? r - 1 : -1, c: nl ? c - 1 : -1 };
  }
  function parseRange(s) {
    if (s == null) return null;
    s = String(s).trim();
    const bang = s.lastIndexOf('!'); if (bang >= 0) s = s.slice(bang + 1);
    const k = s.indexOf(':');
    const a = parseRef(k < 0 ? s : s.slice(0, k)), b = k < 0 ? a : parseRef(s.slice(k + 1));
    if (!a || !b) return null;
    let r0 = a.r, c0 = a.c, r1 = b.r, c1 = b.c;
    if (r0 < 0 || r1 < 0) { r0 = 0; r1 = MAX_ROWS - 1; }
    if (c0 < 0 || c1 < 0) { c0 = 0; c1 = MAX_COLS - 1; }
    return { r0: Math.min(r0, r1), c0: Math.min(c0, c1), r1: Math.max(r0, r1), c1: Math.max(c0, c1) };
  }

  // ---------- dates (serial numbers) ----------
  function daysToCivil(z) {
    z += 719468;
    const era = Math.floor(z / 146097), doe = z - era * 146097;
    const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
    const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
    const mp = Math.floor((5 * doy + 2) / 153);
    const d = doy - Math.floor((153 * mp + 2) / 5) + 1, m = mp < 10 ? mp + 3 : mp - 9;
    return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d];
  }
  function civilToDays(y, m, d) {
    y -= m <= 2 ? 1 : 0;
    const era = Math.floor(y / 400), yoe = y - era * 400;
    const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
    return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719468;
  }
  const EPOCH1900 = 25569, EPOCH1904 = 24107; // serial numbers of 1970-01-01
  function serialToYMD(day, date1904) {
    if (!date1904) {
      if (day === 60) return [1900, 2, 29]; // Lotus 1-2-3 leap-year bug kept by Excel
      if (day === 0) return [1900, 1, 0];
      if (day < 60) return daysToCivil(day - EPOCH1900 + 1);
    }
    return daysToCivil(day - (date1904 ? EPOCH1904 : EPOCH1900));
  }
  function dateToSerial(date, date1904) {
    if (!(date instanceof Date) || isNaN(date.getTime())) return NaN;
    let s = civilToDays(date.getFullYear(), date.getMonth() + 1, date.getDate()) + (date1904 ? EPOCH1904 : EPOCH1900);
    if (!date1904 && s < 61) s -= 1;
    return s + ((date.getHours() * 60 + date.getMinutes()) * 60 + date.getSeconds()) / 86400 + date.getMilliseconds() / 86400000;
  }
  function serialToDate(serial, date1904) {
    if (typeof serial !== 'number' || !isFinite(serial)) return null;
    let day = Math.floor(serial), ms = Math.round((serial - day) * 86400000);
    if (ms >= 86400000) { day++; ms -= 86400000; }
    const ymd = serialToYMD(day, date1904);
    return new Date(ymd[0], ymd[1] - 1, ymd[2], Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60, ms % 1000);
  }
  function isoToSerial(s, date1904) {
    const m = /^\s*(-?\d{4,})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?/.exec(s || '');
    if (m) {
      let v = civilToDays(+m[1], +m[2], +m[3]) + (date1904 ? EPOCH1904 : EPOCH1900);
      if (!date1904 && v < 61) v -= 1;
      const sec = (+(m[4] || 0)) * 3600 + (+(m[5] || 0)) * 60 + (+(m[6] || 0)) + (m[7] ? parseFloat('0.' + m[7]) : 0);
      return v + sec / 86400;
    }
    const t = /^\s*(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?/.exec(s || ''); // time only
    if (t) return ((+t[1]) * 3600 + (+t[2]) * 60 + (+(t[3] || 0)) + (t[4] ? parseFloat('0.' + t[4]) : 0)) / 86400;
    return NaN;
  }

  // ---------- number formats ----------
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const BUILTIN_FORMATS = {
    0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00',
    5: '"$"#,##0_);\\("$"#,##0\\)', 6: '"$"#,##0_);[Red]\\("$"#,##0\\)', 7: '"$"#,##0.00_);\\("$"#,##0.00\\)', 8: '"$"#,##0.00_);[Red]\\("$"#,##0.00\\)',
    9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??', 14: 'm/d/yyyy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy',
    18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'm/d/yyyy h:mm',
    27: 'yyyy/m/d', 28: 'yyyy/m/d', 29: 'yyyy/m/d', 30: 'm/d/yy', 31: 'yyyy/m/d', 32: 'h:mm', 33: 'h:mm:ss', 34: 'h:mm', 35: 'h:mm:ss', 36: 'yyyy/m/d',
    37: '#,##0 ;(#,##0)', 38: '#,##0 ;[Red](#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;[Red](#,##0.00)',
    41: '_(* #,##0_);_(* \\(#,##0\\);_(* "-"_);_(@_)', 42: '_("$"* #,##0_);_("$"* \\(#,##0\\);_("$"* "-"_);_(@_)',
    43: '_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)', 44: '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)',
    45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mmss.0', 48: '##0.0E+0', 49: '@',
    50: 'yyyy/m/d', 51: 'yyyy/m/d', 52: 'yyyy/m/d', 53: 'yyyy/m/d', 54: 'yyyy/m/d', 55: 'yyyy/m/d', 56: 'yyyy/m/d', 57: 'yyyy/m/d', 58: 'yyyy/m/d',
  };
  const FORMAT_COLORS = { black: [0, 0, 0], white: [1, 1, 1], red: [1, 0, 0], green: [0, 1, 0], blue: [0, 0, 1], yellow: [1, 1, 0], magenta: [1, 0, 1], cyan: [0, 1, 1] };
  const DATE_CH = { y: 1, m: 1, d: 1, h: 1, s: 1, e: 1, b: 1, g: 1 };
  const FMT_CACHE = new Map();

  function splitSections(code) {
    const out = []; let cur = '', i = 0; const n = code.length;
    while (i < n) {
      const ch = code[i];
      if (ch === '"') { const j = code.indexOf('"', i + 1); const e = j < 0 ? n : j + 1; cur += code.slice(i, e); i = e; continue; }
      if (ch === '\\' || ch === '_' || ch === '*') { cur += code.slice(i, i + 2); i += 2; continue; }
      if (ch === '[') { const j = code.indexOf(']', i + 1); const e = j < 0 ? n : j + 1; cur += code.slice(i, e); i = e; continue; }
      if (ch === ';') { out.push(cur); cur = ''; i++; continue; }
      cur += ch; i++;
    }
    out.push(cur);
    return out;
  }

  function tokenize(sec) {
    const toks = []; let i = 0; const n = sec.length; let cond = null, color = null;
    const lit = (s) => { if (!s) return; const last = toks[toks.length - 1]; if (last && last.t === 'lit') last.v += s; else toks.push({ t: 'lit', v: s }); };
    while (i < n) {
      const ch = sec[i], lc = ch.toLowerCase();
      if (ch === '"') { const j = sec.indexOf('"', i + 1); const e = j < 0 ? n : j; lit(sec.slice(i + 1, e)); i = e + 1; continue; }
      if (ch === '\\') { if (i + 1 < n) lit(sec[i + 1]); i += 2; continue; }
      if (ch === '_') { lit(' '); i += 2; continue; }
      if (ch === '*') { if (i + 1 < n) toks.push({ t: 'fill', v: sec[i + 1] }); i += 2; continue; }
      if (ch === '[') {
        const j = sec.indexOf(']', i + 1); const e = j < 0 ? n : j; const body = sec.slice(i + 1, e); i = e + 1;
        const lb = body.toLowerCase().trim();
        if (/^(h+|m+|s+)$/.test(lb)) { toks.push({ t: 'el', u: lb[0], n: lb.length }); continue; }
        if (FORMAT_COLORS[lb]) { color = FORMAT_COLORS[lb]; continue; }
        let m = /^colou?r\s*(\d+)$/.exec(lb);
        if (m) { const k = +m[1] + 7; color = k < 64 ? hexRgb(INDEXED[k]) : null; continue; }
        m = /^(<=|>=|<>|<|>|=)\s*(-?\d*\.?\d+(?:e[+-]?\d+)?)$/.exec(lb);
        if (m) { cond = { op: m[1], v: parseFloat(m[2]) }; continue; }
        if (body[0] === '$') { const dash = body.indexOf('-', 1); lit(dash < 0 ? body.slice(1) : body.slice(1, dash)); continue; }
        continue; // [DBNum1], [$-409] and other locale/system tags
      }
      if (ch === '@') { toks.push({ t: '@' }); i++; continue; }
      if (lc === 'g' && sec.substr(i, 7).toLowerCase() === 'general') { toks.push({ t: 'gen' }); i += 7; continue; }
      if (ch === '0' || ch === '#' || ch === '?') { toks.push({ t: 'd', c: ch }); i++; continue; }
      if (ch === '.' || ch === ',' || ch === '%' || ch === '/') { toks.push({ t: ch }); i++; continue; }
      if (lc === 'e' && (sec[i + 1] === '+' || sec[i + 1] === '-')) { toks.push({ t: 'E', sign: sec[i + 1], ch }); i += 2; continue; }
      if (lc === 'a' && sec.substr(i, 5).toLowerCase() === 'am/pm') { toks.push({ t: 'ampm', v: sec.substr(i, 5) }); i += 5; continue; }
      if (lc === 'a' && sec.substr(i, 3).toLowerCase() === 'a/p') { toks.push({ t: 'ap', v: sec.substr(i, 3) }); i += 3; continue; }
      if (DATE_CH[lc]) { let j = i + 1; while (j < n && sec[j].toLowerCase() === lc) j++; toks.push({ t: 'dt', u: lc, n: j - i }); i = j; continue; }
      if (ch >= '1' && ch <= '9') { toks.push({ t: 'num', v: ch }); i++; continue; }
      lit(ch); i++;
    }
    return { toks, cond, color };
  }
  function asLit(t) {
    switch (t.t) {
      case 'lit': case 'fill': return t;
      case 'd': return { t: 'lit', v: t.c === '0' ? '0' : '' };
      case 'num': return { t: 'lit', v: t.v };
      case 'E': return { t: 'lit', v: t.ch + t.sign };
      case '.': case ',': case '%': case '/': return { t: 'lit', v: t.t };
      default: return { t: 'lit', v: '' };
    }
  }
  function litOf(t) { return t.t === 'lit' || t.t === 'fill' ? t.v : ''; }

  function compileSection(sec) {
    const tk = tokenize(sec);
    const s = { toks: tk.toks, cond: tk.cond, color: tk.color, kind: 'number' };
    let hasDate = false, hasDigit = false, hasAt = false, hasGen = false, hasSlash = false;
    for (const t of s.toks) {
      if (t.t === 'dt' || t.t === 'el' || t.t === 'ampm' || t.t === 'ap') hasDate = true;
      else if (t.t === 'd') hasDigit = true;
      else if (t.t === '@') hasAt = true;
      else if (t.t === 'gen') hasGen = true;
      else if (t.t === '/') hasSlash = true;
    }
    if (hasDate) { s.kind = 'date'; prepDate(s); }
    else if (hasAt && !hasDigit) s.kind = 'text';
    else if (hasGen && !hasDigit) s.kind = 'general';
    else if (hasSlash && hasDigit && prepFraction(s)) s.kind = 'fraction';
    else prepNumber(s);
    return s;
  }

  function prepDate(s) {
    const src = s.toks, out = [];
    for (let i = 0; i < src.length; i++) {
      const t = src[i];
      if (t.t === '.' && i + 1 < src.length && src[i + 1].t === 'd' && src[i + 1].c === '0') {
        let j = i + 1, n = 0; while (j < src.length && src[j].t === 'd' && src[j].c === '0') { n++; j++; }
        out.push({ t: 'sub', n: Math.min(n, 3) }); i = j - 1; continue;
      }
      if (t.t === 'dt' || t.t === 'el' || t.t === 'ampm' || t.t === 'ap' || t.t === 'lit' || t.t === 'fill') out.push(t);
      else if (t.t !== '@' && t.t !== 'gen') out.push(asLit(t));
    }
    s.toks = out;
    s.ampm = out.some((t) => t.t === 'ampm' || t.t === 'ap');
    s.sub = 0;
    for (const t of out) if (t.t === 'sub' && t.n > s.sub) s.sub = t.n;
    const dts = out.filter((t) => t.t === 'dt' || t.t === 'el');
    for (let k = 0; k < dts.length; k++) {
      const t = dts[k];
      if (t.t !== 'dt' || t.u !== 'm') continue;
      const prev = dts[k - 1], next = dts[k + 1];
      if ((prev && prev.u === 'h') || (next && next.u === 's')) t.u = 'M'; // minutes, not month
    }
    s.hasTime = out.some((t) => (t.t === 'dt' && (t.u === 'h' || t.u === 's' || t.u === 'M')) || t.t === 'el' || t.t === 'ampm' || t.t === 'ap' || t.t === 'sub');
  }

  function prepNumber(s) {
    const toks = s.toks.map((t) => (t.t === '/' || t.t === 'num' || t.t === 'dt' ? asLit(t) : t));
    let dot = -1, e = -1;
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.t === 'E') { if (e < 0) e = i; else toks[i] = asLit(t); }
      else if (t.t === '.') { if (dot < 0 && e < 0) dot = i; else toks[i] = asLit(t); }
    }
    const numEnd = e < 0 ? toks.length : e, intEnd = dot < 0 ? numEnd : dot;
    let grouping = false, scale = 0, pct = 0;
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.t === '%') { pct++; toks[i] = { t: 'lit', v: '%' }; continue; }
      if (t.t !== ',') continue;
      let before = false, afterInt = false, afterAny = false;
      for (let k = i - 1; k >= 0; k--) if (toks[k].t === 'd') { before = true; break; }
      for (let k = i + 1; k < numEnd; k++) if (toks[k].t === 'd') { afterAny = true; afterInt = k < intEnd; break; }
      if (i < intEnd && before && afterInt) { grouping = true; toks[i] = { t: 'skip' }; }
      else if (before && !afterAny && i < numEnd) { scale++; toks[i] = { t: 'skip' }; }
      else toks[i] = { t: 'lit', v: ',' };
    }
    const items = (a, b) => toks.slice(a, b).filter((t) => t.t !== 'skip');
    s.intItems = items(0, intEnd);
    s.decItems = dot < 0 ? [] : items(dot + 1, numEnd);
    s.expItems = e < 0 ? [] : items(e + 1, toks.length);
    s.hasDot = dot >= 0; s.hasExp = e >= 0;
    s.expSign = e >= 0 ? toks[e].sign : ''; s.expCh = e >= 0 ? toks[e].ch : 'E';
    s.grouping = grouping; s.scale = scale; s.pct = pct;
    s.nInt = s.intItems.filter((t) => t.t === 'd').length;
    s.nDec = Math.min(30, s.decItems.filter((t) => t.t === 'd').length);
    s.nExp = s.expItems.filter((t) => t.t === 'd').length;
    const first = s.intItems.find((t) => t.t === 'd');
    s.eng = s.hasExp && s.nInt > 1 && !!first && first.c === '#';
    let seenZero = false, minD = 0;
    for (const t of s.intItems) if (t.t === 'd') { if (t.c === '0') seenZero = true; if (seenZero) minD++; }
    s.minInt = minD;
  }

  function prepFraction(s) {
    const toks = s.toks;
    const si = toks.findIndex((t) => t.t === '/');
    if (si < 1) return false;
    let a = si - 1; while (a >= 0 && toks[a].t === 'd') a--;
    const numStart = a + 1;
    if (numStart === si) return false;
    let b = si + 1, fixed = ''; const denPh = [];
    if (b < toks.length && toks[b].t === 'num') {
      while (b < toks.length && (toks[b].t === 'num' || (toks[b].t === 'd' && toks[b].c === '0'))) { fixed += toks[b].t === 'num' ? toks[b].v : '0'; b++; }
    } else {
      while (b < toks.length && toks[b].t === 'd') { denPh.push(toks[b].c); b++; }
    }
    if (!fixed && !denPh.length) return false;
    s.intItems = toks.slice(0, numStart).map((t) => (t.t === 'd' ? t : asLit(t)));
    s.hasInt = s.intItems.some((t) => t.t === 'd');
    s.nIntPh = s.intItems.filter((t) => t.t === 'd').length;
    s.numPh = toks.slice(numStart, si).map((t) => t.c);
    s.denFixed = fixed ? parseInt(fixed, 10) : 0;
    s.denPh = denPh;
    s.post = toks.slice(b).map(asLit);
    return true;
  }

  function compileFormat(code) {
    const c = code.replace(/\[\$-F800\][^;]*/gi, 'dddd, mmmm d, yyyy').replace(/\[\$-F400\][^;]*/gi, 'h:mm:ss AM/PM')
      .replace(/\[\$-x-sysdate\][^;]*/gi, 'dddd, mmmm d, yyyy').replace(/\[\$-x-systime\][^;]*/gi, 'h:mm:ss AM/PM');
    if (/^\s*general\s*$/i.test(c)) return { general: true, nums: [], text: null };
    const secs = splitSections(c).slice(0, 4).map(compileSection);
    let text = null, nums = secs;
    if (secs.length === 4) { text = secs[3]; nums = secs.slice(0, 3); }
    else if (secs[secs.length - 1].kind === 'text') { text = secs[secs.length - 1]; nums = secs.slice(0, -1); }
    return { general: false, nums, text };
  }
  function getFormat(code) {
    code = code == null || code === '' ? 'General' : String(code);
    let f = FMT_CACHE.get(code);
    if (f) return f;
    if (FMT_CACHE.size > 2000) FMT_CACHE.clear();
    try { f = compileFormat(code); } catch (e) { f = { general: true, nums: [], text: null }; }
    FMT_CACHE.set(code, f);
    return f;
  }
  function isDateFormat(code) {
    const f = getFormat(code);
    return !f.general && f.nums.length > 0 && f.nums[0].kind === 'date';
  }

  // decimal digits of x >= 0 rounded to n decimals at 15 significant digits: [intDigits ('' for 0), fracDigits (length n)]
  function decimalParts(x, n) {
    if (!(x > 0) || !isFinite(x)) return ['', '0'.repeat(n)];
    let s = x.toPrecision(15), e = 0;
    const ei = s.indexOf('e');
    if (ei >= 0) { e = parseInt(s.slice(ei + 1), 10); s = s.slice(0, ei); }
    const dp = s.indexOf('.');
    let digits = dp < 0 ? s : s.slice(0, dp) + s.slice(dp + 1);
    let point = (dp < 0 ? s.length : dp) + e;
    let k = 0; while (k < digits.length - 1 && digits.charCodeAt(k) === 48) { k++; point--; }
    digits = digits.slice(k);
    const keep = point + n;
    if (keep < 0) return ['', '0'.repeat(n)];
    if (keep < digits.length) {
      const up = digits.charCodeAt(keep) >= 53;
      digits = digits.slice(0, keep);
      if (up) {
        const arr = digits.split(''); let i = arr.length - 1;
        while (i >= 0 && arr[i] === '9') { arr[i] = '0'; i--; }
        if (i >= 0) arr[i] = String.fromCharCode(arr[i].charCodeAt(0) + 1); else { arr.unshift('1'); point++; }
        digits = arr.join('');
      }
    } else digits += '0'.repeat(keep - digits.length);
    let ip, fp;
    if (point > 0) { ip = digits.slice(0, point); fp = digits.slice(point); } else { ip = ''; fp = '0'.repeat(-point) + digits; }
    ip = ip.replace(/^0+/, '');
    if (fp.length > n) fp = fp.slice(0, n); else if (fp.length < n) fp += '0'.repeat(n - fp.length);
    return [ip, fp];
  }

  function stripDec(o) { return o.indexOf('.') < 0 ? o : o.replace(/(?:\.0*|(\.\d*[1-9])0+)$/, '$1'); }
  function normExp(o) { return o.indexOf('E') < 0 ? o : o.replace(/(?:\.0*|(\.\d*[1-9])0+)E/, '$1E').replace(/(E[+-])(\d)$/, '$10$2'); }
  // Excel "General": up to 11 characters (12 with a minus sign), scientific for very large/small numbers
  function fmtGeneral(v) {
    if (v === 0) return '0';
    if (!isFinite(v)) return '#NUM!';
    if (Number.isInteger(v) && Math.abs(v) < 1e11) return String(v);
    const V = Math.floor(Math.log10(Math.abs(v))), w = v < 0 ? 12 : 11;
    let o;
    if (V >= -4 && V <= -1) o = v.toPrecision(10 + V);
    else if (Math.abs(V) <= 9) {
      o = stripDec(v.toFixed(12));
      if (o.length > w) { o = v.toPrecision(10); if (o.length > w) o = v.toExponential(5); }
    } else if (V === 10) o = String(Math.round(v));
    else {
      o = stripDec(v.toFixed(11));
      if (o.length > w || o === '0' || o === '-0') o = v.toPrecision(6);
    }
    return stripDec(normExp(o.toUpperCase()));
  }

  function pad(n, w) { const s = String(n); return s.length >= w ? s : '0'.repeat(w - s.length) + s; }

  function fillInt(items, digits, nPh) {
    let di = digits.length, seen = 0; const parts = new Array(items.length);
    for (let i = items.length - 1; i >= 0; i--) {
      const t = items[i];
      if (t.t !== 'd') { parts[i] = litOf(t); continue; }
      seen++;
      if (seen === nPh) { parts[i] = di > 0 ? digits.slice(0, di) : (t.c === '0' ? '0' : t.c === '?' ? ' ' : ''); di = 0; }
      else if (di > 0) parts[i] = digits[--di];
      else parts[i] = t.c === '0' ? '0' : t.c === '?' ? ' ' : '';
    }
    return parts.join('');
  }

  function renderNumber(s, a) {
    if (s.pct) a *= Math.pow(100, s.pct);
    if (s.scale) a /= Math.pow(1000, s.scale);
    let exp = 0;
    if (s.hasExp && a > 0) {
      const k = Math.max(1, s.nInt);
      const e10 = Math.floor(Math.log10(a));
      exp = s.eng ? Math.floor(e10 / k) * k : e10 - (k - 1);
      let m = a / Math.pow(10, exp);
      if (decimalParts(m, s.nDec)[0].length > k) { exp += s.eng ? k : 1; m = a / Math.pow(10, exp); }
      a = m;
    }
    const parts = decimalParts(a, s.nDec), ip = parts[0], fp = parts[1];
    let out = '';
    if (s.grouping) {
      let d = ip; if (d.length < s.minInt) d = '0'.repeat(s.minInt - d.length) + d;
      let g = '';
      for (let i = 0; i < d.length; i++) { if (i && (d.length - i) % 3 === 0) g += ','; g += d[i]; }
      let placed = false;
      for (const t of s.intItems) { if (t.t === 'd') { if (!placed) { out += g; placed = true; } } else out += litOf(t); }
    } else if (s.nInt) out += fillInt(s.intItems, ip, s.nInt);
    else {
      for (const t of s.intItems) out += litOf(t);
      if (s.hasDot && s.nDec) out += ip;
    }
    if (s.hasDot) {
      out += '.';
      const ph = []; for (const t of s.decItems) if (t.t === 'd') ph.push(t.c);
      const digs = fp.split('');
      for (let k = digs.length - 1; k >= 0; k--) { if (digs[k] !== '0' || ph[k] === '0') break; digs[k] = ph[k] === '?' ? ' ' : ''; }
      let di = 0;
      for (const t of s.decItems) out += t.t === 'd' ? (di < digs.length ? digs[di++] : '') : litOf(t);
    }
    if (s.hasExp) {
      out += s.expCh + (exp < 0 ? '-' : s.expSign === '+' ? '+' : '');
      const ed = pad(Math.abs(exp), Math.max(1, s.nExp));
      let placed = false;
      for (const t of s.expItems) { if (t.t === 'd') { if (!placed) { out += ed; placed = true; } } else out += litOf(t); }
      if (!placed) out += ed;
    }
    return out;
  }

  function bestFrac(x, maxDen) {
    let bn = Math.round(x), bd = 1, be = Math.abs(x - bn);
    for (let d = 2; d <= maxDen && be > 1e-12; d++) {
      const n = Math.round(x * d), err = Math.abs(x - n / d);
      if (err < be - 1e-12) { be = err; bn = n; bd = d; }
    }
    return [bn, bd];
  }
  function renderFraction(s, a) {
    let whole = 0, x = a, n, d;
    if (s.hasInt) { whole = Math.floor(a); x = a - whole; }
    if (s.denFixed) { d = s.denFixed; n = Math.round(x * d); }
    else { const r = bestFrac(x, Math.min(99999, Math.pow(10, s.denPh.length) - 1)); n = r[0]; d = r[1]; }
    if (s.hasInt && d > 0 && n >= d) { whole += Math.floor(n / d); n %= d; }
    let out = '';
    if (s.hasInt) out += fillInt(s.intItems, whole ? String(whole) : (n ? '' : '0'), s.nIntPh);
    else for (const t of s.intItems) out += litOf(t);
    const nw = s.numPh.length, dw = s.denFixed ? String(s.denFixed).length : s.denPh.length;
    if (s.hasInt && n === 0) out += ' '.repeat(nw + 1 + dw);
    else {
      let ns = String(n);
      for (let i = nw - ns.length - 1; i >= 0; i--) { const c = s.numPh[i]; ns = (c === '0' ? '0' : c === '?' ? ' ' : '') + ns; }
      let ds = String(d);
      if (!s.denFixed) for (let i = ds.length; i < dw; i++) if (s.denPh[i] === '?') ds += ' ';
      out += ns + '/' + ds;
    }
    for (const t of s.post) out += litOf(t);
    return out;
  }

  function dateTok(t, y, mo, d, wd, H, Mi, S, ampm) {
    const n = t.n;
    switch (t.u) {
      case 'y': return n <= 2 ? pad(y % 100, 2) : String(y);
      case 'e': return String(y);
      case 'b': return n <= 2 ? pad((y + 543) % 100, 2) : String(y + 543);
      case 'g': return '';
      case 'm': return n === 1 ? String(mo) : n === 2 ? pad(mo, 2) : n === 3 ? MONTHS[mo - 1].slice(0, 3) : n === 5 ? MONTHS[mo - 1][0] : MONTHS[mo - 1];
      case 'M': return n === 1 ? String(Mi) : pad(Mi, 2);
      case 'd': return n === 1 ? String(d) : n === 2 ? pad(d, 2) : n === 3 ? DAYS[wd].slice(0, 3) : DAYS[wd];
      case 'h': { let h = H; if (ampm) { h %= 12; if (h === 0) h = 12; } return n === 1 ? String(h) : pad(h, 2); }
      case 's': return n === 1 ? String(S) : pad(S, 2);
      default: return '';
    }
  }
  function renderDate(s, v, date1904) {
    if (!(v >= 0) || v >= 2958466) return '########';
    const unit = s.sub ? Math.pow(10, 3 - s.sub) : 1000;
    let day = Math.floor(v);
    let ms = s.hasTime ? Math.round(((v - day) * 86400000) / unit) * unit : 0;
    if (ms >= 86400000) { ms -= 86400000; day += 1; }
    const total = day * 86400000 + ms;
    const ymd = serialToYMD(day, date1904);
    const wd = ((date1904 ? day + 1462 : day) + 6) % 7;
    const H = Math.floor(ms / 3600000), Mi = Math.floor(ms / 60000) % 60, S = Math.floor(ms / 1000) % 60, sub = ms % 1000;
    let out = '';
    for (const t of s.toks) {
      switch (t.t) {
        case 'lit': case 'fill': out += t.v; break;
        case 'dt': out += dateTok(t, ymd[0], ymd[1], ymd[2], wd, H, Mi, S, s.ampm); break;
        case 'el': out += pad(Math.floor(total / (t.u === 'h' ? 3600000 : t.u === 'm' ? 60000 : 1000)), t.n >= 2 ? 2 : 1); break;
        case 'sub': out += '.' + pad(sub, 3).slice(0, t.n); break;
        case 'ampm': out += H < 12 ? t.v.slice(0, 2) : t.v.slice(3, 5); break;
        case 'ap': out += H < 12 ? t.v[0] : t.v[2]; break;
        default: break;
      }
    }
    return out;
  }
  function renderText(s, str) {
    let out = '';
    for (const t of s.toks) out += t.t === '@' ? str : litOf(t);
    return out;
  }
  function renderGeneralSection(s, a) {
    let out = '';
    for (const t of s.toks) out += t.t === 'gen' ? fmtGeneral(a) : litOf(t);
    return out;
  }
  function testCond(c, v) {
    switch (c.op) {
      case '<': return v < c.v; case '<=': return v <= c.v; case '>': return v > c.v; case '>=': return v >= c.v;
      case '=': return v === c.v; case '<>': return v !== c.v; default: return false;
    }
  }
  function pickSection(ns, v) {
    const n = ns.length;
    if (!ns[0].cond && !(n > 1 && ns[1].cond)) {
      if (n === 1) return { s: ns[0], neg: v < 0 };
      if (v > 0) return { s: ns[0], neg: false };
      if (v < 0) return { s: ns[1], neg: false };
      return { s: n >= 3 ? ns[2] : ns[0], neg: false };
    }
    for (let i = 0; i < n && i < 2; i++) {
      const s = ns[i];
      if (s.cond && testCond(s.cond, v)) {
        const negSec = (s.cond.op === '<' && s.cond.v <= 0) || (s.cond.op === '<=' && s.cond.v < 0);
        return { s, neg: v < 0 && !negSec };
      }
    }
    for (let i = 0; i < n; i++) if (!ns[i].cond) return { s: ns[i], neg: v < 0 };
    return null;
  }

  function formatValueEx(v, code, date1904) {
    if (v == null) return { text: '', color: null };
    if (v instanceof Date) { v = dateToSerial(v, date1904); if (isNaN(v)) return { text: '', color: null }; }
    if (typeof v === 'boolean') return { text: v ? 'TRUE' : 'FALSE', color: null };
    const f = getFormat(code);
    if (typeof v === 'string') return f.text ? { text: renderText(f.text, v), color: f.text.color } : { text: v, color: null };
    if (typeof v !== 'number') return { text: String(v), color: null };
    if (!isFinite(v)) return { text: '#NUM!', color: null };
    if (f.general || !f.nums.length) return { text: fmtGeneral(v), color: null };
    const pick = pickSection(f.nums, v);
    if (!pick) return { text: '########', color: null };
    const s = pick.s, a = Math.abs(v);
    let out, neg = pick.neg;
    try {
      switch (s.kind) {
        case 'date': out = renderDate(s, v, date1904); neg = false; break;
        case 'general': out = renderGeneralSection(s, a); break;
        case 'text': out = fmtGeneral(a); break;
        case 'fraction': out = renderFraction(s, a); break;
        default: out = renderNumber(s, a);
      }
    } catch (e) { out = fmtGeneral(a); }
    return { text: (neg ? '-' : '') + out, color: s.color || null };
  }
  function formatValue(v, code, date1904) { return formatValueEx(v, code, date1904).text; }

  // ---------- colours ----------
  const INDEXED = [
    '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
    '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
    '800000', '008000', '000080', '808000', '800080', '008080', 'C0C0C0', '808080',
    '9999FF', '993366', 'FFFFCC', 'CCFFFF', '660066', 'FF8080', '0066CC', 'CCCCFF',
    '000080', 'FF00FF', 'FFFF00', '00FFFF', '800080', '800000', '008080', '0000FF',
    '00CCFF', 'CCFFFF', 'CCFFCC', 'FFFF99', '99CCFF', 'FF99CC', 'CC99FF', 'FFCC99',
    '3366FF', '33CCCC', '99CC00', 'FFCC00', 'FF9900', 'FF6600', '666699', '969696',
    '003366', '339966', '003300', '333300', '993300', '993366', '333399', '333333',
  ];
  // Excel theme colour indexes: 0 lt1, 1 dk1, 2 lt2, 3 dk2, 4-9 accent1-6, 10 hlink, 11 folHlink
  const THEME_ORDER = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
  const DEFAULT_THEME = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47', '0563C1', '954F72'];
  function hexRgb(h) {
    if (!h) return null;
    h = String(h).replace(/^#/, '');
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
    return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255].map(r4);
  }
  function argbRgb(s) { if (!s) return null; s = String(s).trim(); return hexRgb(s.length === 8 ? s.slice(2) : s); }
  function rgbToHsl(c) {
    const r = c[0], g = c[1], b = c[2], mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
    let h = 0, s = 0;
    if (mx !== mn) {
      const d = mx - mn; s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6;
    }
    return [h, s, l];
  }
  function hslToRgb(h, s, l) {
    if (s === 0) return [l, l, l];
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
    const f = (t) => { if (t < 0) t += 1; if (t > 1) t -= 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
    return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
  }
  function tintColor(rgb, t) {
    if (!t || !rgb) return rgb;
    const hsl = rgbToHsl(rgb);
    const l = t < 0 ? hsl[2] * (1 + t) : hsl[2] * (1 - t) + t;
    return hslToRgb(hsl[0], hsl[1], Math.max(0, Math.min(1, l))).map(r4);
  }
  function sColor(node, st) {
    if (!node) return null;
    const a = node.attrs; let rgb = null;
    if (a.rgb) rgb = argbRgb(a.rgb);
    else if (a.theme != null) rgb = st.theme[parseInt(a.theme, 10)] || null;
    else if (a.indexed != null) { const i = parseInt(a.indexed, 10); rgb = i === 64 ? [0, 0, 0] : i === 65 ? [1, 1, 1] : st.palette[i] || null; }
    if (rgb && a.tint) rgb = tintColor(rgb, num(a.tint, 0));
    return rgb;
  }

  // ---------- styles ----------
  const BORDER_W = { hair: 0.25, thin: 0.5, dotted: 0.5, dashed: 0.5, dashDot: 0.5, dashDotDot: 0.5, medium: 1, mediumDashed: 1, mediumDashDot: 1, mediumDashDotDot: 1, slantDashDot: 1, double: 1.5, thick: 1.5 };
  const PATTERN_COVER = { solid: 1, gray125: 0.125, gray0625: 0.0625, lightGray: 0.25, mediumGray: 0.5, darkGray: 0.75 };
  const H_ALIGN = { left: 'left', center: 'center', centerContinuous: 'center', right: 'right', justify: 'justify', distributed: 'justify', fill: 'left' };
  const V_ALIGN = { top: 'top', center: 'middle', bottom: 'bottom', justify: 'middle', distributed: 'middle' };
  const K_NUM = 0, K_TEXT = 1, K_CENTER = 2;

  function parseThemeColors(raw) {
    const out = DEFAULT_THEME.map(hexRgb);
    if (!raw) return out;
    const cs = findEl(BTO().parseXml(raw), 'clrScheme');
    if (!cs) return out;
    THEME_ORDER.forEach((name, i) => {
      const el = child(cs, name); if (!el) return;
      const srgb = child(el, 'srgbClr'), sys = child(el, 'sysClr');
      const rgb = srgb ? hexRgb(srgb.attrs.val) : sys ? hexRgb(sys.attrs.lastClr || (sys.attrs.val === 'window' ? 'FFFFFF' : '000000')) : null;
      if (rgb) out[i] = rgb;
    });
    return out;
  }

  function parseStyles(raw, theme, ctx) {
    const st = { numFmts: new Map(), fonts: [], fills: [], borders: [], xfs: [], cache: new Map(), theme, palette: INDEXED.map(hexRgb) };
    let rootEl = null;
    if (raw) { try { rootEl = findEl(BTO().parseXml(raw), 'styleSheet', 2); } catch (e) { warn(ctx, 'The styles part is damaged; default formatting is used.'); } }
    if (rootEl) {
      const pal = child(child(rootEl, 'colors'), 'indexedColors');
      children(pal, 'rgbColor').forEach((c, i) => { const rgb = argbRgb(c.attrs.rgb); if (rgb && i < 64) st.palette[i] = rgb; });
      for (const nf of children(child(rootEl, 'numFmts'), 'numFmt')) {
        const id = parseInt(nf.attrs.numFmtId, 10);
        if (isFinite(id)) st.numFmts.set(id, nf.attrs.formatCode != null ? nf.attrs.formatCode : 'General');
      }
      for (const f of children(child(rootEl, 'fonts'), 'font')) {
        const u = child(f, 'u'), va = child(f, 'vertAlign');
        st.fonts.push({
          bold: boolEl(child(f, 'b')), italic: boolEl(child(f, 'i')), strike: boolEl(child(f, 'strike')),
          underline: !!u && (u.attrs.val || 'single') !== 'none',
          size: num(child(f, 'sz') && child(f, 'sz').attrs.val, 11),
          name: (child(f, 'name') && child(f, 'name').attrs.val) || (child(f, 'rFont') && child(f, 'rFont').attrs.val) || 'Calibri',
          color: sColor(child(f, 'color'), st), vertAlign: va ? va.attrs.val : null,
        });
      }
      for (const f of children(child(rootEl, 'fills'), 'fill')) st.fills.push(parseFill(f, st));
      for (const b of children(child(rootEl, 'borders'), 'border')) {
        const side = (n1, n2) => {
          const el = child(b, n1) || (n2 ? child(b, n2) : null);
          const style = el && el.attrs.style;
          if (!style || style === 'none') return null;
          return { style, color: sColor(child(el, 'color'), st) || [0, 0, 0], width: BORDER_W[style] || 0.5 };
        };
        st.borders.push({ top: side('top'), right: side('right', 'end'), bottom: side('bottom'), left: side('left', 'start') });
      }
      for (const xf of children(child(rootEl, 'cellXfs'), 'xf')) {
        const al = child(xf, 'alignment'), a = al ? al.attrs : {};
        st.xfs.push({
          numFmtId: parseInt(xf.attrs.numFmtId, 10) || 0, fontId: parseInt(xf.attrs.fontId, 10) || 0,
          fillId: parseInt(xf.attrs.fillId, 10) || 0, borderId: parseInt(xf.attrs.borderId, 10) || 0,
          h: a.horizontal || 'general', v: a.vertical || 'bottom', wrap: truthy(a.wrapText), indent: parseInt(a.indent, 10) || 0,
          rotation: parseInt(a.textRotation, 10) || 0, shrink: truthy(a.shrinkToFit),
        });
      }
    }
    if (!st.fonts.length) st.fonts.push({ bold: false, italic: false, strike: false, underline: false, size: 11, name: 'Calibri', color: null, vertAlign: null });
    if (!st.xfs.length) st.xfs.push({ numFmtId: 0, fontId: 0, fillId: 0, borderId: 0, h: 'general', v: 'bottom', wrap: false, indent: 0, rotation: 0, shrink: false });
    return st;
  }
  function parseFill(f, st) {
    const pf = child(f, 'patternFill');
    if (pf) {
      const fg = sColor(child(pf, 'fgColor'), st), bg = sColor(child(pf, 'bgColor'), st);
      let type = pf.attrs.patternType;
      if (!type) type = fg ? 'solid' : 'none';
      if (type === 'none') return null;
      if (type === 'solid') return fg || bg || null;
      const cover = PATTERN_COVER[type] != null ? PATTERN_COVER[type] : (/^light/.test(type) ? 0.25 : 0.5);
      const a = fg || [0, 0, 0], b = bg || [1, 1, 1];
      return [0, 1, 2].map((i) => r4(b[i] + (a[i] - b[i]) * cover));
    }
    const gf = child(f, 'gradientFill');
    if (gf) {
      const cols = children(gf, 'stop').map((s) => sColor(child(s, 'color'), st)).filter(Boolean);
      if (!cols.length) return null;
      return [0, 1, 2].map((i) => r4(cols.reduce((acc, c) => acc + c[i], 0) / cols.length));
    }
    return null;
  }
  function numFmtCode(st, id) {
    if (st.numFmts.has(id)) return st.numFmts.get(id);
    return BUILTIN_FORMATS[id] != null ? BUILTIN_FORMATS[id] : 'General';
  }
  function styleFor(st, xfIndex, kind) {
    const key = xfIndex * 3 + kind;
    let s = st.cache.get(key);
    if (s) return s;
    const xf = st.xfs[xfIndex] || st.xfs[0];
    const font = st.fonts[xf.fontId] || st.fonts[0];
    const align = xf.h === 'general' ? (kind === K_NUM ? 'right' : kind === K_CENTER ? 'center' : 'left') : (H_ALIGN[xf.h] || 'left');
    s = {
      bold: font.bold, italic: font.italic, underline: font.underline, strike: font.strike, size: font.size, font: font.name,
      color: font.color, fill: st.fills[xf.fillId] || null, align, vAlign: V_ALIGN[xf.v] || 'bottom', wrap: xf.wrap || xf.h === 'justify',
      indent: xf.indent, rotation: xf.rotation, shrink: xf.shrink, vertAlign: font.vertAlign,
      border: st.borders[xf.borderId] || { top: null, right: null, bottom: null, left: null }, numFmt: numFmtCode(st, xf.numFmtId),
    };
    st.cache.set(key, s);
    return s;
  }
  function visibleStyle(st, xfIndex) {
    const xf = st.xfs[xfIndex]; if (!xf) return false;
    if (st.fills[xf.fillId]) return true;
    const b = st.borders[xf.borderId];
    return !!(b && (b.top || b.right || b.bottom || b.left));
  }

  // ---------- shared formulas ----------
  const REF_RE = /(\$?)([A-Z]{1,3})(\$?)(\d{1,7})/y;
  function isWordCh(c) { return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 46; }
  function shiftFormula(f, dr, dc) {
    if (!dr && !dc) return f;
    let out = '', i = 0; const n = f.length;
    while (i < n) {
      const ch = f[i];
      if (ch === '"' || ch === "'") {
        let j = i + 1;
        while (j < n) { if (f[j] === ch) { if (f[j + 1] === ch) { j += 2; continue; } break; } j++; }
        out += f.slice(i, j + 1); i = j + 1; continue;
      }
      if ((ch === '$' || (ch >= 'A' && ch <= 'Z')) && !(i > 0 && isWordCh(f.charCodeAt(i - 1)))) {
        REF_RE.lastIndex = i;
        const m = REF_RE.exec(f);
        if (m) {
          const end = i + m[0].length, nc = f.charCodeAt(end);
          if (!(end < n && (isWordCh(nc) || nc === 40 || nc === 33))) {
            let c = colIndex(m[2]), r = parseInt(m[4], 10) - 1;
            if (c < MAX_COLS && r < MAX_ROWS) {
              if (!m[1]) c += dc;
              if (!m[3]) r += dr;
              out += c < 0 || r < 0 ? '#REF!' : m[1] + colName(c) + m[3] + (r + 1);
              i = end; continue;
            }
          }
        }
      }
      out += ch; i++;
    }
    return out;
  }

  // ---------- text decoding (CSV input) ----------
  function decodeText(u8) {
    if (u8.length >= 2 && u8[0] === 0xFF && u8[1] === 0xFE) return new TextDecoder('utf-16le').decode(u8.subarray(2));
    if (u8.length >= 2 && u8[0] === 0xFE && u8[1] === 0xFF) return new TextDecoder('utf-16be').decode(u8.subarray(2));
    const lim = Math.min(u8.length, 8192);
    for (let i = 0; i < lim; i++) if (u8[i] === 0) return null;
    try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); } catch (e) { /* not UTF-8 */ }
    try { return new TextDecoder('windows-1252').decode(u8); } catch (e) { return BTO().utf8(u8); }
  }

  // ---------- CSV ----------
  const DELIMS = ['\t', ';', ',', '|'];
  function detectDelimiter(text) {
    text = String(text || '');
    const lines = []; let cur = [0, 0, 0, 0], inQ = false, any = false;
    for (let i = 0; i < text.length && lines.length < 50; i++) {
      const ch = text[i];
      if (ch === '"') { inQ = !inQ; any = true; continue; }
      if (inQ) continue;
      if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        if (any) lines.push(cur);
        cur = [0, 0, 0, 0]; any = false; continue;
      }
      any = true;
      const k = DELIMS.indexOf(ch); if (k >= 0) cur[k]++;
    }
    if (any) lines.push(cur);
    if (!lines.length) return ',';
    let best = ',', bestScore = 0;
    for (let k = 0; k < DELIMS.length; k++) {
      const freq = new Map();
      for (const l of lines) if (l[k] > 0) freq.set(l[k], (freq.get(l[k]) || 0) + 1);
      let modeN = 0; freq.forEach((cnt) => { if (cnt > modeN) modeN = cnt; });
      const score = modeN / lines.length;
      if (score > bestScore + 1e-9) { bestScore = score; best = DELIMS[k]; }
    }
    return best;
  }
  function parseCsv(input, opts) {
    let text = typeof input === 'string' ? input : (decodeText(toU8(input)) || '');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    let delim = opts && opts.delimiter ? String(opts.delimiter) : detectDelimiter(text);
    if (delim === '\\t' || delim.toLowerCase() === 'tab') delim = '\t';
    const D = delim.charCodeAt(0), n = text.length, rows = [];
    let row = [], i = 0;
    if (!n) return rows;
    for (;;) {
      let field;
      if (text.charCodeAt(i) === 34) {
        let j = i + 1, buf = '', seg = j;
        while (j < n) {
          if (text.charCodeAt(j) === 34) { if (text.charCodeAt(j + 1) === 34) { buf += text.slice(seg, j + 1); j += 2; seg = j; continue; } break; }
          j++;
        }
        buf += text.slice(seg, Math.min(j, n));
        let k = j + 1;
        const k0 = k;
        while (k < n) { const c = text.charCodeAt(k); if (c === D || c === 10 || c === 13) break; k++; }
        if (k > k0 && k0 < n) buf += text.slice(k0, k);
        field = buf; i = Math.min(k, n);
      } else {
        let k = i;
        while (k < n) { const c = text.charCodeAt(k); if (c === D || c === 10 || c === 13) break; k++; }
        field = text.slice(i, k); i = k;
      }
      row.push(field);
      if (i >= n) { rows.push(row); break; }
      const c = text.charCodeAt(i);
      if (c === D) { i++; if (i >= n) { row.push(''); rows.push(row); break; } continue; }
      i += c === 13 && text.charCodeAt(i + 1) === 10 ? 2 : 1;
      rows.push(row); row = [];
      if (i >= n) break;
    }
    return rows;
  }
  function csvField(s, d) {
    return (s.indexOf('"') >= 0 || s.indexOf(d) >= 0 || /[\r\n]/.test(s) || /^\s|\s$/.test(s)) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function toCsv(rows, opts) {
    const d = (opts && opts.delimiter) || ',', eol = (opts && opts.eol) || '\r\n';
    const cellText = (x) => {
      if (x == null) return '';
      if (x instanceof Date) return isNaN(x.getTime()) ? '' : x.toISOString();
      if (typeof x === 'object') return x.text != null ? String(x.text) : x.v != null ? String(x.v) : '';
      return String(x);
    };
    return (rows || []).map((row) => (row || []).map((x) => csvField(cellText(x), d)).join(d)).join(eol);
  }

  // ---------- reader ----------
  const NUM_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
  function csvWorkbook(text, ctx) {
    const data = parseCsv(text);
    while (data.length && data[data.length - 1].every((s) => s === '')) data.pop();
    const st = parseStyles(null, DEFAULT_THEME.map(hexRgb), ctx);
    const sNum = styleFor(st, 0, K_NUM), sText = styleFor(st, 0, K_TEXT);
    let ncols = 0; for (const r of data) if (r.length > ncols) ncols = r.length;
    ncols = Math.min(ncols, MAX_COLS);
    const nrows = Math.min(data.length, MAX_ROWS, Math.max(1, Math.floor(ctx.maxCells / Math.max(1, ncols))));
    if (nrows < data.length) warn(ctx, 'The file is very large; only the first ' + nrows + ' rows were read.');
    const widths = new Array(ncols).fill(0), rows = new Array(nrows);
    for (let r = 0; r < nrows; r++) {
      const src = data[r], out = new Array(ncols).fill(null);
      for (let c = 0; c < src.length && c < ncols; c++) {
        const s = src[c]; if (s === '') continue;
        const isNum = NUM_RE.test(s.trim()) && !/^[+-]?0\d/.test(s.trim());
        out[c] = isNum ? { v: Number(s), t: 'n', text: s, style: sNum } : { v: s, t: 's', text: s, style: sText };
        const len = Math.min(60, s.length); if (len > widths[c]) widths[c] = len;
      }
      rows[r] = out;
    }
    const colWidths = widths.map((w) => r4(Math.max(4, w + 1) + 0.71));
    return {
      date1904: false, format: 'csv', activeSheet: 0, warnings: ctx.warnings,
      sheets: [finishSheet({ name: 'Sheet1', rows, colWidths, rowHeights: new Array(nrows).fill(null) })],
    };
  }
  function widthToPt(w) { return Math.max(0, Math.floor(((256 * w + 18) / 256) * 7)) * 0.75; }
  function finishSheet(o) {
    const sh = {
      name: o.name || 'Sheet1', hidden: false, state: 'visible', kind: 'worksheet', rows: o.rows || [],
      colWidths: o.colWidths || [], colWidthsPt: null, rowHeights: o.rowHeights || [], rowCustomHeight: [], defaultRowHeight: 15, defaultColWidth: 9.140625,
      merges: [], showGridLines: true, printGridLines: false, orientation: 'portrait', fitToPage: false, fitToWidth: null, fitToHeight: null,
      scale: 100, paperSize: null, paper: null, margins: { left: 50.4, right: 50.4, top: 54, bottom: 54, header: 21.6, footer: 21.6 },
      printArea: null, printTitles: null, frozen: null, centerHorizontally: false, centerVertically: false, rightToLeft: false, hasDrawings: false, dimension: null,
    };
    for (const k in o) if (o[k] !== undefined && k !== 'colWidthsPt') sh[k] = o[k];
    sh.colWidthsPt = sh.colWidths.map((w) => (w > 0 ? widthToPt(w) : 0));
    return sh;
  }

  const PAPER = { 1: [612, 792], 2: [612, 792], 3: [792, 1224], 4: [1224, 792], 5: [612, 1008], 6: [396, 612], 7: [522, 756], 8: [841.89, 1190.55],
    9: [595.28, 841.89], 10: [595.28, 841.89], 11: [419.53, 595.28], 12: [728.5, 1031.81], 13: [515.91, 728.5], 14: [612, 936], 66: [1190.55, 1683.78], 70: [297.64, 419.53] };

  function findWorkbook(O, files) {
    try {
      for (const r of O.rels(files, '').values()) if (/\/officeDocument$/.test(r.type) && files.has(r.target) && !/\.bin$/i.test(r.target)) return r.target;
    } catch (e) { /* fall through */ }
    try {
      const ct = O.contentTypes(files);
      for (const p in ct.overrides) {
        if (/(sheet|template|addin)\.(macroEnabled\.)?main\+xml$/i.test(ct.overrides[p] || '') && files.has(p.replace(/^\//, ''))) return p.replace(/^\//, '');
      }
    } catch (e) { /* fall through */ }
    if (files.has('xl/workbook.xml')) return 'xl/workbook.xml';
    for (const k of files.keys()) if (/(^|\/)workbook\.xml$/i.test(k)) return k;
    return null;
  }

  async function read(bytes, opts) {
    opts = opts || {};
    const O = BTO();
    const u8 = toU8(bytes);
    const ctx = { warnings: [], warnSet: new Set(), maxCells: Math.max(1000, +opts.maxCells || 4e6) };
    if (u8.length >= 4 && u8[0] === 0xD0 && u8[1] === 0xCF && u8[2] === 0x11 && u8[3] === 0xE0) {
      throw xerr('This is an old-style Excel file (.xls) or a password-protected workbook. Open it in Excel and save it as an unprotected .xlsx file.', 'XLS_BINARY');
    }
    if (!(u8.length >= 4 && u8[0] === 0x50 && u8[1] === 0x4B)) {
      const text = decodeText(u8);
      if (text == null) throw xerr('This file is not an Excel workbook.', 'NOT_XLSX');
      return csvWorkbook(text, ctx);
    }
    const files = await O.unzip(u8);
    const wbPath = findWorkbook(O, files);
    if (!wbPath) {
      for (const k of files.keys()) if (/workbook\.bin$/i.test(k)) throw xerr('Binary Excel workbooks (.xlsb) are not supported. Save the file as .xlsx in Excel.', 'XLSB');
      throw xerr('This file is not an Excel workbook (no workbook part found).', 'NOT_XLSX');
    }
    const wbDoc = parsePart(files, wbPath);
    const wb = findEl(wbDoc, 'workbook', 2) || wbDoc;
    const date1904 = truthy(attrL(child(wb, 'workbookPr'), 'date1904'));
    const wbRels = O.rels(files, wbPath);
    const dir = wbPath.indexOf('/') >= 0 ? wbPath.slice(0, wbPath.lastIndexOf('/') + 1) : '';
    let sstPath = null, stylesPath = null, themePath = null;
    for (const r of wbRels.values()) {
      if (/\/sharedStrings$/.test(r.type)) sstPath = r.target;
      else if (/\/styles$/.test(r.type)) stylesPath = r.target;
      else if (/\/theme$/.test(r.type)) themePath = r.target;
    }
    sstPath = sstPath || dir + 'sharedStrings.xml'; stylesPath = stylesPath || dir + 'styles.xml'; themePath = themePath || dir + 'theme/theme1.xml';
    let theme = null;
    try { theme = parseThemeColors(files.has(themePath) ? xmlSource(files.get(themePath)) : null); } catch (e) { warn(ctx, 'The theme part is damaged; default theme colours are used.'); theme = DEFAULT_THEME.map(hexRgb); }
    const st = parseStyles(files.has(stylesPath) ? xmlSource(files.get(stylesPath)) : null, theme, ctx);
    let sst = [];
    if (files.has(sstPath)) {
      try { sst = readSharedStrings(parsePart(files, sstPath)); } catch (e) { warn(ctx, 'The shared strings part is damaged; some text may be missing.'); }
    }
    // defined names (print areas and titles), by sheet index
    const printAreas = new Map(), printTitles = new Map();
    for (const dn of children(child(wb, 'definedNames'), 'definedName')) {
      const nm = (dn.attrs.name || '').toLowerCase(), lsid = dn.attrs.localSheetId;
      if (lsid == null) continue;
      if (nm === '_xlnm.print_area') printAreas.set(parseInt(lsid, 10), textOf(dn));
      else if (nm === '_xlnm.print_titles') printTitles.set(parseInt(lsid, 10), textOf(dn));
    }
    const view = child(child(wb, 'bookViews'), 'workbookView');
    const sheetEls = children(child(wb, 'sheets'), 'sheet');
    const sheets = [];
    for (let i = 0; i < sheetEls.length; i++) {
      const se = sheetEls[i];
      const name = se.attrs.name || 'Sheet' + (i + 1), state = se.attrs.state || 'visible';
      const rel = wbRels.get(attrL(se, 'id'));
      const meta = { name, state, hidden: state === 'hidden' || state === 'veryHidden', date1904, sst, st, printArea: printAreas.get(i), printTitles: printTitles.get(i) };
      let sheet;
      try {
        if (!rel || rel.external || !files.has(rel.target)) throw new Error('missing part');
        sheet = readSheet(O, files, rel.target, meta, ctx);
      } catch (e) {
        warn(ctx, 'Sheet "' + name + '" could not be read (' + (e && e.message ? e.message : 'error') + ').');
        sheet = finishSheet({ name, state, hidden: meta.hidden });
      }
      sheets.push(sheet);
    }
    let activeSheet = view ? parseInt(view.attrs.activeTab, 10) || 0 : 0;
    if (activeSheet >= sheets.length) activeSheet = 0;
    return { date1904, sheets, activeSheet, warnings: ctx.warnings, format: 'xlsx' };
  }

  function richText(node) {
    // concatenates t / r>t, ignoring phonetic runs (rPh, phoneticPr)
    let s = '';
    if (!node) return s;
    for (const c of node.children) {
      if (typeof c === 'string') continue;
      const ln = lname(c.name);
      if (ln === 't') s += textOf(c);
      else if (ln === 'r') { const t = child(c, 't'); if (t) s += textOf(t); }
    }
    return unescX(s);
  }
  function readSharedStrings(doc) {
    const sstEl = findEl(doc, 'sst', 2);
    return sstEl ? children(sstEl, 'si').map(richText) : [];
  }

  function readSheet(O, files, path, meta, ctx) {
    const doc = parsePart(files, path);
    const ws = findEl(doc, 'worksheet', 2);
    if (!ws) {
      const isChart = !!findEl(doc, 'chartsheet', 2);
      warn(ctx, 'Sheet "' + meta.name + '" is a ' + (isChart ? 'chart sheet' : 'non-worksheet sheet') + '; it is shown empty.');
      return finishSheet({ name: meta.name, state: meta.state, hidden: meta.hidden, kind: isChart ? 'chartsheet' : 'worksheet' });
    }
    const st = meta.st, sst = meta.sst, date1904 = meta.date1904;
    const sheetPr = child(ws, 'sheetPr');
    const fitToPage = truthy(attrL(child(sheetPr, 'pageSetUpPr'), 'fitToPage'));
    const sfp = child(ws, 'sheetFormatPr'), sfa = sfp ? sfp.attrs : {};
    const defaultRowHeight = num(sfa.defaultRowHeight, 15);
    const zeroHeight = truthy(sfa.zeroHeight);
    let defaultColWidth;
    if (sfa.defaultColWidth != null) defaultColWidth = num(sfa.defaultColWidth, 9.140625);
    else { const base = num(sfa.baseColWidth, 8); const px = Math.ceil((base * 7 + 5) / 8) * 8; defaultColWidth = Math.floor(px / 7 * 256) / 256; }
    // columns
    const colDefs = [];
    for (const col of children(child(ws, 'cols'), 'col')) {
      const mn = Math.max(1, parseInt(col.attrs.min, 10) || 1), mx = Math.min(MAX_COLS, parseInt(col.attrs.max, 10) || mn);
      colDefs.push({ min: mn - 1, max: mx - 1, width: col.attrs.width != null ? num(col.attrs.width, defaultColWidth) : defaultColWidth, hidden: truthy(col.attrs.hidden) });
    }
    // cells
    const sheetData = child(ws, 'sheetData');
    const cellsList = [], rowInfo = new Map(), sharedF = new Map();
    let maxR = -1, maxC = -1, prevRow = -1, noCache = 0;
    if (sheetData) {
      for (const row of sheetData.children) {
        if (typeof row === 'string' || lname(row.name) !== 'row') continue;
        let r = parseInt(row.attrs.r, 10);
        r = isFinite(r) && r >= 1 ? r - 1 : prevRow + 1;
        prevRow = r;
        if (r >= MAX_ROWS) break;
        const ra = row.attrs;
        if (ra.ht != null || ra.hidden != null) rowInfo.set(r, { ht: ra.ht != null ? num(ra.ht, null) : null, hidden: truthy(ra.hidden), custom: truthy(ra.customHeight) });
        let prevCol = -1;
        try {
          for (const c of row.children) {
            if (typeof c === 'string' || lname(c.name) !== 'c') continue;
            let col = -1;
            if (c.attrs.r) { const p = parseRef(c.attrs.r); if (p && p.c >= 0) col = p.c; }
            if (col < 0) col = prevCol + 1;
            prevCol = col;
            if (col >= MAX_COLS) continue;
            const cell = readCell(c, r, col, meta, st, sst, sharedF, ctx);
            if (!cell) continue;
            if (cell.f && cell.v === null) noCache++;
            const used = (cell.v !== null && cell.v !== '') || !!cell.f || visibleStyle(st, cell.xf);
            delete cell.xf;
            cellsList.push(r, col, cell);
            if (used) { if (r > maxR) maxR = r; if (col > maxC) maxC = col; }
          }
        } catch (e) { warn(ctx, 'Some cells in sheet "' + meta.name + '" could not be read.'); }
      }
    }
    if (noCache) warn(ctx, 'Sheet "' + meta.name + '" has ' + noCache + ' formula cell(s) without a saved result; they are shown empty.');
    // merges
    const merges = [];
    for (const mc of children(child(ws, 'mergeCells'), 'mergeCell')) {
      const g = parseRange(mc.attrs.ref);
      if (!g || (g.r0 === g.r1 && g.c0 === g.c1)) continue;
      merges.push(g);
      if (g.r1 < MAX_ROWS - 1 && g.r1 > maxR && maxR >= 0) maxR = g.r1;
      if (g.c1 < MAX_COLS - 1 && g.c1 > maxC && maxC >= 0) maxC = g.c1;
    }
    // dense rows
    let nrows = maxR + 1; const ncols = maxC + 1;
    if (nrows > 0 && ncols > 0 && nrows * ncols > ctx.maxCells) {
      nrows = Math.max(1, Math.floor(ctx.maxCells / ncols));
      warn(ctx, 'Sheet "' + meta.name + '" is very large; only the first ' + nrows + ' rows were read.');
    }
    const rows = new Array(Math.max(0, nrows));
    for (let r = 0; r < nrows; r++) rows[r] = new Array(ncols).fill(null);
    for (let k = 0; k < cellsList.length; k += 3) {
      const r = cellsList[k], c = cellsList[k + 1];
      if (r < nrows && c < ncols) rows[r][c] = cellsList[k + 2];
    }
    // hyperlinks
    const hl = child(ws, 'hyperlinks');
    if (hl && nrows) {
      let sheetRels = null;
      for (const h of children(hl, 'hyperlink')) {
        const g = parseRange(h.attrs.ref); if (!g) continue;
        let url = null; const rid = attrL(h, 'id');
        if (rid) { if (!sheetRels) sheetRels = O.rels(files, path); const rel = sheetRels.get(rid); if (rel) url = rel.target; }
        else if (h.attrs.location) url = '#' + h.attrs.location;
        if (!url) continue;
        for (let r = g.r0; r <= Math.min(g.r1, nrows - 1); r++) for (let c = g.c0; c <= Math.min(g.c1, ncols - 1); c++) if (rows[r][c]) rows[r][c].link = url;
      }
    }
    // widths and heights
    const colWidths = new Array(ncols).fill(defaultColWidth);
    for (const d of colDefs) for (let c = d.min; c <= Math.min(d.max, ncols - 1); c++) colWidths[c] = d.hidden ? 0 : d.width;
    const rowHeights = new Array(nrows).fill(zeroHeight ? 0 : null);
    rowInfo.forEach((ri, r) => { if (r < nrows) rowHeights[r] = ri.hidden ? 0 : ri.ht; });
    // heights set by hand (Excel clips the text) versus heights Excel computed for the content
    const rowCustomHeight = new Array(nrows).fill(false);
    rowInfo.forEach((ri, r) => { if (r < nrows && ri.custom && ri.ht != null) rowCustomHeight[r] = true; });
    // view, page setup, print options
    const sv = child(child(ws, 'sheetViews'), 'sheetView');
    const pane = child(sv, 'pane');
    let frozen = null;
    if (pane && /^frozen/.test(pane.attrs.state || '')) frozen = { rows: Math.round(num(pane.attrs.ySplit, 0)), cols: Math.round(num(pane.attrs.xSplit, 0)) };
    const ps = child(ws, 'pageSetup'), pa = ps ? ps.attrs : {};
    const po = child(ws, 'printOptions'), poa = po ? po.attrs : {};
    const pm = child(ws, 'pageMargins'), pma = pm ? pm.attrs : {};
    const inch = (v, d) => r4(num(v, d) * 72);
    const paperSize = pa.paperSize != null ? parseInt(pa.paperSize, 10) : null;
    let printArea = null;
    if (meta.printArea) {
      const g = parseRange(meta.printArea.split(',')[0]);
      if (g) printArea = { r0: g.r0, c0: g.c0, r1: g.r1 >= MAX_ROWS - 1 ? Math.max(0, nrows - 1) : g.r1, c1: g.c1 >= MAX_COLS - 1 ? Math.max(0, ncols - 1) : g.c1 };
    }
    let printTitles = null;
    if (meta.printTitles) {
      printTitles = { rows: null, cols: null };
      for (const part of meta.printTitles.split(',')) {
        const s = part.slice(part.lastIndexOf('!') + 1).replace(/\$/g, '');
        let m = /^(\d+):(\d+)$/.exec(s); if (m) { printTitles.rows = [+m[1] - 1, +m[2] - 1]; continue; }
        m = /^([A-Za-z]+):([A-Za-z]+)$/.exec(s); if (m) printTitles.cols = [colIndex(m[1]), colIndex(m[2])];
      }
    }
    if (child(ws, 'drawing')) warn(ctx, 'Sheet "' + meta.name + '" contains charts or pictures that are not converted.');
    const dimEl = child(ws, 'dimension');
    return finishSheet({
      name: meta.name, state: meta.state, hidden: meta.hidden, kind: 'worksheet', rows, colWidths, rowHeights, rowCustomHeight,
      defaultRowHeight, defaultColWidth, merges, frozen,
      showGridLines: !(sv && sv.attrs.showGridLines != null && !truthy(sv.attrs.showGridLines)),
      rightToLeft: truthy(sv && sv.attrs.rightToLeft),
      printGridLines: truthy(poa.gridLines), centerHorizontally: truthy(poa.horizontalCentered), centerVertically: truthy(poa.verticalCentered),
      orientation: pa.orientation === 'landscape' ? 'landscape' : 'portrait',
      fitToPage, fitToWidth: fitToPage ? (pa.fitToWidth != null ? parseInt(pa.fitToWidth, 10) || 0 : 1) : null,
      fitToHeight: fitToPage ? (pa.fitToHeight != null ? parseInt(pa.fitToHeight, 10) || 0 : 1) : null,
      scale: pa.scale != null ? Math.max(10, Math.min(400, parseInt(pa.scale, 10) || 100)) : 100,
      paperSize, paper: paperSize && PAPER[paperSize] ? { width: PAPER[paperSize][0], height: PAPER[paperSize][1] } : null,
      margins: { left: inch(pma.left, 0.7), right: inch(pma.right, 0.7), top: inch(pma.top, 0.75), bottom: inch(pma.bottom, 0.75), header: inch(pma.header, 0.3), footer: inch(pma.footer, 0.3) },
      printArea, printTitles, hasDrawings: !!child(ws, 'drawing'), dimension: dimEl ? parseRange(dimEl.attrs.ref) : null,
    });
  }

  function readCell(c, r, col, meta, st, sst, sharedF, ctx) {
    const a = c.attrs;
    let xf = a.s != null ? parseInt(a.s, 10) || 0 : 0;
    if (xf < 0 || xf >= st.xfs.length) xf = 0;
    let vEl = null, fEl = null, isEl = null;
    for (const k of c.children) {
      if (typeof k === 'string') continue;
      const ln = lname(k.name);
      if (ln === 'v') vEl = k; else if (ln === 'f') fEl = k; else if (ln === 'is') isEl = k;
    }
    const t = a.t || 'n';
    const vt = vEl ? textOf(vEl) : null;
    let v = null, type = 'n';
    switch (t) {
      case 's': {
        type = 's';
        if (vt != null && vt !== '') { const i = parseInt(vt, 10); v = sst[i]; if (v === undefined) { v = null; warn(ctx, 'Some text cells refer to missing shared strings.'); } }
        break;
      }
      case 'str': type = 's'; v = vt != null ? unescX(vt) : (fEl ? null : ''); break;
      case 'inlineStr': type = 's'; v = isEl ? richText(isEl) : (vt != null ? unescX(vt) : ''); break;
      case 'b': type = 'b'; v = vt != null && vt !== '' ? (vt === '1' || vt.toLowerCase() === 'true') : null; break;
      case 'e': type = 'e'; v = vt != null && vt !== '' ? vt : null; break;
      case 'd': { type = 'd'; const s = isoToSerial(vt, meta.date1904); v = isNaN(s) ? (vt || null) : s; if (typeof v === 'string') type = 's'; break; }
      default: { if (vt != null && vt.trim() !== '') { const n = Number(vt); v = isFinite(n) ? n : null; } }
    }
    let f = null;
    if (fEl) {
      f = textOf(fEl);
      const si = fEl.attrs.si;
      if (fEl.attrs.t === 'shared' && si != null) {
        if (f) sharedF.set(si, { f, r, c: col });
        else { const m = sharedF.get(si); f = m ? shiftFormula(m.f, r - m.r, col - m.c) : ''; }
      }
    }
    if (v === null && !f && !xf) return null;
    const numFmt = numFmtCode(st, (st.xfs[xf] || st.xfs[0]).numFmtId);
    let text = '', color = null;
    if (v !== null) {
      if (type === 'n' || type === 'd') {
        if (type === 'n' && isDateFormat(numFmt)) type = 'd';
        const res = formatValueEx(v, type === 'd' && /^\s*general\s*$/i.test(numFmt) ? (v % 1 ? 'yyyy-mm-dd hh:mm:ss' : 'yyyy-mm-dd') : numFmt, meta.date1904);
        text = res.text; color = res.color;
      } else if (type === 's') { const res = formatValueEx(v, numFmt, meta.date1904); text = res.text; color = res.color; }
      else if (type === 'b') text = v ? 'TRUE' : 'FALSE';
      else text = String(v);
    }
    const kind = type === 'n' || type === 'd' ? K_NUM : (type === 'b' || type === 'e') ? K_CENTER : K_TEXT;
    const cell = { v, t: type, text, style: styleFor(st, xf, kind), xf };
    if (f) cell.f = f;
    if (color) cell.color = color;
    return cell;
  }

  // ---------- writer ----------
  const esc = (s) => BTO().esc(s);
  function xmlText(s) {
    // XML-escape and encode control characters the way Excel does (_xHHHH_)
    s = String(s).replace(/_x([0-9A-Fa-f]{4})_/g, '_x005F_x$1_');
    s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, (ch) => '_x' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') + '_');
    return esc(s);
  }
  function tEl(s) { return /^\s|\s$|[\n\r\t]/.test(s) ? '<t xml:space="preserve">' + xmlText(s) + '</t>' : '<t>' + xmlText(s) + '</t>'; }
  function colorHex(c) {
    if (c == null || c === false) return null;
    if (typeof c === 'string') { const h = c.replace(/^#/, ''); return /^[0-9a-fA-F]{6}$/.test(h) ? h.toUpperCase() : /^[0-9a-fA-F]{8}$/.test(h) ? h.slice(2).toUpperCase() : null; }
    if (Array.isArray(c) && c.length >= 3) {
      const big = c[0] > 1 || c[1] > 1 || c[2] > 1;
      return c.slice(0, 3).map((v) => Math.max(0, Math.min(255, Math.round(big ? +v || 0 : (+v || 0) * 255))).toString(16).padStart(2, '0')).join('').toUpperCase();
    }
    return null;
  }
  const BUILTIN_IDS = { 'General': 0, '0': 1, '0.00': 2, '#,##0': 3, '#,##0.00': 4, '0%': 9, '0.00%': 10, '0.00E+00': 11, '# ?/?': 12, '# ??/??': 13, '@': 49 };
  const BORDER_STYLES = new Set(['thin', 'medium', 'thick', 'dashed', 'dotted', 'double', 'hair', 'mediumDashed', 'dashDot', 'mediumDashDot', 'dashDotDot', 'mediumDashDotDot', 'slantDashDot']);

  function makeStyleRegistry() {
    const reg = {
      fonts: ['<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>'], fontMap: new Map(),
      fills: ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'], fillMap: new Map(),
      borders: ['<border><left/><right/><top/><bottom/><diagonal/></border>'], borderMap: new Map(),
      numFmts: [], numFmtMap: new Map(), xfs: ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'], xfMap: new Map(),
    };
    const intern = (list, map, key, xml) => { let i = map.get(key); if (i == null) { i = list.length; list.push(xml); map.set(key, i); } return i; };
    reg.numFmt = (f) => {
      if (f == null || f === '') return 0;
      if (typeof f === 'number') return f >= 0 && f < 164 ? Math.floor(f) : 0;
      if (BUILTIN_IDS[f] != null) return BUILTIN_IDS[f];
      let id = reg.numFmtMap.get(f);
      if (id == null) { id = 164 + reg.numFmts.length; reg.numFmts.push('<numFmt numFmtId="' + id + '" formatCode="' + esc(f) + '"/>'); reg.numFmtMap.set(f, id); }
      return id;
    };
    reg.font = (p) => {
      const color = colorHex(p.color), size = +p.size > 0 ? Math.min(409, +p.size) : 11, name = p.font ? String(p.font) : 'Calibri';
      if (!p.bold && !p.italic && !p.underline && !p.strike && !color && size === 11 && name === 'Calibri') return 0;
      const xml = '<font>' + (p.bold ? '<b/>' : '') + (p.italic ? '<i/>' : '') + (p.strike ? '<strike/>' : '') + (p.underline ? '<u/>' : '') +
        '<sz val="' + size + '"/>' + (color ? '<color rgb="FF' + color + '"/>' : '') + '<name val="' + esc(name) + '"/><family val="2"/></font>';
      return intern(reg.fonts, reg.fontMap, xml, xml);
    };
    reg.fill = (c) => {
      const h = colorHex(c); if (!h) return 0;
      const xml = '<fill><patternFill patternType="solid"><fgColor rgb="FF' + h + '"/><bgColor indexed="64"/></patternFill></fill>';
      return intern(reg.fills, reg.fillMap, xml, xml);
    };
    reg.border = (b) => {
      if (!b) return 0;
      const side = (x) => {
        if (!x) return null;
        if (x === true) return { style: 'thin', color: '000000' };
        if (typeof x === 'string') return BORDER_STYLES.has(x) ? { style: x, color: '000000' } : null;
        const s = BORDER_STYLES.has(x.style) ? x.style : 'thin';
        return { style: s, color: colorHex(x.color) || '000000' };
      };
      let sides;
      if (b === true || typeof b === 'string' || (typeof b === 'object' && (b.style || b.color) && !b.top && !b.left && !b.right && !b.bottom)) { const s = side(b); sides = { left: s, right: s, top: s, bottom: s }; }
      else sides = { left: side(b.left), right: side(b.right), top: side(b.top), bottom: side(b.bottom) };
      if (!sides.left && !sides.right && !sides.top && !sides.bottom) return 0;
      const el = (n) => (sides[n] ? '<' + n + ' style="' + sides[n].style + '"><color rgb="FF' + sides[n].color + '"/></' + n + '>' : '<' + n + '/>');
      const xml = '<border>' + el('left') + el('right') + el('top') + el('bottom') + '<diagonal/></border>';
      return intern(reg.borders, reg.borderMap, xml, xml);
    };
    reg.xf = (p, numFmt) => {
      p = p || {};
      const fontId = reg.font(p), fillId = reg.fill(p.fill), borderId = reg.border(p.border), numFmtId = reg.numFmt(numFmt);
      const H = { left: 'left', center: 'center', centre: 'center', right: 'right', justify: 'justify' }[p.align] || null;
      const V = { top: 'top', middle: 'center', center: 'center', bottom: null }[p.vAlign] || null;
      const indent = +p.indent > 0 ? Math.min(250, Math.floor(+p.indent)) : 0;
      const al = H || V || p.wrap || indent ? '<alignment' + (H ? ' horizontal="' + H + '"' : '') + (V ? ' vertical="' + V + '"' : '') + (p.wrap ? ' wrapText="1"' : '') + (indent ? ' indent="' + indent + '"' : '') + '/>' : '';
      if (!fontId && !fillId && !borderId && !numFmtId && !al) return 0;
      const xml = '<xf numFmtId="' + numFmtId + '" fontId="' + fontId + '" fillId="' + fillId + '" borderId="' + borderId + '" xfId="0"' +
        (numFmtId ? ' applyNumberFormat="1"' : '') + (fontId ? ' applyFont="1"' : '') + (fillId ? ' applyFill="1"' : '') + (borderId ? ' applyBorder="1"' : '') +
        (al ? ' applyAlignment="1">' + al + '</xf>' : '/>');
      return intern(reg.xfs, reg.xfMap, xml, xml);
    };
    reg.xml = () => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      (reg.numFmts.length ? '<numFmts count="' + reg.numFmts.length + '">' + reg.numFmts.join('') + '</numFmts>' : '') +
      '<fonts count="' + reg.fonts.length + '">' + reg.fonts.join('') + '</fonts>' +
      '<fills count="' + reg.fills.length + '">' + reg.fills.join('') + '</fills>' +
      '<borders count="' + reg.borders.length + '">' + reg.borders.join('') + '</borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="' + reg.xfs.length + '">' + reg.xfs.join('') + '</cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '<dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>';
    return reg;
  }

  function sanitizeSheetNames(names) {
    const used = new Set();
    return names.map((n, i) => {
      let s = String(n == null ? '' : n).replace(/[[\]:*?/\\\u0000-\u001F]/g, '_').replace(/^'+|'+$/g, '').trim();
      if (!s) s = 'Sheet' + (i + 1);
      if (s.toLowerCase() === 'history') s = 'History_';
      const cut = (x, len) => { const a = Array.from(x); return a.length > len ? a.slice(0, len).join('').replace(/'+$/, '') : x; };
      s = cut(s, 31);
      let cand = s, k = 2;
      while (used.has(cand.toLowerCase())) { const suf = ' (' + k++ + ')'; cand = cut(s, 31 - suf.length) + suf; }
      used.add(cand.toLowerCase());
      return cand;
    });
  }
  function toRange(m) {
    if (!m) return null;
    if (typeof m === 'string') return parseRange(m);
    const r0 = Math.floor(+m.r0), c0 = Math.floor(+m.c0), r1 = Math.floor(+m.r1), c1 = Math.floor(+m.c1);
    if (![r0, c0, r1, c1].every((v) => isFinite(v) && v >= 0)) return null;
    return { r0: Math.min(r0, r1), c0: Math.min(c0, c1), r1: Math.min(MAX_ROWS - 1, Math.max(r0, r1)), c1: Math.min(MAX_COLS - 1, Math.max(c0, c1)) };
  }
  function rangeRef(g) { return colName(g.c0) + (g.r0 + 1) + (g.r0 === g.r1 && g.c0 === g.c1 ? '' : ':' + colName(g.c1) + (g.r1 + 1)); }
  function numXml(v) { return String(v); }

  function sheetXml(sh, index, isActive, reg, sst, date1904, flags) {
    const rows = Array.isArray(sh.rows) ? sh.rows : [];
    const out = []; let maxR = -1, maxC = -1;
    const nR = Math.min(rows.length, MAX_ROWS);
    const heights = Array.isArray(sh.rowHeights) ? sh.rowHeights : [];
    for (let r = 0; r < nR; r++) {
      const row = rows[r];
      const cells = [];
      if (Array.isArray(row)) {
        const nC = Math.min(row.length, MAX_COLS);
        for (let c = 0; c < nC; c++) {
          const x = cellXml(row[c], r, c, reg, sst, date1904, flags);
          if (x) { cells.push(x); if (c > maxC) maxC = c; }
        }
      }
      const ht = +heights[r];
      if (cells.length || ht > 0) {
        out.push('<row r="' + (r + 1) + '"' + (ht > 0 ? ' ht="' + Math.min(409, ht) + '" customHeight="1"' : '') + (cells.length ? '>' + cells.join('') + '</row>' : '/>'));
        if (r > maxR) maxR = r;
      }
    }
    // Excel rejects a file whose merged ranges overlap: keep the first of any overlapping ones
    const merges = [], byRow = new Map(), tall = [];
    const hits = (g, o) => !(g.r1 < o.r0 || o.r1 < g.r0 || g.c1 < o.c0 || o.c1 < g.c0);
    for (const g of (Array.isArray(sh.merges) ? sh.merges : []).map(toRange)) {
      if (!g || (g.r0 === g.r1 && g.c0 === g.c1)) continue;
      const isTall = g.r1 - g.r0 > 256;
      let clash = tall.some((o) => hits(g, o));
      if (!clash && isTall) clash = merges.some((o) => hits(g, o));
      for (let r = g.r0; !clash && !isTall && r <= g.r1; r++) { const l = byRow.get(r); if (l && l.some((o) => hits(g, o))) clash = true; }
      if (clash) continue;
      merges.push(g);
      if (isTall) tall.push(g);
      else for (let r = g.r0; r <= g.r1; r++) { const l = byRow.get(r); if (l) l.push(g); else byRow.set(r, [g]); }
    }
    const widths = Array.isArray(sh.colWidths) ? sh.colWidths : [];
    const cols = [];
    for (let c = 0; c < Math.min(widths.length, MAX_COLS); c++) {
      const w = +widths[c];
      if (w > 0) cols.push('<col min="' + (c + 1) + '" max="' + (c + 1) + '" width="' + Math.min(255, Math.round(w * 256) / 256) + '" customWidth="1"/>');
    }
    const freeze = !!sh.freezeHeader;
    const view = '<sheetViews><sheetView' + (isActive ? ' tabSelected="1"' : '') + ' workbookViewId="0">' +
      (freeze ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' : '') + '</sheetView></sheetViews>';
    for (const g of merges) { if (g.r1 > maxR) maxR = g.r1; if (g.c1 > maxC) maxC = g.c1; }
    const dim = maxR >= 0 && maxC >= 0 ? 'A1:' + colName(maxC) + (maxR + 1) : 'A1';
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<dimension ref="' + dim + '"/>' + view + '<sheetFormatPr defaultRowHeight="15"/>' +
      (cols.length ? '<cols>' + cols.join('') + '</cols>' : '') +
      (out.length ? '<sheetData>' + out.join('') + '</sheetData>' : '<sheetData/>') +
      (merges.length ? '<mergeCells count="' + merges.length + '">' + merges.map((g) => '<mergeCell ref="' + rangeRef(g) + '"/>').join('') + '</mergeCells>' : '') +
      '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>';
  }
  function cellXml(x, r, c, reg, sst, date1904, flags) {
    if (x == null) return '';
    let v = x, props = null;
    if (typeof x === 'object' && !(x instanceof Date)) { props = x; v = x.v !== undefined ? x.v : (x.value !== undefined ? x.value : null); }
    let numFmt = props && props.numFmt != null ? props.numFmt : null;
    let t = null, val = null;
    const f = props && props.f ? String(props.f).replace(/^=/, '') : null;
    if (v instanceof Date) {
      const s = dateToSerial(v, date1904);
      if (isFinite(s) && s >= 0) { val = numXml(s); if (numFmt == null) numFmt = s % 1 ? 22 : 14; }
    } else if (typeof v === 'number') {
      if (isFinite(v)) val = numXml(v); else { t = 'e'; val = '#NUM!'; }
    } else if (typeof v === 'boolean') { t = 'b'; val = v ? '1' : '0'; }
    else if (v != null && v !== '') {
      let s = String(v); if (s.length > 32767) s = s.slice(0, 32767);
      if (f) { t = 'str'; val = s; } else { t = 's'; val = String(sst.add(s)); }
    }
    const sIdx = reg.xf(props, numFmt);
    if (val == null && !f && !sIdx) return '';
    if (f) flags.formulas = true;
    return '<c r="' + colName(c) + (r + 1) + '"' + (sIdx ? ' s="' + sIdx + '"' : '') + (t ? ' t="' + t + '"' : '') + '>' +
      (f ? '<f>' + esc(f) + '</f>' : '') + (val != null ? '<v>' + (t === 'str' ? xmlText(val) : esc(val)) + '</v>' : '') + '</c>';
  }

  async function write(model) {
    const O = BTO();
    model = model || {};
    const sheetsIn = Array.isArray(model.sheets) && model.sheets.length ? model.sheets : [{ name: 'Sheet1', rows: [] }];
    const date1904 = !!model.date1904;
    const reg = makeStyleRegistry();
    const sst = { map: new Map(), list: [], refs: 0, add(s) { this.refs++; let i = this.map.get(s); if (i == null) { i = this.list.length; this.list.push(s); this.map.set(s, i); } return i; } };
    const names = sanitizeSheetNames(sheetsIn.map((s) => s && s.name));
    const hidden = sheetsIn.map((s) => !!(s && s.hidden));
    if (hidden.every(Boolean)) hidden[0] = false;
    const active = hidden.indexOf(false);
    const flags = { formulas: false };
    const sheetParts = sheetsIn.map((s, i) => sheetXml(s || {}, i, i === active, reg, sst, date1904, flags));
    const files = [];
    const ct = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>',
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'];
    const wbRels = [];
    sheetParts.forEach((x, i) => {
      ct.push('<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>');
      wbRels.push('<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>');
      files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: x });
    });
    const n = sheetParts.length;
    ct.push('<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>');
    wbRels.push('<Relationship Id="rId' + (n + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>');
    if (sst.list.length) {
      ct.push('<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>');
      wbRels.push('<Relationship Id="rId' + (n + 2) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>');
      files.push({ name: 'xl/sharedStrings.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="' + sst.refs + '" uniqueCount="' + sst.list.length + '">' + sst.list.map((s) => '<si>' + tEl(s) + '</si>').join('') + '</sst>' });
    }
    ct.push('<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
      '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>');
    const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const workbook = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<workbookPr' + (date1904 ? ' date1904="1"' : '') + '/><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="16384" windowHeight="8192"' + (active > 0 ? ' activeTab="' + active + '"' : '') + '/></bookViews><sheets>' +
      names.map((nm, i) => '<sheet name="' + esc(nm) + '" sheetId="' + (i + 1) + '"' + (hidden[i] ? ' state="hidden"' : '') + ' r:id="rId' + (i + 1) + '"/>').join('') +
      '</sheets><calcPr calcId="191029"' + (flags.formulas ? ' fullCalcOnLoad="1"' : '') + '/></workbook>';
    files.unshift(
      { name: '[Content_Types].xml', data: ct.join('') },
      { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
        '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>' },
      { name: 'docProps/core.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
        (model.title ? '<dc:title>' + esc(model.title) + '</dc:title>' : '') + '<dc:creator>BlueTEXT.in</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">' + now + '</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">' + now + '</dcterms:modified></cp:coreProperties>' },
      { name: 'docProps/app.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>BlueTEXT.in</Application><DocSecurity>0</DocSecurity><ScaleCrop>false</ScaleCrop>' +
        '<TitlesOfParts><vt:vector size="' + n + '" baseType="lpstr">' + names.map((nm) => '<vt:lpstr>' + esc(nm) + '</vt:lpstr>').join('') + '</vt:vector></TitlesOfParts></Properties>' },
      { name: 'xl/workbook.xml', data: workbook },
      { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + wbRels.join('') + '</Relationships>' },
      { name: 'xl/styles.xml', data: reg.xml() });
    return O.zip(files, { compress: true });
  }

  const BTXlsx = {
    read, write, formatValue, formatValueEx, parseCsv, detectDelimiter, toCsv,
    colName, colIndex, parseRef, parseRange, isDateFormat, dateToSerial, serialToDate, BUILTIN_FORMATS,
    _internal: { fmtGeneral, decimalParts, shiftFormula, tintColor, sanitizeSheetNames, widthToPt },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = BTXlsx;
  if (root) root.BTXlsx = BTXlsx;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
