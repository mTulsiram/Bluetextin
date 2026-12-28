const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// Load the engine the same way the browser does: a classic script that sets window.ConverterEngine.
const window = {};
new Function('window', fs.readFileSync(path.join(__dirname, '../assets/js/converter-engine.js'), 'utf8'))(window);
const CE = window.ConverterEngine;

const near = (actual, expected, sig = 12, msg) =>
  assert.equal(Number(actual.toPrecision(sig)), Number(expected.toPrecision(sig)), msg || `${actual} != ${expected}`);
const r4 = (n) => CE.roundTo(n, 4);

test('legacy sanitizeValue keeps its 6-decimal behaviour (selenium contract)', () => {
  assert.equal(CE.sanitizeValue(12.3456789), 12.345679);
  assert.equal(CE.sanitizeValue('42.12345678'), 42.123457);
  assert.equal(CE.sanitizeValue('1.500000'), 1.5);
  assert.equal(CE.sanitizeValue(-12.3456789), -12.345679);
  assert.equal(CE.sanitizeValue('0.0000006'), 0.000001);
  assert.ok(Number.isNaN(CE.sanitizeValue('abc')));
});

test('roundTo, toSig, parseNumber and pretty', () => {
  assert.equal(CE.roundTo(1.005, 2), 1.01);
  assert.equal(CE.roundTo(-1.005, 2), -1.01);
  assert.equal(CE.roundTo(37.77777777777778, 4), 37.7778);
  assert.ok(Object.is(CE.roundTo(-0.00001, 2), 0), 'no negative zero');
  assert.equal(CE.roundTo(7e-7, 6), 0.000001);
  assert.equal(CE.roundTo(1.5e21, 2), 1.5e21);
  assert.equal(CE.toSig(0.1 + 0.2, 10), 0.3);
  assert.equal(CE.parseNumber('1,234.5'), 1234.5);
  assert.equal(CE.parseNumber('12,34,567'), 1234567);
  assert.equal(CE.parseNumber(' 42 '), 42);
  assert.equal(CE.parseNumber('1.5e3'), 1500);
  assert.equal(CE.parseNumber('\u22123'), -3);
  assert.equal(CE.parseNumber('.5'), 0.5);
  assert.ok(Number.isNaN(CE.parseNumber('1,2')), 'a decimal comma is ambiguous');
  assert.ok(Number.isNaN(CE.parseNumber('abc')));
  assert.ok(Number.isNaN(CE.parseNumber('')));
  assert.equal(CE.pretty(1609.344), '1,609.344');
  assert.equal(CE.pretty(6.2137119e-7, 5), '6.2137e-7');
  assert.equal(CE.fmt(0.1 + 0.2), '0.3');
  assert.equal(CE.fmt(NaN), '');
});

test('temperature: every direction, known reference points', () => {
  const T = (v, a, b) => r4(CE.convertTemperature(v, a, b));
  assert.equal(T(0, 'C', 'F'), 32);
  assert.equal(T(100, 'C', 'F'), 212);
  assert.equal(T(37, 'C', 'F'), 98.6);
  assert.equal(T(-40, 'C', 'F'), -40);
  assert.equal(T(98.6, 'F', 'C'), 37);          // body temperature, the most searched direction
  assert.equal(T(212, 'F', 'C'), 100);
  assert.equal(T(32, 'F', 'C'), 0);
  assert.equal(T(0, 'F', 'C'), -17.7778);
  assert.equal(T(100, 'F', 'C'), 37.7778);
  assert.equal(T(350, 'F', 'C'), 176.6667);     // oven temperature
  assert.equal(T(0, 'K', 'C'), -273.15);
  assert.equal(T(0, 'K', 'F'), -459.67);
  assert.equal(T(300, 'K', 'F'), 80.33);
  assert.equal(T(0, 'C', 'K'), 273.15);
  assert.equal(T(0, 'C', 'R'), 491.67);
  assert.equal(T(0, 'R', 'K'), 0);
  assert.equal(T(100, 'C', 'Re'), 80);
  assert.equal(T(80, 'Re', 'F'), 212);
  assert.equal(T(491.67, 'R', 'F'), 32);
  assert.ok(CE.belowAbsoluteZero(-300, 'C'));
  assert.ok(CE.belowAbsoluteZero(-460, 'F'));
  assert.ok(CE.belowAbsoluteZero(-1, 'K'));
  assert.ok(!CE.belowAbsoluteZero(-459.67, 'F'));
  assert.ok(Number.isNaN(CE.convertTemperature(1, 'C', 'X')));
});

