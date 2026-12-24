import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import dgram from 'dgram';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import {
  ALLOWED_ENCODINGS,
  ALLOWED_LATENCIES_MS,
  ALLOWED_SAMPLE_RATES,
  buildMdnsPtrQueryBytes,
  decodeArcChannelCountReply,
  decodeArcDeviceNameReply,
  decodeArcHeader,
  decodeArcRxChannelsReply,
  decodeArcTxChannelsReply,
  decodeConMonTelemetryReply,
  encodeArcAddMulticastFlow,
  encodeArcAddSubscription,
  encodeArcClearSubscription,
  encodeArcDeleteMulticastFlow,
  encodeArcGetChannelCount,
  encodeArcGetDeviceName,
  encodeArcGetRxChannels,
  encodeArcGetTxChannels,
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
  encodeConMonTelemetryRequest,
  formatWireHexDump,
  isAllowedAes67Prefix,
  isAllowedDanteTargetIp,
  isAllowedMulticastIpv4,
  isStrictIpv4,
  isValidDanteLabel,
  isValidPin,
  parseAvahiBrowseOutput,
  parseMdnsResponseBytes,
  type DiscoveredMdnsService,
} from './src/utils/danteWire.ts';
import {
  validateVirtualSoundcardConfig,
  virtualSoundcardManager,
} from './src/server/virtualSoundcardService.ts';
import {
  commandExistsOnPlatform,
  formatMissingHostToolNotes,
  isWindowsPlatform,
  resolveDataDir,
} from './src/server/platform.ts';
import {
  expandAllowedSubnetTargets,
  sortDiscoveryResults,
  type SubnetDiscoveryRecord,
} from './src/utils/subnetScanner.ts';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const app = express();
app.use(express.json({ limit: '2mb' }));

// Persistent preset store (Linux: .data, Windows: %LOCALAPPDATA%\DanteControlLinux)
const DATA_DIR = resolveDataDir(__dirname);
const PRESETS_FILE = path.join(DATA_DIR, 'presets.json');

interface PresetRecord {
  id: string;
  name: string;
  updatedAt: string;
  deviceCount: number;
  subscriptionCount: number;
  xml: string;
}

function readPresets(): PresetRecord[] {
  try {
    if (!fs.existsSync(PRESETS_FILE)) return [];
    const raw = fs.readFileSync(PRESETS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writePresets(presets: PresetRecord[]): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(PRESETS_FILE, JSON.stringify(presets, null, 2), 'utf8');
}

async function commandExists(cmd: string): Promise<boolean> {
  return commandExistsOnPlatform(cmd, 1500);
}

interface ArcExchangeResult {
  status: 'reply' | 'timeout' | 'error';
  rttMs?: number;
  txHex: string;
  rxBuf?: Buffer;
  rxHex?: string;
  errorMessage?: string;
}

interface PacketTrace {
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

function makePacketTrace(
  direction: 'TX' | 'RX',
  protocol: PacketTrace['protocol'],
  port: number,
  target: string,
  opcodeName: string,
  bytes: Uint8Array,
  summary: string
): PacketTrace {
  return {
    id: `pkt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    direction,
    protocol,
    port,
    target,
    opcodeName,
    length: bytes.length,
    summary,
    hexDump: formatWireHexDump(bytes),
  };
}

function clampPort(raw: unknown, fallback = 4440): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1024 || n > 65535) return fallback;
  return n;
}

function clampTimeout(raw: unknown, fallback = 900): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(2500, Math.max(200, Math.round(n)));
}

function sendArcExchange(
  ip: string,
  port: number,
  frame: Uint8Array,
  timeoutMs = 800
): Promise<ArcExchangeResult> {
  const txBuf = Buffer.from(frame);
  const txHex = formatWireHexDump(txBuf);
  const startedAt = Date.now();

  return new Promise((resolve) => {
    let settled = false;
    const socket = dgram.createSocket('udp4');
    let timer: NodeJS.Timeout | undefined;

    const finish = (result: ArcExchangeResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // already closed
      }
      resolve(result);
    };

    socket.on('error', (err) => {
      finish({ status: 'error', txHex, errorMessage: err.message });
    });

    socket.on('message', (msg) => {
      finish({
        status: 'reply',
        rttMs: Date.now() - startedAt,
        txHex,
        rxBuf: msg,
        rxHex: formatWireHexDump(msg),
      });
    });

    timer = setTimeout(() => {
      finish({ status: 'timeout', txHex });
    }, timeoutMs);

    try {
      socket.send(txBuf, 0, txBuf.length, port, ip, (err) => {
        if (err) {
          finish({ status: 'error', txHex, errorMessage: err.message });
        }
      });
    } catch (err) {
      finish({
        status: 'error',
        txHex,
        errorMessage: err instanceof Error ? err.message : 'Errore invio UDP',
      });
    }
  });
}

function browseMdnsRaw(
  serviceName: string,
  listenMs = 1100
): Promise<{
  status: 'ok' | 'sandbox';
  queryBytes: Uint8Array;
  queryHex: string;
  responses: Array<{ fromIp: string; size: number; textPreview: string }>;
  services: DiscoveredMdnsService[];
  note: string;
}> {
  const queryBytes = buildMdnsPtrQueryBytes(serviceName);
  const queryHex = formatWireHexDump(queryBytes);
  const queryBuf = Buffer.from(queryBytes);
  const responses: Array<{ fromIp: string; size: number; textPreview: string }> = [];
  const discovered: DiscoveredMdnsService[] = [];
  const seenPackets = new Set<string>();
  const seenServices = new Set<string>();

  return new Promise((resolve) => {
    let settled = false;
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let timer: NodeJS.Timeout | undefined;

    const finish = (status: 'ok' | 'sandbox', note: string) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // already closed
      }
      resolve({ status, queryBytes, queryHex, responses, services: discovered, note });
    };

    socket.on('error', (err) => {
      finish(
        'sandbox',
        `Multicast mDNS (224.0.0.251:5353) non disponibile in questo ambiente (${err.message}). Query binaria RFC-6762 pronta per l'ispezione.`
      );
    });

    socket.on('message', (msg, rinfo) => {
      if (responses.length >= 32) return;
      const key = `${rinfo.address}:${msg.length}`;
      if (!seenPackets.has(key)) {
        seenPackets.add(key);
        const preview = msg
          .toString('latin1')
          .replace(/[^\x20-\x7E]+/g, ' ')
          .trim()
          .slice(0, 120);
        responses.push({
          fromIp: rinfo.address,
          size: msg.length,
          textPreview: preview || '(risposta binaria)',
        });
      }

      const parsed = parseMdnsResponseBytes(msg);
      for (const svc of parsed) {
        const ip = svc.ip || (isAllowedDanteTargetIp(rinfo.address) ? rinfo.address : undefined);
        const sKey = `${ip ?? ''}:${svc.instanceName.toLowerCase()}`;
        if (!seenServices.has(sKey)) {
          seenServices.add(sKey);
          discovered.push({ ...svc, ip });
        }
      }
    });

    socket.bind(0, () => {
      try {
        socket.setMulticastTTL(255);
      } catch {
        // ignore if restricted
      }

      timer = setTimeout(() => {
        const note =
          responses.length > 0
            ? `Rilevate ${responses.length} risposte mDNS (${discovered.length} servizi _netaudio-arc._udp decodificati).`
            : 'Query mDNS multicast inviata a 224.0.0.251:5353: nessun dispositivo Dante ha risposto su questo segmento LAN.';
        finish(responses.length > 0 ? 'ok' : 'sandbox', note);
      }, listenMs);

      socket.send(queryBuf, 0, queryBuf.length, 5353, '224.0.0.251', (err) => {
        if (err) {
          finish(
            'sandbox',
            `Invio multicast mDNS limitato dall'host (${err.message}). Frame RFC-6762 catturato.`
          );
        }
      });
    });
  });
}

