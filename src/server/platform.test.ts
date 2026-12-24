import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  canInspectProcModules,
  commandLookupTool,
  formatMissingHostToolNotes,
  isSafeCommandName,
  isWindowsPlatform,
  resolveDataDir,
} from './platform.ts';

test('platform helpers switch lookup tool and /proc/modules check cleanly between Linux and Windows', () => {
  assert.equal(isWindowsPlatform('win32'), true);
  assert.equal(isWindowsPlatform('linux'), false);

  assert.equal(commandLookupTool('win32'), 'where');
  assert.equal(commandLookupTool('linux'), 'which');

  assert.equal(canInspectProcModules('linux'), true);
  assert.equal(canInspectProcModules('win32'), false);
});

test('isSafeCommandName rejects shell metacharacters and empty values', () => {
  assert.equal(isSafeCommandName('avahi-browse'), true);
  assert.equal(isSafeCommandName('pw-cli'), true);
  assert.equal(isSafeCommandName(''), false);
  assert.equal(isSafeCommandName('cmd; rm -rf /'), false);
  assert.equal(isSafeCommandName('../node'), false);
});

test('resolveDataDir preserves .data on Linux and uses LOCALAPPDATA on Windows', () => {
  const linuxDir = resolveDataDir('/opt/dante', {}, 'linux');
  assert.equal(linuxDir, path.resolve('/opt/dante', '.data'));

  const winDir = resolveDataDir(
    'C:\\Program Files\\Dante Control Linux',
    { LOCALAPPDATA: 'C:\\Users\\Audio\\AppData\\Local' },
    'win32'
  );
  assert.equal(winDir, 'C:\\Users\\Audio\\AppData\\Local\\DanteControlLinux');

  const overrideDir = resolveDataDir('/opt/dante', { DANTE_DATA_DIR: '/custom/presets' }, 'win32');
  assert.equal(overrideDir, path.resolve('/custom/presets'));
});

test('formatMissingHostToolNotes returns platform-accurate Italian guidance', () => {
  assert.match(formatMissingHostToolNotes('avahi', 'win32'), /Windows.*mDNS raw/i);
  assert.match(formatMissingHostToolNotes('ptp4l', 'win32'), /solo su Linux/i);
  assert.match(formatMissingHostToolNotes('pipewire', 'win32'), /Windows.*RTP\/SAP/i);

  assert.match(formatMissingHostToolNotes('avahi', 'linux'), /avahi-utils/i);
  assert.match(formatMissingHostToolNotes('ptp4l', 'linux'), /linuxptp/i);
});
