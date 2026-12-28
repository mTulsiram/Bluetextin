// Tests for assets/js/media-engine.js (MediaEngine): WAV encoding, gain/limiter, original sample-rate detection,
// tone synthesis, note names, MediaRecorder format choice and the WebM duration fix.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const win = {};
new Function('window', fs.readFileSync(path.join(__dirname, '../assets/js/media-engine.js'), 'utf8'))(win);
const ME = win.MediaEngine;

const concat = (...parts) => { const n = parts.reduce((a, p) => a + p.length, 0); const o = new Uint8Array(n); let i = 0; for (const p of parts) { o.set(p, i); i += p.length; } return o; };
const bytes = (...xs) => new Uint8Array(xs.flat());
const ascii = (s) => Array.from(s, (c) => c.charCodeAt(0));
const be32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const le32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];

test('dbToGain / gainToDb are inverse; +6 dB is about x2', () => {
  assert.equal(ME.dbToGain(0), 1);
  assert.ok(Math.abs(ME.dbToGain(6) - 1.9953) < 1e-4);
  assert.ok(Math.abs(ME.dbToGain(-20) - 0.1) < 1e-12);
  assert.ok(Math.abs(ME.gainToDb(ME.dbToGain(-13.5)) + 13.5) < 1e-9);
  assert.equal(ME.gainToDb(0), -Infinity);
});

test('softLimit: transparent below the threshold, never exceeds full scale', () => {
  assert.equal(ME.softLimit(0.5), 0.5);
  assert.equal(ME.softLimit(-0.8), -0.8);
  for (const x of [0.9, 1, 2, 10, 1000]) {
    const y = ME.softLimit(x);
    assert.ok(y > 0.8 && y <= 1, `${x} -> ${y}`);
    assert.equal(ME.softLimit(-x), -y);
  }
  assert.ok(ME.softLimit(1) < 1 && ME.softLimit(1.2) > ME.softLimit(1)); // monotonic, below 1 for realistic overs
});

test('writePcm16: gain, clipping count, peak and interleaving', () => {
  const L = new Float32Array([0, 0.5, -0.5, 0.9]), R = new Float32Array([1, -1, 0.25, 0]);
  const out = new Int16Array(8);
  const r = ME.writePcm16([L, R], out, 0, 4, 2, false);
  assert.deepEqual(Array.from(out), [0, 32767, 32767, -32768, -32768, 16384, 32767, 0]);
  assert.equal(r.clipped, 3); // 0.9*2, 1*2 and -1*2; exactly +-1.0 is not clipped
  assert.equal(r.peak, 1);
  const lim = ME.writePcm16([L, R], new Int16Array(8), 0, 4, 2, true);
  assert.equal(lim.clipped, 0);
  assert.ok(lim.peak < 1 && lim.peak > 0.9);
  // a frame range only touches its frames
  const part = new Int16Array(8);
  ME.writePcm16([L, R], part, 2, 3, 1, false);
  assert.deepEqual(Array.from(part), [0, 0, 0, 0, -16384, 8192, 0, 0]);
});

test('encodeWav writes a valid 16-bit PCM header and little-endian samples', () => {
  const buf = ME.encodeWav([new Float32Array([0, 1, -1, 0.5]), new Float32Array([0.25, 0, 0, -0.25])], 22050);
  const dv = new DataView(buf);
  const s = (o) => String.fromCharCode(...new Uint8Array(buf, o, 4));
  assert.equal(buf.byteLength, 44 + 4 * 2 * 2);
  assert.equal(s(0), 'RIFF'); assert.equal(dv.getUint32(4, true), 36 + 16); assert.equal(s(8), 'WAVE');
  assert.equal(s(12), 'fmt '); assert.equal(dv.getUint16(20, true), 1); assert.equal(dv.getUint16(22, true), 2);
  assert.equal(dv.getUint32(24, true), 22050); assert.equal(dv.getUint32(28, true), 22050 * 4);
  assert.equal(dv.getUint16(32, true), 4); assert.equal(dv.getUint16(34, true), 16);
  assert.equal(s(36), 'data'); assert.equal(dv.getUint32(40, true), 16);
  const samples = []; for (let i = 0; i < 8; i++) samples.push(dv.getInt16(44 + i * 2, true));
  assert.deepEqual(samples, [0, 8192, 32767, 0, -32768, 0, 16384, -8192]);
  assert.deepEqual(ME.detectAudioInfo(new Uint8Array(buf)), { format: 'wav', sampleRate: 22050, channels: 2 });
});

