#!/usr/bin/env node
/**
 * Language versions of English pages.
 *
 * assets/data/locales.json lists groups of equivalent pages ({"en": "...", "es": "...", ...}).
 * A language page is GENERATED from its English page plus a translation file
 * i18n/<lang>/<target file name>.json, so improvements to the English tool reach every language
 * on the next build. Never edit a generated page by hand (it carries <meta name="bt-generated-from">).
 *
 * Translation file shape (keys are the English text, values the translation):
 *   { "title": "...", "description": "...",
 *     "html": { "<inner HTML of a p/li/h1-h6/summary/label/button/th/td/... or a bare text node>": "...", ... },
 *     "attr": { "<title / aria-label / placeholder / alt value>": "...", ... },
 *     "js":   { "<string literal used in the page's own <script>>": "...", ... } }
 * In "html" keys, ⟦0⟧, ⟦1⟧ ... stand for embedded SVG icons, nested blocks or other protected markup:
 * keep every one of them in the translation. Keep inline tags (<strong>, <a href>, <code>, <span id>)
 * with all their attributes. Links to English pages that have a version in the same language are
 * rewritten automatically.
 *
 *   node scripts/locales.js --extract pages/tools/pdf/merge-pdf.html   -> JSON skeleton (English = value)
 *   node scripts/locales.js --check                                    -> untranslated / stale keys per page
 *   node scripts/locales.js                                            -> (re)generate every page that has a translation
 * scripts/build.js --locales runs the generator before the other steps refresh header/footer/meta/inline blocks.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const LOCALES_FILE = path.join(ROOT, "assets", "data", "locales.json");

const UNIT_TAGS = ["p", "li", "h1", "h2", "h3", "h4", "h5", "h6", "summary", "label", "button", "th", "td", "caption", "figcaption", "dt", "dd", "legend", "option"];
const UNIT_RE = new RegExp(`<(${UNIT_TAGS.join("|")})(\\s[^>]*)?>((?:(?!<\\/?(?:${UNIT_TAGS.join("|")})\\b)[\\s\\S])*?)<\\/\\1\\s*>`, "gi");
const ATTR_RE = /(\s(?:title|aria-label|placeholder|alt|aria-description)=)(?:"([^"]*)"|'([^']*)')/gi;
const PROTECT_RE = /<!-- (HEADER|FOOTER|MODALS|META)_START -->[\s\S]*?<!-- \1_END -->|<style\b[\s\S]*?<\/style>|<script\b[\s\S]*?<\/script>|<svg\b[\s\S]*?<\/svg>|<title>[\s\S]*?<\/title>|<!--[\s\S]*?-->/gi;
const TOKEN = (i) => `\u0001${i}\u0002`;
const TOKEN_RE = /\u0001(\d+)\u0002/g;

const norm = (s) => s.replace(/\s+/g, " ").trim();
const hasWords = (s) => /\p{L}{2,}/u.test(s.replace(TOKEN_RE, "").replace(/⟦\d+⟧/g, "").replace(/<[^>]*>/g, " ").replace(/&[a-z#0-9]+;/gi, " "));

// key: text with protected tokens renumbered locally as ⟦0⟧, ⟦1⟧ ...
function unitKey(inner) {
  const toks = [];
  const key = norm(inner.replace(TOKEN_RE, (m) => { toks.push(m); return `⟦${toks.length - 1}⟧`; }));
  return { key, toks };
}
const fill = (tr, toks) => String(tr).replace(/⟦(\d+)⟧/g, (_, k) => toks[+k] || "");

function isPageScript(chunk) {
  const open = (chunk.match(/^<script\b[^>]*>/i) || [""])[0];
  return !!open && !/data-inline=/.test(open) && !/\bsrc=/.test(open) && !/type=["']application\/(ld\+)?json["']/i.test(open) && !/type=["']text\/plain["']/i.test(open);
}

function unescapeJs(raw) {
  return raw.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[0-7]{1,3}|\r\n|[\s\S])/g, (m, e) => {
    if (e[0] === "u" && e.length > 1) return String.fromCodePoint(parseInt(e[1] === "{" ? e.slice(2, -1) : e.slice(1), 16));
    if (e[0] === "x" && e.length === 3) return String.fromCharCode(parseInt(e.slice(1), 16));
    if (/^[0-7]+$/.test(e)) return String.fromCharCode(parseInt(e, 8));
    const map = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", "\n": "", "\r\n": "" };
    return Object.prototype.hasOwnProperty.call(map, e) ? map[e] : e;
  });
}
function escJs(s, q) {
  return String(s).replace(/\\/g, "\\\\").replace(new RegExp(q, "g"), "\\" + q).replace(/\n/g, "\\n").replace(/\r/g, "\\r")
    .replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029").replace(/<\/(script)/gi, "<\\/$1");
}
// Visit string literals of JavaScript source; cb(value) returns a replacement string or null.
function scanJs(code, cb) {
  let out = "", i = 0, sig = "";
  const n = code.length;
  while (i < n) {
    const c = code[i];
    if (c === "/" && code[i + 1] === "/") { const e = code.indexOf("\n", i); const j = e < 0 ? n : e; out += code.slice(i, j); i = j; continue; }
    if (c === "/" && code[i + 1] === "*") { const e = code.indexOf("*/", i + 2); const j = e < 0 ? n : e + 2; out += code.slice(i, j); i = j; continue; }
    if (c === "/" && (/^$|[(,=:[!&|?{};+\-*%<>~^]$/.test(sig) || /^(return|typeof|case|in|of|delete|void|throw|new)$/.test(sig))) {
      let j = i + 1, cls = false;
      while (j < n && code[j] !== "\n") {
        if (code[j] === "\\") { j += 2; continue; }
        if (code[j] === "[") cls = true; else if (code[j] === "]") cls = false; else if (code[j] === "/" && !cls) break;
        j++;
      }
      j++; while (j < n && /[a-z]/i.test(code[j])) j++;
      out += code.slice(i, j); i = j; sig = "x"; continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      let j = i + 1, raw = "", dyn = false;
      while (j < n && code[j] !== c) {
        if (code[j] === "\\") { raw += code.slice(j, j + 2); j += 2; continue; }
        if (c === "`" && code[j] === "$" && code[j + 1] === "{") dyn = true;
        raw += code[j]; j++;
      }
      const r = dyn ? null : cb(unescapeJs(raw));
      out += r == null ? code.slice(i, j + 1) : c + escJs(r, c) + c;
      i = j + 1; sig = "x"; continue;
    }
    if (/[\w$]/.test(c)) sig = /^[\w$]+$/.test(sig) ? sig + c : c;
    else if (!/\s/.test(c)) sig = c;
    out += c; i++;
  }
  return out;
}
const UI_WORDS = new Set(["page", "pages", "image", "images", "it", "them", "up", "down", "slide", "slides", "sheet", "sheets"]);
const PLURAL_S = "{plural-s}";
const looksLikeUiText = (s) => {
  const t = s.trim();
  if (s === PLURAL_S || UI_WORDS.has(s)) return true;
  if (!hasWords(t) || t === "use strict") return false;
  // sentence fragments joined by code: ". Choose how to split.", " - click to choose a file", "Failed: {why}"
  if (/^[.,;:!?]\s+\p{L}/u.test(s) || /^\s[-\u2013\u2014]\s\p{L}{2,}/u.test(s) || /\p{L}{3,}[^{}]*\s\{\w+\}[.!?]?$/u.test(s)) return true;
  if (/^[a-z][\w-]*\[/i.test(t) || (/[=\]]/.test(t) && !/\s/.test(t))) return false;                     // selectors
  if (/^[.#[]/.test(t) || /^(https?:|\/|data:|blob:|mailto:)/.test(t) || /<\/?[a-z]/i.test(t)) return false;
  if (/\p{L}{2,}\s+\p{L}{2,}\s+\p{L}{2,}[^<>]*[.!?]$/u.test(t) && !/[{};=]/.test(t)) return true;                // prose sentence ending in punctuation
  if (/^\w+\/[\w.+-]+$/.test(t) || /[{};]\s*$/.test(t)) return false;                                     // mime, css
  if (/^[a-z0-9_-]+( [a-z0-9_.%-]+)+$/.test(t) && /-|\d/.test(t)) return false;                               // class lists, canvas fonts
  if (/\s/.test(s)) return true;                                                                          // prose or a padded fragment
  if (/^[a-z]+(-[a-z0-9]+)+$/.test(t) || /^[a-z]+[A-Z]\w*$/.test(t) || /^[\w.-]+$/.test(t) && !/^[A-Z][a-z]+[.!?…:]?$/.test(t)) return false;
  return true;
};

// One walker for extract and translate so keys are computed identically.
function walk(html, fns) {
  const chunks = [];
  let b = html.replace(PROTECT_RE, (m) => { chunks.push(m); return TOKEN(chunks.length - 1); });
  const post = (s) => {
    s = s.replace(ATTR_RE, (m, pre, dq, sq) => {
      const val = dq != null ? dq : sq, q = dq != null ? '"' : "'";
      const k = norm(val);
      if (!hasWords(k)) return m;
      const r = fns.attr(k);
      return r == null ? m : `${pre}${q}${String(r).replace(q === '"' ? /"/g : /'/g, q === '"' ? "&quot;" : "&#39;")}${q}`;
    });
    return fns.href ? s.replace(/(\shref=)(["'])([^"']+)\2/gi, (m, pre, q, h) => { const r = fns.href(h); return r ? `${pre}${q}${r}${q}` : m; }) : s;
  };
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    b = b.replace(UNIT_RE, (m, tag, attrs, inner) => {
      changed = true;
      const { key, toks } = unitKey(inner);
      let next = inner;
      if (hasWords(key)) { const r = fns.unit(key); if (r != null) next = inner.match(/^\s*/)[0] + fill(r, toks) + inner.match(/\s*$/)[0]; }
      chunks.push(post(next));
      return `<${tag}${attrs || ""}>${TOKEN(chunks.length - 1)}</${tag}>`;
    });
    if (!changed) break;
  }
  b = b.replace(/>([^<>]+)</g, (m, text) => {
    const { key, toks } = unitKey(text);
    if (!hasWords(key)) return m;
    const r = fns.text(key);
    if (r == null) return m;
    return `>${text.match(/^\s*/)[0]}${fill(r, toks)}${text.match(/\s*$/)[0]}<`;
  });
  b = post(b);
  const out = chunks.map((ch) => {
    if (!isPageScript(ch)) return ch;
    const open = ch.match(/^<script\b[^>]*>/i)[0], close = ch.slice(ch.lastIndexOf("</"));
    // plural suffix written as  ? '' : 's'  becomes a translatable literal (default stays "s")
    const code = ch.slice(open.length, ch.length - close.length).replace(/(\?\s*(?:''|"")\s*:\s*)(['"])s\2/g, `$1$2${PLURAL_S}$2`);
    return open + scanJs(code, (v) => { const r = fns.js(v); return v === PLURAL_S && r == null ? "s" : r; }) + close;
  });
  for (let d = 0; d < 12 && TOKEN_RE.test(b); d++) { TOKEN_RE.lastIndex = 0; b = b.replace(TOKEN_RE, (_, i) => out[+i]); }
  TOKEN_RE.lastIndex = 0;
  return b;
}

function extract(html) {
  const out = { title: "", description: "", html: {}, attr: {}, js: {} };
  out.title = ((html.match(/<title>([^<]*)<\/title>/i) || [])[1] || "").replace(/\s*\|\s*BlueTEXT(\.in)?\s*$/i, "").trim();
  out.description = (html.match(/<meta\s+name=["']description["']\s+content=(["'])([\s\S]*?)\1/i) || [])[2] || "";
  walk(html, {
    unit: (k) => { out.html[k] = k; return null; },
    text: (k) => { out.html[k] = k; return null; },
    attr: (k) => { out.attr[k] = k; return null; },
    js: (v) => { if (looksLikeUiText(v)) out.js[v] = v; return null; },
  });
  return out;
}

const urlOf = (rel) => "/" + rel.replace(/\\/g, "/").replace(/(^|\/)index\.html$/, "$1").replace(/\.html$/, "");
const escHtml = (s) => String(s).replace(/&(?![a-z#0-9]+;)/gi, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function translate(html, dict, lang, enRel, groups) {
  const missing = { html: new Set(), attr: new Set(), js: new Set() };
  const used = { html: new Set(), attr: new Set(), js: new Set() };
  const map = new Map();
  for (const g of groups || []) if (g.en && g[lang] && fs.existsSync(path.join(ROOT, g[lang]))) map.set(urlOf(g.en).replace(/\/$/, ""), urlOf(g[lang]));
  const look = (sec, k, track = true) => {
    const tr = dict[sec] && Object.prototype.hasOwnProperty.call(dict[sec], k) ? dict[sec][k] : null;
    if (tr == null) { if (track) missing[sec].add(k); return null; }
    used[sec].add(k); return tr;
  };
  let out = walk(html, {
    unit: (k) => look("html", k),
    text: (k) => look("html", k),
    attr: (k) => look("attr", k),
    js: (v) => look("js", v, looksLikeUiText(v)),
    href: (h) => {
      const m = h.match(/^([^?#]*)(.*)$/);
      const base = m[1].replace(/\.html$/, "").replace(/\/index$/, "/").replace(/\/$/, "");
      const hit = map.get(base);
      return hit ? hit + m[2] : null;
    },
  });
  out = out.replace(/<html\b([^>]*?)\blang=["'][\w-]*["']/i, `<html$1lang="${lang}"`);
  if (dict.title) out = out.replace(/<title>[^<]*<\/title>/i, () => `<title>${escHtml(dict.title)} | BlueTEXT.in</title>`);
  if (dict.description) out = out.replace(/(<meta\s+name=["']description["']\s+content=)(["'])[\s\S]*?\2/i, (m, pre) => `${pre}"${escHtml(dict.description)}"`);
  out = out.replace(/\n?[ \t]*<meta name="bt-generated-from"[^>]*>/, "");
  out = out.replace(/(<meta charset="[^"]*">)/i, (m) => `${m}\n  <meta name="bt-generated-from" content="${enRel} + i18n/${lang}">`);
  const stale = {};
  for (const sec of ["html", "attr", "js"]) stale[sec] = Object.keys(dict[sec] || {}).filter((k) => !used[sec].has(k));
  return { html: out, missing, stale };
}

function run({ check = false, quiet = false } = {}) {
  const groups = JSON.parse(fs.readFileSync(LOCALES_FILE, "utf8")).groups || [];
  const report = [];
  for (const g of groups) {
    if (!g.en || !fs.existsSync(path.join(ROOT, g.en))) continue;
    for (const [lang, rel] of Object.entries(g)) {
      if (lang === "en") continue;
      const dictFile = path.join(ROOT, "i18n", lang, path.basename(rel).replace(/\.html$/, ".json"));
      if (!fs.existsSync(dictFile)) continue;
      const dict = JSON.parse(fs.readFileSync(dictFile, "utf8"));
      const r = translate(fs.readFileSync(path.join(ROOT, g.en), "utf8"), dict, lang, g.en, groups);
      const missing = { html: [...r.missing.html], attr: [...r.missing.attr], js: [...r.missing.js] };
      report.push({ page: rel, from: g.en, untranslated: missing.html.length + missing.attr.length + missing.js.length,
        stale: r.stale.html.length + r.stale.attr.length + r.stale.js.length, missing, staleKeys: r.stale });
      if (check) continue;
      const abs = path.join(ROOT, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      const prev = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
      let next = r.html;
      if (prev) {
        // keep what later build steps own, so an unchanged page stays byte-identical
        for (const re of [/<!-- (HEADER|FOOTER|MODALS|META)_START -->[\s\S]*?<!-- \1_END -->/g, /<link rel="canonical"[^>]*>/g]) {
          const old = prev.match(re) || []; let k = 0;
          next = next.replace(re, (m) => (k < old.length ? old[k++] : m));
        }
      }
      if (next !== prev) fs.writeFileSync(abs, next);
    }
  }
  if (!quiet) {
    for (const r of report) {
      console.log(`${r.page}: ${r.untranslated} untranslated, ${r.stale} stale`);
      if (check) {
        for (const sec of ["html", "attr", "js"]) for (const k of r.missing[sec]) console.log(`   missing ${sec}: ${k.slice(0, 140)}`);
        for (const sec of ["html", "attr", "js"]) for (const k of r.staleKeys[sec]) console.log(`   stale ${sec}: ${k.slice(0, 140)}`);
      }
    }
  }
  return report;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const ex = args.indexOf("--extract");
  if (ex >= 0) process.stdout.write(JSON.stringify(extract(fs.readFileSync(path.resolve(ROOT, args[ex + 1]), "utf8")), null, 2) + "\n");
  else if (!run({ check: args.includes("--check") }).length) console.log("locales: no translation files yet (i18n/<lang>/<page>.json)");
}

module.exports = { PLURAL_S, extract, translate, run, scanJs, unitKey, looksLikeUiText };
