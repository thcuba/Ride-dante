import type {
  AudioEncoding,
  ComputedClockState,
  DanteDevice,
  DanteSubscription,
  LatencyMs,
  ResolvedSubscription,
  SampleRate,
} from '../types/dante';

/**
 * Validates a Dante device name according to Audinate / RFC-1035 rules:
 * - 1..31 chars
 * - letters, digits, hyphens only
 * - cannot start or end with a hyphen
 * - unique among existing devices (case-insensitive)
 */
export function validateDeviceName(
  name: string,
  existingNames: string[],
  currentName?: string
): { valid: boolean; error?: string } {
  const trimmed = name.trim();
  if (!trimmed) {
    return { valid: false, error: 'Il nome dispositivo non può essere vuoto.' };
  }
  if (trimmed.length > 31) {
    return { valid: false, error: 'Massimo 31 caratteri consentiti.' };
  }
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,29}[A-Za-z0-9])?$/.test(trimmed)) {
    return {
      valid: false,
      error: 'Usa solo lettere, numeri e trattini (non all’inizio o alla fine).',
    };
  }
  const lower = trimmed.toLowerCase();
  const currentLower = currentName?.toLowerCase();
  if (
    existingNames.some((n) => n.toLowerCase() === lower && n.toLowerCase() !== currentLower)
  ) {
    return { valid: false, error: `Esiste già un dispositivo chiamato "${trimmed}".` };
  }
  return { valid: true };
}

/**
 * Validates a Dante channel label (1..31 chars, no @ or control chars).
 */
export function validateChannelLabel(
  label: string,
  existingLabels: string[],
  currentLabel?: string
): { valid: boolean; error?: string } {
  const trimmed = label.trim();
  if (!trimmed) {
    return { valid: false, error: 'L’etichetta canale non può essere vuota.' };
  }
  if (trimmed.length > 31) {
    return { valid: false, error: 'Massimo 31 caratteri per etichetta canale.' };
  }
  if (/[@\r\n\t<>"]/.test(trimmed)) {
    return { valid: false, error: 'Caratteri non ammessi: @, virgolette o < >.' };
  }
  const lower = trimmed.toLowerCase();
  const currentLower = currentLabel?.toLowerCase();
  if (
    existingLabels.some((l) => l.toLowerCase() === lower && l.toLowerCase() !== currentLower)
  ) {
    return { valid: false, error: `Etichetta "${trimmed}" già usata su questo dispositivo.` };
  }
  return { valid: true };
}

/**
 * Validates an IPv4 address string.
 */
export function validateIpv4(ip: string): boolean {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const num = Number(part);
    return num >= 0 && num <= 255;
  });
}

/**
 * Converts dotted IPv4 address to 32-bit unsigned integer.
 */
export function ipv4ToInt(ip: string): number {
  return (
    ip
      .trim()
      .split('.')
      .reduce((acc, octet) => ((acc << 8) | Number(octet)) >>> 0, 0) >>> 0
  );
}

/**
 * Checks whether two IPv4 addresses sit on the same subnet given a mask.
 */
export function areInSameSubnet(ipA: string, ipB: string, mask: string): boolean {
  if (!validateIpv4(ipA) || !validateIpv4(ipB) || !validateIpv4(mask)) return false;
  const maskInt = ipv4ToInt(mask);
  return ((ipv4ToInt(ipA) & maskInt) >>> 0) === ((ipv4ToInt(ipB) & maskInt) >>> 0);
}

/**
 * Detects devices whose Primary IP does not share the majority subnet.
 */
export function detectSubnetMismatches(devices: DanteDevice[]): string[] {
  const online = devices.filter((d) => d.primaryNet.linkUp && validateIpv4(d.primaryNet.ip));
  if (online.length < 2) return [];

  const subnetCounts = new Map<string, number>();
  for (const d of online) {
    const netId = ((ipv4ToInt(d.primaryNet.ip) & ipv4ToInt(d.primaryNet.subnetMask)) >>> 0).toString();
    subnetCounts.set(netId, (subnetCounts.get(netId) ?? 0) + 1);
  }

  let dominantNet = '';
  let maxCount = -1;
  for (const [netId, count] of subnetCounts.entries()) {
    if (count > maxCount) {
      dominantNet = netId;
      maxCount = count;
    }
  }

  return online
    .filter((d) => {
      const netId = ((ipv4ToInt(d.primaryNet.ip) & ipv4ToInt(d.primaryNet.subnetMask)) >>> 0).toString();
      return netId !== dominantNet;
    })
    .map((d) => d.id);
}

