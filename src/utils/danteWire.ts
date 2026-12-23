/**
 * Pure, dependency-free Dante ARC (UDP 4440) and mDNS/Avahi wire-format helpers.
 * Safe to share directly between Node.js backend (server.ts), browser UI, and node:test.
 */

export const ARC_OPCODES = {
  GET_CHANNEL_COUNT: 0x1000,
  GET_DEVICE_INFO: 0x1001,
  GET_DEVICE_NAME: 0x1002,
  SET_DEVICE_NAME: 0x1003,
  SET_SAMPLE_RATE: 0x1004,
  SET_ENCODING: 0x1005,
  SET_LATENCY: 0x1100,
  SET_CLOCK_CONFIG: 0x1200,
  SET_AES67_CONFIG: 0x1210,
  SET_NETWORK_CONFIG: 0x1300,
  SET_SWITCH_MODE: 0x1304,
  SET_IDENTIFY: 0x1400,
  SET_DEVICE_LOCK: 0x1410,
  GET_TX_CHANNELS: 0x2000,
  SET_TX_CHANNEL_NAME: 0x2010,
  ADD_MULTICAST_FLOW: 0x2200,
  DELETE_MULTICAST_FLOW: 0x2204,
  GET_RX_CHANNELS: 0x3000,
  SET_RX_CHANNEL_NAME: 0x3001,
  ADD_SUBSCRIPTION: 0x3010,
  CLEAR_SUBSCRIPTION: 0x3014,
} as const;

export const CONMON_HEADER = 0xffff;
export const CONMON_TELEMETRY_OPCODE = 0x0010;

export const ALLOWED_SAMPLE_RATES = [44100, 48000, 88200, 96000, 176400, 192000] as const;
export const ALLOWED_LATENCIES_MS = [0.15, 0.25, 0.5, 1.0, 2.0, 5.0] as const;
export const ALLOWED_ENCODINGS = ['PCM16', 'PCM24', 'PCM32'] as const;

export interface ConMonTelemetryData {
  temperatureC: number;
  uptimeHours: number;
  offsetUs: number;
  jitterUs: number;
  frequencyOffsetPpm: number;
  primaryLinkUp: boolean;
  secondaryLinkUp: boolean;
  primarySpeedMbps: 0 | 100 | 1000 | 10000;
  secondarySpeedMbps: 0 | 100 | 1000 | 10000;
  rxErrors: number;
  txErrors: number;
  crcErrors: number;
  droppedPackets: number;
  latencyHistogram: [number, number, number, number, number, number];
  txLevelsDb: number[];
  rxLevelsDb: number[];
}

export interface ArcHeader {
  valid: boolean;
  length: number;
  sequenceId: number;
  opcode: number;
  statusCode: number;
}

export interface DecodedChannelEntry {
  id: number;
  label: string;
}

export interface DecodedRxChannelEntry extends DecodedChannelEntry {
  txChannelLabel?: string;
  txDeviceName?: string;
}

export interface DiscoveredMdnsService {
  instanceName: string;
  service: string;
  interfaceName?: string;
  host?: string;
  ip?: string;
  port?: number;
  txt: Record<string, string>;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function isStrictIpv4(value: string): boolean {
  const parts = value.trim().split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const n = Number(part);
    return n >= 0 && n <= 255;
  });
}

/**
 * Validates that a UDP ARC target is a safe unicast LAN/link-local/loopback IPv4.
 * Explicitly blocks cloud metadata (169.254.169.254), multicast (224+), broadcast, and 0.0.0.0.
 */
export function isAllowedDanteTargetIp(value: string): boolean {
  const ip = value.trim();
  if (!isStrictIpv4(ip)) return false;
  const [a, b, c, d] = ip.split('.').map(Number);
  if (a === 0 || a >= 224) return false; // 0.x, multicast, reserved, broadcast
  if (a === 169 && b === 254 && c === 169 && d === 254) return false; // metadata endpoint
  // Allow RFC1918 private LANs, Dante Auto-IP link-local (169.254.x.x), and loopback (127.0.0.1)
  const isPrivate10 = a === 10;
  const isPrivate172 = a === 172 && b >= 16 && b <= 31;
  const isPrivate192 = a === 192 && b === 168;
  const isLinkLocal = a === 169 && b === 254;
  const isLoopback = a === 127 && b === 0 && c === 0 && d === 1;
  return isPrivate10 || isPrivate172 || isPrivate192 || isLinkLocal || isLoopback;
}

