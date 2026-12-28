/* DataEngine: pure helpers shared by the data tools (no DOM access, safe to run in Node).
   Tested in tests/data-engine.test.js. */
window.DataEngine = (function () {
  "use strict";

  // ---------------------------------------------------------------------------
  // Hex
  // ---------------------------------------------------------------------------
  var HEX = [];
  for (var h = 0; h < 256; h++) HEX.push((h < 16 ? "0" : "") + h.toString(16));

  function toBytes(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (data && data.buffer instanceof ArrayBuffer) return new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength);
    if (Array.isArray(data)) return Uint8Array.from(data);
    return new Uint8Array(0);
  }

  // Classic hex dump: 8-digit offset, 16 bytes in hex, printable ASCII. Options limit the range
  // ({ offset, length }) so a large file can be shown in pages without freezing the browser, and
  // base is added to the printed offsets (for a slice read from the middle of a file).
  function createHexDump(data, options) {
    var bytes = toBytes(data);
    var o = options || {};
    var base = Math.max(0, Math.floor(o.base || 0));
    var start = Math.max(0, Math.floor(o.offset || 0));
    var end = o.length == null ? bytes.length : Math.min(bytes.length, start + Math.max(0, Math.floor(o.length)));
    var lines = [];
    for (var i = start; i < end; i += 16) {
      var stop = Math.min(i + 16, end), hex = [], ascii = "";
      for (var j = i; j < stop; j++) {
        var b = bytes[j];
        hex.push(HEX[b]);
        ascii += b >= 32 && b <= 126 ? String.fromCharCode(b) : ".";
      }
      var offset = (base + i).toString(16);
      if (offset.length < 8) offset = "00000000".slice(offset.length) + offset;
      lines.push(offset + "  " + (hex.join(" ") + " ").padEnd(48, " ") + "  |" + ascii + "|");
    }
    return lines.length ? lines.join("\n") + "\n" : "";
  }

  // "48 65 6c", "0x48,0x65", "\x48\x65" or "48656c" -> bytes.
  function parseHex(text) {
    var s = String(text == null ? "" : text).replace(/\\x|0x/gi, "").replace(/[\s,;:\-]/g, "");
    if (!s) return { bytes: new Uint8Array(0) };
    if (/[^0-9a-f]/i.test(s)) return { error: "Use the digits 0-9 and the letters A-F only." };
    if (s.length % 2) return { error: "Hex needs an even number of digits: two digits per byte." };
    var out = new Uint8Array(s.length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
    return { bytes: out };
  }

  // True when the text only contains hex byte pairs (with optional separators or 0x prefixes).
  function looksLikeHex(text) {
    var s = String(text == null ? "" : text).trim();
    if (!s) return false;
    var r = parseHex(s);
    return !r.error && r.bytes.length > 0;
  }

  // File type from its first bytes ("magic number"); null when unknown.
  function detectFileType(data) {
    var b = toBytes(data);
    function at(sig, off) {
      off = off || 0;
      if (b.length < off + sig.length) return false;
      for (var i = 0; i < sig.length; i++) if (b[off + i] !== (typeof sig === "string" ? sig.charCodeAt(i) : sig[i])) return false;
      return true;
    }
    if (at([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "PNG image";
    if (at([0xff, 0xd8, 0xff])) return "JPEG image";
    if (at("GIF87a") || at("GIF89a")) return "GIF image";
    if (at("%PDF-")) return "PDF document";
    if (at([0x50, 0x4b, 0x03, 0x04]) || at([0x50, 0x4b, 0x05, 0x06])) return "ZIP archive (also DOCX, XLSX, PPTX, EPUB, JAR or APK)";
    if (at([0x1f, 0x8b])) return "GZIP archive";
    if (at("RIFF") && at("WEBP", 8)) return "WebP image";
    if (at("RIFF") && at("WAVE", 8)) return "WAV audio";
    if (at("RIFF") && at("AVI ", 8)) return "AVI video";
    if (at("ftyp", 4)) return "MP4, MOV or HEIC (ISO media)";
    if (at("ID3")) return "MP3 audio";
    if (at("OggS")) return "Ogg audio or video";
    if (at("fLaC")) return "FLAC audio";
    if (at([0x1a, 0x45, 0xdf, 0xa3])) return "Matroska or WebM video";
    if (at([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return "7-Zip archive";
    if (at("Rar!")) return "RAR archive";
    if (at("SQLite format 3")) return "SQLite database";
    if (at([0x7f, 0x45, 0x4c, 0x46])) return "ELF executable (Linux)";
    if (at("MZ")) return "Windows executable (EXE or DLL)";
    if (at([0xcf, 0xfa, 0xed, 0xfe]) || at([0xce, 0xfa, 0xed, 0xfe])) return "Mach-O executable (macOS)";
    if (at([0xca, 0xfe, 0xba, 0xbe])) return "Java class file or macOS universal binary";
    if (at("wOFF") || at("wOF2")) return "WOFF web font";
    if (at([0x00, 0x00, 0x01, 0x00])) return "ICO icon";
    if (at("BM") && b.length > 26) return "BMP image";
    if (at([0xef, 0xbb, 0xbf])) return "Text with a UTF-8 byte order mark";
    if (at([0xff, 0xfe]) || at([0xfe, 0xff])) return "Text with a UTF-16 byte order mark";
    return null;
  }

  // ---------------------------------------------------------------------------
  // CSV (RFC 4180 with a few forgiving extras)
  // ---------------------------------------------------------------------------
  var DELIMS = [",", ";", "\t", "|"];

  // Pick the delimiter that splits the first lines most consistently (quotes are respected).
  function detectDelimiter(text) {
    var s = String(text == null ? "" : text).slice(0, 20000);
    var lines = [], counts = {}, inQ = false, line = 0, i, c;
    DELIMS.forEach(function (d) { counts[d] = [0]; });
    for (i = 0; i < s.length && line < 20; i++) {
      c = s[i];
      if (c === '"') inQ = !inQ;
      else if (!inQ && (c === "\n" || c === "\r")) {
        if (c === "\r" && s[i + 1] === "\n") i++;
        line++;
        DELIMS.forEach(function (d) { counts[d].push(0); });
      } else if (!inQ && DELIMS.indexOf(c) >= 0) counts[c][line]++;
    }
    lines = counts[","].length;
    var best = ",", bestScore = 0;
    DELIMS.forEach(function (d) {
      var per = counts[d].slice(0, lines).filter(function (n, idx) { return n > 0 || idx < lines - 1; });
      var used = per.filter(function (n) { return n > 0; });
      if (!used.length) return;
      var mean = used.reduce(function (a, b) { return a + b; }, 0) / used.length;
      var consistent = used.every(function (n) { return n === used[0]; });
      var score = mean * (used.length / Math.max(1, per.length)) * (consistent ? 2 : 1);
      if (score > bestScore) { bestScore = score; best = d; }
    });
    return best;
  }

  // Full parse. Returns { rows, quoted, delimiter, unclosedQuote }: rows is an array of string arrays and
  // quoted[r][c] tells whether a cell was written in quotes (so "" can differ from an empty cell).
  // Quoted fields may hold delimiters, doubled quotes ("") and line breaks.
  function parseCSVDetailed(text, options) {
    var o = options || {};
    var s = String(text == null ? "" : text);
    if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
    var delim = o.delimiter && o.delimiter !== "auto" ? (o.delimiter === "tab" ? "\t" : o.delimiter) : detectDelimiter(s);
    var trim = o.trim !== false, skipEmpty = o.skipEmptyLines !== false;
    var rows = [], quoted = [], row = [], rowQ = [], field = "", isQuoted = false, inQuotes = false, afterQuote = false;
    var n = s.length, i = 0, c;
    function endField() {
      row.push(isQuoted ? field : (trim ? field.trim() : field));
      rowQ.push(isQuoted);
      field = ""; isQuoted = false; afterQuote = false;
    }
    function endRow() {
      endField();
      var blank = row.length === 1 && row[0] === "" && !rowQ[0];
      if (!(skipEmpty && blank)) { rows.push(row); quoted.push(rowQ); }
      row = []; rowQ = [];
    }
    while (i < n) {
      c = s[i];
      if (inQuotes) {
        if (c === '"') {
          if (s[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQuotes = false; afterQuote = true; i++; continue;
        }
        if (c === "\r" && s[i + 1] === "\n") { field += "\n"; i += 2; continue; }
        field += c; i++; continue;
      }
      if (c === delim) { endField(); i++; continue; }
      if (c === "\n" || c === "\r") {
        endRow();
        i += c === "\r" && s[i + 1] === "\n" ? 2 : 1;
        continue;
      }
      if (c === '"' && !isQuoted && !afterQuote && field.trim() === "") {
        // Opening quote (spaces before it are ignored): "Smith, John"
        field = ""; isQuoted = true; inQuotes = true; i++; continue;
      }
      if (afterQuote) {
        // Text after a closing quote: keep it (lenient) unless it is only spaces.
        if (c !== " " && c !== "\t") field += c;
        i++; continue;
      }
      field += c; i++;
    }
    var unclosed = inQuotes;
    if (field !== "" || isQuoted || row.length) endRow();
    return { rows: rows, quoted: quoted, delimiter: delim, unclosedQuote: unclosed };
  }

  function parseCSV(text, options) { return parseCSVDetailed(text, options).rows; }

  var JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

  // "30" -> 30, "true" -> true, "" -> null (only when asked); "007" and huge integers stay text.
  function inferValue(v, wasQuoted, emptyAsNull) {
    if (v === "") return emptyAsNull && !wasQuoted ? null : "";
    if (wasQuoted) return v;
    if (JSON_NUMBER.test(v)) {
      var num = Number(v);
      if (isFinite(num) && (/[.eE]/.test(v) || Number.isSafeInteger(num))) return num;
      return v;
    }
    if (/^(true|false)$/i.test(v)) return v.toLowerCase() === "true";
    if (/^null$/i.test(v)) return null;
    return v;
  }

  // Unique, non-empty column names: blanks become column_3, repeats become name_2.
  function headerNames(cells) {
    var seen = {};
    return cells.map(function (h, i) {
      var name = String(h == null ? "" : h).trim() || "column_" + (i + 1);
      var base = name, k = 2;
      while (Object.prototype.hasOwnProperty.call(seen, name)) name = base + "_" + k++;
      seen[name] = true;
      return name;
    });
  }

  // CSV text -> array of objects (header row) or array of arrays (no header).
  // Options: delimiter, header (default true), inferTypes (default false), emptyAsNull (default false).
  function csvToJSON(text, options) {
    var o = options || {};
    var parsed = parseCSVDetailed(text, o);
    var rows = parsed.rows, q = parsed.quoted;
    var convert = function (v, r, c) { return o.inferTypes ? inferValue(v, q[r][c], o.emptyAsNull) : (o.emptyAsNull && v === "" && !q[r][c] ? null : v); };
    var data;
    if (o.header === false) {
      data = rows.map(function (row, r) { return row.map(function (v, c) { return convert(v, r, c); }); });
    } else if (!rows.length) {
      data = [];
    } else {
      var names = headerNames(rows[0]);
      data = [];
      for (var r = 1; r < rows.length; r++) {
        var obj = {}, row = rows[r], width = Math.max(names.length, row.length);
        for (var c = 0; c < width; c++) {
          var key = c < names.length ? names[c] : "column_" + (c + 1);
          obj[key] = c < row.length ? convert(row[c], r, c) : (o.emptyAsNull ? null : "");
        }
        data.push(obj);
      }
    }
    return { data: data, columns: o.header === false || !rows.length ? [] : headerNames(rows[0]), rowCount: data.length, delimiter: parsed.delimiter, unclosedQuote: parsed.unclosedQuote };
  }

  // ---------------------------------------------------------------------------
  // SQL INSERT statements
  // ---------------------------------------------------------------------------
  var RESERVED = ("ADD ALL ALTER AND ANY AS ASC BETWEEN BY CASE CHECK COLUMN CONSTRAINT CREATE CROSS CURRENT_DATE " +
    "CURRENT_TIME CURRENT_TIMESTAMP CURRENT_USER DATABASE DEFAULT DELETE DESC DISTINCT DROP ELSE END EXCEPT EXISTS " +
    "FALSE FETCH FOR FOREIGN FROM FULL GRANT GROUP HAVING IN INDEX INNER INSERT INTERSECT INTO IS JOIN KEY LEFT LIKE " +
    "LIMIT NOT NULL OFFSET ON OR ORDER OUTER PRIMARY REFERENCES RIGHT ROW ROWS SELECT SET TABLE THEN TO TOP TRUE " +
    "UNION UNIQUE UPDATE USER USING VALUES VIEW WHEN WHERE WITH").split(" ");

  function quoteIdent(name, dialect) {
    var s = String(name);
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(s) && RESERVED.indexOf(s.toUpperCase()) < 0) return s;
    if (dialect === "mysql") return "`" + s.replace(/`/g, "``") + "`";
    if (dialect === "sqlserver") return "[" + s.replace(/]/g, "]]") + "]";
    return '"' + s.replace(/"/g, '""') + '"';
  }

  // "sales.orders" keeps its schema prefix; anything unusual is quoted as one name.
  function quoteTable(name, dialect) {
    var s = String(name || "").trim() || "table_name";
    var parts = s.split(".");
    if (parts.length > 1 && parts.every(function (p) { return /^[A-Za-z_][A-Za-z0-9_]*$/.test(p); })) {
      return parts.map(function (p) { return quoteIdent(p, dialect); }).join(".");
    }
    return quoteIdent(s, dialect);
  }

  var SQL_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

  function sqlString(v, dialect) {
    var s = String(v).replace(/'/g, "''");
    if (dialect === "mysql") s = s.replace(/\\/g, "\\\\");
    // SQL Server needs N'...' to keep non-ASCII text in NVARCHAR columns.
    return (dialect === "sqlserver" && /[^\x00-\x7f]/.test(s) ? "N'" : "'") + s + "'";
  }

  // One SQL literal. Empty unquoted cells -> NULL; the bare word NULL -> NULL; numbers stay unquoted
  // unless they have leading zeros, a plus sign or more than 15 digits (IDs, phone numbers, codes).
  function sqlValue(v, wasQuoted, o) {
    if (v === "" && !wasQuoted) return o.emptyAs === "empty" ? "''" : "NULL";
    if (!wasQuoted && o.nullWord !== false && /^null$/i.test(v)) return "NULL";
    if (!wasQuoted && o.numbers !== false && SQL_NUMBER.test(v) && v.replace(/\D/g, "").length <= 15) return v;
    return sqlString(v, o.dialect);
  }

  // CSV text -> INSERT statements. Options: table, dialect ('standard' | 'mysql' | 'postgres' | 'sqlite' |
  // 'sqlserver'), delimiter, multiRow (one INSERT with many rows), batchSize, emptyAs ('null' | 'empty').
  function csvToSqlInsert(text, options) {
    var o = options || {};
    var parsed = parseCSVDetailed(text, { delimiter: o.delimiter });
    var rows = parsed.rows, q = parsed.quoted, warnings = [];
    if (parsed.unclosedQuote) warnings.push("A quoted value is not closed, so the last row may be incomplete.");
    if (rows.length < 2) return { sql: "", rowCount: 0, warnings: warnings.concat(["Add a header row and at least one data row."]), delimiter: parsed.delimiter };
    var dialect = o.dialect || "standard";
    var cols = headerNames(rows[0]).map(function (c) { return quoteIdent(c, dialect); });
    var table = quoteTable(o.table, dialect);
    var head = "INSERT INTO " + table + " (" + cols.join(", ") + ") VALUES";
    var tuples = [], extra = 0;
    for (var r = 1; r < rows.length; r++) {
      var vals = [];
      for (var c = 0; c < cols.length; c++) vals.push(c < rows[r].length ? sqlValue(rows[r][c], q[r][c], o) : "NULL");
      if (rows[r].length > cols.length) extra++;
      tuples.push("(" + vals.join(", ") + ")");
    }
    if (extra) warnings.push(extra + " row" + (extra === 1 ? " has" : "s have") + " more values than there are columns; the extra values were left out.");
    var sql;
    if (o.multiRow) {
      var size = Math.max(1, Math.min(1000, o.batchSize || 500)), parts = [];
      for (var b = 0; b < tuples.length; b += size) parts.push(head + "\n  " + tuples.slice(b, b + size).join(",\n  ") + ";");
      sql = parts.join("\n\n");
    } else {
      sql = tuples.map(function (t) { return head + " " + t + ";"; }).join("\n");
    }
    return { sql: sql, rowCount: tuples.length, columns: cols, warnings: warnings, delimiter: parsed.delimiter };
  }

  // ---------------------------------------------------------------------------
  // YAML
  // ---------------------------------------------------------------------------
  var YAML_SPECIAL = /^(?:~|null|true|false|yes|no|on|off|y|n|<<|=)$/i;
  var YAML_NUMBERISH = /^[-+]?(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][-+]?\d+)?$|^[-+]?0(?:x[0-9a-fA-F_]+|o[0-7_]+|b[01_]+)$|^[-+]?\.(?:inf|nan)$|^[-+]?\d[\d_]*(?::[0-5]?\d)+(?:\.\d*)?$/i;

  function yamlNeedsQuotes(s) {
    return s === "" ||
      /^\s|\s$/.test(s) ||
      /[\x00-\x1f\x7f\u0085\u2028\u2029\ufeff]/.test(s) ||
      /^[-?:,\[\]{}#&*!|>'"%@`]/.test(s) ||
      /^(?:---|\.\.\.)/.test(s) ||
      /:\s|:$|\s#/.test(s) ||
      YAML_SPECIAL.test(s) ||
      YAML_NUMBERISH.test(s) ||
      /^\d{4}-\d{1,2}-\d{1,2}(?:[Tt ]|$)/.test(s);
  }

  function yamlKey(k) { return yamlNeedsQuotes(k) ? JSON.stringify(k) : k; }

  function yamlString(s, indent) {
    var multiline = s.indexOf("\n") >= 0 && /[^\n]/.test(s) && !/[\x00-\x08\x0b-\x1f\x7f\u0085\u2028\u2029\ufeff]/.test(s);
    var first = s.replace(/^\n+/, "");
    if (multiline && !/^[ \t]/.test(first)) {
      var chomp = !/\n$/.test(s) ? "-" : /\n\n$/.test(s) ? "+" : "";
      var body = chomp === "-" ? s : s.slice(0, -1);
      var pad = new Array(indent + 1).join(" ");
      return "|" + chomp + "\n" + body.split("\n").map(function (l) { return l ? pad + l : ""; }).join("\n");
    }
    return yamlNeedsQuotes(s) ? JSON.stringify(s) : s;
  }

  function isBlock(v) {
    return v !== null && typeof v === "object" && (Array.isArray(v) ? v.length > 0 : Object.keys(v).length > 0);
  }

  function yamlScalar(v, indent) {
    if (v === null || v === undefined) return "null";
    if (typeof v === "boolean") return v ? "true" : "false";
    // 1e+21 -> 1.0e+21: YAML 1.1 parsers only read exponent numbers that have a decimal point.
    if (typeof v === "number") return isFinite(v) ? String(v).replace(/^(-?\d+)(e)/, "$1.0$2") : isNaN(v) ? ".nan" : v > 0 ? ".inf" : "-.inf";
    if (typeof v === "string") return yamlString(v, indent);
    if (Array.isArray(v)) return "[]";
    if (typeof v === "object") return "{}";
    return JSON.stringify(String(v));
  }

  function yamlBlock(v, ind) {
    var pad = new Array(ind + 1).join(" ");
    if (Array.isArray(v)) {
      return v.map(function (item) {
        if (isBlock(item)) return pad + "- " + yamlBlock(item, ind + 2).slice(ind + 2);
        return pad + "- " + yamlScalar(item, ind + 2);
      }).join("\n");
    }
    return Object.keys(v).map(function (k) {
      var val = v[k];
      if (val === undefined) return null;
      if (isBlock(val)) return pad + yamlKey(k) + ":\n" + yamlBlock(val, ind + 2);
      return pad + yamlKey(k) + ": " + yamlScalar(val, ind + 2);
    }).filter(function (l) { return l !== null; }).join("\n");
  }

  // Any JSON value -> block-style YAML (2-space indent). Strings that YAML would read as numbers,
  // booleans, null or dates are quoted, so the data types survive the round trip.
  function toYAML(value) {
    return (isBlock(value) ? yamlBlock(value, 0) : yamlScalar(value, 2)) + "\n";
  }

  // ---------------------------------------------------------------------------
  // Anonymizer
  // ---------------------------------------------------------------------------
  var EMAIL_RE = /[\p{L}\p{N}._%+\-]+@(?:[\p{L}\p{N}\-]+\.)+\p{L}{2,}/gu;
  var IPV4_RE = /(^|[^\w.])((?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))(?![\w]|\.\d)/g;
  var IPV6_RE = /(^|[^\w:.])((?:[0-9A-Fa-f]{0,4}:){2,7}(?:[0-9A-Fa-f]{1,4}|(?:\d{1,3}\.){3}\d{1,3})?)(?![\w:])/g;
  var CARD_RE = /(^|[^\w])(\d(?:[ \-]?\d){12,18})(?![\w])/g;
  var PHONE_RE = /(^|[^\w+\-\/.@])(\+?\(?\d(?:\d|[ .\-](?=\(?\d)|\((?=\d)|\)[ .\-]?(?=\d))*)(?![\w\/@])/g;
  var TITLES = ["Mr", "Mrs", "Ms", "Miss", "Mx", "Dr", "Prof", "Sir", "Dame", "Lady", "Lord", "Madam", "Mme", "Mlle",
    "Shri", "Smt", "Kumari", "Kum", "Rev", "Fr", "Capt", "Col", "Gen", "Lt", "Sgt", "Hon"];
  var NAME_WORD = "(?:[A-Z]\\.|[A-Z][A-Za-z'\\u2019\\-]+)";
  var TITLE_ALT = "(?:" + TITLES.concat(TITLES.map(function (t) { return t.toUpperCase(); })).join("|") + ")";
  // Stacked titles ("Lt. Col. Rao") are kept together; only the name after the last one is masked.
  var TITLE_RE = new RegExp("\\b(" + TITLE_ALT + "(?:\\.?[ \\t]+" + TITLE_ALT + "\\b)*" +
    ")(\\.?)([ \\t]+)(" + NAME_WORD + "(?:[ \\t]+" + NAME_WORD + "){0,5})", "g");

  function luhn(digits) {
    var sum = 0, alt = false;
    for (var i = digits.length - 1; i >= 0; i--) {
      var d = digits.charCodeAt(i) - 48;
      if (alt) { d *= 2; if (d > 9) d -= 9; }
      sum += d; alt = !alt;
    }
    return sum % 10 === 0;
  }

  function isIPv6(c) {
    if (c.indexOf(":") < 0 || /:::/.test(c)) return false;
    var dbl = c.split("::").length - 1;
    if (dbl > 1) return false;
    var tail = c.split(":").pop();
    var hasV4 = /\./.test(tail);
    var groups = c.split(":").filter(function (g) { return g !== ""; });
    var count = groups.length + (hasV4 ? 1 : 0);
    if (!groups.every(function (g) { return /^[0-9A-Fa-f]{1,4}$/.test(g) || (g === tail && hasV4); })) return false;
    return dbl ? count <= 7 : count === 8;
  }

  // Phone numbers: 7-15 digits written like a phone number. Dates, IP addresses, decimals and
  // long ID numbers are left alone.
  function isLikelyPhone(c) {
    var digits = c.replace(/\D/g, ""), n = digits.length;
    if (n < 7 || n > 15) return false;
    if (/^\d{4}[\-. ]\d{1,2}[\-. ]\d{1,2}$/.test(c) || /^\d{1,2}[\-. ]\d{1,2}[\-. ]\d{2,4}$/.test(c)) return false;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(c) || /^\d+\.\d+$/.test(c)) return false;
    if (/^[1-9]\d{0,2}(?:[ ,]\d{3}){2,}$/.test(c)) return false; // amounts like 10 000 000
    if (c.charAt(0) === "+") return n >= 8;
    if (c.indexOf("(") >= 0) return true;
    if (!/[ .\-]/.test(c)) return n === 10 || (n === 11 && /^[01]/.test(digits)) || (n === 12 && /^91/.test(digits));
    var groups = c.split(/[ .\-]+/);
    return groups[groups.length - 1].length >= 3 || /^0\d(?:[ .\-]\d\d){4}$/.test(c);
  }

  function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

  // Replace personal data with tokens. Options (all default true except names/numbered):
  // email, ip, card, phone, names, numbered (same value -> same [EMAIL_1] token), terms (extra words).
  function anonymize(text, options) {
    var o = options || {};
    var on = function (k, def) { return o[k] === undefined ? def : !!o[k]; };
    var counts = {}, seen = {};
    function token(kind, value) {
      counts[kind] = (counts[kind] || 0) + 1;
      if (!on("numbered", false)) return "[" + kind + "]";
      var map = seen[kind] || (seen[kind] = {});
      var key = String(value).toLowerCase().replace(/[\s().\-]/g, "");
      if (!map[key]) map[key] = Object.keys(map).length + 1;
      return "[" + kind + "_" + map[key] + "]";
    }
    var s = String(text == null ? "" : text);
    if (on("email", true)) s = s.replace(EMAIL_RE, function (m) { return token("EMAIL", m); });
    if (on("ip", true)) {
      s = s.replace(IPV4_RE, function (m, pre, ip) { return pre + token("IP_ADDR", ip); });
      s = s.replace(IPV6_RE, function (m, pre, ip) { return isIPv6(ip) ? pre + token("IP_ADDR", ip) : m; });
    }
    if (on("card", true)) s = s.replace(CARD_RE, function (m, pre, num) {
      var d = num.replace(/\D/g, "");
      return d.length >= 13 && d.length <= 19 && luhn(d) ? pre + token("CARD", num) : m;
    });
    if (on("phone", true)) s = s.replace(PHONE_RE, function (m, pre, num) { return isLikelyPhone(num) ? pre + token("PHONE", num) : m; });
    if (on("names", false)) s = s.replace(TITLE_RE, function (m, title, dot, space, name) { return title + dot + space + token("NAME", name); });
    var terms = (o.terms || []).map(function (t) { return String(t).trim(); }).filter(Boolean)
      .sort(function (a, b) { return b.length - a.length; });
    if (terms.length) {
      var re = new RegExp("(^|[^\\p{L}\\p{N}_])(" + terms.map(escapeRegExp).join("|") + ")(?=$|[^\\p{L}\\p{N}_])", "giu");
      s = s.replace(re, function (m, pre, word) { return pre + token("REDACTED", word); });
    }
    return { text: s, counts: counts };
  }

  return {
    createHexDump: createHexDump, parseHex: parseHex, looksLikeHex: looksLikeHex, detectFileType: detectFileType,
    detectDelimiter: detectDelimiter, parseCSV: parseCSV, parseCSVDetailed: parseCSVDetailed,
    inferValue: inferValue, headerNames: headerNames, csvToJSON: csvToJSON,
    quoteIdent: quoteIdent, quoteTable: quoteTable, sqlValue: sqlValue, csvToSqlInsert: csvToSqlInsert,
    yamlNeedsQuotes: yamlNeedsQuotes, toYAML: toYAML,
    isLikelyPhone: isLikelyPhone, isIPv6: isIPv6, luhn: luhn, anonymize: anonymize
  };
})();
