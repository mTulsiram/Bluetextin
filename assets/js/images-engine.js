/*
 * images-engine.js - ImagesEngine: shared logic for the BlueTEXT image tool pages (pages/tools/images/).
 * Plain ES2020, no modules, no dependencies. Everything runs in the browser; files never leave the device.
 * Exposes window.ImagesEngine (and module.exports under Node). The pure functions below are unit-tested in
 * tests/images-engine.test.js; the DOM helpers at the end are only used by the pages.
 *
 * Pages place their own script element before the inlined engine, so they must read window.ImagesEngine lazily
 * (inside event handlers or after DOMContentLoaded), never at the top level of the page script.
 *
 * Pure helpers
 *   clamp(v, lo, hi), formatBytes(n) -> '12.3 KB', baseName('a/b.photo.jpg') -> 'b.photo'
 *   rgbToHex(r, g, b) -> '#A1B2C3', hexToRgb('#abc' | '#aabbcc') -> [r, g, b] | null
 *   placeImage(srcW, srcH, dstW, dstH, {mode: 'cover'|'contain'|'stretch', zoom >= 1 (cover), panX, panY 0..1})
 *       -> {dx, dy, dw, dh, scale}  where to draw the source so it fills / fits the destination box
 *   fitPixels(w, h, maxPixels = 16e6, maxSide = 16384) -> {width, height, scale}  never enlarges
 *   splitGrid(width, height, cols, rows) -> [{row, col, x, y, w, h}]  tiles covering every pixel (sizes differ by <= 1)
 *   await searchJpegQuality(encode(q) -> Promise<{size}>, {maxBytes, minBytes, qMin = 0.05, qMax = 0.95})
 *       -> {status: 'ok'|'too-big'|'too-small', quality, result, tried}   largest quality whose size <= maxBytes
 *   padJpeg(bytes, targetLength) -> Uint8Array  JPEG with COM (comment) segments added after SOI/APP0 so the file is
 *       at least targetLength bytes; the picture is unchanged
 *   filterMatrix({brightness, contrast, saturation, hue, sepia, grayscale, warmth, invert}) -> 12 numbers (3x4 affine,
 *       0..255 units). Same formulas as CSS filter functions (Filter Effects spec), composed in that order.
 *   applyColorMatrix(rgba, m, from = 0, to = pixelCount), applyVignette(rgba, w, h, amount 0..100, fromRow, toRow)
 *   await gaussianBlur(rgba, w, h, sigma, pause?) in place, edges clamped; three box blurs (CSS blur(sigma px))
 *   heightMap(rgba, w, h, invert) -> Float32Array 0..1, normalMap(heights, w, h, {strength, scale, openGL, wrap}, out,
 *       fromRow, toRow) -> RGBA tangent-space normal map (Sobel); flat = (128, 128, 255)
 *   edgeColor(rgba, w, h) -> [r, g, b] most common colour along the image border
 *   removeBackground(rgba, w, h, {color, tolerance 0..100, softness 0..100, edgesOnly, decontaminate}) -> changed px
 *   extractPalette(rgba, {count}) -> [{r, g, b, hex, count, share}]  median cut + k-means (CIELAB), most common first
 *   quantize(rgba, maxColors, {ignoreTransparent}) -> Uint8Array palette (rgb triples)
 *   mapToPalette(rgba, w, h, palette, {dither, transparentIndex}) -> Uint8Array indices
 *   lzwEncode(indices, minCodeSize) / lzwDecode(bytes, minCodeSize, count)   GIF variable-length LZW
 *   createGifWriter({width, height, loop: 0 = forever | null = play once}) -> {addFrame(rgba, {delay ms, colors,
 *       dither, transparent}), finish() -> Uint8Array}      encodeGif({width, height, frames: [{data, delay}], ...})
 *   parseGif(bytes) -> {width, height, loop, frames: [{delay, disposal, transparentIndex, palette, indices, ...}]}
 *   crc32(bytes), zip([{name, data: Uint8Array, date}]) -> Uint8Array   (stored, UTF-8 names)
 *   inspectImageMetadata(bytes) -> {format, items: [{label, value, sensitive}], orientation, gps}  EXIF/GPS/XMP/IPTC...
 *   stripMetadata(bytes) -> {bytes, format, orientation}  lossless removal for JPEG, PNG and WebP (throws otherwise)
 *   optimizeSvg(text, {precision = 3, removeComments, removeMetadata, removeTitleDesc}) -> {output, stats} | throws
 *       Tokenises the SVG (no DOM). Numbers are rounded only in geometry attributes (d, points, viewBox, x, width,
 *       transform, ...); text content, ids, classes, URLs, style and every other attribute are kept as they are.
 *   formatNumber(n, precision), minifyPathData(d, precision) -> string (absolute positions are rounded, so relative
 *       commands never drift)
 *
 * DOM helpers (browser only)
 *   guardWindowDrop(), bindDropZone(zone, input, onFiles(files[]), {multiple, label})
 *   loadImageFile(file) -> Promise<HTMLImageElement>   (clear message for HEIC/TIFF files the browser cannot open)
 *   isHeic(file), unsupportedImageMessage(file), canvasToBlob(canvas, type, quality),
 *   exportCanvas(canvas, {type, quality, background}) -> Promise<Blob>   JPEG always gets a solid background
 *   canEncode(type) -> Promise<boolean>, download(blob, filename), nextFrame() / pause()
 */
