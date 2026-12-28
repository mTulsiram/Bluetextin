window.LifestyleEngine = (function () {
  'use strict';

  function num(v) {
    const n = typeof v === 'number' ? v : parseFloat(v);
    return Number.isFinite(n) ? n : NaN;
  }
  function pad2(n) { return String(n).padStart(2, '0'); }

  // ── Body measurements ─────────────────────────────────────────────────────

  function mifflinStJeor(weight, height, age, gender) {
    if (gender === 'male') {
      return 10 * weight + 6.25 * height - 5 * age + 5;
    }
    return 10 * weight + 6.25 * height - 5 * age - 161;
  }

  function duboisBSA(weight, height) {
    const w = Number(weight);
    const h = Number(height);
    if (isNaN(w) || isNaN(h) || w <= 0 || h <= 0) {
      return 0;
    }
    return 0.007184 * Math.pow(w, 0.425) * Math.pow(h, 0.725);
  }

  function usNavyBodyFat(waist, neck, hip, height, gender) {
    if (gender === 'male') {
      return 86.010 * Math.log10(waist - neck) - 70.041 * Math.log10(height) + 36.76;
    }
    return 163.205 * Math.log10(waist + hip - neck) - 97.684 * Math.log10(height) - 78.387;
  }

  const LB_KG = 0.45359237;
  const IN_CM = 2.54;
  function lbToKg(lb) { return num(lb) * LB_KG; }
  function kgToLb(kg) { return num(kg) / LB_KG; }
  function feetInchesToCm(feet, inches) { return ((num(feet) || 0) * 12 + (num(inches) || 0)) * IN_CM; }

  // Body mass index: kg / m². NaN when an input is missing or out of a human range.
  function bmi(weightKg, heightCm) {
    const w = num(weightKg), h = num(heightCm);
    if (!(w > 0) || !(h > 0) || w > 700 || h < 40 || h > 280) return NaN;
    const m = h / 100;
    return w / (m * m);
  }

  // Adult BMI categories. 'who' = WHO international classification; 'asian' = the lower cut-offs
  // WHO's Western Pacific office (2000) and the Indian consensus (2009) use for Asian adults.
  const BMI_SCHEMES = {
    who: [
      { max: 16, key: 'under', label: 'Underweight (severe thinness)' },
      { max: 17, key: 'under', label: 'Underweight (moderate thinness)' },
      { max: 18.5, key: 'under', label: 'Underweight (mild thinness)' },
      { max: 25, key: 'normal', label: 'Normal weight' },
      { max: 30, key: 'over', label: 'Overweight (pre-obese)' },
      { max: 35, key: 'obese', label: 'Obesity class I' },
      { max: 40, key: 'obese', label: 'Obesity class II' },
      { max: Infinity, key: 'obese', label: 'Obesity class III' }
    ],
    asian: [
      { max: 18.5, key: 'under', label: 'Underweight' },
      { max: 23, key: 'normal', label: 'Normal weight' },
      { max: 25, key: 'over', label: 'Overweight (at risk)' },
      { max: 30, key: 'obese', label: 'Obesity class I' },
      { max: Infinity, key: 'obese', label: 'Obesity class II' }
    ]
  };
  function bmiCategory(value, scheme) {
    const v = num(value);
    if (!Number.isFinite(v) || v <= 0) return null;
    const table = BMI_SCHEMES[scheme] || BMI_SCHEMES.who;
    let lo = 0;
    for (const row of table) {
      if (v < row.max) return { key: row.key, label: row.label, min: lo, max: row.max };
      lo = row.max;
    }
    return null;
  }
  // One decimal place, unless rounding up would cross into the next category (24.98 shows as
  // 24.98, not 25.0, because it is still below the 25 cut-off).
  function formatBmi(value, scheme) {
    const v = num(value);
    if (!Number.isFinite(v)) return '';
    const cat = bmiCategory(v, scheme);
    const same = (text) => { const c = bmiCategory(parseFloat(text), scheme); return !!c && c.label === cat.label; };
    const one = v.toFixed(1);
    if (!cat || same(one)) return one;
    const two = v.toFixed(2);
    return same(two) ? two : (Math.floor(v * 100) / 100).toFixed(2);
  }
  // Weight range (kg) that gives a normal BMI at this height.
  function healthyWeightRange(heightCm, scheme) {
    const h = num(heightCm) / 100;
    if (!(h > 0)) return null;
    const top = scheme === 'asian' ? 22.9 : 24.9;
    return { min: 18.5 * h * h, max: top * h * h };
  }

  const ACTIVITY_FACTORS = { sedentary: 1.2, light: 1.375, moderate: 1.55, active: 1.725, very: 1.9 };
  // Total daily energy expenditure: Mifflin-St Jeor BMR × activity factor.
  function tdee(weightKg, heightCm, age, sex, activity) {
    const w = num(weightKg), h = num(heightCm), a = num(age);
    if (!(w > 0) || !(h > 0) || !(a > 0)) return NaN;
    const factor = typeof activity === 'number' ? activity : ACTIVITY_FACTORS[activity] || ACTIVITY_FACTORS.sedentary;
    return mifflinStJeor(w, h, a, sex) * factor;
  }
  // Calorie targets around maintenance. Targets under the usual unsupervised minimum
  // (1,200 kcal women, 1,500 kcal men) are returned as null so the page never suggests them.
  function calorieTargets(maintenance, sex) {
    const t = num(maintenance);
    if (!(t > 0)) return null;
    const floor = sex === 'male' ? 1500 : 1200;
    const safe = (v) => (v >= floor ? Math.round(v) : null);
    return {
      floor: floor,
      maintain: Math.round(t),
      mildLoss: safe(t - 250),
      loss: safe(t - 500),
      mildGain: Math.round(t + 250),
      gain: Math.round(t + 500)
    };
  }

  // ── Blood alcohol (Widmark) ───────────────────────────────────────────────

  const ETHANOL_G_PER_ML = 0.789;
  const BAC_ELIMINATION = 0.015; // % BAC per hour (average)
  // Grams of pure alcohol in a drink: volume (ml) × strength (% ABV) × density of ethanol.
  function alcoholGrams(volumeMl, abvPercent) {
    const v = num(volumeMl), abv = num(abvPercent);
    if (!(v >= 0) || !(abv >= 0) || abv > 100) return NaN;
    return v * (abv / 100) * ETHANOL_G_PER_ML;
  }
  // Widmark: BAC% = grams / (body weight in grams × r) × 100 − 0.015 × hours, never below 0.
  // r is about 0.68 for men and 0.55 for women.
  function widmarkBAC(grams, weightKg, r, hours) {
    const g = num(grams), w = num(weightKg), rr = num(r), h = num(hours);
    if (!(g >= 0) || !(w > 0) || !(rr > 0)) return NaN;
    const peak = (g / (w * 1000 * rr)) * 100;
    return Math.max(0, peak - BAC_ELIMINATION * (h > 0 ? h : 0));
  }
  function bacDetails(grams, weightKg, r, hours) {
    const peak = widmarkBAC(grams, weightKg, r, 0);
    if (!Number.isFinite(peak)) return null;
    const now = widmarkBAC(grams, weightKg, r, hours);
    return {
      peak: peak,
      now: now,
      perMille: now * 10,
      hoursUntilZero: now / BAC_ELIMINATION,
      hoursFromFirstDrinkToZero: peak / BAC_ELIMINATION
    };
  }
  // Typical effects at a given BAC (%), for information only.
  function bacEffects(bac) {
    const b = num(bac);
    if (!(b >= 0)) return '';
    if (b === 0) return 'No alcohol left by this estimate. Some people still feel effects or have alcohol in their blood.';
    if (b < 0.03) return 'Mild relaxation; judgement can already be affected.';
    if (b < 0.06) return 'Lowered alertness, impaired judgement and slower reactions.';
    if (b < 0.10) return 'Clear loss of coordination, balance and reaction time. Over the driving limit in most countries.';
    if (b < 0.20) return 'Major loss of balance and control; nausea is common.';
    if (b < 0.30) return 'Confusion and memory blackouts are likely. Get help if someone is this drunk.';
    return 'Risk of loss of consciousness, alcohol poisoning and death. This is a medical emergency.';
  }

  // ── Calendar dates (time-zone safe) ───────────────────────────────────────
  // A civil date {y, m, d} (m = 1–12) is never parsed as UTC, so a date picked in an
  // <input type="date"> is the same day in every time zone.

  function isLeapYear(y) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; }
  function daysInMonth(y, m) { return [31, isLeapYear(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]; }
  function parseDate(value) {
    const mt = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})\s*$/.exec(String(value == null ? '' : value));
    if (!mt) return null;
    const y = +mt[1], m = +mt[2], d = +mt[3];
    if (y < 1 || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
    return { y: y, m: m, d: d };
  }
  function fromLocalDate(dt) { return { y: dt.getFullYear(), m: dt.getMonth() + 1, d: dt.getDate() }; }
  function toLocalDate(c) {
    const dt = new Date(2000, 0, 1);
    dt.setFullYear(c.y, c.m - 1, c.d);
    return dt;
  }
  function today(now) { return fromLocalDate(now instanceof Date ? now : new Date()); }
  function dayNumber(c) {
    const t = new Date(0);
    t.setUTCFullYear(c.y, c.m - 1, c.d);
    return Math.round(t.getTime() / 86400000);
  }
  function fromDayNumber(n) {
    const t = new Date(n * 86400000);
    return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
  }
  function addDays(c, n) { return fromDayNumber(dayNumber(c) + n); }
  // Calendar months, clamped to the end of the month: 31 Jan + 1 month = 28 (or 29) Feb.
  function addMonths(c, n) {
    const total = c.y * 12 + (c.m - 1) + n;
    const y = Math.floor(total / 12), m = total - y * 12 + 1;
    return { y: y, m: m, d: Math.min(c.d, daysInMonth(y, m)) };
  }
  function diffDays(a, b) { return dayNumber(b) - dayNumber(a); }
  function formatISO(c) { return String(c.y).padStart(4, '0') + '-' + pad2(c.m) + '-' + pad2(c.d); }
  function weekday(c) { return ((dayNumber(c) % 7) + 7 + 4) % 7; } // 0 = Sunday (1 Jan 1970 was a Thursday)
  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  // "Saturday, 29 August 2026" (or "Sat 29 Aug 2026" when short).
  function formatDate(c, short) {
    if (!c) return '';
    const wd = WEEKDAYS[weekday(c)], mo = MONTHS[c.m - 1];
    return short ? wd.slice(0, 3) + ' ' + c.d + ' ' + mo.slice(0, 3) + ' ' + c.y : wd + ', ' + c.d + ' ' + mo + ' ' + c.y;
  }
  function localDayKey(date) { return formatISO(today(date)); }

  // Age between two civil dates in whole years, months and days. A month (or year) is complete on
  // the same day of the month, or on the last day of a shorter month, so someone born on
  // 29 February completes a year on 28 February in common years and on 29 February in leap years.
  function ageBetween(birth, on) {
    if (!birth || !on || dayNumber(on) < dayNumber(birth)) return null;
    let months = (on.y - birth.y) * 12 + (on.m - birth.m);
    if (dayNumber(addMonths(birth, months)) > dayNumber(on)) months--;
    const anchor = addMonths(birth, months);
    const totalDays = diffDays(birth, on);
    return {
      years: Math.floor(months / 12),
      months: months % 12,
      days: diffDays(anchor, on),
      totalMonths: months,
      totalDays: totalDays,
      totalWeeks: Math.floor(totalDays / 7),
      weekRemainderDays: totalDays % 7
    };
  }
  // The next birthday on or after `on` (same rule as ageBetween: 29 Feb → 28 Feb in common years).
  function nextBirthday(birth, on) {
    if (!birth || !on) return null;
    let y = on.y;
    let date = { y: y, m: birth.m, d: Math.min(birth.d, daysInMonth(y, birth.m)) };
    if (dayNumber(date) < dayNumber(on)) {
      y += 1;
      date = { y: y, m: birth.m, d: Math.min(birth.d, daysInMonth(y, birth.m)) };
    }
    return { date: date, daysUntil: diffDays(on, date), turning: y - birth.y };
  }

  // ── Menstrual cycle, ovulation and due date ───────────────────────────────

  function clampInt(v, lo, hi, dflt) {
    const n = Math.round(num(v));
    if (!Number.isFinite(n)) return dflt;
    return Math.min(hi, Math.max(lo, n));
  }
  // The luteal phase (ovulation to the next period) is usually 9 to 18 days, and it cannot fill a
  // short cycle: ovulation is kept on cycle day 9 or later, so the fertile window never starts
  // before the period it follows (a 20-day cycle allows at most 12 days).
  function lutealFor(cycle, luteal) { return Math.min(clampInt(luteal, 9, 18, 14), cycle - 8); }
  // Estimates from the first day of the last period (LMP). Ovulation is taken as `luteal` days
  // (default 14) before the next period; the fertile window is the 5 days before ovulation plus
  // the day of ovulation. Each cycle in `cycles` starts with a period.
  function cycleForecast(lmp, options) {
    if (!lmp) return null;
    const o = options || {};
    const cycle = clampInt(o.cycleLength, 20, 45, 28);
    const luteal = lutealFor(cycle, o.lutealLength);
    const period = clampInt(o.periodLength, 1, 10, 5);
    const count = clampInt(o.count, 1, 24, 6);
    const cycles = [];
    for (let i = 0; i < count; i++) {
      const start = addDays(lmp, i * cycle);
      const nextStart = addDays(start, cycle);
      const ovulation = addDays(nextStart, -luteal);
      cycles.push({
        start: start,
        periodEnd: addDays(start, period - 1),
        ovulation: ovulation,
        fertileStart: addDays(ovulation, -5),
        fertileEnd: ovulation,
        nextStart: nextStart
      });
    }
    return { cycleLength: cycle, lutealLength: luteal, periodLength: period, cycles: cycles };
  }
  // Due date: ovulation in the LMP cycle + 266 days. For a 28-day cycle with a 14-day luteal phase
  // this is Naegele's rule (LMP + 280 days); longer or shorter cycles move it by the difference.
  function dueDate(lmp, cycleLength, lutealLength) {
    if (!lmp) return null;
    const cycle = clampInt(cycleLength, 20, 45, 28);
    const luteal = lutealFor(cycle, lutealLength);
    const conception = addDays(lmp, cycle - luteal);
    return { dueDate: addDays(conception, 266), conception: conception };
  }
  // Gestational age on `on`, counted the usual way (from the LMP, as if the cycle were 28 days):
  // 280 days before the due date is week 0 day 0.
  function gestationalAge(due, on) {
    if (!due || !on) return null;
    const days = 280 - diffDays(on, due);
    if (days < 0) return null;
    const weeks = Math.floor(days / 7);
    return {
      days: days,
      weeks: weeks,
      extraDays: days % 7,
      trimester: weeks < 14 ? 1 : weeks < 28 ? 2 : 3,
      daysToGo: diffDays(on, due)
    };
  }

  // ── Military (24-hour) time ───────────────────────────────────────────────

  // Accepts 1430, 14:30, 14.30, 14h30, 930, 14, 14:30:15 and an optional "hours"/"hrs" suffix.
  // 24:00 (or 2400) is accepted as midnight at the end of the day.
  function parse24(value) {
    let s = String(value == null ? '' : value).trim().toLowerCase();
    s = s.replace(/\s*(hours|hour|hrs|hr)\.?$/, '').trim();
    const mt = /^(\d{1,2})(?:[:.h]?(\d{2}))?(?:[:.]?(\d{2}))?$/.exec(s);
    if (!mt) return null;
    const h = +mt[1], m = mt[2] ? +mt[2] : 0, sec = mt[3] ? +mt[3] : 0;
    if (m > 59 || sec > 59 || h > 24) return null;
    if (h === 24 && (m || sec)) return null;
    return { h: h % 24, m: m, s: sec, hasSeconds: !!mt[3], endOfDay: h === 24 };
  }
  // Accepts 2:30 PM, 2:30pm, 2.30 p.m., 230pm, 2 PM, 12 noon, noon and midnight.
  function parse12(value) {
    let s = String(value == null ? '' : value).trim().toLowerCase();
    s = s.replace(/\b([ap])\.\s*m\.?/g, '$1m').replace(/\s+/g, ' ');
    if (s === 'noon' || s === '12 noon' || s === 'midday') return { h: 12, m: 0, s: 0, hasSeconds: false };
    if (s === 'midnight' || s === '12 midnight') return { h: 0, m: 0, s: 0, hasSeconds: false };
    const mt = /^(\d{1,2})(?:[:.]?(\d{2}))?(?:[:.](\d{2}))?\s*(am|pm|a|p)$/.exec(s);
    if (!mt) return null;
    let h = +mt[1];
    const m = mt[2] ? +mt[2] : 0, sec = mt[3] ? +mt[3] : 0;
    if (h < 1 || h > 12 || m > 59 || sec > 59) return null;
    const pm = mt[4][0] === 'p';
    if (h === 12) h = pm ? 12 : 0;
    else if (pm) h += 12;
    return { h: h, m: m, s: sec, hasSeconds: !!mt[3] };
  }
  // Either format: anything with AM/PM, noon or midnight is 12-hour, the rest is 24-hour.
  function parseTime(value) {
    const s = String(value == null ? '' : value).trim().toLowerCase();
    if (!s) return null;
    return /[ap]\.?\s*m\b|[0-9]\s*[ap]\.?$|noon|midnight|midday/.test(s) ? parse12(s) : parse24(s);
  }
  function format24(t, withColon) {
    if (!t) return '';
    const base = pad2(t.h) + (withColon === false ? '' : ':') + pad2(t.m);
    return t.hasSeconds ? base + (withColon === false ? '' : ':') + pad2(t.s) : base;
  }
  function format12(t) {
    if (!t) return '';
    const h = t.h % 12 || 12;
    return h + ':' + pad2(t.m) + (t.hasSeconds ? ':' + pad2(t.s) : '') + ' ' + (t.h < 12 ? 'AM' : 'PM');
  }
  const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
    'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty'];
  function words(n) { return n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : ''); }
  // How the time is said aloud: 1430 "fourteen thirty", 0900 "zero nine hundred", 1405 "fourteen zero five".
  function militarySpoken(t) {
    if (!t) return '';
    if (t.endOfDay) return 'twenty-four hundred hours';
    const hour = t.h === 0 ? (t.m === 0 ? 'zero' : 'zero zero') : t.h < 10 ? 'zero ' + ONES[t.h] : words(t.h);
    const minute = t.m === 0 ? 'hundred' : t.m < 10 ? 'zero ' + ONES[t.m] : words(t.m);
    return hour + ' ' + minute + ' hours';
  }

  // ── Interval timer ────────────────────────────────────────────────────────

  // 90 → "01:30", 3725 → "1:02:05". Negative or missing values show 00:00.
  function formatClock(seconds) {
    const s = Math.max(0, Math.floor(num(seconds) || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return (h ? h + ':' + pad2(m) : pad2(m)) + ':' + pad2(sec);
  }
  // A workout as a list of timed phases (ms). Rest is skipped after the last round.
  function intervalPlan(options) {
    const o = options || {};
    const work = clampInt(o.work, 1, 3600, 30) * 1000;
    const rest = clampInt(o.rest, 0, 3600, 15) * 1000;
    const rounds = clampInt(o.rounds, 1, 100, 8);
    const prepare = clampInt(o.prepare, 0, 60, 0) * 1000;
    const phases = [];
    let t = 0;
    const push = (type, round, ms) => { phases.push({ type: type, round: round, start: t, end: t + ms, duration: ms }); t += ms; };
    if (prepare) push('prepare', 0, prepare);
    for (let r = 1; r <= rounds; r++) {
      push('work', r, work);
      if (rest && r < rounds) push('rest', r, rest);
    }
    return { phases: phases, total: t, rounds: rounds, work: work, rest: rest, prepare: prepare };
  }
  // Where the workout is after `elapsedMs` of running time.
  function intervalState(plan, elapsedMs) {
    const e = Math.max(0, num(elapsedMs) || 0);
    if (!plan || !plan.phases.length) return null;
    if (e >= plan.total) {
      const last = plan.phases[plan.phases.length - 1];
      return { done: true, index: plan.phases.length, phase: null, type: 'done', round: last.round, remainingMs: 0, totalRemainingMs: 0 };
    }
    let i = 0;
    while (i < plan.phases.length - 1 && e >= plan.phases[i].end) i++;
    const p = plan.phases[i];
    return { done: false, index: i, phase: p, type: p.type, round: p.round, remainingMs: p.end - e, totalRemainingMs: plan.total - e };
  }

  return {
    // body
    mifflinStJeor: mifflinStJeor,
    duboisBSA: duboisBSA,
    usNavyBodyFat: usNavyBodyFat,
    lbToKg: lbToKg,
    kgToLb: kgToLb,
    feetInchesToCm: feetInchesToCm,
    bmi: bmi,
    bmiCategory: bmiCategory,
    formatBmi: formatBmi,
    healthyWeightRange: healthyWeightRange,
    ACTIVITY_FACTORS: ACTIVITY_FACTORS,
    tdee: tdee,
    calorieTargets: calorieTargets,
    // alcohol
    alcoholGrams: alcoholGrams,
    widmarkBAC: widmarkBAC,
    bacDetails: bacDetails,
    bacEffects: bacEffects,
    // dates
    isLeapYear: isLeapYear,
    daysInMonth: daysInMonth,
    parseDate: parseDate,
    toLocalDate: toLocalDate,
    fromLocalDate: fromLocalDate,
    today: today,
    dayNumber: dayNumber,
    fromDayNumber: fromDayNumber,
    addDays: addDays,
    addMonths: addMonths,
    diffDays: diffDays,
    formatISO: formatISO,
    formatDate: formatDate,
    weekday: weekday,
    localDayKey: localDayKey,
    ageBetween: ageBetween,
    nextBirthday: nextBirthday,
    // cycle
    cycleForecast: cycleForecast,
    dueDate: dueDate,
    gestationalAge: gestationalAge,
    // time
    parse24: parse24,
    parse12: parse12,
    parseTime: parseTime,
    format24: format24,
    format12: format12,
    militarySpoken: militarySpoken,
    formatClock: formatClock,
    intervalPlan: intervalPlan,
    intervalState: intervalState
  };
})();
