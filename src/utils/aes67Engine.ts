/**
 * Pure, dependency-free AES67 (RFC-3550 RTP L16/L24, RFC-2974 SAP, RFC-4566 SDP)
 * wire-format helpers and Linux PipeWire / aes67-linux-daemon config generators.
 * Safe to share directly between Node.js backend (server.ts), browser UI, and node:test.
 */

import { isAllowedDanteTargetIp, isAllowedMulticastIpv4, isStrictIpv4, isValidDanteLabel } from './danteWire.ts';

export type Aes67SampleRate = 48000 | 96000;
export type Aes67Encoding = 'L24' | 'L16';
export type Aes67PacketTimeMs = 0.25 | 1;
export type Aes67SignalSource = 'silence' | 'sine_1khz_minus20' | 'pink_minus20';

export const AES67_ALLOWED_SAMPLE_RATES: readonly Aes67SampleRate[] = [48000, 96000];
export const AES67_ALLOWED_ENCODINGS: readonly Aes67Encoding[] = ['L24', 'L16'];
export const AES67_ALLOWED_PACKET_TIMES_MS: readonly Aes67PacketTimeMs[] = [0.25, 1];
export const AES67_ALLOWED_CHANNEL_COUNTS: readonly number[] = [1, 2, 4, 8, 16];
export const AES67_SAP_MULTICAST_ADDR = '239.255.255.255';
export const AES67_SAP_PORT = 9875;
export const AES67_DEFAULT_RTP_PORT = 5004;
export const AES67_DEFAULT_MULTICAST_PREFIX = '239.69.1';

export interface RtpHeader {
  version: number;
  padding: boolean;
  extension: boolean;
  csrcCount: number;
  marker: boolean;
  payloadType: number;
  sequenceNumber: number;
  timestamp: number;
  ssrc: number;
  headerLength: number;
}

export interface DecodedRtpPacket {
  header: RtpHeader;
  payload: Uint8Array;
}

export interface Aes67SdpSession {
  sessionName: string;
  originIp: string;
  sessionId: string;
  sessionVersion: string;
  address: string;
  ttl: number;
  port: number;
  payloadType: number;
  encoding: Aes67Encoding;
  sampleRate: number;
  channels: number;
  packetTimeMs: number;
  ptpDomain: number;
  grandmasterId: string;
  direction?: 'sendonly' | 'recvonly' | 'sendrecv';
}

export interface DecodedSapPacket {
  version: number;
  isDelete: boolean;
  msgIdHash: number;
  originIp: string;
  mimeType: string;
  sdpRaw: string;
  sdp: Aes67SdpSession | null;
}

export interface ChannelLevelMeter {
  channel: number; // 1-indexed
  peakDbfs: number;
  rmsDbfs: number;
}

export interface VirtualTxStreamConfig {
  id: string;
  name: string;
  address: string; // 239.69.x.x or unicast LAN/loopback IP
  port: number;
  channels: number;
  encoding: Aes67Encoding;
  sampleRate: Aes67SampleRate;
  packetTimeMs: Aes67PacketTimeMs;
  payloadType: number;
  ptpDomain: number;
  signalSource: Aes67SignalSource;
  enabled: boolean;
}

export interface VirtualRxStreamConfig {
  id: string;
  name: string;
  address: string; // multicast 239.x.x.x or local unicast IP
  port: number;
  channels: number;
  encoding: Aes67Encoding;
  sampleRate: Aes67SampleRate;
  payloadType: number;
  enabled: boolean;
}

export interface VirtualSoundcardConfig {
  deviceName: string;
  bindIp: string;
  interfaceName: string;
  sampleRate: Aes67SampleRate;
  encoding: Aes67Encoding;
  packetTimeMs: Aes67PacketTimeMs;
  ptpDomain: number;
  txChannels: number;
  rxChannels: number;
  sapAnnounceIntervalSec: number;
  danteArcBridge: boolean;
  danteArcPort: number;
  danteConmonPort: number;
  txStreams: VirtualTxStreamConfig[];
  rxStreams: VirtualRxStreamConfig[];
}

