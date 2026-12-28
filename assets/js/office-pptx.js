/*
 * office-pptx.js - BTPptx: read and write PowerPoint presentations (.pptx/.pptm/.potx/.ppsx, .thmx themes) in the browser.
 * Plain ES2020, no modules, no dependencies. Uses BTOffice (office-core.js), resolved lazily at call time.
 * Files never leave the browser. Exposes window.BTPptx (and module.exports under Node).
 *
 * API
 *   await BTPptx.read(bytes, opts?) -> Presentation        opts: {layouts: false (also return every slide layout as a slide)}
 *       Throws err.code 'PPT_BINARY' (old .ppt or password-protected) or 'NOT_PPTX'. Broken parts become warnings.
 *     Presentation = {slideWidth, slideHeight (pt), slides: Slide[], warnings: string[], layouts?: Slide[]}
 *     Slide = {index (0-based), number (1-based), hidden, name, layout (layout name), notes: string,
 *              background: {color: [r,g,b]|null, image: {bytes, mime, duotone?, grayscale?, alpha?}|null, gradient?},
 *              shapes: Shape[]}  z-order: master graphics, layout graphics, then the slide's own shapes
 *     Shape = {type: 'text'|'image'|'shape'|'line'|'table'|'chart'|'group', id, name, alt, source: 'slide'|'layout'|'master',
 *              x, y, w, h (pt, slide coordinates of the unrotated box), rot (deg, clockwise), flipH, flipV,
 *              geometry ('rect', 'ellipse', 'roundRect', ... preset name, or 'custom'), adjust: {name: value}|null,
 *              path?: [{w, h, fill, stroke, cmds: [['M',x,y]|['L',x,y]|['C',x1,y1,x2,y2,x,y]|['Q',x1,y1,x,y]|['Z']]}] (custom geometry,
 *                     pt relative to the box before rotation/flip),
 *              fill: [r,g,b]|null, fillAlpha (0..1), gradient?: {angle (deg), path: null|'circle'|'rect'|'shape', stops: [{pos, color, alpha}]},
 *              line: {color, alpha, width (pt), dash, cap?, headEnd?, tailEnd?}|null, points?: [x1,y1,x2,y2] (type 'line'),
 *              placeholder?: {type, idx}, link?: string,
 *              text?: TextBody, image?: {bytes, mime, crop: {l,t,r,b} (fractions)|null, alpha?, tile?, svg?: bytes,
 *                     duotone?: [[r,g,b] dark, [r,g,b] light] (recolour by luminance), grayscale?: true},
 *              table?: Table, chart?: Chart, children?: Shape[] (groups and SmartArt; already in slide coordinates)}
 *     TextBody = {paragraphs: Paragraph[], anchor: 't'|'ctr'|'b', insets: {l,t,r,b} (pt), wrap, autofit: {fontScale, lineReduction}|null,
 *                 shrinkShape (spAutoFit), vertical, vert, rotation, columns}
 *     Paragraph = {runs: Run[], align: 'left'|'center'|'right'|'justify', level (0-8), indent (pt; negative = hanging), marginLeft (pt),
 *                  bullet: {char, font, color, size, picture?} | {autoNum, index, text, font, color, size} | null,
 *                  spaceBefore, spaceAfter (pt), lineSpacing (multiple, 1 = single), lineSpacingExact (pt|null), endSize (pt), rtl}
 *     Run = {text ('\n' = line break), size (pt), bold, italic, underline, strike, color: [r,g,b] (0..1), alpha, font,
 *            baseline (fraction of the size: 0.3 superscript, -0.25 subscript), caps: 'all'|'small'|null (text already upper-cased for 'all'),
 *            highlight: [r,g,b]|null, link: string|null}
 *     Table = {cols: [pt], rows: [{height, cells: [{text, paragraphs, fill, fillAlpha, gridSpan, rowSpan, hMerge, vMerge, anchor,
 *              margins: {l,r,t,b}, borders: {l,r,t,b: {color, width, dash}|null}, color, bold}]}]}
 *     Chart = {kind ('bar', 'line', 'pie', ...), barDir, title, series: [{name, categories: string[], values: (number|null)[], color}]}
 *       Placeholders of layouts/masters are never copied onto slides (their prompt text is not slide content).
 *   await BTPptx.write({slideWidth=960, slideHeight=540, title?, slides: [{background?: [r,g,b], images: [{bytes, mime?, x, y, w, h, crop?, alt?, rot?}],
 *       shapes?: [{geometry, x, y, w, h, fill?, line?: {color, width, dash}, rot?, flipH?, flipV?, paragraphs?, x1?, y1?, x2?, y2? (geometry 'line')}],
 *       texts: [{x, y, w, h, paragraphs: [Para], anchor?: 't'|'ctr'|'b', fill?, line?, rot?, wrap?, insets?: {l,t,r,b}, autofit?: 'shrink'|'resize'}],
 *       notes?: string, hidden?}]}) -> Uint8Array
 *     Para = {text ('\n' = line break), size, bold, italic, underline, strike, color, font, link, baseline, align, level,
 *             bullet?: true | '•' | 'number', lineSpacing (multiple), spaceBefore, spaceAfter (pt)} | {runs: [{text, size, ...}], align, ...}
 *       Units are points, colours [r,g,b] 0..1 (0..255 accepted) or '#RRGGBB'. Drawing order per slide: images, shapes, texts.
 *       The package has one slide master, one blank layout, a theme, and a notes master + notes slides when notes are given.
 */
