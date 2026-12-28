'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const zlib = require('zlib');
const O = require('../assets/js/office-core.js');
const P = require('../assets/js/office-pptx.js');

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';
const NSP = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const RT = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const GRP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const rels = (list) => HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  list.map(([id, type, target, ext]) => '<Relationship Id="' + id + '" Type="' + (/^http/.test(type) ? type : RT + type) + '" Target="' + target + '"' + (ext ? ' TargetMode="External"' : '') + '/>').join('') + '</Relationships>';
const xfrm = (x, y, cx, cy, extra) => '<a:xfrm' + (extra || '') + '><a:off x="' + x + '" y="' + y + '"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm>';
const ph = (id, name, phXml, spPr, body) => '<p:sp><p:nvSpPr><p:cNvPr id="' + id + '" name="' + name + '"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr>' + phXml + '</p:nvPr></p:nvSpPr><p:spPr>' + (spPr || '') + '</p:spPr>' + (body || '') + '</p:sp>';
const txt = (paras, bodyPr, lst) => '<p:txBody>' + (bodyPr || '<a:bodyPr/>') + (lst || '<a:lstStyle/>') + paras + '</p:txBody>';
const run = (t, rPr) => '<a:r>' + (rPr || '<a:rPr lang="en-US" dirty="0"/>') + '<a:t>' + t + '</a:t></a:r>';
const para = (inner, pPr) => '<a:p>' + (pPr || '') + inner + '</a:p>';
const sty = (ln, fill, font) => '<p:style><a:lnRef idx="' + ln[0] + '">' + ln[1] + '</a:lnRef><a:fillRef idx="' + fill[0] + '">' + fill[1] + '</a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="minor">' + font + '</a:fontRef></p:style>';
const near = (a, b, eps = 0.01) => Array.isArray(a) && a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= eps);
const hexRgb = (h) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

function png1x1() {
  const crc = (b) => O.crc32(b);
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 6;
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.from([0, 255, 0, 0, 255]))), chunk('IEND', Buffer.alloc(0))]));
}

const THEME = HEAD + '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Test"><a:themeElements><a:clrScheme name="Test">' +
  '<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2>' +
  '<a:accent1><a:srgbClr val="4F81BD"/></a:accent1><a:accent2><a:srgbClr val="C0504D"/></a:accent2><a:accent3><a:srgbClr val="9BBB59"/></a:accent3><a:accent4><a:srgbClr val="8064A2"/></a:accent4>' +
  '<a:accent5><a:srgbClr val="4BACC6"/></a:accent5><a:accent6><a:srgbClr val="F79646"/></a:accent6><a:hlink><a:srgbClr val="0000FF"/></a:hlink><a:folHlink><a:srgbClr val="800080"/></a:folHlink></a:clrScheme>' +
  '<a:fontScheme name="Test"><a:majorFont><a:latin typeface="Georgia"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Verdana"/><a:ea typeface="MS Mincho"/><a:cs typeface=""/></a:minorFont></a:fontScheme>' +
  '<a:fmtScheme name="Test"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"><a:tint val="50000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"><a:shade val="80000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="5400000" scaled="1"/></a:gradFill><a:solidFill><a:schemeClr val="phClr"><a:shade val="50000"/></a:schemeClr></a:solidFill></a:fillStyleLst>' +
  '<a:lnStyleLst>' + [9525, 25400, 38100].map((w) => '<a:ln w="' + w + '" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>').join('') + '</a:lnStyleLst>' +
  '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>' +
  '<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"><a:tint val="95000"/></a:schemeClr></a:solidFill><a:solidFill><a:schemeClr val="phClr"><a:shade val="90000"/></a:schemeClr></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>';

const LVL = (n, attrs, kids, sz) => '<a:lvl' + n + 'pPr' + attrs + '>' + kids + '<a:defRPr sz="' + sz + '" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl' + n + 'pPr>';
const MASTER = HEAD + '<p:sldMaster ' + NSP + '><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>' + GRP +
  ph(2, 'Title Placeholder 1', '<p:ph type="title"/>', xfrm(457200, 274638, 8229600, 1143000) + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>',
    txt(para(run('Click to edit Master title style')), '<a:bodyPr vert="horz" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0" anchor="ctr"><a:normAutofit/></a:bodyPr>')) +
  ph(3, 'Text Placeholder 2', '<p:ph type="body" idx="1"/>', xfrm(457200, 1600200, 8229600, 4525963) + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>',
    txt(para(run('Click to edit Master text styles'), '<a:pPr lvl="0"/>'), '<a:bodyPr vert="horz" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0"><a:normAutofit/></a:bodyPr>')) +
  ph(4, 'Date Placeholder 3', '<p:ph type="dt" sz="half" idx="2"/>', xfrm(457200, 6356350, 2133600, 365125),
    txt(para('<a:fld id="{A}" type="datetimeFigureOut"><a:rPr lang="en-US"/><a:t>1/1/2024</a:t></a:fld>'), '<a:bodyPr anchor="ctr"/>',
      '<a:lstStyle><a:lvl1pPr algn="l"><a:defRPr sz="1200"><a:solidFill><a:schemeClr val="tx1"><a:tint val="75000"/></a:schemeClr></a:solidFill></a:defRPr></a:lvl1pPr></a:lstStyle>')) +
  '<p:sp><p:nvSpPr><p:cNvPr id="7" name="Brand Bar"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>' + xfrm(0, 6629400, 12192000, 228600) + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
  sty([0, '<a:schemeClr val="accent1"/>'], [1, '<a:schemeClr val="accent1"/>'], '<a:schemeClr val="lt1"/>') + '</p:sp>' +
  '<p:sp><p:nvSpPr><p:cNvPr id="8" name="Page Number"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>' + xfrm(11430000, 6629400, 762000, 228600) + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>' +
  txt(para(run('Page ') + '<a:fld id="{C}" type="slidenum"><a:rPr lang="en-US"/><a:t>&#8249;#&#8250;</a:t></a:fld>')) + '</p:sp>' +
  '</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
  '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/><p:sldLayoutId id="2147483650" r:id="rId2"/></p:sldLayoutIdLst><p:txStyles>' +
  '<p:titleStyle>' + LVL(1, ' algn="ctr" defTabSz="914400" rtl="0"', '<a:spcBef><a:spcPct val="0"/></a:spcBef><a:buNone/>', 4400).replace('+mn-lt', '+mj-lt') + '</p:titleStyle>' +
  '<p:bodyStyle>' + LVL(1, ' marL="342900" indent="-342900" algn="l"', '<a:spcBef><a:spcPct val="20000"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="&#8226;"/>', 3200) +
  LVL(2, ' marL="742950" indent="-285750" algn="l"', '<a:spcBef><a:spcPct val="20000"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="&#8211;"/>', 2800) + '</p:bodyStyle>' +
  '<p:otherStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr>' + LVL(1, ' marL="0" algn="l"', '', 1800) + '</p:otherStyle></p:txStyles></p:sldMaster>';

