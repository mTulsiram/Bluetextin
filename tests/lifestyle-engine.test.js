const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// Set up global window environment to load lifestyle-engine.js
global.window = global;
const scriptPath = path.join(__dirname, '../assets/js/lifestyle-engine.js');
const scriptContent = fs.readFileSync(scriptPath, 'utf8');
new Function('window', scriptContent)(global.window);

const LifestyleEngine = global.window.LifestyleEngine;

test('LifestyleEngine.duboisBSA - Happy Path / Positive Inputs', () => {
  const result = LifestyleEngine.duboisBSA(70, 175);
  // 0.007184 * 70^0.425 * 175^0.725 ≈ 1.84814
  assert.ok(typeof result === 'number' && !isNaN(result));
  assert.ok(Math.abs(result - 1.848) < 0.01, `Expected ~1.848, got ${result}`);
});

test('LifestyleEngine.duboisBSA - Zero Inputs', () => {
  assert.strictEqual(LifestyleEngine.duboisBSA(0, 175), 0, 'Zero weight should return 0');
  assert.strictEqual(LifestyleEngine.duboisBSA(70, 0), 0, 'Zero height should return 0');
  assert.strictEqual(LifestyleEngine.duboisBSA(0, 0), 0, 'Zero weight and height should return 0');
});

test('LifestyleEngine.duboisBSA - Negative Inputs', () => {
  assert.strictEqual(LifestyleEngine.duboisBSA(-70, 175), 0, 'Negative weight should return 0');
  assert.strictEqual(LifestyleEngine.duboisBSA(70, -175), 0, 'Negative height should return 0');
  assert.strictEqual(LifestyleEngine.duboisBSA(-70, -175), 0, 'Negative weight and height should return 0');
});

test('LifestyleEngine.duboisBSA - Invalid Non-Numeric Inputs', () => {
  assert.strictEqual(LifestyleEngine.duboisBSA(NaN, 175), 0, 'NaN weight should return 0');
  assert.strictEqual(LifestyleEngine.duboisBSA(70, NaN), 0, 'NaN height should return 0');
  assert.strictEqual(LifestyleEngine.duboisBSA('invalid', 175), 0, 'String weight should return 0');
  assert.strictEqual(LifestyleEngine.duboisBSA(), 0, 'Missing arguments should return 0');
});

// ── mifflinStJeor (merged from tests/test_lifestyle_engine.test.js) ──

test('LifestyleEngine.mifflinStJeor exists on LifestyleEngine', () => {
  assert.strictEqual(typeof LifestyleEngine, 'object');
  assert.strictEqual(typeof LifestyleEngine.mifflinStJeor, 'function');
});

test('mifflinStJeor calculates BMR correctly for male inputs', () => {
  // Test case 1: weight = 70, height = 175, age = 25, male
  // 10*70 + 6.25*175 - 5*25 + 5 = 700 + 1093.75 - 125 + 5 = 1673.75
  const result1 = LifestyleEngine.mifflinStJeor(70, 175, 25, 'male');
  assert.strictEqual(result1, 1673.75);

  // Test case 2: weight = 80, height = 180, age = 50, male
  // 10*80 + 6.25*180 - 5*50 + 5 = 800 + 1125 - 250 + 5 = 1680
  const result2 = LifestyleEngine.mifflinStJeor(80, 180, 50, 'male');
  assert.strictEqual(result2, 1680);
});

test('mifflinStJeor calculates BMR correctly for female inputs', () => {
  // Test case 1: weight = 60, height = 165, age = 30, female
  // 10*60 + 6.25*165 - 5*30 - 161 = 600 + 1031.25 - 150 - 161 = 1320.25
  const result1 = LifestyleEngine.mifflinStJeor(60, 165, 30, 'female');
  assert.strictEqual(result1, 1320.25);

  // Test case 2: weight = 55, height = 160, age = 20, female
  // 10*55 + 6.25*160 - 5*20 - 161 = 550 + 1000 - 100 - 161 = 1289
  const result2 = LifestyleEngine.mifflinStJeor(55, 160, 20, 'female');
  assert.strictEqual(result2, 1289);
});