export interface VirtualStreamStats {
  id: string;
  name: string;
  direction: 'tx' | 'rx';
  address: string;
  port: number;
  channels: number;
  encoding: Aes67Encoding;
  sampleRate: Aes67SampleRate;
  packets: number;
  bytes: number;
  lostPackets: number;
  outOfOrderPackets: number;
  jitterUs: number;
  bitrateMbps: number;
  active: boolean;
  lastError?: string;
  lastPacketAt?: string;
  sdp?: string;
  levels: ChannelLevelMeter[];
}

export interface DiscoveredAes67Stream {
  key: string;
  originIp: string;
  sessionName: string;
  address: string;
  port: number;
  channels: number;
  encoding: Aes67Encoding;
  sampleRate: number;
  packetTimeMs: number;
  payloadType: number;
  ptpDomain: number;
  lastSeenAt: string;
  sdpRaw: string;
}

export interface LinuxAudioToolsStatus {
  pipewire: boolean;
  pwCli: boolean;
  pactl: boolean;
  jackd: boolean;
  aplay: boolean;
  arecord: boolean;
  ptp4l: boolean;
  sndAloopLoaded: boolean;
  ravennaLkmLoaded: boolean;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function isValidRtpPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65535;
}

export function isAllowedAes67StreamIp(ip: string): boolean {
  if (typeof ip !== 'string') return false;
  const trimmed = ip.trim();
  if (!isStrictIpv4(trimmed)) return false;
  return isAllowedMulticastIpv4(trimmed) || isAllowedDanteTargetIp(trimmed);
}

export function isValidAes67SessionName(name: string): boolean {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 63) return false;
  return /^[a-zA-Z0-9._\- :/@()]+$/.test(trimmed);
}

export function sanitizeLinuxIface(iface: string): string {
  const cleaned = (iface || 'eth0').trim();
  return /^[a-zA-Z0-9._-]{1,32}$/.test(cleaned) ? cleaned : 'eth0';
}

export function samplesPerRtpPacket(sampleRate: number, packetTimeMs: number): number {
  return Math.max(1, Math.round((sampleRate * packetTimeMs) / 1000));
}

export function bytesPerSample(encoding: Aes67Encoding): number {
  return encoding === 'L24' ? 3 : 2;
}

export function estimatedAes67BitrateMbps(
  sampleRate: number,
  channels: number,
  encoding: Aes67Encoding,
  packetTimeMs: number
): number {
  const samples = samplesPerRtpPacket(sampleRate, packetTimeMs);
  const payloadBytes = samples * channels * bytesPerSample(encoding);
  const wireBytesPerPacket = payloadBytes + 12 + 8 + 20 + 14; // RTP + UDP + IP + Ethernet
  const packetsPerSec = 1000 / packetTimeMs;
  return Number(((wireBytesPerPacket * 8 * packetsPerSec) / 1_000_000).toFixed(3));
}

/**
 * Generates normalized float PCM samples [-1, 1] for one RTP packet using a deterministic phase accumulator.
 */
export function generatePcmFrameSamples(
  samplesPerChannel: number,
  channels: number,
  sampleRate: number,
  signalSource: Aes67SignalSource,
  state: { phase: number; b0: number; b1: number; b2: number; seed: number }
): Float32Array {
  const out = new Float32Array(samplesPerChannel * channels);
  if (signalSource === 'silence') return out;

  const amp = 0.1; // -20.0 dBFS broadcast reference level
  const phaseInc = (2 * Math.PI * 1000) / sampleRate;

  for (let i = 0; i < samplesPerChannel; i++) {
    let mono = 0;
    if (signalSource === 'sine_1khz_minus20') {
      mono = Math.sin(state.phase) * amp;
      state.phase += phaseInc;
      if (state.phase >= 2 * Math.PI) state.phase -= 2 * Math.PI;
    } else {
      // Deterministic LCG + Paul Kellet 3-pole pink filter
      state.seed = (Math.imul(state.seed, 1664525) + 1013904223) >>> 0;
      const white = (state.seed / 0x7fffffff) - 1;
      state.b0 = 0.99765 * state.b0 + white * 0.099046;
      state.b1 = 0.96300 * state.b1 + white * 0.2965164;
      state.b2 = 0.57000 * state.b2 + white * 1.0526913;
      mono = Math.max(-1, Math.min(1, (state.b0 + state.b1 + state.b2 + white * 0.1848) * 0.045));
    }

    for (let ch = 0; ch < channels; ch++) {
      // Slight per-channel level offset so individual meters stay distinguishable on line-up checks
      const trim = signalSource === 'sine_1khz_minus20' ? 1 : Math.max(0.5, 1 - ch * 0.05);
      out[i * channels + ch] = mono * trim;
    }
  }

  return out;
}

