/*
 * pdf-fontprog.js - BTFontProg: dependency-free font program parsers for the BlueTEXT PDF engine.
 * TrueType / OpenType (glyf, CFF or CFF2 outlines, .ttc collections), bare CFF (Type1C and
 * CID-keyed) and Type 1 (PDF FontFile with Length1/Length2, PFA text, PFB segments) -> glyph
 * outlines, advance widths, glyph names, built-in encodings and cmaps.
 * Plain ES2020, no modules, no dependencies; files never leave the browser.
 * Exposes window.BTFontProg (and module.exports under Node).
 *
 * API
 *   BTFontProg.parse(bytes: Uint8Array|ArrayBuffer, kind: 'truetype'|'opentype'|'cff'|'type1'|'auto',
 *                    opts?: {length1?, length2?, index?}) -> FontProgram | null
 *       Never throws; null when nothing usable was found. The magic bytes win over `kind` (PDF files
 *       often mislabel their fonts): sfnt (00010000 / 'true' / 'OTTO'), 'ttcf' collections
 *       (opts.index, default 0), CFF (major version 1; CFF2 = 2), Type 1 ('%!', PFB 0x80 0x01 or an
 *       eexec section). opts.length1/length2 are the PDF /Length1 /Length2 hints (used when they are
 *       consistent with the data, otherwise the eexec section is searched for).
 *   BTFontProg.detect(bytes) -> 'truetype'|'opentype'|'ttc'|'cff'|'type1'|null
 *   BTFontProg.pathBBox(cmds) -> [xMin, yMin, xMax, yMax] | null       (control points included)
 *   BTFontProg.transformPath(cmds, [a,b,c,d,e,f]) -> new cmds            (x' = a*x + c*y + e, y' = b*x + d*y + f)
 *   BTFontProg.STANDARD_STRINGS   the 391 CFF standard strings (SID -> glyph name)
 *   BTFontProg.STANDARD_ENCODING, BTFontProg.EXPERT_ENCODING   Array(256) of glyph names ('' = none)
 *   BTFontProg.MAC_GLYPH_NAMES    the 258 standard Macintosh glyph names ('post' formats 1 and 2)
 *
 * FontProgram (every method accepts any argument and never throws)
 *   format: 'truetype'|'cff'|'type1'     'cff' also for OpenType fonts with a 'CFF '/'CFF2' table
 *   unitsPerEm                            head.unitsPerEm (sfnt) or 1/FontMatrix[0] (bare CFF, Type 1)
 *   fontMatrix: [6]                       glyph units -> text space ([1/upm,0,0,1/upm,0,0] for glyf fonts;
 *                                         CFF / Type 1: the program's FontMatrix, usually [0.001,0,0,0.001,0,0];
 *                                         a CFF table inside OpenType without a FontMatrix uses 1/head.unitsPerEm.
 *                                         CID-keyed glyphs whose Font DICT has another FontMatrix are already
 *                                         mapped into FD 0's glyph space, so this one matrix fits every glyph)
 *   numGlyphs, isCIDKeyed, name (PostScript name or ''), bbox ([4] font bbox in glyph units | null)
 *   warnings: string[]                    problems met while parsing or drawing (capped)
 *   gidForName(name) -> gid|-1            CFF charset, Type 1 CharStrings order, TrueType 'post' table
 *                                         (-1 for CID-keyed and CFF2 fonts: they have no glyph names)
 *   gidForCid(cid) -> gid|-1              CID-keyed CFF via its charset; otherwise identity if < numGlyphs
 *   gidForCode(code) -> gid|-1            built-in encoding (Type 1 /Encoding, CFF Encoding); -1 if none
 *   nameForGid(gid) -> string|null
 *   cmapTables: [{platformId, encodingId, format}]
 *   cmap(platformId, encodingId) -> null | (code) => gid   (0 = unmapped; gid not range-checked)
 *                                         formats 0, 2, 4, 6, 10, 12, 13 (14 = variation sequences is skipped)
 *   unicodeToGid(u) -> gid|-1             via the (3,10), (0,6), (0,4), (3,1), (0,3..0) subtables
 *   gidToUnicode(gid) -> number|undefined reverse of those (prefers non-PUA code points, then the lowest)
 *   builtinEncoding: Array(256) of glyph names (undefined = unmapped or .notdef) | null (TrueType,
 *                                         CID-keyed CFF, CFF2). Predefined CFF encodings list every name.
 *   glyphPath(gid) -> cmds|null           GLYPH UNITS, y up: ['M',x,y] ['L',x,y] ['Q',cx,cy,x,y]
 *                                         ['C',x1,y1,x2,y2,x,y] ['Z']; [] for blank glyphs; null when the
 *                                         glyph is missing or broken. Cached per gid: do not mutate it.
 *                                         TrueType outlines are moved by hmtx lsb - glyph xMin (FreeType /
 *                                         Acrobat phantom-point rule; USE_MY_METRICS components lend theirs).
 *                                         CFF2 / variable fonts: the default instance (blend deltas dropped).
 *   advanceWidth(gid) -> number|null      glyph units (hmtx; else CFF / Type 1 charstring width)
 *
 * Example
 *   const fp = BTFontProg.parse(bytes, 'auto');
 *   const gid = fp.unicodeToGid(0x41);
 *   const path = BTFontProg.transformPath(fp.glyphPath(gid), fp.fontMatrix);   // text-space units
 */
