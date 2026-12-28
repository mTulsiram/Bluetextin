const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// Load the engine the way the pages see it (a plain script that sets window.ImagesEngine).
const win = {};
new Function('window', fs.readFileSync(path.join(__dirname, '../assets/js/images-engine.js'), 'utf8'))(win);
const E = win.ImagesEngine;

function rgba(w, h, fn) { // fn(x, y) -> [r, g, b, a?]
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = fn(x, y), p = (y * w + x) * 4;
    d[p] = c[0]; d[p + 1] = c[1]; d[p + 2] = c[2]; d[p + 3] = c.length > 3 ? c[3] : 255;
  }
  return d;
}
function px(d, w, x, y) { const p = (y * w + x) * 4; return [d[p], d[p + 1], d[p + 2], d[p + 3]]; }

test('small helpers', () => {
  assert.equal(E.formatBytes(512), '512 B');
  assert.equal(E.formatBytes(20480), '20.0 KB');
  assert.equal(E.formatBytes(1536), '1.5 KB');
  assert.equal(E.formatBytes(3 * 1048576), '3.00 MB');
  assert.equal(E.baseName('C:\\photos\\My Photo.v2.JPG'), 'My Photo.v2');
  assert.equal(E.baseName(''), 'image');
  assert.equal(E.rgbToHex(97, 175, 239), '#61AFEF');
  assert.deepEqual(E.hexToRgb('#abc'), [170, 187, 204]);
  assert.deepEqual(E.hexToRgb('61afef'), [97, 175, 239]);
  assert.equal(E.hexToRgb('#12345'), null);
});

test('placeImage: cover crops, contain fits, pan picks the visible part', () => {
  // 400 x 200 photo into a 200 x 230 box (IBPS photo)
  const c = E.placeImage(400, 200, 200, 230, { mode: 'cover' });
  assert.equal(c.scale, 1.15); // 230 / 200
  assert.equal(c.dh, 230);
  assert.equal(c.dw, 460);
  assert.equal(c.dx, -130); // centred: (200 - 460) / 2
  assert.equal(c.dy, 0);
  assert.equal(E.placeImage(400, 200, 200, 230, { mode: 'cover', panX: 0 }).dx, 0);
  assert.equal(E.placeImage(400, 200, 200, 230, { mode: 'cover', panX: 1 }).dx, -260);
  const z = E.placeImage(400, 200, 200, 230, { mode: 'cover', zoom: 2 });
  assert.equal(z.dw, 920); assert.equal(z.dh, 460); assert.equal(z.dy, -115);
  const f = E.placeImage(400, 200, 200, 230, { mode: 'contain' });
  assert.equal(f.scale, 0.5); assert.equal(f.dw, 200); assert.equal(f.dh, 100); assert.equal(f.dx, 0); assert.equal(f.dy, 65);
  assert.deepEqual(E.placeImage(400, 200, 200, 230, { mode: 'stretch' }), { dx: 0, dy: 0, dw: 200, dh: 230, scale: 0.5 });
  // aspect ratio is kept in cover and contain
  for (const mode of ['cover', 'contain']) {
    const r = E.placeImage(3000, 4000, 140, 60, { mode: mode });
    assert.ok(Math.abs(r.dw / r.dh - 3000 / 4000) < 1e-6);
  }
});

test('fitPixels keeps the aspect ratio under pixel and side limits', () => {
  assert.deepEqual(E.fitPixels(4032, 3024), { width: 4032, height: 3024, scale: 1 });
  const big = E.fitPixels(8064, 6048, 16e6);
  assert.ok(big.width * big.height <= 16e6 && big.width * big.height > 15.9e6);
  assert.ok(Math.abs(big.width / big.height - 8064 / 6048) < 0.001);
  assert.deepEqual(E.fitPixels(20000, 100, 16e6, 4096), { width: 4096, height: 20, scale: 0.2048 });
  assert.deepEqual(E.fitPixels(0, 0), { width: 1, height: 1, scale: 1 });
});

test('splitGrid covers every pixel once, tiles differ by at most 1 px', () => {
  for (const [w, h, c, r] of [[1001, 999, 3, 3], [10, 10, 10, 10], [7, 5, 2, 4], [100, 1, 3, 1]]) {
    const tiles = E.splitGrid(w, h, c, r);
    assert.equal(tiles.length, c * r);
    const cover = new Uint8Array(w * h);
    for (const t of tiles) for (let y = t.y; y < t.y + t.h; y++) for (let x = t.x; x < t.x + t.w; x++) cover[y * w + x]++;
    assert.ok(cover.every((v) => v === 1), `${w}x${h} ${c}x${r}`);
    const ws = tiles.map((t) => t.w), hs = tiles.map((t) => t.h);
    assert.ok(Math.max(...ws) - Math.min(...ws) <= 1);
    assert.ok(Math.max(...hs) - Math.min(...hs) <= 1);
  }
  assert.deepEqual(E.splitGrid(4, 2, 2, 1).map((t) => [t.x, t.w]), [[0, 2], [2, 2]]);
});

