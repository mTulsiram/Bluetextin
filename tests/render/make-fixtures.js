#!/usr/bin/env node
'use strict';
/*
 * make-fixtures.js - builds LOCAL renderer test material for tests/render/harness.htm and tests/render/check-text.js.
 * Everything it writes goes to tests/render/fixtures/ and tests/render/out/ (both gitignored): third-party PDFs are
 * copied from this Mac, never into tracked locations.
 *
 *   node tests/render/make-fixtures.js [--pages N] [--only a,b] [--extra-pages name:12,40;name2:3] [--no-refs] [extra.pdf ...]
 *
 * Fixtures: the curated real PDFs below (missing ones are skipped) and synthetic PDFs from synth.js.
 * References (fixtures/<name>.p<N>.png) are rendered by macOS CoreGraphics at the fixture's scale: `sips -s format png`
 * for page 1 at scale 1 when sips can run, otherwise a small Swift helper (out/btref, compiled on first use) that draws
 * the page with CGContext.drawPDFPage using the same page -> pixel mapping as BTRender.viewport. CoreGraphics does not
 * draw annotations, so synthetic files with annotations provide a flattened copy (fixtures/<name>.ref.pdf) for it.
 * Text references (fixtures/<name>.p<N>.txt) come from PDFKit (PDFPage.string) for text documents.
 * fixtures/index.json lists [{name, file, source, note, kind, pages, scale, password?, refs: {page: png}, texts: {page: txt}}].
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const BTPdf = require('../../assets/js/pdf-core.js');
const S = require('./synth.js');

const HERE = __dirname, FIX = path.join(HERE, 'fixtures'), OUT = path.join(HERE, 'out');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const flag = (k) => { const i = args.indexOf(k); if (i < 0) return false; args.splice(i, 1); return true; };
const PAGES = +opt('--pages', 2) || 2, ONLY = (opt('--only', '') || '').split(',').filter(Boolean), NO_REFS = flag('--no-refs');
const EXTRA = {}; // name -> [page numbers] beyond the first PAGES
for (const part of (opt('--extra-pages', '') || '').split(';').filter(Boolean)) { const [n, list] = part.split(':'); EXTRA[n] = (list || '').split(',').map(Number).filter((x) => x > 0); }

// curated, diverse real PDFs found on macOS + common apps: [name, path, note, kind ('text' gets text references), extra pages]
const APPS = '/Applications', WORD = APPS + '/Microsoft Word.app/Contents/PlugIns/WordPDE.plugin/Contents/Resources/';
const SOURCES = [
  ['xcode-license', APPS + '/Xcode.app/Contents/Resources/en.lproj/License.pdf', 'TextEdit/Quartz: TrueType + Type1C, MacRoman quotes', 'text'],
  ['camtasia-eula-en', APPS + '/Camtasia.app/Contents/Resources/en.lproj/TechSmithEULA.pdf', 'Word + Acrobat PDFMaker, AES-256 (owner password only), TrueType subsets', 'text'],
  ['camtasia-eula-ja', APPS + '/Camtasia.app/Contents/Resources/ja.lproj/TechSmithEULA.pdf', 'Japanese Type0 Identity-H, AES-256', 'text'],
  ['camtasia-eula-zh', APPS + '/Camtasia.app/Contents/Resources/zh.lproj/TechSmithEULA.pdf', 'Chinese Type0 Identity-H, AES-256', 'text'],
  ['vbox-manual', APPS + '/VirtualBox.app/Contents/MacOS/UserManual.pdf', 'Apache FOP/DITA: non-embedded standard 14 fonts, links, SMask/Mask images', 'text', [20, 45, 52, 117, 135]],
  ['creator-license', APPS + '/Pages Creator Studio.app/Contents/Resources/Apple Creator Studio License Agreement.pdf', 'Type1 (FontFile) + CFF + CID fonts', 'text', [5]],
  ['swift-license', APPS + '/Swift Playground.app/Contents/Resources/License.pdf', 'TextEdit multilingual license, CIDFontType0C', 'text', [3]],
  ['garageband-ack', APPS + '/GarageBand.app/Contents/Resources/GarageBand Acknowledgments.pdf', 'Pages: links, SMask images', 'text'],
  ['imovie-ack', APPS + '/iMovie.app/Contents/Resources/Acknowledgements.pdf', 'Pages: dense small text', 'text'],
  ['regulatory', '/System/Library/ProductDocuments/RegulatoryCertifications/RegulatoryCertification-A2874-J433.lpdf/Contents/Resources/en.lproj/RegulatoryCertification-A2874-J433.pdf', 'Preview: Type1C + CID CFF', 'text'],
  ['energystar', '/System/Library/ProductDocuments/ProductGuides/ENERGY STAR.pdf', 'Preview: Type1C', 'text'],
  ['preview-ja', WORD + 'ja.lproj/PreviewNotAvailable.pdf', 'Word: Japanese CIDFontType0C', 'text'],
  ['word-de', WORD + 'de.lproj/PreviewNotAvailable.pdf', 'Word 2007: non-embedded + embedded TrueType', 'text'],
  ['word-ptpt', WORD + 'pt_PT.lproj/PreviewNotAvailable.pdf', 'Word 2013: non-embedded TrueType only', 'text'],
  ['word-zhcn', WORD + 'zh_CN.lproj/PreviewNotAvailable.pdf', 'Word 2010: Chinese CIDFontType2', 'text'],
  ['ghostscript-id', WORD + 'id.lproj/PreviewNotAvailable.pdf', 'PDFCreator/Ghostscript: CIDFontType2 + TrueType', 'text'],
  ['developer-license', APPS + '/Developer.app/Contents/Resources/License.pdf', 'Word: non-embedded TrueType + CID TrueType', 'text'],
  ['pdfkit-sample', '/System/Library/Frameworks/PDFKit.framework/Versions/A/Resources/Sample.pdf', 'TextEdit sample, 8 pages', 'text'],
  ['automator-sample', '/System/Library/Automator/Apply Quartz Filter to PDF Documents.action/Contents/Resources/Sample.pdf', 'Preview: landscape, TrueType + image', 'text'],
  ['google-slides', APPS + '/Unity/Hub/Editor/6000.7.1f1/PlaybackEngines/AndroidPlayer/NDK/simpleperf/doc/introduction.pdf', 'Google Slides export: 16:9, CID TrueType, JPEG images', 'text'],
  ['type3', '/System/Library/AssetsV2/com_apple_MobileAsset_UAF_Siri_TextToSpeech/purpose_auto/951cfd16328858c5990850e9e0b6ce9b1e7bf2e9.asset/AssetData/compact_wavernn/wavernn_linear_model.mlmodelc/model.espresso.pdf', 'cairo: Type3 + TrueType', 'text'],
  ['acetate', APPS + '/Microsoft Word.app/Contents/Resources/acetatepicplaceholder.pdf', 'Word resource (Preview): ICC image', 'art'],
  ['tiling-pattern', APPS + '/Xcode.app/Contents/SharedFrameworks/DTDeviceKit.framework/Versions/A/Resources/DTDKViolatorView-Warning.pdf', 'Illustrator CS3: tiling pattern, group, axial shading', 'art'],
  ['radial', APPS + '/Camtasia.app/Contents/Resources/Cursors/Replacement/Windows/aero_busy.pdf', 'axial + radial shadings', 'art'],
  ['knob-multiply', APPS + '/Xcode.app/Contents/PlugIns/IDESceneKitEditor.ideplugin/Contents/Resources/SKESlider_Knob-Normal.pdf', 'Multiply blend, radial shading', 'art'],
  ['smask-gs', APPS + '/Xcode.app/Contents/PlugIns/IDEInterfaceBuilderKit.framework/Versions/A/Resources/IBMatteStyleEditorCanvasFrame-CloseButton-Normal.pdf', 'ExtGState soft mask, JPEG + SMask', 'art'],
  ['midi-device', '/System/Library/Audio/MIDI Devices/Generic/Images/InterfaceMIDI2.pdf', 'Illustrator 27: Lighten blend, soft mask, Indexed images', 'art'],
  ['keyboard-midi2', '/System/Library/Audio/MIDI Devices/Generic/Images/KeyboardMIDI2.pdf', 'Illustrator 27: large page, Indexed + SMask image, axial', 'art'],
  ['keyboard-cs2', '/System/Library/Audio/MIDI Devices/Generic/Images/Keyboard.pdf', 'Illustrator CS2: Type1C text, shadings, Darken/Lighten/Multiply', 'art'],
  ['analog-keyboard', '/System/Library/Audio/MIDI Devices/Generic/Images/AnalogKeyboard.pdf', 'Illustrator CS2: TrueType text, axial shading', 'art'],
  ['rotated', '/Library/Developer/DeviceKit/Chrome/phone14.devicechrome/Contents/Resources/Vol BTN.pdf', '/Rotate 270, group', 'art'],
  ['flipped-180', '/System/Library/CoreServices/SystemUIServer.app/Contents/Resources/menuitemFlipped.pdf', 'Photoshop + Quartz: /Rotate 180, image', 'art'],
  ['raw-image', '/System/Library/PrivateFrameworks/IMSharedUtilities.framework/Versions/A/Resources/play-button.pdf', 'Photoshop: uncompressed gray image', 'art'],
  ['ferry-jpeg', '/System/Library/Frameworks/MapKit.framework/Versions/A/Resources/instruction_ferry.pdf', 'Photoshop: JPEG', 'art'],
  ['dailycash', '/System/Library/PrivateFrameworks/PassKitMacHelper.framework/Versions/A/Resources/DailyCashIcon.pdf', 'Quartz: 2160 pt page, ICC JPEG', 'art'],
  ['overlay-blend', APPS + '/Camtasia.app/Contents/Resources/Cursors/Replacement/Mac/busybutclickable.pdf', 'Overlay blend', 'art'],
  ['optional-content', APPS + '/Camtasia.app/Contents/Resources/techsmith-camtasia-logo.compressed.pdf', '3-Heights: optional content', 'art'],
  ['happy-cam', APPS + '/Camtasia.app/Contents/Resources/happy-cam-mac.compressed.pdf', '3-Heights: vector art', 'art'],
  ['itext-camsafe', APPS + '/Camtasia.app/Contents/Resources/cam-safe.compressed.pdf', 'iText: vector art', 'art'],
  ['applepay', '/System/Library/PrivateFrameworks/PassKitMacHelper.framework/Versions/A/Resources/ApplePayMark.pdf', 'optional content, vector logo', 'art'],
  ['jpeg-icon', '/System/Library/PrivateFrameworks/ShareKit.framework/Versions/A/PlugIns/ShareMessages.appex/Contents/Resources/RecentIcon.pdf', 'JPEG image', 'art'],
  ['camtasia-icon', APPS + '/Camtasia.app/Contents/Resources/EffectLogoResources/camtasia-icon.pdf', 'vector art, shadings', 'art'],
  ['shape-fill', APPS + '/Camtasia.app/Contents/Resources/EffectLogoResources/shape-fill-pattern.pdf', 'groups, shading pattern, soft mask', 'art'],
  ['separation-vpn', '/System/Library/CoreServices/Menu Extras/VPN.menu/Contents/Resources/VPN2.pdf', 'Illustrator CC: Separation colour, group', 'art'],
  ['indexed-warning', '/System/Library/Frameworks/Automator.framework/Versions/A/Resources/Log_Status_Warning.pdf', 'Illustrator CS2: Indexed image + SMask, Multiply', 'art'],
  ['pdflib-sensor', '/Library/Developer/CoreSimulator/Profiles/DeviceTypes/iPhone 12.simdevicetype/Contents/Resources/sensor_bar_class_04.pdf', 'PDFlib + Affinity Designer', 'art'],
  ['framebuffer-mask', '/Library/Developer/DeviceKit/FramebufferMasks/908A9FB5-D2CC-471E-92A3-07FCE60995E7.pdf', 'Quartz: 1668 x 2388 vector mask', 'art'],
  ['questionmark', '/System/Library/Frameworks/Quartz.framework/Versions/A/Frameworks/ImageKit.framework/Versions/A/Resources/QuestionMark.pdf', 'non-embedded Type1 font', 'art'],
  ['opacity-hud', '/System/Library/Frameworks/QTKit.framework/Versions/A/Resources/RemoteHUD-FF-BG.pdf', 'Opacity: small vector art', 'art'],
  ['omnigraffle-close', APPS + '/Xcode.app/Contents/PlugIns/IDEInterfaceBuilderKit.framework/Versions/A/Resources/IBViewEditorCloseButton.pdf', 'OmniGraffle: 13 pt icon', 'art'],
  ['autodesk-pull', APPS + '/Xcode.app/Contents/SharedFrameworks/DeltaKit.framework/Versions/A/Resources/Pull.pdf', 'Autodesk Graphic: 15 pt icon', 'art'],
  ['keynote-cash', '/System/Library/Frameworks/PassKit.framework/Versions/A/Resources/CashButtonLogoBlack.pdf', 'Keynote: image with SMask', 'art'],
];

// Swift helper: CoreGraphics page render (+ PDFKit text) with BTRender.viewport's mapping
const BTREF_SWIFT = `import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
import PDFKit
// btref in.pdf page scale out.png [--password pw] [--text out.txt]
var args = Array(CommandLine.arguments.dropFirst()), password: String? = nil, textOut: String? = nil, rest: [String] = []
var i = 0
while i < args.count {
  if args[i] == "--password", i + 1 < args.count { password = args[i + 1]; i += 1 }
  else if args[i] == "--text", i + 1 < args.count { textOut = args[i + 1]; i += 1 }
  else { rest.append(args[i]) }
  i += 1
}
guard rest.count >= 4 else { print("usage: btref in.pdf page scale out.png [--password pw] [--text out.txt]"); exit(1) }
let url = URL(fileURLWithPath: rest[0]), pn = Int(rest[1]) ?? 1, s = CGFloat(Double(rest[2]) ?? 1)
guard let doc = CGPDFDocument(url as CFURL) else { exit(2) }
if doc.isEncrypted && !doc.isUnlocked { _ = doc.unlockWithPassword(password ?? "") }
guard let page = doc.page(at: pn) else { exit(3) }
let box = page.getBoxRect(.cropBox), rot = ((page.rotationAngle % 360) + 360) % 360, swap = rot % 180 != 0
let w = max(1, Int(((swap ? box.height : box.width) * s).rounded())), h = max(1, Int(((swap ? box.width : box.height) * s).rounded()))
let x0 = box.minX, y0 = box.minY, x1 = box.maxX, y1 = box.maxY
var t: [CGFloat]
switch rot {
case 90: t = [0, s, s, 0, -y0 * s, -x0 * s]
case 180: t = [-s, 0, 0, s, x1 * s, -y0 * s]
case 270: t = [0, -s, -s, 0, y1 * s, x1 * s]
default: t = [s, 0, 0, -s, -x0 * s, y1 * s]
}
guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { exit(4) }
ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1)); ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
ctx.interpolationQuality = .high
ctx.concatenate(CGAffineTransform(a: t[0], b: -t[1], c: t[2], d: -t[3], tx: t[4], ty: CGFloat(h) - t[5]))
ctx.clip(to: box)
ctx.drawPDFPage(page)
if let to = textOut, let pd = PDFDocument(url: url) {
  if pd.isLocked { _ = pd.unlock(withPassword: password ?? "") }
  try? (pd.page(at: pn - 1)?.string ?? "").write(toFile: to, atomically: false, encoding: .utf8)
}
guard let img = ctx.makeImage(), let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: rest[3]) as CFURL, UTType.png.identifier as CFString, 1, nil) else { exit(7) }
CGImageDestinationAddImage(dest, img, nil)
exit(CGImageDestinationFinalize(dest) ? 0 : 8)
`;

let sipsWorks = null, refBin = null;
function trySips(pdf, png) {
  if (sipsWorks === false) return false;
  try { execFileSync('/usr/bin/sips', ['-s', 'format', 'png', pdf, '--out', png], { stdio: 'ignore', timeout: 60000 }); sipsWorks = fs.existsSync(png); } catch (e) { sipsWorks = false; }
  return sipsWorks;
}
function btref() {
  if (refBin !== null) return refBin;
  refBin = false;
  try {
    const src = path.join(OUT, 'btref.swift'), bin = path.join(OUT, 'btref');
    const fresh = fs.existsSync(bin) && fs.existsSync(src) && fs.readFileSync(src, 'utf8') === BTREF_SWIFT;
    if (!fresh) {
      fs.writeFileSync(src, BTREF_SWIFT);
      fs.mkdirSync(path.join(OUT, 'mcache'), { recursive: true });
      try { execFileSync('swiftc', ['-O', '-module-cache-path', path.join(OUT, 'mcache'), src, '-o', bin], { stdio: 'ignore', timeout: 600000 }); } catch (e) { /* swiftc may complain about caches yet still link */ }
    }
    if (fs.existsSync(bin)) refBin = bin;
  } catch (e) { refBin = false; }
  return refBin;
}
function autoScale(w, h) { // small icons are enlarged, huge pages reduced, so references are ~200-1200 px
  const m = Math.max(w, h);
  if (m < 300) return +Math.min(48, 600 / m).toPrecision(2);
  if (m > 1400) return +(1200 / m).toPrecision(2);
  return 1;
}
async function reference(fx, n) {
  const png = path.join(FIX, `${fx.name}.p${n}.png`), src = path.join(FIX, fx.refFile || fx.file);
  if (fs.existsSync(png)) fs.unlinkSync(png);
  if (fx.scale === 1 && n === 1 && !fx.password && !fx.refFile && trySips(src, png)) return path.basename(png);
  const bin = btref();
  if (bin) {
    const a = [src, String(n), String(fx.scale), png];
    if (fx.password) a.push('--password', fx.password);
    try { execFileSync(bin, a, { stdio: 'ignore', timeout: 120000 }); } catch (e) { /* reported below */ }
    if (fs.existsSync(png)) return path.basename(png);
  }
  console.warn(`  no reference image for ${fx.name} page ${n}`);
  return null;
}
function textReference(fx, n) {
  const bin = btref(), txt = path.join(FIX, `${fx.name}.p${n}.txt`), tmp = path.join(OUT, 'text-ref.png');
  if (!bin) return null;
  const a = [path.join(FIX, fx.file), String(n), '0.05', tmp, '--text', txt];
  if (fx.password) a.push('--password', fx.password);
  try { execFileSync(bin, a, { stdio: 'ignore', timeout: 120000 }); } catch (e) { return null; }
  return fs.existsSync(txt) ? path.basename(txt) : null;
}