test('radiation dose units', () => {
  const D = (v, a, b) => CE.toSig(CE.convertDose(v, a, b), 12);
  assert.equal(D(1, 'sv', 'rem'), 100);
  assert.equal(D(1, 'msv', 'mrem'), 100);
  assert.equal(D(1, 'rem', 'msv'), 10);
  assert.equal(D(1, 'usv', 'mrem'), 0.1);
  assert.equal(D(2.4, 'msv', 'sv'), 0.0024);     // typical yearly natural background
  assert.equal(D(500, 'mrem', 'sv'), 0.005);
  assert.equal(D(1, 'gy', 'sv'), 1);
  assert.equal(D(1, 'rad', 'gy'), 0.01);
  assert.equal(D(1, 'rad', 'rem'), 1);
});

test('unit converter factors: length, mass, volume', () => {
  const U = (c, v, a, b, o) => CE.convertUnit(c, v, a, b, o);
  near(U('length', 1, 'in', 'cm'), 2.54);
  near(U('length', 1, 'ft', 'cm'), 30.48);
  near(U('length', 1, 'mi', 'km'), 1.609344);
  near(U('length', 1, 'm', 'ft'), 3.280839895013);
  near(U('length', 1, 'yd', 'ft'), 3);
  near(U('length', 1, 'nmi', 'm'), 1852);
  near(U('mass', 1, 'kg', 'lb'), 2.20462262184878);
  near(U('mass', 1, 'lb', 'g'), 453.59237);
  near(U('mass', 1, 'st', 'lb'), 14);
  near(U('mass', 1, 'lb', 'oz'), 16);
  near(U('mass', 1, 'tola', 'g'), 11.6638038);
  near(U('mass', 1, 'ozt', 'g'), 31.1034768);
  near(U('mass', 1, 'quintal', 'kg'), 100);
  near(U('mass', 1, 'uston', 'lb'), 2000);
  near(U('mass', 1, 'ukton', 'lb'), 2240);
  near(U('volume', 1, 'gal', 'l'), 3.785411784);
  near(U('volume', 1, 'galuk', 'l'), 4.54609);
  near(U('volume', 1, 'cup', 'tbsp'), 16);
  near(U('volume', 1, 'tbsp', 'tsp'), 3);
  near(U('volume', 1, 'gal', 'floz'), 128);
  near(U('volume', 1, 'galuk', 'flozuk'), 160);
  near(U('volume', 1, 'ft3', 'in3'), 1728);
  near(U('volume', 1, 'm3', 'l'), 1000);
});

test('unit converter factors: area and Indian land units', () => {
  const A = (v, a, b, o) => CE.convertUnit('area', v, a, b, o);
  near(A(1, 'acre', 'ft2'), 43560);
  near(A(1, 'acre', 'm2'), 4046.8564224);
  near(A(1, 'ha', 'acre'), 2.47105381467165);
  near(A(1, 'acre', 'guntha'), 40);
  near(A(1, 'acre', 'cent'), 100);
  near(A(1, 'acre', 'kanal'), 8);
  near(A(1, 'kanal', 'marla'), 20);
  near(A(1, 'guntha', 'ft2'), 1089);
  near(A(1, 'guntha', 'yd2'), 121);
  near(A(1, 'yd2', 'ft2'), 9);                    // 1 gaj = 1 square yard = 9 sq ft
  near(A(1, 'ground', 'ft2'), 2400);
  near(A(1, 'mi2', 'acre'), 640);
  near(A(1, 'km2', 'ha'), 100);
  near(A(1, 'm2', 'ft2'), 10.7639104167097);
  // Bigha depends on the state: default is the 27,225 sq ft (3,025 sq yd) pucca bigha.
  near(A(1, 'bigha', 'ft2'), 27225);
  near(A(1, 'bigha', 'acre'), 0.625);
  near(A(1, 'bigha', 'yd2', { bighaSqft: 14400 }), 1600);   // Assam / West Bengal
  near(A(1, 'acre', 'bigha', { bighaSqft: 17424 }), 2.5);   // Gujarat
  near(A(1, 'bigha', 'ft2', { bighaSqft: 8712 }), 8712);    // Himachal Pradesh
  assert.deepEqual(CE.BIGHA_PRESETS.map((p) => p.sqft), [27225, 14400, 17424, 12000, 8712, 6806.25, 72900]);
});

