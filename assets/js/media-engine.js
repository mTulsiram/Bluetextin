/*
 * media-engine.js - MediaEngine: pure audio/video helpers for the BlueTEXT video & audio tool pages
 * (screen/webcam/voice recorder, tone generator, volume booster). Plain ES2020, no modules, no dependencies.
 * Exposes window.MediaEngine (and module.exports under Node). Nothing here touches the DOM, so it is unit-tested
 * in tests/engines.test.js and tests/media-engine.test.js.
 *
 *   createSilenceBuffer(ctx, seconds) -> AudioBuffer (mono, at least one frame)
 *   dbToGain(db) / gainToDb(gain)
 *   softLimit(x, threshold = 0.8) -> sample bent smoothly towards +-1 above the threshold (never beyond full scale)
 *   writePcm16(channels, int16, from, to, gain = 1, limiter = false) -> {clipped, peak}
 *       frames [from, to) of Float32Array channels -> interleaved Int16Array (index frame * nCh + c), with gain/limiter
 *   createWav(frames, nCh, sampleRate) -> {buffer: ArrayBuffer, pcm: Int16Array}   44-byte header written, PCM zeroed
 *   encodeWav(channels, sampleRate) -> ArrayBuffer   16-bit PCM WAV
 *   detectAudioInfo(bytes) -> {format, sampleRate, channels} | null
 *       Reads the ORIGINAL sample rate from WAV, AIFF, FLAC, MP3/MP2, ADTS AAC, Ogg (Vorbis, Opus) and MP4/M4A headers,
 *       so a page can decode at that rate instead of the browser's default output rate.
 *   toneSamples({frequency, endFrequency, sweep: null|'linear'|'log', waveform: 'sine'|'square'|'sawtooth'|'triangle',
 *       duration (s), sampleRate, amplitude (0..1), fade (s, default 0.01)}) -> Float32Array
 *       Phase-continuous oscillator; square and sawtooth are band-limited with PolyBLEP.
 *   freqToNote(f, a4 = 440) -> {name: 'A4', note: 'A', octave: 4, cents: 0, midi: 69} | null
 *   recorderFormats(kind: 'video'|'audio', isTypeSupported, hasAudio = true) -> [{container, mimeType, ext}]
 *   pickRecorderMime(kind, prefer: 'auto'|'webm'|'mp4'|'ogg', isTypeSupported, hasAudio) -> {container, mimeType, ext} | null
 *   extForMime(mime) -> 'webm'|'mp4'|'m4a'|'ogg'|'wav'|'mkv'
 *   formatClock(ms) -> '0:05', '12:34', '1:02:03'      formatBytes(n) -> '512 B', '1.4 MB'
 *   fixWebmDuration(head: Uint8Array, durationMs) -> Uint8Array | null
 *       MediaRecorder WebM files have no Duration, so players cannot seek them. Give it the first bytes of the file
 *       (64 KB is plenty); it returns the patched head (Duration added to Segment/Info, sizes and SeekHead fixed) or
 *       null when nothing needs or can be changed. Use: new Blob([patched, blob.slice(head.length)]).
 */