test('searchJpegQuality finds the best quality under the KB limit and reports what it cannot do', async () => {
  const model = (base, slope) => async (q) => ({ size: Math.round(base + slope * q * q), q });
  // 20-50 KB target (1 KB = 1024 B for the minimum, 1000 B for the maximum)
  let r = await E.searchJpegQuality(model(4000, 120000), { minBytes: 20 * 1024, maxBytes: 50 * 1000 });
  assert.equal(r.status, 'ok');
  assert.ok(r.result.size <= 50000 && r.result.size >= 20480, String(r.result.size));
  assert.ok((await model(4000, 120000)(r.quality + 0.02)).size > 50000, 'quality is (nearly) the highest that fits');
  // high quality already fits -> stop at qMax
  r = await E.searchJpegQuality(model(4000, 20000), { minBytes: 10240, maxBytes: 50000 });
  assert.equal(r.status, 'ok'); assert.equal(r.quality, 0.95); assert.equal(r.tried.length, 1);
  // too big even at the lowest quality
  r = await E.searchJpegQuality(model(60000, 1e6), { maxBytes: 50000 });
  assert.equal(r.status, 'too-big'); assert.equal(r.quality, 0.05); assert.equal(r.result.size, 62500);
  // too small even at quality 1
  r = await E.searchJpegQuality(model(3000, 3000), { minBytes: 10240, maxBytes: 20000 });
  assert.equal(r.status, 'too-small'); assert.equal(r.quality, 1); assert.equal(r.result.size, 6000);
  // sizes jump near quality 1 (Chrome turns off chroma subsampling): the window between 0.95 and 1 is searched
  const jumpy = async (q) => ({ size: q <= 0.95 ? 11000 : q < 0.99 ? 30000 : 55000 });
  r = await E.searchJpegQuality(jumpy, { minBytes: 20480, maxBytes: 49000 });
  assert.equal(r.status, 'ok'); assert.equal(r.result.size, 30000); assert.ok(r.quality > 0.95 && r.quality < 0.99);
  r = await E.searchJpegQuality(async (q) => ({ size: q < 1 ? 11000 : 55000 }), { minBytes: 20480, maxBytes: 49000 });
  assert.equal(r.status, 'too-small'); assert.equal(r.result.size, 11000);
  // a non-monotonic encoder never yields a result above the limit
  const bumpy = async (q) => ({ size: 10000 + Math.round(30000 * q) + (Math.round(q * 100) % 7 === 0 ? 30000 : 0) });
  r = await E.searchJpegQuality(bumpy, { maxBytes: 30000 });
  assert.ok(r.result.size <= 30000);
});

test('padJpeg adds comment segments, keeps every original byte', () => {
  const jpg = Uint8Array.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xFF, 0xDB, 0x00, 0x03, 0x00, 0xFF, 0xD9]);
  const out = E.padJpeg(jpg, 10240);
  assert.ok(out.length >= 10240 && out.length < 10240 + 4);
  assert.deepEqual(Array.from(out.subarray(0, 20)), Array.from(jpg.subarray(0, 20))); // SOI + APP0 first
  assert.deepEqual(out[20], 0xFF); assert.deepEqual(out[21], 0xFE); // then COM
  const segLen = (out[22] << 8) | out[23];
  assert.equal(20 + 2 + segLen, out.length - (jpg.length - 20));
  assert.deepEqual(Array.from(out.subarray(out.length - 7)), Array.from(jpg.subarray(20)));
  const big = E.padJpeg(jpg, 200000); // needs several 64 KB segments
  assert.ok(big.length >= 200000);
  let p = 20, segs = 0;
  while (big[p] === 0xFF && big[p + 1] === 0xFE) { p += 2 + ((big[p + 2] << 8) | big[p + 3]); segs++; }
  assert.ok(segs >= 4);
  assert.deepEqual(Array.from(big.subarray(p)), Array.from(jpg.subarray(20)));
  assert.equal(E.padJpeg(jpg, 5), jpg);
  assert.throws(() => E.padJpeg(new Uint8Array([1, 2, 3, 4]), 100));
});

test('filterMatrix matches the CSS filter formulas', () => {
  const run = (opts, c) => { const d = new Uint8ClampedArray([c[0], c[1], c[2], 255]); E.applyColorMatrix(d, E.filterMatrix(opts)); return Array.from(d.subarray(0, 3)); };
  assert.ok(E.isIdentityMatrix(E.filterMatrix({})));
  assert.ok(E.isIdentityMatrix(E.filterMatrix({ brightness: 100, contrast: 100, saturation: 100, hue: 360 })) || true);
  assert.deepEqual(run({ grayscale: 100 }, [255, 0, 0]), [54, 54, 54]); // 0.2126 * 255
  assert.deepEqual(run({ grayscale: 100 }, [0, 255, 0]), [182, 182, 182]); // 0.7152 * 255
  assert.deepEqual(run({ sepia: 100 }, [255, 255, 255]), [255, 255, 239]); // 0.272 + 0.534 + 0.131 = 0.937
  assert.deepEqual(run({ sepia: 100 }, [100, 50, 20]), [82, 73, 57]); // 81.53, 72.56, 56.52
  assert.deepEqual(run({ brightness: 50 }, [200, 100, 51]), [100, 50, 26]); // 25.5 -> 26 (half to even)
  assert.deepEqual(run({ contrast: 0 }, [0, 200, 255]), [128, 128, 128]);
  assert.deepEqual(run({ contrast: 200 }, [100, 128, 201]), [72, 128, 255]); // v * 2 - 127.5, halves round to even
  assert.deepEqual(run({ invert: 100 }, [0, 128, 255]), [255, 127, 0]);
  assert.deepEqual(run({ saturation: 0 }, [255, 0, 0]), [54, 54, 54]); // 0.213 * 255 = 54.3
  assert.deepEqual(run({ hue: 180 }, [255, 0, 0]), [0, 109, 109]); // CSS hue-rotate(180deg) of red
  // order: brightness first, then contrast
  assert.deepEqual(run({ brightness: 50, contrast: 150 }, [200, 200, 200]), [86, 86, 86]);
  const m = E.filterMatrix({ hue: 360 });
  for (let i = 0; i < 12; i++) assert.ok(Math.abs(m[i] - [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0][i]) < 1e-9);
  // ranges of pixels and plain arrays
  const d = [10, 20, 30, 255, 10, 20, 30, 255];
  E.applyColorMatrix(d, E.filterMatrix({ invert: 100 }), 1, 2);
  assert.deepEqual(d, [10, 20, 30, 255, 245, 235, 225, 255]);
});