test('mifflinStJeor handles edge cases and default gender fallback', () => {
  // Non-'male' string should default to female formula (-161)
  const nonMaleResult = LifestyleEngine.mifflinStJeor(60, 165, 30, 'other');
  assert.strictEqual(nonMaleResult, 1320.25);

  // Zero inputs for male: 10*0 + 6.25*0 - 5*0 + 5 = 5
  const zeroMale = LifestyleEngine.mifflinStJeor(0, 0, 0, 'male');
  assert.strictEqual(zeroMale, 5);

  // Zero inputs for female: 10*0 + 6.25*0 - 5*0 - 161 = -161
  const zeroFemale = LifestyleEngine.mifflinStJeor(0, 0, 0, 'female');
  assert.strictEqual(zeroFemale, -161);

  // Decimal values calculation:
  // weight = 68.5, height = 172.5, age = 28, male
  // 10*68.5 + 6.25*172.5 - 5*28 + 5 = 685 + 1078.125 - 140 + 5 = 1628.125
  const decimalResult = LifestyleEngine.mifflinStJeor(68.5, 172.5, 28, 'male');
  assert.strictEqual(decimalResult, 1628.125);
});

// ── Body mass index, calories (health-fitness-analytics) ──

test('bmi matches the CDC worked examples (metric and imperial)', () => {
  // CDC "About adult BMI": 68 kg, 165 cm → 24.98; 150 lb, 5 ft 5 in → 24.96.
  assert.equal(LifestyleEngine.bmi(68, 165).toFixed(2), '24.98');
  const kg = LifestyleEngine.lbToKg(150), cm = LifestyleEngine.feetInchesToCm(5, 5);
  assert.equal(cm, 165.1);
  assert.equal(LifestyleEngine.bmi(kg, cm).toFixed(2), '24.96');
  assert.ok(Math.abs(LifestyleEngine.bmi(70, 175) - 22.857) < 0.001);
  assert.ok(Number.isNaN(LifestyleEngine.bmi(0, 175)));
  assert.ok(Number.isNaN(LifestyleEngine.bmi(70, '')));
  assert.ok(Number.isNaN(LifestyleEngine.bmi(-70, 175)));
});

test('bmiCategory uses the WHO adult cut-offs', () => {
  const label = (v) => LifestyleEngine.bmiCategory(v, 'who').label;
  assert.equal(label(15.9), 'Underweight (severe thinness)');
  assert.equal(label(16.5), 'Underweight (moderate thinness)');
  assert.equal(label(18.49), 'Underweight (mild thinness)');
  assert.equal(label(18.5), 'Normal weight');
  assert.equal(label(24.99), 'Normal weight');
  assert.equal(label(25), 'Overweight (pre-obese)');
  assert.equal(label(29.99), 'Overweight (pre-obese)');
  assert.equal(label(30), 'Obesity class I');
  assert.equal(label(35), 'Obesity class II');
  assert.equal(label(40), 'Obesity class III');
  assert.equal(LifestyleEngine.bmiCategory(NaN, 'who'), null);
});

test('bmiCategory supports the lower Asian cut-offs (23 and 25)', () => {
  const label = (v) => LifestyleEngine.bmiCategory(v, 'asian').label;
  assert.equal(label(18.4), 'Underweight');
  assert.equal(label(22.9), 'Normal weight');
  assert.equal(label(23), 'Overweight (at risk)');
  assert.equal(label(24.9), 'Overweight (at risk)');
  assert.equal(label(25), 'Obesity class I');
  assert.equal(label(30), 'Obesity class II');
});

test('formatBmi never rounds a value into the next category', () => {
  assert.equal(LifestyleEngine.formatBmi(22.857, 'who'), '22.9');
  assert.equal(LifestyleEngine.formatBmi(24.98, 'who'), '24.98'); // still normal, not "25.0"
  assert.equal(LifestyleEngine.formatBmi(24.996, 'who'), '24.99');
  assert.equal(LifestyleEngine.formatBmi(25.04, 'who'), '25.0');
  assert.equal(LifestyleEngine.formatBmi(22.96, 'asian'), '22.96');
});

test('healthyWeightRange gives the normal-BMI weights for a height', () => {
  const r = LifestyleEngine.healthyWeightRange(175, 'who');
  assert.ok(Math.abs(r.min - 56.66) < 0.01 && Math.abs(r.max - 76.26) < 0.01);
  const a = LifestyleEngine.healthyWeightRange(175, 'asian');
  assert.ok(Math.abs(a.max - 70.13) < 0.01);
});