export function isValidDanteLabel(value: string): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 31) return false;
  if (trimmed.includes('@')) return false;
  return !/[\x00-\x1F\x7F]/.test(trimmed);
}

export function isAllowedMulticastIpv4(value: string): boolean {
  const ip = value.trim();
  if (!isStrictIpv4(ip)) return false;
  const [a] = ip.split('.').map(Number);
  return a === 239; // Administratively scoped AES67 / Dante multicast block 239.0.0.0/8
}

export function isAllowedAes67Prefix(value: string): boolean {
  if (typeof value !== 'string') return false;
  const match = /^239\.(\d{1,3})$/.exec(value.trim());
  if (!match) return false;
  const second = Number(match[1]);
  return second >= 0 && second <= 255;
}

export function isValidPin(value: string): boolean {
  return typeof value === 'string' && /^\d{4}$/.test(value);
}

function ipToBytes(ip: string): [number, number, number, number] {
  const parts = ip.trim().split('.').map(Number);
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0, parts[3] || 0];
}

export function formatWireHexDump(bytes: Uint8Array, maxBytes = 256): string {
  const limit = Math.min(bytes.length, maxBytes);
  const lines: string[] = [];
  for (let i = 0; i < limit; i += 16) {
    const slice = bytes.subarray(i, Math.min(i + 16, limit));
    const offset = i.toString(16).padStart(4, '0');
    const hexParts: string[] = [];
    for (let j = 0; j < 16; j++) {
      hexParts.push(j < slice.length ? slice[j].toString(16).padStart(2, '0') : '  ');
      if (j === 7) hexParts.push('');
    }
    const ascii = Array.from(slice, (b) =>
      b >= 32 && b <= 126 ? String.fromCharCode(b) : '.'
    ).join('');
    lines.push(`${offset}  ${hexParts.join(' ')}  |${ascii}|`);
  }
  return lines.join('\n');
}

function readNullTerminated(bytes: Uint8Array, offset: number): string {
  if (offset < 0 || offset >= bytes.length) return '';
  let end = offset;
  while (end < bytes.length && bytes[end] !== 0) end++;
  const raw = textDecoder.decode(bytes.subarray(offset, end));
  return raw.replace(/[\x00-\x1F\x7F]/g, '').trim();
}

