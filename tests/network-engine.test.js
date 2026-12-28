const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const window = {};
new Function('window', fs.readFileSync(path.join(__dirname, '../assets/js/network-engine.js'), 'utf8'))(window);
const N = window.NetworkEngine;

test('parseIPv4 validates every octet', () => {
  assert.equal(N.parseIPv4('192.168.1.10'), 3232235786);
  assert.equal(N.parseIPv4('255.255.255.255'), 4294967295);
  for (const bad of ['256.1.1.1', '1.2.3', '1.2.3.4.5', '192.168..1', 'a.b.c.d', '', '1.2.3.-4', '1.2.3.1000']) assert.equal(N.parseIPv4(bad), null, bad);
  assert.equal(N.calculateSubnet('256.1.1.1', '24'), null);
  assert.equal(N.calculateSubnet('192.168..1', '24'), null);
});

test('parsePrefix accepts /24, 24 and dotted masks', () => {
  assert.equal(N.parsePrefix('24'), 24);
  assert.equal(N.parsePrefix('/26'), 26);
  assert.equal(N.parsePrefix('255.255.255.0'), 24);
  assert.equal(N.parsePrefix('255.255.255.252'), 30);
  assert.equal(N.parsePrefix('0.0.0.0'), 0);
  assert.equal(N.parsePrefix('255.0.255.0'), null);
  assert.equal(N.parsePrefix('33'), null);
});

test('subnetInfo returns mask, wildcard, host range and counts', () => {
  const s = N.subnetInfo('192.168.1.130', '26');
  assert.equal(s.cidr, '192.168.1.128/26');
  assert.equal(s.mask, '255.255.255.192');
  assert.equal(s.wildcard, '0.0.0.63');
  assert.equal(s.network, '192.168.1.128');
  assert.equal(s.broadcast, '192.168.1.191');
  assert.equal(s.firstHost, '192.168.1.129');
  assert.equal(s.lastHost, '192.168.1.190');
  assert.equal(s.totalAddresses, 64);
  assert.equal(s.usableHosts, 62);
  assert.equal(s.ipClass, 'C');
  assert.equal(s.type.scope, 'Private network');
  assert.equal(s.binary.mask, '11111111.11111111.11111111.11000000');
  const p2p = N.subnetInfo('10.0.0.1', 31);
  assert.equal(p2p.usableHosts, 2);
  assert.equal(p2p.broadcast, null);
  assert.equal(N.subnetInfo('10.0.0.1', 32).usableHosts, 1);
  assert.equal(N.subnetInfo('10.0.0.1', '0').usableHosts, 4294967294);
  assert.equal(N.subnetInfo('10.0.0.1', 'x'), null);
});

test('splitSubnet lists equal subnets', () => {
  const r = N.splitSubnet('192.168.1.0', 24, 26);
  assert.equal(r.count, 4);
  assert.deepEqual(r.rows.map((x) => x.cidr), ['192.168.1.0/26', '192.168.1.64/26', '192.168.1.128/26', '192.168.1.192/26']);
  assert.equal(r.rows[3].broadcast, '192.168.1.255');
  const big = N.splitSubnet('10.0.0.0', 8, 24, 256);
  assert.equal(big.count, 65536);
  assert.equal(big.rows.length, 256);
  assert.ok(big.truncated);
});

test('IPv6 parse, compress (RFC 5952) and expand', () => {
  const c = (s) => N.compressIPv6(N.parseIPv6(s).value);
  assert.equal(c('2001:0DB8:0000:0000:0000:ff00:0042:8329'), '2001:db8::ff00:42:8329');
  assert.equal(c('2001:db8:0:0:1:0:0:1'), '2001:db8::1:0:0:1');
  assert.equal(c('fe80:0:0:0:0:0:0:1'), 'fe80::1');
  assert.equal(c('::'), '::');
  assert.equal(c('1:2:3:4:5:6:1.2.3.4'), '1:2:3:4:5:6:102:304');
  assert.equal(c('::ffff:c000:201'), '::ffff:192.0.2.1');
  assert.equal(N.expandIPv6(N.parseIPv6('2001:db8::1').value), '2001:0db8:0000:0000:0000:0000:0000:0001');
  assert.equal(N.parseIPv6('fe80::1%eth0').zone, 'eth0');
  for (const bad of ['1::2::3', ':1', '1:', '12345::', '1:2:3:4:5:6:7:8:9', 'g::1', '::1.2.3.256']) assert.equal(N.parseIPv6(bad), null, bad);
});

