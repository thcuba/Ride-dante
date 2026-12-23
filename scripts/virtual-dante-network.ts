/**
 * Standalone virtual Dante hardware node & end-to-end integration test harness.
 * NOT imported by the web app — strictly for automated verification over real loopback UDP sockets.
 *
 * Usage:
 *   npx tsx scripts/virtual-dante-network.ts           (runs full end-to-end API & state assertions)
 *   npx tsx scripts/virtual-dante-network.ts --serve   (keeps virtual Dante node running on 127.0.0.1:4440 + :8700 for Playwright CLI testing)
 */
import dgram from 'node:dgram';
import assert from 'node:assert/strict';
import {
  ARC_OPCODES,
  CONMON_HEADER,
  CONMON_TELEMETRY_OPCODE,
  encodeConMonTelemetryReply,
  type ConMonTelemetryData,
} from '../src/utils/danteWire.ts';

interface VirtualNodeState {
  name: string;
  sampleRate: number;
  encodingBits: number;
  latencyUs: number;
  preferredLeader: boolean;
  syncToExternal: boolean;
  domain: number;
  priority1: number;
  aes67Enabled: boolean;
  aes67Prefix: string;
  switchMode: 'Switched' | 'Redundant';
  identifying: boolean;
  locked: boolean;
  pin: string;
  primaryIp: string;
  primaryMask: string;
  primaryGw: string;
  primaryDhcp: boolean;
  txChannels: Array<{ id: number; label: string }>;
  rxChannels: Array<{ id: number; label: string; txChannelLabel?: string; txDeviceName?: string }>;
  multicastFlows: Array<{ address: string; port: number; channelIds: number[]; isAes67: boolean }>;
  telemetry: ConMonTelemetryData;
}

function readCString(buf: Buffer, offset: number): string {
  if (offset < 0 || offset >= buf.length) return '';
  let end = offset;
  while (end < buf.length && buf[end] !== 0) end++;
  return buf.subarray(offset, end).toString('utf8');
}

function makeAck(seq: number, op: number, status = 0x0000): Buffer {
  const reply = Buffer.alloc(10);
  reply[0] = 0x27;
  reply[1] = 0xff;
  reply.writeUInt16BE(10, 2);
  reply.writeUInt16BE(seq & 0xffff, 4);
  reply.writeUInt16BE(op & 0xffff, 6);
  reply.writeUInt16BE(status, 8);
  return reply;
}