(async () => {
  fs.mkdirSync(FIX, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });
  const want = (n) => !ONLY.length || ONLY.includes(n);
  const fixtures = [];
  const list = SOURCES.slice();
  for (const extra of args) list.push([path.basename(extra, '.pdf').replace(/[^\w.-]+/g, '-').toLowerCase(), path.resolve(extra), 'command line', 'text']);
  for (const [name, src, note, kind, extraPages] of list) {
    if (!want(name)) continue;
    if (!fs.existsSync(src)) { console.log('skip (not installed):', name); continue; }
    fs.copyFileSync(src, path.join(FIX, name + '.pdf'));
    fixtures.push({ name, file: name + '.pdf', source: src, note, kind, extraPages: (extraPages || []).concat(EXTRA[name] || []) });
  }
  // synthetic fixtures
  const synth = [];
  const add = (r) => { if (want(r.name)) synth.push(r); };
  if (want('synthetic')) synth.push({ name: 'synthetic', note: 'feature grid: patterns, clips, groups, masks, Type3, OC, annotation', bytes: S.featureGrid() });
  add(await S.images());
  for (const g of ['shadings', 'meshes', 'patterns', 'type3', 'rotations', 'annotations', 'paths', 'text', 'blend', 'colors', 'large', 'tiny']) add(S[g]());
  const textBytes = S.text().bytes;
  add(await S.encrypted(textBytes, 'AES-256'));
  add(await S.encrypted(textBytes, 'AES-128'));
  add(S.rc4Encrypted());
  add(S.broken(textBytes));
  for (const r of synth) {
    fs.writeFileSync(path.join(FIX, r.name + '.pdf'), r.bytes);
    const fx = { name: r.name, file: r.name + '.pdf', source: 'make-fixtures.js (synth.js)', note: r.note, kind: r.name === 'synth-text' || /encrypted-aes/.test(r.name) ? 'text' : 'synthetic' };
    if (r.refBytes) { fx.refFile = r.name + '.ref.pdf'; fs.writeFileSync(path.join(FIX, fx.refFile), r.refBytes); }
    if (r.password) fx.password = r.password;
    if (r.scale) fx.scale = r.scale;
    if (r.pages) fx.refPages = r.pages;
    fixtures.push(fx);
  }
  // a text PDF with an embedded TrueType font, made by CUPS
  if (want('cups-text')) {
    try {
      const txt = path.join(OUT, 'cups-text.txt');
      fs.writeFileSync(txt, 'BlueTEXT renderer fixture\n\nThe quick brown fox jumps over the lazy dog. 0123456789\n' + 'Lorem ipsum dolor sit amet, consectetur adipiscing elit.\n'.repeat(30));
      const pdf = execFileSync('/usr/sbin/cupsfilter', ['-m', 'application/pdf', txt], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000 });
      if (pdf.slice(0, 5).toString() === '%PDF-') { fs.writeFileSync(path.join(FIX, 'cups-text.pdf'), pdf); fixtures.push({ name: 'cups-text', file: 'cups-text.pdf', source: 'cupsfilter', note: 'cupsfilter: embedded TrueType', kind: 'text' }); }
    } catch (e) { console.log('skip cups-text:', e.message); }
  }
  for (const fx of fixtures) {
    try {
      const doc = await BTPdf.load(new Uint8Array(fs.readFileSync(path.join(FIX, fx.file))), fx.password ? { password: fx.password } : undefined);
      fx.pages = doc.pageCount;
      const p0 = doc.getPages()[0];
      if (!fx.scale) fx.scale = autoScale(p0.width, p0.height);
      fx.refs = {}; fx.texts = {};
      const pages = new Set(fx.refPages || [1]);
      if (fx.kind === 'text') for (let n = 1; n <= Math.min(PAGES, doc.pageCount); n++) pages.add(n);
      for (const n of fx.extraPages || []) if (n <= doc.pageCount) pages.add(n);
      delete fx.extraPages; delete fx.refPages;
      for (const n of Array.from(pages).sort((a, b) => a - b)) {
        if (NO_REFS) { if (fs.existsSync(path.join(FIX, `${fx.name}.p${n}.png`))) fx.refs[n] = `${fx.name}.p${n}.png`; continue; }
        const r = await reference(fx, n); if (r) fx.refs[n] = r;
        if (fx.kind === 'text') { const t = textReference(fx, n); if (t) fx.texts[n] = t; }
      }
      console.log(`${fx.name}: ${fx.pages} page(s), scale ${fx.scale}, references: ${Object.keys(fx.refs).join(', ') || 'none'}`);
    } catch (e) {
      console.log(`${fx.name}: ${e.message}`); fx.error = e.message;
      if (!fx.scale) fx.scale = 1;
      fx.refs = fx.refs || {};
    }
  }
  fs.writeFileSync(path.join(FIX, 'index.json'), JSON.stringify({ created: new Date().toISOString(), renderer: sipsWorks ? 'sips + CoreGraphics' : (refBin ? 'CoreGraphics (Swift helper)' : 'none'), fixtures }, null, 1));
  console.log(`wrote ${path.join(FIX, 'index.json')}: ${fixtures.length} fixtures (${fixtures.filter((f) => f.source !== 'make-fixtures.js (synth.js)' && f.source !== 'cupsfilter').length} real PDFs)`);
})().catch((e) => { console.error(e); process.exit(1); });