/**
 * Simplified deterministic Best Master Clock Algorithm (BMCA) matching Dante PTP behavior:
 * 1. Primary link must be up
 * 2. Devices with Preferred Leader + Sync to External rank highest
 * 3. Devices with Preferred Leader rank next
 * 4. Devices with Sync to External rank next
 * 5. Priority1 (lower wins), Priority2 (lower wins), then lowest Primary MAC address
 */
export function computeClockStates(devices: DanteDevice[]): Record<string, ComputedClockState> {
  const result: Record<string, ComputedClockState> = {};
  const candidates = devices.filter((d) => d.primaryNet.linkUp);

  if (candidates.length === 0) {
    for (const d of devices) {
      result[d.id] = {
        deviceId: d.id,
        role: 'Sync Error',
        leaderDeviceName: 'Nessuno',
        leaderMac: '00:00:00:00:00:00',
        muted: true,
        reason: 'Collegamento primario assente',
      };
    }
    return result;
  }

  const scoreCandidate = (d: DanteDevice): number => {
    if (d.clock.preferredLeader && d.clock.syncToExternal) return 0;
    if (d.clock.preferredLeader) return 1;
    if (d.clock.syncToExternal) return 2;
    return 3;
  };

  const sorted = [...candidates].sort((a, b) => {
    const tierDiff = scoreCandidate(a) - scoreCandidate(b);
    if (tierDiff !== 0) return tierDiff;
    if (a.clock.priority1 !== b.clock.priority1) return a.clock.priority1 - b.clock.priority1;
    if (a.clock.priority2 !== b.clock.priority2) return a.clock.priority2 - b.clock.priority2;
    return a.primaryNet.mac.localeCompare(b.primaryNet.mac);
  });

  const leader = sorted[0];

  for (const d of devices) {
    if (!d.primaryNet.linkUp) {
      result[d.id] = {
        deviceId: d.id,
        role: 'Sync Error',
        leaderDeviceName: leader.name,
        leaderMac: leader.primaryNet.mac,
        muted: true,
        reason: 'Porta primaria disconnessa',
      };
    } else if (d.id === leader.id) {
      result[d.id] = {
        deviceId: d.id,
        role: d.clock.syncToExternal ? 'External' : 'Leader',
        leaderDeviceName: leader.name,
        leaderMac: leader.primaryNet.mac,
        muted: false,
      };
    } else {
      result[d.id] = {
        deviceId: d.id,
        role: 'Follower',
        leaderDeviceName: leader.name,
        leaderMac: leader.primaryNet.mac,
        muted: false,
      };
    }
  }

  return result;
}

/**
 * Checks whether a TX channel on a device is carried by a multicast flow.
 */
export function findMulticastFlowForChannel(
  device: DanteDevice,
  txChannelId: number
) {
  return device.multicastFlows.find((flow) => flow.channelIds.includes(txChannelId));
}

/**
 * Calculates approximate audio stream bandwidth in Mbps for N channels.
 * Includes Dante/RTP/UDP/IP/Ethernet packet framing overhead (~18%).
 */
export function calculateStreamBandwidthMbps(
  channelCount: number,
  sampleRate: SampleRate,
  encoding: AudioEncoding
): number {
  if (channelCount <= 0) return 0;
  const bitsPerSample = encoding === 'PCM16' ? 16 : encoding === 'PCM24' ? 24 : 32;
  const payloadMbps = (channelCount * sampleRate * bitsPerSample) / 1_000_000;
  return Number((payloadMbps * 1.18).toFixed(2));
}