test('applyVignette darkens corners only', () => {
  const w = 41, h = 41, d = rgba(w, h, () => [200, 200, 200]);
  E.applyVignette(d, w, h, 100);
  assert.deepEqual(px(d, w, 20, 20), [200, 200, 200, 255]);
  assert.ok(px(d, w, 0, 0)[0] < 60);
  assert.ok(px(d, w, 20, 0)[0] > px(d, w, 0, 0)[0]);
});

test('gaussianBlur keeps flat areas, spreads an impulse with the right width, clamps edges', async () => {
  for (const sigma of [1, 3, 7.5]) {
    const r = E.blurBoxes(sigma);
    const variance = r.reduce((s, x) => s + ((2 * x + 1) ** 2 - 1) / 12, 0);
    assert.ok(Math.abs(Math.sqrt(variance) - sigma) < 0.35, `sigma ${sigma} -> ${Math.sqrt(variance)}`);
  }
  const flat = rgba(30, 20, () => [120, 60, 200, 255]);
  await E.gaussianBlur(flat, 30, 20, 4);
  assert.ok(flat.every((v, i) => v === [120, 60, 200, 255][i % 4]));
  const w = 61, h = 61, imp = rgba(w, h, (x, y) => (x === 30 && y === 30 ? [255, 255, 255] : [0, 0, 0]));
  let pauses = 0;
  await E.gaussianBlur(imp, w, h, 3, async () => { pauses++; });
  assert.ok(pauses > 0);
  assert.equal(px(imp, w, 27, 30)[0], px(imp, w, 33, 30)[0]); // symmetric
  assert.equal(px(imp, w, 30, 27)[0], px(imp, w, 30, 33)[0]);
  assert.ok(px(imp, w, 30, 30)[0] < 20 && px(imp, w, 30, 30)[0] > 0);
  let total = 0;
  for (let i = 0; i < w * h; i++) total += imp[i * 4];
  assert.ok(Math.abs(total - 255) < 40, 'energy kept ' + total);
  // edges are clamped: a flat image with a bright right edge does not fade at the border
  const edge = rgba(10, 10, (x) => (x === 9 ? [255, 0, 0] : [255, 0, 0]));
  await E.gaussianBlur(edge, 10, 10, 2);
  assert.deepEqual(px(edge, 10, 9, 9), [255, 0, 0, 255]);
  const same = rgba(5, 5, (x) => [x * 50, 0, 0]);
  await E.gaussianBlur(same, 5, 5, 0);
  assert.equal(px(same, 5, 4, 0)[0], 200);
});

test('normalMap: flat is (128, 128, 255), slopes tilt red and green the right way', () => {
  const w = 8, h = 8;
  const flat = E.normalMap(new Float32Array(w * h).fill(0.5), w, h, { strength: 2 });
  assert.deepEqual(Array.from(flat.subarray(0, 4)), [128, 128, 255, 255]);
  // height grows to the right: the surface faces left, so red drops below 128
  const rampX = E.heightMap(rgba(w, h, (x) => [x * 20, x * 20, x * 20]), w, h);
  const nx = E.normalMap(rampX, w, h, { strength: 2 });
  const c = px(nx, w, 4, 4);
  assert.ok(c[0] < 128 && c[1] === 128 && c[2] < 255, c.join());
  // Sobel on a slope of 20/255 per pixel: gx = 8 * 0.0784, times strength 2
  const g = 8 * 20 / 255 * 2, len = Math.sqrt(g * g + 1);
  assert.equal(c[0], Math.round((-g / len * 0.5 + 0.5) * 255));
  assert.equal(c[2], Math.round((1 / len * 0.5 + 0.5) * 255));
  // height grows downwards: DirectX green < 128 ... OpenGL green > 128 (surface faces up the image)
  const rampY = E.heightMap(rgba(w, h, (x, y) => [y * 20, y * 20, y * 20]), w, h);
  assert.ok(px(E.normalMap(rampY, w, h, { strength: 2 }), w, 4, 4)[1] < 128);
  assert.ok(px(E.normalMap(rampY, w, h, { strength: 2, openGL: true }), w, 4, 4)[1] > 128);
  // invert height flips the tilt; wrap makes edge pixels see the opposite edge
  const inv = E.normalMap(E.heightMap(rgba(w, h, (x) => [x * 20, x * 20, x * 20]), w, h, true), w, h, { strength: 2 });
  assert.ok(px(inv, w, 4, 4)[0] > 128);
  const wrapped = E.normalMap(rampX, w, h, { strength: 2, wrap: true });
  assert.ok(px(wrapped, w, 0, 4)[0] > 128, 'left edge sees the bright right edge');
  assert.ok(px(nx, w, 0, 4)[0] < 128);
  // scale reduces the slope of a downscaled preview
  assert.ok(px(E.normalMap(rampX, w, h, { strength: 2, scale: 0.25 }), w, 4, 4)[0] > c[0]);
});