const LAYOUT1 = HEAD + '<p:sldLayout ' + NSP + ' type="obj" preserve="1"><p:cSld name="Title and Content"><p:spTree>' + GRP +
  ph(2, 'Title 1', '<p:ph type="title"/>', '', txt(para(run('Click to edit Master title style')))) +
  ph(3, 'Content Placeholder 2', '<p:ph idx="1"/>', '', txt(para(run('Click to edit Master text styles'), '<a:pPr lvl="0"/>'), '<a:bodyPr><a:normAutofit/></a:bodyPr>', '<a:lstStyle><a:lvl1pPr><a:defRPr sz="2400"/></a:lvl1pPr></a:lstStyle>')) +
  '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>';
const LAYOUT2 = HEAD + '<p:sldLayout ' + NSP + ' type="titleOnly" preserve="1" showMasterSp="0"><p:cSld name="Dark Title Only"><p:bg><p:bgPr><a:solidFill><a:srgbClr val="112233"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>' + GRP +
  ph(2, 'Title 1', '<p:ph type="title"/>', xfrm(457200, 2000000, 8229600, 1000000), txt(para(run('Click to edit Master title style')))) +
  '</p:spTree></p:cSld><p:clrMapOvr><a:overrideClrMapping bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/></p:clrMapOvr></p:sldLayout>';

const NUM = (type, extra) => '<a:pPr marL="457200" indent="-457200"><a:buFont typeface="+mj-lt"/><a:buAutoNum type="' + type + '"' + (extra || '') + '/></a:pPr>';
const SLIDE1 = HEAD + '<p:sld ' + NSP + '><p:cSld><p:spTree>' + GRP +
  ph(2, 'Title 1', '<p:ph type="title"/>', '', txt(para(run('Quarterly Review')))) +
  ph(3, 'Content Placeholder 2', '<p:ph idx="1"/>', '', txt(
    para(run('First point')) + para(run('Sub point', '<a:rPr lang="en-US" i="1"/>'), '<a:pPr lvl="1"/>') +
    para(run('Step one'), NUM('arabicPeriod')) + para(run('Nested detail'), '<a:pPr lvl="1"/>') + para(run('Step two'), NUM('arabicPeriod')) +
    para(run('Roman'), NUM('romanUcParenR', ' startAt="4"')) + para(run('No bullet'), '<a:pPr marL="0" indent="0"><a:buNone/></a:pPr>') +
    '<a:p><a:endParaRPr lang="en-US" sz="1000"/></a:p>', '<a:bodyPr><a:normAutofit fontScale="92500" lnSpcReduction="10000"/></a:bodyPr>')) +
  '<p:sp><p:nvSpPr><p:cNvPr id="4" name="TextBox 3" descr="A note"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>' + xfrm(914400, 5486400, 3657600, 914400, ' rot="5400000"') +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>' + txt(para(
    run('Bold red', '<a:rPr lang="en-US" sz="2000" b="1" u="sng" strike="sngStrike" baseline="30000" cap="all"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:latin typeface="Arial"/></a:rPr>') +
    '<a:br><a:rPr lang="en-US"/></a:br>' + run('Slide ', '<a:rPr lang="en-US"><a:solidFill><a:schemeClr val="accent2"><a:lumMod val="75000"/></a:schemeClr></a:solidFill><a:latin typeface="+mj-lt"/></a:rPr>') +
    '<a:fld id="{B6F15528}" type="slidenum"><a:rPr lang="en-US"/><a:t>&#8249;#&#8250;</a:t></a:fld>' + run(' link', '<a:rPr lang="en-US"><a:hlinkClick r:id="rId3"/></a:rPr>') + run('日本', '<a:rPr lang="ja-JP"/>'),
  '<a:pPr algn="r"><a:lnSpc><a:spcPts val="2400"/></a:lnSpc><a:spcAft><a:spcPts val="600"/></a:spcAft></a:pPr>'), '<a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="b"><a:spAutoFit/></a:bodyPr>') + '</p:sp>' +
  '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>';

