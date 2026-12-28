/* =========================================================================
   BlueTEXT.in — Coding tools engine (tools-handler.js)

   Source file: scripts/build.js inlines it into every page under
   pages/tools/coding/. Every tool page owns its UI in its own <script>;
   this file binds NO tool buttons. (It used to, ran after the page scripts
   and overwrote their results.) It provides:
     - window.BTCoding: pure helpers (MD5, Base64, JWT, hex, regex, cron,
       JSON Schema, YAML, XML, user agents, JS encoder, SQL, HTML minify and
       escape, Markdown), tested in tests/tools-handler.test.js
     - BTCoding.ui: small DOM helpers (status, copy, download, file drop)
     - a page-wide guard so a file dropped outside a drop zone never makes
       the browser leave the tool page
   Page scripts run before this file, so they start on DOMContentLoaded.
   ========================================================================= */
(function (root) {
  "use strict";

  var C = {};
  var hasOwn = Object.prototype.hasOwnProperty;

  // ------------------------------------------------------------------ bytes
  function utf8Encode(str) { return new TextEncoder().encode(String(str)); }
  function utf8Decode(bytes, fatal) {
    return new TextDecoder("utf-8", { fatal: !!fatal, ignoreBOM: true }).decode(toBytes(bytes));
  }
  function toBytes(x) {
    if (x instanceof Uint8Array) return x;
    if (typeof ArrayBuffer !== "undefined") {
      if (x instanceof ArrayBuffer) return new Uint8Array(x);
      if (ArrayBuffer.isView(x)) return new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
    }
    if (Array.isArray(x)) return Uint8Array.from(x);
    return utf8Encode(x == null ? "" : x);
  }
  function bytesToHex(bytes, sep, upper) {
    var b = toBytes(bytes), out = new Array(b.length);
    for (var i = 0; i < b.length; i++) out[i] = (b[i] < 16 ? "0" : "") + b[i].toString(16);
    var s = out.join(sep || "");
    return upper ? s.toUpperCase() : s;
  }
  // Accepts "48 65 6c", "48656c", "0x48,0x65", "\x48\x65", "%48%65", "48:65".
  function hexToBytes(str) {
    var s = String(str == null ? "" : str).replace(/0x|\\x|%|U\+/gi, " ").replace(/[\s,;:\-]+/g, "");
    var bad = /[^0-9a-f]/i.exec(s);
    if (bad) throw new Error("'" + bad[0] + "' is not a hex digit (use 0-9 and a-f).");
    if (s.length % 2) throw new Error("Odd number of hex digits (" + s.length + "): each byte needs two digits.");
    var out = new Uint8Array(s.length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
    return out;
  }
  C.utf8Encode = utf8Encode;
  C.utf8Decode = utf8Decode;
  C.toBytes = toBytes;
  C.bytesToHex = bytesToHex;
  C.hexToBytes = hexToBytes;

  // -------------------------------------------------------- MD5 (RFC 1321)
  // Unsigned maths on 32-bit words: every sum is wrapped with |0 and the
  // rotate uses >>> so no signed/unsigned mix-up can creep in.
  var MD5_S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
  var MD5_K = new Int32Array(64);
  for (var ki = 0; ki < 64; ki++) MD5_K[ki] = Math.floor(Math.abs(Math.sin(ki + 1)) * 4294967296) | 0;

  function Md5() {
    this.h = new Int32Array([0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476]);
    this.buf = new Uint8Array(64);
    this.len = 0;
    this.total = 0;
    this.w = new Int32Array(16);
  }
  Md5.prototype.block = function (b, o) {
    var w = this.w, h = this.h, i, f, g, t, x;
    for (i = 0; i < 16; i++, o += 4) w[i] = b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);
    var a = h[0], bb = h[1], c = h[2], d = h[3];
    for (i = 0; i < 64; i++) {
      if (i < 16) { f = (bb & c) | (~bb & d); g = i; }
      else if (i < 32) { f = (d & bb) | (~d & c); g = (5 * i + 1) & 15; }
      else if (i < 48) { f = bb ^ c ^ d; g = (3 * i + 5) & 15; }
      else { f = c ^ (bb | ~d); g = (7 * i) & 15; }
      t = d; d = c; c = bb;
      x = (a + f + MD5_K[i] + w[g]) | 0;
      bb = (bb + ((x << MD5_S[i]) | (x >>> (32 - MD5_S[i])))) | 0;
      a = t;
    }
    h[0] = (h[0] + a) | 0; h[1] = (h[1] + bb) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
  };
  Md5.prototype.update = function (data) {
    var b = toBytes(data), n = b.length, i = 0;
    this.total += n;
    if (this.len) {
      while (this.len < 64 && i < n) this.buf[this.len++] = b[i++];
      if (this.len === 64) { this.block(this.buf, 0); this.len = 0; }
    }
    for (; i + 64 <= n; i += 64) this.block(b, i);
    while (i < n) this.buf[this.len++] = b[i++];
    return this;
  };
  Md5.prototype.digest = function () {
    var total = this.total;
    var pad = new Uint8Array((this.len < 56 ? 56 : 120) - this.len + 8);
    pad[0] = 0x80;
    var lo = (total % 0x20000000) * 8, hi = Math.floor(total / 0x20000000), p = pad.length - 8, i;
    for (i = 0; i < 4; i++) { pad[p + i] = (lo >>> (8 * i)) & 255; pad[p + 4 + i] = (hi >>> (8 * i)) & 255; }
    this.update(pad);
    var out = new Uint8Array(16);
    for (i = 0; i < 16; i++) out[i] = (this.h[i >> 2] >>> ((i & 3) * 8)) & 255;
    return out;
  };
  /** MD5 of a string (hashed as UTF-8) or of bytes; returns 32 lowercase hex digits. */
  C.md5 = function (input) { return bytesToHex(new Md5().update(input).digest()); };
  /** Incremental MD5 for large files: update(bytes) as often as needed, then hex(). */
  C.createMd5 = function () {
    var m = new Md5();
    return {
      update: function (d) { m.update(d); return this; },
      digest: function () { return m.digest(); },
      hex: function () { return bytesToHex(m.digest()); }
    };
  };

  // ------------------------------------------------------- Base64 / Base64URL
  var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var B64_INDEX = {};
  for (var bi = 0; bi < 64; bi++) B64_INDEX[B64.charAt(bi)] = bi;
  B64_INDEX["-"] = 62; B64_INDEX["_"] = 63;

  /** Bytes (or a string, as UTF-8) to Base64; urlSafe uses - and _ and drops the = padding. */
  function base64Encode(input, urlSafe) {
    var b = toBytes(input), parts = [], chunk = [], i, n;
    for (i = 0; i + 2 < b.length; i += 3) {
      n = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2];
      chunk.push(B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63]);
      if (chunk.length === 8192) { parts.push(chunk.join("")); chunk = []; }
    }
    var rest = b.length - i;
    if (rest === 1) { n = b[i] << 16; chunk.push(B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + "=="); }
    else if (rest === 2) { n = (b[i] << 16) | (b[i + 1] << 8); chunk.push(B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + "="); }
    parts.push(chunk.join(""));
    var s = parts.join("");
    return urlSafe ? s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : s;
  }
  /** Base64 or Base64URL (padding optional, whitespace ignored) to bytes. Throws on bad input. */
  function base64Decode(str) {
    var s = String(str == null ? "" : str).replace(/\s+/g, "");
    var pad = /=+$/.exec(s);
    if (pad) {
      if (pad[0].length > 2) throw new Error("Too many '=' padding characters at the end.");
      s = s.slice(0, pad.index);
    }
    for (var j = 0; j < s.length; j++) {
      if (!hasOwn.call(B64_INDEX, s.charAt(j))) {
        throw new Error("'" + s.charAt(j) + "' at position " + (j + 1) + " is not a Base64 character (A-Z, a-z, 0-9, + / or - _).");
      }
    }
    if (s.length % 4 === 1) throw new Error("The Base64 text has the wrong length: it is missing characters or has one too many.");
    var out = new Uint8Array(Math.floor(s.length * 3 / 4)), o = 0, i, n;
    for (i = 0; i + 3 < s.length; i += 4) {
      n = (B64_INDEX[s[i]] << 18) | (B64_INDEX[s[i + 1]] << 12) | (B64_INDEX[s[i + 2]] << 6) | B64_INDEX[s[i + 3]];
      out[o++] = (n >> 16) & 255; out[o++] = (n >> 8) & 255; out[o++] = n & 255;
    }
    var rest = s.length - i;
    if (rest === 2) { n = (B64_INDEX[s[i]] << 18) | (B64_INDEX[s[i + 1]] << 12); out[o++] = (n >> 16) & 255; }
    else if (rest === 3) {
      n = (B64_INDEX[s[i]] << 18) | (B64_INDEX[s[i + 1]] << 12) | (B64_INDEX[s[i + 2]] << 6);
      out[o++] = (n >> 16) & 255; out[o++] = (n >> 8) & 255;
    }
    return out;
  }
  C.base64Encode = base64Encode;
  C.base64Decode = base64Decode;

  // -------------------------------------------------------------------- JWT
  function jwtPart(part, label) {
    if (!/^[A-Za-z0-9_\-]*={0,2}$/.test(part)) throw new Error("The " + label + " is not Base64URL text (only A-Z, a-z, 0-9, - and _ are allowed).");
    var bytes, text;
    try { bytes = base64Decode(part); } catch (e) { throw new Error("The " + label + " is not valid Base64URL: " + e.message); }
    try { text = utf8Decode(bytes, true); } catch (e) { throw new Error("The " + label + " does not decode to text, so this is not a valid JWT."); }
    try { return { json: JSON.parse(text), text: text }; }
    catch (e) { return { json: undefined, text: text, error: "The " + label + " is not JSON: " + e.message }; }
  }
  /**
   * Decodes a JWT without verifying it. Base64URL parts are decoded as UTF-8,
   * so claims such as "José" come out right.
   */
  C.jwtDecode = function (token) {
    var t = String(token == null ? "" : token).replace(/\s+/g, "").replace(/^bearer/i, "");
    if (!t) throw new Error("Paste a JWT: three Base64URL parts separated by dots.");
    var parts = t.split(".");
    if (parts.length === 5) {
      var jh = jwtPart(parts[0], "header");
      if (jh.json === undefined) throw new Error(jh.error);
      return { kind: "JWE", header: jh.json, payload: undefined, parts: parts, times: {} };
    }
    if (parts.length !== 3) throw new Error("A JWT has three parts separated by dots (header.payload.signature); this one has " + parts.length + ".");
    var h = jwtPart(parts[0], "header");
    if (h.json === undefined || h.json === null || typeof h.json !== "object" || Array.isArray(h.json)) {
      throw new Error(h.error || "The header must be a JSON object.");
    }
    var p = jwtPart(parts[1], "payload");
    var times = {};
    if (p.json && typeof p.json === "object") {
      ["iat", "nbf", "exp", "auth_time"].forEach(function (k) {
        if (typeof p.json[k] === "number" && isFinite(p.json[k])) times[k] = new Date(p.json[k] * 1000);
      });
    }
    var sigBytes = 0;
    try { sigBytes = parts[2] ? base64Decode(parts[2]).length : 0; } catch (e) { sigBytes = -1; }
    return {
      kind: "JWS", header: h.json, payload: p.json, payloadText: p.text, payloadError: p.error || null,
      signature: parts[2], signatureBytes: sigBytes, parts: parts, times: times
    };
  };

  // ------------------------------------------------------------ text <-> hex
  /**
   * Text to hex. encoding: "utf8" (bytes, default), "utf16" (code units) or
   * "codepoint" (U+XXXX). opts: { sep: " ", upper: false, prefix: "" | "0x" | "\\x" }.
   */
  C.textToHex = function (text, opts) {
    opts = opts || {};
    var s = String(text == null ? "" : text), enc = opts.encoding || "utf8";
    var sep = opts.sep == null ? " " : opts.sep, prefix = opts.prefix || "", out = [], i, h;
    function digits(n, width) { h = n.toString(16); while (h.length < width) h = "0" + h; return opts.upper ? h.toUpperCase() : h; }
    if (enc === "utf16") {
      for (i = 0; i < s.length; i++) out.push(prefix + digits(s.charCodeAt(i), 4));
    } else if (enc === "codepoint") {
      for (i = 0; i < s.length; i++) {
        var cp = s.codePointAt(i);
        if (cp > 0xffff) i++;
        out.push("U+" + digits(cp, 4).toUpperCase());
      }
    } else {
      var b = utf8Encode(s);
      for (i = 0; i < b.length; i++) out.push(prefix + digits(b[i], 2));
    }
    return out.join(sep);
  };
  /**
   * Hex back to text. encoding "utf8" (bytes, default), "utf16" (4 digits per
   * code unit) or "codepoint" (U+XXXX). Returns { text, valid, bytes? };
   * valid is false when UTF-8 bytes were malformed (shown as U+FFFD).
   */
  C.hexToText = function (hex, encoding) {
    var src = String(hex == null ? "" : hex);
    if (encoding === "codepoint") {
      var cps = src.replace(/U\+/gi, " ").match(/[^\s,;]+/g) || [];
      return { valid: true, text: cps.map(function (x) {
        if (!/^[0-9a-f]{1,6}$/i.test(x)) throw new Error("'" + x + "' is not a hex code point.");
        var n = parseInt(x, 16);
        if (n > 0x10ffff) throw new Error("U+" + x.toUpperCase() + " is beyond the last Unicode code point (U+10FFFF).");
        return String.fromCodePoint(n);
      }).join("") };
    }
    if (encoding === "utf16") {
      var s = src.replace(/0x|\\u|\\x/gi, " ").replace(/[\s,;:]+/g, " ").trim();
      if (!s) return { text: "", valid: true };
      var units = s.indexOf(" ") >= 0 ? s.split(" ") : s.match(/.{1,4}/g);
      return { valid: true, text: units.map(function (u) {
        if (!/^[0-9a-f]{1,4}$/i.test(u)) throw new Error("'" + u + "' is not a 1-4 digit hex code unit.");
        return String.fromCharCode(parseInt(u, 16));
      }).join("") };
    }
    var bytes = hexToBytes(src);
    try { return { text: utf8Decode(bytes, true), valid: true, bytes: bytes.length }; }
    catch (e) { return { text: utf8Decode(bytes, false), valid: false, bytes: bytes.length }; }
  };

  // ------------------------------------------------------------------ regex
  // Self-contained (no outer variables) so it can also run inside a Web Worker.
  /**
   * Every match of pattern/flags in text, like String.prototype.matchAll:
   * without the g flag only the first match. Empty matches (a*, ^, \b)
   * advance lastIndex by one character (one code point with u or v), so the
   * loop always ends. Returns { matches: [{ index, end, text, groups, named,
   * groupIndices }], truncated, groupCount }.
   */
  function regexMatches(pattern, flags, text, limit) {
    limit = limit > 0 ? limit : 1000;
    text = String(text == null ? "" : text);
    var re = new RegExp(pattern, flags || "");
    var res = { matches: [], truncated: false, global: re.global, groupCount: 0 };
    try { res.groupCount = new RegExp("(?:" + pattern + ")|", (flags || "").replace(/[gy]/g, "")).exec("").length - 1; } catch (e) { res.groupCount = 0; }
    function advance(s, i, unicode) {
      if (!unicode || i + 1 >= s.length) return i + 1;
      var c = s.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff) {
        var d = s.charCodeAt(i + 1);
        if (d >= 0xdc00 && d <= 0xdfff) return i + 2;
      }
      return i + 1;
    }
    function convert(m) {
      var groups = [], named = null, k;
      for (k = 1; k < m.length; k++) groups.push(m[k] === undefined ? null : m[k]);
      if (m.groups) {
        named = {};
        for (k in m.groups) named[k] = m.groups[k] === undefined ? null : m.groups[k];
      }
      var gi = null;
      if (m.indices) {
        gi = [];
        for (k = 1; k < m.indices.length; k++) gi.push(m.indices[k] ? [m.indices[k][0], m.indices[k][1]] : null);
      }
      return { index: m.index, end: m.index + m[0].length, text: m[0], groups: groups, named: named, groupIndices: gi };
    }
    if (!re.global) {
      re.lastIndex = 0;
      var one = re.exec(text);
      if (one) res.matches.push(convert(one));
      return res;
    }
    var unicode = re.unicode || !!re.unicodeSets;
    re.lastIndex = 0;
    for (;;) {
      var m = re.exec(text);
      if (m === null) break;
      if (res.matches.length >= limit) { res.truncated = true; break; }
      res.matches.push(convert(m));
      if (m[0] === "") re.lastIndex = advance(text, re.lastIndex, unicode);
    }
    return res;
  }
  C.regexMatches = regexMatches;
  /** Source for a Web Worker that runs regexMatches (and an optional replace) off the main thread. */
  C.regexWorkerSource = function () {
    return "var regexMatches = " + regexMatches.toString() + ";\n" +
      "self.onmessage = function (e) { var d = e.data; try {" +
      " var r = regexMatches(d.pattern, d.flags, d.text, d.limit);" +
      " if (typeof d.replacement === 'string') r.replaced = d.text.replace(new RegExp(d.pattern, d.flags), d.replacement);" +
      " self.postMessage({ id: d.id, ok: true, result: r });" +
      " } catch (err) { self.postMessage({ id: d.id, ok: false, error: String(err && err.message || err) }); } };";
  };

  // ------------------------------------------------------------------- cron
  var MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  var DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  var CRON_MACROS = {
    "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *", "@monthly": "0 0 1 * *",
    "@weekly": "0 0 * * 0", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@hourly": "0 * * * *"
  };
  var CRON_FIELDS = {
    second: { min: 0, max: 59, label: "second" },
    minute: { min: 0, max: 59, label: "minute" },
    hour: { min: 0, max: 23, label: "hour" },
    dom: { min: 1, max: 31, label: "day-of-month" },
    month: { min: 1, max: 12, label: "month",
      names: { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 } },
    dow: { min: 0, max: 7, top: 6, label: "day-of-week",
      names: { SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6 } },
    year: { min: 1970, max: 2199, label: "year" }
  };
  function cronError(msg) { var e = new Error(msg); e.name = "CronError"; return e; }
  function ordinal(n) {
    var s = ["th", "st", "nd", "rd"], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }
  function listJoin(arr, conj) {
    if (arr.length <= 1) return arr.join("");
    return arr.slice(0, -1).join(", ") + " " + (conj || "and") + " " + arr[arr.length - 1];
  }
  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  function cronValue(token, kind, quartzDow) {
    var def = CRON_FIELDS[kind], v;
    if (/^\d+$/.test(token)) {
      v = parseInt(token, 10);
      if (kind === "dow" && quartzDow) {
        if (v < 1 || v > 7) throw cronError("Day-of-week " + v + " is out of range (1-7, where 1 is Sunday in this format).");
        return v - 1;
      }
    }
    else if (def.names && hasOwn.call(def.names, token)) return def.names[token];
    else throw cronError("'" + token + "' is not a valid value in the " + def.label + " field.");
    if (v < def.min || v > def.max) {
      throw cronError(def.label.charAt(0).toUpperCase() + def.label.slice(1) + " " + v + " is out of range (" + def.min + "-" + def.max + ").");
    }
    return kind === "dow" ? v % 7 : v;
  }

  function parseCronField(text, kind, quartzDow) {
    var def = CRON_FIELDS[kind], up = text.toUpperCase();
    var val = function (t) { return cronValue(t, kind, quartzDow); };
    var top = def.top != null ? def.top : def.max;
    var field = { text: text, kind: kind, star: up.charAt(0) === "*" || up.charAt(0) === "?", parts: [], specials: [], values: [] };
    if (up.indexOf("?") >= 0 && up !== "?") throw cronError("Use ? on its own in the " + def.label + " field.");
    if (up === "?" && kind !== "dom" && kind !== "dow") throw cronError("? is only allowed in the day-of-month and day-of-week fields.");
    up.split(",").forEach(function (item) {
      var m;
      if (item === "") throw cronError("The " + def.label + " field '" + text + "' has an empty list item.");
      if (kind === "dom") {
        if (item === "L") { field.specials.push({ type: "last" }); return; }
        if (item === "LW") { field.specials.push({ type: "lastWeekday" }); return; }
        if ((m = /^L-(\d+)$/.exec(item))) {
          if (+m[1] > 30) throw cronError("L-" + m[1] + " is too far before the end of the month.");
          field.specials.push({ type: "lastOffset", offset: +m[1] }); return;
        }
        if ((m = /^(\d+)W$/.exec(item))) {
          field.specials.push({ type: "nearestWeekday", day: cronValue(m[1], "dom", false) }); return;
        }
      }
      if (kind === "dow") {
        if ((m = /^(\d|[A-Z]{3})L$/.exec(item))) { field.specials.push({ type: "lastDow", dow: val(m[1]) }); return; }
        if ((m = /^(\d|[A-Z]{3})#(\d)$/.exec(item))) {
          if (+m[2] < 1 || +m[2] > 5) throw cronError("In " + item + " the number after # must be 1-5 (which week of the month).");
          field.specials.push({ type: "nthDow", dow: val(m[1]), nth: +m[2] }); return;
        }
      }
      var step = 1, base = item, slash = item.indexOf("/");
      if (slash >= 0) {
        base = item.slice(0, slash);
        var st = item.slice(slash + 1);
        if (!/^\d+$/.test(st) || +st < 1) throw cronError("The step in '" + item + "' must be a whole number of at least 1.");
        step = +st;
      }
      var part;
      if (base === "*" || base === "?") {
        if (base === "?" && slash >= 0) throw cronError("? cannot have a step.");
        part = { type: slash >= 0 ? "step" : "all", from: def.min, to: top, step: step };
      } else if (base.indexOf("-") > 0) {
        var ab = base.split("-");
        if (ab.length !== 2) throw cronError("'" + item + "' is not a valid range.");
        var from = val(ab[0]), to = kind === "dow" && !quartzDow && /^7$/.test(ab[1]) ? 7 : val(ab[1]);
        if (kind === "dow" && to === 0 && from > 0) to = 7; // FRI-SUN
        if (from > to) {
          throw cronError("The range " + base + " in the " + def.label + " field runs backwards. Write it as two parts, for example " +
            ab[0] + "-" + (kind === "dow" ? "SAT" : top) + "," + (kind === "dow" ? "SUN" : def.min) + "-" + ab[1] + ".");
        }
        part = { type: "range", from: from, to: to, step: step };
      } else if (base === "") {
        throw cronError("'" + item + "' is missing a value before the /.");
      } else {
        var v = val(base);
        part = slash >= 0 ? { type: "startStep", from: v, to: top, step: step } : { type: "value", from: v, to: v, step: 1 };
      }
      field.parts.push(part);
    });
    var seen = {};
    field.parts.forEach(function (p) {
      for (var v = p.from; v <= p.to; v += p.step) seen[kind === "dow" ? v % 7 : v] = true;
    });
    field.values = Object.keys(seen).map(Number).sort(function (a, b) { return a - b; });
    field.set = seen;
    return field;
  }

  var CRON_FORMATS = {
    unix: { label: "Standard cron (minute hour day month weekday)", names: ["minute", "hour", "dom", "month", "dow"] },
    spring: { label: "6 fields with seconds first (Spring, node-cron)", names: ["second", "minute", "hour", "dom", "month", "dow"] },
    quartz: { label: "Quartz (seconds first, optional year; weekday 1 = Sunday)", names: ["second", "minute", "hour", "dom", "month", "dow", "year"], quartzDow: true },
    aws: { label: "AWS EventBridge (minute hour day month weekday year; weekday 1 = Sunday)", names: ["minute", "hour", "dom", "month", "dow", "year"], quartzDow: true }
  };
  /** Which format a list of fields is in: unix (5), quartz (7), or for 6 fields aws (year last / ? in AWS spots) or spring. */
  function detectCronFormat(tokens) {
    if (tokens.length === 5) return "unix";
    if (tokens.length === 7) return "quartz";
    if (tokens.length === 6) {
      if (tokens[2] === "?" || tokens[4] === "?" || /(?:^|[^\d])(?:19[7-9]\d|2[01]\d\d)(?:[^\d]|$)/.test(tokens[5])) return "aws";
      return "spring";
    }
    return null;
  }
  /**
   * Parses a cron expression: 5 fields (minute hour day-of-month month
   * day-of-week), 6 (seconds first, or AWS with the year last), 7 (Quartz),
   * or a shortcut such as @daily. Supports names, lists, ranges, steps, ? and
   * the L, W and # day forms. opts.format: "auto" (default), "unix",
   * "spring", "quartz" or "aws". Throws an Error with a plain-English message.
   */
  function parseCron(expr, opts) {
    var raw = String(expr == null ? "" : expr).trim().replace(/\s+/g, " ");
    if (!raw) throw cronError("Enter a cron expression, such as */15 * * * *.");
    var wrapped = /^cron\(\s*([\s\S]*?)\s*\)$/i.exec(raw); // AWS EventBridge: cron(0 12 * * ? *)
    if (wrapped) {
      raw = wrapped[1];
      if (raw.split(" ").length === 6 && !(opts && opts.format && opts.format !== "auto")) opts = { format: "aws" };
    }
    var macro = null;
    if (raw.charAt(0) === "@") {
      var key = raw.toLowerCase();
      if (key === "@reboot") return { macro: "@reboot", reboot: true, expression: raw, fields: null, hasSeconds: false, format: "unix", formatLabel: CRON_FORMATS.unix.label };
      if (!hasOwn.call(CRON_MACROS, key)) throw cronError("Unknown shortcut " + raw + ". Use @yearly, @annually, @monthly, @weekly, @daily, @midnight, @hourly or @reboot.");
      macro = key;
      raw = CRON_MACROS[key];
    }
    var tokens = raw.split(" ");
    var want = opts && opts.format && opts.format !== "auto" ? opts.format : null;
    var format = macro ? "unix" : (want || detectCronFormat(tokens));
    if (!format || !hasOwn.call(CRON_FORMATS, format)) {
      throw cronError("A cron expression has 5 fields (minute, hour, day of month, month, day of week), or 6 with seconds first. This one has " + tokens.length + ".");
    }
    var fmt = CRON_FORMATS[format], names = fmt.names.slice(0, tokens.length);
    if (tokens.length !== fmt.names.length && !(format === "quartz" && tokens.length === 6)) {
      throw cronError(fmt.label + " needs " + fmt.names.length + " fields; this expression has " + tokens.length + ".");
    }
    var fields = {};
    names.forEach(function (n, i) { fields[n] = parseCronField(tokens[i], n, !!fmt.quartzDow); });
    if (!fields.dom.specials.length && !fields.dow.specials.length && fields.month.values.length) {
      // Reject day-of-month values that never exist in the chosen months (e.g. 30 2).
      var maxDay = 0;
      fields.month.values.forEach(function (mo) { maxDay = Math.max(maxDay, [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1]); });
      if (fields.dom.values[0] > maxDay && fields.dow.star) {
        throw cronError("Day " + fields.dom.values[0] + " never occurs in " + listJoin(fields.month.values.map(function (m) { return MONTH_NAMES[m - 1]; })) + ", so this never runs.");
      }
    }
    return { macro: macro, reboot: false, expression: raw, fields: fields, hasSeconds: !!fields.second, hasYear: !!fields.year, names: names,
      format: format, formatLabel: fmt.label, quartzDow: !!fmt.quartzDow };
  }

  function isSingle(f) { return f.parts.length === 1 && f.parts[0].type === "value" && !f.specials.length; }
  function isAny(f) { return f.parts.length === 1 && f.parts[0].type === "all" && !f.specials.length; }
  function onlyValues(f) { return !f.specials.length && f.parts.every(function (p) { return p.type === "value"; }); }
  function oneRange(f) { return f.parts.length === 1 && f.parts[0].type === "range" && f.parts[0].step === 1 && !f.specials.length; }
  function evenStep(f, size) { return f.parts.length === 1 && f.parts[0].type === "step" && size % f.parts[0].step === 0 && !f.specials.length; }
  function clock(h, m, s) { return pad2(h) + ":" + pad2(m) + (s ? ":" + pad2(s) : ""); }

  function genericParts(f, unit, fmt) {
    return listJoin(f.parts.map(function (p) {
      var every = p.step > 1 ? "every " + ordinal(p.step) + " " + unit : "every " + unit;
      if (p.type === "all") return "every " + unit;
      if (p.type === "value") return unit + " " + fmt(p.from);
      if (p.type === "step") return every;
      return every + " from " + fmt(p.from) + " through " + fmt(p.to);
    }));
  }
  function secondsPhrase(S) {
    if (isAny(S)) return "every second";
    if (evenStep(S, 60)) return "every " + S.parts[0].step + " seconds";
    if (S.parts.length === 1 && S.parts[0].type === "step" && !S.specials.length) return "every " + ordinal(S.parts[0].step) + " second (seconds " + shortList(S.values) + ")";
    if (onlyValues(S)) return "at " + (S.values.length === 1 ? "second " : "seconds ") + listJoin(S.values.map(String)) + " of the minute";
    if (oneRange(S)) return "every second from second " + S.parts[0].from + " through " + S.parts[0].to;
    return genericParts(S, "second", String);
  }
  function minutesPhrase(M, bySeconds, everyHour) {
    if (isAny(M)) return bySeconds ? null : "every minute";
    if (!bySeconds && everyHour && isSingle(M)) return M.values[0] === 0 ? "every hour, on the hour" : "at minute " + M.values[0] + " of every hour";
    if (evenStep(M, 60)) return "every " + M.parts[0].step + " minutes";
    if (M.parts.length === 1 && M.parts[0].type === "step" && !M.specials.length) return "every " + ordinal(M.parts[0].step) + " minute (minutes " + shortList(M.values) + ")";
    if (onlyValues(M)) {
      return (bySeconds ? "during " : "at ") + (M.values.length === 1 ? "minute " : "minutes ") + listJoin(M.values.map(String)) + " past the hour";
    }
    if (oneRange(M)) return "every minute from minute " + M.parts[0].from + " through " + M.parts[0].to + " past the hour";
    return genericParts(M, "minute", String);
  }
  function hoursPhrase(H) {
    if (isAny(H)) return null;
    if (evenStep(H, 24)) return "every " + (H.parts[0].step === 1 ? "hour" : H.parts[0].step + " hours");
    if (isSingle(H)) return "between " + clock(H.values[0], 0) + " and " + clock(H.values[0], 59);
    if (oneRange(H)) return "between " + clock(H.parts[0].from, 0) + " and " + clock(H.parts[0].to, 59);
    if (onlyValues(H)) return "during the " + listJoin(H.values.map(function (h) { return clock(h, 0); })) + " hours";
    if (H.parts.length === 1 && H.parts[0].step > 1 && !H.specials.length) {
      var p0 = H.parts[0], last = H.values[H.values.length - 1];
      if (p0.type === "range") return "every " + ordinal(p0.step) + " hour from " + clock(p0.from, 0) + " through " + clock(last, 0);
      if (p0.type === "startStep") return "every " + ordinal(p0.step) + " hour from " + clock(p0.from, 0) + " through " + clock(last, 0);
      return "every " + ordinal(p0.step) + " hour (" + shortList(H.values.map(function (h) { return clock(h, 0); })) + ")";
    }
    return genericParts(H, "hour", String);
  }
  function describeTime(S, M, H) {
    var sec0 = !S || (isSingle(S) && S.values[0] === 0);
    var sv = S && isSingle(S) ? S.values[0] : 0;
    if ((!S || isSingle(S)) && isSingle(M) && isSingle(H)) return "at " + clock(H.values[0], M.values[0], sv);
    if ((!S || isSingle(S)) && isSingle(M) && !H.specials.length && (onlyValues(H) ? H.values.length <= 12 : H.values.length <= 6)) {
      return "at " + listJoin(H.values.map(function (h) { return clock(h, M.values[0], sv); }));
    }
    if ((!S || isSingle(S)) && onlyValues(M) && isSingle(H) && M.values.length <= 12) {
      return "at " + listJoin(M.values.map(function (m) { return clock(H.values[0], m, sv); }));
    }
    if (sec0 && isSingle(M) && oneRange(H)) {
      return "every hour from " + clock(H.parts[0].from, M.values[0]) + " through " + clock(H.parts[0].to, M.values[0]);
    }
    var segs = [];
    var sp = sec0 ? null : secondsPhrase(S);
    var hp = hoursPhrase(H);
    if (!sp && isSingle(M) && hp && /^every /.test(hp)) {
      return hp + ", " + (M.values[0] === 0 ? "on the hour" : "at minute " + M.values[0]);
    }
    if (sp) segs.push(sp);
    var mp = minutesPhrase(M, !!sp, isAny(H));
    if (mp) segs.push(mp);
    if (hp) segs.push(hp);
    if (!segs.length) segs.push("every minute");
    return segs.join(", ");
  }
  function shortList(vals) {
    var s = vals.map(String);
    return s.length > 8 ? s.slice(0, 3).join(", ") + ", ... " + s[s.length - 1] : listJoin(s);
  }
  function domPhrase(D) {
    var bits = [];
    if (D.parts.length && !isAny(D) && D.text !== "?") {
      var p0 = D.parts[0];
      if (D.parts.every(function (p) { return p.type === "value"; })) {
        bits.push((D.values.length === 1 ? "on day " : "on days ") + listJoin(D.values.map(String)) + " of the month");
      } else if (D.parts.length === 1 && p0.type === "range" && p0.step === 1) {
        bits.push("on days " + p0.from + " through " + p0.to + " of the month");
      } else if (D.parts.length === 1) {
        bits.push("on every " + ordinal(p0.step) + " day of the month from day " + p0.from + " (days " + shortList(D.values) + ")");
      } else {
        bits.push("on days " + shortList(D.values) + " of the month");
      }
    }
    D.specials.forEach(function (s) {
      if (s.type === "last") bits.push("on the last day of the month");
      else if (s.type === "lastWeekday") bits.push("on the last weekday (Monday to Friday) of the month");
      else if (s.type === "lastOffset") bits.push(s.offset === 0 ? "on the last day of the month" : "on the day " + s.offset + (s.offset === 1 ? " day" : " days") + " before the last day of the month");
      else if (s.type === "nearestWeekday") bits.push("on the weekday nearest day " + s.day + " of the month");
    });
    return bits.length ? listJoin(bits) : null;
  }
  // "a Monday or a Friday" style condition used when both day fields must match.
  function dowCondition(W) {
    var bits = [];
    if (W.parts.length && !isAny(W) && W.text !== "?") {
      if (oneRange(W) && W.values.length > 2) bits.push("a weekday from " + DAY_NAMES[W.parts[0].from] + " through " + DAY_NAMES[W.parts[0].to % 7]);
      else bits.push(listJoin(W.values.map(function (d) { return "a " + DAY_NAMES[d]; }), "or"));
    }
    var NTH = ["", "first", "second", "third", "fourth", "fifth"];
    W.specials.forEach(function (s) {
      if (s.type === "lastDow") bits.push("the last " + DAY_NAMES[s.dow] + " of the month");
      else if (s.type === "nthDow") bits.push("the " + NTH[s.nth] + " " + DAY_NAMES[s.dow] + " of the month");
    });
    return listJoin(bits, "or");
  }
  function dowPhrase(W) {
    var bits = [];
    if (W.parts.length && !isAny(W) && W.text !== "?") {
      if (oneRange(W) && W.values.length > 2) bits.push(DAY_NAMES[W.parts[0].from] + " through " + DAY_NAMES[W.parts[0].to % 7]);
      else bits.push("on " + listJoin(W.values.map(function (d) { return DAY_NAMES[d]; })));
    }
    var NTH = ["", "first", "second", "third", "fourth", "fifth"];
    W.specials.forEach(function (s) {
      if (s.type === "lastDow") bits.push("on the last " + DAY_NAMES[s.dow] + " of the month");
      else if (s.type === "nthDow") bits.push("on the " + NTH[s.nth] + " " + DAY_NAMES[s.dow] + " of the month");
    });
    return bits.length ? listJoin(bits) : null;
  }
  function monthPhrase(Mo) {
    if (isAny(Mo)) return null;
    if (isSingle(Mo)) return "only in " + MONTH_NAMES[Mo.values[0] - 1];
    if (oneRange(Mo)) return MONTH_NAMES[Mo.parts[0].from - 1] + " through " + MONTH_NAMES[Mo.parts[0].to - 1];
    return "in " + listJoin(Mo.values.map(function (m) { return MONTH_NAMES[m - 1]; }));
  }
  function yearPhrase(Y) {
    if (isAny(Y)) return null;
    if (isSingle(Y)) return "only in " + Y.values[0];
    if (oneRange(Y)) return "from " + Y.parts[0].from + " through " + Y.parts[0].to;
    if (Y.values.length <= 6) return "in " + listJoin(Y.values.map(String));
    return genericParts(Y, "year", String);
  }
  /** Plain-English description of a parsed cron expression (or an expression string). */
  function describeCron(parsed) {
    if (typeof parsed === "string") parsed = parseCron(parsed);
    if (parsed.reboot) return "Runs once, when the cron service starts (usually at system boot).";
    var f = parsed.fields, segs = [describeTime(f.second, f.minute, f.hour)];
    if (isSingle(f.dom) && isSingle(f.month) && (isAny(f.dow) || f.dow.text === "?")) {
      segs.push("on " + MONTH_NAMES[f.month.values[0] - 1] + " " + f.dom.values[0]);
      if (f.year) { var y1 = yearPhrase(f.year); if (y1) segs.push(y1); }
      var s1 = segs.join(", ");
      return s1.charAt(0).toUpperCase() + s1.slice(1) + ".";
    }
    var dp = domPhrase(f.dom), wp = dowPhrase(f.dow);
    if (dp && wp) {
      if (!f.dom.star && !f.dow.star) segs.push(dp + ", or " + wp + " (either one is enough)");
      else segs.push(dp + ", but only if that day is " + dowCondition(f.dow));
    } else if (dp) segs.push(dp);
    else if (wp) segs.push(wp);
    var mp = monthPhrase(f.month);
    if (mp) segs.push(mp);
    if (f.year) { var yp = yearPhrase(f.year); if (yp) segs.push(yp); }
    var s = segs.join(", ");
    return s.charAt(0).toUpperCase() + s.slice(1) + ".";
  }
  /** One row per field: { name, label, text, meaning, values }. */
  function cronBreakdown(parsed) {
    if (typeof parsed === "string") parsed = parseCron(parsed);
    if (parsed.reboot) return [];
    var LABELS = { second: "Second", minute: "Minute", hour: "Hour", dom: "Day of month", month: "Month", dow: "Day of week", year: "Year" };
    return parsed.names.map(function (n) {
      var f = parsed.fields[n], def = CRON_FIELDS[n], fmt = String;
      if (n === "month") fmt = function (v) { return MONTH_NAMES[v - 1].slice(0, 3); };
      if (n === "dow") fmt = function (v) { return DAY_NAMES[v].slice(0, 3); };
      var meaning;
      if (f.text === "?") meaning = "no specific value (?)";
      else if (isAny(f)) meaning = "every value (" + fmt(def.min) + "-" + fmt(def.top != null ? def.top : def.max) + ")";
      else {
        var vals = f.values.map(fmt);
        meaning = vals.length > 16 ? vals.slice(0, 8).join(", ") + ", ... " + vals.slice(-2).join(", ") + " (" + vals.length + " values)" : vals.join(", ");
        var sp = n === "dom" ? domPhrase({ parts: [], specials: f.specials, text: "" }) : n === "dow" ? dowPhrase({ parts: [], specials: f.specials, text: "" }) : null;
        if (sp) meaning = (meaning ? meaning + "; " : "") + sp.replace(/^on /, "");
      }
      return { name: n, label: LABELS[n], text: f.text, meaning: meaning, values: f.values.slice() };
    });
  }

  function daysInMonth(y, m0) { return new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate(); }
  function cronDayMatches(f, y, m0, d, wd) {
    var last = daysInMonth(y, m0);
    function domOk() {
      if (f.dom.set[d]) return true;
      for (var i = 0; i < f.dom.specials.length; i++) {
        var s = f.dom.specials[i];
        if (s.type === "last" && d === last) return true;
        if (s.type === "lastOffset" && d === last - s.offset) return true;
        if (s.type === "lastWeekday") {
          var lw = last, lwd = (wd + (last - d)) % 7;
          if (lwd === 0) lw = last - 2; else if (lwd === 6) lw = last - 1;
          if (d === lw) return true;
        }
        if (s.type === "nearestWeekday" && s.day <= last) {
          var t = s.day, twd = ((wd + (t - d)) % 7 + 7) % 7;
          if (twd === 6) t = t === 1 ? 3 : t - 1;
          else if (twd === 0) t = t === last ? t - 2 : t + 1;
          if (d === t) return true;
        }
      }
      return false;
    }
    function dowOk() {
      if (f.dow.set[wd]) return true;
      for (var i = 0; i < f.dow.specials.length; i++) {
        var s = f.dow.specials[i];
        if (s.type === "lastDow" && wd === s.dow && d + 7 > last) return true;
        if (s.type === "nthDow" && wd === s.dow && Math.ceil(d / 7) === s.nth) return true;
      }
      return false;
    }
    var domAny = f.dom.star && !f.dom.specials.length && (f.dom.text === "?" || isAny(f.dom));
    var dowAny = f.dow.star && !f.dow.specials.length && (f.dow.text === "?" || isAny(f.dow));
    if (domAny && dowAny) return true;
    if (domAny) return dowOk();
    if (dowAny) return domOk();
    // Classic cron: when both fields are restricted (neither starts with * or ?), either may match.
    if (!f.dom.star && !f.dow.star) return domOk() || dowOk();
    return domOk() && dowOk();
  }
  /**
   * The next run times after opts.from (default now) as Date objects.
   * opts: { count: 5, from: Date|number, utc: false }. Local time by default.
   * Stops after searching about 30 years (or the year field's range).
   */
  function cronNextRuns(parsed, opts) {
    if (typeof parsed === "string") parsed = parseCron(parsed);
    opts = opts || {};
    if (parsed.reboot) return [];
    var count = opts.count > 0 ? Math.min(opts.count, 100) : 5, utc = !!opts.utc, f = parsed.fields;
    var unit = parsed.hasSeconds ? 1000 : 60000;
    var d = new Date(opts.from != null ? +new Date(opts.from) : Date.now());
    var P = utc ? "UTC" : "";
    function get(n) { return d["get" + P + n](); }
    function set(n, args) { d["set" + P + n].apply(d, args); }
    function jump(fn) { var prev = +d; fn(); if (+d <= prev) d = new Date(prev + unit); }
    d = new Date(Math.floor(+d / unit) * unit + unit);
    var startYear = get("FullYear");
    var endYear = f.year ? f.year.values[f.year.values.length - 1] : startYear + 30;
    var out = [], guard = 0;
    while (out.length < count && guard++ < 200000) {
      var y = get("FullYear");
      if (y > endYear) break;
      if (f.year && !f.year.set[y]) {
        var ny = null;
        for (var i = 0; i < f.year.values.length; i++) if (f.year.values[i] > y) { ny = f.year.values[i]; break; }
        if (ny == null) break;
        jump(function () { set("FullYear", [ny, 0, 1]); set("Hours", [0, 0, 0, 0]); });
        continue;
      }
      if (!f.month.set[get("Month") + 1]) { jump(function () { set("Month", [get("Month") + 1, 1]); set("Hours", [0, 0, 0, 0]); }); continue; }
      if (!cronDayMatches(f, y, get("Month"), get("Date"), get("Day"))) { jump(function () { set("Date", [get("Date") + 1]); set("Hours", [0, 0, 0, 0]); }); continue; }
      if (!f.hour.set[get("Hours")]) { jump(function () { set("Hours", [get("Hours") + 1, 0, 0, 0]); }); continue; }
      if (!f.minute.set[get("Minutes")]) { jump(function () { set("Minutes", [get("Minutes") + 1, 0, 0]); }); continue; }
      if (f.second && !f.second.set[get("Seconds")]) { jump(function () { set("Seconds", [get("Seconds") + 1, 0]); }); continue; }
      out.push(new Date(+d));
      d = new Date(+d + unit);
    }
    return out;
  }
  C.parseCron = parseCron;
  C.detectCronFormat = detectCronFormat;
  C.describeCron = describeCron;
  C.cronBreakdown = cronBreakdown;
  C.cronNextRuns = cronNextRuns;

  // ------------------------------------------------------------ JSON Schema
  var JS_TYPES = ["string", "number", "integer", "boolean", "object", "array", "null"];
  function isPlainObject(x) { return x !== null && typeof x === "object" && !Array.isArray(x); }
  function typeMatches(t, x) {
    switch (t) {
      case "null": return x === null;
      case "boolean": return typeof x === "boolean";
      case "string": return typeof x === "string";
      case "number": return typeof x === "number" && isFinite(x);
      case "integer": return typeof x === "number" && isFinite(x) && Math.floor(x) === x;
      case "array": return Array.isArray(x);
      case "object": return isPlainObject(x);
    }
    return false;
  }
  function typeWord(x) {
    if (x === null) return "null";
    if (Array.isArray(x)) return "an array";
    if (typeof x === "number") return Math.floor(x) === x ? "an integer (" + x + ")" : "a number (" + x + ")";
    if (typeof x === "string") return "a string";
    if (typeof x === "boolean") return "a boolean (" + x + ")";
    return "an object";
  }
  function typeArticle(t) { return t === "null" ? "null" : (/^[aeiou]/.test(t) ? "an " : "a ") + t; }
  function deepEqual(a, b) {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    var i;
    if (Array.isArray(a)) {
      if (a.length !== b.length) return false;
      for (i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
      return true;
    }
    var ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (i = 0; i < ka.length; i++) if (!hasOwn.call(b, ka[i]) || !deepEqual(a[ka[i]], b[ka[i]])) return false;
    return true;
  }
  function canonicalJson(x) {
    if (x === null || typeof x !== "object") return JSON.stringify(x);
    if (Array.isArray(x)) return "[" + x.map(canonicalJson).join(",") + "]";
    return "{" + Object.keys(x).sort().map(function (k) { return JSON.stringify(k) + ":" + canonicalJson(x[k]); }).join(",") + "}";
  }
  function pointerEscape(k) { return String(k).replace(/~/g, "~0").replace(/\//g, "~1"); }
  function pointerOf(segs) { return segs.map(function (s) { return "/" + pointerEscape(s); }).join(""); }
  function friendlyPath(segs) {
    return "$" + segs.map(function (s) {
      return typeof s === "number" ? "[" + s + "]" : /^[A-Za-z_$][\w$]*$/.test(s) ? "." + s : "[" + JSON.stringify(s) + "]";
    }).join("");
  }
  function shortJson(v) {
    var s = JSON.stringify(v);
    if (s === undefined) s = String(v);
    return s.length > 60 ? s.slice(0, 57) + "..." : s;
  }
  function codePointLength(s) { return s.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "_").length; }
  function validDate(y, m, d) {
    var leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
    return m >= 1 && m <= 12 && d >= 1 && d <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
  }
  function validOffset(sign, hh, mm) { return !sign || (+hh <= 23 && +mm <= 59); }
  function isIpv4(s) { return /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/.test(s); }
  function isIpv6(s) {
    var m = /^(.*:)((?:\d{1,3}\.){3}\d{1,3})$/.exec(s);
    if (m) { if (!isIpv4(m[2])) return false; s = m[1] + "0:0"; }
    var halves = s.split("::");
    if (halves.length > 2) return false;
    var groups = function (str) { return str === "" ? [] : str.split(":"); };
    var all = groups(halves[0]).concat(halves.length === 2 ? groups(halves[1]) : []);
    for (var i = 0; i < all.length; i++) if (!/^[0-9a-f]{1,4}$/i.test(all[i])) return false;
    return halves.length === 2 ? all.length <= 7 : all.length === 8;
  }
  var SCHEMA_FORMATS = {
    "date-time": function (s) {
      var m = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/.exec(s);
      return !!m && validDate(+m[1], +m[2], +m[3]) && +m[4] <= 23 && +m[5] <= 59 && +m[6] <= 60 && validOffset(m[7], m[8], m[9]);
    },
    date: function (s) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s); return !!m && validDate(+m[1], +m[2], +m[3]); },
    time: function (s) {
      var m = /^(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/.exec(s);
      return !!m && +m[1] <= 23 && +m[2] <= 59 && +m[3] <= 60 && validOffset(m[4], m[5], m[6]);
    },
    email: function (s) {
      var at = s.lastIndexOf("@");
      if (at < 1 || at > 64) return false;
      var local = s.slice(0, at), domain = s.slice(at + 1);
      return /^[A-Za-z0-9!#$%&'*+\/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+\/=?^_`{|}~-]+)*$/.test(local) && SCHEMA_FORMATS.hostname(domain) && domain.indexOf(".") > 0;
    },
    hostname: function (s) {
      return s.length > 0 && s.length <= 253 && s.replace(/\.$/, "").split(".").every(function (l) { return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(l); });
    },
    ipv4: isIpv4,
    ipv6: isIpv6,
    uri: function (s) { return /^[A-Za-z][A-Za-z0-9+.\-]*:[^\s]*$/.test(s); },
    "uri-reference": function (s) { return !/\s/.test(s); },
    uuid: function (s) { return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s); },
    regex: function (s) { try { new RegExp(s, "u"); return true; } catch (e) { try { new RegExp(s); return true; } catch (e2) { return false; } } },
    "json-pointer": function (s) { return /^(?:\/(?:[^~\/]|~[01])*)*$/.test(s); },
    "relative-json-pointer": function (s) { return /^(?:0|[1-9]\d*)(?:#|(?:\/(?:[^~\/]|~[01])*)*)$/.test(s); }
  };
  var FORMAT_HINTS = {
    "date-time": " (for example 2024-05-01T13:45:00Z)", date: " (YYYY-MM-DD)", time: " with a time zone (for example 13:45:00Z)",
    email: " address", uri: " with a scheme (for example https://example.com)", uuid: " (8-4-4-4-12 hex digits)",
    ipv4: " address (four numbers 0-255)", ipv6: " address", hostname: ""
  };

  /**
   * Validates data against a JSON Schema (draft-07 keywords; $ref inside the
   * document; 2019-09/2020-12 extras when $schema says so). Returns
   * { valid, errors: [{ path, instancePath, schemaPath, keyword, message, causes? }],
   *   schemaProblems: [{ schemaPath, message }], unknownFormats: [] }.
   */
  function validateJsonSchema(schema, data, options) {
    options = options || {};
    var errors = [], problems = [], problemSeen = {}, unknownFormats = {}, regexCache = {};
    var modern = isPlainObject(schema) && /2019-09|2020-12/.test(String(schema.$schema || ""));
    var ids = {}, anchors = {}, active = {}, depth = 0;

    function problem(sp, msg) {
      if (problemSeen[sp + msg]) return;
      problemSeen[sp + msg] = true;
      problems.push({ schemaPath: sp, message: msg });
    }
    (function collect(s, ptr) {
      if (!s || typeof s !== "object") return;
      if (Array.isArray(s)) { s.forEach(function (x, i) { collect(x, ptr + "/" + i); }); return; }
      var id = typeof s.$id === "string" ? s.$id : (typeof s.id === "string" ? s.id : null);
      if (id) {
        if (id.charAt(0) === "#") anchors[id.slice(1)] = { schema: s, ptr: ptr };
        else ids[id.replace(/#$/, "")] = { schema: s, ptr: ptr };
      }
      if (typeof s.$anchor === "string") anchors[s.$anchor] = { schema: s, ptr: ptr };
      for (var k in s) {
        if (hasOwn.call(s, k) && k !== "enum" && k !== "const" && k !== "examples" && k !== "default") collect(s[k], ptr + "/" + pointerEscape(k));
      }
    })(schema, "#");

    function resolveRef(ref) {
      var hashAt = ref.indexOf("#"), base = hashAt >= 0 ? ref.slice(0, hashAt) : ref, frag = hashAt >= 0 ? ref.slice(hashAt + 1) : "";
      var start = { schema: schema, ptr: "#" };
      if (base) {
        var rootId = isPlainObject(schema) && typeof schema.$id === "string" ? schema.$id.replace(/#$/, "") : null;
        if (base === rootId) start = { schema: schema, ptr: "#" };
        else if (hasOwn.call(ids, base)) start = ids[base];
        else throw new Error("the external $ref \"" + ref + "\" cannot be loaded here; only references inside this schema (such as #/definitions/name) are followed");
      }
      if (frag === "") return start;
      if (frag.charAt(0) !== "/") {
        if (hasOwn.call(anchors, frag)) return anchors[frag];
        throw new Error("$ref \"" + ref + "\" points to an anchor that is not defined in this schema");
      }
      var node = start.schema, ptr = start.ptr, segs = frag.slice(1).split("/");
      for (var i = 0; i < segs.length; i++) {
        var key = segs[i];
        try { key = decodeURIComponent(key); } catch (e) { /* keep raw */ }
        key = key.replace(/~1/g, "/").replace(/~0/g, "~");
        if (node !== null && typeof node === "object" && hasOwn.call(node, key)) { node = node[key]; ptr += "/" + pointerEscape(key); }
        else throw new Error("$ref \"" + ref + "\" cannot be resolved: nothing is called \"" + key + "\" at " + ptr);
      }
      return { schema: node, ptr: ptr };
    }
    function regex(p, sp) {
      if (hasOwn.call(regexCache, p)) return regexCache[p];
      var re = null;
      try { re = new RegExp(p, "u"); }
      catch (e) {
        try { re = new RegExp(p); } catch (e2) { problem(sp, "\"" + p + "\" is not a valid regular expression: " + e2.message); }
      }
      regexCache[p] = re;
      return re;
    }
    function push(out, segs, sp, keyword, message, extra) {
      var e = { path: friendlyPath(segs), instancePath: pointerOf(segs), schemaPath: sp + "/" + keyword, keyword: keyword, message: message };
      if (extra) for (var k in extra) e[k] = extra[k];
      out.push(e);
    }
    function best(branches) {
      var pick = null;
      branches.forEach(function (b) { if (!pick || b.errors.length < pick.errors.length) pick = b; });
      return pick ? pick.errors.slice(0, 6).map(function (e) { var c = {}; for (var k in e) c[k] = e[k]; c.branch = pick.index; return c; }) : [];
    }
    function v(s, x, segs, sp, out) {
      if (s === true || s === undefined) return;
      if (s === false) { push(out, segs, sp, "false", "is not allowed here (the schema is false)"); return; }
      if (s === null || typeof s !== "object" || Array.isArray(s)) { problem(sp, "is not a schema: expected an object, true or false"); return; }
      if (depth > 250) throw new Error("The schema nests too deeply; check for a $ref loop.");
      depth++;
      try { check(s, x, segs, sp, out); } finally { depth--; }
    }
    function check(s, x, segs, sp, out) {
      var i;
      if (typeof s.$ref === "string") {
        var target = null;
        try { target = resolveRef(s.$ref); }
        catch (e) { problem(sp + "/$ref", e.message); push(out, segs, sp, "$ref", "could not be checked: " + e.message); }
        if (target) {
          var key = target.ptr + "|" + pointerOf(segs);
          if (!active[key]) {
            active[key] = true;
            try { v(target.schema, x, segs, target.ptr, out); } finally { delete active[key]; }
          }
        }
        if (!modern) return; // draft-07: keywords next to $ref are ignored
      }
      if (s.type !== undefined) {
        var types = Array.isArray(s.type) ? s.type : [s.type];
        var unknown = types.filter(function (t) { return JS_TYPES.indexOf(t) < 0; });
        if (unknown.length) problem(sp + "/type", "unknown type " + unknown.map(shortJson).join(", ") + " (use string, number, integer, boolean, object, array or null)");
        var known = types.filter(function (t) { return JS_TYPES.indexOf(t) >= 0; });
        if (known.length && !known.some(function (t) { return typeMatches(t, x); })) {
          push(out, segs, sp, "type", "must be " + listJoin(known.map(function (t) { return typeArticle(String(t)); }), "or") + ", but it is " + typeWord(x));
        }
      }
      if (s.enum !== undefined) {
        if (!Array.isArray(s.enum)) problem(sp + "/enum", "enum must be an array");
        else if (!s.enum.some(function (e) { return deepEqual(e, x); })) {
          push(out, segs, sp, "enum", "must be one of " + listJoin(s.enum.slice(0, 12).map(shortJson), "or") + (s.enum.length > 12 ? " (or " + (s.enum.length - 12) + " more)" : ""));
        }
      }
      if (hasOwn.call(s, "const") && !deepEqual(s.const, x)) push(out, segs, sp, "const", "must be exactly " + shortJson(s.const));

      if (typeof x === "number") {
        if (typeof s.minimum === "number") {
          if (s.exclusiveMinimum === true ? x <= s.minimum : x < s.minimum) push(out, segs, sp, "minimum", "must be " + (s.exclusiveMinimum === true ? "greater than " : "at least ") + s.minimum + " (it is " + x + ")");
        }
        if (typeof s.maximum === "number") {
          if (s.exclusiveMaximum === true ? x >= s.maximum : x > s.maximum) push(out, segs, sp, "maximum", "must be " + (s.exclusiveMaximum === true ? "less than " : "at most ") + s.maximum + " (it is " + x + ")");
        }
        if (typeof s.exclusiveMinimum === "number" && x <= s.exclusiveMinimum) push(out, segs, sp, "exclusiveMinimum", "must be greater than " + s.exclusiveMinimum + " (it is " + x + ")");
        if (typeof s.exclusiveMaximum === "number" && x >= s.exclusiveMaximum) push(out, segs, sp, "exclusiveMaximum", "must be less than " + s.exclusiveMaximum + " (it is " + x + ")");
        if (s.multipleOf !== undefined) {
          if (typeof s.multipleOf !== "number" || s.multipleOf <= 0) problem(sp + "/multipleOf", "multipleOf must be a number greater than 0");
          else {
            var q = x / s.multipleOf;
            if (!isFinite(q) || Math.abs(q - Math.round(q)) > 1e-9 * Math.max(1, Math.abs(q))) push(out, segs, sp, "multipleOf", "must be a multiple of " + s.multipleOf);
          }
        }
      }
      if (typeof x === "string") {
        var len = codePointLength(x);
        if (typeof s.minLength === "number" && len < s.minLength) push(out, segs, sp, "minLength", "must be at least " + s.minLength + " character" + (s.minLength === 1 ? "" : "s") + " long (it has " + len + ")");
        if (typeof s.maxLength === "number" && len > s.maxLength) push(out, segs, sp, "maxLength", "must be at most " + s.maxLength + " character" + (s.maxLength === 1 ? "" : "s") + " long (it has " + len + ")");
        if (typeof s.pattern === "string") {
          var re = regex(s.pattern, sp + "/pattern");
          if (re && !re.test(x)) push(out, segs, sp, "pattern", "must match the pattern " + s.pattern);
        }
        if (typeof s.format === "string") {
          var fmt = SCHEMA_FORMATS[s.format];
          if (!fmt) unknownFormats[s.format] = true;
          else if (!fmt(x)) push(out, segs, sp, "format", "must be a valid " + s.format + (FORMAT_HINTS[s.format] || ""));
        }
      }
      if (Array.isArray(x)) {
        var prefix = null, rest;
        if (Array.isArray(s.prefixItems)) { prefix = s.prefixItems; rest = s.items; }
        else if (Array.isArray(s.items)) { prefix = s.items; rest = s.additionalItems; }
        if (prefix) {
          for (i = 0; i < prefix.length && i < x.length; i++) v(prefix[i], x[i], segs.concat(i), sp + (s.prefixItems ? "/prefixItems/" : "/items/") + i, out);
          if (rest !== undefined) {
            for (i = prefix.length; i < x.length; i++) {
              if (rest === false) { push(out, segs.concat(i), sp, s.prefixItems ? "items" : "additionalItems", "is not allowed: the array may have only " + prefix.length + " item" + (prefix.length === 1 ? "" : "s")); break; }
              v(rest, x[i], segs.concat(i), sp + (s.prefixItems ? "/items" : "/additionalItems"), out);
            }
          }
        } else if (s.items !== undefined) {
          for (i = 0; i < x.length; i++) v(s.items, x[i], segs.concat(i), sp + "/items", out);
        }
        if (typeof s.minItems === "number" && x.length < s.minItems) push(out, segs, sp, "minItems", "must have at least " + s.minItems + " item" + (s.minItems === 1 ? "" : "s") + " (it has " + x.length + ")");
        if (typeof s.maxItems === "number" && x.length > s.maxItems) push(out, segs, sp, "maxItems", "must have at most " + s.maxItems + " item" + (s.maxItems === 1 ? "" : "s") + " (it has " + x.length + ")");
        if (s.uniqueItems === true) {
          var seen = {};
          for (i = 0; i < x.length; i++) {
            var c = canonicalJson(x[i]);
            if (hasOwn.call(seen, c)) { push(out, segs, sp, "uniqueItems", "must not contain duplicates: items " + seen[c] + " and " + i + " are equal"); break; }
            seen[c] = i;
          }
        }
        if (s.contains !== undefined) {
          var matches = 0;
          for (i = 0; i < x.length; i++) { var ce = []; v(s.contains, x[i], segs.concat(i), sp + "/contains", ce); if (!ce.length) matches++; }
          var minC = modern && typeof s.minContains === "number" ? s.minContains : 1;
          if (matches < minC) push(out, segs, sp, "contains", minC === 1 ? "must contain at least one item that matches the contains schema" : "must contain at least " + minC + " items that match the contains schema (found " + matches + ")");
          if (modern && typeof s.maxContains === "number" && matches > s.maxContains) push(out, segs, sp, "maxContains", "must contain at most " + s.maxContains + " items that match the contains schema (found " + matches + ")");
        }
      }
      if (isPlainObject(x)) {
        var keys = Object.keys(x);
        if (Array.isArray(s.required)) {
          s.required.forEach(function (r) {
            if (!hasOwn.call(x, r)) push(out, segs, sp, "required", "is missing the required property " + JSON.stringify(r), { missing: r });
          });
        } else if (s.required !== undefined && typeof s.required !== "boolean") problem(sp + "/required", "required must be an array of property names");
        if (typeof s.minProperties === "number" && keys.length < s.minProperties) push(out, segs, sp, "minProperties", "must have at least " + s.minProperties + " properties (it has " + keys.length + ")");
        if (typeof s.maxProperties === "number" && keys.length > s.maxProperties) push(out, segs, sp, "maxProperties", "must have at most " + s.maxProperties + " properties (it has " + keys.length + ")");
        var props = isPlainObject(s.properties) ? s.properties : null;
        var pats = isPlainObject(s.patternProperties) ? Object.keys(s.patternProperties).map(function (p) { return [p, regex(p, sp + "/patternProperties")]; }) : [];
        keys.forEach(function (key) {
          var matched = false;
          if (props && hasOwn.call(props, key)) { matched = true; v(props[key], x[key], segs.concat(key), sp + "/properties/" + pointerEscape(key), out); }
          pats.forEach(function (pr) {
            if (pr[1] && pr[1].test(key)) { matched = true; v(s.patternProperties[pr[0]], x[key], segs.concat(key), sp + "/patternProperties/" + pointerEscape(pr[0]), out); }
          });
          if (!matched && s.additionalProperties !== undefined) {
            if (s.additionalProperties === false) push(out, segs.concat(key), sp, "additionalProperties", "is not allowed: " + JSON.stringify(key) + " is not one of the properties the schema lists");
            else v(s.additionalProperties, x[key], segs.concat(key), sp + "/additionalProperties", out);
          }
          if (s.propertyNames !== undefined) {
            var pe = [];
            v(s.propertyNames, key, segs.concat(key), sp + "/propertyNames", pe);
            if (pe.length) push(out, segs.concat(key), sp, "propertyNames", "has a name that does not fit propertyNames: the name " + pe[0].message);
          }
        });
        var depKinds = [["dependencies", s.dependencies], ["dependentRequired", s.dependentRequired], ["dependentSchemas", s.dependentSchemas]];
        depKinds.forEach(function (dk) {
          if (!isPlainObject(dk[1])) return;
          Object.keys(dk[1]).forEach(function (key) {
            if (!hasOwn.call(x, key)) return;
            var d = dk[1][key];
            if (Array.isArray(d)) {
              d.forEach(function (r) {
                if (!hasOwn.call(x, r)) push(out, segs, sp, dk[0], "must have the property " + JSON.stringify(r) + " because " + JSON.stringify(key) + " is present", { missing: r });
              });
            } else v(d, x, segs, sp + "/" + dk[0] + "/" + pointerEscape(key), out);
          });
        });
      }
      if (Array.isArray(s.allOf)) s.allOf.forEach(function (sub, n) { v(sub, x, segs, sp + "/allOf/" + n, out); });
      if (Array.isArray(s.anyOf)) {
        var failed = [], ok = false;
        for (i = 0; i < s.anyOf.length; i++) {
          var ae = [];
          v(s.anyOf[i], x, segs, sp + "/anyOf/" + i, ae);
          if (!ae.length) { ok = true; break; }
          failed.push({ index: i, errors: ae });
        }
        if (!ok && s.anyOf.length) push(out, segs, sp, "anyOf", "must match at least one of the " + s.anyOf.length + " schemas in anyOf", { causes: best(failed) });
      }
      if (Array.isArray(s.oneOf)) {
        var passing = [], fails = [];
        s.oneOf.forEach(function (sub, n) {
          var oe = [];
          v(sub, x, segs, sp + "/oneOf/" + n, oe);
          if (oe.length) fails.push({ index: n, errors: oe }); else passing.push(n);
        });
        if (!passing.length && s.oneOf.length) push(out, segs, sp, "oneOf", "must match exactly one of the " + s.oneOf.length + " schemas in oneOf, but it matches none", { causes: best(fails) });
        else if (passing.length > 1) push(out, segs, sp, "oneOf", "must match exactly one schema in oneOf, but it matches " + passing.length + " (oneOf/" + passing.join(", oneOf/") + ")");
      }
      if (s.not !== undefined) {
        var ne = [];
        v(s.not, x, segs, sp + "/not", ne);
        if (!ne.length) push(out, segs, sp, "not", "must not match the schema in not");
      }
      if (s["if"] !== undefined && (s.then !== undefined || s["else"] !== undefined)) {
        var ie = [];
        v(s["if"], x, segs, sp + "/if", ie);
        if (!ie.length) { if (s.then !== undefined) v(s.then, x, segs, sp + "/then", out); }
        else if (s["else"] !== undefined) v(s["else"], x, segs, sp + "/else", out);
      }
    }

    if (!(schema === true || schema === false || isPlainObject(schema))) {
      problem("#", "the schema must be a JSON object (or true/false), not " + typeWord(schema));
      return { valid: false, errors: [], schemaProblems: problems, unknownFormats: [] };
    }
    v(schema, data, [], "#", errors);
    return { valid: errors.length === 0, errors: errors, schemaProblems: problems, unknownFormats: Object.keys(unknownFormats) };
  }
  C.validateJsonSchema = validateJsonSchema;
  C.deepEqual = deepEqual;
  C.jsonPath = friendlyPath;
  /** A JSON.parse error as "line L, column C: message" without the engine's raw position text. */
  C.jsonErrorMessage = function (text, err) {
    var pos = C.jsonErrorPosition(text, err);
    var msg = String(err && err.message || err).replace(/\s*\(line \d+ column \d+\)/, "").replace(/\s*(?:in JSON )?at position \d+/, "");
    return (pos ? "line " + pos.line + ", column " + pos.column + ": " : "") + msg;
  };
  /** 1-based line and column of a JSON.parse error, when the message has a position. */
  C.jsonErrorPosition = function (text, err) {
    var msg = String(err && err.message || err), m = /line (\d+) column (\d+)/.exec(msg);
    if (m) return { line: +m[1], column: +m[2] };
    m = /position (\d+)/.exec(msg);
    if (!m) return null;
    var pos = +m[1], before = String(text).slice(0, pos), nl = before.lastIndexOf("\n");
    return { line: before.split("\n").length, column: pos - nl };
  };

  // ------------------------------------------------------------------- YAML
  function yamlError(msg, line) {
    var e = new Error((line != null && line >= 0 ? "Line " + (line + 1) + ": " : "") + msg);
    e.name = "YAMLError";
    e.line = line;
    return e;
  }
  function repeat(s, n) { var r = ""; while (n-- > 0) r += s; return r; }
  /** YAML 1.2 core schema: null, booleans, ints (also 0x, 0o), floats, .inf, .nan; everything else is a string. */
  function resolveYamlPlain(s) {
    if (s === "" || s === "~" || s === "null" || s === "Null" || s === "NULL") return null;
    if (s === "true" || s === "True" || s === "TRUE") return true;
    if (s === "false" || s === "False" || s === "FALSE") return false;
    if (/^[-+]?[0-9]+$/.test(s)) return parseInt(s, 10);
    if (/^0o[0-7]+$/.test(s)) return parseInt(s.slice(2), 8);
    if (/^0x[0-9a-fA-F]+$/.test(s)) return parseInt(s.slice(2), 16);
    if (/^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?$/.test(s)) return parseFloat(s);
    if (/^[-+]?\.(?:inf|Inf|INF)$/.test(s)) return s.charAt(0) === "-" ? -Infinity : Infinity;
    if (/^\.(?:nan|NaN|NAN)$/.test(s)) return NaN;
    return s;
  }
  function setKey(obj, key, value) {
    if (key === "__proto__") Object.defineProperty(obj, key, { value: value, enumerable: true, writable: true, configurable: true });
    else obj[key] = value;
  }
  function Plain(raw) { this.raw = raw; }

  /**
   * Parses YAML into plain JSON values. Supports block mappings and lists,
   * flow [..] and {..}, plain/quoted/multi-line scalars, | and > block
   * scalars with chomping, comments, anchors, aliases, << merge keys, basic
   * !!tags and several documents (--- separated). Returns an array of documents.
   */
  function parseYamlDocuments(src) {
    var text = String(src == null ? "" : src).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    var lines = text.split("\n"), li = 0, anchors = {}, docs = [];

    function isBlank(line) { return /^[ \t]*(?:#.*)?$/.test(line); }
    function isBoundary(line) { return /^(?:---|\.\.\.)(?:[ \t]|$)/.test(line); }
    function skipBlank() { while (li < lines.length && isBlank(lines[li])) li++; }
    function indentOf(line, idx) {
      var n = 0;
      while (n < line.length && line.charCodeAt(n) === 32) n++;
      if (line.charAt(n) === "\t") throw yamlError("Tabs cannot be used for indentation in YAML; use spaces.", idx);
      return n;
    }
    function stripComment(s) { var i = s.search(/(?:^|[ \t])#/); return i < 0 ? s : s.slice(0, i); }
    function expectEnd(rest, L) {
      if (!/^[ \t]*(?:#.*)?$/.test(rest)) throw yamlError("Unexpected text \"" + rest.trim() + "\" after the value.", L);
    }
    function tagged(tag, raw, plain) {
      if (!tag) return plain ? resolveYamlPlain(raw) : raw;
      var t = tag.replace(/^!<tag:yaml\.org,2002:(.*)>$/, "!!$1");
      if (t === "!!str") return String(raw);
      if (t === "!!int" || t === "!!float") {
        var n = resolveYamlPlain(String(raw).trim());
        if (typeof n !== "number") throw yamlError(tag + " needs a number, not \"" + raw + "\".", li);
        return n;
      }
      if (t === "!!bool") {
        if (!/^(?:true|false)$/i.test(String(raw).trim())) throw yamlError("!!bool needs true or false, not \"" + raw + "\".", li);
        return /^true$/i.test(String(raw).trim());
      }
      if (t === "!!null") return null;
      return plain ? resolveYamlPlain(raw) : raw; // custom tags such as !Ref keep their value
    }
    function readProps(text) {
      var props = { anchor: null, tag: null, text: text, skipped: 0 }, m;
      for (;;) {
        if ((m = /^&([^\s,\[\]{}]+)(?:[ \t]+|$)/.exec(props.text))) props.anchor = m[1];
        else if ((m = /^(!<[^>]*>|!!?[^\s,\[\]{}!]*)(?:[ \t]+|$)/.exec(props.text))) props.tag = m[1];
        else break;
        props.text = props.text.slice(m[0].length);
        props.skipped += m[0].length;
      }
      return props;
    }

    // Quoted scalar starting at lines[L][col]. singleLine: return null if not closed on that line.
    function parseQuoted(L, col, singleLine) {
      var q = lines[L].charAt(col), line = lines[L], i = col + 1, out = "", startLine = L, escapedBreak = false;
      for (;;) {
        if (i >= line.length) {
          if (singleLine) return null;
          if (L + 1 >= lines.length) throw yamlError("This quoted text is never closed (missing " + q + ").", startLine);
          if (!escapedBreak) out = out.replace(/[ \t]+$/, "");
          var empties = 0;
          L++;
          while (L < lines.length && /^[ \t]*$/.test(lines[L])) { empties++; L++; }
          if (L >= lines.length) throw yamlError("This quoted text is never closed (missing " + q + ").", startLine);
          line = lines[L];
          i = line.search(/[^ \t]/);
          if (!escapedBreak) out += empties ? repeat("\n", empties) : " ";
          escapedBreak = false;
          continue;
        }
        var ch = line.charAt(i);
        if (q === "'") {
          if (ch === "'") {
            if (line.charAt(i + 1) === "'") { out += "'"; i += 2; continue; }
            i++; break;
          }
          out += ch; i++;
          continue;
        }
        if (ch === '"') { i++; break; }
        if (ch === "\\") {
          if (i + 1 >= line.length) { escapedBreak = true; i++; continue; }
          var e = line.charAt(i + 1), hexLen = e === "x" ? 2 : e === "u" ? 4 : e === "U" ? 8 : 0;
          i += 2;
          if (hexLen) {
            var hx = line.substr(i, hexLen);
            if (!new RegExp("^[0-9a-fA-F]{" + hexLen + "}$").test(hx)) throw yamlError("Bad escape \\" + e + hx + " in a double-quoted string.", L);
            out += String.fromCodePoint(parseInt(hx, 16));
            i += hexLen;
            continue;
          }
          var map = { "0": "\0", a: "\x07", b: "\b", t: "\t", "\t": "\t", n: "\n", v: "\v", f: "\f", r: "\r", e: "\x1b",
            " ": " ", '"': '"', "/": "/", "\\": "\\", N: "\x85", _: "\xa0", L: "\u2028", P: "\u2029" };
          if (!hasOwn.call(map, e)) throw yamlError("Unknown escape \\" + e + " in a double-quoted string.", L);
          out += map[e];
          continue;
        }
        out += ch; i++;
      }
      return { value: out, line: L, end: i };
    }

    // "key: rest" at the start of content? Returns { key, quoted, rest, restOffset } or null.
    function matchKey(content, L, col) {
      var c0 = content.charAt(0);
      if (c0 === '"' || c0 === "'") {
        var q = parseQuoted(L, col, true);
        if (!q) return null;
        var after = content.slice(q.end - col), m = /^[ \t]*:(?=[ \t]|$)/.exec(after);
        if (!m) return null;
        return { key: q.value, quoted: true, rest: after.slice(m[0].length), restOffset: q.end - col + m[0].length };
      }
      if (/^[-?:](?:[ \t]|$)/.test(content) || /^[\[\]{},&*!|>%@`#]/.test(content)) return null;
      var re = /:(?=[ \t]|$)/g, km = re.exec(content), hash = content.search(/[ \t]#/);
      if (!km || (hash >= 0 && hash < km.index)) return null;
      return { key: content.slice(0, km.index).replace(/[ \t]+$/, ""), quoted: false, rest: content.slice(km.index + 1), restOffset: km.index + 1 };
    }

    function parseBlockNodeAt(ind, parentIndent) {
      var content = lines[li].slice(ind);
      if (/^-(?:[ \t]|$)/.test(content)) return parseSequence(ind);
      if (/^\?(?:[ \t]|$)/.test(content)) throw yamlError("Complex keys (\"? key\") are not supported.", li);
      if (matchKey(content, li, ind)) return parseMapping(ind);
      return parseInlineValue(content, ind, parentIndent);
    }
    function nestedAfter(parentIndent) {
      // value on the following lines (after "key:" or "-"), or null if none
      skipBlank();
      if (li >= lines.length || isBoundary(lines[li])) return null;
      var n = indentOf(lines[li], li);
      if (n > parentIndent) return parseBlockNodeAt(n, parentIndent);
      if (n === parentIndent && /^-(?:[ \t]|$)/.test(lines[li].slice(n))) return "__indentless__";
      return null;
    }
    function parseMapping(ind) {
      var obj = {}, explicit = {};
      while (li < lines.length) {
        skipBlank();
        if (li >= lines.length || isBoundary(lines[li])) break;
        var line = lines[li], n = indentOf(line, li);
        if (n < ind) break;
        if (n > ind) throw yamlError("Bad indentation: this line is indented more than the keys above it.", li);
        var content = line.slice(ind);
        if (/^-(?:[ \t]|$)/.test(content)) throw yamlError("A list item cannot start here; indent it under a key that has no value.", li);
        var km = matchKey(content, li, ind);
        if (!km) {
          if (/^\?(?:[ \t]|$)/.test(content)) throw yamlError("Complex keys (\"? key\") are not supported.", li);
          throw yamlError("Expected \"key: value\" here.", li);
        }
        var keyLine = li, value = parseMappingValue(km.rest, ind, ind + km.restOffset);
        if (km.key === "<<" && !km.quoted) { merge(obj, value, keyLine); continue; }
        if (hasOwn.call(explicit, km.key)) throw yamlError("Duplicate key \"" + km.key + "\".", keyLine);
        explicit[km.key] = true;
        setKey(obj, km.key, value);
      }
      return obj;
    }
    function merge(obj, value, L) {
      var sources = Array.isArray(value) ? value : [value];
      sources.forEach(function (src) {
        if (!isPlainObject(src)) throw yamlError("The << merge key needs a mapping or a list of mappings (usually an alias such as *defaults).", L);
        Object.keys(src).forEach(function (k) { if (!hasOwn.call(obj, k)) setKey(obj, k, src[k]); });
      });
    }
    function parseMappingValue(rest, ind, col) {
      var trimmed = rest.replace(/^[ \t]+/, "");
      if (trimmed === "" || trimmed.charAt(0) === "#") {
        li++;
        var v = nestedAfter(ind);
        return v === "__indentless__" ? parseSequence(ind) : v;
      }
      return parseInlineValue(trimmed, col + (rest.length - trimmed.length), ind);
    }
    function parseSequence(ind) {
      var arr = [];
      while (li < lines.length) {
        skipBlank();
        if (li >= lines.length || isBoundary(lines[li])) break;
        var line = lines[li], n = indentOf(line, li);
        if (n < ind) break;
        if (n > ind) throw yamlError("Bad indentation inside a list.", li);
        var content = line.slice(ind);
        if (!/^-(?:[ \t]|$)/.test(content)) break;
        var after = content.slice(1), trimmed = after.replace(/^[ \t]+/, "");
        if (trimmed === "" || trimmed.charAt(0) === "#") {
          li++;
          var v = nestedAfter(ind);
          arr.push(v === "__indentless__" ? null : v);
        } else {
          var col = ind + 1 + (after.length - trimmed.length);
          lines[li] = repeat(" ", col) + trimmed; // item content now starts at its own column
          arr.push(parseBlockNodeAt(col, ind));
        }
      }
      return arr;
    }
    function parseBlockScalar(header, parentIndent) {
      var hm = /^([|>])([1-9]?)([+-]?)([1-9]?)[ \t]*(?:#.*)?$/.exec(header);
      if (!hm || (hm[2] && hm[4])) throw yamlError("Invalid block scalar header \"" + header + "\".", li);
      var folded = hm[1] === ">", explicitIndent = +(hm[2] || hm[4]) || 0, chomp = hm[3];
      var base = Math.max(parentIndent, 0), contentIndent;
      li++;
      if (explicitIndent) contentIndent = base + explicitIndent;
      else {
        contentIndent = -1;
        for (var k = li; k < lines.length; k++) {
          if (/^ *$/.test(lines[k])) continue;
          var sp = /^ */.exec(lines[k])[0].length;
          contentIndent = sp > parentIndent ? sp : -1;
          break;
        }
        if (contentIndent < 0) contentIndent = parentIndent + 1;
      }
      var buf = [];
      while (li < lines.length) {
        var L = lines[li];
        if (/^ *$/.test(L)) { buf.push(L.length > contentIndent ? L.slice(contentIndent) : ""); li++; continue; }
        if (/^ */.exec(L)[0].length < contentIndent) break;
        buf.push(L.slice(contentIndent));
        li++;
      }
      var trailing = 0;
      while (buf.length && buf[buf.length - 1] === "") { buf.pop(); trailing++; }
      var out = "", emptyRun = 0, started = false, prevMore = false;
      for (var i = 0; i < buf.length; i++) {
        var s = buf[i];
        if (s === "") { emptyRun++; continue; }
        var more = /^[ \t]/.test(s);
        if (!started) out += repeat("\n", emptyRun);
        else if (!folded || more || prevMore) out += repeat("\n", emptyRun + 1);
        else out += emptyRun ? repeat("\n", emptyRun) : " ";
        out += s;
        started = true; emptyRun = 0; prevMore = more;
      }
      // Line breaks after the last content line. At the end of the input the
      // last (empty or blank) line has no break of its own, so it is not counted.
      var breaks = Math.max(0, (started ? 1 : 0) + trailing - (li >= lines.length ? 1 : 0));
      if (chomp === "-") return out;
      if (chomp === "+") return out + repeat("\n", breaks);
      return started && breaks ? out + "\n" : out;
    }
    function parsePlain(first, parentIndent) {
      var head = stripComment(first), value = head.replace(/[ \t]+$/, ""), startLine = li;
      if (/:(?:[ \t]|$)/.test(value)) {
        throw yamlError("A plain value cannot contain \": \". Put the value in quotes, for example \"" + value.replace(/"/g, '\\"') + "\".", li);
      }
      li++;
      if (head.length !== first.length) return { raw: value };
      var emptyRun = 0;
      while (li < lines.length) {
        var L = lines[li];
        if (/^[ \t]*$/.test(L)) { emptyRun++; li++; continue; }
        if (isBoundary(L)) break;
        var n = indentOf(L, li);
        if (n <= parentIndent) break;
        var t = L.slice(n);
        if (t.charAt(0) === "#") break;
        var piece = stripComment(t), cut = piece.length !== t.length;
        piece = piece.replace(/[ \t]+$/, "");
        if (/:(?:[ \t]|$)/.test(piece)) {
          throw yamlError("This line continues the value from line " + (startLine + 1) + " but contains \": \". Check the indentation, or quote the value.", li);
        }
        value += emptyRun ? repeat("\n", emptyRun) : " ";
        value += piece;
        emptyRun = 0;
        li++;
        if (cut) break;
      }
      return { raw: value };
    }

    function parseInlineValue(text, col, parentIndent) {
      var props = readProps(text), value;
      text = props.text;
      col += props.skipped;
      var c0 = text.charAt(0);
      if ((props.anchor || props.tag) && (text === "" || c0 === "#")) {
        li++;
        value = nestedAfter(parentIndent);
        if (value === "__indentless__") value = parseSequence(indentOf(lines[li], li));
        if (props.tag && typeof value === "string") value = tagged(props.tag, value, false);
      } else if (c0 === "*") {
        var am = /^\*([^\s,\[\]{}]+)/.exec(text);
        if (!am || !hasOwn.call(anchors, am[1])) throw yamlError("Unknown alias *" + (am ? am[1] : "") + " (define it first with &" + (am ? am[1] : "name") + ").", li);
        value = anchors[am[1]];
        expectEnd(text.slice(am[0].length), li);
        li++;
      } else if (c0 === "|" || c0 === ">") {
        value = tagged(props.tag, parseBlockScalar(text, parentIndent), false);
      } else if (c0 === "[" || c0 === "{") {
        value = parseFlow(col);
      } else if (c0 === '"' || c0 === "'") {
        var q = parseQuoted(li, col, false);
        expectEnd(lines[q.line].slice(q.end), q.line);
        li = q.line + 1;
        value = tagged(props.tag, q.value, false);
      } else {
        if (/^-(?:[ \t]|$)/.test(text)) throw yamlError("A list cannot start on the same line as its key: put each \"- item\" on its own line below the key.", li);
        value = tagged(props.tag, parsePlain(text, parentIndent).raw, true);
      }
      if (props.anchor) anchors[props.anchor] = value;
      return value;
    }

    function parseFlow(col) {
      var st = { L: li, i: col }, startLine = li;
      function cur() { return st.L < lines.length ? lines[st.L].charAt(st.i) : ""; }
      function ws() {
        while (st.L < lines.length) {
          var line = lines[st.L];
          while (st.i < line.length && (line.charAt(st.i) === " " || line.charAt(st.i) === "\t")) st.i++;
          if (st.i < line.length && line.charAt(st.i) === "#" && (st.i === 0 || /[ \t]/.test(line.charAt(st.i - 1)))) st.i = line.length;
          if (st.i < line.length) return;
          st.L++; st.i = 0;
        }
      }
      function fin(v) { return v instanceof Plain ? resolveYamlPlain(v.raw) : v; }
      function keyOf(v) {
        if (v instanceof Plain) return v.raw;
        if (v === null || typeof v !== "object") return String(v);
        throw yamlError("A list or mapping cannot be used as a key.", st.L);
      }
      function node() {
        ws();
        if (st.L >= lines.length) throw yamlError("Unclosed [ or { (the closing bracket is missing).", startLine);
        var c = cur(), m, rest = lines[st.L].slice(st.i);
        if (c === "[") return seq();
        if (c === "{") return map();
        if (c === '"' || c === "'") {
          var q = parseQuoted(st.L, st.i, false);
          st.L = q.line; st.i = q.end;
          return q.value;
        }
        if (c === "*") {
          m = /^\*([^\s,\[\]{}]+)/.exec(rest);
          if (!m || !hasOwn.call(anchors, m[1])) throw yamlError("Unknown alias *" + (m ? m[1] : "") + ".", st.L);
          st.i += m[0].length;
          return anchors[m[1]];
        }
        if (c === "&" || c === "!") {
          var props = readProps(rest);
          if (!props.skipped) throw yamlError("Bad anchor or tag.", st.L);
          st.i += props.skipped;
          var v = node();
          if (props.tag && (v instanceof Plain || typeof v === "string")) v = tagged(props.tag, v instanceof Plain ? v.raw : v, v instanceof Plain);
          if (props.anchor) anchors[props.anchor] = fin(v);
          return v;
        }
        var line = lines[st.L], j = st.i;
        while (j < line.length) {
          var ch = line.charAt(j);
          if (ch === "," || ch === "]" || ch === "}" || ch === "[" || ch === "{") break;
          if (ch === ":" && (j + 1 >= line.length || /[ \t,\]\}\[\{]/.test(line.charAt(j + 1)))) break;
          if (ch === "#" && j > st.i && /[ \t]/.test(line.charAt(j - 1))) break;
          j++;
        }
        var raw = line.slice(st.i, j).replace(/[ \t]+$/, "");
        st.i = j;
        return new Plain(raw);
      }
      function seq() {
        st.i++;
        var arr = [];
        for (;;) {
          ws();
          if (st.L >= lines.length) throw yamlError("Unclosed [ (the closing ] is missing).", startLine);
          if (cur() === "]") { st.i++; return arr; }
          var item = node();
          ws();
          if (st.L >= lines.length) throw yamlError("Unclosed [ (the closing ] is missing).", startLine);
          if (cur() === ":") {
            st.i++;
            ws();
            var o = {};
            setKey(o, keyOf(item), cur() === "," || cur() === "]" ? null : fin(node()));
            item = o;
            ws();
          }
          arr.push(fin(item));
          if (cur() === ",") { st.i++; continue; }
          if (cur() === "]") { st.i++; return arr; }
          throw yamlError("Expected , or ] in the list.", st.L);
        }
      }
      function map() {
        st.i++;
        var obj = {};
        for (;;) {
          ws();
          if (st.L >= lines.length) throw yamlError("Unclosed { (the closing } is missing).", startLine);
          if (cur() === "}") { st.i++; return obj; }
          var k = keyOf(node()), val = null;
          ws();
          if (st.L >= lines.length) throw yamlError("Unclosed { (the closing } is missing).", startLine);
          if (cur() === ":") {
            st.i++;
            ws();
            if (cur() !== "," && cur() !== "}") val = fin(node());
            ws();
          }
          if (k === "<<") merge(obj, val, st.L);
          else setKey(obj, k, val);
          if (cur() === ",") { st.i++; continue; }
          if (cur() === "}") { st.i++; return obj; }
          throw yamlError("Expected , or } in the mapping.", st.L);
        }
      }
      var value = fin(node());
      expectEnd(st.L < lines.length ? lines[st.L].slice(st.i) : "", st.L);
      li = st.L + 1;
      return value;
    }

    for (;;) {
      skipBlank();
      while (li < lines.length && /^%/.test(lines[li])) { li++; skipBlank(); }
      if (li >= lines.length) break;
      if (/^---(?:[ \t]|$)/.test(lines[li])) {
        var after = lines[li].slice(3);
        if (/^[ \t]*(?:#.*)?$/.test(after)) li++;
        else lines[li] = "   " + after;
      }
      skipBlank();
      var doc = null;
      if (li < lines.length && !isBoundary(lines[li])) doc = parseBlockNodeAt(indentOf(lines[li], li), -1);
      docs.push(doc);
      skipBlank();
      if (li < lines.length && /^\.\.\.(?:[ \t]|$)/.test(lines[li])) { li++; continue; }
      if (li < lines.length && /^---(?:[ \t]|$)/.test(lines[li])) continue;
      if (li < lines.length) throw yamlError("Unexpected text: \"" + lines[li].trim() + "\". Check the indentation.", li);
      break;
    }
    // Refuse "billion laughs" alias bombs before anyone calls JSON.stringify on them.
    var memo = typeof Map === "function" ? new Map() : null;
    (function size(v) {
      if (v === null || typeof v !== "object") return 1;
      if (memo && memo.has(v)) return memo.get(v);
      var n = 1;
      if (Array.isArray(v)) v.forEach(function (x) { n += size(x); });
      else Object.keys(v).forEach(function (k) { n += size(v[k]); });
      if (n > 2000000) throw yamlError("This YAML expands to more than 2 million values through aliases, which is too much to convert.", null);
      if (memo) memo.set(v, n);
      return n;
    })(docs);
    return docs;
  }
  /** One document's value; several documents (--- separated) come back as an array. */
  function parseYaml(src) {
    var docs = parseYamlDocuments(src);
    return docs.length === 0 ? null : docs.length === 1 ? docs[0] : docs;
  }

  function yamlNeedsQuotes(s) {
    if (s === "") return true;
    if (resolveYamlPlain(s) !== s) return true;
    if (/^(?:y|Y|yes|Yes|YES|n|N|no|No|NO|on|On|ON|off|Off|OFF|=)$/.test(s)) return true; // YAML 1.1 readers
    if (/^[ \t]|[ \t]$/.test(s)) return true;
    if (/^[-?:,\[\]{}#&*!|>'"%@`]/.test(s)) return true;
    if (/:(?:[ \t]|$)|[ \t]#/.test(s)) return true;
    if (/[\x00-\x1f\x7f\x85\u2028\u2029\ufeff]/.test(s)) return true;
    if (/^(?:---|\.\.\.)/.test(s)) return true;
    return false;
  }
  function yamlScalar(v, ind) {
    if (v === null || v === undefined) return "null";
    if (typeof v === "boolean") return String(v);
    if (typeof v === "number") return isFinite(v) ? String(v) : isNaN(v) ? ".nan" : v > 0 ? ".inf" : "-.inf";
    var s = String(v);
    if (!yamlNeedsQuotes(s)) return s;
    if (s.indexOf("\n") >= 0 && !/[\x00-\x08\x0b-\x1f\x7f\x85\u2028\u2029\ufeff]/.test(s) && !/^\n*[ \t]/.test(s) && !/[ \t]\n|[ \t]$/.test(s)) {
      var body = s, chomp = "-";
      if (/\n$/.test(s)) { body = s.slice(0, -1); chomp = /\n\n$/.test(s) ? "+" : ""; }
      return "|" + chomp + "\n" + body.split("\n").map(function (l) { return l ? ind + l : ""; }).join("\n");
    }
    return JSON.stringify(s);
  }
  /** JSON value to YAML text (block style, 2-space indents by default). */
  function toYaml(value, indentSize) {
    var IND = repeat(" ", indentSize > 0 ? indentSize : 2);
    function key(k) { return yamlNeedsQuotes(k) ? JSON.stringify(k) : k; }
    function node(v, ind) {
      if (Array.isArray(v)) {
        if (!v.length) return " []";
        return "\n" + v.map(function (item) { return ind + "-" + item_(item, ind + IND); }).join("\n");
      }
      if (isPlainObject(v)) {
        var keys = Object.keys(v);
        if (!keys.length) return " {}";
        return "\n" + keys.map(function (k) { return ind + key(k) + ":" + node(v[k], ind + IND); }).join("\n");
      }
      return " " + yamlScalar(v, ind);
    }
    function item_(item, childInd) {
      if (isPlainObject(item) && Object.keys(item).length) {
        return " " + Object.keys(item).map(function (k, i) { return (i ? childInd : "") + key(k) + ":" + node(item[k], childInd + IND); }).join("\n");
      }
      if (Array.isArray(item) && item.length) {
        return " " + item.map(function (x, i) { return (i ? childInd : "") + "-" + item_(x, childInd + IND); }).join("\n");
      }
      return node(item, childInd);
    }
    return node(value, "").slice(1) + "\n";
  }
  C.parseYaml = parseYaml;
  C.parseYamlDocuments = parseYamlDocuments;
  C.toYaml = toYaml;

  // ------------------------------------------------------------- XML to JSON
  function coerceXmlText(s) {
    if (s === "true") return true;
    if (s === "false") return false;
    if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?$/.test(s)) {
      var n = Number(s);
      if (isFinite(n) && (s.indexOf(".") >= 0 || /e/i.test(s) || Number.isSafeInteger(n))) return n;
    }
    return s;
  }
  /**
   * Converts a parsed XML document or element (DOM nodes from DOMParser) to
   * JSON. Attributes go under "@attributes" (always kept, also on text-only
   * elements, whose text then goes under "#text"); repeated child names
   * become arrays. opts: { keepRoot: true, coerce: false }.
   */
  function xmlToJson(node, opts) {
    opts = opts || {};
    var coerce = opts.coerce ? coerceXmlText : function (s) { return s; };
    function conv(el) {
      var obj = {}, i, texts = [], kids = 0, attrs = el.attributes || [], hasAttrs = attrs.length > 0;
      if (hasAttrs) {
        var a = {};
        for (i = 0; i < attrs.length; i++) {
          var at = attrs[i] || attrs.item(i);
          setKey(a, at.name || at.nodeName, coerce(at.value != null ? at.value : at.nodeValue));
        }
        obj["@attributes"] = a;
      }
      var cn = el.childNodes || [];
      for (i = 0; i < cn.length; i++) {
        var c = cn[i];
        if (c.nodeType === 1) {
          kids++;
          var name = c.nodeName, val = conv(c);
          if (hasOwn.call(obj, name)) {
            if (!Array.isArray(obj[name])) obj[name] = [obj[name]];
            obj[name].push(val);
          } else setKey(obj, name, val);
        } else if (c.nodeType === 3 || c.nodeType === 4) texts.push(c.nodeValue);
      }
      var text = texts.join("").trim();
      if (!kids && !hasAttrs) return coerce(text);
      if (text) obj["#text"] = coerce(text);
      return obj;
    }
    var root = node && node.nodeType === 9 ? node.documentElement : node;
    if (!root) return null;
    var body = conv(root);
    if (opts.keepRoot === false) return body;
    var wrap = {};
    setKey(wrap, root.nodeName, body);
    return wrap;
  }
  C.xmlToJson = xmlToJson;

  // ------------------------------------------------------------ user agents
  var UA_BOTS = [
    [/Googlebot(?:-[A-Za-z]+)?\/([\d.]+)/, "Googlebot"], [/bingbot\/([\d.]+)/i, "Bingbot"], [/DuckDuckBot\/([\d.]+)/i, "DuckDuckBot"],
    [/YandexBot\/([\d.]+)/, "YandexBot"], [/Baiduspider(?:-render)?\/([\d.]+)/, "Baiduspider"], [/Applebot\/([\d.]+)/, "Applebot"],
    [/facebookexternalhit\/([\d.]+)/, "Facebook link preview"], [/Twitterbot\/([\d.]+)/, "Twitterbot"], [/LinkedInBot\/([\d.]+)/, "LinkedInBot"],
    [/AhrefsBot\/([\d.]+)/, "AhrefsBot"], [/SemrushBot\/?([\d.]*)/, "SemrushBot"], [/GPTBot\/([\d.]+)/, "GPTBot"],
    [/ClaudeBot\/([\d.]+)/, "ClaudeBot"], [/PetalBot()/, "PetalBot"], [/Yahoo! Slurp()/, "Yahoo Slurp"]
  ];
  var UA_TOOLS = /^(curl|Wget|python-requests|Python-urllib|Go-http-client|okhttp|PostmanRuntime|axios|node-fetch|undici|Java|Apache-HttpClient|libwww-perl|HTTPie|insomnia)\/([\w.\-]+)/i;
  var UA_BROWSERS = [
    [/\bEdgA\/([\d.]+)/, "Microsoft Edge"], [/\bEdgiOS\/([\d.]+)/, "Microsoft Edge"], [/\bEdg\/([\d.]+)/, "Microsoft Edge"],
    [/\bEdge\/([\d.]+)/, "Microsoft Edge (Legacy)"],
    [/\bOPR\/([\d.]+)/, "Opera"], [/\bOPT\/([\d.]+)/, "Opera Touch"], [/\bOPiOS\/([\d.]+)/, "Opera"],
    [/Opera Mini\/([\d.]+)/, "Opera Mini"], [/^Opera\/[\d.]+.*Version\/([\d.]+)/, "Opera"], [/\bOpera[\/ ]([\d.]+)/, "Opera"],
    [/SamsungBrowser\/([\d.]+)/, "Samsung Internet"], [/YaBrowser\/([\d.]+)/, "Yandex Browser"], [/Vivaldi\/([\d.]+)/, "Vivaldi"],
    [/UCBrowser\/([\d.]+)/, "UC Browser"], [/DuckDuckGo\/([\d.]+)/, "DuckDuckGo"], [/\bBrave\/([\d.]+)/, "Brave"],
    [/MiuiBrowser\/([\d.]+)/, "MIUI Browser"], [/HuaweiBrowser\/([\d.]+)/, "Huawei Browser"], [/Whale\/([\d.]+)/, "Naver Whale"],
    [/QQBrowser\/([\d.]+)/, "QQ Browser"], [/\bSilk\/([\d.]+)/, "Amazon Silk"],
    [/\bFBAV\/([\d.]+)/, "Facebook in-app browser"], [/\bInstagram ([\d.]+)/, "Instagram in-app browser"],
    [/\bLine\/([\d.]+)/, "LINE in-app browser"], [/Snapchat\/([\d.]+)/, "Snapchat in-app browser"], [/\bGSA\/([\d.]+)/, "Google app"],
    [/\bFxiOS\/([\d.]+)/, "Firefox"], [/\bFocus\/([\d.]+)/, "Firefox Focus"], [/\bFirefox\/([\d.]+)/, "Firefox"],
    [/MSIE ([\d.]+)/, "Internet Explorer"], [/Trident\/.*rv:([\d.]+)/, "Internet Explorer"],
    [/\bCriOS\/([\d.]+)/, "Chrome"], [/HeadlessChrome\/([\d.]+)/, "Headless Chrome"]
  ];
  var UA_VENDORS = [
    [/^(?:SM-|GT-|SAMSUNG|Galaxy|SCH-|SGH-|SHV-)/i, "Samsung"], [/^Pixel/i, "Google"], [/^Nexus/i, "Google"],
    [/Redmi|POCO|Xiaomi|^Mi |^MI |^M2\d{3}[A-Z]|^2\d{3}[A-Z0-9]{3,7}$/i, "Xiaomi"], [/^ONEPLUS|^OnePlus/i, "OnePlus"],
    [/^(?:CPH\d|OPPO)/i, "OPPO"], [/^RMX\d/i, "realme"], [/^(?:vivo|V\d{4}[A-Z]?$)/i, "vivo"], [/^(?:moto|XT\d{4})/i, "Motorola"],
    [/^Nokia/i, "Nokia"], [/^(?:HUAWEI|[A-Z]{3}-(?:AL|TL|LX|NX|L)\d{1,2}[A-Z]?$)/, "Huawei"], [/^HONOR/i, "Honor"],
    [/^(?:LM-|LG)/i, "LG"], [/^(?:XQ-|SO-|Xperia)/i, "Sony"], [/^Infinix/i, "Infinix"], [/^TECNO/i, "Tecno"], [/^itel/i, "itel"],
    [/^Lenovo/i, "Lenovo"], [/^(?:KF[A-Z]{2,4}|AFT)/, "Amazon"], [/^(?:ASUS|ZenFone)/i, "ASUS"], [/^Nothing/i, "Nothing"]
  ];
  var WINDOWS_NT = { "10.0": "10 or 11", "6.3": "8.1", "6.2": "8", "6.1": "7", "6.0": "Vista", "5.2": "XP x64", "5.1": "XP", "5.0": "2000" };

  /**
   * Parses a User-Agent string into { browser: {name, version, major},
   * engine: {name, version}, os: {name, version}, device: {type, vendor,
   * model}, cpu, bot, notes[] }.
   */
  function parseUserAgent(input) {
    var ua = String(input == null ? "" : input).trim(), m, i;
    var r = { ua: ua, browser: { name: "", version: "", major: "" }, engine: { name: "", version: "" },
      os: { name: "", version: "" }, device: { type: "", vendor: "", model: "" }, cpu: "", bot: false, notes: [] };
    if (!ua) return r;
    for (i = 0; i < UA_BOTS.length; i++) {
      if ((m = UA_BOTS[i][0].exec(ua))) { r.browser.name = UA_BOTS[i][1]; r.browser.version = m[1] || ""; r.bot = true; break; }
    }
    if (!r.bot && /(?:bot|crawler|spider|crawling)\b/i.test(ua) && !/cubot/i.test(ua)) {
      r.bot = true;
      m = /([A-Za-z][\w\-]*(?:bot|crawler|spider))(?:\/([\d.]+))?/i.exec(ua);
      r.browser.name = m ? m[1] : "Bot";
      r.browser.version = m && m[2] ? m[2] : "";
    }
    if (!r.bot && (m = UA_TOOLS.exec(ua))) {
      r.browser.name = m[1]; r.browser.version = m[2]; r.device.type = "script or command-line tool";
      r.browser.major = r.browser.version.split(".")[0];
      return r;
    }
    var ios = /\b(?:iPhone|iPad|iPod)\b/.test(ua);
    if (!r.bot) {
      for (i = 0; i < UA_BROWSERS.length; i++) {
        if ((m = UA_BROWSERS[i][0].exec(ua))) { r.browser.name = UA_BROWSERS[i][1]; r.browser.version = m[1]; break; }
      }
      if (!r.browser.name) {
        if (/; wv\)/.test(ua) && (m = /Chrome\/([\d.]+)/.exec(ua))) { r.browser.name = "Android WebView"; r.browser.version = m[1]; }
        else if ((m = /Chromium\/([\d.]+)/.exec(ua))) { r.browser.name = "Chromium"; r.browser.version = m[1]; }
        else if ((m = /\bChrome\/([\d.]+)/.exec(ua))) { r.browser.name = "Chrome"; r.browser.version = m[1]; }
        else if ((m = /Version\/([\d.]+).*Safari\//.exec(ua))) { r.browser.name = ios || /Mobile\//.test(ua) ? "Mobile Safari" : "Safari"; r.browser.version = m[1]; }
        else if (ios && /AppleWebKit/.test(ua)) { r.browser.name = "iOS in-app browser (WebView)"; }
        else if ((m = /Android.*Version\/([\d.]+).*Safari/.exec(ua))) { r.browser.name = "Android Browser"; r.browser.version = m[1]; }
        else if (/Tizen/.test(ua)) { r.browser.name = "Tizen browser"; }
        else if (/AppleWebKit/.test(ua)) { r.browser.name = "Unknown WebKit-based browser"; }
      }
    }
    r.browser.major = r.browser.version ? r.browser.version.split(".")[0] : "";

    // Rendering engine
    if ((m = /Trident\/([\d.]+)/.exec(ua))) r.engine = { name: "Trident", version: m[1] };
    else if (/MSIE/.test(ua)) r.engine = { name: "Trident", version: "" };
    else if (r.browser.name === "Microsoft Edge (Legacy)") r.engine = { name: "EdgeHTML", version: r.browser.version };
    else if ((m = /Presto\/([\d.]+)/.exec(ua))) r.engine = { name: "Presto", version: m[1] };
    else if (ios) r.engine = { name: "WebKit", version: (/AppleWebKit\/([\d.]+)/.exec(ua) || [])[1] || "" };
    else if (/Gecko\/\d/.test(ua) && !/like Gecko/.test(ua)) r.engine = { name: "Gecko", version: (/rv:([\d.]+)/.exec(ua) || [])[1] || "" };
    else if ((m = /Chrome\/([\d.]+)/.exec(ua)) && /AppleWebKit/.test(ua)) r.engine = { name: "Blink", version: m[1] };
    else if ((m = /AppleWebKit\/([\d.]+)/.exec(ua))) r.engine = { name: "WebKit", version: m[1] };

    // Operating system
    var os = r.os;
    if ((m = /Windows Phone(?: OS)? ([\d.]+)/.exec(ua))) { os.name = "Windows Phone"; os.version = m[1]; }
    else if ((m = /Windows NT ([\d.]+)/.exec(ua))) {
      os.name = "Windows";
      os.version = WINDOWS_NT[m[1]] || "NT " + m[1];
      if (m[1] === "10.0") r.notes.push("Windows 10 and Windows 11 both send \"Windows NT 10.0\", so the user agent cannot tell them apart.");
    }
    else if ((m = /Windows (98|95|ME|CE)/.exec(ua))) { os.name = "Windows"; os.version = m[1]; }
    else if ((m = /HarmonyOS[ \/]?([\d.]*)/.exec(ua))) { os.name = "HarmonyOS"; os.version = m[1]; }
    else if ((m = /KAIOS\/([\d.]+)/i.exec(ua))) { os.name = "KaiOS"; os.version = m[1]; }
    else if (ios) {
      m = /\bOS (\d+[_.\d]*) like Mac OS X/.exec(ua);
      os.version = m ? m[1].replace(/_/g, ".") : "";
      os.name = /iPad/.test(ua) && (!os.version || parseInt(os.version, 10) >= 13) ? "iPadOS" : "iOS";
    }
    else if ((m = /CrOS \S+ ([\d.]+)/.exec(ua))) { os.name = "ChromeOS"; os.version = m[1]; }
    else if ((m = /Android(?:[ \/]([\d.]+))?/.exec(ua))) { os.name = "Android"; os.version = m[1] || ""; }
    else if ((m = /Tizen[\/ ]([\d.]+)/.exec(ua))) { os.name = "Tizen"; os.version = m[1]; }
    else if ((m = /Mac OS X ?([\d_.]*)/.exec(ua)) || /Macintosh/.test(ua)) {
      os.name = "macOS";
      os.version = m ? m[1].replace(/_/g, ".") : "";
      if (os.version === "10.15.7" || os.version === "10.15") r.notes.push("Browsers report macOS 10.15 (Catalina) even on newer macOS versions, so the real macOS version is hidden.");
    }
    else if ((m = /PlayStation (\d+|Vita|Portable)/.exec(ua))) { os.name = "PlayStation"; os.version = m[1]; }
    else if ((m = /Nintendo (Switch|WiiU|3DS|Wii)/.exec(ua))) { os.name = "Nintendo " + m[1]; }
    else if ((m = /(FreeBSD|OpenBSD|NetBSD)/.exec(ua))) { os.name = m[1]; }
    else if (/Linux|X11/.test(ua)) {
      os.name = "Linux";
      m = /(Ubuntu|Fedora|Debian|Arch Linux|Manjaro|Linux Mint|openSUSE|SUSE|CentOS|Red Hat|Gentoo)/.exec(ua);
      if (m) os.version = m[1];
    }

    // CPU
    if (/x86_64|x64|Win64|WOW64|amd64/i.test(ua)) r.cpu = "64-bit x86 (Intel/AMD)";
    else if (/aarch64|arm64/i.test(ua)) r.cpu = "64-bit ARM";
    else if (/armv\d|armv8l|\barm\b/i.test(ua)) r.cpu = "ARM";
    else if (/i[3-6]86|\bx86\b/i.test(ua)) r.cpu = "32-bit x86";

    // Device
    var d = r.device;
    if (r.bot) d.type = "bot";
    else if (/PlayStation|Xbox|Nintendo/.test(ua)) {
      d.type = "game console";
      d.vendor = /PlayStation/.test(ua) ? "Sony" : /Xbox/.test(ua) ? "Microsoft" : "Nintendo";
      d.model = (/(PlayStation \w+|Xbox(?: One| Series [XS])?|Nintendo \w+)/.exec(ua) || [])[1] || "";
    }
    else if (/SMART-TV|SmartTV|HbbTV|NetCast|Web0S|webOS\.TV|BRAVIA|GoogleTV|Android TV|AppleTV|CrKey|Roku|\bAFT[A-Z]/i.test(ua)) d.type = "TV";
    else if (/iPad|Tablet|PlayBook|\bSilk\b|Kindle|\bTab\b/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) d.type = "tablet";
    else if (/Watch/.test(ua)) d.type = "wearable";
    else if (/Mobi|iPhone|iPod|Windows Phone|IEMobile|Opera Mini|KAIOS|BlackBerry/i.test(ua)) d.type = "mobile";
    else if (os.name) d.type = "desktop";
    if (!d.vendor) {
      if (/iPhone/.test(ua)) { d.vendor = "Apple"; d.model = "iPhone"; }
      else if (/iPad/.test(ua)) { d.vendor = "Apple"; d.model = "iPad"; }
      else if (/iPod/.test(ua)) { d.vendor = "Apple"; d.model = "iPod touch"; }
      else if (/Macintosh/.test(ua)) { d.vendor = "Apple"; d.model = "Mac"; }
      else if (/Android/.test(ua)) {
        var seg = /\(([^)]*)\)/.exec(ua), reduced = false;
        if (seg) {
          var toks = seg[1].split(";").map(function (t) { return t.trim(); }), at = -1;
          for (i = 0; i < toks.length; i++) if (/^Android/.test(toks[i])) { at = i; break; }
          for (i = at + 1; at >= 0 && i < toks.length; i++) {
            var t = toks[i];
            if (t === "K") { reduced = true; continue; }
            if (!t || /^(?:U|I|N|wv|Mobile|Tablet|rv:.*|[a-z]{2}(?:[-_][a-z]{2,4})?)$/i.test(t)) continue;
            d.model = t.replace(/\s*Build\/.*$/, "").trim();
            break;
          }
        }
        for (i = 0; d.model && i < UA_VENDORS.length; i++) if (UA_VENDORS[i][0].test(d.model)) { d.vendor = UA_VENDORS[i][1]; break; }
        if (reduced) r.notes.push("This is Chrome's reduced user agent: \"Android 10; K\" are fixed placeholders, so the real Android version and phone model are hidden.");
      }
    }
    if (r.browser.name === "Safari" && os.name === "macOS") r.notes.push("An iPad in desktop mode sends this same Mac user agent.");
    if (/^(?:Chrome|Microsoft Edge|Opera|Samsung Internet)$/.test(r.browser.name) && /^\d+\.0\.0\.0$/.test(r.browser.version)) {
      r.notes.push("Chromium browsers now send only the major version; the .0.0.0 part is a placeholder.");
    }
    return r;
  }
  C.parseUserAgent = parseUserAgent;

  // ------------------------------------------------------- JavaScript encoder
  /**
   * Encodes JavaScript so it is unreadable at a glance but runs unchanged.
   * mode "hex": eval("\x..\u...."); "charcodes": eval of a char-code list;
   * "base64": eval of UTF-8 Base64. Every mode is easy to reverse.
   */
  function encodeJs(code, mode) {
    code = String(code == null ? "" : code);
    var i, c, out = [];
    if (mode === "charcodes") {
      for (i = 0; i < code.length; i++) out.push(code.charCodeAt(i));
      return "eval([" + out.join(",") + "].map(function(c){return String.fromCharCode(c)}).join(\"\"));";
    }
    if (mode === "base64") {
      return "eval(new TextDecoder().decode(Uint8Array.from(atob(\"" + base64Encode(code) + "\"),function(c){return c.charCodeAt(0)})));";
    }
    for (i = 0; i < code.length; i++) {
      c = code.charCodeAt(i);
      out.push(c < 256 ? "\\x" + (c < 16 ? "0" : "") + c.toString(16) : "\\u" + ("000" + c.toString(16)).slice(-4));
    }
    return "eval(\"" + out.join("") + "\");";
  }
  /** Gets the original code back from encodeJs output, without running it. */
  function decodeJs(encoded) {
    var s = String(encoded), m;
    if ((m = /^eval\("((?:\\x[0-9a-f]{2}|\\u[0-9a-f]{4})*)"\);$/i.exec(s))) {
      return m[1].replace(/\\x([0-9a-f]{2})|\\u([0-9a-f]{4})/gi, function (_, x, u) { return String.fromCharCode(parseInt(x || u, 16)); });
    }
    if ((m = /^eval\(\[([\d,]*)\]\.map/.exec(s))) {
      return m[1] ? m[1].split(",").map(function (n) { return String.fromCharCode(+n); }).join("") : "";
    }
    if ((m = /atob\("([A-Za-z0-9+\/=]*)"\)/.exec(s))) return utf8Decode(base64Decode(m[1]));
    throw new Error("This is not output from this encoder.");
  }
  C.encodeJs = encodeJs;
  C.decodeJs = decodeJs;

  // -------------------------------------------------------------------- SQL
  var SQL_KEYWORDS = {};
  ("ADD ALL ALTER AND ANY AS ASC BEGIN BETWEEN BY CASCADE CASE CAST CHECK COLLATE COLUMN COMMIT CONFLICT CONSTRAINT CREATE CROSS " +
    "CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP DATABASE DEFAULT DELETE DESC DISTINCT DO DROP ELSE END ESCAPE EXCEPT EXISTS EXPLAIN " +
    "FALSE FETCH FIRST FOR FOREIGN FROM FULL GRANT GROUP HAVING IF ILIKE IN INDEX INNER INSERT INTERSECT INTERVAL INTO IS JOIN KEY " +
    "LATERAL LEFT LIKE LIMIT MATCHED MERGE NATURAL NEXT NOT NOTHING NULL NULLS OFFSET ON ONLY OR ORDER OUTER OVER PARTITION PRIMARY " +
    "RECURSIVE REFERENCES REPLACE RETURNING REVOKE RIGHT ROLLBACK ROW ROWS SELECT SET TABLE TEMPORARY THEN TO TOP TRUE TRUNCATE " +
    "UNION UNIQUE UPDATE USING VALUES VIEW WHEN WHERE WINDOW WITH").split(" ").forEach(function (k) { SQL_KEYWORDS[k] = true; });
  var SQL_RULES = [
    ["ws", /\s+/y], ["comment", /--[^\n]*/y], ["comment", /\/\*[\s\S]*?(?:\*\/|$)/y],
    ["string", /[NnEeXxBb]?'(?:[^']|'')*(?:'|$)/y], ["string", /\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$/y],
    ["ident", /"(?:[^"]|"")*(?:"|$)/y], ["ident", /`(?:[^`]|``)*(?:`|$)/y], ["ident", /\[[^\]\n]*\]/y],
    ["number", /(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/y], ["word", /[A-Za-z_\u00C0-\uFFFF][\w$\u00C0-\uFFFF]*/y],
    ["param", /(?:\?|[:@$][A-Za-z_]\w*|\$\d+)/y], ["op", /(?:<>|<=|>=|!=|\|\||::|->>|->|=>|:=|[-+*\/%=<>!&|^~])/y],
    ["punct", /[(),;.]/y]
  ];
  /** SQL tokens: { type: ws|comment|string|ident|number|word|param|op|punct|other, text }. Strings and comments stay intact. */
  function sqlTokenize(sql) {
    var s = String(sql == null ? "" : sql), toks = [], pos = 0;
    while (pos < s.length) {
      var hit = null;
      for (var r = 0; r < SQL_RULES.length; r++) {
        var re = SQL_RULES[r][1];
        re.lastIndex = pos;
        var m = re.exec(s);
        if (m && m[0].length) { hit = { type: SQL_RULES[r][0], text: m[0] }; break; }
      }
      if (!hit) hit = { type: "other", text: s.charAt(pos) };
      toks.push(hit);
      pos += hit.text.length;
    }
    return toks;
  }
  var SQL_CLAUSES = { "SELECT": 1, "FROM": 1, "WHERE": 1, "GROUP BY": 1, "ORDER BY": 1, "HAVING": 1, "INSERT INTO": 1, "VALUES": 1,
    "UPDATE": 1, "SET": 1, "DELETE FROM": 1, "RETURNING": 1, "WITH": 1, "WINDOW": 1, "ON CONFLICT": 1, "DELETE": 1, "MERGE INTO": 1 };
  var SQL_INLINE_CLAUSES = { "LIMIT": 1, "OFFSET": 1, "FETCH": 1 };
  var SQL_SETOPS = { "UNION": 1, "UNION ALL": 1, "INTERSECT": 1, "EXCEPT": 1 };
  /**
   * Formats SQL: clauses on their own lines, one select/group/order item per
   * line, AND/OR on new lines, subqueries indented. Strings, quoted names
   * and comments are kept exactly. opts: { indent: 2|4|"tab", keywordCase: "upper"|"lower"|"preserve" }.
   */
  function formatSql(sql, opts) {
    opts = opts || {};
    var unit = opts.indent === "tab" ? "\t" : repeat(" ", +opts.indent > 0 ? +opts.indent : 2);
    var kcase = opts.keywordCase || "upper";
    var raw = sqlTokenize(sql), toks = [], i, j;
    for (i = 0; i < raw.length; i++) {
      var t = raw[i];
      if (t.type === "ws") { if (toks.length && /\n/.test(t.text)) toks[toks.length - 1].nlAfter = true; continue; }
      t.upper = t.type === "word" ? t.text.toUpperCase() : t.text;
      toks.push(t);
    }
    // merge multi-word keywords
    var merged = [];
    for (i = 0; i < toks.length; i++) {
      var tk = toks[i];
      if (tk.type === "word") {
        var words = [tk];
        for (j = i + 1; j < toks.length && toks[j].type === "word" && j < i + 4; j++) words.push(toks[j]);
        var up = words.map(function (w) { return w.upper; });
        var phrase = null, n = 0;
        var tries = [
          [/^(?:GROUP|ORDER|PARTITION) BY$/, 2], [/^UNION ALL$/, 2], [/^INSERT INTO$/, 2], [/^DELETE FROM$/, 2], [/^MERGE INTO$/, 2],
          [/^ON CONFLICT$/, 2], [/^NATURAL (?:LEFT|RIGHT|FULL) OUTER JOIN$/, 4], [/^(?:NATURAL (?:LEFT|RIGHT|FULL|INNER)|(?:LEFT|RIGHT|FULL) OUTER) JOIN$/, 3],
          [/^(?:LEFT|RIGHT|FULL|INNER|CROSS|NATURAL) JOIN$/, 2]
        ];
        for (var k = 0; k < tries.length && !phrase; k++) {
          var cnt = tries[k][1];
          if (up.length >= cnt && tries[k][0].test(up.slice(0, cnt).join(" "))) { phrase = up.slice(0, cnt).join(" "); n = cnt; }
        }
        if (phrase) {
          merged.push({ type: "word", text: words.slice(0, n).map(function (w) { return w.text; }).join(" "), upper: phrase, kw: true, nlAfter: words[n - 1].nlAfter });
          i += n - 1;
          continue;
        }
        tk.kw = hasOwn.call(SQL_KEYWORDS, tk.upper);
      }
      merged.push(tk);
    }
    function kw(t) {
      if (!t.kw) return t.text;
      return kcase === "lower" ? t.text.toLowerCase() : kcase === "preserve" ? t.text : t.upper;
    }
    var out = "", level = 0, stack = [], clause = "", atLineStart = true, noSpace = false, between = false, prev = null, prev2 = null, lineIndent = 0;
    function nlAt(indent) {
      out = out.replace(/[ \t]+$/, "");
      if (!atLineStart && out) out += "\n";
      out += repeat(unit, Math.max(0, indent));
      lineIndent = indent;
      atLineStart = true;
    }
    function nl(extra) { nlAt(level + (extra || 0)); }
    function put(text, space) {
      if (!atLineStart && space && !noSpace && out && !/[\s(]$/.test(out)) out += " ";
      out += text;
      atLineStart = false;
      noSpace = false;
    }
    function topIsSub() { return !stack.length || stack[stack.length - 1].sub; }
    for (i = 0; i < merged.length; i++) {
      if (i > 0) prev2 = merged[i - 2] || null;
      var t2 = merged[i], U = t2.upper, next = merged[i + 1];
      if (t2.type === "comment") {
        if (prev && prev.nlAfter && !atLineStart) nl(clause ? 1 : 0);
        put(t2.text, true);
        if (/^--/.test(t2.text)) nl(clause ? 1 : 0);
        prev = t2;
        continue;
      }
      if (U === ";") {
        out = out.replace(/[ \t\n]+$/, "");
        out += ";";
        level = 0; stack = []; clause = ""; lineIndent = 0;
        if (i < merged.length - 1) { out += "\n\n"; atLineStart = true; }
        prev = t2;
        continue;
      }
      if (U === "(") {
        var sub = !!next && next.type === "word" && (next.upper === "SELECT" || next.upper === "WITH");
        var fn = prev && ((prev.type === "word" && !prev.kw) || prev.type === "ident") &&
          !(prev2 && prev2.kw && /^(?:INTO|INSERT INTO|TABLE|VIEW|INDEX|MERGE INTO|ON)$/.test(prev2.upper));
        put("(", !fn);
        stack.push({ sub: sub, level: level, clause: clause, indent: lineIndent });
        if (sub) { level = lineIndent + 1; nl(); }
        noSpace = true;
        prev = t2;
        continue;
      }
      if (U === ")") {
        var top = stack.pop();
        if (top && top.sub) { level = top.level; clause = top.clause; nlAt(top.indent); }
        else out = out.replace(/[ \t]+$/, "");
        put(")", false);
        prev = t2;
        continue;
      }
      if (U === ",") {
        out = out.replace(/[ \t]+$/, "");
        put(",", false);
        if (topIsSub() && /^(?:SELECT|GROUP BY|ORDER BY|SET|RETURNING|VALUES|WITH|PARTITION BY)$/.test(clause)) nl(1);
        prev = t2;
        continue;
      }
      if (U === ".") { out = out.replace(/[ \t]+$/, ""); put(".", false); noSpace = true; prev = t2; continue; }
      if (t2.type === "word" && t2.kw && topIsSub()) {
        if (hasOwn.call(SQL_CLAUSES, U) && !(U === "SET" && clause === "ON CONFLICT")) {
          if (out) nl();
          put(kw(t2), false);
          clause = U;
          nl(1);
          prev = t2;
          continue;
        }
        if (hasOwn.call(SQL_SETOPS, U)) { nl(); put(kw(t2), false); nl(); clause = ""; prev = t2; continue; }
        if (hasOwn.call(SQL_INLINE_CLAUSES, U)) { nl(); put(kw(t2), false); clause = U; prev = t2; continue; }
        if (/JOIN$/.test(U)) { nl(1); put(kw(t2), false); clause = "FROM"; prev = t2; continue; }
        if (U === "BETWEEN") between = true;
        if ((U === "AND" || U === "OR") && /^(?:WHERE|HAVING|FROM)$/.test(clause)) {
          if (U === "AND" && between) { between = false; put(kw(t2), true); prev = t2; continue; }
          nl(1);
          put(kw(t2), false);
          prev = t2;
          continue;
        }
      }
      if (t2.type === "op") {
        var unary = (U === "-" || U === "+") && (!prev || prev.type === "op" || prev.upper === "(" || prev.upper === "," || (prev.type === "word" && prev.kw));
        if (U === "::") { out = out.replace(/[ \t]+$/, ""); put("::", false); noSpace = true; prev = t2; continue; }
        put(U, true);
        if (unary) noSpace = true;
        prev = t2;
        continue;
      }
      put(t2.type === "word" ? kw(t2) : t2.text, true);
      prev = t2;
    }
    return out.replace(/[ \t]+$/gm, "").replace(/^\n+/, "").replace(/\s+$/, "");
  }
  C.sqlTokenize = sqlTokenize;
  C.formatSql = formatSql;

  // ------------------------------------------------------------------- HTML
  var HTML_BLOCK = "html|head|body|title|meta|link|base|style|script|noscript|template|div|p|ul|ol|li|dl|dt|dd|table|thead|tbody|tfoot|tr|td|th|caption|colgroup|col|section|article|aside|header|footer|nav|main|figure|figcaption|h[1-6]|hr|br|blockquote|form|fieldset|legend|address|details|summary|pre|option|optgroup|!doctype";
  var HTML_BLOCK_RE = new RegExp("[ \\t\\n\\r\\f]*(<\\/?(?:" + HTML_BLOCK + ")(?=[\\s/>])[^>]*>)[ \\t\\n\\r\\f]*", "gi");
  /**
   * Minifies HTML. Contents of <pre>, <textarea>, <script> and <style> are
   * kept exactly; whitespace is collapsed to one space and removed only next
   * to block-level tags, so inline text keeps its spaces. Conditional
   * comments (<!--[if) and <!--! comments are kept.
   */
  function minifyHtml(html, opts) {
    opts = opts || {};
    var keep = [], s = String(html == null ? "" : html);
    s = s.replace(/<(pre|textarea|script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, function (m) { keep.push(m); return "\u0000" + (keep.length - 1) + "\u0000"; });
    // Quoted attribute values keep their exact whitespace and any < > inside them.
    s = s.replace(/<[a-zA-Z][a-zA-Z0-9:-]*(?:"[^"]*"|'[^']*'|[^>"'])*>/g, function (tag) {
      return tag.replace(/"[^"]*"|'[^']*'/g, function (v) {
        if (!/[\t\n\r\f<>]|  /.test(v)) return v;
        keep.push(v); return "\u0000" + (keep.length - 1) + "\u0000";
      });
    });
    if (opts.removeComments !== false) s = s.replace(/<!--(?!\[if|!)[\s\S]*?-->/g, "");
    if (opts.collapseWhitespace !== false) {
      s = s.replace(/[ \t\n\r\f]+/g, " ").replace(HTML_BLOCK_RE, "$1").replace(/^[ \t\n\r\f]+|[ \t\n\r\f]+$/g, "");
    }
    return s.replace(/\u0000(\d+)\u0000/g, function (m, k) { return keep[+k]; });
  }
  /**
   * Escapes & < > " ' as entities (&amp; &lt; &gt; &quot; &#39;, or &#38; style
   * with opts.numeric); opts.nonAscii also turns every non-ASCII character
   * into &#N; (an emoji becomes one entity, not two).
   */
  function escapeHtml(s, opts) {
    opts = opts || {};
    var out = String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return opts.numeric ? "&#" + c.charCodeAt(0) + ";" : { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
    if (opts.nonAscii) out = out.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\u0080-\uFFFF]/g, function (ch) { return "&#" + ch.codePointAt(0) + ";"; });
    return out;
  }
  C.minifyHtml = minifyHtml;
  C.escapeHtml = escapeHtml;

  // --------------------------------------------------------------- Markdown
  // A compact CommonMark/GFM-style converter: headings (# and underlined),
  // paragraphs, emphasis, ~~strike~~, `code`, fenced and indented code,
  // block quotes, nested and task lists, tables, links, images, autolinks,
  // reference links, hard breaks. Unsafe link schemes (javascript:,
  // vbscript:, data: except images) are replaced with #.
  function mdEsc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
  function mdSafeUrl(url, isImage) {
    var u = String(url).trim().replace(/^<|>$/g, "");
    var probe = u.replace(/[\x00-\x20\x7f]/g, "").toLowerCase();
    if (/^(?:javascript|vbscript):/.test(probe)) return "#";
    if (/^data:/.test(probe) && !(isImage && /^data:image\/(?:png|gif|jpe?g|webp);/.test(probe))) return "#";
    return u;
  }
  var MD_BLOCK_HTML = /^ {0,3}<\/?(?:address|article|aside|blockquote|details|dialog|div|dl|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|main|nav|ol|p|pre|section|summary|table|tbody|td|tfoot|th|thead|tr|ul|video|audio|iframe|script|style|!--)(?=[\s>\/]|$)/i;
  function markdownToHtml(src, opts) {
    opts = opts || {};
    var keepHtml = opts.keepHtml !== false, refs = {};
    var text = String(src == null ? "" : src).replace(/\r\n?/g, "\n").replace(/\u0000/g, "\uFFFD");
    // Reference definitions: [id]: url "title"
    text = text.replace(/^ {0,3}\[([^\]\n]+)\]:[ \t]*<?([^\s>]+)>?(?:[ \t]+(?:"([^"\n]*)"|'([^'\n]*)'|\(([^)\n]*)\)))?[ \t]*$/gm, function (m, id, url, t1, t2, t3) {
      var k = id.trim().toLowerCase().replace(/\s+/g, " ");
      if (!hasOwn.call(refs, k)) refs[k] = { url: url, title: t1 || t2 || t3 || "" };
      return "\u0001";
    });
    var lines = text.split("\n").filter(function (l) { return l !== "\u0001"; }).map(function (l) {
      return l.replace(/^[ \t]+/, function (ws) { return ws.replace(/\t/g, "    "); });
    });

    function inline(s) {
      var store = [];
      function keep(html) { store.push(html); return "\u0000" + (store.length - 1) + "\u0000"; }
      s = s.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, function (m, ticks, code) {
        code = code.replace(/\n/g, " ");
        if (/^ .* $/.test(code) && /\S/.test(code)) code = code.slice(1, -1);
        return keep("<code>" + mdEsc(code) + "</code>");
      });
      s = s.replace(/\\([!"#$%&'()*+,\-.\/:;<=>?@\[\\\]^_`{|}~])/g, function (m, c) { return keep(mdEsc(c)); });
      s = s.replace(/<((?:https?|ftp|mailto):[^\s<>]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)>/gi, function (m, url) {
        var href = /@/.test(url) && !/^mailto:/i.test(url) ? "mailto:" + url : url;
        return keep('<a href="' + mdEsc(mdSafeUrl(href)) + '">' + mdEsc(url) + "</a>");
      });
      if (keepHtml) s = s.replace(/<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][\w:.-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>|<!--[\s\S]*?-->/g, function (m) { return keep(m); });
      s = mdEsc(s);
      function link(img, label, url, title) {
        url = mdSafeUrl(url, img);
        var t = title ? ' title="' + title + '"' : "";
        if (img) return keep('<img src="' + mdEsc(url) + '" alt="' + label.replace(/<[^>]*>/g, "") + '"' + t + ">");
        return keep('<a href="' + mdEsc(url) + '"' + t + ">" + label + "</a>");
      }
      s = s.replace(/(!?)\[([^\]]*)\]\(\s*(&lt;[^>]*?&gt;|(?:[^\s()]|\([^\s()]*\))+)(?:\s+(?:&quot;([^"]*?)&quot;|'([^']*)'))?\s*\)/g, function (m, bang, label, url, t1, t2) {
        return link(!!bang, label, url.replace(/^&lt;|&gt;$/g, "").replace(/&amp;/g, "&"), t1 || t2 || "");
      });
      s = s.replace(/(!?)\[([^\]]+)\](?:\[([^\]]*)\])?/g, function (m, bang, label, ref) {
        var k = (ref || label).replace(/<[^>]*>/g, "").trim().toLowerCase().replace(/\s+/g, " ");
        if (!hasOwn.call(refs, k)) return m;
        return link(!!bang, label, refs[k].url, mdEsc(refs[k].title));
      });
      s = s.replace(/(^|[\s(])((?:https?:\/\/|www\.)[^\s<]*[^\s<.,:;"')\]!?*_~])/g, function (m, pre, url) {
        return pre + keep('<a href="' + mdEsc(mdSafeUrl((/^www\./i.test(url) ? "http://" : "") + url.replace(/&amp;/g, "&"))) + '">' + url + "</a>");
      });
      s = s.replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "<strong>$2</strong>");
      s = s.replace(/(^|[^*\w])\*(?=[^\s*])([\s\S]*?[^\s*])\*(?![*\w])/g, "$1<em>$2</em>");
      s = s.replace(/(^|[^\w])_(?=[^\s_])([\s\S]*?[^\s_])_(?!\w)/g, "$1<em>$2</em>");
      s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>");
      s = s.replace(/(?: {2,}|\\)\n/g, "<br>\n");
      for (var guard = 0; /\u0000\d+\u0000/.test(s) && guard < 5; guard++) s = s.replace(/\u0000(\d+)\u0000/g, function (m, k) { return store[+k]; });
      return s;
    }
    var FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^`\s]*)[^`]*$/;
    var HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
    var ATX = /^ {0,3}(#{1,6})(?:[ \t]+|$)(.*?)(?:[ \t]+#+)?[ \t]*$/;
    var ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*)|$)/;
    var QUOTE = /^ {0,3}> ?/;
    function isBlank(l) { return /^[ \t]*$/.test(l); }
    function indentOf(l) { return /^ */.exec(l)[0].length; }
    function splitRow(row) {
      var r = row.trim().replace(/^\|/, "").replace(/(^|[^\\])\|$/, "$1"), cells = [], cur = "";
      for (var i = 0; i < r.length; i++) {
        if (r.charAt(i) === "\\" && r.charAt(i + 1) === "|") { cur += "|"; i++; continue; }
        if (r.charAt(i) === "|") { cells.push(cur.trim()); cur = ""; continue; }
        cur += r.charAt(i);
      }
      cells.push(cur.trim());
      return cells;
    }
    function isDelimRow(l) { return /\|/.test(l) || /^\s*:?-+:?\s*$/.test(l) ? /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(l) : false; }
    function startsBlock(l) {
      return FENCE.test(l) || HR.test(l) || ATX.test(l) || QUOTE.test(l) || (keepHtml && MD_BLOCK_HTML.test(l)) ||
        (ITEM.test(l) && !isBlank(ITEM.exec(l)[4] || "") && (/^[-*+]/.test(ITEM.exec(l)[2]) || /^1[.)]/.test(ITEM.exec(l)[2])));
    }
    function blocks(ls) {
      var out = [], i = 0, m;
      while (i < ls.length) {
        var line = ls[i];
        if (isBlank(line)) { i++; continue; }
        if ((m = FENCE.exec(line))) {
          var fence = m[1], lang = m[2], ind = indentOf(line), code = [];
          i++;
          var close = new RegExp("^ {0,3}" + (fence.charAt(0) === "`" ? "`" : "~") + "{" + fence.length + ",}[ \\t]*$");
          while (i < ls.length && !close.test(ls[i])) { code.push(ls[i].replace(new RegExp("^ {0," + ind + "}"), "")); i++; }
          i++;
          out.push("<pre><code" + (lang ? ' class="language-' + mdEsc(lang) + '"' : "") + ">" + mdEsc(code.join("\n") + (code.length ? "\n" : "")) + "</code></pre>");
          continue;
        }
        if ((m = ATX.exec(line))) { out.push("<h" + m[1].length + ">" + inline(m[2].trim()) + "</h" + m[1].length + ">"); i++; continue; }
        if (HR.test(line)) { out.push("<hr>"); i++; continue; }
        if (QUOTE.test(line)) {
          var q = [];
          while (i < ls.length && !isBlank(ls[i]) && (QUOTE.test(ls[i]) || (q.length && !startsBlock(ls[i])))) { q.push(ls[i].replace(QUOTE, "")); i++; }
          out.push("<blockquote>\n" + blocks(q) + "\n</blockquote>");
          continue;
        }
        if (ITEM.test(line)) {
          var r = list(ls, i);
          out.push(r.html);
          i = r.next;
          continue;
        }
        if (indentOf(line) >= 4) {
          var cb = [];
          while (i < ls.length && (indentOf(ls[i]) >= 4 || isBlank(ls[i]))) { cb.push(ls[i].slice(4)); i++; }
          while (cb.length && isBlank(cb[cb.length - 1])) cb.pop();
          out.push("<pre><code>" + mdEsc(cb.join("\n") + "\n") + "</code></pre>");
          continue;
        }
        if (keepHtml && MD_BLOCK_HTML.test(line)) {
          var h = [];
          while (i < ls.length && !isBlank(ls[i])) { h.push(ls[i]); i++; }
          out.push(h.join("\n"));
          continue;
        }
        if (/\|/.test(line) && i + 1 < ls.length && isDelimRow(ls[i + 1])) {
          var head = splitRow(line), aligns = splitRow(ls[i + 1]).map(function (c) {
            return /^:-+:$/.test(c) ? "center" : /^-+:$/.test(c) ? "right" : /^:-+$/.test(c) ? "left" : "";
          });
          if (aligns.length === head.length) {
            var cellTag = function (tag, c, k) { return "<" + tag + (aligns[k] ? ' style="text-align:' + aligns[k] + '"' : "") + ">" + inline(c) + "</" + tag + ">"; };
            var html = "<table>\n<thead>\n<tr>" + head.map(function (c, k) { return cellTag("th", c, k); }).join("") + "</tr>\n</thead>";
            i += 2;
            var rows = [];
            while (i < ls.length && !isBlank(ls[i]) && /\|/.test(ls[i]) && !startsBlock(ls[i])) {
              var cells = splitRow(ls[i]);
              rows.push("<tr>" + head.map(function (x, k) { return cellTag("td", cells[k] || "", k); }).join("") + "</tr>");
              i++;
            }
            out.push(html + (rows.length ? "\n<tbody>\n" + rows.join("\n") + "\n</tbody>" : "") + "\n</table>");
            continue;
          }
        }
        var para = [];
        while (i < ls.length && !isBlank(ls[i])) {
          if (para.length) {
            if (/^ {0,3}=+[ \t]*$/.test(ls[i])) { out.push("<h1>" + inline(para.join("\n").trim()) + "</h1>"); para = null; i++; break; }
            if (/^ {0,3}-+[ \t]*$/.test(ls[i])) { out.push("<h2>" + inline(para.join("\n").trim()) + "</h2>"); para = null; i++; break; }
            if (startsBlock(ls[i])) break;
          }
          para.push(ls[i].replace(/^ +/, ""));
          i++;
        }
        if (para && para.length) out.push("<p>" + inline(para.join("\n").replace(/[ \t]+$/, "")) + "</p>");
      }
      return out.join("\n");
    }
    function list(ls, i) {
      var first = ITEM.exec(ls[i]), ordered = /\d/.test(first[2]), bullet = first[2].slice(-1), start = ordered ? parseInt(first[2], 10) : 1;
      var items = [], loose = false, sawBlankBetween = false;
      while (i < ls.length) {
        var m = ITEM.exec(ls[i]);
        if (!m || /\d/.test(m[2]) !== ordered || m[2].slice(-1) !== bullet) break;
        var gap = m[3] ? m[3].length : 1;
        var content = m[4] === undefined ? "" : m[4];
        if (gap > 4 && content) { content = m[3].slice(1) + content; gap = 1; }
        var ci = m[1].length + m[2].length + gap, item = [content];
        i++;
        while (i < ls.length) {
          var l = ls[i];
          if (isBlank(l)) {
            var j = i;
            while (j < ls.length && isBlank(ls[j])) j++;
            if (j < ls.length && indentOf(ls[j]) >= ci) { for (; i < j; i++) item.push(""); continue; }
            var nx = j < ls.length ? ITEM.exec(ls[j]) : null;
            if (nx && indentOf(ls[j]) < ci && /\d/.test(nx[2]) === ordered && nx[2].slice(-1) === bullet) sawBlankBetween = true;
            i = j;
            break;
          }
          if (indentOf(l) >= ci) { item.push(l.slice(ci)); i++; continue; }
          if (ITEM.test(l) || startsBlock(l) || isBlank(item[item.length - 1])) break;
          item.push(l.replace(/^ +/, ""));
          i++;
        }
        if (sawBlankBetween) loose = true;
        var inner = item.join("\n").replace(/\n+$/, "");
        if (/\n\n(?=\S)/.test(inner)) loose = true;
        items.push(inner);
        if (i < ls.length && !ITEM.test(ls[i])) break;
        sawBlankBetween = false;
      }
      var html = items.map(function (it) {
        var task = /^\[([ xX])\][ \t]+/.exec(it), box = "";
        if (task) { box = '<input type="checkbox" disabled' + (task[1] !== " " ? " checked" : "") + "> "; it = it.slice(task[0].length); }
        var body = blocks(it.split("\n"));
        if (!loose) body = body.replace(/^<p>([\s\S]*?)<\/p>(?=\n|$)/, "$1").replace(/\n<p>([\s\S]*?)<\/p>(?=\n|$)/g, "\n$1");
        return "<li>" + box + body + "</li>";
      }).join("\n");
      var tag = ordered ? "ol" : "ul";
      return { html: "<" + tag + (ordered && start !== 1 ? ' start="' + start + '"' : "") + ">\n" + html + "\n</" + tag + ">", next: i };
    }
    return blocks(lines);
  }
  C.markdownToHtml = markdownToHtml;

  // ---------------------------------------------------------------- DOM / UI
  var ui = {};
  if (typeof document !== "undefined" && document.addEventListener) {
    var pageFileHandler = null;
    ui.$ = function (id) { return document.getElementById(id); };
    /** Writes to the page's #global-status line (role="status"). */
    ui.status = function (text, isError) {
      var el = document.getElementById("global-status");
      if (el) { el.textContent = text; el.className = isError ? "ide-status ide-error" : "ide-status"; }
    };
    /** Copies text to the clipboard, with a fallback for browsers without the Clipboard API. */
    ui.copy = function (text, what) {
      text = String(text == null ? "" : text);
      if (!text) { ui.status("Nothing to copy yet.", true); return Promise.resolve(false); }
      function fallback() {
        var ta = document.createElement("textarea"), ok = false;
        ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.select();
        try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
        document.body.removeChild(ta);
        return ok;
      }
      function done(ok) { ui.status(ok ? (what || "Result") + " copied to the clipboard." : "Copy failed: select the text and press Ctrl+C.", !ok); return ok; }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(text).then(function () { return done(true); }, function () { return done(fallback()); });
      }
      return Promise.resolve(done(fallback()));
    };
    /** Saves text (or a Blob) as a file. */
    ui.download = function (filename, data, mime) {
      if (data == null || data === "") { ui.status("Nothing to download yet.", true); return; }
      var blob = (typeof Blob !== "undefined" && data instanceof Blob) ? data : new Blob([data], { type: (mime || "text/plain") + ";charset=utf-8" });
      var url = URL.createObjectURL(blob), a = document.createElement("a");
      a.href = url; a.download = filename; a.rel = "noopener"; a.style.display = "none";
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
      ui.status("Saved " + filename + ".");
    };
    ui.debounce = function (fn, ms) {
      var t;
      return function () { var a = arguments, self = this; clearTimeout(t); t = setTimeout(function () { fn.apply(self, a); }, ms || 250); };
    };
    ui.formatBytes = function (n) {
      if (n < 1024) return n + " B";
      var u = ["KB", "MB", "GB"], i = -1;
      do { n /= 1024; i++; } while (n >= 1024 && i < 2);
      return (n < 10 ? n.toFixed(1) : Math.round(n)) + " " + u[i];
    };
    /** Reads a Blob as an ArrayBuffer (Blob.arrayBuffer with a FileReader fallback). */
    ui.readBlob = function (blob) {
      if (blob.arrayBuffer) return blob.arrayBuffer();
      return new Promise(function (resolve, reject) {
        var fr = new FileReader();
        fr.onload = function () { resolve(fr.result); };
        fr.onerror = function () { reject(fr.error || new Error("Could not read the file.")); };
        fr.readAsArrayBuffer(blob);
      });
    };
    /**
     * Reads a file in chunks (default 4 MB), yielding to the browser between
     * chunks. onChunk(bytes, offset, total) may return false to stop early;
     * the promise then resolves to false.
     */
    ui.readChunks = function (file, onChunk, chunkSize) {
      chunkSize = chunkSize || 4 * 1024 * 1024;
      var offset = 0;
      return new Promise(function (resolve, reject) {
        function next() {
          if (offset >= file.size) { resolve(true); return; }
          ui.readBlob(file.slice(offset, offset + chunkSize)).then(function (buf) {
            if (onChunk(new Uint8Array(buf), offset, file.size) === false) { resolve(false); return; }
            offset += buf.byteLength || chunkSize;
            setTimeout(next, 0);
          }, reject);
        }
        next();
      });
    };
    /**
     * Turns an element into a file drop zone that also works by click, Enter
     * or Space (it opens a file picker). A file dropped anywhere else on the
     * page goes to the same handler instead of making the browser leave.
     */
    ui.fileDrop = function (zone, onFile, opts) {
      if (!zone || typeof onFile !== "function") return null;
      opts = opts || {};
      var input = document.createElement("input");
      input.type = "file";
      input.hidden = true;
      input.tabIndex = -1;
      input.setAttribute("aria-hidden", "true");
      if (opts.accept) input.accept = opts.accept;
      zone.parentNode.insertBefore(input, zone.nextSibling);
      zone.setAttribute("role", "button");
      zone.tabIndex = 0;
      if (!zone.getAttribute("aria-label")) zone.setAttribute("aria-label", (opts.label || "Choose a file") + ": drop it here, or press Enter to browse");
      function take(file) { if (file) onFile(file); }
      zone.addEventListener("click", function () { input.click(); });
      zone.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); }
      });
      input.addEventListener("change", function () { take(input.files && input.files[0]); input.value = ""; });
      zone.addEventListener("dragover", function (e) { e.preventDefault(); zone.classList.add("dragover"); });
      zone.addEventListener("dragleave", function () { zone.classList.remove("dragover"); });
      zone.addEventListener("drop", function (e) {
        e.preventDefault();
        zone.classList.remove("dragover");
        take(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]);
      });
      pageFileHandler = take;
      return { input: input };
    };
    // Page-wide guard: a file dropped outside a drop zone must not replace the tool page.
    var hasFiles = function (e) {
      var types = e.dataTransfer && e.dataTransfer.types;
      if (!types) return false;
      for (var i = 0; i < types.length; i++) if (types[i] === "Files") return true;
      return false;
    };
    document.addEventListener("dragover", function (e) {
      if (!hasFiles(e) || e.defaultPrevented) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = pageFileHandler ? "copy" : "none";
    });
    document.addEventListener("drop", function (e) {
      if (!hasFiles(e) || e.defaultPrevented) return;
      e.preventDefault();
      if (pageFileHandler) pageFileHandler(e.dataTransfer.files[0]);
      else ui.status("This tool works on text: paste it into the box instead of dropping a file.", true);
    });
  }
  C.ui = ui;

  if (root) root.BTCoding = C;
  if (typeof module === "object" && module && module.exports) module.exports = C;
})(typeof window !== "undefined" ? window : null);
