/*
 * textsim.js - word-sequence similarity between extracted text and a reference (PDFKit) text.
 * Used by harness.htm (window.TextSim) and check-text.js (require). No dependencies.
 *   TextSim.words(text) -> string[]   normalised words (NFKC, quotes/dashes unified, CJK split per character)
 *   TextSim.compare(mine, ref) -> {precision, recall, f1, lcs, mine: n, ref: n, bag: f1 ignoring order}
 *     precision/recall use the longest common subsequence of words, so they measure order and spacing as well
 *     as content: a missing space merges two words (two misses), a wrong space splits one.
 */
(function (root) {
  'use strict';
  const CJK = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF66-\uFF9F\uAC00-\uD7AF]/;
  function words(text) {
    let t = String(text || '').normalize('NFKC');
    t = t.replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'").replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
      .replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u00A0\u2000-\u200B\u3000]/g, ' ').replace(/\u00AD/g, '');
    const out = [];
    for (const w of t.split(/\s+/)) {
      if (!w) continue;
      if (!CJK.test(w)) { out.push(w); continue; }
      let buf = '';
      for (const ch of w) { if (CJK.test(ch)) { if (buf) { out.push(buf); buf = ''; } out.push(ch); } else buf += ch; }
      if (buf) out.push(buf);
    }
    return out;
  }
  function lcs(a, b) {
    const n = a.length, m = b.length;
    if (!n || !m) return 0;
    if (n * m > 25e6) { // too big for the DP: greedy windowed match
      let k = 0, j = 0;
      for (let i = 0; i < n; i++) { for (let d = 0; d < 50 && j + d < m; d++) if (a[i] === b[j + d]) { k++; j += d + 1; break; } }
      return k;
    }
    let prev = new Uint32Array(m + 1), cur = new Uint32Array(m + 1);
    for (let i = 1; i <= n; i++) {
      const ai = a[i - 1];
      for (let j = 1; j <= m; j++) cur[j] = ai === b[j - 1] ? prev[j - 1] + 1 : (prev[j] > cur[j - 1] ? prev[j] : cur[j - 1]);
      const t = prev; prev = cur; cur = t;
    }
    return prev[m];
  }
  function compare(mine, ref) {
    const a = words(mine), b = words(ref), l = lcs(a, b);
    const cnt = new Map(); for (const w of b) cnt.set(w, (cnt.get(w) || 0) + 1);
    let common = 0; for (const w of a) { const c = cnt.get(w); if (c) { common++; cnt.set(w, c - 1); } }
    const p = a.length ? l / a.length : (b.length ? 0 : 1), r = b.length ? l / b.length : (a.length ? 0 : 1);
    const bp = a.length ? common / a.length : 1, br = b.length ? common / b.length : 1;
    return { precision: p, recall: r, f1: p + r ? 2 * p * r / (p + r) : 0, lcs: l, mine: a.length, ref: b.length, bag: bp + br ? 2 * bp * br / (bp + br) : 0 };
  }
  const API = { words, compare, lcs };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (root) root.TextSim = API;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