const TC = (t, tcPr, attrs, rPr) => '<a:tc' + (attrs || '') + '><a:txBody><a:bodyPr/><a:lstStyle/>' + (t ? para(run(t, rPr)) : '<a:p><a:endParaRPr lang="en-US"/></a:p>') + '</a:txBody>' + (tcPr || '<a:tcPr/>') + '</a:tc>';
const SLIDE2 = HEAD + '<p:sld ' + NSP + '><p:cSld name="Shapes"><p:bg><p:bgPr><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FFFFFF"/></a:gs><a:gs pos="100000"><a:srgbClr val="000000"/></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill><a:effectLst/></p:bgPr></p:bg><p:spTree>' + GRP +
  // group scaled 50% with a nested group rotated 90 degrees
  '<p:grpSp><p:nvGrpSpPr><p:cNvPr id="10" name="Group 9"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="1270000" y="1270000"/><a:ext cx="2540000" cy="1270000"/><a:chOff x="0" y="0"/><a:chExt cx="5080000" cy="2540000"/></a:xfrm><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></p:grpSpPr>' +
  '<p:sp><p:nvSpPr><p:cNvPr id="11" name="Rect"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>' + xfrm(0, 0, 2540000, 1270000) + '<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 25000"/></a:avLst></a:prstGeom><a:grpFill/><a:ln w="25400"><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill><a:prstDash val="dash"/></a:ln></p:spPr></p:sp>' +
  '<p:sp><p:nvSpPr><p:cNvPr id="12" name="Oval"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>' + xfrm(2540000, 1270000, 2540000, 1270000, ' rot="1800000" flipH="1"') + '<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FF0000"><a:alpha val="50000"/></a:srgbClr></a:solidFill></p:spPr></p:sp>' +
  '<p:grpSp><p:nvGrpSpPr><p:cNvPr id="13" name="Inner"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm rot="5400000"><a:off x="0" y="1270000"/><a:ext cx="2540000" cy="1270000"/><a:chOff x="0" y="1270000"/><a:chExt cx="2540000" cy="1270000"/></a:xfrm></p:grpSpPr>' +
  '<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="14" name="Line"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>' + xfrm(0, 1270000, 2540000, 0) + '<a:prstGeom prst="line"><a:avLst/></a:prstGeom></p:spPr>' +
  sty([2, '<a:schemeClr val="accent1"/>'], [0, '<a:schemeClr val="accent1"/>'], '<a:schemeClr val="tx1"/>') + '</p:cxnSp></p:grpSp></p:grpSp>' +
  // picture with crop, transparency, ellipse geometry and an outline
  '<p:pic><p:nvPicPr><p:cNvPr id="20" name="Picture 19" descr="Logo"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"><a:alphaModFix amt="60000"/></a:blip><a:srcRect l="10000" t="5000" r="10000"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>' +
  '<p:spPr>' + xfrm(6350000, 635000, 1270000, 1270000) + '<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom><a:ln w="12700"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:ln></p:spPr></p:pic>' +
  // theme style references and gradient fill
  '<p:sp><p:nvSpPr><p:cNvPr id="21" name="Styled"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>' + xfrm(0, 5080000, 1270000, 635000) + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
  sty([2, '<a:schemeClr val="accent2"><a:shade val="50000"/></a:schemeClr>'], [1, '<a:schemeClr val="accent2"/>'], '<a:schemeClr val="lt1"/>') +
  txt(para(run('White on red'), '<a:pPr algn="ctr"/>'), '<a:bodyPr rtlCol="0" anchor="ctr"/>') + '</p:sp>' +
  '<p:sp><p:nvSpPr><p:cNvPr id="22" name="Grad"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>' + xfrm(1270000, 5080000, 1270000, 635000) + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>' +
  '<a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="0" scaled="1"/></a:gradFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>' +
  // custom geometry with guides, bezier and arc
  '<p:sp><p:nvSpPr><p:cNvPr id="23" name="Freeform"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>' + xfrm(2540000, 5080000, 1270000, 1270000) +
  '<a:custGeom><a:avLst/><a:gdLst><a:gd name="mid" fmla="*/ w 1 2"/></a:gdLst><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="200" h="200"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="200" y="0"/></a:lnTo>' +
  '<a:cubicBezTo><a:pt x="200" y="100"/><a:pt x="100" y="200"/><a:pt x="0" y="200"/></a:cubicBezTo><a:arcTo wR="100" hR="100" stAng="5400000" swAng="5400000"/><a:close/></a:path></a:pathLst></a:custGeom><a:solidFill><a:srgbClr val="00AAFF"/></a:solidFill></p:spPr></p:sp>' +
  // table using the built-in Medium Style 2 - Accent 1
  '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="30" name="Table 29"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="5080000" y="3175000"/><a:ext cx="3810000" cy="1270000"/></p:xfrm>' +
  '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"><a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId></a:tblPr><a:tblGrid><a:gridCol w="1905000"/><a:gridCol w="1905000"/></a:tblGrid>' +
  '<a:tr h="370840">' + TC('Name') + TC('Value') + '</a:tr><a:tr h="370840">' + TC('Merged', '<a:tcPr anchor="ctr"/>', ' gridSpan="2"') + TC('', null, ' hMerge="1"') + '</a:tr>' +
  '<a:tr h="370840">' + TC('a', '<a:tcPr marL="0"><a:lnL w="38100"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:lnL><a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill></a:tcPr>', '', '<a:rPr lang="en-US" b="0"/>') + TC('b') + '</a:tr>' +
  '</a:tbl></a:graphicData></a:graphic></p:graphicFrame>' +
  // chart
  '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="31" name="Chart 30"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="2540000" cy="1905000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId3"/></a:graphicData></a:graphic></p:graphicFrame>' +
  // SmartArt with a saved drawing
  '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="50" name="Diagram 49"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="6350000" y="5080000"/><a:ext cx="2540000" cy="1270000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" r:dm="rId4" r:lo="rId5" r:qs="rId6" r:cs="rId7"/></a:graphicData></a:graphic></p:graphicFrame>' +
  // markup compatibility, hidden shape, ink and garbage values
  '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" Requires="a14"><p:sp><p:nvSpPr><p:cNvPr id="40" name="Choice Shape"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/>' + txt(para(run('choice'))) + '</p:sp></mc:Choice>' +
  '<mc:Fallback><p:sp><p:nvSpPr><p:cNvPr id="41" name="Fallback Shape"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>' + xfrm(0, 0, 127000, 127000) + '</p:spPr>' + txt(para(run('fallback'))) + '</p:sp></mc:Fallback></mc:AlternateContent>' +
  '<p:sp><p:nvSpPr><p:cNvPr id="42" name="Hidden" hidden="1"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>' + xfrm(0, 0, 127000, 127000) + '<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:spPr></p:sp>' +
  '<p:contentPart r:id="rId9"/>' +
  '<p:sp><p:nvSpPr><p:cNvPr id="43" name="Garbage"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm rot="x"><a:off x="abc" y="1e999"/><a:ext cx="-5" cy=""/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="ZZZZZZ"><a:lumMod val="oops"/></a:srgbClr></a:solidFill></p:spPr></p:sp>' +
  '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>';

const SLIDE3 = HEAD + '<p:sld ' + NSP + ' show="0"><p:cSld><p:spTree>' + GRP + ph(2, 'Title 1', '<p:ph type="title"/>', '', txt(para(run('Dark slide')))) + '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>';
const NOTES1 = HEAD + '<p:notes ' + NSP + '><p:cSld><p:spTree>' + GRP + ph(2, 'Slide Image Placeholder 1', '<p:ph type="sldImg"/>', '') +
  ph(3, 'Notes Placeholder 2', '<p:ph type="body" idx="1"/>', '', txt(para(run('Speaker notes line 1')) + para(run('line') + run(' 2')))) +
  ph(4, 'Slide Number Placeholder 3', '<p:ph type="sldNum" sz="quarter" idx="5"/>', '', txt(para('<a:fld id="{1}" type="slidenum"><a:rPr lang="en-US"/><a:t>2</a:t></a:fld>'))) + '</p:spTree></p:cSld></p:notes>';
const CHART = HEAD + '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ' + NSP + '><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Revenue</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>' +
  '<c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>' +
  '<c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:strRef><c:f>Sheet1!$B$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>2023</c:v></c:pt></c:strCache></c:strRef></c:tx><c:spPr><a:solidFill><a:srgbClr val="123456"/></a:solidFill></c:spPr>' +
  '<c:cat><c:strRef><c:f>Sheet1!$A$2:$A$4</c:f><c:strCache><c:ptCount val="3"/><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt><c:pt idx="2"><c:v>Q3</c:v></c:pt></c:strCache></c:strRef></c:cat>' +
  '<c:val><c:numRef><c:f>Sheet1!$B$2:$B$4</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="3"/><c:pt idx="0"><c:v>1.5</c:v></c:pt><c:pt idx="2"><c:v>3</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser>' +
  '<c:ser><c:idx val="1"/><c:order val="1"/><c:tx><c:v>2024</c:v></c:tx><c:val><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>2</c:v></c:pt><c:pt idx="1"><c:v>4</c:v></c:pt><c:pt idx="2"><c:v>6</c:v></c:pt></c:numLit></c:val></c:ser>' +
  '</c:barChart></c:plotArea></c:chart></c:chartSpace>';
const DGM_DATA = HEAD + '<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><dgm:ptLst>' +
  '<dgm:pt modelId="{1}" type="doc"><dgm:prSet/><dgm:spPr/><dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></dgm:t></dgm:pt>' +
  '<dgm:pt modelId="{2}"><dgm:prSet/><dgm:spPr/><dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Plan</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst><dgm:cxnLst/><dgm:bg/><dgm:whole/>' +
  '<dgm:extLst><a:ext uri="http://schemas.microsoft.com/office/drawing/2008/diagram"><dsp:dataModelExt xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram" relId="rId8" minVer="http://schemas.openxmlformats.org/drawingml/2006/diagram"/></a:ext></dgm:extLst></dgm:dataModel>';
