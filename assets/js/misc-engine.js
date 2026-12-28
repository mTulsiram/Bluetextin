window.MiscEngine = {
  // One shared AudioContext. Browsers start it "suspended" until the page gets a click or key
  // press, so it is resumed here; call this from a user gesture (a button handler) the first time.
  getAudioContext: function() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!this.audioCtx) {
      try { this.audioCtx = new AC(); } catch (e) { return null; }
    }
    // 'suspended' before a click; iOS Safari uses 'interrupted' after a call or the lock screen.
    const st = this.audioCtx.state;
    if (st !== 'running' && st !== 'closed' && typeof this.audioCtx.resume === 'function') {
      try { this.audioCtx.resume().catch(function() {}); } catch (e) { /* ignore */ }
    }
    return this.audioCtx;
  },
  // Plays a short tone now or at an AudioContext time `when`. Returns the oscillator so a
  // scheduled tone can be cancelled with stopTone().
  tone: function(freq, durationSec, when, volume) {
    const ctx = this.getAudioContext();
    if (!ctx) return null;
    try {
      const start = Math.max(ctx.currentTime, when || 0);
      const dur = durationSec || 0.2;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq || 880;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(volume || 0.3, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + dur + 0.02);
      return osc;
    } catch (e) { return null; }
  },
  stopTone: function(osc) {
    if (!osc) return;
    try { osc.stop(); } catch (e) { /* not started or already stopped */ }
    try { osc.disconnect(); } catch (e) { /* ignore */ }
  },
  detectPitch: function(buffer) {
    // Basic Autocorrelation implementation
    let SIZE = buffer.length;
    let sum = 0;
    let r = new Float32Array(SIZE);
    for (let i = 0; i < SIZE; i++) {
      for (let j = 0; j < SIZE - i; j++) {
        r[i] += buffer[j] * buffer[j + i];
      }
    }
    let d = 0;
    while (r[d] > r[d + 1]) d++;
    let maxval = -1, maxpos = -1;
    for (let i = d; i < SIZE; i++) {
      if (r[i] > maxval) {
        maxval = r[i];
        maxpos = i;
      }
    }
    return maxpos;
  },

  // ── Timers ──────────────────────────────────────────────────────────────
  // 90 → "01:30", 3725 → "1:02:05".
  formatClock: function(seconds) {
    const n = Number(seconds);
    const s = Math.max(0, Math.floor(Number.isFinite(n) ? n : 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    const p = function(v) { return String(v).padStart(2, '0'); };
    return (h ? h + ':' + p(m) : p(m)) + ':' + p(sec);
  },
  // Whole minutes for a Pomodoro setting, kept between 1 and 180.
  clampMinutes: function(value, fallback) {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n) || n < 1) return fallback;
    return Math.min(180, n);
  },
  // What comes after `phase` ('focus' | 'short' | 'long') when `completedFocus` focus sessions are
  // done (counting the one that just ended). A long break follows every `longEvery` focus sessions.
  pomodoroNext: function(phase, completedFocus, longEvery) {
    const every = Math.max(1, Math.round(Number(longEvery)) || 4);
    if (phase !== 'focus') return 'focus';
    return completedFocus > 0 && completedFocus % every === 0 ? 'long' : 'short';
  },

  // ── Dice ────────────────────────────────────────────────────────────────
  MAX_DICE: 100,
  MAX_SIDES: 1000,
  // Unbiased whole number from 1 to n. `rng` (optional) returns a 32-bit unsigned integer.
  randomInt: function(n, rng) {
    const sides = Math.floor(n);
    if (!(sides >= 1)) return NaN;
    if (!rng && !this.defaultRng) {
      const c = window.crypto;
      const buf = new Uint32Array(1);
      this.defaultRng = c && c.getRandomValues
        ? function() { c.getRandomValues(buf); return buf[0]; }
        : function() { return Math.floor(Math.random() * 4294967296); };
    }
    const next = rng || this.defaultRng;
    // Reject the top partial range so every face has exactly the same chance.
    const limit = 4294967296 - (4294967296 % sides);
    let x;
    do { x = next(); } while (x >= limit);
    return (x % sides) + 1;
  },
  // "2d6+3", "d20", "4d6-1", "1d100" → { count, sides, modifier } or null.
  parseDiceNotation: function(text) {
    const m = /^\s*(\d*)\s*d\s*(\d+)\s*(?:([+-])\s*(\d+))?\s*$/i.exec(String(text == null ? '' : text));
    if (!m) return null;
    const count = m[1] === '' ? 1 : parseInt(m[1], 10);
    const sides = parseInt(m[2], 10);
    const modifier = m[3] ? (m[3] === '-' ? -1 : 1) * parseInt(m[4], 10) : 0;
    if (count < 1 || count > this.MAX_DICE || sides < 2 || sides > this.MAX_SIDES || Math.abs(modifier) > 100000) return null;
    return { count: count, sides: sides, modifier: modifier };
  },
  clampDiceCount: function(value) {
    const n = Math.floor(Number(value));
    if (!Number.isFinite(n) || n < 1) return 1;
    return Math.min(this.MAX_DICE, n);
  },
  rollDice: function(count, sides, modifier, rng) {
    const c = this.clampDiceCount(count);
    const s = Math.max(2, Math.min(this.MAX_SIDES, Math.floor(Number(sides)) || 6));
    const mod = Math.round(Number(modifier)) || 0;
    const rolls = [];
    for (let i = 0; i < c; i++) rolls.push(this.randomInt(s, rng));
    const sum = rolls.reduce(function(a, b) { return a + b; }, 0);
    return { count: c, sides: s, modifier: mod, rolls: rolls, sum: sum, total: sum + mod, min: c + mod, max: c * s + mod };
  },
  // "3d6+2" style label for a roll.
  diceLabel: function(count, sides, modifier) {
    const mod = Math.round(Number(modifier)) || 0;
    return count + 'd' + sides + (mod > 0 ? '+' + mod : mod < 0 ? String(mod) : '');
  }
};