test('tdee is Mifflin-St Jeor BMR times the activity factor', () => {
  assert.equal(LifestyleEngine.tdee(70, 175, 25, 'male', 'sedentary'), 1673.75 * 1.2);
  assert.equal(LifestyleEngine.tdee(60, 165, 30, 'female', 'moderate'), 1320.25 * 1.55);
  assert.ok(Number.isNaN(LifestyleEngine.tdee(70, 175, 0, 'male', 'light')));
});

test('calorieTargets never suggests intakes under the usual minimum', () => {
  const t = LifestyleEngine.calorieTargets(2000, 'female');
  assert.deepEqual([t.maintain, t.mildLoss, t.loss, t.gain], [2000, 1750, 1500, 2500]);
  const low = LifestyleEngine.calorieTargets(1500, 'female');
  assert.equal(low.loss, null); // 1,000 kcal is below 1,200
  assert.equal(low.mildLoss, 1250);
  assert.equal(LifestyleEngine.calorieTargets(1900, 'male').loss, null); // 1,400 < 1,500
});

// ── Blood alcohol (blood-alcohol-concentration-calculator) ──

test('alcoholGrams = ml × ABV × 0.789', () => {
  assert.equal(LifestyleEngine.alcoholGrams(330, 5).toFixed(1), '13.0');  // bottle of beer
  assert.equal(LifestyleEngine.alcoholGrams(150, 12).toFixed(1), '14.2'); // glass of wine
  assert.equal(LifestyleEngine.alcoholGrams(30, 40).toFixed(1), '9.5');   // shot of spirit
  assert.equal(LifestyleEngine.alcoholGrams(355, 5).toFixed(1), '14.0');  // US standard drink, 12 fl oz
  assert.ok(Number.isNaN(LifestyleEngine.alcoholGrams(330, 120)));
});

test('widmarkBAC returns percent BAC, not per mille (regression: was 10x too high)', () => {
  // 70 kg man, 30 g, 2 h: 30 / (70000 × 0.68) × 100 − 0.03 = 0.0330 %. The old page showed 0.6003.
  assert.equal(LifestyleEngine.widmarkBAC(30, 70, 0.68, 2).toFixed(4), '0.0330');
});

test('widmarkBAC matches published Widmark examples', () => {
  // Indiana University BAC calculator formula: grams / (body weight in grams × r) × 100, r = .68 / .55.
  // Worked example: 130 lb woman (58,967 g), 42 g of alcohol, 2 hours → 0.0995 %.
  assert.equal(LifestyleEngine.widmarkBAC(42, LifestyleEngine.lbToKg(130), 0.55, 2).toFixed(4), '0.0995');
  // Textbook per-mille example: 80 kg man, 1 litre of 5 % beer (40 g), r = 0.7 → 0.71 ‰ = 0.071 %.
  assert.equal((LifestyleEngine.widmarkBAC(40, 80, 0.7, 0) * 10).toFixed(2), '0.71');
  // Same drinks: a woman reads higher than a man of the same weight.
  assert.ok(LifestyleEngine.widmarkBAC(28, 70, 0.55, 0) > LifestyleEngine.widmarkBAC(28, 70, 0.68, 0));
});

test('widmarkBAC never goes below zero and rejects bad input', () => {
  assert.equal(LifestyleEngine.widmarkBAC(10, 80, 0.68, 5), 0);
  assert.equal(LifestyleEngine.widmarkBAC(0, 80, 0.68, 0), 0);
  assert.ok(Number.isNaN(LifestyleEngine.widmarkBAC(30, 0, 0.68, 1)));
  assert.ok(Number.isNaN(LifestyleEngine.widmarkBAC(-5, 70, 0.68, 1)));
  assert.equal(LifestyleEngine.widmarkBAC(30, 70, 0.68, -3), LifestyleEngine.widmarkBAC(30, 70, 0.68, 0));
});

test('bacDetails reports the time until the estimate reaches zero', () => {
  const d = LifestyleEngine.bacDetails(42, 70, 0.68, 1);
  assert.equal(d.peak.toFixed(4), '0.0882');
  assert.equal(d.now.toFixed(4), '0.0732');
  assert.equal(d.hoursUntilZero.toFixed(2), '4.88');
  assert.equal(d.perMille.toFixed(3), '0.732');
});

// ── Calendar dates and age (age-chronology-wizard) ──