test('unit converter factors: speed, temperature, pressure, energy, time, data', () => {
  const U = (c, v, a, b) => CE.convertUnit(c, v, a, b);
  near(U('speed', 100, 'kmh', 'mph'), 62.1371192237334);
  near(U('speed', 1, 'kn', 'kmh'), 1.852);
  near(U('speed', 1, 'ms', 'kmh'), 3.6);
  assert.equal(r4(U('temperature', 98.6, 'F', 'C')), 37);
  assert.equal(r4(U('temperature', 0, 'K', 'F')), -459.67);
  assert.equal(r4(U('temperature', 25, 'C', 'K')), 298.15);
  near(U('pressure', 1, 'atm', 'kpa'), 101.325);
  near(U('pressure', 1, 'atm', 'torr'), 760);
  near(U('pressure', 1, 'atm', 'psi'), 14.6959487755134);
  near(U('pressure', 1, 'bar', 'psi'), 14.5037737730209);
  near(U('pressure', 32, 'psi', 'bar'), 2.20632233381388);  // car tyre
  near(U('pressure', 1, 'kgfcm2', 'kpa'), 98.0665);
  near(U('pressure', 760, 'mmhg', 'kpa'), 101.3250144354);
  near(U('energy', 1, 'kwh', 'mj'), 3.6);
  near(U('energy', 1, 'kcal', 'kj'), 4.184);
  near(U('energy', 1, 'kwh', 'btu'), 3412.14163312794);
  near(U('energy', 1, 'ev', 'j'), 1.602176634e-19);
  near(U('time', 1, 'd', 's'), 86400);
  near(U('time', 1, 'wk', 'h'), 168);
  near(U('time', 1, 'yr', 'd'), 365.2425);
  near(U('data', 1, 'GiB', 'GB'), 1.073741824);
  near(U('data', 1, 'MB', 'Mbit'), 8);
  near(U('data', 1, 'GB', 'MB'), 1000);
  near(U('data', 1, 'KiB', 'bit'), 8192);
  assert.ok(Number.isNaN(U('length', 1, 'm', 'kg')));
  assert.ok(Number.isNaN(U('nope', 1, 'm', 'm')));
  // every unit converts to itself and round-trips through the base unit
  for (const [cat, def] of Object.entries(CE.UNIT_CATEGORIES)) {
    for (const u of def.units) near(U(cat, U(cat, 7.25, u.id, def.units[0].id), def.units[0].id, u.id), 7.25, 10, `${cat}/${u.id}`);
  }
});

