/*
 * pdf-fonts.js - BTFonts: PDF font dictionaries -> glyphs (character codes, Unicode, widths, outlines).
 * Plain ES2020, no modules, no dependencies. Files never leave the browser.
 * Exposes window.BTFonts (and module.exports under Node).
 * Builds on BTPdf (pdf-core.js) and BTFontProg (pdf-fontprog.js); both are resolved lazily at call time,
 * so script order does not matter.
 *
 * API
 *   await BTFonts.load(doc, fontRefOrDict, {decode?, cache?}) -> PdfFont
 *       Never throws: a missing or broken font gives a Helvetica/WinAnsi fallback with font.warnings[].
 *       decode: async (PdfStream) => Uint8Array; default BTPdf.decodeStream(s, v => doc.resolve(v)), with
 *       BTPdfImage.decodeStreamEx as a second try for other filters when pdf-image.js is loaded.
 *       Results are cached per document and font object (first decode option wins; cache: false bypasses).
 *   PdfFont {
 *     subtype: 'Type1'|'MMType1'|'TrueType'|'Type3'|'Type0', baseFont, name (subset prefix 'ABCDEF+' removed),
 *     bold, italic, serif, monospace, symbolic: booleans (FontDescriptor /Flags, /FontWeight, /ItalicAngle + name heuristics),
 *     fallbackFamily: CSS font-family list, fallbackWeight: 'normal'|'bold', fallbackStyle: 'normal'|'italic',
 *     fontMatrix: [6] ([0.001,0,0,0.001,0,0] except Type3), vertical, embedded (usable font program), warnings: string[],
 *     type3: null | {charProcs: Map<code, PdfStream>, resources: Map|null},
 *     extras: composite (Type0), ascent/descent (text space, e.g. 0.718/-0.207), spaceWidth (text space),
 *             program (BTFontProg FontProgram|null), cidOrdering ('Japan1'... for CJK CIDFonts, else '')
 *     decode(bytes: Uint8Array) -> Glyph[]   split a string operand into glyphs (encoding / CMap codespace)
 *     getPath(glyph) -> cmds|null   outline in TEXT SPACE (program glyph units mapped through its fontMatrix,
 *       so 1 = 1 em), y up: ['M',x,y] ['L',x,y] ['Q',cx,cy,x,y] ['C',x1,y1,x2,y2,x,y] ['Z']; [] for blank glyphs;
 *       null when the font is not embedded, the glyph is missing, or the font is Type3. Cached per gid.
 *   }
 *   Glyph (cached and shared between calls: frozen, never mutate) {
 *     code, unicode ('' if unknown), width (text space: W/1000; Type3: W x FontMatrix[0]),
 *     isSpace (single-byte code 32: word spacing applies), gid (-1 unknown), cid (Type0 fonts; -1 otherwise/unknown),
 *     vertical fonts only: w1 (vertical displacement w1y, text space, negative = downwards; DW2 default -1),
 *       vx, vy (position vector from origin 0 to origin 1, text space; defaults width/2 and 0.88)
 *   }
 *   Code -> glyph: TrueType per PDF 32000 9.6.6.4 (non-symbolic: name -> Unicode -> (3,1), name -> MacRoman -> (1,0),
 *     post names; symbolic: (3,0) with code, F000/F100/F200 + code, then (1,0); no cmap: code = glyph index);
 *     Type1/CFF by glyph name, then the program's built-in encoding; Type0: code -> CID (Identity, embedded CMap,
 *     usecmap) -> glyph via CIDToGIDMap (TrueType; entries of 0 count as missing) or the CFF charset; predefined
 *     Uni* CMaps (CID unknown) via Unicode -> glyph. Glyphs that cannot be resolved get gid -1 (draw g.unicode).
 *   Widths: /Widths (codes outside FirstChar..LastChar get MissingWidth, default 0); without /Widths the program's
 *     advance, then the standard 14 AFM by glyph name; Type0: W/DW by CID (W2/DW2 for vertical fonts).
 *   Unicode priority: ToUnicode CMap > encoding glyph name (AGL subset, uniXXXX/uXXXX) > embedded program
 *     (post/charset names, reverse cmap) > predefined Uni*-UCS2/UTF16/UTF8/UTF32 CMap code (legacy CJK CMaps via
 *     TextDecoder where available) > simple-font heuristics (Cdd/Gxx names, printable ASCII code) > ''.
 *     Latin ligatures (U+FB00-FB06) are expanded ('fi') and Kangxi/CJK radicals are NFKC-normalised to the unified
 *     ideographs ('⽂' -> '文'), so extracted text stays searchable; other code points are kept as given.
 *   BTFonts.glyphNameToUnicode(name, baseFont?) -> string ('' unknown). AGL subset of every name in the encodings below
 *     plus extras (ff, fi, ffi, dotlessi, nbspace, sfthyphen, afii1xxxx Cyrillic...), uniXXXX[XXXX...], uXXXX[XX],
 *     suffixes ('a.sc' -> 'a'), ligatures ('f_f_i' -> 'ffi'), small caps / oldstyle / superior forms. ZapfDingbats
 *     names (a1..a206) resolve only when baseFont is a ZapfDingbats font.
 *   BTFonts.ENCODINGS {StandardEncoding, WinAnsiEncoding, MacRomanEncoding, MacExpertEncoding, PDFDocEncoding,
 *     SymbolSetEncoding, ZapfDingbatsEncoding}: arrays of 256 glyph names ('' = unused code)
 *   BTFonts.standardWidth(baseFont, glyphName) -> number|undefined   Adobe AFM width (1000 units/em) for the
 *     standard 14 fonts and aliases (Arial*, TimesNewRoman*, CourierNew*, Helvetica-Narrow (x0.82), ...)
 *   BTFonts.standardFontName(baseFont) -> one of the 14 standard font names | null
 *   BTFonts.parseCMap(bytes) -> {codespace: [{n, lo: bytes[], hi: bytes[]}], cids: Map, cidRanges, notdef,
 *     unicode: Map<code, string>, uniRanges, wmode, usecmap, name}   (diagnostics; bfrange > 4096 codes stay ranges)
 *
 * Example:
 *   const font = await BTFonts.load(doc, resources.get('Font').get('F1'));
 *   for (const g of font.decode(stringOperand.bytes)) {
 *     const path = font.getPath(g);   // else draw g.unicode with font.fallbackFamily
 *     x += (g.width * fontSize + charSpacing + (g.isSpace ? wordSpacing : 0)) * horizontalScale;
 *   }
 */
