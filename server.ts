import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import dgram from 'dgram';
import { promisify } from 'util';
import { fileURLToPath } from 'url';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const app = express();
app.use(express.json({ limit: '2mb' }));

// Persistent preset store on the local Linux filesystem
const DATA_DIR = path.resolve(__dirname, '.data');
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
  try {
    await execFileAsync('which', [cmd], { timeout: 1500 });
    return true;
  } catch {
    return false;
  }
}

function isStrictIpv4(value: string): boolean {
  const parts = value.trim().split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const n = Number(part);
    return n >= 0 && n <= 255;
  });
}

function formatServerHexDump(buf: Buffer): string {
  const maxBytes = Math.min(buf.length, 256);
  const lines: string[] = [];
  for (let i = 0; i < maxBytes; i += 16) {
    const slice = buf.subarray(i, Math.min(i + 16, maxBytes));
    const offset = i.toString(16).padStart(4, '0');
    const hexParts: string[] = [];
    for (let j = 0; j < 16; j++) {
      hexParts.push(j < slice.length ? slice[j].toString(16).padStart(2, '0') : '  ');
      if (j === 7) hexParts.push('');
    }
    const ascii = Array.from(slice, (b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.')).join('');
    lines.push(`${offset}  ${hexParts.join(' ')}  |${ascii}|`);
  }
  return lines.join('\n');
}

function buildArcGetDeviceNameBuffer(seq: number): Buffer {
  const buf = Buffer.alloc(10);
  buf[0] = 0x27;
  buf[1] = 0xff;
  buf.writeUInt16BE(10, 2);
  buf.writeUInt16BE(seq & 0xffff, 4);
  buf.writeUInt16BE(0x1002, 6);
  buf.writeUInt16BE(0x0000, 8);
  return buf;
}

function decodeArcNameReply(buf: Buffer): string | undefined {
  if (buf.length <= 10 || buf[0] !== 0x27 || buf[1] !== 0xff) return undefined;
  let end = 10;
  while (end < buf.length && buf[end] !== 0) end++;
  const text = buf.subarray(10, end).toString('utf8').replace(/[^\x20-\x7E]/g, '').trim();
  return text || undefined;
}

function buildMdnsPtrQuery(serviceName: string): Buffer {
  const labels = serviceName.split('.').filter(Boolean);
  const nameLen = labels.reduce((sum, l) => sum + 1 + Buffer.byteLength(l, 'ascii'), 1);
  const buf = Buffer.alloc(12 + nameLen + 4);
  buf.writeUInt16BE(0x0000, 0); // Transaction ID = 0 for mDNS
  buf.writeUInt16BE(0x0000, 2); // Standard query
  buf.writeUInt16BE(0x0001, 4); // QDCOUNT = 1
  let offset = 12;
  for (const label of labels) {
    const lBuf = Buffer.from(label, 'ascii');
    buf[offset++] = lBuf.length;
    lBuf.copy(buf, offset);
    offset += lBuf.length;
  }
  buf[offset++] = 0x00;
  buf.writeUInt16BE(0x000c, offset); // QTYPE = PTR (12)
  buf.writeUInt16BE(0x0001, offset + 2); // QCLASS = IN (1)
  return buf;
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
    notes.push(
      'Pacchetto avahi-utils non installato su questo host Linux (modalità simulazione interattiva attiva).'
    );
  }

  if (!ptp4lAvailable) {
    notes.push('Pacchetto linuxptp (ptp4l) non trovato: installare con "sudo apt install linuxptp" per sincronizzazione PTP hardware.');
  } else {
    notes.push('linuxptp (ptp4l) disponibile per clock sync PTPv2 su Linux.');
  }

  if (!pipewireAvailable) {
    notes.push('PipeWire CLI (pw-cli) non rilevato su questo ambiente container.');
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

app.post('/api/dante/probe', (req, res) => {
  const ipRaw = typeof req.body?.ip === 'string' ? req.body.ip.trim() : '';
  if (!isStrictIpv4(ipRaw)) {
    res.status(400).json({ error: 'Indirizzo IPv4 non valido (es. 192.168.10.20).' });
    return;
  }

  const timeoutRaw = Number(req.body?.timeoutMs);
  const timeoutMs = Number.isFinite(timeoutRaw) ? Math.min(2500, Math.max(200, Math.round(timeoutRaw))) : 900;
  const seq = Math.floor(Math.random() * 65535);
  const txBuf = buildArcGetDeviceNameBuffer(seq);
  const txHex = formatServerHexDump(txBuf);
  const startedAt = Date.now();
  const port = 4440;

  let settled = false;
  const socket = dgram.createSocket('udp4');
  let timer: NodeJS.Timeout | undefined;

  const finish = (payload: Record<string, unknown>) => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    try {
      socket.close();
    } catch {
      // socket already closed
    }
    res.json(payload);
  };

  socket.on('error', (err) => {
    finish({
      status: 'error',
      targetIp: ipRaw,
      port,
      txHex,
      note: `Errore socket UDP verso ${ipRaw}:${port} (${err.message}).`,
    });
  });

  socket.on('message', (msg) => {
    const rttMs = Date.now() - startedAt;
    const decodedName = decodeArcNameReply(msg);
    finish({
      status: 'reply',
      targetIp: ipRaw,
      port,
      rttMs,
      txHex,
      rxHex: formatServerHexDump(msg),
      decodedName,
      note: decodedName
        ? `Risposta ARC ricevuta da "${decodedName}" in ${rttMs} ms.`
        : `Risposta UDP ricevuta (${msg.length} byte) in ${rttMs} ms.`,
    });
  });

  timer = setTimeout(() => {
    finish({
      status: 'timeout',
      targetIp: ipRaw,
      port,
      txHex,
      note: `Nessuna risposta ARC su UDP ${ipRaw}:${port} entro ${timeoutMs} ms (nessun hardware Dante raggiungibile da questo host).`,
    });
  }, timeoutMs);

  try {
    socket.send(txBuf, 0, txBuf.length, port, ipRaw, (err) => {
      if (err) {
        finish({
          status: 'error',
          targetIp: ipRaw,
          port,
          txHex,
          note: `Invio UDP non riuscito verso ${ipRaw}:${port} (${err.message}).`,
        });
      }
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Errore sconosciuto';
    finish({
      status: 'error',
      targetIp: ipRaw,
      port,
      txHex,
      note: `Invio UDP bloccato: ${msg}.`,
    });
  }
});

app.post('/api/dante/mdns-browse', (_req, res) => {
  const queryBuf = buildMdnsPtrQuery('_netaudio-arc._udp.local');
  const queryHex = formatServerHexDump(queryBuf);
  const responses: Array<{ fromIp: string; size: number; textPreview: string }> = [];
  const seen = new Set<string>();
  const listenMs = 1100;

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
      // socket already closed
    }
    res.json({
      status,
      service: '_netaudio-arc._udp.local',
      multicastAddress: '224.0.0.251:5353',
      queryHex,
      responses,
      note,
    });
  };

  socket.on('error', (err) => {
    finish(
      'sandbox',
      `Multicast mDNS (224.0.0.251:5353) non disponibile in questo ambiente (${err.message}). La query binaria RFC-6762 generata è pronta per l'ispezione.`
    );
  });

  socket.on('message', (msg, rinfo) => {
    if (responses.length >= 20) return;
    const key = `${rinfo.address}:${msg.length}`;
    if (seen.has(key)) return;
    seen.add(key);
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
          ? `Rilevate ${responses.length} risposte mDNS per _netaudio-arc._udp.local.`
          : 'Query mDNS multicast inviata a 224.0.0.251:5353: nessun dispositivo Dante ha risposto in 1,1 s su questo segmento LAN.';
      finish(responses.length > 0 ? 'ok' : 'sandbox', note);
    }, listenMs);

    socket.send(queryBuf, 0, queryBuf.length, 5353, '224.0.0.251', (err) => {
      if (err) {
        finish(
          'sandbox',
          `Invio multicast mDNS limitato dall'host (${err.message}). Frame RFC-6762 catturato correttamente.`
        );
      }
    });
  });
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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Dante Control Linux server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
