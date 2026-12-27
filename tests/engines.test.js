const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

function load(file) {
  const window = {};
  new Function('window', fs.readFileSync(path.join(__dirname, '../assets/js', file), 'utf8'))(window);
  return window;
}
const { OfficeEngine } = load('office-engine.js');
const { MediaEngine } = load('media-engine.js');

test('OfficeEngine.diffText', () => {
  assert.deepEqual(OfficeEngine.diffText('abc', 'abc'), { added: 0, removed: 0, same: true });
  assert.deepEqual(OfficeEngine.diffText('abc', 'abcdef'), { added: 3, removed: 0, same: false });
  assert.deepEqual(OfficeEngine.diffText('abcdef', 'ab'), { added: 0, removed: 4, same: false });
  assert.deepEqual(OfficeEngine.diffText('abc', 'xyz'), { added: 0, removed: 0, same: false });
  assert.deepEqual(OfficeEngine.diffText('', ''), { added: 0, removed: 0, same: true });
});

function fakeCtx(sampleRate) {
  return { sampleRate, createBuffer: (channels, length, rate) => ({ channels, length, rate }) };
}

test('MediaEngine.createSilenceBuffer', () => {
  assert.deepEqual(MediaEngine.createSilenceBuffer(fakeCtx(44100), 1), { channels: 1, length: 44100, rate: 44100 });
  assert.equal(MediaEngine.createSilenceBuffer(fakeCtx(48000), 0.00001).length, 1); // ceil(0.48)
  assert.equal(MediaEngine.createSilenceBuffer(fakeCtx(44100), 0.5).length, 22050);
  assert.equal(MediaEngine.createSilenceBuffer(fakeCtx(44100), 0).length, 1);
  assert.equal(MediaEngine.createSilenceBuffer(fakeCtx(44100), -2).length, 1);
  assert.equal(MediaEngine.createSilenceBuffer(fakeCtx(44100), NaN).length, 1);
});
