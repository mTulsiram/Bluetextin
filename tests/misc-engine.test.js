const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const window = { crypto: globalThis.crypto };
new Function('window', fs.readFileSync(path.join(__dirname, '../assets/js/misc-engine.js'), 'utf8'))(window);
const MiscEngine = window.MiscEngine;

test('MiscEngine keeps its existing API', () => {
  assert.equal(typeof MiscEngine.getAudioContext, 'function');
  assert.equal(typeof MiscEngine.detectPitch, 'function');
  assert.equal(MiscEngine.getAudioContext(), null); // no Web Audio in Node: no crash
});

test('getAudioContext resumes a suspended or interrupted context, once per call, and reuses it', () => {
  let made = 0, resumes = 0;
  class FakeAC { constructor() { made++; this.state = 'suspended'; } resume() { resumes++; return Promise.resolve(); } }
  const w = { AudioContext: FakeAC };
  new Function('window', fs.readFileSync(path.join(__dirname, '../assets/js/misc-engine.js'), 'utf8'))(w);
  const M = w.MiscEngine;
  const ctx = M.getAudioContext();
  assert.equal(made, 1);
  assert.equal(resumes, 1);
  ctx.state = 'interrupted'; // iOS Safari after a phone call or the lock screen
  assert.equal(M.getAudioContext(), ctx);
  assert.equal(resumes, 2);
  ctx.state = 'running';
  M.getAudioContext();
  ctx.state = 'closed';
  M.getAudioContext();
  assert.equal(resumes, 2);
  assert.equal(made, 1);
});

test('formatClock shows mm:ss (pomodoro display)', () => {
  assert.equal(MiscEngine.formatClock(25 * 60), '25:00');
  assert.equal(MiscEngine.formatClock(90), '01:30');
  assert.equal(MiscEngine.formatClock(59.99), '00:59');
  assert.equal(MiscEngine.formatClock(3600), '1:00:00');
  assert.equal(MiscEngine.formatClock(-1), '00:00');
  assert.equal(MiscEngine.formatClock('x'), '00:00');
});

test('clampMinutes keeps Pomodoro lengths between 1 and 180 minutes', () => {
  assert.equal(MiscEngine.clampMinutes('25', 25), 25);
  assert.equal(MiscEngine.clampMinutes('', 5), 5);
  assert.equal(MiscEngine.clampMinutes(0, 5), 5);
  assert.equal(MiscEngine.clampMinutes(-3, 15), 15);
  assert.equal(MiscEngine.clampMinutes(9999, 25), 180);
  assert.equal(MiscEngine.clampMinutes(2.6, 25), 3);
});

test('pomodoroNext: short breaks, then a long break every 4 focus sessions', () => {
  const seq = [];
  let phase = 'focus', done = 0;
  for (let i = 0; i < 16; i++) {
    seq.push(phase);
    if (phase === 'focus') done++;
    phase = MiscEngine.pomodoroNext(phase, done, 4);
  }
  assert.deepEqual(seq, ['focus', 'short', 'focus', 'short', 'focus', 'short', 'focus', 'long',
    'focus', 'short', 'focus', 'short', 'focus', 'short', 'focus', 'long']);
  assert.equal(MiscEngine.pomodoroNext('focus', 2, 2), 'long');
  assert.equal(MiscEngine.pomodoroNext('focus', 3, 'x'), 'short'); // bad setting falls back to 4
  assert.equal(MiscEngine.pomodoroNext('long', 4, 4), 'focus');
});

test('randomInt is unbiased: values from the top partial range are rejected', () => {
  const values = [4294967295, 4294967292, 0]; // 2^32 - 4 and above are rejected for 6 sides
  let i = 0;
  assert.equal(MiscEngine.randomInt(6, () => values[i++]), 1);
  assert.equal(i, 3);
  // Every face of a d6 comes up equally often over a full cycle of inputs.
  const counts = [0, 0, 0, 0, 0, 0];
  let n = 0;
  for (let k = 0; k < 600; k++) counts[MiscEngine.randomInt(6, () => n++) - 1]++;
  assert.deepEqual(counts, [100, 100, 100, 100, 100, 100]);
  // With the real crypto RNG every result is in range.
  for (let k = 0; k < 1000; k++) {
    const v = MiscEngine.randomInt(20);
    assert.ok(Number.isInteger(v) && v >= 1 && v <= 20);
  }
  assert.ok(Number.isNaN(MiscEngine.randomInt(0)));
});

test('parseDiceNotation reads NdS+M', () => {
  assert.deepEqual(MiscEngine.parseDiceNotation('2d6+3'), { count: 2, sides: 6, modifier: 3 });
  assert.deepEqual(MiscEngine.parseDiceNotation(' d20 '), { count: 1, sides: 20, modifier: 0 });
  assert.deepEqual(MiscEngine.parseDiceNotation('4D6 - 1'), { count: 4, sides: 6, modifier: -1 });
  assert.deepEqual(MiscEngine.parseDiceNotation('1d100'), { count: 1, sides: 100, modifier: 0 });
  for (const bad of ['0d6', '101d6', '2d1', '2d', 'd', 'abc', '', '2d6+', '3d6*2']) assert.equal(MiscEngine.parseDiceNotation(bad), null, bad);
});

test('rollDice enforces the maximum number of dice (no freeze on 1,000,000)', () => {
  assert.equal(MiscEngine.clampDiceCount(1e6), 100);
  assert.equal(MiscEngine.clampDiceCount('abc'), 1);
  assert.equal(MiscEngine.clampDiceCount(-4), 1);
  assert.equal(MiscEngine.clampDiceCount(2.9), 2);
  const big = MiscEngine.rollDice(1e6, 6, 0);
  assert.equal(big.rolls.length, 100);
  let n = 0;
  const r = MiscEngine.rollDice(3, 6, 2, () => n++); // rolls 1, 2, 3
  assert.deepEqual(r.rolls, [1, 2, 3]);
  assert.deepEqual([r.sum, r.total, r.min, r.max], [6, 8, 5, 20]);
  assert.equal(MiscEngine.diceLabel(3, 6, 2), '3d6+2');
  assert.equal(MiscEngine.diceLabel(1, 20, -1), '1d20-1');
  assert.equal(MiscEngine.diceLabel(2, 8, 0), '2d8');
});