function startVirtualDanteNode(
  arcPort: number,
  conmonPort: number,
  host: string,
  state: VirtualNodeState
): Promise<{ close: () => Promise<void>; state: VirtualNodeState }> {
  const arcSocket = dgram.createSocket('udp4');
  const cmSocket = dgram.createSocket('udp4');

  arcSocket.on('message', (msg, rinfo) => {
    if (msg.length < 8 || msg[0] !== 0x27 || msg[1] !== 0xff) return;
    const seq = msg.readUInt16BE(4);
    const op = msg.readUInt16BE(6);

    switch (op) {
      case ARC_OPCODES.GET_DEVICE_NAME: {
        const nameBuf = Buffer.from(`${state.name}\0`, 'utf8');
        const reply = Buffer.alloc(10 + nameBuf.length);
        reply[0] = 0x27;
        reply[1] = 0xff;
        reply.writeUInt16BE(reply.length, 2);
        reply.writeUInt16BE(seq, 4);
        reply.writeUInt16BE(op, 6);
        reply.writeUInt16BE(0, 8);
        nameBuf.copy(reply, 10);
        arcSocket.send(reply, rinfo.port, rinfo.address);
        return;
      }
      case ARC_OPCODES.GET_CHANNEL_COUNT: {
        const reply = Buffer.alloc(14);
        reply[0] = 0x27;
        reply[1] = 0xff;
        reply.writeUInt16BE(14, 2);
        reply.writeUInt16BE(seq, 4);
        reply.writeUInt16BE(op, 6);
        reply.writeUInt16BE(0, 8);
        reply.writeUInt16BE(state.txChannels.length, 10);
        reply.writeUInt16BE(state.rxChannels.length, 12);
        arcSocket.send(reply, rinfo.port, rinfo.address);
        return;
      }
      case ARC_OPCODES.GET_TX_CHANNELS: {
        const start = msg.length >= 14 ? msg.readUInt16BE(12) : 1;
        const batch = state.txChannels.filter((c) => c.id >= start).slice(0, 16);
        const headerLen = 12 + batch.length * 4;
        const strParts: Buffer[] = [];
        let cursor = headerLen;
        const entries: Array<{ id: number; off: number }> = [];
        for (const ch of batch) {
          const sb = Buffer.from(`${ch.label}\0`, 'utf8');
          entries.push({ id: ch.id, off: cursor });
          strParts.push(sb);
          cursor += sb.length;
        }
        const reply = Buffer.alloc(cursor);
        reply[0] = 0x27;
        reply[1] = 0xff;
        reply.writeUInt16BE(cursor, 2);
        reply.writeUInt16BE(seq, 4);
        reply.writeUInt16BE(op, 6);
        reply.writeUInt16BE(0, 8);
        reply.writeUInt16BE(batch.length, 10);
        entries.forEach((e, i) => {
          reply.writeUInt16BE(e.id, 12 + i * 4);
          reply.writeUInt16BE(e.off, 14 + i * 4);
        });
        let p = headerLen;
        for (const sb of strParts) {
          sb.copy(reply, p);
          p += sb.length;
        }
        arcSocket.send(reply, rinfo.port, rinfo.address);
        return;
      }
      case ARC_OPCODES.GET_RX_CHANNELS: {
        const start = msg.length >= 14 ? msg.readUInt16BE(12) : 1;
        const batch = state.rxChannels.filter((c) => c.id >= start).slice(0, 16);
        const headerLen = 12 + batch.length * 8;
        const strParts: Buffer[] = [];
        let cursor = headerLen;
        const entries: Array<{ id: number; lblOff: number; txChOff: number; txDevOff: number }> = [];
        for (const ch of batch) {
          const lb = Buffer.from(`${ch.label}\0`, 'utf8');
          const lblOff = cursor;
          strParts.push(lb);
          cursor += lb.length;
          let txChOff = 0;
          let txDevOff = 0;
          if (ch.txChannelLabel && ch.txDeviceName) {
            const cb = Buffer.from(`${ch.txChannelLabel}\0`, 'utf8');
            txChOff = cursor;
            strParts.push(cb);
            cursor += cb.length;
            const db = Buffer.from(`${ch.txDeviceName}\0`, 'utf8');
            txDevOff = cursor;
            strParts.push(db);
            cursor += db.length;
          }
          entries.push({ id: ch.id, lblOff, txChOff, txDevOff });
        }
        const reply = Buffer.alloc(cursor);
        reply[0] = 0x27;
        reply[1] = 0xff;
        reply.writeUInt16BE(cursor, 2);
        reply.writeUInt16BE(seq, 4);
        reply.writeUInt16BE(op, 6);
        reply.writeUInt16BE(0, 8);
        reply.writeUInt16BE(batch.length, 10);
        entries.forEach((e, i) => {
          const base = 12 + i * 8;
          reply.writeUInt16BE(e.id, base);
          reply.writeUInt16BE(e.lblOff, base + 2);
          reply.writeUInt16BE(e.txChOff, base + 4);
          reply.writeUInt16BE(e.txDevOff, base + 6);
        });
        let p = headerLen;
        for (const sb of strParts) {
          sb.copy(reply, p);
          p += sb.length;
        }
        arcSocket.send(reply, rinfo.port, rinfo.address);
        return;
      }
      case ARC_OPCODES.ADD_SUBSCRIPTION: {
        const rxId = msg.readUInt16BE(10);
        const chOff = msg.readUInt16BE(12);
        const devOff = msg.readUInt16BE(14);
        const ch = state.rxChannels.find((c) => c.id === rxId);
        if (!ch) {
          arcSocket.send(makeAck(seq, op, 0x0003), rinfo.port, rinfo.address);
          return;
        }
        ch.txChannelLabel = readCString(msg, chOff);
        ch.txDeviceName = readCString(msg, devOff);
        arcSocket.send(makeAck(seq, op, 0x0000), rinfo.port, rinfo.address);
        return;
      }
      case ARC_OPCODES.CLEAR_SUBSCRIPTION: {
        const rxId = msg.readUInt16BE(10);
        const ch = state.rxChannels.find((c) => c.id === rxId);
        if (ch) {
          ch.txChannelLabel = undefined;
          ch.txDeviceName = undefined;
        }
        arcSocket.send(makeAck(seq, op, 0x0000), rinfo.port, rinfo.address);
        return;
      }
      case ARC_OPCODES.SET_DEVICE_NAME: {
        state.name = readCString(msg, 10);
        arcSocket.send(makeAck(seq, op, 0x0000), rinfo.port, rinfo.address);
        return;
      }
      case ARC_OPCODES.SET_TX_CHANNEL_NAME: {
        const id = msg.readUInt16BE(10);
        const ch = state.txChannels.find((c) => c.id === id);
        if (ch) ch.label = readCString(msg, 12);
        arcSocket.send(makeAck(seq, op, 0x0000), rinfo.port, rinfo.address);
        return;
      }
      case ARC_OPCODES.SET_RX_CHANNEL_NAME: {
        const id = msg.readUInt16BE(10);
        const ch = state.rxChannels.find((c) => c.id === id);
        if (ch) ch.label = readCString(msg, 12);
        arcSocket.send(makeAck(seq, op, 0x0000), rinfo.port, rinfo.address);
        return;
      }
      case ARC_OPCODES.SET_SAMPLE_RATE: {
        state.sampleRate = msg.readUInt32BE(12);
        arcSocket.send(makeAck(seq, op, 0x0000), rinfo.port, rinfo.address);
        return;
      }
      case ARC_OPCODES.SET_ENCODING: {
        state.encodingBits = msg.readUInt32BE(12);
        arcSocket.send(makeAck(seq, op, 0x0000), rinfo.port, rinfo.address);
        return;
      }
      case ARC_OPCODES.SET_LATENCY: {
        state.latencyUs = msg.readUInt32BE(12);
        arcSocket.send(makeAck(seq, op, 0x0000), rinfo.port, rinfo.address);
        return;
      }
      case ARC_OPCODES.SET_CLOCK_CONFIG: {
        const flags = msg[10];
        state.preferredLeader = (flags & 0x01) !== 0;
        state.syncToExternal = (flags & 0x02) !== 0;
        state.domain = msg[11];
        state.priority1 = msg[12];
        arcSocket.send(makeAck(seq, op, 0x0000), rinfo.port, rinfo.address);
        return;
      }
      case ARC_OPCODES.SET_AES67_CONFIG: {
        state.aes67Enabled = msg[10] === 1;
        state.aes67Prefix = `${msg[11]}.${msg[12]}`;
        arcSocket.send(makeAck(seq, op, 0x0000), rinfo.port, rinfo.address);
        return;
      }
      case ARC_OPCODES.ADD_MULTICAST_FLOW: {
        const address = `${msg[10]}.${msg[11]}.${msg[12]}.${msg[13]}`;
        const port = msg.readUInt16BE(14);
        const isAes67 = msg[16] === 1;
        const count = msg[17];
        const channelIds: number[] = [];
        for (let i = 0; i < count; i++) channelIds.push(msg.readUInt16BE(18 + i * 2));
        state.multicastFlows.push({ address, port, channelIds, isAes67 });
        arcSocket.send(makeAck(seq, op, 0x0000), rinfo.port, rinfo.address);
        return;
      }
      case ARC_OPCODES.DELETE_MULTICAST_FLOW: {
        const address = `${msg[10]}.${msg[11]}.${msg[12]}.${msg[13]}`;
        state.multicastFlows = state.multicastFlows.filter((f) => f.address !== address);
        arcSocket.send(makeAck(seq, op, 0x0000), rinfo.port, rinfo.address);
        return;
      }
      case ARC_OPCODES.SET_NETWORK_CONFIG: {
        const dhcp = msg[11] === 1;
        state.primaryDhcp = dhcp;
        if (!dhcp) {
          state.primaryIp = `${msg[12]}.${msg[13]}.${msg[14]}.${msg[15]}`;
          state.primaryMask = `${msg[16]}.${msg[17]}.${msg[18]}.${msg[19]}`;
          state.primaryGw = `${msg[20]}.${msg[21]}.${msg[22]}.${msg[23]}`;
        }
        arcSocket.send(makeAck(seq, op, 0x0000), rinfo.port, rinfo.address);
        return;
      }
      case ARC_OPCODES.SET_SWITCH_MODE: {
        state.switchMode = msg[10] === 1 ? 'Redundant' : 'Switched';
        arcSocket.send(makeAck(seq, op, 0x0000), rinfo.port, rinfo.address);
        return;
      }
      case ARC_OPCODES.SET_IDENTIFY: {
        state.identifying = msg[10] === 1;
        arcSocket.send(makeAck(seq, op, 0x0000), rinfo.port, rinfo.address);
        return;
      }
      case ARC_OPCODES.SET_DEVICE_LOCK: {
        state.locked = msg[10] === 1;
        state.pin = msg.subarray(12, 16).toString('ascii');
        arcSocket.send(makeAck(seq, op, 0x0000), rinfo.port, rinfo.address);
        return;
      }
      default:
        arcSocket.send(makeAck(seq, op, 0x0002), rinfo.port, rinfo.address);
    }
  });

  cmSocket.on('message', (msg, rinfo) => {
    if (msg.length < 8) return;
    if (msg.readUInt16BE(0) !== CONMON_HEADER) return;
    const seq = msg.readUInt16BE(4);
    const op = msg.readUInt16BE(6);
    if (op === CONMON_TELEMETRY_OPCODE) {
      // Gently vary meter levels slightly on each poll like real audio
      state.telemetry.txLevelsDb = state.telemetry.txLevelsDb.map((v, i) =>
        Math.max(-60, Math.min(-3, Math.round(v + Math.sin(Date.now() / 400 + i) * 3)))
      );
      const reply = Buffer.from(encodeConMonTelemetryReply(seq, state.telemetry));
      cmSocket.send(reply, rinfo.port, rinfo.address);
    }
  });

  return new Promise((resolve, reject) => {
    let bound = 0;
    const onBind = () => {
      if (++bound === 2) {
        resolve({
          state,
          close: () =>
            new Promise((done) => {
              let closed = 0;
              const onClose = () => {
                if (++closed === 2) done();
              };
              arcSocket.close(onClose);
              cmSocket.close(onClose);
            }),
        });
      }
    };
    arcSocket.on('error', reject);
    cmSocket.on('error', reject);
    arcSocket.bind(arcPort, host, onBind);
    cmSocket.bind(conmonPort, host, onBind);
  });
}

