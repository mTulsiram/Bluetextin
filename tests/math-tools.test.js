// Tests for the pure logic blocks inside the math tool pages (<script id="...-logic">).
// Each block only touches `window`, so it can run in Node.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

function logic(page, id) {
  const html = fs.readFileSync(path.join(__dirname, '../pages/tools/math', page), 'utf8');
  const m = html.match(new RegExp('<script id="' + id + '">([\\s\\S]*?)</script>'));
  assert.ok(m, page + ' has <script id="' + id + '">');
  const window = {};
  new Function('window', m[1])(window);
  return window;
}

const { BTStats } = logic('statistics-mean-median-mode.html', 'stats-logic');
const SD = logic('standard-deviation-calculator.html', 'stddev-logic').BTStats;
const { BTPrime } = logic('prime-number-checker.html', 'prime-logic');
const { BTIncomeTax } = logic('salary-paycheck-calculator.html', 'salary-logic');
const { SciCalc } = logic('scientific-calculator.html', 'sci-logic');
const { BTMatrix } = logic('matrix-multiplication-calculator.html', 'matrix-logic');
const { BTBase } = logic('binary-calculator.html', 'base-logic');

const close = (a, b, eps = 1e-12) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), a + ' ≈ ' + b);

test('number lists: separators and stray spaces never add zeros', () => {
  for (const S of [BTStats, SD]) {
    assert.deepEqual(S.parseNumbers(' 1, 2, 3, ').values, [1, 2, 3]);
    assert.deepEqual(S.parseNumbers('\n1\n2\n\n3\n').values, [1, 2, 3]);
    assert.deepEqual(S.parseNumbers('1;2;3').values, [1, 2, 3]);
    assert.deepEqual(S.parseNumbers(',,1,,2,,').values, [1, 2]);
    assert.deepEqual(S.parseNumbers('1\t-2.5\t3e2 −4 .5').values, [1, -2.5, 300, -4, 0.5]);
    assert.deepEqual(S.parseNumbers('1, abc, 2, 1.2.3, 0x10, Infinity'), { values: [1, 2], invalid: ['abc', '1.2.3', '0x10', 'Infinity'] });
    assert.deepEqual(S.parseNumbers('').values, []);
  }
});

test('mean, median and mode match known values', () => {
  const d = BTStats.describe(BTStats.parseNumbers('1, 2, 2, 3, 4, 4, 4, 5').values);
  assert.equal(d.mean, 3.125);
  assert.equal(d.median, 3.5);
  assert.deepEqual(d.modes, [4]);
  assert.equal(d.modeFrequency, 3);
  assert.equal(d.range, 4);
  assert.deepEqual(BTStats.describe([1, 3, 5, 7]).modes, []);
  assert.equal(BTStats.describe([1, 3, 5, 7]).median, 4);
  assert.deepEqual(BTStats.describe([1, 1, 2, 2, 3]).modes, [1, 2]);
  assert.equal(BTStats.format(BTStats.describe([0.1, 0.2, 0.3]).sum), '0.6');
  assert.equal(BTStats.describe([]), null);
});

test('standard deviation matches known values', () => {
  const d = SD.describe([2, 4, 4, 4, 5, 5, 7, 9]);
  assert.equal(d.mean, 5);
  assert.equal(d.populationSD, 2);
  assert.equal(d.populationVariance, 4);
  close(d.sampleSD, Math.sqrt(32 / 7));
  close(d.sampleVariance, 32 / 7);
  close(d.standardError, Math.sqrt(32 / 7) / Math.sqrt(8));
  const one = SD.describe([5]);
  assert.equal(one.populationSD, 0);
  assert.ok(Number.isNaN(one.sampleSD));
  // Large offset: two-pass algorithm stays exact
  close(SD.describe([1e9 + 1, 1e9 + 2, 1e9 + 3]).sampleSD, 1);
});