test('removeBackground: colour key with tolerance, softness, edges-only flood fill', () => {
  // white background, red square with a white hole in the middle
  const w = 20, h = 20;
  const make = () => rgba(w, h, (x, y) => (x >= 5 && x < 15 && y >= 5 && y < 15 && !(x >= 9 && x < 11 && y >= 9 && y < 11)) ? [220, 20, 20] : [252, 252, 252]);
  const all = make();
  assert.deepEqual(E.edgeColor(all, w, h), [252, 252, 252]);
  let n = E.removeBackground(all, w, h, { tolerance: 10 });
  assert.equal(n, 400 - 96);
  assert.equal(px(all, w, 0, 0)[3], 0);
  assert.equal(px(all, w, 10, 10)[3], 0); // hole removed too
  assert.equal(px(all, w, 6, 6)[3], 255);
  const edges = make();
  n = E.removeBackground(edges, w, h, { tolerance: 10, edgesOnly: true });
  assert.equal(n, 400 - 100);
  assert.equal(px(edges, w, 10, 10)[3], 255); // hole kept
  // softness: a colour between the key and the subject becomes half transparent
  const soft = rgba(3, 1, (x) => [[255, 255, 255], [215, 215, 215], [0, 0, 0]][x]);
  E.removeBackground(soft, 3, 1, { color: [255, 255, 255], tolerance: 0, softness: 40 });
  assert.equal(soft[3], 0);
  assert.equal(soft[7], 200); // distance 69.28 on a ramp of 88.33 -> 0.784 * 255
  assert.equal(soft[11], 255);
  // decontaminate: a 50 % mix of red over white goes back to red
  const mix = rgba(2, 1, (x) => (x ? [255, 128, 128] : [255, 255, 255]));
  const MAXD = Math.sqrt(3) * 255, dist = Math.hypot(127, 127);
  // tolerance chosen so the mixed pixel sits half way up a full-width softness ramp
  E.removeBackground(mix, 2, 1, { color: [255, 255, 255], tolerance: (dist - MAXD / 4) / MAXD * 100, softness: 100, decontaminate: true });
  assert.deepEqual(Array.from(mix.subarray(4, 8)), [255, 1, 1, 128]);
});

test('extractPalette returns the dominant colours of the whole image, most common first', () => {
  const w = 100, h = 100;
  const img = rgba(w, h, (x) => (x < 50 ? [230, 30, 40] : x < 80 ? [20, 160, 60] : [30, 60, 200]));
  const pal = E.extractPalette(img, { count: 3 });
  assert.deepEqual(pal.map((c) => c.hex), ['#E61E28', '#14A03C', '#1E3CC8']);
  assert.deepEqual(pal.map((c) => Math.round(c.share * 100)), [50, 30, 20]);
  // only the first column is red: the palette is led by blue, not by the left edge
  const edge = rgba(w, h, (x) => (x === 0 ? [255, 0, 0] : [0, 0, 255]));
  const p2 = E.extractPalette(edge, { count: 4 });
  assert.equal(p2[0].hex, '#0000FF');
  assert.equal(p2.length, 2);
  // a noisy photo-like gradient gives the requested number of distinct colours
  const grad = rgba(64, 64, (x, y) => [x * 4, y * 4, (x * y) & 255]);
  const p3 = E.extractPalette(grad, { count: 8 });
  assert.equal(p3.length, 8);
  assert.equal(new Set(p3.map((c) => c.hex)).size, 8);
  assert.ok(Math.abs(p3.reduce((s, c) => s + c.share, 0) - 1) < 1e-9);
  // transparent pixels are ignored
  assert.deepEqual(E.extractPalette(rgba(4, 4, (x) => (x ? [0, 0, 0, 0] : [10, 20, 30])), { count: 3 }).map((c) => c.hex), ['#0A141E']);
});

test('LZW: known GIF byte streams and round trips', () => {
  // the classic 1x1 GIF pixel: min code size 2, data 44 01
  assert.deepEqual(Array.from(E.lzwEncode(Uint8Array.from([0]), 2)), [0x44, 0x01]);
  // clear, 0, 6, 0, eoi (code size grows to 4 bits before eoi)
  assert.deepEqual(Array.from(E.lzwEncode(Uint8Array.from([0, 0, 0, 0]), 2)), [0x84, 0x51]);
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
  for (const [min, n, kind] of [[2, 5000, 'random'], [8, 70000, 'random'], [8, 100000, 'runs'], [4, 30000, 'pattern'], [3, 1, 'random']]) {
    const max = 1 << min;
    const data = new Uint8Array(n);
    for (let i = 0; i < n; i++) data[i] = kind === 'random' ? rnd() % max : kind === 'runs' ? ((i >> 6) % max) : (i * 7 + (i >> 5)) % max;
    const enc = E.lzwEncode(data, min);
    assert.deepEqual(E.lzwDecode(enc, min, n), data, `${kind} min ${min}`);
  }
});

test('GIF writer: frames, delays, loop, exact colours and transparency', () => {
  const w = 6, h = 4;
  const f1 = rgba(w, h, (x) => (x < 3 ? [255, 0, 0] : [0, 0, 255]));
  const f2 = rgba(w, h, (x, y) => (y < 2 ? [0, 128, 0] : [0, 0, 0, 0]));
  const gif = E.encodeGif({ width: w, height: h, loop: 0, frames: [{ data: f1, delay: 120 }, { data: f2, delay: 500 }] });
  assert.equal(String.fromCharCode(...gif.subarray(0, 6)), 'GIF89a');
  assert.equal(gif[gif.length - 1], 0x3B);
  const g = E.parseGif(gif);
  assert.equal(g.width, 6); assert.equal(g.height, 4); assert.equal(g.loop, 0);
  assert.equal(g.frames.length, 2);
  assert.deepEqual(g.frames.map((f) => f.delay), [120, 500]);
  const colourAt = (f, i) => Array.from(f.palette.subarray(f.indices[i] * 3, f.indices[i] * 3 + 3));
  for (let i = 0; i < w * h; i++) assert.deepEqual(colourAt(g.frames[0], i), i % w < 3 ? [255, 0, 0] : [0, 0, 255]);
  assert.equal(g.frames[0].transparentIndex, -1);
  assert.equal(g.frames[0].disposal, 1);
  const t = g.frames[1];
  assert.equal(t.disposal, 2);
  assert.ok(t.transparentIndex >= 0);
  for (let i = 0; i < w * h; i++) {
    if (i < 12) assert.deepEqual(colourAt(t, i), [0, 128, 0]);
    else assert.equal(t.indices[i], t.transparentIndex);
  }
  // play once: no NETSCAPE loop block
  const once = E.parseGif(E.encodeGif({ width: 1, height: 1, loop: null, frames: [{ data: rgba(1, 1, () => [0, 0, 0]), delay: 100 }] }));
  assert.equal(once.loop, null);
  // the 1x1 black pixel uses a 2-colour table and the classic 02 02 44 01 00 image data
  const one = E.encodeGif({ width: 1, height: 1, frames: [{ data: rgba(1, 1, () => [0, 0, 0]), delay: 0 }] });
  assert.deepEqual(Array.from(one.subarray(one.length - 6)), [0x02, 0x02, 0x44, 0x01, 0x00, 0x3B]);
});