test('parseDate reads YYYY-MM-DD as a calendar date and rejects impossible dates', () => {
  assert.deepEqual(LifestyleEngine.parseDate('2000-01-01'), { y: 2000, m: 1, d: 1 });
  assert.deepEqual(LifestyleEngine.parseDate('2024-02-29'), { y: 2024, m: 2, d: 29 });
  assert.equal(LifestyleEngine.parseDate('2023-02-29'), null);
  assert.equal(LifestyleEngine.parseDate('2023-13-01'), null);
  assert.equal(LifestyleEngine.parseDate(''), null);
  assert.equal(LifestyleEngine.parseDate(undefined), null);
});

test('ageBetween counts years, months and days', () => {
  const p = LifestyleEngine.parseDate;
  assert.deepEqual(
    (({ years, months, days }) => ({ years, months, days }))(LifestyleEngine.ageBetween(p('1990-05-15'), p('2026-12-28'))),
    { years: 36, months: 7, days: 13 });
  const a = LifestyleEngine.ageBetween(p('2000-01-01'), p('2026-12-28'));
  assert.deepEqual([a.years, a.months, a.days, a.totalDays], [26, 11, 27, 9858]);
  assert.deepEqual([a.totalWeeks, a.weekRemainderDays], [1408, 2]);
  // 31 Jan → 1 Mar: one month (to 29 Feb) and one day, never negative days.
  const b = LifestyleEngine.ageBetween(p('2000-01-31'), p('2000-03-01'));
  assert.deepEqual([b.years, b.months, b.days], [0, 1, 1]);
  assert.equal(LifestyleEngine.ageBetween(p('2026-12-29'), p('2026-12-28')), null);
  const same = LifestyleEngine.ageBetween(p('2026-12-28'), p('2026-12-28'));
  assert.deepEqual([same.years, same.months, same.days, same.totalDays], [0, 0, 0, 0]);
});

test('29 February birthdays: a year completes on 28 Feb in common years, 29 Feb in leap years', () => {
  const p = LifestyleEngine.parseDate;
  const age = (on) => { const a = LifestyleEngine.ageBetween(p('2000-02-29'), p(on)); return [a.years, a.months, a.days]; };
  assert.deepEqual(age('2001-02-27'), [0, 11, 29]);
  assert.deepEqual(age('2001-02-28'), [1, 0, 0]);
  assert.deepEqual(age('2001-03-01'), [1, 0, 1]);
  assert.deepEqual(age('2004-02-28'), [3, 11, 30]);
  assert.deepEqual(age('2004-02-29'), [4, 0, 0]);
  assert.deepEqual(age('2026-12-28'), [26, 9, 29]); // anchor 29 Nov 2026 + 29 days
  const nb = LifestyleEngine.nextBirthday(p('2000-02-29'), p('2026-12-28'));
  assert.equal(LifestyleEngine.formatISO(nb.date), '2027-02-28');
  assert.deepEqual([nb.daysUntil, nb.turning], [62, 27]);
  const leap = LifestyleEngine.nextBirthday(p('2000-02-29'), p('2028-01-10'));
  assert.equal(LifestyleEngine.formatISO(leap.date), '2028-02-29');
  const todayBirthday = LifestyleEngine.nextBirthday(p('1990-12-28'), p('2026-12-28'));
  assert.deepEqual([todayBirthday.daysUntil, todayBirthday.turning], [0, 36]);
});

test('weekday and formatDate', () => {
  const p = LifestyleEngine.parseDate;
  assert.equal(LifestyleEngine.weekday(p('1970-01-01')), 4);
  assert.equal(LifestyleEngine.formatDate(p('2026-12-28')), 'Monday, 28 December 2026');
  assert.equal(LifestyleEngine.formatDate(p('2000-02-29'), true), 'Tue 29 Feb 2000');
});

// Run the same date code in other time zones. new Date('2000-01-01') is UTC midnight, which is
// still 31 December west of UTC; the engine must give the same calendar answers everywhere.
const { execFileSync } = require('node:child_process');
const ZONES = ['UTC', 'America/Los_Angeles', 'Pacific/Pago_Pago', 'Pacific/Honolulu', 'America/Sao_Paulo',
  'Europe/London', 'Asia/Kolkata', 'Australia/Lord_Howe', 'Pacific/Kiritimati'];