test('number to words: international and Indian systems', () => {
  const W = (n, o) => CE.numberToWords(n, o);
  assert.equal(W('0'), 'zero');
  assert.equal(W('21'), 'twenty-one');
  assert.equal(W('101'), 'one hundred one');
  assert.equal(W('101', { and: true }), 'one hundred and one');
  assert.equal(W('1001', { and: true }), 'one thousand and one');
  assert.equal(W('1234567'), 'one million two hundred thirty-four thousand five hundred sixty-seven');
  assert.equal(W('1000000000'), 'one billion');
  assert.equal(W('100000', { system: 'indian' }), 'one lakh');
  assert.equal(W('1234567', { system: 'indian' }), 'twelve lakh thirty-four thousand five hundred sixty-seven');
  assert.equal(W('10000000', { system: 'indian' }), 'one crore');
  assert.equal(W('123456789', { system: 'indian' }), 'twelve crore thirty-four lakh fifty-six thousand seven hundred eighty-nine');
  assert.equal(W('1000000000000', { system: 'indian' }), 'one lakh crore');
  assert.equal(W('1,23,456', { system: 'indian' }), 'one lakh twenty-three thousand four hundred fifty-six');
  assert.equal(W('12.05'), 'twelve point zero five');
  assert.equal(W('-3.5'), 'minus three point five');
  assert.equal(W('-0'), 'zero');
  assert.equal(W('12345678901234567890'), 'twelve quintillion three hundred forty-five quadrillion six hundred seventy-eight trillion nine hundred one billion two hundred thirty-four million five hundred sixty-seven thousand eight hundred ninety');
  assert.equal(W('12a'), null);
  assert.equal(W(''), null);
  assert.equal(W('1,2'), null);
  assert.equal(CE.groupDigits('1234567', 'indian'), '12,34,567');
  assert.equal(CE.groupDigits('1234567'), '1,234,567');
  assert.equal(CE.groupDigits('1000', 'indian'), '1,000');
  assert.equal(CE.groupDigits('123', 'indian'), '123');
});

test('amount in words for cheques', () => {
  const A = (n, c) => CE.amountInWords(n, c).text;
  assert.equal(A('1234.56', 'INR'), 'Rupees One Thousand Two Hundred Thirty-Four and Fifty-Six Paise Only');
  assert.equal(A('100000', 'INR'), 'Rupees One Lakh Only');
  assert.equal(A('2500000', 'INR'), 'Rupees Twenty-Five Lakh Only');
  assert.equal(A('0.5', 'INR'), 'Fifty Paise Only');
  assert.equal(A('5.01', 'INR'), 'Rupees Five and One Paisa Only');
  assert.equal(A('0.999', 'INR'), 'Rupees One Only');        // rounds to the nearest paisa
  assert.equal(A('99.995', 'INR'), 'Rupees One Hundred Only');
  assert.equal(A('1234.56', 'USD'), 'One Thousand Two Hundred Thirty-Four and 56/100 Dollars');
  assert.equal(A('15', 'USD'), 'Fifteen and 00/100 Dollars');
  assert.equal(A('1.01', 'GBP'), 'One Pound and One Penny Only');
  assert.equal(A('2000000', 'EUR'), 'Two Million Euros Only');
  assert.ok(CE.amountInWords('-5', 'INR').error);
  assert.ok(CE.amountInWords('abc', 'INR').error);
});

test('roman numerals both ways', () => {
  assert.equal(CE.toRoman(1994), 'MCMXCIV');
  assert.equal(CE.toRoman(3999), 'MMMCMXCIX');
  assert.equal(CE.toRoman(4), 'IV');
  assert.equal(CE.toRoman(2026), 'MMXXVI');
  assert.equal(CE.toRoman(0), '');
  assert.equal(CE.toRoman(4000), '');
  assert.equal(CE.toRoman(2.5), '');
  assert.equal(CE.fromRoman('MCMXCIV'), 1994);
  assert.equal(CE.fromRoman(' xiv '), 14);
  for (const bad of ['IIII', 'IC', 'VX', 'MMMM', '', 'ABC', 'IL']) assert.ok(Number.isNaN(CE.fromRoman(bad)), bad);
  for (let n = 1; n <= 3999; n++) assert.equal(CE.fromRoman(CE.toRoman(n)), n);
  assert.ok(CE.isRoman('mmxxvi'));
  assert.ok(!CE.isRoman('2026'));
});