/**
 * Encodes an RFC-3550 RTP packet with big-endian linear PCM payload (L24 or L16).
 */
export function encodeRtpAudioPacket(params: {
  payloadType: number;
  sequenceNumber: number;
  timestamp: number;
  ssrc: number;
  encoding: Aes67Encoding;
  samples: Float32Array;
  marker?: boolean;
}): Uint8Array {
  const bps = bytesPerSample(params.encoding);
  const payloadLen = params.samples.length * bps;
  const buf = new Uint8Array(12 + payloadLen);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  // Byte 0: V=2, P=0, X=0, CC=0 -> 0x80
  buf[0] = 0x80;
  // Byte 1: M + PT (7 bits)
  buf[1] = (params.marker ? 0x80 : 0x00) | (params.payloadType & 0x7f);
  view.setUint16(2, params.sequenceNumber & 0xffff, false);
  view.setUint32(4, params.timestamp >>> 0, false);
  view.setUint32(8, params.ssrc >>> 0, false);

  let offset = 12;
  if (params.encoding === 'L24') {
    for (let i = 0; i < params.samples.length; i++) {
      const clamped = Math.max(-1, Math.min(0.99999988, params.samples[i]));
      let int24 = Math.round(clamped * 8388607);
      if (int24 < 0) int24 += 0x1000000;
      buf[offset++] = (int24 >>> 16) & 0xff;
      buf[offset++] = (int24 >>> 8) & 0xff;
      buf[offset++] = int24 & 0xff;
    }
  } else {
    for (let i = 0; i < params.samples.length; i++) {
      const clamped = Math.max(-1, Math.min(0.99996948, params.samples[i]));
      const int16 = Math.round(clamped * 32767);
      view.setInt16(offset, int16, false);
      offset += 2;
    }
  }

  return buf;
}

export function decodeRtpAudioPacket(packet: Uint8Array): DecodedRtpPacket | null {
  if (packet.length < 12) return null;
  const version = (packet[0] >>> 6) & 0x03;
  if (version !== 2) return null;
  const padding = Boolean(packet[0] & 0x20);
  const extension = Boolean(packet[0] & 0x10);
  const csrcCount = packet[0] & 0x0f;
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);

  let headerLength = 12 + csrcCount * 4;
  if (packet.length < headerLength) return null;

  if (extension) {
    if (packet.length < headerLength + 4) return null;
    const extWords = view.getUint16(headerLength + 2, false);
    headerLength += 4 + extWords * 4;
    if (packet.length < headerLength) return null;
  }

  let end = packet.length;
  if (padding) {
    const padLen = packet[packet.length - 1];
    if (padLen === 0 || end - padLen < headerLength) return null;
    end -= padLen;
  }

  return {
    header: {
      version,
      padding,
      extension,
      csrcCount,
      marker: Boolean(packet[1] & 0x80),
      payloadType: packet[1] & 0x7f,
      sequenceNumber: view.getUint16(2, false),
      timestamp: view.getUint32(4, false),
      ssrc: view.getUint32(8, false),
      headerLength,
    },
    payload: packet.subarray(headerLength, end),
  };
}

/**
 * Computes true per-channel peak and RMS dBFS directly from interleaved big-endian L24/L16 PCM payload.
 */
