/**
 * Live Linux/Node.js Virtual Soundcard engine with real AES67 (RTP L16/L24, SAP/SDP UDP 9875)
 * and optional Dante ARC (UDP 4440) / ConMon (UDP 8700) compatibility bridge.
 */

import dgram from 'dgram';
import fs from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import {
  canInspectProcModules,
  commandExistsOnPlatform,
  isWindowsPlatform,
} from './internal/platformLite.ts';
import {
  AES67_ALLOWED_ENCODINGS,
  AES67_ALLOWED_PACKET_TIMES_MS,
  AES67_ALLOWED_SAMPLE_RATES,
  AES67_SAP_MULTICAST_ADDR,
  AES67_SAP_PORT,
  ASIO_ALLOWED_BRIDGE_MODES,
  ASIO_ALLOWED_BUFFER_SIZES,
  ASIO_ALLOWED_FORMATS,
  bytesPerSample,
  createDefaultAsioConfig,
  createDefaultVirtualSoundcardConfig,
  decodeRtpAudioPacket,
  decodeSapAnnouncementPacket,
  encodeRtpAudioPacket,
  encodeSapAnnouncementPacket,
  estimatedAes67BitrateMbps,
  generateAes67SessionSdp,
  generatePcmFrameSamples,
  hashStringToMsgId,
  isAllowedAes67StreamIp,
  isValidAes67SessionName,
  isValidAsioDriverName,
  isValidRtpPort,
  measurePcmPayloadLevels,
  rtpSequenceDelta,
  sanitizeLinuxIface,
  samplesPerRtpPacket,
  updateRfc3550JitterUs,
  type Aes67Encoding,
  type Aes67PacketTimeMs,
  type Aes67SampleRate,
  type Aes67SignalSource,
  type AsioBufferSize,
  type AsioClockSource,
  type AsioConfig,
  type AsioHostBridgeMode,
  type AsioSampleFormat,
  type ChannelLevelMeter,
  type DiscoveredAes67Stream,
  type LinuxAudioToolsStatus,
  type VirtualRxStreamConfig,
  type VirtualSoundcardConfig,
  type VirtualStreamStats,
  type VirtualTxStreamConfig,
} from './aes67Engine.ts';
import {
  ARC_OPCODES,
  CONMON_HEADER,
  CONMON_TELEMETRY_OPCODE,
  decodeArcHeader,
  encodeConMonTelemetryReply,
  isAllowedDanteTargetIp,
  isAllowedMulticastIpv4,
  isValidDanteLabel,
} from './internal/danteWireLite.ts';



const METER_REFRESH_INTERVAL_MS = 25; // ~40 Hz studio meter update rate (avoids 1-4 kHz per-packet math)

interface TxRuntime {
  cfg: VirtualTxStreamConfig;
  socket: dgram.Socket;
  sequenceNumber: number;
  timestamp: number;
  ssrc: number;
  nextSendNs: bigint;
  intervalNs: bigint;
  samplesPerCh: number;
  sessionId: string;
  sdp: string;
  msgIdHash: number;
  genState: { phase: number; b0: number; b1: number; b2: number; seed: number };
  packets: number;
  bytes: number;
  bitrateWindowBytes: number;
  bitrateWindowStartMs: number;
  bitrateMbps: number;
  levels: ChannelLevelMeter[];
  lastPacketMs?: number;
  lastMeterMs: number;
  lastError?: string;
}

interface RxRuntime {
  cfg: VirtualRxStreamConfig;
  socket: dgram.Socket;
  packets: number;
  bytes: number;
  lostPackets: number;
  outOfOrderPackets: number;
  lastSeq: number | null;
  jitterSamples: number;
  transitSamples: number | null;
  jitterUs: number;
  bitrateWindowBytes: number;
  bitrateWindowStartMs: number;
  bitrateMbps: number;
  levels: ChannelLevelMeter[];
  lastPacketMs?: number;
  lastMeterMs: number;
  lastError?: string;
  active: boolean;
}

export interface VirtualSoundcardStatus {
  running: boolean;
  startedAt: string | null;
  config: VirtualSoundcardConfig;
  sapListening: boolean;
  arcBridgeActive: boolean;
  conmonBridgeActive: boolean;
  txStats: VirtualStreamStats[];
  rxStats: VirtualStreamStats[];
  discoveredStreams: DiscoveredAes67Stream[];
  warnings: string[];
  linuxTools: LinuxAudioToolsStatus;
}

interface ArcSubscriptionEntry {
  txChannelLabel: string;
  txDeviceName: string;
}

let cachedTools: { at: number; data: LinuxAudioToolsStatus } | null = null;

async function hasBinary(name: string): Promise<boolean> {
  return commandExistsOnPlatform(name, 1200);
}

const execFileAsync = promisify(execFile);

const WINEASIO_KNOWN_PATHS = [
  '/usr/lib/x86_64-linux-gnu/wine/x86_64-windows/wineasio64.dll',
  '/usr/lib/wine/x86_64-windows/wineasio64.dll',
  '/usr/lib/x86_64-linux-gnu/wine/wineasio.dll.so',
  '/usr/lib/i386-linux-gnu/wine/i386-windows/wineasio32.dll',
  '/usr/share/wineasio/wineasio64.dll',
];

async function detectWindowsAsioDrivers(): Promise<string[]> {
  if (!isWindowsPlatform()) return [];
  try {
    const { stdout } = await execFileAsync('reg', ['query', 'HKLM\\SOFTWARE\\ASIO'], {
      timeout: 1500,
    });
    const prefix = 'HKEY_LOCAL_MACHINE\\SOFTWARE\\ASIO\\';
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.toUpperCase().startsWith(prefix.toUpperCase()))
      .map((line) => line.slice(prefix.length).trim())
      .filter((name) => name.length > 0 && name.length <= 80);
  } catch {
    return [];
  }
}