(function (root) {
  'use strict';

  // ---------- lazy dependencies ----------
  function optional(name, file) {
    if (root && root[name]) return root[name];
    if (typeof require === 'function') { try { return require(file); } catch (e) { return null; } }
    return null;
  }
  const P = () => optional('BTPdf', './pdf-core.js');
  const FP = () => optional('BTFontProg', './pdf-fontprog.js');
  const IMG = () => optional('BTPdfImage', './pdf-image.js');

  // ---------- small helpers ----------
  const DEFAULT_MATRIX = Object.freeze([0.001, 0, 0, 0.001, 0, 0]);
  const MAX_WARNINGS = 40;
  function latin1(b, s, e) {
    let out = '';
    for (let i = s; i < e; i += 8192) out += String.fromCharCode.apply(null, b.subarray(i, Math.min(e, i + 8192)));
    return out;
  }
  // printable code point -> string ('' for controls, surrogates, non-characters, out of range)
  function cpStr(cp) {
    if (typeof cp !== 'number' || !(cp >= 0x20) || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF) || cp === 0xFFFE || cp === 0xFFFF || (cp >= 0x7F && cp < 0xA0)) return '';
    return String.fromCodePoint(cp);
  }
  const LIGATURES = { '\uFB00': 'ff', '\uFB01': 'fi', '\uFB02': 'fl', '\uFB03': 'ffi', '\uFB04': 'ffl', '\uFB05': 'st', '\uFB06': 'st' };
  // Kangxi / CJK radicals (some producers' ToUnicode use them for ideographs): NFKC gives the unified ideograph
  const RADICALS = /[\u2E80-\u2EFF\u2F00-\u2FDF]/;
  function cleanUnicode(s) {
    if (!s) return '';
    if (s.length === 1) {
      const c = s.charCodeAt(0);
      if (c === 0 || c === 0xFFFD) return '';
      if (c >= 0xFB00 && c <= 0xFB06) return LIGATURES[s];
      return c >= 0x2E80 && c <= 0x2FDF ? s.normalize('NFKC') : s;
    }
    if (s.indexOf('\u0000') >= 0) s = s.replace(/\u0000/g, '');
    if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
    if (RADICALS.test(s)) s = s.normalize('NFKC');
    return s.replace(/[\uFB00-\uFB06]/g, (m) => LIGATURES[m]);
  }

  // ---------- encodings ----------
  function mkEnc(parts) {
    const a = new Array(256).fill('');
    for (const [start, list] of parts) { let c = start; for (const n of list.trim().split(/\s+/)) { if (n !== '_' && c < 256) a[c] = n; c++; } }
    return a;
  }
  const ASCII_NAMES = 'space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash ' +
    'zero one two three four five six seven eight nine colon semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z ' +
    'bracketleft backslash bracketright asciicircum underscore grave a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde';
  const LATIN1_HIGH = 'degree plusminus twosuperior threesuperior acute mu paragraph periodcentered cedilla onesuperior ordmasculine guillemotright ' +
    'onequarter onehalf threequarters questiondown Agrave Aacute Acircumflex Atilde Adieresis Aring AE Ccedilla Egrave Eacute Ecircumflex Edieresis ' +
    'Igrave Iacute Icircumflex Idieresis Eth Ntilde Ograve Oacute Ocircumflex Otilde Odieresis multiply Oslash Ugrave Uacute Ucircumflex Udieresis ' +
    'Yacute Thorn germandbls agrave aacute acircumflex atilde adieresis aring ae ccedilla egrave eacute ecircumflex edieresis igrave iacute icircumflex ' +
    'idieresis eth ntilde ograve oacute ocircumflex otilde odieresis divide oslash ugrave uacute ucircumflex udieresis yacute thorn ydieresis';
  const StandardEncoding = mkEnc([[32, ASCII_NAMES], [39, 'quoteright'], [96, 'quoteleft'],
    [161, 'exclamdown cent sterling fraction yen florin section currency quotesingle quotedblleft guillemotleft guilsinglleft guilsinglright fi fl'],
    [177, 'endash dagger daggerdbl periodcentered _ paragraph bullet quotesinglbase quotedblbase quotedblright guillemotright ellipsis perthousand _ questiondown'],
    [193, 'grave acute circumflex tilde macron breve dotaccent dieresis _ ring cedilla _ hungarumlaut ogonek caron emdash'],
    [225, 'AE _ ordfeminine'], [232, 'Lslash Oslash OE ordmasculine'], [241, 'ae'], [245, 'dotlessi'], [248, 'lslash oslash oe germandbls']]);
  const WinAnsiEncoding = mkEnc([[32, ASCII_NAMES], [127, 'bullet'],
    [128, 'Euro bullet quotesinglbase florin quotedblbase ellipsis dagger daggerdbl circumflex perthousand Scaron guilsinglleft OE bullet Zcaron bullet'],
    [144, 'bullet quoteleft quoteright quotedblleft quotedblright bullet endash emdash tilde trademark scaron guilsinglright oe bullet zcaron Ydieresis'],
    [160, 'space exclamdown cent sterling currency yen brokenbar section dieresis copyright ordfeminine guillemotleft logicalnot hyphen registered macron'],
    [176, LATIN1_HIGH]]);
  const MacRomanEncoding = mkEnc([[32, ASCII_NAMES],
    [128, 'Adieresis Aring Ccedilla Eacute Ntilde Odieresis Udieresis aacute agrave acircumflex adieresis atilde aring ccedilla eacute egrave ' +
      'ecircumflex edieresis iacute igrave icircumflex idieresis ntilde oacute ograve ocircumflex odieresis otilde uacute ugrave ucircumflex udieresis'],
    [160, 'dagger degree cent sterling section bullet paragraph germandbls registered copyright trademark acute dieresis notequal AE Oslash ' +
      'infinity plusminus lessequal greaterequal yen mu partialdiff summation product pi integral ordfeminine ordmasculine Omega ae oslash'],
    [192, 'questiondown exclamdown logicalnot radical florin approxequal Delta guillemotleft guillemotright ellipsis space Agrave Atilde Otilde OE oe ' +
      'endash emdash quotedblleft quotedblright quoteleft quoteright divide lozenge ydieresis Ydieresis fraction currency guilsinglleft guilsinglright fi fl'],
    [224, 'daggerdbl periodcentered quotesinglbase quotedblbase perthousand Acircumflex Ecircumflex Aacute Edieresis Egrave Iacute Icircumflex Idieresis ' +
      'Igrave Oacute Ocircumflex apple Ograve Uacute Ucircumflex Ugrave dotlessi circumflex tilde macron breve dotaccent ring cedilla hungarumlaut ogonek caron']]);
  const MacExpertEncoding = mkEnc([
    [32, 'space exclamsmall Hungarumlautsmall centoldstyle dollaroldstyle dollarsuperior ampersandsmall Acutesmall parenleftsuperior parenrightsuperior ' +
      'twodotenleader onedotenleader comma hyphen period fraction zerooldstyle oneoldstyle twooldstyle threeoldstyle fouroldstyle fiveoldstyle sixoldstyle ' +
      'sevenoldstyle eightoldstyle nineoldstyle colon semicolon _ threequartersemdash _ questionsmall'],
    [68, 'Ethsmall _ _ onequarter onehalf threequarters oneeighth threeeighths fiveeighths seveneighths onethird twothirds'],
    [86, 'ff fi fl ffi ffl parenleftinferior _ parenrightinferior Circumflexsmall hypheninferior Gravesmall Asmall Bsmall Csmall Dsmall Esmall Fsmall ' +
      'Gsmall Hsmall Ismall Jsmall Ksmall Lsmall Msmall Nsmall Osmall Psmall Qsmall Rsmall Ssmall Tsmall Usmall Vsmall Wsmall Xsmall Ysmall Zsmall ' +
      'colonmonetary onefitted rupiah Tildesmall'],
    [129, 'asuperior centsuperior'],
    [137, 'Aacutesmall Agravesmall Acircumflexsmall Adieresissmall Atildesmall Aringsmall Ccedillasmall Eacutesmall Egravesmall Ecircumflexsmall ' +
      'Edieresissmall Iacutesmall Igravesmall Icircumflexsmall Idieresissmall Ntildesmall Oacutesmall Ogravesmall Ocircumflexsmall Odieresissmall ' +
      'Otildesmall Uacutesmall Ugravesmall Ucircumflexsmall Udieresissmall _ eightsuperior fourinferior threeinferior sixinferior eightinferior ' +
      'seveninferior Scaronsmall _ centinferior twoinferior _ Dieresissmall _ Caronsmall osuperior fiveinferior _ commainferior periodinferior ' +
      'Yacutesmall _ dollarinferior _ _ Thornsmall _ nineinferior zeroinferior Zcaronsmall AEsmall Oslashsmall questiondownsmall oneinferior Lslashsmall'],
    [203, 'Cedillasmall'], [209, 'OEsmall figuredash hyphensuperior'], [216, 'exclamdownsmall _ Ydieresissmall'],
    [220, 'onesuperior twosuperior threesuperior foursuperior fivesuperior sixsuperior sevensuperior ninesuperior zerosuperior _ esuperior rsuperior tsuperior'],
    [235, 'isuperior ssuperior dsuperior'],
    [242, 'lsuperior Ogoneksmall Brevesmall Macronsmall bsuperior nsuperior msuperior commasuperior periodsuperior Dotaccentsmall Ringsmall']]);
  const PDFDocEncoding = mkEnc([[24, 'breve caron circumflex dotaccent hungarumlaut ogonek ring tilde'], [32, ASCII_NAMES],
    [128, 'bullet dagger daggerdbl ellipsis emdash endash florin fraction guilsinglleft guilsinglright minus perthousand quotedblbase quotedblleft ' +
      'quotedblright quoteleft quoteright quotesinglbase trademark fi fl Lslash OE Scaron Ydieresis Zcaron dotlessi lslash oe scaron zcaron'],
    [160, 'Euro exclamdown cent sterling currency yen brokenbar section dieresis copyright ordfeminine guillemotleft logicalnot _ registered macron'],
    [176, LATIN1_HIGH]]);
  const SymbolSetEncoding = mkEnc([
    [32, 'space exclam universal numbersign existential percent ampersand suchthat parenleft parenright asteriskmath plus comma minus period slash ' +
      'zero one two three four five six seven eight nine colon semicolon less equal greater question congruent Alpha Beta Chi Delta Epsilon Phi Gamma ' +
      'Eta Iota theta1 Kappa Lambda Mu Nu Omicron Pi Theta Rho Sigma Tau Upsilon sigma1 Omega Xi Psi Zeta bracketleft therefore bracketright ' +
      'perpendicular underscore radicalex alpha beta chi delta epsilon phi gamma eta iota phi1 kappa lambda mu nu omicron pi theta rho sigma tau ' +
      'upsilon omega1 omega xi psi zeta braceleft bar braceright similar'],
    [160, 'Euro Upsilon1 minute lessequal fraction infinity florin club diamond heart spade arrowboth arrowleft arrowup arrowright arrowdown degree ' +
      'plusminus second greaterequal multiply proportional partialdiff bullet divide notequal equivalence approxequal ellipsis arrowvertex arrowhorizex ' +
      'carriagereturn aleph Ifraktur Rfraktur weierstrass circlemultiply circleplus emptyset intersection union propersuperset reflexsuperset notsubset ' +
      'propersubset reflexsubset element notelement angle gradient registerserif copyrightserif trademarkserif product radical dotmath logicalnot ' +
      'logicaland logicalor arrowdblboth arrowdblleft arrowdblup arrowdblright arrowdbldown lozenge angleleft registersans copyrightsans trademarksans ' +
      'summation parenlefttp parenleftex parenleftbt bracketlefttp bracketleftex bracketleftbt bracelefttp braceleftmid braceleftbt braceex _ ' +
      'angleright integral integraltp integralex integralbt parenrighttp parenrightex parenrightbt bracketrighttp bracketrightex bracketrightbt ' +
      'bracerighttp bracerightmid bracerightbt']]);
  const ZapfDingbatsEncoding = mkEnc([
    [32, 'space a1 a2 a202 a3 a4 a5 a119 a118 a117 a11 a12 a13 a14 a15 a16 a105 a17 a18 a19 a20 a21 a22 a23 a24 a25 a26 a27 a28 a6 a7 a8 a9 a10 ' +
      'a29 a30 a31 a32 a33 a34 a35 a36 a37 a38 a39 a40 a41 a42 a43 a44 a45 a46 a47 a48 a49 a50 a51 a52 a53 a54 a55 a56 a57 a58 a59 a60 a61 a62 a63 ' +
      'a64 a65 a66 a67 a68 a69 a70 a71 a72 a73 a74 a203 a75 a204 a76 a77 a78 a79 a81 a82 a83 a84 a97 a98 a99 a100'],
    [128, 'a89 a90 a93 a94 a91 a92 a205 a85 a206 a86 a87 a88 a95 a96'],
    [161, 'a101 a102 a103 a104 a106 a107 a108 a112 a111 a110 a109 a120 a121 a122 a123 a124 a125 a126 a127 a128 a129 a130 a131 a132 a133 a134 a135 ' +
      'a136 a137 a138 a139 a140 a141 a142 a143 a144 a145 a146 a147 a148 a149 a150 a151 a152 a153 a154 a155 a156 a157 a158 a159 a160 a161 a163 a164 ' +
      'a196 a165 a192 a166 a167 a168 a169 a170 a171 a172 a173 a162 a174 a175 a176 a177 a178 a179 a193 a180 a199 a181 a200 a182 _ a201 a183 a184 ' +
      'a197 a185 a194 a198 a186 a195 a187 a188 a189 a190 a191']]);
  const ENCODINGS = { StandardEncoding, WinAnsiEncoding, MacRomanEncoding, MacExpertEncoding, PDFDocEncoding, SymbolSetEncoding, ZapfDingbatsEncoding };
  let MAC_ROMAN_INDEX = null;
  function macRomanCode(name) {
    if (!MAC_ROMAN_INDEX) { MAC_ROMAN_INDEX = new Map(); MacRomanEncoding.forEach((n, c) => { if (n && !MAC_ROMAN_INDEX.has(n)) MAC_ROMAN_INDEX.set(n, c); }); }
    const c = MAC_ROMAN_INDEX.get(name); return c === undefined ? -1 : c;
  }

  // ---------- glyph names -> Unicode ----------
  // AGL subset: every name used by the encodings above plus common extras. 'name hex' pairs; ASCII and
  // Latin-1 names are filled in from WinAnsiEncoding.
  const AGL_EXTRA =
    'quoteright 2019 quoteleft 2018 nbspace A0 nonbreakingspace A0 sfthyphen AD softhyphen AD Euro 20AC euro 20AC bullet 2022 quotesinglbase 201A ' +
    'florin 192 quotedblbase 201E ellipsis 2026 dagger 2020 daggerdbl 2021 circumflex 2C6 perthousand 2030 Scaron 160 guilsinglleft 2039 OE 152 ' +
    'Zcaron 17D quotedblleft 201C quotedblright 201D endash 2013 emdash 2014 tilde 2DC trademark 2122 scaron 161 guilsinglright 203A oe 153 ' +
    'zcaron 17E Ydieresis 178 fraction 2044 fi FB01 fl FB02 ff FB00 ffi FB03 ffl FB04 st FB06 longst FB05 dotlessi 131 dotlessj 237 Lslash 141 ' +
    'lslash 142 breve 2D8 dotaccent 2D9 ring 2DA ogonek 2DB hungarumlaut 2DD caron 2C7 minus 2212 notequal 2260 infinity 221E lessequal 2264 ' +
    'greaterequal 2265 partialdiff 2202 summation 2211 product 220F pi 3C0 integral 222B Omega 3A9 radical 221A approxequal 2248 Delta 2206 ' +
    'lozenge 25CA apple F8FF overscore AF middot B7 ' +
    'Amacron 100 amacron 101 Abreve 102 abreve 103 Aogonek 104 aogonek 105 Cacute 106 cacute 107 Ccircumflex 108 ccircumflex 109 Cdotaccent 10A ' +
    'cdotaccent 10B Cdot 10A cdot 10B Ccaron 10C ccaron 10D Dcaron 10E dcaron 10F Dcroat 110 Dslash 110 dcroat 111 dmacron 111 Emacron 112 ' +
    'emacron 113 Ebreve 114 ebreve 115 Edotaccent 116 edotaccent 117 Edot 116 edot 117 Eogonek 118 eogonek 119 Ecaron 11A ecaron 11B ' +
    'Gcircumflex 11C gcircumflex 11D Gbreve 11E gbreve 11F Gdotaccent 120 gdotaccent 121 Gdot 120 gdot 121 Gcommaaccent 122 Gcedilla 122 ' +
    'gcommaaccent 123 gcedilla 123 Hcircumflex 124 hcircumflex 125 Hbar 126 hbar 127 Itilde 128 itilde 129 Imacron 12A imacron 12B Ibreve 12C ' +
    'ibreve 12D Iogonek 12E iogonek 12F Idotaccent 130 Idot 130 IJ 132 ij 133 Jcircumflex 134 jcircumflex 135 Kcommaaccent 136 Kcedilla 136 ' +
    'kcommaaccent 137 kcedilla 137 kgreenlandic 138 Lacute 139 lacute 13A Lcommaaccent 13B Lcedilla 13B lcommaaccent 13C lcedilla 13C Lcaron 13D ' +
    'lcaron 13E Ldot 13F Ldotaccent 13F ldot 140 ldotaccent 140 Nacute 143 nacute 144 Ncommaaccent 145 Ncedilla 145 ncommaaccent 146 ncedilla 146 ' +
    'Ncaron 147 ncaron 148 napostrophe 149 quoterightn 149 Eng 14A eng 14B Omacron 14C omacron 14D Obreve 14E obreve 14F Ohungarumlaut 150 ' +
    'Odblacute 150 ohungarumlaut 151 odblacute 151 Racute 154 racute 155 Rcommaaccent 156 Rcedilla 156 rcommaaccent 157 rcedilla 157 Rcaron 158 ' +
    'rcaron 159 Sacute 15A sacute 15B Scircumflex 15C scircumflex 15D Scedilla 15E scedilla 15F Tcommaaccent 162 Tcedilla 162 tcommaaccent 163 ' +
    'tcedilla 163 Tcaron 164 tcaron 165 Tbar 166 tbar 167 Utilde 168 utilde 169 Umacron 16A umacron 16B Ubreve 16C ubreve 16D Uring 16E uring 16F ' +
    'Uhungarumlaut 170 Udblacute 170 uhungarumlaut 171 udblacute 171 Uogonek 172 uogonek 173 Wcircumflex 174 wcircumflex 175 Ycircumflex 176 ' +
    'ycircumflex 177 Zacute 179 zacute 17A Zdotaccent 17B Zdot 17B zdotaccent 17C zdot 17C longs 17F slong 17F Scommaaccent 218 scommaaccent 219 ' +
    'commaaccent 326 Ohorn 1A0 ohorn 1A1 Uhorn 1AF uhorn 1B0 Gcaron 1E6 gcaron 1E7 Aringacute 1FA aringacute 1FB AEacute 1FC aeacute 1FD ' +
    'Oslashacute 1FE oslashacute 1FF Schwa 18F schwa 259 Wgrave 1E80 wgrave 1E81 Wacute 1E82 wacute 1E83 Wdieresis 1E84 wdieresis 1E85 ' +
    'Ygrave 1EF2 ygrave 1EF3 gravecomb 300 acutecomb 301 tildecomb 303 hookabovecomb 309 dotbelowcomb 323 afii57929 2BC afii64937 2BD ' +
    'Alpha 391 Beta 392 Gamma 393 Epsilon 395 Zeta 396 Eta 397 Theta 398 Iota 399 Kappa 39A Lambda 39B Mu 39C Nu 39D Xi 39E Omicron 39F Pi 3A0 ' +
    'Rho 3A1 Sigma 3A3 Tau 3A4 Upsilon 3A5 Phi 3A6 Chi 3A7 Psi 3A8 alpha 3B1 beta 3B2 gamma 3B3 delta 3B4 epsilon 3B5 zeta 3B6 eta 3B7 theta 3B8 ' +
    'iota 3B9 kappa 3BA lambda 3BB nu 3BD xi 3BE omicron 3BF rho 3C1 sigma1 3C2 sigma 3C3 tau 3C4 upsilon 3C5 phi 3C6 chi 3C7 psi 3C8 omega 3C9 ' +
    'theta1 3D1 Upsilon1 3D2 phi1 3D5 omega1 3D6 Alphatonos 386 Epsilontonos 388 Etatonos 389 Iotatonos 38A Omicrontonos 38C Upsilontonos 38E ' +
    'Omegatonos 38F iotadieresistonos 390 Iotadieresis 3AA Upsilondieresis 3AB alphatonos 3AC epsilontonos 3AD etatonos 3AE iotatonos 3AF ' +
    'upsilondieresistonos 3B0 iotadieresis 3CA upsilondieresis 3CB omicrontonos 3CC upsilontonos 3CD omegatonos 3CE tonos 384 dieresistonos 385 ' +
    'anoteleia 387 Deltagreek 394 Omegagreek 3A9 mugreek 3BC increment 2206 Ohm 2126 micro B5 ' +
    'universal 2200 existential 2203 suchthat 220B asteriskmath 2217 congruent 2245 therefore 2234 perpendicular 22A5 radicalex 203E similar 223C ' +
    'minute 2032 second 2033 club 2663 diamond 2666 heart 2665 spade 2660 arrowboth 2194 arrowleft 2190 arrowup 2191 arrowright 2192 arrowdown 2193 ' +
    'proportional 221D equivalence 2261 arrowvertex 23D0 arrowhorizex 23AF carriagereturn 21B5 aleph 2135 Ifraktur 2111 Rfraktur 211C ' +
    'weierstrass 2118 circlemultiply 2297 circleplus 2295 emptyset 2205 intersection 2229 union 222A propersuperset 2283 reflexsuperset 2287 ' +
    'notsubset 2284 propersubset 2282 reflexsubset 2286 element 2208 notelement 2209 angle 2220 gradient 2207 registerserif AE copyrightserif A9 ' +
    'trademarkserif 2122 dotmath 22C5 logicaland 2227 logicalor 2228 arrowdblboth 21D4 arrowdblleft 21D0 arrowdblup 21D1 arrowdblright 21D2 ' +
    'arrowdbldown 21D3 angleleft 2329 registersans AE copyrightsans A9 trademarksans 2122 parenlefttp 239B parenleftex 239C parenleftbt 239D ' +
    'bracketlefttp 23A1 bracketleftex 23A2 bracketleftbt 23A3 bracelefttp 23A7 braceleftmid 23A8 braceleftbt 23A9 braceex 23AA angleright 232A ' +
    'integraltp 2320 integralex 23AE integralbt 2321 parenrighttp 239E parenrightex 239F parenrightbt 23A0 bracketrighttp 23A4 bracketrightex 23A5 ' +
    'bracketrightbt 23A6 bracerighttp 23AB bracerightmid 23AC bracerightbt 23AD ' +
    'figuredash 2012 quotereversed 201B exclamdbl 203C onedotenleader 2024 twodotenleader 2025 colonmonetary 20A1 franc 20A3 lira 20A4 peseta 20A7 ' +
    'dong 20AB oneeighth 215B threeeighths 215C fiveeighths 215D seveneighths 215E onethird 2153 twothirds 2154 zerosuperior 2070 foursuperior 2074 ' +
    'fivesuperior 2075 sixsuperior 2076 sevensuperior 2077 eightsuperior 2078 ninesuperior 2079 parenleftsuperior 207D parenrightsuperior 207E ' +
    'nsuperior 207F zeroinferior 2080 oneinferior 2081 twoinferior 2082 threeinferior 2083 fourinferior 2084 fiveinferior 2085 sixinferior 2086 ' +
    'seveninferior 2087 eightinferior 2088 nineinferior 2089 parenleftinferior 208D parenrightinferior 208E checkmark 2713 filledbox 25A0 ' +
    'H22073 25A1 H18533 25CF H18543 25AA H18551 25AB filledrect 25AC triagup 25B2 triagdn 25BC triagrt 25BA triaglf 25C4 circle 25CB ' +
    'openbullet 25E6 invbullet 25D8 invcircle 25D9 smileface 263A invsmileface 263B sun 263C female 2640 male 2642 musicalnote 266A ' +
    'musicalnotedbl 266B house 2302 arrowupdn 2195 arrowupdnbse 21A8 shade 2592 ltshade 2591 dkshade 2593 block 2588 lfblock 258C rtblock 2590 ' +
    'upblock 2580 dnblock 2584 estimated 212E afii61352 2116 afii00208 2015 afii61248 2105 afii61289 2113 numero 2116 careof 2105 prescription 211E';
  // Symbol-font readings of names that mean something else in Latin fonts
  const SYMBOL_OVERRIDES = { Delta: '\u0394', Omega: '\u03A9', mu: '\u03BC' };
  // Wingdings codes commonly used as bullets (Microsoft Word) -> Unicode
  const WINGDINGS = { 0x4A: 0x263A, 0x4C: 0x2639, 0x6C: 0x25CF, 0x6E: 0x25A0, 0x6F: 0x25A1, 0x71: 0x2751, 0x75: 0x25C6, 0x76: 0x2756, 0xA7: 0x25AA,
    0xA8: 0x25FB, 0xD8: 0x27A2, 0xFB: 0x2718, 0xFC: 0x2714, 0xFD: 0x2612, 0xFE: 0x2611 };
  function dingbatCode(code) {
    if (code >= 0x21 && code <= 0x7E) {
      const ex = { 0x25: 0x260E, 0x2A: 0x261B, 0x2B: 0x261E, 0x48: 0x2605, 0x6C: 0x25CF, 0x6E: 0x25A0, 0x73: 0x25B2, 0x74: 0x25BC, 0x75: 0x25C6, 0x77: 0x25D7 };
      return ex[code] || 0x2700 + code - 0x20;
    }
    if (code >= 0x80 && code <= 0x8D) return 0x2768 + code - 0x80;
    if (code >= 0xA1 && code <= 0xA7) return 0x2761 + code - 0xA1;
    if (code >= 0xA8 && code <= 0xAB) return [0x2663, 0x2666, 0x2665, 0x2660][code - 0xA8];
    if (code >= 0xAC && code <= 0xB5) return 0x2460 + code - 0xAC;
    if (code >= 0xB6 && code <= 0xFE) return code === 0xD5 ? 0x2192 : code === 0xD6 ? 0x2194 : code === 0xD7 ? 0x2195 : 0x26C0 + code;
    return 0;
  }
  let AGL = null, DINGBATS = null;
  const DERIVED = new Map();
  function agl() {
    if (AGL) return AGL;
    AGL = new Map();
    WinAnsiEncoding.forEach((n, c) => { if (n && ((c >= 32 && c < 127) || (c >= 161 && c !== 173))) AGL.set(n, String.fromCharCode(c)); });
    const t = AGL_EXTRA.split(' ');
    for (let i = 0; i + 1 < t.length; i += 2) AGL.set(t[i], String.fromCodePoint(parseInt(t[i + 1], 16)));
    return AGL;
  }
  function dingbats() {
    if (!DINGBATS) { DINGBATS = new Map(); ZapfDingbatsEncoding.forEach((n, c) => { if (n && n !== 'space') DINGBATS.set(n, String.fromCodePoint(dingbatCode(c))); }); DINGBATS.set('space', ' '); }
    return DINGBATS;
  }
  // afii1xxxx Cyrillic names
  function afiiCyrillic(n) {
    if (n >= 10017 && n <= 10022) return 0x410 + n - 10017;
    if (n === 10023) return 0x401;
    if (n >= 10024 && n <= 10049) return 0x416 + n - 10024;
    if (n >= 10065 && n <= 10070) return 0x430 + n - 10065;
    if (n === 10071) return 0x451;
    if (n >= 10072 && n <= 10097) return 0x436 + n - 10072;
    const t = { 10050: 0x490, 10051: 0x402, 10052: 0x403, 10053: 0x404, 10054: 0x405, 10055: 0x406, 10056: 0x407, 10057: 0x408, 10058: 0x409,
      10059: 0x40A, 10060: 0x40B, 10061: 0x40C, 10062: 0x40E, 10145: 0x40F, 10098: 0x491, 10099: 0x452, 10100: 0x453, 10101: 0x454, 10102: 0x455,
      10103: 0x456, 10104: 0x457, 10105: 0x458, 10106: 0x459, 10107: 0x45A, 10108: 0x45B, 10109: 0x45C, 10110: 0x45E, 10193: 0x45F };
    return t[n] || 0;
  }
  function deriveUnicode(name, depth) {
    if (depth > 4 || name.length > 200) return '';
    const dot = name.indexOf('.');
    if (dot > 0) return glyphNameToUnicode0(name.slice(0, dot), depth + 1);
    if (dot === 0) return '';
    if (name.indexOf('_') > 0) {
      let s = '';
      for (const part of name.split('_')) { const u = glyphNameToUnicode0(part, depth + 1); if (!u) return ''; s += u; }
      return s;
    }
    let m = /^uni((?:[0-9A-Fa-f]{4})+)$/.exec(name);
    if (m) {
      let s = '';
      for (let i = 0; i < m[1].length; i += 4) { const u = cpStr(parseInt(m[1].slice(i, i + 4), 16)); if (!u) return ''; s += u; }
      return s;
    }
    if ((m = /^u([0-9A-Fa-f]{4,6})$/.exec(name))) return cpStr(parseInt(m[1], 16));
    if ((m = /^afii(\d{5})$/.exec(name))) { const c = afiiCyrillic(+m[1]); return c ? String.fromCharCode(c) : ''; }
    if ((m = /^(.+)small$/.exec(name))) {
      const base = m[1];
      const u = glyphNameToUnicode0(base, depth + 1) || glyphNameToUnicode0(base[0].toLowerCase() + base.slice(1), depth + 1);
      return u ? u.toLowerCase() : '';
    }
    if ((m = /^(.+)(?:oldstyle|superior|inferior)$/.exec(name))) return glyphNameToUnicode0(m[1], depth + 1);
    return '';
  }
  function glyphNameToUnicode0(name, depth) {
    const v = agl().get(name);
    if (v !== undefined) return v;
    let d = DERIVED.get(name);
    if (d === undefined) { d = deriveUnicode(name, depth); if (DERIVED.size < 50000) DERIVED.set(name, d); }
    return d;
  }
  // baseFont (optional): ZapfDingbats 'a1'..'a206' names are only read as dingbats for a ZapfDingbats/Dingbats font,
  // because other fonts (e.g. dvips Type3 fonts) reuse names like 'a65' for plain letters
  function glyphNameToUnicode(name, baseFont) {
    if (!name || typeof name !== 'string') return '';
    if (baseFont && /zapfdingbats|dingbats/i.test(String(baseFont))) { const d = dingbats().get(name); if (d) return d; }
    return cleanUnicode(glyphNameToUnicode0(name, 0));
  }
  // last-resort readings of code-like glyph names (pdf.js / Preview heuristics): Gxx (hex), g00xx (hex), Cdd/cddd (decimal)
  function codeNameUnicode(name) {
    let m;
    if ((m = /^G([0-9A-Fa-f]{2})$/.exec(name))) return cpStr(parseInt(m[1], 16));
    if ((m = /^g([0-9A-Fa-f]{4})$/.exec(name))) return cpStr(parseInt(m[1], 16));
    if ((m = /^[Cc](\d{2,3})$/.exec(name))) return cpStr(parseInt(m[1], 10));
    return '';
  }
  let AGL_REVERSE = null;
  // a standard glyph name for the same character ('uni0041' -> 'A', 'A' -> 'A')
  function standardGlyphName(name) {
    if (agl().has(name)) return name;
    const u = glyphNameToUnicode0(name, 0);
    if (!u) return null;
    if (!AGL_REVERSE) { AGL_REVERSE = new Map(); for (const [n, s] of agl()) if (!AGL_REVERSE.has(s)) AGL_REVERSE.set(s, n); }
    return AGL_REVERSE.get(u) || null;
  }

  // Glyph names of the standard Latin character set (315 glyphs, Adobe Core14 AFM order).
  const STD_LATIN_NAMES = (
    'space exclam quotedbl numbersign dollar percent ampersand quoteright parenleft parenright asterisk plus comma hyphen period slash zero one two three ' +
    'four five six seven eight nine colon semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft ' +
    'backslash bracketright asciicircum underscore quoteleft a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde ' +
    'exclamdown cent sterling fraction yen florin section currency quotesingle quotedblleft guillemotleft guilsinglleft guilsinglright fi fl endash dagger ' +
    'daggerdbl periodcentered paragraph bullet quotesinglbase quotedblbase quotedblright guillemotright ellipsis perthousand questiondown grave acute ' +
    'circumflex tilde macron breve dotaccent dieresis ring cedilla hungarumlaut ogonek caron emdash AE ordfeminine Lslash Oslash OE ordmasculine ae ' +
    'dotlessi lslash oslash oe germandbls Idieresis eacute abreve uhungarumlaut ecaron Ydieresis divide Yacute Acircumflex aacute Ucircumflex yacute ' +
    'scommaaccent ecircumflex Uring Udieresis aogonek Uacute uogonek Edieresis Dcroat commaaccent copyright Emacron ccaron aring Ncommaaccent lacute agrave ' +
    'Tcommaaccent Cacute atilde Edotaccent scaron scedilla iacute lozenge Rcaron Gcommaaccent ucircumflex acircumflex Amacron rcaron ccedilla Zdotaccent ' +
    'Thorn Omacron Racute Sacute dcaron Umacron uring threesuperior Ograve Agrave Abreve multiply uacute Tcaron partialdiff ydieresis Nacute icircumflex ' +
    'Ecircumflex adieresis edieresis cacute nacute umacron Ncaron Iacute plusminus brokenbar registered Gbreve Idotaccent summation Egrave racute omacron ' +
    'Zacute Zcaron greaterequal Eth Ccedilla lcommaaccent tcaron eogonek Uogonek Aacute Adieresis egrave zacute iogonek Oacute oacute amacron sacute ' +
    'idieresis Ocircumflex Ugrave Delta thorn twosuperior Odieresis mu igrave ohungarumlaut Eogonek dcroat threequarters Scedilla lcaron Kcommaaccent ' +
    'Lacute trademark edotaccent Igrave Imacron Lcaron onehalf lessequal ocircumflex ntilde Uhungarumlaut Eacute emacron gbreve onequarter Scaron ' +
    'Scommaaccent Ohungarumlaut degree ograve Ccaron ugrave radical Dcaron rcommaaccent Ntilde otilde Rcommaaccent Lcommaaccent Atilde Aogonek Aring Otilde ' +
    'zdotaccent Ecaron Iogonek kcommaaccent minus Icircumflex ncaron tcommaaccent logicalnot odieresis udieresis notequal gcommaaccent eth zcaron ' +
    'ncommaaccent onesuperior imacron Euro').split(' ');
  // Advance widths (1000 units/em) in STD_LATIN_NAMES order. Courier is 600 throughout; Oblique variants share.
  const STD_LATIN_WIDTHS = {
    'Helvetica': (
      '278 278 355 556 556 889 667 222 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 ' +
      '667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 222 556 556 500 556 556 278 556 556 222 ' +
      '222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584 333 556 556 167 556 556 556 556 191 333 556 333 333 500 500 556 ' +
      '556 556 278 537 350 222 333 333 556 1000 1000 611 333 333 333 333 333 333 333 333 333 333 333 333 333 1000 1000 370 556 778 1000 365 889 278 222 611 ' +
      '944 611 278 556 556 556 556 667 584 667 667 556 722 500 500 556 722 722 556 722 556 667 722 250 737 667 500 556 722 222 556 611 722 556 667 500 500 ' +
      '278 471 722 778 556 556 667 333 500 611 667 778 722 667 643 722 556 333 778 667 667 584 556 611 476 500 722 278 667 556 556 500 556 556 722 278 584 ' +
      '260 737 778 278 600 667 333 556 611 611 549 722 722 222 317 556 722 667 667 556 500 222 778 556 556 500 278 778 722 612 556 333 778 556 278 556 667 ' +
      '556 834 667 299 667 556 1000 556 278 278 556 834 549 556 556 722 667 556 556 834 667 667 778 400 556 722 556 453 722 333 722 556 722 556 667 667 667 ' +
      '778 500 667 278 500 584 278 556 278 584 556 556 549 556 556 500 556 333 278 556'),
    'Helvetica-Bold': (
      '278 333 474 556 556 889 722 278 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 ' +
      '667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 278 556 611 556 611 556 333 611 611 278 ' +
      '278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584 333 556 556 167 556 556 556 556 238 500 556 333 333 611 611 556 ' +
      '556 556 278 556 350 278 500 500 556 1000 1000 611 333 333 333 333 333 333 333 333 333 333 333 333 333 1000 1000 370 611 778 1000 365 889 278 278 611 ' +
      '944 611 278 556 556 611 556 667 584 667 722 556 722 556 556 556 722 722 556 722 611 667 722 250 737 667 556 556 722 278 556 611 722 556 667 556 556 ' +
      '278 494 722 778 611 556 722 389 556 611 667 778 722 667 743 722 611 333 778 722 722 584 611 611 494 556 722 278 667 556 556 556 611 611 722 278 584 ' +
      '280 737 778 278 600 667 389 611 611 611 549 722 722 278 389 556 722 722 722 556 500 278 778 611 556 556 278 778 722 612 611 333 778 611 278 611 667 ' +
      '611 834 667 400 722 611 1000 556 278 278 611 834 549 611 611 722 667 556 611 834 667 667 778 400 611 722 611 549 722 389 722 611 722 611 722 722 722 ' +
      '778 500 667 278 556 584 278 611 333 584 611 611 549 611 611 500 611 333 278 556'),
    'Times-Roman': (
      '250 333 408 500 500 833 778 333 333 333 500 564 250 333 250 278 500 500 500 500 500 500 500 500 500 500 278 278 564 564 564 444 921 722 667 667 722 ' +
      '611 556 722 722 333 389 722 611 889 722 722 556 722 667 556 611 722 722 944 722 722 611 333 278 333 469 500 333 444 500 444 500 444 333 500 500 278 ' +
      '278 500 278 778 500 500 500 500 333 389 278 500 500 722 500 500 444 480 200 480 541 333 500 500 167 500 500 500 500 180 444 500 333 333 556 556 500 ' +
      '500 500 250 453 350 333 444 444 500 1000 1000 444 333 333 333 333 333 333 333 333 333 333 333 333 333 1000 889 276 611 722 889 310 667 278 278 500 722 ' +
      '500 333 444 444 500 444 722 564 722 722 444 722 500 389 444 722 722 444 722 500 611 722 250 760 611 444 444 722 278 444 611 667 444 611 389 389 278 ' +
      '471 667 722 500 444 722 333 444 611 556 722 667 556 588 722 500 300 722 722 722 564 500 611 476 500 722 278 611 444 444 444 500 500 722 333 564 200 ' +
      '760 722 333 600 611 333 500 611 611 549 722 667 278 326 444 722 722 722 444 444 278 722 500 444 389 278 722 722 612 500 300 722 500 278 500 611 500 ' +
      '750 556 344 722 611 980 444 333 333 611 750 549 500 500 722 611 444 500 750 556 556 722 400 500 667 500 453 722 333 722 500 667 611 722 722 722 722 ' +
      '444 611 333 500 564 333 500 278 564 500 500 549 500 500 444 500 300 278 500'),
    'Times-Bold': (
      '250 333 555 500 500 1000 833 333 333 333 500 570 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 570 570 570 500 930 722 667 722 722 ' +
      '667 611 778 778 389 500 778 667 944 722 778 611 778 722 556 667 722 722 1000 722 722 667 333 278 333 581 500 333 500 556 444 556 444 333 500 556 278 ' +
      '333 556 278 833 556 500 556 556 444 389 333 556 500 722 500 500 444 394 220 394 520 333 500 500 167 500 500 500 500 278 500 500 333 333 556 556 500 ' +
      '500 500 250 540 350 333 500 500 500 1000 1000 500 333 333 333 333 333 333 333 333 333 333 333 333 333 1000 1000 300 667 778 1000 330 722 278 278 500 ' +
      '722 556 389 444 500 556 444 722 570 722 722 500 722 500 389 444 722 722 500 722 556 667 722 250 747 667 444 500 722 278 500 667 722 500 667 389 389 ' +
      '278 494 722 778 556 500 722 444 444 667 611 778 722 556 672 722 556 300 778 722 722 570 556 667 494 500 722 278 667 500 444 444 556 556 722 389 570 ' +
      '220 747 778 389 600 667 444 500 667 667 549 722 722 278 416 444 722 722 722 444 444 278 778 500 500 389 278 778 722 612 556 300 778 556 278 500 667 ' +
      '556 750 556 394 778 667 1000 444 389 389 667 750 549 500 556 722 667 444 500 750 556 556 778 400 500 722 556 549 722 444 722 500 722 667 722 722 722 ' +
      '778 444 667 389 556 570 389 556 333 570 500 556 549 500 500 444 556 300 278 500'),
    'Times-Italic': (
      '250 333 420 500 500 833 778 333 333 333 500 675 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 675 675 675 500 920 611 611 667 722 ' +
      '611 611 722 722 333 444 667 556 833 667 722 611 722 611 500 556 722 611 833 611 556 556 389 278 389 422 500 333 500 500 444 500 444 278 500 500 278 ' +
      '278 444 278 722 500 500 500 500 389 389 278 500 444 667 444 444 389 400 275 400 541 389 500 500 167 500 500 500 500 214 556 500 333 333 500 500 500 ' +
      '500 500 250 523 350 333 556 556 500 889 1000 500 333 333 333 333 333 333 333 333 333 333 333 333 333 889 889 276 556 722 944 310 667 278 278 500 667 ' +
      '500 333 444 500 500 444 556 675 556 611 500 722 444 389 444 722 722 500 722 500 611 722 250 760 611 444 500 667 278 500 556 667 500 611 389 389 278 ' +
      '471 611 722 500 500 611 389 444 556 611 722 611 500 544 722 500 300 722 611 611 675 500 556 476 444 667 278 611 500 444 444 500 500 667 333 675 275 ' +
      '760 722 333 600 611 389 500 556 556 549 722 667 278 300 444 722 611 611 444 389 278 722 500 500 389 278 722 722 612 500 300 722 500 278 500 611 500 ' +
      '750 500 300 667 556 980 444 333 333 611 750 549 500 500 722 611 444 500 750 500 500 722 400 500 667 500 453 722 389 667 500 611 556 611 611 611 722 ' +
      '389 611 333 444 675 333 500 278 675 500 500 549 500 500 389 500 300 278 500'),
    'Times-BoldItalic': (
      '250 389 555 500 500 833 778 333 333 333 500 570 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 570 570 570 500 832 667 667 667 722 ' +
      '667 667 722 778 389 500 667 611 889 722 722 611 722 667 556 611 722 667 889 667 611 611 333 278 333 570 500 333 500 500 444 500 444 333 500 556 278 ' +
      '278 500 278 778 556 500 500 500 389 389 278 556 444 667 500 444 389 348 220 348 570 389 500 500 167 500 500 500 500 278 500 500 333 333 556 556 500 ' +
      '500 500 250 500 350 333 500 500 500 1000 1000 500 333 333 333 333 333 333 333 333 333 333 333 333 333 1000 944 266 611 722 944 300 722 278 278 500 722 ' +
      '500 389 444 500 556 444 611 570 611 667 500 722 444 389 444 722 722 500 722 556 667 722 250 747 667 444 500 722 278 500 611 667 500 667 389 389 278 ' +
      '494 667 722 556 500 667 389 444 611 611 722 667 556 608 722 556 300 722 667 667 570 556 611 494 444 722 278 667 500 444 444 556 556 722 389 570 220 ' +
      '747 722 389 600 667 389 500 611 611 549 722 667 278 366 444 722 667 667 444 389 278 722 500 500 389 278 722 722 612 500 300 722 576 278 500 667 500 ' +
      '750 556 382 667 611 1000 444 389 389 611 750 549 500 556 722 667 444 500 750 556 556 722 400 500 667 556 549 722 389 722 500 667 611 667 667 667 722 ' +
      '389 667 389 500 606 389 556 278 606 500 556 549 500 500 389 556 300 278 500'),
  };
  // Symbol and ZapfDingbats: name width pairs.
  const SYMBOL_WIDTHS = (
    'space 250 exclam 333 universal 713 numbersign 500 existential 549 percent 833 ampersand 778 suchthat 439 parenleft 333 parenright 333 asteriskmath 500 ' +
    'plus 549 comma 250 minus 549 period 250 slash 278 zero 500 one 500 two 500 three 500 four 500 five 500 six 500 seven 500 eight 500 nine 500 colon 278 ' +
    'semicolon 278 less 549 equal 549 greater 549 question 444 congruent 549 Alpha 722 Beta 667 Chi 722 Delta 612 Epsilon 611 Phi 763 Gamma 603 Eta 722 ' +
    'Iota 333 theta1 631 Kappa 722 Lambda 686 Mu 889 Nu 722 Omicron 722 Pi 768 Theta 741 Rho 556 Sigma 592 Tau 611 Upsilon 690 sigma1 439 Omega 768 Xi 645 ' +
    'Psi 795 Zeta 611 bracketleft 333 therefore 863 bracketright 333 perpendicular 658 underscore 500 radicalex 500 alpha 631 beta 549 chi 549 delta 494 ' +
    'epsilon 439 phi 521 gamma 411 eta 603 iota 329 phi1 603 kappa 549 lambda 549 mu 576 nu 521 omicron 549 pi 549 theta 521 rho 549 sigma 603 tau 439 ' +
    'upsilon 576 omega1 713 omega 686 xi 493 psi 686 zeta 494 braceleft 480 bar 200 braceright 480 similar 549 Euro 750 Upsilon1 620 minute 247 lessequal ' +
    '549 fraction 167 infinity 713 florin 500 club 753 diamond 753 heart 753 spade 753 arrowboth 1042 arrowleft 987 arrowup 603 arrowright 987 arrowdown ' +
    '603 degree 400 plusminus 549 second 411 greaterequal 549 multiply 549 proportional 713 partialdiff 494 bullet 460 divide 549 notequal 549 equivalence ' +
    '549 approxequal 549 ellipsis 1000 arrowvertex 603 arrowhorizex 1000 carriagereturn 658 aleph 823 Ifraktur 686 Rfraktur 795 weierstrass 987 ' +
    'circlemultiply 768 circleplus 768 emptyset 823 intersection 768 union 768 propersuperset 713 reflexsuperset 713 notsubset 713 propersubset 713 ' +
    'reflexsubset 713 element 713 notelement 713 angle 768 gradient 713 registerserif 790 copyrightserif 790 trademarkserif 890 product 823 radical 549 ' +
    'dotmath 250 logicalnot 713 logicaland 603 logicalor 603 arrowdblboth 1042 arrowdblleft 987 arrowdblup 603 arrowdblright 987 arrowdbldown 603 lozenge ' +
    '494 angleleft 329 registersans 790 copyrightsans 790 trademarksans 786 summation 713 parenlefttp 384 parenleftex 384 parenleftbt 384 bracketlefttp 384 ' +
    'bracketleftex 384 bracketleftbt 384 bracelefttp 494 braceleftmid 494 braceleftbt 494 braceex 494 angleright 329 integral 274 integraltp 686 integralex ' +
    '686 integralbt 686 parenrighttp 384 parenrightex 384 parenrightbt 384 bracketrighttp 384 bracketrightex 384 bracketrightbt 384 bracerighttp 494 ' +
    'bracerightmid 494 bracerightbt 494 apple 790');
  const DINGBATS_WIDTHS = (
    'space 278 a1 974 a2 961 a202 974 a3 980 a4 719 a5 789 a119 790 a118 791 a117 690 a11 960 a12 939 a13 549 a14 855 a15 911 a16 933 a105 911 a17 945 a18 ' +
    '974 a19 755 a20 846 a21 762 a22 761 a23 571 a24 677 a25 763 a26 760 a27 759 a28 754 a6 494 a7 552 a8 537 a9 577 a10 692 a29 786 a30 788 a31 788 a32 ' +
    '790 a33 793 a34 794 a35 816 a36 823 a37 789 a38 841 a39 823 a40 833 a41 816 a42 831 a43 923 a44 744 a45 723 a46 749 a47 790 a48 792 a49 695 a50 776 ' +
    'a51 768 a52 792 a53 759 a54 707 a55 708 a56 682 a57 701 a58 826 a59 815 a60 789 a61 789 a62 707 a63 687 a64 696 a65 689 a66 786 a67 787 a68 713 a69 ' +
    '791 a70 785 a71 791 a72 873 a73 761 a74 762 a203 762 a75 759 a204 759 a76 892 a77 892 a78 788 a79 784 a81 438 a82 138 a83 277 a84 415 a97 392 a98 392 ' +
    'a99 668 a100 668 a89 390 a90 390 a93 317 a94 317 a91 276 a92 276 a205 509 a85 509 a206 410 a86 410 a87 234 a88 234 a95 334 a96 334 a101 732 a102 544 ' +
    'a103 544 a104 910 a106 667 a107 760 a108 760 a112 776 a111 595 a110 694 a109 626 a120 788 a121 788 a122 788 a123 788 a124 788 a125 788 a126 788 a127 ' +
    '788 a128 788 a129 788 a130 788 a131 788 a132 788 a133 788 a134 788 a135 788 a136 788 a137 788 a138 788 a139 788 a140 788 a141 788 a142 788 a143 788 ' +
    'a144 788 a145 788 a146 788 a147 788 a148 788 a149 788 a150 788 a151 788 a152 788 a153 788 a154 788 a155 788 a156 788 a157 788 a158 788 a159 788 a160 ' +
    '894 a161 838 a163 1016 a164 458 a196 748 a165 924 a192 748 a166 918 a167 927 a168 928 a169 928 a170 834 a171 873 a172 828 a173 924 a162 924 a174 917 ' +
    'a175 930 a176 931 a177 463 a178 883 a179 836 a193 836 a180 867 a199 867 a181 696 a200 696 a182 874 a201 874 a183 760 a184 946 a197 771 a185 865 a194 ' +
    '771 a198 888 a186 967 a195 888 a187 831 a188 873 a189 927 a190 970 a191 918');

  // ---------- standard 14 fonts ----------
  const STD14 = new Set(['Courier', 'Courier-Bold', 'Courier-BoldOblique', 'Courier-Oblique', 'Helvetica', 'Helvetica-Bold', 'Helvetica-BoldOblique',
    'Helvetica-Oblique', 'Symbol', 'Times-Bold', 'Times-BoldItalic', 'Times-Italic', 'Times-Roman', 'ZapfDingbats']);
  // [ascent, descent] in 1000 units/em (AFM)
  const STD_METRICS = { Helvetica: [718, -207], Times: [683, -217], Courier: [629, -157], Symbol: [1010, -293], ZapfDingbats: [820, -143] };
  function stripSubset(n) { return String(n || '').replace(/^[A-Z]{6}\+/, ''); }
  // -> {std: one of STD14, narrow: boolean} | null
  function stdInfo(baseFont) {
    const n = stripSubset(baseFont).replace(/\s+/g, '').replace(/[,_]/g, '-');
    if (!n) return null;
    if (STD14.has(n)) return { std: n, narrow: false };
    const l = n.toLowerCase();
    if (/^symbol/.test(l)) return { std: 'Symbol', narrow: false };
    if (/zapfdingbats|^dingbats/.test(l)) return { std: 'ZapfDingbats', narrow: false };
    let fam = null;
    if (/^(helvetica|helv\b|arial|liberationsans|nimbussan|arimo|freesans)/.test(l)) fam = 'Helvetica';
    else if (/^(times|tmsrmn|liberationserif|nimbusrom|tinos|freeserif)/.test(l)) fam = 'Times';
    else if (/^(courier|liberationmono|nimbusmon|cousine|freemono)/.test(l)) fam = 'Courier';
    if (!fam) return null;
    const rest = l.replace(/^(helvetica|arial|times|courier)/, '');
    const bold = /bold|black|heavy|semibold|demi(?!light)|extrabold|ultrabold/.test(rest);
    const italic = /italic|oblique|ital\b|obl\b|slant|inclined/.test(rest);
    const narrow = fam === 'Helvetica' && /narrow|condensed|cond\b|compressed/.test(rest);
    let std;
    if (fam === 'Times') std = bold ? (italic ? 'Times-BoldItalic' : 'Times-Bold') : (italic ? 'Times-Italic' : 'Times-Roman');
    else std = fam + (bold ? (italic ? '-BoldOblique' : '-Bold') : (italic ? '-Oblique' : ''));
    return { std, narrow };
  }
  let LATIN_INDEX = null;
  const WIDTH_CACHE = new Map();
  function latinIndex() {
    if (!LATIN_INDEX) { LATIN_INDEX = new Map(); STD_LATIN_NAMES.forEach((n, i) => LATIN_INDEX.set(n, i)); }
    return LATIN_INDEX;
  }
  function pairTable(key, src) {
    let m = WIDTH_CACHE.get(key);
    if (!m) { m = new Map(); const t = src.split(' '); for (let i = 0; i + 1 < t.length; i += 2) m.set(t[i], +t[i + 1]); WIDTH_CACHE.set(key, m); }
    return m;
  }
  function latinWidths(key) {
    let a = WIDTH_CACHE.get(key);
    if (!a) { a = Int16Array.from(STD_LATIN_WIDTHS[key].split(' '), Number); WIDTH_CACHE.set(key, a); }
    return a;
  }
  // width (1000 units/em) of glyphName in a standard font described by stdInfo()
  function stdWidth(info, glyphName) {
    if (!info || !glyphName) return undefined;
    const s = info.std;
    if (s === 'Symbol' || s === 'ZapfDingbats') {
      const t = s === 'Symbol' ? pairTable('Symbol', SYMBOL_WIDTHS) : pairTable('ZapfDingbats', DINGBATS_WIDTHS);
      const w = t.get(glyphName);
      if (w !== undefined || s === 'ZapfDingbats') return w;
      const alt = standardGlyphName(glyphName); return alt ? t.get(alt) : undefined;
    }
    let idx = latinIndex().get(glyphName);
    if (idx === undefined) { const alt = standardGlyphName(glyphName); if (alt) idx = latinIndex().get(alt); }
    if (idx === undefined) return undefined;
    if (s.startsWith('Courier')) return 600;
    const key = s === 'Helvetica-Oblique' ? 'Helvetica' : s === 'Helvetica-BoldOblique' ? 'Helvetica-Bold' : s;
    const w = latinWidths(key)[idx];
    return info.narrow ? Math.round(w * 0.82) : w;
  }
  function standardWidth(baseFont, glyphName) { return stdWidth(stdInfo(baseFont), glyphName); }
  function standardFontName(baseFont) { const i = stdInfo(baseFont); return i ? i.std : null; }

  // ---------- CMap lexer / parser ----------
  const WSP = new Uint8Array(256); [0, 9, 10, 12, 13, 32].forEach((c) => { WSP[c] = 1; });
  const DELIM = new Uint8Array(256); '()<>[]{}/%'.split('').forEach((c) => { DELIM[c.charCodeAt(0)] = 1; });
  const T_EOF = 0, T_HEX = 1, T_NUM = 2, T_NAME = 3, T_OP = 4, T_STR = 5, T_AOPEN = 6, T_ACLOSE = 7, T_OTHER = 8;
  class CMapLexer {
    constructor(b) { this.b = b; this.p = 0; this.v = null; this.again = false; this.lastT = T_EOF; this.lastV = null; }
    unread() { this.again = true; }
    next() {
      if (this.again) { this.again = false; this.v = this.lastV; return this.lastT; }
      const t = this._next();
      this.lastT = t; this.lastV = this.v;
      return t;
    }
    _next() {
      const b = this.b, n = b.length; let p = this.p;
      for (;;) {
        while (p < n && WSP[b[p]]) p++;
        if (p < n && b[p] === 37) { while (p < n && b[p] !== 10 && b[p] !== 13) p++; continue; }
        break;
      }
      if (p >= n) { this.p = n; return T_EOF; }
      const c = b[p];
      if (c === 60) {
        if (b[p + 1] === 60) { this.p = p + 2; this.v = '<<'; return T_OTHER; }
        const s = ++p; while (p < n && b[p] !== 62) p++;
        let h = '';
        for (let i = s; i < p; i++) { const d = b[i]; if ((d >= 48 && d <= 57) || (d >= 65 && d <= 70) || (d >= 97 && d <= 102)) h += String.fromCharCode(d); }
        this.p = p + 1; this.v = h; return T_HEX;
      }
      if (c === 62) { this.p = b[p + 1] === 62 ? p + 2 : p + 1; this.v = '>>'; return T_OTHER; }
      if (c === 91) { this.p = p + 1; return T_AOPEN; }
      if (c === 93) { this.p = p + 1; return T_ACLOSE; }
      if (c === 47) { const s = ++p; while (p < n && !WSP[b[p]] && !DELIM[b[p]]) p++; this.v = latin1(b, s, p); this.p = p; return T_NAME; }
      if (c === 40) {
        let depth = 1, out = ''; p++;
        while (p < n) {
          let ch = b[p++];
          if (ch === 92 && p < n) {
            ch = b[p++];
            if (ch >= 48 && ch <= 55) { let v = ch - 48; for (let k = 0; k < 2 && b[p] >= 48 && b[p] <= 55; k++) v = v * 8 + b[p++] - 48; out += String.fromCharCode(v & 255); continue; }
            if (ch === 110) ch = 10; else if (ch === 114) ch = 13; else if (ch === 116) ch = 9; else if (ch === 98) ch = 8; else if (ch === 102) ch = 12;
            else if (ch === 10 || ch === 13) continue;
            out += String.fromCharCode(ch); continue;
          }
          if (ch === 40) depth++; else if (ch === 41 && --depth === 0) break;
          out += String.fromCharCode(ch);
        }
        this.p = p; this.v = out; return T_STR;
      }
      if (DELIM[c]) { this.p = p + 1; this.v = String.fromCharCode(c); return T_OTHER; }
      const s = p; while (p < n && !WSP[b[p]] && !DELIM[b[p]]) p++;
      this.p = p; const t = latin1(b, s, p), c0 = t.charCodeAt(0);
      if ((c0 >= 48 && c0 <= 57) || c0 === 43 || c0 === 45 || c0 === 46) { const v = +t; if (!isNaN(v)) { this.v = v; return T_NUM; } }
      this.v = t; return T_OP;
    }
  }
  function hexCode(h) { return h ? parseInt(h.length > 8 ? h.slice(0, 8) : h, 16) : 0; }
  function hexBytes(h) {
    const n = (h.length + 1) >> 1, a = new Array(n);
    for (let i = 0; i < n; i++) a[i] = parseInt((h.substr(i * 2, 2) + '0').slice(0, 2), 16);
    return a;
  }
  // ToUnicode destination: UTF-16BE (1-byte and odd-length values are read as Latin-1 bytes)
  function hexUtf16(h) {
    let s = '';
    if (h.length % 4 !== 0) { for (let i = 0; i < h.length; i += 2) s += String.fromCharCode(parseInt((h.substr(i, 2) + '0').slice(0, 2), 16)); return s; }
    for (let i = 0; i < h.length; i += 4) s += String.fromCharCode(parseInt(h.substr(i, 4), 16));
    return s;
  }
  function strUtf16(s) { // literal string destination
    if (s.length >= 2 && s.length % 2 === 0) { let o = ''; for (let i = 0; i < s.length; i += 2) o += String.fromCharCode((s.charCodeAt(i) << 8) | s.charCodeAt(i + 1)); return o; }
    return s;
  }
  function cpAny(cp) { return cp >= 0 && cp <= 0x10FFFF && !(cp >= 0xD800 && cp <= 0xDFFF) ? String.fromCodePoint(cp) : ''; }
  function lastCp(s) { // -> [prefix, last code point]
    if (!s) return ['', -1];
    const c = s.charCodeAt(s.length - 1);
    if (c >= 0xDC00 && c <= 0xDFFF && s.length >= 2) { const h = s.charCodeAt(s.length - 2); if (h >= 0xD800 && h <= 0xDBFF) return [s.slice(0, -2), 0x10000 + ((h - 0xD800) << 10) + (c - 0xDC00)]; }
    return [s.slice(0, -1), c];
  }
  function csRange(lo, hi) {
    if (!lo || lo.length !== hi.length || lo.length > 8 || lo.length % 2) return null;
    return { n: lo.length >> 1, lo: hexBytes(lo), hi: hexBytes(hi) };
  }
  // kind 'unicode': bfchar/bfrange are Unicode destinations (ToUnicode); kind 'cid': they are read as CIDs (broken encoding CMaps)
  function parseCMapBytes(bytes, kind) {
    const lx = new CMapLexer(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0));
    const cm = { codespace: [], cids: new Map(), cidRanges: [], notdef: [], unicode: new Map(), uniRanges: [], wmode: 0, usecmap: null, name: '' };
    const asCid = kind === 'cid';
    // ranges up to 4096 codes are expanded into the map (262144 entries in total); larger ones stay range records
    let budget = 1 << 18, guard = 0, lastName = null, prevName = null, t;
    const big = (n) => n > 4096 || n > budget;
    const setUni = (code, s) => { if (asCid) { if (s) cm.cids.set(code, s.length === 1 ? s.charCodeAt(0) : s.charCodeAt(0) * 65536 + s.charCodeAt(1)); } else cm.unicode.set(code, s); };
    // calls fn(firstTokenType) until the end operator; fn reads further tokens itself and pushes back operators
    const section = (end, fn) => {
      for (let k = 0; k < 1e7; k++) {
        const a = lx.next();
        if (a === T_EOF) return;
        if (a === T_OP && (lx.v === end || lx.v.startsWith('end') || lx.v.startsWith('begin'))) { if (lx.v.startsWith('begin')) lx.unread(); return; }
        fn(a);
      }
    };
    const want = (type) => { const x = lx.next(); if (x === type) return true; if (x === T_OP) lx.unread(); return false; };
    while ((t = lx.next()) !== T_EOF) {
      if (++guard > 1e7) break;
      if (t === T_NAME) { prevName = lastName; lastName = lx.v; continue; }
      if (t === T_NUM) { if (lastName === 'WMode') cm.wmode = lx.v === 1 ? 1 : 0; continue; }
      if (t !== T_OP) continue;
      const op = lx.v;
      if (op === 'usecmap') { if (lastName) cm.usecmap = lastName; }
      else if (op === 'def') { if (prevName === 'CMapName' && lastName) cm.name = lastName; }
      else if (op === 'begincodespacerange') {
        section('endcodespacerange', (a) => {
          if (a !== T_HEX) return; const lo = lx.v;
          if (!want(T_HEX)) return;
          const r = csRange(lo, lx.v); if (r && cm.codespace.length < 4096) cm.codespace.push(r);
        });
      } else if (op === 'beginbfchar') {
        section('endbfchar', (a) => {
          if (a !== T_HEX) return; const src = hexCode(lx.v);
          const d = lx.next();
          if (d === T_OP) { lx.unread(); return; }
          if (d === T_HEX) setUni(src, hexUtf16(lx.v));
          else if (d === T_NAME) setUni(src, glyphNameToUnicode0(lx.v, 0));
          else if (d === T_STR) setUni(src, strUtf16(lx.v));
          else if (d === T_NUM && asCid) cm.cids.set(src, lx.v | 0);
        });
      } else if (op === 'beginbfrange') {
        section('endbfrange', (a) => {
          if (a !== T_HEX) return; const lo = hexCode(lx.v);
          if (!want(T_HEX)) return; const hi = hexCode(lx.v);
          const d = lx.next();
          if (d === T_OP) { lx.unread(); return; }
          if (hi < lo) return;
          if (d === T_HEX || d === T_STR) {
            const s = d === T_HEX ? hexUtf16(lx.v) : strUtf16(lx.v);
            if (asCid) { const base = s.length === 1 ? s.charCodeAt(0) : hexCode(d === T_HEX ? lx.v : ''); cm.cidRanges.push({ lo, hi, cid: base }); return; }
            const [prefix, last] = lastCp(s);
            if (last < 0) return;
            const n = hi - lo + 1;
            if (big(n)) { if (cm.uniRanges.length < 65536) cm.uniRanges.push({ lo, hi, prefix, last }); return; }
            budget -= n;
            if (!prefix) for (let i = 0; i < n; i++) cm.unicode.set(lo + i, cpAny(last + i));
            else for (let i = 0; i < n; i++) cm.unicode.set(lo + i, prefix + cpAny(last + i));
          } else if (d === T_AOPEN) {
            let c = lo;
            for (let k = 0; k < 1e6; k++) {
              const e = lx.next();
              if (e === T_ACLOSE || e === T_EOF) break;
              if (e === T_OP) { lx.unread(); break; } // unterminated array
              if (c > hi) continue;
              if (e === T_HEX) setUni(c, hexUtf16(lx.v));
              else if (e === T_NAME) setUni(c, glyphNameToUnicode0(lx.v, 0));
              else if (e === T_STR) setUni(c, strUtf16(lx.v));
              else continue;
              c++;
            }
          }
        });
      } else if (op === 'begincidchar' || op === 'beginnotdefchar') {
        const nd = op === 'beginnotdefchar';
        section(nd ? 'endnotdefchar' : 'endcidchar', (a) => {
          if (a !== T_HEX) return; const code = hexCode(lx.v);
          if (!want(T_NUM)) return;
          if (nd) cm.notdef.push({ lo: code, hi: code, cid: lx.v | 0 }); else cm.cids.set(code, lx.v | 0);
        });
      } else if (op === 'begincidrange' || op === 'beginnotdefrange') {
        const nd = op === 'beginnotdefrange';
        section(nd ? 'endnotdefrange' : 'endcidrange', (a) => {
          if (a !== T_HEX) return; const lo = hexCode(lx.v);
          if (!want(T_HEX)) return; const hi = hexCode(lx.v);
          if (!want(T_NUM) || hi < lo) return;
          (nd ? cm.notdef : cm.cidRanges).push({ lo, hi, cid: lx.v | 0 });
        });
      }
      lastName = prevName = null;
    }
    const byLo = (x, y) => x.lo - y.lo;
    cm.cidRanges.sort(byLo); cm.notdef.sort(byLo); cm.uniRanges.sort(byLo);
    return cm;
  }
  // sorted by lo; ranges rarely overlap, so look back a little from the rightmost lo <= code
  function findRange(rs, code) {
    let lo = 0, hi = rs.length - 1, best = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (rs[mid].lo <= code) { best = mid; lo = mid + 1; } else hi = mid - 1; }
    for (let k = best, stop = Math.max(0, best - 32); k >= stop; k--) { const r = rs[k]; if (code >= r.lo && code <= r.hi) return r; }
    return null;
  }
  class ToUnicodeMap {
    constructor(cm) { this.map = cm ? cm.unicode : new Map(); this.ranges = cm ? cm.uniRanges : []; this.identity = false; }
    get(code) {
      const s = this.map.get(code);
      if (s !== undefined) return s;
      if (this.ranges.length) { const r = findRange(this.ranges, code); if (r) return r.prefix + cpAny(r.last + code - r.lo); }
      return this.identity ? cpAny(code) : undefined;
    }
    get size() { return this.map.size + this.ranges.length; }
  }
  class CidMap { // code -> CID for an embedded encoding CMap (+ usecmap base)
    constructor(cm) { this.cids = cm.cids; this.ranges = cm.cidRanges; this.notdef = cm.notdef; this.base = null; this.baseIdentity = false; }
    lookup(code, depth) {
      const v = this.cids.get(code);
      if (v !== undefined) return v;
      if (this.ranges.length) { const r = findRange(this.ranges, code); if (r) return r.cid + code - r.lo; }
      if (this.base && (depth || 0) < 8) { const b = this.base.lookup(code, (depth || 0) + 1); if (b >= 0) return b; }
      if (this.baseIdentity) return code <= 0xFFFF ? code : -1;
      if (this.notdef.length) { const r = findRange(this.notdef, code); if (r) return r.cid; }
      return -1;
    }
  }

  // ---------- codespace (CMap code splitting, PDF 32000 9.7.6.2) ----------
  class Codespace {
    constructor(ranges) {
      this.ranges = (ranges || []).filter(Boolean);
      this.byFirst = new Array(256);
      this.minLen = 2;
      if (this.ranges.length) this.minLen = Math.min.apply(null, this.ranges.map((r) => r.n));
      for (const r of this.ranges) for (let b = r.lo[0]; b <= r.hi[0] && b < 256; b++) (this.byFirst[b] || (this.byFirst[b] = [])).push(r);
      for (const l of this.byFirst) if (l) l.sort((x, y) => x.n - y.n);
      this.fixed2 = !this.ranges.length || this.ranges.every((r) => r.n === 2) && this.ranges.some((r) => r.lo[0] === 0 && r.hi[0] === 255 && r.lo[1] === 0 && r.hi[1] === 255);
      this.code = 0; this.len = 1;
    }
    // reads one code at pos into this.code / this.len (len >= 1 always)
    read(b, pos) {
      const n = b.length, cands = this.byFirst[b[pos]];
      if (cands) {
        for (let k = 0; k < cands.length; k++) {
          const r = cands[k], L = r.n;
          if (pos + L > n) continue;
          let ok = true;
          for (let j = 1; j < L; j++) { const v = b[pos + j]; if (v < r.lo[j] || v > r.hi[j]) { ok = false; break; } }
          if (ok) { let c = 0; for (let j = 0; j < L; j++) c = c * 256 + b[pos + j]; this.code = c; this.len = L; return true; }
        }
      }
      let L = cands ? cands[0].n : this.minLen;
      L = Math.max(1, Math.min(L, n - pos));
      let c = 0; for (let j = 0; j < L; j++) c = c * 256 + b[pos + j];
      this.code = c; this.len = L; return false;
    }
  }

  // ---------- predefined CMaps ----------
  const CS = (spec) => spec.map(([lo, hi]) => csRange(lo, hi));
  const CS_TWO = CS([['0000', 'FFFF']]);
  const CS_UTF16 = CS([['0000', 'D7FF'], ['D800DC00', 'DBFFDFFF'], ['E000', 'FFFF']]);
  const CS_UTF8 = CS([['00', '7F'], ['C280', 'DFBF'], ['E0A080', 'E0BFBF'], ['E18080', 'EFBFBF'], ['F0908080', 'F0BFBFBF'], ['F1808080', 'F3BFBFBF'], ['F4808080', 'F48FBFBF']]);
  const CS_UTF32 = CS([['00000000', '0010FFFF']]);
  const LEGACY_CMAPS = [ // [name pattern, codespace, TextDecoder label, JIS row/cell (add 0x80 -> EUC-JP)]
    [/RKSJ/, CS([['00', '80'], ['8140', '9FFC'], ['A0', 'DF'], ['E040', 'FCFC']]), 'shift_jis'],
    [/^(?:Ext-|Add-)?EUC-[HV]$/, CS([['00', '80'], ['8EA0', '8EDF'], ['8FA1A1', '8FFEFE'], ['A1A1', 'FEFE']]), 'euc-jp'],
    [/^(?:Ext-|Add-|Hojo-|NWP-)?[HV]$/, CS([['2121', '7E7E']]), 'euc-jp', true],
    [/^GBK2K-[HV]$/, CS([['00', '80'], ['8140', 'FEFE'], ['81308130', 'FE39FE39']]), 'gb18030'],
    [/^GBKp?-EUC-[HV]$/, CS([['00', '80'], ['8140', 'FEFE']]), 'gb18030'],
    [/^GB(?:pc|T|Tpc)?-EUC-[HV]$/, CS([['00', '80'], ['A1A1', 'FEFE']]), 'gbk'],
    [/^HKscs-B5-[HV]$/, CS([['00', '80'], ['8840', 'FEFE']]), 'big5'],
    [/^(?:B5pc|ETen-B5|ETenms-B5|HKdla-B5|HKdlb-B5|HKgccs-B5|HKm314-B5|HKm471-B5|B5)-[HV]$/, CS([['00', '80'], ['A140', 'FEFE']]), 'big5'],
    [/^KSCms-UHC(?:-HW)?-[HV]$/, CS([['00', '80'], ['8141', 'FEFE']]), 'euc-kr'],
    [/^KSC(?:pc)?-EUC-[HV]$/, CS([['00', '80'], ['A1A1', 'FEFE']]), 'euc-kr'],
    [/^CNS-EUC-[HV]$/, CS([['00', '80'], ['A1A1', 'FEFE'], ['8EA1A1A1', '8EA2FEFE']]), null],
  ];
  function predefinedCMap(name) {
    name = String(name || '');
    const vertical = /-V$/.test(name) || name === 'V';
    if (name === 'Identity-H' || name === 'Identity-V') return { name, kind: 'identity', vertical, codespace: CS_TWO };
    if (/-UCS2(?:-HW)?-[HV]$/.test(name)) return { name, kind: 'ucs2', vertical, codespace: CS_TWO };
    if (/-UTF16-[HV]$/.test(name)) return { name, kind: 'utf16', vertical, codespace: CS_UTF16 };
    if (/-UTF8-[HV]$/.test(name)) return { name, kind: 'utf8', vertical, codespace: CS_UTF8 };
    if (/-UTF32-[HV]$/.test(name)) return { name, kind: 'utf32', vertical, codespace: CS_UTF32 };
    for (const [re, cs, label, jis] of LEGACY_CMAPS) if (re.test(name)) return { name, kind: 'legacy', vertical, codespace: cs, decoder: label, jis: !!jis };
    return { name, kind: 'unknown', vertical, codespace: CS_TWO };
  }
  const DECODERS = new Map();
  function textDecoder(label) {
    if (DECODERS.has(label)) return DECODERS.get(label);
    let d = null;
    try { if (label && typeof TextDecoder !== 'undefined') d = new TextDecoder(label); } catch (e) { d = null; }
    DECODERS.set(label, d); return d;
  }
  function codeBytes(code, len) {
    const a = new Uint8Array(len);
    for (let i = len - 1; i >= 0; i--) { a[i] = code % 256; code = Math.floor(code / 256); }
    return a;
  }
  function utf8Cp(b) {
    const n = b.length, c = b[0];
    if (n === 1) return c < 0x80 ? c : -1;
    if (n === 2) return ((c & 0x1F) << 6) | (b[1] & 0x3F);
    if (n === 3) return ((c & 0x0F) << 12) | ((b[1] & 0x3F) << 6) | (b[2] & 0x3F);
    return ((c & 0x07) << 18) | ((b[1] & 0x3F) << 12) | ((b[2] & 0x3F) << 6) | (b[3] & 0x3F);
  }
  // Unicode text of a code under a predefined CMap ('' when unknown)
  function predefinedUnicode(pre, code, len) {
    switch (pre.kind) {
      case 'ucs2': return cpStr(code);
      case 'utf32': return cpStr(code);
      case 'utf16':
        if (len === 4) { const hi = Math.floor(code / 65536), lo = code % 65536; return hi >= 0xD800 && hi <= 0xDBFF && lo >= 0xDC00 && lo <= 0xDFFF ? String.fromCharCode(hi, lo) : ''; }
        return cpStr(code);
      case 'utf8': return cpStr(utf8Cp(codeBytes(code, len)));
      case 'legacy': {
        const d = textDecoder(pre.decoder);
        if (!d) return '';
        const bytes = codeBytes(code, len);
        if (pre.jis) for (let i = 0; i < len; i++) bytes[i] |= 0x80;
        let s = '';
        try { s = d.decode(bytes); } catch (e) { return ''; }
        if (!s || s.indexOf('\uFFFD') >= 0 || (s.length === 1 && s.charCodeAt(0) < 0x20)) return '';
        return s;
      }
      default: return '';
    }
  }
  function parseCMap(bytes) { return parseCMapBytes(bytes, 'unicode'); }


  // ---------- font style ----------
  const FLAG_FIXED = 1, FLAG_SERIF = 2, FLAG_SYMBOLIC = 4, FLAG_NONSYMBOLIC = 32, FLAG_ITALIC = 64, FLAG_FORCEBOLD = 1 << 18;
  const FAMILY_SANS = '"Helvetica Neue", Helvetica, Arial, "Liberation Sans", "Nimbus Sans", sans-serif';
  const FAMILY_SERIF = '"Times New Roman", Times, "Liberation Serif", "Nimbus Roman", serif';
  const FAMILY_MONO = '"Courier New", Courier, "Liberation Mono", "Nimbus Mono PS", monospace';
  const FAMILY_SYMBOL = '"Apple Symbols", "Segoe UI Symbol", "Noto Sans Symbols", "Noto Sans Symbols 2", "DejaVu Sans", sans-serif';
  const FAMILY_CJK = {
    Japan1: ['"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", YuGothic, Meiryo, "MS PGothic", "Noto Sans CJK JP", "Noto Sans JP", sans-serif',
      '"Hiragino Mincho ProN", "Yu Mincho", YuMincho, "MS PMincho", "Noto Serif CJK JP", "Noto Serif JP", serif'],
    GB1: ['"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", SimHei, "Noto Sans CJK SC", "Noto Sans SC", sans-serif',
      '"Songti SC", STSong, SimSun, "Noto Serif CJK SC", "Noto Serif SC", serif'],
    CNS1: ['"PingFang TC", "Microsoft JhengHei", "Noto Sans CJK TC", "Noto Sans TC", sans-serif',
      '"Songti TC", PMingLiU, MingLiU, "Noto Serif CJK TC", "Noto Serif TC", serif'],
    Korea1: ['"Apple SD Gothic Neo", "Malgun Gothic", Gulim, Dotum, "Noto Sans CJK KR", "Noto Sans KR", sans-serif',
      'AppleMyungjo, Batang, "Noto Serif CJK KR", "Noto Serif KR", serif'],
  };
  const SYMBOL_NAME_RE = /symbol|dingbat|wingding|webding|marlett|mt ?extra|bookshelf/i;
  const SERIF_NAME_RE = /times|georgia|garamond|palatino|antiqua|cambria|minion|baskerville|bodoni|century|didot|caslon|charter|serif|mincho|mingliu|pming|adobeming|msung|(?:^|[^a-z])ming|song|batang|myungjo|cochin|hoefler|newyork|new york|iowan|bookman|schoolbook|constantia|sylfaen|utopia|stix|tinos|nimbusrom|cmr\d|cmti|cmbx|lmroman|sabon|plantin|perpetua|goudy|charis|gentium|merriweather|lora|kaiti|fangsong|gungsuh/i;
  const SANS_NAME_RE = /sans|gothic|grotesk|grotesque|helvetica|arial|verdana|tahoma|calibri|segoe|myriad|futura|avenir|frutiger|univers|franklin|gill|trebuchet|lucida(?!bright| bright)|roboto|dejavu|heiti|simhei|mhei|lihei|gulim|dotum|pingfang|hiragino ?(?:kaku|sans|maru)|meiryo|yugoth|optima|candara|corbel|tahoma|geneva/i;
  const MONO_NAME_RE = /courier|mono(?!type)|consolas|menlo|monaco|lucida ?console|andale|typewriter|fixedsys|inconsolata|sourcecode|firacode|ocr-?[ab]\b|letter ?gothic|prestige|cmtt/i;
  function cjkOrderingFromName(n) {
    if (/mincho|hiragino(?!sansgb| sans gb)|hira(?:kaku|min|maru)|meiryo|kozuka|koz(?:min|go)|heisei|ryumin|gothicbbb|osaka|yugoth|yumin|ms-?p?gothic|ms-?ui-?gothic|ipa(?:ex)?(?:mincho|gothic|p)|takao|aquakana|cjkjp|hansansjp|hanserifjp|japan/i.test(n)) return 'Japan1';
    if (/simsun|simhei|yahei|stsong|stheiti|stkaiti|stfangsong|kaiti|fangsong|songti|heiti|pingfangsc|hiraginosansgb|hiragino sans gb|cjksc|hansanssc|hanserifsc|nsimsun|dengxian|adobesong|adobeheiti|adobekaiti|adobefangsong/i.test(n)) return 'GB1';
    if (/mingliu|msung|mhei|pingfang(?:tc|hk)|cjktc|hansanstc|hanseriftc|dfkai|adobeming|lihei|lisong|lisung/i.test(n)) return 'CNS1';
    if (/batang|gulim|dotum|gungsuh|malgun|applesdgothic|apple sd gothic|applemyungjo|nanum|hygothic|hysmyeongjo|hymyeongjo|hygraphic|cjkkr|hansanskr|hanserifkr|myungjo|unbatang|undotum/i.test(n)) return 'Korea1';
    return '';
  }
  function cmapOrdering(n) { // CJK ordering implied by a predefined CMap name
    if (/^Uni(?:JIS|Japan)|RKSJ|^(?:Ext-|Add-)?EUC-[HV]$|^(?:Ext-|Add-|Hojo-|NWP-)?[HV]$/.test(n)) return 'Japan1';
    if (/^Uni(?:GB)|^GB/.test(n)) return 'GB1';
    if (/^Uni(?:CNS)|^CNS|B5|^ETen|^HK/.test(n)) return 'CNS1';
    if (/^Uni(?:KS|AKR)|^KSC/.test(n)) return 'Korea1';
    return '';
  }
  // CSS family names derived from the PostScript name: 'TimesNewRomanPS-BoldMT' -> '"Times New Roman", "TimesNewRoman"'
  function ownFamilies(name) {
    let n = stripSubset(name).split(',')[0];
    n = n.replace(/-(?:Identity|Uni[A-Za-z0-9]*-[A-Za-z0-9]+(?:-HW)?|[A-Za-z0-9]*(?:RKSJ|EUC|UHC|B5|GBK|GBK2K)[A-Za-z0-9-]*?)-[HV]$/, '');
    const parts = n.split('-');
    n = /^[A-Z]{1,3}$/.test(parts[0]) && parts[1] ? parts[0] + ' ' + parts[1] : parts[0]; // 'MS-Mincho' -> 'MS Mincho'
    n = n.replace(/(?:PSMT|PS|MT)$/, '');
    if (!/^[A-Za-z][A-Za-z0-9 ]{1,40}$/.test(n) || /^(?:F|T|TT|C|R|Fnt|Font|Type|Unnamed|Untitled|Unknown|Hidden)\d*$/i.test(n)) return [];
    // 'TimesNewRoman' -> 'Times New Roman' (+ the unspaced form; real family names vary, e.g. 'PingFang HK')
    const spaced = n.replace(/([a-z])([A-Z0-9])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
    return spaced !== n ? ['"' + spaced + '"', '"' + n + '"'] : ['"' + n + '"'];
  }
  function joinFamilies(lists) {
    const out = [], seen = new Set();
    for (const l of lists) for (const f of (Array.isArray(l) ? l : l.split(/,\s*/))) { const k = f.replace(/"/g, '').toLowerCase(); if (f && !seen.has(k)) { seen.add(k); out.push(f); } }
    return out.join(', ');
  }
  function applyStyle(f, ctx, fd, flags, std, ordering) {
    const name = f.name || '';
    const nm = name.replace(/^[A-Z]{6}\+/, '');
    const weight = fd ? +ctx.R(fd.get('FontWeight')) || 0 : 0;
    const angle = fd ? +ctx.R(fd.get('ItalicAngle')) || 0 : 0;
    const stdFam = std ? std.std : '';
    f.bold = !!(flags & FLAG_FORCEBOLD) || weight >= 600 || /bold|black|heavy|semibold|demi(?!light)|extrabold|ultrabold|(?:^|[-_ ,])w[6-9]$/i.test(nm) || /Bold/.test(stdFam);
    f.italic = !!(flags & FLAG_ITALIC) || (Math.abs(angle) > 0.5 && Math.abs(angle) < 60) || /italic|oblique|slanted|inclined|kursiv/i.test(nm) ||
      /[-_,][A-Za-z]*(?:It|Ita|Obl)$/.test(nm) || /Italic|Oblique/.test(stdFam);
    f.monospace = !!(flags & FLAG_FIXED) || stdFam.startsWith('Courier') || MONO_NAME_RE.test(nm);
    const sansName = SANS_NAME_RE.test(nm), serifName = SERIF_NAME_RE.test(nm);
    f.serif = !f.monospace && (stdFam.startsWith('Times') || (!sansName && (serifName || !!(flags & FLAG_SERIF))));
    const symName = SYMBOL_NAME_RE.test(nm) || stdFam === 'Symbol' || stdFam === 'ZapfDingbats';
    f.symbolic = symName || (!!(flags & FLAG_SYMBOLIC) && !(flags & FLAG_NONSYMBOLIC));
    f.fallbackWeight = f.bold ? 'bold' : 'normal';
    f.fallbackStyle = f.italic ? 'italic' : 'normal';
    const own = ownFamilies(name);
    let generic;
    if (ordering && FAMILY_CJK[ordering]) generic = FAMILY_CJK[ordering][(f.serif || /mincho|ming|song|batang|myungjo|kaiti|fangsong|serif/i.test(nm)) ? 1 : 0];
    else if (symName) generic = FAMILY_SYMBOL;
    else generic = f.monospace ? FAMILY_MONO : f.serif ? FAMILY_SERIF : FAMILY_SANS;
    f.fallbackFamily = joinFamilies([own, generic]);
  }

  // ---------- PDF object helpers ----------
  const nameOf = (v) => { const B = P(); return B && v instanceof B.PdfName ? v.name : null; };
  function dictOf(ctx, v) { v = ctx.R(v); const B = P(); if (B && v instanceof B.PdfStream) return v.dict; return v instanceof Map ? v : null; }
  function numArray(v, n, ctx) {
    if (!Array.isArray(v) || v.length < n) return null;
    const out = [];
    for (let i = 0; i < n; i++) { const x = ctx ? ctx.R(v[i]) : v[i]; if (typeof x !== 'number' || !isFinite(x)) return null; out.push(x); }
    return out;
  }
  function pdfText(v) { const B = P(); if (B && v instanceof B.PdfString) return latin1(v.bytes, 0, v.bytes.length); if (B && v instanceof B.PdfName) return v.name; return typeof v === 'string' ? v : ''; }
  const EMPTY = new Uint8Array(0);
  function asBytes(b) {
    if (b instanceof Uint8Array) return b;
    if (!b) return EMPTY;
    if (b.bytes instanceof Uint8Array) return b.bytes;
    if (typeof b === 'string') { const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i) & 255; return u; }
    if (b instanceof ArrayBuffer) return new Uint8Array(b);
    if (Array.isArray(b) || ArrayBuffer.isView(b)) return Uint8Array.from(b, (x) => x & 255);
    return EMPTY;
  }
  function safe(fn, dflt) { try { const v = fn(); return v === undefined ? dflt : v; } catch (e) { return dflt; } }

  // ---------- glyphs and paths ----------
  function makeGlyph(code, unicode, width, isSpace, gid, cid) {
    return Object.freeze({ code, unicode, width: isFinite(width) ? width : 0, isSpace, gid, cid });
  }
  function makeVGlyph(code, unicode, width, isSpace, gid, cid, w1, vx, vy) {
    return Object.freeze({ code, unicode, width: isFinite(width) ? width : 0, isSpace, gid, cid, w1, vx, vy });
  }
  const PATHS = typeof WeakMap !== 'undefined' ? new WeakMap() : null; // FontProgram -> Map<gid, cmds|null> (text space)
  function progMatrix(prog) {
    const m = prog && prog.fontMatrix;
    if (Array.isArray(m) && m.length >= 6 && m.every((x) => typeof x === 'number' && isFinite(x)) && Math.abs(m[0] * m[3] - m[1] * m[2]) > 1e-12) return m;
    const upm = prog && prog.unitsPerEm > 0 ? prog.unitsPerEm : 1000;
    return [1 / upm, 0, 0, 1 / upm, 0, 0];
  }
  function transformPath(cmds, m) {
    const a = m[0], b = m[1], c = m[2], d = m[3], e = m[4], f = m[5];
    const out = [];
    for (let i = 0; i < cmds.length; i++) {
      const s = cmds[i];
      if (!s || !s.length) continue;
      const t = new Array(s.length); t[0] = s[0];
      for (let k = 1; k + 1 < s.length; k += 2) { const x = +s[k] || 0, y = +s[k + 1] || 0; t[k] = a * x + c * y + e; t[k + 1] = b * x + d * y + f; }
      out.push(t);
    }
    return out;
  }
  function rawNameCp(name) { const s = name ? glyphNameToUnicode0(name, 0) : ''; return s ? s.codePointAt(0) : 0; }
  function hex4(n) { return n.toString(16).toUpperCase().padStart(4, '0'); }
  const JUNK_NAME_RE = /^(?:\.notdef|\.null|nonmarkingreturn|glyph\d+|gid\d+|g\d+|cid\d+|index\d+|[a-z]?\d+)$/;
  // private-use results from a font program: symbol fonts map their codes to U+F0xx (-> the code itself); others are dropped
  function puaFix(u, symbolic) {
    if (u.length !== 1) return u;
    const c = u.charCodeAt(0);
    if (c >= 0xF000 && c <= 0xF0FF) return symbolic ? cpStr(c - 0xF000) : '';
    return c >= 0xE000 && c <= 0xF8FF ? '' : u;
  }
  // Unicode for a glyph of an embedded program: charset/post name, then reverse cmap
  function programUnicode(prog, gid, symbolic) {
    const pn = safe(() => prog.nameForGid(gid), null);
    if (pn && typeof pn === 'string' && !JUNK_NAME_RE.test(pn)) { const u = puaFix(glyphNameToUnicode(pn), symbolic); if (u) return u; }
    const cp = safe(() => prog.gidToUnicode(gid), undefined);
    if (typeof cp === 'number' && cp > 0) return puaFix(cleanUnicode(cpStr(cp)), symbolic);
    return '';
  }

  class PdfFont {
    constructor(warnings) {
      this.subtype = 'Type1'; this.baseFont = ''; this.name = '';
      this.bold = false; this.italic = false; this.serif = false; this.monospace = false; this.symbolic = false;
      this.fallbackFamily = FAMILY_SANS; this.fallbackWeight = 'normal'; this.fallbackStyle = 'normal';
      this.fontMatrix = DEFAULT_MATRIX; this.vertical = false; this.embedded = false; this.warnings = warnings || [];
      this.type3 = null; this.composite = false; this.ascent = 0.8; this.descent = -0.2; this.spaceWidth = 0;
      this.program = null; this.cidOrdering = '';
    }
    _warn(m) { if (this.warnings.length < MAX_WARNINGS && this.warnings.indexOf(m) < 0) this.warnings.push(m); }
    getPath(glyph) {
      const prog = this.program;
      if (!prog || !glyph || !(glyph.gid >= 0) || this.type3) return null;
      const gid = glyph.gid;
      if (gid >= (prog.numGlyphs || 0)) return null;
      let cache = PATHS ? PATHS.get(prog) : this._paths;
      if (!cache) { cache = new Map(); if (PATHS) PATHS.set(prog, cache); else this._paths = cache; }
      let p = cache.get(gid);
      if (p !== undefined) return p;
      let raw = null;
      try { raw = prog.glyphPath(gid); } catch (e) { this._warn('Glyph outline ' + gid + ' could not be read: ' + (e && e.message || e)); raw = null; }
      p = Array.isArray(raw) ? transformPath(raw, progMatrix(prog)) : null;
      cache.set(gid, p);
      return p;
    }
  }

  // ---------- simple fonts (Type1, MMType1, TrueType, Type3) ----------
  class SimpleFont extends PdfFont {
    constructor(warnings) {
      super(warnings);
      this._g = new Array(256); this._names = null; this._uniNames = null; this._widths = null; this._first = 0; this._missing = 0; this._hasMissing = false;
      this._t3scale = 0; this._tu = null; this._std = null; this._approxStd = null; this._tt = false; this._ttSymbolic = false; this._cm = null;
      this._dingbats = false; this._symbolStd = false; this._wingdings = false;
    }
    decode(bytes) {
      bytes = asBytes(bytes);
      const n = bytes.length, out = new Array(n), g = this._g;
      for (let i = 0; i < n; i++) { const c = bytes[i]; out[i] = g[c] || (g[c] = this._make(c)); }
      return out;
    }
    _make(code) {
      try {
        const name = this._names ? this._names[code] || '' : '';
        let gid = -1;
        if (this.program) gid = this._tt ? this._ttGid(code, name) : this._t1Gid(code, name);
        return makeGlyph(code, this._unicode(code, name, gid), this._width(code, name, gid), code === 32, gid, -1);
      } catch (e) {
        this._warn('Glyph for code ' + code + ' could not be built: ' + (e && e.message || e));
        return makeGlyph(code, code >= 32 && code < 127 ? String.fromCharCode(code) : '', 0, code === 32, -1, -1);
      }
    }
    // TrueType: PDF 32000 9.6.6.4, made tolerant of mislabelled fonts
    _ttGid(code, name) {
      const prog = this.program, c = this._cm, ng = prog.numGlyphs || 0;
      const ok = (g) => typeof g === 'number' && g > 0 && g < ng;
      let g;
      const byName = () => {
        if (!name) return -1;
        const u = this._symbolStd && SYMBOL_OVERRIDES[name] ? SYMBOL_OVERRIDES[name].codePointAt(0) : rawNameCp(name);
        if (u > 0) {
          if (c.c31 && ok(g = safe(() => c.c31(u), 0))) return g;
          if (ok(g = safe(() => prog.unicodeToGid(u), -1))) return g;
        }
        if (c.c10) { let mc = macRomanCode(name); if (mc < 0) { const s = standardGlyphName(name); if (s) mc = macRomanCode(s); } if (mc >= 0 && ok(g = safe(() => c.c10(mc), 0))) return g; }
        if (ok(g = safe(() => prog.gidForName(name), -1))) return g;
        const alt = standardGlyphName(name);
        if (alt && alt !== name && ok(g = safe(() => prog.gidForName(alt), -1))) return g;
        return -1;
      };
      const byCode = () => {
        if (c.c30) for (let k = 0; k < 4; k++) if (ok(g = safe(() => c.c30((k ? 0xF000 + (k - 1) * 0x100 : 0) + code), 0))) return g;
        if (c.c10 && ok(g = safe(() => c.c10(code), 0))) return g;
        if (c.c31 && ok(g = safe(() => c.c31(0xF000 + code), 0))) return g;
        return -1;
      };
      if (this._ttSymbolic) { if ((g = byCode()) > 0 || (g = byName()) > 0) return g; }
      else if ((g = byName()) > 0 || (g = byCode()) > 0) return g;
      if (c.c31 && ok(g = safe(() => c.c31(code), 0))) return g;
      if (!c.any) return code < ng ? code : -1; // no usable cmap: the code is the glyph index
      return name === '.notdef' ? 0 : -1;
    }
    // Type1 / CFF: by glyph name, then the program's built-in encoding
    _t1Gid(code, name) {
      const prog = this.program, ng = prog.numGlyphs || 0;
      const ok = (g) => typeof g === 'number' && g > 0 && g < ng;
      let g;
      if (name) {
        if (ok(g = safe(() => prog.gidForName(name), -1))) return g;
        const alt = standardGlyphName(name);
        if (alt && alt !== name && ok(g = safe(() => prog.gidForName(alt), -1))) return g;
        const u = rawNameCp(name);
        if (u > 0) {
          if (ok(g = safe(() => prog.gidForName('uni' + hex4(u)), -1))) return g;
          if (ok(g = safe(() => prog.unicodeToGid(u), -1))) return g;
        }
      }
      if (ok(g = safe(() => prog.gidForCode(code), -1))) return g;
      if (prog.isCIDKeyed && ok(g = safe(() => prog.gidForCid(code), -1))) return g;
      return name === '.notdef' ? 0 : -1;
    }
    _unicode(code, name, gid) {
      let u;
      if (this._tu) { const t = this._tu.get(code); if (t !== undefined && (u = cleanUnicode(t))) return u; }
      if (this._wingdings && WINGDINGS[code]) return String.fromCodePoint(WINGDINGS[code]);
      if (this._uniNames) name = this._uniNames[code] || name;
      if (name) {
        if (this._dingbats && (u = dingbats().get(name))) return u;
        if (this._symbolStd && SYMBOL_OVERRIDES[name]) return SYMBOL_OVERRIDES[name];
        if ((u = glyphNameToUnicode(name))) return u;
      }
      if (this.program && gid >= 0 && (u = programUnicode(this.program, gid, this._ttSymbolic || this.symbolic))) return u;
      if (name && (u = codeNameUnicode(name))) return u;
      return code >= 32 && code < 127 ? String.fromCharCode(code) : '';
    }
    _gw(w) { return this._t3scale ? w * this._t3scale : w / 1000; } // glyph-space width -> text space
    _width(code, name, gid) {
      if (this._widths) { // PDF 32000 9.6.2.1: codes outside FirstChar..LastChar (or bad entries) get MissingWidth
        const i = code - this._first;
        const w = i >= 0 && i < this._widths.length ? this._widths[i] : null;
        return this._gw(typeof w === 'number' ? w : this._missing);
      }
      const prog = this.program;
      if (prog && gid >= 0) { const a = safe(() => prog.advanceWidth(gid), null); if (typeof a === 'number' && isFinite(a)) return a * progMatrix(prog)[0]; }
      let w;
      if (this._std && (w = stdWidth(this._std, name)) !== undefined) return w / 1000;
      if (this._hasMissing) return this._gw(this._missing);
      if (this._approxStd && (w = stdWidth(this._approxStd, name || StandardEncoding[code])) !== undefined) return w / 1000;
      return this.subtype === 'Type3' ? 0 : 0.5;
    }
  }

  // ---------- composite fonts (Type0 + CIDFontType0/2) ----------
  class CompositeFont extends PdfFont {
    constructor(warnings) {
      super(warnings);
      this.composite = true; this.subtype = 'Type0';
      this._gm = new Map(); this._cs = new Codespace(CS_TWO); this._fixed2 = true; this._pre = null; this._cidmap = null; this._tu = null;
      this._c2g = null; this._cidCharset = false; this._w = null; this._w2 = null; this._dw = 1000; this._dw2 = [880, -1000];
    }
    decode(bytes) {
      bytes = asBytes(bytes);
      const n = bytes.length, out = [];
      if (this._fixed2) {
        let i = 0;
        for (; i + 1 < n; i += 2) out.push(this._glyph((bytes[i] << 8) | bytes[i + 1], 2));
        if (i < n) out.push(this._glyph(bytes[i], 1));
        return out;
      }
      const cs = this._cs;
      for (let i = 0; i < n;) { cs.read(bytes, i); out.push(this._glyph(cs.code, cs.len)); i += cs.len; }
      return out;
    }
    _glyph(code, len) {
      const key = code * 8 + len;
      let g = this._gm.get(key);
      if (g === undefined) { g = this._make(code, len); this._gm.set(key, g); }
      return g;
    }
    _cidOf(code) {
      if (this._cidmap) return this._cidmap.lookup(code, 0);
      return this._pre && this._pre.kind === 'identity' ? code : -1;
    }
    _gidOfCid(cid) {
      const prog = this.program, ng = prog.numGlyphs || 0;
      let g;
      if (this._c2g) { // CIDs beyond the map, or mapped to .notdef (0), count as missing so the text can still be drawn
        const i = cid * 2;
        g = i + 1 < this._c2g.length ? (this._c2g[i] << 8) | this._c2g[i + 1] : -1;
        if (g === 0 && cid !== 0) g = -1;
      }
      else if (this._cidCharset) g = safe(() => prog.gidForCid(cid), -1);
      else g = cid;
      return typeof g === 'number' && g >= 0 && g < ng ? g : -1;
    }
    _cidWidth(cid) {
      const w = this._w;
      if (w) { const v = w.map.get(cid); if (v !== undefined) return v; if (w.ranges.length) { const r = findRange(w.ranges, cid); if (r) return r.v; } }
      return this._dw;
    }
    _make(code, len) {
      try {
        const cid = this._cidOf(code);
        const pre = this._pre;
        const preU = pre && pre.kind !== 'identity' && pre.kind !== 'unknown' ? predefinedUnicode(pre, code, len) : '';
        const prog = this.program;
        let gid = -1;
        if (prog) {
          if (cid >= 0) gid = this._gidOfCid(cid);
          else if (preU) { const g = safe(() => prog.unicodeToGid(preU.codePointAt(0)), -1); gid = g > 0 && g < prog.numGlyphs ? g : -1; }
        }
        let u = '';
        if (this._tu) { const t = this._tu.get(code); if (t !== undefined) u = cleanUnicode(t); }
        if (!u && prog && gid >= 0) u = programUnicode(prog, gid, false);
        if (!u && preU) u = cleanUnicode(preU);
        let w;
        if (cid >= 0) w = this._cidWidth(cid) / 1000;
        else if (prog && gid >= 0 && typeof (w = safe(() => prog.advanceWidth(gid), null)) === 'number' && isFinite(w)) w = w * progMatrix(prog)[0];
        else { w = this._dw / 1000; if (w >= 1 && (len === 1 || /^[\u0020-\u007e\uff61-\uff9f]$/.test(u))) w /= 2; } // half-width guess
        const isSpace = len === 1 && code === 32;
        if (!this.vertical) return makeGlyph(code, u, w, isSpace, gid, cid);
        let v = null;
        if (cid >= 0 && this._w2) { v = this._w2.map.get(cid); if (v === undefined && this._w2.ranges.length) { const r = findRange(this._w2.ranges, cid); v = r ? r.v : undefined; } }
        if (v) return makeVGlyph(code, u, w, isSpace, gid, cid, v[0] / 1000, v[1] / 1000, v[2] / 1000);
        return makeVGlyph(code, u, w, isSpace, gid, cid, this._dw2[1] / 1000, w / 2, this._dw2[0] / 1000);
      } catch (e) {
        this._warn('Glyph for code ' + code + ' could not be built: ' + (e && e.message || e));
        return makeGlyph(code, '', this._dw / 1000, len === 1 && code === 32, -1, -1);
      }
    }
  }

  // ---------- loading ----------
  const DOC_CACHE = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  function docCache(doc) {
    if (!DOC_CACHE || !doc || typeof doc !== 'object') return null;
    let c = DOC_CACHE.get(doc);
    if (!c) { c = { fonts: new Map(), dicts: new WeakMap(), progs: new Map(), cmaps: new Map() }; DOC_CACHE.set(doc, c); }
    return c;
  }
  function makeCtx(doc, opts, cache) {
    const B = P();
    const R = (v) => { try { return doc && typeof doc.resolve === 'function' ? doc.resolve(v) : (B && v instanceof B.PdfRef ? null : v); } catch (e) { return null; } };
    const warnings = [];
    const ctx = { doc, R, cache, warnings, decode: typeof opts.decode === 'function' ? opts.decode : (s) => B.decodeStream(s, R) };
    ctx.warn = (m) => { if (warnings.length < MAX_WARNINGS && warnings.indexOf(m) < 0) warnings.push(m); };
    return ctx;
  }
  async function streamBytes(ctx, s) {
    let err;
    try {
      const d = await ctx.decode(s);
      if (d instanceof Uint8Array) return d;
      if (d) return asBytes(d);
    } catch (e) { err = e; }
    const im = IMG();
    if (im && typeof im.decodeStreamEx === 'function') {
      try { const r = await im.decodeStreamEx(ctx.doc, s); if (r && r.data && !r.codec) return asBytes(r.data); } catch (e) { /* keep the first error */ }
    }
    throw err || new Error('stream could not be decoded');
  }
  async function loadProgram(ctx, fd) {
    if (!fd) return null;
    const B = P();
    let key = null;
    for (const k of ['FontFile2', 'FontFile3', 'FontFile']) if (fd.get(k) != null) { key = k; break; }
    if (!key) return null;
    const ref = fd.get(key), s = ctx.R(ref);
    if (!(s instanceof B.PdfStream)) { ctx.warn('/' + key + ' is not a stream; the font is not embedded'); return null; }
    const st = key === 'FontFile3' ? nameOf(ctx.R(s.dict.get('Subtype'))) : '';
    const kind = key === 'FontFile2' ? 'truetype' : key === 'FontFile' ? 'type1' : st === 'OpenType' ? 'opentype' : 'cff';
    const fp = FP();
    if (!fp || typeof fp.parse !== 'function') { ctx.warn('BTFontProg (pdf-fontprog.js) is not loaded; embedded fonts are drawn with fallback fonts'); return null; }
    const cacheKey = ref instanceof B.PdfRef ? ref.num + '_' + ref.gen : null;
    if (cacheKey && ctx.cache && ctx.cache.progs.has(cacheKey)) return ctx.cache.progs.get(cacheKey);
    const p = (async () => {
      let bytes;
      try { bytes = await streamBytes(ctx, s); } catch (e) { ctx.warn('Embedded font program could not be decoded (' + (e && e.message || e) + ')'); return null; }
      if (!bytes || !bytes.length) { ctx.warn('Embedded font program is empty'); return null; }
      const o = { length1: +ctx.R(s.dict.get('Length1')) || 0, length2: +ctx.R(s.dict.get('Length2')) || 0 };
      let prog = null;
      try { prog = fp.parse(bytes, kind, o); } catch (e) { prog = null; }
      if (!prog) { try { prog = fp.parse(bytes, 'auto', o); } catch (e) { prog = null; } }
      if (!prog || !(prog.numGlyphs > 0)) { ctx.warn('Embedded ' + kind + ' font program could not be parsed; using a fallback font'); return null; }
      return prog;
    })();
    if (cacheKey && ctx.cache) ctx.cache.progs.set(cacheKey, p);
    return p;
  }
  async function loadToUnicode(ctx, dict) {
    const B = P();
    const tu = ctx.R(dict.get('ToUnicode'));
    if (tu instanceof B.PdfStream) {
      try {
        const cm = parseCMapBytes(await streamBytes(ctx, tu), 'unicode');
        const m = new ToUnicodeMap(cm);
        if (cm.usecmap && /-(?:UCS2|UTF16)-/.test(cm.usecmap)) m.identity = true;
        if (!m.size && !m.identity) ctx.warn('ToUnicode CMap has no mappings');
        return m;
      } catch (e) { ctx.warn('ToUnicode CMap could not be read (' + (e && e.message || e) + ')'); return null; }
    }
    const n = nameOf(tu);
    if (n && (n === 'Identity-H' || n === 'Identity-V' || /-(?:UCS2|UTF16)-[HV]$/.test(n))) { const m = new ToUnicodeMap(null); m.identity = true; return m; }
    return null;
  }
  // [ascent, descent] in text space (em units); glyph-space values are multiplied by scale
  function descriptorMetrics(ctx, fd, bboxHolder, scale, std) {
    const s = Math.abs(scale) || 0.001;
    let asc = fd ? +ctx.R(fd.get('Ascent')) : NaN, desc = fd ? +ctx.R(fd.get('Descent')) : NaN;
    const bbox = (fd && numArray(ctx.R(fd.get('FontBBox')), 4, ctx)) || (bboxHolder && numArray(ctx.R(bboxHolder.get('FontBBox')), 4, ctx)) || null;
    if (!(asc > 0) && bbox && bbox[3] > bbox[1]) { asc = Math.max(bbox[1], bbox[3]); desc = Math.min(bbox[1], bbox[3], 0); }
    if (!(asc > 0) && std) { const m = STD_METRICS[std.std.split('-')[0]]; if (m) { asc = m[0]; desc = m[1]; } }
    if (!(asc > 0)) return [0.8, -0.2];
    if (!isFinite(desc)) desc = -0.25 * asc;
    return [asc * s, -Math.abs(desc) * s];
  }
  function readSimpleEncoding(ctx, dict, o) {
    const B = P();
    const enc = ctx.R(dict.get('Encoding'));
    let baseName = null, diffs = null;
    if (enc instanceof B.PdfName) baseName = enc.name;
    else if (enc instanceof Map) { baseName = nameOf(ctx.R(enc.get('BaseEncoding'))); diffs = ctx.R(enc.get('Differences')); }
    else if (enc != null) ctx.warn('Ignoring an /Encoding that is neither a name nor a dictionary');
    if (baseName && !ENCODINGS[baseName]) { ctx.warn('Unknown base encoding /' + baseName); baseName = null; }
    const symStd = !!(o.std && (o.std.std === 'Symbol' || o.std.std === 'ZapfDingbats'));
    if (baseName && symStd && !o.prog) baseName = null; // non-embedded Symbol/ZapfDingbats always use their own encodings
    const builtin = o.prog && o.prog.format !== 'truetype' && Array.isArray(o.prog.builtinEncoding) ? o.prog.builtinEncoding : null;
    const symbolic = !!(o.flags & FLAG_SYMBOLIC) && !(o.flags & FLAG_NONSYMBOLIC);
    let base = null;
    if (baseName) base = ENCODINGS[baseName];
    else if (builtin) base = builtin;
    else if (symStd) base = o.std.std === 'Symbol' ? SymbolSetEncoding : ZapfDingbatsEncoding;
    else if (o.subtype === 'TrueType') base = o.flags & FLAG_NONSYMBOLIC ? StandardEncoding : symbolic ? null : WinAnsiEncoding;
    else if (!(symbolic && o.prog)) base = StandardEncoding;
    const names = new Array(256);
    for (let c = 0; c < 256; c++) { const n = base ? base[c] : ''; names[c] = typeof n === 'string' ? n : ''; }
    const diffCodes = new Set();
    if (Array.isArray(diffs)) {
      let code = 0, k = 0;
      for (const item of diffs) {
        if (++k > 8192) break;
        const v = ctx.R(item);
        if (typeof v === 'number') code = Math.floor(v);
        else if (v instanceof B.PdfName) { if (code >= 0 && code < 256) { names[code] = v.name; diffCodes.add(code); } code++; }
      }
    }
    // Unicode names for Symbol/ZapfDingbats fonts given a Latin base encoding: their own encoding, except /Differences
    let uniNames = null;
    if (symStd && baseName && baseName !== 'SymbolSetEncoding' && baseName !== 'ZapfDingbatsEncoding') {
      const own = o.std.std === 'Symbol' ? SymbolSetEncoding : ZapfDingbatsEncoding;
      uniNames = names.map((n, c) => (diffCodes.has(c) ? n : own[c] || n));
    }
    return { names, uniNames, explicit: !!baseName || diffCodes.size > 0, any: !!base || diffCodes.size > 0 };
  }
  async function loadSimple(ctx, dict, subtype) {
    const B = P();
    const f = new SimpleFont(ctx.warnings);
    const isT3 = subtype === 'Type3';
    f.subtype = subtype;
    f.baseFont = nameOf(ctx.R(dict.get('BaseFont'))) || (isT3 ? nameOf(ctx.R(dict.get('Name'))) || '' : '');
    f.name = stripSubset(f.baseFont);
    const fd = dictOf(ctx, dict.get('FontDescriptor'));
    const flags = fd ? (+ctx.R(fd.get('Flags')) || 0) | 0 : 0;
    const std = isT3 ? null : stdInfo(f.baseFont);
    let prog = null;
    if (!isT3) prog = await loadProgram(ctx, fd);
    f.program = prog; f.embedded = !!prog;
    f._std = std;
    if (!std && !isT3) f._approxStd = { std: flags & FLAG_FIXED ? 'Courier' : flags & FLAG_SERIF ? 'Times-Roman' : 'Helvetica', narrow: false };
    let fm = DEFAULT_MATRIX;
    if (isT3) {
      fm = numArray(ctx.R(dict.get('FontMatrix')), 6, ctx);
      if (!fm || Math.abs(fm[0] * fm[3] - fm[1] * fm[2]) < 1e-12) { if (dict.has('FontMatrix')) ctx.warn('Invalid Type3 /FontMatrix; using [0.001 0 0 0.001 0 0]'); fm = [0.001, 0, 0, 0.001, 0, 0]; }
      f.fontMatrix = fm; f._t3scale = fm[0];
    }
    // encoding -> glyph names
    const enc = readSimpleEncoding(ctx, dict, { subtype, flags, prog, std });
    f._names = enc.names; f._uniNames = enc.uniNames;
    f._symbolStd = !!(std && std.std === 'Symbol');
    f._dingbats = !!(std && std.std === 'ZapfDingbats');
    f._wingdings = /wingdings(?![\s-]*[23])/i.test(f.name);
    // TrueType glyph selection
    if (prog) {
      const tables = Array.isArray(prog.cmapTables) ? prog.cmapTables : [];
      f._tt = prog.format === 'truetype' || (subtype === 'TrueType' && tables.length > 0);
      if (f._tt) {
        const cm = (p, e) => { const fn = safe(() => prog.cmap(p, e), null); return typeof fn === 'function' ? fn : null; };
        f._cm = { c31: cm(3, 1), c30: cm(3, 0), c10: cm(1, 0), any: tables.length > 0 || !!(cm(3, 1) || cm(3, 0) || cm(1, 0)) };
        f._ttSymbolic = (!!(flags & FLAG_SYMBOLIC) && !(flags & FLAG_NONSYMBOLIC)) || !enc.any;
      }
    }
    // widths
    const widths = ctx.R(dict.get('Widths'));
    if (Array.isArray(widths) && widths.length) {
      const n = Math.min(widths.length, 65536);
      f._widths = new Array(n);
      for (let i = 0; i < n; i++) { const w = ctx.R(widths[i]); f._widths[i] = typeof w === 'number' && isFinite(w) ? w : null; }
      const first = ctx.R(dict.get('FirstChar'));
      f._first = typeof first === 'number' && isFinite(first) ? Math.floor(first) : 0;
    } else if (widths != null && !Array.isArray(widths)) ctx.warn('/Widths is not an array');
    if (fd && fd.has('MissingWidth')) { const mw = +ctx.R(fd.get('MissingWidth')); if (isFinite(mw)) { f._missing = mw; f._hasMissing = true; } }
    if (!f._widths && !std && !prog && !isT3) ctx.warn('Non-embedded font ' + (f.name || '(unnamed)') + ' has no /Widths; using approximate metrics');
    // Type3 glyph procedures
    if (isT3) {
      const procs = dictOf(ctx, dict.get('CharProcs'));
      const charProcs = new Map();
      if (procs) for (let c = 0; c < 256; c++) { const n = f._names[c]; if (n && procs.has(n)) { const s = ctx.R(procs.get(n)); if (s instanceof B.PdfStream) charProcs.set(c, s); } }
      else ctx.warn('Type3 font has no /CharProcs');
      const res = ctx.R(dict.get('Resources'));
      f.type3 = { charProcs, resources: res instanceof Map ? res : null };
    }
    f._tu = await loadToUnicode(ctx, dict);
    const [asc, desc] = descriptorMetrics(ctx, fd, isT3 ? dict : null, isT3 ? fm[3] || fm[0] : 0.001, std);
    f.ascent = asc; f.descent = desc;
    applyStyle(f, ctx, fd, flags, std, '');
    f.spaceWidth = f.decode([32])[0].width || 0;
    return f;
  }
  async function loadEncodingCMap(ctx, stream, depth) {
    const B = P();
    const cm = parseCMapBytes(await streamBytes(ctx, stream), 'cid');
    const out = { codespace: cm.codespace.slice(), map: new CidMap(cm), pre: null, wmode: cm.wmode, name: cm.name };
    const wm = ctx.R(stream.dict.get('WMode'));
    if (wm === 1) out.wmode = 1;
    let use = ctx.R(stream.dict.get('UseCMap'));
    if (use == null && cm.usecmap) use = cm.usecmap;
    if (use != null) {
      const useName = typeof use === 'string' ? use : nameOf(use);
      if (useName) {
        const pre = predefinedCMap(useName);
        out.pre = pre;
        if (pre.kind === 'identity') out.map.baseIdentity = true;
        out.codespace = out.codespace.concat(pre.codespace);
        if (pre.vertical && !cm.wmode) out.wmode = 1;
      } else if (use instanceof B.PdfStream && depth < 4) {
        try {
          const base = await loadEncodingCMap(ctx, use, depth + 1);
          out.map.base = base.map; out.pre = base.pre;
          out.codespace = out.codespace.concat(base.codespace);
          if (!out.wmode) out.wmode = base.wmode;
        } catch (e) { ctx.warn('UseCMap could not be read (' + (e && e.message || e) + ')'); }
      }
    }
    if (!out.codespace.length) { ctx.warn('Embedded CMap has no codespace ranges; assuming 2-byte codes'); out.codespace = CS_TWO; }
    return out;
  }
  function parseWidthArray(ctx, arr, group) { // W (group 1) or W2 (group 3)
    const map = new Map(), ranges = [];
    if (!Array.isArray(arr)) return null;
    let i = 0, guard = 0;
    const val = (k) => { if (group === 1) { const w = ctx.R(arr[k]); return typeof w === 'number' ? w : null; } const a = ctx.R(arr[k]), b = ctx.R(arr[k + 1]), c = ctx.R(arr[k + 2]); return typeof a === 'number' && typeof b === 'number' && typeof c === 'number' ? [a, b, c] : null; };
    while (i < arr.length && guard++ < 2e6) {
      const a = ctx.R(arr[i]);
      if (typeof a !== 'number') { i++; continue; }
      const b = ctx.R(arr[i + 1]);
      if (Array.isArray(b)) {
        for (let k = 0, c = a; k + group <= b.length && k < 4e6; k += group, c++) {
          let v;
          if (group === 1) { v = ctx.R(b[k]); if (typeof v !== 'number') continue; } else { const x = ctx.R(b[k]), y = ctx.R(b[k + 1]), z = ctx.R(b[k + 2]); if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') continue; v = [x, y, z]; }
          map.set(c, v);
        }
        i += 2;
      } else if (typeof b === 'number') {
        const v = val(i + 2);
        if (v !== null && b >= a) { if (b - a < 4096) for (let c = a; c <= b; c++) map.set(c, v); else ranges.push({ lo: a, hi: b, v }); }
        i += 2 + group;
      } else i++;
    }
    ranges.sort((x, y) => x.lo - y.lo);
    return { map, ranges };
  }
  async function loadType0(ctx, dict) {
    const B = P();
    const f = new CompositeFont(ctx.warnings);
    f.baseFont = nameOf(ctx.R(dict.get('BaseFont'))) || '';
    f.name = stripSubset(f.baseFont);
    let df = ctx.R(dict.get('DescendantFonts'));
    if (Array.isArray(df)) df = ctx.R(df[0]);
    df = df instanceof Map ? df : null;
    if (!df) ctx.warn('Type0 font has no /DescendantFonts');
    const cidSub = df ? nameOf(ctx.R(df.get('Subtype'))) : '';
    const fd = df ? dictOf(ctx, df.get('FontDescriptor')) : null;
    const flags = fd ? (+ctx.R(fd.get('Flags')) || 0) | 0 : 0;
    // encoding CMap -> codespace + CIDs
    const enc = ctx.R(dict.get('Encoding'));
    let codespace = CS_TWO, vertical = false;
    if (enc instanceof B.PdfName) {
      f._pre = predefinedCMap(enc.name); codespace = f._pre.codespace; vertical = f._pre.vertical;
      if (f._pre.kind === 'unknown') ctx.warn('Predefined CMap /' + enc.name + ' is not built in: 2-byte codes, text unknown');
      else if (f._pre.kind === 'legacy' && !textDecoder(f._pre.decoder)) ctx.warn('No text decoder for CMap /' + enc.name + ': text unknown');
    } else if (enc instanceof B.PdfStream) {
      try {
        const e = await loadEncodingCMap(ctx, enc, 0);
        f._cidmap = e.map; f._pre = e.pre; codespace = e.codespace; vertical = e.wmode === 1;
      } catch (e) { ctx.warn('Embedded CMap could not be read (' + (e && e.message || e) + '); assuming Identity-H'); f._pre = predefinedCMap('Identity-H'); }
    } else { ctx.warn('Type0 font without a usable /Encoding; assuming Identity-H'); f._pre = predefinedCMap('Identity-H'); }
    f._cs = new Codespace(codespace); f._fixed2 = f._cs.fixed2;
    f.vertical = vertical;
    // descendant CIDFont
    const prog = fd ? await loadProgram(ctx, fd) : null;
    f.program = prog; f.embedded = !!prog;
    if (prog && df) {
      const c2g = ctx.R(df.get('CIDToGIDMap'));
      if (c2g instanceof B.PdfStream) {
        try { f._c2g = await streamBytes(ctx, c2g); } catch (e) { ctx.warn('CIDToGIDMap could not be decoded; using Identity'); }
      } else if (c2g != null && nameOf(c2g) !== 'Identity') ctx.warn('Unsupported /CIDToGIDMap; using Identity');
      f._cidCharset = !f._c2g && (cidSub === 'CIDFontType0' || prog.format !== 'truetype');
    }
    if (df) {
      const dw = ctx.R(df.get('DW')); if (typeof dw === 'number' && isFinite(dw)) f._dw = dw;
      f._w = parseWidthArray(ctx, ctx.R(df.get('W')), 1);
      if (vertical) {
        const dw2 = numArray(ctx.R(df.get('DW2')), 2, ctx); if (dw2) f._dw2 = dw2;
        f._w2 = parseWidthArray(ctx, ctx.R(df.get('W2')), 3);
      }
      const csi = dictOf(ctx, df.get('CIDSystemInfo'));
      const ord = csi ? pdfText(ctx.R(csi.get('Ordering'))) : '';
      f.cidOrdering = FAMILY_CJK[ord] ? ord : ord === 'Korea1' || ord === 'KR' ? 'Korea1' : cjkOrderingFromName(f.name);
    }
    if (!f.cidOrdering) f.cidOrdering = cjkOrderingFromName(f.name) || (f._pre ? cmapOrdering(f._pre.name) : '');
    f._tu = await loadToUnicode(ctx, dict);
    const [asc, desc] = descriptorMetrics(ctx, fd, null, 0.001, null);
    f.ascent = asc; f.descent = desc;
    applyStyle(f, ctx, fd, flags, null, f.cidOrdering);
    // width of a space, for text extraction heuristics
    if (f._tu) {
      let k = 0;
      for (const [code, s] of f._tu.map) { if (++k > 70000) break; if (s === ' ') { f.spaceWidth = f._glyph(code, code > 255 ? 2 : (f._fixed2 ? 2 : 1)).width; break; } }
    }
    return f;
  }
  function fallbackFont(warnings, baseFont) {
    const f = new SimpleFont(warnings || []);
    f.subtype = 'Type1'; f.baseFont = baseFont || 'Helvetica'; f.name = stripSubset(f.baseFont);
    f._std = stdInfo(f.baseFont) || { std: 'Helvetica', narrow: false };
    f._names = WinAnsiEncoding.slice();
    f._symbolStd = f._std.std === 'Symbol'; f._dingbats = f._std.std === 'ZapfDingbats';
    if (f._symbolStd) f._names = SymbolSetEncoding.slice(); else if (f._dingbats) f._names = ZapfDingbatsEncoding.slice();
    const m = STD_METRICS[f._std.std.split('-')[0]] || STD_METRICS.Helvetica;
    f.ascent = m[0] / 1000; f.descent = m[1] / 1000;
    applyStyle(f, { R: (v) => v }, null, 0, f._std, '');
    f.spaceWidth = f.decode([32])[0].width;
    return f;
  }
  async function loadUncached(doc, fontRefOrDict, opts, cache) {
    let ctx = null, baseFont = '';
    try {
      const B = P();
      if (!B) return fallbackFont(['BTPdf (pdf-core.js) is not loaded; using a fallback font']);
      ctx = makeCtx(doc, opts, cache);
      let d = ctx.R(fontRefOrDict);
      if (d instanceof B.PdfStream) d = d.dict;
      if (!(d instanceof Map)) return fallbackFont(['Font object is missing or is not a dictionary; using Helvetica']);
      baseFont = nameOf(ctx.R(d.get('BaseFont'))) || '';
      let st = nameOf(ctx.R(d.get('Subtype')));
      if (st === 'CIDFontType0' || st === 'CIDFontType2') { // a CIDFont used directly as a font resource
        ctx.warn('CIDFont used without a Type0 parent; assuming Identity-H');
        return await loadType0(ctx, new Map([['Subtype', B.N('Type0')], ['BaseFont', d.get('BaseFont')], ['Encoding', B.N('Identity-H')], ['DescendantFonts', [d]]]));
      }
      if (st === 'Type0' || (!st && d.has('DescendantFonts'))) return await loadType0(ctx, d);
      if (st === 'Type3' || (!st && d.has('CharProcs'))) return await loadSimple(ctx, d, 'Type3');
      if (st !== 'Type1' && st !== 'MMType1' && st !== 'TrueType') { ctx.warn('Unknown font subtype /' + (st || '(none)') + '; treating it as Type1'); st = 'Type1'; }
      return await loadSimple(ctx, d, st);
    } catch (e) {
      const w = ctx ? ctx.warnings.slice() : [];
      w.push('Font could not be loaded (' + (e && e.message || e) + '); using a fallback font');
      try { return fallbackFont(w, baseFont); } catch (e2) { return fallbackFont(w); }
    }
  }
  async function load(doc, fontRefOrDict, opts) {
    opts = opts || {};
    try {
      const B = P();
      let cache = null, key = null;
      if (opts.cache !== false) cache = docCache(doc);
      if (cache && B) {
        if (fontRefOrDict instanceof B.PdfRef) key = 'r' + fontRefOrDict.num + '_' + fontRefOrDict.gen;
        else if (fontRefOrDict instanceof Map) key = fontRefOrDict;
        const hit = key === null ? null : typeof key === 'string' ? cache.fonts.get(key) : cache.dicts.get(key);
        if (hit) return await hit;
      }
      const p = loadUncached(doc, fontRefOrDict, opts, cache);
      if (key !== null) { if (typeof key === 'string') cache.fonts.set(key, p); else cache.dicts.set(key, p); }
      return await p;
    } catch (e) {
      return fallbackFont(['Font could not be loaded (' + (e && e.message || e) + '); using a fallback font']);
    }
  }

  const BTFonts = {
    load, glyphNameToUnicode, ENCODINGS, standardWidth, standardFontName, parseCMap,
    // internals exposed for tests and diagnostics
    _predefinedCMap: predefinedCMap, _Codespace: Codespace, _stdInfo: stdInfo,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = BTFonts;
  if (root) root.BTFonts = BTFonts;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