export function measurePcmPayloadLevels(
  payload: Uint8Array,
  channels: number,
  encoding: Aes67Encoding
): ChannelLevelMeter[] {
  const safeChannels = Math.max(1, Math.min(64, Math.floor(channels)));
  const bps = bytesPerSample(encoding);
  const frameSize = safeChannels * bps;
  const frames = Math.floor(payload.length / frameSize);
  const meters: ChannelLevelMeter[] = [];

  if (frames === 0) {
    for (let ch = 1; ch <= safeChannels; ch++) {
      meters.push({ channel: ch, peakDbfs: -96, rmsDbfs: -96 });
    }
    return meters;
  }

  const peaks = new Float64Array(safeChannels);
  const sumSq = new Float64Array(safeChannels);

  for (let f = 0; f < frames; f++) {
    const frameStart = f * frameSize;
    for (let ch = 0; ch < safeChannels; ch++) {
      const pos = frameStart + ch * bps;
      let sampleNorm = 0;
      if (encoding === 'L24') {
        let v = (payload[pos] << 16) | (payload[pos + 1] << 8) | payload[pos + 2];
        if (v & 0x800000) v -= 0x1000000;
        sampleNorm = v / 8388608;
      } else {
        let v = (payload[pos] << 8) | payload[pos + 1];
        if (v & 0x8000) v -= 0x10000;
        sampleNorm = v / 32768;
      }
      const abs = Math.abs(sampleNorm);
      if (abs > peaks[ch]) peaks[ch] = abs;
      sumSq[ch] += sampleNorm * sampleNorm;
    }
  }

  for (let ch = 0; ch < safeChannels; ch++) {
    const peak = peaks[ch];
    const rms = Math.sqrt(sumSq[ch] / frames);
    const peakDbfs = peak <= 0.0000158 ? -96 : Math.max(-96, Math.min(0, 20 * Math.log10(peak)));
    const rmsDbfs = rms <= 0.0000158 ? -96 : Math.max(-96, Math.min(0, 20 * Math.log10(rms)));
    meters.push({
      channel: ch + 1,
      peakDbfs: Number(peakDbfs.toFixed(1)),
      rmsDbfs: Number(rmsDbfs.toFixed(1)),
    });
  }

  return meters;
}

/**
 * RFC-3550 interarrival jitter estimator (in microseconds).
 */
export function updateRfc3550JitterUs(
  prevJitterSamples: number,
  prevTransitSamples: number | null,
  arrivalTimeMs: number,
  rtpTimestamp: number,
  sampleRate: number
): { jitterSamples: number; transitSamples: number; jitterUs: number } {
  const arrivalSamples = (arrivalTimeMs * sampleRate) / 1000;
  const transitSamples = arrivalSamples - rtpTimestamp;
  if (prevTransitSamples === null) {
    return { jitterSamples: 0, transitSamples, jitterUs: 0 };
  }
  const d = Math.abs(transitSamples - prevTransitSamples);
  const nextJitterSamples = prevJitterSamples + (d - prevJitterSamples) / 16;
  const jitterUs = Number(((nextJitterSamples / sampleRate) * 1_000_000).toFixed(1));
  return { jitterSamples: nextJitterSamples, transitSamples, jitterUs };
}

/**
 * Computes signed 16-bit sequence delta handling 16-bit wraparound cleanly.
 */
export function rtpSequenceDelta(nextSeq: number, prevSeq: number): number {
  let delta = (nextSeq - prevSeq) & 0xffff;
  if (delta >= 0x8000) delta -= 0x10000;
  return delta;
}

/**
 * Formats an RFC-4566 / AES67 compliant SDP description.
 */
export function generateAes67SessionSdp(session: Aes67SdpSession): string {
  const ttlPart = isAllowedMulticastIpv4(session.address) ? `/${session.ttl}` : '';
  const directionLine = session.direction ? `a=${session.direction}` : 'a=sendonly';
  const lines = [
    'v=0',
    `o=- ${session.sessionId} ${session.sessionVersion} IN IP4 ${session.originIp}`,
    `s=${session.sessionName}`,
    `c=IN IP4 ${session.address}${ttlPart}`,
    't=0 0',
    `a=clock-domain:PTPv2 ${session.ptpDomain}`,
    `m=audio ${session.port} RTP/AVP ${session.payloadType}`,
    `a=rtpmap:${session.payloadType} ${session.encoding}/${session.sampleRate}/${session.channels}`,
    `a=ptime:${session.packetTimeMs}`,
    `a=ts-refclk:ptp=IEEE1588-2008:${session.grandmasterId}:${session.ptpDomain}`,
    'a=mediaclk:direct=0',
    directionLine,
    '',
  ];
  return lines.join('\r\n');
}

/**
 * Parses an AES67 SDP announcement safely into a typed object.
 */