// --- original sample rate detection ---
function mp3Frame(b1, b2, b3, len) { const f = new Uint8Array(len); f.set([0xFF, b1, b2, b3]); return f; }

test('detectAudioInfo: MP3 (MPEG-1 and MPEG-2 Layer III), behind an ID3v2 tag', () => {
  // MPEG-1 L3 (0xFB), 128 kbps (9), 44.1 kHz (0): frame = 144000*128/44100 = 417 bytes
  const f = mp3Frame(0xFB, 0x90, 0x44, 417);
  assert.deepEqual(ME.detectAudioInfo(concat(f, f, f)), { format: 'mp3', sampleRate: 44100, channels: 2 });
  // 48 kHz (sri 1), mono (channel mode 3): 144000*128/48000 = 384
  const g = mp3Frame(0xFB, 0x94, 0xC4, 384);
  assert.deepEqual(ME.detectAudioInfo(concat(g, g)), { format: 'mp3', sampleRate: 48000, channels: 1 });
  // MPEG-2 L3 (0xF3), 64 kbps (index 8 = 64), 22.05 kHz: 72000*64/22050 = 208 bytes
  const h = mp3Frame(0xF3, 0x80, 0x44, 208);
  assert.deepEqual(ME.detectAudioInfo(concat(h, h)), { format: 'mp3', sampleRate: 22050, channels: 2 });
  // ID3v2.3 tag of 300 bytes (syncsafe size 0x02 0x2C), plus a false sync inside the tag body
  const id3 = new Uint8Array(310); id3.set([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0x02, 0x2C]); id3.set([0xFF, 0xFB, 0x90], 50);
  assert.equal(ME.detectAudioInfo(concat(id3, f, f)).sampleRate, 44100);
  // a lone sync word followed by garbage is not accepted
  assert.equal(ME.detectAudioInfo(concat(new Uint8Array([0xFF, 0xFB, 0x90, 0x44]), new Uint8Array(600))), null);
});

