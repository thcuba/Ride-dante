import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DanteArcOpcode,
  decodeArcPacket,
  encodeArcClearSubscriptionPacket,
  encodeArcGetDeviceNamePacket,
  encodeArcSetDeviceNamePacket,
  encodeArcSetRxChannelNamePacket,
  encodeArcSetSampleRatePacket,
  encodeArcSetTxChannelNamePacket,
  encodeArcSubscriptionPacket,
  formatHexDump,
  generateAes67Sdp,
} from './danteProtocol';
import {
  decodeArcChannelCountReply,
  decodeArcRxChannelsReply,
  decodeArcTxChannelsReply,
  decodeConMonTelemetryReply,
  encodeArcAddMulticastFlow,
  encodeArcSetAes67Config,
  encodeArcSetClockConfig,
  encodeArcSetDeviceLock,
  encodeArcSetEncoding,
  encodeArcSetIdentify,
  encodeArcSetLatency,
  encodeArcSetNetworkConfig,
  encodeArcSetSwitchMode,
  encodeConMonTelemetryReply,
  encodeConMonTelemetryRequest,
  isAllowedAes67Prefix,
  isAllowedDanteTargetIp,
  isAllowedMulticastIpv4,
  isValidDanteLabel,
  isValidPin,
  parseAvahiBrowseOutput,
  parseMdnsResponseBytes,
} from './danteWire';
import type { DanteDevice } from '../types/dante';

const TEST_DEVICE: DanteDevice = {
  id: 'test-rio-1',
  name: 'Stagebox-Rio3224',
  manufacturer: 'Yamaha',
  model: 'Rio3224-D2',
  productVersion: '5.8.0.1',
  danteVersion: '4.2.3.1',
  firmwareVersion: '5.8.0.1',
  switchMode: 'Redundant',
  sampleRate: 48000,
  encoding: 'PCM24',
  latencyMs: 1.0,
  maxTxFlows: 32,
  maxRxFlows: 32,
  txChannels: [
    { id: 1, label: 'Kick-In', signalDb: -12 },
    { id: 2, label: 'Snare-Top', signalDb: -15 },
    { id: 3, label: 'Bass-DI', signalDb: -18 },
    { id: 4, label: 'Vocal-L', signalDb: -14 },
  ],
  rxChannels: [],
  subscriptions: [],
  multicastFlows: [
    {
      id: 'mc-test-1',
      address: '239.69.10.1',
      port: 4321,
      channelIds: [1, 2, 3, 4],
      createdAt: '2026-12-23T00:00:00.000Z',
      isAes67: true,
    },
  ],
  primaryNet: {
    mode: 'Static',
    ip: '192.168.10.11',
    subnetMask: '255.255.255.0',
    gateway: '192.168.10.1',
    mac: '00:A0:DE:8B:12:01',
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
    ip: '192.168.20.11',
    subnetMask: '255.255.255.0',
    gateway: '',
    mac: '00:A0:DE:8B:12:02',
    linkUp: false,
    linkSpeedMbps: 0,
    duplex: 'None',
    rxErrors: 0,
    txErrors: 0,
    crcErrors: 0,
    droppedPackets: 0,
  },
  clock: {
    preferredLeader: true,
    syncToExternal: false,
    domain: 0,
    ptpVersion: 'PTPv2',
    priority1: 128,
    priority2: 128,
    offsetUs: 0.04,
    jitterUs: 0.01,
    frequencyOffsetPpm: 0.1,
    grandmasterChanges: 0,
  },
  aes67: {
    supported: true,
    enabled: true,
    prefix: '239.69',
    sapIntervalSec: 30,
  },
  security: {
    locked: false,
    pin: '0000',
  },
  identifying: false,
  uptimeHours: 12,
  temperatureC: 36,
  latencyHistogram: [80, 15, 5, 0, 0, 0],
};

test('ARC AddSubscription packet encodes and decodes round-trip accurately', () => {
  const bytes = encodeArcSubscriptionPacket(42, 7, 'Kick-In', 'Stagebox-Rio3224');
  const decoded = decodeArcPacket(bytes);

  assert.equal(decoded.header, '27ff');
  assert.equal(decoded.sequenceId, 42);
  assert.equal(decoded.opcode, DanteArcOpcode.AddSubscription);
  assert.equal(decoded.opcodeName, 'ADD_SUBSCRIPTION');
  assert.equal(decoded.summary, 'ADD_SUBSCRIPTION Rx#7 ← Kick-In@Stagebox-Rio3224');
});

