'use strict';
// Recording mock of the Canvas 2D API used by the pdf-render.js tests (Node has no canvas).
// Path points are recorded in DEVICE space (transformed by the current matrix when added, like a real canvas).
const ap = (t, x, y) => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]];

class MockPath {
  constructor() { this.cmds = []; }
  moveTo(x, y) { this.cmds.push(['M', x, y]); }
  lineTo(x, y) { this.cmds.push(['L', x, y]); }
  bezierCurveTo(a, b, c, d, e, f) { this.cmds.push(['C', a, b, c, d, e, f]); }
  quadraticCurveTo(a, b, c, d) { this.cmds.push(['Q', a, b, c, d]); }
  closePath() { this.cmds.push(['Z']); }
  rect(x, y, w, h) { this.cmds.push(['M', x, y], ['L', x + w, y], ['L', x + w, y + h], ['L', x, y + h], ['Z']); }
  addPath(p, m) {
    const t = m ? [m.a, m.b, m.c, m.d, m.e, m.f] : [1, 0, 0, 1, 0, 0];
    for (const c of p.cmds) {
      const o = [c[0]];
      for (let i = 1; i < c.length; i += 2) o.push(...ap(t, c[i], c[i + 1]));
      this.cmds.push(o);
    }
  }
  points(t) { const pts = []; for (const c of this.cmds) for (let i = 1; i < c.length; i += 2) pts.push(ap(t, c[i], c[i + 1])); return pts; }
}

function bbox(pts) {
  if (!pts.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return [x0, y0, x1, y1];
}

class MockCtx {
  constructor(canvas) {
    this.canvas = canvas; this.log = []; this.t = [1, 0, 0, 1, 0, 0]; this.stack = []; this.cur = [];
    this.fillStyle = '#000000'; this.strokeStyle = '#000000'; this.globalAlpha = 1; this.globalCompositeOperation = 'source-over';
    this.lineWidth = 1; this.lineCap = 'butt'; this.lineJoin = 'miter'; this.miterLimit = 10; this.lineDashOffset = 0; this.dash = [];
    this.font = '10px sans-serif'; this.textAlign = 'start'; this.textBaseline = 'alphabetic'; this.imageSmoothingEnabled = true; this.imageSmoothingQuality = 'low';
    this.depth = 0;
  }
  setTransform(a, b, c, d, e, f) { if (a && typeof a === 'object') ({ a, b, c, d, e, f } = a); this.t = [a, b, c, d, e, f]; }
  getTransform() { const t = this.t; return { a: t[0], b: t[1], c: t[2], d: t[3], e: t[4], f: t[5] }; }
  save() {
    this.stack.push({ t: this.t, fillStyle: this.fillStyle, strokeStyle: this.strokeStyle, globalAlpha: this.globalAlpha, globalCompositeOperation: this.globalCompositeOperation,
      lineWidth: this.lineWidth, font: this.font, dash: this.dash, depth: this.depth });
    this.log.push(['save']);
  }
  restore() { const s = this.stack.pop(); if (s) Object.assign(this, s); this.log.push(['restore']); }
  beginPath() { this.cur = []; }
  moveTo(x, y) { this.cur.push(['M', ...ap(this.t, x, y)]); }
  lineTo(x, y) { this.cur.push(['L', ...ap(this.t, x, y)]); }
  bezierCurveTo(a, b, c, d, e, f) { this.cur.push(['C', ...ap(this.t, a, b), ...ap(this.t, c, d), ...ap(this.t, e, f)]); }
  quadraticCurveTo(a, b, c, d) { this.cur.push(['Q', ...ap(this.t, a, b), ...ap(this.t, c, d)]); }
  closePath() { this.cur.push(['Z']); }
  rect(x, y, w, h) { this.moveTo(x, y); this.lineTo(x + w, y); this.lineTo(x + w, y + h); this.lineTo(x, y + h); this.closePath(); }
  _pts(p) {
    if (p instanceof MockPath) return p.points(this.t);
    const pts = []; for (const c of this.cur) for (let i = 1; i < c.length; i += 2) pts.push([c[i], c[i + 1]]); return pts;
  }
  fill(a, b) {
    const p = a instanceof MockPath ? a : null, rule = typeof a === 'string' ? a : (b || 'nonzero');
    this.log.push({ op: 'fill', rule, box: bbox(this._pts(p)), style: this.fillStyle, alpha: this.globalAlpha, blend: this.globalCompositeOperation, t: this.t.slice(), path: p ? null : this.cur.slice() });
  }
  stroke(p) {
    this.log.push({ op: 'stroke', box: bbox(this._pts(p instanceof MockPath ? p : null)), style: this.strokeStyle, lineWidth: this.lineWidth, dash: this.dash.slice(),
      dashOffset: this.lineDashOffset, cap: this.lineCap, join: this.lineJoin, t: this.t.slice(), alpha: this.globalAlpha });
  }
  clip(a, b) {
    const p = a instanceof MockPath ? a : null, rule = typeof a === 'string' ? a : (b || 'nonzero');
    this.depth++;
    this.log.push({ op: 'clip', rule, box: bbox(this._pts(p)) });
  }
  fillRect(x, y, w, h) { this.log.push({ op: 'fillRect', box: bbox([ap(this.t, x, y), ap(this.t, x + w, y), ap(this.t, x, y + h), ap(this.t, x + w, y + h)]), style: this.fillStyle, t: this.t.slice() }); }
  clearRect() { this.log.push({ op: 'clearRect' }); }
  fillText(s, x, y) { this.log.push({ op: 'fillText', text: s, at: ap(this.t, x, y), t: this.t.slice(), font: this.font, style: this.fillStyle, alpha: this.globalAlpha }); }
  strokeText(s, x, y) { this.log.push({ op: 'strokeText', text: s, at: ap(this.t, x, y), t: this.t.slice() }); }
  measureText(s) { return { width: s.length * 55 }; }
  drawImage(img, ...a) { this.log.push({ op: 'drawImage', img, t: this.t.slice(), args: a, alpha: this.globalAlpha, smooth: this.imageSmoothingEnabled, blend: this.globalCompositeOperation }); }
  setLineDash(d) { this.dash = Array.from(d); }
  getLineDash() { return this.dash.slice(); }
  createLinearGradient(...args) { return { kind: 'linear', args, stops: [], addColorStop(o, c) { this.stops.push([o, c]); } }; }
  createRadialGradient(...args) { return { kind: 'radial', args, stops: [], addColorStop(o, c) { this.stops.push([o, c]); } }; }
  createPattern(img, rep) { return { kind: 'pattern', img, rep, m: null, setTransform(m) { this.m = m; } }; }
  createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; }
  putImageData(id, x, y) { this.canvas.imageData = id; this.log.push({ op: 'putImageData', w: id.width, h: id.height, x: x || 0, y: y || 0 }); }
  getImageData(x, y, w, h) { this.log.push({ op: 'getImageData', box: [x, y, x + w, y + h] }); return { width: w, height: h, data: new Uint8ClampedArray(Math.max(0, w * h * 4)) }; }
}

class MockCanvas {
  constructor(w, h) { this.width = w || 1; this.height = h || 1; this.ctx = null; }
  getContext() { return this.ctx || (this.ctx = new MockCtx(this)); }
}

module.exports = { MockCanvas, MockCtx, MockPath, bbox };