(function (root) {
  'use strict';

  const MAX_OPS = 100000;          // charstring operators per glyph, subroutines included
  const MAX_SUBR_DEPTH = 10;       // Type 1 / Type 2 subroutine nesting
  const MAX_COMPONENT_DEPTH = 8;   // TrueType composite nesting
  const MAX_COMPONENTS = 4000;     // components expanded per top-level composite glyph
  const MAX_WARNINGS = 40;
  const STACK_MAX = 520;           // Type 2 allows 48 (CFF2: 513); be lenient
  const DEFAULT_MATRIX = [0.001, 0, 0, 0.001, 0, 0];
  const Z = Object.freeze(['Z']);

  // ---------- byte helpers (reads past the end yield 0, never throw) ----------
  const u16 = (b, p) => ((b[p] | 0) << 8) | (b[p + 1] | 0);
  const s16 = (b, p) => ((((b[p] | 0) << 24) >> 16) | (b[p + 1] | 0));
  const u32 = (b, p) => ((((b[p] | 0) << 24) | ((b[p + 1] | 0) << 16) | ((b[p + 2] | 0) << 8) | (b[p + 3] | 0)) >>> 0);
  const s32 = (b, p) => (((b[p] | 0) << 24) | ((b[p + 1] | 0) << 16) | ((b[p + 2] | 0) << 8) | (b[p + 3] | 0));
  const tag4 = (b, p) => String.fromCharCode(b[p] | 0, b[p + 1] | 0, b[p + 2] | 0, b[p + 3] | 0);
  function latin1(b, s, e) {
    let out = '';
    for (let i = s; i < e; i += 8192) out += String.fromCharCode.apply(null, b.subarray(i, Math.min(e, i + 8192)));
    return out;
  }
  function toBytes(x) {
    if (x instanceof Uint8Array) return x;
    if (typeof ArrayBuffer !== 'undefined') {
      if (x instanceof ArrayBuffer) return new Uint8Array(x);
      if (ArrayBuffer.isView(x)) return new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
    }
    if (Array.isArray(x)) return Uint8Array.from(x);
    return null;
  }
  function findStr(b, s, from, to) {
    const f = s.charCodeAt(0), L = s.length, end = Math.min(to == null ? b.length : to, b.length) - L;
    outer: for (let i = from || 0; i <= end; i++) {
      if (b[i] !== f) continue;
      for (let j = 1; j < L; j++) if (b[i + j] !== s.charCodeAt(j)) continue outer;
      return i;
    }
    return -1;
  }
  function concatBytes(list) {
    let n = 0; for (const a of list) n += a.length;
    const o = new Uint8Array(n); let p = 0; for (const a of list) { o.set(a, p); p += a.length; } return o;
  }
  function warn(list, msg) { if (list && list.length < MAX_WARNINGS) list.push(msg); }
  const isWs = (c) => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
  const isHex = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);

  // ---------- standard tables ----------
  const STANDARD_STRINGS = ('.notdef space exclam quotedbl numbersign dollar percent ampersand quoteright parenleft ' +
    'parenright asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon ' +
    'semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft ' +
    'backslash bracketright asciicircum underscore quoteleft a b c d e f g h i j k l m n o p q r s t u v w x y z ' +
    'braceleft bar braceright asciitilde exclamdown cent sterling fraction yen florin section currency quotesingle ' +
    'quotedblleft guillemotleft guilsinglleft guilsinglright fi fl endash dagger daggerdbl periodcentered paragraph ' +
    'bullet quotesinglbase quotedblbase quotedblright guillemotright ellipsis perthousand questiondown grave acute ' +
    'circumflex tilde macron breve dotaccent dieresis ring cedilla hungarumlaut ogonek caron emdash AE ordfeminine ' +
    'Lslash Oslash OE ordmasculine ae dotlessi lslash oslash oe germandbls onesuperior logicalnot mu trademark Eth ' +
    'onehalf plusminus Thorn onequarter divide brokenbar degree thorn threequarters twosuperior registered minus eth ' +
    'multiply threesuperior copyright Aacute Acircumflex Adieresis Agrave Aring Atilde Ccedilla Eacute Ecircumflex ' +
    'Edieresis Egrave Iacute Icircumflex Idieresis Igrave Ntilde Oacute Ocircumflex Odieresis Ograve Otilde Scaron ' +
    'Uacute Ucircumflex Udieresis Ugrave Yacute Ydieresis Zcaron aacute acircumflex adieresis agrave aring atilde ' +
    'ccedilla eacute ecircumflex edieresis egrave iacute icircumflex idieresis igrave ntilde oacute ocircumflex ' +
    'odieresis ograve otilde scaron uacute ucircumflex udieresis ugrave yacute ydieresis zcaron exclamsmall ' +
    'Hungarumlautsmall dollaroldstyle dollarsuperior ampersandsmall Acutesmall parenleftsuperior parenrightsuperior ' +
    'twodotenleader onedotenleader zerooldstyle oneoldstyle twooldstyle threeoldstyle fouroldstyle fiveoldstyle ' +
    'sixoldstyle sevenoldstyle eightoldstyle nineoldstyle commasuperior threequartersemdash periodsuperior ' +
    'questionsmall asuperior bsuperior centsuperior dsuperior esuperior isuperior lsuperior msuperior nsuperior ' +
    'osuperior rsuperior ssuperior tsuperior ff ffi ffl parenleftinferior parenrightinferior Circumflexsmall ' +
    'hyphensuperior Gravesmall Asmall Bsmall Csmall Dsmall Esmall Fsmall Gsmall Hsmall Ismall Jsmall Ksmall Lsmall ' +
    'Msmall Nsmall Osmall Psmall Qsmall Rsmall Ssmall Tsmall Usmall Vsmall Wsmall Xsmall Ysmall Zsmall colonmonetary ' +
    'onefitted rupiah Tildesmall exclamdownsmall centoldstyle Lslashsmall Scaronsmall Zcaronsmall Dieresissmall ' +
    'Brevesmall Caronsmall Dotaccentsmall Macronsmall figuredash hypheninferior Ogoneksmall Ringsmall Cedillasmall ' +
    'questiondownsmall oneeighth threeeighths fiveeighths seveneighths onethird twothirds zerosuperior foursuperior ' +
    'fivesuperior sixsuperior sevensuperior eightsuperior ninesuperior zeroinferior oneinferior twoinferior ' +
    'threeinferior fourinferior fiveinferior sixinferior seveninferior eightinferior nineinferior centinferior ' +
    'dollarinferior periodinferior commainferior Agravesmall Aacutesmall Acircumflexsmall Atildesmall Adieresissmall ' +
    'Aringsmall AEsmall Ccedillasmall Egravesmall Eacutesmall Ecircumflexsmall Edieresissmall Igravesmall Iacutesmall ' +
    'Icircumflexsmall Idieresissmall Ethsmall Ntildesmall Ogravesmall Oacutesmall Ocircumflexsmall Otildesmall ' +
    'Odieresissmall OEsmall Oslashsmall Ugravesmall Uacutesmall Ucircumflexsmall Udieresissmall Yacutesmall Thornsmall ' +
    'Ydieresissmall 001.000 001.001 001.002 001.003 Black Bold Book Light Medium Regular Roman Semibold').split(' ');

  function encodingFrom(pairs) {
    const e = new Array(256).fill(''), t = pairs.trim().split(/\s+/);
    for (let i = 0; i + 1 < t.length; i += 2) e[+t[i]] = t[i + 1];
    return e;
  }
  const DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
  const STANDARD_ENCODING = (() => {
    const e = encodingFrom('161 exclamdown 162 cent 163 sterling 164 fraction 165 yen 166 florin 167 section 168 currency ' +
      '169 quotesingle 170 quotedblleft 171 guillemotleft 172 guilsinglleft 173 guilsinglright 174 fi 175 fl 177 endash ' +
      '178 dagger 179 daggerdbl 180 periodcentered 182 paragraph 183 bullet 184 quotesinglbase 185 quotedblbase ' +
      '186 quotedblright 187 guillemotright 188 ellipsis 189 perthousand 191 questiondown 193 grave 194 acute ' +
      '195 circumflex 196 tilde 197 macron 198 breve 199 dotaccent 200 dieresis 202 ring 203 cedilla 205 hungarumlaut ' +
      '206 ogonek 207 caron 208 emdash 225 AE 227 ordfeminine 232 Lslash 233 Oslash 234 OE 235 ordmasculine 241 ae ' +
      '245 dotlessi 248 lslash 249 oslash 250 oe 251 germandbls');
    for (let c = 32; c <= 126; c++) e[c] = STANDARD_STRINGS[c - 31];
    return e;
  })();
  const EXPERT_ENCODING = (() => {
    const e = encodingFrom('32 space 33 exclamsmall 34 Hungarumlautsmall 36 dollaroldstyle 37 dollarsuperior ' +
      '38 ampersandsmall 39 Acutesmall 40 parenleftsuperior 41 parenrightsuperior 42 twodotenleader 43 onedotenleader ' +
      '44 comma 45 hyphen 46 period 47 fraction 58 colon 59 semicolon 60 commasuperior 61 threequartersemdash ' +
      '62 periodsuperior 63 questionsmall 65 asuperior 66 bsuperior 67 centsuperior 68 dsuperior 69 esuperior ' +
      '73 isuperior 76 lsuperior 77 msuperior 78 nsuperior 79 osuperior 82 rsuperior 83 ssuperior 84 tsuperior 86 ff ' +
      '87 fi 88 fl 89 ffi 90 ffl 91 parenleftinferior 93 parenrightinferior 94 Circumflexsmall 95 hyphensuperior ' +
      '96 Gravesmall 123 colonmonetary 124 onefitted 125 rupiah 126 Tildesmall 161 exclamdownsmall 162 centoldstyle ' +
      '163 Lslashsmall 166 Scaronsmall 167 Zcaronsmall 168 Dieresissmall 169 Brevesmall 170 Caronsmall ' +
      '172 Dotaccentsmall 175 Macronsmall 178 figuredash 179 hypheninferior 182 Ogoneksmall 183 Ringsmall ' +
      '184 Cedillasmall 188 onequarter 189 onehalf 190 threequarters 191 questiondownsmall 192 oneeighth ' +
      '193 threeeighths 194 fiveeighths 195 seveneighths 196 onethird 197 twothirds 220 centinferior ' +
      '221 dollarinferior 222 periodinferior 223 commainferior 224 Agravesmall 225 Aacutesmall 226 Acircumflexsmall ' +
      '227 Atildesmall 228 Adieresissmall 229 Aringsmall 230 AEsmall 231 Ccedillasmall 232 Egravesmall 233 Eacutesmall ' +
      '234 Ecircumflexsmall 235 Edieresissmall 236 Igravesmall 237 Iacutesmall 238 Icircumflexsmall 239 Idieresissmall ' +
      '240 Ethsmall 241 Ntildesmall 242 Ogravesmall 243 Oacutesmall 244 Ocircumflexsmall 245 Otildesmall ' +
      '246 Odieresissmall 247 OEsmall 248 Oslashsmall 249 Ugravesmall 250 Uacutesmall 251 Ucircumflexsmall ' +
      '252 Udieresissmall 253 Yacutesmall 254 Thornsmall 255 Ydieresissmall');
    for (let i = 0; i < 10; i++) { e[48 + i] = DIGITS[i] + 'oldstyle'; e[200 + i] = DIGITS[i] + 'superior'; e[210 + i] = DIGITS[i] + 'inferior'; }
    for (let c = 97; c <= 122; c++) e[c] = String.fromCharCode(c - 32) + 'small';
    return e;
  })();
  const EXPERT_CHARSET = ('.notdef space exclamsmall Hungarumlautsmall dollaroldstyle dollarsuperior ampersandsmall ' +
    'Acutesmall parenleftsuperior parenrightsuperior twodotenleader onedotenleader comma hyphen period fraction ' +
    'zerooldstyle oneoldstyle twooldstyle threeoldstyle fouroldstyle fiveoldstyle sixoldstyle sevenoldstyle ' +
    'eightoldstyle nineoldstyle colon semicolon commasuperior threequartersemdash periodsuperior questionsmall ' +
    'asuperior bsuperior centsuperior dsuperior esuperior isuperior lsuperior msuperior nsuperior osuperior ' +
    'rsuperior ssuperior tsuperior ff fi fl ffi ffl parenleftinferior parenrightinferior Circumflexsmall ' +
    'hyphensuperior Gravesmall Asmall Bsmall Csmall Dsmall Esmall Fsmall Gsmall Hsmall Ismall Jsmall Ksmall Lsmall ' +
    'Msmall Nsmall Osmall Psmall Qsmall Rsmall Ssmall Tsmall Usmall Vsmall Wsmall Xsmall Ysmall Zsmall colonmonetary ' +
    'onefitted rupiah Tildesmall exclamdownsmall centoldstyle Lslashsmall Scaronsmall Zcaronsmall Dieresissmall ' +
    'Brevesmall Caronsmall Dotaccentsmall Macronsmall figuredash hypheninferior Ogoneksmall Ringsmall Cedillasmall ' +
    'onequarter onehalf threequarters questiondownsmall oneeighth threeeighths fiveeighths seveneighths onethird ' +
    'twothirds zerosuperior onesuperior twosuperior threesuperior foursuperior fivesuperior sixsuperior ' +
    'sevensuperior eightsuperior ninesuperior zeroinferior oneinferior twoinferior threeinferior fourinferior ' +
    'fiveinferior sixinferior seveninferior eightinferior nineinferior centinferior dollarinferior periodinferior ' +
    'commainferior Agravesmall Aacutesmall Acircumflexsmall Atildesmall Adieresissmall Aringsmall AEsmall ' +
    'Ccedillasmall Egravesmall Eacutesmall Ecircumflexsmall Edieresissmall Igravesmall Iacutesmall Icircumflexsmall ' +
    'Idieresissmall Ethsmall Ntildesmall Ogravesmall Oacutesmall Ocircumflexsmall Otildesmall Odieresissmall OEsmall ' +
    'Oslashsmall Ugravesmall Uacutesmall Ucircumflexsmall Udieresissmall Yacutesmall Thornsmall Ydieresissmall').split(' ');
  const EXPERT_SUBSET_CHARSET = ('.notdef space dollaroldstyle dollarsuperior parenleftsuperior parenrightsuperior ' +
    'twodotenleader onedotenleader comma hyphen period fraction zerooldstyle oneoldstyle twooldstyle threeoldstyle ' +
    'fouroldstyle fiveoldstyle sixoldstyle sevenoldstyle eightoldstyle nineoldstyle colon semicolon commasuperior ' +
    'threequartersemdash periodsuperior asuperior bsuperior centsuperior dsuperior esuperior isuperior lsuperior ' +
    'msuperior nsuperior osuperior rsuperior ssuperior tsuperior ff fi fl ffi ffl parenleftinferior ' +
    'parenrightinferior hyphensuperior colonmonetary onefitted rupiah centoldstyle figuredash hypheninferior ' +
    'onequarter onehalf threequarters oneeighth threeeighths fiveeighths seveneighths onethird twothirds ' +
    'zerosuperior onesuperior twosuperior threesuperior foursuperior fivesuperior sixsuperior sevensuperior ' +
    'eightsuperior ninesuperior zeroinferior oneinferior twoinferior threeinferior fourinferior fiveinferior ' +
    'sixinferior seveninferior eightinferior nineinferior centinferior dollarinferior periodinferior commainferior').split(' ');
  const MAC_GLYPH_NAMES = ('.notdef .null nonmarkingreturn space exclam quotedbl numbersign dollar percent ampersand ' +
    'quotesingle parenleft parenright asterisk plus comma hyphen period slash zero one two three four five six seven ' +
    'eight nine colon semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z ' +
    'bracketleft backslash bracketright asciicircum underscore grave a b c d e f g h i j k l m n o p q r s t u v w x y ' +
    'z braceleft bar braceright asciitilde Adieresis Aring Ccedilla Eacute Ntilde Odieresis Udieresis aacute agrave ' +
    'acircumflex adieresis atilde aring ccedilla eacute egrave ecircumflex edieresis iacute igrave icircumflex ' +
    'idieresis ntilde oacute ograve ocircumflex odieresis otilde uacute ugrave ucircumflex udieresis dagger degree ' +
    'cent sterling section bullet paragraph germandbls registered copyright trademark acute dieresis notequal AE ' +
    'Oslash infinity plusminus lessequal greaterequal yen mu partialdiff summation product pi integral ordfeminine ' +
    'ordmasculine Omega ae oslash questiondown exclamdown logicalnot radical florin approxequal Delta guillemotleft ' +
    'guillemotright ellipsis nonbreakingspace Agrave Atilde Otilde OE oe endash emdash quotedblleft quotedblright ' +
    'quoteleft quoteright divide lozenge ydieresis Ydieresis fraction currency guilsinglleft guilsinglright fi fl ' +
    'daggerdbl periodcentered quotesinglbase quotedblbase perthousand Acircumflex Ecircumflex Aacute Edieresis Egrave ' +
    'Iacute Icircumflex Idieresis Igrave Oacute Ocircumflex apple Ograve Uacute Ucircumflex Ugrave dotlessi circumflex ' +
    'tilde macron breve dotaccent ring cedilla hungarumlaut ogonek caron Lslash lslash Scaron scaron Zcaron zcaron ' +
    'brokenbar Eth eth Yacute yacute Thorn thorn minus multiply onesuperior twosuperior threesuperior onehalf ' +
    'onequarter threequarters franc Gbreve gbreve Idotaccent Scedilla scedilla Cacute cacute Ccaron ccaron dcroat').split(' ');

  // ---------- path helpers ----------
  function transformPath(cmds, m) {
    if (!cmds) return cmds;
    const a = +m[0], b = +m[1], c = +m[2], d = +m[3], e = +m[4] || 0, f = +m[5] || 0, out = new Array(cmds.length);
    for (let i = 0; i < cmds.length; i++) {
      const k = cmds[i];
      switch (k[0]) {
        case 'M': case 'L': out[i] = [k[0], a * k[1] + c * k[2] + e, b * k[1] + d * k[2] + f]; break;
        case 'Q': out[i] = ['Q', a * k[1] + c * k[2] + e, b * k[1] + d * k[2] + f, a * k[3] + c * k[4] + e, b * k[3] + d * k[4] + f]; break;
        case 'C': out[i] = ['C', a * k[1] + c * k[2] + e, b * k[1] + d * k[2] + f, a * k[3] + c * k[4] + e, b * k[3] + d * k[4] + f,
          a * k[5] + c * k[6] + e, b * k[5] + d * k[6] + f]; break;
        default: out[i] = k;
      }
    }
    return out;
  }
  function pathBBox(cmds) {
    if (!cmds) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const k of cmds) for (let i = 1; i + 1 < k.length; i += 2) {
      const x = k[i], y = k[i + 1];
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    return x0 <= x1 ? [x0, y0, x1, y1] : null;
  }
  function pathIsFinite(cmds) {
    for (const k of cmds) for (let i = 1; i < k.length; i++) if (!Number.isFinite(k[i])) return false;
    return true;
  }
  function mulMatrix(m, n) {   // apply m, then n
    return [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
      m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
  }
  function invMatrix(m) {
    const det = m[0] * m[3] - m[1] * m[2];
    if (!det) return null;
    return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
  }
  function saneMatrix(m) {
    if (!m || m.length < 6) return null;
    const r = m.slice(0, 6).map(Number);
    if (!r.every(Number.isFinite)) return null;
    const det = Math.abs(r[0] * r[3] - r[1] * r[2]);
    return det > 1e-14 && det < 1e8 ? r : null;
  }
  const sameMatrix = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 1e-9 * Math.max(1, Math.abs(v)));
  function upmFromMatrix(m) {
    const s = Math.hypot(m[0], m[1]);
    const u = s ? Math.round(1 / s) : 0;
    return u >= 16 && u <= 65536 ? u : 1000;
  }

  // Shared path builder state for the charstring interpreters. move() is lazy: a subpath only
  // starts ('M') at the first drawing operator, and a new moveto closes the previous subpath.
  function pathState(widthOnly) {
    return { sp: 0, x: 0, y: 0, open: false, path: [], haveWidth: false, width: 0, widthOnly: !!widthOnly, done: false, ops: 0, seac: null };
  }
  function pMove(st, x, y) { if (st.open) { st.path.push(Z); st.open = false; } st.x = x; st.y = y; }
  function pLine(st, x, y) {
    if (!st.open) { st.path.push(['M', st.x, st.y]); st.open = true; }
    st.x = x; st.y = y; st.path.push(['L', x, y]);
  }
  function pCurve(st, x1, y1, x2, y2, x3, y3) {
    if (!st.open) { st.path.push(['M', st.x, st.y]); st.open = true; }
    st.x = x3; st.y = y3; st.path.push(['C', x1, y1, x2, y2, x3, y3]);
  }
  function pCurveRel(st, a, b, c, d, e, f) {
    const x1 = st.x + a, y1 = st.y + b, x2 = x1 + c, y2 = y1 + d;
    pCurve(st, x1, y1, x2, y2, x2 + e, y2 + f);
  }
  function pClose(st) { if (st.open) { st.path.push(Z); st.open = false; } }
  function composeSeac(path, getPath, bgid, agid, dx, dy) {
    const out = path.slice(), base = bgid >= 0 ? getPath(bgid) : null, acc = agid >= 0 ? getPath(agid) : null;
    if (base) for (const k of base) out.push(k);
    if (acc) for (const k of transformPath(acc, [1, 0, 0, 1, dx, dy])) out.push(k);
    return out;
  }

  // ---------- Type 2 charstrings (CFF / CFF2) ----------
  const T2_STACK = new Float64Array(STACK_MAX + 8);
  const subrBias = (n) => (n < 1240 ? 107 : n < 33900 ? 1131 : 32768);

  function t2TakeWidth(st, extra) {
    st.haveWidth = true;
    if (extra && st.sp > 0) { st.width = st.nom + st.stack[0]; st.stack.copyWithin(0, 1, st.sp); st.sp--; } else st.width = st.dflt;
    if (st.widthOnly) st.done = true;
  }
  function t2Run(st, b, s, e, depth) {
    const S = st.stack;
    let p = s;
    while (p < e) {
      if (++st.ops > MAX_OPS) throw new Error('charstring too long');
      const v = b[p++];
      if (v >= 32 || v === 28) {
        let n;
        if (v === 28) { n = s16(b, p); p += 2; }
        else if (v <= 246) n = v - 139;
        else if (v <= 250) n = (v - 247) * 256 + (b[p++] | 0) + 108;
        else if (v <= 254) n = -(v - 251) * 256 - (b[p++] | 0) - 108;
        else { n = s32(b, p) / 65536; p += 4; }
        if (st.sp < STACK_MAX) S[st.sp++] = n;
        continue;
      }
      let sp = st.sp;
      switch (v) {
        case 1: case 3: case 18: case 23:                           // hstem vstem hstemhm vstemhm
          if (!st.haveWidth) { t2TakeWidth(st, sp & 1); if (st.done) return; sp = st.sp; }
          st.nStems += sp >> 1; st.sp = 0; break;
        case 19: case 20:                                           // hintmask cntrmask
          if (!st.haveWidth) { t2TakeWidth(st, sp & 1); if (st.done) return; sp = st.sp; }
          st.nStems += sp >> 1; st.sp = 0;
          p += (st.nStems + 7) >> 3; break;
        case 21:                                                    // rmoveto
          if (!st.haveWidth) { t2TakeWidth(st, sp > 2); if (st.done) return; sp = st.sp; }
          if (sp >= 2) pMove(st, st.x + S[sp - 2], st.y + S[sp - 1]);
          st.sp = 0; break;
        case 22:                                                    // hmoveto
          if (!st.haveWidth) { t2TakeWidth(st, sp > 1); if (st.done) return; sp = st.sp; }
          if (sp >= 1) pMove(st, st.x + S[sp - 1], st.y);
          st.sp = 0; break;
        case 4:                                                     // vmoveto
          if (!st.haveWidth) { t2TakeWidth(st, sp > 1); if (st.done) return; sp = st.sp; }
          if (sp >= 1) pMove(st, st.x, st.y + S[sp - 1]);
          st.sp = 0; break;
        case 5:                                                     // rlineto
          for (let i = 0; i + 1 < sp; i += 2) pLine(st, st.x + S[i], st.y + S[i + 1]);
          st.sp = 0; break;
        case 6: case 7: {                                           // hlineto vlineto
          let h = v === 6;
          for (let i = 0; i < sp; i++, h = !h) { if (h) pLine(st, st.x + S[i], st.y); else pLine(st, st.x, st.y + S[i]); }
          st.sp = 0; break;
        }
        case 8:                                                     // rrcurveto
          for (let i = 0; i + 5 < sp; i += 6) pCurveRel(st, S[i], S[i + 1], S[i + 2], S[i + 3], S[i + 4], S[i + 5]);
          st.sp = 0; break;
        case 24: {                                                  // rcurveline
          let i = 0;
          for (; i + 7 < sp; i += 6) pCurveRel(st, S[i], S[i + 1], S[i + 2], S[i + 3], S[i + 4], S[i + 5]);
          if (i + 1 < sp) pLine(st, st.x + S[i], st.y + S[i + 1]);
          st.sp = 0; break;
        }
        case 25: {                                                  // rlinecurve
          let i = 0;
          for (; i + 7 < sp; i += 2) pLine(st, st.x + S[i], st.y + S[i + 1]);
          if (i + 5 < sp) pCurveRel(st, S[i], S[i + 1], S[i + 2], S[i + 3], S[i + 4], S[i + 5]);
          st.sp = 0; break;
        }
        case 26: {                                                  // vvcurveto
          let i = 0, d1 = 0;
          if (sp & 1) { d1 = S[0]; i = 1; }
          for (; i + 3 < sp; i += 4) { pCurveRel(st, d1, S[i], S[i + 1], S[i + 2], 0, S[i + 3]); d1 = 0; }
          st.sp = 0; break;
        }
        case 27: {                                                  // hhcurveto
          let i = 0, d1 = 0;
          if (sp & 1) { d1 = S[0]; i = 1; }
          for (; i + 3 < sp; i += 4) { pCurveRel(st, S[i], d1, S[i + 1], S[i + 2], S[i + 3], 0); d1 = 0; }
          st.sp = 0; break;
        }
        case 30: case 31: {                                         // vhcurveto hvcurveto
          let h = v === 31;
          for (let i = 0; i + 3 < sp; i += 4, h = !h) {
            const last = sp - i === 5 ? S[i + 4] : 0;
            if (h) pCurveRel(st, S[i], 0, S[i + 1], S[i + 2], last, S[i + 3]);
            else pCurveRel(st, 0, S[i], S[i + 1], S[i + 2], S[i + 3], last);
          }
          st.sp = 0; break;
        }
        case 10: case 29: {                                         // callsubr callgsubr
          if (sp < 1) break;
          const local = v === 10, idx = Math.trunc(S[--st.sp]) + (local ? st.bias : st.gbias), ix = local ? st.subrs : st.gsubrs;
          if (depth < MAX_SUBR_DEPTH && idx >= 0 && idx < ix.count) {
            t2Run(st, b, ix.offs[idx], ix.offs[idx + 1], depth + 1);
            if (st.done) return;
          } else st.badCalls++;
          break;
        }
        case 11: return;                                            // return
        case 14:                                                    // endchar (optionally seac)
          if (st.cff2) { st.sp = 0; break; }
          if (!st.haveWidth) { t2TakeWidth(st, sp === 1 || sp === 5); if (st.done) return; sp = st.sp; }
          if (sp >= 4) st.seac = [S[sp - 4], S[sp - 3], S[sp - 2], S[sp - 1]];
          pClose(st); st.sp = 0; st.done = true; return;
        case 15:                                                    // vsindex (CFF2)
          if (sp >= 1) st.vsindex = Math.trunc(S[sp - 1]);
          st.sp = 0; break;
        case 16: {                                                  // blend (CFF2): keep the default values
          if (sp < 1) break;
          const n = Math.trunc(S[sp - 1]), k = st.regions ? (st.regions[st.vsindex | 0] | 0) : 0;
          const base = sp - 1 - n * (k + 1);
          st.sp = n >= 0 && base >= 0 ? base + n : 0;
          break;
        }
        case 12: {
          const op = b[p++] | 0;
          if (op >= 34 && op <= 37) {
            if (op === 35 && sp >= 12) {                            // flex
              pCurveRel(st, S[0], S[1], S[2], S[3], S[4], S[5]); pCurveRel(st, S[6], S[7], S[8], S[9], S[10], S[11]);
            } else if (op === 34 && sp >= 7) {                      // hflex
              pCurveRel(st, S[0], 0, S[1], S[2], S[3], 0); pCurveRel(st, S[4], 0, S[5], -S[2], S[6], 0);
            } else if (op === 36 && sp >= 9) {                      // hflex1
              pCurveRel(st, S[0], S[1], S[2], S[3], S[4], 0); pCurveRel(st, S[5], 0, S[6], S[7], S[8], -(S[1] + S[3] + S[7]));
            } else if (op === 37 && sp >= 11) {                     // flex1
              const dx = S[0] + S[2] + S[4] + S[6] + S[8], dy = S[1] + S[3] + S[5] + S[7] + S[9];
              const big = Math.abs(dx) > Math.abs(dy);
              pCurveRel(st, S[0], S[1], S[2], S[3], S[4], S[5]);
              pCurveRel(st, S[6], S[7], S[8], S[9], big ? S[10] : -dx, big ? -dy : S[10]);
            }
            st.sp = 0; break;
          }
          t2Arith(st, op);
          break;
        }
        default: st.sp = 0;                                         // reserved operators
      }
      if (st.done) return;
    }
  }
  function t2Arith(st, op) {
    const S = st.stack, sp = st.sp;
    const a = sp >= 2 ? S[sp - 2] : 0, c = sp >= 1 ? S[sp - 1] : 0;
    const bin = (r) => { if (sp >= 2) { S[sp - 2] = r; st.sp = sp - 1; } };
    const un = (r) => { if (sp >= 1) S[sp - 1] = r; };
    switch (op) {
      case 3: bin(a && c ? 1 : 0); break;                                 // and
      case 4: bin(a || c ? 1 : 0); break;                                 // or
      case 5: un(c ? 0 : 1); break;                                       // not
      case 9: un(Math.abs(c)); break;                                     // abs
      case 10: bin(a + c); break;                                         // add
      case 11: bin(a - c); break;                                         // sub
      case 12: bin(c ? a / c : 0); break;                                 // div
      case 14: un(-c); break;                                             // neg
      case 15: bin(a === c ? 1 : 0); break;                               // eq
      case 18: if (sp >= 1) st.sp = sp - 1; break;                        // drop
      case 20: if (sp >= 2) { (st.trans || (st.trans = new Float64Array(32)))[Math.trunc(c) & 31] = a; st.sp = sp - 2; } break; // put
      case 21: un(st.trans ? st.trans[Math.trunc(c) & 31] : 0); break;    // get
      case 22: if (sp >= 4) { S[sp - 4] = S[sp - 2] <= S[sp - 1] ? S[sp - 4] : S[sp - 3]; st.sp = sp - 3; } break; // ifelse
      case 23: if (sp < STACK_MAX) S[st.sp++] = 0.5; break;               // random (deterministic)
      case 24: bin(a * c); break;                                         // mul
      case 26: un(c > 0 ? Math.sqrt(c) : 0); break;                       // sqrt
      case 27: if (sp >= 1 && sp < STACK_MAX) S[st.sp++] = c; break;      // dup
      case 28: if (sp >= 2) { S[sp - 2] = c; S[sp - 1] = a; } break;      // exch
      case 29: if (sp >= 1) { let i = Math.trunc(c); if (i < 0) i = 0; S[sp - 1] = sp - 2 - i >= 0 ? S[sp - 2 - i] : 0; } break; // index
      case 30: if (sp >= 2) {                                             // roll
        const n = Math.trunc(a), j = Math.trunc(c); st.sp = sp - 2;
        if (n > 0 && n <= st.sp) {
          const base = st.sp - n, tmp = Array.from(S.subarray(base, st.sp)), sh = ((j % n) + n) % n;
          for (let i = 0; i < n; i++) S[base + ((i + sh) % n)] = tmp[i];
        }
      } break;
      default: st.sp = 0;                                                 // dotsection and reserved
    }
  }

  // ---------- Type 1 charstrings ----------
  const T1_STACK = new Float64Array(STACK_MAX + 8);
  function t1Run(st, b, s, e, depth) {
    const S = st.stack;
    let p = s;
    while (p < e) {
      if (++st.ops > MAX_OPS) throw new Error('charstring too long');
      const v = b[p++];
      if (v >= 32) {
        let n;
        if (v <= 246) n = v - 139;
        else if (v <= 250) n = (v - 247) * 256 + (b[p++] | 0) + 108;
        else if (v <= 254) n = -(v - 251) * 256 - (b[p++] | 0) - 108;
        else { n = s32(b, p); p += 4; }
        if (st.sp < STACK_MAX) S[st.sp++] = n;
        continue;
      }
      const sp = st.sp;
      switch (v) {
        case 13:                                                    // hsbw sbx wx
          if (sp >= 2) { st.sbx = S[sp - 2]; st.x = st.sbx; st.y = 0; st.width = S[sp - 1]; }
          st.haveWidth = true; st.sp = 0;
          if (st.widthOnly) { st.done = true; return; }
          break;
        case 21: if (sp >= 2) t1Move(st, st.x + S[sp - 2], st.y + S[sp - 1]); st.sp = 0; break;   // rmoveto
        case 22: if (sp >= 1) t1Move(st, st.x + S[sp - 1], st.y); st.sp = 0; break;               // hmoveto
        case 4: if (sp >= 1) t1Move(st, st.x, st.y + S[sp - 1]); st.sp = 0; break;                // vmoveto
        case 5: if (sp >= 2) pLine(st, st.x + S[sp - 2], st.y + S[sp - 1]); st.sp = 0; break;     // rlineto
        case 6: if (sp >= 1) pLine(st, st.x + S[sp - 1], st.y); st.sp = 0; break;                 // hlineto
        case 7: if (sp >= 1) pLine(st, st.x, st.y + S[sp - 1]); st.sp = 0; break;                 // vlineto
        case 8: if (sp >= 6) pCurveRel(st, S[sp - 6], S[sp - 5], S[sp - 4], S[sp - 3], S[sp - 2], S[sp - 1]); st.sp = 0; break;
        case 30: if (sp >= 4) pCurveRel(st, 0, S[sp - 4], S[sp - 3], S[sp - 2], S[sp - 1], 0); st.sp = 0; break; // vhcurveto
        case 31: if (sp >= 4) pCurveRel(st, S[sp - 4], 0, S[sp - 3], S[sp - 2], 0, S[sp - 1]); st.sp = 0; break; // hvcurveto
        case 9: pClose(st); st.sp = 0; break;                                                     // closepath
        case 10: {                                                                                // callsubr
          if (sp < 1) break;
          const idx = Math.trunc(S[--st.sp]);
          const sub = depth < MAX_SUBR_DEPTH ? st.subr(idx) : null;
          if (sub) { t1Run(st, sub, 0, sub.length, depth + 1); if (st.done) return; } else st.badCalls++;
          break;
        }
        case 11: return;                                                                          // return
        case 14: pClose(st); st.sp = 0; st.done = true; return;                                   // endchar
        case 12: {
          const op = b[p++] | 0;
          switch (op) {
            case 6:                                                 // seac asb adx ady bchar achar
              if (sp >= 5) st.seac = [S[sp - 5], S[sp - 4], S[sp - 3], S[sp - 2], S[sp - 1]];
              pClose(st); st.sp = 0; st.done = true; return;
            case 7:                                                 // sbw sbx sby wx wy
              if (sp >= 4) { st.sbx = S[sp - 4]; st.x = st.sbx; st.y = S[sp - 3]; st.width = S[sp - 2]; }
              st.haveWidth = true; st.sp = 0;
              if (st.widthOnly) { st.done = true; return; }
              break;
            case 12:                                                // div
              if (sp >= 2) { const d = S[sp - 1]; S[sp - 2] = d ? S[sp - 2] / d : 0; st.sp = sp - 1; }
              break;
            case 16: {                                              // callothersubr
              if (sp < 2) { st.sp = 0; break; }
              const num = Math.trunc(S[sp - 1]);
              let n = Math.trunc(S[sp - 2]), base = sp - 2 - n;
              if (!(n >= 0) || base < 0) { n = Math.max(0, sp - 2); base = 0; }
              t1OtherSubr(st, num, S, base, n);
              st.sp = base;
              break;
            }
            case 17:                                                // pop
              if (st.sp < STACK_MAX) S[st.sp++] = st.ps.length ? st.ps.pop() : 0;
              break;
            case 33:                                                // setcurrentpoint
              if (sp >= 2) { st.x = S[sp - 2]; st.y = S[sp - 1]; }
              st.sp = 0; break;
            default: st.sp = 0;                                     // dotsection vstem3 hstem3 ...
          }
          break;
        }
        default: st.sp = 0;                                         // hstem vstem and unknown operators
      }
    }
  }
  function t1Move(st, x, y) { if (st.flexing) { st.x = x; st.y = y; } else pMove(st, x, y); }
  function t1OtherSubr(st, num, S, base, n) {
    switch (num) {
      case 0: {                                                     // end flex: two curves through the 7 points
        const f = st.flex;
        if (st.flexing && f.length >= 14) {
          st.x = st.fx; st.y = st.fy;
          pCurve(st, f[2], f[3], f[4], f[5], f[6], f[7]);
          pCurve(st, f[8], f[9], f[10], f[11], f[12], f[13]);
        }
        st.flexing = false; f.length = 0;
        st.ps.push(st.y, st.x);                                     // 'pop pop setcurrentpoint'
        break;
      }
      case 1: st.flexing = true; st.flex.length = 0; st.fx = st.x; st.fy = st.y; break; // start flex
      case 2: if (st.flexing && st.flex.length < 64) st.flex.push(st.x, st.y); break;  // flex point
      case 3: st.ps.push(n > 0 ? S[base] : 3); break;               // hint replacement: 'pop callsubr'
      case 14: case 15: case 16: case 17: case 18: {                // Multiple Master blend
        const nRes = num === 18 ? 6 : num - 13, w = st.weights, k = w && w.length > 1 ? w.length : 1, res = [];
        for (let i = 0; i < nRes; i++) {
          let val = i < n ? S[base + i] : 0;
          if (k > 1 && n >= nRes * k) for (let j = 1; j < k; j++) val += w[j] * S[base + nRes + i * (k - 1) + j - 1];
          res.push(val);
        }
        for (let i = nRes - 1; i >= 0; i--) st.ps.push(res[i]);
        break;
      }
      default: for (let i = n - 1; i >= 0; i--) st.ps.push(S[base + i]);   // unknown: 'pop' returns the arguments
    }
    if (st.ps.length > 256) st.ps.splice(0, st.ps.length - 256);
  }
  function t1State(widthOnly, subr, weights) {
    const st = pathState(widthOnly);
    st.stack = T1_STACK; st.subr = subr; st.weights = weights; st.sbx = 0; st.ps = []; st.flex = [];
    st.flexing = false; st.fx = 0; st.fy = 0; st.badCalls = 0;
    return st;
  }

  // ---------- CFF ----------
  const EMPTY_INDEX = { count: 0, offs: new Uint32Array(1), next: 0 };
  function readIndex(b, pos, end, wide) {
    const hdr = wide ? 4 : 2;
    if (!(pos >= 0) || pos + hdr > end) throw new Error('INDEX out of range');
    const count = wide ? u32(b, pos) : u16(b, pos);
    if (!count) return { count: 0, offs: EMPTY_INDEX.offs, next: pos + hdr };
    const os = b[pos + hdr] | 0, op = pos + hdr + 1;
    if (os < 1 || os > 4 || op + (count + 1) * os > end) throw new Error('bad INDEX');
    const data = op + (count + 1) * os - 1, offs = new Uint32Array(count + 1);
    let prev = data + 1;
    for (let i = 0, q = op; i <= count; i++, q += os) {
      let o = 0;
      for (let k = 0; k < os; k++) o = o * 256 + b[q + k];
      let a = data + o;
      if (a > end) a = end;
      if (a < prev) a = prev;
      offs[i] = prev = a;
    }
    return { count, offs, next: offs[count] };
  }
  const REAL_NIBBLE = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', 'E', 'E-', '', '-', ''];
  // DICT data -> Map(op -> operands). Two-byte operators are 1200 + second byte. With `regions`
  // (CFF2) the vsindex/blend operators are applied, keeping only the default values.
  function parseDict(b, s, e, regions) {
    const d = new Map();
    let ops = [], p = s, vs = 0;
    while (p < e) {
      const v = b[p];
      if (v <= 21 || (regions && (v === 22 || v === 23 || v === 24))) {
        let op = v; p++;
        if (v === 12) { op = 1200 + (b[p] | 0); p++; }
        if (regions && op === 23) {                                 // blend: n defaults + n*k deltas + n
          const n = ops.length ? Math.trunc(ops.pop()) : 0, k = regions[vs] | 0;
          if (n >= 0 && n * k <= ops.length) ops.length -= n * k;
          continue;
        }
        if (regions && op === 22) { vs = ops.length ? Math.trunc(ops[ops.length - 1]) : 0; }
        d.set(op, ops); ops = [];
      } else if (v === 28) { ops.push(s16(b, p + 1)); p += 3; }
      else if (v === 29) { ops.push(s32(b, p + 1)); p += 5; }
      else if (v === 30) {
        let str = ''; p++;
        for (let guard = 0; p < e && guard < 64; guard++) {
          const byte = b[p++], hi = byte >> 4, lo = byte & 15;
          if (hi === 15) break;
          str += REAL_NIBBLE[hi];
          if (lo === 15) break;
          str += REAL_NIBBLE[lo];
        }
        const f = parseFloat(str);
        ops.push(Number.isFinite(f) ? f : 0);
      } else if (v >= 32 && v <= 246) { ops.push(v - 139); p++; }
      else if (v >= 247 && v <= 250) { ops.push((v - 247) * 256 + (b[p + 1] | 0) + 108); p += 2; }
      else if (v >= 251 && v <= 254) { ops.push(-(v - 251) * 256 - (b[p + 1] | 0) - 108); p += 2; }
      else p++;                                                     // reserved byte
      if (ops.length > STACK_MAX) ops.length = 0;
    }
    return d;
  }
  function dnum(d, op, def) { const a = d.get(op); return a && a.length && Number.isFinite(a[0]) ? a[0] : def; }

  function cffPrivate(b, cffStart, entry, end, warnings, regions) {
    const pv = { subrs: EMPTY_INDEX, bias: 107, dflt: 0, nom: 0 };
    if (!entry || entry.length < 2) return pv;
    const size = entry[0], ps = cffStart + entry[1];
    if (!(size >= 0) || !(ps >= cffStart) || ps > end) { warn(warnings, 'CFF: bad Private DICT'); return pv; }
    const d = parseDict(b, ps, Math.min(ps + size, end), regions);
    const so = dnum(d, 19, 0);
    if (so > 0) {
      try { pv.subrs = readIndex(b, ps + so, end, !!regions); pv.bias = subrBias(pv.subrs.count); } catch (err) { warn(warnings, 'CFF: bad local Subrs'); }
    }
    pv.dflt = dnum(d, 20, 0); pv.nom = dnum(d, 21, 0);
    return pv;
  }
  function parseCharset(b, pos, n, end) {
    const out = new Uint32Array(n), fmt = b[pos];
    let p = pos + 1, gid = 1;
    if (fmt === 0) { for (; gid < n && p + 2 <= end; gid++, p += 2) out[gid] = u16(b, p); }
    else if (fmt === 1 || fmt === 2) {
      while (gid < n && p < end) {
        const first = u16(b, p), left = fmt === 1 ? b[p + 2] | 0 : u16(b, p + 2);
        p += fmt === 1 ? 3 : 4;
        for (let k = 0; k <= left && gid < n; k++) out[gid++] = first + k;
      }
    } else throw new Error('bad charset format ' + fmt);
    return out;
  }
  function parseFDSelect(b, pos, n, end, nFD) {
    const out = new Uint16Array(n), fmt = b[pos];
    if (fmt === 0) { for (let i = 0; i < n; i++) out[i] = b[pos + 1 + i] | 0; }
    else if (fmt === 3 || fmt === 4) {
      const w = fmt === 4, nr = w ? u32(b, pos + 1) : u16(b, pos + 1), rs = w ? 6 : 3;
      let p = pos + (w ? 5 : 3), prevEnd = 0;
      for (let r = 0; r < nr && p + rs <= end; r++, p += rs) {
        const first = w ? u32(b, p) : u16(b, p), fd = w ? u16(b, p + 4) : b[p + 2] | 0, next = w ? u32(b, p + rs) : u16(b, p + rs);
        for (let g = Math.max(first, prevEnd); g < next && g < n; g++) out[g] = fd;
        if (next > prevEnd) prevEnd = next;
      }
    } else throw new Error('bad FDSelect format ' + fmt);
    for (let i = 0; i < n; i++) if (out[i] >= nFD) out[i] = 0;
    return out;
  }
  function cff2Regions(b, pos, end) {             // region count of each ItemVariationData (indexed by vsindex)
    const s = pos + 2, n = u16(b, s + 6), out = [];
    for (let i = 0; i < n && i < 1024 && s + 12 + 4 * i <= end; i++) out.push(u16(b, s + u32(b, s + 8 + 4 * i) + 4));
    return out;
  }

  // Parses a CFF (or CFF2) font. Returns the glyph source used by FontProgram, or null.
  // dfltM: FontMatrix used when the font has none ([0.001...] for bare CFF; 1/unitsPerEm inside sfnt).
  function parseCFF(b, start, end, warnings, dfltM) {
    dfltM = dfltM || DEFAULT_MATRIX;
    end = Math.min(end, b.length);
    if (end - start < 4) return null;
    const major = b[start];
    if (major !== 1 && major !== 2) return null;
    const cff2 = major === 2;
    let top, gsubrs = EMPTY_INDEX, strIdx = EMPTY_INDEX, name = '', regions = null;
    if (cff2) {
      const hdr = b[start + 2] | 0, topS = start + hdr, topE = Math.min(topS + u16(b, start + 3), end);
      if (hdr < 5 || topS >= end) return null;
      top = parseDict(b, topS, topE, []);
      try { gsubrs = readIndex(b, topE, end, true); } catch (err) { warn(warnings, 'CFF2: bad global Subrs'); }
      const vso = dnum(top, 24, 0);
      regions = vso > 0 ? cff2Regions(b, start + vso, end) : [];
    } else {
      const hdr = b[start + 2] | 0;
      if (hdr < 4) return null;
      const nameIdx = readIndex(b, start + hdr, end), topIdx = readIndex(b, nameIdx.next, end);
      if (!topIdx.count) return null;
      try { strIdx = readIndex(b, topIdx.next, end); gsubrs = readIndex(b, strIdx.next, end); } catch (err) { warn(warnings, 'CFF: bad String/GSubr INDEX'); }
      top = parseDict(b, topIdx.offs[0], topIdx.offs[1]);
      if (nameIdx.count) name = latin1(b, nameIdx.offs[0], nameIdx.offs[1]).replace(/[\0-\x1f]/g, '');
    }
    const str = (sid) => {
      if (sid < 391) return STANDARD_STRINGS[sid];
      const i = sid - 391;
      return i < strIdx.count ? latin1(b, strIdx.offs[i], strIdx.offs[i + 1]) : null;
    };
    const csOff = dnum(top, 17, 0);
    if (!(csOff > 0)) return null;
    const cs = readIndex(b, start + csOff, end, cff2);
    const nGlyphs = cs.count;
    if (!nGlyphs) return null;
    const isCID = !cff2 && top.has(1230);
    const csType = cff2 ? 2 : dnum(top, 1206, 2);
    if (csType !== 1 && csType !== 2) { warn(warnings, 'CFF: unknown CharstringType ' + csType); return null; }
    const gbias = subrBias(gsubrs.count);
    const topM = saneMatrix(top.get(1207));
    let fontMatrix = (topM || dfltM).slice();

    // Private DICT(s): one for name-keyed fonts, one per Font DICT (FDArray) for CID-keyed and CFF2 fonts.
    let fds = null, fdSel = null;
    const faOff = dnum(top, 1236, 0);
    if (isCID || (cff2 && faOff > 0)) {
      fds = [];
      if (faOff > 0) {
        try {
          const fa = readIndex(b, start + faOff, end, cff2);
          for (let i = 0; i < fa.count && i < 256; i++) {
            const d = parseDict(b, fa.offs[i], fa.offs[i + 1], regions || undefined);
            fds.push({ priv: cffPrivate(b, start, d.get(18), end, warnings, regions), matrix: saneMatrix(d.get(1207)), xform: null });
          }
        } catch (err) { warn(warnings, 'CFF: bad FDArray'); }
      }
      if (!fds.length) { warn(warnings, 'CFF: missing FDArray'); fds.push({ priv: cffPrivate(b, start, top.get(18), end, warnings, regions), matrix: null, xform: null }); }
      const fsOff = dnum(top, 1237, 0);
      if (fsOff > 0 && fds.length > 1) {
        try { fdSel = parseFDSelect(b, start + fsOff, nGlyphs, end, fds.length); } catch (err) { warn(warnings, 'CFF: bad FDSelect'); }
      }
      if (isCID) {
        // FD FontMatrix is concatenated with the top one; glyphs whose FD differs from FD 0 are mapped
        // into FD 0's glyph space so that a single fontMatrix serves the whole program.
        const eff = fds.map((fd) => (fd.matrix ? (topM ? mulMatrix(fd.matrix, topM) : fd.matrix) : (topM || dfltM)));
        fontMatrix = eff[0].slice();
        const inv = invMatrix(fontMatrix);
        const snap = (v) => (Math.abs(v - Math.round(v)) < 1e-9 ? Math.round(v) : v);
        for (let i = 1; i < fds.length; i++) if (inv && !sameMatrix(eff[i], fontMatrix)) fds[i].xform = mulMatrix(eff[i], inv).map(snap);
      }
    }
    const priv = fds ? null : cffPrivate(b, start, top.get(18), end, warnings, regions);

    // charset: gid -> SID (name-keyed) or gid -> CID (CID-keyed)
    let charset = null, predefined = null, cidToGid = null;
    const csetOff = cff2 ? -1 : dnum(top, 15, 0);
    if (csetOff > 2) {
      try { charset = parseCharset(b, start + csetOff, nGlyphs, end); } catch (err) { warn(warnings, 'CFF: ' + err.message); }
    } else if (!isCID && csetOff >= 0) predefined = csetOff === 0 ? STANDARD_STRINGS.slice(0, 229) : csetOff === 1 ? EXPERT_CHARSET : EXPERT_SUBSET_CHARSET;
    const nameForGid = (gid) => {
      if (isCID || cff2 || !(gid >= 0 && gid < nGlyphs)) return null;
      if (charset) return str(charset[gid]);
      return predefined && gid < predefined.length ? predefined[gid] : null;
    };
    let nameMap = null;
    const gidForName = (nm) => {
      if (isCID || cff2) return -1;
      if (!nameMap) {
        nameMap = new Map();
        for (let g = nGlyphs - 1; g >= 0; g--) { const n = nameForGid(g); if (n != null) nameMap.set(n, g); }
      }
      const g = nameMap.get(nm);
      return g === undefined ? -1 : g;
    };
    const gidForCid = (cid) => {
      if (!isCID || !charset) return cid < nGlyphs ? cid : -1;
      if (!cidToGid) {
        let max = 0;
        for (let g = 0; g < nGlyphs; g++) if (charset[g] > max) max = charset[g];
        cidToGid = new Int32Array(Math.min(max, 0x10ffff) + 1).fill(-1);
        for (let g = nGlyphs - 1; g >= 0; g--) if (charset[g] < cidToGid.length) cidToGid[charset[g]] = g;
      }
      return cid < cidToGid.length ? cidToGid[cid] : -1;
    };

    // built-in encoding (name-keyed fonts only)
    let builtinEncoding = null, codeToGid = null;
    if (!isCID && !cff2) {
      const encOff = dnum(top, 16, 0);
      if (encOff === 0 || encOff === 1) builtinEncoding = (encOff ? EXPERT_ENCODING : STANDARD_ENCODING).map((n) => n || undefined);
      else {
        try {
          codeToGid = new Int32Array(256).fill(-1);
          const p0 = start + encOff, fmt = b[p0] & 0x7f;
          let p = p0 + 1;
          if (fmt === 0) { const n = b[p++] | 0; for (let i = 1; i <= n; i++) codeToGid[b[p++] | 0] = i; }
          else if (fmt === 1) {
            const nr = b[p++] | 0;
            for (let r = 0, gid = 1; r < nr; r++, p += 2) {
              const first = b[p] | 0, left = b[p + 1] | 0;
              for (let k = 0; k <= left; k++, gid++) if (first + k < 256) codeToGid[first + k] = gid;
            }
          } else throw new Error('bad Encoding format ' + fmt);
          if (b[p0] & 0x80) {                                         // supplements: code -> SID
            const ns = b[p++] | 0;
            for (let i = 0; i < ns; i++, p += 3) {
              const code = b[p] | 0, sname = str(u16(b, p + 1)), g = sname == null ? -1 : gidForName(sname);
              if (g >= 0) codeToGid[code] = g;
            }
          }
          for (let c = 0; c < 256; c++) if (codeToGid[c] >= nGlyphs) codeToGid[c] = -1;
          builtinEncoding = new Array(256);
          for (let c = 0; c < 256; c++) builtinEncoding[c] = codeToGid[c] > 0 ? (nameForGid(codeToGid[c]) || undefined) : undefined;
        } catch (err) { warn(warnings, 'CFF: ' + err.message); codeToGid = null; builtinEncoding = null; }
      }
    }
    const gidForStd = (code) => (STANDARD_ENCODING[code | 0] ? gidForName(STANDARD_ENCODING[code | 0]) : -1);

    function outline(gid, depth, widthOnly) {
      if (!(gid >= 0 && gid < nGlyphs)) return null;
      let pv = priv, xf = null;
      if (fds) { const F = fds[fdSel ? fdSel[gid] : 0] || fds[0]; pv = F.priv; xf = F.xform; }
      const s = cs.offs[gid], e = cs.offs[gid + 1];
      let st;
      if (csType === 1) {
        const sub = pv.subrs;
        st = t1State(widthOnly, (i) => (i >= 0 && i < sub.count ? b.subarray(sub.offs[i], sub.offs[i + 1]) : null), null);
        t1Run(st, b, s, e, 0);
      } else {
        st = pathState(widthOnly);
        st.stack = T2_STACK; st.nStems = 0; st.dflt = pv.dflt; st.nom = pv.nom; st.subrs = pv.subrs; st.bias = pv.bias;
        st.gsubrs = gsubrs; st.gbias = gbias; st.trans = null; st.badCalls = 0; st.cff2 = cff2; st.regions = regions; st.vsindex = 0;
        if (cff2) st.haveWidth = true;
        t2Run(st, b, s, e, 0);
      }
      pClose(st);
      let width = st.haveWidth ? st.width : (csType === 1 ? 0 : pv.dflt);
      if (cff2) width = null;
      if (st.badCalls) warn(warnings, 'glyph ' + gid + ': ' + st.badCalls + ' bad subroutine call(s)');
      if (widthOnly) return { path: null, width: xf && width != null ? width * xf[0] : width };
      let path = st.path;
      if (st.seac && depth === 0 && !isCID) {
        const sc = st.seac, t1 = csType === 1;
        path = composeSeac(path, (g) => { const r = outline(g, 1, false); return r && r.path; },
          gidForStd(sc[t1 ? 3 : 2]), gidForStd(sc[t1 ? 4 : 3]), t1 ? sc[1] + st.sbx - sc[0] : sc[0], sc[t1 ? 2 : 1]);
      }
      if (xf) { path = transformPath(path, xf); if (width != null) width *= xf[0]; }
      return { path, width };
    }

    const fb = top.get(5), widths = new Map();                     // widths learnt while drawing
    return {
      nGlyphs, isCID, cff2, fontMatrix, name, regions,
      bbox: fb && fb.length >= 4 && fb.slice(0, 4).every(Number.isFinite) ? fb.slice(0, 4) : null,
      path: (gid) => { const r = outline(gid, 0, false); if (r) widths.set(gid, r.width); return r ? r.path : null; },
      width: (gid) => { if (widths.has(gid)) return widths.get(gid); const r = outline(gid, 0, true); return r ? r.width : null; },
      nameForGid, gidForName, gidForCid, builtinEncoding, codeToGid,
    };
  }

  // ---------- TrueType 'glyf' outlines ----------
  const NO_POINTS = Object.freeze({ n: 0, xs: [], ys: [], on: [], ends: [] });
  function ttGlyph(ctx, gid, depth) {
    if (!(gid >= 0 && gid < ctx.nLoca)) return null;
    const s = ctx.loca[gid], e = ctx.loca[gid + 1];
    if (e === s) return NO_POINTS;
    if (s + 10 > ctx.len) return null;
    const b = ctx.b, p0 = ctx.off + s, limit = ctx.off + ctx.len, nc = s16(b, p0);
    if (nc >= 0) return ttSimple(b, p0, limit, nc);
    if (depth >= MAX_COMPONENT_DEPTH || ctx.active.has(gid)) { warn(ctx.warnings, 'glyph ' + gid + ': composite nesting too deep or cyclic'); return null; }
    ctx.active.add(gid);
    try { return ttComposite(ctx, b, p0, limit, depth); } finally { ctx.active.delete(gid); }
  }
  function ttSimple(b, p0, limit, nc) {
    if (nc === 0) return NO_POINTS;
    let p = p0 + 10;
    if (p + 2 * nc + 2 > limit) return null;
    const ends = new Array(nc);
    let prev = -1;
    for (let i = 0; i < nc; i++, p += 2) { const v = u16(b, p); if (v < prev) return null; ends[i] = prev = v; }
    const n = prev + 1;
    p += 2 + u16(b, p);                                             // skip the instructions
    if (p > limit) return null;
    const flags = new Uint8Array(n);
    for (let i = 0; i < n;) {
      if (p >= limit) return null;
      const f = b[p++];
      flags[i++] = f;
      if (f & 8) { let r = b[p++] | 0; while (r-- > 0 && i < n) flags[i++] = f; }
    }
    const xs = new Float64Array(n), ys = new Float64Array(n), on = new Uint8Array(n);
    let v = 0;
    for (let i = 0; i < n; i++) {
      const f = flags[i];
      if (f & 2) { const d = b[p++] | 0; v += f & 16 ? d : -d; } else if (!(f & 16)) { v += s16(b, p); p += 2; }
      xs[i] = v; on[i] = f & 1;
    }
    v = 0;
    for (let i = 0; i < n; i++) {
      const f = flags[i];
      if (f & 4) { const d = b[p++] | 0; v += f & 32 ? d : -d; } else if (!(f & 32)) { v += s16(b, p); p += 2; }
      ys[i] = v;
    }
    return p > limit ? null : { n, xs, ys, on, ends };
  }
  function ttComposite(ctx, b, p0, limit, depth) {
    const xs = [], ys = [], on = [], ends = [];
    let p = p0 + 10, flags = 0;
    do {
      if (p + 4 > limit || ++ctx.budget > MAX_COMPONENTS) break;
      flags = u16(b, p);
      const cg = u16(b, p + 2);
      p += 4;
      let a1, a2;
      if (flags & 1) {
        if (flags & 2) { a1 = s16(b, p); a2 = s16(b, p + 2); } else { a1 = u16(b, p); a2 = u16(b, p + 2); }
        p += 4;
      } else {
        if (flags & 2) { a1 = ((b[p] | 0) << 24) >> 24; a2 = ((b[p + 1] | 0) << 24) >> 24; } else { a1 = b[p] | 0; a2 = b[p + 1] | 0; }
        p += 2;
      }
      let xx = 1, yx = 0, xy = 0, yy = 1;                         // x' = xx*x + xy*y, y' = yx*x + yy*y
      if (flags & 8) { xx = yy = s16(b, p) / 16384; p += 2; }
      else if (flags & 0x40) { xx = s16(b, p) / 16384; yy = s16(b, p + 2) / 16384; p += 4; }
      else if (flags & 0x80) { xx = s16(b, p) / 16384; yx = s16(b, p + 2) / 16384; xy = s16(b, p + 4) / 16384; yy = s16(b, p + 6) / 16384; p += 8; }
      let c = ctx.cache.get(cg);
      if (c === undefined) { c = ttGlyph(ctx, cg, depth + 1); if (!ctx.active.size || c) ctx.cache.set(cg, c); }
      if (!c || !c.n) continue;
      if (xs.length + c.n > 262144) { warn(ctx.warnings, 'composite glyph too large'); break; }
      const base = xs.length;
      for (let i = 0; i < c.n; i++) { const x = c.xs[i], y = c.ys[i]; xs.push(xx * x + xy * y); ys.push(yx * x + yy * y); on.push(c.on[i]); }
      let dx = 0, dy = 0;
      if (flags & 2) {
        dx = a1; dy = a2;
        if ((flags & 0x800) && !(flags & 0x1000) && (flags & 0xc8)) { dx *= Math.hypot(xx, xy); dy *= Math.hypot(yy, yx); }
      } else if (a1 < base && a2 < c.n) { dx = xs[a1] - xs[base + a2]; dy = ys[a1] - ys[base + a2]; }
      else warn(ctx.warnings, 'composite point match out of range');
      if (dx || dy) for (let i = base; i < xs.length; i++) { xs[i] += dx; ys[i] += dy; }
      for (let i = 0; i < c.ends.length; i++) ends.push(c.ends[i] + base);
    } while (flags & 0x20);
    return { n: xs.length, xs, ys, on, ends };
  }
  // FreeType and CoreText (and Acrobat) translate a TrueType outline horizontally so that its header
  // xMin lands on the hmtx left side bearing (phantom point pp1); USE_MY_METRICS components lend theirs.
  function ttShift(ctx, gid, depth) {
    if (!ctx.lsb || !(gid >= 0 && gid < ctx.nLoca) || depth > MAX_COMPONENT_DEPTH) return 0;
    const s = ctx.loca[gid], e = ctx.loca[gid + 1], b = ctx.b;
    if (e === s || s + 10 > ctx.len) return 0;
    const p0 = ctx.off + s, limit = ctx.off + ctx.len, lsb = ctx.lsb(gid);
    let shift = lsb == null ? 0 : lsb - s16(b, p0 + 2);
    if (s16(b, p0) < 0) {
      let p = p0 + 10, flags = 0, n = 0;
      do {
        if (p + 4 > limit || ++n > 256) break;
        flags = u16(b, p);
        if (flags & 0x200) shift = ttShift(ctx, u16(b, p + 2), depth + 1);
        p += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
      } while (flags & 0x20);
    }
    return shift;
  }
  function ttContour(out, xs, ys, on, s, e) {
    let sx, sy, i0, cnt;
    if (on[s]) { sx = xs[s]; sy = ys[s]; i0 = s + 1; cnt = e - s; }
    else if (on[e]) { sx = xs[e]; sy = ys[e]; i0 = s; cnt = e - s; }
    else { sx = (xs[s] + xs[e]) / 2; sy = (ys[s] + ys[e]) / 2; i0 = s; cnt = e - s + 1; }
    out.push(['M', sx, sy]);
    let off = false, cx = 0, cy = 0;
    for (let k = 0; k < cnt; k++) {
      const i = i0 + k, x = xs[i], y = ys[i];
      if (on[i]) {
        if (off) { out.push(['Q', cx, cy, x, y]); off = false; } else out.push(['L', x, y]);
      } else {
        if (off) out.push(['Q', cx, cy, (cx + x) / 2, (cy + y) / 2]);
        cx = x; cy = y; off = true;
      }
    }
    if (off) out.push(['Q', cx, cy, sx, sy]);
    out.push(Z);
  }
  function ttPointsToPath(pts) {
    const out = [];
    let s = 0;
    for (let c = 0; c < pts.ends.length; c++) {
      const e = Math.min(pts.ends[c], pts.n - 1);
      if (e - s >= 1) ttContour(out, pts.xs, pts.ys, pts.on, s, e);
      if (e + 1 > s) s = e + 1;
    }
    return out;
  }

  // ---------- sfnt tables: cmap, post, name ----------
  function cmapSubtable(b, s, fmt, end) {
    switch (fmt) {
      case 0: {
        const base = s + 6;
        return {
          lookup: (c) => (c >= 0 && c < 256 ? b[base + c] | 0 : 0),
          each: (fn) => { for (let c = 0; c < 256; c++) { const g = b[base + c] | 0; if (g) fn(c, g); } },
        };
      }
      case 2: {
        const keys = s + 6, subs = s + 6 + 512;
        const look = (c) => {
          if (!(c >= 0 && c <= 0xffff)) return 0;
          const hi = c >> 8, lo = c & 255;
          let k;
          if (hi === 0) { if (u16(b, keys + 2 * lo) >> 3) return 0; k = 0; } else { k = u16(b, keys + 2 * hi) >> 3; if (!k) return 0; }
          const h = subs + 8 * k, first = u16(b, h), cnt = u16(b, h + 2), delta = s16(b, h + 4), ro = u16(b, h + 6);
          if (lo < first || lo >= first + cnt) return 0;
          const g = u16(b, h + 6 + ro + 2 * (lo - first));
          return g ? (g + delta) & 0xffff : 0;
        };
        return { lookup: look, each: (fn) => { for (let c = 0; c <= 0xffff; c++) { const g = look(c); if (g) fn(c, g); } } };
      }
      case 4: {
        const segX2 = u16(b, s + 6), n = segX2 >> 1;
        if (!n) return null;
        const endP = s + 14, startP = endP + segX2 + 2, deltaP = startP + segX2, roP = deltaP + segX2;
        const ends = new Uint16Array(n), starts = new Uint16Array(n), deltas = new Int16Array(n), ros = new Uint16Array(n);
        let sorted = true;
        for (let i = 0; i < n; i++) {
          ends[i] = u16(b, endP + 2 * i); starts[i] = u16(b, startP + 2 * i); deltas[i] = s16(b, deltaP + 2 * i); ros[i] = u16(b, roP + 2 * i);
          if (i && ends[i] < ends[i - 1]) sorted = false;
        }
        const glyph = (i, c) => {
          if (!ros[i]) return (c + deltas[i]) & 0xffff;
          const g = u16(b, roP + 2 * i + ros[i] + 2 * (c - starts[i]));
          return g ? (g + deltas[i]) & 0xffff : 0;
        };
        const look = (c) => {
          if (!(c >= 0 && c <= 0xffff)) return 0;
          if (sorted) {
            let lo = 0, hi = n - 1;
            while (lo < hi) { const m = (lo + hi) >> 1; if (ends[m] < c) lo = m + 1; else hi = m; }
            return ends[lo] >= c && starts[lo] <= c ? glyph(lo, c) : 0;
          }
          for (let i = 0; i < n; i++) if (starts[i] <= c && c <= ends[i]) return glyph(i, c);
          return 0;
        };
        return {
          lookup: look,
          each: (fn) => {
            for (let i = 0; i < n; i++) for (let c = starts[i]; c <= ends[i] && c < 0xffff; c++) { const g = glyph(i, c); if (g) fn(c, g); }
          },
        };
      }
      case 6: case 10: {
        const first = fmt === 6 ? u16(b, s + 6) : u32(b, s + 12), base = fmt === 6 ? s + 10 : s + 20;
        const cnt = Math.min(fmt === 6 ? u16(b, s + 8) : u32(b, s + 16), Math.max(0, (end - base) >> 1));
        return {
          lookup: (c) => (c >= first && c < first + cnt ? u16(b, base + 2 * (c - first)) : 0),
          each: (fn) => { for (let i = 0; i < cnt; i++) { const g = u16(b, base + 2 * i); if (g) fn(first + i, g); } },
        };
      }
      case 12: case 13: {
        const n = Math.min(u32(b, s + 12), Math.max(0, Math.floor((end - s - 16) / 12)));
        const st = new Uint32Array(n), en = new Uint32Array(n), gl = new Uint32Array(n);
        let sorted = true;
        for (let i = 0, q = s + 16; i < n; i++, q += 12) {
          st[i] = u32(b, q); en[i] = u32(b, q + 4); gl[i] = u32(b, q + 8);
          if (i && st[i] <= en[i - 1]) sorted = false;
        }
        const g13 = fmt === 13;
        const look = (c) => {
          if (!(c >= 0)) return 0;
          if (sorted) {
            let lo = 0, hi = n - 1;
            while (lo <= hi) {
              const m = (lo + hi) >> 1;
              if (en[m] < c) lo = m + 1; else if (st[m] > c) hi = m - 1; else return g13 ? gl[m] : gl[m] + (c - st[m]);
            }
            return 0;
          }
          for (let i = 0; i < n; i++) if (st[i] <= c && c <= en[i]) return g13 ? gl[i] : gl[i] + (c - st[i]);
          return 0;
        };
        return {
          lookup: look,
          each: (fn) => {
            let budget = 0x30000;
            for (let i = 0; i < n; i++) {
              for (let c = st[i]; c <= en[i] && c <= 0x10ffff; c++) {
                if (--budget < 0) return;
                const g = g13 ? gl[i] : gl[i] + (c - st[i]);
                if (g) fn(c, g);
              }
            }
          },
        };
      }
      default: return null;
    }
  }
  function parseCmap(b, off, len, warnings) {
    const out = [], end = off + len, n = u16(b, off + 2);
    for (let i = 0; i < n && i < 128; i++) {
      const r = off + 4 + 8 * i;
      if (r + 8 > end) break;
      const pid = u16(b, r), eid = u16(b, r + 2), so = u32(b, r + 4);
      if (so >= len) { warn(warnings, 'cmap subtable (' + pid + ',' + eid + ') out of range'); continue; }
      const fmt = u16(b, off + so);
      if (fmt === 14) continue;                                    // Unicode variation sequences: not a code -> gid map
      if (out.some((c) => c.platformId === pid && c.encodingId === eid)) continue;
      let t = null;
      try { t = cmapSubtable(b, off + so, fmt, end); } catch (err) { t = null; }
      if (!t) { warn(warnings, 'cmap format ' + fmt + ' (' + pid + ',' + eid + ') unsupported'); continue; }
      out.push({ platformId: pid, encodingId: eid, format: fmt, lookup: t.lookup, each: t.each });
    }
    return out;
  }
  function parsePost(b, off, len) {
    const ver = u32(b, off), end = off + len;
    if (ver === 0x10000) return MAC_GLYPH_NAMES.slice();
    if (ver === 0x20000) {
      const n = u16(b, off + 32), custom = [], names = new Array(n);
      let p = off + 34 + 2 * n;
      if (p > end) return null;
      while (p < end && custom.length < 65536) { const l = b[p]; custom.push(latin1(b, p + 1, Math.min(end, p + 1 + l))); p += 1 + l; }
      for (let i = 0; i < n; i++) { const k = u16(b, off + 34 + 2 * i); names[i] = k < 258 ? MAC_GLYPH_NAMES[k] : (custom[k - 258] || null); }
      return names;
    }
    if (ver === 0x25000) {
      const n = u16(b, off + 32), names = new Array(n);
      for (let i = 0; i < n; i++) names[i] = MAC_GLYPH_NAMES[i + (((b[off + 34 + i] | 0) << 24) >> 24)] || null;
      return names;
    }
    return null;
  }
  function sfntName(b, T) {
    const N = T.name;
    if (!N || N.len < 6) return '';
    const count = u16(b, N.off + 2), so = N.off + u16(b, N.off + 4);
    let mac = '';
    for (let i = 0; i < count && i < 1024; i++) {
      const r = N.off + 6 + 12 * i;
      if (r + 12 > N.off + N.len) break;
      const pid = u16(b, r), nid = u16(b, r + 6), len = u16(b, r + 8), s = so + u16(b, r + 10);
      if (nid !== 6 || s + len > b.length) continue;
      if (pid === 3 || pid === 0) { let t = ''; for (let k = 0; k + 1 < len; k += 2) t += String.fromCharCode(u16(b, s + k)); if (t) return t; }
      else if (pid === 1 && !mac) mac = latin1(b, s, s + len);
    }
    return mac;
  }

  function parseSfnt(b, opts, warnings) {
    let base = 0;
    if (tag4(b, 0) === 'ttcf') {
      const n = u32(b, 8);
      if (!n || n > 4096 || 12 + 4 * n > b.length) return null;
      let idx = Math.floor(+opts.index || 0);
      if (!(idx >= 0 && idx < n)) { warn(warnings, 'collection index ' + opts.index + ' out of range'); idx = 0; }
      base = u32(b, 12 + 4 * idx);
    }
    if (base + 12 > b.length) return null;
    const numTables = u16(b, base + 4);
    if (!numTables || numTables > 512) return null;
    const T = Object.create(null);
    for (let i = 0; i < numTables; i++) {
      const r = base + 12 + 16 * i;
      if (r + 16 > b.length) break;
      const t = tag4(b, r), off = u32(b, r + 8);
      let len = u32(b, r + 12);
      if (!off || off >= b.length) continue;
      if (len > b.length - off) { len = b.length - off; warn(warnings, "table '" + t + "' truncated"); }
      if (!T[t]) T[t] = { off, len };
    }
    if (!T.glyf && !T['CFF '] && !T.CFF2 && !T.cmap) return null;

    const head = T.head;
    let upm = head && head.len >= 20 ? u16(b, head.off + 18) : 0;
    if (!(upm >= 16 && upm <= 16384)) { if (head) warn(warnings, 'bad unitsPerEm ' + upm); upm = 0; }
    const locFmt = head && head.len >= 52 ? s16(b, head.off + 50) : -1;
    const bbox = head && head.len >= 44 ? [s16(b, head.off + 36), s16(b, head.off + 38), s16(b, head.off + 40), s16(b, head.off + 42)] : null;
    let numGlyphs = T.maxp && T.maxp.len >= 6 ? u16(b, T.maxp.off + 4) : 0;

    // outlines: CFF/CFF2 table or glyf + loca
    let cff = null;
    const C = T['CFF '] || T.CFF2;
    if (C) {
      try { cff = parseCFF(b, C.off, C.off + C.len, warnings, upm ? [1 / upm, 0, 0, 1 / upm, 0, 0] : null); } catch (err) { cff = null; }
      if (!cff) warn(warnings, 'unreadable ' + (T['CFF '] ? 'CFF' : 'CFF2') + ' table');
    }
    let tt = null;
    if (!cff && T.glyf && T.loca) {
      const L = T.loca, G = T.glyf;
      const read = (long) => {
        const avail = Math.floor(L.len / (long ? 4 : 2)), cnt = numGlyphs ? Math.min(avail, numGlyphs + 1) : avail;
        const a = new Uint32Array(Math.max(cnt, 0));
        let bad = 0, prev = 0;
        for (let i = 0; i < cnt; i++) {
          const v = long ? u32(b, L.off + 4 * i) : u16(b, L.off + 2 * i) * 2;
          if (v > G.len || v < prev) bad++; else prev = v;
          a[i] = v;
        }
        return { a, bad };
      };
      let r = read(locFmt === 1);
      if (r.bad) {
        const r2 = read(locFmt !== 1);
        if (r2.bad < r.bad && r2.a.length >= Math.min(r.a.length, numGlyphs ? numGlyphs + 1 : 2)) { r = r2; warn(warnings, 'indexToLocFormat corrected'); }
      }
      if (r.a.length >= 2) {
        if (!numGlyphs) numGlyphs = r.a.length - 1;
        tt = { b, off: G.off, len: G.len, loca: r.a, nLoca: r.a.length - 1, cache: new Map(), active: new Set(), budget: 0, warnings, lsb: null };
      }
    }
    if (!cff && !tt) warn(warnings, 'no glyph outlines (no usable glyf/loca or CFF table)');
    const H = T.hmtx;
    let nH = 0;
    if (H) { const hh = T.hhea && T.hhea.len >= 36 ? u16(b, T.hhea.off + 34) : 0; nH = Math.min(hh || (H.len >> 2), H.len >> 2); }
    const lsbEnd = H ? H.off + H.len : 0;
    if (tt && nH) tt.lsb = (gid) => { const q = gid < nH ? H.off + 4 * gid + 2 : H.off + 4 * nH + 2 * (gid - nH); return q + 2 <= lsbEnd ? s16(b, q) : null; };
    if (cff && !numGlyphs) numGlyphs = cff.nGlyphs;
    if (!numGlyphs) return null;
    if (!upm) upm = cff && cff.fontMatrix ? upmFromMatrix(cff.fontMatrix) : 1000;

    // metrics
    const fontMatrix = cff ? cff.fontMatrix : [1 / upm, 0, 0, 1 / upm, 0, 0];
    const hScale = cff ? 1 / (upm * fontMatrix[0]) : 1;               // hmtx units -> glyph units
    const kH = Math.abs(hScale - 1) < 1e-9 || !Number.isFinite(hScale) ? 1 : hScale;
    const width = (gid) => {
      if (nH) return u16(b, H.off + 4 * Math.min(gid, nH - 1)) * kH;
      return cff ? cff.width(gid) : null;
    };

    // names: CFF charset first (OpenType CFF), then 'post'
    let post;
    const postNames = () => (post === undefined ? (post = T.post ? parsePost(b, T.post.off, T.post.len) : null) : post);
    let postMap = null;
    const gidForName = (nm) => {
      if (cff && !cff.isCID && !cff.cff2) { const g = cff.gidForName(nm); if (g >= 0) return g; }
      const names = postNames();
      if (!names) return -1;
      if (!postMap) { postMap = new Map(); for (let g = Math.min(names.length, numGlyphs) - 1; g >= 0; g--) if (names[g]) postMap.set(names[g], g); }
      const g = postMap.get(nm);
      return g === undefined ? -1 : g;
    };
    const nameForGid = (gid) => {
      if (cff && !cff.isCID && !cff.cff2) { const n = cff.nameForGid(gid); if (n) return n; }
      const names = postNames();
      return names && gid < names.length ? names[gid] || null : null;
    };
    const cmaps = T.cmap ? parseCmap(b, T.cmap.off, T.cmap.len, warnings) : [];
    return new FontProgram({
      format: cff ? 'cff' : 'truetype',
      unitsPerEm: upm, fontMatrix, numGlyphs, isCIDKeyed: !!(cff && cff.isCID),
      name: sfntName(b, T) || (cff && cff.name) || '', bbox, warnings, cmaps,
      builtinEncoding: cff ? cff.builtinEncoding : null, codeToGid: cff ? cff.codeToGid : null,
      path: cff ? cff.path : tt ? (gid) => {
        tt.budget = 0;
        const pts = ttGlyph(tt, gid, 0);
        if (!pts) { warn(warnings, 'glyph ' + gid + ': ' + (gid < tt.nLoca ? 'unreadable outline data' : 'not in the loca table')); return null; }
        if (!pts.n) return [];
        const path = ttPointsToPath(pts), dx = ttShift(tt, gid, 0);
        return dx ? transformPath(path, [1, 0, 0, 1, dx, 0]) : path;
      } : () => null,
      width, gidForName, nameForGid,
      gidForCid: cff && cff.isCID ? cff.gidForCid : null,
    });
  }

  // ---------- Type 1 ----------
  function eexecDecrypt(src, s, e, key, skip) {
    const n = Math.max(0, e - s), out = new Uint8Array(Math.max(0, n - skip));
    let r = key;
    for (let i = 0; i < n; i++) {
      const c = src[s + i];
      if (i >= skip) out[i - skip] = c ^ (r >> 8);
      r = ((c + r) * 52845 + 22719) & 0xffff;
    }
    return out;
  }
  function hexDecode(b, s, max) {
    const out = new Uint8Array(Math.min(max, (b.length - s) >> 1) + 1);
    let n = 0, hi = -1;
    for (let p = s; p < b.length && n < max; p++) {
      const c = b[p];
      if (isWs(c)) continue;
      if (!isHex(c)) break;
      const v = c <= 57 ? c - 48 : (c | 32) - 87;
      if (hi < 0) hi = v; else { out[n++] = (hi << 4) | v; hi = -1; }
    }
    return out.subarray(0, n);
  }
  function plausibleText(d) {           // the decrypted private dictionary starts with PostScript text
    const n = Math.min(d.length, 24);
    if (n < 4) return false;
    for (let i = 0; i < n; i++) { const c = d[i]; if (!(c >= 32 && c < 127) && c !== 10 && c !== 13 && c !== 9) return false; }
    return true;
  }
  // Finds the eexec-encrypted part: returns {clearEnd, data (decrypted, 4 random bytes dropped)} or null.
  function findEexec(b, length1) {
    const cands = [], L1 = Math.floor(+length1 || 0);
    for (let ee = findStr(b, 'eexec', 0), k = 0; ee >= 0 && k < 8; ee = findStr(b, 'eexec', ee + 5), k++) {
      let p = ee + 5;
      if (L1 > ee && L1 < b.length && L1 - ee < 64) cands.push(L1);
      cands.push(p + 1, p + 2);
      while (p < b.length && isWs(b[p])) p++;
      cands.push(p);
    }
    if (L1 > 0 && L1 < b.length) cands.push(L1);
    const seen = new Set();
    for (const c of cands) {
      if (seen.has(c) || c + 8 > b.length) continue;
      seen.add(c);
      let q = c;
      while (q < b.length && isWs(b[q])) q++;
      if (isHex(b[q]) && isHex(b[q + 1]) && isHex(b[q + 2]) && isHex(b[q + 3])) {
        const probe = hexDecode(b, q, 40);
        if (plausibleText(eexecDecrypt(probe, 0, probe.length, 55665, 4))) {
          const all = hexDecode(b, q, b.length);
          return { clearEnd: c, data: eexecDecrypt(all, 0, all.length, 55665, 4) };
        }
      }
      if (plausibleText(eexecDecrypt(b, c, Math.min(b.length, c + 40), 55665, 4))) return { clearEnd: c, data: eexecDecrypt(b, c, b.length, 55665, 4) };
    }
    return null;
  }
  // tiny PostScript token reader over bytes (names keep their leading '/')
  function psReader(b) {
    const R = { b, p: 0, end: b.length };
    R.tok = () => {
      const bb = R.b, end = R.end;
      let p = R.p;
      for (;;) {
        while (p < end && isWs(bb[p])) p++;
        if (p < end && bb[p] === 37) { while (p < end && bb[p] !== 10 && bb[p] !== 13) p++; continue; }
        break;
      }
      if (p >= end) { R.p = p; return null; }
      const s = p, c = bb[p];
      if (c === 91 || c === 93 || c === 123 || c === 125) { R.p = p + 1; return String.fromCharCode(c); }
      if (c === 47) p++;
      while (p < end) {
        const d = bb[p];
        if (isWs(d) || d === 47 || d === 91 || d === 93 || d === 123 || d === 125 || d === 40 || d === 41 || d === 60 || d === 62 || d === 37) break;
        p++;
      }
      if (p === s) p++;                                             // lone delimiter
      R.p = p;
      return latin1(bb, s, p);
    };
    return R;
  }
  function psNumbers(s, key) {
    const m = new RegExp('/' + key + '\\s*[\\[{]([^\\]}]*)[\\]}]').exec(s);
    if (!m) return null;
    const a = m[1].trim().split(/\s+/).filter(Boolean).map(Number);
    return a.length && a.every(Number.isFinite) ? a : null;
  }
  function t1Encoding(s) {
    const re = /\/Encoding[\s/[{]/g, m = re.exec(s);
    if (!m) return null;
    const i = m.index + 9;
    if (/^\s*StandardEncoding\b/.test(s.slice(i, i + 40))) return STANDARD_ENCODING.map((n) => n || undefined);
    const endRe = /(?:^|\s)def(?=\s|$)/g;
    endRe.lastIndex = i;
    const em = endRe.exec(s), region = s.slice(i, em ? em.index : s.length);
    const enc = new Array(256), dup = /dup\s+(\d+)\s*\/([^\s/[\]{}()<>%]*)\s+put/g;
    let any = false, d;
    while ((d = dup.exec(region))) { const c = +d[1]; if (c < 256) { enc[c] = d[2]; any = true; } }
    return any ? enc : null;
  }
  function parseType1(b, opts, warnings) {
    let clear = b, priv = null;
    if (b[0] === 0x80 && (b[1] === 1 || b[1] === 2)) {               // PFB segments
      const asc = [], bin = [];
      let p = 0;
      for (let guard = 0; p + 6 <= b.length && b[p] === 0x80 && guard < 256; guard++) {
        const type = b[p + 1];
        if (type === 3) break;
        const len = (b[p + 2] | (b[p + 3] << 8) | (b[p + 4] << 16) | (b[p + 5] << 24)) >>> 0;
        const seg = b.subarray(p + 6, Math.min(b.length, p + 6 + len));
        if (type === 1) { if (!bin.length) asc.push(seg); } else if (type === 2) bin.push(seg);
        p += 6 + len;
      }
      clear = concatBytes(asc);
      const enc = concatBytes(bin);
      if (enc.length > 8) {
        const r = findEexec(concatBytes([clear, enc]), clear.length);   // binary or (rarely) hex
        if (r) { clear = clear.subarray(0, Math.min(clear.length, r.clearEnd)); priv = r.data; }
      }
    } else {
      const r = findEexec(b, opts.length1);
      if (r) { clear = b.subarray(0, r.clearEnd); priv = r.data; }
    }
    const clearStr = latin1(clear, 0, clear.length);
    if (!priv) {                                                    // unencrypted font program?
      if (clearStr.indexOf('/CharStrings') < 0) return null;
      priv = clear;
      warn(warnings, 'Type 1: no eexec section, using clear text');
    }
    const privStr = latin1(priv, 0, priv.length);
    const R = psReader(priv);
    const lenM = /\/lenIV\s+(-?\d+)/.exec(privStr) || /\/lenIV\s+(-?\d+)/.exec(clearStr);
    const lenIV = lenM ? +lenM[1] : 4;

    // Subrs: dup <i> <len> RD <bytes> NP
    const subrsRaw = [];
    const sm = /\/Subrs\s+(\d+)\s+array/.exec(privStr);
    if (sm) {
      const n = Math.min(+sm[1], 65536);
      R.p = sm.index + sm[0].length;
      for (let k = 0; k < n + 8; k++) {
        const save = R.p;
        if (R.tok() !== 'dup') { R.p = save; break; }
        const idx = parseInt(R.tok(), 10), len = parseInt(R.tok(), 10);
        R.tok(); R.p++;
        if (!(len >= 0) || R.p + len > R.end) break;
        if (idx >= 0 && idx < n) subrsRaw[idx] = priv.subarray(R.p, R.p + len);
        R.p += len;
        const t = R.tok();
        if (t === 'noaccess') R.tok();
      }
    }
    // CharStrings: /<name> <len> RD <bytes> ND
    const names = [], data = [], nameMap = new Map();
    const cm = /\/CharStrings\s+\d+/.exec(privStr);
    if (cm) {
      R.p = cm.index + cm[0].length;
      for (let k = 0; k < 8; k++) { const save = R.p, t = R.tok(); if (t === 'begin') break; if (t && t[0] === '/') { R.p = save; break; } }
      for (let guard = 0; guard < 200000 && R.p < R.end; guard++) {
        const t = R.tok();
        if (t === null || t === 'end') break;
        if (t[0] !== '/' || t.length < 2) continue;
        const save = R.p, len = parseInt(R.tok(), 10);
        if (!(len >= 0)) { R.p = save; continue; }
        R.tok(); R.p++;
        if (R.p + len > R.end) break;
        const cs = priv.subarray(R.p, R.p + len);
        R.p += len;
        const t2 = R.tok();
        if (t2 === 'noaccess') R.tok();
        const nm = t.slice(1);
        if (nameMap.has(nm)) data[nameMap.get(nm)] = cs; else { nameMap.set(nm, names.length); names.push(nm); data.push(cs); }
      }
    }
    if (!names.length) { warn(warnings, 'Type 1: no CharStrings'); return null; }

    const dec = (raw) => (lenIV < 0 ? raw : eexecDecrypt(raw, 0, raw.length, 4330, lenIV));
    const subrs = [];
    const subr = (i) => {
      if (!(i >= 0 && i < subrsRaw.length) || !subrsRaw[i]) return null;
      return subrs[i] || (subrs[i] = dec(subrsRaw[i]));
    };
    const fontMatrix = saneMatrix(psNumbers(clearStr, 'FontMatrix')) || DEFAULT_MATRIX.slice();
    const fb = psNumbers(clearStr, 'FontBBox');
    const weights = psNumbers(clearStr, 'WeightVector') || psNumbers(privStr, 'WeightVector');
    const nmM = /\/FontName\s*\/([^\s/[\]{}()<>%]+)/.exec(clearStr);
    const gidForName = (nm) => { const g = nameMap.get(nm); return g === undefined ? -1 : g; };
    const gidForStd = (code) => (STANDARD_ENCODING[code | 0] ? gidForName(STANDARD_ENCODING[code | 0]) : -1);

    function outline(gid, depth, widthOnly) {
      if (!(gid >= 0 && gid < names.length)) return null;
      const cs = dec(data[gid]), st = t1State(widthOnly, subr, weights);
      t1Run(st, cs, 0, cs.length, 0);
      pClose(st);
      if (st.badCalls) warn(warnings, 'glyph ' + names[gid] + ': ' + st.badCalls + ' bad subroutine call(s)');
      if (widthOnly) return { path: null, width: st.width };
      let path = st.path;
      if (st.seac && depth === 0) {
        const sc = st.seac;
        path = composeSeac(path, (g) => { const r = outline(g, 1, false); return r && r.path; }, gidForStd(sc[3]), gidForStd(sc[4]), sc[1] + st.sbx - sc[0], sc[2]);
      }
      return { path, width: st.width };
    }
    const widths = new Map();
    return new FontProgram({
      format: 'type1', unitsPerEm: upmFromMatrix(fontMatrix), fontMatrix, numGlyphs: names.length, isCIDKeyed: false,
      name: nmM ? nmM[1] : '', bbox: fb && fb.length >= 4 ? fb.slice(0, 4) : null, warnings, cmaps: [],
      builtinEncoding: t1Encoding(clearStr), codeToGid: null,
      path: (gid) => { const r = outline(gid, 0, false); if (r) widths.set(gid, r.width); return r ? r.path : null; },
      width: (gid) => { if (widths.has(gid)) return widths.get(gid); const r = outline(gid, 0, true); return r ? r.width : null; },
      gidForName, nameForGid: (gid) => names[gid] || null, gidForCid: null,
    });
  }

  // ---------- FontProgram ----------
  const UNICODE_CMAPS = [[3, 10], [0, 6], [0, 4], [3, 1], [0, 3], [0, 2], [0, 1], [0, 0]];
  const isPUA = (u) => (u >= 0xe000 && u <= 0xf8ff) || u >= 0xf0000;
  class FontProgram {
    constructor(o) {
      this.format = o.format;
      this.unitsPerEm = o.unitsPerEm;
      this.fontMatrix = o.fontMatrix;
      this.numGlyphs = o.numGlyphs;
      this.isCIDKeyed = !!o.isCIDKeyed;
      this.name = o.name || '';
      this.bbox = o.bbox || null;
      this.warnings = o.warnings;
      this.builtinEncoding = o.builtinEncoding || null;
      this.cmapTables = (o.cmaps || []).map((c) => ({ platformId: c.platformId, encodingId: c.encodingId, format: c.format }));
      Object.defineProperty(this, '_s', { value: o });
      Object.defineProperty(this, '_paths', { value: new Map() });
      Object.defineProperty(this, '_widths', { value: new Map() });
      Object.defineProperty(this, '_uni', { value: { tables: null, rev: null }, writable: true });
    }
    _gid(gid) { return Number.isInteger(gid) && gid >= 0 && gid < this.numGlyphs; }
    glyphPath(gid) {
      if (!this._gid(gid)) return null;
      let r = this._paths.get(gid);
      if (r !== undefined) return r;
      try {
        r = this._s.path(gid);
        if (r && !pathIsFinite(r)) { warn(this.warnings, 'glyph ' + gid + ': non-finite coordinates'); r = null; }
      } catch (err) { warn(this.warnings, 'glyph ' + gid + ': ' + ((err && err.message) || err)); r = null; }
      if (r === undefined) r = null;
      this._paths.set(gid, r);
      return r;
    }
    advanceWidth(gid) {
      if (!this._gid(gid)) return null;
      let w = this._widths.get(gid);
      if (w !== undefined) return w;
      try { w = this._s.width ? this._s.width(gid) : null; } catch (err) { w = null; }
      if (!Number.isFinite(w)) w = null;
      this._widths.set(gid, w);
      return w;
    }
    gidForName(name) {
      if (typeof name !== 'string' || !name || !this._s.gidForName) return -1;
      try { const g = this._s.gidForName(name); return this._gid(g) ? g : -1; } catch (err) { return -1; }
    }
    nameForGid(gid) {
      if (!this._gid(gid) || !this._s.nameForGid) return null;
      try { return this._s.nameForGid(gid) || null; } catch (err) { return null; }
    }
    gidForCid(cid) {
      if (!Number.isInteger(cid) || cid < 0) return -1;
      if (!this._s.gidForCid) return cid < this.numGlyphs ? cid : -1;
      try { const g = this._s.gidForCid(cid); return this._gid(g) ? g : -1; } catch (err) { return -1; }
    }
    gidForCode(code) {
      if (!Number.isInteger(code) || code < 0 || code > 255) return -1;
      const c2g = this._s.codeToGid;
      if (c2g) return c2g[code] > 0 && this._gid(c2g[code]) ? c2g[code] : -1;
      const e = this.builtinEncoding;
      return e && e[code] ? this.gidForName(e[code]) : -1;
    }
    cmap(platformId, encodingId) {
      for (const c of this._s.cmaps || []) if (c.platformId === platformId && c.encodingId === encodingId) return c.lookup;
      return null;
    }
    _unicodeTables() {
      if (!this._uni.tables) {
        const list = [];
        for (const [p, e] of UNICODE_CMAPS) { const c = (this._s.cmaps || []).find((t) => t.platformId === p && t.encodingId === e); if (c) list.push(c); }
        this._uni.tables = list;
      }
      return this._uni.tables;
    }
    unicodeToGid(u) {
      if (!Number.isInteger(u) || u < 0) return -1;
      for (const t of this._unicodeTables()) { const g = t.lookup(u); if (g > 0 && g < this.numGlyphs) return g; }
      return -1;
    }
    gidToUnicode(gid) {
      if (!this._gid(gid)) return undefined;
      if (!this._uni.rev) {
        const rev = new Map(), n = this.numGlyphs;
        for (const t of this._unicodeTables()) {
          try {
            t.each((c, g) => {
              if (g >= n) return;
              const old = rev.get(g);
              if (old === undefined || (isPUA(old) && !isPUA(c)) || (isPUA(old) === isPUA(c) && c < old)) rev.set(g, c);
            });
          } catch (err) { /* ignore a broken subtable */ }
        }
        this._uni.rev = rev;
      }
      return this._uni.rev.get(gid);
    }
  }

  // ---------- detection and entry point ----------
  function detect(bytes) {
    const b = toBytes(bytes);
    if (!b || b.length < 4) return null;
    const t = tag4(b, 0);
    if (t === 'ttcf') return 'ttc';
    if (t === '\0\x01\0\0' || t === 'true' || t === 'typ1') return 'truetype';
    if (t === 'OTTO') return 'opentype';
    if (b[0] === 0x80 && (b[1] === 1 || b[1] === 2)) return 'type1';
    if (b[0] === 0x25 && b[1] === 0x21) return 'type1';
    if (b[0] === 1 && b[1] === 0 && b[2] >= 4 && b[2] < 32 && b[3] >= 1 && b[3] <= 4) return 'cff';
    if (b[0] === 2 && b[1] === 0 && b[2] >= 5 && b[2] < 32) return 'cff';
    if (findStr(b, 'eexec', 0, Math.min(b.length, 1 << 16)) >= 0) return 'type1';
    return null;
  }
  function parseBareCFF(b, warnings) {
    const cff = parseCFF(b, 0, b.length, warnings);
    if (!cff) return null;
    const fontMatrix = cff.fontMatrix;
    return new FontProgram({
      format: 'cff', unitsPerEm: upmFromMatrix(fontMatrix), fontMatrix, numGlyphs: cff.nGlyphs, isCIDKeyed: cff.isCID,
      name: cff.name, bbox: cff.bbox, warnings, cmaps: [], builtinEncoding: cff.builtinEncoding, codeToGid: cff.codeToGid,
      path: cff.path, width: cff.width, gidForName: cff.gidForName, nameForGid: cff.nameForGid,
      gidForCid: cff.isCID ? cff.gidForCid : null,
    });
  }
  function parse(bytes, kind, opts) {
    try {
      const b = toBytes(bytes);
      if (!b || b.length < 4) return null;
      opts = opts || {};
      const det = detect(b), order = [];
      const fam = (k) => (k === 'truetype' || k === 'opentype' || k === 'ttc' ? 'sfnt' : k === 'cff' || k === 'type1' ? k : null);
      for (const k of [fam(det), fam(kind), 'sfnt', 'cff', 'type1']) if (k && order.indexOf(k) < 0) order.push(k);
      for (const k of order) {
        const warnings = [];
        let fp = null;
        try {
          if (k === 'sfnt') fp = parseSfnt(b, opts, warnings);
          else if (k === 'cff') fp = parseBareCFF(b, warnings);
          else fp = parseType1(b, opts, warnings);
        } catch (err) { fp = null; }
        if (fp && fp.numGlyphs > 0) return fp;
      }
      return null;
    } catch (err) {
      return null;
    }
  }

  const API = {
    parse, detect, pathBBox, transformPath,
    STANDARD_STRINGS, STANDARD_ENCODING, EXPERT_ENCODING, MAC_GLYPH_NAMES,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (root) root.BTFontProg = API;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
