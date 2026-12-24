import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveLocalSubnetCidr,
  expandAllowedSubnetTargets,
  netmaskToPrefixLength,
  parseSubnetCidr,
  sortDiscoveryResults,
} from './subnetScanner.ts';

test('deriveLocalSubnetCidr converts LAN and loopback interfaces safely and clamps wide masks to /24', () => {
  assert.equal(deriveLocalSubnetCidr('127.0.0.1', '255.0.0.0'), '127.0.0.1/32');
  assert.equal(deriveLocalSubnetCidr('192.168.10.42', '255.255.255.0'), '192.168.10.0/24');
  assert.equal(deriveLocalSubnetCidr('10.20.30.5', '255.0.0.0'), '10.20.30.0/24');
  assert.equal(deriveLocalSubnetCidr('169.254.12.8', '255.255.0.0'), '169.254.12.0/24');
  assert.equal(deriveLocalSubnetCidr('8.8.8.8', '255.255.255.0'), null);
  assert.equal(netmaskToPrefixLength('255.255.255.240'), 28);
});

test('parseSubnetCidr and expandAllowedSubnetTargets enforce /24 cap and block disallowed ranges', () => {
  const slash24 = expandAllowedSubnetTargets('192.168.10.55/24');
  assert.equal(slash24.ok, true);
  if (slash24.ok) {
    assert.equal(slash24.cidr, '192.168.10.0/24');
    assert.equal(slash24.targets.length, 254);
    assert.equal(slash24.targets[0], '192.168.10.1');
    assert.equal(slash24.targets[253], '192.168.10.254');
  }

  const slash30 = expandAllowedSubnetTargets('10.0.5.0/30');
  assert.equal(slash30.ok, true);
  if (slash30.ok) {
    assert.deepEqual(slash30.targets, ['10.0.5.1', '10.0.5.2']);
  }

  const singleIp = parseSubnetCidr('127.0.0.1');
  assert.equal(singleIp.ok, true);
  if (singleIp.ok) assert.equal(singleIp.normalizedCidr, '127.0.0.1/32');

  // Metadata endpoint excluded from link-local /24 scan
  const linkLocal = expandAllowedSubnetTargets('169.254.169.0/24');
  assert.equal(linkLocal.ok, true);
  if (linkLocal.ok) {
    assert.equal(linkLocal.targets.includes('169.254.169.254'), false);
    assert.equal(linkLocal.targets.length, 253);
  }

  // Reject wide prefixes, public IPs, metadata single IP, malformed strings
  assert.equal(expandAllowedSubnetTargets('192.168.0.0/16').ok, false);
  assert.equal(expandAllowedSubnetTargets('8.8.8.0/24').ok, false);
  assert.equal(expandAllowedSubnetTargets('169.254.169.254/32').ok, false);
  assert.equal(expandAllowedSubnetTargets('239.69.1.0/24').ok, false);
  assert.equal(expandAllowedSubnetTargets('bad-cidr').ok, false);
});

test('sortDiscoveryResults orders by status priority then numeric IPv4 order', () => {
  const sorted = sortDiscoveryResults([
    {
      ip: '192.168.1.20',
      deviceName: 'Offline-A',
      status: 'timeout',
      discoveredVia: 'subnet-arc',
      arcPort: 4440,
      lastSeenAt: '2026-01-01T00:00:00Z',
      detail: 'Timeout',
    },
    {
      ip: '192.168.1.10',
      deviceName: 'Console-10',
      status: 'online',
      discoveredVia: 'subnet-arc',
      arcPort: 4440,
      lastSeenAt: '2026-01-01T00:00:00Z',
      detail: 'ACK',
    },
    {
      ip: '192.168.1.2',
      deviceName: 'Stagebox-2',
      status: 'online',
      discoveredVia: 'avahi',
      arcPort: 4440,
      lastSeenAt: '2026-01-01T00:00:00Z',
      detail: 'ACK',
    },
    {
      ip: '192.168.1.5',
      deviceName: 'Mdns-Only',
      status: 'mdns_only',
      discoveredVia: 'mdns-raw',
      arcPort: 4440,
      lastSeenAt: '2026-01-01T00:00:00Z',
      detail: 'No ARC reply',
    },
  ]);

  assert.deepEqual(
    sorted.map((r) => r.ip),
    ['192.168.1.2', '192.168.1.10', '192.168.1.5', '192.168.1.20']
  );
});
