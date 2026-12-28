const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const window = {};
new Function('window', fs.readFileSync(path.join(__dirname, '../assets/js/utils-engine.js'), 'utf8'))(window);
const UE = window.UtilsEngine;

test('luhnCheck and luhnCheckDigit against published examples', () => {
  assert.equal(UE.luhnCheck('4111 1111 1111 1111'), true);   // the page's default test card
  assert.equal(UE.luhnCheck('4111-1111-1111-1112'), false);
  assert.equal(UE.luhnCheck('4532715367812'), false);          // the old default, which showed FAIL on load
  assert.equal(UE.luhnCheck('79927398713'), true);             // classic Luhn example
  assert.equal(UE.luhnCheck('79927398710'), false);
  assert.equal(UE.luhnCheck('490154203237518'), true);         // IMEI example
  assert.equal(UE.luhnCheck('378282246310005'), true);         // Amex test number
  assert.equal(UE.luhnCheck(''), false);
  assert.equal(UE.luhnCheck('7'), false);
  assert.equal(UE.luhnSum('4111 1111 1111 1111'), 30);
  assert.equal(UE.luhnSum('79927398713'), 70);
  assert.equal(UE.luhnCheckDigit('7992739871'), 3);
  assert.equal(UE.luhnCheckDigit('49015420323751'), 8);
  assert.equal(UE.luhnCheckDigit('411111111111111'), 1);
  assert.equal(UE.luhnCheckDigit(''), -1);
  for (const partial of ['1', '12345', '4000056655665', '601100099013942']) {
    assert.ok(UE.luhnCheck(partial + UE.luhnCheckDigit(partial)), partial);
  }
});

test('card network guess from the first digits', () => {
  const net = (n) => (UE.cardNetwork(n) || { name: '' }).name;
  assert.equal(net('4111111111111111'), 'Visa');
  assert.equal(net('5500000000000004'), 'Mastercard');
  assert.equal(net('2221000000000009'), 'Mastercard');
  assert.equal(net('378282246310005'), 'American Express');
  assert.equal(net('6011111111111117'), 'Discover');
  assert.equal(net('6500000000000002'), 'Discover');
  assert.equal(net('6521500000000000'), 'RuPay');
  assert.equal(net('5085000000000000'), 'RuPay');
  assert.equal(net('6069850000000000'), 'RuPay');
  assert.equal(net('3530111333300000'), 'JCB');
  assert.equal(net('30569309025904'), 'Diners Club');
  assert.equal(net('6200000000000005'), 'UnionPay');
  assert.equal(net('2200000000000004'), 'Mir');
  assert.equal(net('1234567890'), '');
});

test('describeNumber gives plain-English results', () => {
  let d = UE.describeNumber('4111 1111 1111 1111');
  assert.equal(d.valid, true);
  assert.equal(d.network, 'Visa');
  assert.equal(d.sum, 30);
  assert.match(d.summary, /^Valid/);
  assert.ok(d.details.some((s) => /does not show that the card exists/.test(s)));
  d = UE.describeNumber('4111 1111 1111 1112');
  assert.equal(d.valid, false);
  assert.match(d.summary, /^Not valid/);
  assert.equal(d.checkDigit, 1);
  assert.match(d.details[0], /should be 1, not 2/);
  d = UE.describeNumber('490154203237518');
  assert.equal(d.valid, true);
  assert.equal(d.kind, 'imei');
  d = UE.describeNumber('411111111111111');            // a Visa prefix with 15 digits
  assert.equal(d.kind, 'imei');
  assert.ok(d.details.some((s) => /starts like a Visa card, but Visa numbers have 13, 16 or 19 digits, and this one has 15/.test(s)));
  d = UE.describeNumber('41111111111111');             // a Visa prefix with 14 digits
  assert.equal(d.network, 'Visa');
  assert.match(d.details[1], /^Starts like a Visa card number, but/);
  assert.match(UE.describeNumber('').summary, /Type or paste/);
  assert.match(UE.describeNumber('5').summary, /Too short/);
});

function image(width, height, colorAt) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = colorAt(x, y);
      data.set([r, g, b, a], (y * width + x) * 4);
    }
  }
  return data;
}

test('extractPalette finds dominant colours and ranks them by area', () => {
  const p = UE.extractPalette(image(10, 10, (x) => (x < 7 ? [255, 0, 0] : [0, 0, 255])), 2);
  assert.deepEqual(p.map((c) => c.hex), ['#ff0000', '#0000ff']);
  assert.equal(p[0].share, 0.7);
  assert.equal(p[1].share, 0.3);
});