const ZONE_SCRIPT = `
  const w = {}; new Function('window', require('fs').readFileSync(${JSON.stringify(scriptPath)}, 'utf8'))(w);
  const E = w.LifestyleEngine, p = E.parseDate;
  const local = E.toLocalDate(p('2000-01-01'));
  const out = {
    naiveDay: new Date('2000-01-01').getDate(),
    localDay: [local.getFullYear(), local.getMonth() + 1, local.getDate()],
    todayKey: E.localDayKey(new Date(2026, 2, 8, 0, 30)),
    lateKey: E.localDayKey(new Date(2026, 11, 28, 23, 59)),
    age: E.ageBetween(p('2000-01-01'), E.today(new Date(2026, 11, 28, 23, 30))),
    leapAge: E.ageBetween(p('2000-02-29'), p('2025-02-28')),
    next: E.formatISO(E.nextBirthday(p('2000-02-29'), p('2026-03-01')).date),
    dstSpan: E.diffDays(p('2026-03-01'), p('2026-04-01')) + E.diffDays(p('2026-10-01'), p('2026-11-15')),
    cycle: E.formatISO(E.cycleForecast(p('2026-03-01'), { cycleLength: 28 }).cycles[0].nextStart),
    due: E.formatISO(E.dueDate(p('2026-03-01'), 28).dueDate)
  };
  process.stdout.write(JSON.stringify(out));`;

test('date maths gives the same calendar answers in every time zone', () => {
  const results = {};
  for (const tz of ZONES) {
    results[tz] = JSON.parse(execFileSync(process.execPath, ['-e', ZONE_SCRIPT], { env: { ...process.env, TZ: tz }, encoding: 'utf8' }));
  }
  // The TZ setting really took effect: naive UTC parsing is a day early in the Americas.
  assert.equal(results['America/Los_Angeles'].naiveDay, 31);
  assert.equal(results['Pacific/Pago_Pago'].naiveDay, 31);
  assert.equal(results['Asia/Kolkata'].naiveDay, 1);
  for (const tz of ZONES) {
    const r = results[tz];
    assert.deepEqual(r.localDay, [2000, 1, 1], tz);
    assert.equal(r.todayKey, '2026-03-08', tz);
    assert.equal(r.lateKey, '2026-12-28', tz);
    assert.deepEqual([r.age.years, r.age.months, r.age.days, r.age.totalDays], [26, 11, 27, 9858], tz);
    assert.deepEqual([r.leapAge.years, r.leapAge.months, r.leapAge.days], [25, 0, 0], tz);
    assert.equal(r.next, '2027-02-28', tz);
    assert.equal(r.dstSpan, 31 + 45, tz);
    assert.equal(r.cycle, '2026-03-29', tz);
    assert.equal(r.due, '2026-12-06', tz);
  }
});

// ── Period, ovulation and due date (womens-health-tracker) ──

test('cycleForecast: next period, ovulation and fertile window', () => {
  const f = LifestyleEngine.cycleForecast(LifestyleEngine.parseDate('2026-08-01'), { cycleLength: 28 });
  const c = f.cycles[0];
  const iso = LifestyleEngine.formatISO;
  assert.equal(iso(c.nextStart), '2026-08-29');
  assert.equal(iso(c.ovulation), '2026-08-15');
  assert.equal(iso(c.fertileStart), '2026-08-10');
  assert.equal(iso(c.fertileEnd), '2026-08-15');
  assert.equal(iso(c.periodEnd), '2026-08-05');
  assert.equal(iso(f.cycles[1].start), '2026-08-29');
  assert.equal(f.cycles.length, 6);
  // 32-day cycle, 12-day luteal phase: ovulation 20 days after the period starts.
  const g = LifestyleEngine.cycleForecast(LifestyleEngine.parseDate('2024-02-01'), { cycleLength: 32, lutealLength: 12 });
  assert.equal(iso(g.cycles[0].ovulation), '2024-02-21');
  assert.equal(iso(g.cycles[0].nextStart), '2024-03-04'); // through 29 Feb 2024
  // Out-of-range input is clamped, not trusted.
  assert.equal(LifestyleEngine.cycleForecast(LifestyleEngine.parseDate('2026-01-01'), { cycleLength: 400 }).cycleLength, 45);
  assert.equal(LifestyleEngine.cycleForecast(null, {}), null);
});