test('morse code text and timing', () => {
  assert.equal(CE.textToMorse('SOS').code, '... --- ...');
  assert.equal(CE.textToMorse('Hi 5').code, '.... .. / .....');
  assert.equal(CE.textToMorse('1234').code, '.---- ..--- ...-- ....-');
  assert.deepEqual(CE.textToMorse('a#b').skipped, ['#']);
  const t = CE.morseTimings('... ---', 20);               // 20 wpm: one unit is 60 ms
  near(t.unit, 0.06);
  assert.equal(t.tones.length, 6);
  near(t.total, 19 * 0.06);                               // S = 5 units, letter gap 3, O = 11
  near(t.tones[3][0], 8 * 0.06);                          // first dash starts after S and the gap
  near(t.tones[3][1], 3 * 0.06);
  near(CE.morseTimings('. / .', 12).total, 9 * 0.1);      // word gap is 7 units
  assert.equal(CE.morseTimings('', 20).tones.length, 0);
});

test('unix timestamps and ISO 8601', () => {
  assert.equal(CE.detectTimestampUnit(1700000000), 's');
  assert.equal(CE.detectTimestampUnit(1700000000000), 'ms');
  assert.equal(CE.detectTimestampUnit(1700000000000000), 'us');
  assert.equal(CE.detectTimestampUnit(1700000000000000000), 'ns');
  assert.deepEqual(CE.parseTimestamp('1700000000'), { ms: 1700000000000, unit: 's' });
  assert.deepEqual(CE.parseTimestamp('1700000000123'), { ms: 1700000000123, unit: 'ms' });
  assert.equal(CE.parseTimestamp('1700000000', 'ms').ms, 1700000000);
  assert.equal(CE.parseTimestamp('abc'), null);
  assert.equal(CE.parseTimestamp('9e20', 's'), null);    // outside the Date range
  assert.equal(CE.isoUTC(0), '1970-01-01T00:00:00Z');
  assert.equal(CE.isoUTC(1700000000000), '2023-11-14T22:13:20Z');
  assert.equal(CE.isoUTC(2147483647000), '2038-01-19T03:14:07Z'); // the 32-bit limit
  assert.equal(CE.isoUTC(CE.parseTimestamp('-86400').ms), '1969-12-31T00:00:00Z');
  assert.equal(CE.isoWithOffset(0, 330), '1970-01-01T05:30:00+05:30');
  assert.equal(CE.isoWithOffset(1700000000123, -300), '2023-11-14T17:13:20.123-05:00');
  assert.equal(CE.offsetString(-210), '-03:30');
  assert.match(CE.isoLocal(1700000000000), /^2023-11-1[45]T\d\d:\d\d:20[+-]\d\d:\d\d$/);
  assert.equal(CE.relativeTime(0, 3 * 86400000), '3 days ago');
  assert.equal(CE.relativeTime(3600000, 0), 'in 1 hour');
  assert.equal(CE.relativeTime(5, 5), 'now');
});

