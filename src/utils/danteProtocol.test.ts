import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DanteArcOpcode,
  decodeArcPacket,
  encodeArcClearSubscriptionPacket,
  encodeArcGetDeviceNamePacket,
  encodeArcSetDeviceNamePacket,
  encodeArcSetTxChannelNamePacket,
  encodeArcSubscriptionPacket,
  formatHexDump,
  generateAes67Sdp,
} from './danteProtocol';
import { INITIAL_DEVICES } from '../data/seedNetwork';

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
  const dev = INITIAL_DEVICES[0];
  const flow = dev.multicastFlows[0];
  const sdp = generateAes67Sdp(dev, flow, dev.primaryNet.mac);

  assert.ok(sdp.includes('v=0'));
  assert.ok(sdp.includes(`c=IN IP4 ${flow.address}/32`));
  assert.ok(sdp.includes(`m=audio ${flow.port} RTP/AVP 96`));
  assert.ok(sdp.includes('a=rtpmap:96 L24/48000/4'));
  assert.ok(sdp.includes('a=ts-refclk:ptp=IEEE1588-2008:00-A0-DE-FF-FE-8B-12-01:0'));
});
