/**
 * Minimal cross-platform helpers so the local Node.js server and UDP engines
 * run cleanly on both Linux and Windows without altering Linux behavior.
 */

import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export function isWindowsPlatform(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32';
}

export function commandLookupTool(platform: NodeJS.Platform = process.platform): 'where' | 'which' {
  return isWindowsPlatform(platform) ? 'where' : 'which';
}

export function canInspectProcModules(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'linux';
}

export function isSafeCommandName(cmd: string): boolean {
  return typeof cmd === 'string' && /^[a-zA-Z0-9._-]{1,64}$/.test(cmd);
}

/**
 * Resolves the writable directory for persistent XML presets.
 * On Windows, prefers %LOCALAPPDATA%\DanteControlLinux to avoid write errors inside Program Files.
 * On Linux, keeps the existing <appDir>/.data directory unchanged unless DANTE_DATA_DIR is set.
 */
export function resolveDataDir(
  baseDir: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  const override = env.DANTE_DATA_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  if (isWindowsPlatform(platform) && env.LOCALAPPDATA?.trim()) {
    return path.win32.join(env.LOCALAPPDATA.trim(), 'DanteControlLinux');
  }
  return path.resolve(baseDir, '.data');
}

export async function commandExistsOnPlatform(cmd: string, timeoutMs = 1500): Promise<boolean> {
  if (!isSafeCommandName(cmd)) return false;
  try {
    await execFileAsync(commandLookupTool(), [cmd], { timeout: timeoutMs });
    return true;
  } catch {
    return false;
  }
}

export function formatMissingHostToolNotes(
  tool: 'avahi' | 'ptp4l' | 'pipewire',
  platform: NodeJS.Platform = process.platform
): string {
  if (isWindowsPlatform(platform)) {
    switch (tool) {
      case 'avahi':
        return 'Discovery Avahi non applicabile su Windows: verrà usata la query multicast mDNS raw RFC-6762 su 224.0.0.251:5353.';
      case 'ptp4l':
        return 'linuxptp (ptp4l) è disponibile solo su Linux: su Windows il monitoraggio clock avviene via protocollo PTP/ConMon dei dispositivi Dante.';
      case 'pipewire':
        return 'PipeWire è disponibile solo su Linux: su Windows la Virtual Soundcard opera via transceiver RTP/SAP UDP integrato.';
    }
  }

  switch (tool) {
    case 'avahi':
      return 'Pacchetto avahi-utils non installato su questo host Linux: installare con "sudo apt install avahi-utils" oppure usare la query mDNS raw in Packet Inspector.';
    case 'ptp4l':
      return 'Pacchetto linuxptp (ptp4l) non trovato: installare con "sudo apt install linuxptp" per sincronizzazione PTP hardware.';
    case 'pipewire':
      return 'PipeWire CLI (pw-cli) non rilevato su questo ambiente container.';
  }
}