test('prime checker: known primes, composites and factorizations', () => {
  const P = BTPrime;
  const show = (n) => P.factorize(BigInt(n)).map((f) => f.p + (f.k > 1 ? '^' + f.k : '')).join(' x ');
  for (const n of [2, 3, 5, 97, 7919, 1000003, 2147483647]) assert.equal(P.isPrime(BigInt(n)), true, n);
  for (const n of [0, 1, 4, 561, 1000001, 999999]) assert.equal(P.isPrime(BigInt(n)), false, n);
  assert.equal(P.isPrime(9007199254740881n), true); // largest prime below 2^53
  assert.equal(P.isPrime(2305843009213693951n), true); // Mersenne prime 2^61 - 1
  assert.equal(show(84), '2^2 x 3 x 7');
  assert.equal(show(360), '2^3 x 3^2 x 5');
  assert.equal(show('9007199254740991'), '6361 x 69431 x 20394401');
  assert.equal(show('99999999999999999999'), '3^2 x 11 x 41 x 101 x 271 x 3541 x 9091 x 27961');
  assert.equal(show('10000000000000000000'), '2^19 x 5^19');
  assert.equal(P.divisorCount(P.factorize(360n)), 24);
  assert.equal(P.nextPrime(97n), 101n);
  assert.equal(P.prevPrime(97n), 89n);
  assert.equal(P.prevPrime(2n), null);
  assert.equal(P.nextPrime(9007199254740881n), 9007199254740997n);
});

test('prime checker: sieve counts and no freeze on hard 20-digit inputs', () => {
  assert.equal(BTPrime.primesUpTo(100).length, 25);
  assert.equal(BTPrime.primesUpTo(1000000).length, 78498);
  const a = BTPrime.prevPrime(10000000000n), b = BTPrime.prevPrime(a);
  const start = Date.now();
  const f = BTPrime.factorize(a * b); // product of two 10-digit primes
  assert.deepEqual(f.map((x) => x.p), [b, a]);
  assert.ok(Date.now() - start < 2000, 'factorization took ' + (Date.now() - start) + ' ms');
  for (const n of ['123', '1,000,003', ' 42 ', '12.0', '+7', '-0']) assert.ok(BTPrime.parse(n).value !== undefined, n);
  assert.equal(BTPrime.parse('-5').error, 'negative');
  assert.equal(BTPrime.parse('12.5').error, 'decimal');
  assert.equal(BTPrime.parse('abc').error, 'invalid');
  assert.equal(BTPrime.parse('123456789012345678901').error, 'too-big');
});

test('income tax FY 2025-26: new regime slabs, 87A rebate with marginal relief, cess', () => {
  const tax = (inc, r) => Math.round(BTIncomeTax.computeTax(inc, r).total * 100) / 100;
  assert.equal(tax(400000, 'new'), 0);
  assert.equal(tax(1200000, 'new'), 0); // 87A rebate (up to ₹60,000) wipes out the tax
  assert.equal(BTIncomeTax.computeTax(1200000, 'new').slabTax, 60000);
  assert.equal(tax(1210000, 'new'), 10400); // marginal relief: tax limited to ₹10,000 + 4% cess
  assert.equal(tax(1600000, 'new'), 124800);
  assert.equal(tax(2000000, 'new'), 208000);
  assert.equal(tax(2400000, 'new'), 312000);
  assert.equal(tax(2500000, 'new'), 343200);
  assert.equal(tax(5000000, 'new'), 1123200);
});

test('income tax FY 2025-26: surcharge tiers with marginal relief', () => {
  const t = (inc, r) => BTIncomeTax.computeTax(inc, r);
  assert.equal(Math.round(t(5010000, 'new').surcharge), 7000); // capped by marginal relief
  assert.equal(Math.round(t(5010000, 'new').total), 1133600);
  assert.equal(Math.round(t(10000000, 'new').total), 2951520); // 10% surcharge
  assert.equal(Math.round(t(10100000, 'new').total), 3055520); // 15% with marginal relief
  assert.equal(t(30000000, 'new').surchargeRate, 0.25); // new regime caps at 25%
  assert.equal(t(60000000, 'old').surchargeRate, 0.37); // old regime: 37% above ₹5 crore
  assert.equal(Math.round(t(50100000, 'old').surcharge), 3773125);
});

test('income tax FY 2025-26: old regime slabs and 87A up to ₹5 lakh', () => {
  const tax = (inc) => Math.round(BTIncomeTax.computeTax(inc, 'old').total * 100) / 100;
  assert.equal(tax(250000), 0);
  assert.equal(tax(500000), 0);
  assert.equal(tax(500010), 13002.08); // no marginal relief in the old regime
  assert.equal(tax(1000000), 117000);
  assert.equal(tax(1500000), 273000);
});