/**
 * Computes how many Tx/Rx flows each device is currently consuming.
 * Unicast flows bundle up to 4 channels per destination device; each multicast flow consumes 1 Tx flow.
 */
export function calculateFlowUsage(devices: DanteDevice[]): Record<
  string,
  { txFlowsUsed: number; rxFlowsUsed: number; txBandwidthMbps: number; rxBandwidthMbps: number }
> {
  const usage: Record<
    string,
    { txFlowsUsed: number; rxFlowsUsed: number; txBandwidthMbps: number; rxBandwidthMbps: number }
  > = {};
  const byName = new Map<string, DanteDevice>(devices.map((d) => [d.name, d]));

  for (const d of devices) {
    usage[d.id] = {
      txFlowsUsed: d.multicastFlows.length,
      rxFlowsUsed: 0,
      txBandwidthMbps: d.multicastFlows.reduce(
        (sum, f) => sum + calculateStreamBandwidthMbps(f.channelIds.length, d.sampleRate, d.encoding),
        0
      ),
      rxBandwidthMbps: 0,
    };
  }

  for (const rxDev of devices) {
    // Group RX subscriptions by source device + multicast flow
    const rxGroups = new Map<string, number>();
    const txUnicastPairs = new Map<string, number>();

    for (const sub of rxDev.subscriptions) {
      const txDev = byName.get(sub.txDeviceName);
      if (!txDev) continue;
      const txCh = txDev.txChannels.find((c) => c.label === sub.txChannelLabel);
      if (!txCh) continue;

      const mcast = findMulticastFlowForChannel(txDev, txCh.id);
      if (mcast) {
        const key = `mcast:${txDev.id}:${mcast.id}`;
        rxGroups.set(key, (rxGroups.get(key) ?? 0) + 1);
      } else {
        const key = `uni:${txDev.id}`;
        rxGroups.set(key, (rxGroups.get(key) ?? 0) + 1);
        const pairKey = `${txDev.id}->${rxDev.id}`;
        txUnicastPairs.set(pairKey, (txUnicastPairs.get(pairKey) ?? 0) + 1);
      }
      usage[rxDev.id].rxBandwidthMbps = Number(
        (
          usage[rxDev.id].rxBandwidthMbps +
          calculateStreamBandwidthMbps(1, txDev.sampleRate, txDev.encoding)
        ).toFixed(2)
      );
    }

    for (const [key, chCount] of rxGroups.entries()) {
      const flowsNeeded = Math.ceil(chCount / (key.startsWith('mcast:') ? 8 : 4));
      usage[rxDev.id].rxFlowsUsed += flowsNeeded;
    }

    for (const [pairKey, chCount] of txUnicastPairs.entries()) {
      const txId = pairKey.split('->')[0];
      const flowsNeeded = Math.ceil(chCount / 4);
      usage[txId].txFlowsUsed += flowsNeeded;
      const txDev = devices.find((d) => d.id === txId);
      if (txDev) {
        usage[txId].txBandwidthMbps = Number(
          (
            usage[txId].txBandwidthMbps +
            calculateStreamBandwidthMbps(chCount, txDev.sampleRate, txDev.encoding)
          ).toFixed(2)
        );
      }
    }
  }

  return usage;
}

/**
 * Resolves all subscriptions across the network into statuses.
 */