function makeDefaultStageboxState(): VirtualNodeState {
  return {
    name: 'Virtual-Rio3224',
    sampleRate: 48000,
    encodingBits: 24,
    latencyUs: 1000,
    preferredLeader: true,
    syncToExternal: false,
    domain: 0,
    priority1: 128,
    aes67Enabled: true,
    aes67Prefix: '239.69',
    switchMode: 'Redundant',
    identifying: false,
    locked: false,
    pin: '1234',
    primaryIp: '127.0.0.1',
    primaryMask: '255.255.255.0',
    primaryGw: '',
    primaryDhcp: false,
    txChannels: [
      { id: 1, label: 'Kick-In' },
      { id: 2, label: 'Snare-Top' },
      { id: 3, label: 'Bass-DI' },
      { id: 4, label: 'Vocal-Lead' },
      { id: 5, label: 'Guitar-L' },
      { id: 6, label: 'Guitar-R' },
    ],
    rxChannels: [
      { id: 1, label: 'Main-L', txChannelLabel: 'Kick-In', txDeviceName: 'Virtual-Rio3224' },
      { id: 2, label: 'Main-R' },
      { id: 3, label: 'Mon-1' },
      { id: 4, label: 'Mon-2' },
    ],
    multicastFlows: [],
    telemetry: {
      temperatureC: 39.5,
      uptimeHours: 14.2,
      offsetUs: 0.08,
      jitterUs: 0.03,
      frequencyOffsetPpm: 0.12,
      primaryLinkUp: true,
      secondaryLinkUp: true,
      primarySpeedMbps: 1000,
      secondarySpeedMbps: 1000,
      rxErrors: 0,
      txErrors: 0,
      crcErrors: 0,
      droppedPackets: 0,
      latencyHistogram: [82, 12, 5, 1, 0, 0],
      txLevelsDb: [-12, -16, -20, -10, -22, -24],
      rxLevelsDb: [-14, -48, -32, -52],
    },
  };
}