function buildArcFrame(
  opcode: number,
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

export function encodeArcGetChannelCount(sequenceId: number): Uint8Array {
  return buildArcFrame(ARC_OPCODES.GET_CHANNEL_COUNT, sequenceId, new Uint8Array([0x00, 0x00]));
}

export function encodeArcGetDeviceName(sequenceId: number): Uint8Array {
  return buildArcFrame(ARC_OPCODES.GET_DEVICE_NAME, sequenceId, new Uint8Array([0x00, 0x00]));
}

export function encodeArcSetDeviceName(sequenceId: number, newName: string): Uint8Array {
  const nameBytes = textEncoder.encode(newName);
  const payload = new Uint8Array(nameBytes.length + 3);
  payload[0] = 0x00;
  payload[1] = 0x00;
  payload.set(nameBytes, 2);
  payload[payload.length - 1] = 0x00;
  return buildArcFrame(ARC_OPCODES.SET_DEVICE_NAME, sequenceId, payload);
}

export function encodeArcSetSampleRate(sequenceId: number, sampleRate: number): Uint8Array {
  const payload = new Uint8Array(8);
  const view = new DataView(payload.buffer);
  view.setUint16(0, 0x0000, false);
  view.setUint16(2, 0x0001, false);
  view.setUint32(4, sampleRate >>> 0, false);
  return buildArcFrame(ARC_OPCODES.SET_SAMPLE_RATE, sequenceId, payload);
}

export function encodeArcGetTxChannels(sequenceId: number, startChannel = 1): Uint8Array {
  const payload = new Uint8Array(6);
  const view = new DataView(payload.buffer);
  view.setUint16(0, 0x0000, false);
  view.setUint16(2, 0x0001, false);
  view.setUint16(4, Math.max(1, startChannel) & 0xffff, false);
  return buildArcFrame(ARC_OPCODES.GET_TX_CHANNELS, sequenceId, payload);
}

export function encodeArcSetTxChannelName(
  sequenceId: number,
  channelId: number,
  newLabel: string
): Uint8Array {
  const lblBytes = textEncoder.encode(newLabel);
  const payload = new Uint8Array(4 + lblBytes.length + 1);
  const view = new DataView(payload.buffer);
  view.setUint16(0, 0x0001, false);
  view.setUint16(2, channelId & 0xffff, false);
  payload.set(lblBytes, 4);
  payload[payload.length - 1] = 0x00;
  return buildArcFrame(ARC_OPCODES.SET_TX_CHANNEL_NAME, sequenceId, payload);
}

export function encodeArcGetRxChannels(sequenceId: number, startChannel = 1): Uint8Array {
  const payload = new Uint8Array(6);
  const view = new DataView(payload.buffer);
  view.setUint16(0, 0x0000, false);
  view.setUint16(2, 0x0001, false);
  view.setUint16(4, Math.max(1, startChannel) & 0xffff, false);
  return buildArcFrame(ARC_OPCODES.GET_RX_CHANNELS, sequenceId, payload);
}

export function encodeArcSetRxChannelName(
  sequenceId: number,
  channelId: number,
  newLabel: string
): Uint8Array {
  const lblBytes = textEncoder.encode(newLabel);
  const payload = new Uint8Array(4 + lblBytes.length + 1);
  const view = new DataView(payload.buffer);
  view.setUint16(0, 0x0001, false);
  view.setUint16(2, channelId & 0xffff, false);
  payload.set(lblBytes, 4);
  payload[payload.length - 1] = 0x00;
  return buildArcFrame(ARC_OPCODES.SET_RX_CHANNEL_NAME, sequenceId, payload);
}

export function encodeArcAddSubscription(
  sequenceId: number,
  rxChannelId: number,
  txChannelLabel: string,
  txDeviceName: string
): Uint8Array {
  const chBytes = textEncoder.encode(txChannelLabel);
  const devBytes = textEncoder.encode(txDeviceName);
  const headerPayloadLen = 8;
  const chOffset = 8 + headerPayloadLen;
  const devOffset = chOffset + chBytes.length + 1;
  const payload = new Uint8Array(headerPayloadLen + chBytes.length + 1 + devBytes.length + 1);
  const view = new DataView(payload.buffer);
  view.setUint16(0, 0x0001, false);
  view.setUint16(2, rxChannelId & 0xffff, false);
  view.setUint16(4, chOffset, false);
  view.setUint16(6, devOffset, false);
  payload.set(chBytes, headerPayloadLen);
  payload[headerPayloadLen + chBytes.length] = 0x00;
  payload.set(devBytes, headerPayloadLen + chBytes.length + 1);
  payload[payload.length - 1] = 0x00;
  return buildArcFrame(ARC_OPCODES.ADD_SUBSCRIPTION, sequenceId, payload);
}

export function encodeArcClearSubscription(
  sequenceId: number,
  rxChannelId: number
): Uint8Array {
  const payload = new Uint8Array(4);
  const view = new DataView(payload.buffer);
  view.setUint16(0, 0x0001, false);
  view.setUint16(2, rxChannelId & 0xffff, false);
  return buildArcFrame(ARC_OPCODES.CLEAR_SUBSCRIPTION, sequenceId, payload);
}

export function encodeArcSetEncoding(sequenceId: number, encoding: 'PCM16' | 'PCM24' | 'PCM32'): Uint8Array {
  const bits = encoding === 'PCM16' ? 16 : encoding === 'PCM32' ? 32 : 24;
  const payload = new Uint8Array(8);
  const view = new DataView(payload.buffer);
  view.setUint16(0, 0x0000, false);
  view.setUint16(2, 0x0001, false);
  view.setUint32(4, bits, false);
  return buildArcFrame(ARC_OPCODES.SET_ENCODING, sequenceId, payload);
}

export function encodeArcSetLatency(sequenceId: number, latencyMs: number): Uint8Array {
  const latencyUs = Math.round(latencyMs * 1000);
  const payload = new Uint8Array(8);
  const view = new DataView(payload.buffer);
  view.setUint16(0, 0x0000, false);
  view.setUint16(2, 0x0001, false);
  view.setUint32(4, latencyUs >>> 0, false);
  return buildArcFrame(ARC_OPCODES.SET_LATENCY, sequenceId, payload);
}

export function encodeArcSetClockConfig(
  sequenceId: number,
  preferredLeader: boolean,
  syncToExternal: boolean,
  domain = 0,
  priority1 = 128
): Uint8Array {
  const payload = new Uint8Array(6);
  const flags = (preferredLeader ? 0x01 : 0x00) | (syncToExternal ? 0x02 : 0x00);
  payload[0] = 0x00;
  payload[1] = 0x00;
  payload[2] = flags;
  payload[3] = domain & 0x7f;
  payload[4] = priority1 & 0xff;
  payload[5] = 0x00;
  return buildArcFrame(ARC_OPCODES.SET_CLOCK_CONFIG, sequenceId, payload);
}

export function encodeArcSetAes67Config(
  sequenceId: number,
  enabled: boolean,
  prefix = '239.69'
): Uint8Array {
  const [, secondStr] = prefix.split('.');
  const second = Math.min(255, Math.max(0, Number(secondStr) || 69));
  const payload = new Uint8Array(6);
  payload[0] = 0x00;
  payload[1] = 0x00;
  payload[2] = enabled ? 0x01 : 0x00;
  payload[3] = 239;
  payload[4] = second;
  payload[5] = 0x00;
  return buildArcFrame(ARC_OPCODES.SET_AES67_CONFIG, sequenceId, payload);
}

export function encodeArcAddMulticastFlow(
  sequenceId: number,
  address: string,
  port: number,
  channelIds: number[],
  isAes67 = false
): Uint8Array {
  const clampedChannels = channelIds.slice(0, 8);
  const payload = new Uint8Array(10 + clampedChannels.length * 2);
  const view = new DataView(payload.buffer);
  view.setUint16(0, 0x0000, false);
  const [a, b, c, d] = ipToBytes(address);
  payload[2] = a;
  payload[3] = b;
  payload[4] = c;
  payload[5] = d;
  view.setUint16(6, port & 0xffff, false);
  payload[8] = isAes67 ? 0x01 : 0x00;
  payload[9] = clampedChannels.length;
  for (let i = 0; i < clampedChannels.length; i++) {
    view.setUint16(10 + i * 2, clampedChannels[i] & 0xffff, false);
  }
  return buildArcFrame(ARC_OPCODES.ADD_MULTICAST_FLOW, sequenceId, payload);
}

export function encodeArcDeleteMulticastFlow(sequenceId: number, address: string): Uint8Array {
  const payload = new Uint8Array(6);
  payload[0] = 0x00;
  payload[1] = 0x00;
  const [a, b, c, d] = ipToBytes(address);
  payload[2] = a;
  payload[3] = b;
  payload[4] = c;
  payload[5] = d;
  return buildArcFrame(ARC_OPCODES.DELETE_MULTICAST_FLOW, sequenceId, payload);
}

export function encodeArcSetNetworkConfig(
  sequenceId: number,
  iface: 'primary' | 'secondary',
  dhcp: boolean,
  ip: string,
  netmask: string,
  gateway: string
): Uint8Array {
  const payload = new Uint8Array(16);
  payload[0] = 0x00;
  payload[1] = 0x00;
  payload[2] = iface === 'secondary' ? 0x01 : 0x00;
  payload[3] = dhcp ? 0x01 : 0x00;
  const ipB = dhcp ? [0, 0, 0, 0] : ipToBytes(ip);
  const maskB = dhcp ? [0, 0, 0, 0] : ipToBytes(netmask);
  const gwB = dhcp || !gateway ? [0, 0, 0, 0] : ipToBytes(gateway);
  payload.set(ipB, 4);
  payload.set(maskB, 8);
  payload.set(gwB, 12);
  return buildArcFrame(ARC_OPCODES.SET_NETWORK_CONFIG, sequenceId, payload);
}

export function encodeArcSetSwitchMode(
  sequenceId: number,
  mode: 'Switched' | 'Redundant'
): Uint8Array {
  const payload = new Uint8Array(4);
  payload[2] = mode === 'Redundant' ? 0x01 : 0x00;
  return buildArcFrame(ARC_OPCODES.SET_SWITCH_MODE, sequenceId, payload);
}

export function encodeArcSetIdentify(sequenceId: number, enabled: boolean): Uint8Array {
  const payload = new Uint8Array(4);
  payload[2] = enabled ? 0x01 : 0x00;
  return buildArcFrame(ARC_OPCODES.SET_IDENTIFY, sequenceId, payload);
}

export function encodeArcSetDeviceLock(
  sequenceId: number,
  locked: boolean,
  pin: string
): Uint8Array {
  const pinBytes = textEncoder.encode(pin.slice(0, 4).padEnd(4, '0'));
  const payload = new Uint8Array(8);
  payload[2] = locked ? 0x01 : 0x00;
  payload.set(pinBytes, 4);
  return buildArcFrame(ARC_OPCODES.SET_DEVICE_LOCK, sequenceId, payload);
}

/**
 * ConMon (UDP 8700) binary telemetry frame builder/decoder.
 * Header: [0xFF, 0xFF, length(2B), seq(2B), opcode(2B)].
 */
export function encodeConMonTelemetryRequest(sequenceId: number): Uint8Array {
  const buf = new Uint8Array(8);
  const view = new DataView(buf.buffer);
  view.setUint16(0, CONMON_HEADER, false);
  view.setUint16(2, 8, false);
  view.setUint16(4, sequenceId & 0xffff, false);
  view.setUint16(6, CONMON_TELEMETRY_OPCODE, false);
  return buf;
}

function encodeSpeedCode(speed: 0 | 100 | 1000 | 10000): number {
  if (speed === 10000) return 3;
  if (speed === 1000) return 2;
  if (speed === 100) return 1;
  return 0;
}

function decodeSpeedCode(code: number): 0 | 100 | 1000 | 10000 {
  if (code === 3) return 10000;
  if (code === 2) return 1000;
  if (code === 1) return 100;
  return 0;
}

export function encodeConMonTelemetryReply(
  sequenceId: number,
  data: ConMonTelemetryData
): Uint8Array {
  const txCount = Math.min(64, data.txLevelsDb.length);
  const rxCount = Math.min(64, data.rxLevelsDb.length);
  // 8B header + 2B status + 44B fixed metrics + 12B histogram + 2B counts + tx/rx int8 dB arrays
  const totalLen = 8 + 2 + 44 + 12 + 2 + txCount + rxCount;
  const buf = new Uint8Array(totalLen);
  const view = new DataView(buf.buffer);
  view.setUint16(0, CONMON_HEADER, false);
  view.setUint16(2, totalLen, false);
  view.setUint16(4, sequenceId & 0xffff, false);
  view.setUint16(6, CONMON_TELEMETRY_OPCODE, false);
  view.setUint16(8, 0x0000, false); // status OK
  view.setUint16(10, Math.round(data.temperatureC * 10), false);
  view.setUint32(12, Math.max(0, Math.round(data.uptimeHours * 10)), false);
  view.setInt32(16, Math.round(data.offsetUs * 1000), false);
  view.setUint32(20, Math.max(0, Math.round(data.jitterUs * 1000)), false);
  view.setInt32(24, Math.round(data.frequencyOffsetPpm * 1000), false);
  const linkFlags = (data.primaryLinkUp ? 0x01 : 0x00) | (data.secondaryLinkUp ? 0x02 : 0x00);
  buf[28] = linkFlags;
  buf[29] = encodeSpeedCode(data.primarySpeedMbps);
  buf[30] = encodeSpeedCode(data.secondarySpeedMbps);
  buf[31] = 0;
  view.setUint32(32, data.rxErrors >>> 0, false);
  view.setUint32(36, data.txErrors >>> 0, false);
  view.setUint32(40, data.crcErrors >>> 0, false);
  view.setUint32(44, data.droppedPackets >>> 0, false);
  view.setUint32(48, 0, false); // reserved
  view.setUint16(52, 0, false); // reserved
  for (let i = 0; i < 6; i++) {
    view.setUint16(54 + i * 2, Math.max(0, Math.min(100, Math.round(data.latencyHistogram[i] ?? 0))), false);
  }
  buf[66] = txCount;
  buf[67] = rxCount;
  for (let i = 0; i < txCount; i++) {
    buf[68 + i] = Math.max(-96, Math.min(0, Math.round(data.txLevelsDb[i]))) & 0xff;
  }
  for (let i = 0; i < rxCount; i++) {
    buf[68 + txCount + i] = Math.max(-96, Math.min(0, Math.round(data.rxLevelsDb[i]))) & 0xff;
  }
  return buf;
}

export function decodeConMonTelemetryReply(bytes: Uint8Array): ConMonTelemetryData | undefined {
  if (bytes.length < 68) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(0, false) !== CONMON_HEADER) return undefined;
  if (view.getUint16(6, false) !== CONMON_TELEMETRY_OPCODE) return undefined;
  if (view.getUint16(8, false) !== 0x0000) return undefined;

  const txCount = Math.min(64, bytes[66]);
  const rxCount = Math.min(64, bytes[67]);
  if (68 + txCount + rxCount > bytes.length) return undefined;

  const histogram: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 6; i++) {
    histogram[i] = view.getUint16(54 + i * 2, false);
  }

  const txLevelsDb: number[] = [];
  for (let i = 0; i < txCount; i++) {
    txLevelsDb.push(view.getInt8(68 + i));
  }
  const rxLevelsDb: number[] = [];
  for (let i = 0; i < rxCount; i++) {
    rxLevelsDb.push(view.getInt8(68 + txCount + i));
  }

  return {
    temperatureC: view.getUint16(10, false) / 10,
    uptimeHours: view.getUint32(12, false) / 10,
    offsetUs: view.getInt32(16, false) / 1000,
    jitterUs: view.getUint32(20, false) / 1000,
    frequencyOffsetPpm: view.getInt32(24, false) / 1000,
    primaryLinkUp: (bytes[28] & 0x01) !== 0,
    secondaryLinkUp: (bytes[28] & 0x02) !== 0,
    primarySpeedMbps: decodeSpeedCode(bytes[29]),
    secondarySpeedMbps: decodeSpeedCode(bytes[30]),
    rxErrors: view.getUint32(32, false),
    txErrors: view.getUint32(36, false),
    crcErrors: view.getUint32(40, false),
    droppedPackets: view.getUint32(44, false),
    latencyHistogram: histogram,
    txLevelsDb,
    rxLevelsDb,
  };
}