export function resolveAllSubscriptions(devices: DanteDevice[]): ResolvedSubscription[] {
  const byName = new Map<string, DanteDevice>(devices.map((d) => [d.name, d]));
  const flowUsage = calculateFlowUsage(devices);
  const resolved: ResolvedSubscription[] = [];

  for (const rxDev of devices) {
    const rxOverLimit = (flowUsage[rxDev.id]?.rxFlowsUsed ?? 0) > rxDev.maxRxFlows;

    for (const sub of rxDev.subscriptions) {
      const txDev = byName.get(sub.txDeviceName);
      if (!txDev) {
        resolved.push({
          rxDeviceId: rxDev.id,
          rxChannelId: sub.rxChannelId,
          txDeviceName: sub.txDeviceName,
          txChannelLabel: sub.txChannelLabel,
          status: 'unresolved',
          detail: `Dispositivo sorgente "${sub.txDeviceName}" non trovato sulla rete`,
        });
        continue;
      }

      const txCh = txDev.txChannels.find((c) => c.label === sub.txChannelLabel);
      if (!txCh) {
        resolved.push({
          rxDeviceId: rxDev.id,
          rxChannelId: sub.rxChannelId,
          txDeviceId: txDev.id,
          txDeviceName: txDev.name,
          txChannelLabel: sub.txChannelLabel,
          status: 'unresolved',
          detail: `Canale "${sub.txChannelLabel}" assente o rinominato su ${txDev.name}`,
        });
        continue;
      }

      if (txDev.sampleRate !== rxDev.sampleRate) {
        resolved.push({
          rxDeviceId: rxDev.id,
          rxChannelId: sub.rxChannelId,
          txDeviceId: txDev.id,
          txDeviceName: txDev.name,
          txChannelId: txCh.id,
          txChannelLabel: sub.txChannelLabel,
          status: 'sample_rate_mismatch',
          detail: `Sample rate non compatibile: ${txDev.sampleRate / 1000} kHz → ${rxDev.sampleRate / 1000} kHz`,
        });
        continue;
      }

      const txOverLimit = (flowUsage[txDev.id]?.txFlowsUsed ?? 0) > txDev.maxTxFlows;
      if (rxOverLimit || txOverLimit) {
        resolved.push({
          rxDeviceId: rxDev.id,
          rxChannelId: sub.rxChannelId,
          txDeviceId: txDev.id,
          txDeviceName: txDev.name,
          txChannelId: txCh.id,
          txChannelLabel: sub.txChannelLabel,
          status: 'flow_limit_exceeded',
          detail: rxOverLimit
            ? `Limite flussi Rx superato su ${rxDev.name}`
            : `Limite flussi Tx superato su ${txDev.name}`,
        });
        continue;
      }

      const mcast = findMulticastFlowForChannel(txDev, txCh.id);
      if (mcast) {
        resolved.push({
          rxDeviceId: rxDev.id,
          rxChannelId: sub.rxChannelId,
          txDeviceId: txDev.id,
          txDeviceName: txDev.name,
          txChannelId: txCh.id,
          txChannelLabel: sub.txChannelLabel,
          status: 'multicast',
          detail: `Flusso Multicast ${mcast.address}:${mcast.port}`,
        });
        continue;
      }

      resolved.push({
        rxDeviceId: rxDev.id,
        rxChannelId: sub.rxChannelId,
        txDeviceId: txDev.id,
        txDeviceName: txDev.name,
        txChannelId: txCh.id,
        txChannelLabel: sub.txChannelLabel,
        status: 'connected',
        detail: `Unicast attivo (${sub.txChannelLabel}@${txDev.name})`,
      });
    }
  }

  return resolved;
}

/**
 * Generates the next available Dante multicast IPv4 address in the 239.69.x.x range.
 */
export function generateNextMulticastAddress(
  existingAddresses: string[],
  prefix = '239.69'
): string {
  const used = new Set(existingAddresses);
  for (let third = 0; third <= 254; third++) {
    for (let fourth = 1; fourth <= 254; fourth++) {
      const candidate = `${prefix}.${third}.${fourth}`;
      if (!used.has(candidate)) {
        return candidate;
      }
    }
  }
  return `${prefix}.1.1`;
}

