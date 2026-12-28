/*
 * conv-pdf2xlsx.js - BTConvPdfXlsx: turn the text of a PDF into spreadsheet tables (XLSX + CSV), in the browser.
 * Plain ES2020, no modules, no dependencies of its own. Needs BTRender (pdf-render.js) and BTXlsx (office-xlsx.js),
 * resolved at call time. Exposes window.BTConvPdfXlsx (and module.exports under Node).
 *
 * API
 *   await BTConvPdfXlsx.convert(doc (BTPdf document), {
 *       sheets: 'per-page' (default, one sheet per page with text) | 'single' (everything in one sheet),
 *       numbers: true      convert numbers (1,234.50 / 1.234,50 / $12 / 15% / (3.00)) and unambiguous dates to real cells,
 *       decimal: 'auto' | 'dot' | 'comma'   decimal mark of the numbers in the PDF ('auto' looks at all numbers),
 *       mergeWrapped: true   fold lines of a wrapped cell back into one cell,
 *       pages: number[]    0-based page indexes to convert (default all),
 *       onProgress(done, total),  yieldFn(): Promise (awaited between pages),  isCancelled(): boolean (throws code 'CANCELLED') })
 *     -> {bytes: Uint8Array (xlsx), csv: string, tables: Table[], stats}
 *     Table = {page (1-based), kind: 'table'|'text', rows: string[][] (text as shown in the PDF),
 *              cells: (number|string|null)[][] (what goes to the sheet; dates as 'yyyy-mm-dd'), header: number (leading header rows),
 *              columns: number}
 *     stats = {pages, pagesWithText, emptyPages, tables, textRows, rows, cells, numbers, dates, headers, rotatedSkipped,
 *              repeatedHeaders, decimal: 'dot'|'comma', warnings: string[]}
 *     Throws err.code 'NO_TEXT' when no page has selectable text (scanned PDF), 'CANCELLED' when isCancelled() says so.
 *
 *   BTConvPdfXlsx.analyzePage(items, pageWidth, opts?) -> {segments, rotatedSkipped}      (pure; items as BTRender.getTextContent)
 *       segment = {kind: 'table'|'text', rows: Cell[][] (Cell = {text, x0, x1, bold, size}|null), lanes: number[]}
 *   BTConvPdfXlsx.parseNumber(text, decimal = 'dot') -> {v, numFmt, csv} | null
 *   BTConvPdfXlsx.parseDate(text) -> {date: Date, iso} | null       (only unambiguous dates)
 *   BTConvPdfXlsx.detectDecimal(strings) -> 'dot' | 'comma'
 *
 * How it works: text runs become rows (same baseline), neighbouring runs in a row become cells, rows with two or more
 * cells form table blocks; inside a block the empty vertical lanes (x ranges no cell covers) separate the columns.
 * Everything else is kept as plain text rows. It is a heuristic: it works best on PDFs made from spreadsheets and reports.
 */
