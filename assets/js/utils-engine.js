/*
 * UtilsEngine: shared logic for the utility pages (pages/tools/utilities/*).
 * Source file only; `node scripts/build.js --only=<pages>` inlines it into each page.
 * Pure functions are unit-tested in tests/utils-engine.test.js.
 */
(function (window) {
  "use strict";

  function isNum(n) { return typeof n === "number" && isFinite(n); }
  function digitsOnly(val) { return String(val == null ? "" : val).replace(/\D/g, ""); }

  /* -------------------------------------------------------------- luhn check */

  // Luhn total: from the right, every second digit is doubled (minus 9 when over 9), then all are added.
  function luhnSum(val) {
    var s = digitsOnly(val), sum = 0, dbl = false;
    for (var i = s.length - 1; i >= 0; i--) {
      var d = s.charCodeAt(i) - 48;
      if (dbl) { d *= 2; if (d > 9) d -= 9; }
      sum += d;
      dbl = !dbl;
    }
    return sum;
  }

  // True when the digits pass the Luhn (mod 10) checksum. Spaces, dashes and letters are ignored.
  function luhnCheck(val) {
    var s = digitsOnly(val);
    return s.length >= 2 && luhnSum(s) % 10 === 0;
  }

  // The digit to append to `partial` so the whole number passes; -1 when there are no digits.
  function luhnCheckDigit(partial) {
    var s = digitsOnly(partial);
    if (!s) return -1;
    var sum = 0, dbl = true;
    for (var i = s.length - 1; i >= 0; i--) {
      var d = s.charCodeAt(i) - 48;
      if (dbl) { d *= 2; if (d > 9) d -= 9; }
      sum += d;
      dbl = !dbl;
    }
    return (10 - (sum % 10)) % 10;
  }

  function between(s, len, lo, hi) { var p = Number(s.slice(0, len)); return s.length >= len && p >= lo && p <= hi; }

  // Card network guessed from the first digits (issuer identification number). First match wins.
  var NETWORKS = [
    { name: "American Express", lengths: [15], test: function (s) { return /^3[47]/.test(s); } },
    { name: "RuPay", lengths: [16], test: function (s) {
      return between(s, 6, 508500, 508999) || between(s, 6, 606985, 607984) || between(s, 6, 608001, 608500) ||
        between(s, 6, 652150, 653149) || between(s, 6, 817200, 820199);
    } },
    { name: "Visa", lengths: [13, 16, 19], test: function (s) { return /^4/.test(s); } },
    { name: "Mastercard", lengths: [16], test: function (s) { return between(s, 2, 51, 55) || between(s, 4, 2221, 2720); } },
    { name: "Mir", lengths: [16, 17, 18, 19], test: function (s) { return between(s, 4, 2200, 2204); } },
    { name: "Discover", lengths: [16, 17, 18, 19], test: function (s) { return /^(6011|64[4-9]|65)/.test(s); } },
    { name: "JCB", lengths: [16, 17, 18, 19], test: function (s) { return between(s, 4, 3528, 3589); } },
    { name: "Diners Club", lengths: [14, 15, 16, 17, 18, 19], test: function (s) { return /^(30[0-5]|309|36|3[89])/.test(s); } },
    { name: "UnionPay", lengths: [16, 17, 18, 19], test: function (s) { return /^62/.test(s); } },
    { name: "Maestro", lengths: [12, 13, 14, 15, 16, 17, 18, 19], test: function (s) { return /^(5018|5020|5038|5893|6304|6759|676[1-3])/.test(s); } }
  ];
  function cardNetwork(val) {
    var s = digitsOnly(val);
    for (var i = 0; i < NETWORKS.length; i++) if (s && NETWORKS[i].test(s)) return NETWORKS[i];
    return null;
  }
  function listLengths(a) { return a.length > 2 ? a.slice(0, -1).join(", ") + " or " + a[a.length - 1] : a.join(" or "); }

  // Plain-English result for the Luhn checker page.
  function describeNumber(input) {
    var digits = digitsOnly(input);
    var out = { digits: digits, length: digits.length, valid: false, network: "", kind: "", checkDigit: -1, summary: "", details: [] };
    if (!digits) { out.summary = "Type or paste a number to check it."; return out; }
    if (digits.length < 2) { out.summary = "Too short: enter at least 2 digits."; return out; }
    out.valid = luhnCheck(digits);
    out.sum = luhnSum(digits);
    out.checkDigit = luhnCheckDigit(digits.slice(0, -1));
    var last = Number(digits.charAt(digits.length - 1));
    if (/[^\d\s\-]/.test(String(input))) out.details.push("Letters and symbols were ignored; only the digits were checked.");
    out.summary = out.valid
      ? "Valid: the number passes the Luhn check."
      : "Not valid: the number fails the Luhn check.";
    out.details.push(out.valid
      ? "The last digit (" + last + ") is the correct check digit for the digits before it."
      : "If the other digits are right, the last digit should be " + out.checkDigit + ", not " + last + ".");
    var net = cardNetwork(digits);
    var lengthNote = net ? net.name + " numbers have " + listLengths(net.lengths) + " digits, and this one has " + digits.length + "." : "";
    if (net && net.lengths.indexOf(digits.length) !== -1) {
      out.network = net.name;
      out.kind = "card";
      out.details.push("Looks like " + (/^[AEIOU]/.test(net.name) ? "an " : "a ") + net.name + " card number (guessed from the first digits).");
    } else if (digits.length === 15) {
      out.kind = "imei";
      out.details.push("15 digits: this could be an IMEI, the serial number of a mobile phone (dial *#06# to see yours)." +
        (net ? " It also starts like a " + net.name + " card, but " + lengthNote : ""));
    } else if (net) {
      out.network = net.name;
      out.kind = "card";
      out.details.push("Starts like " + (/^[AEIOU]/.test(net.name) ? "an " : "a ") + net.name + " card number, but " + lengthNote);
    } else if (digits.length >= 12 && digits.length <= 19) {
      out.kind = "card";
      out.details.push("The length fits a payment card (12 to 19 digits), but the first digits do not match a well-known card network.");
    }
    if (out.valid && out.kind === "card") out.details.push("A pass only means the digits have no typing mistake. It does not show that the card exists or can be charged.");
    return out;
  }

  /* --------------------------------------------------------- palette extraction */

  function srgbToLinear(c) { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
  function labF(t) { return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116; }
  // sRGB (0-255) to CIE L*a*b* (D65), where distances match how different colours look.
  function rgbToLab(r, g, b) {
    var R = srgbToLinear(r), G = srgbToLinear(g), B = srgbToLinear(b);
    var x = labF((R * 0.4124564 + G * 0.3575761 + B * 0.1804375) / 0.95047);
    var y = labF(R * 0.2126729 + G * 0.7151522 + B * 0.0721750);
    var z = labF((R * 0.0193339 + G * 0.1191920 + B * 0.9503041) / 1.08883);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  }
  function rgbToHex(r, g, b) {
    return "#" + [r, g, b].map(function (v) { var h = Math.max(0, Math.min(255, Math.round(v))).toString(16); return h.length < 2 ? "0" + h : h; }).join("");
  }
  // Black or white text, whichever reads better on the colour.
  function textColorFor(r, g, b) {
    var L = 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
    return L > 0.179 ? "#000000" : "#ffffff";
  }
  function seededRandom(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function dist2(a, b) { var d0 = a[0] - b[0], d1 = a[1] - b[1], d2 = a[2] - b[2]; return d0 * d0 + d1 * d1 + d2 * d2; }

  // Dominant colours of RGBA pixel data (every pixel of a 2D grid, e.g. a scaled-down canvas).
  // Pixels are binned (5 bits per channel, keeping each bin's true average), then grouped with
  // weighted k-means++ in Lab space. Returns up to k colours sorted by how much of the image they cover.
  function extractPalette(data, k, opts) {
    opts = opts || {};
    k = Math.max(1, Math.min(32, Math.floor(k) || 6));
    var minAlpha = isNum(opts.minAlpha) ? opts.minAlpha : 125;
    var count = new Uint32Array(32768), sr = new Float64Array(32768), sg = new Float64Array(32768), sb = new Float64Array(32768);
    var total = 0, i, j;
    for (i = 0; i + 3 < data.length; i += 4) {
      if (data[i + 3] < minAlpha) continue;
      var r = data[i], g = data[i + 1], b = data[i + 2], key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      count[key]++; sr[key] += r; sg[key] += g; sb[key] += b; total++;
    }
    if (!total) return [];
    var pts = [];
    for (i = 0; i < 32768; i++) {
      if (!count[i]) continue;
      var c = count[i], pr = sr[i] / c, pg = sg[i] / c, pb = sb[i] / c;
      pts.push({ w: c, rgb: [pr, pg, pb], lab: rgbToLab(pr, pg, pb), d: Infinity, cl: -1 });
    }
    // k-means++ seeding (deterministic): heaviest bin first, then far-away bins weighted by pixel count.
    var rnd = seededRandom(opts.seed == null ? 12345 : opts.seed);
    var centers = [], heaviest = pts[0];
    for (i = 1; i < pts.length; i++) if (pts[i].w > heaviest.w) heaviest = pts[i];
    centers.push(heaviest.lab.slice());
    while (centers.length < Math.min(k, pts.length)) {
      var sum = 0, newest = centers[centers.length - 1];
      for (i = 0; i < pts.length; i++) {
        var dd = dist2(pts[i].lab, newest);
        if (dd < pts[i].d) pts[i].d = dd;
        sum += pts[i].w * pts[i].d;
      }
      if (sum <= 1e-9) break; // fewer distinct colours than requested
      var target = rnd() * sum, acc = 0, pick = pts[pts.length - 1];
      for (i = 0; i < pts.length; i++) { acc += pts[i].w * pts[i].d; if (acc >= target && pts[i].d > 0) { pick = pts[i]; break; } }
      centers.push(pick.lab.slice());
    }
    // Lloyd iterations
    var K = centers.length, maxIter = opts.maxIterations || 30;
    for (var iter = 0; iter < maxIter; iter++) {
      var changed = false, acc3 = [];
      for (j = 0; j < K; j++) acc3.push([0, 0, 0, 0]);
      for (i = 0; i < pts.length; i++) {
        var best = 0, bestD = Infinity;
        for (j = 0; j < K; j++) { var dj = dist2(pts[i].lab, centers[j]); if (dj < bestD) { bestD = dj; best = j; } }
        if (pts[i].cl !== best) { pts[i].cl = best; changed = true; }
        pts[i].d = bestD;
        var a3 = acc3[best], w = pts[i].w;
        a3[0] += pts[i].lab[0] * w; a3[1] += pts[i].lab[1] * w; a3[2] += pts[i].lab[2] * w; a3[3] += w;
      }
      for (j = 0; j < K; j++) {
        if (acc3[j][3] > 0) { centers[j] = [acc3[j][0] / acc3[j][3], acc3[j][1] / acc3[j][3], acc3[j][2] / acc3[j][3]]; continue; }
        // empty cluster: restart it on the point that is worst served
        var worst = null;
        for (i = 0; i < pts.length; i++) if (!worst || pts[i].w * pts[i].d > worst.w * worst.d) worst = pts[i];
        if (worst && worst.d > 0) { centers[j] = worst.lab.slice(); worst.d = 0; changed = true; }
      }
      if (!changed) break;
    }
    // Final colours: the pixel-weighted average RGB of each cluster.
    var groups = [];
    for (j = 0; j < K; j++) groups.push({ w: 0, r: 0, g: 0, b: 0 });
    for (i = 0; i < pts.length; i++) {
      var gr = groups[pts[i].cl < 0 ? 0 : pts[i].cl];
      gr.w += pts[i].w; gr.r += pts[i].rgb[0] * pts[i].w; gr.g += pts[i].rgb[1] * pts[i].w; gr.b += pts[i].rgb[2] * pts[i].w;
    }
    var out = [];
    groups.forEach(function (gp) {
      if (!gp.w) return;
      var R = Math.round(gp.r / gp.w), G = Math.round(gp.g / gp.w), B = Math.round(gp.b / gp.w);
      out.push({ r: R, g: G, b: B, hex: rgbToHex(R, G, B), count: gp.w, share: gp.w / total });
    });
    out.sort(function (a, b) { return b.count - a.count; });
    return out;
  }

  /* ---------------------------------------------------------------- bubble level */

  // Device orientation (beta, gamma in degrees) to a spirit-level reading on screen.
  // The bubble floats to the HIGHER side, like a real level. screenAngle is screen.orientation.angle
  // (0, 90, 180, 270): the page rotates with the phone, so the tilt is turned into screen directions.
  // Returns lr (> 0: right side lower), fb (> 0: top edge higher), and dx, dy: the bubble offset as a
  // fraction of the vial radius in CSS directions (x right, y down), clamped to the vial.
  function levelReading(beta, gamma, screenAngle, opts) {
    if (!isNum(beta) || !isNum(gamma)) return null;
    opts = opts || {};
    var range = opts.range > 0 ? opts.range : 10;
    var tol = isNum(opts.tolerance) ? opts.tolerance : 0.5;
    var th = (isNum(screenAngle) ? screenAngle : 0) * Math.PI / 180;
    var ux = -gamma, uy = beta; // uphill direction in device axes (x to the right edge, y to the top edge)
    var sx = ux * Math.cos(th) - uy * Math.sin(th);
    var sy = ux * Math.sin(th) + uy * Math.cos(th);
    var dx = sx / range, dy = -sy / range, len = Math.sqrt(dx * dx + dy * dy);
    if (len > 1) { dx /= len; dy /= len; }
    var lr = -sx, fb = sy;
    return {
      lr: lr === 0 ? 0 : lr, fb: fb === 0 ? 0 : fb, dx: dx === 0 ? 0 : dx, dy: dy === 0 ? 0 : dy,
      level: Math.abs(lr) <= tol && Math.abs(fb) <= tol,
      flat: Math.abs(beta) <= 45 && Math.abs(gamma) <= 45
    };
  }

  window.UtilsEngine = {
    luhnCheck: luhnCheck,
    luhnSum: luhnSum,
    luhnCheckDigit: luhnCheckDigit,
    cardNetwork: cardNetwork,
    describeNumber: describeNumber,
    rgbToLab: rgbToLab,
    rgbToHex: rgbToHex,
    textColorFor: textColorFor,
    extractPalette: extractPalette,
    levelReading: levelReading
  };
})(window);