test('salary breakdown: PF from basic, standard deductions, regime comparison', () => {
  const s = BTIncomeTax.salary({ ctc: 1200000, basic: 600000, pfMode: 'basic', employerPfInCtc: true });
  assert.equal(s.employeePF, 72000);
  assert.equal(s.gross, 1128000);
  assert.equal(s['new'].taxableIncome, 1053000);
  assert.equal(s['new'].tax.total, 0);
  assert.equal(s['new'].inHandYearly, 1056000);
  assert.equal(s['new'].inHandMonthly, 88000);
  assert.equal(s.old.taxableIncome, 1006000); // 50,000 standard deduction + 72,000 PF under 80C
  assert.equal(Math.round(s.old.tax.total), 118872);
  assert.equal(s.better, 'new');
  const capped = BTIncomeTax.salary({ ctc: 2000000, basic: 1000000, pfMode: 'capped' });
  assert.equal(capped.employeePF, 21600); // 12% of the ₹15,000 monthly wage ceiling
  const noPf = BTIncomeTax.salary({ ctc: 1275000, basic: 0, pfMode: 'none' });
  assert.equal(noPf['new'].taxableIncome, 1200000); // ₹12.75 lakh salary is tax-free in the new regime
  assert.equal(noPf['new'].tax.total, 0);
  const old = BTIncomeTax.salary({ ctc: 1500000, basic: 600000, pfMode: 'basic', employerPfInCtc: true, professionalTax: 5000, sec80c: 200000, otherDeductions: 250000 });
  assert.equal(old.old.professionalTaxDeduction, 2500);
  assert.equal(old.old.sec80c, 150000);
  assert.equal(old['new'].professionalTaxDeduction, 0);
});

test('scientific calculator: precedence, functions and formatting', () => {
  const ev = (e, o) => { const r = SciCalc.evaluate(e, Object.assign({ angle: 'deg', ans: 42 }, o)); return r.error ? null : SciCalc.format(r.value); };
  const cases = [['2+3×4', '14'], ['(2+3)×4', '20'], ['2^3^2', '512'], ['-2^2', '-4'], ['2^-1', '0.5'], ['6/2(1+2)', '9'],
    ['50+10%', '55'], ['50-10%', '45'], ['50×10%', '5'], ['10%', '0.1'], ['sin(30)', '0.5'], ['cos(90)', '0'], ['tan(45)', '1'],
    ['sin(45)', '0.707106781186548'], ['asin(1)', '90'], ['acos(0.5)', '60'], ['log(1000)', '3'], ['ln(e)', '1'], ['√16', '4'],
    ['5!', '120'], ['0!', '1'], ['2π', '6.28318530717959'], ['0.1+0.2', '0.3'], ['1E3', '1000'], ['2e3', '2000'], ['(-8)^(1/3)', '-2'], ['(-8)^(2/3)', '4'], ['(-8)^(-1/3)', '-0.5'],
    ['nCr(5,2)', '10'], ['nPr(5,2)', '20'], ['root(27,3)', '3'], ['7 mod 3', '1'], ['-7 mod 3', '2'], ['(1+2)(3+4)', '21'],
    ['sin30', '0.5'], ['3²', '9'], ['2³', '8'], ['4⁻¹', '0.25'], ['((2+3)', '5'], ['abs(-3)', '3'], ['log(8,2)', '3'], ['sin⁻¹(0.5)', '30'],
    ['Ans×2', '84'], ['1/3', '0.333333333333333'], ['10^21', '1E21'], ['10^-7', '1E-7'], ['20!', '2.43290200817664E18'], ['2^52', '4503599627370496']];
  for (const [e, want] of cases) assert.equal(ev(e), want, e);
  assert.equal(ev('sin(π)', { angle: 'rad' }), '0');
  assert.equal(ev('cos(π)', { angle: 'rad' }), '-1');
  assert.equal(ev('asin(1)', { angle: 'rad' }), '1.5707963267949');
});