function parseSampleRate(raw?: string): 44100 | 48000 | 88200 | 96000 | 176400 | 192000 {
  const n = Number(raw);
  if ((ALLOWED_SAMPLE_RATES as readonly number[]).includes(n)) {
    return n as 44100 | 48000 | 88200 | 96000 | 176400 | 192000;
  }
  return 48000;
}

async function interrogateDanteDevice(
  ip: string,
  port: number,
  meta?: Partial<DiscoveredMdnsService>,
  discoveredVia: 'avahi' | 'mdns-raw' | 'udp-ip' | 'subnet-arc' = 'udp-ip',
  conmonPort = 8700
): Promise<{
  ok: boolean;
  status: 'reply' | 'timeout' | 'error';
  rttMs?: number;
  device?: Record<string, unknown>;
  packets: PacketTrace[];
  note: string;
}> {
  const packets: PacketTrace[] = [];
  const target = `${ip}:${port}`;
  let seq = Math.floor(Math.random() * 60000) + 1;

  // 1) GetDeviceName (0x1002)
  const nameFrame = encodeArcGetDeviceName(seq++);
  packets.push(makePacketTrace('TX', 'ARC', port, target, 'GET_DEVICE_NAME', nameFrame, `GET_DEVICE_NAME → ${target}`));
  const nameRes = await sendArcExchange(ip, port, nameFrame, 750);
  if (nameRes.status !== 'reply' || !nameRes.rxBuf) {
    return {
      ok: false,
      status: nameRes.status,
      packets,
      note:
        nameRes.status === 'timeout'
          ? `Nessuna risposta ARC da ${target} entro 750 ms.`
          : `Errore UDP verso ${target}: ${nameRes.errorMessage || 'errore socket'}.`,
    };
  }
  const resolvedName = decodeArcDeviceNameReply(nameRes.rxBuf) || meta?.instanceName || `Dante-${ip.split('.').pop()}`;
  packets.push(
    makePacketTrace('RX', 'ARC', port, target, 'GET_DEVICE_NAME_REPLY', nameRes.rxBuf, `DEVICE_NAME "${resolvedName}" (${nameRes.rttMs ?? 0} ms)`)
  );

  // 2) GetChannelCount (0x1000)
  const countFrame = encodeArcGetChannelCount(seq++);
  packets.push(makePacketTrace('TX', 'ARC', port, target, 'GET_CHANNEL_COUNT', countFrame, `GET_CHANNEL_COUNT → ${target}`));
  const countRes = await sendArcExchange(ip, port, countFrame, 600);
  let txCount = 0;
  let rxCount = 0;
  if (countRes.status === 'reply' && countRes.rxBuf) {
    const parsedCount = decodeArcChannelCountReply(countRes.rxBuf);
    if (parsedCount) {
      txCount = parsedCount.txCount;
      rxCount = parsedCount.rxCount;
    }
    packets.push(
      makePacketTrace(
        'RX',
        'ARC',
        port,
        target,
        'GET_CHANNEL_COUNT_REPLY',
        countRes.rxBuf,
        parsedCount ? `CHANNELS Tx=${txCount} / Rx=${rxCount}` : 'Risposta conteggio canali non standard'
      )
    );
  }

  // 3) Read Tx channels (0x2000), paginated up to 64
  const txChannels: Array<{ id: number; label: string }> = [];
  const txLimit = Math.min(64, txCount > 0 ? txCount : 16);
  for (let start = 1; start <= txLimit; start += 16) {
    const f = encodeArcGetTxChannels(seq++, start);
    const res = await sendArcExchange(ip, port, f, 550);
    if (res.status !== 'reply' || !res.rxBuf) break;
    const batch = decodeArcTxChannelsReply(res.rxBuf);
    if (batch.length === 0) break;
    for (const ch of batch) {
      if (!txChannels.some((existing) => existing.id === ch.id)) txChannels.push(ch);
    }
    if (batch.length < 16) break;
  }
  if (txChannels.length === 0 && txCount > 0) {
    for (let i = 1; i <= Math.min(64, txCount); i++) {
      txChannels.push({ id: i, label: String(i).padStart(2, '0') });
    }
  }

  // 4) Read Rx channels + active subscriptions (0x3000), paginated up to 64
  const rxChannels: Array<{ id: number; label: string }> = [];
  const subscriptions: Array<{
    rxChannelId: number;
    txDeviceName: string;
    txChannelLabel: string;
    createdAt: string;
  }> = [];
  const nowIso = new Date().toISOString();
  const rxLimit = Math.min(64, rxCount > 0 ? rxCount : 16);
  for (let start = 1; start <= rxLimit; start += 16) {
    const f = encodeArcGetRxChannels(seq++, start);
    const res = await sendArcExchange(ip, port, f, 550);
    if (res.status !== 'reply' || !res.rxBuf) break;
    const batch = decodeArcRxChannelsReply(res.rxBuf);
    if (batch.length === 0) break;
    for (const ch of batch) {
      if (!rxChannels.some((existing) => existing.id === ch.id)) {
        rxChannels.push({ id: ch.id, label: ch.label });
      }
      if (ch.txChannelLabel && ch.txDeviceName) {
        subscriptions.push({
          rxChannelId: ch.id,
          txDeviceName: ch.txDeviceName,
          txChannelLabel: ch.txChannelLabel,
          createdAt: nowIso,
        });
      }
    }
    if (batch.length < 16) break;
  }
  if (rxChannels.length === 0 && rxCount > 0) {
    for (let i = 1; i <= Math.min(64, rxCount); i++) {
      rxChannels.push({ id: i, label: String(i).padStart(2, '0') });
    }
  }

  // 5) Best-effort live ConMon telemetry poll (UDP 8700)
  const cmFrame = encodeConMonTelemetryRequest(seq++);
  const cmRes = await sendArcExchange(ip, conmonPort, cmFrame, 450);
  const telemetry =
    cmRes.status === 'reply' && cmRes.rxBuf ? decodeConMonTelemetryReply(cmRes.rxBuf) : undefined;
  if (telemetry && cmRes.rxBuf) {
    packets.push(
      makePacketTrace(
        'RX',
        'ConMon',
        conmonPort,
        `${ip}:${conmonPort}`,
        'TELEMETRY_REPLY',
        cmRes.rxBuf,
        `Temp ${telemetry.temperatureC.toFixed(1)}°C · Offset ${telemetry.offsetUs.toFixed(2)} µs · Jitter ${telemetry.jitterUs.toFixed(2)} µs`
      )
    );
  }

  const txWithLevels = txChannels
    .sort((a, b) => a.id - b.id)
    .map((ch, idx) =>
      telemetry && typeof telemetry.txLevelsDb[idx] === 'number'
        ? { ...ch, signalDb: telemetry.txLevelsDb[idx] }
        : ch
    );
  const rxWithLevels = rxChannels
    .sort((a, b) => a.id - b.id)
    .map((ch, idx) =>
      telemetry && typeof telemetry.rxLevelsDb[idx] === 'number'
        ? { ...ch, signalDb: telemetry.rxLevelsDb[idx] }
        : ch
    );

  const txt = meta?.txt ?? {};
  const device = {
    id: `lan-${ip.replaceAll('.', '-')}`,
    name: resolvedName,
    manufacturer: txt.mf || 'Dante Hardware',
    model: txt.model || txt.prod_name || 'ARC Device',
    productVersion: txt.router_vers || txt.version || 'N/D',
    danteVersion: txt.arcp_vers || txt.router_vers || 'ARC',
    firmwareVersion: txt.router_vers || 'N/D',
    switchMode: telemetry?.secondaryLinkUp ? 'Redundant' : 'Switched',
    sampleRate: parseSampleRate(txt.rate),
    encoding: 'PCM24',
    latencyMs: 1.0,
    maxTxFlows: Math.max(8, Math.ceil(Math.max(txChannels.length, 4) / 2)),
    maxRxFlows: Math.max(8, Math.ceil(Math.max(rxChannels.length, 4) / 2)),
    txChannels: txWithLevels,
    rxChannels: rxWithLevels,
    subscriptions,
    multicastFlows: [],
    primaryNet: {
      mode: ip.startsWith('169.254.') ? 'DHCP' : 'Static',
      ip,
      subnetMask: ip.startsWith('169.254.') ? '255.255.0.0' : '255.255.255.0',
      gateway: '',
      mac: '00:00:00:00:00:00',
      linkUp: telemetry ? telemetry.primaryLinkUp : true,
      linkSpeedMbps: telemetry ? telemetry.primarySpeedMbps : 1000,
      duplex: telemetry && !telemetry.primaryLinkUp ? 'None' : 'Full',
      rxErrors: telemetry?.rxErrors ?? 0,
      txErrors: telemetry?.txErrors ?? 0,
      crcErrors: telemetry?.crcErrors ?? 0,
      droppedPackets: telemetry?.droppedPackets ?? 0,
    },
    secondaryNet: {
      mode: 'DHCP',
      ip: '',
      subnetMask: '',
      gateway: '',
      mac: '00:00:00:00:00:00',
      linkUp: telemetry?.secondaryLinkUp ?? false,
      linkSpeedMbps: telemetry?.secondarySpeedMbps ?? 0,
      duplex: telemetry?.secondaryLinkUp ? 'Full' : 'None',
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
      offsetUs: telemetry?.offsetUs ?? 0,
      jitterUs: telemetry?.jitterUs ?? 0,
      frequencyOffsetPpm: telemetry?.frequencyOffsetPpm ?? 0,
      grandmasterChanges: 0,
    },
    aes67: {
      supported: true,
      enabled: false,
      prefix: '239.69',
      sapIntervalSec: 30,
    },
    security: {
      locked: false,
      pin: '0000',
    },
    identifying: false,
    uptimeHours: telemetry?.uptimeHours ?? 0,
    temperatureC: telemetry?.temperatureC ?? 0,
    latencyHistogram: telemetry?.latencyHistogram ?? [0, 0, 0, 0, 0, 0],
    arcPort: port,
    conmonPort,
    lastSyncAt: nowIso,
    lastSyncStatus: 'ack',
    discoveredVia,
  };

  return {
    ok: true,
    status: 'reply',
    rttMs: nameRes.rttMs,
    device,
    packets,
    note: `Sincronizzato "${resolvedName}" (${ip}) — ${txChannels.length} Tx / ${rxChannels.length} Rx, ${subscriptions.length} sottoscrizioni attive${telemetry ? `, ConMon OK (${telemetry.temperatureC.toFixed(1)}°C)` : ''}.`,
  };
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    platform: os.platform(),
    arch: os.arch(),
    hostname: os.hostname(),
    release: os.release(),
  });
});

