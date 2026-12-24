/**
 * Pure, dependency-free local subnet CIDR parsing, safety filtering, and discovery sorting helpers.
 * Safe to share between Node.js backend (server.ts), browser UI, and node:test.
 */

import { isAllowedDanteTargetIp, isStrictIpv4 } from './danteWire.ts';

export type DiscoveryDeviceStatus = 'online' | 'mdns_only' | 'nack' | 'timeout' | 'error';
export type DiscoverySource = 'subnet-arc' | 'avahi' | 'mdns-raw';

export interface SubnetDiscoveryRecord {
  ip: string;
  deviceName: string;
  status: DiscoveryDeviceStatus;
  discoveredVia: DiscoverySource;
  rttMs?: number;
  arcPort: number;
  conmonOnline?: boolean;
  txCount?: number;
  rxCount?: number;
  manufacturer?: string;
  model?: string;
  lastSeenAt: string;
  detail: string;
}

export interface SubnetScanResponse {
  cidr: string;
  scannedHosts: number;
  onlineCount: number;
  mdnsCount: number;
  durationMs: number;
  timestamp: string;
  results: SubnetDiscoveryRecord[];
  notes: string[];
}

export const MAX_SUBNET_SCAN_HOSTS = 254;
export const MIN_ALLOWED_CIDR_PREFIX = 24;

export function ipv4ToUint32(ip: string): number {
  const parts = ip.trim().split('.').map(Number);
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

export function uint32ToIpv4(value: number): string {
  const n = value >>> 0;
  return [
    (n >>> 24) & 0xff,
    (n >>> 16) & 0xff,
    (n >>> 8) & 0xff,
    n & 0xff,
  ].join('.');
}

export function netmaskToPrefixLength(netmask: string): number {
  if (!isStrictIpv4(netmask)) return 24;
  const mask = ipv4ToUint32(netmask);
  let bits = 0;
  let seenZero = false;
  for (let i = 31; i >= 0; i--) {
    const bit = (mask >>> i) & 1;
    if (bit === 1) {
      if (seenZero) return 24; // non-contiguous mask fallback
      bits++;
    } else {
      seenZero = true;
    }
  }
  return bits;
}

/**
 * Converts a local interface IPv4 + optional netmask into a safe, scan-ready CIDR.
 * Subnets larger than /24 are clamped to the /24 window containing the host IP.
 */
export function deriveLocalSubnetCidr(ip: string, netmask?: string): string | null {
  const trimmed = ip.trim();
  if (!isStrictIpv4(trimmed)) return null;
  if (trimmed === '127.0.0.1') return '127.0.0.1/32';
  if (!isAllowedDanteTargetIp(trimmed)) return null;

  const rawPrefix = netmask ? netmaskToPrefixLength(netmask) : 24;
  const prefix = Math.max(MIN_ALLOWED_CIDR_PREFIX, Math.min(32, rawPrefix));
  const hostInt = ipv4ToUint32(trimmed);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const network = (hostInt & mask) >>> 0;
  return `${uint32ToIpv4(network)}/${prefix}`;
}

export function parseSubnetCidr(
  cidrRaw: string
): { ok: true; networkIp: string; prefix: number; normalizedCidr: string } | { ok: false; error: string } {
  if (typeof cidrRaw !== 'string') {
    return { ok: false, error: 'Subnet CIDR mancante.' };
  }
  const trimmed = cidrRaw.trim();
  const match = trimmed.match(/^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/);
  if (!match) {
    // Convenience: accept a single IPv4 as /32
    if (isStrictIpv4(trimmed)) {
      if (!isAllowedDanteTargetIp(trimmed)) {
        return {
          ok: false,
          error: 'Indirizzo IP non consentito (usare LAN privata, link-local Dante o 127.0.0.1).',
        };
      }
      return {
        ok: true,
        networkIp: trimmed,
        prefix: 32,
        normalizedCidr: `${trimmed}/32`,
      };
    }
    return { ok: false, error: 'Formato CIDR non valido (esempio: 192.168.10.0/24 o 127.0.0.1/32).' };
  }

  const ip = match[1];
  const prefix = Number(match[2]);
  if (!isStrictIpv4(ip)) {
    return { ok: false, error: 'Indirizzo IPv4 nella subnet non valido.' };
  }
  if (!Number.isInteger(prefix) || prefix < MIN_ALLOWED_CIDR_PREFIX || prefix > 32) {
    return {
      ok: false,
      error: `Prefisso subnet /${prefix} non consentito: massimo /${MIN_ALLOWED_CIDR_PREFIX} (${MAX_SUBNET_SCAN_HOSTS} host).`,
    };
  }

  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  const network = (ipv4ToUint32(ip) & mask) >>> 0;
  const networkIp = uint32ToIpv4(network);
  return {
    ok: true,
    networkIp,
    prefix,
    normalizedCidr: `${networkIp}/${prefix}`,
  };
}

/**
 * Expands a validated CIDR into safe unicast LAN/link-local/loopback IPv4 target addresses.
 * Rejects public ranges, multicast, broadcast, and cloud metadata endpoints (169.254.169.254).
 */
export function expandAllowedSubnetTargets(
  cidrRaw: string
): { ok: true; cidr: string; targets: string[] } | { ok: false; error: string } {
  const parsed = parseSubnetCidr(cidrRaw);
  if (!parsed.ok) return parsed;

  const networkInt = ipv4ToUint32(parsed.networkIp);
  const totalAddresses = Math.pow(2, 32 - parsed.prefix);
  const startOffset = parsed.prefix <= 30 ? 1 : 0;
  const endOffset = parsed.prefix <= 30 ? totalAddresses - 2 : totalAddresses - 1;

  const targets: string[] = [];
  for (let offset = startOffset; offset <= endOffset && targets.length < MAX_SUBNET_SCAN_HOSTS; offset++) {
    const candidate = uint32ToIpv4((networkInt + offset) >>> 0);
    if (isAllowedDanteTargetIp(candidate)) {
      targets.push(candidate);
    }
  }

  if (targets.length === 0) {
    return {
      ok: false,
      error:
        'Nessun host consentito in questa subnet (ammessi solo RFC1918 privati, link-local 169.254.x.x escluso 169.254.169.254, o 127.0.0.1).',
    };
  }

  return {
    ok: true,
    cidr: parsed.normalizedCidr,
    targets,
  };
}

const STATUS_RANK: Record<DiscoveryDeviceStatus, number> = {
  online: 0,
  mdns_only: 1,
  nack: 2,
  timeout: 3,
  error: 4,
};

export function sortDiscoveryResults(records: SubnetDiscoveryRecord[]): SubnetDiscoveryRecord[] {
  return [...records].sort((a, b) => {
    const rankDiff = STATUS_RANK[a.status] - STATUS_RANK[b.status];
    if (rankDiff !== 0) return rankDiff;
    if (isStrictIpv4(a.ip) && isStrictIpv4(b.ip)) {
      return ipv4ToUint32(a.ip) - ipv4ToUint32(b.ip);
    }
    return a.ip.localeCompare(b.ip);
  });
}
