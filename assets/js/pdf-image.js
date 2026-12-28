/*
 * pdf-image.js - BTPdfImage: images, colour spaces, functions and shadings for the BlueTEXT PDF
 * engine. Plain ES2020, no modules, no dependencies; runs in browsers and in Node (tests).
 * Files never leave the browser. Exposes window.BTPdfImage (and module.exports under Node).
 * Needs BTPdf (pdf-core.js), looked up lazily at call time, so script order does not matter.
 *
 * Objects are pdf-core's: Map dictionaries, arrays, PdfName, PdfRef, PdfString, PdfStream.
 * `doc` is a PdfDoc (only doc.resolve is used; may be null for direct objects). Broken input never
 * throws unless stated below: problems become `warnings` plus a sensible fallback.
 *
 * API
 *   await BTPdfImage.decodeStreamEx(doc, stream) -> {data: Uint8Array, codec, parms, warnings: string[]}
 *       Runs the filter chain: FlateDecode, LZWDecode (EarlyChange; both with PNG predictors 10-15 and
 *       TIFF predictor 2, Colors/BitsPerComponent/Columns), RunLengthDecode, ASCIIHexDecode,
 *       ASCII85Decode, Crypt (identity) and the inline abbreviations (AHx A85 LZW Fl RL CCF DCT), with
 *       per-filter DecodeParms. Stops at the first image codec and returns the still-encoded bytes:
 *       codec = null | 'DCTDecode' | 'JPXDecode' | 'JBIG2Decode' | 'CCITTFaxDecode', parms = that
 *       filter's DecodeParms Map | null. Corrupt data -> partial output + warning.
 *       Throws only for an unknown filter name (err.code = 'UNSUPPORTED_FILTER').
 *   await BTPdfImage.colorSpace(doc, csObj, resources?) -> ColorSpace          (never throws)
 *       csObj: name (device names, abbreviations G/RGB/CMYK, or a resources /ColorSpace key), array or
 *       ref. DeviceGray/RGB/CMYK, CalGray/CalRGB (Gamma, Matrix, WhitePoint; Bradford -> sRGB), Lab (WhitePoint,
 *       Range; Bradford -> sRGB), ICCBased: matrix/TRC RGB and TRC gray profiles (curv/para curves, v2 and v4 —
 *       what Quartz, Adobe and Office embed) are converted to sRGB (relative colorimetric, matches ColorSync);
 *       profiles that are effectively sRGB keep the Device fast paths; LUT/CMYK profiles use /Alternate, else
 *       N -> Device*; Lab profiles detected. Indexed (base + lookup string or
 *       stream), Separation and DeviceN (tint transforms; /All; /None -> cs.invisible = true), Pattern
 *       (optional base). Errors -> Device* by component count (cs.fallback = true, cs.warning).
 *     ColorSpace {name, numComps, isPattern, base (Pattern base / Indexed base | null), kind ('gray' | 'rgb' |
 *       'cmyk' | 'lab' | 'calgray' | 'calrgb' | 'indexed' | 'separation' | 'devicen' | 'pattern' | 'icc'),
 *       range: [min0,max0,...], icc?: converted ICC profile ({n, trc, M, lin, conv}: used by image fast paths),
 *       toRgb(comps, out?, offset?) -> [r,g,b] 0..255 integers. comps are the values the sc/scn operators
 *         take: 0..1 for device spaces and tints, L*a*b* for Lab, the index for Indexed, Range for ICC.
 *       initialColor() -> number[], defaultDecode(bpc) -> image Decode default,
 *       invisible?: true for Separation/DeviceN /None (paint nothing), alt?: ICC/Separation/DeviceN
 *       alternate space, colorant? (Separation), colorants? (DeviceN), hival?/palette? (Indexed: RGB bytes),
 *       fallback?: true + warning when the space could not be parsed}
 *       Results are cached per document (by object reference, or by array identity for direct arrays).
 *       CMYK -> RGB uses a table measured from an ICC (press profile -> sRGB) conversion, like Acrobat/Preview.
 *   await BTPdfImage.fn(doc, fnObj) -> (input: number[]) => number[]
 *       Types 0 (sampled, BitsPerSample 1-32, multilinear interpolation), 2, 3 and 4 (PostScript
 *       calculator, full operator set). An array of 1-output functions is combined. Inputs are clamped to
 *       Domain, outputs to Range. The function carries .nIn .nOut .domain .range.
 *       Throws for a malformed function object; evaluation itself never throws.
 *   await BTPdfImage.decodeImage(doc, image, {resources, inline?, forceRgba?}) -> DecodedImage   (never throws)
 *       image: image XObject stream (or ref), or an inline image {dict: Map (abbreviated keys allowed:
 *       W H BPC CS F DP D IM I; names G RGB CMYK I AHx A85 LZW Fl RL CCF DCT), data: Uint8Array}.
 *       BitsPerComponent 1/2/4/8/16 (16 uses the high byte), Decode arrays, colour-key /Mask arrays,
 *       stencil /Mask streams, /SMask (+ /Matte; resampled when sizes differ: the output takes the larger
 *       size), /ImageMask stencils (/Decode [1 0]), CCITTFaxDecode, DCTDecode (browser decoder; built-in
 *       baseline/progressive decoder in Node and for CMYK/YCCK JPEGs, honouring the Adobe APP14 marker,
 *       ColorTransform and /Decode [1 0 1 0 1 0 1 0]). JPX and JBIG2 -> kind 'unsupported'.
 *       forceRgba: never return kind 'bitmap'.
 *     DecodedImage {width, height, kind: 'rgba' | 'bitmap' | 'mask' | 'unsupported', interpolate,
 *       rgba?: Uint8ClampedArray (w*h*4, straight alpha), bitmap?: ImageBitmap (browser JPEG fast path,
 *       nothing to change), mask?: Uint8Array (w*h, 255 = paint with the fill colour), reason?: string,
 *       warnings: string[]}
 *   await BTPdfImage.shading(doc, shObj, resources?) -> Shading                   (never throws)
 *       shObj: shading dictionary/stream (or a shading pattern dictionary, or a ref).
 *     Shading {type, colorSpace, coords, domain, extend: [bool, bool], bbox: [x0,y0,x1,y1] | null,
 *       background: [r,g,b] | null, approx: [r,g,b] (always set),
 *       colorAt(t) -> [r,g,b]: types 2/3, t in Domain units (t0..t1, clamped); other types return approx,
 *       colorStops(n = 64) -> [{offset 0..1, color: [r,g,b]}] (types 2/3, for canvas gradients),
 *       colorAtXY(x, y) -> [r,g,b] (type 1, in the shading's Domain space), matrix (type 1),
 *       mesh (types 4-7): {coords: Float64Array (x, y per vertex, shading space), colors: Uint8Array (r, g, b per
 *         vertex), tri: Uint32Array (3 vertex indices per triangle), count, bbox: [x0, y0, x1, y1]}: free-form and
 *         lattice meshes as given (edge flags 0-2), Coons/tensor patches evaluated on an n x n grid (n <= 20),
 *       error?: string (could not be parsed; approx is then /Background or a neutral grey), warnings: string[]}
 *       Types 1, 4, 5, 6, 7: approx = average colour (function samples / mesh vertex colours).
 *   BTPdfImage.lzw(bytes, earlyChange = 1) -> Uint8Array      BTPdfImage.runLength(bytes) -> Uint8Array
 *   BTPdfImage.asciiHex(bytes) / BTPdfImage.ascii85(bytes) -> Uint8Array
 *   BTPdfImage.predictor(bytes, {Predictor, Colors, BitsPerComponent, Columns}) -> Uint8Array
 *   BTPdfImage.ccitt(bytes, {K, Columns, Rows, BlackIs1, EncodedByteAlign, EndOfBlock, EndOfLine}) -> Uint8Array
 *       1 bit per pixel rows padded to bytes, PDF semantics: 0 = black unless BlackIs1. With Rows the
 *       result has exactly Rows rows (missing rows are white).
 *   BTPdfImage.decodeJpeg(bytes, {colorTransform?}) -> {width, height, numComps, data: Uint8Array (interleaved
 *       8-bit samples after the YCbCr/YCCK transform), adobe: transform flag | -1}   (throws on bad data)
 *   BTPdfImage.cmykToRgb(c, m, y, k) -> [r,g,b] 0..255 (inputs 0..1)
 *   BTPdfImage.deviceColorSpace(n) -> DeviceGray (1) | DeviceRGB (3) | DeviceCMYK (4)
 *
 * Example:
 *   const img = await BTPdfImage.decodeImage(doc, xobjStream, {resources: pageResources});
 *   if (img.kind === 'rgba') ctx.putImageData(new ImageData(img.rgba, img.width, img.height), 0, 0);
 */
