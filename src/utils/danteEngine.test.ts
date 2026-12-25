import test from 'node:test';
import assert from 'node:assert/strict';
import {
  areInSameSubnet,
  calculateFlowUsage,
  calculateStreamBandwidthMbps,
  classifySignalDot,
  computeClockStates,
  computeDiagonalPatchTargets,
  computeMatrixFilterCounts,
  computeNextGridCoord,
  detectSubnetMismatches,
  exportPresetXml,
  generateLinuxCommands,
  generateNextMulticastAddress,
  parsePresetXml,
  resolveAllSubscriptions,
  subscriptionMatchesMatrixFilter,
  summarizeDevicePairs,
  validateChannelLabel,
  validateDeviceName,
  validateIpv4,
} from './danteEngine';
import type { DanteDevice } from '../types/dante';

function makeDevice(overrides: Partial<DanteDevice> & { id: string; name: string }): DanteDevice {
  return {
    manufacturer: 'TestAudio',
    model: 'Model-X',
    productVersion: '1.0.0',
    danteVersion: '4.2.3',
    firmwareVersion: '1.4.2',
    switchMode: 'Redundant',
    sampleRate: 48000,
    encoding: 'PCM24',
    latencyMs: 1.0,
    maxTxFlows: 8,
    maxRxFlows: 8,
    txChannels: [
      { id: 1, label: 'Tx-1' },
      { id: 2, label: 'Tx-2' },
    ],
    rxChannels: [
      { id: 1, label: 'Rx-1' },
      { id: 2, label: 'Rx-2' },
    ],
    subscriptions: [],
    multicastFlows: [],
    primaryNet: {
      mode: 'Static',
      ip: '192.168.10.10',
      subnetMask: '255.255.255.0',
      gateway: '192.168.10.1',
      mac: '00:1D:C1:00:00:01',
      linkUp: true,
      linkSpeedMbps: 1000,
      duplex: 'Full',
      rxErrors: 0,
      txErrors: 0,
      crcErrors: 0,
      droppedPackets: 0,
    },
    secondaryNet: {
      mode: 'Static',
      ip: '10.10.10.10',
      subnetMask: '255.255.255.0',
      gateway: '10.10.10.1',
      mac: '00:1D:C1:00:00:02',
      linkUp: true,
      linkSpeedMbps: 1000,
      duplex: 'Full',
      rxErrors: 0,
      txErrors: 0,
      crcErrors: 0,
      droppedPackets: 0,
    },
    clock: {
      preferredLeader: false,
      syncToExternal: false,
      domain: 0,
      ptpVersion: 'PTPv2',
      priority1: 128,
      priority2: 128,
      offsetUs: 0.4,
      jitterUs: 0.12,
      frequencyOffsetPpm: 0.2,
      grandmasterChanges: 0,
    },
    aes67: { supported: true, enabled: false, prefix: '239.69', sapIntervalSec: 30 },
    security: { locked: false, pin: '0000' },
    identifying: false,
    uptimeHours: 12,
    temperatureC: 38,
    latencyHistogram: [80, 14, 4, 2, 0, 0],
    ...overrides,
  };
}

test('validateDeviceName enforces Dante RFC rules and uniqueness', () => {
  assert.equal(validateDeviceName('FOH-Console-1', []).valid, true);
  assert.equal(validateDeviceName('', []).valid, false);
  assert.equal(validateDeviceName('-invalid', []).valid, false);
  assert.equal(validateDeviceName('has space', []).valid, false);
  assert.equal(validateDeviceName('A'.repeat(32), []).valid, false);
  assert.equal(validateDeviceName('Stagebox', ['stagebox']).valid, false);
  assert.equal(validateDeviceName('Stagebox', ['stagebox'], 'Stagebox').valid, true);
});

test('validateChannelLabel rejects @ and duplicates', () => {
  assert.equal(validateChannelLabel('Kick In', []).valid, true);
  assert.equal(validateChannelLabel('Kick@Main', []).valid, false);
  assert.equal(validateChannelLabel('Vox', ['vox']).valid, false);
  assert.equal(validateChannelLabel('Vox', ['vox'], 'Vox').valid, true);
});

test('IPv4 and subnet mismatch detection', () => {
  assert.equal(validateIpv4('192.168.1.50'), true);
  assert.equal(validateIpv4('192.168.1.999'), false);
  assert.equal(areInSameSubnet('192.168.10.1', '192.168.10.99', '255.255.255.0'), true);
  assert.equal(areInSameSubnet('192.168.10.1', '192.168.20.1', '255.255.255.0'), false);

  const d1 = makeDevice({ id: '1', name: 'D1' });
  const d2 = makeDevice({ id: '2', name: 'D2', primaryNet: { ...d1.primaryNet, ip: '192.168.10.20' } });
  const d3 = makeDevice({ id: '3', name: 'D3', primaryNet: { ...d1.primaryNet, ip: '172.16.0.5' } });
  assert.deepEqual(detectSubnetMismatches([d1, d2, d3]), ['3']);
});

