export type SampleRate = 44100 | 48000 | 88200 | 96000 | 176400 | 192000;
export type AudioEncoding = 'PCM16' | 'PCM24' | 'PCM32';
export type LatencyMs = 0.15 | 0.25 | 0.5 | 1.0 | 2.0 | 5.0;
export type SwitchMode = 'Switched' | 'Redundant';
export type IpMode = 'DHCP' | 'Static';
export type EventSeverity = 'info' | 'warning' | 'error';
export type AppTab =
  | 'routing'
  | 'clock'
  | 'device_info'
  | 'network_status'
  | 'discovery'
  | 'vsoundcard'
  | 'events'
  | 'linux_host';

export interface DanteChannel {
  id: number; // 1-indexed channel number
  label: string;
  signalDb?: number; // representative level indicator for meters (-60 to 0 dBFS)
}

export interface DanteSubscription {
  rxChannelId: number;
  txDeviceName: string; // matches real Dante Controller channel@device resolution
  txChannelLabel: string;
  createdAt: string;
}

export interface MulticastFlow {
  id: string;
  address: string; // 239.69.x.x
  port: number; // default 4321
  channelIds: number[]; // up to 8 channels per flow in Dante
  createdAt: string;
  isAes67?: boolean;
}

export interface NetworkInterfaceConfig {
  mode: IpMode;
  ip: string;
  subnetMask: string;
  gateway: string;
  mac: string;
  linkUp: boolean;
  linkSpeedMbps: 100 | 1000 | 10000 | 0;
  duplex: 'Full' | 'Half' | 'None';
  rxErrors: number;
  txErrors: number;
  crcErrors: number;
  droppedPackets: number;
}

export interface ClockConfig {
  preferredLeader: boolean;
  syncToExternal: boolean;
  domain: number;
  ptpVersion: 'PTPv1' | 'PTPv2';
  priority1: number;
  priority2: number;
  offsetUs: number;
  jitterUs: number;
  frequencyOffsetPpm: number;
  grandmasterChanges: number;
}

export interface DeviceSecurity {
  locked: boolean;
  pin: string; // 4-digit lock PIN for local device protection
}

export interface Aes67Config {
  supported: boolean;
  enabled: boolean;
  prefix: string; // e.g. 239.69
  sapIntervalSec: number;
}

export interface DanteDevice {
  id: string;
  name: string; // max 31 chars, unique RFC label
  manufacturer: string;
  model: string;
  productVersion: string;
  danteVersion: string;
  firmwareVersion: string;
  switchMode: SwitchMode;
  sampleRate: SampleRate;
  encoding: AudioEncoding;
  latencyMs: LatencyMs;
  maxTxFlows: number;
  maxRxFlows: number;
  txChannels: DanteChannel[];
  rxChannels: DanteChannel[];
  subscriptions: DanteSubscription[];
  multicastFlows: MulticastFlow[];
  primaryNet: NetworkInterfaceConfig;
  secondaryNet: NetworkInterfaceConfig;
  clock: ClockConfig;
  aes67: Aes67Config;
  security: DeviceSecurity;
  identifying: boolean;
  uptimeHours: number;
  temperatureC: number;
  // Histogram buckets (% latency margin used: <20%, 20-40%, 40-60%, 60-80%, 80-100%, >100%)
  latencyHistogram: number[];
  // Real LAN UDP sync metadata (present when discovered/probed on a real network)
  arcPort?: number;
  conmonPort?: number;
  lastSyncAt?: string;
  lastSyncStatus?: 'ack' | 'timeout' | 'error' | 'nack';
  discoveredVia?: 'avahi' | 'mdns-raw' | 'subnet-arc' | 'udp-ip' | 'manual';
}

export type ClockRole = 'Leader' | 'Follower' | 'External' | 'Sync Error';

export interface ComputedClockState {
  deviceId: string;
  role: ClockRole;
  leaderDeviceName: string;
  leaderMac: string;
  muted: boolean;
  reason?: string;
}

export type SubscriptionStatus =
  | 'connected'
  | 'multicast'
  | 'sample_rate_mismatch'
  | 'unresolved'
  | 'flow_limit_exceeded';

export interface ResolvedSubscription {
  rxDeviceId: string;
  rxChannelId: number;
  txDeviceId?: string;
  txDeviceName: string;
  txChannelId?: number;
  txChannelLabel: string;
  status: SubscriptionStatus;
  detail: string;
}

export interface DanteEvent {
  id: string;
  timestamp: string;
  severity: EventSeverity;
  source: string;
  category:
    | 'Routing'
    | 'Clock'
    | 'Device'
    | 'Network'
    | 'Multicast'
    | 'AES67'
    | 'Security'
    | 'Preset'
    | 'Linux';
  message: string;
}

export interface LinuxHostInterface {
  name: string;
  address: string;
  netmask: string;
  mac: string;
  cidr: string | null;
  family: string;
  internal: boolean;
}

export interface LinuxScanResult {
  mode: 'live' | 'sandbox';
  timestamp: string;
  interfaceUsed: string;
  avahiAvailable: boolean;
  ptp4lAvailable: boolean;
  pipewireAvailable: boolean;
  discoveredCount: number;
  notes: string[];
  rawOutput?: string;
}

export interface SavedPresetRecord {
  id: string;
  name: string;
  updatedAt: string;
  deviceCount: number;
  subscriptionCount: number;
  xml: string;
}

export interface CrosspointSyncState {
  status: 'pending' | 'ack' | 'nack' | 'timeout' | 'error';
  detail: string;
  txDeviceId?: string;
  txChannelId?: number;
  updatedAt: string;
}