app.get('/api/network/interfaces', (_req, res) => {
  const raw = os.networkInterfaces();
  const interfaces: {
    name: string;
    address: string;
    netmask: string;
    mac: string;
    cidr: string | null;
    family: string;
    internal: boolean;
  }[] = [];

  for (const [name, entries] of Object.entries(raw)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4') {
        interfaces.push({
          name,
          address: entry.address,
          netmask: entry.netmask,
          mac: entry.mac,
          cidr: entry.cidr,
          family: entry.family,
          internal: entry.internal,
        });
      }
    }
  }

  res.json({
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    interfaces,
  });
});

app.post('/api/network/scan', async (req, res) => {
  const ifaceRaw = typeof req.body?.interfaceName === 'string' ? req.body.interfaceName : 'eth0';
  const interfaceName = /^[A-Za-z0-9_.:-]{1,20}$/.test(ifaceRaw) ? ifaceRaw : 'eth0';

  const [avahiAvailable, ptp4lAvailable, pipewireAvailable] = await Promise.all([
    commandExists('avahi-browse'),
    commandExists('ptp4l'),
    commandExists('pw-cli'),
  ]);

  const notes: string[] = [];
  let discoveredCount = 0;
  let rawOutput = '';
  let mode: 'live' | 'sandbox' = 'sandbox';

  if (avahiAvailable) {
    try {
      const { stdout } = await execFileAsync(
        'avahi-browse',
        ['-t', '-p', '_netaudio-arc._udp'],
        { timeout: 2500 }
      );
      mode = 'live';
      rawOutput = stdout.trim();
      const lines = rawOutput.split('\n').filter((l) => l.startsWith('+') || l.startsWith('='));
      discoveredCount = lines.length;
      notes.push(
        discoveredCount > 0
          ? `Trovati ${discoveredCount} annunci mDNS _netaudio-arc._udp sulla rete locale.`
          : 'Scansione Avahi completata: nessun dispositivo hardware Dante rilevato su questo segmento LAN.'
      );
    } catch {
      notes.push('Demone Avahi presente ma non attivo o inaccessibile in questo ambiente.');
    }
  } else {
    notes.push(formatMissingHostToolNotes('avahi'));
  }

  if (!ptp4lAvailable) {
    notes.push(formatMissingHostToolNotes('ptp4l'));
  } else {
    notes.push('linuxptp (ptp4l) disponibile per clock sync PTPv2 su Linux.');
  }

  if (!pipewireAvailable) {
    notes.push(formatMissingHostToolNotes('pipewire'));
  } else {
    notes.push('PipeWire rilevato: pronto per bridge AES67 / SAP.');
  }

  res.json({
    mode,
    timestamp: new Date().toISOString(),
    interfaceUsed: interfaceName,
    avahiAvailable,
    ptp4lAvailable,
    pipewireAvailable,
    discoveredCount,
    notes,
    rawOutput: rawOutput || undefined,
  });
});