test('extractPalette samples the whole image, not one edge', () => {
  // The old tool read only the left edge: a half-white, half-black image gave only white.
  const halves = UE.extractPalette(image(60, 60, (x) => (x < 30 ? [255, 255, 255] : [0, 0, 0])), 2);
  assert.deepEqual(halves.map((c) => c.hex).sort(), ['#000000', '#ffffff']);
  assert.deepEqual(halves.map((c) => c.share), [0.5, 0.5]);
  const quads = UE.extractPalette(image(40, 40, (x, y) => (y < 20 ? (x < 20 ? [230, 30, 30] : [30, 160, 60]) : (x < 20 ? [40, 60, 200] : [250, 210, 40]))), 4);
  assert.deepEqual(quads.map((c) => c.hex).sort(), ['#1ea03c', '#283cc8', '#e61e1e', '#fad228']);
  quads.forEach((c) => assert.equal(c.share, 0.25));
});

test('extractPalette edge cases: few colours, transparency, noise', () => {
  const two = UE.extractPalette(image(8, 8, (x) => (x % 2 ? [10, 20, 30] : [200, 100, 50])), 6);
  assert.equal(two.length, 2, 'never invents colours that are not there');
  assert.deepEqual(UE.extractPalette(image(4, 4, () => [255, 0, 0, 0]), 4), [], 'transparent pixels are skipped');
  const withAlpha = UE.extractPalette(image(10, 1, (x) => (x < 5 ? [0, 255, 0, 255] : [255, 0, 0, 10])), 3);
  assert.deepEqual(withAlpha.map((c) => c.hex), ['#00ff00']);
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const noise = image(64, 64, () => [rnd() * 255, rnd() * 255, rnd() * 255]);
  const a = UE.extractPalette(noise, 8), b = UE.extractPalette(noise, 8);
  assert.equal(a.length, 8);
  assert.deepEqual(a, b, 'same image, same palette');
  assert.ok(Math.abs(a.reduce((s, c) => s + c.share, 0) - 1) < 1e-9);
  for (let i = 1; i < a.length; i++) assert.ok(a[i - 1].count >= a[i].count, 'sorted by area');
});

test('colour helpers', () => {
  assert.equal(UE.rgbToHex(255, 136, 0), '#ff8800');
  assert.equal(UE.rgbToHex(-5, 300, 15.6), '#00ff10');
  assert.equal(UE.textColorFor(255, 255, 255), '#000000');
  assert.equal(UE.textColorFor(0, 0, 0), '#ffffff');
  const white = UE.rgbToLab(255, 255, 255);
  assert.ok(Math.abs(white[0] - 100) < 0.01 && Math.abs(white[1]) < 0.01 && Math.abs(white[2]) < 0.01);
  assert.deepEqual(UE.rgbToLab(0, 0, 0).map((v) => Math.round(v * 1000) / 1000), [0, 0, 0]);
});

test('bubble level: the bubble floats to the higher side', () => {
  const flat = UE.levelReading(0, 0, 0);
  assert.deepEqual([flat.lr, flat.fb, flat.dx, flat.dy, flat.level], [0, 0, 0, 0, true]);
  // Right edge lowered (gamma > 0): the left side is higher, so the bubble moves left.
  let r = UE.levelReading(0, 5, 0);
  assert.equal(r.lr, 5);
  assert.ok(r.dx < 0 && r.dy === 0);
  // Top edge raised (beta > 0): the bubble moves up the screen (CSS y decreases).
  r = UE.levelReading(5, 0, 0);
  assert.equal(r.fb, 5);
  assert.ok(r.dy < 0 && r.dx === 0);
  // Landscape (screen turned 90 degrees): the device's top edge is now on the left of the screen.
  r = UE.levelReading(5, 0, 90);
  assert.ok(r.dx < 0 && Math.abs(r.dy) < 1e-12);
  assert.ok(r.lr > 0, 'right side of the screen is lower');
  r = UE.levelReading(5, 0, 270);
  assert.ok(r.dx > 0 && Math.abs(r.dy) < 1e-12);
  // Upside down: directions flip.
  r = UE.levelReading(0, 5, 180);
  assert.ok(r.dx > 0);
  // The bubble stays inside the vial, and the level tolerance is half a degree.
  r = UE.levelReading(30, 40, 0);
  assert.ok(Math.abs(Math.hypot(r.dx, r.dy) - 1) < 1e-12);
  assert.equal(UE.levelReading(0.3, -0.4, 0).level, true);
  assert.equal(UE.levelReading(0.6, 0, 0).level, false);
  assert.equal(UE.levelReading(80, 0, 0).flat, false);
  assert.equal(UE.levelReading(null, 0, 0), null);
});