(function (root) {
  'use strict';

  const RND = () => (root && root.BTRender) || require('./pdf-render.js');
  const XL = () => (root && root.BTXlsx) || require('./office-xlsx.js');

  // ---------- numbers and dates ----------
  const CUR_RE = /^(?:US|CA|AU|NZ|HK|SG|R|A|C|S)?[$€£¥₹₩₽₺₫₪₦฿₱]/;
  const CUR_END_RE = /[$€£¥₹₩₽₺₫₪₦฿₱]$/;
  const MONTHS = { jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12 };

  function validGroups(int, sep) {
    const g = int.split(sep);
    if (g.length < 2) return true;
    if (!/^\d{1,3}$/.test(g[0]) || g.slice(1).some((x) => !/^\d+$/.test(x))) return false;
    const rest = g.slice(1);
    if (rest.every((x) => x.length === 3)) return true;
    // Indian grouping 12,34,567
    return sep === ',' && g[0].length <= 2 && rest.slice(0, -1).every((x) => x.length === 2) && rest[rest.length - 1].length === 3;
  }

  // body: digits with . , and thin/normal spaces or apostrophes. Returns {n, dec (fraction digits), grouped} or null.
  function parseBody(body, decimal) {
    if (!/^\d[\d.,\u00a0\u202f' ]*$/.test(body) || /[.,]$/.test(body)) return null;
    let grouped = false;
    if (/[\u00a0\u202f' ]/.test(body)) {
      const m = /^(\d{1,3}(?:[\u00a0\u202f' ]\d{3})+)([.,]\d+)?$/.exec(body);
      if (!m) return null;
      grouped = true;
      body = m[1].replace(/[\u00a0\u202f' ]/g, '') + (m[2] || '');
    }
    const hasDot = body.indexOf('.') >= 0, hasComma = body.indexOf(',') >= 0;
    let decChar = null, intPart = body, frac = '';
    const dc = decimal === 'comma' ? ',' : '.';
    if (hasDot && hasComma) {
      decChar = body.lastIndexOf('.') > body.lastIndexOf(',') ? '.' : ',';
    } else if (hasDot || hasComma) {
      const c = hasDot ? '.' : ',';
      const parts = body.split(c);
      if (parts.length > 2) decChar = null;
      else {
        const after = parts[1], before = parts[0];
        if (grouped) decChar = c;
        else if (after.length !== 3) decChar = c;
        else if (c === dc || /^0/.test(before) || before.length > 3) decChar = c;
        else decChar = null;
      }
      if (decChar === null) {
        if (!validGroups(body, c)) return null;
        grouped = true; intPart = body.split(c).join('');
        return finish(intPart, '', grouped);
      }
    }
    if (decChar) {
      const other = decChar === '.' ? ',' : '.';
      const k = body.split(decChar);
      if (k.length !== 2) return null;
      intPart = k[0]; frac = k[1];
      if (intPart.indexOf(other) >= 0) { if (!validGroups(intPart, other)) return null; grouped = true; intPart = intPart.split(other).join(''); }
      if (frac.indexOf(other) >= 0 || !frac.length) return null;
    }
    return finish(intPart, frac, grouped);
  }
  function finish(intPart, frac, grouped) {
    if (!/^\d+$/.test(intPart) || (frac && !/^\d+$/.test(frac))) return null;
    if (intPart.length > 15 || intPart.length + frac.length > 17) return null;
    if (intPart.length > 1 && intPart[0] === '0') return null;
    return { n: Number(intPart + (frac ? '.' + frac : '')), dec: frac.length, grouped, plain: !frac && !grouped };
  }

  function parseNumber(text, decimal) {
    if (typeof text !== 'string') return null;
    let s = text.trim().replace(/[\u2212\u2012\u2013]/g, '-');
    if (!s || s.length > 40 || !/\d/.test(s)) return null;
    let neg = false, paren = false, pct = false, sym = '', symAfter = false, symSpace = false;
    if (/^\(.*\)$/.test(s)) { paren = true; neg = true; s = s.slice(1, -1).trim(); }
    if (s[0] === '-') { neg = true; s = s.slice(1).trim(); } else if (s[0] === '+') s = s.slice(1).trim();
    if (/-$/.test(s) && !neg) { neg = true; s = s.slice(0, -1).trim(); }
    let m = CUR_RE.exec(s);
    if (m) { sym = m[0]; s = s.slice(sym.length); symSpace = /^\s/.test(s); s = s.trim(); }
    else if (CUR_END_RE.test(s)) { sym = s[s.length - 1]; symAfter = true; s = s.slice(0, -1); symSpace = /\s$/.test(s); s = s.trim(); }
    if (s[0] === '-' && !neg) { neg = true; s = s.slice(1).trim(); }
    if (/%$/.test(s)) { pct = true; s = s.slice(0, -1).trim(); }
    if (/^\(.*\)$/.test(s) && !paren) { paren = true; neg = true; s = s.slice(1, -1).trim(); }
    const b = parseBody(s, decimal || 'dot');
    if (!b) return null;
    if (b.plain && !sym && !pct && s.length >= 10) return null; // phone numbers, account numbers, ids
    let v = neg ? -b.n : b.n;
    const base = (b.grouped ? '#,##0' : '0') + (b.dec ? '.' + '0'.repeat(b.dec) : '');
    let fmt = base;
    if (pct) { v = Number((v / 100).toPrecision(14)); fmt = base + '%'; }
    if (sym) fmt = symAfter ? base + '"' + (symSpace ? ' ' : '') + sym + '"' : '"' + sym + (symSpace ? ' ' : '') + '"' + base;
    if (paren) fmt = fmt + ';(' + fmt + ')';
    const csv = (neg ? '-' : '') + (pct ? b.n.toFixed(b.dec) + '%' : String(b.n));
    return { v, numFmt: fmt, csv };
  }

  function mkDate(y, m, d) {
    if (m < 1 || m > 12 || d < 1 || y < 1900 || y > 2200) return null;
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
    const p = (n, w) => String(n).padStart(w, '0');
    return { date: dt, iso: p(y, 4) + '-' + p(m, 2) + '-' + p(d, 2) };
  }
  function parseDate(text) {
    const s = String(text || '').trim();
    if (!s || s.length > 30) return null;
    let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
    if (m) return mkDate(+m[1], +m[2], +m[3]);
    m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
    if (m) {
      const a = +m[1], b = +m[2], y = +m[3];
      if (a === b) return mkDate(y, b, a);
      if (a > 12 && b <= 12) return mkDate(y, b, a);
      if (b > 12 && a <= 12) return mkDate(y, a, b);
      return null; // 03/04/2024 could be 3 April or March 4
    }
    m = /^(\d{1,2})(?:st|nd|rd|th)?[ -]([A-Za-z]{3,9})\.?,?[ -](\d{4})$/.exec(s);
    if (m && MONTHS[m[2].toLowerCase()]) return mkDate(+m[3], MONTHS[m[2].toLowerCase()], +m[1]);
    m = /^([A-Za-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/.exec(s);
    if (m && MONTHS[m[1].toLowerCase()]) return mkDate(+m[3], MONTHS[m[1].toLowerCase()], +m[2]);
    return null;
  }

  function detectDecimal(strings) {
    let comma = 0, dot = 0;
    for (const raw of strings) {
      const s = String(raw).trim().replace(/^[(\-+]+|[)%\-]+$/g, '').replace(CUR_RE, '').replace(CUR_END_RE, '').trim();
      if (!/^\d/.test(s) || s.length > 30) continue;
      if (/^\d{1,3}(?:[. \u00a0\u202f]\d{3})+,\d+$/.test(s)) comma += 3;
      else if (/^\d{1,3}(?:[, \u00a0\u202f]\d{3})+\.\d+$/.test(s)) dot += 3;
      else if (/^\d{1,3}(?:\.\d{3}){2,}$/.test(s)) comma += 2;
      else if (/^\d{1,3}(?:,\d{3}){2,}$/.test(s)) dot += 2;
      else if (/^\d+,(?:\d{1,2}|\d{4,})$/.test(s)) comma += 1;
      else if (/^\d+\.(?:\d{1,2}|\d{4,})$/.test(s)) dot += 1;
    }
    return comma > dot ? 'comma' : 'dot';
  }

  // ---------- page analysis ----------
  const SPLIT_GAP = 0.5; // em: text runs further apart than this become separate cells
  const isNum = (x) => typeof x === 'number' && isFinite(x);
  const median = (a) => { if (!a.length) return 10; const b = a.slice().sort((p, q) => p - q); return b[b.length >> 1]; };

  function groupRows(items) {
    // chain runs with (nearly) the same baseline; mirrors BTRender.groupLines
    const recs = items.slice().sort((p, q) => p.y - q.y || p.x - q.x);
    const rows = [];
    let cur = null;
    for (const it of recs) {
      const h = it.height > 0 ? it.height : (it.fontSize > 0 ? it.fontSize : 10), n = it.str.length || 1;
      if (cur && Math.abs(it.y - cur.y) <= 0.6 * Math.min(cur.h, h)) {
        cur.items.push(it); cur.y = (cur.y * cur.n + it.y * n) / (cur.n + n); cur.n += n;
        if (n > cur.bestN) { cur.bestN = n; cur.h = h; }
      } else { cur = { y: it.y, h, n, bestN: n, items: [it] }; rows.push(cur); }
    }
    return rows;
  }

  function splitNumericRun(it) {
    // "1,200.00 3,400.00" inside one run (columns closer than ~1.5 em): split into separate cells
    const str = it.str, toks = [], re = /\S+/g;
    let m;
    while ((m = re.exec(str))) toks.push({ s: m[0], i: m.index });
    if (toks.length < 2 || toks.length > 12) return [it];
    for (const t of toks) if (!parseNumber(t.s, 'dot') && !parseNumber(t.s, 'comma')) return [it];
    // "1 234 567" is one number written with spaces, not three
    if (/^\d{1,3}(?: \d{3})+(?:[.,]\d+)?$/.test(str.trim())) return [it];
    const w = it.width > 0 ? it.width : str.length * (it.fontSize || 10) * 0.5;
    // character widths of a typical sans font (em/1000) to place the pieces
    const cw = (c) => (/[0-9]/.test(c) ? 556 : c === '.' || c === ',' || c === ' ' || c === ':' ? 278 : c === '%' ? 889 : c === '(' || c === ')' || c === '-' ? 333 : 556);
    const pre = [0];
    for (let i = 0; i < str.length; i++) pre.push(pre[i] + cw(str[i]));
    const tot = pre[str.length] || 1;
    return toks.map((t, k) => Object.assign({}, it, { _sp: k > 0, str: t.s, x: it.x + w * pre[t.i] / tot, width: w * (pre[t.i + t.s.length] - pre[t.i]) / tot }));
  }

  function buildCells(row) {
    const its = row.items.slice().sort((p, q) => p.x - q.x);
    const cells = [];
    let cur = null;
    for (const it0 of its) {
      for (const it of splitNumericRun(it0)) {
        const w = it.width > 0 ? it.width : it.str.length * (it.fontSize || 10) * 0.5;
        const size = it.fontSize > 0 ? it.fontSize : (it.height || 10);
        if (cur && it.x - cur.x1 <= SPLIT_GAP * Math.max(cur.size, size) && !it._sp) {
          const gap = it.x - cur.x1;
          if (gap > 0.15 * Math.min(cur.size, size) && !/\s$/.test(cur.text) && !/^\s/.test(it.str)) cur.text += ' ';
          cur.text += it.str; cur.x1 = Math.max(cur.x1, it.x + w);
          cur.bold = cur.bold && !!it.bold; cur.size = Math.max(cur.size, size);
        } else {
          cur = { text: it.str, x0: it.x, x1: it.x + w, bold: !!it.bold, size, split: false };
          cells.push(cur);
        }
      }
    }
    const out = [];
    for (const c of cells) { c.text = c.text.replace(/\s+/g, ' ').trim(); if (c.text) out.push({ text: c.text, x0: c.x0, x1: c.x1, bold: c.bold, size: c.size }); }
    return out;
  }

  // x ranges (lanes) not covered by the cells of (almost) all rows
  function findLanes(rows, medH) {
    const n = rows.length;
    const tol = n >= 5 ? Math.max(1, Math.floor(n * 0.1)) : 0;
    const ev = [];
    let lo = Infinity, hi = -Infinity;
    for (const r of rows) for (const c of r) {
      ev.push([c.x0, 1], [c.x1, -1]);
      if (c.x0 < lo) lo = c.x0; if (c.x1 > hi) hi = c.x1;
    }
    ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]); // closings first at the same x: touching cells leave no lane
    const minLane = n >= 3 ? Math.max(1.5, 0.2 * medH) : (n === 2 ? 0.25 * medH : 1.2 * medH);
    const lanes = [];
    let cov = 0, start = null;
    for (let i = 0; i < ev.length; i++) {
      const x = ev[i][0];
      cov += ev[i][1];
      let j = i;
      while (j + 1 < ev.length && ev[j + 1][0] === x) { j++; cov += ev[j][1]; }
      i = j;
      if (cov <= tol && x > lo && x < hi) { if (start === null) start = x; }
      else if (start !== null) {
        if (x < hi && x - start >= minLane) lanes.push((start + x) / 2);
        start = null;
      }
    }
    return lanes;
  }

  // A cell that wrapped onto a second line leaves a row with text in columns the row above also fills,
  // closer to it than the usual row spacing of the table: fold such rows into the row above.
  function mergeWrapped(grid, ys) {
    if (grid.length < 4) return grid;
    const gaps = [];
    for (let i = 1; i < ys.length; i++) gaps.push(ys[i] - ys[i - 1]);
    const pitch = median(gaps);
    const out = [], oy = [];
    for (let i = 0; i < grid.length; i++) {
      const row = grid[i], prev = out[out.length - 1];
      const filled = row.map((c, k) => (c ? k : -1)).filter((k) => k >= 0);
      const ok = prev && filled.length && ys[i] - oy[oy.length - 1] < 0.85 * pitch
        && filled.every((k) => prev[k] && !parseNumber(row[k].text, 'dot') && !parseNumber(row[k].text, 'comma') && !parseDate(row[k].text) && !!row[k].bold === !!prev[k].bold);
      if (ok) {
        for (const k of filled) prev[k] = { text: prev[k].text + ' ' + row[k].text, x0: Math.min(prev[k].x0, row[k].x0), x1: Math.max(prev[k].x1, row[k].x1), bold: prev[k].bold, size: prev[k].size };
        oy[oy.length - 1] = ys[i];
      } else { out.push(row.slice()); oy.push(ys[i]); }
    }
    return out;
  }

  // A page whose text mostly runs sideways or upside down (scanned-style landscape pages, /Rotate 90):
  // turn the text so that it reads upright, instead of skipping it as "rotated".
  function uprightItems(items, W, H) {
    if (!items || !items.length || !isNum(W) || !isNum(H)) return { items, width: W };
    const w = [0, 0, 0, 0];
    let tot = 0;
    for (const it of items) {
      if (!it || typeof it.str !== 'string' || !it.str.trim()) continue;
      const a = ((it.angle || 0) % 360 + 360) % 360;
      const q = Math.round(a / 90) % 4;
      if (Math.abs(a - q * 90) > 4 && !(q === 0 && a > 356)) continue;
      w[q] += it.str.length; tot += it.str.length;
    }
    let best = 0;
    for (let q = 1; q < 4; q++) if (w[q] > w[best]) best = q;
    if (best === 0 || w[best] < 0.6 * Math.max(1, tot)) return { items, width: W };
    const mapped = items.map((it) => {
      if (!it || !isNum(it.x) || !isNum(it.y)) return it;
      const a = ((it.angle || 0) % 360 + 360) % 360;
      const q = Math.round(a / 90) % 4;
      let x, y;
      if (best === 1) { x = H - it.y; y = it.x; } else if (best === 2) { x = W - it.x; y = H - it.y; } else { x = it.y; y = W - it.x; }
      const na = ((a - best * 90) % 360 + 360) % 360;
      return Object.assign({}, it, { x, y, angle: Math.abs(a - q * 90) > 4 && !(q === 0 && a > 356) ? a : na });
    });
    return { items: mapped, width: best === 2 ? W : H };
  }

  function analyzePage(items, pageWidth, opts) {
    opts = opts || {};
    let rotatedSkipped = 0;
    const keep = [];
    const up = uprightItems(items, pageWidth, opts.pageHeight);
    items = up.items; pageWidth = up.width;
    for (const it of items || []) {
      if (!it || typeof it.str !== 'string' || !isNum(it.x) || !isNum(it.y)) continue;
      if (!it.str.trim()) continue;
      const a = ((it.angle || 0) % 360 + 360) % 360;
      if (a > 4 && a < 356) { rotatedSkipped++; continue; }
      keep.push(it);
    }
    // drop text drawn twice at the same spot (fake bold, shadows)
    const seen = new Map(), uniq = [];
    for (const it of keep) {
      const key = it.str + '|' + Math.round(it.y / 2);
      const prev = seen.get(key);
      if (prev && prev.some((p) => Math.abs(p.x - it.x) < 1.5 && Math.abs(p.y - it.y) < 1.5)) continue;
      if (prev) prev.push(it); else seen.set(key, [it]);
      uniq.push(it);
    }
    const rows = groupRows(uniq).map((r) => ({ y: r.y, h: r.h, cells: buildCells(r) })).filter((r) => r.cells.length);
    const medH = median(rows.map((r) => r.h));
    const pw = pageWidth > 0 ? pageWidth : 600;
    const segments = [];
    const pushText = (row) => {
      const last = segments[segments.length - 1];
      const line = [{ text: row.cells.map((c) => c.text).join(' '), x0: row.cells[0].x0, x1: row.cells[row.cells.length - 1].x1, bold: row.cells.every((c) => c.bold), size: row.h }];
      if (last && last.kind === 'text') last.rows.push(line); else segments.push({ kind: 'text', rows: [line], lanes: [] });
    };
    let i = 0;
    while (i < rows.length) {
      if (rows[i].cells.length < 2) { pushText(rows[i]); i++; continue; }
      // table block: starts at a multi-cell row, continues over multi-cell rows and short single-cell rows
      let j = i + 1, lastMulti = i;
      while (j < rows.length) {
        const r = rows[j], prev = rows[j - 1];
        if (r.y - prev.y > 3 * Math.max(r.h, prev.h)) break;
        if (r.cells.length >= 2) lastMulti = j;
        else if (r.cells[0].x1 - r.cells[0].x0 > 0.45 * pw) break;
        j++;
      }
      const block = rows.slice(i, lastMulti + 1);
      const multi = block.filter((r) => r.cells.length >= 2).map((r) => r.cells);
      const lanes = findLanes(multi, median(block.map((r) => r.h)));
      if (!lanes.length) { for (const r of block) pushText(r); i = lastMulti + 1; continue; }
      const ncols = lanes.length + 1;
      const grid = block.map((r) => {
        const line = new Array(ncols).fill(null);
        for (const c of r.cells) {
          let k = 0;
          while (k < lanes.length && lanes[k] <= c.x0) k++;
          if (line[k]) { line[k] = { text: line[k].text + ' ' + c.text, x0: line[k].x0, x1: c.x1, bold: line[k].bold && c.bold, size: Math.max(line[k].size, c.size) }; }
          else line[k] = { text: c.text, x0: c.x0, x1: c.x1, bold: c.bold, size: c.size };
        }
        return line;
      });
      segments.push({ kind: 'table', rows: opts.mergeWrapped === false ? grid : mergeWrapped(grid, block.map((r) => r.y)), lanes });
      i = lastMulti + 1;
    }
    return { segments, rotatedSkipped, medH };
  }

  // ---------- cells ----------
  function typedCell(text, decimal, convert) {
    if (convert) {
      const d = parseDate(text);
      if (d) return { kind: 'date', v: d.date, numFmt: 'yyyy-mm-dd', csv: d.iso, shown: d.iso };
      const n = parseNumber(text, decimal);
      if (n) return { kind: 'num', v: n.v, numFmt: n.numFmt, csv: n.csv, shown: n.csv };
    }
    return { kind: 'text', v: text, csv: text, shown: text };
  }

  function headerRows(grid, typed) {
    // number of leading header rows of a table block
    if (grid.length < 2) return 0;
    const row0 = grid[0], t0 = typed[0];
    const filled0 = row0.filter(Boolean);
    if (!filled0.length || t0.some((c) => c && c.kind !== 'text')) return 0;
    const boldHead = filled0.every((c) => c.bold);
    let numericBelow = false, boldBelow = false;
    for (let r = 1; r < grid.length; r++) {
      for (let c = 0; c < row0.length; c++) {
        if (typed[r][c] && typed[r][c].kind !== 'text') numericBelow = true;
        if (grid[r][c] && grid[r][c].bold) boldBelow = true;
      }
    }
    if (!(numericBelow || (boldHead && !boldBelow))) return 0;
    if (!numericBelow && !boldHead) return 0;
    let n = 1;
    if (boldHead && !boldBelow) {
      while (n < 3 && n < grid.length - 1 && grid[n].filter(Boolean).length && grid[n].filter(Boolean).every((c) => c.bold) && typed[n].every((c) => !c || c.kind === 'text')) n++;
    }
    return n;
  }

  function same(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 3) return false;
    return true;
  }

  async function convert(doc, opts) {
    opts = opts || {};
    const mode = opts.sheets === 'single' ? 'single' : 'per-page';
    const convertNums = opts.numbers !== false;
    const R = RND(), X = XL();
    const total = doc.pageCount != null ? doc.pageCount : (doc.pages ? doc.pages.length : 0);
    const pageList = Array.isArray(opts.pages) && opts.pages.length ? opts.pages.filter((p) => p >= 0 && p < total) : Array.from({ length: total }, (_, i) => i);
    const stats = { pages: pageList.length, pagesWithText: 0, emptyPages: 0, tables: 0, textRows: 0, rows: 0, cells: 0, numbers: 0, dates: 0, headers: 0, rotatedSkipped: 0, repeatedHeaders: 0, decimal: 'dot', warnings: [] };

    // 1. read the text of every page and find the structure
    const analysed = [];
    for (let k = 0; k < pageList.length; k++) {
      if (opts.isCancelled && opts.isCancelled()) { const e = new Error('Cancelled.'); e.code = 'CANCELLED'; throw e; }
      const p = pageList[k];
      let tc;
      try { tc = await R.getTextContent(doc, p, { splitGap: SPLIT_GAP }); } catch (e) { stats.warnings.push('Page ' + (p + 1) + ': text could not be read (' + (e && e.message) + ').'); tc = { items: [], width: 600 }; }
      const a = analyzePage(tc.items, tc.width, Object.assign({}, opts, { pageHeight: tc.height }));
      stats.rotatedSkipped += a.rotatedSkipped;
      analysed.push({ page: p + 1, segments: a.segments });
      if (a.segments.length) stats.pagesWithText++; else stats.emptyPages++;
      if (opts.onProgress) opts.onProgress(k + 1, pageList.length);
      if (opts.yieldFn) await opts.yieldFn();
    }
    if (!stats.pagesWithText) { const e = new Error('No selectable text was found in this PDF.'); e.code = 'NO_TEXT'; throw e; }

    // 2. number format of the document
    const all = [];
    for (const pg of analysed) for (const s of pg.segments) if (s.kind === 'table') for (const r of s.rows) for (const c of r) if (c) all.push(c.text);
    stats.decimal = opts.decimal === 'comma' || opts.decimal === 'dot' ? opts.decimal : detectDecimal(all);

    // 3. typed tables (header rows stay text)
    const tables = [];
    for (const pg of analysed) {
      for (const s of pg.segments) {
        const grid = s.rows, ncols = Math.max(1, ...grid.map((r) => r.length));
        let typed, header = 0;
        if (s.kind === 'table') {
          typed = grid.map((r) => r.map((c) => (c ? typedCell(c.text, stats.decimal, convertNums) : null)));
          header = headerRows(grid, typed);
          for (let r = 0; r < header; r++) typed[r] = grid[r].map((c) => (c ? typedCell(c.text, stats.decimal, false) : null));
          stats.tables++; stats.headers += header;
        } else {
          typed = grid.map((r) => r.map((c) => (c ? typedCell(c.text, stats.decimal, false) : null)));
          stats.textRows += grid.length;
        }
        tables.push({ page: pg.page, kind: s.kind, grid, typed, header, columns: ncols, lanes: s.lanes });
      }
    }

    // 4. sheets: list of {name, blocks}; tables of 'single' mode that continue over a page break are joined
    const sheetsOut = [];
    const rowsOf = (t, skipHeader) => {
      const out = [];
      for (let r = skipHeader ? t.header : 0; r < t.grid.length; r++) {
        out.push(t.grid[r].map((c, ci) => {
          const ty = t.typed[r][ci];
          if (!ty) return null;
          const isHead = r < t.header;
          return { ty, bold: t.kind === 'table' && (isHead || !!(c && c.bold)), head: isHead };
        }));
      }
      return out;
    };
    const mkSheet = (name) => { const s = { name, lines: [], widths: [], freeze: false, prev: null }; sheetsOut.push(s); return s; };
    const addTable = (sh, t, joined) => {
      let skipHeader = false;
      if (joined && sh.prev && sh.prev.header && t.header === sh.prev.header) {
        const a = sh.prev.grid.slice(0, t.header).map((r) => r.map((c) => (c ? c.text : '')).join('\t')).join('\n');
        const b = t.grid.slice(0, t.header).map((r) => r.map((c) => (c ? c.text : '')).join('\t')).join('\n');
        if (a === b) { skipHeader = true; stats.repeatedHeaders += t.header; }
      }
      if (!joined && sh.lines.length) sh.lines.push([]);
      if (!sh.lines.length && t.kind === 'table' && t.header) sh.freeze = t.header === 1;
      const rows = rowsOf(t, skipHeader);
      for (const r of rows) {
        sh.lines.push(r);
        if (t.kind === 'table') r.forEach((c, ci) => { if (c) sh.widths[ci] = Math.max(sh.widths[ci] || 0, Math.min(60, c.ty.shown.length)); });
      }
      sh.prev = t;
    };
    if (mode === 'single') {
      const sh = mkSheet('Sheet1');
      let prev = null;
      for (const t of tables) {
        const joined = !!(prev && prev.kind === 'table' && t.kind === 'table' && prev.page !== t.page && prev.columns === t.columns && same(prev.lanes, t.lanes) && prev === sh.prev);
        addTable(sh, t, joined);
        prev = t;
      }
    } else {
      let cur = null;
      for (const t of tables) {
        if (!cur || cur.page !== t.page) { cur = { page: t.page, sh: mkSheet('Page ' + t.page) }; }
        addTable(cur.sh, t, false);
      }
    }

    // 5. write
    const csvRows = [];
    const xSheets = sheetsOut.map((sh, si) => {
      const ncols = Math.max(1, ...sh.lines.map((r) => r.length));
      const rows = sh.lines.map((line) => {
        const out = [];
        for (let c = 0; c < ncols; c++) {
          const cell = line[c];
          if (!cell) { out.push(null); continue; }
          const ty = cell.ty;
          if (ty.kind === 'text') out.push(cell.bold ? { v: ty.v, bold: true, fill: cell.head ? '#E8EEF9' : undefined } : ty.v);
          else {
            if (ty.kind === 'num') stats.numbers++; else stats.dates++;
            out.push(ty.kind === 'date' ? { v: ty.v, numFmt: ty.numFmt, bold: cell.bold || undefined } : { v: ty.v, numFmt: ty.numFmt, bold: cell.bold || undefined });
          }
          stats.cells++;
        }
        return out;
      });
      stats.rows += rows.length;
      if (si > 0 || false) csvRows.push([]);
      for (const line of sh.lines) { const o = []; for (let c = 0; c < ncols; c++) o.push(line[c] ? line[c].ty.csv : ''); csvRows.push(o); }
      const colWidths = [];
      for (let c = 0; c < ncols; c++) colWidths.push(Math.max(6, Math.min(60, (sh.widths[c] || 6) + 2)));
      return { name: sh.name, rows, colWidths, freezeHeader: sh.freeze };
    });
    const bytes = await X.write({ sheets: xSheets, title: 'PDF to Excel' });
    const csv = X.toCsv(csvRows, { delimiter: ',', eol: '\r\n' });

    const outTables = tables.map((t) => ({
      page: t.page, kind: t.kind, header: t.header, columns: t.columns,
      rows: t.grid.map((r) => { const o = []; for (let c = 0; c < t.columns; c++) o.push(r[c] ? r[c].text : ''); return o; }),
      cells: t.typed.map((r) => { const o = []; for (let c = 0; c < t.columns; c++) { const ty = r[c]; o.push(!ty ? null : ty.kind === 'num' ? ty.v : ty.kind === 'date' ? ty.csv : ty.v); } return o; }),
    }));
    if (!stats.tables) stats.warnings.push('No table structure was found; the text was copied line by line.');
    if (stats.rotatedSkipped) stats.warnings.push(stats.rotatedSkipped + ' rotated text pieces were skipped.');
    return { bytes, csv, tables: outTables, stats };
  }

  const BTConvPdfXlsx = { convert, analyzePage, parseNumber, parseDate, detectDecimal };
  if (typeof module !== 'undefined' && module.exports) module.exports = BTConvPdfXlsx;
  if (root) root.BTConvPdfXlsx = BTConvPdfXlsx;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