export function parseAes67Sdp(sdpRaw: string): Aes67SdpSession | null {
  if (!sdpRaw || typeof sdpRaw !== 'string') return null;
  const lines = sdpRaw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let sessionName = '';
  let originIp = '0.0.0.0';
  let sessionId = '1';
  let sessionVersion = '1';
  let address = '';
  let ttl = 32;
  let port = AES67_DEFAULT_RTP_PORT;
  let payloadType = 96;
  let encoding: Aes67Encoding = 'L24';
  let sampleRate = 48000;
  let channels = 2;
  let packetTimeMs = 1;
  let ptpDomain = 0;
  let grandmasterId = '00-00-00-FF-FE-00-00-00';
  let direction: Aes67SdpSession['direction'];

  for (const line of lines) {
    if (line.startsWith('o=')) {
      const parts = line.slice(2).split(/\s+/);
      if (parts.length >= 6) {
        sessionId = parts[1];
        sessionVersion = parts[2];
        originIp = parts[5];
      }
    } else if (line.startsWith('s=')) {
      sessionName = line.slice(2).trim();
    } else if (line.startsWith('c=IN IP4 ')) {
      const rawAddr = line.slice(9).trim();
      const [ip, ttlStr] = rawAddr.split('/');
      address = ip;
      if (ttlStr && /^\d+$/.test(ttlStr)) ttl = Math.min(255, Math.max(1, Number(ttlStr)));
    } else if (line.startsWith('m=audio ')) {
      const parts = line.split(/\s+/);
      if (parts.length >= 4 && /^\d+$/.test(parts[1]) && /^\d+$/.test(parts[3])) {
        port = Number(parts[1]);
        payloadType = Number(parts[3]);
      }
    } else if (line.startsWith('a=rtpmap:')) {
      const m = line.match(/^a=rtpmap:(\d+)\s+(L16|L24)\/(\d+)\/(\d+)/i);
      if (m) {
        payloadType = Number(m[1]);
        encoding = m[2].toUpperCase() === 'L16' ? 'L16' : 'L24';
        sampleRate = Number(m[3]);
        channels = Number(m[4]);
      }
    } else if (line.startsWith('a=ptime:')) {
      const v = Number(line.slice(8).trim());
      if (Number.isFinite(v) && v > 0) packetTimeMs = v;
    } else if (line.startsWith('a=clock-domain:PTPv2 ')) {
      const d = Number(line.slice(21).trim());
      if (Number.isInteger(d) && d >= 0 && d <= 127) ptpDomain = d;
    } else if (line.startsWith('a=ts-refclk:ptp=IEEE1588-2008:')) {
      const rest = line.slice(30).trim();
      const idx = rest.lastIndexOf(':');
      if (idx > 0) {
        grandmasterId = rest.slice(0, idx);
        const dom = Number(rest.slice(idx + 1));
        if (Number.isInteger(dom) && dom >= 0 && dom <= 127) ptpDomain = dom;
      } else {
        grandmasterId = rest;
      }
    } else if (line === 'a=sendonly' || line === 'a=recvonly' || line === 'a=sendrecv') {
      direction = line.slice(2) as Aes67SdpSession['direction'];
    }
  }

  if (!sessionName || !isStrictIpv4(address) || !isValidRtpPort(port)) {
    return null;
  }

  return {
    sessionName,
    originIp: isStrictIpv4(originIp) ? originIp : address,
    sessionId,
    sessionVersion,
    address,
    ttl,
    port,
    payloadType,
    encoding,
    sampleRate,
    channels: Math.max(1, Math.min(64, channels)),
    packetTimeMs,
    ptpDomain,
    grandmasterId,
    direction,
  };
}

/**
 * Encodes an RFC-2974 SAP/SDP IPv4 announcement or deletion packet.
 */