const DGM_DRAWING = HEAD + '<dsp:drawing xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><dsp:spTree><dsp:nvGrpSpPr><dsp:cNvPr id="0" name=""/><dsp:cNvGrpSpPr/></dsp:nvGrpSpPr><dsp:grpSpPr/>' +
  '<dsp:sp modelId="{3}"><dsp:nvSpPr><dsp:cNvPr id="0" name=""/><dsp:cNvSpPr/></dsp:nvSpPr><dsp:spPr>' + xfrm(0, 0, 1270000, 635000) + '<a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom><a:solidFill><a:schemeClr val="accent1"/></a:solidFill><a:ln><a:noFill/></a:ln></dsp:spPr>' +
  '<dsp:style><a:lnRef idx="2"><a:scrgbClr r="0" g="0" b="0"/></a:lnRef><a:fillRef idx="1"><a:scrgbClr r="0" g="0" b="0"/></a:fillRef><a:effectRef idx="0"><a:scrgbClr r="0" g="0" b="0"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></dsp:style>' +
  '<dsp:txBody><a:bodyPr spcFirstLastPara="0" vert="horz" wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" numCol="1" anchor="ctr" anchorCtr="0"><a:noAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="en-US" sz="1400"/><a:t>Plan</a:t></a:r></a:p></dsp:txBody>' +
  '<dsp:txXfrm><a:off x="31000" y="31000"/><a:ext cx="1208000" cy="573000"/></dsp:txXfrm></dsp:sp></dsp:spTree></dsp:drawing>';

const PRESENTATION = HEAD + '<p:presentation ' + NSP + ' saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:notesMasterIdLst><p:notesMasterId r:id="rId7"/></p:notesMasterIdLst>' +
  '<p:sldIdLst><p:sldId id="257" r:id="rId3"/><p:sldId id="256" r:id="rId2"/><p:sldId id="258" r:id="rId4"/><p:sldId id="259" r:id="rId5"/></p:sldIdLst>' +
  '<p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr>' + LVL(1, ' marL="0" algn="l"', '', 1800) + '</p:defaultTextStyle></p:presentation>';

async function buildDeck() {
  const files = {
    '[Content_Types].xml': HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="png" ContentType="image/png"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
    '_rels/.rels': rels([['rId1', 'officeDocument', 'ppt/presentation.xml']]),
    'ppt/presentation.xml': PRESENTATION,
    'ppt/_rels/presentation.xml.rels': rels([['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rId2', 'slide', 'slides/slide1.xml'], ['rId3', 'slide', 'slides/slide2.xml'],
      ['rId4', 'slide', 'slides/slide3.xml'], ['rId5', 'slide', 'slides/slide9.xml'], ['rId6', 'theme', 'theme/theme1.xml'], ['rId7', 'notesMaster', 'notesMasters/notesMaster1.xml'], ['rId8', 'tableStyles', 'tableStyles.xml']]),
    'ppt/tableStyles.xml': HEAD + '<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>',
    'ppt/theme/theme1.xml': THEME,
    'ppt/slideMasters/slideMaster1.xml': MASTER,
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'slideLayout', '../slideLayouts/slideLayout2.xml'], ['rId3', 'theme', '../theme/theme1.xml']]),
    'ppt/slideLayouts/slideLayout1.xml': LAYOUT1,
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]),
    'ppt/slideLayouts/slideLayout2.xml': LAYOUT2,
    'ppt/slideLayouts/_rels/slideLayout2.xml.rels': rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]),
    'ppt/slides/slide1.xml': SLIDE1,
    'ppt/slides/_rels/slide1.xml.rels': rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'notesSlide', '../notesSlides/notesSlide1.xml'], ['rId3', 'hyperlink', 'https://example.com/', true]]),
    'ppt/slides/slide2.xml': SLIDE2,
    'ppt/slides/_rels/slide2.xml.rels': rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'image', '../media/image1.png'], ['rId3', 'chart', '../charts/chart1.xml'],
      ['rId4', 'diagramData', '../diagrams/data1.xml'], ['rId8', 'http://schemas.microsoft.com/office/2007/relationships/diagramDrawing', '../diagrams/drawing1.xml']]),
    'ppt/slides/slide3.xml': SLIDE3,
    'ppt/slides/_rels/slide3.xml.rels': rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout2.xml']]),
    'ppt/notesSlides/notesSlide1.xml': NOTES1,
    'ppt/notesSlides/_rels/notesSlide1.xml.rels': rels([['rId1', 'notesMaster', '../notesMasters/notesMaster1.xml'], ['rId2', 'slide', '../slides/slide1.xml']]),
    'ppt/charts/chart1.xml': CHART,
    'ppt/diagrams/data1.xml': DGM_DATA,
    'ppt/diagrams/drawing1.xml': DGM_DRAWING,
    'ppt/media/image1.png': png1x1(),
  };
  return O.zip(Object.entries(files).map(([name, data]) => ({ name, data })));
}

let DECK = null;
const deck = async () => DECK || (DECK = await P.read(await buildDeck()));

test('presentation: slide size, order by sldIdLst, hidden and missing slides, layouts, backgrounds, notes', async () => {
  const d = await deck();
  assert.strictEqual(d.slideWidth, 960);
  assert.strictEqual(d.slideHeight, 540);
  assert.strictEqual(d.slides.length, 4);
  assert.deepStrictEqual(d.slides.map((s) => [s.index, s.number, s.hidden, s.layout]), [[0, 1, false, 'Title and Content'], [1, 2, false, 'Title and Content'], [2, 3, true, 'Dark Title Only'], [3, 4, false, '']]);
  assert.strictEqual(d.slides[0].name, 'Shapes');
  assert.deepStrictEqual(d.slides[3].shapes, []);
  assert.ok(d.warnings.some((w) => /Slide 4/.test(w)), 'missing slide warned');
  assert.ok(d.warnings.some((w) => /Ink/.test(w)), 'ink warned');
  // backgrounds: slide gradient, master bgRef 1001 (bg1), layout override
  assert.deepStrictEqual(d.slides[0].background.color, [0.5, 0.5, 0.5]);
  assert.strictEqual(d.slides[0].background.gradient.stops.length, 2);
  assert.deepStrictEqual(d.slides[1].background, { color: [1, 1, 1], image: null });
  assert.ok(near(d.slides[2].background.color, hexRgb('112233'), 0.002));
  assert.strictEqual(d.slides[1].notes, 'Speaker notes line 1\nline 2');
  assert.strictEqual(d.slides[0].notes, '');
});