export function decodeArcHeader(bytes: Uint8Array): ArcHeader {
  if (bytes.length < 10) {
    return { valid: false, length: bytes.length, sequenceId: 0, opcode: 0, statusCode: 0xffff };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const valid = bytes[0] === 0x27 && bytes[1] === 0xff;
  return {
    valid,
    length: view.getUint16(2, false),
    sequenceId: view.getUint16(4, false),
    opcode: view.getUint16(6, false),
    statusCode: view.getUint16(8, false),
  };
}

export function decodeArcDeviceNameReply(bytes: Uint8Array): string | undefined {
  if (bytes.length <= 10 || bytes[0] !== 0x27 || bytes[1] !== 0xff) return undefined;
  const text = readNullTerminated(bytes, 10);
  return text || undefined;
}

/**
 * Decodes channel count reply (opcode 0x1000).
 * Standard layout: [header 8B][status 2B][txCount 2B][rxCount 2B]...
 */
export function decodeArcChannelCountReply(
  bytes: Uint8Array
): { txCount: number; rxCount: number } | undefined {
  if (bytes.length < 14 || bytes[0] !== 0x27 || bytes[1] !== 0xff) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const status = view.getUint16(8, false);
  if (status !== 0x0000 && status !== 0x0001) return undefined;
  const txCount = Math.min(256, Math.max(0, view.getUint16(10, false)));
  const rxCount = Math.min(256, Math.max(0, view.getUint16(12, false)));
  return { txCount, rxCount };
}

/**
 * Decodes a Tx channel list reply (opcode 0x2000).
 * Layout: [header 8B][status 2B][count 2B][entries: channelId(2B), labelOffset(2B)]...
 */
export function decodeArcTxChannelsReply(bytes: Uint8Array): DecodedChannelEntry[] {
  if (bytes.length < 12 || bytes[0] !== 0x27 || bytes[1] !== 0xff) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = Math.min(64, view.getUint16(10, false));
  const out: DecodedChannelEntry[] = [];
  for (let i = 0; i < count; i++) {
    const entryOff = 12 + i * 4;
    if (entryOff + 4 > bytes.length) break;
    const id = view.getUint16(entryOff, false);
    const labelOff = view.getUint16(entryOff + 2, false);
    if (id === 0 || id > 512) continue;
    const label = labelOff > 0 && labelOff < bytes.length ? readNullTerminated(bytes, labelOff) : '';
    out.push({ id, label: label || `${String(id).padStart(2, '0')}` });
  }
  return out;
}

/**
 * Decodes an Rx channel list reply (opcode 0x3000) including active subscriptions.
 * Layout: [header 8B][status 2B][count 2B][entries: id(2B), labelOff(2B), txChOff(2B), txDevOff(2B)]...
 */
export function decodeArcRxChannelsReply(bytes: Uint8Array): DecodedRxChannelEntry[] {
  if (bytes.length < 12 || bytes[0] !== 0x27 || bytes[1] !== 0xff) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = Math.min(64, view.getUint16(10, false));
  const out: DecodedRxChannelEntry[] = [];
  for (let i = 0; i < count; i++) {
    const entryOff = 12 + i * 8;
    if (entryOff + 8 > bytes.length) break;
    const id = view.getUint16(entryOff, false);
    const labelOff = view.getUint16(entryOff + 2, false);
    const txChOff = view.getUint16(entryOff + 4, false);
    const txDevOff = view.getUint16(entryOff + 6, false);
    if (id === 0 || id > 512) continue;
    const label = labelOff > 0 && labelOff < bytes.length ? readNullTerminated(bytes, labelOff) : '';
    const txChannelLabel =
      txChOff > 0 && txChOff < bytes.length ? readNullTerminated(bytes, txChOff) : '';
    const txDeviceName =
      txDevOff > 0 && txDevOff < bytes.length ? readNullTerminated(bytes, txDevOff) : '';
    out.push({
      id,
      label: label || `${String(id).padStart(2, '0')}`,
      txChannelLabel: txChannelLabel || undefined,
      txDeviceName: txDeviceName || undefined,
    });
  }
  return out;
}

export function buildMdnsPtrQueryBytes(serviceName: string): Uint8Array {
  const labels = serviceName.split('.').filter(Boolean);
  const nameLen = labels.reduce((sum, l) => sum + 1 + textEncoder.encode(l).length, 1);
  const buf = new Uint8Array(12 + nameLen + 4);
  const view = new DataView(buf.buffer);
  view.setUint16(0, 0x0000, false); // Transaction ID = 0 for mDNS
  view.setUint16(2, 0x0000, false); // Standard query
  view.setUint16(4, 0x0001, false); // QDCOUNT = 1
  let offset = 12;
  for (const label of labels) {
    const lBuf = textEncoder.encode(label);
    buf[offset++] = lBuf.length;
    buf.set(lBuf, offset);
    offset += lBuf.length;
  }
  buf[offset++] = 0x00;
  view.setUint16(offset, 0x000c, false); // QTYPE = PTR (12)
  view.setUint16(offset + 2, 0x0001, false); // QCLASS = IN (1)
  return buf;
}

function readDnsName(bytes: Uint8Array, startOffset: number): { name: string; nextOffset: number } {
  const labels: string[] = [];
  let offset = startOffset;
  let nextOffset = startOffset;
  let jumped = false;
  let guard = 0;

  while (offset < bytes.length && guard++ < 64) {
    const len = bytes[offset];
    if (len === 0) {
      if (!jumped) nextOffset = offset + 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (offset + 1 >= bytes.length) break;
      const ptr = ((len & 0x3f) << 8) | bytes[offset + 1];
      if (!jumped) nextOffset = offset + 2;
      offset = ptr;
      jumped = true;
      continue;
    }
    const end = offset + 1 + len;
    if (end > bytes.length) break;
    labels.push(textDecoder.decode(bytes.subarray(offset + 1, end)));
    offset = end;
    if (!jumped) nextOffset = offset;
  }

  return { name: labels.join('.'), nextOffset };
}

function unescapeAvahiText(raw: string): string {
  return raw
    .replace(/\\(\d{3})/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code >= 32 && code <= 126 ? String.fromCharCode(code) : '';
    })
    .trim();
}