test('a long luteal phase cannot push ovulation (or the fertile window) before the period', () => {
  const p = LifestyleEngine.parseDate, iso = LifestyleEngine.formatISO;
  // 20-day cycle with 18 days typed: ovulation would be on day 3 and the fertile window would
  // start 3 days before the period. At most 12 days fit, so ovulation is on cycle day 9.
  const f = LifestyleEngine.cycleForecast(p('2026-03-01'), { cycleLength: 20, lutealLength: 18 });
  assert.equal(f.lutealLength, 12);
  assert.equal(iso(f.cycles[0].ovulation), '2026-03-09');
  assert.equal(iso(f.cycles[0].fertileStart), '2026-03-04');
  assert.equal(iso(f.cycles[0].nextStart), '2026-03-21');
  assert.equal(iso(LifestyleEngine.dueDate(p('2026-03-01'), 20, 18).conception), '2026-03-09');
  // Normal cycles keep the luteal length as typed.
  assert.equal(LifestyleEngine.cycleForecast(p('2026-03-01'), { cycleLength: 28, lutealLength: 18 }).lutealLength, 18);
  assert.equal(LifestyleEngine.cycleForecast(p('2026-03-01'), { cycleLength: 24, lutealLength: 16 }).lutealLength, 16);
  assert.equal(LifestyleEngine.cycleForecast(p('2026-03-01'), { cycleLength: 21, lutealLength: 'x' }).lutealLength, 13);
  assert.equal(LifestyleEngine.cycleForecast(p('2026-03-01'), { cycleLength: 30, lutealLength: 3 }).lutealLength, 9);
});

test('dueDate follows Naegele\'s rule (LMP + 280 days) and adjusts for cycle length', () => {
  const p = LifestyleEngine.parseDate, iso = LifestyleEngine.formatISO;
  assert.equal(iso(LifestyleEngine.dueDate(p('2023-01-01'), 28).dueDate), '2023-10-08'); // +1 y −3 m +7 d
  assert.equal(iso(LifestyleEngine.dueDate(p('2026-08-01'), 28).dueDate), '2027-05-08');
  assert.equal(iso(LifestyleEngine.dueDate(p('2026-08-01'), 35).dueDate), '2027-05-15');
  assert.equal(iso(LifestyleEngine.dueDate(p('2026-08-01'), 28).conception), '2026-08-15');
});

test('gestationalAge counts weeks + days and the trimester', () => {
  const p = LifestyleEngine.parseDate;
  const due = LifestyleEngine.dueDate(p('2026-08-01'), 28).dueDate;
  const g0 = LifestyleEngine.gestationalAge(due, p('2026-08-01'));
  assert.deepEqual([g0.weeks, g0.extraDays, g0.trimester, g0.daysToGo], [0, 0, 1, 280]);
  const g = LifestyleEngine.gestationalAge(due, p('2026-10-27'));
  assert.deepEqual([g.weeks, g.extraDays, g.trimester], [12, 3, 1]);
  assert.equal(LifestyleEngine.gestationalAge(due, p('2027-01-30')).trimester, 2);
  assert.equal(LifestyleEngine.gestationalAge(due, p('2027-03-01')).trimester, 3);
  assert.equal(LifestyleEngine.gestationalAge(due, p('2026-07-01')), null);
});

// ── Military time (military-time-converter) ──

test('parse24 accepts 1430, 14:30, 24:00 and rejects impossible times', () => {
  const f12 = (s) => LifestyleEngine.format12(LifestyleEngine.parse24(s));
  assert.equal(f12('1430'), '2:30 PM');
  assert.equal(f12('14:30'), '2:30 PM');
  assert.equal(f12('14.30'), '2:30 PM');
  assert.equal(f12('1430 hours'), '2:30 PM');
  assert.equal(f12('0930'), '9:30 AM');
  assert.equal(f12('930'), '9:30 AM');
  assert.equal(f12('0000'), '12:00 AM');
  assert.equal(f12('1200'), '12:00 PM');
  assert.equal(f12('23:59:59'), '11:59:59 PM');
  const end = LifestyleEngine.parse24('24:00');
  assert.ok(end.endOfDay);
  assert.equal(LifestyleEngine.format12(end), '12:00 AM');
  assert.equal(LifestyleEngine.format24(end), '00:00');
  assert.ok(LifestyleEngine.parse24('2400').endOfDay);
  for (const bad of ['2401', '24:30', '25:00', '1460', '12:60', 'abc', '', '1:2']) assert.equal(LifestyleEngine.parse24(bad), null, bad);
});

