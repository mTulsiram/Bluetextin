/*
 * ConverterEngine: shared maths for the converter pages (pages/tools/converters/*).
 * Source file only; `node scripts/build.js --only=<pages>` inlines it into each page.
 * Pure functions are unit-tested in tests/converter-engine.test.js.
 */
(function (window) {
  "use strict";

  /* ------------------------------------------------------------------ numbers */

  function isNum(n) { return typeof n === "number" && isFinite(n); }

  // Round half away from zero to `decimals` places, using the decimal string so 1.005 -> 1.01.
  function roundTo(n, decimals) {
    if (!isNum(n)) return NaN;
    var d = Math.max(0, Math.min(20, Math.floor(decimals) || 0));
    var parts = String(Math.abs(n)).split("e");
    var r = Math.round(Number(parts[0] + "e" + (Number(parts[1] || 0) + d)));
    var rs = String(r);
    var out = rs.indexOf("e") === -1 ? Number(rs + "e-" + d) : r / Math.pow(10, d);
    if (n < 0) out = -out;
    return out === 0 ? 0 : out;
  }

  // Keep `sig` significant digits (drops float noise such as 0.30000000000000004).
  function toSig(n, sig) {
    if (!isNum(n)) return NaN;
    var out = Number(n.toPrecision(Math.max(1, Math.min(17, sig || 10))));
    return out === 0 ? 0 : out;
  }

  // Plain string for an input box: `sig` significant digits, or at most `decimals` places.
  function fmt(n, opts) {
    if (!isNum(n)) return "";
    opts = opts || {};
    var v = opts.decimals != null ? roundTo(n, opts.decimals) : toSig(n, opts.sig || 10);
    return String(v);
  }

  // Readable string for tables: grouped digits, exponent form for very large or tiny values.
  function pretty(n, sig) {
    if (!isNum(n)) return "";
    sig = sig || 10;
    var v = toSig(n, sig), a = Math.abs(v);
    if (a !== 0 && (a >= 1e15 || a < 1e-6)) return v.toExponential(sig - 1).replace(/\.?0+e/, "e");
    return v.toLocaleString("en-US", { maximumSignificantDigits: sig });
  }

  // Parse what people type: "1,234.5", "12,34,567", "-3", "1.5e3", " 42 ". Returns NaN when unsure.
  function parseNumber(input) {
    if (typeof input === "number") return isNum(input) ? input : NaN;
    var s = String(input == null ? "" : input).trim().replace(/[\s_]/g, "").replace(/^[\u2212\u2013]/, "-");
    if (s.indexOf(",") !== -1) {
      if (!/^[+-]?\d{1,3}(,\d{2,3})+(\.\d*)?$/.test(s)) return NaN;
      s = s.replace(/,/g, "");
    }
    if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return NaN;
    var v = Number(s);
    return isNum(v) ? v : NaN;
  }

  /* -------------------------------------------------------------- temperature */

  var TEMPERATURE = {
    C: { name: "Celsius", symbol: "\u00b0C", toC: function (v) { return v; }, fromC: function (c) { return c; } },
    F: { name: "Fahrenheit", symbol: "\u00b0F", toC: function (v) { return (v - 32) * 5 / 9; }, fromC: function (c) { return c * 9 / 5 + 32; } },
    K: { name: "Kelvin", symbol: "K", toC: function (v) { return v - 273.15; }, fromC: function (c) { return c + 273.15; } },
    R: { name: "Rankine", symbol: "\u00b0Ra", toC: function (v) { return (v - 491.67) * 5 / 9; }, fromC: function (c) { return (c + 273.15) * 9 / 5; } },
    Re: { name: "R\u00e9aumur", symbol: "\u00b0R\u00e9", toC: function (v) { return v * 5 / 4; }, fromC: function (c) { return c * 4 / 5; } }
  };
  var ABSOLUTE_ZERO_C = -273.15;

  function convertTemperature(value, from, to) {
    var a = TEMPERATURE[from], b = TEMPERATURE[to];
    if (!a || !b || !isNum(value)) return NaN;
    return b.fromC(a.toC(value));
  }
  function belowAbsoluteZero(value, scale) {
    var c = convertTemperature(value, scale, "C");
    return isNum(c) && c < ABSOLUTE_ZERO_C - 1e-9;
  }

  /* ------------------------------------------------------------ radiation dose */

  // Sievert equivalents. Gray and rad assume a radiation weighting factor of 1 (X-rays, gamma, beta).
  var DOSE_TO_SV = { sv: 1, msv: 1e-3, usv: 1e-6, rem: 1e-2, mrem: 1e-5, gy: 1, mgy: 1e-3, rad: 1e-2 };
  function convertDose(value, from, to) {
    if (!isNum(value) || !DOSE_TO_SV[from] || !DOSE_TO_SV[to]) return NaN;
    return value * DOSE_TO_SV[from] / DOSE_TO_SV[to];
  }

  /* ------------------------------------------------------------- unit catalogue */

  var SQFT = 0.09290304; // 1 international square foot in m^2 (exact)

  // Bigha differs between states (and districts). Values in square feet, from state usage tables.
  var BIGHA_PRESETS = [
    { id: "pucca", label: "Bihar, Rajasthan (pucca bigha), east Uttar Pradesh", sqft: 27225 },
    { id: "bengal", label: "Assam, West Bengal, Bangladesh", sqft: 14400 },
    { id: "kachha", label: "Gujarat, Rajasthan (kachha bigha), Uttarakhand plains", sqft: 17424 },
    { id: "mp", label: "Madhya Pradesh", sqft: 12000 },
    { id: "hp", label: "Himachal Pradesh", sqft: 8712 },
    { id: "hills", label: "Uttarakhand hills, west Uttar Pradesh", sqft: 6806.25 },
    { id: "nepal", label: "Nepal (Terai)", sqft: 72900 }
  ];
  function bighaSqft(opts) {
    var v = opts && Number(opts.bighaSqft);
    return isNum(v) && v > 0 ? v : BIGHA_PRESETS[0].sqft;
  }

  function cToBase(v) { return v; }
  var UNIT_CATEGORIES = {
    length: { name: "Length", base: "m", units: [
      { id: "mm", name: "Millimetre", symbol: "mm", f: 0.001 },
      { id: "cm", name: "Centimetre", symbol: "cm", f: 0.01 },
      { id: "m", name: "Metre", symbol: "m", f: 1 },
      { id: "km", name: "Kilometre", symbol: "km", f: 1000 },
      { id: "in", name: "Inch", symbol: "in", f: 0.0254 },
      { id: "ft", name: "Foot", symbol: "ft", f: 0.3048 },
      { id: "yd", name: "Yard", symbol: "yd", f: 0.9144 },
      { id: "mi", name: "Mile", symbol: "mi", f: 1609.344 },
      { id: "nmi", name: "Nautical mile", symbol: "NM", f: 1852 },
      { id: "um", name: "Micrometre / micron", symbol: "\u00b5m", f: 1e-6 },
      { id: "nm", name: "Nanometre", symbol: "nm", f: 1e-9 }
    ] },
    mass: { name: "Weight / mass", base: "kg", units: [
      { id: "mg", name: "Milligram", symbol: "mg", f: 1e-6 },
      { id: "g", name: "Gram", symbol: "g", f: 0.001 },
      { id: "kg", name: "Kilogram", symbol: "kg", f: 1 },
      { id: "t", name: "Tonne / metric ton", symbol: "t", f: 1000 },
      { id: "quintal", name: "Quintal", symbol: "q", f: 100 },
      { id: "oz", name: "Ounce", symbol: "oz", f: 0.028349523125 },
      { id: "lb", name: "Pound", symbol: "lb", f: 0.45359237 },
      { id: "st", name: "Stone", symbol: "st", f: 6.35029318 },
      { id: "uston", name: "US short ton", symbol: "US ton", f: 907.18474 },
      { id: "ukton", name: "UK long ton", symbol: "UK ton", f: 1016.0469088 },
      { id: "ozt", name: "Troy ounce, for gold and silver", symbol: "oz t", f: 0.0311034768 },
      { id: "tola", name: "Tola, 11.66 g", symbol: "tola", f: 0.0116638038 },
      { id: "ct", name: "Carat, for gemstones", symbol: "ct", f: 0.0002 },
      { id: "gr", name: "Grain", symbol: "gr", f: 0.00006479891 }
    ] },
    volume: { name: "Volume", base: "L", units: [
      { id: "ml", name: "Millilitre", symbol: "mL", f: 0.001 },
      { id: "l", name: "Litre", symbol: "L", f: 1 },
      { id: "m3", name: "Cubic metre", symbol: "m\u00b3", f: 1000 },
      { id: "cm3", name: "Cubic centimetre / cc", symbol: "cm\u00b3", f: 0.001 },
      { id: "tsp", name: "US teaspoon", symbol: "tsp", f: 0.00492892159375 },
      { id: "tbsp", name: "US tablespoon", symbol: "tbsp", f: 0.01478676478125 },
      { id: "floz", name: "US fluid ounce", symbol: "fl oz", f: 0.0295735295625 },
      { id: "cup", name: "US cup", symbol: "cup", f: 0.2365882365 },
      { id: "pt", name: "US pint", symbol: "pt", f: 0.473176473 },
      { id: "qt", name: "US quart", symbol: "qt", f: 0.946352946 },
      { id: "gal", name: "US gallon", symbol: "gal", f: 3.785411784 },
      { id: "flozuk", name: "UK fluid ounce", symbol: "fl oz UK", f: 0.0284130625 },
      { id: "ptuk", name: "UK pint", symbol: "pt UK", f: 0.56826125 },
      { id: "galuk", name: "UK gallon", symbol: "gal UK", f: 4.54609 },
      { id: "cupm", name: "Metric cup, 250 mL", symbol: "cup", f: 0.25 },
      { id: "tbspm", name: "Metric tablespoon, 15 mL", symbol: "tbsp", f: 0.015 },
      { id: "tspm", name: "Metric teaspoon, 5 mL", symbol: "tsp", f: 0.005 },
      { id: "in3", name: "Cubic inch", symbol: "in\u00b3", f: 0.016387064 },
      { id: "ft3", name: "Cubic foot", symbol: "ft\u00b3", f: 28.316846592 }
    ] },
    area: { name: "Area and land", base: "m\u00b2", units: [
      { id: "ft2", name: "Square foot", symbol: "sq ft", f: SQFT },
      { id: "m2", name: "Square metre", symbol: "m\u00b2", f: 1 },
      { id: "yd2", name: "Square yard / gaj", symbol: "sq yd", f: 9 * SQFT },
      { id: "acre", name: "Acre", symbol: "ac", f: 43560 * SQFT },
      { id: "ha", name: "Hectare", symbol: "ha", f: 10000 },
      { id: "bigha", name: "Bigha", symbol: "bigha", f: function (o) { return bighaSqft(o) * SQFT; } },
      { id: "guntha", name: "Guntha", symbol: "guntha", f: 1089 * SQFT },
      { id: "cent", name: "Cent", symbol: "cent", f: 435.6 * SQFT },
      { id: "ground", name: "Ground", symbol: "ground", f: 2400 * SQFT },
      { id: "kanal", name: "Kanal", symbol: "kanal", f: 5445 * SQFT },
      { id: "marla", name: "Marla", symbol: "marla", f: 272.25 * SQFT },
      { id: "cm2", name: "Square centimetre", symbol: "cm\u00b2", f: 1e-4 },
      { id: "in2", name: "Square inch", symbol: "sq in", f: 0.00064516 },
      { id: "km2", name: "Square kilometre", symbol: "km\u00b2", f: 1e6 },
      { id: "mi2", name: "Square mile", symbol: "sq mi", f: 2589988.110336 }
    ] },
    speed: { name: "Speed", base: "m/s", units: [
      { id: "kmh", name: "Kilometre per hour", symbol: "km/h", f: 1 / 3.6 },
      { id: "mph", name: "Mile per hour", symbol: "mph", f: 0.44704 },
      { id: "ms", name: "Metre per second", symbol: "m/s", f: 1 },
      { id: "kn", name: "Knot", symbol: "kn", f: 1852 / 3600 },
      { id: "fts", name: "Foot per second", symbol: "ft/s", f: 0.3048 }
    ] },
    temperature: { name: "Temperature", base: "\u00b0C", units: [
      { id: "C", name: "Celsius", symbol: "\u00b0C", toBase: cToBase, fromBase: cToBase },
      { id: "F", name: "Fahrenheit", symbol: "\u00b0F", toBase: TEMPERATURE.F.toC, fromBase: TEMPERATURE.F.fromC },
      { id: "K", name: "Kelvin", symbol: "K", toBase: TEMPERATURE.K.toC, fromBase: TEMPERATURE.K.fromC },
      { id: "R", name: "Rankine", symbol: "\u00b0Ra", toBase: TEMPERATURE.R.toC, fromBase: TEMPERATURE.R.fromC }
    ] },
    pressure: { name: "Pressure", base: "Pa", units: [
      { id: "bar", name: "Bar", symbol: "bar", f: 1e5 },
      { id: "psi", name: "Pound per square inch", symbol: "psi", f: 6894.757293168361 },
      { id: "kpa", name: "Kilopascal", symbol: "kPa", f: 1000 },
      { id: "pa", name: "Pascal", symbol: "Pa", f: 1 },
      { id: "mpa", name: "Megapascal", symbol: "MPa", f: 1e6 },
      { id: "atm", name: "Standard atmosphere", symbol: "atm", f: 101325 },
      { id: "mbar", name: "Millibar / hectopascal", symbol: "mbar", f: 100 },
      { id: "mmhg", name: "Millimetre of mercury", symbol: "mmHg", f: 133.322387415 },
      { id: "torr", name: "Torr", symbol: "Torr", f: 101325 / 760 },
      { id: "inhg", name: "Inch of mercury", symbol: "inHg", f: 3386.389 },
      { id: "kgfcm2", name: "Kilogram-force per cm\u00b2", symbol: "kgf/cm\u00b2", f: 98066.5 }
    ] },
    energy: { name: "Energy", base: "J", units: [
      { id: "j", name: "Joule", symbol: "J", f: 1 },
      { id: "kj", name: "Kilojoule", symbol: "kJ", f: 1000 },
      { id: "mj", name: "Megajoule", symbol: "MJ", f: 1e6 },
      { id: "cal", name: "Calorie", symbol: "cal", f: 4.184 },
      { id: "kcal", name: "Kilocalorie / food Calorie", symbol: "kcal", f: 4184 },
      { id: "wh", name: "Watt-hour", symbol: "Wh", f: 3600 },
      { id: "kwh", name: "Kilowatt-hour / electricity unit", symbol: "kWh", f: 3.6e6 },
      { id: "btu", name: "British thermal unit", symbol: "BTU", f: 1055.05585262 },
      { id: "ftlbf", name: "Foot-pound", symbol: "ft\u00b7lbf", f: 1.3558179483314004 },
      { id: "ev", name: "Electronvolt", symbol: "eV", f: 1.602176634e-19 }
    ] },
    time: { name: "Time", base: "s", units: [
      { id: "ms", name: "Millisecond", symbol: "ms", f: 0.001 },
      { id: "s", name: "Second", symbol: "s", f: 1 },
      { id: "min", name: "Minute", symbol: "min", f: 60 },
      { id: "h", name: "Hour", symbol: "h", f: 3600 },
      { id: "d", name: "Day", symbol: "d", f: 86400 },
      { id: "wk", name: "Week", symbol: "wk", f: 604800 },
      { id: "mo", name: "Month, average 30.44 days", symbol: "mo", f: 2629746 },
      { id: "yr", name: "Year, average 365.2425 days", symbol: "yr", f: 31556952 }
    ] },
    data: { name: "Data", base: "B", units: [
      { id: "bit", name: "Bit", symbol: "bit", f: 0.125 },
      { id: "B", name: "Byte", symbol: "B", f: 1 },
      { id: "KB", name: "Kilobyte, 1,000 bytes", symbol: "KB", f: 1e3 },
      { id: "MB", name: "Megabyte", symbol: "MB", f: 1e6 },
      { id: "GB", name: "Gigabyte", symbol: "GB", f: 1e9 },
      { id: "TB", name: "Terabyte", symbol: "TB", f: 1e12 },
      { id: "PB", name: "Petabyte", symbol: "PB", f: 1e15 },
      { id: "KiB", name: "Kibibyte, 1,024 bytes", symbol: "KiB", f: 1024 },
      { id: "MiB", name: "Mebibyte", symbol: "MiB", f: 1048576 },
      { id: "GiB", name: "Gibibyte", symbol: "GiB", f: 1073741824 },
      { id: "TiB", name: "Tebibyte", symbol: "TiB", f: 1099511627776 },
      { id: "kbit", name: "Kilobit", symbol: "kbit", f: 125 },
      { id: "Mbit", name: "Megabit", symbol: "Mbit", f: 125000 },
      { id: "Gbit", name: "Gigabit", symbol: "Gbit", f: 125000000 }
    ] }
  };

  function findUnit(category, id) {
    var c = UNIT_CATEGORIES[category];
    if (!c) return null;
    for (var i = 0; i < c.units.length; i++) if (c.units[i].id === id) return c.units[i];
    return null;
  }
  function unitFactor(u, opts) { return typeof u.f === "function" ? u.f(opts || {}) : u.f; }
  function convertUnit(category, value, from, to, opts) {
    var a = findUnit(category, from), b = findUnit(category, to);
    if (!a || !b || !isNum(value)) return NaN;
    if (a === b) return value;
    var base = a.toBase ? a.toBase(value) : value * unitFactor(a, opts);
    return b.fromBase ? b.fromBase(base) : base / unitFactor(b, opts);
  }

  /* ----------------------------------------------------------- number to words */

  var ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
    "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
  var TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
  var SCALES = ["", "thousand", "million", "billion", "trillion", "quadrillion", "quintillion",
    "sextillion", "septillion", "octillion", "nonillion", "decillion"];

  function words99(n) {
    if (n < 20) return ONES[n];
    var o = n % 10;
    return TENS[Math.floor(n / 10)] + (o ? "-" + ONES[o] : "");
  }
  function words999(n, and) {
    var h = Math.floor(n / 100), r = n % 100, out = [];
    if (h) out.push(ONES[h] + " hundred");
    if (r) { if (h && and) out.push("and"); out.push(words99(r)); }
    return out.join(" ");
  }
  function internationalWords(digits, and) {
    digits = String(digits).replace(/^0+/, "");
    if (!digits) return "zero";
    var groups = [];
    for (var i = digits.length; i > 0; i -= 3) groups.unshift(Number(digits.slice(Math.max(0, i - 3), i)));
    if (groups.length > SCALES.length) return null;
    var parts = [];
    for (var g = 0; g < groups.length; g++) {
      var scale = SCALES[groups.length - 1 - g];
      if (groups[g]) parts.push(words999(groups[g], and) + (scale ? " " + scale : ""));
    }
    var last = groups[groups.length - 1];
    if (and && groups.length > 1 && last > 0 && last < 100) parts.splice(parts.length - 1, 0, "and");
    return parts.join(" ");
  }
  // Indian system: thousand, lakh (1,00,000), crore (1,00,00,000); bigger amounts repeat "crore" (1 lakh crore).
  function indianWords(digits, and) {
    digits = String(digits).replace(/^0+/, "");
    if (!digits) return "zero";
    if (digits.length > 36) return null;
    var below = Number(digits.slice(-7)), above = digits.length > 7 ? digits.slice(0, -7).replace(/^0+/, "") : "";
    var parts = [];
    if (above) parts.push(indianWords(above, and) + " crore");
    var lakh = Math.floor(below / 100000), thousand = Math.floor(below / 1000) % 100, rest = below % 1000;
    if (lakh) parts.push(words99(lakh) + " lakh");
    if (thousand) parts.push(words99(thousand) + " thousand");
    if (rest) {
      if (and && parts.length && rest < 100) parts.push("and");
      parts.push(words999(rest, and));
    }
    return parts.join(" ");
  }

  // "1,23,456.70" -> { negative, int: "123456", frac: "70" }; null when it is not a plain decimal number.
  function parseDecimal(input) {
    var s = String(input == null ? "" : input).trim().replace(/[\s_]/g, "").replace(/^[\u2212\u2013]/, "-");
    var m = /^([+-]?)(\d[\d,]*)?(?:\.(\d*))?$/.exec(s);
    if (!m || (!m[2] && !m[3])) return null;
    if (m[2] && m[2].indexOf(",") !== -1 && !/^\d{1,3}(,\d{2,3})+$/.test(m[2])) return null;
    var int = (m[2] || "0").replace(/,/g, "").replace(/^0+(?=\d)/, "");
    var frac = m[3] || "";
    return { negative: m[1] === "-" && /[1-9]/.test(int + frac), int: int, frac: frac };
  }

  function numberToWords(input, opts) {
    opts = opts || {};
    var p = parseDecimal(input);
    if (!p) return null;
    var w = opts.system === "indian" ? indianWords(p.int, !!opts.and) : internationalWords(p.int, !!opts.and);
    if (w == null) return null;
    if (p.frac) w += " point " + p.frac.split("").map(function (d) { return ONES[+d]; }).join(" ");
    return (p.negative ? "minus " : "") + w;
  }

  function groupDigits(digits, system) {
    digits = String(digits);
    if (system === "indian" && digits.length > 3) {
      return digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + digits.slice(-3);
    }
    return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  // "twenty-five and fifty paise" -> "Twenty-Five and Fifty Paise" (cheque style keeps "and" lower case).
  function titleCase(s) {
    return String(s).replace(/(^|[\s-])([a-z]+)/g, function (m, sep, word) {
      return sep + (word === "and" && sep ? word : word.charAt(0).toUpperCase() + word.slice(1));
    });
  }
  function incrementDigits(s) {
    var a = String(s).split(""), i = a.length - 1;
    for (; i >= 0; i--) {
      if (a[i] === "9") a[i] = "0";
      else { a[i] = String(+a[i] + 1); return a.join(""); }
    }
    return "1" + a.join("");
  }

  var CURRENCIES = {
    INR: { system: "indian", major: "Rupees", minor: "Paise", minorOne: "Paisa", style: "prefix" },
    USD: { system: "international", major: "Dollars", majorOne: "Dollar", minor: "Cents", minorOne: "Cent", style: "fraction" },
    GBP: { system: "international", major: "Pounds", majorOne: "Pound", minor: "Pence", minorOne: "Penny", style: "suffix" },
    EUR: { system: "international", major: "Euros", majorOne: "Euro", minor: "Cents", minorOne: "Cent", style: "suffix" }
  };

  // Cheque-style amount in words, rounded to the nearest paisa/cent (half up).
  function amountInWords(input, currency) {
    var c = CURRENCIES[currency] || CURRENCIES.INR;
    var p = parseDecimal(input);
    if (!p) return { error: "Enter an amount such as 1250.50" };
    if (p.negative) return { error: "An amount in words cannot be negative" };
    var f3 = (p.frac + "000").slice(0, 3), major = p.int, minor = Number(f3.slice(0, 2));
    if (Number(f3.charAt(2)) >= 5) minor += 1;
    if (minor === 100) { minor = 0; major = incrementDigits(major); }
    var words = function (d) { return c.system === "indian" ? indianWords(d) : internationalWords(d); };
    var majorWords = words(major);
    if (majorWords == null) return { error: "That amount is too large" };
    var hasMajor = /[1-9]/.test(major), minorWords = minor ? words(String(minor)) : "";
    var text;
    if (c.style === "prefix") {
      if (hasMajor && minor) text = c.major + " " + majorWords + " and " + minorWords + " " + (minor === 1 ? c.minorOne : c.minor) + " Only";
      else if (minor) text = minorWords + " " + (minor === 1 ? c.minorOne : c.minor) + " Only";
      else text = c.major + " " + majorWords + " Only";
    } else if (c.style === "fraction") {
      text = majorWords + " and " + (minor < 10 ? "0" : "") + minor + "/100 " + c.major;
    } else {
      var majorPart = majorWords + " " + (major === "1" ? c.majorOne : c.major);
      var minorPart = minorWords + " " + (minor === 1 ? c.minorOne : c.minor);
      text = (hasMajor && minor ? majorPart + " and " + minorPart : minor ? minorPart : majorPart) + " Only";
    }
    return { text: titleCase(text), major: major, minor: minor };
  }

  /* ----------------------------------------------------------- roman numerals */

  var ROMAN = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"],
    [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
  var ROMAN_RE = /^M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/;
  var ROMAN_VALUE = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };

  function toRoman(n) {
    if (typeof n !== "number" || n % 1 !== 0 || n < 1 || n > 3999) return "";
    var out = "";
    for (var i = 0; i < ROMAN.length; i++) while (n >= ROMAN[i][0]) { out += ROMAN[i][1]; n -= ROMAN[i][0]; }
    return out;
  }
  function isRoman(s) { s = String(s || "").trim().toUpperCase(); return !!s && ROMAN_RE.test(s); }
  function fromRoman(s) {
    s = String(s || "").trim().toUpperCase();
    if (!s || !ROMAN_RE.test(s)) return NaN;
    var total = 0;
    for (var i = 0; i < s.length; i++) {
      var v = ROMAN_VALUE[s[i]], next = ROMAN_VALUE[s[i + 1]] || 0;
      total += v < next ? -v : v;
    }
    return total;
  }

  /* -------------------------------------------------------------- morse code */

  var MORSE = {
    A: ".-", B: "-...", C: "-.-.", D: "-..", E: ".", F: "..-.", G: "--.", H: "....", I: "..", J: ".---",
    K: "-.-", L: ".-..", M: "--", N: "-.", O: "---", P: ".--.", Q: "--.-", R: ".-.", S: "...", T: "-",
    U: "..-", V: "...-", W: ".--", X: "-..-", Y: "-.--", Z: "--..",
    "0": "-----", "1": ".----", "2": "..---", "3": "...--", "4": "....-",
    "5": ".....", "6": "-....", "7": "--...", "8": "---..", "9": "----.",
    ".": ".-.-.-", ",": "--..--", "?": "..--..", "'": ".----.", "!": "-.-.--", "/": "-..-.", "(": "-.--.",
    ")": "-.--.-", "&": ".-...", ":": "---...", ";": "-.-.-.", "=": "-...-", "+": ".-.-.", "-": "-....-",
    "_": "..--.-", "\"": ".-..-.", "$": "...-..-", "@": ".--.-."
  };

  // Letters inside a word are separated by a space, words by " / ".
  function textToMorse(text) {
    var skipped = [];
    var words = String(text == null ? "" : text).toUpperCase().split(/\s+/).map(function (w) {
      return w.split("").map(function (ch) {
        if (MORSE[ch]) return MORSE[ch];
        if (skipped.indexOf(ch) === -1) skipped.push(ch);
        return "";
      }).filter(Boolean).join(" ");
    }).filter(Boolean);
    return { code: words.join(" / "), skipped: skipped };
  }

  // Standard timing: dot 1 unit, dash 3, gap inside a letter 1, between letters 3, between words 7.
  // One unit is 1.2 / wpm seconds (the PARIS standard). Returns tone [start, duration] pairs in seconds.
  function morseTimings(code, wpm) {
    var unit = 1.2 / (isNum(wpm) && wpm > 0 ? wpm : 15);
    var tones = [], t = 0, pending = 0, started = false;
    String(code || "").split("").forEach(function (ch) {
      if (ch === "." || ch === "-" || ch === "\u00b7" || ch === "\u2212" || ch === "\u2013") {
        if (started) t += (pending || 1) * unit;
        var d = (ch === "." || ch === "\u00b7" ? 1 : 3) * unit;
        tones.push([t, d]);
        t += d; started = true; pending = 0;
      } else if (ch === "/" || ch === "|") {
        pending = 7;
      } else if (/\s/.test(ch)) {
        if (pending < 3) pending = 3;
      }
    });
    return { unit: unit, tones: tones, total: t };
  }

  // Plays Morse code with the Web Audio clock (no timer drift). Call from a click handler.
  function playMorse(code, opts) {
    opts = opts || {};
    var AC = window.AudioContext || window.webkitAudioContext;
    var timing = morseTimings(code, opts.wpm);
    if (!AC || !timing.tones.length) return null;
    var ctx;
    try { ctx = new AC(); } catch (e) { return null; }
    var osc = ctx.createOscillator(), gain = ctx.createGain();
    var vol = isNum(opts.volume) ? opts.volume : 0.25, ramp = Math.min(0.005, timing.unit / 4);
    osc.type = "sine";
    osc.frequency.value = isNum(opts.freq) ? opts.freq : 650;
    gain.gain.value = 0;
    osc.connect(gain);
    gain.connect(ctx.destination);
    var t0 = ctx.currentTime + 0.06;
    timing.tones.forEach(function (tone) {
      var s = t0 + tone[0], e = s + tone[1];
      gain.gain.setValueAtTime(0, s);
      gain.gain.linearRampToValueAtTime(vol, s + ramp);
      gain.gain.setValueAtTime(vol, e - ramp);
      gain.gain.linearRampToValueAtTime(0, e);
    });
    var done = false;
    function stop() {
      if (done) return;
      done = true;
      try { osc.stop(); } catch (e) { /* already stopped */ }
      try { ctx.close(); } catch (e) { /* already closed */ }
      if (typeof opts.onend === "function") opts.onend();
    }
    osc.onended = stop;
    osc.start(t0);
    osc.stop(t0 + timing.total + 0.05);
    if (ctx.state === "suspended" && ctx.resume) ctx.resume();
    return { stop: stop, duration: timing.total };
  }

  /* ----------------------------------------------------- timestamps and dates */

  var TS_TO_MS = { s: 1000, ms: 1, us: 1e-3, ns: 1e-6 };
  var MAX_MS = 8.64e15; // JavaScript Date range: +/- 100,000,000 days from 1970

  // 10 digits = seconds, 13 = milliseconds, 16 = microseconds, 19 = nanoseconds.
  function detectTimestampUnit(n) {
    var a = Math.abs(n);
    if (a < 1e11) return "s";
    if (a < 1e14) return "ms";
    if (a < 1e17) return "us";
    return "ns";
  }
  function parseTimestamp(input, unit) {
    var n = parseNumber(input);
    if (!isNum(n)) return null;
    var u = TS_TO_MS[unit] ? unit : detectTimestampUnit(n);
    var ms = n * TS_TO_MS[u];
    if (!isNum(ms) || Math.abs(ms) > MAX_MS) return null;
    return { ms: ms, unit: u };
  }

  function pad(n, width) { n = String(Math.abs(Math.trunc(n))); while (n.length < (width || 2)) n = "0" + n; return n; }
  function offsetString(minutes) {
    var a = Math.abs(minutes);
    return (minutes < 0 ? "-" : "+") + pad(Math.floor(a / 60)) + ":" + pad(a % 60);
  }
  // ISO 8601 for the wall time at `offsetMinutes` east of UTC; "Z" when the offset is 0 and opts.z is set.
  function isoWithOffset(ms, offsetMinutes, opts) {
    if (!isNum(ms) || Math.abs(ms) > MAX_MS) return "";
    var off = isNum(offsetMinutes) ? Math.round(offsetMinutes) : 0;
    var d = new Date(Math.floor(ms) + off * 60000);
    if (isNaN(d.getTime())) return "";
    var y = d.getUTCFullYear();
    var ys = y >= 0 && y <= 9999 ? pad(y, 4) : (y < 0 ? "-" : "+") + pad(y, 6);
    var msec = d.getUTCMilliseconds();
    return ys + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()) + "T" + pad(d.getUTCHours()) + ":" +
      pad(d.getUTCMinutes()) + ":" + pad(d.getUTCSeconds()) + (msec ? "." + pad(msec, 3) : "") +
      (off === 0 && opts && opts.z ? "Z" : offsetString(off));
  }
  function isoUTC(ms) { return isoWithOffset(ms, 0, { z: true }); }
  function isoLocal(ms) {
    if (!isNum(ms)) return "";
    var d = new Date(Math.floor(ms));
    return isNaN(d.getTime()) ? "" : isoWithOffset(ms, -d.getTimezoneOffset());
  }

  function relativeTime(ms, now) {
    if (!isNum(ms) || !isNum(now)) return "";
    var diff = (ms - now) / 1000, a = Math.abs(diff);
    if (a < 1) return "now";
    var units = [["year", 31556952], ["month", 2629746], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60], ["second", 1]];
    for (var i = 0; i < units.length; i++) {
      if (a >= units[i][1] || i === units.length - 1) {
        var n = Math.floor(a / units[i][1]);
        var txt = n + " " + units[i][0] + (n === 1 ? "" : "s");
        return diff < 0 ? txt + " ago" : "in " + txt;
      }
    }
    return "";
  }

  function daysInMonth(y, m) { var d = new Date(0); d.setUTCFullYear(y, m, 0); return d.getUTCDate(); }
  // "YYYY-MM-DD" -> { y, m, d } (validated), or null.
  function parseYMD(s) {
    var m = /^(-?\d{1,6})-(\d{1,2})-(\d{1,2})$/.exec(String(s == null ? "" : s).trim());
    if (!m) return null;
    var y = +m[1], mo = +m[2], d = +m[3];
    if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
    return { y: y, m: mo, d: d };
  }
  function dayNumber(p) { var d = new Date(0); d.setUTCFullYear(p.y, p.m - 1, p.d); return Math.round(d.getTime() / 86400000); }
  function fromDayNumber(n) { var d = new Date(n * 86400000); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() }; }
  function addMonths(p, months) {
    var total = p.y * 12 + (p.m - 1) + months, y = Math.floor(total / 12), m = total - y * 12 + 1;
    return { y: y, m: m, d: Math.min(p.d, daysInMonth(y, m)) };
  }

  // Calendar maths on whole dates in UTC, so daylight-saving changes never shift the count.
  function daysBetween(a, b) {
    var pa = parseYMD(a), pb = parseYMD(b);
    return pa && pb ? dayNumber(pb) - dayNumber(pa) : NaN;
  }
  // Years, months and days from the earlier date to the later one (month ends clamp: 31 Jan + 1 month = 28/29 Feb).
  function ymdBetween(a, b) {
    var pa = parseYMD(a), pb = parseYMD(b);
    if (!pa || !pb) return null;
    var sign = 1;
    if (dayNumber(pb) < dayNumber(pa)) { var t = pa; pa = pb; pb = t; sign = -1; }
    var months = (pb.y - pa.y) * 12 + (pb.m - pa.m), anchor = addMonths(pa, months);
    if (dayNumber(anchor) > dayNumber(pb)) { months -= 1; anchor = addMonths(pa, months); }
    return { years: Math.floor(months / 12), months: months % 12, days: dayNumber(pb) - dayNumber(anchor), sign: sign };
  }
  // Monday-Friday days from the earlier date up to the later one; the later date counts only if includeEnd.
  function weekdaysBetween(a, b, includeEnd) {
    var pa = parseYMD(a), pb = parseYMD(b);
    if (!pa || !pb) return NaN;
    var s = dayNumber(pa), e = dayNumber(pb);
    if (e < s) { var t = s; s = e; e = t; }
    if (includeEnd) e += 1;
    var full = Math.floor((e - s) / 7), count = full * 5;
    for (var d = s + full * 7; d < e; d++) {
      var w = ((d + 4) % 7 + 7) % 7; // 1970-01-01 was a Thursday (4)
      if (w !== 0 && w !== 6) count++;
    }
    return count;
  }
  // A datetime-local value ("YYYY-MM-DDTHH:MM[:SS[.sss]]") to epoch ms, read as UTC or as the device's local time.
  function dateTimeToMs(str, utc) {
    var m = /^(-?\d{4,6})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/.exec(String(str == null ? "" : str).trim());
    if (!m) return NaN;
    var y = +m[1], mo = +m[2] - 1, d = +m[3], hh = +(m[4] || 0), mi = +(m[5] || 0), ss = +(m[6] || 0);
    var ms = m[7] ? +(m[7] + "00").slice(0, 3) : 0;
    if (mo < 0 || mo > 11 || d < 1 || d > daysInMonth(y, mo + 1) || hh > 23 || mi > 59 || ss > 59) return NaN;
    var dt = new Date(0);
    if (utc) { dt.setUTCFullYear(y, mo, d); dt.setUTCHours(hh, mi, ss, ms); }
    else { dt = new Date(2000, 0, 1, 12); dt.setFullYear(y, mo, d); dt.setHours(hh, mi, ss, ms); }
    return dt.getTime();
  }

  function addDays(a, n) {
    var p = parseYMD(a);
    if (!p || !isNum(n)) return "";
    var r = fromDayNumber(dayNumber(p) + Math.trunc(n));
    return pad(r.y, 4) + "-" + pad(r.m) + "-" + pad(r.d);
  }

  /* --------------------------------------------------------------- shoe sizes */

  // Sizes are defined on the shoe last (the mould): UK adult = 3 x last(in) - 25, UK child = 3 x last - 12,
  // US men = UK + 1, US women = US men + 1.5, EU (Paris point) = 1.5 x last(cm). Foot length is taken
  // as the last minus 1.5 cm. Brands differ by up to a size, so results are estimates.
  var SHOE_ALLOWANCE_CM = 1.5;
  var SHOE = {
    men: { uk: 25, us: 24, chart: [3, 15] },
    women: { uk: 25, us: 22.5, chart: [2, 10] },
    kids: { uk: 12, us: 11.5, chart: [0, 13.5] },   // toddler and little kids (UK child scale, US "C" sizes)
    youth: { uk: 25, us: 24.5, chart: [1, 6.5] }    // big kids (UK sizes 1+, US "Y" sizes)
  };
  function shoeLastCm(value, system, cat) {
    var c = SHOE[cat];
    if (!c || !isNum(value)) return NaN;
    switch (system) {
      case "uk": return (value + c.uk) / 3 * 2.54;
      case "us": return (value + c.us) / 3 * 2.54;
      case "eu": return value / 1.5;
      case "cm": return value + SHOE_ALLOWANCE_CM;
      case "in": return value * 2.54 + SHOE_ALLOWANCE_CM;
      default: return NaN;
    }
  }
  function shoeFromLastCm(lastCm, system, cat) {
    var c = SHOE[cat];
    if (!c || !isNum(lastCm)) return NaN;
    switch (system) {
      case "uk": return lastCm / 2.54 * 3 - c.uk;
      case "us": return lastCm / 2.54 * 3 - c.us;
      case "eu": return lastCm * 1.5;
      case "cm": return lastCm - SHOE_ALLOWANCE_CM;
      case "in": return (lastCm - SHOE_ALLOWANCE_CM) / 2.54;
      default: return NaN;
    }
  }
  function roundHalf(x) { return isNum(x) ? Math.round(x * 2 + 1e-9) / 2 : NaN; }
  // Converts one size to all systems: UK/US/EU to the nearest half size, foot length to 0.1.
  function convertShoe(value, from, cat) {
    var last = shoeLastCm(value, from, cat);
    if (!isNum(last) || last <= 0) return null;
    return {
      uk: roundHalf(shoeFromLastCm(last, "uk", cat)),
      us: roundHalf(shoeFromLastCm(last, "us", cat)),
      eu: roundHalf(shoeFromLastCm(last, "eu", cat)),
      cm: roundTo(shoeFromLastCm(last, "cm", cat), 1),
      in: roundTo(shoeFromLastCm(last, "in", cat), 1),
      lastCm: last
    };
  }
  function shoeChart(cat) {
    var c = SHOE[cat], rows = [];
    if (!c) return rows;
    for (var uk = c.chart[0]; uk <= c.chart[1] + 1e-9; uk += 0.5) rows.push(convertShoe(uk, "uk", cat));
    return rows;
  }

  /* -------------------------------------------------------------- ohm's law */

  // Give any two of volts (v), amps (i), ohms (r) and watts (p); returns all four.
  function ohmsLaw(known) {
    known = known || {};
    var v = known.v, i = known.i, r = known.r, p = known.p, note = "";
    var has = { v: isNum(v), i: isNum(i), r: isNum(r), p: isNum(p) };
    var count = (has.v ? 1 : 0) + (has.i ? 1 : 0) + (has.r ? 1 : 0) + (has.p ? 1 : 0);
    if (count < 2) return { error: "Enter any two of voltage, current, resistance and power." };
    if ((has.v && v < 0) || (has.i && i < 0) || (has.r && r < 0) || (has.p && p < 0)) {
      return { error: "Use values of zero or more." };
    }
    if (has.v && has.i) {
      p = v * i;
      if (i > 0) r = v / i; else { r = NaN; note = "With no current the resistance cannot be worked out."; }
    } else if (has.v && has.r) {
      if (r === 0) return { error: "Resistance cannot be 0 \u03a9: that is a short circuit." };
      i = v / r; p = v * v / r;
    } else if (has.v && has.p) {
      if (v === 0) return { error: "Power needs a voltage above 0 V." };
      i = p / v;
      if (p > 0) r = v * v / p; else { r = NaN; note = "With no power the resistance cannot be worked out."; }
    } else if (has.i && has.r) {
      v = i * r; p = i * i * r;
    } else if (has.i && has.p) {
      if (i === 0) return { error: "Power needs a current above 0 A." };
      v = p / i; r = p / (i * i);
    } else {
      if (r === 0) return { error: "Resistance cannot be 0 \u03a9: that is a short circuit." };
      v = Math.sqrt(p * r); i = Math.sqrt(p / r);
    }
    return { v: v, i: i, r: r, p: p, note: note };
  }

  /* --------------------------------------------------- linked input boxes (DOM) */

  // Every box updates every other box. fields: [{ el, toBase(v), fromBase(b), format(n) }].
  // The box being typed in is never rewritten, so partial input such as "0." or "-" is not lost.
  function linkInputs(fields, onUpdate) {
    var list = (fields || []).filter(function (f) { return f && f.el; });
    function report(state, base, src) { if (typeof onUpdate === "function") onUpdate(state, base, src); }
    function fromField(f) {
      var raw = String(f.el.value == null ? "" : f.el.value);
      if (raw.trim() === "") {
        if (f.el.validity && f.el.validity.badInput) { report("partial", NaN, f); return; }
        list.forEach(function (o) { if (o !== f) o.el.value = ""; });
        report("empty", NaN, f);
        return;
      }
      var v = parseNumber(raw);
      if (!isNum(v)) { report("invalid", NaN, f); return; }
      var base = f.toBase(v);
      list.forEach(function (o) {
        if (o === f) return;
        var out = o.fromBase(base);
        o.el.value = isNum(out) ? (o.format ? o.format(out) : fmt(out)) : "";
      });
      report("ok", base, f);
    }
    list.forEach(function (f) { f.el.addEventListener("input", function () { fromField(f); }); });
    return { update: fromField, fields: list };
  }

  window.ConverterEngine = {
    // Kept for older pages and tests: parse and round to 6 decimal places.
    sanitizeValue: function (value) {
      return Number(parseFloat(value).toFixed(6));
    },
    // Single square-wave beep (legacy helper).
    playTone: function (freq, duration) {
      try {
        var audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.type = "square";
        osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
        gain.gain.setValueAtTime(0.1, audioCtx.currentTime);
        osc.start();
        osc.stop(audioCtx.currentTime + duration / 1000);
        osc.onended = function () { audioCtx.close(); };
      } catch (e) {
        console.warn("AudioContext playback error:", e);
      }
    },
    isNum: isNum,
    roundTo: roundTo,
    toSig: toSig,
    fmt: fmt,
    pretty: pretty,
    parseNumber: parseNumber,
    TEMPERATURE: TEMPERATURE,
    ABSOLUTE_ZERO_C: ABSOLUTE_ZERO_C,
    convertTemperature: convertTemperature,
    belowAbsoluteZero: belowAbsoluteZero,
    DOSE_TO_SV: DOSE_TO_SV,
    convertDose: convertDose,
    UNIT_CATEGORIES: UNIT_CATEGORIES,
    BIGHA_PRESETS: BIGHA_PRESETS,
    findUnit: findUnit,
    convertUnit: convertUnit,
    parseDecimal: parseDecimal,
    numberToWords: numberToWords,
    amountInWords: amountInWords,
    CURRENCIES: CURRENCIES,
    groupDigits: groupDigits,
    titleCase: titleCase,
    toRoman: toRoman,
    fromRoman: fromRoman,
    isRoman: isRoman,
    MORSE: MORSE,
    textToMorse: textToMorse,
    morseTimings: morseTimings,
    playMorse: playMorse,
    detectTimestampUnit: detectTimestampUnit,
    parseTimestamp: parseTimestamp,
    isoUTC: isoUTC,
    isoLocal: isoLocal,
    isoWithOffset: isoWithOffset,
    offsetString: offsetString,
    relativeTime: relativeTime,
    parseYMD: parseYMD,
    daysBetween: daysBetween,
    ymdBetween: ymdBetween,
    weekdaysBetween: weekdaysBetween,
    addDays: addDays,
    dateTimeToMs: dateTimeToMs,
    SHOE: SHOE,
    shoeLastCm: shoeLastCm,
    shoeFromLastCm: shoeFromLastCm,
    convertShoe: convertShoe,
    shoeChart: shoeChart,
    roundHalf: roundHalf,
    ohmsLaw: ohmsLaw,
    linkInputs: linkInputs
  };
})(window);