(function (root) {
  'use strict';

  function num(x, d) { x = Number(x); return Number.isFinite(x) ? x : (d === undefined ? 0 : d); }
  function clamp(x, lo, hi) { x = num(x, lo); return x < lo ? lo : x > hi ? hi : x; }

  function createSilenceBuffer(ctx, duration) {
    var frames = Math.max(1, Math.ceil(ctx.sampleRate * duration) || 1);
    return ctx.createBuffer(1, frames, ctx.sampleRate);
  }

  // ---------- gain and WAV ----------
  function dbToGain(db) { return Math.pow(10, num(db) / 20); }
  function gainToDb(g) { return g > 0 ? 20 * Math.log10(g) : -Infinity; }

  function softLimit(x, threshold) {
    const t = threshold === undefined ? 0.8 : threshold;
    const a = x < 0 ? -x : x;
    if (a <= t) return x;
    const k = 1 - t;
    const y = t + k * Math.tanh((a - t) / k);
    return x < 0 ? -y : y;
  }

  function writePcm16(channels, out, from, to, gain, limiter) {
    const nCh = channels.length, g = gain === undefined ? 1 : gain;
    let clipped = 0, peak = 0;
    for (let c = 0; c < nCh; c++) {
      const src = channels[c];
      let o = from * nCh + c;
      for (let i = from; i < to; i++, o += nCh) {
        let v = src[i] * g;
        if (limiter) v = softLimit(v);
        if (v > 1) { v = 1; clipped++; } else if (v < -1) { v = -1; clipped++; } else if (v !== v) v = 0;
        const a = v < 0 ? -v : v;
        if (a > peak) peak = a;
        out[o] = v < 0 ? Math.round(v * 32768) : Math.round(v * 32767);
      }
    }
    return { clipped: clipped, peak: peak };
  }

  const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

  function createWav(frames, nCh, sampleRate) {
    frames = Math.max(0, Math.floor(frames)); nCh = Math.max(1, Math.floor(nCh)); sampleRate = Math.round(sampleRate);
    const dataBytes = frames * nCh * 2;
    const buffer = new ArrayBuffer(44 + dataBytes), dv = new DataView(buffer);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); dv.setUint32(4, 36 + dataBytes, true); str(8, 'WAVE');
    str(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, nCh, true);
    dv.setUint32(24, sampleRate, true); dv.setUint32(28, sampleRate * nCh * 2, true);
    dv.setUint16(32, nCh * 2, true); dv.setUint16(34, 16, true);
    str(36, 'data'); dv.setUint32(40, dataBytes, true);
    return { buffer: buffer, pcm: new Int16Array(buffer, 44, frames * nCh) };
  }
  // Int16Array uses the platform byte order; WAV is little-endian. Call once after filling pcm.
  function finishWav(wav) {
    if (!LITTLE_ENDIAN) {
      const b = new Uint8Array(wav.buffer, 44);
      for (let i = 0; i + 1 < b.length; i += 2) { const t = b[i]; b[i] = b[i + 1]; b[i + 1] = t; }
    }
    return wav.buffer;
  }
  function encodeWav(channels, sampleRate) {
    const frames = channels.length ? channels[0].length : 0;
    const wav = createWav(frames, channels.length || 1, sampleRate);
    if (channels.length) writePcm16(channels, wav.pcm, 0, frames, 1, false);
    return finishWav(wav);
  }

  // ---------- original sample rate from file headers ----------
  const u16be = (b, o) => (b[o] << 8) | b[o + 1];
  const u16le = (b, o) => b[o] | (b[o + 1] << 8);
  const u32be = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
  const u32le = (b, o) => b[o] + (b[o + 1] << 8) + (b[o + 2] << 16) + ((b[o + 3] << 24) >>> 0);
  function ascii(b, o, n) { let s = ''; for (let i = 0; i < n && o + i < b.length; i++) s += String.fromCharCode(b[o + i]); return s; }

  const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  const MPEG_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
  const MPEG_KBPS = { // key: (MPEG-1 ? '1' : '2') + layer bits (3 = Layer I, 2 = II, 1 = III)
    '13': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
    '12': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    '11': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
    '23': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
    '22': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
    '21': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  };

  function mpegFrame(b, i) {
    if (i + 4 > b.length || b[i] !== 0xFF || (b[i + 1] & 0xE0) !== 0xE0) return null;
    const ver = (b[i + 1] >> 3) & 3, layer = (b[i + 1] >> 1) & 3, bri = b[i + 2] >> 4, sri = (b[i + 2] >> 2) & 3, pad = (b[i + 2] >> 1) & 1;
    if (ver === 1 || layer === 0 || bri === 0 || bri === 15 || sri === 3) return null;
    const rate = MPEG_RATES[ver][sri], kbps = MPEG_KBPS[(ver === 3 ? '1' : '2') + layer][bri];
    let len;
    if (layer === 3) len = (Math.floor(12000 * kbps / rate) + pad) * 4; // Layer I
    else if (layer === 2 || ver === 3) len = Math.floor(144000 * kbps / rate) + pad; // Layer II, MPEG-1 Layer III
    else len = Math.floor(72000 * kbps / rate) + pad; // MPEG-2/2.5 Layer III
    return { ver: ver, layer: layer, rate: rate, channels: (b[i + 3] >> 6) === 3 ? 1 : 2, len: len };
  }
  function adtsFrame(b, i) {
    if (i + 7 > b.length || b[i] !== 0xFF || (b[i + 1] & 0xF6) !== 0xF0) return null;
    const sfi = (b[i + 2] >> 2) & 15, len = ((b[i + 3] & 3) << 11) | (b[i + 4] << 3) | (b[i + 5] >> 5);
    if (sfi >= AAC_RATES.length || len < 7) return null;
    return { rate: AAC_RATES[sfi], channels: ((b[i + 2] & 1) << 2) | (b[i + 3] >> 6), len: len };
  }
  function id3Skip(b) {
    let p = 0;
    while (p + 10 <= b.length && b[p] === 0x49 && b[p + 1] === 0x44 && b[p + 2] === 0x33) { // "ID3", possibly repeated
      const size = ((b[p + 6] & 127) << 21) | ((b[p + 7] & 127) << 14) | ((b[p + 8] & 127) << 7) | (b[p + 9] & 127);
      p += 10 + size + ((b[p + 5] & 0x10) ? 10 : 0);
    }
    return p;
  }
  function scanMpeg(b, start) {
    const end = Math.min(b.length, start + (1 << 20));
    for (let i = start; i + 4 <= end; i++) {
      if (b[i] !== 0xFF) continue;
      const h = mpegFrame(b, i);
      if (h) {
        const n = mpegFrame(b, i + h.len);
        if ((n && n.ver === h.ver && n.layer === h.layer && n.rate === h.rate) || i + h.len === b.length) {
          return { format: h.layer === 1 ? 'mp3' : h.layer === 2 ? 'mp2' : 'mp1', sampleRate: h.rate, channels: h.channels };
        }
        continue;
      }
      const a = adtsFrame(b, i);
      if (a) {
        const n = adtsFrame(b, i + a.len);
        if ((n && n.rate === a.rate) || i + a.len === b.length) {
          // HE-AAC in ADTS signals half its output rate; decoding at double rate never loses the top band.
          return { format: 'aac', sampleRate: a.rate <= 24000 ? a.rate * 2 : a.rate, channels: a.channels || 2 };
        }
      }
    }
    return null;
  }
  function ext80(b, o) { // IEEE 754 80-bit extended (AIFF sample rate)
    const exp = (((b[o] & 0x7F) << 8) | b[o + 1]) - 16383, hi = u32be(b, o + 2), lo = u32be(b, o + 6);
    if (!hi && !lo) return 0;
    return hi * Math.pow(2, exp - 31) + lo * Math.pow(2, exp - 63);
  }
  function parseAsc(bytes) { // MPEG-4 AudioSpecificConfig
    let pos = 0;
    const bits = (n) => {
      let v = 0;
      for (let k = 0; k < n; k++) {
        const byte = bytes[pos >> 3];
        if (byte === undefined) throw new Error('short');
        v = v * 2 + ((byte >> (7 - (pos & 7))) & 1); pos++;
      }
      return v;
    };
    const aot = () => { const t = bits(5); return t === 31 ? 32 + bits(6) : t; };
    const sf = () => { const i = bits(4); return i === 15 ? bits(24) : (AAC_RATES[i] || 0); };
    const out = { type: 0, rate: 0, ext: 0, channels: 0 };
    try {
      out.type = aot(); out.rate = sf(); out.channels = bits(4);
      if (out.type === 5 || out.type === 29) { out.ext = sf(); return out; }
      if ([1, 2, 3, 4, 6, 7, 17, 19, 20, 21, 22, 23].indexOf(out.type) >= 0 && out.channels) {
        bits(1); // frameLengthFlag
        if (bits(1)) bits(14); // dependsOnCoreCoder
        const extFlag = bits(1);
        if (out.type === 6 || out.type === 20) bits(3);
        if (extFlag) { if (out.type === 22) bits(16); if ([17, 19, 20, 23].indexOf(out.type) >= 0) bits(3); bits(1); }
        if (bytes.length * 8 - pos >= 16 && bits(11) === 0x2B7 && aot() === 5 && bits(1)) out.ext = sf(); // backward-compatible SBR signalling
      }
    } catch (e) { /* truncated config: keep what was read */ }
    return out;
  }
  function esdsRate(b, s, e) {
    let p = s + 4; // version + flags
    const desc = () => { // -> {tag, start, end}
      if (p >= e) return null;
      const tag = b[p++]; let len = 0;
      for (let k = 0; k < 4 && p < e; k++) { const c = b[p++]; len = len * 128 + (c & 127); if (!(c & 128)) break; }
      return { tag: tag, start: p, end: Math.min(e, p + len) };
    };
    const es = desc();
    if (!es || es.tag !== 3) return null;
    p = es.start + 2; const flags = b[p++];
    if (flags & 0x80) p += 2;
    if (flags & 0x40) p += 1 + (b[p] || 0);
    if (flags & 0x20) p += 2;
    const dc = desc();
    if (!dc || dc.tag !== 4) return null;
    p = dc.start + 13;
    const ds = desc();
    if (!ds || ds.tag !== 5) return null;
    return parseAsc(b.subarray(ds.start, ds.end));
  }
  function mp4Info(b) {
    const tracks = [];
    let cur = null;
    const walk = (start, end, depth) => {
      let p = start;
      while (p + 8 <= end && depth < 12) {
        let size = u32be(b, p), hdr = 8;
        const type = ascii(b, p + 4, 4);
        if (size === 1 && p + 16 <= end) { size = u32be(b, p + 8) * 4294967296 + u32be(b, p + 12); hdr = 16; }
        else if (size === 0) size = end - p;
        if (size < hdr) return;
        const ds = p + hdr, de = Math.min(end, p + size);
        if (type === 'trak') { cur = { handler: '', mdhd: 0, entry: 0, channels: 0, codec: '', asc: null }; tracks.push(cur); walk(ds, de, depth + 1); cur = null; }
        else if (type === 'moov' || type === 'mdia' || type === 'minf' || type === 'stbl') walk(ds, de, depth + 1);
        else if (cur && type === 'mdhd' && de - ds >= 24) cur.mdhd = b[ds] === 1 ? u32be(b, ds + 20) : u32be(b, ds + 12);
        else if (cur && type === 'hdlr' && de - ds >= 12) cur.handler = ascii(b, ds + 8, 4);
        else if (cur && type === 'stsd' && de - ds >= 16) {
          const e = ds + 8, esz = Math.min(u32be(b, e), de - e), eEnd = e + esz;
          if (esz >= 36) {
            cur.codec = ascii(b, e + 4, 4);
            cur.channels = u16be(b, e + 24);
            const ver = u16be(b, e + 16);
            cur.entry = ver === 2 && esz >= 56 ? new DataView(b.buffer, b.byteOffset + e + 40, 8).getFloat64(0) : u32be(b, e + 32) / 65536;
            let q = e + 36 + (ver === 1 ? 16 : ver === 2 ? 36 : 0);
            while (q + 8 <= eEnd) {
              const sz = u32be(b, q);
              if (sz < 8) break;
              if (ascii(b, q + 4, 4) === 'esds') cur.asc = esdsRate(b, q + 8, Math.min(eEnd, q + sz));
              q += sz;
            }
          }
        }
        p += size;
      }
    };
    walk(0, b.length, 0);
    const t = tracks.find((x) => x.handler === 'soun') || tracks.find((x) => /^(mp4a|alac|Opus|fLaC|ac-3|ec-3|lpcm|sowt|twos)$/.test(x.codec));
    if (!t) return null;
    if (t.codec === 'Opus') return { format: 'm4a', sampleRate: 48000, channels: t.channels || 2 };
    const ok = (r) => (r >= 4000 && r <= 768000 ? r : 0);
    const rate = Math.max(ok(t.entry), ok(t.mdhd), t.asc ? ok(t.asc.rate) : 0, t.asc ? ok(t.asc.ext) : 0);
    return rate ? { format: 'm4a', sampleRate: Math.round(rate), channels: t.channels || (t.asc && t.asc.channels) || 2 } : null;
  }

  function detectAudioInfo(input) {
    const b = input instanceof Uint8Array ? input : new Uint8Array(input && input.buffer ? input.buffer : input || 0);
    if (b.length < 12) return null;
    const tag = ascii(b, 0, 4);
    if ((tag === 'RIFF' || tag === 'RF64') && ascii(b, 8, 4) === 'WAVE') {
      for (let p = 12; p + 8 <= b.length;) {
        const id = ascii(b, p, 4), size = u32le(b, p + 4);
        if (id === 'fmt ' && p + 16 <= b.length) return { format: 'wav', sampleRate: u32le(b, p + 12), channels: u16le(b, p + 10) };
        p += 8 + size + (size & 1);
      }
      return null;
    }
    if (tag === 'FORM' && /^AIF[FC]$/.test(ascii(b, 8, 4))) {
      for (let p = 12; p + 8 <= b.length;) {
        const id = ascii(b, p, 4), size = u32be(b, p + 4);
        if (id === 'COMM' && p + 26 <= b.length) return { format: 'aiff', sampleRate: Math.round(ext80(b, p + 16)), channels: u16be(b, p + 8) };
        p += 8 + size + (size & 1);
      }
      return null;
    }
    if (tag === 'OggS') {
      const nseg = b[26], pk = 27 + nseg;
      if (b[pk] === 1 && ascii(b, pk + 1, 6) === 'vorbis') return { format: 'ogg', sampleRate: u32le(b, pk + 12), channels: b[pk + 11] };
      if (ascii(b, pk, 8) === 'OpusHead') return { format: 'opus', sampleRate: 48000, channels: b[pk + 9] };
      return null;
    }
    if (ascii(b, 4, 4) === 'ftyp' || ascii(b, 4, 4) === 'moov') return mp4Info(b);
    const start = id3Skip(b);
    if (ascii(b, start, 4) === 'fLaC' && start + 26 <= b.length) {
      const d = start + 8; // STREAMINFO block data
      return { format: 'flac', sampleRate: (b[d + 10] << 12) | (b[d + 11] << 4) | (b[d + 12] >> 4), channels: ((b[d + 12] >> 1) & 7) + 1 };
    }
    return scanMpeg(b, start);
  }

  // ---------- tone generator ----------
  function polyBlep(t, dt) {
    if (dt <= 0) return 0;
    if (t < dt) { t /= dt; return t + t - t * t - 1; }
    if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
    return 0;
  }
  // One oscillator period sample for phase p in [0, 1); dt = frequency / sampleRate. Phases follow Web Audio's
  // OscillatorNode: every shape starts at 0 (sine, sawtooth, triangle) or at the rising edge (square).
  function waveSample(wave, p, dt) {
    switch (wave) {
      case 'square': {
        let v = p < 0.5 ? 1 : -1;
        return v + polyBlep(p, dt) - polyBlep((p + 0.5) % 1, dt);
      }
      case 'sawtooth': {
        const s = (p + 0.5) % 1;
        return 2 * s - 1 - polyBlep(s, dt);
      }
      case 'triangle': return 1 - 4 * Math.abs(((p + 0.25) % 1) - 0.5);
      default: return Math.sin(2 * Math.PI * p);
    }
  }
  function toneSamples(o) {
    o = o || {};
    const sr = Math.round(clamp(o.sampleRate || 44100, 3000, 768000));
    const nyq = sr / 2;
    const n = Math.max(0, Math.round(clamp(o.duration, 0, 3600) * sr));
    const f0 = clamp(o.frequency || 440, 1, nyq);
    const sweep = o.sweep === 'log' || o.sweep === 'linear' ? o.sweep : null;
    const f1 = sweep ? clamp(o.endFrequency || f0, 1, nyq) : f0;
    const amp = clamp(o.amplitude === undefined ? 0.5 : o.amplitude, 0, 1);
    const fade = Math.min(Math.floor(n / 2), Math.round(clamp(o.fade === undefined ? 0.01 : o.fade, 0, 10) * sr));
    const wave = o.waveform || 'sine';
    const out = new Float32Array(n);
    const span = Math.max(1, n - 1), ratio = f1 / f0;
    let p = 0;
    for (let i = 0; i < n; i++) {
      const f = !sweep ? f0 : sweep === 'log' ? f0 * Math.pow(ratio, i / span) : f0 + (f1 - f0) * (i / span);
      const dt = f / sr;
      let g = amp;
      if (fade) { if (i < fade) g *= i / fade; else if (i >= n - fade) g *= (n - 1 - i) / fade; }
      out[i] = waveSample(wave, p, dt) * g;
      p += dt;
      if (p >= 1) p -= Math.floor(p);
    }
    return out;
  }
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  function freqToNote(f, a4) {
    f = num(f); a4 = num(a4, 440) || 440;
    if (!(f > 0)) return null;
    const m = 69 + 12 * Math.log2(f / a4), midi = Math.round(m);
    const note = NOTE_NAMES[((midi % 12) + 12) % 12], octave = Math.floor(midi / 12) - 1;
    return { name: note + octave, note: note, octave: octave, cents: Math.round((m - midi) * 100), midi: midi };
  }

  // ---------- MediaRecorder formats ----------
  const REC = {
    video: {
      webm: [['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp9'], ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp8'], ['video/webm', 'video/webm']],
      mp4: [['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4;codecs=avc1'], ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.640028'],
        ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1.42E01E'], ['video/mp4', 'video/mp4']],
    },
    audio: {
      webm: [['audio/webm;codecs=opus'], ['audio/webm']],
      mp4: [['audio/mp4;codecs=mp4a.40.2'], ['audio/mp4']],
      ogg: [['audio/ogg;codecs=opus'], ['audio/ogg']],
    },
  };
  function extForMime(mime) {
    const m = String(mime || '').toLowerCase();
    if (m.indexOf('audio/mp4') === 0 || m.indexOf('audio/x-m4a') === 0 || m.indexOf('audio/aac') === 0) return 'm4a';
    if (m.indexOf('mp4') >= 0) return 'mp4';
    if (m.indexOf('ogg') >= 0) return 'ogg';
    if (m.indexOf('wav') >= 0) return 'wav';
    if (m.indexOf('matroska') >= 0) return 'mkv';
    return 'webm';
  }
  function recorderFormats(kind, isSupported, hasAudio) {
    const table = REC[kind === 'audio' ? 'audio' : 'video'], out = [];
    const audio = hasAudio !== false;
    const test = (t) => { try { return !!isSupported(t); } catch (e) { return false; } };
    Object.keys(table).forEach((container) => {
      for (const pair of table[container]) {
        const t = audio || pair.length < 2 ? pair[0] : pair[1];
        if (test(t)) { out.push({ container: container, mimeType: t, ext: extForMime(t) }); break; }
      }
    });
    return out;
  }
  function pickRecorderMime(kind, prefer, isSupported, hasAudio) {
    const list = recorderFormats(kind, isSupported, hasAudio);
    if (!list.length) return null;
    return list.find((f) => f.container === prefer) || list[0];
  }
  function formatClock(ms) {
    const s = Math.max(0, Math.floor(num(ms) / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    const pad = (x) => (x < 10 ? '0' : '') + x;
    return h ? h + ':' + pad(m) + ':' + pad(sec) : m + ':' + pad(sec);
  }
  function formatBytes(n) {
    n = Math.max(0, num(n));
    if (n < 1024) return n + ' B';
    const u = ['KB', 'MB', 'GB', 'TB'];
    let i = -1;
    do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
    return (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)) + ' ' + u[i];
  }

  // ---------- WebM (EBML) duration fix ----------
  function readVint(b, p, isId) {
    if (p >= b.length) return null;
    const first = b[p];
    if (!first) return null;
    let len = 1, mask = 0x80;
    while (!(first & mask)) { mask >>= 1; len++; }
    if (len > (isId ? 4 : 8) || p + len > b.length) return null;
    let value = isId ? first : first & (mask - 1), allOnes = (first & (mask - 1)) === mask - 1;
    for (let k = 1; k < len; k++) { value = value * 256 + b[p + k]; if (b[p + k] !== 0xFF) allOnes = false; }
    return { len: len, value: value, unknown: !isId && allOnes };
  }
  function readEl(b, p) {
    const id = readVint(b, p, true);
    if (!id) return null;
    const size = readVint(b, p + id.len, false);
    if (!size) return null;
    const dataStart = p + id.len + size.len;
    return { id: id.value, start: p, idLen: id.len, sizeLen: size.len, size: size.value, unknown: size.unknown,
      dataStart: dataStart, end: size.unknown ? Infinity : dataStart + size.value };
  }
  function vintBytes(value, len) { // EBML size of exactly len bytes, or null when it does not fit
    if (len < 1 || len > 8 || value >= Math.pow(2, 7 * len) - 1) return null;
    const out = new Uint8Array(len);
    let v = value;
    for (let k = len - 1; k >= 0; k--) { out[k] = v % 256; v = Math.floor(v / 256); }
    out[0] |= 0x80 >> (len - 1);
    return out;
  }
  function uintAt(b, p, len) { let v = 0; for (let k = 0; k < len; k++) v = v * 256 + b[p + k]; return v; }
  function putUint(b, p, len, value) { // false when value does not fit in len bytes
    if (value >= Math.pow(2, 8 * len)) return false;
    for (let k = len - 1; k >= 0; k--) { b[p + k] = value % 256; value = Math.floor(value / 256); }
    return true;
  }
  function fixWebmDuration(input, durationMs) {
    const b = input instanceof Uint8Array ? input : new Uint8Array(input || 0);
    if (!(durationMs > 0) || b.length < 16) return null;
    const ebml = readEl(b, 0);
    if (!ebml || ebml.id !== 0x1A45DFA3 || ebml.unknown) return null;
    const seg = readEl(b, ebml.end);
    if (!seg || seg.id !== 0x18538067) return null;
    let info = null, seek = null;
    for (let q = seg.dataStart; q < Math.min(b.length, seg.end);) {
      const el = readEl(b, q);
      if (!el || el.unknown) return null;
      if (el.id === 0x1549A966) { info = el; break; }
      if (el.id === 0x114D9B74) seek = el;
      if (el.id === 0x1F43B675 || el.id === 0x1654AE6B) return null; // Cluster/Tracks before Info: unusual layout
      q = el.end;
    }
    if (!info || info.end > b.length) return null;
    let scale = 1000000, dur = null;
    for (let r = info.dataStart; r < info.end;) {
      const c = readEl(b, r);
      if (!c || c.unknown || c.end > info.end) return null;
      if (c.id === 0x2AD7B1) scale = uintAt(b, c.dataStart, c.size) || 1000000;
      else if (c.id === 0x4489) dur = c;
      r = c.end;
    }
    const value = durationMs * 1e6 / scale;
    if (dur) {
      const dv = new DataView(b.buffer, b.byteOffset + dur.dataStart, dur.size);
      const now = dur.size === 8 ? dv.getFloat64(0) : dur.size === 4 ? dv.getFloat32(0) : NaN;
      if (now > 0 || (dur.size !== 4 && dur.size !== 8)) return null;
      const out = b.slice();
      const ov = new DataView(out.buffer, dur.dataStart, dur.size);
      if (dur.size === 8) ov.setFloat64(0, value); else ov.setFloat32(0, value);
      return out;
    }
    const add = new Uint8Array(11); // Duration element: ID 0x4489, size 8, float64
    add[0] = 0x44; add[1] = 0x89; add[2] = 0x88;
    new DataView(add.buffer).setFloat64(3, value);
    const size = vintBytes(info.size + 11, info.sizeLen) || vintBytes(info.size + 11, 8);
    if (!size) return null;
    const growth = 11 + size.length - info.sizeLen;
    const out = new Uint8Array(b.length + growth);
    let o = 0;
    out.set(b.subarray(0, info.start + info.idLen), o); o += info.start + info.idLen;
    out.set(size, o); o += size.length;
    out.set(b.subarray(info.dataStart, info.end), o); o += info.end - info.dataStart;
    out.set(add, o); o += add.length;
    out.set(b.subarray(info.end), o);
    if (!seg.unknown) { // known Segment size grows too (same width)
      const s = vintBytes(seg.size + growth, seg.sizeLen);
      if (!s) return null;
      out.set(s, seg.start + seg.idLen);
    }
    if (seek && seek.end <= info.start) { // SeekHead positions are relative to the Segment data; entries after Info move
      const infoRel = info.start - seg.dataStart;
      for (let r = seek.dataStart; r < seek.end;) {
        const s = readEl(b, r);
        if (!s || s.unknown) return null;
        if (s.id === 0x4DBB) {
          let target = 0, pos = null;
          for (let t = s.dataStart; t < s.end;) {
            const c = readEl(b, t);
            if (!c || c.unknown) return null;
            if (c.id === 0x53AB) target = uintAt(b, c.dataStart, c.size);
            if (c.id === 0x53AC) pos = c;
            t = c.end;
          }
          if (target === 0x1C53BB6B) return null; // Cues hold their own offsets that cannot be fixed from the head alone
          if (pos) {
            const v = uintAt(b, pos.dataStart, pos.size);
            if (v > infoRel && !putUint(out, pos.dataStart, pos.size, v + growth)) return null;
          }
        }
        r = s.end;
      }
    }
    return out;
  }

  const API = {
    createSilenceBuffer: createSilenceBuffer,
    dbToGain: dbToGain, gainToDb: gainToDb, softLimit: softLimit,
    writePcm16: writePcm16, createWav: createWav, finishWav: finishWav, encodeWav: encodeWav,
    detectAudioInfo: detectAudioInfo, parseAsc: parseAsc,
    toneSamples: toneSamples, waveSample: waveSample, freqToNote: freqToNote,
    recorderFormats: recorderFormats, pickRecorderMime: pickRecorderMime, extForMime: extForMime,
    formatClock: formatClock, formatBytes: formatBytes,
    fixWebmDuration: fixWebmDuration, readEbmlElement: readEl,
  };
  root.MediaEngine = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