export function encodeSapAnnouncementPacket(params: {
  originIp: string;
  msgIdHash: number;
  sdp: string;
  isDelete?: boolean;
}): Uint8Array {
  const mime = textEncoder.encode('application/sdp\0');
  const sdpBytes = textEncoder.encode(params.sdp);
  const ipParts = isStrictIpv4(params.originIp)
    ? params.originIp.split('.').map(Number)
    : [127, 0, 0, 1];

  const out = new Uint8Array(8 + mime.length + sdpBytes.length);
  // Version=1 (001), A=0 (IPv4), R=0, T=isDelete, E=0, C=0
  out[0] = params.isDelete ? 0x24 : 0x20;
  out[1] = 0x00; // Auth len = 0
  out[2] = (params.msgIdHash >>> 8) & 0xff;
  out[3] = params.msgIdHash & 0xff;
  out[4] = ipParts[0];
  out[5] = ipParts[1];
  out[6] = ipParts[2];
  out[7] = ipParts[3];
  out.set(mime, 8);
  out.set(sdpBytes, 8 + mime.length);
  return out;
}

export function decodeSapAnnouncementPacket(packet: Uint8Array): DecodedSapPacket | null {
  if (packet.length < 10) return null;
  const version = (packet[0] >>> 5) & 0x07;
  if (version !== 1) return null;
  const isIpv6 = Boolean(packet[0] & 0x10);
  if (isIpv6) return null; // IPv4 AES67 SAP only
  const isEncrypted = Boolean(packet[0] & 0x02);
  const isCompressed = Boolean(packet[0] & 0x01);
  if (isEncrypted || isCompressed) return null;

  const isDelete = Boolean(packet[0] & 0x04);
  const authLenBytes = packet[1] * 4;
  const msgIdHash = (packet[2] << 8) | packet[3];
  const originIp = `${packet[4]}.${packet[5]}.${packet[6]}.${packet[7]}`;

  const payloadStart = 8 + authLenBytes;
  if (payloadStart >= packet.length) return null;

  const rest = packet.subarray(payloadStart);
  const nulIdx = rest.indexOf(0);
  let mimeType = 'application/sdp';
  let sdpBytes = rest;
  if (nulIdx > 0) {
    mimeType = textDecoder.decode(rest.subarray(0, nulIdx)).trim();
    sdpBytes = rest.subarray(nulIdx + 1);
  }
  const sdpRaw = textDecoder.decode(sdpBytes).trim();
  const sdp = parseAes67Sdp(sdpRaw);

  return {
    version,
    isDelete,
    msgIdHash,
    originIp,
    mimeType,
    sdpRaw,
    sdp,
  };
}

export function hashStringToMsgId(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) & 0xffff;
}

/**
 * Generates PipeWire drop-in configuration for exposing a local Linux virtual AES67 soundcard.
 */
export function generatePipeWireAes67Config(config: VirtualSoundcardConfig): string {
  const safeName = isValidDanteLabel(config.deviceName) ? config.deviceName.trim() : 'Linux-AES67-VSC';
  const safeIface = sanitizeLinuxIface(config.interfaceName);
  const primaryTx = config.txStreams[0];
  const txIp = primaryTx && isAllowedAes67StreamIp(primaryTx.address) ? primaryTx.address : '239.69.1.1';
  const txPort = primaryTx && isValidRtpPort(primaryTx.port) ? primaryTx.port : AES67_DEFAULT_RTP_PORT;
  const txCh = primaryTx ? Math.max(1, Math.min(16, primaryTx.channels)) : Math.min(8, config.txChannels);
  const rxPort = config.rxStreams[0]?.port ?? txPort + 2;
  const rxIp =
    config.rxStreams[0] && isAllowedAes67StreamIp(config.rxStreams[0].address)
      ? config.rxStreams[0].address
      : '239.69.1.2';
  const fmt = config.encoding === 'L16' ? 'S16BE' : 'S24BE';

  return `# ~/.config/pipewire/pipewire.conf.d/50-aes67-vsoundcard.conf
# Generato da Dante Control Linux — Virtual Soundcard AES67 (${safeName})
context.modules = [
  {
    name = libpipewire-module-rtp-sink
    args = {
      local.ifname = "${safeIface}"
      destination.ip = "${txIp}"
      destination.port = ${txPort}
      net.mtu = 1440
      net.ttl = 32
      net.loop = false
      sess.min-ptime = ${config.packetTimeMs}
      sess.max-ptime = ${config.packetTimeMs}
      sess.name = "${safeName}-TX"
      sess.media = "audio"
      sess.sap.announce = true
      audio.format = "${fmt}"
      audio.rate = ${config.sampleRate}
      audio.channels = ${txCh}
      node.name = "aes67_vsoundcard_out"
      node.description = "${safeName} (AES67 Out)"
    }
  }
  {
    name = libpipewire-module-rtp-source
    args = {
      local.ifname = "${safeIface}"
      source.ip = "${rxIp}"
      source.port = ${rxPort}
      sess.name = "${safeName}-RX"
      sess.media = "audio"
      sess.sap.listen = true
      audio.format = "${fmt}"
      audio.rate = ${config.sampleRate}
      audio.channels = ${Math.min(8, config.rxChannels)}
      node.name = "aes67_vsoundcard_in"
      node.description = "${safeName} (AES67 In)"
    }
  }
]
`;
}

