import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateAsioLatency,
  createDefaultAsioConfig,
  createDefaultVirtualSoundcardConfig,
  decodeRtpAudioPacket,
  decodeSapAnnouncementPacket,
  encodeRtpAudioPacket,
  encodeSapAnnouncementPacket,
  estimatedAes67BitrateMbps,
  generateAes67DaemonJson,
  generateAes67PtpCommands,
  generateAes67SessionSdp,
  generateAsioBridgeProfileJson,
  generateFlexAsioTomlConfig,
  generatePipeWireAes67Config,
  generatePcmFrameSamples,
  generateWineAsioSetupScript,
  hashStringToMsgId,
  isAllowedAes67StreamIp,
  isValidAes67SessionName,
  isValidAsioDriverName,
  isValidRtpPort,
  measurePcmPayloadLevels,
  parseAes67Sdp,
  rtpSequenceDelta,
  sanitizeLinuxIface,
  updateRfc3550JitterUs,
} from './aes67Engine.ts';

test('RTP L24 encode/decode round-trip preserves header and measures -20 dBFS sine accurately', () => {
  const state = { phase: 0, b0: 0, b1: 0, b2: 0, seed: 12345 };
  const samples = generatePcmFrameSamples(48, 2, 48000, 'sine_1khz_minus20', state);
  const packet = encodeRtpAudioPacket({
    payloadType: 96,
    sequenceNumber: 65535,
    timestamp: 48000,
    ssrc: 0x12345678,
    encoding: 'L24',
    samples,
  });

  assert.equal(packet.length, 12 + 48 * 2 * 3);
  const decoded = decodeRtpAudioPacket(packet);
  assert.ok(decoded);
  assert.equal(decoded.header.version, 2);
  assert.equal(decoded.header.payloadType, 96);
  assert.equal(decoded.header.sequenceNumber, 65535);
  assert.equal(decoded.header.timestamp, 48000);
  assert.equal(decoded.header.ssrc, 0x12345678);

  const levels = measurePcmPayloadLevels(decoded.payload, 2, 'L24');
  assert.equal(levels.length, 2);
  assert.ok(levels[0].peakDbfs > -20.3 && levels[0].peakDbfs < -19.7, `Unexpected peak ${levels[0].peakDbfs}`);
  assert.ok(levels[0].rmsDbfs > -23.5 && levels[0].rmsDbfs < -22.5, `Unexpected rms ${levels[0].rmsDbfs}`);
});

test('RTP L16 silence encodes to exact -96 dBFS floor', () => {
  const state = { phase: 0, b0: 0, b1: 0, b2: 0, seed: 1 };
  const samples = generatePcmFrameSamples(48, 4, 48000, 'silence', state);
  const packet = encodeRtpAudioPacket({
    payloadType: 97,
    sequenceNumber: 42,
    timestamp: 960,
    ssrc: 0xdeadbeef,
    encoding: 'L16',
    samples,
  });

  assert.equal(packet.length, 12 + 48 * 4 * 2);
  const decoded = decodeRtpAudioPacket(packet);
  assert.ok(decoded);
  const levels = measurePcmPayloadLevels(decoded.payload, 4, 'L16');
  assert.equal(levels.length, 4);
  for (const m of levels) {
    assert.equal(m.peakDbfs, -96);
    assert.equal(m.rmsDbfs, -96);
  }
});

test('RTP sequence wraparound delta and RFC-3550 jitter estimation work accurately', () => {
  assert.equal(rtpSequenceDelta(0, 65535), 1);
  assert.equal(rtpSequenceDelta(2, 65535), 3);
  assert.equal(rtpSequenceDelta(65535, 0), -1);

  const first = updateRfc3550JitterUs(0, null, 1000, 48000, 48000);
  assert.equal(first.jitterUs, 0);
  const second = updateRfc3550JitterUs(first.jitterSamples, first.transitSamples, 1001.5, 48048, 48000);
  assert.ok(second.jitterUs > 0);
  assert.ok(Math.abs(second.jitterUs - 31.3) < 0.2, `Expected ~31.3 us, got ${second.jitterUs}`);
});