test('ARC ClearSubscription, GetDeviceName, SetDeviceName, and SetTxChannelName decode cleanly', () => {
  const clr = decodeArcPacket(encodeArcClearSubscriptionPacket(5, 3));
  assert.equal(clr.summary, 'CLEAR_SUBSCRIPTION Rx#3');

  const getName = decodeArcPacket(encodeArcGetDeviceNamePacket(10));
  assert.equal(getName.opcodeName, 'GET_DEVICE_NAME');

  const setName = decodeArcPacket(encodeArcSetDeviceNamePacket(11, 'FOH-Backup'));
  assert.equal(setName.summary, 'SET_DEVICE_NAME "FOH-Backup"');

  const setCh = decodeArcPacket(encodeArcSetTxChannelNamePacket(12, 2, 'Snare-Bot'));
  assert.equal(setCh.summary, 'SET_TX_CHANNEL_NAME Ch#2 = "Snare-Bot"');
});

test('formatHexDump outputs offset, hex bytes, and printable ASCII', () => {
  const bytes = encodeArcGetDeviceNamePacket(1);
  const dump = formatHexDump(bytes);
  assert.ok(dump.startsWith('0000  27 ff'));
  assert.ok(dump.includes('|'));
});

test('generateAes67Sdp emits valid RFC-4566 / IEEE1588-2008 SDP description', () => {
  const dev = TEST_DEVICE;
  const flow = dev.multicastFlows[0];
  const sdp = generateAes67Sdp(dev, flow, dev.primaryNet.mac);

  assert.ok(sdp.includes('v=0'));
  assert.ok(sdp.includes(`c=IN IP4 ${flow.address}/32`));
  assert.ok(sdp.includes(`m=audio ${flow.port} RTP/AVP 96`));
  assert.ok(sdp.includes('a=rtpmap:96 L24/48000/4'));
  assert.ok(sdp.includes('a=ts-refclk:ptp=IEEE1588-2008:00-A0-DE-FF-FE-8B-12-01:0'));
});

test('isAllowedDanteTargetIp and isValidDanteLabel enforce strict LAN and RFC rules', () => {
  assert.equal(isAllowedDanteTargetIp('192.168.10.20'), true);
  assert.equal(isAllowedDanteTargetIp('10.0.1.5'), true);
  assert.equal(isAllowedDanteTargetIp('172.16.4.8'), true);
  assert.equal(isAllowedDanteTargetIp('169.254.12.34'), true);
  assert.equal(isAllowedDanteTargetIp('127.0.0.1'), true);

  assert.equal(isAllowedDanteTargetIp('169.254.169.254'), false);
  assert.equal(isAllowedDanteTargetIp('239.69.10.1'), false);
  assert.equal(isAllowedDanteTargetIp('255.255.255.255'), false);
  assert.equal(isAllowedDanteTargetIp('0.0.0.0'), false);
  assert.equal(isAllowedDanteTargetIp('8.8.8.8'), false);
  assert.equal(isAllowedDanteTargetIp('not-an-ip'), false);

  assert.equal(isValidDanteLabel('Kick-In'), true);
  assert.equal(isValidDanteLabel('Ch@Bad'), false);
  assert.equal(isValidDanteLabel(''), false);
  assert.equal(isValidDanteLabel('A'.repeat(32)), false);
});

test('ARC SetRxChannelName and SetSampleRate encode and decode cleanly', () => {
  const rx = decodeArcPacket(encodeArcSetRxChannelNamePacket(21, 4, 'Main-L'));
  assert.equal(rx.opcodeName, 'SET_RX_CHANNEL_NAME');
  assert.equal(rx.summary, 'SET_RX_CHANNEL_NAME Ch#4 = "Main-L"');

  const sr = decodeArcPacket(encodeArcSetSampleRatePacket(22, 96000));
  assert.equal(sr.opcodeName, 'SET_SAMPLE_RATE');
  assert.equal(sr.summary, 'SET_SAMPLE_RATE 96000 Hz');
});