test('BMCA elects preferred leader and external sync leader properly', () => {
  const d1 = makeDevice({
    id: '1',
    name: 'Console',
    clock: { ...makeDevice({ id: 'x', name: 'x' }).clock, preferredLeader: false },
  });
  const d2 = makeDevice({
    id: '2',
    name: 'Stagebox',
    primaryNet: { ...d1.primaryNet, mac: '00:1D:C1:00:00:FF' },
    clock: { ...d1.clock, preferredLeader: true, syncToExternal: false },
  });
  const states = computeClockStates([d1, d2]);
  assert.equal(states['2'].role, 'Leader');
  assert.equal(states['1'].role, 'Follower');
  assert.equal(states['1'].leaderDeviceName, 'Stagebox');

  const d3 = makeDevice({
    id: '3',
    name: 'WordClock-Master',
    clock: { ...d1.clock, preferredLeader: true, syncToExternal: true },
  });
  const states2 = computeClockStates([d1, d2, d3]);
  assert.equal(states2['3'].role, 'External');
  assert.equal(states2['2'].role, 'Follower');
});

test('resolveAllSubscriptions identifies connected, multicast, mismatch, and unresolved', () => {
  const tx = makeDevice({
    id: 'tx',
    name: 'TX-Box',
    multicastFlows: [
      { id: 'f1', address: '239.69.0.1', port: 4321, channelIds: [2], createdAt: 'now' },
    ],
  });
  const rx = makeDevice({
    id: 'rx',
    name: 'RX-Box',
    subscriptions: [
      { rxChannelId: 1, txDeviceName: 'TX-Box', txChannelLabel: 'Tx-1', createdAt: 'now' },
      { rxChannelId: 2, txDeviceName: 'TX-Box', txChannelLabel: 'Tx-2', createdAt: 'now' },
    ],
  });
  const mismatchRx = makeDevice({
    id: 'rx2',
    name: 'RX-96k',
    sampleRate: 96000,
    subscriptions: [
      { rxChannelId: 1, txDeviceName: 'TX-Box', txChannelLabel: 'Tx-1', createdAt: 'now' },
      { rxChannelId: 2, txDeviceName: 'Missing-Dev', txChannelLabel: 'Nope', createdAt: 'now' },
    ],
  });

  const resolved = resolveAllSubscriptions([tx, rx, mismatchRx]);
  assert.equal(resolved[0].status, 'connected');
  assert.equal(resolved[1].status, 'multicast');
  assert.equal(resolved[2].status, 'sample_rate_mismatch');
  assert.equal(resolved[3].status, 'unresolved');
});

test('bandwidth calculation and multicast address generator work reliably', () => {
  const bw = calculateStreamBandwidthMbps(8, 48000, 'PCM24');
  assert.ok(bw > 9 && bw < 12, `Expected ~10.87 Mbps, got ${bw}`);
  assert.equal(generateNextMulticastAddress(['239.69.0.1', '239.69.0.2']), '239.69.0.3');

  const tx = makeDevice({
    id: 'tx',
    name: 'TX',
    multicastFlows: [{ id: 'm1', address: '239.69.0.1', port: 4321, channelIds: [1, 2], createdAt: 'now' }],
  });
  const rx = makeDevice({
    id: 'rx',
    name: 'RX',
    subscriptions: [{ rxChannelId: 1, txDeviceName: 'TX', txChannelLabel: 'Tx-1', createdAt: 'now' }],
  });
  const usage = calculateFlowUsage([tx, rx]);
  assert.equal(usage['tx'].txFlowsUsed, 1);
  assert.equal(usage['rx'].rxFlowsUsed, 1);
});

test('XML preset export and parse round-trip preserves device routing and multicast', () => {
  const d1 = makeDevice({
    id: '1',
    name: 'FOH-Console',
    sampleRate: 48000,
    multicastFlows: [{ id: 'flow-1', address: '239.69.10.5', port: 4321, channelIds: [1], createdAt: 'now', isAes67: true }],
  });
  const d2 = makeDevice({
    id: '2',
    name: 'Amp-Rack',
    subscriptions: [{ rxChannelId: 1, txDeviceName: 'FOH-Console', txChannelLabel: 'Tx-1', createdAt: 'now' }],
  });

  const xml = exportPresetXml([d1, d2], 'Tour-Show');
  const parsed = parsePresetXml(xml);
  assert.equal(parsed.presetName, 'Tour-Show');
  assert.equal(parsed.devices.length, 2);
  assert.equal(parsed.devices[0].multicastFlows[0].address, '239.69.10.5');
  assert.equal(parsed.devices[1].subscriptions[0].txDeviceName, 'FOH-Console');
  assert.equal(parsed.devices[1].subscriptions[0].txChannelLabel, 'Tx-1');
});

test('generateLinuxCommands sanitizes interface name', () => {
  const cmds = generateLinuxCommands('enp3s0; rm -rf /');
  assert.ok(cmds.discovery.includes('eth0'));
  assert.ok(!cmds.discovery.includes('rm -rf'));
  assert.ok(cmds.firewall.includes('4440'));
  assert.ok(cmds.firewall.includes('319:320'));
});

