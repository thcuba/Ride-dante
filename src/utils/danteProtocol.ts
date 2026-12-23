import type { DanteDevice, MulticastFlow } from '../types/dante';
import {
  encodeArcAddMulticastFlow,
  encodeArcAddSubscription,
  encodeArcClearSubscription,
  encodeArcDeleteMulticastFlow,
  encodeArcGetDeviceName,
  encodeArcSetAes67Config,
  encodeArcSetClockConfig,
  encodeArcSetDeviceLock,
  encodeArcSetDeviceName,
  encodeArcSetEncoding,
  encodeArcSetIdentify,
  encodeArcSetLatency,
  encodeArcSetNetworkConfig,
  encodeArcSetRxChannelName,
  encodeArcSetSampleRate,
  encodeArcSetSwitchMode,
  encodeArcSetTxChannelName,
  formatWireHexDump,
} from './danteWire.ts';

/**
 * Dante ARC (Audio Routing & Control) standard opcodes (UDP port 4440).
 * Community-documented wire format for unmanaged Dante networks.
 */
export enum DanteArcOpcode {
  GetChannelCount = 0x1000,
  GetDeviceInfo = 0x1001,
  GetDeviceName = 0x1002,
  SetDeviceName = 0x1003,
  SetSampleRate = 0x1004,
  SetEncoding = 0x1005,
  SetLatency = 0x1100,
  SetClockConfig = 0x1200,
  SetAes67Config = 0x1210,
  SetNetworkConfig = 0x1300,
  SetSwitchMode = 0x1304,
  SetIdentify = 0x1400,
  SetDeviceLock = 0x1410,
  GetTxChannelInfo = 0x2000,
  SetTxChannelName = 0x2010,
  AddMulticastFlow = 0x2200,
  DeleteMulticastFlow = 0x2204,
  GetRxChannelInfo = 0x3000,
  SetRxChannelName = 0x3001,
  AddSubscription = 0x3010,
  ClearSubscription = 0x3014,
}

export interface DecodedArcPacket {
  header: string; // "27ff"
  length: number;
  sequenceId: number;
  opcode: number;
  opcodeName: string;
  reserved: number;
  payloadHex: string;
  summary: string;
}