test('ARC channel count, Tx list, and Rx subscription replies decode accurately', () => {
  const countBuf = new Uint8Array(14);
  const cView = new DataView(countBuf.buffer);
  countBuf[0] = 0x27;
  countBuf[1] = 0xff;
  cView.setUint16(2, 14, false);
  cView.setUint16(4, 1, false);
  cView.setUint16(6, 0x1000, false);
  cView.setUint16(8, 0x0000, false);
  cView.setUint16(10, 32, false);
  cView.setUint16(12, 16, false);
  assert.deepEqual(decodeArcChannelCountReply(countBuf), { txCount: 32, rxCount: 16 });

  // Tx reply with 1 channel: "Kick-In" at offset 16
  const txStr = new TextEncoder().encode('Kick-In\0');
  const txBuf = new Uint8Array(16 + txStr.length);
  const tView = new DataView(txBuf.buffer);
  txBuf[0] = 0x27;
  txBuf[1] = 0xff;
  tView.setUint16(2, txBuf.length, false);
  tView.setUint16(6, 0x2000, false);
  tView.setUint16(10, 1, false);
  tView.setUint16(12, 3, false); // channel id = 3
  tView.setUint16(14, 16, false); // label offset
  txBuf.set(txStr, 16);
  assert.deepEqual(decodeArcTxChannelsReply(txBuf), [{ id: 3, label: 'Kick-In' }]);

  // Rx reply with 1 channel subscribed to Snare@Rio3224
  const rxLbl = new TextEncoder().encode('Ch-01\0');
  const subCh = new TextEncoder().encode('Snare\0');
  const subDev = new TextEncoder().encode('Rio3224\0');
  const base = 20;
  const rxBuf = new Uint8Array(base + rxLbl.length + subCh.length + subDev.length);
  const rView = new DataView(rxBuf.buffer);
  rxBuf[0] = 0x27;
  rxBuf[1] = 0xff;
  rView.setUint16(2, rxBuf.length, false);
  rView.setUint16(6, 0x3000, false);
  rView.setUint16(10, 1, false);
  rView.setUint16(12, 1, false); // Rx channel id = 1
  rView.setUint16(14, base, false);
  rView.setUint16(16, base + rxLbl.length, false);
  rView.setUint16(18, base + rxLbl.length + subCh.length, false);
  rxBuf.set(rxLbl, base);
  rxBuf.set(subCh, base + rxLbl.length);
  rxBuf.set(subDev, base + rxLbl.length + subCh.length);
  assert.deepEqual(decodeArcRxChannelsReply(rxBuf), [
    { id: 1, label: 'Ch-01', txChannelLabel: 'Snare', txDeviceName: 'Rio3224' },
  ]);
});

test('parseAvahiBrowseOutput extracts resolved IPv4 records and TXT metadata', () => {
  const sample = [
    '+;eth0;IPv4;Rio3224;_netaudio-arc._udp;local',
    '=;eth0;IPv4;Stagebox\\032A;_netaudio-arc._udp;local;stagebox-a.local;192.168.10.21;4440;"rate=48000" "mf=Yamaha" "model=Rio3224-D2" "router_vers=5.8.0"',
    '=;eth0;IPv6;Stagebox\\032A;_netaudio-arc._udp;local;stagebox-a.local;fe80::1;4440;"rate=48000"',
  ].join('\n');

  const parsed = parseAvahiBrowseOutput(sample);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].instanceName, 'Stagebox A');
  assert.equal(parsed[0].ip, '192.168.10.21');
  assert.equal(parsed[0].port, 4440);
  assert.equal(parsed[0].txt.rate, '48000');
  assert.equal(parsed[0].txt.mf, 'Yamaha');
});

test('parseMdnsResponseBytes decodes PTR, SRV, TXT, and A records with compression', () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  const parts: number[] = [];
  const pushU16 = (v: number) => parts.push((v >> 8) & 0xff, v & 0xff);
  const pushU32 = (v: number) => parts.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
  const pushName = (labels: string[]) => {
    for (const l of labels) {
      const b = enc(l);
      parts.push(b.length, ...b);
    }
    parts.push(0);
  };

  // Header: 0 questions, 4 answers
  pushU16(0);
  pushU16(0x8400);
  pushU16(0);
  pushU16(4);
  pushU16(0);
  pushU16(0);

  // RR1: PTR _netaudio-arc._udp.local -> FOH._netaudio-arc._udp.local
  pushName(['_netaudio-arc', '_udp', 'local']);
  pushU16(12);
  pushU16(1);
  pushU32(120);
  const ptrStart = parts.length;
  pushU16(0); // placeholder
  const instOffset = parts.length;
  pushName(['FOH', '_netaudio-arc', '_udp', 'local']);
  const ptrLen = parts.length - instOffset;
  parts[ptrStart] = (ptrLen >> 8) & 0xff;
  parts[ptrStart + 1] = ptrLen & 0xff;

  // RR2: SRV (compressed name -> instOffset) -> foh.local:4440
  parts.push(0xc0, instOffset);
  pushU16(33);
  pushU16(1);
  pushU32(120);
  const srvLenPos = parts.length;
  pushU16(0);
  const srvRdata = parts.length;
  pushU16(0);
  pushU16(0);
  pushU16(4440);
  const hostOffset = parts.length;
  pushName(['foh', 'local']);
  const srvLen = parts.length - srvRdata;
  parts[srvLenPos] = (srvLen >> 8) & 0xff;
  parts[srvLenPos + 1] = srvLen & 0xff;

  // RR3: TXT (compressed name -> instOffset)
  parts.push(0xc0, instOffset);
  pushU16(16);
  pushU16(1);
  pushU32(120);
  const txt1 = enc('rate=96000');
  const txt2 = enc('mf=Allen&Heath');
  pushU16(txt1.length + 1 + txt2.length + 1);
  parts.push(txt1.length, ...txt1, txt2.length, ...txt2);

  // RR4: A (compressed host -> hostOffset) -> 192.168.10.55
  parts.push(0xc0, hostOffset);
  pushU16(1);
  pushU16(1);
  pushU32(120);
  pushU16(4);
  parts.push(192, 168, 10, 55);

  const parsed = parseMdnsResponseBytes(new Uint8Array(parts));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].instanceName, 'FOH');
  assert.equal(parsed[0].ip, '192.168.10.55');
  assert.equal(parsed[0].port, 4440);
  assert.equal(parsed[0].txt.rate, '96000');
  assert.equal(parsed[0].txt.mf, 'Allen&Heath');
});

