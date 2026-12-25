/**
 * Minimal duplicated wire-format and validation helpers for the standalone
 * AES67 Virtual Soundcard package. Keeping this subset internal guarantees
 * zero imports outside `packages/virtual-soundcard`.
 */

export const ARC_OPCODES = {
  GET_CHANNEL_COUNT: 0x1000,
  GET_DEVICE_NAME: 0x1002,
  SET_DEVICE_NAME: 0x1003,
  GET_TX_CHANNELS: 0x2000,
  SET_TX_CHANNEL_NAME: 0x2010,
  GET_RX_CHANNELS: 0x3000,
  SET_RX_CHANNEL_NAME: 0x3001,
  ADD_SUBSCRIPTION: 0x3010,
  CLEAR_SUBSCRIPTION: 0x3014,
} as const;

export const CONMON_HEADER = 0xffff;
export const CONMON_TELEMETRY_OPCODE = 0x0010;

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
 * Validates that a target IP is a safe unicast LAN, link-local, or loopback IPv4.
 * Explicitly blocks cloud metadata (169.254.169.254), multicast (224+), broadcast, and 0.0.0.0.
 */
export function isAllowedDanteTargetIp(value: string): boolean {
  const ip = value.trim();
  if (!isStrictIpv4(ip)) return false;
  const [a, b, c, d] = ip.split('.').map(Number);
  if (a === 0 || a >= 224) return false;
  if (a === 169 && b === 254 && c === 169 && d === 254) return false;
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
  return a === 239;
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

function encodeSpeedCode(speed: 0 | 100 | 1000 | 10000): number {
  if (speed === 10000) return 3;
  if (speed === 1000) return 2;
  if (speed === 100) return 1;
  return 0;
}

export function encodeConMonTelemetryReply(
  sequenceId: number,
  data: ConMonTelemetryData
): Uint8Array {
  const txCount = Math.min(64, data.txLevelsDb.length);
  const rxCount = Math.min(64, data.rxLevelsDb.length);
  const totalLen = 8 + 2 + 44 + 12 + 2 + txCount + rxCount;
  const buf = new Uint8Array(totalLen);
  const view = new DataView(buf.buffer);
  view.setUint16(0, CONMON_HEADER, false);
  view.setUint16(2, totalLen, false);
  view.setUint16(4, sequenceId & 0xffff, false);
  view.setUint16(6, CONMON_TELEMETRY_OPCODE, false);
  view.setUint16(8, 0x0000, false);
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
  view.setUint32(48, 0, false);
  view.setUint16(52, 0, false);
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