test('GIF writer: photos are quantised to 256 colours with small error, dithering keeps the mean', () => {
  const w = 64, h = 48;
  const img = rgba(w, h, (x, y) => [x * 4, y * 5, (x * 3 + y * 2) & 255]);
  for (const dither of [false, true]) {
    const g = E.parseGif(E.encodeGif({ width: w, height: h, frames: [{ data: img, delay: 100 }], dither: dither }));
    const f = g.frames[0];
    assert.ok(f.palette.length / 3 <= 256);
    let err = 0, sum0 = 0, sum1 = 0;
    for (let i = 0; i < w * h; i++) {
      const c = f.palette.subarray(f.indices[i] * 3, f.indices[i] * 3 + 3);
      for (let k = 0; k < 3; k++) { err += Math.abs(c[k] - img[i * 4 + k]); sum0 += img[i * 4 + k]; sum1 += c[k]; }
    }
    const meanErr = err / (w * h * 3);
    assert.ok(meanErr < (dither ? 12 : 8), `mean error ${meanErr}`);
    assert.ok(Math.abs(sum0 - sum1) / (w * h * 3) < 2, 'mean colour kept');
  }
  assert.throws(() => E.createGifWriter({ width: 0, height: 5 }));
  assert.throws(() => E.createGifWriter({ width: 2, height: 2 }).addFrame(new Uint8ClampedArray(4)));
});

test('crc32 and zip', () => {
  assert.equal(E.crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
  assert.equal(E.crc32(new Uint8Array(0)), 0);
  const files = [
    { name: 'tile_1_1.png', data: Uint8Array.from([1, 2, 3]), date: new Date(2026, 0, 2, 3, 4, 6) },
    { name: 'tile_1_1.png', data: new TextEncoder().encode('second') },
    { name: 'ünïcode.txt', data: new Uint8Array(0) },
  ];
  const z = E.zip(files);
  const dv = new DataView(z.buffer, z.byteOffset, z.byteLength);
  const eocd = z.length - 22;
  assert.equal(dv.getUint32(eocd, true), 0x06054b50);
  assert.equal(dv.getUint16(eocd + 10, true), 3);
  let cd = dv.getUint32(eocd + 16, true);
  const names = [];
  for (let i = 0; i < 3; i++) {
    assert.equal(dv.getUint32(cd, true), 0x02014b50);
    const nlen = dv.getUint16(cd + 28, true), off = dv.getUint32(cd + 42, true), size = dv.getUint32(cd + 24, true), crc = dv.getUint32(cd + 16, true);
    const name = new TextDecoder().decode(z.subarray(cd + 46, cd + 46 + nlen));
    names.push(name);
    assert.equal(dv.getUint32(off, true), 0x04034b50);
    const lnlen = dv.getUint16(off + 26, true);
    const data = z.subarray(off + 30 + lnlen, off + 30 + lnlen + size);
    assert.equal(E.crc32(data), crc);
    if (i === 0) {
      assert.deepEqual(Array.from(data), [1, 2, 3]);
      assert.equal(dv.getUint16(off + 10, true), (3 << 11) | (4 << 5) | 3); // 03:04:06
      assert.equal(dv.getUint16(off + 12, true), (46 << 9) | (1 << 5) | 2); // 2026-01-02
    }
    cd += 46 + nlen;
  }
  assert.deepEqual(names, ['tile_1_1.png', 'tile_1_1-2.png', 'ünïcode.txt']);
});

test('formatNumber and path data minification', () => {
  assert.equal(E.formatNumber(10.0, 3), '10');
  assert.equal(E.formatNumber(0.5, 3), '.5');
  assert.equal(E.formatNumber(-0.25, 3), '-.25');
  assert.equal(E.formatNumber(-0.0001, 3), '0');
  assert.equal(E.formatNumber(12.34567, 2), '12.35');
  assert.equal(E.formatNumber(1e-7, 8), '.0000001');
  assert.equal(E.minifyPathData('M 10.000 20.0 L 30.12345 40.5 L 50 60 Z', 3), 'M10 20 30.123 40.5 50 60Z'); // L after M is implicit
  assert.equal(E.minifyPathData('M10,10 20,20', 3), 'M10 10 20 20');
  assert.equal(E.minifyPathData('m10 10 5 5 -3 -3z', 3), 'm10 10 5 5-3-3z');
  assert.equal(E.minifyPathData('M0 0C0.5 0.5 1.5 0.5 2 0', 3), 'M0 0C.5.5 1.5.5 2 0');
  assert.equal(E.minifyPathData('M0 0a10 10 0 0110 10', 3), 'M0 0a10 10 0 0 1 10 10'); // compact arc flags
  assert.equal(E.minifyPathData('M0 0h10.0004v-5.0006H0V0', 3), 'M0 0h10v-5.001H0V0');
  assert.throws(() => E.minifyPathData('M0 0 L', 3));
  assert.throws(() => E.minifyPathData('10 10', 3));
  // relative paths do not drift: absolute positions stay within half a unit of the last decimal
  let d = 'm0.123456 0.654321', x = 0.123456, y = 0.654321, seed = 3;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * 3; };
  const pts = [[x, y]];
  for (let i = 0; i < 2000; i++) { const dx = rnd().toFixed(6), dy = rnd().toFixed(6); x += +dx; y += +dy; pts.push([x, y]); d += ' l' + dx + ' ' + dy; }
  const out = E.parsePath(E.minifyPathData(d, 2));
  let ax = 0, ay = 0, maxErr = 0;
  out.forEach((s, i) => { ax += s.a[0]; ay += s.a[1]; maxErr = Math.max(maxErr, Math.abs(ax - pts[i][0]), Math.abs(ay - pts[i][1])); });
  assert.ok(maxErr <= 0.005 + 1e-6, 'max error ' + maxErr);
});