app.get('/api/presets', (_req, res) => {
  res.json({ presets: readPresets() });
});

app.post('/api/presets', (req, res) => {
  const { name, xml, deviceCount, subscriptionCount } = req.body ?? {};
  if (typeof name !== 'string' || name.trim().length === 0 || name.trim().length > 64) {
    res.status(400).json({ error: 'Nome preset non valido (1-64 caratteri).' });
    return;
  }
  if (typeof xml !== 'string' || !xml.includes('<preset')) {
    res.status(400).json({ error: 'Contenuto XML preset non valido.' });
    return;
  }

  const presets = readPresets();
  const record: PresetRecord = {
    id: `preset-${Date.now()}`,
    name: name.trim(),
    updatedAt: new Date().toISOString(),
    deviceCount: Number.isFinite(Number(deviceCount)) ? Number(deviceCount) : 0,
    subscriptionCount: Number.isFinite(Number(subscriptionCount)) ? Number(subscriptionCount) : 0,
    xml,
  };

  presets.unshift(record);
  writePresets(presets.slice(0, 30));
  res.status(201).json({ preset: record });
});

app.delete('/api/presets/:id', (req, res) => {
  const id = req.params.id;
  const presets = readPresets();
  const next = presets.filter((p) => p.id !== id);
  if (next.length === presets.length) {
    res.status(404).json({ error: 'Preset non trovato.' });
    return;
  }
  writePresets(next);
  res.json({ ok: true });
});

app.post('/api/dante/probe', async (req, res) => {
  const ipRaw = typeof req.body?.ip === 'string' ? req.body.ip.trim() : '';
  if (!isAllowedDanteTargetIp(ipRaw)) {
    res.status(400).json({
      error: 'Indirizzo IPv4 non valido o non consentito (usare LAN privata, link-local 169.254.x.x o 127.0.0.1).',
    });
    return;
  }

  const timeoutMs = clampTimeout(req.body?.timeoutMs, 900);
  const port = clampPort(req.body?.port, 4440);
  const seq = Math.floor(Math.random() * 65535);
  const frame = encodeArcGetDeviceName(seq);
  const result = await sendArcExchange(ipRaw, port, frame, timeoutMs);

  if (result.status === 'reply' && result.rxBuf) {
    const decodedName = decodeArcDeviceNameReply(result.rxBuf);
    res.json({
      status: 'reply',
      targetIp: ipRaw,
      port,
      rttMs: result.rttMs,
      txHex: result.txHex,
      rxHex: result.rxHex,
      decodedName,
      note: decodedName
        ? `Risposta ARC ricevuta da "${decodedName}" in ${result.rttMs ?? 0} ms.`
        : `Risposta UDP ricevuta (${result.rxBuf.length} byte) in ${result.rttMs ?? 0} ms.`,
    });
    return;
  }

  if (result.status === 'timeout') {
    res.json({
      status: 'timeout',
      targetIp: ipRaw,
      port,
      txHex: result.txHex,
      note: `Nessuna risposta ARC su UDP ${ipRaw}:${port} entro ${timeoutMs} ms (nessun hardware Dante raggiungibile da questo host).`,
    });
    return;
  }

  res.json({
    status: 'error',
    targetIp: ipRaw,
    port,
    txHex: result.txHex,
    note: `Errore socket UDP verso ${ipRaw}:${port} (${result.errorMessage || 'errore sconosciuto'}).`,
  });
});

app.post('/api/dante/mdns-browse', async (_req, res) => {
  const result = await browseMdnsRaw('_netaudio-arc._udp.local', 1100);
  res.json({
    status: result.status,
    service: '_netaudio-arc._udp.local',
    multicastAddress: '224.0.0.251:5353',
    queryHex: result.queryHex,
    responses: result.responses,
    discoveredServices: result.services,
    note: result.note,
  });
});

app.post('/api/dante/discover', async (req, res) => {
  const ifaceRaw = typeof req.body?.interfaceName === 'string' ? req.body.interfaceName : 'eth0';
  const interfaceName = /^[A-Za-z0-9_.:-]{1,20}$/.test(ifaceRaw) ? ifaceRaw : 'eth0';

  const [avahiAvailable, ptp4lAvailable, pipewireAvailable] = await Promise.all([
    commandExists('avahi-browse'),
    commandExists('ptp4l'),
    commandExists('pw-cli'),
  ]);

  const notes: string[] = [];
  const packets: PacketTrace[] = [];
  const candidates = new Map<string, { svc: DiscoveredMdnsService; via: 'avahi' | 'mdns-raw' }>();
  let rawOutput = '';
  let mode: 'live' | 'sandbox' = 'sandbox';

  if (avahiAvailable) {
    try {
      const { stdout } = await execFileAsync(
        'avahi-browse',
        ['-rt', '-p', '_netaudio-arc._udp'],
        { timeout: 3000 }
      );
      mode = 'live';
      rawOutput = stdout.trim();
      const parsed = parseAvahiBrowseOutput(rawOutput);
      for (const svc of parsed) {
        if (svc.ip && isAllowedDanteTargetIp(svc.ip)) {
          candidates.set(svc.ip, { svc, via: 'avahi' });
        }
      }
      notes.push(
        parsed.length > 0
          ? `Avahi ha rilevato ${parsed.length} servizi _netaudio-arc._udp.`
          : 'Avahi attivo: nessun annuncio Dante ricevuto su questa LAN.'
      );
    } catch {
      notes.push('Demone Avahi non attivo o non accessibile in questo ambiente.');
    }
  } else {
    notes.push(
      isWindowsPlatform()
        ? formatMissingHostToolNotes('avahi')
        : 'avahi-utils non installato: eseguita query multicast mDNS raw RFC-6762 su 224.0.0.251:5353.'
    );
  }

  // Always run raw mDNS query too (works even without avahi-daemon)
  const rawMdns = await browseMdnsRaw('_netaudio-arc._udp.local', 1100);
  packets.push(
    makePacketTrace(
      'TX',
      'mDNS',
      5353,
      '224.0.0.251:5353',
      'PTR_QUERY',
      rawMdns.queryBytes,
      `Query mDNS PTR _netaudio-arc._udp.local (${rawMdns.services.length} nodi decodificati)`
    )
  );
  if (rawMdns.status === 'ok') mode = 'live';
  for (const svc of rawMdns.services) {
    if (svc.ip && isAllowedDanteTargetIp(svc.ip) && !candidates.has(svc.ip)) {
      candidates.set(svc.ip, { svc, via: 'mdns-raw' });
    }
  }
  notes.push(rawMdns.note);

  // Interrogate up to 24 discovered devices over UDP 4440
  const devices: Array<Record<string, unknown>> = [];
  const entries = Array.from(candidates.entries()).slice(0, 24);
  for (const [ip, entry] of entries) {
    const port = clampPort(entry.svc.port, 4440);
    const sync = await interrogateDanteDevice(ip, port, entry.svc, entry.via);
    packets.push(...sync.packets);
    if (sync.ok && sync.device) {
      devices.push(sync.device);
      notes.push(sync.note);
    } else {
      notes.push(sync.note);
    }
  }

  res.json({
    mode,
    timestamp: new Date().toISOString(),
    interfaceUsed: interfaceName,
    avahiAvailable,
    ptp4lAvailable,
    pipewireAvailable,
    discoveredCount: devices.length,
    devices,
    packets,
    notes,
    rawOutput: rawOutput || undefined,
  });
});