test('scientific calculator: clear errors instead of wrong answers', () => {
  for (const e of ['tan(90)', '√(-4)', '171!', '3.5!', '1/0', '(-8)^0.5', '2 3', '2+', ')', 'log(0)', 'asin(2)', 'x+1', '5%3']) {
    assert.ok(SciCalc.evaluate(e).error, e + ' should be an error');
  }
  assert.ok(SciCalc.evaluate('('.repeat(5000) + '1').error);
  assert.ok(SciCalc.evaluate('').empty);
});

test('matrix calculator: exact fractions for determinant, inverse and products', () => {
  const M = BTMatrix;
  const P = (a) => a.map((r) => r.map((x) => M.parse(String(x))));
  const S = (A) => A.map((r) => r.map(M.toString));
  assert.equal(M.toString(M.det(P([[1, 2], [3, 4]]))), '-2');
  assert.deepEqual(S(M.inverse(P([[1, 2], [3, 4]]))), [['-2', '1'], ['3/2', '-1/2']]);
  assert.deepEqual(S(M.multiply(P([[1, 2], [3, 4]]), P([[5, 6], [7, 8]]))), [['19', '22'], ['43', '50']]);
  assert.deepEqual(S(M.multiply(P([[1, 2, 3], [4, 5, 6]]), P([[7, 8], [9, 10], [11, 12]]))), [['58', '64'], ['139', '154']]);
  assert.deepEqual(S(M.transpose(P([[1, 2, 3], [4, 5, 6]]))), [['1', '4'], ['2', '5'], ['3', '6']]);
  assert.equal(M.toString(M.det(P([[6, 1, 1], [4, -2, 5], [2, 8, 7]]))), '-306');
  assert.equal(M.inverse(P([[2, 0, 1], [1, 3, 2], [1, 1, 1]])), null); // singular
  const H = [...Array(6)].map((_, i) => [...Array(6)].map((_, j) => '1/' + (i + j + 1))); // 6x6 Hilbert matrix
  assert.equal(M.toString(M.det(P(H))), '1/186313420339200000');
  assert.deepEqual(S(M.inverse(P(H)))[0], ['36', '-630', '3360', '-7560', '7560', '-2772']);
  assert.throws(() => M.multiply(P([[1, 2]]), P([[1, 2]])));
  assert.equal(M.toString(M.parse('-0.25')), '-1/4');
  assert.equal(M.toString(M.parse('2e-3')), '1/500');
  assert.equal(M.parse('1/0'), null);
  assert.equal(M.parse('abc'), null);
  assert.equal(M.toDecimal(M.parse('1/3')), '0.3333333333');
});

test('binary calculator: arithmetic, bitwise logic and base conversion', () => {
  const B = BTBase;
  const p = (s, b) => B.parse(s, b).value;
  assert.equal(p('1010', 2), 10n);
  assert.equal(p('FF', 16), 255n);
  assert.equal(p('-0b101', 2), -5n);
  assert.ok(B.parse('102', 2).error);
  assert.ok(B.parse('0x1F', 2).error);
  const ar = (a, b, op, base) => { const r = B.arithmetic(p(a, base), p(b, base), op); return r.error || B.format(r.value, base) + (r.remainder !== undefined ? ' r ' + B.format(r.remainder, base) : ''); };
  assert.equal(ar('1010', '0110', 'ADD', 2), '10000');
  assert.equal(ar('0110', '1010', 'SUB', 2), '-100');
  assert.equal(ar('101', '11', 'MUL', 2), '1111');
  assert.equal(ar('1101', '11', 'DIV', 2), '100 r 1');
  assert.equal(ar('FF', '1', 'ADD', 16), '100');
  assert.ok(ar('1', '0', 'DIV', 2).indexOf('zero') > 0);
  const and = B.bitwise(p('10101010', 2), p('01010101', 2), 'AND', 8);
  assert.equal(and.value, 0n);
  const not = B.bitwise(0n, null, 'NOT', 8);
  assert.equal(not.value, 255n);
  assert.equal(not.signed, -1n);
  assert.equal(B.bitwise(1n, 3n, 'SHL', 8).value, 8n);
  assert.equal(B.twosComplement(-1n, 8), '11111111');
  assert.equal(B.twosComplement(300n, 8), null);
  assert.equal(B.format(2n ** 100n, 16), '10000000000000000000000000');
  assert.equal(B.group('11110000', 2), '1111 0000');
});