function parseTxtStringRecord(txtRaw: string): Record<string, string> {
  const result: Record<string, string> = {};
  const matches = txtRaw.match(/"([^"]*)"/g);
  const parts = matches ? matches.map((m) => m.slice(1, -1)) : txtRaw.split(/\s+/);
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx > 0) {
      const k = part.slice(0, eqIdx).trim();
      const v = part.slice(eqIdx + 1).trim();
      if (k) result[k] = v;
    }
  }
  return result;
}

/**
 * Parses `avahi-browse -rt -p _netaudio-arc._udp` parseable semicolon output.
 * Extracts only resolved IPv4 records (`=;<iface>;IPv4;<instance>;<type>;<domain>;<host>;<ip>;<port>;<txt>`).
 */
export function parseAvahiBrowseOutput(stdout: string): DiscoveredMdnsService[] {
  const services: DiscoveredMdnsService[] = [];
  const seen = new Set<string>();
  const lines = stdout.split(/\r?\n/);

  for (const line of lines) {
    if (!line.startsWith('=')) continue;
    const cols = line.split(';');
    if (cols.length < 9) continue;
    const [, iface, proto, rawName, service, , host, ip, portStr, ...txtRest] = cols;
    if (proto !== 'IPv4' || !isStrictIpv4(ip)) continue;
    const instanceName = unescapeAvahiText(rawName);
    const key = `${ip}:${instanceName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const port = Number(portStr);
    services.push({
      interfaceName: iface,
      instanceName,
      service,
      host: host.replace(/\.$/, ''),
      ip,
      port: Number.isFinite(port) && port > 0 && port <= 65535 ? port : 4440,
      txt: parseTxtStringRecord(txtRest.join(';')),
    });
  }

  return services;
}

/**
 * Parses a raw RFC-6762 / RFC-1035 mDNS UDP response packet (PTR, SRV, TXT, A records).
 */
export function parseMdnsResponseBytes(bytes: Uint8Array): DiscoveredMdnsService[] {
  if (bytes.length < 12) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const qdCount = view.getUint16(4, false);
  const anCount = view.getUint16(6, false);
  const nsCount = view.getUint16(8, false);
  const arCount = view.getUint16(10, false);
  const totalRr = Math.min(64, anCount + nsCount + arCount);

  let offset = 12;
  for (let i = 0; i < Math.min(16, qdCount); i++) {
    const q = readDnsName(bytes, offset);
    offset = q.nextOffset + 4;
    if (offset > bytes.length) return [];
  }

  const ptrMap = new Map<string, string>(); // instanceFqdn -> service
  const srvMap = new Map<string, { host: string; port: number }>(); // instanceFqdn -> {host, port}
  const txtMap = new Map<string, Record<string, string>>(); // instanceFqdn -> txt
  const aMap = new Map<string, string>(); // host -> ip

  for (let i = 0; i < totalRr; i++) {
    if (offset >= bytes.length) break;
    const rr = readDnsName(bytes, offset);
    offset = rr.nextOffset;
    if (offset + 10 > bytes.length) break;
    const type = view.getUint16(offset, false);
    const rdLen = view.getUint16(offset + 8, false);
    offset += 10;
    if (offset + rdLen > bytes.length) break;
    const rdataStart = offset;
    const rdataEnd = offset + rdLen;
    const nameKey = rr.name.toLowerCase();

    if (type === 12) {
      // PTR
      const target = readDnsName(bytes, rdataStart).name;
      if (target) ptrMap.set(target, rr.name);
    } else if (type === 33 && rdLen >= 7) {
      // SRV
      const port = view.getUint16(rdataStart + 4, false);
      const host = readDnsName(bytes, rdataStart + 6).name;
      srvMap.set(nameKey, { host: host.toLowerCase(), port });
    } else if (type === 16) {
      // TXT
      const txt: Record<string, string> = {};
      let tOff = rdataStart;
      while (tOff < rdataEnd) {
        const strLen = bytes[tOff++];
        if (tOff + strLen > rdataEnd) break;
        const kv = textDecoder.decode(bytes.subarray(tOff, tOff + strLen));
        tOff += strLen;
        const eqIdx = kv.indexOf('=');
        if (eqIdx > 0) {
          txt[kv.slice(0, eqIdx).trim()] = kv.slice(eqIdx + 1).trim();
        }
      }
      txtMap.set(nameKey, txt);
    } else if (type === 1 && rdLen === 4) {
      // A
      const ip = `${bytes[rdataStart]}.${bytes[rdataStart + 1]}.${bytes[rdataStart + 2]}.${bytes[rdataStart + 3]}`;
      if (isStrictIpv4(ip)) {
        aMap.set(nameKey, ip);
      }
    }

    offset = rdataEnd;
  }

  const results: DiscoveredMdnsService[] = [];
  const seen = new Set<string>();
  const instanceKeys = new Set<string>([
    ...Array.from(ptrMap.keys()),
    ...Array.from(srvMap.keys()),
  ]);

  for (const instRaw of instanceKeys) {
    const key = instRaw.toLowerCase();
    const srv = srvMap.get(key);
    const txt = txtMap.get(key) ?? {};
    const ip = srv ? aMap.get(srv.host) : undefined;
    const service = ptrMap.get(instRaw) ?? '_netaudio-arc._udp.local';
    const dotIdx = instRaw.indexOf('._netaudio-');
    const instanceName = (dotIdx > 0 ? instRaw.slice(0, dotIdx) : instRaw).trim();
    if (!instanceName) continue;
    const dedupe = `${ip ?? srv?.host ?? ''}:${instanceName.toLowerCase()}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    results.push({
      instanceName,
      service,
      host: srv?.host,
      ip,
      port: srv?.port ?? 4440,
      txt,
    });
  }

  return results;
}