app.post('/api/dante/subnet-scan', async (req, res) => {
  const cidrRaw = typeof req.body?.cidr === 'string' ? req.body.cidr.trim() : '';
  const expanded = expandAllowedSubnetTargets(cidrRaw);
  if (!expanded.ok) {
    res.status(400).json({ error: expanded.error });
    return;
  }

  const port = clampPort(req.body?.port, 4440);
  const conmonPort = clampPort(req.body?.conmonPort, 8700);
  const rawTimeout = Number(req.body?.timeoutMs);
  const timeoutMs = Number.isFinite(rawTimeout)
    ? Math.min(1000, Math.max(80, Math.round(rawTimeout)))
    : 220;
  const includeMdns = req.body?.includeMdns !== false;
  const includeUnresponsive = req.body?.includeUnresponsive === true;

  const startedAt = Date.now();
  const notes: string[] = [];
  const packets: PacketTrace[] = [];
  const MAX_PACKET_TRACES = 60;
  const pushTrace = (trace: PacketTrace) => {
    if (packets.length < MAX_PACKET_TRACES) packets.push(trace);
  };

  const mdnsByIp = new Map<string, { svc: DiscoveredMdnsService; via: 'avahi' | 'mdns-raw' }>();

  if (includeMdns) {
    const avahiAvailable = await commandExists('avahi-browse');
    const [avahiRes, rawMdns] = await Promise.all([
      avahiAvailable
        ? execFileAsync('avahi-browse', ['-rt', '-p', '_netaudio-arc._udp'], { timeout: 2200 })
            .then(({ stdout }) => ({ ok: true as const, services: parseAvahiBrowseOutput(stdout.trim()) }))
            .catch(() => ({ ok: false as const, services: [] as DiscoveredMdnsService[] }))
        : Promise.resolve({ ok: false as const, services: [] as DiscoveredMdnsService[] }),
      browseMdnsRaw('_netaudio-arc._udp.local', 900),
    ]);

    if (avahiRes.ok) {
      for (const svc of avahiRes.services) {
        if (svc.ip && isAllowedDanteTargetIp(svc.ip)) {
          mdnsByIp.set(svc.ip, { svc, via: 'avahi' });
        }
      }
      notes.push(`Avahi: ${avahiRes.services.length} annunci _netaudio-arc._udp rilevati.`);
    } else if (!avahiAvailable) {
      notes.push(
        isWindowsPlatform()
          ? formatMissingHostToolNotes('avahi')
          : 'avahi-utils non installato: usata query multicast mDNS raw RFC-6762 (224.0.0.251:5353).'
      );
    } else {
      notes.push('Demone Avahi non raggiungibile durante la scansione subnet.');
    }

    pushTrace(
      makePacketTrace(
        'TX',
        'mDNS',
        5353,
        '224.0.0.251:5353',
        'PTR_QUERY',
        rawMdns.queryBytes,
        `Subnet scan mDNS PTR _netaudio-arc._udp.local (${rawMdns.services.length} nodi)`
      )
    );
    for (const svc of rawMdns.services) {
      if (svc.ip && isAllowedDanteTargetIp(svc.ip) && !mdnsByIp.has(svc.ip)) {
        mdnsByIp.set(svc.ip, { svc, via: 'mdns-raw' });
      }
    }
    if (rawMdns.services.length > 0) {
      notes.push(`mDNS raw: ${rawMdns.services.length} servizi decodificati.`);
    }
  }

  const targets = expanded.targets;
  const targetSet = new Set(targets);
  const results: SubnetDiscoveryRecord[] = [];
  const CONCURRENCY = 24;
  let nextIndex = 0;
  let seqCounter = Math.floor(Math.random() * 50000) + 1;
  const allocSeq = () => {
    seqCounter = (seqCounter + 1) & 0xffff;
    return seqCounter === 0 ? 1 : seqCounter;
  };

  const probeHost = async (ip: string) => {
    const mdnsEntry = mdnsByIp.get(ip);
    const arcTargetPort = mdnsEntry ? clampPort(mdnsEntry.svc.port, port) : port;
    const targetLabel = `${ip}:${arcTargetPort}`;
    const frame = encodeArcGetDeviceName(allocSeq());
    const exchange = await sendArcExchange(ip, arcTargetPort, frame, timeoutMs);
    const nowIso = new Date().toISOString();

    if (exchange.status === 'reply' && exchange.rxBuf) {
      const header = decodeArcHeader(exchange.rxBuf);
      if (header.valid) {
        const isAck = header.statusCode === 0x0000 || header.statusCode === 0x0001;
        const decodedName = decodeArcDeviceNameReply(exchange.rxBuf);
        const deviceName =
          decodedName ||
          mdnsEntry?.svc.instanceName ||
          `Dante-${ip.split('.').pop() || 'Node'}`;

        let txCount: number | undefined;
        let rxCount: number | undefined;
        let conmonOnline: boolean | undefined;

        if (isAck) {
          const secondaryTimeout = Math.min(350, Math.max(180, timeoutMs));
          const [countExchange, conmonExchange] = await Promise.all([
            sendArcExchange(ip, arcTargetPort, encodeArcGetChannelCount(allocSeq()), secondaryTimeout),
            sendArcExchange(ip, conmonPort, encodeConMonTelemetryRequest(allocSeq()), 200),
          ]);

          if (countExchange.status === 'reply' && countExchange.rxBuf) {
            const counts = decodeArcChannelCountReply(countExchange.rxBuf);
            if (counts) {
              txCount = counts.txCount;
              rxCount = counts.rxCount;
            }
          }

          if (conmonExchange.status === 'reply' && conmonExchange.rxBuf) {
            conmonOnline = Boolean(decodeConMonTelemetryReply(conmonExchange.rxBuf));
          } else {
            conmonOnline = false;
          }
        }

        pushTrace(
          makePacketTrace(
            'TX',
            'ARC',
            arcTargetPort,
            targetLabel,
            'GET_DEVICE_NAME',
            frame,
            `Subnet probe GET_DEVICE_NAME → ${targetLabel}`
          )
        );
        pushTrace(
          makePacketTrace(
            'RX',
            'ARC',
            arcTargetPort,
            targetLabel,
            isAck ? 'GET_DEVICE_NAME_REPLY' : 'ARC_NACK',
            exchange.rxBuf,
            isAck
              ? `${deviceName} (${exchange.rttMs ?? 0} ms)`
              : `Risposta ARC NACK 0x${header.statusCode.toString(16).padStart(4, '0')}`
          )
        );

        results.push({
          ip,
          deviceName,
          status: isAck ? 'online' : 'nack',
          discoveredVia: mdnsEntry?.via ?? 'subnet-arc',
          rttMs: exchange.rttMs,
          arcPort: arcTargetPort,
          conmonOnline,
          txCount,
          rxCount,
          manufacturer: mdnsEntry?.svc.txt.mf,
          model: mdnsEntry?.svc.txt.model || mdnsEntry?.svc.txt.prod_name,
          lastSeenAt: nowIso,
          detail: isAck
            ? `Risposta ARC ACK${conmonOnline ? ' · ConMon attivo' : ''}`
            : `Risposta ARC non-ACK (0x${header.statusCode.toString(16).padStart(4, '0')})`,
        });
        return;
      }
    }

    if (mdnsEntry) {
      results.push({
        ip,
        deviceName: mdnsEntry.svc.instanceName || `Dante-${ip.split('.').pop() || 'Node'}`,
        status: 'mdns_only',
        discoveredVia: mdnsEntry.via,
        arcPort: arcTargetPort,
        conmonOnline: false,
        manufacturer: mdnsEntry.svc.txt.mf,
        model: mdnsEntry.svc.txt.model || mdnsEntry.svc.txt.prod_name,
        lastSeenAt: nowIso,
        detail: `Annunciato via ${mdnsEntry.via}, nessuna risposta ARC su UDP ${arcTargetPort}.`,
      });
      return;
    }

    if (includeUnresponsive) {
      const isErr = exchange.status === 'error';
      results.push({
        ip,
        deviceName: '—',
        status: isErr ? 'error' : 'timeout',
        discoveredVia: 'subnet-arc',
        arcPort: arcTargetPort,
        lastSeenAt: nowIso,
        detail: isErr
          ? exchange.errorMessage || 'Errore socket UDP'
          : `Nessuna risposta ARC entro ${timeoutMs} ms`,
      });
    }
  };

  const workers = Array.from({ length: Math.min(CONCURRENCY, targets.length) }, async () => {
    while (nextIndex < targets.length) {
      const idx = nextIndex++;
      await probeHost(targets[idx]);
    }
  });
  await Promise.all(workers);

  // Append note if mDNS reported devices outside the scanned CIDR
  const outsideMdnsIps = Array.from(mdnsByIp.keys()).filter((ip) => !targetSet.has(ip));
  if (outsideMdnsIps.length > 0) {
    notes.push(
      `mDNS ha visto ${outsideMdnsIps.length} nodi fuori da ${expanded.cidr}: ${outsideMdnsIps.slice(0, 6).join(', ')}.`
    );
  }

  const sorted = sortDiscoveryResults(results);
  const onlineCount = sorted.filter((r) => r.status === 'online').length;
  const mdnsCount = sorted.filter((r) => r.status === 'mdns_only').length;
  const durationMs = Date.now() - startedAt;

  notes.unshift(
    `Scansionati ${targets.length} host in ${expanded.cidr} (UDP ${port}) in ${durationMs} ms: ${onlineCount} online, ${mdnsCount} solo mDNS.`
  );

  res.json({
    cidr: expanded.cidr,
    scannedHosts: targets.length,
    onlineCount,
    mdnsCount,
    durationMs,
    timestamp: new Date().toISOString(),
    results: sorted,
    packets,
    notes,
  });
});