test('parse12 converts AM/PM times to 24-hour', () => {
  const f24 = (s) => LifestyleEngine.format24(LifestyleEngine.parse12(s));
  assert.equal(f24('2:30 PM'), '14:30');
  assert.equal(f24('2:30pm'), '14:30');
  assert.equal(f24('2.30 p.m.'), '14:30');
  assert.equal(f24('230pm'), '14:30');
  assert.equal(f24('7 am'), '07:00');
  assert.equal(f24('12:00 AM'), '00:00');
  assert.equal(f24('12:30 am'), '00:30');
  assert.equal(f24('12 PM'), '12:00');
  assert.equal(f24('noon'), '12:00');
  assert.equal(f24('midnight'), '00:00');
  assert.equal(LifestyleEngine.format24(LifestyleEngine.parse12('2:30 PM'), false), '1430');
  for (const bad of ['13:00 PM', '0:30 AM', '2:75 PM', '14:30']) assert.equal(LifestyleEngine.parse12(bad), null, bad);
  assert.equal(LifestyleEngine.format24(LifestyleEngine.parseTime('2pm')), '14:00');
  assert.equal(LifestyleEngine.format24(LifestyleEngine.parseTime('1430')), '14:30');
});

test('militarySpoken says the time the military way', () => {
  const say = (s) => LifestyleEngine.militarySpoken(LifestyleEngine.parse24(s));
  assert.equal(say('1430'), 'fourteen thirty hours');
  assert.equal(say('0900'), 'zero nine hundred hours');
  assert.equal(say('1405'), 'fourteen zero five hours');
  assert.equal(say('0000'), 'zero hundred hours');
  assert.equal(say('0030'), 'zero zero thirty hours');
  assert.equal(say('2145'), 'twenty-one forty-five hours');
  assert.equal(say('2400'), 'twenty-four hundred hours');
});

// ── Interval timer (workout-interval-timer) ──

test('formatClock shows minutes and seconds (90 s is 01:30, not 00:90)', () => {
  assert.equal(LifestyleEngine.formatClock(90), '01:30');
  assert.equal(LifestyleEngine.formatClock(30), '00:30');
  assert.equal(LifestyleEngine.formatClock(0), '00:00');
  assert.equal(LifestyleEngine.formatClock(59.9), '00:59');
  assert.equal(LifestyleEngine.formatClock(600), '10:00');
  assert.equal(LifestyleEngine.formatClock(3725), '1:02:05');
  assert.equal(LifestyleEngine.formatClock(-4), '00:00');
});

test('intervalPlan and intervalState follow elapsed time, not ticks', () => {
  const plan = LifestyleEngine.intervalPlan({ work: 30, rest: 15, rounds: 8 });
  assert.equal(plan.total, (8 * 30 + 7 * 15) * 1000);
  assert.equal(plan.phases.length, 15); // no rest after the last round
  const at = (ms) => { const s = LifestyleEngine.intervalState(plan, ms); return [s.type, s.round, s.remainingMs]; };
  assert.deepEqual(at(0), ['work', 1, 30000]);
  assert.deepEqual(at(29999), ['work', 1, 1]);
  assert.deepEqual(at(30000), ['rest', 1, 15000]);
  assert.deepEqual(at(45000), ['work', 2, 30000]);
  assert.deepEqual(at(344999), ['work', 8, 1]);
  assert.ok(LifestyleEngine.intervalState(plan, 345000).done);
  // A tab that slept for 2 minutes jumps straight to the right phase.
  assert.deepEqual(at(120000 + 7000), ['rest', 3, 8000]); // rest 3 runs 120–135 s
  const prep = LifestyleEngine.intervalPlan({ work: 20, rest: 10, rounds: 8, prepare: 10 });
  assert.equal(prep.total, 10000 + 8 * 20000 + 7 * 10000);
  assert.equal(LifestyleEngine.intervalState(prep, 0).type, 'prepare');
  assert.deepEqual(LifestyleEngine.intervalPlan({ work: 'x', rest: -5, rounds: 1e9 }).rounds, 100);
  const one = LifestyleEngine.intervalPlan({ work: 90, rest: 0, rounds: 1 });
  assert.equal(LifestyleEngine.formatClock(LifestyleEngine.intervalState(one, 0).remainingMs / 1000), '01:30');
});