test('days between dates, calendar difference and weekdays', () => {
  assert.equal(CE.daysBetween('2024-01-01', '2024-12-31'), 365);
  assert.equal(CE.daysBetween('2023-01-01', '2024-01-01'), 365);
  assert.equal(CE.daysBetween('2024-01-01', '2025-01-01'), 366);
  assert.equal(CE.daysBetween('2024-03-31', '2024-03-01'), -30);
  assert.equal(CE.daysBetween('2024-03-09', '2024-03-11'), 2);   // across a US DST change
  assert.ok(Number.isNaN(CE.daysBetween('2023-02-29', '2023-03-01')));
  assert.deepEqual(CE.ymdBetween('2024-01-31', '2024-03-01'), { years: 0, months: 1, days: 1, sign: 1 });
  assert.deepEqual(CE.ymdBetween('2024-01-31', '2024-02-29'), { years: 0, months: 1, days: 0, sign: 1 });
  assert.deepEqual(CE.ymdBetween('2000-02-29', '2001-02-28'), { years: 1, months: 0, days: 0, sign: 1 });
  assert.deepEqual(CE.ymdBetween('1990-05-15', '2024-12-28'), { years: 34, months: 7, days: 13, sign: 1 });
  assert.deepEqual(CE.ymdBetween('2024-12-28', '2024-12-01'), { years: 0, months: 0, days: 27, sign: -1 });
  assert.equal(CE.weekdaysBetween('2024-12-02', '2024-12-09'), 5);       // Monday to Monday
  assert.equal(CE.weekdaysBetween('2024-12-02', '2024-12-09', true), 6);
  assert.equal(CE.weekdaysBetween('2024-12-07', '2024-12-09'), 0);       // Saturday, Sunday
  assert.equal(CE.weekdaysBetween('2024-12-07', '2024-12-09', true), 1);
  assert.equal(CE.weekdaysBetween('2024-01-01', '2024-12-31', true), 262);
  assert.equal(CE.addDays('2024-02-28', 1), '2024-02-29');
  assert.equal(CE.addDays('2024-12-31', 1), '2025-01-01');
  assert.equal(CE.addDays('2024-03-01', -1), '2024-02-29');
  assert.equal(CE.dateTimeToMs('2023-11-14T22:13:20', true), 1700000000000);
  assert.equal(CE.dateTimeToMs('2023-11-14T22:13', true), 1699999980000);
  assert.equal(CE.dateTimeToMs('1970-01-01T00:00:00.5', true), 500);
  assert.equal(CE.dateTimeToMs('0050-06-01T00:00:00', true), new Date('0050-06-01T00:00:00Z').getTime()); // years below 100 are not 19xx
  const local = CE.dateTimeToMs('2024-07-04T09:30:00', false), d = new Date(local);
  assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()], [2024, 6, 4, 9, 30]);
  assert.ok(Number.isNaN(CE.dateTimeToMs('2023-02-29T10:00', true)));
  assert.ok(Number.isNaN(CE.dateTimeToMs('2023-01-01T24:00', true)));
  assert.ok(Number.isNaN(CE.dateTimeToMs('yesterday', true)));
});

test('shoe sizes: men, women, kids and the reverse direction', () => {
  const S = (v, from, cat) => CE.convertShoe(v, from, cat);
  let r = S(10, 'us', 'men');
  assert.equal(r.uk, 9); assert.equal(r.eu, 43); assert.equal(r.cm, 27.3);
  r = S(8, 'uk', 'men');
  assert.equal(r.us, 9); assert.equal(r.eu, 42);
  r = S(42, 'eu', 'men');                       // reverse: EU to UK and US
  assert.equal(r.uk, 8); assert.equal(r.us, 9);
  r = S(26.5, 'cm', 'men');                     // from foot length
  assert.equal(r.eu, 42); assert.equal(r.uk, 8);
  r = S(5, 'uk', 'women');
  assert.equal(r.us, 7.5); assert.equal(r.eu, 38);
  r = S(7.5, 'us', 'women');
  assert.equal(r.uk, 5);
  r = S(9, 'uk', 'kids');
  assert.equal(r.us, 9.5); assert.equal(r.eu, 26.5);
  r = S(13, 'uk', 'kids');
  assert.equal(r.eu, 32);
  r = S(3, 'uk', 'youth');
  assert.equal(r.us, 3.5); assert.equal(r.eu, 35.5);
  assert.equal(S(NaN, 'uk', 'men'), null);
  assert.equal(S(-30, 'uk', 'men'), null);
  // UK adult 1 follows UK child 13.5 (half a size up)
  near(CE.shoeLastCm(1, 'uk', 'youth') - CE.shoeLastCm(13.5, 'uk', 'kids'), 2.54 / 6);
  assert.equal(CE.shoeChart('men').length, 25);
  assert.equal(CE.shoeChart('kids')[0].uk, 0);
});