test('placeholder inheritance: positions, master text styles, layout lstStyle, bullets, numbering, autofit', async () => {
  const s = (await deck()).slides[1];
  assert.deepStrictEqual(s.shapes.map((x) => [x.source, x.name]), [['master', 'Brand Bar'], ['master', 'Page Number'], ['slide', 'Title 1'], ['slide', 'Content Placeholder 2'], ['slide', 'TextBox 3']]);
  const bar = s.shapes[0];
  assert.deepStrictEqual([bar.type, bar.x, bar.y, bar.w, bar.h], ['shape', 0, 522, 960, 18]);
  assert.ok(near(bar.fill, hexRgb('4F81BD'), 0.002), 'fillRef idx 1 = accent1');
  assert.deepStrictEqual(s.shapes[1].text.paragraphs[0].runs.map((r) => r.text), ['Page ', '2'], 'master slide-number field shows this slide number');
  const title = s.shapes[2];
  assert.deepStrictEqual([title.type, title.x, title.y, title.w, title.h], ['text', 36, 21.63, 648, 90]);
  assert.deepStrictEqual(title.placeholder, { type: 'title', idx: 0 });
  assert.strictEqual(title.text.anchor, 'ctr');
  assert.deepStrictEqual(title.text.autofit, { fontScale: 1, lineReduction: 0 });
  const tr = title.text.paragraphs[0];
  assert.deepStrictEqual([tr.align, tr.bullet, tr.runs[0].text, tr.runs[0].size, tr.runs[0].font, tr.runs[0].color], ['center', null, 'Quarterly Review', 44, 'Georgia', [0, 0, 0]]);
  const body = s.shapes[3];
  assert.deepStrictEqual([body.x, body.y, body.w, body.h], [36, 126, 648, 356.38]);
  assert.deepStrictEqual(body.text.autofit, { fontScale: 0.925, lineReduction: 0.1 });
  const ps = body.text.paragraphs;
  assert.strictEqual(ps.length, 8);
  assert.deepStrictEqual([ps[0].runs[0].size, ps[0].runs[0].font, ps[0].marginLeft, ps[0].indent, ps[0].spaceBefore], [24, 'Verdana', 27, -27, 5.76]);
  assert.deepStrictEqual(ps[0].bullet, { char: '\u2022', font: 'Arial', color: [0, 0, 0], size: 24 });
  assert.deepStrictEqual([ps[1].level, ps[1].runs[0].size, ps[1].runs[0].italic, ps[1].bullet.char, ps[1].marginLeft, ps[1].indent], [1, 28, true, '\u2013', 58.5, -22.5]);
  assert.deepStrictEqual([ps[2].bullet.autoNum, ps[2].bullet.index, ps[2].bullet.text, ps[2].bullet.font], ['arabicPeriod', 1, '1.', 'Georgia']);
  assert.strictEqual(ps[3].bullet.char, '\u2013');
  assert.deepStrictEqual([ps[4].bullet.index, ps[4].bullet.text], [2, '2.']);
  assert.deepStrictEqual([ps[5].bullet.index, ps[5].bullet.text], [4, 'IV)']);
  assert.strictEqual(ps[6].bullet, null);
  assert.deepStrictEqual([ps[7].runs.length, ps[7].bullet, ps[7].endSize], [0, null, 10]);
});

test('text box runs: rPr attributes, scheme colours with lumMod, fields, line breaks, links, East Asian fonts', async () => {
  const tb = (await deck()).slides[1].shapes[4];
  assert.deepStrictEqual([tb.type, tb.x, tb.y, tb.w, tb.h, tb.rot, tb.alt], ['text', 72, 432, 288, 72, 90, 'A note']);
  const t = tb.text;
  assert.deepStrictEqual([t.anchor, t.wrap, t.shrinkShape, t.autofit, t.insets], ['b', false, true, null, { l: 0, t: 0, r: 0, b: 0 }]);
  const p = t.paragraphs[0];
  assert.deepStrictEqual([p.align, p.lineSpacingExact, p.spaceAfter], ['right', 24, 6]);
  const r = p.runs;
  assert.deepStrictEqual(r.map((x) => x.text), ['BOLD RED', '\n', 'Slide ', '2', ' link', '日本']);
  assert.deepStrictEqual([r[0].size, r[0].bold, r[0].underline, r[0].strike, r[0].baseline, r[0].caps, r[0].font, r[0].color], [20, true, true, true, 0.3, 'all', 'Arial', [1, 0, 0]]);
  assert.ok(near(r[2].color, hexRgb('C0504D').map((c, i, a) => c), 0.3) && r[2].color[0] < hexRgb('C0504D')[0], 'lumMod darkens accent2');
  assert.strictEqual(r[2].font, 'Georgia');
  assert.deepStrictEqual([r[4].link, r[4].underline, r[4].color], ['https://example.com/', true, [0, 0, 1]]);
  assert.strictEqual(r[5].font, 'MS Mincho', 'minor East Asian theme font for CJK text');
  assert.strictEqual(r[0].alpha, 1);
});

test('groups: chOff/chExt scaling, nested rotation, flips, group fill, connectors with theme line styles', async () => {
  const s = (await deck()).slides[0];
  const g = s.shapes.find((x) => x.name === 'Group 9');
  assert.deepStrictEqual([g.type, g.x, g.y, g.w, g.h, g.children.length], ['group', 100, 100, 200, 100, 3]);
  const [rect, oval, inner] = g.children;
  assert.deepStrictEqual([rect.x, rect.y, rect.w, rect.h, rect.geometry, rect.adjust], [100, 100, 100, 50, 'roundRect', { adj: 25000 }]);
  assert.deepStrictEqual(rect.fill, [0, 1, 0], 'grpFill uses the group fill');
  assert.deepStrictEqual(rect.line, { color: [0, 0, 1], alpha: 1, width: 2, dash: 'dash' });
  assert.deepStrictEqual([oval.x, oval.y, oval.w, oval.h, oval.rot, oval.flipH, oval.fillAlpha], [200, 150, 100, 50, 30, true, 0.5]);
  const line = inner.children[0];
  assert.strictEqual(line.type, 'line');
  assert.deepStrictEqual([line.rot, line.w, line.h], [90, 100, 0]);
  assert.deepStrictEqual(line.points, [175, 125, 175, 225]);
  assert.ok(near(line.line.color, hexRgb('4F81BD'), 0.002));
  assert.strictEqual(line.line.width, 2);
  const xf = P._internal.groupXf;
  assert.ok(xf, 'internal transform helper exported');
});