test('AES67 SDP generate/parse round-trip and SAP announce/delete packets decode cleanly', () => {
  const sdp = generateAes67SessionSdp({
    sessionName: 'Linux-VSC-Main',
    originIp: '192.168.10.50',
    sessionId: '17000001',
    sessionVersion: '1',
    address: '239.69.1.10',
    ttl: 32,
    port: 5004,
    payloadType: 96,
    encoding: 'L24',
    sampleRate: 48000,
    channels: 8,
    packetTimeMs: 1,
    ptpDomain: 0,
    grandmasterId: '00-1D-C1-FF-FE-00-01-02',
    direction: 'sendonly',
  });

  const parsedSdp = parseAes67Sdp(sdp);
  assert.ok(parsedSdp);
  assert.equal(parsedSdp.sessionName, 'Linux-VSC-Main');
  assert.equal(parsedSdp.address, '239.69.1.10');
  assert.equal(parsedSdp.port, 5004);
  assert.equal(parsedSdp.encoding, 'L24');
  assert.equal(parsedSdp.sampleRate, 48000);
  assert.equal(parsedSdp.channels, 8);
  assert.equal(parsedSdp.packetTimeMs, 1);
  assert.equal(parsedSdp.ptpDomain, 0);
  assert.equal(parsedSdp.direction, 'sendonly');

  const sapTx = encodeSapAnnouncementPacket({
    originIp: '192.168.10.50',
    msgIdHash: hashStringToMsgId('tx-aes67-1'),
    sdp,
    isDelete: false,
  });
  const sapRx = decodeSapAnnouncementPacket(sapTx);
  assert.ok(sapRx);
  assert.equal(sapRx.isDelete, false);
  assert.equal(sapRx.originIp, '192.168.10.50');
  assert.equal(sapRx.mimeType, 'application/sdp');
  assert.equal(sapRx.sdp?.address, '239.69.1.10');

  const sapDel = encodeSapAnnouncementPacket({
    originIp: '192.168.10.50',
    msgIdHash: hashStringToMsgId('tx-aes67-1'),
    sdp,
    isDelete: true,
  });
  const sapDelRx = decodeSapAnnouncementPacket(sapDel);
  assert.ok(sapDelRx);
  assert.equal(sapDelRx.isDelete, true);
});

test('AES67 validators and Linux config generators sanitize inputs strictly', () => {
  assert.equal(isAllowedAes67StreamIp('239.69.1.10'), true);
  assert.equal(isAllowedAes67StreamIp('127.0.0.1'), true);
  assert.equal(isAllowedAes67StreamIp('192.168.1.25'), true);
  assert.equal(isAllowedAes67StreamIp('169.254.169.254'), false);
  assert.equal(isAllowedAes67StreamIp('8.8.8.8'), false);
  assert.equal(isAllowedAes67StreamIp('224.0.0.1'), false);

  assert.equal(isValidRtpPort(5004), true);
  assert.equal(isValidRtpPort(80), false);
  assert.equal(isValidRtpPort(70000), false);

  assert.equal(isValidAes67SessionName('VSC-Out-1-8'), true);
  assert.equal(isValidAes67SessionName('bad\nname;rm'), false);
  assert.equal(sanitizeLinuxIface('eth0; rm -rf /'), 'eth0');

  const cfg = createDefaultVirtualSoundcardConfig('192.168.10.50', 'enp3s0');
  const pw = generatePipeWireAes67Config(cfg);
  assert.match(pw, /libpipewire-module-rtp-sink/);
  assert.match(pw, /local\.ifname = "enp3s0"/);
  assert.match(pw, /destination\.ip = "239\.69\.1\.10"/);

  const daemonJson = JSON.parse(generateAes67DaemonJson(cfg));
  assert.equal(daemonJson.interface_name, 'enp3s0');
  assert.equal(daemonJson.sample_rate, 48000);
  assert.equal(daemonJson.sap_mcast_addr, '239.255.255.255');

  const ptp = generateAes67PtpCommands(cfg);
  assert.match(ptp, /ptp4l -i enp3s0/);
  assert.ok(estimatedAes67BitrateMbps(48000, 8, 'L24', 1) > 9);
});

test('ASIO config defaults, latency math, validators, and bridge config exporters work accurately', () => {
  assert.equal(isValidAsioDriverName('DanteVSC-ASIO'), true);
  assert.equal(isValidAsioDriverName('Bad;rm -rf'), false);
  assert.equal(isValidAsioDriverName(''), false);

  const latency = calculateAsioLatency(48000, 128, 1);
  assert.equal(latency.oneWayBufferMs, 2.67);
  assert.equal(latency.roundTripBufferMs, 5.33);
  assert.equal(latency.aes67NetworkMs, 1);
  assert.equal(latency.totalRoundTripMs, 6.33);

  const latency96 = calculateAsioLatency(96000, 64, 0.25);
  assert.equal(latency96.oneWayBufferMs, 0.67);
  assert.equal(latency96.totalRoundTripMs, 1.58);

  const cfg = createDefaultVirtualSoundcardConfig('192.168.10.50', 'enp3s0');
  cfg.asio = {
    ...createDefaultAsioConfig(8, 8),
    driverName: 'Studio-ASIO',
    bufferSizeSamples: 256,
    sampleFormat: 'ASIOSTFloat32LSB',
  };

  const wine = generateWineAsioSetupScript(cfg);
  assert.match(wine, /clock\.force-quantum 256/);
  assert.match(wine, /PIPEWIRE_LATENCY="256\/48000"/);
  assert.match(wine, /WINEASIO_NUMBER_INPUTS=8/);

  const flex = generateFlexAsioTomlConfig(cfg);
  assert.match(flex, /backend = "Windows WASAPI"/);
  assert.match(flex, /bufferSizeSamples = 256/);
  assert.match(flex, /wasapiExclusiveMode = true/);

  const profile = JSON.parse(generateAsioBridgeProfileJson(cfg));
  assert.equal(profile.asioDriver.name, 'Studio-ASIO');
  assert.equal(profile.asioDriver.sampleFormat, 'ASIOSTFloat32LSB');
  assert.equal(profile.asioDriver.latencyEstimateMs.oneWayBufferMs, 5.33);
  assert.equal(profile.aes67Transport.interfaceName, 'enp3s0');
});