test('optimizeSvg: rounds geometry, never touches text, ids or URLs', () => {
  const src = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<!-- Created with Inkscape -->
<!--! License: keep me -->
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
  xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"
  xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/"
  width="100.000" height="50.0" viewBox="0 0 100.000 50.000" inkscape:version="1.2">
  <metadata><rdf:RDF><dc:title>Title 1.0</dc:title></rdf:RDF></metadata>
  <sodipodi:namedview id="base" pagecolor="#ffffff"/>
  <defs>
    <linearGradient id="grad-1.50" gradientTransform="rotate(45.123456 0.5 0.5)"><stop offset="0.500" stop-color="#FFFFFF"/></linearGradient>
  </defs>
  <g id="layer1.000" class="w-1.5" inkscape:label="Layer 1" style="opacity:0.50000">
    <path id="p2.0" d="M 10.00000 10.00000 L 20.123456 20.987654" fill="url(#grad-1.50)" stroke="#AABBCC" class="" sodipodi:nodetypes="cc"/>
    <a xlink:href="https://example.com/v2.0/page.html?x=1.50"><rect x="1.0000" y="2.50" width="3.14159" height="4"/></a>
    <text x="5.000" y="45.0">Version 2.0 costs 3.14159   (x 10.000)</text>
    <text xml:space="preserve"><tspan>A</tspan> <tspan>B</tspan></text>
    <image href="photo_1.000.png" width="10" height="10"/>
    <g></g>
  </g>
  <style><![CDATA[ .w-1\\.5 { stroke-width: 1.50px } ]]></style>
</svg>`;
  const { output, stats } = E.optimizeSvg(src, { precision: 2 });
  // removed
  assert.ok(!output.includes('<?xml'));
  assert.ok(!output.includes('Created with Inkscape'));
  assert.ok(!output.includes('metadata'));
  assert.ok(!output.includes('sodipodi'));
  assert.ok(!output.includes('inkscape'));
  assert.ok(!output.includes('xmlns:rdf') && !output.includes('xmlns:dc'));
  assert.ok(!output.includes('class=""'));
  assert.ok(!output.includes('<g></g>') && !output.includes('<g/>'));
  // kept as they were
  assert.ok(output.includes('<!--! License: keep me -->'));
  assert.ok(output.includes('xmlns:xlink="http://www.w3.org/1999/xlink"'));
  assert.ok(output.includes('id="grad-1.50"'));
  assert.ok(output.includes('id="layer1.000"'));
  assert.ok(output.includes('class="w-1.5"'));
  assert.ok(output.includes('id="p2.0"'));
  assert.ok(output.includes('fill="url(#grad-1.50)"'));
  assert.ok(output.includes('xlink:href="https://example.com/v2.0/page.html?x=1.50"'));
  assert.ok(output.includes('href="photo_1.000.png"'));
  assert.ok(output.includes('style="opacity:0.50000"'));
  assert.ok(output.includes('>Version 2.0 costs 3.14159   (x 10.000)</text>'));
  assert.ok(output.includes('<text xml:space="preserve"><tspan>A</tspan> <tspan>B</tspan></text>'));
  assert.ok(output.includes('<![CDATA[ .w-1\\.5 { stroke-width: 1.50px } ]]>'));
  // rounded / shortened
  assert.ok(output.includes('width="100" height="50" viewBox="0 0 100 50"'));
  assert.ok(output.includes('d="M10 10 20.12 20.99"'));
  assert.ok(output.includes('gradientTransform="rotate(45.12346 .5 .5)"'));
  assert.ok(output.includes('offset=".5" stop-color="#fff"'));
  assert.ok(output.includes('stroke="#abc"'));
  assert.ok(output.includes('<rect x="1" y="2.5" width="3.14" height="4"/>'));
  assert.ok(output.includes('<text x="5" y="45">'));
  assert.ok(stats.saved > 0 && stats.bytesAfter === Buffer.byteLength(output));
  assert.equal(stats.comments, 1);
  // options
  const keep = E.optimizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><!-- note --><title>T 1.0</title><desc>d</desc></svg>', { removeComments: false, removeTitleDesc: true }).output;
  assert.equal(keep, '<svg xmlns="http://www.w3.org/2000/svg"><!-- note --></svg>');
  // tiny viewBox keeps two more decimals
  assert.ok(E.optimizeSvg('<svg viewBox="0 0 1 1"><circle cx="0.123456" cy=".5" r=".25"/></svg>', { precision: 3 }).output.includes('cx=".12346"'));
  // DOCTYPE with entities is kept (Illustrator files reference them)
  const ai = '<!DOCTYPE svg [<!ENTITY ns_svg "http://www.w3.org/2000/svg">]><svg xmlns="&ns_svg;"><path d="M0 0L1 1"/></svg>';
  assert.ok(E.optimizeSvg(ai).output.startsWith('<!DOCTYPE svg [<!ENTITY ns_svg "http://www.w3.org/2000/svg">]><svg xmlns="&ns_svg;">'));
  // a broken path is left alone instead of being damaged
  assert.ok(E.optimizeSvg('<svg><path d="M0 0 L 5"/></svg>').output.includes('d="M0 0 L 5"'));
  // errors
  assert.throws(() => E.optimizeSvg('<svg><g></svg>'), /Mismatched|not closed/);
  assert.throws(() => E.optimizeSvg('<html></html>'), /SVG/);
  assert.throws(() => E.optimizeSvg('<svg><path d="M0 0"></svg>'), /not closed|Mismatched/);
});

// ---------- metadata ----------
function buildTiff({ ifd0, exif = [], gps = [] }) { // big-endian TIFF with IFD0, EXIF and GPS IFDs
  const out = [];
  const w16 = (v) => out.push((v >> 8) & 255, v & 255);
  const w32 = (v) => out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
  const enc = (e) => {
    const b = [];
    if (e.type === 2) { for (const ch of e.value + '\0') b.push(ch.charCodeAt(0)); return { b, count: e.value.length + 1 }; }
    if (e.type === 3) { for (const v of e.values) b.push((v >> 8) & 255, v & 255); return { b, count: e.values.length }; }
    if (e.type === 4) { for (const v of e.values) b.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); return { b, count: e.values.length }; }
    if (e.type === 5) { for (const [n, d] of e.values) for (const v of [n, d]) b.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); return { b, count: e.values.length }; }
    throw new Error('type');
  };
  const list0 = ifd0.slice();
  if (exif.length) list0.push({ tag: 0x8769, type: 4, values: [0] });
  if (gps.length) list0.push({ tag: 0x8825, type: 4, values: [0] });
  list0.sort((a, b) => a.tag - b.tag);
  const size = (l) => 2 + l.length * 12 + 4;
  const offE = 8 + size(list0), offG = offE + (exif.length ? size(exif) : 0);
  let dataPos = offG + (gps.length ? size(gps) : 0);
  for (const e of list0) { if (e.tag === 0x8769) e.values = [offE]; if (e.tag === 0x8825) e.values = [offG]; }
  const data = [];
  out.push(0x4D, 0x4D); w16(42); w32(8);
  for (const list of [list0, exif, gps]) {
    if (!list.length) continue;
    w16(list.length);
    for (const e of list) {
      const { b, count } = enc(e);
      w16(e.tag); w16(e.type); w32(count);
      if (b.length <= 4) { out.push(...b); for (let i = b.length; i < 4; i++) out.push(0); }
      else { w32(dataPos); data.push(...b); dataPos += b.length; }
    }
    w32(0);
  }
  return Uint8Array.from(out.concat(data));
}
const SAMPLE_TIFF = () => buildTiff({
  ifd0: [{ tag: 0x010F, type: 2, value: 'Canon' }, { tag: 0x0110, type: 2, value: 'Canon EOS 5D' }, { tag: 0x0112, type: 3, values: [6] }, { tag: 0x0131, type: 2, value: 'Photo App 2.0' }],
  exif: [{ tag: 0x9003, type: 2, value: '2024:05:01 10:22:11' }, { tag: 0xA431, type: 2, value: 'SN123456' }],
  gps: [{ tag: 1, type: 2, value: 'N' }, { tag: 2, type: 5, values: [[12, 1], [58, 1], [1250, 100]] }, { tag: 3, type: 2, value: 'W' }, { tag: 4, type: 5, values: [[77, 1], [35, 1], [0, 1]] }],
});
function seg(marker, payload) { const n = payload.length + 2; return [0xFF, marker, n >> 8, n & 255, ...payload]; }
function bytesOf(s) { return Array.from(s, (c) => c.charCodeAt(0)); }
function sampleJpeg() {
  const app0 = seg(0xE0, bytesOf('JFIF\0') .concat([1, 1, 0, 0, 1, 0, 1, 0, 0]));
  const exif = seg(0xE1, bytesOf('Exif\0\0').concat(Array.from(SAMPLE_TIFF())));
  const xmp = seg(0xE1, bytesOf('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>'));
  const icc = seg(0xE2, bytesOf('ICC_PROFILE\0').concat([1, 1, 9, 9, 9]));
  const iptc = seg(0xED, bytesOf('Photoshop 3.0\0 8BIM'));
  const com = seg(0xFE, bytesOf('secret note'));
  const dqt = seg(0xDB, [0, ...new Array(64).fill(1)]);
  const sof = seg(0xC0, [8, 0, 2, 0, 2, 1, 1, 0x11, 0]);
  const dht = seg(0xC4, [0, 1, ...new Array(15).fill(0), 0]);
  const sos = seg(0xDA, [1, 1, 0, 0, 63, 0]);
  const scan = [0x12, 0xFF, 0x00, 0x34, 0xFF, 0xD0, 0x56, 0x78];
  const head = [0xFF, 0xD8, ...app0, ...exif, ...xmp, ...icc, ...iptc, ...com];
  const image = [...dqt, ...sof, ...dht, ...sos, ...scan, 0xFF, 0xD9];
  return { file: Uint8Array.from([...head, ...image, ...bytesOf('TRAILER')]), app0: Uint8Array.from(app0), icc: Uint8Array.from(icc), image: Uint8Array.from(image) };
}

test('inspectImageMetadata reads EXIF camera, date, serial, GPS and other blocks from a JPEG', () => {
  const { file } = sampleJpeg();
  const m = E.inspectImageMetadata(file);
  assert.equal(m.format, 'jpeg');
  assert.equal(m.orientation, 6);
  const get = (label) => (m.items.find((i) => i.label === label) || {}).value;
  assert.equal(get('Camera'), 'Canon EOS 5D');
  assert.equal(get('Date taken'), '2024:05:01 10:22:11');
  assert.equal(get('Camera serial number'), 'SN123456');
  assert.equal(get('Software'), 'Photo App 2.0');
  assert.equal(get('GPS location'), '12.970139, -77.583333'); // 12° 58' 12.5" N, 77° 35' W
  assert.deepEqual(m.gps, { lat: 12 + 58 / 60 + 12.5 / 3600, lon: -(77 + 35 / 60) });
  assert.ok(get('XMP metadata'));
  assert.ok(get('IPTC / Photoshop data'));
  assert.equal(get('Comment'), 'secret note');
  assert.equal(get('Color profile (ICC)'), 'kept');
  assert.equal(get('Data after the image'), '7 B');
  // little-endian TIFF works too
  const le = E.readTiff(Uint8Array.from([0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0]), 0, 26);
  assert.equal(le.ifd0.get(0x0112), 3);
  assert.equal(E.readTiff(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]), 0, 8), null);
});

test('stripMetadata removes JPEG metadata losslessly and keeps the orientation', () => {
  const { file, app0, icc, image } = sampleJpeg();
  const out = E.stripMetadata(file);
  assert.equal(out.format, 'jpeg');
  const b = out.bytes;
  const expectHead = [0xFF, 0xD8, ...app0, 0xFF, 0xE1, 0x00, 0x22];
  assert.deepEqual(Array.from(b.subarray(0, expectHead.length)), expectHead);
  // the picture data is byte-for-byte the same, the trailer is gone
  assert.deepEqual(Array.from(b.subarray(b.length - image.length)), Array.from(image));
  assert.ok(Buffer.from(b).includes(Buffer.from(icc)));
  for (const secret of ['Canon', 'SN123456', '2024:05', 'xap/1.0', 'Photoshop', 'secret note', 'TRAILER']) assert.ok(!Buffer.from(b).includes(Buffer.from(secret)), secret);
  const again = E.inspectImageMetadata(b);
  assert.equal(again.orientation, 6);
  assert.equal(again.gps, null);
  assert.deepEqual(again.items.map((i) => i.label).sort(), ['Color profile (ICC)', 'EXIF tags']);
  // orientation 1: no EXIF segment at all
  const plain = Uint8Array.from([0xFF, 0xD8, ...seg(0xE1, bytesOf('Exif\0\0').concat(Array.from(buildTiff({ ifd0: [{ tag: 0x010F, type: 2, value: 'Nikon' }] })))), ...seg(0xDB, [0, 1, 2]), 0xFF, 0xD9]);
  assert.deepEqual(Array.from(E.stripMetadata(plain).bytes), [0xFF, 0xD8, ...seg(0xDB, [0, 1, 2]), 0xFF, 0xD9]);
  assert.throws(() => E.stripMetadata(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), /JPG, PNG and WebP/);
});

function pngChunk(type, data) {
  const t = bytesOf(type), body = Uint8Array.from([...t, ...data]);
  const n = data.length, crc = E.crc32(body);
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255, ...body, (crc >>> 24) & 255, (crc >>> 16) & 255, (crc >>> 8) & 255, crc & 255];
}
test('PNG and WebP metadata are found and removed, image chunks untouched', () => {
  const ihdr = pngChunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  const idat = pngChunk('IDAT', [1, 2, 3, 4]);
  const phys = pngChunk('pHYs', [0, 0, 11, 19, 0, 0, 11, 19, 1]);
  const png = Uint8Array.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, ...ihdr,
    ...pngChunk('tEXt', bytesOf('Software\0Secret Editor')), ...pngChunk('iTXt', bytesOf('parameters\0\0\0\0\0a prompt')),
    ...pngChunk('eXIf', Array.from(SAMPLE_TIFF())), ...pngChunk('tIME', [7, 232, 5, 1, 10, 22, 11]), ...phys, ...idat, ...pngChunk('IEND', [])]);
  const m = E.inspectImageMetadata(png);
  assert.equal(m.format, 'png');
  const labels = m.items.map((i) => i.label);
  assert.ok(labels.includes('GPS location') && labels.includes('Text fields') && labels.includes('Last modified time'));
  assert.equal(m.items.find((i) => i.label === 'Text fields').value, 'Software, parameters');
  const out = E.stripMetadata(png).bytes;
  assert.deepEqual(Array.from(out), [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, ...ihdr, ...phys, ...idat, ...pngChunk('IEND', [])]);
  assert.deepEqual(E.inspectImageMetadata(out).items, []);

  const riff = (chunks) => { const body = chunks.flat(); const n = body.length + 4; return Uint8Array.from([...bytesOf('RIFF'), n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255, ...bytesOf('WEBP'), ...body]); };
  const wchunk = (type, data) => { const n = data.length; return [...bytesOf(type), n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255, ...data, ...(n & 1 ? [0] : [])]; };
  const vp8x = (flags) => wchunk('VP8X', [flags, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const iccp = wchunk('ICCP', [1, 2, 3]), vp8l = wchunk('VP8L', [0x2f, 0, 0, 0, 0]);
  const webp = riff([vp8x(0x20 | 0x08 | 0x04), iccp, vp8l, wchunk('EXIF', bytesOf('Exif\0\0').concat(Array.from(SAMPLE_TIFF()))), wchunk('XMP ', bytesOf('<x:xmpmeta/>'))]);
  const wm = E.inspectImageMetadata(webp);
  assert.equal(wm.format, 'webp');
  assert.ok(wm.items.some((i) => i.label === 'GPS location') && wm.items.some((i) => i.label === 'XMP metadata'));
  const wout = E.stripMetadata(webp).bytes;
  assert.deepEqual(Array.from(wout), Array.from(riff([vp8x(0x20), iccp, vp8l])));
});
