/**
 * Minimal duplicated cross-platform host-tool detection helpers for the
 * standalone AES67 Virtual Soundcard package (zero external imports).
 */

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

export async function commandExistsOnPlatform(cmd: string, timeoutMs = 1500): Promise<boolean> {
  if (!isSafeCommandName(cmd)) return false;
  try {
    await execFileAsync(commandLookupTool(), [cmd], { timeout: timeoutMs });
    return true;
  } catch {
    return false;
  }
}