test("Ohm's law: any two values give the other two", () => {
  const O = (k) => { const r = CE.ohmsLaw(k); return [r.v, r.i, r.r, r.p].map((x) => CE.toSig(x, 10)); };
  assert.deepEqual(O({ v: 12, i: 2 }), [12, 2, 6, 24]);
  assert.deepEqual(O({ v: 12, r: 6 }), [12, 2, 6, 24]);
  assert.deepEqual(O({ v: 12, p: 24 }), [12, 2, 6, 24]);
  assert.deepEqual(O({ i: 2, r: 6 }), [12, 2, 6, 24]);
  assert.deepEqual(O({ i: 2, p: 24 }), [12, 2, 6, 24]);
  assert.deepEqual(O({ r: 6, p: 24 }), [12, 2, 6, 24]);
  assert.deepEqual(O({ v: 230, r: 52.9 }), [230, 4.347826087, 52.9, 1000]);   // 1 kW heater
  assert.ok(CE.ohmsLaw({ v: 12 }).error);
  assert.ok(CE.ohmsLaw({ v: 12, r: 0 }).error);
  assert.ok(CE.ohmsLaw({ v: -1, i: 2 }).error);
  const z = CE.ohmsLaw({ v: 12, i: 0 });
  assert.equal(z.p, 0); assert.ok(Number.isNaN(z.r)); assert.ok(z.note);
});

test('linkInputs: every box updates every other box, never the one being typed in', () => {
  function el(value = '') {
    const handlers = {};
    return { value, validity: { badInput: false }, addEventListener: (t, f) => { handlers[t] = f; }, fire: () => handlers.input() };
  }
  const box = { C: el(), F: el(), K: el() };
  const states = [];
  CE.linkInputs(Object.keys(box).map((s) => ({
    el: box[s],
    toBase: (v) => CE.convertTemperature(v, s, 'C'),
    fromBase: (c) => CE.convertTemperature(c, 'C', s),
    format: (n) => CE.fmt(n, { decimals: 4 })
  })), (state) => states.push(state));
  box.F.value = '98.6'; box.F.fire();
  assert.equal(box.C.value, '37');
  assert.equal(box.K.value, '310.15');
  assert.equal(box.F.value, '98.6');
  box.K.value = '0'; box.K.fire();
  assert.equal(box.C.value, '-273.15');
  assert.equal(box.F.value, '-459.67');
  box.C.value = 'abc'; box.C.fire();
  assert.equal(box.F.value, '-459.67', 'invalid input leaves the other boxes alone');
  box.C.value = ''; box.C.validity.badInput = true; box.C.fire();
  assert.equal(box.F.value, '-459.67', 'a half-typed number ("-") is not treated as empty');
  box.C.validity.badInput = false; box.C.fire();
  assert.equal(box.F.value, '');
  assert.equal(box.K.value, '');
  assert.deepEqual(states, ['ok', 'ok', 'invalid', 'partial', 'empty']);
});

// Independent known values checked by the QA pass (FAQ claims and common lookups).
test('QA: page copy claims match the engine', () => {
  assert.equal(CE.numberToWords('10000000000', { system: 'indian' }), 'one thousand crore');
  assert.equal(CE.numberToWords('1000000000', { system: 'indian' }), 'one hundred crore');
  assert.equal(CE.amountInWords('125000.50', 'INR').text, 'Rupees One Lakh Twenty-Five Thousand and Fifty Paise Only');
  assert.equal(CE.fromRoman('MMXXVI'), 2026);
  assert.ok(Number.isNaN(CE.fromRoman('IC')));
  assert.equal(r4(CE.convertTemperature(100, 'F', 'C')), 37.7778);
  assert.equal(CE.isoUTC(CE.parseTimestamp('2147483647').ms), '2038-01-19T03:14:07Z');
  near(CE.convertUnit('area', 1, 'acre', 'yd2'), 4840);
  near(CE.convertUnit('area', 1, 'acre', 'kanal'), 8);
  near(CE.convertUnit('mass', 70, 'kg', 'lb'), 154.3235835, 10);
  const shoe = CE.convertShoe(7.5, 'us', 'women');
  assert.equal(shoe.uk, 5);
  assert.deepEqual([6, 8, 10].map((uk) => CE.convertShoe(uk, 'uk', 'men').eu), [39.5, 42, 44.5]);
  const ohm = CE.ohmsLaw({ v: 230, r: 52.9 });
  near(ohm.p, 1000, 10);
  assert.equal(CE.roundTo(ohm.i, 2), 4.35);
});