async function runTests() {
  const baseUrl = process.env.DANTE_APP_URL || 'http://localhost:3000';
  const node = await startVirtualDanteNode(4440, 8700, '127.0.0.1', makeDefaultStageboxState());

  try {
    const post = async (path: string, body: unknown) => {
      const res = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };

    // 1. Sync device (ARC discovery + ConMon telemetry)
    const sync = await post('/api/dante/sync-device', { ip: '127.0.0.1', port: 4440, conmonPort: 8700 });
    assert.equal(sync.status, 200);
    assert.equal(sync.data.ok, true);
    assert.equal(sync.data.device.name, 'Virtual-Rio3224');
    assert.equal(sync.data.device.txChannels.length, 6);
    assert.equal(sync.data.device.rxChannels.length, 4);
    assert.equal(sync.data.device.subscriptions.length, 1);
    assert.equal(sync.data.device.temperatureC, 39.5);
    assert.equal(sync.data.device.switchMode, 'Redundant');
    assert.equal(sync.data.device.primaryNet.linkSpeedMbps, 1000);
    console.log('✓ Sync + ConMon OK:', sync.data.note);

    // 2. Test EVERY single ARC command against virtual hardware state
    const checks: Array<{ cmd: Record<string, unknown>; verify: () => void; label: string }> = [
      {
        label: 'add_subscription',
        cmd: { type: 'add_subscription', rxChannelId: 2, txChannelLabel: 'Snare-Top', txDeviceName: 'Virtual-Rio3224' },
        verify: () => {
          assert.equal(node.state.rxChannels[1].txChannelLabel, 'Snare-Top');
        },
      },
      {
        label: 'clear_subscription',
        cmd: { type: 'clear_subscription', rxChannelId: 1 },
        verify: () => {
          assert.equal(node.state.rxChannels[0].txChannelLabel, undefined);
        },
      },
      {
        label: 'set_tx_channel_name',
        cmd: { type: 'set_tx_channel_name', channelId: 3, newLabel: 'Synth-Bass' },
        verify: () => {
          assert.equal(node.state.txChannels[2].label, 'Synth-Bass');
        },
      },
      {
        label: 'set_rx_channel_name',
        cmd: { type: 'set_rx_channel_name', channelId: 4, newLabel: 'IEM-Vox' },
        verify: () => {
          assert.equal(node.state.rxChannels[3].label, 'IEM-Vox');
        },
      },
      {
        label: 'set_device_name',
        cmd: { type: 'set_device_name', newName: 'Rio3224-StageA' },
        verify: () => {
          assert.equal(node.state.name, 'Rio3224-StageA');
        },
      },
      {
        label: 'set_sample_rate',
        cmd: { type: 'set_sample_rate', sampleRate: 96000 },
        verify: () => {
          assert.equal(node.state.sampleRate, 96000);
        },
      },
      {
        label: 'set_encoding',
        cmd: { type: 'set_encoding', encoding: 'PCM32' },
        verify: () => {
          assert.equal(node.state.encodingBits, 32);
        },
      },
      {
        label: 'set_latency',
        cmd: { type: 'set_latency', latencyMs: 0.25 },
        verify: () => {
          assert.equal(node.state.latencyUs, 250);
        },
      },
      {
        label: 'set_clock_config',
        cmd: { type: 'set_clock_config', preferredLeader: false, syncToExternal: true, domain: 2, priority1: 64 },
        verify: () => {
          assert.equal(node.state.preferredLeader, false);
          assert.equal(node.state.syncToExternal, true);
          assert.equal(node.state.domain, 2);
          assert.equal(node.state.priority1, 64);
        },
      },
      {
        label: 'set_aes67',
        cmd: { type: 'set_aes67', enabled: true, prefix: '239.70' },
        verify: () => {
          assert.equal(node.state.aes67Enabled, true);
          assert.equal(node.state.aes67Prefix, '239.70');
        },
      },
      {
        label: 'add_multicast_flow',
        cmd: { type: 'add_multicast_flow', address: '239.69.12.1', port: 4321, channelIds: [1, 2, 3, 4], isAes67: true },
        verify: () => {
          assert.equal(node.state.multicastFlows.length, 1);
          assert.equal(node.state.multicastFlows[0].address, '239.69.12.1');
        },
      },
      {
        label: 'delete_multicast_flow',
        cmd: { type: 'delete_multicast_flow', address: '239.69.12.1' },
        verify: () => {
          assert.equal(node.state.multicastFlows.length, 0);
        },
      },
      {
        label: 'set_network_config',
        cmd: { type: 'set_network_config', iface: 'primary', mode: 'Static', ip: '192.168.10.25', subnetMask: '255.255.255.0', gateway: '192.168.10.1' },
        verify: () => {
          assert.equal(node.state.primaryIp, '192.168.10.25');
          assert.equal(node.state.primaryGw, '192.168.10.1');
        },
      },
      {
        label: 'set_switch_mode',
        cmd: { type: 'set_switch_mode', mode: 'Switched' },
        verify: () => {
          assert.equal(node.state.switchMode, 'Switched');
        },
      },
      {
        label: 'set_identify',
        cmd: { type: 'set_identify', enabled: true },
        verify: () => {
          assert.equal(node.state.identifying, true);
        },
      },
      {
        label: 'set_device_lock',
        cmd: { type: 'set_device_lock', locked: true, pin: '4321' },
        verify: () => {
          assert.equal(node.state.locked, true);
          assert.equal(node.state.pin, '4321');
        },
      },
    ];

    for (const check of checks) {
      const res = await post('/api/dante/arc-send', {
        targetIp: '127.0.0.1',
        port: 4440,
        command: check.cmd,
      });
      assert.equal(res.status, 200, `${check.label} HTTP status`);
      assert.equal(res.data.status, 'ack', `${check.label} ACK expected, got ${res.data.status}: ${res.data.note}`);
      check.verify();
      console.log(`✓ ARC ${check.label} ACK (${res.data.rttMs ?? 0} ms)`);
    }

    // 3. Dedicated ConMon telemetry poll
    const tm = await post('/api/dante/telemetry', { ip: '127.0.0.1', port: 8700 });
    assert.equal(tm.status, 200);
    assert.equal(tm.data.status, 'ok');
    assert.equal(tm.data.telemetry.temperatureC, 39.5);
    assert.equal(tm.data.telemetry.txLevelsDb.length, 6);
    console.log(`✓ ConMon Telemetry OK (${tm.data.rttMs ?? 0} ms, temp=${tm.data.telemetry.temperatureC}°C)`);

    // 4. Re-sync to verify persisted state matches across round-trip
    const resync = await post('/api/dante/sync-device', { ip: '127.0.0.1', port: 4440, conmonPort: 8700 });
    assert.equal(resync.data.device.name, 'Rio3224-StageA');
    assert.equal(resync.data.device.txChannels[2].label, 'Synth-Bass');
    assert.equal(resync.data.device.rxChannels[3].label, 'IEM-Vox');
    assert.equal(resync.data.device.subscriptions.length, 1);
    assert.equal(resync.data.device.subscriptions[0].txChannelLabel, 'Snare-Top');
    console.log('✓ Re-sync round-trip verified!');

    // 5. Security & validation rejection checks
    const badCases = [
      { targetIp: '169.254.169.254', command: { type: 'set_identify', enabled: true } },
      { targetIp: '127.0.0.1', command: { type: 'add_multicast_flow', address: '8.8.8.8', port: 4321, channelIds: [1] } },
      { targetIp: '127.0.0.1', command: { type: 'set_latency', latencyMs: 99 } },
      { targetIp: '127.0.0.1', command: { type: 'set_encoding', encoding: 'MP3' } },
      { targetIp: '127.0.0.1', command: { type: 'set_device_lock', locked: true, pin: 'ab' } },
      { targetIp: '127.0.0.1', command: { type: 'set_aes67', enabled: true, prefix: '10.0' } },
    ];
    for (const bad of badCases) {
      const res = await post('/api/dante/arc-send', bad);
      assert.equal(res.status, 400, `Expected 400 for ${JSON.stringify(bad)}`);
    }
    console.log('✓ Security validation checks passed (6/6 invalid payloads rejected with HTTP 400)');
    console.log('\nALL VIRTUAL DANTE SYSTEM CHECKS PASSED!');
  } finally {
    await node.close();
  }
}

async function runServe() {
  const node = await startVirtualDanteNode(4440, 8700, '127.0.0.1', makeDefaultStageboxState());
  console.log('Virtual Dante node listening on 127.0.0.1:4440 (ARC) & :8700 (ConMon)');
  const shutdown = async () => {
    await node.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv.includes('--serve')) {
  void runServe();
} else {
  void runTests();
}