function escapeXml(str: string): string {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function unescapeXml(str: string): string {
  return str
    .replaceAll('&apos;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&');
}

/**
 * Exports the entire Dante network configuration as an Audinate-style Dante Controller XML preset.
 */
export function exportPresetXml(devices: DanteDevice[], presetName = 'Linux-Dante-Preset'): string {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    `<preset version="2.2.0" name="${escapeXml(presetName)}" exportedAt="${new Date().toISOString()}">`,
  ];

  for (const d of devices) {
    lines.push('  <device>');
    lines.push(`    <name>${escapeXml(d.name)}</name>`);
    lines.push(`    <manufacturer>${escapeXml(d.manufacturer)}</manufacturer>`);
    lines.push(`    <model>${escapeXml(d.model)}</model>`);
    lines.push(`    <samplerate>${d.sampleRate}</samplerate>`);
    lines.push(`    <encoding>${d.encoding}</encoding>`);
    lines.push(`    <latency_ms>${d.latencyMs}</latency_ms>`);
    lines.push(`    <switch_mode>${d.switchMode}</switch_mode>`);
    lines.push(`    <preferred_master>${d.clock.preferredLeader ? 'true' : 'false'}</preferred_master>`);
    lines.push(`    <external_word_clock>${d.clock.syncToExternal ? 'true' : 'false'}</external_word_clock>`);
    lines.push(`    <aes67_enabled>${d.aes67.enabled ? 'true' : 'false'}</aes67_enabled>`);
    lines.push(`    <primary_ip mode="${d.primaryNet.mode}" mask="${d.primaryNet.subnetMask}" gw="${d.primaryNet.gateway}">${escapeXml(d.primaryNet.ip)}</primary_ip>`);
    lines.push('    <txchannels>');
    for (const ch of d.txChannels) {
      lines.push(`      <txchannel danteId="${ch.id}"><label>${escapeXml(ch.label)}</label></txchannel>`);
    }
    lines.push('    </txchannels>');
    lines.push('    <rxchannels>');
    for (const ch of d.rxChannels) {
      const sub = d.subscriptions.find((s) => s.rxChannelId === ch.id);
      if (sub) {
        lines.push(
          `      <rxchannel danteId="${ch.id}"><name>${escapeXml(ch.label)}</name><subscribed_channel>${escapeXml(sub.txChannelLabel)}</subscribed_channel><subscribed_device>${escapeXml(sub.txDeviceName)}</subscribed_device></rxchannel>`
        );
      } else {
        lines.push(`      <rxchannel danteId="${ch.id}"><name>${escapeXml(ch.label)}</name></rxchannel>`);
      }
    }
    lines.push('    </rxchannels>');
    lines.push('    <multicast_flows>');
    for (const f of d.multicastFlows) {
      lines.push(
        `      <flow id="${escapeXml(f.id)}" address="${escapeXml(f.address)}" port="${f.port}" aes67="${f.isAes67 ? 'true' : 'false'}">${f.channelIds.join(',')}</flow>`
      );
    }
    lines.push('    </multicast_flows>');
    lines.push('  </device>');
  }

  lines.push('</preset>');
  return lines.join('\n');
}

export interface ParsedPresetDevicePatch {
  name: string;
  sampleRate?: SampleRate;
  encoding?: AudioEncoding;
  latencyMs?: LatencyMs;
  preferredLeader?: boolean;
  syncToExternal?: boolean;
  aes67Enabled?: boolean;
  txLabels: Record<number, string>;
  rxLabels: Record<number, string>;
  subscriptions: DanteSubscription[];
  multicastFlows: {
    id: string;
    address: string;
    port: number;
    channelIds: number[];
    isAes67?: boolean;
  }[];
}

/**
 * Parses a Dante Controller XML preset file safely (regex/tag parser works identically in Node and browser).
 */