app.post('/api/dante/sync-device', async (req, res) => {
  const ipRaw = typeof req.body?.ip === 'string' ? req.body.ip.trim() : '';
  if (!isAllowedDanteTargetIp(ipRaw)) {
    res.status(400).json({
      error: 'Indirizzo IPv4 non valido o non consentito (LAN privata, link-local 169.254.x.x o 127.0.0.1).',
    });
    return;
  }
  const port = clampPort(req.body?.port, 4440);
  const conmonPort = clampPort(req.body?.conmonPort, 8700);
  const result = await interrogateDanteDevice(ipRaw, port, undefined, 'udp-ip', conmonPort);
  res.json(result);
});

app.post('/api/dante/telemetry', async (req, res) => {
  const ipRaw = typeof req.body?.ip === 'string' ? req.body.ip.trim() : '';
  if (!isAllowedDanteTargetIp(ipRaw)) {
    res.status(400).json({
      error: 'Indirizzo IPv4 non valido o non consentito per telemetria ConMon.',
    });
    return;
  }
  const port = clampPort(req.body?.port, 8700);
  const timeoutMs = clampTimeout(req.body?.timeoutMs, 550);
  const seq = Math.floor(Math.random() * 65535);
  const frame = encodeConMonTelemetryRequest(seq);
  const result = await sendArcExchange(ipRaw, port, frame, timeoutMs);

  if (result.status === 'reply' && result.rxBuf) {
    const telemetry = decodeConMonTelemetryReply(result.rxBuf);
    if (!telemetry) {
      res.json({
        status: 'invalid',
        targetIp: ipRaw,
        port,
        rttMs: result.rttMs,
        rxHex: result.rxHex,
        note: `Risposta UDP ricevuta su ${ipRaw}:${port} ma formato ConMon non riconosciuto.`,
      });
      return;
    }
    res.json({
      status: 'ok',
      targetIp: ipRaw,
      port,
      rttMs: result.rttMs,
      telemetry,
      rxHex: result.rxHex,
      note: `Telemetria ConMon ricevuta da ${ipRaw}:${port} (${result.rttMs ?? 0} ms).`,
    });
    return;
  }

  res.json({
    status: result.status,
    targetIp: ipRaw,
    port,
    note:
      result.status === 'timeout'
        ? `Nessuna risposta ConMon su ${ipRaw}:${port} entro ${timeoutMs} ms.`
        : `Errore socket ConMon verso ${ipRaw}:${port}: ${result.errorMessage || 'errore'}.`,
  });
});