export async function detectLinuxAudioTools(): Promise<LinuxAudioToolsStatus> {
  if (cachedTools && Date.now() - cachedTools.at < 10_000) {
    return cachedTools.data;
  }
  const [pipewire, pwCli, pwJack, pactl, jackd, aplay, arecord, ptp4l, wine, windowsAsioDrivers] =
    await Promise.all([
      hasBinary('pipewire'),
      hasBinary('pw-cli'),
      hasBinary('pw-jack'),
      hasBinary('pactl'),
      hasBinary('jackd'),
      hasBinary('aplay'),
      hasBinary('arecord'),
      hasBinary('ptp4l'),
      hasBinary('wine'),
      detectWindowsAsioDrivers(),
    ]);
  let sndAloopLoaded = false;
  let ravennaLkmLoaded = false;
  if (canInspectProcModules()) {
    try {
      const modules = fs.readFileSync('/proc/modules', 'utf8');
      sndAloopLoaded = /^snd_aloop\b/m.test(modules);
      ravennaLkmLoaded = /MergingRavenna|ravenna_alsa/i.test(modules);
    } catch {
      // /proc/modules may be restricted in sandbox containers
    }
  }
  const wineasioInstalled =
    !isWindowsPlatform() && WINEASIO_KNOWN_PATHS.some((p) => fs.existsSync(p));
  const data: LinuxAudioToolsStatus = {
    pipewire,
    pwCli,
    pwJack,
    pactl,
    jackd,
    aplay,
    arecord,
    ptp4l,
    wine,
    wineasioInstalled,
    sndAloopLoaded,
    ravennaLkmLoaded,
    windowsAsioDrivers,
  };
  cachedTools = { at: Date.now(), data };
  return data;
}