/**
 * Generates configuration JSON for bondo/aes67-linux-daemon (RAVENNA/AES67 ALSA kernel driver).
 */
export function generateAes67DaemonJson(config: VirtualSoundcardConfig): string {
  const safeName = isValidDanteLabel(config.deviceName) ? config.deviceName.trim() : 'Linux-AES67-VSC';
  const safeIface = sanitizeLinuxIface(config.interfaceName);
  const payload = {
    http_port: 8080,
    rtsp_port: 8854,
    http_base_dir: '/var/lib/aes67-daemon/webui',
    log_severity: 2,
    play_delay: Math.max(48, Math.round((config.sampleRate * config.packetTimeMs) / 1000) * 4),
    tic_frame_size_at_1fs: Math.max(12, Math.round((48000 * config.packetTimeMs) / 1000)),
    max_tic_frame_size: 1024,
    sample_rate: config.sampleRate,
    rtp_mcast_base: '239.69.1.1',
    rtp_port: config.txStreams[0]?.port ?? AES67_DEFAULT_RTP_PORT,
    ptp_domain: config.ptpDomain,
    ptp_dscp: 46,
    sap_mcast_addr: AES67_SAP_MULTICAST_ADDR,
    syslog_proto: '',
    syslog_server: '',
    status_file: '/tmp/aes67-daemon-status.json',
    interface_name: safeIface,
    mdns_enabled: true,
    node_id: safeName,
    custom_node_id: safeName,
    mac_addr: '',
    auto_sinks_update: true,
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Generates PTPv2 AES67 ptp4l command and config snippet (sanitized interface).
 */
export function generateAes67PtpCommands(config: VirtualSoundcardConfig): string {
  const safeIface = sanitizeLinuxIface(config.interfaceName);
  return `# /etc/linuxptp/aes67.cfg
[global]
domainNumber        ${config.ptpDomain}
priority1           128
priority2           128
logAnnounceInterval 0
logSyncInterval     -3
logMinDelayReqInterval -3
announceReceiptTimeout 3
transportSpecific   0x0
network_transport   UDPv4
time_stamping       software
dscp_event          46
dscp_general        34

# Avvia PTPv2 AES67 sull'interfaccia ${safeIface}:
sudo ptp4l -i ${safeIface} -f /etc/linuxptp/aes67.cfg -m

# Riavvia PipeWire dopo aver copiato 50-aes67-vsoundcard.conf:
systemctl --user restart pipewire pipewire-pulse wireplumber`;
}

export function createDefaultVirtualSoundcardConfig(
  bindIp = '127.0.0.1',
  interfaceName = 'lo'
): VirtualSoundcardConfig {
  return {
    deviceName: 'Linux-AES67-VSC',
    bindIp: isAllowedDanteTargetIp(bindIp) ? bindIp : '127.0.0.1',
    interfaceName: sanitizeLinuxIface(interfaceName),
    sampleRate: 48000,
    encoding: 'L24',
    packetTimeMs: 1,
    ptpDomain: 0,
    txChannels: 8,
    rxChannels: 8,
    sapAnnounceIntervalSec: 5,
    danteArcBridge: false,
    danteArcPort: 4440,
    danteConmonPort: 8700,
    txStreams: [
      {
        id: 'tx-aes67-1',
        name: 'VSC-Out-1-8',
        address: '239.69.1.10',
        port: 5004,
        channels: 8,
        encoding: 'L24',
        sampleRate: 48000,
        packetTimeMs: 1,
        payloadType: 96,
        ptpDomain: 0,
        signalSource: 'silence',
        enabled: true,
      },
    ],
    rxStreams: [],
  };
}