test('detectAudioInfo: WAV, AIFF (80-bit rate), FLAC, Ogg Vorbis and Opus', () => {
  const wav = bytes(ascii('RIFF'), le32(100), ascii('WAVE'), ascii('LIST'), le32(3), [0, 0, 0, 0], ascii('fmt '), le32(16), [1, 0, 1, 0], le32(8000), le32(16000), [2, 0, 16, 0]);
  assert.deepEqual(ME.detectAudioInfo(wav), { format: 'wav', sampleRate: 8000, channels: 1 }); // odd chunk is padded
  // AIFF COMM: 2 channels, 0 frames, 16 bit, 44100 = 0x400E AC44 0000...
  const aiff = bytes(ascii('FORM'), be32(46), ascii('AIFF'), ascii('COMM'), be32(18), [0, 2], be32(0), [0, 16], [0x40, 0x0E, 0xAC, 0x44, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(ME.detectAudioInfo(aiff), { format: 'aiff', sampleRate: 44100, channels: 2 });
  // FLAC STREAMINFO: 96000 Hz = 0x17700 -> 20 bits 0001 0111 0111 0000 0000, 2 channels (001), 24 bit
  const si = new Uint8Array(34); si[10] = 0x17; si[11] = 0x70;
  si[12] = (0x0 << 4) | (1 << 1) | 1; // low nibble of the rate = 0, channels - 1 = 1, top bit of bits-per-sample
  const flac = concat(bytes(ascii('fLaC'), [0x80, 0, 0, 34]), si);
  assert.deepEqual(ME.detectAudioInfo(flac), { format: 'flac', sampleRate: 96000, channels: 2 });
  const oggHead = (packet) => concat(bytes(ascii('OggS'), [0, 2], new Array(20).fill(0), [1, packet.length]), packet);
  const vorbis = bytes([1], ascii('vorbis'), le32(0), [1], le32(32000), le32(0), le32(64000), le32(0), [0xB8, 1]);
  assert.deepEqual(ME.detectAudioInfo(oggHead(vorbis)), { format: 'ogg', sampleRate: 32000, channels: 1 });
  const opus = bytes(ascii('OpusHead'), [1, 2, 0x38, 1], le32(44100), [0, 0, 0]);
  assert.deepEqual(ME.detectAudioInfo(oggHead(opus)), { format: 'opus', sampleRate: 48000, channels: 2 }); // Opus always decodes at 48 kHz
});

function box(type, ...payload) { const body = concat(...payload.map((p) => (p instanceof Uint8Array ? p : bytes(p)))); return concat(bytes(be32(8 + body.length), ascii(type)), body); }
function audioTrak({ rate, mdhd, asc, handler = 'soun' }) {
  const esds = box('esds', [0, 0, 0, 0], [3, 23 + asc.length, 0, 1, 0], [4, 15 + asc.length, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [5, asc.length], asc);
  const mp4a = box('mp4a', new Array(6).fill(0), [0, 1], new Array(8).fill(0), [0, 2, 0, 16, 0, 0, 0, 0], be32(rate * 65536 >>> 0), esds);
  const stsd = box('stsd', [0, 0, 0, 0], be32(1), mp4a);
  const mdhdBox = box('mdhd', [0, 0, 0, 0], be32(0), be32(0), be32(mdhd), be32(0), [0, 0, 0, 0]);
  const hdlr = box('hdlr', [0, 0, 0, 0], be32(0), ascii(handler), new Array(12).fill(0), [0]);
  return box('trak', box('mdia', mdhdBox, hdlr, box('minf', box('stbl', stsd))));
}
function m4a(opts, ...more) { return concat(box('ftyp', ascii('M4A '), be32(0)), box('moov', ...more, audioTrak(opts)), box('mdat', [1, 2, 3])); }

test('detectAudioInfo: M4A / MP4 audio (AAC-LC, explicit HE-AAC, mdhd timescale)', () => {
  // AAC-LC 44.1 kHz stereo: AOT 2 (00010), SFI 4 (0100), ch 2 (0010), GASpecificConfig 000 -> 0x12 0x10
  assert.deepEqual(ME.detectAudioInfo(m4a({ rate: 44100, mdhd: 44100, asc: [0x12, 0x10] })), { format: 'm4a', sampleRate: 44100, channels: 2 });
  // AAC-LC 24 kHz with backward-compatible SBR signalling (0x2B7, AOT 5, sbr=1, ext SFI 3 = 48 kHz): output 48 kHz
  assert.equal(ME.detectAudioInfo(m4a({ rate: 24000, mdhd: 24000, asc: [0x13, 0x10, 0x56, 0xE5, 0x98] })).sampleRate, 48000);
  // plain AAC-LC 22.05 kHz stays 22.05 kHz
  assert.equal(ME.detectAudioInfo(m4a({ rate: 22050, mdhd: 22050, asc: [0x13, 0x90] })).sampleRate, 22050);
  // hierarchical HE-AAC (AOT 5): 00101 0111(22050) 0010 ext 0100(44100) -> 0x2B 0x92 0x00
  assert.deepEqual(ME.parseAsc(new Uint8Array([0x2B, 0x92, 0x00])), { type: 5, rate: 22050, ext: 44100, channels: 2 });
  assert.equal(ME.detectAudioInfo(m4a({ rate: 22050, mdhd: 22050, asc: [0x2B, 0x92, 0x00] })).sampleRate, 44100);
  // in an MP4 video the sound track is used, not the video track's 90 kHz timescale
  const video = box('trak', box('mdia', box('mdhd', [0, 0, 0, 0], be32(0), be32(0), be32(90000), be32(0), [0, 0, 0, 0]), box('hdlr', [0, 0, 0, 0], be32(0), ascii('vide'), new Array(13).fill(0))));
  assert.equal(ME.detectAudioInfo(m4a({ rate: 48000, mdhd: 48000, asc: [0x11, 0x90] }, video)).sampleRate, 48000);
});

test('detectAudioInfo: ADTS AAC and unknown data', () => {
  // ADTS: FF F1, profile LC (01), SFI 3 (48 kHz), channel 2, frame length 20
  const fr = new Uint8Array(20); fr.set([0xFF, 0xF1, 0x4C, 0x80, 0x02, 0x9F, 0xFC]);
  assert.deepEqual(ME.detectAudioInfo(concat(fr, fr)), { format: 'aac', sampleRate: 48000, channels: 2 });
  assert.equal(ME.detectAudioInfo(new Uint8Array(100)), null);
  assert.equal(ME.detectAudioInfo(new Uint8Array(3)), null);
  assert.equal(ME.detectAudioInfo(bytes(ascii('RIFF'), le32(4), ascii('WAVE'))), null);
});

// --- tone generator ---
function risingZeroCrossings(x, from = 0, to = x.length) { let n = 0; for (let i = Math.max(1, from); i < to; i++) if (x[i - 1] < 0 && x[i] >= 0) n++; return n; }

test('toneSamples: exact length, frequency and amplitude for every waveform', () => {
  for (const waveform of ['sine', 'square', 'sawtooth', 'triangle']) {
    const x = ME.toneSamples({ frequency: 1000, duration: 1, sampleRate: 48000, amplitude: 0.5, waveform, fade: 0 });
    assert.equal(x.length, 48000);
    const zc = risingZeroCrossings(x);
    assert.ok(Math.abs(zc - 1000) <= 1, `${waveform}: ${zc} cycles`);
    let peak = 0, sq = 0; for (const v of x) { peak = Math.max(peak, Math.abs(v)); sq += v * v; }
    const rms = Math.sqrt(sq / x.length);
    const want = { sine: 0.5 / Math.SQRT2, square: 0.5, sawtooth: 0.5 / Math.sqrt(3), triangle: 0.5 / Math.sqrt(3) }[waveform];
    assert.ok(Math.abs(rms - want) < 0.02, `${waveform} rms ${rms} vs ${want}`);
    assert.ok(peak <= 0.5 * 1.2, `${waveform} peak ${peak}`); // PolyBLEP overshoot stays small
  }
  const s = ME.toneSamples({ frequency: 440, duration: 0.5, sampleRate: 44100, amplitude: 1, fade: 0 });
  assert.ok(Math.abs(s[25] - Math.sin(2 * Math.PI * 440 * 25 / 44100)) < 1e-6); // starts at phase 0 like OscillatorNode
});

test('toneSamples: fades, sweeps and clamping', () => {
  const x = ME.toneSamples({ frequency: 100, duration: 1, sampleRate: 8000, amplitude: 1, fade: 0.1 });
  assert.equal(x[0], 0); assert.ok(Math.abs(x[x.length - 1]) < 1e-9);
  assert.ok(Math.abs(x[x.length - 400]) <= 0.5 + 1e-6);
  // linear sweep 100 -> 1100 Hz over 2 s: average 600 Hz -> ~1200 cycles; first 0.1 s averages 125 Hz, last 0.1 s 1075 Hz
  const sw = ME.toneSamples({ frequency: 100, endFrequency: 1100, sweep: 'linear', duration: 2, sampleRate: 44100, fade: 0 });
  assert.ok(Math.abs(risingZeroCrossings(sw) - 1200) <= 2);
  assert.ok(Math.abs(risingZeroCrossings(sw, 0, 4410) - 12.5) <= 1);
  assert.ok(Math.abs(risingZeroCrossings(sw, sw.length - 4410) - 107.5) <= 1);
  // log sweep 20 Hz -> 20 kHz: cycles = f0*T*(k-1)/ln k
  const lg = ME.toneSamples({ frequency: 20, endFrequency: 20000, sweep: 'log', duration: 1, sampleRate: 48000, fade: 0 });
  const want = 20 * (1000 - 1) / Math.log(1000);
  assert.ok(Math.abs(risingZeroCrossings(lg) - want) / want < 0.01, `${risingZeroCrossings(lg)} vs ${want}`);
  // frequency above Nyquist is clamped, duration and amplitude are clamped
  assert.equal(ME.toneSamples({ frequency: 30000, duration: 0.01, sampleRate: 8000 }).length, 80);
  assert.equal(ME.toneSamples({ frequency: 440, duration: -1 }).length, 0);
  assert.ok(Math.max(...ME.toneSamples({ frequency: 440, duration: 0.1, amplitude: 7, fade: 0 })) <= 1.0001);
});

test('freqToNote: A4, middle C, cents and edge cases', () => {
  assert.deepEqual(ME.freqToNote(440), { name: 'A4', note: 'A', octave: 4, cents: 0, midi: 69 });
  assert.equal(ME.freqToNote(261.63).name, 'C4');
  assert.equal(ME.freqToNote(261.63).cents, 0);
  assert.equal(ME.freqToNote(27.5).name, 'A0');
  assert.equal(ME.freqToNote(450).name, 'A4'); assert.equal(ME.freqToNote(450).cents, 39);
  assert.equal(ME.freqToNote(432, 432).name, 'A4');
  assert.equal(ME.freqToNote(0), null); assert.equal(ME.freqToNote(-5), null);
});

// --- recorder helpers ---
test('pickRecorderMime / recorderFormats follow what the browser supports', () => {
  const chrome = (t) => /^video\/webm(;codecs=(vp9|vp8)(,opus)?)?$/.test(t) || /^video\/mp4;codecs=avc1(,mp4a\.40\.2)?$/.test(t) || /^audio\/webm(;codecs=opus)?$/.test(t);
  const safari = (t) => t === 'video/mp4' || t === 'audio/mp4' || t === 'audio/mp4;codecs=mp4a.40.2';
  assert.deepEqual(ME.pickRecorderMime('video', 'auto', chrome), { container: 'webm', mimeType: 'video/webm;codecs=vp9,opus', ext: 'webm' });
  assert.deepEqual(ME.pickRecorderMime('video', 'mp4', chrome), { container: 'mp4', mimeType: 'video/mp4;codecs=avc1,mp4a.40.2', ext: 'mp4' });
  assert.equal(ME.pickRecorderMime('video', 'auto', chrome, false).mimeType, 'video/webm;codecs=vp9');
  assert.deepEqual(ME.pickRecorderMime('video', 'webm', safari), { container: 'mp4', mimeType: 'video/mp4', ext: 'mp4' });
  assert.deepEqual(ME.pickRecorderMime('audio', 'auto', safari), { container: 'mp4', mimeType: 'audio/mp4;codecs=mp4a.40.2', ext: 'm4a' });
  assert.equal(ME.pickRecorderMime('audio', 'auto', chrome).mimeType, 'audio/webm;codecs=opus');
  assert.equal(ME.pickRecorderMime('video', 'auto', () => false), null);
  assert.equal(ME.pickRecorderMime('video', 'auto', () => { throw new Error('x'); }), null);
  assert.deepEqual(ME.recorderFormats('video', chrome).map((f) => f.container), ['webm', 'mp4']);
  assert.equal(ME.extForMime('audio/ogg;codecs=opus'), 'ogg');
  assert.equal(ME.extForMime('video/x-matroska;codecs=avc1'), 'mkv');
  assert.equal(ME.extForMime(''), 'webm');
});

test('formatClock and formatBytes', () => {
  assert.equal(ME.formatClock(0), '0:00');
  assert.equal(ME.formatClock(5999), '0:05');
  assert.equal(ME.formatClock(754000), '12:34');
  assert.equal(ME.formatClock(3723000), '1:02:03');
  assert.equal(ME.formatClock(-5), '0:00');
  assert.equal(ME.formatBytes(512), '512 B');
  assert.equal(ME.formatBytes(1536), '1.50 KB');
  assert.equal(ME.formatBytes(1468006), '1.40 MB');
  assert.equal(ME.formatBytes(250 * 1048576), '250 MB');
});

// --- WebM duration fix ---
const id = (...b) => bytes(b);
function vint8(n) { const o = new Uint8Array(8); let v = n; for (let k = 7; k > 0; k--) { o[k] = v % 256; v = Math.floor(v / 256); } o[0] = 0x01; return o; }
function ebml(idBytes, data, sizeBytes) { return concat(idBytes, sizeBytes || (data.length < 127 ? bytes([0x80 | data.length]) : vint8(data.length)), data); }
const UNKNOWN = bytes([0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]);
const EBML_HEAD = ebml(id(0x1A, 0x45, 0xDF, 0xA3), ebml(id(0x42, 0x82), bytes(ascii('webm'))));
const INFO = ebml(id(0x15, 0x49, 0xA9, 0x66), concat(ebml(id(0x2A, 0xD7, 0xB1), bytes([0x0F, 0x42, 0x40])), ebml(id(0x4D, 0x80), bytes(ascii('Chrome')))));
const TRACKS = ebml(id(0x16, 0x54, 0xAE, 0x6B), bytes(ascii('tracks-payload')));
const CLUSTER = concat(id(0x1F, 0x43, 0xB6, 0x75), UNKNOWN, bytes(ascii('cluster-data-goes-on')));

function readDuration(buf) {
  const seg = ME.readEbmlElement(buf, ME.readEbmlElement(buf, 0).end);
  for (let p = seg.dataStart; p < buf.length;) {
    const el = ME.readEbmlElement(buf, p);
    if (el.id === 0x1549A966) {
      for (let q = el.dataStart; q < el.end;) {
        const c = ME.readEbmlElement(buf, q);
        if (c.id === 0x4489) return { value: new DataView(buf.buffer, buf.byteOffset + c.dataStart, c.size).getFloat64(0), info: el, seg };
        q = c.end;
      }
      return null;
    }
    p = el.end;
  }
  return null;
}

test('fixWebmDuration adds Duration to a MediaRecorder-style file (unknown-size Segment)', () => {
  const file = concat(EBML_HEAD, concat(id(0x18, 0x53, 0x80, 0x67), UNKNOWN), INFO, TRACKS, CLUSTER);
  assert.equal(readDuration(file), null);
  const out = ME.fixWebmDuration(file, 12345.5);
  assert.ok(out instanceof Uint8Array);
  const d = readDuration(out);
  assert.equal(d.value, 12345.5); // TimecodeScale 1 ms
  assert.equal(out.length, file.length + 11);
  // everything after Info is byte-identical
  assert.deepEqual(Array.from(out.subarray(out.length - TRACKS.length - CLUSTER.length)), Array.from(concat(TRACKS, CLUSTER)));
  // already fixed -> nothing to do
  assert.equal(ME.fixWebmDuration(out, 999), null);
  assert.equal(ME.fixWebmDuration(file, 0), null);
  assert.equal(ME.fixWebmDuration(bytes(ascii('not a webm file at all')), 1000), null);
});

test('fixWebmDuration updates a known Segment size, SeekHead positions and a zero Duration', () => {
  // SeekHead -> Tracks; positions are relative to the Segment data start
  const seekFor = (pos) => ebml(id(0x11, 0x4D, 0x9B, 0x74), ebml(id(0x4D, 0xBB), concat(ebml(id(0x53, 0xAB), id(0x16, 0x54, 0xAE, 0x6B)), ebml(id(0x53, 0xAC), bytes([0, 0, pos >> 8, pos & 255])))));
  const seekLen = seekFor(0).length;
  const body = concat(seekFor(seekLen + INFO.length), INFO, TRACKS, ebml(id(0x1F, 0x43, 0xB6, 0x75), bytes([1, 2, 3])));
  const file = concat(EBML_HEAD, ebml(id(0x18, 0x53, 0x80, 0x67), body, vint8(body.length)));
  const out = ME.fixWebmDuration(file, 2000);
  const d = readDuration(out);
  assert.equal(d.value, 2000);
  assert.equal(d.seg.size, body.length + 11);
  assert.equal(d.seg.end, out.length);
  // the SeekHead now points at Tracks again
  const seek = ME.readEbmlElement(out, d.seg.dataStart), entry = ME.readEbmlElement(out, seek.dataStart);
  const sid = ME.readEbmlElement(out, entry.dataStart), spos = ME.readEbmlElement(out, sid.end);
  const pos = new DataView(out.buffer, spos.dataStart, 4).getUint32(0);
  assert.equal(ME.readEbmlElement(out, d.seg.dataStart + pos).id, 0x1654AE6B);
  // an existing Duration of 0 is overwritten in place, other scales respected (TimecodeScale 1e3 -> microseconds)
  const info0 = ebml(id(0x15, 0x49, 0xA9, 0x66), concat(ebml(id(0x2A, 0xD7, 0xB1), bytes([0x03, 0xE8])), ebml(id(0x44, 0x89), new Uint8Array(8))));
  const f0 = concat(EBML_HEAD, concat(id(0x18, 0x53, 0x80, 0x67), UNKNOWN), info0, TRACKS);
  const o0 = ME.fixWebmDuration(f0, 1.5);
  assert.equal(o0.length, f0.length);
  assert.equal(readDuration(o0).value, 1500);
  // a SeekHead entry for Cues cannot be fixed from the head alone
  const cuesSeek = ebml(id(0x11, 0x4D, 0x9B, 0x74), ebml(id(0x4D, 0xBB), concat(ebml(id(0x53, 0xAB), id(0x1C, 0x53, 0xBB, 0x6B)), ebml(id(0x53, 0xAC), bytes([0, 0, 1, 0])))));
  assert.equal(ME.fixWebmDuration(concat(EBML_HEAD, concat(id(0x18, 0x53, 0x80, 0x67), UNKNOWN), cuesSeek, INFO, TRACKS), 1000), null);
});