export function parsePresetXml(xmlText: string): {
  presetName: string;
  devices: ParsedPresetDevicePatch[];
} {
  if (!xmlText.includes('<preset') || !xmlText.includes('</preset>')) {
    throw new Error('File XML non valido: tag radice <preset> mancante.');
  }

  const presetNameMatch = xmlText.match(/<preset[^>]*name="([^"]*)"/);
  const presetName = presetNameMatch ? unescapeXml(presetNameMatch[1]) : 'Preset Importato';

  const deviceBlocks = [...xmlText.matchAll(/<device>([\s\S]*?)<\/device>/g)];
  if (deviceBlocks.length === 0) {
    throw new Error('Nessun blocco <device> trovato nel file XML.');
  }

  const getTag = (block: string, tag: string): string | undefined => {
    const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`));
    return m ? unescapeXml(m[1].trim()) : undefined;
  };

  const validSampleRates = new Set<number>([44100, 48000, 88200, 96000, 176400, 192000]);
  const validLatencies = new Set<number>([0.15, 0.25, 0.5, 1, 2, 5]);
  const validEncodings = new Set<string>(['PCM16', 'PCM24', 'PCM32']);

  const devices: ParsedPresetDevicePatch[] = deviceBlocks.map(([, block]) => {
    const name = getTag(block, 'name') ?? '';
    const srNum = Number(getTag(block, 'samplerate'));
    const latNum = Number(getTag(block, 'latency_ms'));
    const enc = getTag(block, 'encoding');

    const txLabels: Record<number, string> = {};
    for (const [, idStr, chBody] of block.matchAll(
      /<txchannel[^>]*danteId="(\d+)"[^>]*>([\s\S]*?)<\/txchannel>/g
    )) {
      const label = getTag(chBody, 'label');
      if (label) txLabels[Number(idStr)] = label;
    }

    const rxLabels: Record<number, string> = {};
    const subscriptions: DanteSubscription[] = [];
    for (const [, idStr, chBody] of block.matchAll(
      /<rxchannel[^>]*danteId="(\d+)"[^>]*>([\s\S]*?)<\/rxchannel>/g
    )) {
      const rxId = Number(idStr);
      const label = getTag(chBody, 'name');
      if (label) rxLabels[rxId] = label;
      const subCh = getTag(chBody, 'subscribed_channel');
      const subDev = getTag(chBody, 'subscribed_device');
      if (subCh && subDev) {
        subscriptions.push({
          rxChannelId: rxId,
          txDeviceName: subDev,
          txChannelLabel: subCh,
          createdAt: new Date().toISOString(),
        });
      }
    }

    const multicastFlows: ParsedPresetDevicePatch['multicastFlows'] = [];
    for (const [, attrs, idsText] of block.matchAll(/<flow\s+([^>]*)>([\s\S]*?)<\/flow>/g)) {
      const id = attrs.match(/id="([^"]*)"/)?.[1] ?? `mcast-${multicastFlows.length + 1}`;
      const address = attrs.match(/address="([^"]*)"/)?.[1] ?? '239.69.0.1';
      const port = Number(attrs.match(/port="(\d+)"/)?.[1] ?? 4321);
      const isAes67 = attrs.match(/aes67="([^"]*)"/)?.[1] === 'true';
      const channelIds = idsText
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
      if (channelIds.length > 0) {
        multicastFlows.push({ id, address, port, channelIds, isAes67 });
      }
    }

    return {
      name,
      sampleRate: validSampleRates.has(srNum) ? (srNum as SampleRate) : undefined,
      encoding: enc && validEncodings.has(enc) ? (enc as AudioEncoding) : undefined,
      latencyMs: validLatencies.has(latNum) ? (latNum as LatencyMs) : undefined,
      preferredLeader: getTag(block, 'preferred_master') === 'true',
      syncToExternal: getTag(block, 'external_word_clock') === 'true',
      aes67Enabled: getTag(block, 'aes67_enabled') === 'true',
      txLabels,
      rxLabels,
      subscriptions,
      multicastFlows,
    };
  });

  return { presetName, devices };
}

/**
 * Generates ready-to-run Linux CLI snippets for real Dante / AES67 networking.
 */
export function generateLinuxCommands(ifaceName: string, aes67Prefix = '239.69') {
  const safeIface = /^[A-Za-z0-9_.:-]{1,20}$/.test(ifaceName) ? ifaceName : 'eth0';
  const safePrefix = /^\d{1,3}\.\d{1,3}$/.test(aes67Prefix) ? aes67Prefix : '239.69';

  return {
    discovery: `# Scoperta dispositivi Dante via Avahi / mDNS sull'interfaccia ${safeIface}
avahi-browse -rt _netaudio-arc._udp
avahi-browse -rt _netaudio-cmc._udp
avahi-browse -rt _netaudio-chan._udp`,
    firewall: `# Regole UFW per traffico Dante, PTPv2 e AES67 su ${safeIface}
sudo ufw allow in on ${safeIface} to any port 5353 proto udp comment "mDNS Dante"
sudo ufw allow in on ${safeIface} to any port 4440 proto udp comment "Dante ARC"
sudo ufw allow in on ${safeIface} to any port 4455 proto udp comment "Dante Control"
sudo ufw allow in on ${safeIface} to any port 8700:8800 proto udp comment "Dante Monitoring"
sudo ufw allow in on ${safeIface} to any port 319:320 proto udp comment "PTPv2 Clock"
sudo ufw allow in on ${safeIface} to any port 4321 proto udp comment "Dante Audio"
sudo ufw allow in on ${safeIface} to any port 9875 proto udp comment "AES67 SAP"`,
    ptp: `# Verifica supporto Hardware Timestamping PTP e avvio linuxptp
sudo ethtool -T ${safeIface}
sudo ptp4l -i ${safeIface} -m -S --priority1=128 --domainNumber=0
sudo phc2sys -s ${safeIface} -c CLOCK_REALTIME -w -m`,
    pipewireAes67: `# Configurazione PipeWire / AES67 (~/.config/pipewire/pipewire.conf.d/60-aes67.conf)
context.modules = [
  {
    name = libpipewire-module-rtp-sap
    args = {
      local.ifname = ${safeIface}
      sap.ip = 239.255.255.255
      sap.port = 9875
      stream.rules = [
        { matches = [ { sess.sap.announce = true } ]
          actions = { create-stream = { node.group = "dante-aes67" } } }
      ]
    }
  }
]
# Range multicast consigliato per flussi AES67: ${safePrefix}.x.x/16`,
    qos: `# Verifica link Gigabit e abilitazione EEE off (consigliato per audio Dante)
sudo ethtool ${safeIface} | grep -E "Speed|Duplex|Link"
sudo ethtool --set-eee ${safeIface} eee off
# Aggiunta route multicast per reti audio su ${safeIface}
sudo ip route add 239.69.0.0/16 dev ${safeIface} metric 100`,
  };
}