app.post('/api/dante/arc-send', async (req, res) => {
  const ipRaw = typeof req.body?.targetIp === 'string' ? req.body.targetIp.trim() : '';
  if (!isAllowedDanteTargetIp(ipRaw)) {
    res.status(400).json({
      error: 'Indirizzo IPv4 destinazione non valido o non consentito.',
    });
    return;
  }

  const port = clampPort(req.body?.port, 4440);
  const timeoutMs = clampTimeout(req.body?.timeoutMs, 800);
  const seq = Number.isInteger(req.body?.sequenceId)
    ? Number(req.body.sequenceId) & 0xffff
    : Math.floor(Math.random() * 65535);
  const cmd = req.body?.command;
  if (!cmd || typeof cmd !== 'object' || typeof cmd.type !== 'string') {
    res.status(400).json({ error: 'Comando ARC mancante o non valido.' });
    return;
  }

  let frame: Uint8Array;
  let opcodeName: string;
  let summary: string;

  switch (cmd.type) {
    case 'add_subscription': {
      const rxCh = Number(cmd.rxChannelId);
      const txLabel = typeof cmd.txChannelLabel === 'string' ? cmd.txChannelLabel.trim() : '';
      const txDev = typeof cmd.txDeviceName === 'string' ? cmd.txDeviceName.trim() : '';
      if (!Number.isInteger(rxCh) || rxCh < 1 || rxCh > 512) {
        res.status(400).json({ error: 'Canale Rx non valido (1–512).' });
        return;
      }
      if (!isValidDanteLabel(txLabel) || !isValidDanteLabel(txDev)) {
        res.status(400).json({ error: 'Etichetta canale o nome dispositivo non valido (1–31 caratteri, senza @).' });
        return;
      }
      frame = encodeArcAddSubscription(seq, rxCh, txLabel, txDev);
      opcodeName = 'ADD_SUBSCRIPTION';
      summary = `ADD_SUBSCRIPTION Rx#${rxCh} ← ${txLabel}@${txDev}`;
      break;
    }
    case 'clear_subscription': {
      const rxCh = Number(cmd.rxChannelId);
      if (!Number.isInteger(rxCh) || rxCh < 1 || rxCh > 512) {
        res.status(400).json({ error: 'Canale Rx non valido (1–512).' });
        return;
      }
      frame = encodeArcClearSubscription(seq, rxCh);
      opcodeName = 'CLEAR_SUBSCRIPTION';
      summary = `CLEAR_SUBSCRIPTION Rx#${rxCh}`;
      break;
    }
    case 'set_device_name': {
      const newName = typeof cmd.newName === 'string' ? cmd.newName.trim() : '';
      if (!isValidDanteLabel(newName) || newName.includes('.')) {
        res.status(400).json({ error: 'Nome dispositivo non valido (1–31 caratteri, senza @ o punti).' });
        return;
      }
      frame = encodeArcSetDeviceName(seq, newName);
      opcodeName = 'SET_DEVICE_NAME';
      summary = `SET_DEVICE_NAME "${newName}"`;
      break;
    }
    case 'set_tx_channel_name': {
      const chId = Number(cmd.channelId);
      const newLabel = typeof cmd.newLabel === 'string' ? cmd.newLabel.trim() : '';
      if (!Number.isInteger(chId) || chId < 1 || chId > 512 || !isValidDanteLabel(newLabel)) {
        res.status(400).json({ error: 'Parametri rinomina canale Tx non validi.' });
        return;
      }
      frame = encodeArcSetTxChannelName(seq, chId, newLabel);
      opcodeName = 'SET_TX_CHANNEL_NAME';
      summary = `SET_TX_CHANNEL_NAME Ch#${chId} = "${newLabel}"`;
      break;
    }
    case 'set_rx_channel_name': {
      const chId = Number(cmd.channelId);
      const newLabel = typeof cmd.newLabel === 'string' ? cmd.newLabel.trim() : '';
      if (!Number.isInteger(chId) || chId < 1 || chId > 512 || !isValidDanteLabel(newLabel)) {
        res.status(400).json({ error: 'Parametri rinomina canale Rx non validi.' });
        return;
      }
      frame = encodeArcSetRxChannelName(seq, chId, newLabel);
      opcodeName = 'SET_RX_CHANNEL_NAME';
      summary = `SET_RX_CHANNEL_NAME Ch#${chId} = "${newLabel}"`;
      break;
    }
    case 'set_sample_rate': {
      const sr = Number(cmd.sampleRate);
      if (!(ALLOWED_SAMPLE_RATES as readonly number[]).includes(sr)) {
        res.status(400).json({ error: 'Sample rate non supportato.' });
        return;
      }
      frame = encodeArcSetSampleRate(seq, sr);
      opcodeName = 'SET_SAMPLE_RATE';
      summary = `SET_SAMPLE_RATE ${sr} Hz`;
      break;
    }
    case 'set_encoding': {
      const enc = typeof cmd.encoding === 'string' ? cmd.encoding : '';
      if (!(ALLOWED_ENCODINGS as readonly string[]).includes(enc)) {
        res.status(400).json({ error: 'Encoding audio non supportato (PCM16/PCM24/PCM32).' });
        return;
      }
      frame = encodeArcSetEncoding(seq, enc as 'PCM16' | 'PCM24' | 'PCM32');
      opcodeName = 'SET_ENCODING';
      summary = `SET_ENCODING ${enc}`;
      break;
    }
    case 'set_latency': {
      const lat = Number(cmd.latencyMs);
      if (!(ALLOWED_LATENCIES_MS as readonly number[]).includes(lat)) {
        res.status(400).json({ error: 'Valore latenza non supportato (0.15/0.25/0.5/1/2/5 ms).' });
        return;
      }
      frame = encodeArcSetLatency(seq, lat);
      opcodeName = 'SET_LATENCY';
      summary = `SET_LATENCY ${lat} ms`;
      break;
    }
    case 'set_clock_config': {
      const preferredLeader = Boolean(cmd.preferredLeader);
      const syncToExternal = Boolean(cmd.syncToExternal);
      const domain = Number.isInteger(Number(cmd.domain)) ? Math.min(127, Math.max(0, Number(cmd.domain))) : 0;
      const priority1 = Number.isInteger(Number(cmd.priority1)) ? Math.min(255, Math.max(0, Number(cmd.priority1))) : 128;
      frame = encodeArcSetClockConfig(seq, preferredLeader, syncToExternal, domain, priority1);
      opcodeName = 'SET_CLOCK_CONFIG';
      summary = `SET_CLOCK_CONFIG Pref=${preferredLeader ? 'ON' : 'OFF'} Ext=${syncToExternal ? 'ON' : 'OFF'} D${domain}`;
      break;
    }
    case 'set_aes67': {
      const enabled = Boolean(cmd.enabled);
      const prefix = typeof cmd.prefix === 'string' && cmd.prefix.trim() ? cmd.prefix.trim() : '239.69';
      if (!isAllowedAes67Prefix(prefix)) {
        res.status(400).json({ error: 'Prefisso AES67 non valido (formato 239.x).' });
        return;
      }
      frame = encodeArcSetAes67Config(seq, enabled, prefix);
      opcodeName = 'SET_AES67_CONFIG';
      summary = `SET_AES67_CONFIG ${enabled ? 'ON' : 'OFF'} (${prefix}.x.x)`;
      break;
    }
    case 'add_multicast_flow': {
      const address = typeof cmd.address === 'string' ? cmd.address.trim() : '';
      const flowPort = clampPort(cmd.port, 4321);
      const chIds: number[] = Array.isArray(cmd.channelIds)
        ? cmd.channelIds.map(Number).filter((n: number) => Number.isInteger(n) && n >= 1 && n <= 512)
        : [];
      if (!isAllowedMulticastIpv4(address) || chIds.length === 0 || chIds.length > 8) {
        res.status(400).json({ error: 'Flusso multicast non valido (indirizzo 239.x.x.x e 1–8 canali).' });
        return;
      }
      const isAes67 = Boolean(cmd.isAes67);
      frame = encodeArcAddMulticastFlow(seq, address, flowPort, chIds, isAes67);
      opcodeName = 'ADD_MULTICAST_FLOW';
      summary = `ADD_MULTICAST_FLOW ${address}:${flowPort} [${chIds.join(',')}]`;
      break;
    }
    case 'delete_multicast_flow': {
      const address = typeof cmd.address === 'string' ? cmd.address.trim() : '';
      if (!isAllowedMulticastIpv4(address)) {
        res.status(400).json({ error: 'Indirizzo multicast non valido (239.x.x.x).' });
        return;
      }
      frame = encodeArcDeleteMulticastFlow(seq, address);
      opcodeName = 'DELETE_MULTICAST_FLOW';
      summary = `DELETE_MULTICAST_FLOW ${address}`;
      break;
    }
    case 'set_network_config': {
      const iface = cmd.iface === 'secondary' ? 'secondary' : 'primary';
      const mode = cmd.mode === 'DHCP' ? 'DHCP' : 'Static';
      const ipCfg = typeof cmd.ip === 'string' ? cmd.ip.trim() : '';
      const maskCfg = typeof cmd.subnetMask === 'string' ? cmd.subnetMask.trim() : '255.255.255.0';
      const gwCfg = typeof cmd.gateway === 'string' ? cmd.gateway.trim() : '';
      if (mode === 'Static' && (!isAllowedDanteTargetIp(ipCfg) || !isStrictIpv4(maskCfg) || (gwCfg && !isStrictIpv4(gwCfg)))) {
        res.status(400).json({ error: 'Configurazione IPv4 statica non valida.' });
        return;
      }
      frame = encodeArcSetNetworkConfig(seq, iface, mode === 'DHCP', ipCfg, maskCfg, gwCfg);
      opcodeName = 'SET_NETWORK_CONFIG';
      summary = `SET_NETWORK_CONFIG ${iface} ${mode}${mode === 'Static' ? ` ${ipCfg}` : ''}`;
      break;
    }
    case 'set_switch_mode': {
      const mode = cmd.mode === 'Redundant' ? 'Redundant' : 'Switched';
      frame = encodeArcSetSwitchMode(seq, mode);
      opcodeName = 'SET_SWITCH_MODE';
      summary = `SET_SWITCH_MODE ${mode}`;
      break;
    }
    case 'set_identify': {
      const enabled = Boolean(cmd.enabled);
      frame = encodeArcSetIdentify(seq, enabled);
      opcodeName = 'SET_IDENTIFY';
      summary = `SET_IDENTIFY ${enabled ? 'ON' : 'OFF'}`;
      break;
    }
    case 'set_device_lock': {
      const locked = Boolean(cmd.locked);
      const pin = typeof cmd.pin === 'string' ? cmd.pin.trim() : '0000';
      if (!isValidPin(pin)) {
        res.status(400).json({ error: 'PIN non valido (esattamente 4 cifre).' });
        return;
      }
      frame = encodeArcSetDeviceLock(seq, locked, pin);
      opcodeName = 'SET_DEVICE_LOCK';
      summary = `SET_DEVICE_LOCK ${locked ? 'LOCKED' : 'UNLOCKED'}`;
      break;
    }
    default:
      res.status(400).json({ error: `Comando ARC non supportato: ${cmd.type}` });
      return;
  }

  const result = await sendArcExchange(ipRaw, port, frame, timeoutMs);
  if (result.status === 'reply' && result.rxBuf) {
    const hdr = decodeArcHeader(result.rxBuf);
    const ack = hdr.valid && (hdr.statusCode === 0x0000 || hdr.statusCode === 0x0001);
    res.json({
      status: ack ? 'ack' : 'nack',
      targetIp: ipRaw,
      port,
      opcodeName,
      statusCode: hdr.statusCode,
      rttMs: result.rttMs,
      txHex: result.txHex,
      rxHex: result.rxHex,
      summary,
      note: ack
        ? `ACK da ${ipRaw}:${port} per ${opcodeName} (${result.rttMs ?? 0} ms).`
        : `Dispositivo ${ipRaw}:${port} ha risposto con stato 0x${hdr.statusCode.toString(16).padStart(4, '0')} per ${opcodeName}.`,
    });
    return;
  }

  if (result.status === 'timeout') {
    res.json({
      status: 'timeout',
      targetIp: ipRaw,
      port,
      opcodeName,
      txHex: result.txHex,
      summary,
      note: `Nessuna risposta UDP da ${ipRaw}:${port} per ${opcodeName} entro ${timeoutMs} ms.`,
    });
    return;
  }

  res.json({
    status: 'error',
    targetIp: ipRaw,
    port,
    opcodeName,
    txHex: result.txHex,
    summary,
    note: `Errore invio UDP verso ${ipRaw}:${port}: ${result.errorMessage || 'errore socket'}.`,
  });
});