test('computeDiagonalPatchTargets respects bounds, diagonal span, and blocks self-routing', () => {
  const tx = makeDevice({ id: 'tx', name: 'Stagebox' });
  const rx = makeDevice({ id: 'rx', name: 'Console' });

  // Single pair
  const single = computeDiagonalPatchTargets(tx, 1, rx, 2, false);
  assert.equal(single.length, 1);
  assert.deepEqual(single[0], {
    txChannelId: 1,
    txLabel: 'Tx-1',
    rxChannelId: 2,
    rxLabel: 'Rx-2',
  });

  // Diagonal capped by shorter remaining channel list
  const rxShort = makeDevice({
    id: 'rx-short',
    name: 'Compact',
    rxChannels: [
      { id: 1, label: 'Rx-1' },
      { id: 2, label: 'Rx-2' },
    ],
  });
  const diag = computeDiagonalPatchTargets(tx, 1, rxShort, 1, true, 4);
  assert.equal(diag.length, 2);
  assert.equal(diag[1].txChannelId, 2);
  assert.equal(diag[1].rxChannelId, 2);

  // Self-routing rejected
  assert.deepEqual(computeDiagonalPatchTargets(tx, 1, tx, 1, true), []);
});

test('classifySignalDot maps real dBFS telemetry and fallback connection states', () => {
  assert.equal(classifySignalDot(-1.5, true), 'clip');
  assert.equal(classifySignalDot(-8, true), 'hot');
  assert.equal(classifySignalDot(-24, false), 'signal');
  assert.equal(classifySignalDot(-72, true), 'idle');
  assert.equal(classifySignalDot(-72, false), 'off');
  assert.equal(classifySignalDot(undefined, true), 'idle');
  assert.equal(classifySignalDot(undefined, false), 'off');
});

test('computeMatrixFilterCounts and subscriptionMatchesMatrixFilter classify statuses accurately', () => {
  const subs = [
    { status: 'connected' as const },
    { status: 'connected' as const },
    { status: 'multicast' as const },
    { status: 'sample_rate_mismatch' as const },
    { status: 'unresolved' as const },
    { status: 'flow_limit_exceeded' as const },
  ];
  assert.deepEqual(computeMatrixFilterCounts(subs), {
    all: 6,
    connected: 2,
    multicast: 1,
    issues: 3,
  });
  assert.equal(subscriptionMatchesMatrixFilter(undefined, 'all'), true);
  assert.equal(subscriptionMatchesMatrixFilter(undefined, 'connected'), false);
  assert.equal(subscriptionMatchesMatrixFilter(subs[0], 'connected'), true);
  assert.equal(subscriptionMatchesMatrixFilter(subs[2], 'multicast'), true);
  assert.equal(subscriptionMatchesMatrixFilter(subs[3], 'issues'), true);
  assert.equal(subscriptionMatchesMatrixFilter(subs[4], 'issues'), true);
  assert.equal(subscriptionMatchesMatrixFilter(subs[5], 'issues'), true);
  assert.equal(subscriptionMatchesMatrixFilter(subs[0], 'issues'), false);
});

test('summarizeDevicePairs aggregates unicast, multicast, and issue counts per pair', () => {
  const devices = [
    { id: 'tx1', name: 'Mixer-A' },
    { id: 'rx1', name: 'Stagebox-1' },
  ];
  const summary = summarizeDevicePairs(devices, [
    { rxDeviceId: 'rx1', txDeviceName: 'Mixer-A', status: 'connected' },
    { rxDeviceId: 'rx1', txDeviceName: 'Mixer-A', status: 'multicast' },
    { rxDeviceId: 'rx1', txDeviceName: 'Mixer-A', status: 'sample_rate_mismatch' },
    { rxDeviceId: 'rx1', txDeviceName: 'Unknown-Node', status: 'unresolved' },
  ]);
  assert.deepEqual(summary.get('rx1::tx1'), {
    total: 3,
    multicast: 1,
    issues: 1,
  });
  assert.equal(summary.size, 1);
});

test('computeNextGridCoord clamps arrow, Home, and End navigation within matrix bounds', () => {
  assert.deepEqual(computeNextGridCoord(0, 0, 'up', 4, 5), { row: 0, col: 0 });
  assert.deepEqual(computeNextGridCoord(0, 0, 'left', 4, 5), { row: 0, col: 0 });
  assert.deepEqual(computeNextGridCoord(1, 2, 'down', 4, 5), { row: 2, col: 2 });
  assert.deepEqual(computeNextGridCoord(1, 2, 'right', 4, 5), { row: 1, col: 3 });
  assert.deepEqual(computeNextGridCoord(3, 4, 'down', 4, 5), { row: 3, col: 4 });
  assert.deepEqual(computeNextGridCoord(3, 4, 'right', 4, 5), { row: 3, col: 4 });
  assert.deepEqual(computeNextGridCoord(2, 3, 'home', 4, 5), { row: 2, col: 0 });
  assert.deepEqual(computeNextGridCoord(2, 1, 'end', 4, 5), { row: 2, col: 4 });
  assert.equal(computeNextGridCoord(0, 0, 'down', 0, 5), null);
});