test('pictures, theme style references, gradients, custom geometry and markup compatibility', async () => {
  const s = (await deck()).slides[0];
  const by = (n) => s.shapes.find((x) => x.name === n);
  const pic = by('Picture 19');
  assert.deepStrictEqual([pic.type, pic.x, pic.y, pic.w, pic.h, pic.geometry, pic.alt], ['image', 500, 50, 100, 100, 'ellipse', 'Logo']);
  assert.strictEqual(pic.image.mime, 'image/png');
  assert.strictEqual(pic.image.bytes.constructor, Uint8Array);
  assert.deepStrictEqual(Array.from(pic.image.bytes.slice(0, 4)), [0x89, 0x50, 0x4e, 0x47]);
  assert.deepStrictEqual(pic.image.crop, { l: 0.1, t: 0.05, r: 0.1, b: 0 });
  assert.strictEqual(pic.image.alpha, 0.6);
  assert.deepStrictEqual(pic.line, { color: [0, 0, 0], alpha: 1, width: 1, dash: 'solid' });
  const st = by('Styled');
  assert.strictEqual(st.type, 'shape');
  assert.ok(near(st.fill, hexRgb('C0504D'), 0.002));
  assert.strictEqual(st.line.width, 2);
  assert.ok(st.line.color[0] < 0.75 && st.line.color[0] > 0.4, 'accent2 shaded 50% (linear light): ' + st.line.color);
  assert.deepStrictEqual([st.text.paragraphs[0].runs[0].color, st.text.paragraphs[0].runs[0].font], [[1, 1, 1], 'Verdana']);
  const gr = by('Grad');
  assert.deepStrictEqual([gr.fill, gr.gradient.angle, gr.gradient.stops.length, gr.line], [[0.5, 0, 0.5], 0, 2, null]);
  const ff = by('Freeform');
  assert.strictEqual(ff.geometry, 'custom');
  const cmds = ff.path[0].cmds;
  assert.deepStrictEqual(cmds.slice(0, 3), [['M', 0, 0], ['L', 100, 0], ['C', 100, 50, 50, 100, 0, 100]]);
  const arc = cmds[3];
  assert.strictEqual(arc[0], 'C');
  assert.ok(Math.abs(arc[5] + 50) < 0.01 && Math.abs(arc[6] - 50) < 0.01, 'quarter arc ends at (-50, 50): ' + arc);
  assert.deepStrictEqual(cmds[cmds.length - 1], ['Z']);
  assert.ok(by('Fallback Shape') && !by('Choice Shape'), 'mc:Fallback preferred');
  assert.ok(!by('Hidden'), 'hidden shapes skipped');
  const gb = by('Garbage');
  assert.deepStrictEqual([gb.x, gb.y, gb.w, gb.h, gb.rot], [0, 0, 0, 0, 0]);
});

test('tables with the built-in default style, charts and SmartArt drawings', async () => {
  const s = (await deck()).slides[0];
  const tbl = s.shapes.find((x) => x.type === 'table');
  assert.deepStrictEqual([tbl.x, tbl.y, tbl.w, tbl.h], [400, 250, 300, 100]);
  const T = tbl.table;
  assert.deepStrictEqual(T.cols, [150, 150]);
  assert.deepStrictEqual(T.rows.map((r) => r.height), [29.2, 29.2, 29.2]);
  const h0 = T.rows[0].cells[0];
  assert.deepStrictEqual([h0.text, h0.bold, h0.color], ['Name', true, [1, 1, 1]]);
  assert.ok(near(h0.fill, hexRgb('4F81BD'), 0.002), 'header = accent1');
  assert.strictEqual(h0.paragraphs[0].runs[0].bold, true);
  assert.deepStrictEqual(h0.paragraphs[0].runs[0].color, [1, 1, 1]);
  assert.strictEqual(h0.borders.b.width, 3);
  assert.strictEqual(h0.borders.t.width, 1);
  const m = T.rows[1].cells[0];
  assert.deepStrictEqual([m.text, m.gridSpan, m.anchor, m.color], ['Merged', 2, 'ctr', [0, 0, 0]]);
  assert.ok(m.fill[0] > 0.7 && m.fill[2] > 0.85, 'band1H = accent1 tint 40%: ' + m.fill);
  assert.strictEqual(T.rows[1].cells[1].hMerge, true);
  const a = T.rows[2].cells[0];
  assert.deepStrictEqual([a.fill, a.borders.l.color, a.borders.l.width, a.margins.l, a.paragraphs[0].runs[0].bold], [[1, 1, 0], [1, 0, 0], 3, 0, false]);
  const b = T.rows[2].cells[1];
  assert.ok(b.fill[2] > 0.9 && b.fill[0] > 0.85, 'band2H keeps the wholeTbl tint 20%: ' + b.fill);
  const ch = s.shapes.find((x) => x.type === 'chart');
  assert.deepStrictEqual([ch.x, ch.y, ch.w, ch.h], [0, 0, 200, 150]);
  assert.deepStrictEqual([ch.chart.kind, ch.chart.barDir, ch.chart.title], ['bar', 'col', 'Revenue']);
  assert.deepStrictEqual(ch.chart.series.map((x) => [x.name, x.categories, x.values]), [['2023', ['Q1', 'Q2', 'Q3'], [1.5, null, 3]], ['2024', [], [2, 4, 6]]]);
  assert.ok(near(ch.chart.series[0].color, hexRgb('123456'), 0.002));
  assert.ok(near(ch.chart.series[1].color, hexRgb('C0504D'), 0.002), 'second series defaults to accent2');
  const dg = s.shapes.find((x) => x.name === 'Diagram 49');
  assert.strictEqual(dg.type, 'group');
  assert.strictEqual(dg.children.length, 2);
  const [box, label] = dg.children;
  assert.deepStrictEqual([box.geometry, box.x, box.y, box.w, box.h, box.line], ['roundRect', 500, 400, 100, 50, null]);
  assert.ok(near(box.fill, hexRgb('4F81BD'), 0.002));
  assert.deepStrictEqual([label.type, label.x, label.y, label.text.paragraphs[0].runs[0].text, label.text.paragraphs[0].runs[0].size, label.text.paragraphs[0].runs[0].color], ['text', 502.44, 402.44, 'Plan', 14, [1, 1, 1]]);
});

test('colour map overrides (dark layout) and showMasterSp="0"', async () => {
  const s = (await deck()).slides[2];
  assert.deepStrictEqual(s.shapes.map((x) => x.name), ['Title 1'], 'no master graphics on a showMasterSp="0" layout');
  const t = s.shapes[0];
  assert.deepStrictEqual([t.x, t.y], [36, 157.48]);
  assert.deepStrictEqual(t.text.paragraphs[0].runs[0].color, [1, 1, 1], 'tx1 maps to lt1');
});