export interface DiagonalPatchPair {
  txChannelId: number;
  txLabel: string;
  rxChannelId: number;
  rxLabel: string;
}

/**
 * Computes the ordered channel pairs affected by clicking a routing matrix intersection
 * (single pair when diagonalMode is false, or up to maxSpan consecutive pairs when true).
 * Shared between RoutingMatrix preview and App.tsx execution so preview and action never drift.
 */
export function computeDiagonalPatchTargets(
  txDevice: Pick<DanteDevice, 'id' | 'txChannels'>,
  txChannelId: number,
  rxDevice: Pick<DanteDevice, 'id' | 'rxChannels'>,
  rxChannelId: number,
  diagonalMode: boolean,
  maxSpan = 4
): DiagonalPatchPair[] {
  if (txDevice.id === rxDevice.id) return [];
  const txIdx = txDevice.txChannels.findIndex((c) => c.id === txChannelId);
  const rxIdx = rxDevice.rxChannels.findIndex((c) => c.id === rxChannelId);
  if (txIdx < 0 || rxIdx < 0) return [];

  const span = diagonalMode
    ? Math.max(
        1,
        Math.min(
          maxSpan,
          txDevice.txChannels.length - txIdx,
          rxDevice.rxChannels.length - rxIdx
        )
      )
    : 1;

  const pairs: DiagonalPatchPair[] = [];
  for (let offset = 0; offset < span; offset++) {
    const tCh = txDevice.txChannels[txIdx + offset];
    const rCh = rxDevice.rxChannels[rxIdx + offset];
    pairs.push({
      txChannelId: tCh.id,
      txLabel: tCh.label,
      rxChannelId: rCh.id,
      rxLabel: rCh.label,
    });
  }
  return pairs;
}

export type SignalDotLevel = 'clip' | 'hot' | 'signal' | 'idle' | 'off';

/**
 * Maps real ConMon/AES67 dBFS telemetry (when available) plus connection state
 * to a clear visual indicator tier for routing matrix level dots.
 */