export interface CapturedProtocolPacket {
  id: string;
  timestamp: string;
  direction: 'TX' | 'RX';
  protocol: 'ARC' | 'ConMon' | 'mDNS' | 'SAP/SDP';
  port: number;
  target: string;
  opcodeName: string;
  length: number;
  summary: string;
  hexDump: string;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function readAsciiZ(bytes: Uint8Array, offset: number): string {
  let end = offset;
  while (end < bytes.length && bytes[end] !== 0) end++;
  return new TextDecoder().decode(bytes.slice(offset, end));
}

function getOpcodeName(opcode: number): string {
  switch (opcode) {
    case DanteArcOpcode.GetChannelCount:
      return 'GET_CHANNEL_COUNT';
    case DanteArcOpcode.GetDeviceInfo:
      return 'GET_DEVICE_INFO';
    case DanteArcOpcode.GetDeviceName:
      return 'GET_DEVICE_NAME';
    case DanteArcOpcode.SetDeviceName:
      return 'SET_DEVICE_NAME';
    case DanteArcOpcode.GetTxChannelInfo:
      return 'GET_TX_CHANNELS';
    case DanteArcOpcode.SetTxChannelName:
      return 'SET_TX_CHANNEL_NAME';
    case DanteArcOpcode.GetRxChannelInfo:
      return 'GET_RX_CHANNELS';
    case DanteArcOpcode.SetRxChannelName:
      return 'SET_RX_CHANNEL_NAME';
    case DanteArcOpcode.AddSubscription:
      return 'ADD_SUBSCRIPTION';
    case DanteArcOpcode.ClearSubscription:
      return 'CLEAR_SUBSCRIPTION';
    case DanteArcOpcode.SetSampleRate:
      return 'SET_SAMPLE_RATE';
    case DanteArcOpcode.SetEncoding:
      return 'SET_ENCODING';
    case DanteArcOpcode.SetLatency:
      return 'SET_LATENCY';
    case DanteArcOpcode.SetClockConfig:
      return 'SET_CLOCK_CONFIG';
    case DanteArcOpcode.SetAes67Config:
      return 'SET_AES67_CONFIG';
    case DanteArcOpcode.SetNetworkConfig:
      return 'SET_NETWORK_CONFIG';
    case DanteArcOpcode.SetSwitchMode:
      return 'SET_SWITCH_MODE';
    case DanteArcOpcode.SetIdentify:
      return 'SET_IDENTIFY';
    case DanteArcOpcode.SetDeviceLock:
      return 'SET_DEVICE_LOCK';
    case DanteArcOpcode.AddMulticastFlow:
      return 'ADD_MULTICAST_FLOW';
    case DanteArcOpcode.DeleteMulticastFlow:
      return 'DELETE_MULTICAST_FLOW';
    default:
      return `OPCODE_0x${opcode.toString(16).padStart(4, '0').toUpperCase()}`;
  }
}

/**
 * Formats a byte array into a Wireshark-style canonical hex + ASCII dump.
 */
export function formatHexDump(bytes: Uint8Array): string {
  return formatWireHexDump(bytes, 256);
}

/**
 * Builds a Dante ARC binary frame (header 0x27 0xFF, length, sequence, opcode, reserved, payload).
 */
export function buildArcPacket(
  opcode: DanteArcOpcode,
  sequenceId: number,
  payload: Uint8Array = new Uint8Array(0)
): Uint8Array {
  const totalLen = 8 + payload.length;
  const buf = new Uint8Array(totalLen);
  const view = new DataView(buf.buffer);
  buf[0] = 0x27;
  buf[1] = 0xff;
  view.setUint16(2, totalLen, false);
  view.setUint16(4, sequenceId & 0xffff, false);
  view.setUint16(6, opcode & 0xffff, false);
  buf.set(payload, 8);
  return buf;
}

export function encodeArcSubscriptionPacket(
  sequenceId: number,
  rxChannelId: number,
  txChannelLabel: string,
  txDeviceName: string
): Uint8Array {
  return encodeArcAddSubscription(sequenceId, rxChannelId, txChannelLabel, txDeviceName);
}

export function encodeArcClearSubscriptionPacket(
  sequenceId: number,
  rxChannelId: number
): Uint8Array {
  return encodeArcClearSubscription(sequenceId, rxChannelId);
}

export function encodeArcGetDeviceNamePacket(sequenceId: number): Uint8Array {
  return encodeArcGetDeviceName(sequenceId);
}

export function encodeArcSetDeviceNamePacket(sequenceId: number, newName: string): Uint8Array {
  return encodeArcSetDeviceName(sequenceId, newName);
}

export function encodeArcSetTxChannelNamePacket(
  sequenceId: number,
  channelId: number,
  newLabel: string
): Uint8Array {
  return encodeArcSetTxChannelName(sequenceId, channelId, newLabel);
}

export function encodeArcSetRxChannelNamePacket(
  sequenceId: number,
  channelId: number,
  newLabel: string
): Uint8Array {
  return encodeArcSetRxChannelName(sequenceId, channelId, newLabel);
}

export function encodeArcSetSampleRatePacket(
  sequenceId: number,
  sampleRate: number
): Uint8Array {
  return encodeArcSetSampleRate(sequenceId, sampleRate);
}

export {
  encodeArcAddMulticastFlow,
  encodeArcDeleteMulticastFlow,
  encodeArcSetAes67Config,
  encodeArcSetClockConfig,
  encodeArcSetDeviceLock,
  encodeArcSetEncoding,
  encodeArcSetIdentify,
  encodeArcSetLatency,
  encodeArcSetNetworkConfig,
  encodeArcSetSwitchMode,
};

/**
 * Decodes a binary Dante ARC packet back into structured fields.
 */
export function decodeArcPacket(bytes: Uint8Array): DecodedArcPacket {
  if (bytes.length < 8) {
    throw new Error('Pacchetto ARC troppo corto (minimo 8 byte).');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header = bytesToHex(bytes.slice(0, 2));
  const length = view.getUint16(2, false);
  const sequenceId = view.getUint16(4, false);
  const opcode = view.getUint16(6, false);
  const payload = bytes.slice(8);
  const opcodeName = getOpcodeName(opcode);

  let summary = `${opcodeName} (seq ${sequenceId}, ${length} byte)`;
  if (opcode === DanteArcOpcode.AddSubscription && payload.length >= 8) {
    const pView = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const rxCh = pView.getUint16(2, false);
    const chOff = pView.getUint16(4, false);
    const devOff = pView.getUint16(6, false);
    if (chOff < bytes.length && devOff < bytes.length) {
      const chName = readAsciiZ(bytes, chOff);
      const devName = readAsciiZ(bytes, devOff);
      summary = `ADD_SUBSCRIPTION Rx#${rxCh} ← ${chName}@${devName}`;
    }
  } else if (opcode === DanteArcOpcode.ClearSubscription && payload.length >= 4) {
    const pView = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const rxCh = pView.getUint16(2, false);
    summary = `CLEAR_SUBSCRIPTION Rx#${rxCh}`;
  } else if (opcode === DanteArcOpcode.SetDeviceName && payload.length > 2) {
    summary = `SET_DEVICE_NAME "${readAsciiZ(payload, 2)}"`;
  } else if (opcode === DanteArcOpcode.GetDeviceName && payload.length > 2) {
    const name = readAsciiZ(payload, 2);
    if (name) summary = `DEVICE_NAME "${name}"`;
  } else if (opcode === DanteArcOpcode.SetTxChannelName && payload.length > 4) {
    const pView = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const chId = pView.getUint16(2, false);
    summary = `SET_TX_CHANNEL_NAME Ch#${chId} = "${readAsciiZ(payload, 4)}"`;
  } else if (opcode === DanteArcOpcode.SetRxChannelName && payload.length > 4) {
    const pView = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const chId = pView.getUint16(2, false);
    summary = `SET_RX_CHANNEL_NAME Ch#${chId} = "${readAsciiZ(payload, 4)}"`;
  } else if (opcode === DanteArcOpcode.SetSampleRate && payload.length >= 8) {
    const pView = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const sr = pView.getUint32(4, false);
    summary = `SET_SAMPLE_RATE ${sr} Hz`;
  }

  return {
    header,
    length,
    sequenceId,
    opcode,
    opcodeName,
    reserved: 0,
    payloadHex: bytesToHex(payload),
    summary,
  };
}

/**
 * Generates an RFC-4566 / AES67 compliant SDP description for a Dante/AES67 multicast flow.
 * Compatible directly with PipeWire (libpipewire-module-rtp-sink/source) and aes67-linux-daemon.
 */
export function generateAes67Sdp(
  device: DanteDevice,
  flow: MulticastFlow,
  grandmasterMac?: string
): string {
  const gmId = (grandmasterMac || device.primaryNet.mac)
    .toUpperCase()
    .replaceAll(':', '-');
  const macParts = gmId.split('-');
  // IEEE EUI-64 clock identity formatted as AA-BB-CC-FF-FE-DD-EE-FF
  const eui64 =
    macParts.length === 6
      ? `${macParts[0]}-${macParts[1]}-${macParts[2]}-FF-FE-${macParts[3]}-${macParts[4]}-${macParts[5]}`
      : '00-1D-C1-FF-FE-00-00-01';

  const encoding = device.encoding === 'PCM16' ? 'L16' : device.encoding === 'PCM32' ? 'L32' : 'L24';
  const chCount = Math.max(1, flow.channelIds.length);
  const channelLabels = flow.channelIds
    .map((id) => device.txChannels.find((c) => c.id === id)?.label ?? `Ch-${id}`)
    .join(', ');
  const sessionId = Math.floor(Date.parse(flow.createdAt || '2026-01-01T00:00:00Z') / 1000) || 1700000000;

  return [
    'v=0',
    `o=- ${sessionId} ${sessionId} IN IP4 ${device.primaryNet.ip}`,
    `s=${device.name} : ${flow.id} (${channelLabels})`,
    `c=IN IP4 ${flow.address}/32`,
    't=0 0',
    `a=clock-domain:PTPv2 ${device.clock.domain}`,
    `m=audio ${flow.port} RTP/AVP 96`,
    `a=rtpmap:96 ${encoding}/${device.sampleRate}/${chCount}`,
    'a=sync-time:0',
    'a=framecount:48',
    'a=ptime:1',
    `a=ts-refclk:ptp=IEEE1588-2008:${eui64}:${device.clock.domain}`,
    'a=mediaclk:direct=0',
  ].join('\r\n');
}

/**
 * Helper to create a captured packet log entry from a raw ARC frame.
 */
export function createArcLogEntry(
  bytes: Uint8Array,
  target: string,
  direction: 'TX' | 'RX' = 'TX'
): CapturedProtocolPacket {
  const decoded = decodeArcPacket(bytes);
  return {
    id: `pkt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    direction,
    protocol: 'ARC',
    port: 4440,
    target,
    opcodeName: decoded.opcodeName,
    length: bytes.length,
    summary: decoded.summary,
    hexDump: formatHexDump(bytes),
  };
}