test('read(): layouts option, binary .ppt and non-presentations', async () => {
  const d = await P.read(await buildDeck(), { layouts: true });
  assert.deepStrictEqual(d.layouts.map((l) => l.name), ['Title and Content', 'Dark Title Only']);
  const ph = d.layouts[0].shapes.filter((x) => x.placeholder);
  assert.deepStrictEqual(ph.map((x) => [x.name, x.x, x.y]), [['Title 1', 36, 21.63], ['Content Placeholder 2', 36, 126]]);
  assert.deepStrictEqual(d.layouts[0].shapes.find((x) => x.name === 'Page Number').text.paragraphs[0].runs.map((r) => r.text), ['Page ', '\u2039#\u203A'], 'layouts keep the field placeholder');
  assert.strictEqual(ph[1].text.paragraphs[0].runs[0].size, 24);
  const ole = new Uint8Array(512); ole.set([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]);
  await assert.rejects(P.read(ole), (e) => e.code === 'PPT_BINARY');
  await assert.rejects(P.read(new TextEncoder().encode('hello')), (e) => e.code === 'NOT_PPTX');
  await assert.rejects(P.read(await O.zip([{ name: 'word/document.xml', data: '<w:document/>' }])), (e) => e.code === 'NOT_PPTX');
});

test('helpers: guide formulas, auto-numbering, preset colours', () => {
  const { evalFmla, autoNumText, presetRgb } = P._internal;
  const V = { w: 1000, h: 500, a: 30 };
  assert.strictEqual(evalFmla('*/ w 1 2', V), 500);
  assert.strictEqual(evalFmla('+- w h 100', V), 1400);
  assert.strictEqual(evalFmla('pin 0 a 20', V), 20);
  assert.strictEqual(evalFmla('?: -1 5 7', V), 7);
  assert.ok(Math.abs(evalFmla('sin 100 5400000', V) - 100) < 1e-9);
  assert.deepStrictEqual(['arabicPeriod', 'alphaLcParenR', 'romanUcPeriod', 'alphaUcParenBoth', 'arabicPlain', 'circleNumDbPlain'].map((t) => autoNumText(t, 3)), ['3.', 'c)', 'III.', '(C)', '3', '\u2462']);
  assert.strictEqual(autoNumText('alphaLcPeriod', 28), 'bb.');
  assert.deepStrictEqual(presetRgb('dkBlue'), [0, 0, 139 / 255]);
  assert.deepStrictEqual(presetRgb('ltGray'), hexRgb('D3D3D3'));
  assert.deepStrictEqual(presetRgb('red'), [1, 0, 0]);
});

test('write -> read round trip: package parts, text, images, shapes, notes, hidden slides', async () => {
  const png = png1x1();
  const bytes = await P.write({
    slideWidth: 720, slideHeight: 405, title: 'Deck & co',
    slides: [
      { background: [0.9, 0.9, 1],
        images: [{ bytes: png, x: 10, y: 20, w: 100, h: 50, crop: { l: 0.1 }, alt: 'pixel' }, { bytes: png, x: 200, y: 20, w: 10, h: 10 }],
        shapes: [{ geometry: 'ellipse', x: 300, y: 100, w: 80, h: 40, fill: '#FF0000', line: { color: [0, 0, 1], width: 2, dash: 'dash' } },
          { geometry: 'line', x1: 400, y1: 300, x2: 200, y2: 250, line: { color: [0, 128, 0], width: 1.5 } }, { geometry: 'nonsense', x: 0, y: 0, w: 5, h: 5 }],
        texts: [{ x: 50, y: 150, w: 300, h: 100, anchor: 'ctr', fill: [1, 1, 0], paragraphs: [
          { text: 'Hello\nWorld <&>', size: 24, bold: true, color: [1, 0, 0], align: 'center', font: 'Arial' },
          { runs: [{ text: 'a', italic: true, size: 12 }, { text: 'b', underline: true, link: 'https://example.com/x?y=1&z=2' }] },
          { text: 'Bullet', bullet: true }, { text: 'Num', bullet: 'number' }, { text: '' }] }],
        notes: 'My notes\nSecond line' },
      { hidden: true, texts: [{ x: 0, y: 0, w: 100, h: 20, paragraphs: [{ text: 'x\u0001y', size: 10 }] }] },
      {},
    ],
  });
  const files = await O.unzip(bytes);
  for (const p of ['[Content_Types].xml', '_rels/.rels', 'docProps/core.xml', 'docProps/app.xml', 'ppt/presentation.xml', 'ppt/_rels/presentation.xml.rels', 'ppt/slideMasters/slideMaster1.xml',
    'ppt/slideLayouts/slideLayout1.xml', 'ppt/theme/theme1.xml', 'ppt/slides/slide3.xml', 'ppt/notesSlides/notesSlide1.xml', 'ppt/notesMasters/notesMaster1.xml', 'ppt/theme/theme2.xml',
    'ppt/presProps.xml', 'ppt/viewProps.xml', 'ppt/tableStyles.xml', 'ppt/media/image1.png']) assert.ok(files.has(p), p);
  assert.ok(!files.has('ppt/media/image2.png'), 'identical image stored once');
  const pres = O.utf8(files.get('ppt/presentation.xml'));
  const order = ['sldMasterIdLst', 'notesMasterIdLst', 'sldIdLst', 'sldSz', 'notesSz', 'defaultTextStyle'].map((n) => pres.indexOf('<p:' + n));
  assert.ok(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), 'schema element order ' + order);
  const ct = O.utf8(files.get('[Content_Types].xml'));
  assert.match(ct, /Extension="png"/);
  assert.match(ct, /notesSlide1\.xml" ContentType="application\/vnd\.openxmlformats-officedocument\.presentationml\.notesSlide\+xml"/);
  const d = await P.read(bytes);
  assert.deepStrictEqual([d.slideWidth, d.slideHeight, d.slides.length, d.warnings], [720, 405, 3, []]);
  const s = d.slides[0];
  assert.ok(near(s.background.color, [0.9, 0.9, 1], 0.003));
  assert.deepStrictEqual(s.shapes.map((x) => x.type), ['image', 'image', 'shape', 'line', 'shape', 'shape']);
  const [im] = s.shapes;
  assert.deepStrictEqual([im.x, im.y, im.w, im.h, im.alt, im.image.crop, im.image.mime], [10, 20, 100, 50, 'pixel', { l: 0.1, t: 0, r: 0, b: 0 }, 'image/png']);
  const el = s.shapes[2];
  assert.deepStrictEqual([el.geometry, el.x, el.y, el.w, el.h, el.fill, el.line.color, el.line.width, el.line.dash], ['ellipse', 300, 100, 80, 40, [1, 0, 0], [0, 0, 1], 2, 'dash']);
  assert.deepStrictEqual(s.shapes[3].points, [400, 300, 200, 250]);
  assert.ok(near(s.shapes[3].line.color, [0, 128 / 255, 0], 0.003));
  assert.strictEqual(s.shapes[4].geometry, 'rect', 'unknown preset falls back to rect');
  const tb = s.shapes[5];
  assert.deepStrictEqual([tb.x, tb.y, tb.w, tb.h, tb.text.anchor, tb.fill], [50, 150, 300, 100, 'ctr', [1, 1, 0]]);
  const ps = tb.text.paragraphs;
  assert.deepStrictEqual(ps[0].runs.map((r) => r.text), ['Hello', '\n', 'World <&>']);
  assert.deepStrictEqual([ps[0].align, ps[0].runs[0].size, ps[0].runs[0].bold, ps[0].runs[0].color, ps[0].runs[0].font], ['center', 24, true, [1, 0, 0], 'Arial']);
  assert.deepStrictEqual(ps[1].runs.map((r) => [r.text, r.italic, r.underline, r.size, r.link]), [['a', true, false, 12, null], ['b', false, true, 18, 'https://example.com/x?y=1&z=2']]);
  assert.deepStrictEqual([ps[1].runs[0].font, ps[1].runs[0].color], ['Calibri', [0, 0, 0]], 'defaults from the master otherStyle and theme');
  assert.strictEqual(ps[2].bullet.char, '\u2022');
  assert.deepStrictEqual([ps[3].bullet.text, ps[4].runs.length], ['1.', 0]);
  assert.strictEqual(s.notes, 'My notes\nSecond line');
  assert.deepStrictEqual([d.slides[1].hidden, d.slides[1].shapes[0].text.paragraphs[0].runs[0].text], [true, 'xy']);
  assert.deepStrictEqual([d.slides[2].shapes, d.slides[2].notes], [[], '']);
  // every XML part starts with a declaration and a root element (no stray text)
  for (const [name, data] of files) if (/\.(xml|rels)$/.test(name)) assert.ok(/^<\?xml[^>]*\?>\s*<[A-Za-z]/.test(O.utf8(data)), name);
});