// Virtual Soundcard + AES67 (RTP L16/L24 + SAP/SDP UDP 9875 + optional Dante ARC bridge)
app.get('/api/vsoundcard/status', async (_req, res) => {
  try {
    const status = await virtualSoundcardManager.getStatus();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/vsoundcard/config', async (req, res) => {
  const checked = validateVirtualSoundcardConfig(req.body?.config ?? req.body);
  if (!checked.ok) {
    res.status(400).json({ error: checked.error });
    return;
  }
  try {
    const status = await virtualSoundcardManager.updateConfig(checked.config);
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/vsoundcard/start', async (req, res) => {
  const checked = validateVirtualSoundcardConfig(req.body?.config ?? req.body);
  if (!checked.ok) {
    res.status(400).json({ error: checked.error });
    return;
  }
  try {
    const status = await virtualSoundcardManager.start(checked.config);
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/vsoundcard/stop', async (_req, res) => {
  try {
    const status = await virtualSoundcardManager.stop();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/vsoundcard/sap-announce', async (_req, res) => {
  try {
    const status = await virtualSoundcardManager.sendOneShotSapProbe();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.delete('/api/vsoundcard/discovered', (_req, res) => {
  virtualSoundcardManager.clearDiscovered();
  res.json({ ok: true });
});

async function startServer() {
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Dante Control Linux server listening on http://localhost:${PORT}`);
  });

  const gracefulExit = async () => {
    await virtualSoundcardManager.stop();
    httpServer.close(() => process.exit(0));
  };
  process.once('SIGINT', gracefulExit);
  process.once('SIGTERM', gracefulExit);
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