(function (root) {
  'use strict';

  function num(x, d) { x = Number(x); return Number.isFinite(x) ? x : (d === undefined ? 0 : d); }
  function clamp(v, lo, hi) { v = num(v, lo); return v < lo ? lo : v > hi ? hi : v; }

  function formatBytes(n) {
    n = num(n, 0);
    if (n < 1024) return Math.max(0, Math.round(n)) + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(n < 10 * 1048576 ? 2 : 1) + ' MB';
  }

  function baseName(name) {
    let s = String(name || '').split(/[\\/]/).pop();
    s = s.replace(/\.[^.]*$/, '').replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '-').trim();
    return s || 'image';
  }

  function hex2(v) { return (clamp(Math.round(v), 0, 255) | 0).toString(16).padStart(2, '0'); }
  function rgbToHex(r, g, b) { return ('#' + hex2(r) + hex2(g) + hex2(b)).toUpperCase(); }
  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    let h = m[1];
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }

  /* ---------- geometry ---------- */
  function placeImage(srcW, srcH, dstW, dstH, opts) {
    opts = opts || {};
    const mode = opts.mode === 'contain' || opts.mode === 'stretch' ? opts.mode : 'cover';
    if (!(srcW > 0 && srcH > 0 && dstW > 0 && dstH > 0)) return { dx: 0, dy: 0, dw: 0, dh: 0, scale: 0 };
    if (mode === 'stretch') return { dx: 0, dy: 0, dw: dstW, dh: dstH, scale: dstW / srcW };
    const zoom = mode === 'cover' ? clamp(opts.zoom == null ? 1 : opts.zoom, 1, 20) : 1;
    const panX = clamp(opts.panX == null ? 0.5 : opts.panX, 0, 1);
    const panY = clamp(opts.panY == null ? 0.5 : opts.panY, 0, 1);
    const s = (mode === 'contain' ? Math.min(dstW / srcW, dstH / srcH) : Math.max(dstW / srcW, dstH / srcH)) * zoom;
    const r6 = (v) => Math.round(v * 1e6) / 1e6 || 0; // 200 * 1.15 is 229.99999999999997; no -0
    const dw = r6(srcW * s), dh = r6(srcH * s);
    return { dx: r6((dstW - dw) * panX), dy: r6((dstH - dh) * panY), dw: dw, dh: dh, scale: s };
  }

  // Size that keeps the aspect ratio and stays within maxPixels (iOS Safari refuses canvases above ~16.7 MP)
  // and maxSide; never enlarges.
  function fitPixels(w, h, maxPixels, maxSide) {
    w = Math.max(1, Math.round(num(w, 1))); h = Math.max(1, Math.round(num(h, 1)));
    let s = 1;
    const mp = num(maxPixels, 16e6), ms = num(maxSide, 16384);
    if (w * h > mp) s = Math.sqrt(mp / (w * h));
    if (Math.max(w, h) * s > ms) s = ms / Math.max(w, h);
    return { width: Math.max(1, Math.floor(w * s)), height: Math.max(1, Math.floor(h * s)), scale: s };
  }

  function splitGrid(width, height, cols, rows) {
    width = Math.max(0, Math.floor(num(width))); height = Math.max(0, Math.floor(num(height)));
    cols = clamp(Math.floor(num(cols, 1)), 1, Math.max(1, width)); rows = clamp(Math.floor(num(rows, 1)), 1, Math.max(1, height));
    const xs = [], ys = [];
    for (let c = 0; c <= cols; c++) xs.push(Math.round(c * width / cols));
    for (let r = 0; r <= rows; r++) ys.push(Math.round(r * height / rows));
    const out = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      out.push({ row: r, col: c, x: xs[c], y: ys[r], w: xs[c + 1] - xs[c], h: ys[r + 1] - ys[r] });
    }
    return out;
  }

  /* ---------- JPEG size targeting ---------- */
  // encode(q) must resolve to an object with a numeric .size (bytes). Sizes are assumed to grow with quality, but the
  // search only keeps results it has measured, so a non-monotonic encoder can never produce a file above maxBytes.
  async function searchJpegQuality(encode, opts) {
    opts = opts || {};
    const maxBytes = num(opts.maxBytes, Infinity), minBytes = Math.min(num(opts.minBytes, 0), maxBytes);
    const qMin = clamp(opts.qMin == null ? 0.05 : opts.qMin, 0.01, 1);
    const qMax = clamp(opts.qMax == null ? 0.95 : opts.qMax, qMin, 1);
    const tried = [];
    const run = async (q) => {
      q = Math.round(q * 1000) / 1000;
      const r = await encode(q);
      tried.push({ quality: q, size: r ? r.size : NaN });
      if (!r || !(r.size >= 0)) throw new Error('The image could not be encoded.');
      return r;
    };
    // largest quality in [a, b] whose size fits, given that a fits (result ra) and b does not
    const bisect = async (a, ra, b) => {
      let best = ra, bestQ = a;
      for (let i = 0; i < 10 && b - a > 0.005; i++) {
        const m = (a + b) / 2;
        const r = await run(m);
        if (r.size <= maxBytes) { a = m; best = r; bestQ = Math.round(m * 1000) / 1000; } else b = m;
      }
      return { status: best.size >= minBytes ? 'ok' : 'too-small', quality: bestQ, result: best, tried: tried };
    };
    const hi = await run(qMax);
    if (hi.size <= maxBytes) {
      if (hi.size >= minBytes || qMax >= 1) return { status: hi.size >= minBytes ? 'ok' : 'too-small', quality: qMax, result: hi, tried: tried };
      // too small: go above qMax (JPEG sizes jump near quality 1, so the target may sit in between)
      const top = await run(1);
      if (top.size <= maxBytes) return { status: top.size >= minBytes ? 'ok' : 'too-small', quality: 1, result: top, tried: tried };
      return bisect(qMax, hi, 1);
    }
    const lo = await run(qMin);
    if (lo.size > maxBytes) return { status: 'too-big', quality: qMin, result: lo, tried: tried };
    return bisect(qMin, lo, qMax);
  }

  // Adds JPEG comment (COM, FF FE) segments right after SOI (and after a JFIF APP0 segment) until the file is at
  // least targetLength bytes long. Decoders skip COM segments, so the image itself does not change.
  function padJpeg(bytes, targetLength) {
    const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (src.length < 4 || src[0] !== 0xFF || src[1] !== 0xD8) throw new Error('Not a JPEG file');
    let need = Math.floor(num(targetLength, 0)) - src.length;
    if (need <= 0) return src;
    let pos = 2;
    if (src[2] === 0xFF && src[3] === 0xE0 && src.length >= 6) pos = Math.min(src.length, 4 + ((src[4] << 8) | src[5]));
    const segs = [];
    while (need > 0) {
      const payload = Math.max(0, Math.min(65533, need - 4));
      const seg = new Uint8Array(4 + payload);
      seg[0] = 0xFF; seg[1] = 0xFE; seg[2] = (payload + 2) >> 8; seg[3] = (payload + 2) & 255;
      seg.fill(0x20, 4);
      segs.push(seg);
      need -= seg.length;
    }
    let extra = 0;
    for (const s of segs) extra += s.length;
    const out = new Uint8Array(src.length + extra);
    out.set(src.subarray(0, pos), 0);
    let o = pos;
    for (const s of segs) { out.set(s, o); o += s.length; }
    out.set(src.subarray(pos), o);
    return out;
  }

  /* ---------- colour filters (CSS Filter Effects formulas, as one affine matrix) ---------- */
  // A matrix is 12 numbers, rows for R, G, B: [a, b, c, offset] with offsets in 0..255 units.
  const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  function compose(B, A) { // apply A, then B
    const o = new Array(12);
    for (let i = 0; i < 3; i++) {
      const b0 = B[i * 4], b1 = B[i * 4 + 1], b2 = B[i * 4 + 2];
      for (let j = 0; j < 3; j++) o[i * 4 + j] = b0 * A[j] + b1 * A[4 + j] + b2 * A[8 + j];
      o[i * 4 + 3] = b0 * A[3] + b1 * A[7] + b2 * A[11] + B[i * 4 + 3];
    }
    return o;
  }
  function lin(m3, off) { return [m3[0], m3[1], m3[2], off ? off[0] : 0, m3[3], m3[4], m3[5], off ? off[1] : 0, m3[6], m3[7], m3[8], off ? off[2] : 0]; }
  function saturateM(s) {
    return lin([0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s,
      0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s,
      0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s]);
  }
  function hueM(deg) {
    const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    return lin([0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
      0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.140, 0.072 - c * 0.072 - s * 0.283,
      0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072]);
  }
  function sepiaM(a) {
    const k = 1 - a;
    return lin([0.393 + 0.607 * k, 0.769 - 0.769 * k, 0.189 - 0.189 * k,
      0.349 - 0.349 * k, 0.686 + 0.314 * k, 0.168 - 0.168 * k,
      0.272 - 0.272 * k, 0.534 - 0.534 * k, 0.131 + 0.869 * k]);
  }
  function grayM(a) {
    const k = 1 - a;
    return lin([0.2126 + 0.7874 * k, 0.7152 - 0.7152 * k, 0.0722 - 0.0722 * k,
      0.2126 - 0.2126 * k, 0.7152 + 0.2848 * k, 0.0722 - 0.0722 * k,
      0.2126 - 0.2126 * k, 0.7152 - 0.7152 * k, 0.0722 + 0.9278 * k]);
  }
  // opts in the units of the editor's sliders: percentages (100 = unchanged for brightness, contrast and
  // saturation; 0 = off for sepia, grayscale and invert), hue in degrees, warmth -100 (cool) .. 100 (warm).
  function filterMatrix(opts) {
    opts = opts || {};
    let m = IDENTITY.slice();
    const b = clamp(num(opts.brightness, 100), 0, 400) / 100;
    if (b !== 1) m = compose(lin([b, 0, 0, 0, b, 0, 0, 0, b]), m);
    const c = clamp(num(opts.contrast, 100), 0, 400) / 100;
    if (c !== 1) { const o = 127.5 * (1 - c); m = compose(lin([c, 0, 0, 0, c, 0, 0, 0, c], [o, o, o]), m); }
    const s = clamp(num(opts.saturation, 100), 0, 400) / 100;
    if (s !== 1) m = compose(saturateM(s), m);
    const h = num(opts.hue, 0);
    if (h % 360 !== 0) m = compose(hueM(h), m);
    const sp = clamp(num(opts.sepia, 0), 0, 100) / 100;
    if (sp) m = compose(sepiaM(sp), m);
    const g = clamp(num(opts.grayscale, 0), 0, 100) / 100;
    if (g) m = compose(grayM(g), m);
    const w = clamp(num(opts.warmth, 0), -100, 100) / 100;
    if (w) m = compose(lin([1 + 0.12 * w, 0, 0, 0, 1 + 0.02 * w, 0, 0, 0, 1 - 0.12 * w]), m);
    const inv = clamp(num(opts.invert, 0), 0, 100) / 100;
    if (inv) { const k = 1 - 2 * inv, o = 255 * inv; m = compose(lin([k, 0, 0, 0, k, 0, 0, 0, k], [o, o, o]), m); }
    return m;
  }
  function isIdentity(m) { for (let i = 0; i < 12; i++) if (Math.abs(m[i] - IDENTITY[i]) > 1e-9) return false; return true; }

  // In place on RGBA data (Uint8ClampedArray rounds and clamps on store); alpha is left alone.
  function applyColorMatrix(data, m, from, to) {
    const n = data.length >> 2;
    from = Math.max(0, from | 0); to = to == null ? n : Math.min(n, to | 0);
    const clampedStore = data instanceof Uint8ClampedArray;
    const m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3], m4 = m[4], m5 = m[5], m6 = m[6], m7 = m[7], m8 = m[8], m9 = m[9], m10 = m[10], m11 = m[11];
    for (let p = from * 4, e = to * 4; p < e; p += 4) {
      const r = data[p], g = data[p + 1], b = data[p + 2];
      const R = m0 * r + m1 * g + m2 * b + m3, G = m4 * r + m5 * g + m6 * b + m7, B = m8 * r + m9 * g + m10 * b + m11;
      if (clampedStore) { data[p] = R; data[p + 1] = G; data[p + 2] = B; }
      else {
        data[p] = R < 0 ? 0 : R > 255 ? 255 : Math.round(R);
        data[p + 1] = G < 0 ? 0 : G > 255 ? 255 : Math.round(G);
        data[p + 2] = B < 0 ? 0 : B > 255 ? 255 : Math.round(B);
      }
    }
    return data;
  }

  // Darkens the corners. amount 0..100; rows [fromRow, toRow) so big images can be done in slices.
  function applyVignette(data, w, h, amount, fromRow, toRow) {
    const v = clamp(num(amount, 0), 0, 100) / 100;
    if (!v || !(w > 0 && h > 0)) return data;
    fromRow = Math.max(0, fromRow | 0); toRow = toRow == null ? h : Math.min(h, toRow | 0);
    const cx = (w - 1) / 2, cy = (h - 1) / 2, rmax = Math.sqrt(cx * cx + cy * cy) || 1;
    for (let y = fromRow; y < toRow; y++) {
      const dy = (y - cy) / rmax;
      for (let x = 0; x < w; x++) {
        const dx = (x - cx) / rmax;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d <= 0.45) continue;
        const t = Math.min(1, (d - 0.45) / 0.55);
        const f = 1 - v * 0.85 * t * t;
        const p = (y * w + x) * 4;
        data[p] = Math.round(data[p] * f); data[p + 1] = Math.round(data[p + 1] * f); data[p + 2] = Math.round(data[p + 2] * f);
      }
    }
    return data;
  }

  /* ---------- Gaussian blur (three box blurs, edges clamped) ---------- */
  // Box sizes whose three passes approximate a Gaussian with standard deviation sigma (same meaning as CSS blur()).
  function blurBoxes(sigma) {
    const n = 3;
    const wIdeal = Math.sqrt(12 * sigma * sigma / n + 1);
    let wl = Math.floor(wIdeal);
    if (wl % 2 === 0) wl--;
    const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
    const out = [];
    for (let i = 0; i < n; i++) out.push(((i < m ? wl : wl + 2) - 1) / 2);
    return out;
  }
  function boxPass(src, dst, w, h, r, horizontal, from, to) {
    const div = 2 * r + 1;
    const len = horizontal ? w : h, step = horizontal ? 4 : w * 4;
    for (let line = from; line < to; line++) {
      const base = horizontal ? line * w * 4 : line * 4;
      for (let c = 0; c < 4; c++) {
        const at = (i) => base + (i < 0 ? 0 : i >= len ? len - 1 : i) * step + c;
        let acc = 0;
        for (let i = -r; i <= r; i++) acc += src[at(i)];
        for (let i = 0; i < len; i++) {
          dst[base + i * step + c] = acc / div;
          acc += src[at(i + r + 1)] - src[at(i - r)];
        }
      }
    }
  }
  // In place on RGBA data. pause() is awaited between slices so a page stays responsive (pass null to run at once).
  async function gaussianBlur(data, w, h, sigma, pause) {
    sigma = num(sigma, 0);
    if (!(sigma > 0) || !(w > 0 && h > 0)) return data;
    const tmp = new Uint8ClampedArray(data.length);
    const slice = Math.max(1, Math.floor(400000 / Math.max(w, h)));
    for (const r of blurBoxes(sigma)) {
      if (r < 1) continue;
      for (let y = 0; y < h; y += slice) { boxPass(data, tmp, w, h, r, true, y, Math.min(h, y + slice)); if (pause) await pause(); }
      for (let x = 0; x < w; x += slice) { boxPass(tmp, data, w, h, r, false, x, Math.min(w, x + slice)); if (pause) await pause(); }
    }
    return data;
  }

  /* ---------- normal maps ---------- */
  // Height 0..1 per pixel from luminance (Rec. 709); invert = dark is high.
  function heightMap(data, w, h, invert) {
    const out = new Float32Array(w * h);
    for (let i = 0, p = 0; i < out.length; i++, p += 4) {
      const v = (0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2]) / 255;
      out[i] = invert ? 1 - v : v;
    }
    return out;
  }
  // Tangent-space normal map with a Sobel filter. strength multiplies the slope; scale corrects the slope of a
  // downscaled preview (pass previewWidth / fullWidth). openGL = green points up (Y+), otherwise DirectX (Y-).
  // wrap samples across the opposite edge (tiling textures). Writes rows [fromRow, toRow) of out (RGBA).
  function normalMap(hts, w, h, opts, out, fromRow, toRow) {
    opts = opts || {};
    const S = num(opts.strength, 2) * num(opts.scale, 1), wrap = !!opts.wrap, gl = !!opts.openGL;
    out = out || new Uint8ClampedArray(w * h * 4);
    fromRow = Math.max(0, fromRow | 0); toRow = toRow == null ? h : Math.min(h, toRow | 0);
    const X = (x) => (x < 0 ? (wrap ? x + w : 0) : x >= w ? (wrap ? x - w : w - 1) : x);
    const Y = (y) => (y < 0 ? (wrap ? y + h : 0) : y >= h ? (wrap ? y - h : h - 1) : y);
    for (let y = fromRow; y < toRow; y++) {
      const r0 = Y(y - 1) * w, r1 = y * w, r2 = Y(y + 1) * w;
      for (let x = 0; x < w; x++) {
        const xl = X(x - 1), xr = X(x + 1);
        const gx = (hts[r0 + xr] + 2 * hts[r1 + xr] + hts[r2 + xr]) - (hts[r0 + xl] + 2 * hts[r1 + xl] + hts[r2 + xl]);
        const gy = (hts[r2 + xl] + 2 * hts[r2 + x] + hts[r2 + xr]) - (hts[r0 + xl] + 2 * hts[r0 + x] + hts[r0 + xr]);
        const nx = -gx * S, ny = gy * S; // ny points up (y of the image grows downwards)
        const len = Math.sqrt(nx * nx + ny * ny + 1);
        const p = (r1 + x) * 4;
        out[p] = Math.round((nx / len * 0.5 + 0.5) * 255);
        out[p + 1] = Math.round(((gl ? ny : -ny) / len * 0.5 + 0.5) * 255);
        out[p + 2] = Math.round((1 / len * 0.5 + 0.5) * 255);
        out[p + 3] = 255;
      }
    }
    return out;
  }

  /* ---------- background removal (colour key) ---------- */
  function edgeColor(data, w, h) {
    if (!(w > 0 && h > 0)) return [255, 255, 255];
    const counts = new Map();
    const add = (x, y) => {
      const p = (y * w + x) * 4;
      if (data[p + 3] < 128) return;
      const key = ((data[p] >> 4) << 8) | ((data[p + 1] >> 4) << 4) | (data[p + 2] >> 4);
      let e = counts.get(key);
      if (!e) { e = [0, 0, 0, 0]; counts.set(key, e); }
      e[0]++; e[1] += data[p]; e[2] += data[p + 1]; e[3] += data[p + 2];
    };
    for (let x = 0; x < w; x++) { add(x, 0); if (h > 1) add(x, h - 1); }
    for (let y = 1; y < h - 1; y++) { add(0, y); if (w > 1) add(w - 1, y); }
    let best = null;
    counts.forEach((e) => { if (!best || e[0] > best[0]) best = e; });
    if (!best) return [255, 255, 255];
    return [Math.round(best[1] / best[0]), Math.round(best[2] / best[0]), Math.round(best[3] / best[0])];
  }

  // Makes pixels close to opts.color transparent. tolerance (0..100) is the share of the largest possible RGB
  // distance that counts as background; softness (0..100) adds a ramp above it so edges fade instead of stepping.
  // edgesOnly keeps background-coloured areas that do not touch the image border (a white shirt, the hole of an O).
  // decontaminate removes the background colour from half-transparent edge pixels. Returns pixels changed.
  function removeBackground(data, w, h, opts) {
    opts = opts || {};
    const col = opts.color || edgeColor(data, w, h);
    const MAXD = Math.sqrt(3) * 255;
    const t = clamp(num(opts.tolerance, 20), 0, 100) / 100 * MAXD;
    const s = clamp(num(opts.softness, 0), 0, 100) / 100 * MAXD * 0.5;
    const br = col[0], bg = col[1], bb = col[2];
    const n = w * h;
    const factor = (p) => {
      const dr = data[p] - br, dg = data[p + 1] - bg, db = data[p + 2] - bb;
      const d = Math.sqrt(dr * dr + dg * dg + db * db);
      if (d <= t) return 0;
      if (s > 0 && d < t + s) return (d - t) / s;
      return 1;
    };
    let changed = 0;
    const apply = (i, f) => {
      const p = i * 4;
      if (f >= 1 || data[p + 3] === 0) return;
      if (opts.decontaminate && f > 0.05) {
        const k = 1 - f;
        data[p] = clamp(Math.round((data[p] - k * br) / f), 0, 255);
        data[p + 1] = clamp(Math.round((data[p + 1] - k * bg) / f), 0, 255);
        data[p + 2] = clamp(Math.round((data[p + 2] - k * bb) / f), 0, 255);
      }
      data[p + 3] = Math.round(data[p + 3] * f);
      changed++;
    };
    if (!opts.edgesOnly) {
      for (let i = 0; i < n; i++) apply(i, factor(i * 4));
      return changed;
    }
    // flood fill from the border through pixels that are (partly) background; f holds factor * 254 + 1 (0 = unseen)
    const f = new Uint8Array(n);
    const queue = new Int32Array(n);
    let qh = 0, qt = 0;
    const visit = (i) => {
      if (f[i]) return;
      const v = factor(i * 4);
      f[i] = 1 + Math.round(v * 254);
      if (v < 1) queue[qt++] = i;
    };
    for (let x = 0; x < w; x++) { visit(x); visit((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { visit(y * w); visit(y * w + w - 1); }
    while (qh < qt) {
      const i = queue[qh++], x = i % w;
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
      if (i >= w) visit(i - w);
      if (i < n - w) visit(i + w);
    }
    for (let k = 0; k < qt; k++) { const i = queue[k]; apply(i, factor(i * 4)); }
    return changed;
  }

  /* ---------- colour quantisation (median cut + k-means) ---------- */
  // 5-bit-per-channel histogram of the opaque pixels; every bin keeps the average of its real colours.
  function histogram(data, alphaMin) {
    const counts = new Uint32Array(32768), sr = new Float64Array(32768), sg = new Float64Array(32768), sb = new Float64Array(32768);
    const amin = alphaMin == null ? 128 : alphaMin;
    for (let p = 0; p < data.length; p += 4) {
      if (data[p + 3] < amin) continue;
      const r = data[p], g = data[p + 1], b = data[p + 2];
      const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      counts[k]++; sr[k] += r; sg[k] += g; sb[k] += b;
    }
    const bins = [];
    for (let k = 0; k < 32768; k++) {
      const c = counts[k];
      if (c) bins.push({ r: sr[k] / c, g: sg[k] / c, b: sb[k] / c, c: c });
    }
    return bins;
  }

  function makeBox(items) {
    let rmin = 255, rmax = 0, gmin = 255, gmax = 0, bmin = 255, bmax = 0, count = 0;
    for (const it of items) {
      if (it.r < rmin) rmin = it.r; if (it.r > rmax) rmax = it.r;
      if (it.g < gmin) gmin = it.g; if (it.g > gmax) gmax = it.g;
      if (it.b < bmin) bmin = it.b; if (it.b > bmax) bmax = it.b;
      count += it.c;
    }
    const rr = rmax - rmin, gr = gmax - gmin, brng = bmax - bmin;
    const axis = rr >= gr && rr >= brng ? 'r' : gr >= brng ? 'g' : 'b';
    return { items: items, count: count, range: Math.max(rr, gr, brng), axis: axis };
  }

  function medianCut(bins, k) {
    const boxes = [makeBox(bins)];
    while (boxes.length < k) {
      let bi = -1, best = -1;
      for (let i = 0; i < boxes.length; i++) {
        const bx = boxes[i];
        if (bx.items.length < 2 || bx.range <= 0) continue;
        const score = bx.count * (bx.range + 1);
        if (score > best) { best = score; bi = i; }
      }
      if (bi < 0) break;
      const box = boxes[bi], ax = box.axis;
      const items = box.items.slice().sort((x, y) => x[ax] - y[ax]);
      const half = box.count / 2;
      let acc = 0, cut = 0;
      for (; cut < items.length - 2; cut++) { acc += items[cut].c; if (acc >= half) break; }
      boxes.splice(bi, 1, makeBox(items.slice(0, cut + 1)), makeBox(items.slice(cut + 1)));
    }
    return boxes.map((bx) => {
      let r = 0, g = 0, b = 0;
      for (const it of bx.items) { r += it.r * it.c; g += it.g * it.c; b += it.b * it.c; }
      return { r: r / bx.count, g: g / bx.count, b: b / bx.count, c: bx.count };
    });
  }

  function srgbLin(v) { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
  function labF(t) { return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116; }
  function rgbToLab(r, g, b) {
    const R = srgbLin(r), G = srgbLin(g), B = srgbLin(b);
    const x = labF((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047);
    const y = labF(R * 0.2126 + G * 0.7152 + B * 0.0722);
    const z = labF((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  }

  // Weighted k-means over histogram bins. lab = true measures distance in CIELAB (palettes), otherwise RGB (GIF).
  function kmeans(bins, centers, iters, lab) {
    const k = centers.length;
    const pos = lab ? bins.map((t) => rgbToLab(t.r, t.g, t.b)) : bins.map((t) => [t.r, t.g, t.b]);
    let cpos = lab ? centers.map((c) => rgbToLab(c.r, c.g, c.b)) : centers.map((c) => [c.r, c.g, c.b]);
    let out = centers.map((c) => ({ r: c.r, g: c.g, b: c.b, c: 0 }));
    const assign = new Int32Array(bins.length);
    for (let it = 0; it <= iters; it++) {
      const sum = new Float64Array(k * 7);
      for (let i = 0; i < bins.length; i++) {
        const p = pos[i];
        let bj = 0, bd = Infinity;
        for (let j = 0; j < k; j++) {
          const q = cpos[j];
          const d0 = p[0] - q[0], d1 = p[1] - q[1], d2 = p[2] - q[2];
          const d = d0 * d0 + d1 * d1 + d2 * d2;
          if (d < bd) { bd = d; bj = j; }
        }
        assign[i] = bj;
        const w = bins[i].c, o = bj * 7;
        sum[o] += w; sum[o + 1] += p[0] * w; sum[o + 2] += p[1] * w; sum[o + 3] += p[2] * w;
        sum[o + 4] += bins[i].r * w; sum[o + 5] += bins[i].g * w; sum[o + 6] += bins[i].b * w;
      }
      out = [];
      const next = [];
      for (let j = 0; j < k; j++) {
        const o = j * 7, w = sum[o];
        if (!w) { next.push(cpos[j]); out.push({ r: 0, g: 0, b: 0, c: 0 }); continue; }
        next.push([sum[o + 1] / w, sum[o + 2] / w, sum[o + 3] / w]);
        out.push({ r: sum[o + 4] / w, g: sum[o + 5] / w, b: sum[o + 6] / w, c: w });
      }
      cpos = next;
    }
    return out;
  }

  // Most common colours of an image, for palettes. Samples every opaque pixel it is given (draw the image onto a
  // small canvas first, e.g. 200 x 200, so the whole picture is covered).
  function extractPalette(data, opts) {
    opts = opts || {};
    const k = clamp(Math.round(num(opts.count, 6)), 1, 32);
    const bins = histogram(data, 128);
    if (!bins.length) return [];
    let clusters;
    if (bins.length <= k) clusters = bins.map((b) => ({ r: b.r, g: b.g, b: b.b, c: b.c }));
    else clusters = kmeans(bins, medianCut(bins, k), 10, true);
    clusters = clusters.filter((c) => c.c > 0);
    // merge clusters that ended up practically identical
    const merged = [];
    for (const c of clusters.sort((a, b) => b.c - a.c)) {
      const lab = rgbToLab(c.r, c.g, c.b);
      const twin = merged.find((m) => { const l = m.lab; return Math.hypot(l[0] - lab[0], l[1] - lab[1], l[2] - lab[2]) < 2; });
      if (twin) {
        const w = twin.c + c.c;
        twin.r = (twin.r * twin.c + c.r * c.c) / w; twin.g = (twin.g * twin.c + c.g * c.c) / w; twin.b = (twin.b * twin.c + c.b * c.c) / w;
        twin.c = w;
      } else merged.push({ r: c.r, g: c.g, b: c.b, c: c.c, lab: lab });
    }
    let total = 0;
    for (const m of merged) total += m.c;
    return merged.sort((a, b) => b.c - a.c).map((m) => {
      const r = Math.round(m.r), g = Math.round(m.g), b = Math.round(m.b);
      return { r: r, g: g, b: b, hex: rgbToHex(r, g, b), count: m.c, share: m.c / total };
    });
  }

  // Palette for one GIF frame. Images with few colours keep them exactly (lossless); others get median cut + k-means.
  function quantizeFrame(data, maxColors) {
    maxColors = clamp(Math.round(num(maxColors, 256)), 1, 256);
    const exact = new Map();
    let overflow = false;
    for (let p = 0; p < data.length; p += 4) {
      if (data[p + 3] < 128) continue;
      const key = (data[p] << 16) | (data[p + 1] << 8) | data[p + 2];
      if (!exact.has(key)) {
        if (exact.size >= maxColors) { overflow = true; break; }
        exact.set(key, exact.size);
      }
    }
    if (!overflow) {
      const pal = new Uint8Array(exact.size * 3);
      exact.forEach((i, key) => { pal[i * 3] = key >> 16; pal[i * 3 + 1] = (key >> 8) & 255; pal[i * 3 + 2] = key & 255; });
      return { palette: pal, exact: exact };
    }
    const bins = histogram(data, 128);
    const centers = kmeans(bins, medianCut(bins, maxColors), 2, false).filter((c) => c.c > 0);
    const pal = new Uint8Array(centers.length * 3);
    centers.forEach((c, i) => { pal[i * 3] = Math.round(c.r); pal[i * 3 + 1] = Math.round(c.g); pal[i * 3 + 2] = Math.round(c.b); });
    return { palette: pal, exact: null };
  }
  function quantize(data, maxColors) { return quantizeFrame(data, maxColors).palette; }

  // Palette index for every pixel. Pixels with alpha < 128 get transparentIndex (when >= 0).
  function mapToPalette(data, w, h, palette, opts) {
    opts = opts || {};
    const n = w * h, out = new Uint8Array(n);
    const P = palette.length / 3;
    const ti = opts.transparentIndex == null ? -1 : opts.transparentIndex;
    if (!P) { if (ti >= 0) out.fill(ti); return out; }
    if (opts.exact) {
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        if (data[p + 3] < 128 && ti >= 0) { out[i] = ti; continue; }
        const v = opts.exact.get((data[p] << 16) | (data[p + 1] << 8) | data[p + 2]);
        out[i] = v === undefined ? nearestIndex(palette, data[p], data[p + 1], data[p + 2]) : v;
      }
      return out;
    }
    const cache = new Int16Array(1 << 18).fill(-1);
    const nearest = (r, g, b) => {
      const key = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
      let v = cache[key];
      if (v < 0) { v = nearestIndex(palette, r, g, b); cache[key] = v; }
      return v;
    };
    if (!opts.dither) {
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        out[i] = data[p + 3] < 128 && ti >= 0 ? ti : nearest(data[p], data[p + 1], data[p + 2]);
      }
      return out;
    }
    // Floyd-Steinberg error diffusion
    let cur = new Float32Array((w + 2) * 3), nxt = new Float32Array((w + 2) * 3);
    for (let y = 0; y < h; y++) {
      nxt.fill(0);
      for (let x = 0; x < w; x++) {
        const i = y * w + x, p = i * 4;
        if (data[p + 3] < 128 && ti >= 0) { out[i] = ti; continue; }
        const e = (x + 1) * 3;
        const r = clamp(data[p] + cur[e], 0, 255), g = clamp(data[p + 1] + cur[e + 1], 0, 255), b = clamp(data[p + 2] + cur[e + 2], 0, 255);
        const idx = nearest(r | 0, g | 0, b | 0);
        out[i] = idx;
        const er = r - palette[idx * 3], eg = g - palette[idx * 3 + 1], eb = b - palette[idx * 3 + 2];
        cur[e + 3] += er * 7 / 16; cur[e + 4] += eg * 7 / 16; cur[e + 5] += eb * 7 / 16;
        nxt[e - 3] += er * 3 / 16; nxt[e - 2] += eg * 3 / 16; nxt[e - 1] += eb * 3 / 16;
        nxt[e] += er * 5 / 16; nxt[e + 1] += eg * 5 / 16; nxt[e + 2] += eb * 5 / 16;
        nxt[e + 3] += er / 16; nxt[e + 4] += eg / 16; nxt[e + 5] += eb / 16;
      }
      const t = cur; cur = nxt; nxt = t;
    }
    return out;
  }
  function nearestIndex(pal, r, g, b) {
    let best = 0, bd = Infinity;
    for (let j = 0, q = 0; q < pal.length; j++, q += 3) {
      const dr = r - pal[q], dg = g - pal[q + 1], db = b - pal[q + 2];
      const d = dr * dr * 2 + dg * dg * 4 + db * db * 3;
      if (d < bd) { bd = d; best = j; if (!d) break; }
    }
    return best;
  }

  /* ---------- byte buffer ---------- */
  function ByteBuffer(cap) { this.a = new Uint8Array(cap || 4096); this.n = 0; }
  ByteBuffer.prototype.ensure = function (k) {
    if (this.n + k <= this.a.length) return;
    let c = this.a.length * 2;
    while (c < this.n + k) c *= 2;
    const b = new Uint8Array(c); b.set(this.a.subarray(0, this.n)); this.a = b;
  };
  ByteBuffer.prototype.u8 = function (v) { this.ensure(1); this.a[this.n++] = v & 255; };
  ByteBuffer.prototype.u16 = function (v) { this.ensure(2); this.a[this.n++] = v & 255; this.a[this.n++] = (v >>> 8) & 255; };
  ByteBuffer.prototype.u32 = function (v) { this.u16(v & 0xFFFF); this.u16((v >>> 16) & 0xFFFF); };
  ByteBuffer.prototype.bytes = function (arr) { this.ensure(arr.length); this.a.set(arr, this.n); this.n += arr.length; };
  ByteBuffer.prototype.str = function (s) { for (let i = 0; i < s.length; i++) this.u8(s.charCodeAt(i)); };
  ByteBuffer.prototype.result = function () { return this.a.slice(0, this.n); };

  /* ---------- GIF (GIF89a writer, LZW) ---------- */
  let lzwCodes = null, lzwGens = null, lzwGen = 0;
  function lzwEncode(indices, minCodeSize) {
    minCodeSize = clamp(minCodeSize | 0, 2, 8);
    const clear = 1 << minCodeSize, eoi = clear + 1;
    if (!lzwCodes) { lzwCodes = new Int16Array(1 << 20); lzwGens = new Uint32Array(1 << 20); }
    const codes = lzwCodes, gens = lzwGens;
    let gen = ++lzwGen;
    const out = new ByteBuffer(Math.max(64, indices.length >> 1));
    let cur = 0, bits = 0, size = minCodeSize + 1, next = eoi + 1;
    const emit = (code) => {
      cur |= code << bits; bits += size;
      while (bits >= 8) { out.u8(cur & 255); cur >>>= 8; bits -= 8; }
      if (next > (1 << size) - 1 && size < 12) size++;
    };
    emit(clear);
    if (indices.length) {
      let prefix = indices[0];
      for (let i = 1; i < indices.length; i++) {
        const k = indices[i], key = (prefix << 8) | k;
        if (gens[key] === gen) { prefix = codes[key]; continue; }
        emit(prefix);
        if (next < 4096) { codes[key] = next++; gens[key] = gen; }
        else { emit(clear); gen = ++lzwGen; next = eoi + 1; size = minCodeSize + 1; }
        prefix = k;
      }
      emit(prefix);
    }
    emit(eoi);
    if (bits > 0) out.u8(cur & 255);
    return out.result();
  }

  function lzwDecode(bytes, minCodeSize, count) {
    const clear = 1 << minCodeSize, eoi = clear + 1;
    const prefix = new Int16Array(4096), suffix = new Uint8Array(4096), first = new Uint8Array(4096), len = new Uint16Array(4096);
    for (let i = 0; i < clear; i++) { prefix[i] = -1; suffix[i] = i; first[i] = i; len[i] = 1; }
    const out = new Uint8Array(count);
    let o = 0, size = minCodeSize + 1, next = eoi + 1, prev = -1, p = 0, buf = 0, nb = 0;
    const put = (code) => {
      const L = len[code];
      let c = code;
      for (let j = L - 1; j >= 0; j--) { if (o + j < count) out[o + j] = suffix[c]; c = prefix[c]; }
      o += L;
    };
    while (o < count) {
      while (nb < size && p < bytes.length) { buf |= bytes[p++] << nb; nb += 8; }
      if (nb < size) break;
      const code = buf & ((1 << size) - 1);
      buf >>>= size; nb -= size;
      if (code === clear) { size = minCodeSize + 1; next = eoi + 1; prev = -1; continue; }
      if (code === eoi) break;
      if (prev < 0) {
        if (code >= clear) throw new Error('Corrupt GIF data');
        out[o++] = code; prev = code; continue;
      }
      let f;
      if (code < next) { put(code); f = first[code]; }
      else if (code === next) { f = first[prev]; put(prev); if (o < count) out[o] = f; o++; }
      else throw new Error('Corrupt GIF data');
      if (next < 4096) {
        prefix[next] = prev; suffix[next] = f; first[next] = first[prev]; len[next] = len[prev] + 1; next++;
        if (next === (1 << size) && size < 12) size++;
      }
      prev = code;
    }
    return out;
  }

  // GIF89a writer. Every frame gets its own colour table (up to 256 colours) and covers the whole canvas.
  // Frames with see-through pixels (alpha < 128) use a transparent colour and disposal "restore to background"; when the caller
  // passes transparent: true every frame is disposed that way, so earlier frames never show through a later one.
  function createGifWriter(opts) {
    opts = opts || {};
    const W = Math.round(num(opts.width)), H = Math.round(num(opts.height));
    if (!(W >= 1 && W <= 65535 && H >= 1 && H <= 65535)) throw new Error('GIF size must be 1 to 65535 pixels');
    const buf = new ByteBuffer(1 << 16);
    buf.str('GIF89a'); buf.u16(W); buf.u16(H); buf.u8(0x70); buf.u8(0); buf.u8(0);
    if (opts.loop != null && opts.loop !== false) {
      buf.u8(0x21); buf.u8(0xFF); buf.u8(11); buf.str('NETSCAPE2.0'); buf.u8(3); buf.u8(1);
      buf.u16(clamp(Math.round(num(opts.loop)), 0, 65535)); buf.u8(0);
    }
    let count = 0, done = false;
    return {
      get frames() { return count; },
      addFrame(rgba, fo) {
        if (done) throw new Error('GIF already finished');
        fo = fo || {};
        if (!rgba || rgba.length !== W * H * 4) throw new Error('Frame data must be ' + W + ' x ' + H + ' RGBA');
        let hasT = false;
        if (fo.transparent !== false) for (let p = 3; p < rgba.length; p += 4) if (rgba[p] < 128) { hasT = true; break; }
        const colors = clamp(Math.round(num(fo.colors, 256)), 2, 256);
        const q = quantizeFrame(rgba, hasT ? colors - 1 : colors);
        const nColors = q.palette.length / 3, total = nColors + (hasT ? 1 : 0);
        let bits = 1;
        while ((1 << bits) < total) bits++;
        const ti = hasT ? nColors : -1;
        const idx = mapToPalette(rgba, W, H, q.palette, { dither: !!fo.dither && !q.exact, transparentIndex: ti, exact: q.exact });
        const delay = clamp(Math.round(num(fo.delay, 100) / 10), 0, 65535);
        buf.u8(0x21); buf.u8(0xF9); buf.u8(4); buf.u8((((hasT || fo.transparent === true) ? 2 : 1) << 2) | (hasT ? 1 : 0)); buf.u16(delay); buf.u8(hasT ? ti : 0); buf.u8(0);
        buf.u8(0x2C); buf.u16(0); buf.u16(0); buf.u16(W); buf.u16(H); buf.u8(0x80 | (bits - 1));
        const table = new Uint8Array(3 << bits);
        table.set(q.palette);
        buf.bytes(table);
        const minCode = Math.max(2, bits);
        buf.u8(minCode);
        const data = lzwEncode(idx, minCode);
        for (let o = 0; o < data.length; o += 255) {
          const n = Math.min(255, data.length - o);
          buf.u8(n); buf.bytes(data.subarray(o, o + n));
        }
        buf.u8(0);
        count++;
        return { colors: nColors, transparent: hasT };
      },
      finish() { if (!done) { buf.u8(0x3B); done = true; } return buf.result(); }
    };
  }
  function encodeGif(opts) {
    const w = createGifWriter(opts);
    for (const f of opts.frames || []) w.addFrame(f.data, { delay: f.delay == null ? opts.delay : f.delay, colors: opts.colors, dither: opts.dither, transparent: opts.transparent });
    return w.finish();
  }

  function parseGif(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const u16 = (p) => u8[p] | (u8[p + 1] << 8);
    const sig = String.fromCharCode.apply(null, Array.from(u8.subarray(0, 6)));
    if (!/^GIF8[79]a$/.test(sig)) throw new Error('Not a GIF file');
    const width = u16(6), height = u16(8), packed = u8[10];
    let p = 13, gct = null, loop = null, gce = null;
    if (packed & 0x80) { const size = 3 << ((packed & 7) + 1); gct = u8.slice(p, p + size); p += size; }
    const frames = [];
    const subBlocks = () => {
      const parts = [];
      let n;
      while (p < u8.length && (n = u8[p++]) !== 0) { parts.push(u8.subarray(p, p + n)); p += n; }
      const total = parts.reduce((s, x) => s + x.length, 0), out = new Uint8Array(total);
      let o = 0;
      for (const x of parts) { out.set(x, o); o += x.length; }
      return out;
    };
    while (p < u8.length) {
      const b = u8[p++];
      if (b === 0x3B) break;
      if (b === 0x21) {
        const label = u8[p++];
        if (label === 0xF9) {
          const blk = subBlocks();
          gce = { disposal: (blk[0] >> 2) & 7, transparentIndex: blk[0] & 1 ? blk[3] : -1, delay: (blk[1] | (blk[2] << 8)) * 10 };
        } else if (label === 0xFF) {
          const n = u8[p++];
          const id = String.fromCharCode.apply(null, Array.from(u8.subarray(p, p + n)));
          p += n;
          const data = subBlocks();
          if (id === 'NETSCAPE2.0' && data[0] === 1) loop = data[1] | (data[2] << 8);
        } else subBlocks();
      } else if (b === 0x2C) {
        const left = u16(p), top = u16(p + 2), w = u16(p + 4), h = u16(p + 6), pk = u8[p + 8];
        p += 9;
        let lct = null;
        if (pk & 0x80) { const size = 3 << ((pk & 7) + 1); lct = u8.slice(p, p + size); p += size; }
        const minCode = u8[p++];
        const indices = lzwDecode(subBlocks(), minCode, w * h);
        frames.push({ left: left, top: top, width: w, height: h, interlaced: !!(pk & 0x40), palette: lct || gct, indices: indices,
          delay: gce ? gce.delay : 0, disposal: gce ? gce.disposal : 0, transparentIndex: gce ? gce.transparentIndex : -1 });
        gce = null;
      } else throw new Error('Unexpected GIF block 0x' + b.toString(16));
    }
    return { width: width, height: height, loop: loop, globalPalette: gct, frames: frames };
  }

  /* ---------- ZIP (stored entries) ---------- */
  const CRC_TABLE = (function () {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(u8) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function utf8(s) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s);
    const e = unescape(encodeURIComponent(s)), a = new Uint8Array(e.length);
    for (let i = 0; i < e.length; i++) a[i] = e.charCodeAt(i);
    return a;
  }
  function zip(files) {
    const buf = new ByteBuffer(1 << 16), central = [];
    const used = new Set();
    for (const f of files || []) {
      let name = String(f.name || 'file').replace(/\\/g, '/').replace(/^\/+/, '');
      if (used.has(name)) { const m = /^(.*?)(\.[^.\/]*)?$/.exec(name); let i = 2; while (used.has(m[1] + '-' + i + (m[2] || ''))) i++; name = m[1] + '-' + i + (m[2] || ''); }
      used.add(name);
      const data = f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data || 0);
      const nm = utf8(name), crc = crc32(data);
      const d = f.date instanceof Date && !isNaN(f.date) ? f.date : new Date();
      const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
      const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
      const offset = buf.n;
      buf.u32(0x04034b50); buf.u16(20); buf.u16(0x0800); buf.u16(0); buf.u16(time); buf.u16(date);
      buf.u32(crc); buf.u32(data.length); buf.u32(data.length); buf.u16(nm.length); buf.u16(0);
      buf.bytes(nm); buf.bytes(data);
      central.push({ nm: nm, crc: crc, size: data.length, time: time, date: date, offset: offset });
    }
    const cdStart = buf.n;
    for (const c of central) {
      buf.u32(0x02014b50); buf.u16(20); buf.u16(20); buf.u16(0x0800); buf.u16(0); buf.u16(c.time); buf.u16(c.date);
      buf.u32(c.crc); buf.u32(c.size); buf.u32(c.size); buf.u16(c.nm.length); buf.u16(0); buf.u16(0); buf.u16(0); buf.u16(0);
      buf.u32(0); buf.u32(c.offset); buf.bytes(c.nm);
    }
    const cdSize = buf.n - cdStart;
    buf.u32(0x06054b50); buf.u16(0); buf.u16(0); buf.u16(central.length); buf.u16(central.length);
    buf.u32(cdSize); buf.u32(cdStart); buf.u16(0);
    return buf.result();
  }

  /* ---------- SVG optimiser (no DOM) ---------- */
  function formatNumber(n, precision) {
    n = Number(n);
    if (!Number.isFinite(n)) return String(n);
    const p = clamp(Math.round(num(precision, 3)), 0, 10);
    let s = Number(n.toFixed(p)).toString();
    if (/e/i.test(s)) s = n.toFixed(p).replace(/\.?0+$/, '');
    if (s === '-0') s = '0';
    return s.replace(/^(-?)0\.(\d)/, '$1.$2');
  }

  const NUM_RE = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
  function joinNumbers(parts) { // minimal separators between formatted numbers
    let out = '';
    for (const s of parts) {
      if (out && !(s[0] === '-' || (s[0] === '.' && /[.eE]/.test(lastNumber(out))))) out += ' ';
      out += s;
    }
    return out;
  }
  function lastNumber(s) { const m = /[-+]?[\d.]+(?:[eE][-+]?\d+)?$/.exec(s); return m ? m[0] : ''; }

  const PATH_ARITY = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
  function parsePath(d) {
    const segs = [];
    const s = String(d);
    let i = 0, cmd = null;
    const n = s.length;
    const sep = () => { while (i < n && (s[i] === ' ' || s[i] === ',' || s[i] === '\t' || s[i] === '\n' || s[i] === '\r' || s[i] === '\f')) i++; };
    const numRe = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/y;
    const readNum = () => {
      sep(); numRe.lastIndex = i;
      const m = numRe.exec(s);
      if (!m) throw new Error('Bad path data near "' + s.slice(i, i + 12) + '"');
      i = numRe.lastIndex;
      return parseFloat(m[0]);
    };
    const readFlag = () => {
      sep();
      if (s[i] === '0' || s[i] === '1') return +s[i++];
      throw new Error('Bad arc flag in path data');
    };
    for (;;) {
      sep();
      if (i >= n) break;
      const c = s[i];
      if (/[A-Za-z]/.test(c)) {
        if (!(c.toUpperCase() in PATH_ARITY)) throw new Error('Unknown path command ' + c);
        cmd = c; i++;
        if (c === 'Z' || c === 'z') { segs.push({ c: c, a: [] }); cmd = null; continue; }
      } else if (cmd === null) throw new Error('Path data must start with a command');
      const U = cmd.toUpperCase();
      const a = [];
      for (let k = 0; k < PATH_ARITY[U]; k++) a.push(U === 'A' && (k === 3 || k === 4) ? readFlag() : readNum());
      segs.push({ c: cmd, a: a });
      if (cmd === 'M') cmd = 'L'; else if (cmd === 'm') cmd = 'l';
    }
    if (segs.length && segs[0].c.toUpperCase() !== 'M') throw new Error('Path data must start with M');
    return segs;
  }

  // Rounds absolute positions, then writes relative commands as differences of rounded positions, so rounding
  // errors never add up along a path. Command letters are kept (relative stays relative).
  function minifyPathData(d, precision) {
    const segs = parsePath(d);
    const p = clamp(Math.round(num(precision, 3)), 0, 10);
    const R = (v) => Number(v.toFixed(p));
    let cx = 0, cy = 0, sx = 0, sy = 0, rcx = 0, rcy = 0, rsx = 0, rsy = 0;
    let out = '', last = '';
    for (let idx = 0; idx < segs.length; idx++) {
      const sg = segs[idx], U = sg.c.toUpperCase(), rel = sg.c !== U, a = sg.a;
      const nums = [];
      const point = (x, y) => { // x, y relative or absolute as given -> push formatted
        const ax = rel ? cx + x : x, ay = rel ? cy + y : y;
        const X = R(ax), Y = R(ay);
        nums.push(formatNumber(rel ? X - rcx : X, p), formatNumber(rel ? Y - rcy : Y, p));
        return [ax, ay, X, Y];
      };
      let end = null;
      if (U === 'Z') { cx = sx; cy = sy; rcx = rsx; rcy = rsy; }
      else if (U === 'H') {
        const ax = rel ? cx + a[0] : a[0], X = R(ax);
        nums.push(formatNumber(rel ? X - rcx : X, p)); cx = ax; rcx = X;
      } else if (U === 'V') {
        const ay = rel ? cy + a[0] : a[0], Y = R(ay);
        nums.push(formatNumber(rel ? Y - rcy : Y, p)); cy = ay; rcy = Y;
      } else if (U === 'A') {
        nums.push(formatNumber(a[0], p), formatNumber(a[1], p), formatNumber(a[2], p), String(a[3]), String(a[4]));
        end = point(a[5], a[6]);
      } else {
        for (let k = 0; k < a.length - 2; k += 2) point(a[k], a[k + 1]);
        end = point(a[a.length - 2], a[a.length - 1]);
      }
      if (end) {
        cx = end[0]; cy = end[1]; rcx = end[2]; rcy = end[3];
        if (U === 'M') { sx = cx; sy = cy; rsx = rcx; rsy = rcy; }
      }
      const letter = sg.c;
      const implicit = (letter === last && U !== 'M' && U !== 'Z') || (last === 'M' && letter === 'L') || (last === 'm' && letter === 'l');
      const body = joinNumbers(nums);
      if (implicit) out += (body[0] === '-' || (body[0] === '.' && /[.eE]/.test(lastNumber(out))) ? '' : ' ') + body;
      else out += letter + body;
      last = letter;
    }
    return out;
  }

  function tokenizeXml(src) {
    const tokens = [];
    const s = String(src);
    const n = s.length;
    let i = 0;
    while (i < n) {
      if (s[i] !== '<') {
        const e = s.indexOf('<', i), end = e < 0 ? n : e;
        tokens.push({ t: 'text', v: s.slice(i, end) });
        i = end; continue;
      }
      if (s.startsWith('<!--', i)) {
        const e = s.indexOf('-->', i + 4);
        if (e < 0) throw new Error('A comment is not closed (missing -->).');
        tokens.push({ t: 'comment', v: s.slice(i, e + 3) }); i = e + 3; continue;
      }
      if (s.startsWith('<![CDATA[', i)) {
        const e = s.indexOf(']]>', i + 9);
        if (e < 0) throw new Error('A CDATA section is not closed.');
        tokens.push({ t: 'cdata', v: s.slice(i, e + 3) }); i = e + 3; continue;
      }
      if (s.startsWith('<?', i)) {
        const e = s.indexOf('?>', i + 2);
        if (e < 0) throw new Error('A processing instruction is not closed.');
        tokens.push({ t: 'pi', v: s.slice(i, e + 2) }); i = e + 2; continue;
      }
      if (s.startsWith('<!', i)) {
        let j = i + 2, depth = 0;
        while (j < n) {
          const c = s[j];
          if (c === '"' || c === "'") { const q = s.indexOf(c, j + 1); if (q < 0) throw new Error('The DOCTYPE is not closed.'); j = q; }
          else if (c === '[') depth++;
          else if (c === ']') depth--;
          else if (c === '>' && depth <= 0) break;
          j++;
        }
        if (j >= n) throw new Error('The DOCTYPE is not closed.');
        tokens.push({ t: 'doctype', v: s.slice(i, j + 1) }); i = j + 1; continue;
      }
      if (s[i + 1] === '/') {
        const e = s.indexOf('>', i);
        if (e < 0) throw new Error('A closing tag is not finished.');
        tokens.push({ t: 'close', name: s.slice(i + 2, e).trim() }); i = e + 1; continue;
      }
      // start tag
      let j = i + 1;
      while (j < n && !/[\s/>]/.test(s[j])) j++;
      const name = s.slice(i + 1, j);
      if (!name) throw new Error('Unexpected "<" at character ' + i + '.');
      const attrs = [];
      let self = false;
      for (;;) {
        while (j < n && /\s/.test(s[j])) j++;
        if (j >= n) throw new Error('The <' + name + '> tag is not closed.');
        if (s[j] === '>') { j++; break; }
        if (s[j] === '/' && s[j + 1] === '>') { self = true; j += 2; break; }
        let k = j;
        while (k < n && !/[\s=/>]/.test(s[k])) k++;
        const an = s.slice(j, k);
        if (!an) throw new Error('Bad attribute in <' + name + '>.');
        j = k;
        while (j < n && /\s/.test(s[j])) j++;
        let value = null, q = '"';
        if (s[j] === '=') {
          j++;
          while (j < n && /\s/.test(s[j])) j++;
          if (s[j] === '"' || s[j] === "'") {
            q = s[j];
            const e = s.indexOf(q, j + 1);
            if (e < 0) throw new Error('An attribute value in <' + name + '> is not closed.');
            value = s.slice(j + 1, e); j = e + 1;
          } else {
            let e = j;
            while (e < n && !/[\s>]/.test(s[e]) && !(s[e] === '/' && s[e + 1] === '>')) e++;
            value = s.slice(j, e); j = e;
            if (value.indexOf('"') >= 0) q = "'";
          }
        }
        attrs.push({ name: an, value: value == null ? '' : value, q: q });
      }
      tokens.push({ t: 'open', name: name, attrs: attrs, self: self });
      i = j;
    }
    return tokens;
  }

  function buildTree(tokens) {
    const root = { type: 'root', name: '#root', children: [], attrs: [] };
    const stack = [root];
    for (const tk of tokens) {
      const parent = stack[stack.length - 1];
      if (tk.t === 'open') {
        const el = { type: 'el', name: tk.name, attrs: tk.attrs, children: [], parent: parent };
        parent.children.push(el);
        if (!tk.self) stack.push(el);
      } else if (tk.t === 'close') {
        if (stack.length < 2 || parent.name !== tk.name) throw new Error('Mismatched closing tag </' + tk.name + '>' + (stack.length > 1 ? ' (expected </' + parent.name + '>)' : '') + '.');
        stack.pop();
      } else parent.children.push({ type: tk.t, v: tk.v, parent: parent });
    }
    if (stack.length !== 1) throw new Error('The <' + stack[stack.length - 1].name + '> element is not closed.');
    return root;
  }

  const EDITOR_NS = [
    'http://www.inkscape.org/namespaces/inkscape', 'http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd',
    'http://www.bohemiancoding.com/sketch/ns', 'http://www.serif.com/', 'http://www.vectornator.io',
    'http://ns.adobe.com/AdobeIllustrator/10.0/', 'http://ns.adobe.com/AdobeSVGViewerExtensions/3.0/',
    'http://ns.adobe.com/Extensibility/1.0/', 'http://ns.adobe.com/Graphs/1.0/', 'http://ns.adobe.com/Variables/1.0/',
    'http://ns.adobe.com/SaveForWeb/1.0/', 'http://ns.adobe.com/ImageReplacement/1.0/',
    'http://ns.adobe.com/GenericCustomNamespace/1.0/', 'http://ns.adobe.com/XPath/1.0/'
  ];
  // Attributes whose whole value is a list of numbers (with optional units); only these are rounded.
  const NUMBER_ATTRS = new Set(['x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'fx', 'fy', 'fr', 'width', 'height',
    'dx', 'dy', 'stroke-width', 'stroke-dashoffset', 'stroke-dasharray', 'stroke-miterlimit', 'opacity', 'fill-opacity',
    'stroke-opacity', 'stop-opacity', 'flood-opacity', 'offset', 'font-size', 'letter-spacing', 'word-spacing', 'k1', 'k2', 'k3',
    'k4', 'stdDeviation', 'radius', 'scale', 'refX', 'refY', 'markerWidth', 'markerHeight', 'startOffset', 'textLength',
    'pathLength', 'viewBox', 'points', 'baseFrequency', 'surfaceScale', 'diffuseConstant', 'specularConstant', 'specularExponent',
    'elevation', 'azimuth', 'limitingConeAngle', 'pointsAtX', 'pointsAtY', 'pointsAtZ', 'z']);
  const TRANSFORM_ATTRS = new Set(['transform', 'gradientTransform', 'patternTransform']);
  const COLOR_ATTRS = new Set(['fill', 'stroke', 'stop-color', 'flood-color', 'lighting-color', 'color']);
  const TEXT_ELEMENTS = new Set(['text', 'tspan', 'textPath', 'title', 'desc', 'style', 'script', 'foreignObject', 'pre']);
  const LIST_RE = /^[\s,]*(?:[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?(?:px|pt|pc|mm|cm|in|em|ex|rem|%|deg)?[\s,]*)+$/;
  const TRANSFORM_RE = /^\s*(?:(?:matrix|translate|scale|rotate|skewX|skewY)\s*\([^()]*\)[\s,]*)+$/;

  function roundList(v, p) {
    if (!LIST_RE.test(v)) return v;
    const parts = [];
    const re = /([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)(px|pt|pc|mm|cm|in|em|ex|rem|%|deg)?/g;
    let m;
    while ((m = re.exec(v))) parts.push(formatNumber(parseFloat(m[1]), p) + (m[2] || ''));
    return parts.length === 1 ? parts[0] : parts.join(' ');
  }
  function roundTransform(v, p) {
    if (!TRANSFORM_RE.test(v)) return v;
    return v.replace(/(\w+)\s*\(([^()]*)\)[\s,]*/g, (all, fn, args) => {
      const nums = (args.match(NUM_RE) || []).map((x) => formatNumber(parseFloat(x), p));
      return fn + '(' + nums.join(' ') + ')';
    }).trim();
  }

  function optimizeSvg(src, opts) {
    opts = opts || {};
    const precision = clamp(Math.round(num(opts.precision, 3)), 0, 8);
    const removeComments = opts.removeComments !== false;
    const removeMetadata = opts.removeMetadata !== false;
    const removeTitleDesc = !!opts.removeTitleDesc;
    const text = String(src == null ? '' : src).replace(/^\uFEFF/, '');
    const root = buildTree(tokenizeXml(text));
    const svgEl = root.children.find((c) => c.type === 'el');
    if (!svgEl || svgEl.name.replace(/^.*:/, '') !== 'svg') throw new Error('This does not look like an SVG file (no <svg> root element).');
    const stats = { comments: 0, metadata: 0, editorData: 0, emptyAttrs: 0, emptyGroups: 0, numbers: 0 };

    // namespace prefixes declared for editor data
    const editorPrefixes = new Set();
    const collectNs = (el) => {
      for (const a of el.attrs) if (a.name.startsWith('xmlns:') && EDITOR_NS.indexOf(a.value.trim()) >= 0) editorPrefixes.add(a.name.slice(6));
      for (const c of el.children) if (c.type === 'el') collectNs(c);
    };
    collectNs(svgEl);
    const prefixOf = (name) => { const k = name.indexOf(':'); return k > 0 ? name.slice(0, k) : ''; };

    // precision: tiny drawings (viewBox under 10 units) keep two more decimals
    let p = precision;
    const vb = svgEl.attrs.find((a) => a.name === 'viewBox');
    if (vb) {
      const v = (vb.value.match(NUM_RE) || []).map(Number);
      if (v.length === 4 && Math.max(Math.abs(v[2]), Math.abs(v[3])) > 0 && Math.max(Math.abs(v[2]), Math.abs(v[3])) < 10) p = Math.min(8, precision + 2);
    }
    const tp = Math.max(p + 2, 5);

    const walk = (el, inText, preserve) => {
      const kids = [];
      for (const c of el.children) {
        if (c.type === 'comment') {
          if (removeComments && !c.v.startsWith('<!--!')) { stats.comments++; continue; }
          kids.push(c); continue;
        }
        if (c.type === 'text') {
          if (!inText && !preserve && !c.v.trim()) continue;
          kids.push(c); continue;
        }
        if (c.type !== 'el') { kids.push(c); continue; }
        const local = c.name.replace(/^.*:/, '');
        const pre = prefixOf(c.name);
        if (removeMetadata && (local === 'metadata' && !pre)) { stats.metadata++; continue; }
        if (removeMetadata && pre && editorPrefixes.has(pre)) { stats.editorData++; continue; }
        if (removeTitleDesc && !pre && (local === 'title' || local === 'desc')) { stats.metadata++; continue; }
        // attributes
        const attrs = [];
        let keepSpace = preserve;
        for (const a of c.attrs) {
          const ap = prefixOf(a.name);
          if (removeMetadata && ap && ap !== 'xmlns' && editorPrefixes.has(ap)) { stats.editorData++; continue; }
          if (removeMetadata && a.name.startsWith('xmlns:') && editorPrefixes.has(a.name.slice(6))) { stats.editorData++; continue; }
          if (a.name === 'xml:space') keepSpace = a.value === 'preserve';
          if (!a.name.startsWith('xmlns') && !a.value.trim() && a.name !== 'alt') { stats.emptyAttrs++; continue; }
          let v = a.value;
          if (!pre) {
            try {
              if (a.name === 'd' && (local === 'path' || local === 'glyph' || local === 'missing-glyph')) v = minifyPathData(v, p);
              else if (TRANSFORM_ATTRS.has(a.name)) v = roundTransform(v, tp);
              else if (NUMBER_ATTRS.has(a.name) && !(a.name === 'scale' && local !== 'feDisplacementMap') && !(a.name === 'offset' && local !== 'stop' && local !== 'feFuncR' && local !== 'feFuncG' && local !== 'feFuncB' && local !== 'feFuncA')) v = roundList(v, p);
              else if (COLOR_ATTRS.has(a.name)) {
                const m = /^\s*#([0-9a-fA-F])\1([0-9a-fA-F])\2([0-9a-fA-F])\3\s*$/.exec(v);
                if (m) v = ('#' + m[1] + m[2] + m[3]).toLowerCase();
                else if (/^\s*#[0-9a-fA-F]{6}\s*$/.test(v)) v = v.trim().toLowerCase();
              }
            } catch (err) { v = a.value; }
          }
          if (v !== a.value) stats.numbers++;
          attrs.push({ name: a.name, value: v, q: v.indexOf(a.q) >= 0 ? (a.q === '"' ? "'" : '"') : a.q });
        }
        const node = { type: 'el', name: c.name, attrs: attrs, children: walk(c, inText || TEXT_ELEMENTS.has(local), keepSpace) };
        if (!pre && (local === 'g' || local === 'defs') && !node.children.length && !attrs.some((a) => a.name === 'id')) { stats.emptyGroups++; continue; }
        kids.push(node);
      }
      return kids;
    };
    const topKids = [];
    for (const c of root.children) {
      if (c.type === 'text') continue;
      if (c.type === 'pi' && /^<\?xml\s/i.test(c.v)) continue;
      if (c.type === 'doctype' && c.v.indexOf('[') < 0) continue;
      if (c.type === 'comment' && removeComments && !c.v.startsWith('<!--!')) { stats.comments++; continue; }
      if (c === svgEl) {
        const wrapper = { type: 'root', children: [c] };
        topKids.push.apply(topKids, walk(wrapper, false, false));
        continue;
      }
      topKids.push(c);
    }
    // drop namespace declarations whose prefix is no longer used
    const used = new Set();
    const scan = (nodes) => { for (const c of nodes) if (c.type === 'el') { used.add(prefixOf(c.name)); for (const a of c.attrs) if (!a.name.startsWith('xmlns')) used.add(prefixOf(a.name)); scan(c.children); } };
    scan(topKids);
    const prune = (nodes) => { for (const c of nodes) if (c.type === 'el') { c.attrs = c.attrs.filter((a) => { if (a.name.startsWith('xmlns:') && !used.has(a.name.slice(6))) { stats.editorData++; return false; } return true; }); prune(c.children); } };
    prune(topKids);

    const out = [];
    const ser = (nodes) => {
      for (const c of nodes) {
        if (c.type !== 'el') { out.push(c.v); continue; }
        out.push('<' + c.name);
        for (const a of c.attrs) out.push(' ' + a.name + '=' + a.q + a.value + a.q);
        if (!c.children.length) out.push('/>');
        else { out.push('>'); ser(c.children); out.push('</' + c.name + '>'); }
      }
    };
    ser(topKids);
    const output = out.join('');
    const before = utf8(text).length, after = utf8(output).length;
    stats.bytesBefore = before; stats.bytesAfter = after; stats.saved = before - after;
    stats.percent = before ? Math.round((before - after) / before * 1000) / 10 : 0;
    stats.precision = p;
    return { output: output, stats: stats };
  }

  /* ---------- image metadata (EXIF, GPS, XMP, IPTC) ---------- */
  function ascii(u8, p, n) { let t = ''; for (let i = 0; i < n && p + i < u8.length; i++) t += String.fromCharCode(u8[p + i]); return t; }
  function sniffFormat(u8) {
    if (u8.length > 3 && u8[0] === 0xFF && u8[1] === 0xD8) return 'jpeg';
    if (u8.length > 8 && ascii(u8, 0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
    if (u8.length > 12 && ascii(u8, 0, 4) === 'RIFF' && ascii(u8, 8, 4) === 'WEBP') return 'webp';
    if (ascii(u8, 0, 4) === 'GIF8') return 'gif';
    return 'other';
  }

  // Minimal TIFF / EXIF reader: IFD0, the EXIF IFD and the GPS IFD.
  function readTiff(u8, start, end) {
    const L = end - start;
    if (L < 8) return null;
    const bo = ascii(u8, start, 2);
    if (bo !== 'II' && bo !== 'MM') return null;
    const le = bo === 'II';
    const dv = new DataView(u8.buffer, u8.byteOffset + start, L);
    const u16 = (o) => dv.getUint16(o, le), u32 = (o) => dv.getUint32(o, le);
    if (u16(2) !== 42) return null;
    const SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
    const seen = new Set();
    const ifd = (off) => {
      const out = new Map();
      if (!off || off + 2 > L || seen.has(off)) return out;
      seen.add(off);
      const n = u16(off);
      for (let i = 0; i < n && i < 512; i++) {
        const e = off + 2 + i * 12;
        if (e + 12 > L) break;
        const tag = u16(e), type = u16(e + 2), count = u32(e + 4), size = (SIZES[type] || 0) * count;
        if (!size || size > L) continue;
        const vo = size <= 4 ? e + 8 : u32(e + 8);
        if (vo + size > L) continue;
        let v;
        if (type === 2) v = ascii(u8, start + vo, count).replace(/\0[\s\S]*$/, '').trim();
        else if (type === 3) v = count === 1 ? u16(vo) : Array.from({ length: Math.min(count, 64) }, (_, k) => u16(vo + 2 * k));
        else if (type === 4) v = count === 1 ? u32(vo) : Array.from({ length: Math.min(count, 64) }, (_, k) => u32(vo + 4 * k));
        else if (type === 5 || type === 10) {
          const arr = [];
          for (let k = 0; k < Math.min(count, 64); k++) {
            const a = type === 5 ? u32(vo + 8 * k) : dv.getInt32(vo + 8 * k, le), b = type === 5 ? u32(vo + 8 * k + 4) : dv.getInt32(vo + 8 * k + 4, le);
            arr.push(b ? a / b : 0);
          }
          v = count === 1 ? arr[0] : arr;
        } else if (type === 1 || type === 7) v = Array.from(u8.subarray(start + vo, start + vo + Math.min(count, 64)));
        else continue;
        out.set(tag, v);
      }
      return out;
    };
    const ifd0 = ifd(u32(4));
    return { ifd0: ifd0, exif: ifd(ifd0.get(0x8769)), gps: ifd(ifd0.get(0x8825)) };
  }

  function gpsDecimal(dms, ref) {
    if (!Array.isArray(dms) || dms.length < 3) return null;
    const v = dms[0] + dms[1] / 60 + dms[2] / 3600;
    return /[SW]/i.test(String(ref || '')) ? -v : v;
  }
  function tiffItems(t, items, where) {
    if (!t) return 1;
    const g = (m, k) => (m.has(k) ? m.get(k) : null);
    const make = g(t.ifd0, 0x010F), model = g(t.ifd0, 0x0110);
    if (make || model) items.push({ label: 'Camera', value: [make, model && make && String(model).indexOf(make) === 0 ? String(model).slice(String(make).length).trim() : model].filter(Boolean).join(' '), sensitive: false });
    const lens = g(t.exif, 0xA434);
    if (lens) items.push({ label: 'Lens', value: String(lens), sensitive: false });
    const serial = g(t.exif, 0xA431) || g(t.exif, 0xA435);
    if (serial) items.push({ label: 'Camera serial number', value: String(serial), sensitive: true });
    const date = g(t.exif, 0x9003) || g(t.ifd0, 0x0132);
    if (date) items.push({ label: 'Date taken', value: String(date), sensitive: true });
    const sw = g(t.ifd0, 0x0131);
    if (sw) items.push({ label: 'Software', value: String(sw), sensitive: false });
    const artist = g(t.ifd0, 0x013B), copy = g(t.ifd0, 0x8298);
    if (artist) items.push({ label: 'Author', value: String(artist), sensitive: true });
    if (copy) items.push({ label: 'Copyright', value: String(copy), sensitive: false });
    const desc = g(t.ifd0, 0x010E);
    if (desc) items.push({ label: 'Description', value: String(desc).slice(0, 80), sensitive: true });
    const lat = gpsDecimal(g(t.gps, 2), g(t.gps, 1)), lon = gpsDecimal(g(t.gps, 4), g(t.gps, 3));
    if (lat != null && lon != null && (lat || lon)) items.push({ label: 'GPS location', value: lat.toFixed(6) + ', ' + lon.toFixed(6), sensitive: true, lat: lat, lon: lon });
    else if (t.gps.size) items.push({ label: 'GPS data', value: 'present', sensitive: true });
    const other = t.ifd0.size + t.exif.size;
    if (other) items.push({ label: 'EXIF tags' + (where ? ' (' + where + ')' : ''), value: other + (other === 1 ? ' tag' : ' tags'), sensitive: false });
    const o = g(t.ifd0, 0x0112);
    return typeof o === 'number' && o >= 1 && o <= 8 ? o : 1;
  }

  function jpegSegments(u8) {
    const segs = [];
    let p = 2;
    while (p < u8.length) {
      if (u8[p] !== 0xFF) throw new Error('This JPEG is damaged (no marker at byte ' + p + ').');
      while (p + 1 < u8.length && u8[p + 1] === 0xFF) p++;
      const m = u8[p + 1];
      if (m === 0xD9) { segs.push({ m: m, start: p, end: p + 2 }); return { segs: segs, end: p + 2 }; }
      if (m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { segs.push({ m: m, start: p, end: p + 2 }); p += 2; continue; }
      if (p + 4 > u8.length) break;
      const len = (u8[p + 2] << 8) | u8[p + 3];
      let end = p + 2 + len;
      if (len < 2 || end > u8.length) throw new Error('This JPEG is damaged (a segment runs past the end).');
      if (m === 0xDA) {
        let q = end;
        while (q + 1 < u8.length && !(u8[q] === 0xFF && u8[q + 1] !== 0 && !(u8[q + 1] >= 0xD0 && u8[q + 1] <= 0xD7))) q++;
        end = q + 1 < u8.length ? q : u8.length;
      }
      segs.push({ m: m, start: p, end: end, data: p + 4 });
      p = end;
    }
    return { segs: segs, end: u8.length };
  }
  function pngChunks(u8) {
    const out = [];
    let p = 8;
    while (p + 12 <= u8.length) {
      const n = ((u8[p] << 24) | (u8[p + 1] << 16) | (u8[p + 2] << 8) | u8[p + 3]) >>> 0;
      const type = ascii(u8, p + 4, 4), end = p + 12 + n;
      if (end > u8.length) throw new Error('This PNG is damaged (a chunk runs past the end).');
      out.push({ type: type, start: p, end: end, data: p + 8, n: n });
      p = end;
      if (type === 'IEND') break;
    }
    return { chunks: out, end: p };
  }
  function webpChunks(u8) {
    const out = [];
    let p = 12;
    while (p + 8 <= u8.length) {
      const type = ascii(u8, p, 4), n = (u8[p + 4] | (u8[p + 5] << 8) | (u8[p + 6] << 16) | (u8[p + 7] << 24)) >>> 0;
      const end = Math.min(u8.length, p + 8 + n + (n & 1));
      out.push({ type: type, start: p, end: end, data: p + 8, n: n });
      p = end;
    }
    return out;
  }
  function exifStart(u8, p, end) { return ascii(u8, p, 6) === 'Exif\0\0' ? p + 6 : p; }

  // What is hidden in an image file. Returns {format, items: [{label, value, sensitive}], orientation, gps}.
  function inspectImageMetadata(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const format = sniffFormat(u8), items = [];
    let orientation = 1;
    if (format === 'jpeg') {
      const js = jpegSegments(u8);
      for (const s of js.segs) {
        if (!s.data) continue;
        const id = ascii(u8, s.data, 30);
        if (s.m === 0xE1 && id.indexOf('Exif\0') === 0) orientation = tiffItems(readTiff(u8, s.data + 6, s.end), items);
        else if (s.m === 0xE1 && id.indexOf('http://ns.adobe.com/xap/1.0/') === 0) items.push({ label: 'XMP metadata', value: formatBytes(s.end - s.start), sensitive: true });
        else if (s.m === 0xE1) items.push({ label: 'Extra XMP data', value: formatBytes(s.end - s.start), sensitive: true });
        else if (s.m === 0xED) items.push({ label: 'IPTC / Photoshop data', value: formatBytes(s.end - s.start), sensitive: true });
        else if (s.m === 0xE2 && id.indexOf('ICC_PROFILE') === 0) items.push({ label: 'Color profile (ICC)', value: 'kept', sensitive: false, kept: true });
        else if (s.m === 0xE2 && id.indexOf('MPF') === 0) items.push({ label: 'Extra images (MPF)', value: 'present', sensitive: true });
        else if (s.m === 0xFE) items.push({ label: 'Comment', value: ascii(u8, s.data, Math.min(80, s.end - s.data)).replace(/[^\x20-\x7e]+/g, ' ').trim() || '(binary)', sensitive: true });
        else if (s.m >= 0xE3 && s.m <= 0xEF && s.m !== 0xEE) items.push({ label: 'App data (APP' + (s.m - 0xE0) + ')', value: formatBytes(s.end - s.start), sensitive: true });
      }
      if (js.end < u8.length - 2) items.push({ label: 'Data after the image', value: formatBytes(u8.length - js.end), sensitive: true });
    } else if (format === 'png') {
      const pc = pngChunks(u8);
      const keys = [];
      for (const c of pc.chunks) {
        if (c.type === 'tEXt' || c.type === 'zTXt' || c.type === 'iTXt') { let k = ''; for (let i = c.data; i < c.end - 4 && u8[i] && k.length < 40; i++) k += String.fromCharCode(u8[i]); keys.push(k); }
        else if (c.type === 'eXIf') orientation = tiffItems(readTiff(u8, exifStart(u8, c.data), c.end - 4), items);
        else if (c.type === 'tIME') items.push({ label: 'Last modified time', value: ((u8[c.data] << 8) | u8[c.data + 1]) + '-' + String(u8[c.data + 2]).padStart(2, '0') + '-' + String(u8[c.data + 3]).padStart(2, '0'), sensitive: true });
        else if (c.type === 'iCCP') items.push({ label: 'Color profile (ICC)', value: 'kept', sensitive: false, kept: true });
        else if (c.type === 'caBX') items.push({ label: 'Content credentials (C2PA)', value: formatBytes(c.n), sensitive: true });
      }
      if (keys.length) items.push({ label: 'Text fields', value: keys.join(', '), sensitive: true });
      if (pc.end < u8.length) items.push({ label: 'Data after the image', value: formatBytes(u8.length - pc.end), sensitive: true });
    } else if (format === 'webp') {
      for (const c of webpChunks(u8)) {
        if (c.type === 'EXIF') orientation = tiffItems(readTiff(u8, exifStart(u8, c.data), Math.min(c.end, c.data + c.n)), items);
        else if (c.type === 'XMP ') items.push({ label: 'XMP metadata', value: formatBytes(c.n), sensitive: true });
        else if (c.type === 'ICCP') items.push({ label: 'Color profile (ICC)', value: 'kept', sensitive: false, kept: true });
      }
    }
    const gps = items.find((i) => i.lat != null);
    return { format: format, items: items, orientation: orientation, gps: gps ? { lat: gps.lat, lon: gps.lon } : null };
  }

  function concat(parts) {
    let n = 0;
    for (const p of parts) n += p.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  // APP1 segment holding only an EXIF Orientation tag, so stripped photos still display the right way up.
  function orientationApp1(o) {
    return Uint8Array.from([0xFF, 0xE1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x4D, 0x4D, 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08,
      0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, o & 255, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  }

  // Removes metadata without re-encoding the picture. JPEG keeps JFIF, Adobe and ICC segments (and an Orientation
  // tag when the photo needs one); PNG drops text, eXIf, tIME and C2PA chunks; WebP drops EXIF and XMP chunks.
  // Throws for other formats. Returns {bytes, format, orientation}.
  function stripMetadata(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const format = sniffFormat(u8);
    if (format === 'jpeg') {
      const info = inspectImageMetadata(u8);
      const js = jpegSegments(u8);
      const parts = [u8.subarray(0, 2)];
      let inserted = info.orientation === 1;
      for (const s of js.segs) {
        const m = s.m;
        let keep = true;
        if (m >= 0xE0 && m <= 0xEF) {
          const id = ascii(u8, s.data, 12);
          keep = (m === 0xE0 && (id.indexOf('JFIF') === 0 || id.indexOf('JFXX') === 0)) || (m === 0xEE && id.indexOf('Adobe') === 0) || (m === 0xE2 && id.indexOf('ICC_PROFILE') === 0);
        } else if (m === 0xFE) keep = false;
        if (!inserted && !(m === 0xE0 && keep)) { parts.push(orientationApp1(info.orientation)); inserted = true; }
        if (keep) parts.push(u8.subarray(s.start, s.end));
      }
      return { bytes: concat(parts), format: format, orientation: info.orientation };
    }
    if (format === 'png') {
      const DROP = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME', 'caBX', 'dSIG']);
      const pc = pngChunks(u8);
      const parts = [u8.subarray(0, 8)];
      for (const c of pc.chunks) if (!DROP.has(c.type)) parts.push(u8.subarray(c.start, c.end));
      return { bytes: concat(parts), format: format, orientation: 1 };
    }
    if (format === 'webp') {
      const parts = [];
      for (const c of webpChunks(u8)) {
        if (c.type === 'EXIF' || c.type === 'XMP ') continue;
        let chunk = u8.slice(c.start, c.end);
        if (c.type === 'VP8X' && chunk.length > 8) chunk[8] &= ~(0x08 | 0x04);
        parts.push(chunk);
      }
      const body = concat(parts), out = new Uint8Array(12 + body.length);
      out.set(u8.subarray(0, 12));
      out.set(body, 12);
      const size = out.length - 8;
      out[4] = size & 255; out[5] = (size >> 8) & 255; out[6] = (size >> 16) & 255; out[7] = (size >>> 24) & 255;
      return { bytes: out, format: format, orientation: 1 };
    }
    throw new Error('Only JPG, PNG and WebP files can be cleaned without re-saving.');
  }

  /* ---------- DOM helpers (browser only) ---------- */
  function hasFiles(e) {
    const t = e && e.dataTransfer && e.dataTransfer.types;
    if (!t) return false;
    for (let i = 0; i < t.length; i++) if (t[i] === 'Files') return true;
    return false;
  }
  let dropGuarded = false;
  // A file dropped outside a drop zone would make the browser open it and leave the page; stop that.
  function guardWindowDrop() {
    if (dropGuarded || typeof root.addEventListener !== 'function') return;
    dropGuarded = true;
    root.addEventListener('dragover', (e) => {
      if (!hasFiles(e) || e.defaultPrevented) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'none'; } catch (err) { /* read-only in some browsers */ }
    });
    root.addEventListener('drop', (e) => { if (hasFiles(e)) e.preventDefault(); });
  }

  // Click, Enter/Space and drag-and-drop on `zone` all lead to onFiles(File[]). Adds role/tabindex when missing.
  function bindDropZone(zone, input, onFiles, opts) {
    opts = opts || {};
    guardWindowDrop();
    if (!zone) return;
    const deliver = (list) => {
      let files = Array.prototype.slice.call(list || []);
      if (opts.accept) files = files.filter(opts.accept);
      if (!files.length) { if (opts.onReject) opts.onReject(list); return; }
      onFiles(opts.multiple ? files : files.slice(0, 1));
    };
    if (!zone.hasAttribute('role')) zone.setAttribute('role', 'button');
    if (!zone.hasAttribute('tabindex')) zone.setAttribute('tabindex', '0');
    if (opts.label && !zone.hasAttribute('aria-label')) zone.setAttribute('aria-label', opts.label);
    const open = () => { if (input) { try { input.value = ''; } catch (err) { /* ignore */ } input.click(); } };
    zone.addEventListener('click', open);
    zone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    let depth = 0;
    zone.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; zone.classList.add('dragover'); });
    zone.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'copy'; } catch (err) { /* ignore */ }
      zone.classList.add('dragover');
    });
    zone.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) zone.classList.remove('dragover'); });
    zone.addEventListener('drop', (e) => {
      e.preventDefault(); e.stopPropagation();
      depth = 0; zone.classList.remove('dragover');
      deliver(e.dataTransfer && e.dataTransfer.files);
    });
    if (input) input.addEventListener('change', () => deliver(input.files));
  }

  function isHeic(file) {
    if (!file) return false;
    return /image\/hei[cf]/i.test(file.type || '') || /\.(heic|heif)$/i.test(file.name || '');
  }
  function unsupportedImageMessage(file) {
    const name = file && file.name ? '"' + file.name + '"' : 'This file';
    if (isHeic(file)) return name + ' is a HEIC photo. Only Safari can open HEIC files in the browser. On an iPhone, set Settings > Camera > Formats to Most Compatible, or share the photo as JPG, then try again.';
    if (file && (/image\/tiff/i.test(file.type || '') || /\.tiff?$/i.test(file.name || ''))) return name + ' is a TIFF image, which most browsers cannot show. Convert it with the TIFF to PDF tool or save it as PNG or JPG first.';
    return name + ' could not be opened as an image. Use a JPG, PNG, WebP, GIF, BMP or SVG file.';
  }
  // Resolves to a decoded <img>. The object URL stays alive with the image (img.btRelease() frees it).
  function loadImageFile(file) {
    return new Promise((resolve, reject) => {
      if (!file) { reject(new Error('No file selected.')); return; }
      if (file.type && !/^image\//i.test(file.type) && !/\.(heic|heif|tiff?|svg|avif|jxl|ico|bmp)$/i.test(file.name || '')) {
        reject(new Error('"' + (file.name || 'This file') + '" is not an image file.'));
        return;
      }
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.decoding = 'async';
      img.btRelease = () => URL.revokeObjectURL(url);
      img.onload = () => {
        if (!(img.naturalWidth > 0 && img.naturalHeight > 0)) { URL.revokeObjectURL(url); reject(new Error('"' + file.name + '" has no width or height.')); return; }
        resolve(img);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(unsupportedImageMessage(file))); };
      img.src = url;
    });
  }
  function releaseImage(img) { if (img && typeof img.btRelease === 'function') img.btRelease(); }

  function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve) => {
      try {
        if (canvas.toBlob) { canvas.toBlob((b) => resolve(b), type, quality); return; }
        const url = canvas.toDataURL(type, quality), bin = atob(url.split(',')[1]), u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        resolve(new Blob([u8], { type: url.slice(5, url.indexOf(';')) }));
      } catch (err) { resolve(null); }
    });
  }
  // JPEG (and any export with a background) is drawn onto a solid colour first, so see-through areas do not turn
  // black. Resolves to the Blob, or null when the browser cannot encode it.
  async function exportCanvas(canvas, opts) {
    opts = opts || {};
    const type = opts.type || 'image/png';
    const solid = /jpe?g/i.test(type) || opts.background;
    let src = canvas;
    if (solid) {
      src = document.createElement('canvas');
      src.width = canvas.width; src.height = canvas.height;
      const ctx = src.getContext('2d');
      ctx.fillStyle = opts.background || '#ffffff';
      ctx.fillRect(0, 0, src.width, src.height);
      ctx.drawImage(canvas, 0, 0);
    }
    return canvasToBlob(src, type, opts.quality);
  }
  const encodeCache = {};
  function canEncode(type) {
    if (!encodeCache[type]) {
      encodeCache[type] = new Promise((resolve) => {
        try {
          const c = document.createElement('canvas'); c.width = 2; c.height = 2;
          canvasToBlob(c, type, 0.8).then((b) => resolve(!!b && b.type === type), () => resolve(false));
        } catch (err) { resolve(false); }
      });
    }
    return encodeCache[type];
  }
  function download(blob, filename) {
    const url = typeof blob === 'string' ? blob : URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename || 'download'; a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (typeof blob !== 'string') setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  function pause(ms) { return new Promise((r) => setTimeout(r, ms || 0)); }
  function nextFrame() { return new Promise((r) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => r()) : setTimeout(r, 16))); }

  const API = {
    version: '2.0.0',
    clamp: clamp, formatBytes: formatBytes, baseName: baseName, rgbToHex: rgbToHex, hexToRgb: hexToRgb, rgbToLab: rgbToLab,
    placeImage: placeImage, fitPixels: fitPixels, splitGrid: splitGrid, searchJpegQuality: searchJpegQuality, padJpeg: padJpeg,
    blurBoxes: blurBoxes, gaussianBlur: gaussianBlur, heightMap: heightMap, normalMap: normalMap,
    filterMatrix: filterMatrix, isIdentityMatrix: isIdentity, applyColorMatrix: applyColorMatrix, applyVignette: applyVignette,
    edgeColor: edgeColor, removeBackground: removeBackground,
    extractPalette: extractPalette, quantize: quantize, mapToPalette: mapToPalette,
    lzwEncode: lzwEncode, lzwDecode: lzwDecode, createGifWriter: createGifWriter, encodeGif: encodeGif, parseGif: parseGif,
    crc32: crc32, zip: zip, sniffFormat: sniffFormat, readTiff: readTiff, inspectImageMetadata: inspectImageMetadata, stripMetadata: stripMetadata,
    formatNumber: formatNumber, parsePath: parsePath, minifyPathData: minifyPathData, optimizeSvg: optimizeSvg,
    guardWindowDrop: guardWindowDrop, bindDropZone: bindDropZone, isHeic: isHeic, unsupportedImageMessage: unsupportedImageMessage,
    loadImageFile: loadImageFile, releaseImage: releaseImage, canvasToBlob: canvasToBlob, exportCanvas: exportCanvas,
    canEncode: canEncode, download: download, pause: pause, nextFrame: nextFrame
  };
  root.ImagesEngine = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