(function (root) {
  'use strict';

  const BTO = () => (root && root.BTOffice) || require('./office-core.js');
  const EMU = 12700;

  // ---------- XML helpers (prefix-agnostic) ----------
  function lname(n) { const k = n.indexOf(':'); return k < 0 ? n : n.slice(k + 1); }
  function child(node, name) {
    if (!node || !node.children) return null;
    const ch = node.children;
    for (let i = 0; i < ch.length; i++) { const c = ch[i]; if (typeof c !== 'string' && lname(c.name) === name) return c; }
    return null;
  }
  function children(node, name) {
    const out = [];
    if (!node || !node.children) return out;
    const ch = node.children;
    for (let i = 0; i < ch.length; i++) { const c = ch[i]; if (typeof c !== 'string' && (!name || lname(c.name) === name)) out.push(c); }
    return out;
  }
  function findEl(node, name, depth) {
    if (depth == null) depth = 32;
    if (!node || !node.children || depth <= 0) return null;
    for (const c of node.children) {
      if (typeof c === 'string') continue;
      if (lname(c.name) === name) return c;
      const r = findEl(c, name, depth - 1); if (r) return r;
    }
    return null;
  }
  function textOf(node, depth) {
    if (!node) return '';
    if (typeof node === 'string') return node;
    if (depth == null) depth = 16;
    let s = '';
    if (depth > 0) for (const c of node.children) s += typeof c === 'string' ? c : textOf(c, depth - 1);
    return s;
  }
  function attrL(node, name) {
    if (!node || !node.attrs) return null;
    for (const k in node.attrs) if (k.indexOf(':') > 0 && lname(k) === name) return node.attrs[k];
    return Object.prototype.hasOwnProperty.call(node.attrs, name) ? node.attrs[name] : null;
  }
  function on(v) { if (v == null) return false; v = String(v).toLowerCase(); return v === '1' || v === 'true' || v === 'on'; }
  function num(v, d) { const n = parseFloat(v); return isFinite(n) ? n : d; }
  function pct(v, d) {
    if (v == null || v === '') return d;
    const s = String(v), n = parseFloat(s);
    if (!isFinite(n)) return d;
    return s.trim().endsWith('%') ? n / 100 : n / 100000;
  }
  const UNIT_PT = { in: 72, cm: 72 / 2.54, mm: 72 / 25.4, pt: 1, pc: 12, pi: 12 };
  function emu(v, d) {
    if (v == null || v === '') return d;
    const s = String(v), n = parseFloat(s);
    if (!isFinite(n)) return d;
    const m = /([a-z]{2})\s*$/i.exec(s);
    return m && UNIT_PT[m[1].toLowerCase()] ? n * UNIT_PT[m[1].toLowerCase()] : n / EMU;
  }
  const r2 = (v) => Math.round(v * 100) / 100;
  const r4 = (v) => Math.round(v * 10000) / 10000;
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  function toU8(b) {
    if (b instanceof Uint8Array) return b.constructor === Uint8Array ? b : new Uint8Array(b.buffer, b.byteOffset, b.byteLength); // Node Buffer -> plain view
    return b && b.buffer instanceof ArrayBuffer ? new Uint8Array(b.buffer, b.byteOffset || 0, b.byteLength) : new Uint8Array(b || 0);
  }
  function xerr(msg, code) { const e = new Error(msg); e.code = code; return e; }
  function warn(ctx, msg) { if (!ctx.warnSet.has(msg)) { ctx.warnSet.add(msg); if (ctx.warnings.length < 200) ctx.warnings.push(msg); } }
  // XML parts are UTF-8 except for the rare UTF-16 part (with a byte order mark)
  function xmlSource(b) {
    if (b && b.length >= 2 && ((b[0] === 0xFF && b[1] === 0xFE) || (b[0] === 0xFE && b[1] === 0xFF))) return new TextDecoder(b[0] === 0xFF ? 'utf-16le' : 'utf-16be').decode(b.subarray(2));
    return b;
  }
  function ridOf(node) { if (!node || !node.attrs) return null; for (const k in node.attrs) if (k.indexOf(':') > 0 && lname(k) === 'id') return node.attrs[k]; return null; }

  // ---------- colours ----------
  function hex(h) {
    if (!h) return null;
    h = String(h).replace(/^#/, '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
    return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
  }
  function rgbToHsl(c) {
    const r = c[0], g = c[1], b = c[2], mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
    let h = 0, s = 0;
    if (mx !== mn) {
      const d = mx - mn; s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6;
    }
    return [h, s, l];
  }
  function hslToRgb(h, s, l) {
    if (s === 0) return [l, l, l];
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
    const f = (t) => { if (t < 0) t += 1; if (t > 1) t -= 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
    return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
  }
  // tint/shade work on (approximately) linear RGB like PowerPoint; lumMod/lumOff/satMod in HSL
  const GAMMA = 2.3;
  const toLin = (c) => Math.pow(clamp01(c), GAMMA), toSrgb = (c) => Math.pow(clamp01(c), 1 / GAMMA);
  function applyMods(rgb, alpha, el) {
    let r = rgb[0], g = rgb[1], b = rgb[2];
    for (const m of el.children) {
      if (typeof m === 'string') continue;
      const n = lname(m.name), v = m.attrs.val;
      switch (n) {
        case 'alpha': alpha = pct(v, 1); break;
        case 'alphaMod': alpha *= pct(v, 1); break;
        case 'alphaOff': alpha += pct(v, 0); break;
        case 'tint': { const t = pct(v, 1); r = toSrgb(1 - (1 - toLin(r)) * t); g = toSrgb(1 - (1 - toLin(g)) * t); b = toSrgb(1 - (1 - toLin(b)) * t); break; }
        case 'shade': { const t = pct(v, 1); r = toSrgb(toLin(r) * t); g = toSrgb(toLin(g) * t); b = toSrgb(toLin(b) * t); break; }
        case 'inv': r = 1 - r; g = 1 - g; b = 1 - b; break;
        case 'gray': { const y = 0.299 * r + 0.587 * g + 0.114 * b; r = g = b = y; break; }
        case 'red': r = toSrgb(pct(v, 0)); break;
        case 'green': g = toSrgb(pct(v, 0)); break;
        case 'blue': b = toSrgb(pct(v, 0)); break;
        case 'redMod': r = toSrgb(toLin(r) * pct(v, 1)); break;
        case 'greenMod': g = toSrgb(toLin(g) * pct(v, 1)); break;
        case 'blueMod': b = toSrgb(toLin(b) * pct(v, 1)); break;
        case 'lumMod': case 'lumOff': case 'satMod': case 'satOff': case 'hueMod': case 'hueOff': case 'hue': case 'sat': case 'lum': case 'comp': {
          let [h, s, l] = rgbToHsl([r, g, b]);
          if (n === 'lumMod') l *= pct(v, 1); else if (n === 'lumOff') l += pct(v, 0);
          else if (n === 'satMod') s *= pct(v, 1); else if (n === 'satOff') s += pct(v, 0);
          else if (n === 'hueMod') h *= pct(v, 1); else if (n === 'hueOff') h += num(v, 0) / 21600000;
          else if (n === 'hue') h = num(v, 0) / 21600000; else if (n === 'sat') s = pct(v, 0); else if (n === 'lum') l = pct(v, 0);
          else h += 0.5;
          h = ((h % 1) + 1) % 1;
          [r, g, b] = hslToRgb(h, clamp01(s), clamp01(l));
          break;
        }
        default: break;
      }
    }
    return [[clamp01(r), clamp01(g), clamp01(b)], clamp01(alpha)];
  }
  const CSS_COLORS = 'aliceblue:f0f8ff,antiquewhite:faebd7,aqua:00ffff,aquamarine:7fffd4,azure:f0ffff,beige:f5f5dc,bisque:ffe4c4,black:000000,' +
    'blanchedalmond:ffebcd,blue:0000ff,blueviolet:8a2be2,brown:a52a2a,burlywood:deb887,cadetblue:5f9ea0,chartreuse:7fff00,chocolate:d2691e,coral:ff7f50,' +
    'cornflowerblue:6495ed,cornsilk:fff8dc,crimson:dc143c,cyan:00ffff,darkblue:00008b,darkcyan:008b8b,darkgoldenrod:b8860b,darkgray:a9a9a9,darkgreen:006400,' +
    'darkkhaki:bdb76b,darkmagenta:8b008b,darkolivegreen:556b2f,darkorange:ff8c00,darkorchid:9932cc,darkred:8b0000,darksalmon:e9967a,darkseagreen:8fbc8f,' +
    'darkslateblue:483d8b,darkslategray:2f4f4f,darkturquoise:00ced1,darkviolet:9400d3,deeppink:ff1493,deepskyblue:00bfff,dimgray:696969,dodgerblue:1e90ff,' +
    'firebrick:b22222,floralwhite:fffaf0,forestgreen:228b22,fuchsia:ff00ff,gainsboro:dcdcdc,ghostwhite:f8f8ff,gold:ffd700,goldenrod:daa520,gray:808080,' +
    'green:008000,greenyellow:adff2f,honeydew:f0fff0,hotpink:ff69b4,indianred:cd5c5c,indigo:4b0082,ivory:fffff0,khaki:f0e68c,lavender:e6e6fa,' +
    'lavenderblush:fff0f5,lawngreen:7cfc00,lemonchiffon:fffacd,lightblue:add8e6,lightcoral:f08080,lightcyan:e0ffff,lightgoldenrodyellow:fafad2,' +
    'lightgray:d3d3d3,lightgreen:90ee90,lightpink:ffb6c1,lightsalmon:ffa07a,lightseagreen:20b2aa,lightskyblue:87cefa,lightslategray:778899,' +
    'lightsteelblue:b0c4de,lightyellow:ffffe0,lime:00ff00,limegreen:32cd32,linen:faf0e6,magenta:ff00ff,maroon:800000,mediumaquamarine:66cdaa,' +
    'mediumblue:0000cd,mediumorchid:ba55d3,mediumpurple:9370db,mediumseagreen:3cb371,mediumslateblue:7b68ee,mediumspringgreen:00fa9a,' +
    'mediumturquoise:48d1cc,mediumvioletred:c71585,midnightblue:191970,mintcream:f5fffa,mistyrose:ffe4e1,moccasin:ffe4b5,navajowhite:ffdead,navy:000080,' +
    'oldlace:fdf5e6,olive:808000,olivedrab:6b8e23,orange:ffa500,orangered:ff4500,orchid:da70d6,palegoldenrod:eee8aa,palegreen:98fb98,paleturquoise:afeeee,' +
    'palevioletred:db7093,papayawhip:ffefd5,peachpuff:ffdab9,peru:cd853f,pink:ffc0cb,plum:dda0dd,powderblue:b0e0e6,purple:800080,red:ff0000,' +
    'rosybrown:bc8f8f,royalblue:4169e1,saddlebrown:8b4513,salmon:fa8072,sandybrown:f4a460,seagreen:2e8b57,seashell:fff5ee,sienna:a0522d,silver:c0c0c0,' +
    'skyblue:87ceeb,slateblue:6a5acd,slategray:708090,snow:fffafa,springgreen:00ff7f,steelblue:4682b4,tan:d2b48c,teal:008080,thistle:d8bfd8,tomato:ff6347,' +
    'turquoise:40e0d0,violet:ee82ee,wheat:f5deb3,white:ffffff,whitesmoke:f5f5f5,yellow:ffff00,yellowgreen:9acd32';
  let CSS_MAP = null;
  function presetRgb(name) {
    if (!CSS_MAP) { CSS_MAP = new Map(); for (const kv of CSS_COLORS.split(',')) { const p = kv.split(':'); CSS_MAP.set(p[0], p[1]); } }
    const n = String(name || '').replace(/^dk/, 'dark').replace(/^lt/, 'light').replace(/^med/, 'medium').toLowerCase().replace(/grey/g, 'gray');
    return hex(CSS_MAP.get(n)) || null;
  }
  const SCHEME_NAMES = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
  const DEFAULT_SCHEME = { dk1: '000000', lt1: 'FFFFFF', dk2: '44546A', lt2: 'E7E6E6', accent1: '4472C4', accent2: 'ED7D31', accent3: 'A5A5A5',
    accent4: 'FFC000', accent5: '5B9BD5', accent6: '70AD47', hlink: '0563C1', folHlink: '954F72' };
  const DEFAULT_CLRMAP = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2', accent1: 'accent1', accent2: 'accent2', accent3: 'accent3', accent4: 'accent4',
    accent5: 'accent5', accent6: 'accent6', hlink: 'hlink', folHlink: 'folHlink' };
  function schemeRgb(val, cc) {
    const mapped = (cc && cc.clrMap && cc.clrMap[val]) || DEFAULT_CLRMAP[val] || val;
    const t = cc && cc.theme && cc.theme.colors[mapped];
    return (t || hex(DEFAULT_SCHEME[mapped]) || [0, 0, 0]).slice();
  }
  function colorEl(el, cc) {
    const a = el.attrs; let rgb = null, alpha = 1;
    switch (lname(el.name)) {
      case 'srgbClr': rgb = hex(a.val); break;
      case 'schemeClr':
        if (a.val === 'phClr') { if (cc && cc.phClr) { rgb = cc.phClr.rgb.slice(); alpha = cc.phClr.alpha; } else rgb = [0, 0, 0]; }
        else rgb = schemeRgb(a.val, cc);
        break;
      case 'sysClr': rgb = hex(a.lastClr) || (/^(window|btnHighlight|highlightText|menu|infoBk)$/.test(a.val || '') ? [1, 1, 1] : [0, 0, 0]); break;
      case 'prstClr': rgb = presetRgb(a.val); break;
      case 'scrgbClr': rgb = [pct(a.r, 0), pct(a.g, 0), pct(a.b, 0)].map((c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055)); break;
      case 'hslClr': rgb = hslToRgb((((num(a.hue, 0) / 21600000) % 1) + 1) % 1, clamp01(pct(a.sat, 0)), clamp01(pct(a.lum, 0))); break;
      default: return null;
    }
    if (!rgb) rgb = [0, 0, 0];
    if (el.children.length) { const res = applyMods(rgb, alpha, el); rgb = res[0]; alpha = res[1]; }
    return { rgb: rgb.map(r4), alpha: r4(alpha) };
  }
  function colorOf(container, cc) {
    if (!container || !container.children) return null;
    for (const c of container.children) { if (typeof c === 'string') continue; const res = colorEl(c, cc); if (res) return res; }
    return null;
  }

  // ---------- package parts ----------
  function loadXml(ctx, path) {
    if (!path) return null;
    if (ctx.xml.has(path)) return ctx.xml.get(path);
    const raw = ctx.files.get(path);
    let x = null;
    if (raw) { try { x = ctx.O.parseXml(xmlSource(raw)); } catch (e) { warn(ctx, 'Part ' + path + ' is damaged.'); } }
    ctx.xml.set(path, x);
    return x;
  }
  function loadRels(ctx, path) {
    if (!path) return new Map();
    let r = ctx.rels.get(path);
    if (!r) { try { r = ctx.O.rels(ctx.files, path); } catch (e) { r = new Map(); warn(ctx, 'Relationships of ' + path + ' are damaged.'); } ctx.rels.set(path, r); }
    return r;
  }
  function relTarget(ctx, path, type) {
    for (const r of loadRels(ctx, path).values()) if (!r.external && r.type.endsWith('/' + type)) return r.target;
    return null;
  }
  function findPresentation(ctx) {
    const files = ctx.files, O = ctx.O;
    try { for (const r of O.rels(files, '').values()) if (/\/officeDocument$/.test(r.type) && files.has(r.target) && /presentation[^/]*\.xml$/i.test(r.target)) return r.target; } catch (e) { /* next */ }
    try {
      const ct = O.contentTypes(files);
      for (const p in ct.overrides) {
        const name = p.replace(/^\//, '');
        if (/(presentation|template|slideshow)(\.macroEnabled)?\.main\+xml$/i.test(ct.overrides[p] || '') && files.has(name)) return name;
      }
    } catch (e) { /* next */ }
    if (files.has('ppt/presentation.xml')) return 'ppt/presentation.xml';
    for (const k of files.keys()) if (/(^|\/)presentation\.xml$/i.test(k)) return k;
    return null;
  }

  // ---------- theme, masters, layouts ----------
  function defaultTheme() {
    const colors = {}; for (const k of SCHEME_NAMES) colors[k] = hex(DEFAULT_SCHEME[k]);
    return { path: null, colors, fonts: { major: 'Calibri Light', minor: 'Calibri', majorEa: null, minorEa: null, majorCs: null, minorCs: null }, fills: [], lines: [], bgFills: [] };
  }
  function loadTheme(ctx, path) {
    const key = path || '';
    if (ctx.themes.has(key)) return ctx.themes.get(key);
    const t = defaultTheme(); t.path = path;
    const x = loadXml(ctx, path);
    const te = x && findEl(x, 'themeElements', 3);
    if (te) {
      const cs = child(te, 'clrScheme');
      for (const c of children(cs)) { const col = colorOf(c, null); if (col) t.colors[lname(c.name)] = col.rgb; }
      const fs = child(te, 'fontScheme');
      const face = (f, k) => { const e = child(f, k); return e && e.attrs.typeface ? e.attrs.typeface : null; };
      const mj = child(fs, 'majorFont'), mn = child(fs, 'minorFont');
      if (mj) { t.fonts.major = face(mj, 'latin') || t.fonts.major; t.fonts.majorEa = face(mj, 'ea'); t.fonts.majorCs = face(mj, 'cs'); }
      if (mn) { t.fonts.minor = face(mn, 'latin') || t.fonts.minor; t.fonts.minorEa = face(mn, 'ea'); t.fonts.minorCs = face(mn, 'cs'); }
      const fm = child(te, 'fmtScheme');
      t.fills = children(child(fm, 'fillStyleLst'));
      t.lines = children(child(fm, 'lnStyleLst'), 'ln');
      t.bgFills = children(child(fm, 'bgFillStyleLst'));
    } else if (path) warn(ctx, 'The theme is missing or damaged; default theme colours are used.');
    ctx.themes.set(key, t);
    return t;
  }
  function parseClrMap(el) {
    if (!el) return null;
    const m = Object.assign({}, DEFAULT_CLRMAP);
    for (const k in DEFAULT_CLRMAP) if (el.attrs[k]) m[k] = el.attrs[k];
    return m;
  }
  function parseClrMapOvr(el) { return el ? parseClrMap(child(el, 'overrideClrMapping')) : null; }
  function lstLevels(el) {
    if (!el) return null;
    const lv = new Array(9).fill(null);
    for (let i = 0; i < 9; i++) lv[i] = child(el, 'lvl' + (i + 1) + 'pPr');
    return { def: child(el, 'defPPr'), lv };
  }
  function nvOf(node) { for (const c of node.children) if (typeof c !== 'string' && /^nv/.test(lname(c.name))) return c; return null; }
  function phOf(node) {
    const nv = nvOf(node), ph = child(child(nv, 'nvPr'), 'ph');
    if (!ph) return null;
    const idx = parseInt(ph.attrs.idx, 10);
    return { type: ph.attrs.type || 'obj', idx: isFinite(idx) ? idx : 0 };
  }
  function phClass(t) { return t === 'title' || t === 'ctrTitle' ? 'title' : (t === 'dt' || t === 'ftr' || t === 'sldNum' || t === 'hdr' || t === 'sldImg') ? t : 'body'; }
  function collectPhs(tree, part) {
    const out = [];
    for (const n of children(tree)) {
      const ln = lname(n.name);
      if (ln !== 'sp' && ln !== 'pic' && ln !== 'graphicFrame' && ln !== 'cxnSp') continue;
      const ph = phOf(n);
      if (ph) out.push({ type: ph.type, idx: ph.idx, node: n, part });
    }
    return out;
  }
  function matchPh(list, ph, byType) {
    if (!list || !list.length) return null;
    const cls = phClass(ph.type);
    if (!byType) {
      let cand = null;
      for (const p of list) if (p.idx === ph.idx) { if (phClass(p.type) === cls) return p; if (!cand) cand = p; }
      if (cand && cls === 'body' && phClass(cand.type) === 'body') return cand;
    }
    for (const p of list) if (p.type === ph.type) return p;
    for (const p of list) if (phClass(p.type) === cls) return p;
    return null;
  }
  function loadMaster(ctx, path) {
    if (!path) return null;
    if (ctx.masters.has(path)) return ctx.masters.get(path);
    const x = loadXml(ctx, path);
    const el = x && findEl(x, 'sldMaster', 2);
    let m = null;
    if (el) {
      const cSld = child(el, 'cSld'), ts = child(el, 'txStyles');
      m = { kind: 'master', path, root: el, cSld, spTree: child(cSld, 'spTree'), theme: loadTheme(ctx, relTarget(ctx, path, 'theme')),
        clrMap: parseClrMap(child(el, 'clrMap')) || Object.assign({}, DEFAULT_CLRMAP),
        txStyles: { title: lstLevels(child(ts, 'titleStyle')), body: lstLevels(child(ts, 'bodyStyle')), other: lstLevels(child(ts, 'otherStyle')) } };
      m.phs = collectPhs(m.spTree, m);
    } else warn(ctx, 'A slide master is missing or damaged.');
    ctx.masters.set(path, m);
    return m;
  }
  function loadLayout(ctx, path) {
    if (!path) return null;
    if (ctx.layouts.has(path)) return ctx.layouts.get(path);
    const x = loadXml(ctx, path);
    const el = x && findEl(x, 'sldLayout', 2);
    let l = null;
    if (el) {
      const cSld = child(el, 'cSld');
      l = { kind: 'layout', path, root: el, cSld, spTree: child(cSld, 'spTree'), name: (cSld && cSld.attrs.name) || el.attrs.type || '',
        master: loadMaster(ctx, relTarget(ctx, path, 'slideMaster')), clrMapOvr: parseClrMapOvr(child(el, 'clrMapOvr')),
        showMasterSp: el.attrs.showMasterSp == null || on(el.attrs.showMasterSp) };
      l.phs = collectPhs(l.spTree, l);
    } else warn(ctx, 'A slide layout is missing or damaged.');
    ctx.layouts.set(path, l);
    return l;
  }
  function phChain(env, ph) {
    const chain = []; let cur = ph;
    for (const part of env.parents) {
      const m = matchPh(part.phs, cur, part.kind === 'master');
      if (m) { chain.push(m); cur = { type: m.type, idx: m.idx }; }
    }
    return chain;
  }

  // ---------- transforms ----------
  const IDENT = { m: [1, 0, 0, 1, 0, 0], sx: 1, sy: 1, rot: 0, fh: false, fv: false };
  function mul(P, Q) {
    return [P[0] * Q[0] + P[2] * Q[1], P[1] * Q[0] + P[3] * Q[1], P[0] * Q[2] + P[2] * Q[3], P[1] * Q[2] + P[3] * Q[3],
      P[0] * Q[4] + P[2] * Q[5] + P[4], P[1] * Q[4] + P[3] * Q[5] + P[5]];
  }
  function rawBox(xfrm) {
    const off = child(xfrm, 'off'), ext = child(xfrm, 'ext'), a = xfrm ? xfrm.attrs : {};
    return { x: emu(off && off.attrs.x, 0), y: emu(off && off.attrs.y, 0), w: Math.max(0, emu(ext && ext.attrs.cx, 0)), h: Math.max(0, emu(ext && ext.attrs.cy, 0)),
      rot: num(a.rot, 0) / 60000, fh: on(a.flipH), fv: on(a.flipV) };
  }
  function normDeg(d) { d %= 360; if (d < 0) d += 360; return r2(d); }
  function boxOf(xfrm, xf) {
    const b = rawBox(xfrm);
    if (xf === IDENT) return { x: b.x, y: b.y, w: b.w, h: b.h, rot: normDeg(b.rot), flipH: b.fh, flipV: b.fv };
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2, m = xf.m;
    const ncx = m[0] * cx + m[2] * cy + m[4], ncy = m[1] * cx + m[3] * cy + m[5];
    let sx = xf.sx, sy = xf.sy;
    const rr = ((b.rot % 180) + 180) % 180;
    if (rr > 45 && rr < 135) { const t = sx; sx = sy; sy = t; }
    const w = b.w * sx, h = b.h * sy, odd = xf.fh !== xf.fv;
    return { x: ncx - w / 2, y: ncy - h / 2, w, h, rot: normDeg(xf.rot + (odd ? -b.rot : b.rot)), flipH: b.fh !== xf.fh, flipV: b.fv !== xf.fv };
  }
  function groupXf(xfrm, parent) {
    const b = rawBox(xfrm);
    const chOff = child(xfrm, 'chOff'), chExt = child(xfrm, 'chExt');
    const chX = emu(chOff && chOff.attrs.x, b.x), chY = emu(chOff && chOff.attrs.y, b.y);
    const chW = emu(chExt && chExt.attrs.cx, b.w), chH = emu(chExt && chExt.attrs.cy, b.h);
    const sx = chW > 0 ? b.w / chW : 1, sy = chH > 0 ? b.h / chH : 1;
    let M = [sx, 0, 0, sy, b.x - chX * sx, b.y - chY * sy];
    if (b.rot || b.fh || b.fv) {
      const t = b.rot * Math.PI / 180, cs = Math.cos(t), sn = Math.sin(t), fx = b.fh ? -1 : 1, fy = b.fv ? -1 : 1;
      const gcx = b.x + b.w / 2, gcy = b.y + b.h / 2;
      const a = cs * fx, bb = sn * fx, c = -sn * fy, d = cs * fy;
      M = mul([a, bb, c, d, gcx - (a * gcx + c * gcy), gcy - (bb * gcx + d * gcy)], M);
    }
    const odd = parent.fh !== parent.fv;
    return { m: mul(parent.m, M), sx: parent.sx * sx, sy: parent.sy * sy, rot: parent.rot + (odd ? -b.rot : b.rot), fh: parent.fh !== b.fh, fv: parent.fv !== b.fv };
  }
  function translateXf(xf, dx, dy) { return Object.assign({}, xf, { m: mul(xf.m, [1, 0, 0, 1, dx, dy]) }); }
  function linePoints(sh) {
    const cx = sh.x + sh.w / 2, cy = sh.y + sh.h / 2;
    let x1 = -sh.w / 2, y1 = -sh.h / 2, x2 = sh.w / 2, y2 = sh.h / 2;
    if (sh.flipH) { x1 = -x1; x2 = -x2; }
    if (sh.flipV) { y1 = -y1; y2 = -y2; }
    const t = sh.rot * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
    return [cx + x1 * c - y1 * s, cy + x1 * s + y1 * c, cx + x2 * c - y2 * s, cy + x2 * s + y2 * c].map(r2);
  }

  // ---------- geometry ----------
  const LINE_GEOMS = /^(line|lineInv|straightConnector1|bentConnector[2-5]|curvedConnector[2-5])$/;
  function adjustOf(av) {
    const gds = children(av, 'gd');
    if (!gds.length) return null;
    const out = {};
    for (const g of gds) { const m = /^\s*val\s+(-?[\d.]+)/.exec(g.attrs.fmla || ''); if (g.attrs.name && m) out[g.attrs.name] = parseFloat(m[1]); }
    return out;
  }
  function geometryOf(spPr, chain) {
    let pg = child(spPr, 'prstGeom'), cg = child(spPr, 'custGeom');
    if (!pg && !cg) for (const c of chain) { const s = child(c.node, 'spPr'); pg = child(s, 'prstGeom'); cg = child(s, 'custGeom'); if (pg || cg) break; }
    if (cg) return { geometry: 'custom', adjust: null, custom: cg };
    if (pg) return { geometry: pg.attrs.prst || 'rect', adjust: adjustOf(child(pg, 'avLst')) };
    return { geometry: 'rect', adjust: null };
  }
  function evalFmla(f, V) {
    const t = String(f || '').trim().split(/\s+/);
    const a = (i) => { const s = t[i]; if (s == null) return 0; const n = Number(s); return isFinite(n) ? n : (V[s] != null ? V[s] : 0); };
    const rad = (v) => v / 60000 * Math.PI / 180;
    switch (t[0]) {
      case 'val': return a(1);
      case '*/': return a(3) ? a(1) * a(2) / a(3) : 0;
      case '+-': return a(1) + a(2) - a(3);
      case '+/': return a(3) ? (a(1) + a(2)) / a(3) : 0;
      case '?:': return a(1) > 0 ? a(2) : a(3);
      case 'abs': return Math.abs(a(1));
      case 'at2': return Math.atan2(a(2), a(1)) * 180 / Math.PI * 60000;
      case 'cat2': return a(1) * Math.cos(Math.atan2(a(3), a(2)));
      case 'sat2': return a(1) * Math.sin(Math.atan2(a(3), a(2)));
      case 'cos': return a(1) * Math.cos(rad(a(2)));
      case 'sin': return a(1) * Math.sin(rad(a(2)));
      case 'tan': return a(1) * Math.tan(rad(a(2)));
      case 'max': return Math.max(a(1), a(2));
      case 'min': return Math.min(a(1), a(2));
      case 'mod': return Math.sqrt(a(1) * a(1) + a(2) * a(2) + a(3) * a(3));
      case 'pin': return a(2) < a(1) ? a(1) : a(2) > a(3) ? a(3) : a(2);
      case 'sqrt': return Math.sqrt(Math.max(0, a(1)));
      default: return 0;
    }
  }
  function customPath(cg, wPt, hPt) {
    const W = wPt * EMU, H = hPt * EMU, ss = Math.min(W, H), ls = Math.max(W, H);
    const V = { w: W, h: H, l: 0, t: 0, r: W, b: H, hc: W / 2, vc: H / 2, ss, ls, cd2: 10800000, cd4: 5400000, cd8: 2700000, '3cd4': 16200000,
      '3cd8': 8100000, '5cd8': 13500000, '7cd8': 18900000 };
    for (const k of [2, 3, 4, 5, 6, 8, 10, 12, 16, 32]) { V['wd' + k] = W / k; V['hd' + k] = H / k; V['ssd' + k] = ss / k; }
    let guard = 0;
    for (const lst of ['avLst', 'gdLst']) for (const gd of children(child(cg, lst), 'gd')) { if (++guard > 2000) break; if (gd.attrs.name) V[gd.attrs.name] = evalFmla(gd.attrs.fmla, V); }
    const out = [];
    for (const p of children(child(cg, 'pathLst'), 'path')) {
      const pw = num(p.attrs.w, 0), ph = num(p.attrs.h, 0);
      const sx = pw > 0 ? wPt / pw : 1 / EMU, sy = ph > 0 ? hPt / ph : 1 / EMU;
      const val = (s) => { const n = Number(s); return isFinite(n) ? n : (V[s] != null ? V[s] : 0); };
      const pt = (e) => [val(e && e.attrs.x), val(e && e.attrs.y)];
      const cmds = []; let cx = 0, cy = 0, n = 0;
      for (const c of children(p)) {
        if (++n > 20000) break;
        switch (lname(c.name)) {
          case 'moveTo': { const q = pt(child(c, 'pt')); cx = q[0]; cy = q[1]; cmds.push(['M', r2(cx * sx), r2(cy * sy)]); break; }
          case 'lnTo': { const q = pt(child(c, 'pt')); cx = q[0]; cy = q[1]; cmds.push(['L', r2(cx * sx), r2(cy * sy)]); break; }
          case 'cubicBezTo': { const q = children(c, 'pt').map(pt); if (q.length < 3) break; cmds.push(['C', r2(q[0][0] * sx), r2(q[0][1] * sy), r2(q[1][0] * sx), r2(q[1][1] * sy), r2(q[2][0] * sx), r2(q[2][1] * sy)]); cx = q[2][0]; cy = q[2][1]; break; }
          case 'quadBezTo': { const q = children(c, 'pt').map(pt); if (q.length < 2) break; cmds.push(['Q', r2(q[0][0] * sx), r2(q[0][1] * sy), r2(q[1][0] * sx), r2(q[1][1] * sy)]); cx = q[1][0]; cy = q[1][1]; break; }
          case 'arcTo': { const e = arcTo(cmds, cx, cy, val(c.attrs.wR), val(c.attrs.hR), val(c.attrs.stAng) / 60000, val(c.attrs.swAng) / 60000, sx, sy); cx = e[0]; cy = e[1]; break; }
          case 'close': cmds.push(['Z']); break;
          default: break;
        }
      }
      out.push({ w: r2(wPt), h: r2(hPt), fill: p.attrs.fill !== 'none', stroke: p.attrs.stroke == null || on(p.attrs.stroke), cmds });
    }
    return out;
  }
  function arcTo(cmds, x0, y0, wR, hR, stDeg, swDeg, sx, sy) {
    if (!wR || !hR || !swDeg) return [x0, y0];
    const vis = (deg) => { const r = deg * Math.PI / 180; return Math.atan2(wR * Math.sin(r), hR * Math.cos(r)); };
    const a1 = vis(stDeg);
    let d = vis(stDeg + swDeg) - a1;
    if (Math.abs(swDeg) >= 360) d = Math.sign(swDeg) * 2 * Math.PI;
    else { while (swDeg > 0 && d <= 0) d += 2 * Math.PI; while (swDeg < 0 && d >= 0) d -= 2 * Math.PI; }
    const ox = x0 - wR * Math.cos(a1), oy = y0 - hR * Math.sin(a1);
    const n = Math.max(1, Math.ceil(Math.abs(d) / (Math.PI / 2))), da = d / n, k = 4 / 3 * Math.tan(da / 4);
    let t1 = a1, ex = x0, ey = y0;
    for (let i = 0; i < n; i++) {
      const t2 = t1 + da;
      const p0x = ox + wR * Math.cos(t1), p0y = oy + hR * Math.sin(t1), p3x = ox + wR * Math.cos(t2), p3y = oy + hR * Math.sin(t2);
      const c1x = p0x - k * wR * Math.sin(t1), c1y = p0y + k * hR * Math.cos(t1), c2x = p3x + k * wR * Math.sin(t2), c2y = p3y - k * hR * Math.cos(t2);
      cmds.push(['C', r2(c1x * sx), r2(c1y * sy), r2(c2x * sx), r2(c2y * sy), r2(p3x * sx), r2(p3y * sy)]);
      t1 = t2; ex = p3x; ey = p3y;
    }
    return [ex, ey];
  }

  // ---------- fills and lines ----------
  const FILLS = new Set(['noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill']);
  function gradFill(el, cc) {
    const stops = children(child(el, 'gsLst'), 'gs').map((gs) => { const c = colorOf(gs, cc) || { rgb: [0, 0, 0], alpha: 1 }; return { pos: r4(clamp01(pct(gs.attrs.pos, 0))), color: c.rgb, alpha: c.alpha }; })
      .sort((a, b) => a.pos - b.pos);
    if (!stops.length) return { kind: 'none' };
    // average colour over [0, 1] with linear interpolation between stops
    const acc = [0, 0, 0, 0]; let prev = { pos: 0, color: stops[0].color, alpha: stops[0].alpha };
    const add = (a, b) => { const w = b.pos - a.pos; if (w <= 0) return; for (let i = 0; i < 3; i++) acc[i] += w * (a.color[i] + b.color[i]) / 2; acc[3] += w * (a.alpha + b.alpha) / 2; };
    for (const s of stops) { add(prev, s); prev = s; }
    add(prev, { pos: 1, color: prev.color, alpha: prev.alpha });
    const lin = child(el, 'lin'), path = child(el, 'path');
    return { kind: 'grad', rgb: acc.slice(0, 3).map(r4), alpha: r4(acc[3]), gradient: { angle: lin ? r2(num(lin.attrs.ang, 0) / 60000) : 90, path: path ? (path.attrs.path || 'circle') : null, stops } };
  }
  function fillFromEl(ctx, el, cc, partPath) {
    switch (lname(el.name)) {
      case 'noFill': return { kind: 'none' };
      case 'solidFill': { const c = colorOf(el, cc); return c ? { kind: 'solid', rgb: c.rgb, alpha: c.alpha } : { kind: 'none' }; }
      case 'gradFill': return gradFill(el, cc);
      case 'blipFill': { const img = blipImage(ctx, el, partPath, cc); return img ? { kind: 'blip', image: img } : { kind: 'none' }; }
      case 'pattFill': {
        const fg = colorOf(child(el, 'fgClr'), cc), bg = colorOf(child(el, 'bgClr'), cc);
        const m = /^pct(\d+)$/.exec(el.attrs.prst || ''), cover = m ? +m[1] / 100 : 0.5;
        const a = fg ? fg.rgb : [0, 0, 0], b = bg ? bg.rgb : [1, 1, 1];
        return { kind: 'solid', rgb: [0, 1, 2].map((i) => r4(b[i] + (a[i] - b[i]) * cover)), alpha: fg ? fg.alpha : 1 };
      }
      case 'grpFill': return { kind: 'group' };
      default: return null;
    }
  }
  function fillIn(ctx, container, cc, partPath) {
    if (!container) return null;
    for (const c of container.children) if (typeof c !== 'string' && FILLS.has(lname(c.name))) return fillFromEl(ctx, c, cc, partPath);
    return null;
  }
  function withPh(cc, col) { return Object.assign({}, cc, { phClr: col || { rgb: [0, 0, 0], alpha: 1 } }); }
  function styleFill(ctx, ref, cc) {
    if (!ref) return null;
    const idx = parseInt(ref.attrs.idx, 10) || 0;
    if (!idx) return { kind: 'none' };
    const th = cc.theme, el = idx >= 1001 ? th.bgFills[idx - 1001] : th.fills[idx - 1];
    const col = colorOf(ref, cc);
    if (!el) return col ? { kind: 'solid', rgb: col.rgb, alpha: col.alpha } : null;
    return fillFromEl(ctx, el, withPh(cc, col), th.path);
  }
  function blipImage(ctx, bf, partPath, cc) {
    const blip = child(bf, 'blip');
    if (!blip) return null;
    const rid = attrL(blip, 'embed');
    if (!rid) { if (attrL(blip, 'link')) warn(ctx, 'Linked (not embedded) pictures are not shown.'); return null; }
    const rels = loadRels(ctx, partPath), rel = rels.get(rid);
    if (!rel || rel.external) { warn(ctx, 'Some pictures refer to external or missing files and are not shown.'); return null; }
    const bytes = ctx.files.get(rel.target);
    if (!bytes) { warn(ctx, 'A picture is missing from the file (' + rel.target + ').'); return null; }
    let mime = ctx.O.mime(rel.target);
    if (mime === 'application/octet-stream') mime = ctx.O.mime(bytes);
    if (/x-emf|x-wmf|tiff/.test(mime)) warn(ctx, 'Some pictures are EMF/WMF/TIFF images, which browsers cannot display.');
    const img = { bytes, mime, crop: null };
    const sr = child(bf, 'srcRect');
    if (sr) { const c = { l: r4(pct(sr.attrs.l, 0)), t: r4(pct(sr.attrs.t, 0)), r: r4(pct(sr.attrs.r, 0)), b: r4(pct(sr.attrs.b, 0)) }; if (c.l || c.t || c.r || c.b) img.crop = c; }
    const amf = child(blip, 'alphaModFix');
    if (amf) img.alpha = r4(pct(amf.attrs.amt, 1));
    // recolouring effects: duotone (dark -> first colour, light -> second) and grayscale
    const duo = child(blip, 'duotone');
    if (duo) {
      const cols = children(duo).map((c) => colorEl(c, cc)).filter(Boolean);
      if (cols.length >= 2) img.duotone = [cols[0].rgb, cols[1].rgb];
    }
    if (child(blip, 'grayscl')) img.grayscale = true;
    if (child(bf, 'tile')) img.tile = true;
    const svg = findEl(blip, 'svgBlip', 4);
    if (svg) { const r = rels.get(attrL(svg, 'embed')); const sb = r && !r.external && ctx.files.get(r.target); if (sb) img.svg = sb; }
    return img;
  }
  function lineFillOf(ln, cc) {
    for (const c of ln.children) {
      if (typeof c === 'string') continue;
      switch (lname(c.name)) {
        case 'noFill': return null;
        case 'solidFill': return colorOf(c, cc);
        case 'gradFill': { const g = gradFill(c, cc); return g.kind === 'grad' ? { rgb: g.rgb, alpha: g.alpha } : null; }
        case 'pattFill': return colorOf(child(c, 'fgClr'), cc);
        default: break;
      }
    }
    return undefined;
  }
  function lineOf(ln, base, cc, baseCc) {
    let fill = ln ? lineFillOf(ln, cc) : undefined;
    if (fill === undefined && base) fill = lineFillOf(base, baseCc);
    if (!fill) return null;
    const w = ln && ln.attrs.w != null ? ln.attrs.w : (base && base.attrs.w != null ? base.attrs.w : null);
    let width = w != null ? emu(w, 0.75) : 0.75;
    if (!(width > 0)) width = 0.25;
    const pick = (n) => (ln && child(ln, n)) || (base && child(base, n)) || null;
    const dashEl = (ln && (child(ln, 'prstDash') || child(ln, 'custDash'))) || (base && (child(base, 'prstDash') || child(base, 'custDash')));
    const out = { color: fill.rgb, alpha: fill.alpha, width: r2(width), dash: !dashEl ? 'solid' : lname(dashEl.name) === 'custDash' ? 'dash' : (dashEl.attrs.val || 'solid') };
    const cap = (ln && ln.attrs.cap) || (base && base.attrs.cap);
    if (cap) out.cap = cap;
    for (const n of ['headEnd', 'tailEnd']) { const e = pick(n); if (e && e.attrs.type && e.attrs.type !== 'none') out[n] = { type: e.attrs.type, w: e.attrs.w || 'med', len: e.attrs.len || 'med' }; }
    return out;
  }
  function shapeLine(spPr, chain, style, env) {
    let ln = child(spPr, 'ln');
    if (!ln) for (const c of chain) { ln = child(child(c.node, 'spPr'), 'ln'); if (ln) break; }
    let base = null, baseCc = env.cc;
    const ref = style && child(style, 'lnRef');
    if (ref) { const idx = parseInt(ref.attrs.idx, 10) || 0; if (idx > 0 && env.cc.theme.lines[idx - 1]) { base = env.cc.theme.lines[idx - 1]; baseCc = withPh(env.cc, colorOf(ref, env.cc)); } }
    if (!ln && !base) return null;
    return lineOf(ln, base, env.cc, baseCc);
  }
  function shapeFill(ctx, spPr, chain, style, env) {
    let f = fillIn(ctx, spPr, env.cc, env.partPath);
    if (!f) for (const c of chain) { f = fillIn(ctx, child(c.node, 'spPr'), env.cc, c.part.path); if (f) break; }
    if (!f && style) f = styleFill(ctx, child(style, 'fillRef'), env.cc);
    if (f && f.kind === 'group') f = env.groupFill || null;
    return f;
  }
  function applyFill(sh, f) {
    if (!f || f.kind === 'none') return;
    if (f.kind === 'blip') { sh.image = f.image; return; }
    sh.fill = f.rgb; sh.fillAlpha = f.alpha != null ? f.alpha : 1;
    if (f.gradient) sh.gradient = f.gradient;
  }

  // ---------- text ----------
  const ALIGN = { l: 'left', ctr: 'center', r: 'right', just: 'justify', justLow: 'justify', dist: 'justify', thaiDist: 'justify' };
  const VERT = new Set(['vert', 'vert270', 'wordArtVert', 'eaVert', 'mongolianVert', 'wordArtVertRtl']);
  function spacingOf(c) {
    const p = child(c, 'spcPct'), t = child(c, 'spcPts');
    if (p) return { pct: pct(p.attrs.val, 1) };
    if (t) return { pts: num(t.attrs.val, 0) / 100 };
    return null;
  }
  function applyR(R, n) {
    if (!n) return;
    const a = n.attrs;
    if (a.sz != null) { const s = num(a.sz, 0) / 100; if (s > 0) R.sz = s; }
    if (a.b != null) R.b = on(a.b);
    if (a.i != null) R.i = on(a.i);
    if (a.u != null) R.u = a.u !== 'none';
    if (a.strike != null) R.strike = a.strike !== 'noStrike';
    if (a.baseline != null) R.baseline = pct(a.baseline, 0);
    if (a.cap != null) R.cap = a.cap === 'none' ? null : a.cap;
    for (const c of n.children) {
      if (typeof c === 'string') continue;
      switch (lname(c.name)) {
        case 'solidFill': case 'gradFill': case 'pattFill': R.fill = c; break;
        case 'noFill': R.fill = 'none'; break;
        case 'latin': if (c.attrs.typeface != null) R.latin = c.attrs.typeface; break;
        case 'ea': if (c.attrs.typeface != null) R.ea = c.attrs.typeface; break;
        case 'cs': if (c.attrs.typeface != null) R.cs = c.attrs.typeface; break;
        case 'sym': if (c.attrs.typeface != null) R.sym = c.attrs.typeface; break;
        case 'highlight': R.hl = c; break;
        case 'hlinkClick': R.link = ridOf(c) || (c.attrs.action ? '#' + c.attrs.action : null); break;
        default: break;
      }
    }
  }
  function applyP(P, n, withDefR) {
    if (!n) return;
    const a = n.attrs;
    if (a.algn) P.algn = a.algn;
    if (a.marL != null) P.marL = emu(a.marL, 0);
    if (a.indent != null) P.indent = emu(a.indent, 0);
    if (a.rtl != null) P.rtl = on(a.rtl);
    for (const c of n.children) {
      if (typeof c === 'string') continue;
      switch (lname(c.name)) {
        case 'lnSpc': P.lnSpc = spacingOf(c); break;
        case 'spcBef': P.spcBef = spacingOf(c); break;
        case 'spcAft': P.spcAft = spacingOf(c); break;
        case 'buNone': P.bu = { none: true }; break;
        case 'buChar': P.bu = { char: c.attrs.char != null ? c.attrs.char : '\u2022' }; break;
        case 'buAutoNum': P.bu = { autoNum: c.attrs.type || 'arabicPeriod', startAt: Math.max(1, parseInt(c.attrs.startAt, 10) || 1) }; break;
        case 'buBlip': P.bu = { char: '\u2022', picture: true }; break;
        case 'buFont': P.buFont = c.attrs.typeface || null; break;
        case 'buFontTx': P.buFont = null; break;
        case 'buClr': P.buClr = c; break;
        case 'buClrTx': P.buClr = null; break;
        case 'buSzPct': P.buSz = { pct: pct(c.attrs.val, 1) }; break;
        case 'buSzPts': P.buSz = { pts: num(c.attrs.val, 1200) / 100 }; break;
        case 'buSzTx': P.buSz = null; break;
        case 'defRPr': if (withDefR) applyR(P.r, c); break;
        default: break;
      }
    }
  }
  function resolveFace(face, theme) {
    if (!face) return theme.fonts.minor;
    switch (face) {
      case '+mj-lt': return theme.fonts.major;
      case '+mn-lt': return theme.fonts.minor;
      case '+mj-ea': return theme.fonts.majorEa || theme.fonts.major;
      case '+mn-ea': return theme.fonts.minorEa || theme.fonts.minor;
      case '+mj-cs': return theme.fonts.majorCs || theme.fonts.major;
      case '+mn-cs': return theme.fonts.minorCs || theme.fonts.minor;
      default: return face;
    }
  }
  const CJK = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/;
  function fillColor(f, cc) {
    if (!f) return null;
    if (f === 'none') return { rgb: [0, 0, 0], alpha: 0 };
    if (f.resolved) return f;
    switch (lname(f.name)) {
      case 'solidFill': return colorOf(f, cc);
      case 'gradFill': { const g = gradFill(f, cc); return g.kind === 'grad' ? { rgb: g.rgb, alpha: g.alpha } : null; }
      case 'pattFill': return colorOf(child(f, 'fgClr'), cc);
      default: return null;
    }
  }
  function makeRun(text, R, tc) {
    const cc = tc.cc, theme = cc.theme;
    const col = fillColor(R.fill, cc) || { rgb: [0, 0, 0], alpha: 1 };
    let color = col.rgb, underline = !!R.u, link = null;
    if (R.link) {
      if (R.link[0] === '#') link = R.link;
      else { const rel = loadRels(tc.ctx, tc.partPath).get(R.link); link = rel ? (rel.external ? rel.target : '#' + rel.target) : null; }
      if (!R.ownFill) color = schemeRgb('hlink', cc).map(r4);
      if (link && link[0] !== '#') underline = true;
    }
    let face = R.latin;
    if (CJK.test(text)) face = R.ea || (R.latin === '+mj-lt' ? '+mj-ea' : '+mn-ea'); // East Asian text uses the ea font
    const hl = R.hl ? colorOf(R.hl, cc) : null;
    return { text: R.cap === 'all' ? text.toUpperCase() : text, size: r2(R.sz || 18), bold: !!R.b, italic: !!R.i, underline, strike: !!R.strike,
      color, alpha: col.alpha, font: resolveFace(face, theme), baseline: r4(R.baseline || 0), caps: R.cap || null, highlight: hl ? hl.rgb : null, link };
  }
  function alphaNum(n) { const k = (n - 1) % 26, rep = Math.floor((n - 1) / 26) + 1; return String.fromCharCode(65 + k).repeat(rep); }
  function roman(n) {
    if (n <= 0 || n >= 4000) return String(n);
    const t = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
    let s = ''; for (const [v, r] of t) while (n >= v) { s += r; n -= v; } return s;
  }
  function autoNumText(type, n) {
    let core;
    if (/^alphaLc/.test(type)) core = alphaNum(n).toLowerCase();
    else if (/^alphaUc/.test(type)) core = alphaNum(n);
    else if (/^romanLc/.test(type)) core = roman(n).toLowerCase();
    else if (/^romanUc/.test(type)) core = roman(n);
    else if (/^circleNum/.test(type)) return n >= 1 && n <= 20 ? String.fromCharCode(0x2460 + n - 1) : String(n);
    else core = String(n);
    if (/ParenBoth$/.test(type)) return '(' + core + ')';
    if (/ParenR$/.test(type)) return core + ')';
    if (/Plain$/.test(type)) return core;
    if (/Minus$/.test(type)) return '- ' + core + ' -';
    return core + '.';
  }
  function bodyPrOf(chain, txBody) {
    const list = [];
    for (let i = chain.length - 1; i >= 0; i--) list.push(child(child(chain[i].node, 'txBody'), 'bodyPr'));
    list.push(child(txBody, 'bodyPr'));
    const bp = {}; let fit = null;
    for (const b of list) {
      if (!b) continue;
      Object.assign(bp, b.attrs);
      for (const c of b.children) if (typeof c !== 'string' && /^(normAutofit|spAutoFit|noAutofit)$/.test(lname(c.name))) fit = c;
    }
    return { bp, fit };
  }
  function buildText(ctx, txBody, sources, bodyPr, env, overrides) {
    const bp = bodyPr.bp, fit = bodyPr.fit, cc = env.cc;
    const tc = { ctx, cc, partPath: env.partPath };
    const paragraphs = [], nums = [];
    for (const p of children(txBody, 'p')) {
      const pPr = child(p, 'pPr');
      const lvl = Math.max(0, Math.min(8, parseInt(pPr && pPr.attrs.lvl, 10) || 0));
      const P = { algn: null, marL: null, indent: null, lnSpc: null, spcBef: null, spcAft: null, bu: null, buFont: null, buClr: null, buSz: null, rtl: false, r: {} };
      for (const src of sources) {
        if (!src) continue;
        if (src.rOv) { Object.assign(P.r, src.rOv); continue; }
        applyP(P, src.def, true); applyP(P, src.lv[lvl], true);
      }
      applyP(P, pPr, false);
      const runs = []; let endSize = null;
      const items = p.children.slice();
      for (let k = 0; k < items.length && k < 50000; k++) {
        const c = items[k];
        if (typeof c === 'string') continue;
        const n = lname(c.name);
        if (n === 'AlternateContent') { const pick = child(c, 'Fallback') || child(c, 'Choice'); if (pick) items.splice(k + 1, 0, ...pick.children); continue; }
        if (n === 'r' || n === 'fld' || n === 'br') {
          const R = Object.assign({}, P.r), rPr = child(c, 'rPr');
          applyR(R, rPr);
          R.ownFill = !!(rPr && (child(rPr, 'solidFill') || child(rPr, 'gradFill') || child(rPr, 'noFill')));
          let text = n === 'br' ? '\n' : textOf(child(c, 't'));
          if (n === 'fld' && c.attrs.type === 'slidenum' && env.slideNum) text = String(env.slideNum);
          if (text) runs.push(makeRun(text, R, tc));
        } else if (n === 'endParaRPr') { const R = Object.assign({}, P.r); applyR(R, c); endSize = R.sz || null; }
      }
      const size0 = runs.length ? runs[0].size : r2(endSize || P.r.sz || 18);
      const hasText = runs.some((r) => r.text !== '\n' && r.text.trim() !== '');
      let bullet = null;
      if (hasText) {
        nums.length = Math.min(nums.length, lvl + 1);
        if (P.bu && !P.bu.none) {
          const first = runs.find((r) => r.text !== '\n') || runs[0];
          const size = r2(P.buSz ? (P.buSz.pts != null ? P.buSz.pts : first.size * P.buSz.pct) : first.size);
          const bc = P.buClr ? colorOf(P.buClr, cc) : null;
          const font = P.buFont ? resolveFace(P.buFont, cc.theme) : first.font;
          if (P.bu.autoNum) {
            const st = nums[lvl];
            let index;
            if (st && st.type === P.bu.autoNum) index = ++st.n; else { index = P.bu.startAt; nums[lvl] = { type: P.bu.autoNum, n: index }; }
            bullet = { autoNum: P.bu.autoNum, index, text: autoNumText(P.bu.autoNum, index), font, color: bc ? bc.rgb : first.color, size };
          } else {
            nums[lvl] = undefined;
            bullet = { char: P.bu.char, font, color: bc ? bc.rgb : first.color, size };
            if (P.bu.picture) bullet.picture = true;
          }
        } else nums[lvl] = undefined;
      }
      const sp = (s) => (!s ? 0 : s.pts != null ? r2(s.pts) : r2(s.pct * size0 * 1.2));
      paragraphs.push({
        runs, align: ALIGN[P.algn] || 'left', level: lvl, indent: r2(P.indent || 0), marginLeft: r2(P.marL || 0), bullet,
        spaceBefore: sp(P.spcBef), spaceAfter: sp(P.spcAft),
        lineSpacing: P.lnSpc && P.lnSpc.pct != null ? r4(P.lnSpc.pct) : 1, lineSpacingExact: P.lnSpc && P.lnSpc.pts != null ? r2(P.lnSpc.pts) : null,
        endSize: r2(endSize || P.r.sz || size0 || 18), rtl: !!P.rtl,
      });
    }
    const fitName = fit ? lname(fit.name) : null;
    const anchor = bp.anchor === 'ctr' || bp.anchor === 'just' || bp.anchor === 'dist' ? 'ctr' : bp.anchor === 'b' ? 'b' : 't';
    const ins = (overrides && overrides.insets) || {};
    return {
      paragraphs, anchor: (overrides && overrides.anchor) || anchor,
      insets: { l: r2(ins.l != null ? ins.l : emu(bp.lIns, 7.2)), t: r2(ins.t != null ? ins.t : emu(bp.tIns, 3.6)), r: r2(ins.r != null ? ins.r : emu(bp.rIns, 7.2)), b: r2(ins.b != null ? ins.b : emu(bp.bIns, 3.6)) },
      wrap: bp.wrap !== 'none',
      autofit: fitName === 'normAutofit' ? { fontScale: r4(pct(fit.attrs.fontScale, 1)), lineReduction: r4(pct(fit.attrs.lnSpcReduction, 0)) } : null,
      shrinkShape: fitName === 'spAutoFit', vertical: VERT.has(bp.vert), vert: bp.vert || 'horz', rotation: r2(num(bp.rot, 0) / 60000),
      columns: Math.max(1, parseInt(bp.numCol, 10) || 1),
    };
  }
  function textSources(ctx, env, ph, chain, txBody, style) {
    const master = env.master, pres = ctx.pres, src = [];
    if (ph) {
      const t = ph.type !== 'obj' ? ph.type : (chain[0] ? chain[0].type : 'obj');
      const cls = phClass(t);
      src.push(pres.defaultTextStyle);
      if (master) src.push(cls === 'title' ? master.txStyles.title : cls === 'body' ? master.txStyles.body : master.txStyles.other);
      for (let i = chain.length - 1; i >= 0; i--) src.push(lstLevels(child(child(chain[i].node, 'txBody'), 'lstStyle')));
    } else {
      if (master) src.push(master.txStyles.other);
      src.push(pres.defaultTextStyle);
    }
    const fr = style && child(style, 'fontRef');
    if (fr) {
      const ov = {};
      if (fr.attrs.idx === 'major') ov.latin = '+mj-lt'; else if (fr.attrs.idx === 'minor') ov.latin = '+mn-lt';
      const col = colorOf(fr, env.cc);
      if (col) ov.fill = { resolved: true, rgb: col.rgb, alpha: col.alpha };
      src.push({ rOv: ov });
    }
    src.push(lstLevels(child(txBody, 'lstStyle')));
    return src;
  }
  function plainPara(p) {
    let s = '';
    for (const c of p.children) {
      if (typeof c === 'string') continue;
      const n = lname(c.name);
      if (n === 'r' || n === 'fld') s += textOf(child(c, 't')); else if (n === 'br') s += '\n';
    }
    return s;
  }

  // ---------- shapes ----------
  function baseShape(type, box, node, env) {
    const c = child(nvOf(node), 'cNvPr');
    const sh = { type, id: c ? parseInt(c.attrs.id, 10) || 0 : 0, name: (c && c.attrs.name) || '', alt: (c && c.attrs.descr) || '', source: env.source,
      x: r2(box.x), y: r2(box.y), w: r2(box.w), h: r2(box.h), rot: box.rot || 0, flipH: !!box.flipH, flipV: !!box.flipV,
      geometry: 'rect', adjust: null, fill: null, fillAlpha: 1, line: null };
    const hl = c && child(c, 'hlinkClick');
    if (hl) { const rid = ridOf(hl); const rel = rid && loadRels(env.ctx, env.partPath).get(rid); if (rel) sh.link = rel.external ? rel.target : '#' + rel.target; }
    return sh;
  }
  function hasExt(x) { return !!(x && child(x, 'ext')); }
  function inheritXfrm(own, chain, spPrOf) {
    if (hasExt(own)) return own;
    for (const c of chain) { const x = spPrOf(c.node); if (hasExt(x)) return x; }
    return own;
  }
  const spXfrm = (n) => child(child(n, 'spPr'), 'xfrm');
  function spShape(ctx, node, env) {
    const cNvPr = child(nvOf(node), 'cNvPr');
    if (cNvPr && on(cNvPr.attrs.hidden)) return null;
    const ph = phOf(node);
    if (ph && env.skipPh) return null;
    const chain = ph ? phChain(env, ph) : [];
    const spPr = child(node, 'spPr');
    const box = boxOf(inheritXfrm(child(spPr, 'xfrm'), chain, spXfrm), env.xf);
    const sh = baseShape('shape', box, node, env);
    const g = geometryOf(spPr, chain);
    sh.geometry = g.geometry; sh.adjust = g.adjust;
    if (g.custom) { try { sh.path = customPath(g.custom, sh.w, sh.h); } catch (e) { warn(ctx, 'A freeform shape could not be read.'); } }
    const style = child(node, 'style');
    applyFill(sh, shapeFill(ctx, spPr, chain, style, env));
    sh.line = shapeLine(spPr, chain, style, env);
    if (ph) sh.placeholder = { type: ph.type, idx: ph.idx };
    const txBody = child(node, 'txBody');
    if (txBody) sh.text = buildText(ctx, txBody, textSources(ctx, env, ph, chain, txBody, style), bodyPrOf(chain, txBody), env);
    if (LINE_GEOMS.test(sh.geometry)) { sh.type = 'line'; sh.points = linePoints(sh); if (!sh.line && !sh.text) return null; return sh; }
    const txX = child(node, 'txXfrm');
    if (txX && sh.text) {
      const tb = boxOf(txX, env.xf);
      const ts = Object.assign(baseShape('text', tb, node, env), { text: sh.text });
      delete sh.text;
      return sh.fill || sh.line || sh.image || sh.path ? [sh, ts] : [ts];
    }
    if (sh.text && !sh.fill && !sh.line && !sh.image) sh.type = 'text';
    return sh;
  }
  function picShape(ctx, node, env) {
    const cNvPr = child(nvOf(node), 'cNvPr');
    if (cNvPr && on(cNvPr.attrs.hidden)) return null;
    const ph = phOf(node);
    if (ph && env.skipPh) return null;
    const chain = ph ? phChain(env, ph) : [];
    const spPr = child(node, 'spPr');
    const box = boxOf(inheritXfrm(child(spPr, 'xfrm'), chain, spXfrm), env.xf);
    const img = blipImage(ctx, child(node, 'blipFill'), env.partPath, env.cc);
    if (!img) return null;
    const sh = baseShape('image', box, node, env);
    const g = geometryOf(spPr, []);
    sh.geometry = g.geometry; sh.adjust = g.adjust;
    sh.image = img;
    sh.line = shapeLine(spPr, [], child(node, 'style'), env);
    if (ph) sh.placeholder = { type: ph.type, idx: ph.idx };
    return sh;
  }
  function cxnShape(ctx, node, env) {
    const cNvPr = child(nvOf(node), 'cNvPr');
    if (cNvPr && on(cNvPr.attrs.hidden)) return null;
    const spPr = child(node, 'spPr');
    const sh = baseShape('line', boxOf(child(spPr, 'xfrm'), env.xf), node, env);
    const g = geometryOf(spPr, []);
    sh.geometry = g.geometry === 'rect' ? 'line' : g.geometry; sh.adjust = g.adjust;
    sh.line = shapeLine(spPr, [], child(node, 'style'), env);
    if (!sh.line) return null;
    sh.points = linePoints(sh);
    return sh;
  }
  function grpShape(ctx, node, env) {
    const cNvPr = child(nvOf(node), 'cNvPr');
    if (cNvPr && on(cNvPr.attrs.hidden)) return null;
    if ((env.depth || 0) > 24) { warn(ctx, 'Groups nested too deeply were skipped.'); return null; }
    const gp = child(node, 'grpSpPr'), xfrm = child(gp, 'xfrm');
    const box = boxOf(xfrm, env.xf);
    const gf = fillIn(ctx, gp, env.cc, env.partPath);
    const env2 = Object.assign({}, env, { xf: groupXf(xfrm, env.xf), depth: (env.depth || 0) + 1, groupFill: gf && gf.kind !== 'group' ? gf : env.groupFill });
    const sh = baseShape('group', box, node, env);
    sh.children = [];
    walk(ctx, node, env2, sh.children);
    return sh;
  }
  function frameShape(ctx, node, env) {
    const cNvPr = child(nvOf(node), 'cNvPr');
    if (cNvPr && on(cNvPr.attrs.hidden)) return null;
    const ph = phOf(node);
    if (ph && env.skipPh) return null;
    const chain = ph ? phChain(env, ph) : [];
    const box = boxOf(inheritXfrm(child(node, 'xfrm'), chain, (n) => child(n, 'xfrm') || spXfrm(n)), env.xf);
    const gd = findEl(child(node, 'graphic'), 'graphicData', 2);
    const uri = (gd && gd.attrs.uri) || '';
    if (child(gd, 'tbl')) return tableShape(ctx, node, gd, box, env);
    if (/\/chart$/.test(uri) || child(gd, 'chart')) {
      const sh = baseShape('chart', box, node, env);
      const rel = loadRels(ctx, env.partPath).get(ridOf(child(gd, 'chart')));
      sh.chart = rel ? chartInfo(ctx, rel.target, env.cc) : { kind: null, barDir: null, title: '', series: [] };
      return sh;
    }
    if (/\/diagram$/.test(uri)) return diagramShape(ctx, node, gd, box, env);
    const pic = findEl(gd, 'pic', 8);
    if (pic) {
      const img = blipImage(ctx, child(pic, 'blipFill'), env.partPath, env.cc);
      if (img) { const sh = baseShape('image', box, node, env); sh.image = img; return sh; }
    }
    warn(ctx, 'Some embedded objects (OLE, media or add-in content) have no preview and are not shown.');
    if (box.w > 0 && box.h > 0) { const ph0 = baseShape('shape', box, node, env); ph0.unsupported = 'object'; return ph0; } // empty box that converters may mark
    return null;
  }
  // built-in "Medium Style 2 - Accent 1" (PowerPoint's default table style), used when tableStyles.xml lacks it
  const MS2_ID = '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}';
  const LN_LT1 = (w) => '<a:ln w="' + w + '" cmpd="sng"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln>';
  const TX_LT1_B = '<a:tcTxStyle b="on"><a:fontRef idx="minor"><a:prstClr val="black"/></a:fontRef><a:schemeClr val="lt1"/></a:tcTxStyle>';
  const MS2_XML = '<a:tblStyle xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" styleId="' + MS2_ID + '" styleName="Medium Style 2 - Accent 1">' +
    '<a:wholeTbl><a:tcTxStyle><a:fontRef idx="minor"><a:prstClr val="black"/></a:fontRef><a:schemeClr val="dk1"/></a:tcTxStyle><a:tcStyle><a:tcBdr>' +
    ['left', 'right', 'top', 'bottom', 'insideH', 'insideV'].map((n) => '<a:' + n + '>' + LN_LT1(12700) + '</a:' + n + '>').join('') +
    '</a:tcBdr><a:fill><a:solidFill><a:schemeClr val="accent1"><a:tint val="20000"/></a:schemeClr></a:solidFill></a:fill></a:tcStyle></a:wholeTbl>' +
    '<a:band1H><a:tcStyle><a:tcBdr/><a:fill><a:solidFill><a:schemeClr val="accent1"><a:tint val="40000"/></a:schemeClr></a:solidFill></a:fill></a:tcStyle></a:band1H>' +
    '<a:band2H><a:tcStyle><a:tcBdr/></a:tcStyle></a:band2H>' +
    '<a:band1V><a:tcStyle><a:tcBdr/><a:fill><a:solidFill><a:schemeClr val="accent1"><a:tint val="40000"/></a:schemeClr></a:solidFill></a:fill></a:tcStyle></a:band1V>' +
    '<a:band2V><a:tcStyle><a:tcBdr/></a:tcStyle></a:band2V>' +
    '<a:lastCol>' + TX_LT1_B + '<a:tcStyle><a:tcBdr/><a:fill><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:fill></a:tcStyle></a:lastCol>' +
    '<a:firstCol>' + TX_LT1_B + '<a:tcStyle><a:tcBdr/><a:fill><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:fill></a:tcStyle></a:firstCol>' +
    '<a:lastRow>' + TX_LT1_B + '<a:tcStyle><a:tcBdr><a:top>' + LN_LT1(38100) + '</a:top></a:tcBdr><a:fill><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:fill></a:tcStyle></a:lastRow>' +
    '<a:firstRow>' + TX_LT1_B + '<a:tcStyle><a:tcBdr><a:bottom>' + LN_LT1(38100) + '</a:bottom></a:tcBdr><a:fill><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:fill></a:tcStyle></a:firstRow></a:tblStyle>';
  let MS2_NODE = null;
  function tableStyleById(ctx, id) {
    if (!ctx.tableStyles) {
      ctx.tableStyles = new Map();
      const x = loadXml(ctx, relTarget(ctx, ctx.pres.path, 'tableStyles'));
      const lst = x && findEl(x, 'tblStyleLst', 2);
      for (const s of children(lst, 'tblStyle')) if (s.attrs.styleId) ctx.tableStyles.set(s.attrs.styleId.toUpperCase(), s);
    }
    if (!id) return null;
    let s = ctx.tableStyles.get(id.toUpperCase());
    if (!s && id.toUpperCase() === MS2_ID) { if (!MS2_NODE) MS2_NODE = findEl(BTO().parseXml(MS2_XML), 'tblStyle', 2); s = MS2_NODE; }
    return s || null;
  }
  function tsParts(ts, f, r, c, nR, nC) {
    const parts = [['wholeTbl', 0, nR - 1, 0, nC - 1]];
    const inBodyR = !(f.firstRow && r === 0) && !(f.lastRow && r === nR - 1);
    const inBodyC = !(f.firstCol && c === 0) && !(f.lastCol && c === nC - 1);
    if (f.bandRow && inBodyR) parts.push([((r - (f.firstRow ? 1 : 0)) % 2 === 0) ? 'band1H' : 'band2H', r, r, 0, nC - 1]);
    if (f.bandCol && inBodyC) parts.push([((c - (f.firstCol ? 1 : 0)) % 2 === 0) ? 'band1V' : 'band2V', 0, nR - 1, c, c]);
    if (f.firstCol && c === 0) parts.push(['firstCol', 0, nR - 1, 0, 0]);
    if (f.lastCol && c === nC - 1) parts.push(['lastCol', 0, nR - 1, nC - 1, nC - 1]);
    if (f.lastRow && r === nR - 1) parts.push(['lastRow', nR - 1, nR - 1, 0, nC - 1]);
    if (f.firstRow && r === 0) parts.push(['firstRow', 0, 0, 0, nC - 1]);
    if (f.firstRow && f.firstCol && r === 0 && c === 0) parts.push(['nwCell', r, r, c, c]);
    if (f.firstRow && f.lastCol && r === 0 && c === nC - 1) parts.push(['neCell', r, r, c, c]);
    if (f.lastRow && f.firstCol && r === nR - 1 && c === 0) parts.push(['swCell', r, r, c, c]);
    if (f.lastRow && f.lastCol && r === nR - 1 && c === nC - 1) parts.push(['seCell', r, r, c, c]);
    return parts.map((p) => ({ el: child(ts, p[0]), r0: p[1], r1: p[2], c0: p[3], c1: p[4] })).filter((p) => p.el);
  }
  function borderOf(el, cc) {
    const ln = child(el, 'ln'), ref = child(el, 'lnRef');
    if (ln) return lineOf(ln, null, cc, cc);
    if (ref) {
      const idx = parseInt(ref.attrs.idx, 10) || 0, base = cc.theme.lines[idx - 1];
      return base ? lineOf(null, base, cc, withPh(cc, colorOf(ref, cc))) : null;
    }
    return undefined;
  }
  function tableCell(ctx, tc, r, c, nR, nC, ts, flags, env) {
    const ta = tc.attrs, tcPr = child(tc, 'tcPr'), pa = tcPr ? tcPr.attrs : {}, cc = env.cc;
    let bold = null, italic = null, color = null, font = null, fill = null, fillAlpha = 1;
    const borders = { l: null, r: null, t: null, b: null };
    for (const p of (ts ? tsParts(ts, flags, r, c, nR, nC) : [])) {
      const tx = child(p.el, 'tcTxStyle');
      if (tx) {
        if (tx.attrs.b) bold = tx.attrs.b === 'on';
        if (tx.attrs.i) italic = tx.attrs.i === 'on';
        const col = colorOf(tx, cc), fr = child(tx, 'fontRef');
        if (fr) { font = fr.attrs.idx === 'major' ? '+mj-lt' : '+mn-lt'; if (!col) { const c2 = colorOf(fr, cc); if (c2) color = c2.rgb; } }
        if (col) color = col.rgb;
      }
      const st = child(p.el, 'tcStyle');
      if (!st) continue;
      const fEl = child(st, 'fill'), fRef = child(st, 'fillRef');
      const f = fEl ? fillIn(ctx, fEl, cc, env.partPath) : fRef ? styleFill(ctx, fRef, cc) : null;
      if (f) { if (f.kind === 'none') fill = null; else if (f.rgb) { fill = f.rgb; fillAlpha = f.alpha != null ? f.alpha : 1; } }
      const bdr = child(st, 'tcBdr');
      if (bdr) {
        const edges = [['l', c === p.c0 ? 'left' : 'insideV'], ['r', c === p.c1 ? 'right' : 'insideV'], ['t', r === p.r0 ? 'top' : 'insideH'], ['b', r === p.r1 ? 'bottom' : 'insideH']];
        for (const [k, n] of edges) { const el = child(bdr, n); if (el) { const b = borderOf(el, cc); if (b !== undefined) borders[k] = b; } }
      }
    }
    for (const [k, n] of [['l', 'lnL'], ['r', 'lnR'], ['t', 'lnT'], ['b', 'lnB']]) {
      const el = child(tcPr, n);
      if (!el) continue;
      const fillDef = lineFillOf(el, cc);
      if (fillDef === null) borders[k] = null;
      else if (fillDef) borders[k] = lineOf(el, null, cc, cc);
      else if (borders[k] && el.attrs.w != null) borders[k] = Object.assign({}, borders[k], { width: r2(emu(el.attrs.w, 0.75)) });
    }
    const own = fillIn(ctx, tcPr, cc, env.partPath);
    if (own) { if (own.kind === 'none') fill = null; else if (own.rgb) { fill = own.rgb; fillAlpha = own.alpha != null ? own.alpha : 1; } }
    const txBody = child(tc, 'txBody');
    const anchor = pa.anchor === 'ctr' ? 'ctr' : pa.anchor === 'b' ? 'b' : 't';
    const margins = { l: r2(emu(pa.marL, 7.2)), r: r2(emu(pa.marR, 7.2)), t: r2(emu(pa.marT, 3.6)), b: r2(emu(pa.marB, 3.6)) };
    let paragraphs = [];
    if (txBody) {
      const ov = {};
      if (bold != null) ov.b = bold;
      if (italic != null) ov.i = italic;
      if (color) ov.fill = { resolved: true, rgb: color, alpha: 1 };
      if (font) ov.latin = font;
      const src = [env.master ? env.master.txStyles.other : null, ctx.pres.defaultTextStyle, { rOv: ov }, lstLevels(child(txBody, 'lstStyle'))];
      paragraphs = buildText(ctx, txBody, src, { bp: {}, fit: null }, env, { anchor, insets: margins }).paragraphs;
    }
    return {
      text: paragraphs.map((p) => p.runs.map((x) => x.text).join('')).join('\n'), paragraphs, fill, fillAlpha,
      gridSpan: Math.max(1, parseInt(ta.gridSpan, 10) || 1), rowSpan: Math.max(1, parseInt(ta.rowSpan, 10) || 1), hMerge: on(ta.hMerge), vMerge: on(ta.vMerge),
      anchor, margins, borders, color: color || null, bold: !!bold,
    };
  }
  function tableShape(ctx, node, gd, box, env) {
    const tbl = child(gd, 'tbl'), tblPr = child(tbl, 'tblPr'), ta = tblPr ? tblPr.attrs : {};
    const flags = { firstRow: on(ta.firstRow), lastRow: on(ta.lastRow), firstCol: on(ta.firstCol), lastCol: on(ta.lastCol), bandRow: on(ta.bandRow), bandCol: on(ta.bandCol) };
    const ts = child(tblPr, 'tableStyle') || tableStyleById(ctx, textOf(child(tblPr, 'tableStyleId')).trim());
    const sx = env.xf.sx, sy = env.xf.sy;
    const cols = children(child(tbl, 'tblGrid'), 'gridCol').map((g) => r2(emu(g.attrs.w, 0) * sx));
    const trs = children(tbl, 'tr').slice(0, 2000);
    const nR = trs.length;
    const rows = trs.map((tr, r) => {
      const tcs = children(tr, 'tc').slice(0, 500);
      const nC = Math.max(cols.length, tcs.length);
      return { height: r2(emu(tr.attrs.h, 0) * sy), cells: tcs.map((tc, c) => tableCell(ctx, tc, r, c, nR, nC, ts, flags, env)) };
    });
    const sh = baseShape('table', box, node, env);
    sh.table = { cols, rows, firstRow: flags.firstRow, bandRow: flags.bandRow };
    return sh;
  }
  function cacheVals(el) {
    const cache = el && (findEl(el, 'strCache', 3) || findEl(el, 'numCache', 3) || findEl(el, 'strLit', 2) || findEl(el, 'numLit', 2) || findEl(el, 'multiLvlStrCache', 3));
    if (!cache) { const v = child(el, 'v'); return v ? [textOf(v)] : []; }
    const lvl = child(cache, 'lvl'), src = lvl || cache;
    const n = Math.min(100000, parseInt(child(cache, 'ptCount') && child(cache, 'ptCount').attrs.val, 10) || 0);
    const out = new Array(n).fill('');
    for (const pt of children(src, 'pt')) { const i = parseInt(pt.attrs.idx, 10); if (i >= 0 && i < 100000) out[i] = textOf(child(pt, 'v')); }
    return out;
  }
  function chartInfo(ctx, path, cc) {
    if (ctx.charts.has(path)) return ctx.charts.get(path);
    const out = { kind: null, barDir: null, title: '', series: [] };
    ctx.charts.set(path, out);
    const x = loadXml(ctx, path), cs = x && findEl(x, 'chartSpace', 2), ch = child(cs, 'chart');
    if (!ch) { warn(ctx, 'A chart could not be read.'); return out; }
    let type = null;
    for (const k of children(child(ch, 'plotArea'))) if (/Chart$/.test(lname(k.name))) { type = k; break; }
    if (type) { out.kind = lname(type.name).replace(/Chart$/, ''); const bd = child(type, 'barDir'); if (bd) out.barDir = bd.attrs.val || null; }
    const accents = ['accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'];
    out.series = children(type, 'ser').slice(0, 256).map((s, i) => {
      const col = colorOf(child(child(s, 'spPr'), 'solidFill'), cc);
      return { name: cacheVals(child(s, 'tx'))[0] || 'Series ' + (i + 1), categories: cacheVals(child(s, 'cat') || child(s, 'xVal')),
        values: cacheVals(child(s, 'val') || child(s, 'yVal')).map((v) => (v === '' || !isFinite(+v) ? null : +v)), color: col ? col.rgb : schemeRgb(accents[i % 6], cc).map(r4) };
    });
    const title = child(ch, 'title'), deleted = child(ch, 'autoTitleDeleted');
    if (title) {
      const rich = findEl(title, 'rich', 3);
      out.title = rich ? children(rich, 'p').map(plainPara).join('\n') : (cacheVals(child(title, 'tx'))[0] || '');
      if (!out.title) out.title = out.series.length === 1 ? out.series[0].name : 'Chart Title';
    } else if (!(deleted && on(deleted.attrs.val)) && out.series.length === 1 && /^(pie|pie3D|doughnut)$/.test(out.kind || '')) out.title = out.series[0].name;
    return out;
  }
  function diagramShape(ctx, node, gd, box, env) {
    const rels = loadRels(ctx, env.partPath), relIds = child(gd, 'relIds');
    const dataRel = relIds ? rels.get(attrL(relIds, 'dm')) : null;
    let drawingPath = null;
    const dataX = dataRel && !dataRel.external ? loadXml(ctx, dataRel.target) : null;
    const ext = dataX && findEl(dataX, 'dataModelExt', 6);
    if (ext && ext.attrs.relId) { const r = rels.get(ext.attrs.relId); if (r && !r.external) drawingPath = r.target; }
    const sh = baseShape('group', box, node, env);
    sh.children = [];
    const tree = drawingPath ? findEl(loadXml(ctx, drawingPath), 'spTree', 4) : null;
    const raw = rawBox(child(node, 'xfrm'));
    if (tree) {
      walk(ctx, tree, Object.assign({}, env, { xf: translateXf(env.xf, raw.x, raw.y), partPath: drawingPath, parents: [], skipPh: false, depth: (env.depth || 0) + 1 }), sh.children);
    } else if (dataX) {
      const texts = [];
      for (const pt of findEl(dataX, 'ptLst', 3) ? children(findEl(dataX, 'ptLst', 3), 'pt') : []) {
        if (pt.attrs.type && pt.attrs.type !== 'node') continue;
        const t = child(pt, 't'); if (!t) continue;
        const s = children(t, 'p').map(plainPara).join('\n').trim(); if (s) texts.push(s);
      }
      if (texts.length) {
        const run = { text: '', size: 14, bold: false, italic: false, underline: false, strike: false, color: schemeRgb('tx1', env.cc).map(r4), alpha: 1, font: env.cc.theme.fonts.minor, baseline: 0, caps: null, highlight: null, link: null };
        const paragraphs = texts.map((t) => ({ runs: [Object.assign({}, run, { text: t })], align: 'left', level: 0, indent: 0, marginLeft: 0, bullet: null, spaceBefore: 0, spaceAfter: 0, lineSpacing: 1, lineSpacingExact: null, endSize: 14, rtl: false }));
        sh.children.push(Object.assign(baseShape('text', box, node, env), { text: { paragraphs, anchor: 'ctr', insets: { l: 7.2, t: 3.6, r: 7.2, b: 3.6 }, wrap: true, autofit: null, shrinkShape: false, vertical: false, vert: 'horz', rotation: 0, columns: 1 } }));
      }
      warn(ctx, 'Some SmartArt graphics have no saved drawing; only their text is shown.');
    }
    return sh;
  }
  function walk(ctx, container, env, out) {
    if (!container) return;
    for (const node of container.children) {
      if (typeof node === 'string') continue;
      if (++ctx.shapeCount > 100000) { warn(ctx, 'Too many shapes; the rest were skipped.'); return; }
      let res = null;
      try {
        switch (lname(node.name)) {
          case 'sp': res = spShape(ctx, node, env); break;
          case 'pic': res = picShape(ctx, node, env); break;
          case 'cxnSp': res = cxnShape(ctx, node, env); break;
          case 'grpSp': res = grpShape(ctx, node, env); break;
          case 'graphicFrame': res = frameShape(ctx, node, env); break;
          case 'AlternateContent': { const pick = child(node, 'Fallback') || child(node, 'Choice'); if (pick) walk(ctx, pick, env, out); break; }
          case 'contentPart': warn(ctx, 'Ink drawings are not shown.'); break;
          default: break;
        }
      } catch (e) {
        warn(ctx, 'A shape' + (env.slideNum ? ' on slide ' + env.slideNum : '') + ' could not be read (' + (e && e.message ? e.message : 'error') + ').');
      }
      if (Array.isArray(res)) { for (const s of res) out.push(s); } else if (res) out.push(res);
    }
  }

  // ---------- slides ----------
  function backgroundOf(ctx, parts, cc) {
    for (const p of parts) {
      if (!p || !p.cSld) continue;
      const bg = child(p.cSld, 'bg');
      if (!bg) continue;
      const bgPr = child(bg, 'bgPr'), bgRef = child(bg, 'bgRef');
      let f = null;
      try { f = bgPr ? fillIn(ctx, bgPr, cc, p.path) : bgRef ? styleFill(ctx, bgRef, cc) : null; } catch (e) { warn(ctx, 'A slide background could not be read.'); }
      if (!f) continue;
      if (f.kind === 'blip') {
        const image = { bytes: f.image.bytes, mime: f.image.mime };
        for (const k of ['duotone', 'grayscale', 'alpha']) if (f.image[k] != null) image[k] = f.image[k];
        return { color: null, image, tile: !!f.image.tile };
      }
      if (f.kind === 'grad') return { color: f.rgb, image: null, gradient: f.gradient };
      if (f.kind === 'solid') return { color: f.rgb, image: null };
      return { color: [1, 1, 1], image: null };
    }
    return { color: [1, 1, 1], image: null };
  }
  function notesOf(ctx, slidePath) {
    const np = relTarget(ctx, slidePath, 'notesSlide');
    const tree = np ? findEl(loadXml(ctx, np), 'spTree', 4) : null;
    if (!tree) return '';
    const sps = children(tree, 'sp');
    let body = sps.filter((sp) => { const ph = phOf(sp); return ph && ph.type === 'body'; });
    if (!body.length) body = sps.filter((sp) => { const ph = phOf(sp); return !ph || !/^(sldImg|sldNum|hdr|ftr|dt)$/.test(ph.type); });
    const parts = [];
    for (const sp of body) { const tb = child(sp, 'txBody'); if (!tb) continue; const t = children(tb, 'p').map(plainPara).join('\n'); if (t.trim()) parts.push(t); }
    return parts.join('\n').replace(/\s+$/, '');
  }
  function readSlide(ctx, path, index) {
    const sld = findEl(loadXml(ctx, path), 'sld', 2);
    if (!sld) throw new Error('slide part missing or damaged');
    const layout = loadLayout(ctx, relTarget(ctx, path, 'slideLayout'));
    const master = layout ? layout.master : loadMaster(ctx, relTarget(ctx, path, 'slideMaster'));
    if (!layout) warn(ctx, 'Slide ' + (index + 1) + ' has no layout; placeholders may be misplaced.');
    let clrMap = master ? master.clrMap : DEFAULT_CLRMAP;
    if (layout && layout.clrMapOvr) clrMap = layout.clrMapOvr;
    const ovr = parseClrMapOvr(child(sld, 'clrMapOvr')); if (ovr) clrMap = ovr;
    const cc = { theme: master ? master.theme : loadTheme(ctx, null), clrMap };
    const cSld = child(sld, 'cSld');
    const base = { ctx, cc, master, slideNum: index + 1, xf: IDENT, depth: 0 };
    const shapes = [];
    if (sld.attrs.showMasterSp == null || on(sld.attrs.showMasterSp)) {
      if (master && (!layout || layout.showMasterSp)) walk(ctx, master.spTree, Object.assign({}, base, { source: 'master', parents: [], skipPh: true, partPath: master.path }), shapes);
      if (layout) walk(ctx, layout.spTree, Object.assign({}, base, { source: 'layout', parents: master ? [master] : [], skipPh: true, partPath: layout.path }), shapes);
    }
    walk(ctx, child(cSld, 'spTree'), Object.assign({}, base, { source: 'slide', parents: [layout, master].filter(Boolean), skipPh: false, partPath: path }), shapes);
    return { index, number: index + 1, hidden: sld.attrs.show != null && !on(sld.attrs.show), name: (cSld && cSld.attrs.name) || '', layout: layout ? layout.name : '',
      background: backgroundOf(ctx, [{ cSld, path }, layout, master], cc), shapes, notes: notesOf(ctx, path) };
  }
  function readLayoutSlide(ctx, path, index) {
    const layout = loadLayout(ctx, path);
    if (!layout) throw new Error('layout missing or damaged');
    const master = layout.master;
    const cc = { theme: master ? master.theme : loadTheme(ctx, null), clrMap: layout.clrMapOvr || (master ? master.clrMap : DEFAULT_CLRMAP) };
    const base = { ctx, cc, master, slideNum: 0, xf: IDENT, depth: 0 };
    const shapes = [];
    if (master && layout.showMasterSp) walk(ctx, master.spTree, Object.assign({}, base, { source: 'master', parents: [], skipPh: true, partPath: master.path }), shapes);
    walk(ctx, layout.spTree, Object.assign({}, base, { source: 'layout', parents: master ? [master] : [], skipPh: false, partPath: path }), shapes);
    return { index, number: index + 1, hidden: false, name: layout.name, layout: layout.name, background: backgroundOf(ctx, [layout, master], cc), shapes, notes: '' };
  }
  function slideOrder(ctx, pres, presRels) {
    const lst = child(pres, 'sldIdLst');
    if (lst) return children(lst, 'sldId').map((s) => { const r = presRels.get(ridOf(s)); return r && !r.external ? r.target : null; });
    const paths = [];
    for (const r of presRels.values()) if (!r.external && /\/slide$/.test(r.type)) paths.push(r.target);
    const n = (p) => parseInt((/(\d+)\.xml$/.exec(p) || [0, 0])[1], 10);
    return paths.sort((a, b) => n(a) - n(b));
  }

  async function read(bytes, opts) {
    opts = opts || {};
    const O = BTO(), u8 = toU8(bytes);
    if (u8.length >= 4 && u8[0] === 0xD0 && u8[1] === 0xCF && u8[2] === 0x11 && u8[3] === 0xE0) {
      throw xerr('This is an old-style PowerPoint file (.ppt) or a password-protected presentation. Open it in PowerPoint and save it as an unprotected .pptx file.', 'PPT_BINARY');
    }
    if (!(u8.length >= 4 && u8[0] === 0x50 && u8[1] === 0x4B)) throw xerr('This file is not a PowerPoint presentation.', 'NOT_PPTX');
    const files = await O.unzip(u8);
    const ctx = { O, files, warnings: [], warnSet: new Set(), xml: new Map(), rels: new Map(), themes: new Map(), masters: new Map(), layouts: new Map(), charts: new Map(), tableStyles: null, shapeCount: 0 };
    const presPath = findPresentation(ctx);
    const pres = presPath ? findEl(loadXml(ctx, presPath), 'presentation', 2) : null;
    if (!pres) throw xerr('This file is not a PowerPoint presentation (no presentation part found).', 'NOT_PPTX');
    ctx.pres = { path: presPath, defaultTextStyle: lstLevels(child(pres, 'defaultTextStyle')) };
    const sz = child(pres, 'sldSz');
    const slideWidth = r2(emu(sz && sz.attrs.cx, 720)), slideHeight = r2(emu(sz && sz.attrs.cy, 540));
    const presRels = loadRels(ctx, presPath);
    const slides = [];
    slideOrder(ctx, pres, presRels).forEach((p, i) => {
      try {
        if (!p || !files.has(p)) throw new Error('missing part');
        slides.push(readSlide(ctx, p, i));
      } catch (e) {
        warn(ctx, 'Slide ' + (i + 1) + ' could not be read (' + (e && e.message ? e.message : 'error') + ').');
        slides.push({ index: i, number: i + 1, hidden: false, name: '', layout: '', background: { color: [1, 1, 1], image: null }, shapes: [], notes: '' });
      }
    });
    const out = { slideWidth, slideHeight, slides, warnings: ctx.warnings };
    if (opts.layouts) {
      out.layouts = [];
      for (const m of children(child(pres, 'sldMasterIdLst'), 'sldMasterId')) {
        const mr = presRels.get(ridOf(m));
        const master = mr ? loadMaster(ctx, mr.target) : null;
        if (!master) continue;
        const mrels = loadRels(ctx, master.path);
        for (const lid of children(child(master.root, 'sldLayoutIdLst'), 'sldLayoutId')) {
          const lr = mrels.get(ridOf(lid));
          if (!lr) continue;
          try { out.layouts.push(readLayoutSlide(ctx, lr.target, out.layouts.length)); } catch (e) { warn(ctx, 'A slide layout could not be read (' + e.message + ').'); }
        }
      }
    }
    return out;
  }

  // ---------- writer ----------
  const XH = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const NSD = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
  const RT = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
  const CTP = 'application/vnd.openxmlformats-officedocument.';
  const GRP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
  const CLRMAP = '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>';
  const FONTS3 = (mj) => '<a:latin typeface="+' + mj + '-lt"/><a:ea typeface="+' + mj + '-ea"/><a:cs typeface="+' + mj + '-cs"/>';
  const LVL = (n, marL, indent, sz, extra, mj) => '<a:lvl' + n + 'pPr marL="' + marL + '"' + (indent ? ' indent="' + indent + '"' : '') + ' algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1">' +
    (extra || '') + '<a:defRPr sz="' + sz + '" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill>' + FONTS3(mj || 'mn') + '</a:defRPr></a:lvl' + n + 'pPr>';
  const LEVELS = (sz) => { let s = ''; for (let i = 1; i <= 9; i++) s += LVL(i, (i - 1) * 457200, 0, sz); return s; };
  const BUL = '<a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:spcBef><a:spcPts val="1000"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="&#8226;"/>';
  const THEME_XML = XH + '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme"><a:themeElements><a:clrScheme name="Office">' +
    '<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>' +
    '<a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4>' +
    '<a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>' +
    '<a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri Light"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>' +
    '<a:fmtScheme name="Office"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"><a:tint val="50000"/></a:schemeClr></a:solidFill>' +
    '<a:solidFill><a:schemeClr val="phClr"><a:shade val="80000"/></a:schemeClr></a:solidFill></a:fillStyleLst><a:lnStyleLst>' +
    [6350, 12700, 19050].map((w) => '<a:ln w="' + w + '" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/><a:miter lim="800000"/></a:ln>').join('') +
    '</a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>' +
    '<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"><a:tint val="95000"/></a:schemeClr></a:solidFill><a:solidFill><a:schemeClr val="phClr"><a:shade val="90000"/></a:schemeClr></a:solidFill></a:bgFillStyleLst>' +
    '</a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>';
  function phSp(id, name, ph, x, y, cx, cy, anchor, text) {
    return '<p:sp><p:nvSpPr><p:cNvPr id="' + id + '" name="' + name + '"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr>' + ph + '</p:nvPr></p:nvSpPr>' +
      '<p:spPr><a:xfrm><a:off x="' + x + '" y="' + y + '"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
      '<p:txBody><a:bodyPr vert="horz" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0"' + (anchor ? ' anchor="' + anchor + '"' : '') + '><a:normAutofit/></a:bodyPr><a:lstStyle/>' +
      '<a:p><a:r><a:rPr lang="en-US"/><a:t>' + text + '</a:t></a:r><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>';
  }
  function masterXml(W, H) {
    const mx = Math.round(W * 0.0625), tw = Math.round(W * 0.875);
    return XH + '<p:sldMaster ' + NSD + '><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>' + GRP +
      phSp(2, 'Title Placeholder 1', '<p:ph type="title"/>', mx, Math.round(H * 0.05), tw, Math.round(H * 0.18), 'ctr', 'Click to edit Master title style') +
      phSp(3, 'Text Placeholder 2', '<p:ph type="body" idx="1"/>', mx, Math.round(H * 0.26), tw, Math.round(H * 0.64), null, 'Click to edit Master text styles') +
      '</p:spTree></p:cSld>' + CLRMAP + '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles>' +
      '<p:titleStyle>' + LVL(1, 0, 0, 4400, '<a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:spcBef><a:spcPct val="0"/></a:spcBef><a:buNone/>', 'mj') + '</p:titleStyle>' +
      '<p:bodyStyle>' + LVL(1, 228600, -228600, 2800, BUL) + LVL(2, 685800, -228600, 2400, BUL) + LVL(3, 1143000, -228600, 2000, BUL) + LVL(4, 1600200, -228600, 1800, BUL) + LVL(5, 2057400, -228600, 1800, BUL) + '</p:bodyStyle>' +
      '<p:otherStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr>' + LEVELS(1800) + '</p:otherStyle></p:txStyles></p:sldMaster>';
  }
  const LAYOUT_XML = XH + '<p:sldLayout ' + NSD + ' type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>' + GRP + '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>';
  const NOTES_MASTER_XML = XH + '<p:notesMaster ' + NSD + '><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>' + GRP +
    '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg" idx="2"/></p:nvPr></p:nvSpPr>' +
    '<p:spPr><a:xfrm><a:off x="685800" y="1143000"/><a:ext cx="5486400" cy="3086100"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln w="12700"><a:solidFill><a:prstClr val="black"/></a:solidFill></a:ln></p:spPr></p:sp>' +
    '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" sz="quarter" idx="3"/></p:nvPr></p:nvSpPr>' +
    '<p:spPr><a:xfrm><a:off x="685800" y="4400550"/><a:ext cx="5486400" cy="3600450"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
    '<p:txBody><a:bodyPr vert="horz" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0"/><a:lstStyle/><a:p><a:pPr lvl="0"/><a:r><a:rPr lang="en-US"/><a:t>Click to edit Master text styles</a:t></a:r></a:p></p:txBody></p:sp>' +
    '</p:spTree></p:cSld>' + CLRMAP + '<p:notesStyle>' + LEVELS(1200) + '</p:notesStyle></p:notesMaster>';
  const PRESPROPS_XML = XH + '<p:presentationPr ' + NSD + '/>';
  const VIEWPROPS_XML = XH + '<p:viewPr ' + NSD + '><p:gridSpacing cx="76200" cy="76200"/></p:viewPr>';
  const TABLESTYLES_XML = XH + '<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="' + MS2_ID + '"/>';
  const PRESETS = new Set(('rect roundRect snip1Rect snip2SameRect round1Rect round2SameRect ellipse triangle rtTriangle diamond parallelogram trapezoid pentagon hexagon ' +
    'heptagon octagon decagon dodecagon star4 star5 star6 star8 star10 star12 star16 star24 star32 rightArrow leftArrow upArrow downArrow leftRightArrow upDownArrow ' +
    'chevron homePlate plus donut noSmoking blockArc heart lightningBolt sun moon cloud arc bracketPair bracePair can cube bevel frame halfFrame corner ' +
    'diagStripe chord pie teardrop plaque smileyFace foldedCorner flowChartProcess flowChartDecision flowChartTerminator flowChartDocument wedgeRectCallout ' +
    'wedgeRoundRectCallout wedgeEllipseCallout cloudCallout line straightConnector1').split(' '));
  const MEDIA_EXT = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/gif': 'gif', 'image/bmp': 'bmp', 'image/tiff': 'tiff', 'image/svg+xml': 'svg', 'image/x-emf': 'emf', 'image/x-wmf': 'wmf', 'image/webp': 'webp' };
  const esc = (s) => BTO().esc(s);
  const E = (pt) => Math.round((+pt || 0) * EMU);
  function hex6(c) {
    if (c == null || c === false) return null;
    if (typeof c === 'string') { const h = c.replace(/^#/, ''); return /^[0-9a-fA-F]{6}$/.test(h) ? h.toUpperCase() : null; }
    if (Array.isArray(c) && c.length >= 3) {
      const big = c[0] > 1 || c[1] > 1 || c[2] > 1;
      return c.slice(0, 3).map((v) => Math.max(0, Math.min(255, Math.round(big ? +v || 0 : (+v || 0) * 255))).toString(16).padStart(2, '0')).join('').toUpperCase();
    }
    return null;
  }
  function fillXml(c) { const h = hex6(c); return h ? '<a:solidFill><a:srgbClr val="' + h + '"/></a:solidFill>' : '<a:noFill/>'; }
  function lineXml(l) {
    if (!l) return '';
    const h = hex6(l.color || [0, 0, 0]);
    const dash = /^(solid|dot|dash|lgDash|dashDot|lgDashDot|lgDashDotDot|sysDash|sysDot|sysDashDot|sysDashDotDot)$/.test(l.dash || '') ? l.dash : null;
    return '<a:ln w="' + Math.max(0, Math.min(20116800, E(l.width != null ? l.width : 1))) + '"><a:solidFill><a:srgbClr val="' + (h || '000000') + '"/></a:solidFill>' + (dash ? '<a:prstDash val="' + dash + '"/>' : '') + '</a:ln>';
  }
  function xfrmXml(x, y, w, h, rot, fh, fv) {
    return '<a:xfrm' + (rot ? ' rot="' + Math.round(((+rot % 360) + 360) % 360 * 60000) + '"' : '') + (fh ? ' flipH="1"' : '') + (fv ? ' flipV="1"' : '') + '><a:off x="' + E(x) + '" y="' + E(y) + '"/><a:ext cx="' + Math.max(0, E(w)) + '" cy="' + Math.max(0, E(h)) + '"/></a:xfrm>';
  }
  function runXml(r, addRel) {
    const size = +r.size > 0 ? Math.round(Math.max(1, Math.min(4000, +r.size)) * 100) : 0;
    const base = Number(r.baseline) || 0;
    let a = '<a:rPr lang="en-US"' + (size ? ' sz="' + size + '"' : '') + (r.bold ? ' b="1"' : '') + (r.italic ? ' i="1"' : '') + (r.underline ? ' u="sng"' : '') +
      (r.strike ? ' strike="sngStrike"' : '') + (base ? ' baseline="' + Math.round(Math.max(-1, Math.min(1, base)) * 100000) + '"' : '') + ' dirty="0"';
    const col = hex6(r.color);
    let inner = col ? '<a:solidFill><a:srgbClr val="' + col + '"/></a:solidFill>' : '';
    if (r.font) inner += '<a:latin typeface="' + esc(r.font) + '"/><a:ea typeface="' + esc(r.font) + '"/><a:cs typeface="' + esc(r.font) + '"/>';
    if (r.link && /^(https?:|mailto:)/i.test(String(r.link))) inner += '<a:hlinkClick r:id="' + addRel(RT + 'hyperlink', String(r.link), true) + '"/>';
    a += inner ? '>' + inner + '</a:rPr>' : '/>';
    const lines = String(r.text == null ? '' : r.text).replace(/\r\n?/g, '\n').replace(/\v/g, '\n').split('\n');
    return lines.map((t, i) => (i ? '<a:br>' + a + '</a:br>' : '') + (t ? '<a:r>' + a + '<a:t>' + esc(t) + '</a:t></a:r>' : '')).join('');
  }
  function paraXml(p, addRel) {
    p = p || {};
    const runs = Array.isArray(p.runs) ? p.runs : [{ text: p.text, size: p.size, bold: p.bold, italic: p.italic, underline: p.underline, strike: p.strike, color: p.color, font: p.font, link: p.link, baseline: p.baseline }];
    const algn = { left: 'l', center: 'ctr', centre: 'ctr', right: 'r', justify: 'just' }[p.align];
    const lvl = Math.max(0, Math.min(8, parseInt(p.level, 10) || 0));
    let pPr = '';
    const kids = [];
    if (+p.lineSpacing > 0) kids.push('<a:lnSpc><a:spcPct val="' + Math.min(13200000, Math.round(+p.lineSpacing * 100000)) + '"/></a:lnSpc>');
    if (+p.spaceBefore > 0) kids.push('<a:spcBef><a:spcPts val="' + Math.min(158400, Math.round(+p.spaceBefore * 100)) + '"/></a:spcBef>');
    if (+p.spaceAfter > 0) kids.push('<a:spcAft><a:spcPts val="' + Math.min(158400, Math.round(+p.spaceAfter * 100)) + '"/></a:spcAft>');
    let ind = '';
    if (p.bullet) {
      ind = ' marL="' + (285750 + lvl * 457200) + '" indent="-285750"';
      if (p.bullet === 'number' || p.bullet === 'numbered') kids.push('<a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"/>');
      else kids.push('<a:buFont typeface="Arial"/><a:buChar char="' + esc(typeof p.bullet === 'string' && p.bullet.length <= 2 ? p.bullet : '\u2022') + '"/>');
    }
    if (algn || lvl || ind || kids.length) pPr = '<a:pPr' + ind + (lvl ? ' lvl="' + lvl + '"' : '') + (algn ? ' algn="' + algn + '"' : '') + (kids.length ? '>' + kids.join('') + '</a:pPr>' : '/>');
    const body = runs.map((r) => runXml(r || {}, addRel)).join('');
    const sz = runs[0] && +runs[0].size > 0 ? Math.round(Math.max(1, Math.min(4000, +runs[0].size)) * 100) : 0;
    return '<a:p>' + pPr + body + '<a:endParaRPr lang="en-US"' + (sz ? ' sz="' + sz + '"' : '') + ' dirty="0"/></a:p>';
  }
  function txBodyXml(paragraphs, opts, addRel) {
    opts = opts || {};
    const anchor = { t: 't', top: 't', ctr: 'ctr', middle: 'ctr', center: 'ctr', b: 'b', bottom: 'b' }[opts.anchor] || 't';
    const ins = opts.insets || {};
    const insv = (v, d) => (v != null && isFinite(+v) ? Math.max(0, E(v)) : d);
    const fit = opts.autofit === 'shrink' ? '<a:normAutofit/>' : opts.autofit === 'resize' ? '<a:spAutoFit/>' : '<a:noAutofit/>';
    const ps = Array.isArray(paragraphs) && paragraphs.length ? paragraphs : [{ text: '' }];
    return '<p:txBody><a:bodyPr wrap="' + (opts.wrap === false ? 'none' : 'square') + '" lIns="' + insv(ins.l, 91440) + '" tIns="' + insv(ins.t, 45720) + '" rIns="' + insv(ins.r, 91440) + '" bIns="' + insv(ins.b, 45720) + '" rtlCol="0" anchor="' + anchor + '">' +
      fit + '</a:bodyPr><a:lstStyle/>' + ps.map((p) => paraXml(p, addRel)).join('') + '</p:txBody>';
  }
  function textShapeXml(t, id, addRel) {
    return '<p:sp><p:nvSpPr><p:cNvPr id="' + id + '" name="TextBox ' + (id - 1) + '"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>' +
      xfrmXml(t.x, t.y, t.w, t.h, t.rot) + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>' + fillXml(t.fill) + lineXml(t.line) + '</p:spPr>' +
      txBodyXml(t.paragraphs, t, addRel) + '</p:sp>';
  }
  function shapeXml(s, id, addRel) {
    let geom = PRESETS.has(s.geometry) ? s.geometry : 'rect';
    if (geom === 'line' || geom === 'straightConnector1' || s.x1 != null) {
      const x1 = s.x1 != null ? +s.x1 : +s.x || 0, y1 = s.y1 != null ? +s.y1 : +s.y || 0;
      const x2 = s.x2 != null ? +s.x2 : x1 + (+s.w || 0), y2 = s.y2 != null ? +s.y2 : y1 + (+s.h || 0);
      return '<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="' + id + '" name="Connector ' + (id - 1) + '"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>' +
        xfrmXml(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1), 0, x2 < x1, y2 < y1) +
        '<a:prstGeom prst="line"><a:avLst/></a:prstGeom>' + lineXml(s.line || { color: [0, 0, 0], width: 1 }) + '</p:spPr></p:cxnSp>';
    }
    return '<p:sp><p:nvSpPr><p:cNvPr id="' + id + '" name="Shape ' + (id - 1) + '"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>' +
      xfrmXml(s.x, s.y, s.w, s.h, s.rot, s.flipH, s.flipV) + '<a:prstGeom prst="' + geom + '"><a:avLst/></a:prstGeom>' + fillXml(s.fill) + lineXml(s.line) + '</p:spPr>' +
      (Array.isArray(s.paragraphs) && s.paragraphs.length ? txBodyXml(s.paragraphs, Object.assign({ anchor: 'ctr' }, s), addRel) : '') + '</p:sp>';
  }
  function picXml(img, id, rid) {
    const c = img.crop;
    const crop = c && (c.l || c.t || c.r || c.b) ? '<a:srcRect' + ['l', 't', 'r', 'b'].map((k) => (+c[k] ? ' ' + k + '="' + Math.round(+c[k] * 100000) + '"' : '')).join('') + '/>' : '';
    return '<p:pic><p:nvPicPr><p:cNvPr id="' + id + '" name="Picture ' + (id - 1) + '"' + (img.alt ? ' descr="' + esc(img.alt) + '"' : '') + '/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>' +
      '<p:blipFill><a:blip r:embed="' + rid + '"/>' + crop + '<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>' + xfrmXml(img.x, img.y, img.w, img.h, img.rot) +
      '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>';
  }
  function relsXml(list) {
    return XH + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      list.map((r) => '<Relationship Id="' + r[0] + '" Type="' + r[1] + '" Target="' + esc(r[2]) + '"' + (r[3] ? ' TargetMode="External"' : '') + '/>').join('') + '</Relationships>';
  }
  function slideSize(v, d) { const n = +v > 0 ? +v : d; return Math.max(914400, Math.min(51206400, Math.round(n * EMU))); }

  async function write(model) {
    const O = BTO();
    model = model || {};
    const W = slideSize(model.slideWidth, 960), H = slideSize(model.slideHeight, 540);
    const slides = Array.isArray(model.slides) ? model.slides : [];
    const out = [], media = new Map(), exts = new Set(), noteSlides = [];
    let mediaCount = 0;
    const hasNotes = slides.some((s) => s && s.notes != null && String(s.notes).trim() !== '');
    slides.forEach((s0, i) => {
      const s = s0 || {}, n = i + 1;
      const rels = [['rId1', RT + 'slideLayout', '../slideLayouts/slideLayout1.xml']];
      const addRel = (type, target, external) => { const id = 'rId' + (rels.length + 1); rels.push([id, type, target, !!external]); return id; };
      const body = []; let id = 2;
      for (const img of Array.isArray(s.images) ? s.images : []) {
        if (!img || !img.bytes) continue;
        const bytes = toU8(img.bytes);
        let mime = img.mime || O.mime(bytes);
        if (mime === 'image/jpg') mime = 'image/jpeg';
        const ext = MEDIA_EXT[mime] || MEDIA_EXT[O.mime(bytes)];
        if (!ext) continue;
        let name = media.get(img.bytes);
        if (!name) { name = 'image' + (++mediaCount) + '.' + ext; media.set(img.bytes, name); out.push({ name: 'ppt/media/' + name, data: bytes }); exts.add(ext); }
        body.push(picXml(img, id++, addRel(RT + 'image', '../media/' + name)));
      }
      for (const sh of Array.isArray(s.shapes) ? s.shapes : []) if (sh) body.push(shapeXml(sh, id++, addRel));
      for (const t of Array.isArray(s.texts) ? s.texts : []) if (t) body.push(textShapeXml(t, id++, addRel));
      const bg = hex6(s.background);
      if (hasNotes && s.notes != null && String(s.notes).trim() !== '') {
        const k = noteSlides.length + 1;
        noteSlides.push({ k, slide: n, text: String(s.notes) });
        addRel(RT + 'notesSlide', '../notesSlides/notesSlide' + k + '.xml');
      }
      out.push({ name: 'ppt/slides/slide' + n + '.xml', data: XH + '<p:sld ' + NSD + (s.hidden ? ' show="0"' : '') + '><p:cSld>' +
        (bg ? '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="' + bg + '"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>' : '') +
        '<p:spTree>' + GRP + body.join('') + '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>' });
      out.push({ name: 'ppt/slides/_rels/slide' + n + '.xml.rels', data: relsXml(rels) });
    });
    for (const ns of noteSlides) {
      const paras = ns.text.replace(/\r\n?/g, '\n').split('\n').map((t) => '<a:p>' + (t ? '<a:r><a:rPr lang="en-US" dirty="0"/><a:t>' + esc(t) + '</a:t></a:r>' : '') + '<a:endParaRPr lang="en-US" dirty="0"/></a:p>').join('');
      out.push({ name: 'ppt/notesSlides/notesSlide' + ns.k + '.xml', data: XH + '<p:notes ' + NSD + '><p:cSld><p:spTree>' + GRP +
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>' +
        '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/>' +
        '<p:txBody><a:bodyPr/><a:lstStyle/>' + paras + '</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>' });
      out.push({ name: 'ppt/notesSlides/_rels/notesSlide' + ns.k + '.xml.rels', data: relsXml([['rId1', RT + 'notesMaster', '../notesMasters/notesMaster1.xml'], ['rId2', RT + 'slide', '../slides/slide' + ns.slide + '.xml']]) });
    }
    const presRels = [['rId1', RT + 'slideMaster', 'slideMasters/slideMaster1.xml']];
    slides.forEach((s, i) => presRels.push(['rId' + (i + 2), RT + 'slide', 'slides/slide' + (i + 1) + '.xml']));
    let k = slides.length + 2;
    const notesRid = noteSlides.length ? 'rId' + k++ : null;
    if (notesRid) presRels.push([notesRid, RT + 'notesMaster', 'notesMasters/notesMaster1.xml']);
    presRels.push(['rId' + k++, RT + 'presProps', 'presProps.xml'], ['rId' + k++, RT + 'viewProps', 'viewProps.xml'], ['rId' + k++, RT + 'theme', 'theme/theme1.xml'], ['rId' + k++, RT + 'tableStyles', 'tableStyles.xml']);
    const pres = XH + '<p:presentation ' + NSD + ' saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>' +
      (notesRid ? '<p:notesMasterIdLst><p:notesMasterId r:id="' + notesRid + '"/></p:notesMasterIdLst>' : '') +
      (slides.length ? '<p:sldIdLst>' + slides.map((s, i) => '<p:sldId id="' + (256 + i) + '" r:id="rId' + (i + 2) + '"/>').join('') + '</p:sldIdLst>' : '') +
      '<p:sldSz cx="' + W + '" cy="' + H + '"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr>' + LEVELS(1800) + '</p:defaultTextStyle></p:presentation>';
    const ct = [XH + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'];
    const EXT_MIME = { png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', tiff: 'image/tiff', svg: 'image/svg+xml', emf: 'image/x-emf', wmf: 'image/x-wmf', webp: 'image/webp' };
    for (const e of exts) ct.push('<Default Extension="' + e + '" ContentType="' + EXT_MIME[e] + '"/>');
    const ov = (part, type) => ct.push('<Override PartName="' + part + '" ContentType="' + type + '"/>');
    ov('/ppt/presentation.xml', CTP + 'presentationml.presentation.main+xml');
    ov('/ppt/slideMasters/slideMaster1.xml', CTP + 'presentationml.slideMaster+xml');
    ov('/ppt/slideLayouts/slideLayout1.xml', CTP + 'presentationml.slideLayout+xml');
    slides.forEach((s, i) => ov('/ppt/slides/slide' + (i + 1) + '.xml', CTP + 'presentationml.slide+xml'));
    if (noteSlides.length) { ov('/ppt/notesMasters/notesMaster1.xml', CTP + 'presentationml.notesMaster+xml'); ov('/ppt/theme/theme2.xml', CTP + 'theme+xml'); }
    for (const ns of noteSlides) ov('/ppt/notesSlides/notesSlide' + ns.k + '.xml', CTP + 'presentationml.notesSlide+xml');
    ov('/ppt/theme/theme1.xml', CTP + 'theme+xml');
    ov('/ppt/presProps.xml', CTP + 'presentationml.presProps+xml');
    ov('/ppt/viewProps.xml', CTP + 'presentationml.viewProps+xml');
    ov('/ppt/tableStyles.xml', CTP + 'presentationml.tableStyles+xml');
    ov('/docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml');
    ov('/docProps/app.xml', CTP + 'extended-properties+xml');
    ct.push('</Types>');
    const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const files = [
      { name: '[Content_Types].xml', data: ct.join('') },
      { name: '_rels/.rels', data: relsXml([['rId1', RT + 'officeDocument', 'ppt/presentation.xml'], ['rId2', 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', 'docProps/core.xml'], ['rId3', RT + 'extended-properties', 'docProps/app.xml']]) },
      { name: 'docProps/core.xml', data: XH + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
        (model.title ? '<dc:title>' + esc(model.title) + '</dc:title>' : '') + '<dc:creator>BlueTEXT.in</dc:creator><cp:revision>1</cp:revision><dcterms:created xsi:type="dcterms:W3CDTF">' + now + '</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">' + now + '</dcterms:modified></cp:coreProperties>' },
      { name: 'docProps/app.xml', data: XH + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>BlueTEXT.in</Application><PresentationFormat>Custom</PresentationFormat><Slides>' + slides.length + '</Slides><Notes>' + noteSlides.length + '</Notes><HiddenSlides>' + slides.filter((s) => s && s.hidden).length + '</HiddenSlides></Properties>' },
      { name: 'ppt/presentation.xml', data: pres },
      { name: 'ppt/_rels/presentation.xml.rels', data: relsXml(presRels) },
      { name: 'ppt/slideMasters/slideMaster1.xml', data: masterXml(W, H) },
      { name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels', data: relsXml([['rId1', RT + 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', RT + 'theme', '../theme/theme1.xml']]) },
      { name: 'ppt/slideLayouts/slideLayout1.xml', data: LAYOUT_XML },
      { name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', data: relsXml([['rId1', RT + 'slideMaster', '../slideMasters/slideMaster1.xml']]) },
      { name: 'ppt/theme/theme1.xml', data: THEME_XML },
      { name: 'ppt/presProps.xml', data: PRESPROPS_XML },
      { name: 'ppt/viewProps.xml', data: VIEWPROPS_XML },
      { name: 'ppt/tableStyles.xml', data: TABLESTYLES_XML },
    ];
    if (noteSlides.length) {
      files.push({ name: 'ppt/notesMasters/notesMaster1.xml', data: NOTES_MASTER_XML },
        { name: 'ppt/notesMasters/_rels/notesMaster1.xml.rels', data: relsXml([['rId1', RT + 'theme', '../theme/theme2.xml']]) },
        { name: 'ppt/theme/theme2.xml', data: THEME_XML });
    }
    return O.zip(files.concat(out), { compress: true });
  }

  const BTPptx = { read, write, _internal: { evalFmla, customPath, autoNumText, groupXf, boxOf, IDENT, presetRgb } };
  if (typeof module !== 'undefined' && module.exports) module.exports = BTPptx;
  if (root) root.BTPptx = BTPptx;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