test('ARC config/clock/network/multicast/identify/lock opcodes and validators behave strictly', () => {
  assert.equal(isAllowedMulticastIpv4('239.69.10.1'), true);
  assert.equal(isAllowedMulticastIpv4('192.168.10.1'), false);
  assert.equal(isAllowedAes67Prefix('239.69'), true);
  assert.equal(isAllowedAes67Prefix('238.10'), false);
  assert.equal(isValidPin('1234'), true);
  assert.equal(isValidPin('12a4'), false);

  assert.equal(decodeArcPacket(encodeArcSetEncoding(1, 'PCM32')).opcodeName, 'SET_ENCODING');
  assert.equal(decodeArcPacket(encodeArcSetLatency(2, 0.25)).opcodeName, 'SET_LATENCY');
  assert.equal(decodeArcPacket(encodeArcSetClockConfig(3, true, false, 0, 128)).opcodeName, 'SET_CLOCK_CONFIG');
  assert.equal(decodeArcPacket(encodeArcSetAes67Config(4, true, '239.69')).opcodeName, 'SET_AES67_CONFIG');
  assert.equal(decodeArcPacket(encodeArcAddMulticastFlow(5, '239.69.1.1', 4321, [1, 2, 3, 4], true)).opcodeName, 'ADD_MULTICAST_FLOW');
  assert.equal(decodeArcPacket(encodeArcSetNetworkConfig(6, 'primary', false, '192.168.10.20', '255.255.255.0', '192.168.10.1')).opcodeName, 'SET_NETWORK_CONFIG');
  assert.equal(decodeArcPacket(encodeArcSetSwitchMode(7, 'Redundant')).opcodeName, 'SET_SWITCH_MODE');
  assert.equal(decodeArcPacket(encodeArcSetIdentify(8, true)).opcodeName, 'SET_IDENTIFY');
  assert.equal(decodeArcPacket(encodeArcSetDeviceLock(9, true, '4321')).opcodeName, 'SET_DEVICE_LOCK');
});

test('ConMon telemetry request and reply round-trip accurately', () => {
  const req = encodeConMonTelemetryRequest(7);
  assert.equal(req.length, 8);
  assert.equal(req[0], 0xff);
  assert.equal(req[1], 0xff);

  const sample = {
    temperatureC: 41.2,
    uptimeHours: 12.5,
    offsetUs: -0.145,
    jitterUs: 0.032,
    frequencyOffsetPpm: 0.25,
    primaryLinkUp: true,
    secondaryLinkUp: true,
    primarySpeedMbps: 1000 as const,
    secondarySpeedMbps: 1000 as const,
    rxErrors: 1,
    txErrors: 0,
    crcErrors: 2,
    droppedPackets: 3,
    latencyHistogram: [80, 12, 5, 2, 1, 0] as [number, number, number, number, number, number],
    txLevelsDb: [-12, -18, -24, -60],
    rxLevelsDb: [-15, -36],
  };

  const reply = encodeConMonTelemetryReply(7, sample);
  const decoded = decodeConMonTelemetryReply(reply);
  assert.deepEqual(decoded, sample);
});