test('large decks stay fast (60 slides x 40 text boxes)', async () => {
  const slides = [];
  for (let i = 0; i < 60; i++) {
    const texts = [];
    for (let k = 0; k < 40; k++) texts.push({ x: (k % 8) * 90, y: Math.floor(k / 8) * 80, w: 85, h: 70, paragraphs: [{ text: 'Slide ' + i + ' box ' + k, size: 12 }, { text: 'second line', bullet: true }] });
    slides.push({ texts, notes: 'n' + i });
  }
  const t0 = Date.now();
  const d = await P.read(await P.write({ slides }));
  assert.strictEqual(d.slides.length, 60);
  assert.strictEqual(d.slides[59].shapes.length, 40);
  assert.strictEqual(d.slides[59].shapes[39].text.paragraphs[0].runs[0].text, 'Slide 59 box 39');
  assert.ok(Date.now() - t0 < 10000, 'took ' + (Date.now() - t0) + 'ms');
});

// Real PowerPoint themes on this Mac (read-only; skipped when absent)
const THEMES = '/Applications/Microsoft PowerPoint.app/Contents/Resources/Office Themes';
const themeFiles = fs.existsSync(THEMES) ? fs.readdirSync(THEMES).filter((f) => /\.thmx$/i.test(f)).map((f) => THEMES + '/' + f) : [];
test('reads every .thmx theme (masters, layouts, theme) without throwing', { skip: !themeFiles.length && 'PowerPoint themes not installed' }, async () => {
  let layouts = 0;
  for (const f of themeFiles) {
    const d = await P.read(new Uint8Array(fs.readFileSync(f)), { layouts: true });
    assert.deepStrictEqual(d.slides, [], f);
    assert.ok(d.slideWidth > 0 && d.slideHeight > 0, f);
    assert.ok(d.layouts.length > 0, f);
    layouts += d.layouts.length;
    for (const l of d.layouts) {
      const walk = (list) => { for (const s of list) {
        assert.ok([s.x, s.y, s.w, s.h, s.rot].every(Number.isFinite), f + ' ' + l.name + ' ' + s.name);
        if (s.text) for (const p of s.text.paragraphs) for (const r of p.runs) assert.ok(typeof r.font === 'string' && r.size > 0 && r.color.length === 3, f + ' ' + s.name);
        if (s.children) walk(s.children);
      } };
      walk(l.shapes);
      assert.ok(l.background.color || l.background.image, f + ' background');
    }
  }
  assert.ok(layouts > themeFiles.length);
});

test('a slide built on the real Office master inherits its fonts, sizes and positions', { skip: !fs.existsSync(THEMES + '/Office Theme.thmx') && 'not installed' }, async () => {
  const src = await O.unzip(new Uint8Array(fs.readFileSync(THEMES + '/Office Theme.thmx')));
  const entries = [];
  for (const [name, data] of src) if (/^theme\//.test(name) && !/presentation\.xml/.test(name)) entries.push({ name, data });
  const presXml = O.utf8(src.get('theme/presentation.xml')).replace('</p:sldMasterIdLst>', '</p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId99"/></p:sldIdLst>');
  const layoutRels = O.utf8(src.get('theme/slideMasters/_rels/slideMaster1.xml.rels'));
  const layout2 = /Target="\.\.\/slideLayouts\/(slideLayout2\.xml)"/.exec(layoutRels)[1];
  entries.push(
    { name: '_rels/.rels', data: rels([['rId1', 'officeDocument', 'theme/presentation.xml']]) },
    { name: '[Content_Types].xml', data: O.utf8(src.get('[Content_Types].xml')) },
    { name: 'theme/presentation.xml', data: presXml },
    { name: 'theme/_rels/presentation.xml.rels', data: O.utf8(src.get('theme/_rels/presentation.xml.rels')).replace('</Relationships>', '<Relationship Id="rId99" Type="' + RT + 'slide" Target="slides/slide1.xml"/></Relationships>') },
    { name: 'theme/slides/slide1.xml', data: HEAD + '<p:sld ' + NSP + '><p:cSld><p:spTree>' + GRP + ph(2, 'Title 1', '<p:ph type="title"/>', '', txt(para(run('Real master')))) +
      ph(3, 'Content 2', '<p:ph idx="1"/>', '', txt(para(run('Level one')) + para(run('Level two'), '<a:pPr lvl="1"/>'))) + '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>' },
    { name: 'theme/slides/_rels/slide1.xml.rels', data: rels([['rId1', 'slideLayout', '../slideLayouts/' + layout2]]) });
  const d = await P.read(await O.zip(entries));
  assert.deepStrictEqual(d.warnings, []);
  const themeXml = O.utf8(src.get('theme/theme/theme1.xml'));
  const major = /<a:majorFont>\s*<a:latin typeface="([^"]+)"/.exec(themeXml)[1], minor = /<a:minorFont>\s*<a:latin typeface="([^"]+)"/.exec(themeXml)[1];
  const [title, content] = d.slides[0].shapes.filter((s) => s.source === 'slide');
  assert.strictEqual(title.text.paragraphs[0].runs[0].font, major);
  assert.ok(title.text.paragraphs[0].runs[0].size >= 28);
  assert.ok(title.w > 0 && title.h > 0 && content.w > 0 && content.y > title.y);
  const [l1, l2] = content.text.paragraphs;
  assert.strictEqual(l1.runs[0].font, minor);
  assert.ok(l1.bullet && l2.bullet && l2.marginLeft > l1.marginLeft && l1.runs[0].size > l2.runs[0].size);
});