test('analyzeIP classifies IPv4 addresses and builds reverse DNS names', () => {
  const cases = {
    '8.8.8.8': 'Public (globally routable)',
    '10.0.0.1': 'Private network',
    '172.31.255.255': 'Private network',
    '192.168.0.1': 'Private network',
    '100.64.1.1': 'Shared address space (carrier-grade NAT)',
    '127.0.0.1': 'Loopback (this computer)',
    '169.254.10.10': 'Link-local (automatic private addressing)',
    '224.0.0.251': 'Multicast',
    '255.255.255.255': 'Limited broadcast',
    '203.0.113.5': 'Documentation (TEST-NET-3)',
    '172.32.0.1': 'Public (globally routable)'
  };
  for (const ip of Object.keys(cases)) assert.equal(N.analyzeIP(ip).type.scope, cases[ip], ip);
  const r = N.analyzeIP('192.168.1.10/24');
  assert.equal(r.reverse, '10.1.168.192.in-addr.arpa');
  assert.equal(r.ipClass, 'C');
  assert.equal(r.type.private, true);
  assert.equal(r.subnet.cidr, '192.168.1.0/24');
  assert.equal(r.subnet.usableHosts, 254);
  assert.equal(N.reverseDNS('8.8.4.4'), '4.4.8.8.in-addr.arpa');
  assert.ok(N.analyzeIP('256.1.1.1').error);
  assert.ok(N.analyzeIP('10.0.0.0/33').error);
  assert.equal(N.analyzeIP('').error, 'empty');
});

test('analyzeIP handles IPv6 types, prefixes and embedded IPv4', () => {
  assert.equal(N.analyzeIP('2001:db8::1').type.scope, 'Documentation');
  assert.equal(N.analyzeIP('fe80::1').type.scope, 'Link-local unicast');
  assert.equal(N.analyzeIP('fd12:3456:789a::1').type.private, true);
  assert.equal(N.analyzeIP('ff02::1').type.scope, 'Multicast (link-local scope)');
  assert.equal(N.analyzeIP('::1').type.scope, 'Loopback (this computer)');
  assert.equal(N.analyzeIP('2600:1f18::1').type.public, true);
  assert.equal(N.analyzeIP('::1').reverse, '1.' + '0.'.repeat(31) + 'ip6.arpa');
  const p = N.analyzeIP('2600:1f18::1/64');
  assert.equal(p.subnet.network, '2600:1f18::/64');
  assert.equal(p.subnet.addresses, '18,446,744,073,709,551,616');
  assert.equal(N.analyzeIP('::ffff:8.8.8.8').embeddedIPv4.ip, '8.8.8.8');
  assert.equal(N.analyzeIP('2002:c000:0204::1').embeddedIPv4.ip, '192.0.2.4');
  const teredo = N.analyzeIP('2001:0:4136:e378:8000:63bf:3fff:fdd2');
  assert.equal(teredo.embeddedIPv4.ip, '65.54.227.120');
  assert.deepEqual(teredo.teredoClient, { ip: '192.0.2.45', port: 40000 });
});

test('SERP helpers: width-based truncation and URL breadcrumbs', () => {
  const measure = (s) => s.length * 10;
  assert.deepEqual(N.truncateToWidth('Short title', 600, measure), { text: 'Short title', truncated: false });
  const t = N.truncateToWidth('The quick brown fox jumps over the lazy dog', 200, measure);
  assert.equal(t.truncated, true);
  assert.ok(measure(t.text) <= 200);
  assert.equal(t.text, 'The quick brown ...');
  assert.deepEqual(N.serpUrl('https://www.example.com/blog/my-post.html?x=1'), { host: 'example.com', fullHost: 'www.example.com', crumbs: ['blog', 'my-post'], https: true });
  assert.equal(N.serpUrl('bluetext.in').host, 'bluetext.in');
  assert.equal(N.serpUrl('not a url'), null);
});
