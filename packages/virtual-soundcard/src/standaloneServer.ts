/**
 * Standalone HTTP server entrypoint for the AES67 Virtual Soundcard package.
 * Serves both the `/api/vsoundcard` backend API and (when built) the independent
 * web console from `../dist`.
 */

import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  createVirtualSoundcardRouter,
  virtualSoundcardManager,
} from './routes.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distDir = path.resolve(__dirname, '../dist');

const PORT = Number(process.env.VSOUNDCARD_PORT || process.env.PORT || 3001);
const HOST = process.env.VSOUNDCARD_HOST?.trim() || '127.0.0.1';

function isAllowedCorsOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return (
      url.hostname === 'localhost' ||
      url.hostname === '127.0.0.1' ||
      url.hostname === '::1'
    );
  } catch {
    return false;
  }
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '512kb' }));

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && isAllowedCorsOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    module: 'aes67-virtual-soundcard',
    version: '1.0.0',
    platform: os.platform(),
    arch: os.arch(),
    hostname: os.hostname(),
    port: PORT,
    uiAvailable: fs.existsSync(path.join(distDir, 'index.html')),
  });
});

app.get('/api/network/interfaces', (_req, res) => {
  const nets = os.networkInterfaces();
  const interfaces: Array<{
    name: string;
    address: string;
    netmask: string;
    mac: string;
    cidr: string | null;
    family: string;
    internal: boolean;
  }> = [];

  for (const [name, list] of Object.entries(nets)) {
    if (!list) continue;
    for (const entry of list) {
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

app.use('/api/vsoundcard', createVirtualSoundcardRouter());

if (fs.existsSync(path.join(distDir, 'index.html'))) {
  app.use(express.static(distDir));
  // Express 5 (path-to-regexp v8) vuole la wildcard con un nome: '*' non e' piu' un path
  // valido e lancia all'avvio. '/{*splat}' cattura anche la radice, '/*splat' no.
  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api/')) {
      next();
      return;
    }
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

const server = app.listen(PORT, HOST, () => {
  console.log(`AES67 Virtual Soundcard listening on http://${HOST}:${PORT}`);
});

const gracefulExit = async () => {
  await virtualSoundcardManager.stop();
  server.close(() => process.exit(0));
};

process.once('SIGINT', gracefulExit);
process.once('SIGTERM', gracefulExit);