export function classifySignalDot(
  signalDb: number | undefined,
  isConnected: boolean
): SignalDotLevel {
  if (typeof signalDb === 'number' && Number.isFinite(signalDb)) {
    if (signalDb >= -3) return 'clip';
    if (signalDb >= -12) return 'hot';
    if (signalDb > -60) return 'signal';
    return isConnected ? 'idle' : 'off';
  }
  return isConnected ? 'idle' : 'off';
}

export type MatrixFilterMode = 'all' | 'connected' | 'multicast' | 'issues';

export interface MatrixFilterCounts {
  all: number;
  connected: number;
  multicast: number;
  issues: number;
}

export function isIssueSubscription(sub: Pick<ResolvedSubscription, 'status'>): boolean {
  return (
    sub.status === 'unresolved' ||
    sub.status === 'sample_rate_mismatch' ||
    sub.status === 'flow_limit_exceeded'
  );
}

export function subscriptionMatchesMatrixFilter(
  sub: Pick<ResolvedSubscription, 'status'> | undefined,
  filter: MatrixFilterMode
): boolean {
  if (filter === 'all') return true;
  if (!sub) return false;
  if (filter === 'connected') return sub.status === 'connected';
  if (filter === 'multicast') return sub.status === 'multicast';
  return isIssueSubscription(sub);
}

export function computeMatrixFilterCounts(
  resolvedSubscriptions: Pick<ResolvedSubscription, 'status'>[]
): MatrixFilterCounts {
  let connected = 0;
  let multicast = 0;
  let issues = 0;
  for (const sub of resolvedSubscriptions) {
    if (sub.status === 'connected') connected += 1;
    else if (sub.status === 'multicast') multicast += 1;
    else if (isIssueSubscription(sub)) issues += 1;
  }
  return {
    all: resolvedSubscriptions.length,
    connected,
    multicast,
    issues,
  };
}

export interface DevicePairRouteSummary {
  total: number;
  multicast: number;
  issues: number;
}

export function summarizeDevicePairs(
  devices: Pick<DanteDevice, 'id' | 'name'>[],
  resolvedSubscriptions: Pick<ResolvedSubscription, 'rxDeviceId' | 'txDeviceName' | 'status'>[]
): Map<string, DevicePairRouteSummary> {
  const byName = new Map<string, string>();
  for (const d of devices) byName.set(d.name, d.id);

  const map = new Map<string, DevicePairRouteSummary>();
  for (const sub of resolvedSubscriptions) {
    const txId = byName.get(sub.txDeviceName);
    if (!txId) continue;
    const key = `${sub.rxDeviceId}::${txId}`;
    const curr = map.get(key) ?? { total: 0, multicast: 0, issues: 0 };
    curr.total += 1;
    if (sub.status === 'multicast') curr.multicast += 1;
    if (isIssueSubscription(sub)) curr.issues += 1;
    map.set(key, curr);
  }
  return map;
}

export type GridMoveDirection = 'up' | 'down' | 'left' | 'right' | 'home' | 'end';

/**
 * Computes the next bounded cell coordinate for arrow-key routing matrix navigation.
 */
export function computeNextGridCoord(
  row: number,
  col: number,
  direction: GridMoveDirection,
  rowCount: number,
  colCount: number
): { row: number; col: number } | null {
  if (rowCount <= 0 || colCount <= 0) return null;
  const clampedRow = Math.max(0, Math.min(rowCount - 1, row));
  const clampedCol = Math.max(0, Math.min(colCount - 1, col));
  switch (direction) {
    case 'up':
      return { row: Math.max(0, clampedRow - 1), col: clampedCol };
    case 'down':
      return { row: Math.min(rowCount - 1, clampedRow + 1), col: clampedCol };
    case 'left':
      return { row: clampedRow, col: Math.max(0, clampedCol - 1) };
    case 'right':
      return { row: clampedRow, col: Math.min(colCount - 1, clampedCol + 1) };
    case 'home':
      return { row: clampedRow, col: 0 };
    case 'end':
      return { row: clampedRow, col: colCount - 1 };
  }
}