(function (root) {
  'use strict';

  const P = () => (root && root.BTPdf) || require('./pdf-core.js');
  const IS_NODE = typeof process !== 'undefined' && !!(process.versions && process.versions.node) && typeof require === 'function';
  const EMPTY = new Uint8Array(0);
  const MAX_PIXELS = 1e8;           // refuse images with more pixels than this (RGBA would need 400 MB)
  const MAX_UPSCALE = 64e6;         // largest output when an SMask/Mask is bigger than its image

  // ---------- small helpers ----------
  function R(doc, v) {
    if (doc && typeof doc.resolve === 'function') { try { return doc.resolve(v); } catch (e) { return null; } }
    return v instanceof P().PdfRef ? null : v;
  }
  const nameOf = (v) => (v instanceof P().PdfName ? v.name : null);
  const isStreamLike = (v) => !!v && typeof v === 'object' && v.dict instanceof Map && v.data !== undefined && v.data !== null;
  function toBytes(d) {
    if (d instanceof Uint8Array) return d;
    if (typeof d === 'string') { const u = new Uint8Array(d.length); for (let i = 0; i < d.length; i++) u[i] = d.charCodeAt(i) & 255; return u; }
    if (d instanceof ArrayBuffer) return new Uint8Array(d);
    if (d && ArrayBuffer.isView(d)) return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
    return EMPTY;
  }
  function numArray(doc, v) {
    v = R(doc, v);
    if (!Array.isArray(v)) return null;
    const out = new Array(v.length);
    for (let i = 0; i < v.length; i++) { const x = R(doc, v[i]); if (typeof x !== 'number' || !isFinite(x)) return null; out[i] = x; }
    return out;
  }
  function dnum(doc, dict, key, def) {
    if (!(dict instanceof Map)) return def;
    const v = R(doc, dict.get(key));
    return typeof v === 'number' && isFinite(v) ? v : def;
  }
  const dbool = (doc, dict, key, def) => { if (!(dict instanceof Map)) return def; const v = R(doc, dict.get(key)); return typeof v === 'boolean' ? v : def; };
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const to255 = (x) => (x > 0 ? (x < 1 ? Math.round(x * 255) : 255) : 0);
  const errMsg = (e) => (e && e.message) || String(e);
  function grow(buf, need) {
    if (need <= buf.length) return buf;
    let n = buf.length * 2 || 1024; while (n < need) n *= 2;
    const b = new Uint8Array(n); b.set(buf); return b;
  }
  const latin1 = (b, s, e) => { let o = ''; for (let i = s; i < e && i < b.length; i++) o += String.fromCharCode(b[i]); return o; };

  // per-document caches (colour spaces and functions by object number; direct arrays by identity)
  const CACHE = new WeakMap();
  function cacheOf(doc) {
    if (!doc || typeof doc !== 'object') return null;
    let c = CACHE.get(doc);
    if (!c) { c = { cs: { done: new Map(), pending: new Map() }, fn: { done: new Map(), pending: new Map() }, arr: new WeakMap() }; CACHE.set(doc, c); }
    return c;
  }
  // Results by object reference. Only top-level calls share a pending parse; nested parses (inside
  // another colour space / function) use finished results only, so a reference cycle can never make
  // two parses wait for each other. `active` holds the references on the current parse chain.
  function memoRef(store, key, nested, make) {
    if (store.done.has(key)) return Promise.resolve(store.done.get(key));
    if (!nested && store.pending.has(key)) return store.pending.get(key);
    const pr = make().then((v) => { store.done.set(key, v); return v; });
    if (!nested) { store.pending.set(key, pr); const drop = () => { if (store.pending.get(key) === pr) store.pending.delete(key); }; pr.then(drop, drop); }
    return pr;
  }

  // =====================================================================================
  // Filters
  // =====================================================================================
  const FILTER_ALIASES = { AHx: 'ASCIIHexDecode', A85: 'ASCII85Decode', LZW: 'LZWDecode', Fl: 'FlateDecode', RL: 'RunLengthDecode', CCF: 'CCITTFaxDecode', DCT: 'DCTDecode' };
  const IMAGE_CODECS = { DCTDecode: 1, JPXDecode: 1, JBIG2Decode: 1, CCITTFaxDecode: 1 };

  async function inflateSafe(data, warnings) {
    try { return await P().inflate(data); } catch (e) {
      if (IS_NODE) { // keep the longest prefix that still inflates (truncated or corrupt tail)
        try {
          const zlib = require('zlib'); const opt = { finishFlush: zlib.constants.Z_SYNC_FLUSH };
          let lo = 0, hi = data.length, best = null;
          for (let it = 0; it < 26 && lo < hi; it++) {
            const mid = (lo + hi + 1) >> 1;
            try { best = zlib.inflateSync(data.subarray(0, mid), opt); lo = mid; } catch (e2) { hi = mid - 1; }
          }
          if (best && best.length) { warnings.push('Corrupt Flate data (recovered ' + best.length + ' bytes)'); return new Uint8Array(best.buffer, best.byteOffset, best.length); }
        } catch (e3) { /* ignore */ }
      }
      warnings.push('Corrupt Flate data');
      return EMPTY;
    }
  }

  async function decodeStreamEx(doc, stream) {
    stream = R(doc, stream);
    const warnings = [];
    if (!isStreamLike(stream)) return { data: EMPTY, codec: null, parms: null, warnings: ['Not a stream'] };
    const dict = stream.dict;
    let data = toBytes(stream.data);
    let filters = R(doc, dict.get('Filter'));
    if (filters == null) { const f = R(doc, dict.get('F')); if (nameOf(f) || Array.isArray(f)) filters = f; }
    if (filters == null) return { data, codec: null, parms: null, warnings };
    let parms = R(doc, dict.has('DecodeParms') ? dict.get('DecodeParms') : dict.get('DP'));
    if (!Array.isArray(filters)) filters = [filters];
    if (!Array.isArray(parms)) parms = [parms];
    for (let i = 0; i < filters.length; i++) {
      let f = nameOf(R(doc, filters[i]));
      if (f === null) { warnings.push('Ignored a filter entry that is not a name'); continue; }
      f = FILTER_ALIASES[f] || f;
      let p = R(doc, parms[i]); if (!(p instanceof Map)) p = null;
      if (IMAGE_CODECS[f]) {
        if (i < filters.length - 1) warnings.push('Filters after ' + f + ' ignored');
        return { data, codec: f, parms: p, warnings };
      }
      switch (f) {
        case 'FlateDecode': data = predictWith(doc, await inflateSafe(data, warnings), p); break;
        case 'LZWDecode': data = predictWith(doc, lzw(data, dnum(doc, p, 'EarlyChange', 1), warnings), p); break;
        case 'ASCIIHexDecode': data = asciiHex(data); break;
        case 'ASCII85Decode': data = ascii85(data); break;
        case 'RunLengthDecode': data = runLength(data); break;
        case 'Crypt': break;
        default: { const e = new Error('Unsupported filter ' + f); e.code = 'UNSUPPORTED_FILTER'; throw e; }
      }
    }
    return { data, codec: null, parms: null, warnings };
  }

  // ---------- predictors ----------
  function predictWith(doc, data, p) {
    if (!p) return data;
    return predictor(data, { Predictor: dnum(doc, p, 'Predictor', 1), Colors: dnum(doc, p, 'Colors', 1), BitsPerComponent: dnum(doc, p, 'BitsPerComponent', 8), Columns: dnum(doc, p, 'Columns', 1) });
  }
  function predictor(data, o) {
    data = toBytes(data); o = o || {};
    const pred = o.Predictor | 0;
    if (pred <= 1) return data;
    const colors = clamp(o.Colors | 0 || 1, 1, 64), bpc = clamp(o.BitsPerComponent | 0 || 8, 1, 16), cols = clamp(o.Columns | 0 || 1, 1, 1 << 24);
    if (pred === 2) return tiffPredictor(data, colors, bpc, cols);
    if (pred >= 10) return pngPredictor(data, colors, bpc, cols);
    return data;
  }
  function pngPredictor(src, colors, bpc, cols) {
    const bpp = Math.max(1, (colors * bpc + 7) >> 3), rowBytes = (colors * bpc * cols + 7) >> 3;
    if (!src.length) return src;
    const rows = Math.ceil(src.length / (rowBytes + 1));
    const out = new Uint8Array(rows * rowBytes);
    let sp = 0;
    for (let y = 0; y < rows; y++) {
      const type = src[sp++], o = y * rowBytes, up = o - rowBytes;
      const n = Math.min(rowBytes, src.length - sp);
      let i = 0;
      switch (type) {
        case 1:
          for (; i < n && i < bpp; i++) out[o + i] = src[sp + i];
          for (; i < n; i++) out[o + i] = src[sp + i] + out[o + i - bpp];
          break;
        case 2:
          if (y) for (; i < n; i++) out[o + i] = src[sp + i] + out[up + i];
          else for (; i < n; i++) out[o + i] = src[sp + i];
          break;
        case 3:
          for (; i < n; i++) out[o + i] = src[sp + i] + (((i >= bpp ? out[o + i - bpp] : 0) + (y ? out[up + i] : 0)) >> 1);
          break;
        case 4:
          for (; i < n; i++) {
            const a = i >= bpp ? out[o + i - bpp] : 0, b = y ? out[up + i] : 0, c = (i >= bpp && y) ? out[up + i - bpp] : 0;
            const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
            out[o + i] = src[sp + i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          }
          break;
        default:
          for (; i < n; i++) out[o + i] = src[sp + i];
      }
      sp += rowBytes;
    }
    return out;
  }
  function tiffPredictor(src, colors, bpc, cols) {
    const rowBytes = (colors * bpc * cols + 7) >> 3;
    const out = new Uint8Array(src);
    const rows = Math.floor(out.length / rowBytes);
    if (bpc === 8) {
      for (let r = 0; r < rows; r++) { const o = r * rowBytes; for (let i = colors; i < rowBytes; i++) out[o + i] += out[o + i - colors]; }
    } else if (bpc === 16) {
      const step = colors * 2;
      for (let r = 0; r < rows; r++) {
        const o = r * rowBytes;
        for (let i = step; i + 1 < rowBytes; i += 2) {
          const v = ((out[o + i] << 8) | out[o + i + 1]) + ((out[o + i - step] << 8) | out[o + i - step + 1]);
          out[o + i] = (v >> 8) & 255; out[o + i + 1] = v & 255;
        }
      }
    } else if (bpc === 1 || bpc === 2 || bpc === 4) {
      const mask = (1 << bpc) - 1, prev = new Int32Array(colors);
      for (let r = 0; r < rows; r++) {
        const o = r * rowBytes; prev.fill(0); let bit = 0;
        for (let x = 0; x < cols; x++) {
          for (let c = 0; c < colors; c++, bit += bpc) {
            const bi = o + (bit >> 3), sh = 8 - bpc - (bit & 7);
            const v = (((out[bi] >> sh) & mask) + prev[c]) & mask;
            prev[c] = v; out[bi] = (out[bi] & ~(mask << sh)) | (v << sh);
          }
        }
      }
    }
    return out;
  }

  // ---------- LZW / RunLength / ASCIIHex / ASCII85 ----------
  function lzw(input, earlyChange, warnings) {
    input = toBytes(input);
    const early = earlyChange === 0 ? 0 : 1;
    const prefix = new Int16Array(4096), suffix = new Uint8Array(4096), lens = new Uint16Array(4096), first = new Uint8Array(4096);
    for (let i = 0; i < 256; i++) { prefix[i] = -1; suffix[i] = i; lens[i] = 1; first[i] = i; }
    let out = new Uint8Array(Math.max(1024, input.length * 3)), op = 0;
    let next = 258, codeLen = 9, prev = -1, buf = 0, bits = 0, ip = 0;
    const n = input.length;
    for (;;) {
      while (bits < codeLen && ip < n) { buf = ((buf << 8) | input[ip++]) & 0xFFFFFF; bits += 8; }
      if (bits < codeLen) break;
      const code = (buf >>> (bits - codeLen)) & ((1 << codeLen) - 1);
      bits -= codeLen;
      if (code === 256) { next = 258; codeLen = 9; prev = -1; continue; }
      if (code === 257) break;
      if (prev < 0) {
        if (code > 255) { if (warnings) warnings.push('LZW: bad first code'); break; }
      } else if (code < next) {
        if (next < 4096) { prefix[next] = prev; suffix[next] = first[code]; lens[next] = lens[prev] + 1; first[next] = first[prev]; next++; }
      } else if (code === next && next < 4096) {
        prefix[next] = prev; suffix[next] = first[prev]; lens[next] = lens[prev] + 1; first[next] = first[prev]; next++;
      } else { if (warnings) warnings.push('LZW: bad code'); break; }
      if (next + early >= (1 << codeLen) && codeLen < 12) codeLen++;
      const L = lens[code];
      if (op + L > out.length) out = grow(out, op + L);
      for (let k = op + L - 1, c = code; k >= op; k--) { out[k] = suffix[c]; c = prefix[c]; }
      op += L; prev = code;
    }
    return out.subarray(0, op);
  }
  function runLength(input) {
    input = toBytes(input);
    let out = new Uint8Array(Math.max(1024, input.length * 2)), op = 0;
    const n = input.length;
    for (let i = 0; i < n;) {
      const L = input[i++];
      if (L === 128) break;
      if (L < 128) {
        const cnt = Math.min(L + 1, n - i);
        if (op + cnt > out.length) out = grow(out, op + cnt);
        out.set(input.subarray(i, i + cnt), op); op += cnt; i += cnt;
      } else {
        if (i >= n) break;
        const cnt = 257 - L, b = input[i++];
        if (op + cnt > out.length) out = grow(out, op + cnt);
        out.fill(b, op, op + cnt); op += cnt;
      }
    }
    return out.subarray(0, op);
  }
  const HEXV = new Int8Array(256).fill(-1);
  for (let i = 0; i < 10; i++) HEXV[48 + i] = i;
  for (let i = 0; i < 6; i++) { HEXV[65 + i] = 10 + i; HEXV[97 + i] = 10 + i; }
  function asciiHex(input) {
    input = toBytes(input);
    const out = new Uint8Array((input.length + 1) >> 1); let op = 0, hi = -1;
    for (let i = 0; i < input.length; i++) {
      const c = input[i]; if (c === 62) break;
      const v = HEXV[c]; if (v < 0) continue;
      if (hi < 0) hi = v; else { out[op++] = (hi << 4) | v; hi = -1; }
    }
    if (hi >= 0) out[op++] = hi << 4;
    return out.subarray(0, op);
  }
  function ascii85(input) {
    input = toBytes(input);
    const n = input.length; let i = 0;
    while (i < n && input[i] <= 32) i++;
    if (input[i] === 60 && input[i + 1] === 126) i += 2;
    let out = new Uint8Array(Math.floor((n - i) * 4 / 5) + 8), op = 0, v = 0, cnt = 0;
    for (; i < n; i++) {
      const c = input[i];
      if (c === 126) break;
      if (c === 122 && cnt === 0) { if (op + 4 > out.length) out = grow(out, op + 4); out[op++] = 0; out[op++] = 0; out[op++] = 0; out[op++] = 0; continue; }
      if (c < 33 || c > 117) continue;
      v = v * 85 + (c - 33);
      if (++cnt === 5) {
        if (op + 4 > out.length) out = grow(out, op + 4);
        out[op++] = (v >>> 24) & 255; out[op++] = (v >>> 16) & 255; out[op++] = (v >>> 8) & 255; out[op++] = v & 255;
        v = 0; cnt = 0;
      }
    }
    if (cnt > 1) {
      for (let k = cnt; k < 5; k++) v = v * 85 + 84;
      const b = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
      if (op + 4 > out.length) out = grow(out, op + 4);
      for (let k = 0; k < cnt - 1; k++) out[op++] = b[k];
    }
    return out.subarray(0, op);
  }

  // =====================================================================================
  // Colour spaces
  // =====================================================================================
  const rangeDefault = (n) => { const r = []; for (let i = 0; i < n; i++) r.push(0, 1); return r; };
  function makeCS(o) {
    const n = o.numComps;
    const cs = { name: o.name, numComps: n, isPattern: !!o.isPattern, base: o.base || null, kind: o.kind, range: o.range || rangeDefault(n), toRgb: o.toRgb };
    cs.initialColor = o.initialColor || (() => new Array(n).fill(0));
    const rg = cs.range;
    cs.defaultDecode = o.defaultDecode || (() => rg.slice());
    if (o.extra) Object.assign(cs, o.extra);
    return cs;
  }

  // CMYK -> sRGB: 6x6x6x6 lookup table (C, M, Y, K at 0, 0.2 ... 1; 3 bytes each, base64) measured from the
  // ICC-based DeviceCMYK rendering of macOS CoreGraphics (a SWOP-like press profile, like Acrobat), with
  // simplex interpolation (5 table reads per colour). Mean error about 2/255 against the reference.
  const CMYK_LUT_B64 =
    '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';
  let CMYK_LUT = null;
  function base64(s) {
    const T = new Int16Array(128).fill(-1), A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    for (let i = 0; i < 64; i++) T[A.charCodeAt(i)] = i;
    const out = new Uint8Array((s.length >> 2) * 3); let o = 0, acc = 0, n = 0;
    for (let i = 0; i < s.length; i++) { const v = T[s.charCodeAt(i) & 127]; if (v < 0) continue; acc = (acc << 6) | v; if (++n === 4) { out[o++] = acc >> 16; out[o++] = (acc >> 8) & 255; out[o++] = acc & 255; acc = 0; n = 0; } }
    return out.subarray(0, o);
  }
  function cmykToRgb(c, m, y, k, out, o) {
    const lut = CMYK_LUT || (CMYK_LUT = base64(CMYK_LUT_B64));
    c = (c > 0 ? (c < 1 ? c : 1) : 0) * 5; m = (m > 0 ? (m < 1 ? m : 1) : 0) * 5; y = (y > 0 ? (y < 1 ? y : 1) : 0) * 5; k = (k > 0 ? (k < 1 ? k : 1) : 0) * 5;
    let ic = c | 0, im = m | 0, iy = y | 0, ik = k | 0;
    if (ic > 4) ic = 4; if (im > 4) im = 4; if (iy > 4) iy = 4; if (ik > 4) ik = 4;
    let f0 = c - ic, s0 = 648, f1 = m - im, s1 = 108, f2 = y - iy, s2 = 18, f3 = k - ik, s3 = 3, t;
    // sort the fractions in descending order (5-comparator network), carrying the table strides
    if (f0 < f1) { t = f0; f0 = f1; f1 = t; t = s0; s0 = s1; s1 = t; }
    if (f2 < f3) { t = f2; f2 = f3; f3 = t; t = s2; s2 = s3; s3 = t; }
    if (f0 < f2) { t = f0; f0 = f2; f2 = t; t = s0; s0 = s2; s2 = t; }
    if (f1 < f3) { t = f1; f1 = f3; f3 = t; t = s1; s1 = s3; s3 = t; }
    if (f1 < f2) { t = f1; f1 = f2; f2 = t; t = s1; s1 = s2; s2 = t; }
    let p = ic * 648 + im * 108 + iy * 18 + ik * 3, w = 1 - f0;
    let r = w * lut[p], g = w * lut[p + 1], b = w * lut[p + 2];
    p += s0; w = f0 - f1; r += w * lut[p]; g += w * lut[p + 1]; b += w * lut[p + 2];
    p += s1; w = f1 - f2; r += w * lut[p]; g += w * lut[p + 1]; b += w * lut[p + 2];
    p += s2; w = f2 - f3; r += w * lut[p]; g += w * lut[p + 1]; b += w * lut[p + 2];
    p += s3; r += f3 * lut[p]; g += f3 * lut[p + 1]; b += f3 * lut[p + 2];
    out[o] = Math.round(r); out[o + 1] = Math.round(g); out[o + 2] = Math.round(b);
    return out;
  }

  const DEVICE_GRAY = makeCS({ name: 'DeviceGray', numComps: 1, kind: 'gray', toRgb(c, out, o) { out = out || [0, 0, 0]; o = o || 0; const v = to255(c[0]); out[o] = v; out[o + 1] = v; out[o + 2] = v; return out; } });
  const DEVICE_RGB = makeCS({ name: 'DeviceRGB', numComps: 3, kind: 'rgb', toRgb(c, out, o) { out = out || [0, 0, 0]; o = o || 0; out[o] = to255(c[0]); out[o + 1] = to255(c[1]); out[o + 2] = to255(c[2]); return out; } });
  const DEVICE_CMYK = makeCS({ name: 'DeviceCMYK', numComps: 4, kind: 'cmyk', initialColor: () => [0, 0, 0, 1], toRgb(c, out, o) { return cmykToRgb(c[0], c[1], c[2], c[3], out || [0, 0, 0], o || 0); } });
  const deviceCS = (n) => (n === 4 ? DEVICE_CMYK : n === 3 ? DEVICE_RGB : DEVICE_GRAY);
  const PATTERN_NOBASE = makePattern(null);

  function makePattern(base) {
    return makeCS({ name: 'Pattern', numComps: base ? base.numComps : 0, kind: 'pattern', isPattern: true, base, range: base ? base.range : [],
      toRgb: base ? base.toRgb : (c, out, o) => { out = out || [0, 0, 0]; o = o || 0; out[o] = out[o + 1] = out[o + 2] = 0; return out; },
      initialColor: () => [], defaultDecode: () => [] });
  }
  // subtractive grey for Separation/DeviceN without a usable tint transform: more ink = darker
  function inkGray(n, name) {
    return makeCS({ name: name || 'DeviceN', numComps: n, kind: n === 1 ? 'separation' : 'devicen', initialColor: () => new Array(n).fill(1),
      toRgb(c, out, o) { out = out || [0, 0, 0]; o = o || 0; let mx = 0; for (let i = 0; i < n; i++) { const v = +c[i] || 0; if (v > mx) mx = v; } const g = to255(1 - mx); out[o] = out[o + 1] = out[o + 2] = g; return out; } });
  }
  // unknown colour space: convert by the number of components actually given
  const AUTO_CS = makeCS({ name: 'DeviceGray', numComps: 1, kind: 'gray', toRgb(c, out, o) { const n = c ? c.length : 0; return deviceCS(n >= 4 ? 4 : n === 3 ? 3 : 1).toRgb(c, out, o); }, extra: { fallback: true } });

  // ---------- Lab ----------
  let SRGB_LUT = null;
  function srgbEncode(v) {
    if (!(v > 0)) return 0;
    if (v >= 1) return 255;
    if (!SRGB_LUT) {
      SRGB_LUT = new Uint8Array(4097);
      for (let i = 0; i <= 4096; i++) { const x = i / 4096; SRGB_LUT[i] = Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055)); }
    }
    return SRGB_LUT[Math.round(v * 4096)];
  }
  function mat3(a, b) { const r = new Array(9); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]; return r; }
  const BRADFORD = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];
  const BRADFORD_INV = [0.9869929, -0.1470543, 0.1599627, 0.4323053, 0.5183603, 0.0492912, -0.0085287, 0.0400428, 0.9684867];
  const XYZ_TO_SRGB = [3.2404542, -1.5371385, -0.4985314, -0.969266, 1.8760108, 0.041556, 0.0556434, -0.2040259, 1.0572252];
  const D50 = [0.9642, 1, 0.8249];
  function xyzToSrgbMatrix(wp) { // Bradford-adapt from white point wp to D65, then XYZ -> linear sRGB
    const cone = (w) => [BRADFORD[0] * w[0] + BRADFORD[1] * w[1] + BRADFORD[2] * w[2], BRADFORD[3] * w[0] + BRADFORD[4] * w[1] + BRADFORD[5] * w[2], BRADFORD[6] * w[0] + BRADFORD[7] * w[1] + BRADFORD[8] * w[2]];
    const s = cone(wp), d = cone([0.95047, 1, 1.08883]);
    const D = [d[0] / s[0], 0, 0, 0, d[1] / s[1], 0, 0, 0, d[2] / s[2]];
    return mat3(XYZ_TO_SRGB, mat3(BRADFORD_INV, mat3(D, BRADFORD)));
  }
  function makeLab(wp, range) {
    const Xw = wp && wp[0] > 0 ? wp[0] : 0.9505, Yw = wp && wp[1] > 0 ? wp[1] : 1, Zw = wp && wp[2] > 0 ? wp[2] : 1.089;
    const amin = range[0], amax = range[1], bmin = range[2], bmax = range[3];
    const M = xyzToSrgbMatrix([Xw / Yw, 1, Zw / Yw]);
    const g = (x) => (x >= 6 / 29 ? x * x * x : (108 / 841) * (x - 4 / 29));
    return makeCS({ name: 'Lab', numComps: 3, kind: 'lab', range: [0, 100, amin, amax, bmin, bmax],
      initialColor: () => [0, clamp(0, amin, amax), clamp(0, bmin, bmax)],
      toRgb(c, out, o) {
        out = out || [0, 0, 0]; o = o || 0;
        const L = clamp(+c[0] || 0, 0, 100), a = clamp(+c[1] || 0, amin, amax), b = clamp(+c[2] || 0, bmin, bmax);
        const m = (L + 16) / 116;
        const X = (Xw / Yw) * g(m + a / 500), Y = g(m), Z = (Zw / Yw) * g(m - b / 200);
        out[o] = srgbEncode(M[0] * X + M[1] * Y + M[2] * Z);
        out[o + 1] = srgbEncode(M[3] * X + M[4] * Y + M[5] * Z);
        out[o + 2] = srgbEncode(M[6] * X + M[7] * Y + M[8] * Z);
        return out;
      } });
  }

  // ---------- ICC profiles: matrix/TRC RGB and TRC gray (what Quartz, Adobe and Office apps embed) ----------
  // Relative colorimetric conversion to sRGB: TRC -> linear -> colorant matrix (PCS XYZ, D50) -> Bradford to D65 ->
  // linear sRGB -> sRGB curve. Profiles that come out as sRGB anyway (sRGB IEC61966-2.1, gamma 2.2 gray) keep the
  // device fast paths. LUT-based profiles (CMYK, mft/mAB) are not interpreted: the /Alternate space is used.
  function iccTrc(d, off, len) {
    if (off + 12 > d.length || len < 12) return null;
    const u16 = (p) => (d[p] << 8) | d[p + 1], s15 = (p) => (((d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3]) >> 0) / 65536;
    const type = latin1(d, off, off + 4);
    if (type === 'curv') {
      const n = ((d[off + 8] << 24) | (d[off + 9] << 16) | (d[off + 10] << 8) | d[off + 11]) >>> 0;
      if (n === 0) return (x) => x;
      if (n === 1) { const g = u16(off + 12) / 256; return g > 0 ? (x) => Math.pow(x, g) : null; }
      if (n > 65536 || off + 12 + 2 * n > d.length) return null;
      const t = new Float32Array(n);
      for (let i = 0; i < n; i++) t[i] = u16(off + 12 + 2 * i) / 65535;
      return (x) => { const f = x * (n - 1), i = Math.floor(f); if (i >= n - 1) return t[n - 1]; if (i < 0) return t[0]; return t[i] + (t[i + 1] - t[i]) * (f - i); };
    }
    if (type === 'para') {
      const fn = u16(off + 8), cnt = [1, 3, 4, 5, 7][fn];
      if (cnt === undefined || off + 12 + 4 * cnt > d.length) return null;
      const q = []; for (let i = 0; i < cnt; i++) q.push(s15(off + 12 + 4 * i));
      const [g, a, b, c, e, f] = q, dd = q[4];
      const pw = (v) => (v > 0 ? Math.pow(v, g) : 0);
      switch (fn) {
        case 0: return (x) => pw(x);
        case 1: return (x) => (x >= -b / a ? pw(a * x + b) : 0);
        case 2: return (x) => (x >= -b / a ? pw(a * x + b) + c : c);
        case 3: return (x) => (x >= dd ? pw(a * x + b) : c * x);
        default: return (x) => (x >= dd ? pw(a * x + b) + q[5] : c * x + q[6]);
      }
      void e; void f;
    }
    return null;
  }
  function parseIcc(d) {
    if (!d || d.length < 132) return null;
    const u32 = (p) => ((d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3]) >>> 0;
    const space = latin1(d, 16, 20), pcs = latin1(d, 20, 24);
    if (pcs !== 'XYZ ' || (space !== 'RGB ' && space !== 'GRAY')) return null;
    const n = u32(128), tags = new Map();
    if (n > 200) return null;
    for (let i = 0; i < n; i++) {
      const o = 132 + i * 12;
      if (o + 12 > d.length) return null;
      const off = u32(o + 4), len = u32(o + 8);
      if (off + len <= d.length) tags.set(latin1(d, o, o + 4), [off, len]);
    }
    const trc = (sig) => { const t = tags.get(sig); return t ? iccTrc(d, t[0], t[1]) : null; };
    if (space === 'GRAY') { const k = trc('kTRC'); return k ? { n: 1, trc: [k] } : null; }
    const xyz = (sig) => {
      const t = tags.get(sig);
      if (!t || t[1] < 20 || latin1(d, t[0], t[0] + 4) !== 'XYZ ') return null;
      const v = []; for (let i = 0; i < 3; i++) v.push((u32(t[0] + 8 + 4 * i) >> 0) / 65536);
      return v;
    };
    const r = xyz('rXYZ'), g = xyz('gXYZ'), b = xyz('bXYZ'), tr = [trc('rTRC'), trc('gTRC'), trc('bTRC')];
    if (!r || !g || !b || !tr[0] || !tr[1] || !tr[2]) return null;
    const M = mat3(xyzToSrgbMatrix(D50), [r[0], g[0], b[0], r[1], g[1], b[1], r[2], g[2], b[2]]);
    if (!M.every((x) => isFinite(x))) return null;
    return { n: 3, trc: tr, M };
  }
  // converter (0..1 components -> 0..255 sRGB) or null when the profile is (close to) sRGB already
  function iccConverter(prof) {
    const n = prof.n, trc = prof.trc, M = prof.M;
    const lin = (k, x) => { const v = trc[k](x < 0 ? 0 : x > 1 ? 1 : x); return v > 0 ? v : 0; };
    const conv = n === 1
      ? (c, out, o) => { const v = srgbEncode(lin(0, +c[0] || 0)); out[o] = v; out[o + 1] = v; out[o + 2] = v; return out; }
      : (c, out, o) => {
        const r = lin(0, +c[0] || 0), g = lin(1, +c[1] || 0), b = lin(2, +c[2] || 0);
        out[o] = srgbEncode(M[0] * r + M[1] * g + M[2] * b); out[o + 1] = srgbEncode(M[3] * r + M[4] * g + M[5] * b); out[o + 2] = srgbEncode(M[6] * r + M[7] * g + M[8] * b);
        return out;
      };
    let worst = 0;
    const tmp = [0, 0, 0], c = [0, 0, 0], steps = [0, 0.2, 0.4, 0.6, 0.8, 1];
    for (const a of steps) for (const b of n === 1 ? [0] : steps) for (const e of n === 1 ? [0] : steps) {
      c[0] = a; c[1] = n === 1 ? a : b; c[2] = n === 1 ? a : e;
      conv(c, tmp, 0);
      for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(tmp[k] - Math.round(c[k] * 255)));
    }
    if (worst <= 2) return null;
    return { n, conv, trc, M, lin };
  }

  // CalGray / CalRGB: A^G (x Matrix) is XYZ relative to /WhitePoint; Bradford-adapted to D65 and encoded as sRGB
  function makeCal(doc, fam, d) {
    const wp = numArray(doc, d.get('WhitePoint')), w = wp && wp.length >= 3 && wp[1] > 0 ? [wp[0] / wp[1], 1, wp[2] / wp[1]] : [0.9505, 1, 1.089];
    const S = xyzToSrgbMatrix(w);
    if (fam === 'CalGray') {
      const g = dnum(doc, d, 'Gamma', 1), G = g > 0 ? g : 1, k = [S[0] * w[0] + S[1] + S[2] * w[2], S[3] * w[0] + S[4] + S[5] * w[2], S[6] * w[0] + S[7] + S[8] * w[2]];
      return makeCS({ name: 'CalGray', numComps: 1, kind: 'calgray', toRgb(c, out, o) {
        out = out || [0, 0, 0]; o = o || 0;
        const Y = Math.pow(clamp(+c[0] || 0, 0, 1), G);
        out[o] = srgbEncode(k[0] * Y); out[o + 1] = srgbEncode(k[1] * Y); out[o + 2] = srgbEncode(k[2] * Y);
        return out;
      } });
    }
    const ga = numArray(doc, d.get('Gamma')), G = ga && ga.length >= 3 ? ga.map((x) => (x > 0 ? x : 1)) : [1, 1, 1];
    const mx = numArray(doc, d.get('Matrix')), A = mx && mx.length >= 9 ? mx : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const M = mat3(S, [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]]); // columns: XYZ of the A, B, C components
    return makeCS({ name: 'CalRGB', numComps: 3, kind: 'calrgb', toRgb(c, out, o) {
      out = out || [0, 0, 0]; o = o || 0;
      const a = Math.pow(clamp(+c[0] || 0, 0, 1), G[0]), b = Math.pow(clamp(+c[1] || 0, 0, 1), G[1]), e = Math.pow(clamp(+c[2] || 0, 0, 1), G[2]);
      out[o] = srgbEncode(M[0] * a + M[1] * b + M[2] * e); out[o + 1] = srgbEncode(M[3] * a + M[4] * b + M[5] * e); out[o + 2] = srgbEncode(M[6] * a + M[7] * b + M[8] * e);
      return out;
    } });
  }

  // ---------- parsing ----------
  function resourceCS(doc, res, name) {
    res = R(doc, res);
    if (!(res instanceof Map)) return undefined;
    const csd = R(doc, res.get('ColorSpace'));
    if (!(csd instanceof Map) || !csd.has(name)) return undefined;
    return csd.get(name);
  }
  function parseCS(doc, obj, res, depth, active) {
    if (depth > 10) return Promise.reject(new Error('Colour space nesting too deep'));
    const B = P(), cache = cacheOf(doc);
    if (obj instanceof B.PdfRef) {
      const key = obj.num + ' ' + obj.gen;
      if (active && active.has(key)) return Promise.reject(new Error('Colour space refers to itself'));
      const chain = new Set(active || []).add(key);
      if (cache) return memoRef(cache.cs, key, depth > 0, () => parseCSValue(doc, R(doc, obj), res, depth, chain));
      return parseCSValue(doc, R(doc, obj), res, depth, chain);
    }
    const v = R(doc, obj);
    if (Array.isArray(v) && cache && !depth) { let pr = cache.arr.get(v); if (!pr) { pr = parseCSValue(doc, v, res, depth, active); cache.arr.set(v, pr); pr.catch(() => cache.arr.delete(v)); } return pr; }
    return parseCSValue(doc, v, res, depth, active);
  }
  async function parseCSValue(doc, v, res, depth, active) {
    const nm = nameOf(v);
    if (nm !== null) {
      switch (nm) {
        case 'DeviceGray': case 'G': case 'CalGray': return DEVICE_GRAY;
        case 'DeviceRGB': case 'RGB': case 'CalRGB': return DEVICE_RGB;
        case 'DeviceCMYK': case 'CMYK': return DEVICE_CMYK;
        case 'Pattern': return PATTERN_NOBASE;
      }
      const r = resourceCS(doc, res, nm);
      if (r !== undefined && nameOf(R(doc, r)) !== nm) return parseCS(doc, r, res, depth + 1, active);
      throw new Error('Unknown colour space /' + nm);
    }
    if (Array.isArray(v) && v.length) {
      const fam = nameOf(R(doc, v[0]));
      switch (fam) {
        case 'CalGray': case 'CalRGB': { const d = R(doc, v[1]); return d instanceof Map ? makeCal(doc, fam, d) : fam === 'CalGray' ? DEVICE_GRAY : DEVICE_RGB; }
        case 'DeviceGray': case 'G': return DEVICE_GRAY;
        case 'DeviceRGB': case 'RGB': return DEVICE_RGB;
        case 'DeviceCMYK': case 'CMYK': return DEVICE_CMYK;
        case 'Lab': {
          const d = R(doc, v[1]);
          const wp = d instanceof Map ? numArray(doc, d.get('WhitePoint')) : null;
          const rg = d instanceof Map ? numArray(doc, d.get('Range')) : null;
          return makeLab(wp && wp.length >= 3 ? wp : [0.9505, 1, 1.089], rg && rg.length >= 4 && rg[0] <= rg[1] && rg[2] <= rg[3] ? rg : [-100, 100, -100, 100]);
        }
        case 'ICCBased': return makeICC(doc, v, res, depth, active);
        case 'Indexed': case 'I': return makeIndexed(doc, v, res, depth, active);
        case 'Separation': return makeSeparation(doc, v, res, depth, active);
        case 'DeviceN': return makeDeviceN(doc, v, res, depth, active);
        case 'Pattern': {
          let base = null;
          if (v.length > 1) { try { base = await parseCS(doc, v[1], res, depth + 1, active); } catch (e) { base = null; } }
          return base && !base.isPattern ? makePattern(base) : PATTERN_NOBASE;
        }
      }
      if (v.length === 1 && fam) return parseCSValue(doc, R(doc, v[0]), res, depth + 1, active);
      throw new Error('Unknown colour space family ' + fam);
    }
    if (isStreamLike(v) && v.dict.has('N')) return makeICC(doc, [null, v], res, depth, active);
    throw new Error('Bad colour space');
  }

  async function makeICC(doc, arr, res, depth, active) {
    const s = R(doc, arr[1]);
    const d = isStreamLike(s) ? s.dict : (s instanceof Map ? s : null);
    let n = d ? dnum(doc, d, 'N', 0) | 0 : 0;
    const range = d ? numArray(doc, d.get('Range')) : null;
    let alt = null;
    if (d && d.has('Alternate')) {
      try { alt = await parseCS(doc, d.get('Alternate'), res, depth + 1, active); } catch (e) { alt = null; }
      if (alt && (alt.isPattern || alt.kind === 'indexed' || (n && alt.numComps !== n))) alt = null;
    }
    if (!alt) {
      let sig = '';
      if (isStreamLike(s) && (![1, 3, 4].includes(n) || (n === 3 && range && range[1] > 1))) {
        try { const data = (await decodeStreamEx(doc, s)).data; sig = latin1(data, 16, 20); } catch (e) { sig = ''; }
        if (sig === 'GRAY') n = 1; else if (sig === 'CMYK') n = 4; else if (sig === 'RGB ' || sig === 'Lab ' || sig === 'XYZ ') n = 3;
      }
      if (n === 3 && (sig === 'Lab ' || (range && range.length >= 6 && range[0] === 0 && range[1] === 100 && range[2] < 0))) {
        alt = makeLab(D50, range && range.length >= 6 ? range.slice(2, 6) : [-128, 127, -128, 127]);
      } else {
        if (![1, 3, 4].includes(n)) throw new Error('ICCBased: unknown number of components');
        alt = deviceCS(n);
      }
    }
    let defaultRange = true;
    if (range) for (let i = 0; i < 2 * alt.numComps && i + 1 < range.length; i += 2) if (range[i] !== 0 || range[i + 1] !== 1) defaultRange = false;
    if (isStreamLike(s) && defaultRange && (alt.kind === 'rgb' || alt.kind === 'gray')) {
      let conv = null;
      try { const prof = parseIcc((await decodeStreamEx(doc, s)).data); if (prof && prof.n === alt.numComps) conv = iccConverter(prof); } catch (e) { conv = null; }
      if (conv) {
        return makeCS({ name: 'ICCBased', numComps: conv.n, kind: 'icc', toRgb(c, out, o) { return conv.conv(c, out || [0, 0, 0], o || 0); },
          extra: { alt, icc: conv } });
      }
    }
    const cs = Object.assign({}, alt, { name: 'ICCBased', alt, base: null });
    if (range && range.length >= 2 * alt.numComps && alt.kind !== 'lab') {
      let dflt = true; for (let i = 0; i < alt.numComps; i++) if (range[2 * i] !== 0 || range[2 * i + 1] !== 1) dflt = false;
      if (!dflt) { // map the ICC Range onto the alternate's 0..1 components
        const rg = range.slice(0, 2 * alt.numComps), nc = alt.numComps, tmp = new Array(nc);
        cs.range = rg; cs.defaultDecode = () => rg.slice(); cs.kind = 'icc';
        cs.toRgb = (c, out, o) => { for (let i = 0; i < nc; i++) tmp[i] = rg[2 * i + 1] > rg[2 * i] ? ((+c[i] || 0) - rg[2 * i]) / (rg[2 * i + 1] - rg[2 * i]) : 0; return alt.toRgb(tmp, out, o); };
      }
    }
    return cs;
  }

  async function makeIndexed(doc, arr, res, depth, active) {
    const B = P();
    const base = await parseCS(doc, arr[1], res, depth + 1, active);
    if (base.isPattern || base.kind === 'indexed') throw new Error('Indexed: bad base colour space');
    const hival = clamp(Math.round(+R(doc, arr[2]) || 0), 0, 255);
    const lk = R(doc, arr[3]);
    let bytes;
    if (lk instanceof B.PdfString) bytes = lk.bytes;
    else if (isStreamLike(lk)) bytes = (await decodeStreamEx(doc, lk)).data;
    else if (typeof lk === 'string' || lk instanceof Uint8Array) bytes = toBytes(lk);
    else throw new Error('Indexed: bad lookup table');
    const n = base.numComps, br = base.range, palette = new Uint8Array((hival + 1) * 3), comps = new Array(n), tmp = [0, 0, 0];
    for (let i = 0; i <= hival; i++) {
      for (let k = 0; k < n; k++) comps[k] = br[2 * k] + ((bytes[i * n + k] || 0) / 255) * (br[2 * k + 1] - br[2 * k]);
      base.toRgb(comps, tmp, 0);
      palette[i * 3] = tmp[0]; palette[i * 3 + 1] = tmp[1]; palette[i * 3 + 2] = tmp[2];
    }
    return makeCS({ name: 'Indexed', numComps: 1, kind: 'indexed', base, range: [0, hival],
      defaultDecode: (bpc) => [0, Math.pow(2, clamp(bpc | 0 || 8, 1, 16)) - 1],
      toRgb(c, out, o) { out = out || [0, 0, 0]; o = o || 0; const i = clamp(Math.round(+c[0] || 0), 0, hival) * 3; out[o] = palette[i]; out[o + 1] = palette[i + 1]; out[o + 2] = palette[i + 2]; return out; },
      extra: { hival, palette } });
  }

  async function tintParts(doc, arr, res, depth, active) {
    let alt = null, tint = null;
    try { alt = await parseCS(doc, arr[2], res, depth + 1, active); } catch (e) { alt = null; }
    if (alt && (alt.isPattern || alt.fallback)) alt = null;
    try { tint = await parseFn(doc, arr[3], 0); } catch (e) { tint = null; }
    return { alt, tint };
  }
  function tintEval(tint, alt, comps, out, o) {
    const v = tint(comps), n = alt.numComps;
    if (v.length < n) { const w = v.slice(); while (w.length < n) w.push(0); return alt.toRgb(w, out, o); }
    return alt.toRgb(v, out, o);
  }
  function separationCS(name, colorant, alt, tint) {
    if (!alt || !tint) { const cs = inkGray(1, name); cs.colorant = colorant; return cs; }
    const table = new Float32Array(256 * 3), tmp = [0, 0, 0], one = [0];
    for (let i = 0; i < 256; i++) { one[0] = i / 255; tintEval(tint, alt, one, tmp, 0); table[i * 3] = tmp[0]; table[i * 3 + 1] = tmp[1]; table[i * 3 + 2] = tmp[2]; }
    return makeCS({ name, numComps: 1, kind: 'separation', initialColor: () => [1],
      toRgb(c, out, o) {
        out = out || [0, 0, 0]; o = o || 0;
        const t = clamp(+c[0] || 0, 0, 1) * 255, i = Math.floor(t), f = t - i, j = i < 255 ? i + 1 : 255;
        out[o] = Math.round(table[i * 3] + (table[j * 3] - table[i * 3]) * f);
        out[o + 1] = Math.round(table[i * 3 + 1] + (table[j * 3 + 1] - table[i * 3 + 1]) * f);
        out[o + 2] = Math.round(table[i * 3 + 2] + (table[j * 3 + 2] - table[i * 3 + 2]) * f);
        return out;
      },
      extra: { alt, colorant } });
  }
  async function makeSeparation(doc, arr, res, depth, active) {
    const colorant = nameOf(R(doc, arr[1])) || '';
    const { alt, tint } = await tintParts(doc, arr, res, depth, active);
    const cs = separationCS('Separation', colorant, alt, tint);
    if (colorant === 'None') cs.invisible = true;
    return cs;
  }
  async function makeDeviceN(doc, arr, res, depth, active) {
    const names = R(doc, arr[1]);
    const colorants = Array.isArray(names) ? names.map((x) => nameOf(R(doc, x)) || '') : [];
    const n = colorants.length;
    if (n < 1 || n > 32) throw new Error('DeviceN: bad colorant list');
    const { alt, tint } = await tintParts(doc, arr, res, depth, active);
    let cs;
    if (n === 1) cs = separationCS('DeviceN', colorants[0], alt, tint);
    else if (!alt || !tint) cs = inkGray(n, 'DeviceN');
    else {
      const cache = new Map(), q = new Array(n), tmp = [0, 0, 0];
      cs = makeCS({ name: 'DeviceN', numComps: n, kind: 'devicen', initialColor: () => new Array(n).fill(1),
        toRgb(c, out, o) {
          out = out || [0, 0, 0]; o = o || 0;
          let key = n <= 4 ? 0 : '';
          for (let i = 0; i < n; i++) {
            const v = Math.round(clamp(+c[i] || 0, 0, 1) * 255); q[i] = v / 255;
            if (n <= 4) key += v * Math.pow(256, i); else key += v + ',';
          }
          let rgb = cache.get(key);
          if (rgb === undefined) {
            tintEval(tint, alt, q, tmp, 0); rgb = (tmp[0] << 16) | (tmp[1] << 8) | tmp[2];
            if (cache.size > 65536) cache.clear();
            cache.set(key, rgb);
          }
          out[o] = (rgb >> 16) & 255; out[o + 1] = (rgb >> 8) & 255; out[o + 2] = rgb & 255;
          return out;
        } });
    }
    cs.colorants = colorants; cs.alt = alt;
    if (colorants.every((x) => x === 'None')) cs.invisible = true;
    return cs;
  }

  function fallbackCS(doc, v, msg) {
    v = R(doc, v);
    let n = 0, fam = null;
    if (Array.isArray(v)) {
      fam = nameOf(R(doc, v[0]));
      if (fam === 'Separation' || fam === 'Indexed' || fam === 'I' || fam === 'CalGray') n = 1;
      else if (fam === 'DeviceN') { const nn = R(doc, v[1]); n = Array.isArray(nn) ? nn.length : 1; }
      else if (fam === 'ICCBased') { const s = R(doc, v[1]); n = s && s.dict instanceof Map ? dnum(doc, s.dict, 'N', 0) | 0 : 0; }
      else if (fam === 'Lab' || fam === 'CalRGB') n = 3;
    }
    const base = fam === 'Separation' || fam === 'DeviceN' ? inkGray(n || 1, fam) : ([1, 3, 4].includes(n) ? deviceCS(n) : AUTO_CS);
    return Object.assign({}, base, { fallback: true, warning: msg });
  }
  async function colorSpace(doc, csObj, resources) {
    try { return await parseCS(doc, csObj, resources, 0); } catch (e) { return fallbackCS(doc, csObj, errMsg(e)); }
  }

  // =====================================================================================
  // Functions
  // =====================================================================================
  function decorate(f, nIn, nOut, domain, range) { f.nIn = nIn; f.nOut = nOut; f.domain = domain; f.range = range; return f; }
  function parseFn(doc, obj, depth, active) {
    if (depth > 12) return Promise.reject(new Error('Function nesting too deep'));
    const B = P(), cache = cacheOf(doc);
    if (obj instanceof B.PdfRef) {
      const key = obj.num + ' ' + obj.gen;
      if (active && active.has(key)) return Promise.reject(new Error('Function refers to itself'));
      const chain = new Set(active || []).add(key);
      if (cache) return memoRef(cache.fn, key, depth > 0, () => parseFnValue(doc, R(doc, obj), depth, chain));
      return parseFnValue(doc, R(doc, obj), depth, chain);
    }
    return parseFnValue(doc, R(doc, obj), depth, active);
  }
  async function fn(doc, fnObj) { return parseFn(doc, fnObj, 0); }

  async function parseFnValue(doc, v, depth, active) {
    if (Array.isArray(v)) {
      if (!v.length) throw new Error('Empty function array');
      const fns = [];
      for (const x of v) fns.push(await parseFn(doc, x, depth + 1, active));
      const k = fns.length;
      const f = (input) => { const out = new Array(k); for (let i = 0; i < k; i++) { const r = fns[i](input); out[i] = r.length ? r[0] : 0; } return out; };
      return decorate(f, fns[0].nIn, k, fns[0].domain, null);
    }
    const dict = isStreamLike(v) ? v.dict : (v instanceof Map ? v : null);
    if (!dict) throw new Error('Not a function');
    const type = dnum(doc, dict, 'FunctionType', -1);
    let domain = numArray(doc, dict.get('Domain'));
    if (!domain || domain.length < 2) domain = [0, 1];
    domain = domain.slice(0, domain.length & ~1);
    for (let i = 0; i < domain.length; i += 2) if (domain[i] > domain[i + 1]) { const t = domain[i]; domain[i] = domain[i + 1]; domain[i + 1] = t; }
    let range = numArray(doc, dict.get('Range'));
    if (range && range.length < 2) range = null;
    if (range) range = range.slice(0, range.length & ~1);
    switch (type) {
      case 0: return sampledFn(doc, v, dict, domain, range);
      case 2: return expFn(doc, dict, domain, range);
      case 3: return stitchFn(doc, dict, domain, range, depth, active);
      case 4: return psFn(doc, v, domain, range);
    }
    throw new Error('Unsupported function type ' + type);
  }
  function clampOut(out, range) {
    if (!range) return out;
    for (let j = 0; j < out.length && 2 * j + 1 < range.length; j++) {
      const v = out[j];
      out[j] = v !== v ? range[2 * j] : clamp(v, range[2 * j], range[2 * j + 1]);
    }
    return out;
  }

  // ----- type 0: sampled -----
  function readSamples(data, total, bps) {
    const out = new Float32Array(total);
    if (bps === 8) { for (let i = 0; i < total; i++) out[i] = (data[i] || 0) / 255; return out; }
    if (bps === 16) { for (let i = 0; i < total; i++) out[i] = (((data[2 * i] || 0) << 8) | (data[2 * i + 1] || 0)) / 65535; return out; }
    const maxv = Math.pow(2, bps) - 1;
    let pos = 0, buf = 0, bits = 0;
    for (let i = 0; i < total; i++) {
      while (bits < bps) { buf = buf * 256 + (data[pos++] || 0); bits += 8; }
      const sh = Math.pow(2, bits - bps), v = Math.floor(buf / sh);
      buf -= v * sh; bits -= bps;
      out[i] = v / maxv;
    }
    return out;
  }
  async function sampledFn(doc, s, dict, domain, range) {
    if (!isStreamLike(s)) throw new Error('Sampled function must be a stream');
    if (!range) throw new Error('Sampled function needs /Range');
    const m = domain.length >> 1, n = range.length >> 1;
    const size = numArray(doc, dict.get('Size'));
    if (!size || size.length < m) throw new Error('Sampled function: bad /Size');
    const sz = size.slice(0, m).map((x) => Math.max(1, Math.floor(x)));
    const bps = dnum(doc, dict, 'BitsPerSample', 8);
    if ([1, 2, 4, 8, 12, 16, 24, 32].indexOf(bps) < 0) throw new Error('Sampled function: bad BitsPerSample');
    let encode = numArray(doc, dict.get('Encode'));
    if (!encode || encode.length < 2 * m) { encode = []; for (let i = 0; i < m; i++) encode.push(0, sz[i] - 1); }
    let decode = numArray(doc, dict.get('Decode'));
    if (!decode || decode.length < 2 * n) decode = range.slice();
    let total = n;
    for (const x of sz) { total *= x; if (total > (1 << 24)) throw new Error('Sampled function too large'); }
    const samples = readSamples((await decodeStreamEx(doc, s)).data, total, bps);
    const interp = (x, x0, x1, y0, y1) => (x1 === x0 ? y0 : y0 + (x - x0) * (y1 - y0) / (x1 - x0));
    let f;
    if (m === 1) {
      const d0 = domain[0], d1 = domain[1], e0 = encode[0], e1 = encode[1], s0 = sz[0];
      f = (input) => {
        const x = clamp(+input[0] || 0, d0, d1);
        const e = clamp(interp(x, d0, d1, e0, e1), 0, s0 - 1);
        const i0 = Math.floor(e), i1 = i0 < s0 - 1 ? i0 + 1 : i0, t = e - i0;
        const out = new Array(n);
        for (let j = 0; j < n; j++) {
          const v = samples[i0 * n + j] + (samples[i1 * n + j] - samples[i0 * n + j]) * t;
          out[j] = decode[2 * j] + v * (decode[2 * j + 1] - decode[2 * j]);
        }
        return clampOut(out, range);
      };
    } else {
      const corners = m <= 10 ? 1 << m : 0;
      f = (input) => {
        const out = new Array(n);
        if (!corners) { // too many inputs for multilinear: nearest sample
          let idx = 0, k = n;
          for (let i = 0; i < m; i++) { const x = clamp(+input[i] || 0, domain[2 * i], domain[2 * i + 1]); idx += Math.round(clamp(interp(x, domain[2 * i], domain[2 * i + 1], encode[2 * i], encode[2 * i + 1]), 0, sz[i] - 1)) * k; k *= sz[i]; }
          for (let j = 0; j < n; j++) out[j] = decode[2 * j] + samples[idx + j] * (decode[2 * j + 1] - decode[2 * j]);
          return clampOut(out, range);
        }
        const w = new Float64Array(corners).fill(1), at = new Int32Array(corners);
        let k = n, bit = 1;
        for (let i = 0; i < m; i++) {
          const x = clamp(+input[i] || 0, domain[2 * i], domain[2 * i + 1]);
          const e = clamp(interp(x, domain[2 * i], domain[2 * i + 1], encode[2 * i], encode[2 * i + 1]), 0, sz[i] - 1);
          let e0 = Math.floor(e); if (e0 >= sz[i] - 1) e0 = Math.max(0, sz[i] - 2);
          const t = sz[i] > 1 ? e - e0 : 0, o0 = e0 * k, o1 = sz[i] > 1 ? o0 + k : o0;
          for (let j = 0; j < corners; j++) { if (j & bit) { w[j] *= t; at[j] += o1; } else { w[j] *= 1 - t; at[j] += o0; } }
          k *= sz[i]; bit <<= 1;
        }
        for (let j = 0; j < n; j++) {
          let v = 0;
          for (let c = 0; c < corners; c++) if (w[c]) v += samples[at[c] + j] * w[c];
          out[j] = decode[2 * j] + v * (decode[2 * j + 1] - decode[2 * j]);
        }
        return clampOut(out, range);
      };
    }
    return decorate(f, m, n, domain, range);
  }

  // ----- type 2: exponential -----
  function expFn(doc, dict, domain, range) {
    const c0 = numArray(doc, dict.get('C0')) || [0], c1 = numArray(doc, dict.get('C1')) || [1];
    const N = dnum(doc, dict, 'N', 1), n = Math.max(c0.length, c1.length);
    const d0 = domain[0], d1 = domain[1];
    const f = (input) => {
      const x = clamp(+input[0] || 0, d0, d1);
      let xn = N === 1 ? x : Math.pow(x, N);
      if (!isFinite(xn)) xn = 0;
      const out = new Array(n);
      for (let j = 0; j < n; j++) { const a = j < c0.length ? c0[j] : 0, b = j < c1.length ? c1[j] : 1; out[j] = a + xn * (b - a); }
      return clampOut(out, range);
    };
    return decorate(f, 1, n, domain, range);
  }

  // ----- type 3: stitching -----
  async function stitchFn(doc, dict, domain, range, depth, active) {
    const list = R(doc, dict.get('Functions'));
    if (!Array.isArray(list) || !list.length) throw new Error('Stitching function without /Functions');
    const fns = [];
    for (const x of list) fns.push(await parseFn(doc, x, depth + 1, active));
    const k = fns.length;
    const bounds = (numArray(doc, dict.get('Bounds')) || []).slice(0, k - 1);
    let encode = numArray(doc, dict.get('Encode'));
    if (!encode || encode.length < 2 * k) { encode = []; for (let i = 0; i < k; i++) encode.push(0, 1); }
    const d0 = domain[0], d1 = domain[1];
    const f = (input) => {
      const x = clamp(+input[0] || 0, d0, d1);
      let i = 0;
      while (i < bounds.length && x >= bounds[i]) i++;
      const lo = i > 0 ? bounds[i - 1] : d0, hi = i < bounds.length ? bounds[i] : d1;
      const r0 = encode[2 * i], r1 = encode[2 * i + 1];
      const t = hi === lo ? r0 : r0 + (x - lo) * (r1 - r0) / (hi - lo);
      const out = fns[i]([t]).slice();
      return clampOut(out, range);
    };
    return decorate(f, 1, range ? range.length >> 1 : fns[0].nOut, domain, range);
  }

  // ----- type 4: PostScript calculator -----
  const PS_OPS = ['abs', 'add', 'atan', 'ceiling', 'cos', 'cvi', 'cvr', 'div', 'exp', 'floor', 'idiv', 'ln', 'log', 'mod', 'mul', 'neg', 'round', 'sin',
    'sqrt', 'sub', 'truncate', 'and', 'bitshift', 'eq', 'false', 'ge', 'gt', 'le', 'lt', 'ne', 'not', 'or', 'true', 'xor', 'copy', 'dup', 'exch', 'index', 'pop', 'roll'];
  const PS_INDEX = {}; PS_OPS.forEach((o, i) => { PS_INDEX[o] = i; });
  function compilePS(src) {
    const toks = [], re = /%[^\r\n]*|[{}]|[^\s{}%[\]()<>/]+/g;
    let m;
    while ((m = re.exec(src))) if (m[0][0] !== '%') toks.push(m[0]);
    const ops = [], args = [];
    let p = 0;
    if (toks[p++] !== '{') throw new Error('PostScript function must start with {');
    const block = (lvl) => {
      if (lvl > 64) throw new Error('PostScript procedures nested too deep');
      while (p < toks.length) {
        const t = toks[p++];
        if (t === '}') return;
        if (t === '{') {
          const jz = ops.length; ops.push(1); args.push(0);
          block(lvl + 1);
          if (toks[p] === '{') {
            p++;
            const jmp = ops.length; ops.push(2); args.push(0);
            args[jz] = ops.length;
            block(lvl + 1);
            args[jmp] = ops.length;
            if (toks[p++] !== 'ifelse') throw new Error('PostScript: expected ifelse');
          } else {
            args[jz] = ops.length;
            if (toks[p++] !== 'if') throw new Error('PostScript: expected if');
          }
          continue;
        }
        if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) { ops.push(0); args.push(parseFloat(t)); continue; }
        const r = /^(\d+)#([0-9a-zA-Z]+)$/.exec(t);
        if (r) { ops.push(0); args.push(parseInt(r[2], +r[1]) || 0); continue; }
        const idx = PS_INDEX[t];
        if (idx === undefined) throw new Error('PostScript: unknown operator ' + t);
        ops.push(10 + idx); args.push(0);
      }
      throw new Error('PostScript: unterminated procedure');
    };
    block(0);
    return { ops: Int32Array.from(ops), args: Float64Array.from(args) };
  }
  const DEG = Math.PI / 180;
  function runPS(prog, input, nIn, st) {
    const ops = prog.ops, args = prog.args, L = ops.length;
    let sp = 0, a, b;
    const need = (k) => { if (sp < k) throw new Error('PostScript stack underflow'); };
    for (let i = 0; i < nIn; i++) st[sp++] = input[i];
    let steps = 0;
    for (let pc = 0; pc < L; pc++) {
      if (++steps > 1e6) throw new Error('PostScript: too many steps');
      const op = ops[pc];
      if (op === 0) { if (sp >= 100) throw new Error('PostScript stack overflow'); st[sp++] = args[pc]; continue; }
      if (op === 1) { need(1); if (!st[--sp]) pc = args[pc] - 1; continue; }
      if (op === 2) { pc = args[pc] - 1; continue; }
      switch (op - 10) {
        case 0: need(1); st[sp - 1] = Math.abs(st[sp - 1]); break;
        case 1: need(2); b = st[--sp]; st[sp - 1] = st[sp - 1] + b; break;
        case 2: need(2); b = st[--sp]; a = Math.atan2(st[sp - 1], b) / DEG; st[sp - 1] = a < 0 ? a + 360 : a; break;
        case 3: need(1); st[sp - 1] = Math.ceil(st[sp - 1]); break;
        case 4: need(1); st[sp - 1] = Math.cos(st[sp - 1] * DEG); break;
        case 5: need(1); st[sp - 1] = Math.trunc(st[sp - 1]); break;
        case 6: need(1); break;
        case 7: need(2); b = st[--sp]; st[sp - 1] = st[sp - 1] / b; break;
        case 8: need(2); b = st[--sp]; st[sp - 1] = Math.pow(st[sp - 1], b); break;
        case 9: need(1); st[sp - 1] = Math.floor(st[sp - 1]); break;
        case 10: need(2); b = st[--sp]; st[sp - 1] = b ? Math.trunc(st[sp - 1] / b) : 0; break;
        case 11: need(1); st[sp - 1] = Math.log(st[sp - 1]); break;
        case 12: need(1); st[sp - 1] = Math.log10(st[sp - 1]); break;
        case 13: need(2); b = st[--sp]; st[sp - 1] = b ? Math.trunc(st[sp - 1]) % Math.trunc(b) : 0; break;
        case 14: need(2); b = st[--sp]; st[sp - 1] = st[sp - 1] * b; break;
        case 15: need(1); st[sp - 1] = -st[sp - 1]; break;
        case 16: need(1); st[sp - 1] = Math.floor(st[sp - 1] + 0.5); break;
        case 17: need(1); st[sp - 1] = Math.sin(st[sp - 1] * DEG); break;
        case 18: need(1); st[sp - 1] = Math.sqrt(st[sp - 1]); break;
        case 19: need(2); b = st[--sp]; st[sp - 1] = st[sp - 1] - b; break;
        case 20: need(1); st[sp - 1] = Math.trunc(st[sp - 1]); break;
        case 21: need(2); b = st[--sp]; a = st[sp - 1]; st[sp - 1] = typeof a === 'boolean' ? (a && !!b) : (a & b); break;
        case 22: need(2); b = st[--sp] | 0; a = st[sp - 1] | 0; st[sp - 1] = b >= 0 ? a << b : a >> -b; break;
        case 23: need(2); b = st[--sp]; st[sp - 1] = st[sp - 1] === b || (+st[sp - 1] === +b && typeof b !== 'boolean'); break;
        case 24: if (sp >= 100) throw new Error('PostScript stack overflow'); st[sp++] = false; break;
        case 25: need(2); b = st[--sp]; st[sp - 1] = st[sp - 1] >= b; break;
        case 26: need(2); b = st[--sp]; st[sp - 1] = st[sp - 1] > b; break;
        case 27: need(2); b = st[--sp]; st[sp - 1] = st[sp - 1] <= b; break;
        case 28: need(2); b = st[--sp]; st[sp - 1] = st[sp - 1] < b; break;
        case 29: need(2); b = st[--sp]; st[sp - 1] = !(st[sp - 1] === b || (+st[sp - 1] === +b && typeof b !== 'boolean')); break;
        case 30: need(1); a = st[sp - 1]; st[sp - 1] = typeof a === 'boolean' ? !a : ~a; break;
        case 31: need(2); b = st[--sp]; a = st[sp - 1]; st[sp - 1] = typeof a === 'boolean' ? (a || !!b) : (a | b); break;
        case 32: if (sp >= 100) throw new Error('PostScript stack overflow'); st[sp++] = true; break;
        case 33: need(2); b = st[--sp]; a = st[sp - 1]; st[sp - 1] = typeof a === 'boolean' ? (a !== !!b) : (a ^ b); break;
        case 34: { need(1); const k = st[--sp] | 0; if (k < 0 || k > sp || sp + k > 100) throw new Error('PostScript: bad copy'); for (let i = 0; i < k; i++) st[sp + i] = st[sp - k + i]; sp += k; break; }
        case 35: need(1); if (sp >= 100) throw new Error('PostScript stack overflow'); st[sp] = st[sp - 1]; sp++; break;
        case 36: need(2); a = st[sp - 1]; st[sp - 1] = st[sp - 2]; st[sp - 2] = a; break;
        case 37: { need(1); const k = st[--sp] | 0; if (k < 0 || k >= sp) throw new Error('PostScript: bad index'); st[sp] = st[sp - 1 - k]; sp++; break; }
        case 38: need(1); sp--; break;
        case 39: {
          need(2); let j = st[--sp] | 0; const k = st[--sp] | 0;
          if (k < 0 || k > sp) throw new Error('PostScript: bad roll');
          if (k > 1) {
            j = ((j % k) + k) % k;
            if (j) { const tmp = st.slice(sp - k, sp); for (let i = 0; i < k; i++) st[sp - k + (i + j) % k] = tmp[i]; }
          }
          break;
        }
        default: throw new Error('PostScript: bad opcode');
      }
    }
    return sp;
  }
  async function psFn(doc, s, domain, range) {
    if (!isStreamLike(s)) throw new Error('PostScript function must be a stream');
    if (!range) throw new Error('PostScript function needs /Range');
    const prog = compilePS(latin1((await decodeStreamEx(doc, s)).data, 0, Infinity));
    const m = domain.length >> 1, n = range.length >> 1, st = new Array(100), inp = new Array(m);
    const f = (input) => {
      for (let i = 0; i < m; i++) inp[i] = clamp(+input[i] || 0, domain[2 * i], domain[2 * i + 1]);
      const out = new Array(n);
      try {
        const sp = runPS(prog, inp, m, st);
        if (sp < n) throw new Error('PostScript: too few results');
        for (let j = 0; j < n; j++) { const v = st[sp - n + j]; out[j] = typeof v === 'boolean' ? (v ? 1 : 0) : +v; }
      } catch (e) {
        for (let j = 0; j < n; j++) out[j] = range[2 * j];
      }
      return clampOut(out, range);
    };
    return decorate(f, m, n, domain, range);
  }

  // =====================================================================================
  // CCITT fax (Group 3 1-D, Group 3 2-D, Group 4), after the xpdf/pdf.js decoder design
  // =====================================================================================
  const CCITT_WHITE = [[0, '00110101'], [1, '000111'], [2, '0111'], [3, '1000'], [4, '1011'], [5, '1100'], [6, '1110'], [7, '1111'], [8, '10011'], [9, '10100'],
    [10, '00111'], [11, '01000'], [12, '001000'], [13, '000011'], [14, '110100'], [15, '110101'], [16, '101010'], [17, '101011'], [18, '0100111'], [19, '0001100'],
    [20, '0001000'], [21, '0010111'], [22, '0000011'], [23, '0000100'], [24, '0101000'], [25, '0101011'], [26, '0010011'], [27, '0100100'], [28, '0011000'], [29, '00000010'],
    [30, '00000011'], [31, '00011010'], [32, '00011011'], [33, '00010010'], [34, '00010011'], [35, '00010100'], [36, '00010101'], [37, '00010110'], [38, '00010111'], [39, '00101000'],
    [40, '00101001'], [41, '00101010'], [42, '00101011'], [43, '00101100'], [44, '00101101'], [45, '00000100'], [46, '00000101'], [47, '00001010'], [48, '00001011'], [49, '01010010'],
    [50, '01010011'], [51, '01010100'], [52, '01010101'], [53, '00100100'], [54, '00100101'], [55, '01011000'], [56, '01011001'], [57, '01011010'], [58, '01011011'], [59, '01001010'],
    [60, '01001011'], [61, '00110010'], [62, '00110011'], [63, '00110100'],
    [64, '11011'], [128, '10010'], [192, '010111'], [256, '0110111'], [320, '00110110'], [384, '00110111'], [448, '01100100'], [512, '01100101'], [576, '01101000'], [640, '01100111'],
    [704, '011001100'], [768, '011001101'], [832, '011010010'], [896, '011010011'], [960, '011010100'], [1024, '011010101'], [1088, '011010110'], [1152, '011010111'], [1216, '011011000'],
    [1280, '011011001'], [1344, '011011010'], [1408, '011011011'], [1472, '010011000'], [1536, '010011001'], [1600, '010011010'], [1664, '011000'], [1728, '010011011']];
  const CCITT_BLACK = [[0, '0000110111'], [1, '010'], [2, '11'], [3, '10'], [4, '011'], [5, '0011'], [6, '0010'], [7, '00011'], [8, '000101'], [9, '000100'],
    [10, '0000100'], [11, '0000101'], [12, '0000111'], [13, '00000100'], [14, '00000111'], [15, '000011000'], [16, '0000010111'], [17, '0000011000'], [18, '0000001000'], [19, '00001100111'],
    [20, '00001101000'], [21, '00001101100'], [22, '00000110111'], [23, '00000101000'], [24, '00000010111'], [25, '00000011000'], [26, '000011001010'], [27, '000011001011'], [28, '000011001100'], [29, '000011001101'],
    [30, '000001101000'], [31, '000001101001'], [32, '000001101010'], [33, '000001101011'], [34, '000011010010'], [35, '000011010011'], [36, '000011010100'], [37, '000011010101'], [38, '000011010110'], [39, '000011010111'],
    [40, '000001101100'], [41, '000001101101'], [42, '000011011010'], [43, '000011011011'], [44, '000001010100'], [45, '000001010101'], [46, '000001010110'], [47, '000001010111'], [48, '000001100100'], [49, '000001100101'],
    [50, '000001010010'], [51, '000001010011'], [52, '000000100100'], [53, '000000110111'], [54, '000000111000'], [55, '000000100111'], [56, '000000101000'], [57, '000001011000'], [58, '000001011001'], [59, '000000101011'],
    [60, '000000101100'], [61, '000001011010'], [62, '000001100110'], [63, '000001100111'],
    [64, '0000001111'], [128, '000011001000'], [192, '000011001001'], [256, '000001011011'], [320, '000000110011'], [384, '000000110100'], [448, '000000110101'], [512, '0000001101100'],
    [576, '0000001101101'], [640, '0000001001010'], [704, '0000001001011'], [768, '0000001001100'], [832, '0000001001101'], [896, '0000001110010'], [960, '0000001110011'], [1024, '0000001110100'],
    [1088, '0000001110101'], [1152, '0000001110110'], [1216, '0000001110111'], [1280, '0000001010010'], [1344, '0000001010011'], [1408, '0000001010100'], [1472, '0000001010101'], [1536, '0000001011010'],
    [1600, '0000001011011'], [1664, '0000001100100'], [1728, '0000001100101']];
  const CCITT_EXT = [[1792, '00000001000'], [1856, '00000001100'], [1920, '00000001101'], [1984, '000000010010'], [2048, '000000010011'], [2112, '000000010100'], [2176, '000000010101'],
    [2240, '000000010110'], [2304, '000000010111'], [2368, '000000011100'], [2432, '000000011101'], [2496, '000000011110'], [2560, '000000011111']];
  // 2-D modes: 0 pass, 1 horizontal, 2 V0, 3 VR1, 4 VR2, 5 VR3, 6 VL1, 7 VL2, 8 VL3
  const CCITT_2D = [[0, '0001'], [1, '001'], [2, '1'], [3, '011'], [4, '000011'], [5, '0000011'], [6, '010'], [7, '000010'], [8, '0000010']];
  const V_DELTA = [0, 0, 0, 1, 2, 3, -1, -2, -3];
  let CCITT_T = null;
  function ccittTables() {
    if (CCITT_T) return CCITT_T;
    const build = (codes, width) => {
      const t = new Int32Array(1 << width);
      for (const [val, code] of codes) {
        const len = code.length, v = parseInt(code, 2), sh = width - len;
        for (let i = v << sh, e = (v + 1) << sh; i < e; i++) t[i] = (val << 4) | len;
      }
      return t;
    };
    CCITT_T = { white: build(CCITT_WHITE.concat(CCITT_EXT), 12), black: build(CCITT_BLACK.concat(CCITT_EXT), 13), twoD: build(CCITT_2D, 7) };
    return CCITT_T;
  }
  function ccitt(input, opts) {
    input = toBytes(input); opts = opts || {};
    const T = ccittTables();
    const K = +opts.K || 0;
    const columns = opts.Columns > 0 ? Math.min(Math.floor(opts.Columns), 1 << 20) : 1728;
    const maxRows = opts.Rows > 0 ? Math.floor(opts.Rows) : 0;
    const byteAlign = !!opts.EncodedByteAlign, blackIs1 = !!opts.BlackIs1, eoblock = opts.EndOfBlock !== false, eoline = !!opts.EndOfLine;
    const rowBytes = (columns + 7) >> 3;
    let out = new Uint8Array(rowBytes * (maxRows || clamp(input.length >> 2, 16, 65536)));
    if (maxRows && out.length > 1 << 28) throw new Error('CCITT image too large');
    let rowsOut = 0;
    const n = input.length;
    let pos = 0, buf = 0, cnt = 0;
    const look = (k) => {
      while (cnt < k) {
        if (pos >= n) { if (cnt === 0) return -1; return (buf << (k - cnt)) & ((1 << k) - 1); }
        buf = ((buf << 8) | input[pos++]) & 0xFFFFFF; cnt += 8;
      }
      return (buf >>> (cnt - k)) & ((1 << k) - 1);
    };
    const eat = (k) => { cnt -= k; if (cnt < 0) cnt = 0; };

    const coding = new Int32Array(2 * columns + 8), ref = new Int32Array(2 * columns + 12);
    coding[0] = columns;
    let cpos = 0, err = false;
    const add = (a1, black) => {
      if (a1 > coding[cpos]) {
        if (a1 > columns) { err = true; a1 = columns; }
        if ((cpos & 1) ^ black) ++cpos;
        coding[cpos] = a1;
      }
    };
    const addNeg = (a1, black) => {
      if (a1 > coding[cpos]) {
        if (a1 > columns) { err = true; a1 = columns; }
        if ((cpos & 1) ^ black) ++cpos;
        coding[cpos] = a1;
      } else if (a1 < coding[cpos]) {
        if (a1 < 0) { err = true; a1 = 0; }
        while (cpos > 0 && a1 < coding[cpos - 1]) --cpos;
        coding[cpos] = a1;
      }
    };
    const run = (black) => { // makeup codes + terminating code; -1 on a bad code or end of data
      let total = 0;
      for (let g = 0; g < 64; g++) {
        const c = look(black ? 13 : 12);
        if (c < 0) return -1;
        const e = (black ? T.black : T.white)[c], l = e & 15;
        if (!l) return -1;
        eat(l);
        total += e >> 4;
        if ((e >> 4) < 64) return total;
      }
      return total;
    };
    const decode1D = () => {
      coding[0] = 0; cpos = 0;
      let black = 0;
      while (coding[cpos] < columns) {
        const r = run(black);
        if (r < 0) { add(columns, 0); err = true; break; }
        add(coding[cpos] + r, black);
        if (cpos > 2 * columns + 4) { err = true; break; }
        black ^= 1;
      }
    };
    const decode2D = () => {
      let i = 0;
      for (; coding[i] < columns && i <= cpos; i++) ref[i] = coding[i];
      ref[i] = columns; ref[i + 1] = columns; ref[i + 2] = columns; ref[i + 3] = columns;
      coding[0] = 0; cpos = 0;
      let rpos = 0, black = 0, guard = 0;
      while (coding[cpos] < columns) {
        if (++guard > 4 * columns + 64 || cpos > 2 * columns + 4) { add(columns, 0); err = true; break; }
        const c = look(7), e = c < 0 ? 0 : T.twoD[c];
        if (!(e & 15)) { add(columns, 0); err = true; break; }
        eat(e & 15);
        const mode = e >> 4;
        if (mode === 0) {
          add(ref[rpos + 1], black);
          if (ref[rpos + 1] < columns) rpos += 2;
        } else if (mode === 1) {
          const r1 = run(black), r2 = r1 < 0 ? -1 : run(black ^ 1);
          if (r1 < 0 || r2 < 0) { add(columns, 0); err = true; break; }
          add(coding[cpos] + r1, black);
          if (coding[cpos] < columns) add(coding[cpos] + r2, black ^ 1);
          while (ref[rpos] <= coding[cpos] && ref[rpos] < columns) rpos += 2;
        } else {
          const d = V_DELTA[mode];
          if (d >= 0) add(ref[rpos] + d, black); else addNeg(ref[rpos] + d, black);
          black ^= 1;
          if (coding[cpos] < columns) {
            if (d >= 0) ++rpos; else if (rpos > 0) --rpos; else ++rpos;
            while (ref[rpos] <= coding[cpos] && ref[rpos] < columns) rpos += 2;
          }
        }
      }
    };
    const setBits = (o, a, b) => {
      let i = a;
      while (i < b && (i & 7)) { out[o + (i >> 3)] |= 0x80 >> (i & 7); i++; }
      while (i + 8 <= b) { out[o + (i >> 3)] = 0xFF; i += 8; }
      while (i < b) { out[o + (i >> 3)] |= 0x80 >> (i & 7); i++; }
    };
    const emit = () => { // bits: 1 = black for now; inverted at the end unless BlackIs1
      if (maxRows && rowsOut >= maxRows) return;
      if ((rowsOut + 1) * rowBytes > out.length) out = grow(out, (rowsOut + 1) * rowBytes);
      const o = rowsOut * rowBytes;
      for (let i = 0; i < cpos; i += 2) { const a = coding[i], b = Math.min(coding[i + 1], columns); if (b > a) setBits(o, a, b); }
      rowsOut++;
    };

    let c = look(12);
    while (c === 0) { eat(1); c = look(12); }
    if (c === 1) eat(12);
    let next2D = K < 0;
    if (K > 0) { next2D = look(1) === 0; eat(1); }
    let eof = false, rowGuard = 0;
    while (!eof) {
      if (maxRows && rowsOut >= maxRows) break;
      if (look(1) < 0) break;
      if (++rowGuard > (maxRows || 1 << 20) + 16) break;
      if (K < 0 && look(12) === 1) break; // EOFB
      err = false;
      if (next2D) decode2D(); else decode1D();
      emit();
      if (byteAlign) cnt &= ~7;
      if (!eoblock && maxRows && rowsOut >= maxRows) break;
      let gotEOL = false;
      c = look(12);
      if (eoline) { while (c !== -1 && c !== 1) { eat(1); c = look(12); } } else { while (c === 0) { eat(1); c = look(12); } }
      if (c === 1) { eat(12); gotEOL = true; } else if (c === -1) eof = true;
      if (!eof && K > 0) { next2D = look(1) === 0; eat(1); }
      if (gotEOL && look(12) === 1) eof = true; // RTC / EOFB
      if (err && !eof && !gotEOL) {
        if (K < 0 && !eoline) eof = true; // Group 4 cannot resynchronise
        else {
          let c3;
          while ((c3 = look(12)) !== -1 && c3 !== 1) eat(1);
          if (c3 === -1) eof = true;
          else { eat(12); if (K > 0) { next2D = look(1) === 0; eat(1); } }
        }
      }
    }
    const total = (maxRows || rowsOut) * rowBytes;
    if (out.length < total) out = grow(out, total);
    const res = out.subarray(0, total);
    if (!blackIs1) for (let i = 0; i < total; i++) res[i] ^= 0xFF;
    return res;
  }

  // =====================================================================================
  // JPEG (baseline + progressive Huffman), used in Node and for CMYK/YCCK JPEGs in browsers
  // =====================================================================================
  const ZZ = (() => {
    const z = new Int32Array(64); let i = 0;
    for (let s = 0; s < 15; s++) {
      if (s & 1) { for (let r = Math.max(0, s - 7); r <= Math.min(s, 7); r++) z[i++] = r * 8 + s - r; }
      else { for (let r = Math.min(s, 7); r >= Math.max(0, s - 7); r--) z[i++] = r * 8 + s - r; }
    }
    return z;
  })();
  const IDCT_T = (() => {
    const t = new Float32Array(64);
    for (let x = 0; x < 8; x++) for (let u = 0; u < 8; u++) t[x * 8 + u] = 0.5 * (u === 0 ? Math.SQRT1_2 : 1) * Math.cos((2 * x + 1) * u * Math.PI / 16);
    return t;
  })();
  function buildHuff(counts, vals) {
    const lut = new Uint16Array(512), maxcode = new Int32Array(18).fill(-1), mincode = new Int32Array(18), valptr = new Int32Array(18);
    let code = 0, k = 0;
    for (let l = 1; l <= 16; l++) {
      const n = counts[l - 1];
      valptr[l] = k; mincode[l] = code;
      for (let i = 0; i < n; i++, code++, k++) {
        if (l <= 9) { const sh = 9 - l, base = code << sh; for (let j = 0; j < (1 << sh) && base + j < 512; j++) lut[base + j] = (l << 8) | (vals[k] || 0); }
      }
      maxcode[l] = n ? code - 1 : -1;
      code <<= 1;
    }
    return { lut, maxcode, mincode, valptr, vals: Uint8Array.from(vals) };
  }
  function jpegInfo(data) { // header scan up to the frame: {width, height, nc, sof, adobe, jfif, ids}
    let p = 0; const len = data.length;
    while (p + 1 < len && !(data[p] === 0xFF && data[p + 1] === 0xD8)) p++;
    if (p + 1 >= len) return null;
    p += 2;
    let adobe = -1, jfif = false;
    while (p + 3 < len) {
      if (data[p] !== 0xFF) { p++; continue; }
      const m = data[p + 1];
      if (m === 0xFF) { p++; continue; }
      if (m === 0xD8 || m === 0x01 || m === 0x00 || (m >= 0xD0 && m <= 0xD7)) { p += 2; continue; }
      const L = (data[p + 2] << 8) | data[p + 3], s = p + 4;
      if (m === 0xE0 && latin1(data, s, s + 4) === 'JFIF') jfif = true;
      if (m === 0xEE && latin1(data, s, s + 5) === 'Adobe') adobe = data[s + 11];
      if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
        const nc = data[s + 5], ids = [];
        for (let i = 0; i < nc; i++) ids.push(data[s + 6 + i * 3]);
        return { width: (data[s + 3] << 8) | data[s + 4], height: (data[s + 1] << 8) | data[s + 2], nc, sof: m - 0xC0, adobe, jfif, ids, start: 0 };
      }
      if (m === 0xDA || m === 0xD9) return null;
      p += 2 + L;
    }
    return null;
  }
  function decodeJpeg(data, opts) {
    data = toBytes(data); opts = opts || {};
    const len = data.length;
    let p = 0;
    while (p + 1 < len && !(data[p] === 0xFF && data[p + 1] === 0xD8)) p++;
    if (p + 1 >= len) throw new Error('Not a JPEG');
    p += 2;
    const qt = [], dcT = [], acT = [], warnings = [];
    let frame = null, ri = 0, adobe = -1;
    while (p < len) {
      if (data[p] !== 0xFF) { p++; continue; }
      const m = data[p + 1];
      if (m === 0xFF) { p++; continue; }
      p += 2;
      if (m === 0xD8 || m === 0x01 || m === 0x00 || (m >= 0xD0 && m <= 0xD7)) continue;
      if (m === 0xD9) break;
      if (p + 2 > len) break;
      const L = (data[p] << 8) | data[p + 1], s = p + 2, e = Math.min(len, p + L);
      if (m === 0xEE && latin1(data, s, s + 5) === 'Adobe') adobe = data[s + 11];
      else if (m === 0xDB) {
        let q = s;
        while (q < e) {
          const pq = data[q] >> 4, tq = data[q] & 3, t = new Int32Array(64); q++;
          for (let k = 0; k < 64; k++) { if (pq) { t[ZZ[k]] = (data[q] << 8) | data[q + 1]; q += 2; } else t[ZZ[k]] = data[q++]; }
          qt[tq] = t;
        }
      } else if (m === 0xC4) {
        let q = s;
        while (q + 17 <= e) {
          const tc = data[q] >> 4, th = data[q] & 3, counts = data.subarray(q + 1, q + 17);
          let total = 0; for (let i = 0; i < 16; i++) total += counts[i];
          (tc === 0 ? dcT : acT)[th] = buildHuff(counts, data.subarray(q + 17, q + 17 + total));
          q += 17 + total;
        }
      } else if (m === 0xDD) ri = (data[s] << 8) | data[s + 1];
      else if (m === 0xC0 || m === 0xC1 || m === 0xC2) frame = jpegFrame(data, s, m === 0xC2);
      else if (m >= 0xC3 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) throw new Error('Unsupported JPEG coding (SOF' + (m - 0xC0) + ')');
      else if (m === 0xDA) {
        if (!frame) throw new Error('JPEG scan before frame header');
        const ns = data[s], comps = [];
        let q = s + 1;
        for (let i = 0; i < ns; i++) {
          const c = frame.byId[data[q]];
          if (c) { c.dc = dcT[data[q + 1] >> 4]; c.ac = acT[data[q + 1] & 3]; comps.push(c); }
          q += 2;
        }
        if (comps.length) p = jpegScan(data, p + L, frame, comps, ri, data[q], data[q + 1], data[q + 2] >> 4, data[q + 2] & 15, warnings, qt);
        else p += L;
        continue;
      }
      p += L;
    }
    if (!frame) throw new Error('JPEG has no frame header');
    return jpegOutput(frame, qt, adobe, opts.colorTransform, warnings);
  }
  function jpegFrame(data, s, progressive) {
    const precision = data[s], height = (data[s + 1] << 8) | data[s + 2], width = (data[s + 3] << 8) | data[s + 4], n = data[s + 5];
    if (!width || !height || !n || n > 4) throw new Error('Bad or unsupported JPEG frame');
    const comps = []; let q = s + 6, hmax = 1, vmax = 1;
    for (let i = 0; i < n; i++, q += 3) {
      const c = { id: data[q], h: (data[q + 1] >> 4) || 1, v: (data[q + 1] & 15) || 1, tq: data[q + 2] & 3, pred: 0 };
      if (c.h > 4) c.h = 4; if (c.v > 4) c.v = 4;
      hmax = Math.max(hmax, c.h); vmax = Math.max(vmax, c.v); comps.push(c);
    }
    if (n === 1) { comps[0].h = comps[0].v = 1; hmax = vmax = 1; }
    const mcusPerLine = Math.ceil(width / (8 * hmax)), mcusPerColumn = Math.ceil(height / (8 * vmax));
    let samples = 0;
    for (const c of comps) samples += mcusPerLine * c.h * mcusPerColumn * c.v * 64;
    if (samples > 1.2e8) throw new Error('JPEG too large (' + width + 'x' + height + ')');
    for (const c of comps) {
      c.bpl = Math.ceil(Math.ceil(width * c.h / hmax) / 8); c.bpc = Math.ceil(Math.ceil(height * c.v / vmax) / 8);
      c.bplMcu = mcusPerLine * c.h; c.bpcMcu = mcusPerColumn * c.v;
      c.stride = c.bplMcu * 8;
      c.data = progressive ? new Int16Array(c.bplMcu * c.bpcMcu * 64) : null; // baseline: IDCT straight into c.plane
      c.plane = null;
    }
    const byId = {}; for (const c of comps) byId[c.id] = c;
    return { precision, width, height, comps, byId, hmax, vmax, mcusPerLine, mcusPerColumn, progressive };
  }
  function jpegScan(data, start, frame, comps, ri, Ss, Se, Ah, Al, warnings, qt) {
    const len = data.length;
    const level = frame.precision === 12 ? 2048 : 128, scale = frame.precision === 12 ? 1 / 16 : 1, blk = new Int16Array(64);
    if (!frame.progressive) {
      for (const c of comps) {
        c.q = qt[c.tq] || null;
        if (!c.q) { c.q = new Int32Array(64).fill(1); warnings.push('JPEG: missing quantization table'); }
        if (!c.plane) c.plane = new Uint8ClampedArray(c.stride * c.bpcMcu * 8).fill(level * scale);
      }
    }
    let p = start, buf = 0, cnt = 0, marker = false;
    const fill = () => {
      while (cnt <= 24) {
        let b = 0;
        if (!marker && p < len) {
          b = data[p];
          if (b === 0xFF) {
            const nx = data[p + 1];
            if (nx === 0) p += 2;
            else if (nx === 0xFF) { p++; continue; }
            else { marker = true; b = 0; }
          } else p++;
        }
        buf = (buf << 8) | b; cnt += 8;
      }
    };
    const bits = (n) => { if (!n) return 0; if (cnt < n) fill(); cnt -= n; return (buf >>> cnt) & ((1 << n) - 1); };
    const bit = () => { if (cnt < 1) fill(); cnt--; return (buf >>> cnt) & 1; };
    const huff = (t) => {
      if (!t) throw new Error('missing Huffman table');
      if (cnt < 16) fill();
      const e = t.lut[(buf >>> (cnt - 9)) & 511];
      if (e) { cnt -= e >> 8; return e & 255; }
      for (let l = 10; l <= 16; l++) {
        const code = (buf >>> (cnt - l)) & ((1 << l) - 1);
        if (code <= t.maxcode[l]) { cnt -= l; return t.vals[t.valptr[l] + code - t.mincode[l]]; }
      }
      throw new Error('bad Huffman code');
    };
    const ext = (s) => { if (!s) return 0; const v = bits(s); return v < (1 << (s - 1)) ? v - (1 << s) + 1 : v; };
    let eobrun = 0, acState = 0, acNext = 0;
    const baseline = (c, off) => {
      blk.fill(0);
      const t = huff(c.dc);
      c.pred += t ? ext(t) : 0; blk[0] = c.pred;
      for (let k = 1; k < 64;) {
        const rs = huff(c.ac), s = rs & 15, r = rs >> 4;
        if (!s) { if (r < 15) break; k += 16; continue; }
        k += r; if (k > 63) break;
        blk[ZZ[k]] = ext(s); k++;
      }
      const bi = off >> 6, by = (bi / c.bplMcu) | 0;
      idctBlock(blk, 0, c.q, c.plane, by * 8 * c.stride + (bi - by * c.bplMcu) * 8, c.stride, level, scale);
    };
    const dcFirst = (c, off) => { const t = huff(c.dc); c.pred += t ? ext(t) * (1 << Al) : 0; c.data[off] = c.pred; };
    const dcSucc = (c, off) => { if (bit()) c.data[off] |= 1 << Al; };
    const acFirst = (c, off) => {
      if (eobrun > 0) { eobrun--; return; }
      const d = c.data;
      for (let k = Ss; k <= Se;) {
        const rs = huff(c.ac), s = rs & 15, r = rs >> 4;
        if (!s) { if (r < 15) { eobrun = bits(r) + (1 << r) - 1; break; } k += 16; continue; }
        k += r; if (k > 63) break;
        d[off + ZZ[k]] = ext(s) * (1 << Al); k++;
      }
    };
    const acSucc = (c, off) => {
      const d = c.data;
      let k = Ss, r = 0;
      while (k <= Se) {
        const z = off + ZZ[k], cur = d[z], sign = cur < 0 ? -1 : 1;
        switch (acState) {
          case 0: {
            const rs = huff(c.ac), s = rs & 15; r = rs >> 4;
            if (!s) { if (r < 15) { eobrun = bits(r) + (1 << r); acState = 4; } else { r = 16; acState = 1; } }
            else { if (s !== 1) throw new Error('bad progressive AC refinement'); acNext = ext(s); acState = r ? 2 : 3; }
            continue;
          }
          case 1: case 2:
            if (cur) d[z] += sign * (bit() << Al);
            else { r--; if (r === 0) acState = acState === 2 ? 3 : 0; }
            break;
          case 3:
            if (cur) d[z] += sign * (bit() << Al);
            else { d[z] = acNext << Al; acState = 0; }
            break;
          case 4:
            if (cur) d[z] += sign * (bit() << Al);
            break;
        }
        k++;
      }
      if (acState === 4) { eobrun--; if (eobrun === 0) acState = 0; }
    };
    let decodeFn;
    if (!frame.progressive) decodeFn = baseline;
    else if (Ss === 0) decodeFn = Ah === 0 ? dcFirst : dcSucc;
    else decodeFn = Ah === 0 ? acFirst : acSucc;
    const single = comps.length === 1;
    const total = single ? comps[0].bpl * comps[0].bpc : frame.mcusPerLine * frame.mcusPerColumn;
    const interval = ri > 0 ? ri : total;
    let mcu = 0;
    while (mcu < total) {
      for (const c of comps) c.pred = 0;
      eobrun = 0; acState = 0; buf = 0; cnt = 0; marker = false;
      const end = Math.min(total, mcu + interval);
      try {
        if (single) {
          const c = comps[0];
          for (; mcu < end; mcu++) { const row = (mcu / c.bpl) | 0; decodeFn(c, (row * c.bplMcu + mcu - row * c.bpl) * 64); }
        } else {
          for (; mcu < end; mcu++) {
            const mr = (mcu / frame.mcusPerLine) | 0, mc = mcu - mr * frame.mcusPerLine;
            for (let ci = 0; ci < comps.length; ci++) {
              const c = comps[ci];
              for (let v = 0; v < c.v; v++) for (let h = 0; h < c.h; h++) decodeFn(c, ((mr * c.v + v) * c.bplMcu + mc * c.h + h) * 64);
            }
          }
        }
      } catch (e) { warnings.push('JPEG: ' + errMsg(e)); mcu = end; }
      while (p < len && !(data[p] === 0xFF && data[p + 1] !== 0 && data[p + 1] !== 0xFF)) p++;
      if (p >= len) break;
      const m = data[p + 1];
      if (m >= 0xD0 && m <= 0xD7) { p += 2; continue; }
      break;
    }
    return p;
  }
  const IDCT_F = new Float32Array(64), IDCT_TMP = new Float32Array(64), IDCT_NZ = new Uint8Array(8);
  function idctBlock(d, off, q, out, ob, stride, level, scale) {
    const F = IDCT_F, tmp = IDCT_TMP, rowNZ = IDCT_NZ, T = IDCT_T;
    let ac = false;
    for (let k = 0; k < 64; k++) { const v = d[off + k]; F[k] = v * q[k]; if (k && v) ac = true; }
    if (!ac) {
      const v = (F[0] / 8 + level) * scale;
      for (let y = 0; y < 8; y++) { const r = ob + y * stride; for (let x = 0; x < 8; x++) out[r + x] = v; }
      return;
    }
    for (let v = 0; v < 8; v++) {
      const r = v * 8;
      if (!(F[r] || F[r + 1] || F[r + 2] || F[r + 3] || F[r + 4] || F[r + 5] || F[r + 6] || F[r + 7])) { rowNZ[v] = 0; continue; }
      rowNZ[v] = 1;
      const f0 = F[r], f1 = F[r + 1], f2 = F[r + 2], f3 = F[r + 3], f4 = F[r + 4], f5 = F[r + 5], f6 = F[r + 6], f7 = F[r + 7];
      for (let x = 0; x < 8; x++) {
        const t = x * 8;
        tmp[r + x] = T[t] * f0 + T[t + 1] * f1 + T[t + 2] * f2 + T[t + 3] * f3 + T[t + 4] * f4 + T[t + 5] * f5 + T[t + 6] * f6 + T[t + 7] * f7;
      }
    }
    for (let x = 0; x < 8; x++) {
      for (let y = 0; y < 8; y++) {
        const t = y * 8;
        let sum = 0;
        for (let v = 0; v < 8; v++) if (rowNZ[v]) sum += T[t + v] * tmp[v * 8 + x];
        out[ob + y * stride + x] = (sum + level) * scale;
      }
    }
  }
  function idctPlane(c, q, precision) { // progressive frames: transform the stored coefficients
    const stride = c.stride, level = precision === 12 ? 2048 : 128, scale = precision === 12 ? 1 / 16 : 1;
    const out = new Uint8ClampedArray(stride * c.bpcMcu * 8);
    for (let by = 0; by < c.bpcMcu; by++) for (let bx = 0; bx < c.bplMcu; bx++) idctBlock(c.data, (by * c.bplMcu + bx) * 64, q, out, by * 8 * stride + bx * 8, stride, level, scale);
    return out;
  }
  function jpegOutput(frame, qt, adobe, colorTransform, warnings) {
    const { width, height, comps } = frame, n = comps.length;
    let flat = null;
    const planes = comps.map((c) => {
      if (c.plane) return c.plane;
      if (!c.data) return new Uint8ClampedArray(c.stride * c.bpcMcu * 8).fill(128);
      let q = qt[c.tq];
      if (!q) { if (!flat) { flat = new Int32Array(64).fill(1); warnings.push('JPEG: missing quantization table'); } q = flat; }
      return idctPlane(c, q, frame.precision);
    });
    const out = new Uint8ClampedArray(width * height * n);
    for (let ci = 0; ci < n; ci++) {
      const c = comps[ci], pl = planes[ci], stride = c.stride;
      if (c.h === frame.hmax && c.v === frame.vmax) {
        for (let y = 0; y < height; y++) {
          const ro = y * stride;
          for (let x = 0, o = y * width * n + ci; x < width; x++, o += n) out[o] = pl[ro + x];
        }
        continue;
      }
      // subsampled component: bilinear with centred sample positions (libjpeg's "fancy" upsampling)
      const axis = (len, f) => {
        const lim = Math.max(1, Math.ceil(len * f)), i0 = new Int32Array(len), i1 = new Int32Array(len), w = new Float32Array(len);
        for (let x = 0; x < len; x++) {
          let pos = (x + 0.5) * f - 0.5; if (pos < 0) pos = 0;
          let i = Math.floor(pos); if (i > lim - 1) i = lim - 1;
          i0[x] = i; i1[x] = Math.min(i + 1, lim - 1); w[x] = Math.min(1, pos - i);
        }
        return { i0, i1, w };
      };
      const X = axis(width, c.h / frame.hmax), Y = axis(height, c.v / frame.vmax);
      for (let y = 0; y < height; y++) {
        const r0 = Y.i0[y] * stride, r1 = Y.i1[y] * stride, wy = Y.w[y];
        for (let x = 0, o = y * width * n + ci; x < width; x++, o += n) {
          const a = X.i0[x], b = X.i1[x], wx = X.w[x];
          const top = pl[r0 + a] + (pl[r0 + b] - pl[r0 + a]) * wx, bot = pl[r1 + a] + (pl[r1 + b] - pl[r1 + a]) * wx;
          out[o] = top + (bot - top) * wy;
        }
      }
    }
    let transform;
    if (adobe >= 0) transform = adobe !== 0;
    else if (n === 3) transform = colorTransform !== 0 && !(comps[0].id === 0x52 && comps[1].id === 0x47 && comps[2].id === 0x42);
    else transform = colorTransform === 1;
    if (transform && (n === 3 || n === 4)) {
      for (let i = 0; i < out.length; i += n) {
        const Y = out[i], cb = out[i + 1] - 128, cr = out[i + 2] - 128;
        const r = Y + 1.402 * cr, g = Y - 0.344136 * cb - 0.714136 * cr, b = Y + 1.772 * cb;
        if (n === 3) { out[i] = r; out[i + 1] = g; out[i + 2] = b; }
        else { out[i] = 255 - clamp(r, 0, 255); out[i + 1] = 255 - clamp(g, 0, 255); out[i + 2] = 255 - clamp(b, 0, 255); }
      }
    }
    return { width, height, numComps: n, data: new Uint8Array(out.buffer), adobe, transformed: !!transform, warnings };
  }

  // ---------- browser JPEG ----------
  const HAS_BITMAP = typeof createImageBitmap === 'function' && typeof Blob === 'function' && (typeof OffscreenCanvas === 'function' || typeof document !== 'undefined');
  function jpegForBrowser(data, info, ct) {
    // drop metadata segments (EXIF orientation, ICC profiles, XMP) so the browser decodes raw samples;
    // force RGB when the PDF says ColorTransform 0 and the JPEG itself does not say anything
    let p = 0; const len = data.length;
    while (p + 1 < len && !(data[p] === 0xFF && data[p + 1] === 0xD8)) p++;
    const parts = [new Uint8Array([0xFF, 0xD8])];
    const forceRgb = info && info.nc === 3 && info.adobe < 0 && ct === 0;
    if (forceRgb) parts.push(new Uint8Array([0xFF, 0xEE, 0, 14, 0x41, 0x64, 0x6F, 0x62, 0x65, 0, 100, 0, 0, 0, 0, 0]));
    p += 2;
    while (p + 3 < len) {
      if (data[p] !== 0xFF) { p++; continue; }
      const m = data[p + 1];
      if (m === 0xFF) { p++; continue; }
      if (m === 0xDA || m === 0xD9 || (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) || m === 0xDB || m === 0xC4 || m === 0xDD) break;
      const L = (data[p + 2] << 8) | data[p + 3];
      const keep = !(m >= 0xE1 && m <= 0xED) && m !== 0xEF && m !== 0xFE && !(forceRgb && m === 0xE0);
      if (keep) parts.push(data.subarray(p, p + 2 + L));
      p += 2 + L;
    }
    parts.push(data.subarray(p));
    let total = 0; for (const x of parts) total += x.length;
    const out = new Uint8Array(total); let o = 0;
    for (const x of parts) { out.set(x, o); o += x.length; }
    return out;
  }
  async function browserJpeg(data, info, ct) {
    const blob = new Blob([jpegForBrowser(data, info, ct)], { type: 'image/jpeg' });
    try { return await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }); } catch (e) {
      if (e && e.name === 'TypeError') return createImageBitmap(blob);
      throw e;
    }
  }
  function bitmapPixels(bmp, w, h) {
    let canvas;
    if (typeof OffscreenCanvas === 'function') canvas = new OffscreenCanvas(w, h);
    else { canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h; }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h).data;
  }

  // =====================================================================================
  // Images
  // =====================================================================================
  const INLINE_KEYS = { W: 'Width', H: 'Height', BPC: 'BitsPerComponent', CS: 'ColorSpace', F: 'Filter', DP: 'DecodeParms', D: 'Decode', IM: 'ImageMask', I: 'Interpolate', L: 'Length' };
  function imageSource(doc, img, opts) {
    const B = P();
    img = R(doc, img);
    if (!isStreamLike(img)) throw new Error('Not an image');
    let dict = img.dict, stream = img;
    const inline = opts.inline === true || (opts.inline !== false && !(img instanceof B.PdfStream));
    if (inline) {
      dict = new Map();
      for (const [k, v] of img.dict) dict.set(INLINE_KEYS[k] || k, v);
      stream = new B.PdfStream(dict, img.data);
    }
    return { dict, stream };
  }
  function isDefaultDecode(decode, cs, bpc) {
    if (!decode) return true;
    const d = cs.defaultDecode(bpc);
    for (let i = 0; i < d.length; i++) if (decode[i] !== undefined && Math.abs(decode[i] - d[i]) > 1e-9) return false;
    return true;
  }
  function inferComps(len, w, h, bpc) {
    for (const nc of [4, 3, 1]) if (Math.ceil(w * nc * bpc / 8) * h <= len) return nc;
    return 1;
  }
  function unpackRow(src, off, count, bpc, raw) {
    if (bpc === 8) { for (let i = 0; i < count; i++) raw[i] = src[off + i] | 0; return; }
    if (bpc === 16) { for (let i = 0, p = off; i < count; i++, p += 2) raw[i] = (src[p] << 8) | src[p + 1]; return; }
    const mask = (1 << bpc) - 1; let acc = 0, nb = 0, p = off;
    for (let i = 0; i < count; i++) {
      while (nb < bpc) { acc = ((acc << 8) | src[p++]) & 0xFFFFFF; nb += 8; }
      nb -= bpc; raw[i] = (acc >>> nb) & mask;
    }
  }
  // packed samples (rows padded to bytes) -> RGBA, alpha 255
  function samplesToRgba(src, w, h, nc, bpc, cs, decode) {
    const rgba = new Uint8ClampedArray(w * h * 4);
    const out32 = new Uint32Array(rgba.buffer);
    const rowBytes = Math.ceil(w * nc * bpc / 8);
    const dflt = isDefaultDecode(decode, cs, bpc);
    if (bpc === 8 && dflt && nc === 3 && cs.kind === 'rgb') {
      for (let y = 0, o = 0; y < h; y++) {
        for (let x = 0, s = y * rowBytes; x < w; x++, s += 3, o += 4) { rgba[o] = src[s]; rgba[o + 1] = src[s + 1]; rgba[o + 2] = src[s + 2]; rgba[o + 3] = 255; }
      }
      return rgba;
    }
    const shift = bpc > 8 ? bpc - 8 : 0, levels = 1 << (bpc - shift), maxIn = levels - 1;
    if (cs.icc && cs.icc.n === 3 && nc === 3) { // ICC matrix/TRC: per-channel linear tables, matrix, sRGB curve
      const ic = cs.icc, M = ic.M, L = [];
      for (let k = 0; k < 3; k++) {
        const t = new Float32Array(levels), d0 = decode[2 * k], d1 = decode[2 * k + 1];
        for (let v = 0; v < levels; v++) t[v] = ic.lin(k, d0 + (maxIn ? v * (d1 - d0) / maxIn : 0));
        L.push(t);
      }
      const l0 = L[0], l1 = L[1], l2 = L[2], raw = new Int32Array(w * 3);
      for (let y = 0; y < h; y++) {
        unpackRow(src, y * rowBytes, w * 3, bpc, raw);
        for (let x = 0, i = 0, o = y * w * 4; x < w; x++, i += 3, o += 4) {
          const r = l0[raw[i] >> shift], g = l1[raw[i + 1] >> shift], b = l2[raw[i + 2] >> shift];
          rgba[o] = srgbEncode(M[0] * r + M[1] * g + M[2] * b); rgba[o + 1] = srgbEncode(M[3] * r + M[4] * g + M[5] * b); rgba[o + 2] = srgbEncode(M[6] * r + M[7] * g + M[8] * b); rgba[o + 3] = 255;
        }
      }
      return rgba;
    }
    if (nc === 1) {
      const lut = new Uint32Array(levels), lb = new Uint8Array(lut.buffer), tmp = [0, 0, 0], c = [0];
      const d0 = decode[0], d1 = decode[1];
      for (let v = 0; v < levels; v++) {
        c[0] = d0 + (maxIn ? v * (d1 - d0) / maxIn : 0);
        cs.toRgb(c, tmp, 0);
        lb[v * 4] = tmp[0]; lb[v * 4 + 1] = tmp[1]; lb[v * 4 + 2] = tmp[2]; lb[v * 4 + 3] = 255;
      }
      const raw = bpc === 8 || bpc === 1 || bpc === 16 ? null : new Int32Array(w);
      for (let y = 0; y < h; y++) {
        let s = y * rowBytes, o = y * w;
        if (bpc === 8) { for (let x = 0; x < w; x++) out32[o++] = lut[src[s++] | 0]; }
        else if (bpc === 1) {
          let x = 0;
          for (; x + 8 <= w; x += 8) {
            const b = src[s++] | 0;
            out32[o] = lut[b >> 7]; out32[o + 1] = lut[(b >> 6) & 1]; out32[o + 2] = lut[(b >> 5) & 1]; out32[o + 3] = lut[(b >> 4) & 1];
            out32[o + 4] = lut[(b >> 3) & 1]; out32[o + 5] = lut[(b >> 2) & 1]; out32[o + 6] = lut[(b >> 1) & 1]; out32[o + 7] = lut[b & 1]; o += 8;
          }
          if (x < w) { const b = src[s] | 0; for (let k = 7; x < w; x++, k--) out32[o++] = lut[(b >> k) & 1]; }
        } else if (bpc === 16) { for (let x = 0; x < w; x++, s += 2) out32[o++] = lut[src[s] | 0]; }
        else { unpackRow(src, s, w, bpc, raw); for (let x = 0; x < w; x++) out32[o++] = lut[raw[x] >> shift]; }
      }
      return rgba;
    }
    const dl = [];
    for (let k = 0; k < nc; k++) {
      const t = new Float32Array(levels), d0 = decode[2 * k], d1 = decode[2 * k + 1];
      for (let v = 0; v < levels; v++) t[v] = d0 + (maxIn ? v * (d1 - d0) / maxIn : 0);
      dl.push(t);
    }
    const raw = new Int32Array(w * nc), comps = new Array(nc).fill(0), tmp = [0, 0, 0];
    const kind = cs.kind;
    const useCache = kind !== 'cmyk' && kind !== 'rgb' && nc <= 4 && bpc <= 8;
    const cache = useCache ? new Map() : null;
    const bytes8 = kind === 'rgb' && nc === 3 ? dl.map((t) => { const u = new Uint8Array(levels); for (let v = 0; v < levels; v++) u[v] = to255(t[v]); return u; }) : null;
    for (let y = 0; y < h; y++) {
      unpackRow(src, y * rowBytes, w * nc, bpc, raw);
      let o = y * w * 4;
      if (bytes8) {
        const r0 = bytes8[0], r1 = bytes8[1], r2 = bytes8[2];
        for (let x = 0, i = 0; x < w; x++, i += 3, o += 4) { rgba[o] = r0[raw[i] >> shift]; rgba[o + 1] = r1[raw[i + 1] >> shift]; rgba[o + 2] = r2[raw[i + 2] >> shift]; rgba[o + 3] = 255; }
        continue;
      }
      if (kind === 'cmyk' && nc === 4) {
        const t0 = dl[0], t1 = dl[1], t2 = dl[2], t3 = dl[3];
        for (let x = 0, i = 0; x < w; x++, i += 4, o += 4) { cmykToRgb(t0[raw[i] >> shift], t1[raw[i + 1] >> shift], t2[raw[i + 2] >> shift], t3[raw[i + 3] >> shift], rgba, o); rgba[o + 3] = 255; }
        continue;
      }
      for (let x = 0, i = 0; x < w; x++, i += nc, o += 4) {
        let key = 0;
        if (cache) {
          for (let k = 0; k < nc; k++) key = key * 256 + raw[i + k];
          const hit = cache.get(key);
          if (hit !== undefined) { rgba[o] = hit >> 16; rgba[o + 1] = (hit >> 8) & 255; rgba[o + 2] = hit & 255; rgba[o + 3] = 255; continue; }
        }
        for (let k = 0; k < nc; k++) comps[k] = dl[k][raw[i + k] >> shift];
        cs.toRgb(comps, tmp, 0);
        rgba[o] = tmp[0]; rgba[o + 1] = tmp[1]; rgba[o + 2] = tmp[2]; rgba[o + 3] = 255;
        if (cache) { if (cache.size > 65536) cache.clear(); cache.set(key, (tmp[0] << 16) | (tmp[1] << 8) | tmp[2]); }
      }
    }
    return rgba;
  }
  function unpackMask(src, w, h, invert) { // 1-bit stencil -> 255 where paint (sample 0, or 1 with Decode [1 0])
    const out = new Uint8Array(w * h), rowBytes = (w + 7) >> 3;
    const one = invert ? 255 : 0, zero = invert ? 0 : 255;
    for (let y = 0; y < h; y++) {
      let s = y * rowBytes, o = y * w, x = 0;
      for (; x + 8 <= w; x += 8) {
        const b = src[s++] | 0;
        if (b === 0) { out.fill(zero, o, o + 8); o += 8; continue; }
        if (b === 255) { out.fill(one, o, o + 8); o += 8; continue; }
        for (let k = 7; k >= 0; k--) out[o++] = (b >> k) & 1 ? one : zero;
      }
      if (x < w) { const b = src[s] | 0; for (let k = 7; x < w; x++, k--) out[o++] = (b >> k) & 1 ? one : zero; }
    }
    return out;
  }
  function resizeNearest(src, sw, sh, dw, dh, ch) {
    const out = new (src.constructor)(dw * dh * ch), xm = new Int32Array(dw);
    for (let x = 0; x < dw; x++) xm[x] = Math.min(sw - 1, Math.floor(x * sw / dw)) * ch;
    for (let y = 0; y < dh; y++) {
      const so = Math.min(sh - 1, Math.floor(y * sh / dh)) * sw * ch;
      let o = y * dw * ch;
      if (ch === 1) for (let x = 0; x < dw; x++) out[o++] = src[so + xm[x]];
      else for (let x = 0; x < dw; x++) for (let k = 0; k < ch; k++) out[o++] = src[so + xm[x] + k];
    }
    return out;
  }
  function padTo(data, need, fill) {
    if (data.length >= need) return data;
    const d = new Uint8Array(need); d.set(data); if (fill) d.fill(fill, data.length); return d;
  }

  async function decodeImage(doc, img, opts) {
    opts = opts || {};
    const warnings = [];
    let w = 0, h = 0, interpolate = false;
    try {
      const src = imageSource(doc, img, opts);
      w = Math.floor(dnum(doc, src.dict, 'Width', 0)); h = Math.floor(dnum(doc, src.dict, 'Height', 0));
      interpolate = dbool(doc, src.dict, 'Interpolate', false);
      const r = await decodeInner(doc, src, opts, 0, warnings);
      r.warnings = warnings;
      return r;
    } catch (e) {
      return { width: w, height: h, kind: 'unsupported', interpolate, reason: errMsg(e), warnings };
    }
  }

  async function decodeInner(doc, src, opts, depth, warnings) {
    const dict = src.dict;
    const width = Math.floor(dnum(doc, dict, 'Width', 0)), height = Math.floor(dnum(doc, dict, 'Height', 0));
    const out = { width, height, kind: 'unsupported', interpolate: dbool(doc, dict, 'Interpolate', false) };
    if (!(width > 0 && height > 0)) { out.reason = 'Image has no valid /Width and /Height'; return out; }
    if (width * height > MAX_PIXELS) { out.reason = 'Image too large (' + width + 'x' + height + ')'; return out; }
    const isMask = opts.asMask === true || dbool(doc, dict, 'ImageMask', false);
    let bpc = isMask ? 1 : Math.floor(dnum(doc, dict, 'BitsPerComponent', 0));
    const dec = await decodeStreamEx(doc, src.stream);
    for (const x of dec.warnings) warnings.push(x);
    let data = dec.data;
    if (dec.codec === 'JPXDecode') { out.reason = 'JPEG 2000 (JPXDecode) images are not supported'; return out; }
    if (dec.codec === 'JBIG2Decode') { out.reason = 'JBIG2 images are not supported'; return out; }
    if (dec.codec === 'DCTDecode') return dctImage(doc, src, data, dec.parms, opts, depth, warnings, out, isMask);
    if (dec.codec === 'CCITTFaxDecode') {
      const p = dec.parms;
      const columns = Math.floor(dnum(doc, p, 'Columns', 1728));
      data = ccitt(data, { K: dnum(doc, p, 'K', 0), Columns: columns, Rows: Math.floor(dnum(doc, p, 'Rows', 0)) || height,
        BlackIs1: dbool(doc, p, 'BlackIs1', false), EncodedByteAlign: dbool(doc, p, 'EncodedByteAlign', false),
        EndOfBlock: dbool(doc, p, 'EndOfBlock', true), EndOfLine: dbool(doc, p, 'EndOfLine', false) });
      bpc = 1;
      const white = dbool(doc, p, 'BlackIs1', false) ? 0 : 255;
      if (columns !== width) { // re-pack rows to the image width
        const sb = (columns + 7) >> 3, db = (width + 7) >> 3, rows = Math.floor(data.length / sb), d2 = new Uint8Array(db * height).fill(white);
        for (let y = 0; y < Math.min(rows, height); y++) d2.set(data.subarray(y * sb, y * sb + Math.min(sb, db)), y * db);
        data = d2;
      }
      data = padTo(data, ((width + 7) >> 3) * height, white);
    }
    if (isMask) {
      const d = numArray(doc, dict.get('Decode'));
      data = padTo(data, ((width + 7) >> 3) * height, 0);
      out.kind = 'mask'; out.mask = unpackMask(data, width, height, !!(d && d[0] === 1));
      return out;
    }
    let cs = null;
    const csObj = dict.get('ColorSpace');
    if (csObj !== undefined && csObj !== null) cs = await colorSpace(doc, csObj, opts.resources);
    if (!bpc) bpc = 8;
    if (bpc < 1 || bpc > 16) { out.reason = 'Unsupported BitsPerComponent ' + bpc; return out; }
    if (cs && cs.warning) warnings.push(cs.warning);
    if (opts.smask && (!cs || cs.numComps !== 1)) cs = DEVICE_GRAY; // soft masks are always DeviceGray
    else if (!cs || cs.isPattern || cs.toRgb === AUTO_CS.toRgb) cs = deviceCS(inferComps(data.length, width, height, bpc));
    const nc = cs.numComps;
    let decode = numArray(doc, dict.get('Decode'));
    if (!decode || decode.length < 2 * nc) decode = cs.defaultDecode(bpc);
    const need = Math.ceil(width * nc * bpc / 8) * height;
    if (data.length < need) { warnings.push('Image data is short (' + data.length + ' of ' + need + ' bytes)'); data = padTo(data, need, 0); }
    const rgba = samplesToRgba(data, width, height, nc, bpc, cs, decode);
    return finishAlpha(doc, src, opts, depth, warnings, out, rgba, width, height, cs, { data, nc, bpc });
  }

  async function dctImage(doc, src, data, parms, opts, depth, warnings, out, isMask) {
    const dict = src.dict;
    const info = jpegInfo(data);
    let ct = parms ? R(doc, parms.get('ColorTransform')) : undefined;
    if (typeof ct !== 'number') ct = -1;
    let cs = null;
    if (!isMask) { const csObj = dict.get('ColorSpace'); if (csObj !== undefined && csObj !== null) cs = await colorSpace(doc, csObj, opts.resources); }
    const nc = info ? info.nc : (cs ? cs.numComps : 3);
    let decode = isMask ? null : numArray(doc, dict.get('Decode'));
    const hasAlpha = R(doc, dict.get('SMask')) != null || R(doc, dict.get('Mask')) != null;
    let samples = null, w = 0, h = 0, comps = nc;
    if (HAS_BITMAP && nc !== 4 && !(info && info.sof > 2)) {
      try {
        const bmp = await browserJpeg(data, info, ct);
        w = bmp.width; h = bmp.height;
        const plainCs = !cs || ((cs.kind === 'gray' || cs.kind === 'rgb') && cs.numComps === nc);
        if (!isMask && !opts.forceRgba && !hasAlpha && plainCs && (!decode || isDefaultDecode(decode, cs || deviceCS(nc), 8))) {
          out.kind = 'bitmap'; out.bitmap = bmp; out.width = w; out.height = h; return out;
        }
        const px = bitmapPixels(bmp, w, h);
        if (bmp.close) bmp.close();
        samples = new Uint8Array(w * h * nc);
        for (let i = 0, j = 0; i < w * h; i++, j += 4) { if (nc === 1) samples[i] = px[j]; else { samples[i * 3] = px[j]; samples[i * 3 + 1] = px[j + 1]; samples[i * 3 + 2] = px[j + 2]; } }
      } catch (e) { warnings.push('Browser JPEG decoder failed: ' + errMsg(e)); samples = null; }
    }
    if (!samples) {
      try {
        const j = decodeJpeg(data, { colorTransform: ct });
        samples = j.data; w = j.width; h = j.height; comps = j.numComps;
        for (const x of j.warnings) warnings.push(x);
      } catch (e) { out.reason = 'JPEG decode failed: ' + errMsg(e); return out; }
    }
    out.width = w; out.height = h;
    if (isMask) { // a DCT stencil: threshold the grey samples
      const m = new Uint8Array(w * h), d = numArray(doc, dict.get('Decode')), inv = !!(d && d[0] === 1);
      for (let i = 0; i < w * h; i++) m[i] = ((samples[i * comps] >= 128) !== inv) ? 0 : 255;
      out.kind = 'mask'; out.mask = m; return out;
    }
    if (!cs || cs.isPattern || cs.numComps !== comps) {
      if (cs && cs.numComps !== comps) warnings.push('JPEG has ' + comps + ' components but the colour space has ' + cs.numComps);
      cs = deviceCS(comps);
    }
    if (!decode || decode.length < 2 * comps) decode = cs.defaultDecode(8);
    const rgba = samplesToRgba(samples, w, h, comps, 8, cs, decode);
    return finishAlpha(doc, src, opts, depth, warnings, out, rgba, w, h, cs, { data: samples, nc: comps, bpc: 8 });
  }

  // alpha sources: /SMask (soft mask), /Mask array (colour key) or /Mask stream (stencil)
  async function finishAlpha(doc, src, opts, depth, warnings, out, rgba, width, height, cs, raw) {
    const dict = src.dict;
    const smask = R(doc, dict.get('SMask')), mask = R(doc, dict.get('Mask'));
    let alpha = null, aw = 0, ah = 0, matte = null;
    if (isStreamLike(smask) && depth < 2) {
      try {
        const sm = await decodeInner(doc, { dict: smask.dict, stream: smask }, { resources: opts.resources, forceRgba: true, smask: true }, depth + 1, warnings);
        if (sm.kind === 'rgba') {
          aw = sm.width; ah = sm.height; alpha = new Uint8Array(aw * ah);
          for (let i = 0; i < alpha.length; i++) alpha[i] = sm.rgba[i * 4];
          const mt = numArray(doc, smask.dict.get('Matte'));
          if (mt && mt.length >= cs.numComps) matte = cs.toRgb(mt, [0, 0, 0], 0);
        } else if (sm.reason) warnings.push('SMask: ' + sm.reason);
      } catch (e) { warnings.push('SMask: ' + errMsg(e)); }
    } else if (Array.isArray(mask)) {
      const rg = numArray(doc, mask);
      if (rg && rg.length >= 2 * raw.nc) {
        const { data, nc, bpc } = raw, rowBytes = Math.ceil(width * nc * bpc / 8), vals = new Int32Array(width * nc);
        for (let y = 0; y < height; y++) {
          unpackRow(data, y * rowBytes, width * nc, bpc, vals);
          for (let x = 0, i = 0; x < width; x++, i += nc) {
            let inside = true;
            for (let k = 0; k < nc; k++) { const v = vals[i + k]; if (v < rg[2 * k] || v > rg[2 * k + 1]) { inside = false; break; } }
            if (inside) rgba[(y * width + x) * 4 + 3] = 0;
          }
        }
      } else warnings.push('Ignored a malformed /Mask array');
    } else if (isStreamLike(mask) && depth < 2) {
      try {
        const mk = await decodeInner(doc, { dict: mask.dict, stream: mask }, { resources: opts.resources, asMask: true }, depth + 1, warnings);
        if (mk.kind === 'mask') { aw = mk.width; ah = mk.height; alpha = mk.mask; } else if (mk.reason) warnings.push('Mask: ' + mk.reason);
      } catch (e) { warnings.push('Mask: ' + errMsg(e)); }
    }
    if (alpha) {
      let W = width, H = height;
      if ((aw > width || ah > height) && Math.max(aw, width) * Math.max(ah, height) <= MAX_UPSCALE) { W = Math.max(aw, width); H = Math.max(ah, height); }
      if (W !== width || H !== height) { rgba = resizeNearest(rgba, width, height, W, H, 4); width = W; height = H; }
      if (aw !== W || ah !== H) alpha = resizeNearest(alpha, aw, ah, W, H, 1);
      for (let i = 0, j = 3; i < alpha.length; i++, j += 4) rgba[j] = alpha[i];
      if (matte) {
        const m0 = matte[0], m1 = matte[1], m2 = matte[2];
        for (let j = 0; j < rgba.length; j += 4) {
          const a = rgba[j + 3];
          if (a === 0 || a === 255) continue;
          const k = 255 / a;
          rgba[j] = (rgba[j] - m0) * k + m0; rgba[j + 1] = (rgba[j + 1] - m1) * k + m1; rgba[j + 2] = (rgba[j + 2] - m2) * k + m2;
        }
      }
    }
    out.kind = 'rgba'; out.rgba = rgba; out.width = width; out.height = height;
    return out;
  }

  // =====================================================================================
  // Shadings
  // =====================================================================================
  async function shading(doc, shObj, resources) {
    const res = { type: 0, colorSpace: DEVICE_GRAY, coords: [], domain: [0, 1], extend: [false, false], bbox: null, background: null, approx: [128, 128, 128], warnings: [] };
    res.colorAt = () => res.approx.slice();
    res.colorStops = (n) => { const k = Math.max(2, n | 0 || 64), out = []; for (let i = 0; i < k; i++) out.push({ offset: i / (k - 1), color: res.colorAt(res.domain[0] + (res.domain[1] - res.domain[0]) * i / (k - 1)) }); return out; };
    try {
      let v = R(doc, shObj);
      let dict = isStreamLike(v) ? v.dict : (v instanceof Map ? v : null);
      if (dict && dict.has('Shading') && !dict.has('ShadingType')) { v = R(doc, dict.get('Shading')); dict = isStreamLike(v) ? v.dict : (v instanceof Map ? v : null); }
      if (!dict) throw new Error('Not a shading');
      const type = dnum(doc, dict, 'ShadingType', 0) | 0;
      res.type = type;
      const cs = await colorSpace(doc, dict.get('ColorSpace'), resources);
      if (cs.warning) res.warnings.push(cs.warning);
      res.colorSpace = cs;
      const nc = cs.numComps || 1;
      const bg = numArray(doc, dict.get('Background'));
      if (bg && bg.length >= nc) res.background = cs.toRgb(bg, [0, 0, 0], 0);
      const bb = numArray(doc, dict.get('BBox'));
      if (bb && bb.length >= 4) res.bbox = [Math.min(bb[0], bb[2]), Math.min(bb[1], bb[3]), Math.max(bb[0], bb[2]), Math.max(bb[1], bb[3])];
      let func = null;
      if (dict.has('Function')) { try { func = await parseFn(doc, dict.get('Function'), 0); } catch (e) { res.warnings.push('Shading function: ' + errMsg(e)); } }
      const colorOf = (comps, out) => cs.toRgb(func ? func(comps) : comps, out || [0, 0, 0], 0);
      if (type === 2 || type === 3) {
        res.coords = numArray(doc, dict.get('Coords')) || [];
        if (res.coords.length < (type === 2 ? 4 : 6)) throw new Error('Shading: bad /Coords');
        const dm = numArray(doc, dict.get('Domain'));
        if (dm && dm.length >= 2) res.domain = [dm[0], dm[1]];
        const ex = R(doc, dict.get('Extend'));
        if (Array.isArray(ex)) res.extend = [R(doc, ex[0]) === true, R(doc, ex[1]) === true];
        if (!func) throw new Error('Shading without a usable /Function');
        const N = 256, t0 = res.domain[0], t1 = res.domain[1], table = new Float32Array(N * 3), tmp = [0, 0, 0];
        let sr = 0, sg = 0, sb = 0;
        for (let i = 0; i < N; i++) {
          colorOf([t0 + (t1 - t0) * i / (N - 1)], tmp);
          table[i * 3] = tmp[0]; table[i * 3 + 1] = tmp[1]; table[i * 3 + 2] = tmp[2];
          sr += tmp[0]; sg += tmp[1]; sb += tmp[2];
        }
        res.approx = [Math.round(sr / N), Math.round(sg / N), Math.round(sb / N)];
        // table intervals containing a hard edge (stitching bounds, steps) are evaluated exactly
        const jumps = [], jumpAt = new Uint8Array(N);
        for (let i = 0; i < N - 1; i++) {
          let d = 0; for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(table[(i + 1) * 3 + k] - table[i * 3 + k]));
          if (d > 40) { jumps.push(i); jumpAt[i] = 1; }
        }
        res.colorAt = (t) => {
          let s = t1 === t0 ? 0 : ((+t || 0) - t0) / (t1 - t0);
          s = s > 0 ? (s < 1 ? s : 1) : 0;
          const p = s * (N - 1), i = Math.floor(p), f = p - i, j = i < N - 1 ? i + 1 : i;
          if (jumpAt[i] && f > 0) return colorOf([t0 + (t1 - t0) * s]).slice(0, 3);
          return [Math.round(table[i * 3] + (table[j * 3] - table[i * 3]) * f), Math.round(table[i * 3 + 1] + (table[j * 3 + 1] - table[i * 3 + 1]) * f), Math.round(table[i * 3 + 2] + (table[j * 3 + 2] - table[i * 3 + 2]) * f)];
        };
        res.colorStops = (n) => {
          const k = Math.max(2, n | 0 || 64), stops = [];
          for (let i = 0; i < k; i++) stops.push({ offset: i / (k - 1), color: res.colorAt(t0 + (t1 - t0) * i / (k - 1)) });
          const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
          for (const i of jumps) { // add a hard edge (two stops at the same offset) where the colour jumps
            let a = t0 + (t1 - t0) * i / (N - 1), b = t0 + (t1 - t0) * (i + 1) / (N - 1);
            const ca = colorOf([a]).slice(0, 3), cb = colorOf([b]).slice(0, 3);
            for (let it = 0; it < 24; it++) { const m = (a + b) / 2; if (dist(colorOf([m]), ca) <= dist(colorOf([m]), cb)) a = m; else b = m; }
            const off = t1 === t0 ? 0 : (b - t0) / (t1 - t0);
            stops.push({ offset: off, color: colorOf([a]).slice(0, 3) }, { offset: off, color: colorOf([b]).slice(0, 3) });
          }
          return stops.sort((x, y) => x.offset - y.offset);
        };
      } else if (type === 1) {
        const dm = numArray(doc, dict.get('Domain'));
        const d = dm && dm.length >= 4 ? dm.slice(0, 4) : [0, 1, 0, 1];
        res.domain = d;
        res.matrix = numArray(doc, dict.get('Matrix')) || [1, 0, 0, 1, 0, 0];
        if (!func) throw new Error('Shading without a usable /Function');
        res.colorAtXY = (x, y) => colorOf([+x || 0, +y || 0]);
        let sr = 0, sg = 0, sb = 0; const tmp = [0, 0, 0], G = 8;
        for (let i = 0; i < G; i++) for (let j = 0; j < G; j++) {
          colorOf([d[0] + (d[1] - d[0]) * (i + 0.5) / G, d[2] + (d[3] - d[2]) * (j + 0.5) / G], tmp);
          sr += tmp[0]; sg += tmp[1]; sb += tmp[2];
        }
        res.approx = [Math.round(sr / (G * G)), Math.round(sg / (G * G)), Math.round(sb / (G * G))];
      } else if (type >= 4 && type <= 7) {
        res.approx = await meshApprox(doc, v, dict, type, cs, func, res);
      } else throw new Error('Unknown shading type ' + type);
    } catch (e) {
      res.error = errMsg(e); res.warnings.push(res.error);
      if (res.background) res.approx = res.background.slice();
    }
    return res;
  }
  // Mesh shadings (types 4-7): decoded into Gouraud triangles in shading space. Patches (6, 7) are evaluated as
  // bicubic tensor surfaces on an n x n grid. res.mesh = {coords: Float64Array (x, y per vertex), colors: Uint8Array
  // (r, g, b per vertex), tri: Uint32Array (3 vertex indices per triangle), count (vertices), bbox: [x0, y0, x1, y1]}.
  async function meshApprox(doc, s, dict, type, cs, func, res) {
    if (!isStreamLike(s)) throw new Error('Mesh shading must be a stream');
    const data = (await decodeStreamEx(doc, s)).data;
    const bpcoord = dnum(doc, dict, 'BitsPerCoordinate', 0), bpcomp = dnum(doc, dict, 'BitsPerComponent', 0), bpflag = dnum(doc, dict, 'BitsPerFlag', 8);
    const nc = func ? 1 : cs.numComps;
    const dec = numArray(doc, dict.get('Decode'));
    if (!bpcoord || !bpcomp || !dec || dec.length < 4 + 2 * nc) throw new Error('Mesh shading: missing BitsPerCoordinate/BitsPerComponent/Decode');
    let pos = 0, buf = 0, bits = 0;
    const total = data.length * 8;
    const read = (n) => { // up to 32 bits, as a non-negative number
      let v = 0;
      for (let left = n; left > 0;) {
        if (!bits) { buf = data[pos++] | 0; bits = 8; }
        const take = Math.min(left, bits);
        v = v * Math.pow(2, take) + ((buf >> (bits - take)) & ((1 << take) - 1));
        bits -= take; left -= take;
      }
      return v;
    };
    const used = () => pos * 8 - bits;
    const cmax = Math.pow(2, bpcomp) - 1, pmax = Math.pow(2, bpcoord) - 1, comps = new Array(nc), tmp = [0, 0, 0];
    const xOf = (v) => dec[0] + v * (dec[1] - dec[0]) / pmax, yOf = (v) => dec[2] + v * (dec[3] - dec[2]) / pmax;
    let sr = 0, sg = 0, sb = 0, count = 0;
    // vertices: coords + colours (a function is applied per vertex; mesh colours are then interpolated as RGB)
    let cap = 256, coords = new Float64Array(cap * 2), colors = new Uint8Array(cap * 3), nv = 0;
    let tcap = 256, tri = new Uint32Array(tcap * 3), nt = 0;
    const MAX_V = 2e6;
    const addV = (x, y, r, g, b) => {
      if (nv >= cap) { cap *= 2; const c2 = new Float64Array(cap * 2); c2.set(coords); coords = c2; const k2 = new Uint8Array(cap * 3); k2.set(colors); colors = k2; }
      coords[nv * 2] = x; coords[nv * 2 + 1] = y; colors[nv * 3] = r; colors[nv * 3 + 1] = g; colors[nv * 3 + 2] = b;
      return nv++;
    };
    const addT = (a, b, c) => {
      if (nt >= tcap) { tcap *= 2; const t2 = new Uint32Array(tcap * 3); t2.set(tri); tri = t2; }
      tri[nt * 3] = a; tri[nt * 3 + 1] = b; tri[nt * 3 + 2] = c; nt++;
    };
    const color = (out) => {
      for (let k = 0; k < nc; k++) comps[k] = dec[4 + 2 * k] + read(bpcomp) * (dec[5 + 2 * k] - dec[4 + 2 * k]) / cmax;
      cs.toRgb(func ? func(comps) : comps, tmp, 0);
      sr += tmp[0]; sg += tmp[1]; sb += tmp[2]; count++;
      out[0] = tmp[0]; out[1] = tmp[1]; out[2] = tmp[2];
      return out;
    };
    const vertexBits = 2 * bpcoord + nc * bpcomp;
    if (type === 4 || type === 5) {
      const vpr = type === 5 ? dnum(doc, dict, 'VerticesPerRow', 0) | 0 : 0;
      if (type === 5 && vpr < 2) throw new Error('Lattice shading: bad /VerticesPerRow');
      let a = -1, b = -1, c = -1, prevRow = null, row = [];
      const col = [0, 0, 0];
      for (let guard = 0; guard < 4e6 && nv < MAX_V; guard++) {
        if (type === 4) {
          if (used() + bpflag + vertexBits > total) break;
          const f = read(bpflag), x = xOf(read(bpcoord)), y = yOf(read(bpcoord)); color(col);
          bits = 0; // each vertex starts on a byte boundary
          const v = addV(x, y, col[0], col[1], col[2]);
          if (f === 0 || a < 0) { // start a triangle: needs three vertices with flag 0
            if (a < 0 || c >= 0) { a = v; b = -1; c = -1; } else if (b < 0) b = v; else { c = v; addT(a, b, c); }
            continue;
          }
          if (b < 0 || c < 0) continue;
          if (f === 1) { a = b; b = c; c = v; } else { b = c; c = v; }
          addT(a, b, c);
        } else {
          if (used() + vertexBits > total) break;
          const x = xOf(read(bpcoord)), y = yOf(read(bpcoord)); color(col);
          row.push(addV(x, y, col[0], col[1], col[2]));
          if (row.length === vpr) {
            if (prevRow) for (let i = 0; i + 1 < vpr; i++) { addT(prevRow[i], prevRow[i + 1], row[i]); addT(prevRow[i + 1], row[i + 1], row[i]); }
            prevRow = row; row = [];
          }
        }
      }
    } else {
      // Coons (6) and tensor (7) patches; flags 1-3 reuse an edge of the previous patch
      const P = new Float64Array(32), C = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]], prev = new Float64Array(32), PC = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
      // point order of the stream (Coons: 12 boundary points; tensor: + 4 interior) as [row][col] of a 4x4 grid
      const BORDER = [[0, 0], [0, 1], [0, 2], [0, 3], [1, 3], [2, 3], [3, 3], [3, 2], [3, 1], [3, 0], [2, 0], [1, 0]];
      const INNER = [[1, 1], [1, 2], [2, 2], [2, 1]];
      const G = new Float64Array(32); // 4x4 grid of (x, y)
      let havePrev = false, patches = 0;
      const list = [];
      for (let guard = 0; guard < 200000; guard++) {
        if (used() + bpflag > total) break;
        const f = read(bpflag);
        const pts = (type === 6 ? 12 : 16) - (f ? 4 : 0), cols = f ? 2 : 4;
        if (used() + pts * 2 * bpcoord + cols * nc * bpcomp > total) break;
        if (f && !havePrev) { for (let i = 0; i < pts * 2; i++) read(bpcoord); for (let i = 0; i < cols; i++) color([0, 0, 0]); continue; }
        // stream points in order -> P[0..]
        let k = 0;
        if (f) { // first four points come from the previous patch's edge
          const e = f === 1 ? [3, 4, 5, 6] : f === 2 ? [6, 7, 8, 9] : [9, 10, 11, 0];
          for (let i = 0; i < 4; i++) { P[k++] = prev[e[i] * 2]; P[k++] = prev[e[i] * 2 + 1]; }
          const ce = f === 1 ? [1, 2] : f === 2 ? [2, 3] : [3, 0];
          C[0] = PC[ce[0]].slice(); C[1] = PC[ce[1]].slice();
        }
        while (k < (type === 6 ? 24 : 32)) { P[k] = xOf(read(bpcoord)); P[k + 1] = yOf(read(bpcoord)); k += 2; }
        for (let i = f ? 2 : 0; i < 4; i++) color(C[i]);
        for (let i = 0; i < 32; i++) prev[i] = P[i];
        for (let i = 0; i < 4; i++) PC[i] = C[i].slice();
        havePrev = true;
        // 4x4 control grid: border points from the stream order, interior from the stream (7) or Coons rule (6)
        BORDER.forEach(([r, c], i) => { G[(r * 4 + c) * 2] = P[i * 2]; G[(r * 4 + c) * 2 + 1] = P[i * 2 + 1]; });
        if (type === 7) INNER.forEach(([r, c], i) => { G[(r * 4 + c) * 2] = P[24 + i * 2]; G[(r * 4 + c) * 2 + 1] = P[24 + i * 2 + 1]; });
        else {
          const g = (r, c, d) => G[(r * 4 + c) * 2 + d];
          for (let d = 0; d < 2; d++) {
            const set = (r, c, v) => { G[(r * 4 + c) * 2 + d] = v; };
            set(1, 1, (-4 * g(0, 0, d) + 6 * (g(0, 1, d) + g(1, 0, d)) - 2 * (g(0, 3, d) + g(3, 0, d)) + 3 * (g(3, 1, d) + g(1, 3, d)) - g(3, 3, d)) / 9);
            set(1, 2, (-4 * g(0, 3, d) + 6 * (g(0, 2, d) + g(1, 3, d)) - 2 * (g(0, 0, d) + g(3, 3, d)) + 3 * (g(3, 2, d) + g(1, 0, d)) - g(3, 0, d)) / 9);
            set(2, 1, (-4 * g(3, 0, d) + 6 * (g(3, 1, d) + g(2, 0, d)) - 2 * (g(3, 3, d) + g(0, 0, d)) + 3 * (g(0, 1, d) + g(2, 3, d)) - g(0, 3, d)) / 9);
            set(2, 2, (-4 * g(3, 3, d) + 6 * (g(3, 2, d) + g(2, 3, d)) - 2 * (g(3, 0, d) + g(0, 3, d)) + 3 * (g(0, 2, d) + g(2, 0, d)) - g(0, 0, d)) / 9);
          }
        }
        // corner colours: stream order is (0,0), (0,3), (3,3), (3,0)
        list.push({ G: G.slice(), C: [C[0].slice(), C[1].slice(), C[2].slice(), C[3].slice()] });
        if (++patches > 20000) break;
      }
      const n = Math.max(2, Math.min(20, Math.floor(Math.sqrt(150000 / Math.max(1, list.length)))));
      const B3 = (t) => { const u = 1 - t; return [u * u * u, 3 * t * u * u, 3 * t * t * u, t * t * t]; };
      const basis = []; for (let i = 0; i <= n; i++) basis.push(B3(i / n));
      for (const pt of list) {
        const base = nv, g2 = pt.G, c = pt.C;
        for (let i = 0; i <= n; i++) { // i along rows (r), j along columns (c)
          const bu = basis[i], u = i / n;
          for (let j = 0; j <= n; j++) {
            const bv = basis[j], v = j / n;
            let x = 0, y = 0;
            for (let r = 0; r < 4; r++) for (let q = 0; q < 4; q++) { const w = bu[r] * bv[q]; x += w * g2[(r * 4 + q) * 2]; y += w * g2[(r * 4 + q) * 2 + 1]; }
            const w00 = (1 - u) * (1 - v), w01 = (1 - u) * v, w11 = u * v, w10 = u * (1 - v);
            addV(x, y, w00 * c[0][0] + w01 * c[1][0] + w11 * c[2][0] + w10 * c[3][0], w00 * c[0][1] + w01 * c[1][1] + w11 * c[2][1] + w10 * c[3][1], w00 * c[0][2] + w01 * c[1][2] + w11 * c[2][2] + w10 * c[3][2]);
          }
        }
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
          const a = base + i * (n + 1) + j, b = a + 1, d = a + n + 1, e = d + 1;
          addT(a, b, d); addT(b, e, d);
        }
        if (nv > MAX_V) break;
      }
    }
    if (!count) throw new Error('Mesh shading has no vertices');
    if (nt) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < nv; i++) { const x = coords[i * 2], y = coords[i * 2 + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      res.mesh = { coords: coords.subarray(0, nv * 2), colors: colors.subarray(0, nv * 3), tri: tri.subarray(0, nt * 3), count: nv, bbox: [x0, y0, x1, y1] };
    }
    return [Math.round(sr / count), Math.round(sg / count), Math.round(sb / count)];
  }

  const BTPdfImage = {
    decodeStreamEx, colorSpace, fn, decodeImage, shading,
    lzw: (bytes, earlyChange) => lzw(bytes, earlyChange === undefined ? 1 : earlyChange),
    runLength, asciiHex, ascii85, predictor, ccitt, decodeJpeg,
    cmykToRgb: (c, m, y, k) => cmykToRgb(c, m, y, k, [0, 0, 0], 0),
    deviceColorSpace: (n) => deviceCS(n),
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = BTPdfImage;
  if (root) root.BTPdfImage = BTPdfImage;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
