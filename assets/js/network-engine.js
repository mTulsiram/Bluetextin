/* NetworkEngine: pure IP address, subnet and SERP preview helpers (no DOM, no network access).
   Tested in tests/test_network_engine.test.js and tests/network-engine.test.js. */
window.NetworkEngine = (function () {
  "use strict";

  // ---------------------------------------------------------------------------
  // IPv4
  // ---------------------------------------------------------------------------
  // "192.168.1.10" -> 3232235786 (unsigned 32-bit), or null. Each part must be a decimal number 0-255.
  function parseIPv4(text) {
    var s = String(text == null ? "" : text).trim();
    var parts = s.split(".");
    if (parts.length !== 4) return null;
    var n = 0;
    for (var i = 0; i < 4; i++) {
      if (!/^\d{1,3}$/.test(parts[i])) return null;
      var v = parseInt(parts[i], 10);
      if (v > 255) return null;
      n = n * 256 + v;
    }
    return n;
  }

  function ipv4ToString(n) {
    return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
  }

  function prefixToMask(prefix) { return prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0; }

  // "24", "/24" or "255.255.255.0" -> 24; null when it is not a valid prefix or contiguous mask.
  function parsePrefix(text) {
    var s = String(text == null ? "" : text).trim().replace(/^\//, "");
    if (/^\d{1,2}$/.test(s)) { var p = parseInt(s, 10); return p <= 32 ? p : null; }
    var m = parseIPv4(s);
    if (m === null) return null;
    for (var q = 0; q <= 32; q++) if (prefixToMask(q) === m) return q;
    return null;
  }

  // Kept for existing callers: { network, broadcast, hosts } (hosts = 2^(32-prefix) - 2, 0 for /31 and /32).
  function calculateSubnet(ipStr, cidrVal) {
    var ip = parseIPv4(ipStr);
    var slash = parseInt(cidrVal, 10);
    if (ip === null || isNaN(slash) || slash < 0 || slash > 32 || !/^\s*\/?\d+\s*$/.test(String(cidrVal))) return null;
    var mask = prefixToMask(slash);
    var net = (ip & mask) >>> 0, broad = (net | (~mask >>> 0)) >>> 0;
    return { network: ipv4ToString(net), broadcast: ipv4ToString(broad), hosts: slash >= 31 ? 0 : Math.pow(2, 32 - slash) - 2 };
  }

  // IANA IPv4 special-purpose address registry (RFC 6890 and later), most specific first.
  var V4_SPECIAL = [
    ["255.255.255.255", 32, "Limited broadcast", "RFC 919", false],
    ["0.0.0.0", 8, "\"This network\" (not a real host address)", "RFC 791", false],
    ["10.0.0.0", 8, "Private network", "RFC 1918", true],
    ["100.64.0.0", 10, "Shared address space (carrier-grade NAT)", "RFC 6598", true],
    ["127.0.0.0", 8, "Loopback (this computer)", "RFC 1122", false],
    ["169.254.0.0", 16, "Link-local (automatic private addressing)", "RFC 3927", false],
    ["172.16.0.0", 12, "Private network", "RFC 1918", true],
    ["192.0.0.0", 24, "IETF protocol assignments", "RFC 6890", false],
    ["192.0.2.0", 24, "Documentation (TEST-NET-1)", "RFC 5737", false],
    ["192.88.99.0", 24, "6to4 relay anycast (deprecated)", "RFC 7526", false],
    ["192.168.0.0", 16, "Private network", "RFC 1918", true],
    ["198.18.0.0", 15, "Benchmark testing", "RFC 2544", false],
    ["198.51.100.0", 24, "Documentation (TEST-NET-2)", "RFC 5737", false],
    ["203.0.113.0", 24, "Documentation (TEST-NET-3)", "RFC 5737", false],
    ["224.0.0.0", 4, "Multicast", "RFC 5771", false],
    ["240.0.0.0", 4, "Reserved for future use", "RFC 1112", false]
  ];

  function classifyIPv4(n) {
    for (var i = 0; i < V4_SPECIAL.length; i++) {
      var r = V4_SPECIAL[i], mask = prefixToMask(r[1]);
      if (((n & mask) >>> 0) === parseIPv4(r[0])) {
        return { scope: r[2], rfc: r[3], range: r[0] + "/" + r[1], private: r[4], public: false };
      }
    }
    return { scope: "Public (globally routable)", rfc: "", range: "", private: false, public: true };
  }

  function ipv4Class(n) {
    var first = n >>> 24;
    if (first < 128) return "A";
    if (first < 192) return "B";
    if (first < 224) return "C";
    if (first < 240) return "D (multicast)";
    return "E (reserved)";
  }

  function toBinary32(n) {
    var b = (n >>> 0).toString(2);
    b = "00000000000000000000000000000000".slice(b.length) + b;
    return b.slice(0, 8) + "." + b.slice(8, 16) + "." + b.slice(16, 24) + "." + b.slice(24);
  }

  function reverseV4(n) { return ipv4ToString(n).split(".").reverse().join(".") + ".in-addr.arpa"; }

  // Everything a subnet calculator shows for an IPv4 address and prefix length.
  // /31 links (RFC 3021) have 2 usable addresses and /32 has 1.
  function subnetInfo(ipStr, prefixInput) {
    var ip = parseIPv4(ipStr);
    var prefix = typeof prefixInput === "number" ? prefixInput : parsePrefix(prefixInput);
    if (ip === null || prefix === null || prefix < 0 || prefix > 32 || prefix % 1) return null;
    var mask = prefixToMask(prefix), wildcard = (~mask) >>> 0;
    var network = (ip & mask) >>> 0, broadcast = (network | wildcard) >>> 0;
    var total = Math.pow(2, 32 - prefix);
    var first, last, usable;
    if (prefix === 32) { first = last = network; usable = 1; }
    else if (prefix === 31) { first = network; last = broadcast; usable = 2; }
    else { first = network + 1; last = broadcast - 1; usable = total - 2; }
    return {
      ip: ipv4ToString(ip), prefix: prefix, cidr: ipv4ToString(network) + "/" + prefix,
      mask: ipv4ToString(mask), wildcard: ipv4ToString(wildcard),
      network: ipv4ToString(network), broadcast: prefix >= 31 ? null : ipv4ToString(broadcast),
      firstHost: ipv4ToString(first), lastHost: ipv4ToString(last),
      totalAddresses: total, usableHosts: usable,
      ipClass: ipv4Class(ip), type: classifyIPv4(ip),
      binary: { ip: toBinary32(ip), mask: toBinary32(mask), network: toBinary32(network) },
      hex: "0x" + ("00000000" + ip.toString(16)).slice(-8).toUpperCase(), integer: ip
    };
  }

  // Split a network into equal smaller subnets (at most `limit` rows).
  function splitSubnet(ipStr, prefix, newPrefix, limit) {
    var info = subnetInfo(ipStr, prefix);
    if (!info || !(newPrefix >= prefix && newPrefix <= 32)) return null;
    var count = Math.pow(2, newPrefix - prefix), size = Math.pow(2, 32 - newPrefix), start = parseIPv4(info.network);
    var rows = [], max = Math.min(count, limit || 256);
    for (var i = 0; i < max; i++) {
      var s = subnetInfo(ipv4ToString(start + i * size), newPrefix);
      rows.push({ cidr: s.cidr, firstHost: s.firstHost, lastHost: s.lastHost, broadcast: s.broadcast, usableHosts: s.usableHosts });
    }
    return { count: count, rows: rows, truncated: count > max };
  }

  // ---------------------------------------------------------------------------
  // IPv6
  // ---------------------------------------------------------------------------
  // Returns a 128-bit BigInt, or null. Accepts :: compression, an embedded IPv4 tail and brackets.
  function parseIPv6(text) {
    var s = String(text == null ? "" : text).trim().replace(/^\[|\]$/g, "");
    var zone = "", pct = s.indexOf("%");
    if (pct >= 0) { zone = s.slice(pct + 1); s = s.slice(0, pct); }
    if (!s || /[^0-9a-fA-F:.]/.test(s)) return null;
    var tail = [];
    if (s.indexOf(".") >= 0) {
      // Embedded IPv4 in the last 32 bits: ::ffff:192.0.2.1 or 64:ff9b::198.51.100.7
      var lastColon = s.lastIndexOf(":"), n4 = parseIPv4(s.slice(lastColon + 1));
      if (lastColon < 0 || n4 === null) return null;
      tail = [(n4 >>> 16).toString(16), (n4 & 0xffff).toString(16)];
      s = s.slice(0, lastColon + 1);
      if (s.slice(-2) !== "::") s = s.slice(0, -1);
    }
    var halves = s.split("::");
    if (halves.length > 2) return null;
    var head = halves[0] ? halves[0].split(":") : [], rest = halves.length > 1 && halves[1] ? halves[1].split(":") : [], groups;
    if (halves.length === 2) {
      var given = head.length + rest.length + tail.length;
      if (given > 7) return null;
      groups = head.concat(new Array(8 - given).fill("0"), rest, tail);
    } else {
      groups = head.concat(tail);
      if (groups.length !== 8) return null;
    }
    var value = 0n;
    for (var i = 0; i < 8; i++) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(groups[i])) return null;
      value = (value << 16n) | BigInt(parseInt(groups[i], 16));
    }
    return { value: value, zone: zone };
  }

  function v6Groups(value) {
    var g = [];
    for (var i = 7; i >= 0; i--) g.push(Number((value >> BigInt(i * 16)) & 0xffffn));
    return g;
  }

  // RFC 5952 text form: lower case, no leading zeros, the longest run of 2+ zero groups as "::".
  function compressIPv6(value) {
    // IPv4-mapped addresses keep the dotted IPv4 tail (RFC 5952 section 5): ::ffff:192.0.2.1
    if ((value >> 32n) === 0xffffn) return "::ffff:" + ipv4ToString(Number(value & 0xffffffffn));
    var g = v6Groups(value), best = -1, bestLen = 0, cur = -1, len = 0;
    for (var i = 0; i < 8; i++) {
      if (g[i] === 0) { if (cur < 0) { cur = i; len = 1; } else len++; if (len > bestLen) { best = cur; bestLen = len; } }
      else { cur = -1; len = 0; }
    }
    var hex = g.map(function (x) { return x.toString(16); });
    if (bestLen < 2) return hex.join(":");
    return hex.slice(0, best).join(":") + "::" + hex.slice(best + bestLen).join(":");
  }

  function expandIPv6(value) {
    return v6Groups(value).map(function (x) { return ("0000" + x.toString(16)).slice(-4); }).join(":");
  }

  function reverseV6(value) {
    return expandIPv6(value).replace(/:/g, "").split("").reverse().join(".") + ".ip6.arpa";
  }

  function v6Mask(prefix) { return prefix === 0 ? 0n : ((1n << 128n) - 1n) ^ ((1n << BigInt(128 - prefix)) - 1n); }

  // IANA IPv6 special-purpose registry and RFC 4291 address types, most specific first.
  var V6_SPECIAL = [
    ["::", 128, "Unspecified address", "RFC 4291"],
    ["::1", 128, "Loopback (this computer)", "RFC 4291"],
    ["::ffff:0:0", 96, "IPv4-mapped IPv6 address", "RFC 4291"],
    ["64:ff9b::", 96, "IPv4/IPv6 translation (NAT64)", "RFC 6052"],
    ["64:ff9b:1::", 48, "Local-use IPv4/IPv6 translation", "RFC 8215"],
    ["100::", 64, "Discard-only prefix", "RFC 6666"],
    ["2001::", 32, "Teredo tunnelling", "RFC 4380"],
    ["2001:db8::", 32, "Documentation", "RFC 3849"],
    ["2001::", 23, "IETF protocol assignments", "RFC 2928"],
    ["2002::", 16, "6to4", "RFC 3056"],
    ["3fff::", 20, "Documentation", "RFC 9637"],
    ["fc00::", 7, "Unique local address (private network)", "RFC 4193"],
    ["fe80::", 10, "Link-local unicast", "RFC 4291"],
    ["fec0::", 10, "Site-local (deprecated)", "RFC 3879"],
    ["ff00::", 8, "Multicast", "RFC 4291"],
    ["2000::", 3, "Global unicast (public)", "RFC 4291"]
  ];
  var MCAST_SCOPE = { 1: "interface-local", 2: "link-local", 4: "admin-local", 5: "site-local", 8: "organization-local", 14: "global" };

  function classifyIPv6(value) {
    for (var i = 0; i < V6_SPECIAL.length; i++) {
      var r = V6_SPECIAL[i], base = parseIPv6(r[0]).value, mask = v6Mask(r[1]);
      if ((value & mask) === base) {
        var scope = r[2];
        if (r[2] === "Multicast") scope += " (" + (MCAST_SCOPE[Number((value >> 112n) & 0xfn)] || "reserved") + " scope)";
        return { scope: scope, rfc: r[3], range: compressIPv6(base) + "/" + r[1], private: r[2].indexOf("Unique local") === 0, public: r[2].indexOf("Global unicast") === 0 };
      }
    }
    return { scope: "Reserved by the IETF", rfc: "RFC 4291", range: "", private: false, public: false };
  }

  function fmtBig(n) { return n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ","); }

  // ---------------------------------------------------------------------------
  // One entry point for the IP address analyser
  // ---------------------------------------------------------------------------
  function analyzeIP(text) {
    var s = String(text == null ? "" : text).trim();
    if (!s) return { error: "empty" };
    var prefix = null, slash = s.lastIndexOf("/");
    if (slash > 0) {
      var p = s.slice(slash + 1);
      s = s.slice(0, slash);
      if (!/^\d{1,3}$/.test(p)) return { error: "The prefix after / must be a number, like /24 or /64." };
      prefix = parseInt(p, 10);
    }
    var v4 = parseIPv4(s);
    if (v4 !== null) {
      if (prefix !== null && prefix > 32) return { error: "An IPv4 prefix must be from /0 to /32." };
      var info = subnetInfo(s, prefix === null ? 32 : prefix);
      return {
        version: 4, address: info.ip, compressed: info.ip, expanded: ipv4ToString(v4).split(".").map(function (o) { return ("00" + o).slice(-3); }).join("."),
        prefix: prefix, type: classifyIPv4(v4), ipClass: ipv4Class(v4), reverse: reverseV4(v4),
        binary: toBinary32(v4), hex: info.hex, integer: String(v4), mapped: "::ffff:" + info.ip,
        subnet: prefix === null ? null : info
      };
    }
    if (/^\d+(\.\d+){1,4}$/.test(s)) return { error: "That is not a valid IPv4 address: it needs four numbers from 0 to 255, like 192.168.1.1." };
    var v6 = parseIPv6(s);
    if (!v6) return { error: "Enter an IPv4 address such as 8.8.8.8 or an IPv6 address such as 2001:db8::1, optionally with a prefix like /24 or /64." };
    if (prefix !== null && prefix > 128) return { error: "An IPv6 prefix must be from /0 to /128." };
    var value = v6.value, out = {
      version: 6, address: compressIPv6(value), compressed: compressIPv6(value), expanded: expandIPv6(value),
      zone: v6.zone, prefix: prefix, type: classifyIPv6(value), reverse: reverseV6(value),
      hex: "0x" + value.toString(16).padStart(32, "0"), integer: value.toString()
    };
    var top96 = value >> 32n, low32 = Number(value & 0xffffffffn);
    if (top96 === 0xffffn) out.embeddedIPv4 = { label: "IPv4-mapped address", ip: ipv4ToString(low32) };
    else if ((value >> 112n) === 0x2002n) out.embeddedIPv4 = { label: "6to4 gateway IPv4", ip: ipv4ToString(Number((value >> 80n) & 0xffffffffn)) };
    else if ((value >> 96n) === 0x20010000n) {
      out.embeddedIPv4 = { label: "Teredo server IPv4", ip: ipv4ToString(Number((value >> 64n) & 0xffffffffn)) };
      out.teredoClient = { ip: ipv4ToString((~low32) >>> 0), port: (~Number((value >> 32n) & 0xffffn)) & 0xffff };
    } else if ((value >> 32n) === 0x64ff9b0000000000000000n) out.embeddedIPv4 = { label: "NAT64 embedded IPv4", ip: ipv4ToString(low32) };
    if (prefix !== null) {
      var mask = v6Mask(prefix), net = value & mask, last = net | (((1n << 128n) - 1n) ^ mask);
      out.subnet = { prefix: prefix, network: compressIPv6(net) + "/" + prefix, first: compressIPv6(net), last: compressIPv6(last),
        addresses: fmtBig(1n << BigInt(128 - prefix)), subnets64: prefix <= 64 ? fmtBig(1n << BigInt(64 - prefix)) : null };
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // SERP (search result) preview helpers
  // ---------------------------------------------------------------------------
  // Cut text so measure(text) fits in maxWidth, ending at a word boundary with " ...".
  // measure is a function returning the width of a string (canvas measureText in the browser).
  function truncateToWidth(text, maxWidth, measure) {
    var s = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
    if (measure(s) <= maxWidth) return { text: s, truncated: false };
    var ell = " ...", lo = 0, hi = s.length;
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (measure(s.slice(0, mid).trimEnd() + ell) <= maxWidth) lo = mid; else hi = mid - 1;
    }
    var cut = s.slice(0, lo), sp = cut.lastIndexOf(" ");
    if (sp > lo * 0.6) cut = cut.slice(0, sp);
    return { text: cut.replace(/[\s,;:.\-–—|]+$/, "") + ell, truncated: true };
  }

  // "https://www.example.com/blog/my-post?x=1" -> { host: "example.com", crumbs: ["blog", "my-post"], https: true }
  function serpUrl(url) {
    var s = String(url == null ? "" : url).trim();
    if (!s) return null;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = "https://" + s;
    var m = /^([a-z][a-z0-9+.-]*):\/\/([^\/?#:]+)(?::\d+)?([^?#]*)/i.exec(s);
    if (!m || !/^[a-z0-9.-]+$/i.test(m[2]) || m[2].indexOf(".") < 0) return null;
    var host = m[2].toLowerCase(), crumbs = m[3].split("/").filter(Boolean).map(function (c) {
      try { c = decodeURIComponent(c); } catch (e) { /* keep as is */ }
      return c.replace(/\.(html?|php|aspx?)$/i, "");
    });
    return { host: host.replace(/^www\./, ""), fullHost: host, crumbs: crumbs, https: m[1].toLowerCase() === "https" };
  }

  return {
    calculateSubnet: calculateSubnet, parseIPv4: parseIPv4, ipv4ToString: ipv4ToString, parsePrefix: parsePrefix,
    prefixToMask: function (p) { return ipv4ToString(prefixToMask(p)); }, subnetInfo: subnetInfo, splitSubnet: splitSubnet,
    classifyIPv4: classifyIPv4, ipv4Class: ipv4Class, parseIPv6: parseIPv6, compressIPv6: compressIPv6, expandIPv6: expandIPv6,
    classifyIPv6: classifyIPv6, reverseDNS: function (text) { var r = analyzeIP(text); return r.error ? null : r.reverse; },
    analyzeIP: analyzeIP, truncateToWidth: truncateToWidth, serpUrl: serpUrl
  };
})();