export function validateVirtualSoundcardConfig(raw: unknown): {
  ok: true;
  config: VirtualSoundcardConfig;
} | {
  ok: false;
  error: string;
} {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Configurazione Virtual Soundcard non valida.' };
  }
  const input = raw as Record<string, unknown>;
  const deviceName = String(input.deviceName ?? '').trim();
  if (!isValidDanteLabel(deviceName)) {
    return { ok: false, error: 'Nome dispositivo non valido (1-31 caratteri RFC, senza @).' };
  }
  const bindIp = String(input.bindIp ?? '127.0.0.1').trim();
  if (!isAllowedDanteTargetIp(bindIp)) {
    return { ok: false, error: 'Indirizzo IP di bind non consentito (usare LAN privata, link-local o 127.0.0.1).' };
  }
  const interfaceName = sanitizeLinuxIface(String(input.interfaceName ?? 'lo'));

  const sampleRate = Number(input.sampleRate) as Aes67SampleRate;
  if (!AES67_ALLOWED_SAMPLE_RATES.includes(sampleRate)) {
    return { ok: false, error: 'Sample rate AES67 non valido (ammessi 48000 o 96000 Hz).' };
  }
  const encoding = String(input.encoding) as Aes67Encoding;
  if (!AES67_ALLOWED_ENCODINGS.includes(encoding)) {
    return { ok: false, error: 'Encoding AES67 non valido (ammessi L24 o L16).' };
  }
  const packetTimeMs = Number(input.packetTimeMs) as Aes67PacketTimeMs;
  if (!AES67_ALLOWED_PACKET_TIMES_MS.includes(packetTimeMs)) {
    return { ok: false, error: 'Packet time AES67 non valido (ammessi 0.25 o 1 ms).' };
  }
  const ptpDomain = Number(input.ptpDomain ?? 0);
  if (!Number.isInteger(ptpDomain) || ptpDomain < 0 || ptpDomain > 127) {
    return { ok: false, error: 'Dominio PTPv2 non valido (0-127).' };
  }
  const txChannels = Number(input.txChannels ?? 8);
  const rxChannels = Number(input.rxChannels ?? 8);
  if (!Number.isInteger(txChannels) || txChannels < 1 || txChannels > 32) {
    return { ok: false, error: 'Numero canali Tx non valido (1-32).' };
  }
  if (!Number.isInteger(rxChannels) || rxChannels < 1 || rxChannels > 32) {
    return { ok: false, error: 'Numero canali Rx non valido (1-32).' };
  }
  const sapAnnounceIntervalSec = Math.max(1, Math.min(60, Math.round(Number(input.sapAnnounceIntervalSec ?? 5))));
  const danteArcBridge = Boolean(input.danteArcBridge);
  const danteArcPort = Number(input.danteArcPort ?? 4440);
  const danteConmonPort = Number(input.danteConmonPort ?? 8700);
  if (!isValidRtpPort(danteArcPort) || !isValidRtpPort(danteConmonPort)) {
    return { ok: false, error: 'Porte ARC/ConMon non valide (1024-65535).' };
  }

  const rawTx = Array.isArray(input.txStreams) ? input.txStreams : [];
  if (rawTx.length > 8) return { ok: false, error: 'Massimo 8 flussi AES67 Tx.' };
  const txStreams: VirtualTxStreamConfig[] = [];
  for (let i = 0; i < rawTx.length; i++) {
    const s = (rawTx[i] ?? {}) as Record<string, unknown>;
    const name = String(s.name ?? '').trim();
    if (!isValidAes67SessionName(name)) {
      return { ok: false, error: `Nome flusso Tx #${i + 1} non valido.` };
    }
    const address = String(s.address ?? '').trim();
    if (!isAllowedAes67StreamIp(address)) {
      return { ok: false, error: `Indirizzo flusso Tx "${name}" non consentito (usare 239.x.x.x o LAN/loopback).` };
    }
    const port = Number(s.port);
    if (!isValidRtpPort(port)) {
      return { ok: false, error: `Porta RTP Tx "${name}" non valida (1024-65535).` };
    }
    const channels = Number(s.channels);
    if (!Number.isInteger(channels) || channels < 1 || channels > 16) {
      return { ok: false, error: `Canali Tx "${name}" non validi (1-16).` };
    }
    const sEnc = String(s.encoding ?? encoding) as Aes67Encoding;
    if (!AES67_ALLOWED_ENCODINGS.includes(sEnc)) {
      return { ok: false, error: `Encoding Tx "${name}" non valido.` };
    }
    const sRate = Number(s.sampleRate ?? sampleRate) as Aes67SampleRate;
    if (!AES67_ALLOWED_SAMPLE_RATES.includes(sRate)) {
      return { ok: false, error: `Sample rate Tx "${name}" non valido.` };
    }
    const sPtime = Number(s.packetTimeMs ?? packetTimeMs) as Aes67PacketTimeMs;
    if (!AES67_ALLOWED_PACKET_TIMES_MS.includes(sPtime)) {
      return { ok: false, error: `Packet time Tx "${name}" non valido.` };
    }
    const pt = Number(s.payloadType ?? 96);
    if (!Number.isInteger(pt) || pt < 96 || pt > 127) {
      return { ok: false, error: `Payload type Tx "${name}" non valido (96-127).` };
    }
    const signalSource = String(s.signalSource ?? 'silence') as Aes67SignalSource;
    if (!['silence', 'sine_1khz_minus20', 'pink_minus20'].includes(signalSource)) {
      return { ok: false, error: `Sorgente segnale Tx "${name}" non valida.` };
    }
    txStreams.push({
      id: String(s.id || `tx-aes67-${i + 1}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || `tx-${i + 1}`,
      name,
      address,
      port,
      channels,
      encoding: sEnc,
      sampleRate: sRate,
      packetTimeMs: sPtime,
      payloadType: pt,
      ptpDomain: Number.isInteger(Number(s.ptpDomain)) ? Math.min(127, Math.max(0, Number(s.ptpDomain))) : ptpDomain,
      signalSource,
      enabled: s.enabled !== false,
    });
  }

  const rawRx = Array.isArray(input.rxStreams) ? input.rxStreams : [];
  if (rawRx.length > 8) return { ok: false, error: 'Massimo 8 flussi AES67 Rx.' };
  const rxStreams: VirtualRxStreamConfig[] = [];
  for (let i = 0; i < rawRx.length; i++) {
    const s = (rawRx[i] ?? {}) as Record<string, unknown>;
    const name = String(s.name ?? '').trim();
    if (!isValidAes67SessionName(name)) {
      return { ok: false, error: `Nome flusso Rx #${i + 1} non valido.` };
    }
    const address = String(s.address ?? '').trim();
    if (!isAllowedAes67StreamIp(address)) {
      return { ok: false, error: `Indirizzo flusso Rx "${name}" non consentito (usare 239.x.x.x o LAN/loopback).` };
    }
    const port = Number(s.port);
    if (!isValidRtpPort(port)) {
      return { ok: false, error: `Porta RTP Rx "${name}" non valida (1024-65535).` };
    }
    const channels = Number(s.channels);
    if (!Number.isInteger(channels) || channels < 1 || channels > 16) {
      return { ok: false, error: `Canali Rx "${name}" non validi (1-16).` };
    }
    const sEnc = String(s.encoding ?? encoding) as Aes67Encoding;
    if (!AES67_ALLOWED_ENCODINGS.includes(sEnc)) {
      return { ok: false, error: `Encoding Rx "${name}" non valido.` };
    }
    const sRate = Number(s.sampleRate ?? sampleRate) as Aes67SampleRate;
    if (!AES67_ALLOWED_SAMPLE_RATES.includes(sRate)) {
      return { ok: false, error: `Sample rate Rx "${name}" non valido.` };
    }
    const pt = Number(s.payloadType ?? 96);
    if (!Number.isInteger(pt) || pt < 96 || pt > 127) {
      return { ok: false, error: `Payload type Rx "${name}" non valido (96-127).` };
    }
    rxStreams.push({
      id: String(s.id || `rx-aes67-${i + 1}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || `rx-${i + 1}`,
      name,
      address,
      port,
      channels,
      encoding: sEnc,
      sampleRate: sRate,
      payloadType: pt,
      enabled: s.enabled !== false,
    });
  }

  // Optional ASIO compatibility profile
  let asio: AsioConfig = createDefaultAsioConfig(rxChannels, txChannels);
  if (input.asio && typeof input.asio === 'object') {
    const rawAsio = input.asio as Record<string, unknown>;
    const driverName = String(rawAsio.driverName ?? asio.driverName).trim();
    if (!isValidAsioDriverName(driverName)) {
      return { ok: false, error: 'Nome driver ASIO non valido (1-31 caratteri sicuri).' };
    }
    const bufferSizeSamples = Number(rawAsio.bufferSizeSamples ?? asio.bufferSizeSamples) as AsioBufferSize;
    if (!ASIO_ALLOWED_BUFFER_SIZES.includes(bufferSizeSamples)) {
      return {
        ok: false,
        error: 'Buffer size ASIO non valido (ammessi 32, 64, 128, 256, 512, 1024, 2048 campioni).',
      };
    }
    const sampleFormat = String(rawAsio.sampleFormat ?? asio.sampleFormat) as AsioSampleFormat;
    if (!ASIO_ALLOWED_FORMATS.includes(sampleFormat)) {
      return { ok: false, error: 'Formato sample ASIO non valido.' };
    }
    const bridgeMode = String(rawAsio.bridgeMode ?? asio.bridgeMode) as AsioHostBridgeMode;
    if (!ASIO_ALLOWED_BRIDGE_MODES.includes(bridgeMode)) {
      return { ok: false, error: 'Modalità bridge ASIO non valida.' };
    }
    const clockSource = (
      rawAsio.clockSource === 'internal_asio' ? 'internal_asio' : 'ptp_aes67'
    ) as AsioClockSource;
    const inputChannels = Math.round(Number(rawAsio.inputChannels ?? rxChannels));
    const outputChannels = Math.round(Number(rawAsio.outputChannels ?? txChannels));
    if (
      !Number.isInteger(inputChannels) ||
      inputChannels < 2 ||
      inputChannels > 32 ||
      !Number.isInteger(outputChannels) ||
      outputChannels < 2 ||
      outputChannels > 32
    ) {
      return { ok: false, error: 'Numero canali ASIO In/Out non valido (2-32).' };
    }
    asio = {
      enabled: rawAsio.enabled !== false,
      driverName,
      bufferSizeSamples,
      sampleFormat,
      bridgeMode,
      clockSource,
      inputChannels,
      outputChannels,
    };
  }

  return {
    ok: true,
    config: {
      deviceName,
      bindIp,
      interfaceName,
      sampleRate,
      encoding,
      packetTimeMs,
      ptpDomain,
      txChannels,
      rxChannels,
      sapAnnounceIntervalSec,
      danteArcBridge,
      danteArcPort,
      danteConmonPort,
      txStreams,
      rxStreams,
      asio,
    },
  };
}

function makeArcReply(seq: number, opcode: number, status: number, payload: Buffer = Buffer.alloc(0)): Buffer {
  const len = 10 + payload.length;
  const buf = Buffer.alloc(len);
  buf.writeUInt16BE(0x27ff, 0);
  buf.writeUInt16BE(len, 2);
  buf.writeUInt16BE(seq & 0xffff, 4);
  buf.writeUInt16BE(opcode & 0xffff, 6);
  buf.writeUInt16BE(status & 0xffff, 8);
  payload.copy(buf, 10);
  return buf;
}

function readCString(buf: Buffer, offset: number): string {
  if (offset >= buf.length) return '';
  const end = buf.indexOf(0, offset);
  return buf.toString('utf8', offset, end === -1 ? buf.length : end);
}

class VirtualSoundcardManager {
  private config: VirtualSoundcardConfig = createDefaultVirtualSoundcardConfig();
  private running = false;
  private startedAt: string | null = null;
  private txRuntimes: TxRuntime[] = [];
  private rxRuntimes: RxRuntime[] = [];
  private sapSocket: dgram.Socket | null = null;
  private sapListening = false;
  private sapTimer: NodeJS.Timeout | null = null;
  private rtpTimer: NodeJS.Timeout | null = null;
  private arcSocket: dgram.Socket | null = null;
  private conmonSocket: dgram.Socket | null = null;
  private warnings: string[] = [];
  private discovered = new Map<string, DiscoveredAes67Stream>();

  // State exposed through optional Dante ARC bridge
  private arcDeviceName = 'Linux-AES67-VSC';
  private arcTxLabels: string[] = [];
  private arcRxLabels: string[] = [];
  private arcSubscriptions = new Map<number, ArcSubscriptionEntry>();
  private arcUptimeStartMs = Date.now();

  private initArcChannelState() {
    this.arcDeviceName = this.config.deviceName;
    this.arcTxLabels = Array.from({ length: this.config.txChannels }, (_, i) => `VSC-Tx-${i + 1}`);
    this.arcRxLabels = Array.from({ length: this.config.rxChannels }, (_, i) => `VSC-Rx-${i + 1}`);
    this.arcSubscriptions.clear();
    this.arcUptimeStartMs = Date.now();
  }

  private createSilentMeters(channels: number): ChannelLevelMeter[] {
    return Array.from({ length: channels }, (_, i) => ({
      channel: i + 1,
      peakDbfs: -96,
      rmsDbfs: -96,
    }));
  }

  public async getStatus(): Promise<VirtualSoundcardStatus> {
    const linuxTools = await detectLinuxAudioTools();
    const txStats: VirtualStreamStats[] = this.txRuntimes.map((rt) => ({
      id: rt.cfg.id,
      name: rt.cfg.name,
      direction: 'tx',
      address: rt.cfg.address,
      port: rt.cfg.port,
      channels: rt.cfg.channels,
      encoding: rt.cfg.encoding,
      sampleRate: rt.cfg.sampleRate,
      packets: rt.packets,
      bytes: rt.bytes,
      lostPackets: 0,
      outOfOrderPackets: 0,
      jitterUs: 0,
      bitrateMbps: rt.bitrateMbps,
      active: this.running && !rt.lastError,
      lastError: rt.lastError,
      lastPacketAt: rt.lastPacketMs !== undefined ? new Date(rt.lastPacketMs).toISOString() : undefined,
      sdp: rt.sdp,
      levels: rt.levels,
    }));

    const rxStats: VirtualStreamStats[] = this.rxRuntimes.map((rt) => ({
      id: rt.cfg.id,
      name: rt.cfg.name,
      direction: 'rx',
      address: rt.cfg.address,
      port: rt.cfg.port,
      channels: rt.cfg.channels,
      encoding: rt.cfg.encoding,
      sampleRate: rt.cfg.sampleRate,
      packets: rt.packets,
      bytes: rt.bytes,
      lostPackets: rt.lostPackets,
      outOfOrderPackets: rt.outOfOrderPackets,
      jitterUs: rt.jitterUs,
      bitrateMbps: rt.bitrateMbps,
      active: this.running && rt.active,
      lastError: rt.lastError,
      lastPacketAt: rt.lastPacketMs !== undefined ? new Date(rt.lastPacketMs).toISOString() : undefined,
      levels: rt.levels,
    }));

    return {
      running: this.running,
      startedAt: this.startedAt,
      config: this.config,
      sapListening: this.sapListening,
      arcBridgeActive: Boolean(this.arcSocket),
      conmonBridgeActive: Boolean(this.conmonSocket),
      txStats,
      rxStats,
      discoveredStreams: Array.from(this.discovered.values()).sort((a, b) =>
        a.sessionName.localeCompare(b.sessionName)
      ),
      warnings: this.warnings.slice(-12),
      linuxTools,
    };
  }

  public async start(config: VirtualSoundcardConfig): Promise<VirtualSoundcardStatus> {
    await this.stop();
    this.config = config;
    this.warnings = [];
    this.initArcChannelState();
    this.running = true;
    this.startedAt = new Date().toISOString();

    await this.startSapSocket();
    await this.startRxStreams();
    this.startTxStreams();
    if (this.config.danteArcBridge) {
      await this.startDanteBridge();
    }

    return this.getStatus();
  }

  public async stop(): Promise<VirtualSoundcardStatus> {
    this.running = false;
    this.startedAt = null;

    if (this.rtpTimer) {
      clearInterval(this.rtpTimer);
      this.rtpTimer = null;
    }
    if (this.sapTimer) {
      clearInterval(this.sapTimer);
      this.sapTimer = null;
    }

    // Send RFC-2974 SAP delete announcements before closing sockets
    if (this.sapSocket && this.txRuntimes.length > 0) {
      for (const rt of this.txRuntimes) {
        this.sendSapPacketForRuntime(rt, true);
      }
    }

    for (const rt of this.txRuntimes) {
      try {
        rt.socket.close();
      } catch {
        // ignore close errors
      }
    }
    this.txRuntimes = [];

    for (const rt of this.rxRuntimes) {
      try {
        rt.socket.close();
      } catch {
        // ignore close errors
      }
    }
    this.rxRuntimes = [];

    if (this.sapSocket) {
      try {
        this.sapSocket.close();
      } catch {
        // ignore
      }
      this.sapSocket = null;
    }
    this.sapListening = false;

    if (this.arcSocket) {
      try {
        this.arcSocket.close();
      } catch {
        // ignore
      }
      this.arcSocket = null;
    }
    if (this.conmonSocket) {
      try {
        this.conmonSocket.close();
      } catch {
        // ignore
      }
      this.conmonSocket = null;
    }

    return this.getStatus();
  }

  public async updateConfig(config: VirtualSoundcardConfig): Promise<VirtualSoundcardStatus> {
    if (this.running) {
      return this.start(config);
    }
    this.config = config;
    this.initArcChannelState();
    return this.getStatus();
  }

  public clearDiscovered(): void {
    this.discovered.clear();
  }

  public async sendOneShotSapProbe(): Promise<VirtualSoundcardStatus> {
    if (!this.sapSocket) {
      await this.startSapSocket();
    }
    for (const rt of this.txRuntimes) {
      this.sendSapPacketForRuntime(rt, false);
    }
    return this.getStatus();
  }

  private async startSapSocket(): Promise<void> {
    return new Promise((resolve) => {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      sock.on('error', (err) => {
        this.warnings.push(`SAP UDP ${AES67_SAP_PORT}: ${err.message}`);
        this.sapListening = false;
        try {
          sock.close();
        } catch {
          // ignore
        }
        if (this.sapSocket === sock) this.sapSocket = null;
        done();
      });

      sock.on('message', (msg, rinfo) => {
        const decoded = decodeSapAnnouncementPacket(msg);
        if (!decoded || !decoded.sdp) return;
        const key = `${decoded.originIp}:${decoded.sdp.address}:${decoded.sdp.port}`;
        if (decoded.isDelete) {
          this.discovered.delete(key);
          return;
        }
        this.discovered.set(key, {
          key,
          originIp: decoded.originIp || rinfo.address,
          sessionName: decoded.sdp.sessionName,
          address: decoded.sdp.address,
          port: decoded.sdp.port,
          channels: decoded.sdp.channels,
          encoding: decoded.sdp.encoding,
          sampleRate: decoded.sdp.sampleRate,
          packetTimeMs: decoded.sdp.packetTimeMs,
          payloadType: decoded.sdp.payloadType,
          ptpDomain: decoded.sdp.ptpDomain,
          lastSeenAt: new Date().toISOString(),
          sdpRaw: decoded.sdpRaw,
        });
      });

      sock.bind(AES67_SAP_PORT, '0.0.0.0', () => {
        this.sapSocket = sock;
        this.sapListening = true;
        try {
          sock.setMulticastTTL(32);
          sock.setMulticastLoopback(true);
          if (this.config.bindIp !== '127.0.0.1') {
            sock.addMembership(AES67_SAP_MULTICAST_ADDR, this.config.bindIp);
          } else {
            sock.addMembership(AES67_SAP_MULTICAST_ADDR);
          }
        } catch (err) {
          this.warnings.push(
            `Multicast SAP ${AES67_SAP_MULTICAST_ADDR} non disponibile su questo host (${(err as Error).message}).`
          );
        }
        done();
      });
    });
  }

  private sendSapPacketForRuntime(rt: TxRuntime, isDelete: boolean): void {
    if (!this.sapSocket) return;
    const frame = encodeSapAnnouncementPacket({
      originIp: this.config.bindIp,
      msgIdHash: rt.msgIdHash,
      sdp: rt.sdp,
      isDelete,
    });
    const targets = new Set<string>([AES67_SAP_MULTICAST_ADDR]);
    if (this.config.bindIp === '127.0.0.1') {
      targets.add('127.0.0.1');
    }
    for (const target of targets) {
      this.sapSocket.send(frame, AES67_SAP_PORT, target, () => {
        // Best-effort multicast announce; errors are non-fatal on isolated hosts
      });
    }
  }

  private startTxStreams(): void {
    const enabledTx = this.config.txStreams.filter((s) => s.enabled);
    const nowNs = process.hrtime.bigint();
    const nowSec = String(Math.floor(Date.now() / 1000));

    for (let i = 0; i < enabledTx.length; i++) {
      const cfg = enabledTx[i];
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      const sdp = generateAes67SessionSdp({
        sessionName: `${this.config.deviceName}-${cfg.name}`,
        originIp: this.config.bindIp,
        sessionId: `${nowSec}${i + 1}`,
        sessionVersion: '1',
        address: cfg.address,
        ttl: 32,
        port: cfg.port,
        payloadType: cfg.payloadType,
        encoding: cfg.encoding,
        sampleRate: cfg.sampleRate,
        channels: cfg.channels,
        packetTimeMs: cfg.packetTimeMs,
        ptpDomain: cfg.ptpDomain,
        grandmasterId: '02-42-AC-FF-FE-00-67-01',
        direction: 'sendonly',
      });

      const rt: TxRuntime = {
        cfg,
        socket: sock,
        sequenceNumber: Math.floor(Math.random() * 65535),
        timestamp: 0,
        ssrc: (hashStringToMsgId(cfg.id) << 16) | 0xae67,
        nextSendNs: nowNs,
        intervalNs: BigInt(Math.round(cfg.packetTimeMs * 1_000_000)),
        samplesPerCh: samplesPerRtpPacket(cfg.sampleRate, cfg.packetTimeMs),
        sessionId: `${nowSec}${i + 1}`,
        sdp,
        msgIdHash: hashStringToMsgId(`${this.config.deviceName}:${cfg.id}`),
        genState: { phase: 0, b0: 0, b1: 0, b2: 0, seed: 1337 + i * 97 },
        packets: 0,
        bytes: 0,
        bitrateWindowBytes: 0,
        bitrateWindowStartMs: Date.now(),
        bitrateMbps: estimatedAes67BitrateMbps(cfg.sampleRate, cfg.channels, cfg.encoding, cfg.packetTimeMs),
        levels: this.createSilentMeters(cfg.channels),
        lastMeterMs: 0,
      };

      sock.on('error', (err) => {
        rt.lastError = err.message;
      });
      if (isAllowedMulticastIpv4(cfg.address)) {
        sock.bind(0, this.config.bindIp === '127.0.0.1' ? '0.0.0.0' : this.config.bindIp, () => {
          try {
            sock.setMulticastTTL(32);
            sock.setMulticastLoopback(true);
          } catch (err) {
            rt.lastError = (err as Error).message;
          }
        });
      }

      this.txRuntimes.push(rt);
      this.sendSapPacketForRuntime(rt, false);
    }

    if (this.txRuntimes.length > 0) {
      // Periodic SAP announce loop
      this.sapTimer = setInterval(() => {
        if (!this.running) return;
        for (const rt of this.txRuntimes) {
          this.sendSapPacketForRuntime(rt, false);
        }
      }, this.config.sapAnnounceIntervalSec * 1000);

      // Monotonic real-time RTP packet scheduler
      this.rtpTimer = setInterval(() => {
        if (!this.running) return;
        const currentNs = process.hrtime.bigint();
        const nowMs = Date.now();
        for (const rt of this.txRuntimes) {
          const { intervalNs, samplesPerCh } = rt;
          let sent = 0;
          let lastPayload: Uint8Array | null = null;
          while (currentNs >= rt.nextSendNs && sent < 16) {
            const pcm = generatePcmFrameSamples(
              samplesPerCh,
              rt.cfg.channels,
              rt.cfg.sampleRate,
              rt.cfg.signalSource,
              rt.genState
            );
            const packet = encodeRtpAudioPacket({
              payloadType: rt.cfg.payloadType,
              sequenceNumber: rt.sequenceNumber,
              timestamp: rt.timestamp,
              ssrc: rt.ssrc,
              encoding: rt.cfg.encoding,
              samples: pcm,
            });
            rt.sequenceNumber = (rt.sequenceNumber + 1) & 0xffff;
            rt.timestamp = (rt.timestamp + samplesPerCh) >>> 0;
            rt.nextSendNs += intervalNs;
            sent++;

            rt.socket.send(packet, rt.cfg.port, rt.cfg.address, (err) => {
              if (err) {
                rt.lastError = err.message;
              } else {
                rt.lastError = undefined;
              }
            });

            rt.packets++;
            rt.bytes += packet.length;
            rt.bitrateWindowBytes += packet.length;
            rt.lastPacketMs = nowMs;
            lastPayload = packet.subarray(12);
          }

          if (
            lastPayload &&
            (rt.lastMeterMs === 0 || nowMs - rt.lastMeterMs >= METER_REFRESH_INTERVAL_MS)
          ) {
            rt.levels = measurePcmPayloadLevels(
              lastPayload,
              rt.cfg.channels,
              rt.cfg.encoding
            );
            rt.lastMeterMs = nowMs;
          }

          if (currentNs - rt.nextSendNs > intervalNs * 16n) {
            rt.nextSendNs = currentNs;
          }

          const elapsedMs = nowMs - rt.bitrateWindowStartMs;
          if (elapsedMs >= 1000) {
            rt.bitrateMbps = Number((((rt.bitrateWindowBytes * 8) / elapsedMs) / 1000).toFixed(3));
            rt.bitrateWindowBytes = 0;
            rt.bitrateWindowStartMs = nowMs;
          }
        }
      }, 1);
    }
  }

  private async startRxStreams(): Promise<void> {
    const enabledRx = this.config.rxStreams.filter((s) => s.enabled);
    for (const cfg of enabledRx) {
      await new Promise<void>((resolve) => {
        const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        const rt: RxRuntime = {
          cfg,
          socket: sock,
          packets: 0,
          bytes: 0,
          lostPackets: 0,
          outOfOrderPackets: 0,
          lastSeq: null,
          jitterSamples: 0,
          transitSamples: null,
          jitterUs: 0,
          bitrateWindowBytes: 0,
          bitrateWindowStartMs: Date.now(),
          bitrateMbps: 0,
          levels: this.createSilentMeters(cfg.channels),
          lastMeterMs: 0,
          active: false,
        };
        this.rxRuntimes.push(rt);

        let settled = false;
        const done = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };

        sock.on('error', (err) => {
          rt.lastError = err.message;
          rt.active = false;
          this.warnings.push(`Rx "${cfg.name}" (${cfg.address}:${cfg.port}): ${err.message}`);
          done();
        });

        sock.on('message', (msg) => {
          const decoded = decodeRtpAudioPacket(msg);
          if (!decoded) return;
          if (decoded.header.payloadType !== cfg.payloadType) return;

          const nowMs = performance.now();
          const nowWall = Date.now();
          rt.packets++;
          rt.bytes += msg.length;
          rt.bitrateWindowBytes += msg.length;
          rt.lastPacketMs = nowWall;

          if (rt.lastSeq !== null) {
            const delta = rtpSequenceDelta(decoded.header.sequenceNumber, rt.lastSeq);
            if (delta > 1) {
              rt.lostPackets += delta - 1;
              rt.lastSeq = decoded.header.sequenceNumber;
            } else if (delta === 1) {
              rt.lastSeq = decoded.header.sequenceNumber;
            } else if (delta < 0) {
              rt.outOfOrderPackets++;
            }
          } else {
            rt.lastSeq = decoded.header.sequenceNumber;
          }

          const jitter = updateRfc3550JitterUs(
            rt.jitterSamples,
            rt.transitSamples,
            nowMs,
            decoded.header.timestamp,
            cfg.sampleRate
          );
          rt.jitterSamples = jitter.jitterSamples;
          rt.transitSamples = jitter.transitSamples;
          rt.jitterUs = jitter.jitterUs;

          if (rt.lastMeterMs === 0 || nowWall - rt.lastMeterMs >= METER_REFRESH_INTERVAL_MS) {
            const expectedBps = bytesPerSample(cfg.encoding);
            if (decoded.payload.length >= cfg.channels * expectedBps) {
              rt.levels = measurePcmPayloadLevels(decoded.payload, cfg.channels, cfg.encoding);
              rt.lastMeterMs = nowWall;
            }
          }

          const elapsedWall = nowWall - rt.bitrateWindowStartMs;
          if (elapsedWall >= 1000) {
            rt.bitrateMbps = Number((((rt.bitrateWindowBytes * 8) / elapsedWall) / 1000).toFixed(3));
            rt.bitrateWindowBytes = 0;
            rt.bitrateWindowStartMs = nowWall;
          }
        });

        const bindHost = isAllowedMulticastIpv4(cfg.address) ? '0.0.0.0' : cfg.address;
        sock.bind(cfg.port, bindHost, () => {
          rt.active = true;
          if (isAllowedMulticastIpv4(cfg.address)) {
            try {
              if (this.config.bindIp !== '127.0.0.1') {
                sock.addMembership(cfg.address, this.config.bindIp);
              } else {
                sock.addMembership(cfg.address);
              }
            } catch (err) {
              const msg = (err as Error).message;
              rt.lastError = `Multicast join: ${msg}`;
              this.warnings.push(`Rx "${cfg.name}" join ${cfg.address}: ${msg}`);
            }
          }
          done();
        });
      });
    }
  }

  private async startDanteBridge(): Promise<void> {
    // Optional Dante ARC UDP responder
    await new Promise<void>((resolve) => {
      const arc = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      arc.on('error', (err) => {
        this.warnings.push(`Bridge Dante ARC (${this.config.bindIp}:${this.config.danteArcPort}): ${err.message}`);
        try {
          arc.close();
        } catch {
          // ignore
        }
        if (this.arcSocket === arc) this.arcSocket = null;
        done();
      });

      arc.on('message', (msg, rinfo) => {
        const hdr = decodeArcHeader(msg);
        if (!hdr.valid) return;
        let reply: Buffer | null = null;
        switch (hdr.opcode) {
          case ARC_OPCODES.GET_DEVICE_NAME: {
            const p = Buffer.from(`${this.arcDeviceName}\0`, 'utf8');
            reply = makeArcReply(hdr.sequenceId, hdr.opcode, 0x0001, p);
            break;
          }
          case ARC_OPCODES.SET_DEVICE_NAME: {
            const next = readCString(msg, 10);
            if (isValidDanteLabel(next)) {
              this.arcDeviceName = next;
              reply = makeArcReply(hdr.sequenceId, hdr.opcode, 0x0001);
            } else {
              reply = makeArcReply(hdr.sequenceId, hdr.opcode, 0x0002);
            }
            break;
          }
          case ARC_OPCODES.GET_CHANNEL_COUNT: {
            const p = Buffer.alloc(4);
            p.writeUInt16BE(this.arcTxLabels.length, 0);
            p.writeUInt16BE(this.arcRxLabels.length, 2);
            reply = makeArcReply(hdr.sequenceId, hdr.opcode, 0x0001, p);
            break;
          }
          case ARC_OPCODES.GET_TX_CHANNELS: {
            const start = msg.length >= 14 ? msg.readUInt16BE(12) : 1;
            const ids: number[] = [];
            for (let i = start; i <= Math.min(this.arcTxLabels.length, start + 15); i++) {
              ids.push(i);
            }
            const headerLen = 12 + ids.length * 4;
            const strParts: Buffer[] = [];
            const entries: Array<{ id: number; off: number }> = [];
            let cursor = headerLen;
            for (const id of ids) {
              const sb = Buffer.from(`${this.arcTxLabels[id - 1]}\0`, 'utf8');
              entries.push({ id, off: cursor });
              strParts.push(sb);
              cursor += sb.length;
            }
            const out = Buffer.alloc(cursor);
            out.writeUInt16BE(0x27ff, 0);
            out.writeUInt16BE(cursor, 2);
            out.writeUInt16BE(hdr.sequenceId & 0xffff, 4);
            out.writeUInt16BE(hdr.opcode & 0xffff, 6);
            out.writeUInt16BE(0x0001, 8);
            out.writeUInt16BE(entries.length, 10);
            entries.forEach((e, idx) => {
              out.writeUInt16BE(e.id, 12 + idx * 4);
              out.writeUInt16BE(e.off, 14 + idx * 4);
            });
            let pos = headerLen;
            for (const sb of strParts) {
              sb.copy(out, pos);
              pos += sb.length;
            }
            reply = out;
            break;
          }
          case ARC_OPCODES.GET_RX_CHANNELS: {
            const start = msg.length >= 14 ? msg.readUInt16BE(12) : 1;
            const ids: number[] = [];
            for (let i = start; i <= Math.min(this.arcRxLabels.length, start + 15); i++) {
              ids.push(i);
            }
            const headerLen = 12 + ids.length * 8;
            const strParts: Buffer[] = [];
            const entries: Array<{ id: number; lblOff: number; txChOff: number; txDevOff: number }> = [];
            let cursor = headerLen;
            for (const id of ids) {
              const lb = Buffer.from(`${this.arcRxLabels[id - 1]}\0`, 'utf8');
              const lblOff = cursor;
              strParts.push(lb);
              cursor += lb.length;
              let txChOff = 0;
              let txDevOff = 0;
              const sub = this.arcSubscriptions.get(id);
              if (sub?.txChannelLabel && sub?.txDeviceName) {
                const cb = Buffer.from(`${sub.txChannelLabel}\0`, 'utf8');
                txChOff = cursor;
                strParts.push(cb);
                cursor += cb.length;
                const db = Buffer.from(`${sub.txDeviceName}\0`, 'utf8');
                txDevOff = cursor;
                strParts.push(db);
                cursor += db.length;
              }
              entries.push({ id, lblOff, txChOff, txDevOff });
            }
            const out = Buffer.alloc(cursor);
            out.writeUInt16BE(0x27ff, 0);
            out.writeUInt16BE(cursor, 2);
            out.writeUInt16BE(hdr.sequenceId & 0xffff, 4);
            out.writeUInt16BE(hdr.opcode & 0xffff, 6);
            out.writeUInt16BE(0x0001, 8);
            out.writeUInt16BE(entries.length, 10);
            entries.forEach((e, idx) => {
              const base = 12 + idx * 8;
              out.writeUInt16BE(e.id, base);
              out.writeUInt16BE(e.lblOff, base + 2);
              out.writeUInt16BE(e.txChOff, base + 4);
              out.writeUInt16BE(e.txDevOff, base + 6);
            });
            let pos = headerLen;
            for (const sb of strParts) {
              sb.copy(out, pos);
              pos += sb.length;
            }
            reply = out;
            break;
          }
          case ARC_OPCODES.ADD_SUBSCRIPTION: {
            if (msg.length < 16) {
              reply = makeArcReply(hdr.sequenceId, hdr.opcode, 0x0002);
              break;
            }
            const rxId = msg.readUInt16BE(10);
            const chOff = msg.readUInt16BE(12);
            const devOff = msg.readUInt16BE(14);
            const txChannelLabel = readCString(msg, chOff);
            const txDeviceName = readCString(msg, devOff);
            if (
              rxId >= 1 &&
              rxId <= this.arcRxLabels.length &&
              isValidDanteLabel(txChannelLabel) &&
              isValidDanteLabel(txDeviceName)
            ) {
              this.arcSubscriptions.set(rxId, { txChannelLabel, txDeviceName });
              reply = makeArcReply(hdr.sequenceId, hdr.opcode, 0x0001);
            } else {
              reply = makeArcReply(hdr.sequenceId, hdr.opcode, 0x0002);
            }
            break;
          }
          case ARC_OPCODES.CLEAR_SUBSCRIPTION: {
            const rxId = msg.length >= 12 ? msg.readUInt16BE(10) : 0;
            if (rxId >= 1 && rxId <= this.arcRxLabels.length) {
              this.arcSubscriptions.delete(rxId);
              reply = makeArcReply(hdr.sequenceId, hdr.opcode, 0x0001);
            } else {
              reply = makeArcReply(hdr.sequenceId, hdr.opcode, 0x0002);
            }
            break;
          }
          case ARC_OPCODES.SET_TX_CHANNEL_NAME: {
            const chId = msg.length >= 12 ? msg.readUInt16BE(10) : 0;
            const label = msg.length >= 13 ? readCString(msg, 12) : '';
            if (chId >= 1 && chId <= this.arcTxLabels.length && isValidDanteLabel(label)) {
              this.arcTxLabels[chId - 1] = label;
              reply = makeArcReply(hdr.sequenceId, hdr.opcode, 0x0001);
            } else {
              reply = makeArcReply(hdr.sequenceId, hdr.opcode, 0x0002);
            }
            break;
          }
          case ARC_OPCODES.SET_RX_CHANNEL_NAME: {
            const chId = msg.length >= 12 ? msg.readUInt16BE(10) : 0;
            const label = msg.length >= 13 ? readCString(msg, 12) : '';
            if (chId >= 1 && chId <= this.arcRxLabels.length && isValidDanteLabel(label)) {
              this.arcRxLabels[chId - 1] = label;
              reply = makeArcReply(hdr.sequenceId, hdr.opcode, 0x0001);
            } else {
              reply = makeArcReply(hdr.sequenceId, hdr.opcode, 0x0002);
            }
            break;
          }
          default:
            reply = makeArcReply(hdr.sequenceId, hdr.opcode, 0x0001);
            break;
        }
        if (reply) {
          arc.send(reply, rinfo.port, rinfo.address);
        }
      });

      arc.bind(this.config.danteArcPort, this.config.bindIp, () => {
        this.arcSocket = arc;
        done();
      });
    });

    // Optional ConMon UDP telemetry responder reporting real RTP jitter & levels
    await new Promise<void>((resolve) => {
      const cm = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      cm.on('error', (err) => {
        this.warnings.push(`Bridge ConMon (${this.config.bindIp}:${this.config.danteConmonPort}): ${err.message}`);
        try {
          cm.close();
        } catch {
          // ignore
        }
        if (this.conmonSocket === cm) this.conmonSocket = null;
        done();
      });

      cm.on('message', (msg, rinfo) => {
        if (msg.length < 8) return;
        const head = msg.readUInt16BE(0);
        const seq = msg.readUInt16BE(4);
        const op = msg.readUInt16BE(6);
        if (head !== CONMON_HEADER || op !== CONMON_TELEMETRY_OPCODE) return;

        const txLevelsDb: number[] = [];
        for (const rt of this.txRuntimes) {
          for (const m of rt.levels) txLevelsDb.push(m.peakDbfs);
        }
        while (txLevelsDb.length < this.arcTxLabels.length) txLevelsDb.push(-96);

        const rxLevelsDb: number[] = [];
        let maxJitterUs = 0;
        let droppedPackets = 0;
        for (const rt of this.rxRuntimes) {
          maxJitterUs = Math.max(maxJitterUs, rt.jitterUs);
          droppedPackets += rt.lostPackets;
          for (const m of rt.levels) rxLevelsDb.push(m.peakDbfs);
        }
        while (rxLevelsDb.length < this.arcRxLabels.length) rxLevelsDb.push(-96);

        const reply = encodeConMonTelemetryReply(seq, {
          temperatureC: 35.0,
          uptimeHours: Number(((Date.now() - this.arcUptimeStartMs) / 3_600_000).toFixed(2)),
          offsetUs: 0.0,
          jitterUs: maxJitterUs,
          frequencyOffsetPpm: 0.0,
          primaryLinkUp: true,
          secondaryLinkUp: false,
          primarySpeedMbps: 1000,
          secondarySpeedMbps: 0,
          rxErrors: 0,
          txErrors: 0,
          crcErrors: 0,
          droppedPackets,
          latencyHistogram: [92, 6, 2, 0, 0, 0],
          txLevelsDb: txLevelsDb.slice(0, this.arcTxLabels.length),
          rxLevelsDb: rxLevelsDb.slice(0, this.arcRxLabels.length),
        });
        cm.send(reply, rinfo.port, rinfo.address);
      });

      cm.bind(this.config.danteConmonPort, this.config.bindIp, () => {
        this.conmonSocket = cm;
        done();
      });
    });
  }
}

export const virtualSoundcardManager = new VirtualSoundcardManager();
