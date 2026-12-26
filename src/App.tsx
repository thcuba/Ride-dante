import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Moon, Plus, Sun, X } from 'lucide-react';
import { TopBar } from './components/TopBar';
import { RoutingMatrix } from './components/RoutingMatrix';
import type { DeviceViewSubTab } from './components/DeviceViewModal';

const ClockStatusView = lazy(() =>
  import('./components/ClockStatusView').then((m) => ({ default: m.ClockStatusView }))
);
const DeviceInfoView = lazy(() =>
  import('./components/DeviceInfoView').then((m) => ({ default: m.DeviceInfoView }))
);
const NetworkStatusView = lazy(() =>
  import('./components/NetworkStatusView').then((m) => ({ default: m.NetworkStatusView }))
);
const SubnetDiscoveryView = lazy(() =>
  import('./components/SubnetDiscoveryView').then((m) => ({ default: m.SubnetDiscoveryView }))
);
const EventsView = lazy(() =>
  import('./components/EventsView').then((m) => ({ default: m.EventsView }))
);
const LinuxHostView = lazy(() =>
  import('./components/LinuxHostView').then((m) => ({ default: m.LinuxHostView }))
);
const DeviceViewModal = lazy(() =>
  import('./components/DeviceViewModal').then((m) => ({ default: m.DeviceViewModal }))
);
const AddDeviceModal = lazy(() =>
  import('./components/AddDeviceModal').then((m) => ({ default: m.AddDeviceModal }))
);
import type {
  AppTab,
  CrosspointSyncState,
  DanteDevice,
  DanteEvent,
  SavedPresetRecord,
} from './types/dante';
import {
  computeClockStates,
  computeDiagonalPatchTargets,
  exportPresetXml,
  parsePresetXml,
  resolveAllSubscriptions,
} from './utils/danteEngine';
import {
  createArcLogEntry,
  encodeArcAddMulticastFlow,
  encodeArcClearSubscriptionPacket,
  encodeArcDeleteMulticastFlow,
  encodeArcSetAes67Config,
  encodeArcSetClockConfig,
  encodeArcSetDeviceLock,
  encodeArcSetDeviceNamePacket,
  encodeArcSetEncoding,
  encodeArcSetIdentify,
  encodeArcSetLatency,
  encodeArcSetNetworkConfig,
  encodeArcSetRxChannelNamePacket,
  encodeArcSetSampleRatePacket,
  encodeArcSetSwitchMode,
  encodeArcSetTxChannelNamePacket,
  encodeArcSubscriptionPacket,
  formatHexDump,
  type CapturedProtocolPacket,
} from './utils/danteProtocol';

const STORAGE_DEVICES_KEY = 'dante_linux_devices_v2';
const STORAGE_EVENTS_KEY = 'dante_linux_events_v2';
const STORAGE_THEME_KEY = 'dante_linux_theme_v1';
const STORAGE_LIVE_UDP_KEY = 'dante_linux_live_udp_v1';

type ArcCommandPayload =
  | { type: 'add_subscription'; rxChannelId: number; txChannelLabel: string; txDeviceName: string }
  | { type: 'clear_subscription'; rxChannelId: number }
  | { type: 'set_device_name'; newName: string }
  | { type: 'set_tx_channel_name'; channelId: number; newLabel: string }
  | { type: 'set_rx_channel_name'; channelId: number; newLabel: string }
  | { type: 'set_sample_rate'; sampleRate: number }
  | { type: 'set_encoding'; encoding: DanteDevice['encoding'] }
  | { type: 'set_latency'; latencyMs: DanteDevice['latencyMs'] }
  | { type: 'set_clock_config'; preferredLeader: boolean; syncToExternal: boolean; domain: number; priority1: number }
  | { type: 'set_aes67'; enabled: boolean; prefix: string }
  | { type: 'add_multicast_flow'; address: string; port: number; channelIds: number[]; isAes67: boolean }
  | { type: 'delete_multicast_flow'; address: string }
  | { type: 'set_network_config'; iface: 'primary' | 'secondary'; mode: 'DHCP' | 'Static'; ip: string; subnetMask: string; gateway: string }
  | { type: 'set_switch_mode'; mode: 'Switched' | 'Redundant' }
  | { type: 'set_identify'; enabled: boolean }
  | { type: 'set_device_lock'; locked: boolean; pin: string };

function loadStoredDevices(): DanteDevice[] {
  try {
    const raw = localStorage.getItem(STORAGE_DEVICES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function loadStoredEvents(): DanteEvent[] {
  try {
    const raw = localStorage.getItem(STORAGE_EVENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('routing');
  const [devices, setDevices] = useState<DanteDevice[]>(loadStoredDevices);
  const [events, setEvents] = useState<DanteEvent[]>(loadStoredEvents);
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem(STORAGE_THEME_KEY) === 'dark';
    } catch {
      return false;
    }
  });

  const [deviceViewTarget, setDeviceViewTarget] = useState<{
    deviceId: string;
    subTab: DeviceViewSubTab;
  } | null>(null);
  const [showAddDevice, setShowAddDevice] = useState(false);
  const [showSavePresetModal, setShowSavePresetModal] = useState(false);
  const [presetNameDraft, setPresetNameDraft] = useState('');
  const [presetSaveError, setPresetSaveError] = useState<string | null>(null);
  const [savedPresets, setSavedPresets] = useState<SavedPresetRecord[]>([]);
  const [packets, setPackets] = useState<CapturedProtocolPacket[]>([]);
  const [liveUdpEnabled, setLiveUdpEnabled] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_LIVE_UDP_KEY);
      return raw === null ? true : raw === 'true';
    } catch {
      return true;
    }
  });
  const [discoveringLan, setDiscoveringLan] = useState(false);
  const [routeStates, setRouteStates] = useState<Record<string, CrosspointSyncState>>({});
  const seqRef = useRef(1);
  const [toast, setToast] = useState<{ message: string; tone: 'ok' | 'warn' } | null>(null);

  const nextSeq = useCallback(() => {
    const val = seqRef.current;
    seqRef.current = (seqRef.current + 1) & 0xffff;
    return val;
  }, []);

  const addPacket = useCallback((pkt: CapturedProtocolPacket) => {
    setPackets((prev) => [pkt, ...prev].slice(0, 120));
  }, []);

  const addPackets = useCallback((list: CapturedProtocolPacket[]) => {
    if (list.length === 0) return;
    setPackets((prev) => [...list.slice().reverse(), ...prev].slice(0, 120));
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_LIVE_UDP_KEY, String(liveUdpEnabled));
    } catch {
      // ignore storage errors
    }
  }, [liveUdpEnabled]);

  // Real ConMon UDP 8700 telemetry polling for live devices (no pile-ups via in-flight ref)
  const devicesRef = useRef<DanteDevice[]>(devices);
  devicesRef.current = devices;
  const telemetryInFlightRef = useRef(false);

  useEffect(() => {
    if (!liveUdpEnabled || devices.length === 0) return;

    const pollAll = async () => {
      if (telemetryInFlightRef.current) return;
      const snapshot = devicesRef.current;
      if (snapshot.length === 0) return;
      telemetryInFlightRef.current = true;
      try {
        for (const dev of snapshot.slice(0, 8)) {
          if (!dev.primaryNet.ip) continue;
          const res = await fetch('/api/dante/telemetry', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ip: dev.primaryNet.ip,
              port: dev.conmonPort ?? 8700,
              timeoutMs: 350,
            }),
          });
          if (!res.ok) continue;
          const data = await res.json();
          if (data.status === 'ok' && data.telemetry) {
            const t = data.telemetry;
            setDevices((prev) =>
              prev.map((d) =>
                d.id !== dev.id
                  ? d
                  : {
                      ...d,
                      temperatureC: t.temperatureC,
                      uptimeHours: t.uptimeHours,
                      latencyHistogram: t.latencyHistogram,
                      clock: {
                        ...d.clock,
                        offsetUs: t.offsetUs,
                        jitterUs: t.jitterUs,
                        frequencyOffsetPpm: t.frequencyOffsetPpm,
                      },
                      primaryNet: {
                        ...d.primaryNet,
                        linkUp: t.primaryLinkUp,
                        linkSpeedMbps: t.primarySpeedMbps,
                        duplex: t.primaryLinkUp ? 'Full' : 'None',
                        rxErrors: t.rxErrors,
                        txErrors: t.txErrors,
                        crcErrors: t.crcErrors,
                        droppedPackets: t.droppedPackets,
                      },
                      secondaryNet: {
                        ...d.secondaryNet,
                        linkUp: t.secondaryLinkUp,
                        linkSpeedMbps: t.secondarySpeedMbps,
                        duplex: t.secondaryLinkUp ? 'Full' : 'None',
                      },
                      txChannels: d.txChannels.map((ch, idx) =>
                        typeof t.txLevelsDb?.[idx] === 'number'
                          ? { ...ch, signalDb: t.txLevelsDb[idx] }
                          : ch
                      ),
                      rxChannels: d.rxChannels.map((ch, idx) =>
                        typeof t.rxLevelsDb?.[idx] === 'number'
                          ? { ...ch, signalDb: t.rxLevelsDb[idx] }
                          : ch
                      ),
                    }
              )
            );
          }
        }
      } catch {
        // backend unavailable in static preview
      } finally {
        telemetryInFlightRef.current = false;
      }
    };

    const interval = setInterval(() => {
      void pollAll();
    }, 4500);
    return () => clearInterval(interval);
  }, [liveUdpEnabled, devices.length]);

  const showToast = useCallback((message: string, tone: 'ok' | 'warn' = 'ok') => {
    setToast({ message, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  // Sync Tailwind v4 class dark mode on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    try {
      localStorage.setItem(STORAGE_THEME_KEY, darkMode ? 'dark' : 'light');
    } catch {
      // ignore storage errors
    }
  }, [darkMode]);

  // Persist devices & events
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_DEVICES_KEY, JSON.stringify(devices));
    } catch {
      // ignore
    }
  }, [devices]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_EVENTS_KEY, JSON.stringify(events));
    } catch {
      // ignore
    }
  }, [events]);

  // Escape key closes active modal
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDeviceViewTarget(null);
        setShowAddDevice(false);
        setShowSavePresetModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const addEvent = useCallback(
    (
      source: string,
      category: DanteEvent['category'],
      message: string,
      severity: DanteEvent['severity'] = 'info'
    ) => {
      const evt: DanteEvent = {
        id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
        severity,
        source,
        category,
        message,
      };
      setEvents((prev) => [evt, ...prev].slice(0, 200));
    },
    []
  );

  const mergeDiscoveredDevices = useCallback((incoming: DanteDevice[]) => {
    if (incoming.length === 0) return;
    setDevices((prev) => {
      const next = [...prev];
      for (const dev of incoming) {
        const idx = next.findIndex(
          (existing) =>
            existing.primaryNet.ip === dev.primaryNet.ip || existing.id === dev.id
        );
        if (idx >= 0) {
          next[idx] = {
            ...next[idx],
            ...dev,
            id: next[idx].id,
            security: next[idx].security,
            aes67: { ...next[idx].aes67, ...dev.aes67 },
          };
        } else {
          next.push(dev);
        }
      }
      return next;
    });
  }, []);

  const dispatchArcCommand = useCallback(
    async (
      device: DanteDevice,
      command: ArcCommandPayload,
      sequenceId: number,
      localFrame: Uint8Array
    ): Promise<{
      status: 'ack' | 'nack' | 'timeout' | 'error' | 'offline';
      note: string;
      rttMs?: number;
    }> => {
      const arcPort = device.arcPort ?? 4440;
      const target = `${device.primaryNet.ip}:${arcPort}`;
      if (!liveUdpEnabled) {
        addPacket(createArcLogEntry(localFrame, target, 'TX'));
        return { status: 'offline', note: `UDP Live OFF — comando registrato solo localmente.` };
      }

      try {
        const res = await fetch('/api/dante/arc-send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            targetIp: device.primaryNet.ip,
            port: arcPort,
            sequenceId,
            timeoutMs: 800,
            command,
          }),
        });
        const data = await res.json();
        const nowIso = new Date().toISOString();

        if (!res.ok) {
          const note = data.error || `Comando UDP rifiutato per ${target}.`;
          addPacket(createArcLogEntry(localFrame, target, 'TX'));
          addEvent(device.name, 'Network', note, 'warning');
          setDevices((prev) =>
            prev.map((d) =>
              d.id === device.id ? { ...d, lastSyncAt: nowIso, lastSyncStatus: 'error' } : d
            )
          );
          return { status: 'error', note };
        }

        addPacket({
          id: `pkt-${Date.now()}-tx-${Math.random().toString(36).slice(2, 5)}`,
          timestamp: nowIso,
          direction: 'TX',
          protocol: 'ARC',
          port: arcPort,
          target,
          opcodeName: data.opcodeName || command.type.toUpperCase(),
          length: localFrame.length,
          summary: `${data.summary || command.type} [${String(data.status).toUpperCase()}]`,
          hexDump: data.txHex || formatHexDump(localFrame),
        });

        if (data.rxHex) {
          addPacket({
            id: `pkt-${Date.now()}-rx-${Math.random().toString(36).slice(2, 5)}`,
            timestamp: nowIso,
            direction: 'RX',
            protocol: 'ARC',
            port: arcPort,
            target,
            opcodeName: `${data.opcodeName || 'ARC'}_REPLY`,
            length: String(data.rxHex).split('\n').length * 16,
            summary: data.note,
            hexDump: data.rxHex,
          });
        }

        const statusVal: 'ack' | 'nack' | 'timeout' | 'error' =
          data.status === 'ack' || data.status === 'nack' || data.status === 'timeout'
            ? data.status
            : 'error';
        const note = String(data.note || `${command.type} → ${statusVal.toUpperCase()}`);
        setDevices((prev) =>
          prev.map((d) =>
            d.id === device.id ? { ...d, lastSyncAt: nowIso, lastSyncStatus: statusVal } : d
          )
        );
        if (statusVal !== 'ack') {
          addEvent(device.name, 'Network', note, statusVal === 'nack' ? 'error' : 'warning');
        } else {
          addEvent(device.name, 'Network', note, 'info');
        }
        return {
          status: statusVal,
          note,
          rttMs: typeof data.rttMs === 'number' ? data.rttMs : undefined,
        };
      } catch {
        const note = `Backend UDP locale non raggiungibile per inviare ${command.type} verso ${target}.`;
        addPacket(createArcLogEntry(localFrame, target, 'TX'));
        addEvent(device.name, 'Network', note, 'warning');
        return { status: 'error', note };
      }
    },
    [addEvent, addPacket, liveUdpEnabled]
  );

  const handleDiscoverLan = useCallback(async () => {
    setDiscoveringLan(true);
    try {
      const res = await fetch('/api/dante/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (Array.isArray(data.packets)) addPackets(data.packets);
      const found: DanteDevice[] = Array.isArray(data.devices) ? data.devices : [];
      if (found.length > 0) {
        mergeDiscoveredDevices(found);
        addEvent('Dante Control', 'Linux', `Scansione LAN completata: ${found.length} nodi Dante sincronizzati via ARC/mDNS.`);
        showToast(`Trovati e sincronizzati ${found.length} nodi Dante.`);
      } else {
        const msg =
          Array.isArray(data.notes) && data.notes.length > 0
            ? data.notes[data.notes.length - 1]
            : 'Nessun nodo Dante rilevato sulla LAN locale.';
        addEvent('Dante Control', 'Linux', msg, 'warning');
        showToast('Nessun nodo Dante rilevato sulla LAN.', 'warn');
      }
    } catch {
      addEvent('Dante Control', 'Linux', 'Impossibile contattare il backend locale /api/dante/discover.', 'warning');
      showToast('Errore connessione al servizio di scansione locale.', 'warn');
    } finally {
      setDiscoveringLan(false);
    }
  }, [addEvent, addPackets, mergeDiscoveredDevices, showToast]);

  const handleSyncSingleDevice = useCallback(
    async (
      ip: string,
      port = 4440,
      conmonPort = 8700
    ): Promise<{ ok: boolean; note: string }> => {
      try {
        const res = await fetch('/api/dante/sync-device', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ip: ip.trim(), port, conmonPort }),
        });
        const data = await res.json();
        if (!res.ok) {
          return { ok: false, note: data.error || 'Richiesta sync non valida.' };
        }
        if (Array.isArray(data.packets)) addPackets(data.packets);
        if (data.ok && data.device) {
          mergeDiscoveredDevices([data.device as DanteDevice]);
          addEvent(data.device.name || ip, 'Device', data.note);
          showToast(data.note);
          return { ok: true, note: data.note };
        }
        addEvent(ip, 'Network', data.note || `Nessuna risposta da ${ip}:${port}.`, 'warning');
        showToast(data.note || `Timeout da ${ip}:${port}`, 'warn');
        return { ok: false, note: data.note || 'Nessuna risposta ARC.' };
      } catch {
        return { ok: false, note: 'Backend locale /api/dante/sync-device non raggiungibile.' };
      }
    },
    [addEvent, addPackets, mergeDiscoveredDevices, showToast]
  );

  const clockStates = useMemo(() => computeClockStates(devices), [devices]);
  const resolvedSubscriptions = useMemo(() => resolveAllSubscriptions(devices), [devices]);

  const leaderDevice = devices.find(
    (d) => clockStates[d.id]?.role === 'Leader' || clockStates[d.id]?.role === 'External'
  );
  const issueCount = resolvedSubscriptions.filter(
    (r) =>
      r.status === 'unresolved' ||
      r.status === 'sample_rate_mismatch' ||
      r.status === 'flow_limit_exceeded'
  ).length;
  const activeRouteCount = resolvedSubscriptions.length;

  const refreshPresets = useCallback(async () => {
    try {
      const res = await fetch('/api/presets');
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.presets)) setSavedPresets(data.presets);
    } catch {
      // backend optional in static preview
    }
  }, []);

  const openSavePresetModal = () => {
    setPresetNameDraft(`Show-${new Date().toISOString().slice(0, 16).replace('T', '-')}`);
    setPresetSaveError(null);
    setShowSavePresetModal(true);
  };

  const handleConfirmSavePreset = async (e: React.FormEvent) => {
    e.preventDefault();
    const presetName = presetNameDraft.trim();
    if (!presetName || presetName.length > 64) {
      setPresetSaveError('Inserisci un nome valido (1–64 caratteri).');
      return;
    }
    const xml = exportPresetXml(devices, presetName);
    setShowSavePresetModal(false);
    try {
      const res = await fetch('/api/presets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: presetName,
          xml,
          deviceCount: devices.length,
          subscriptionCount: activeRouteCount,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setSavedPresets((prev) => [data.preset, ...prev]);
        addEvent('Dante Control', 'Preset', `Preset "${presetName}" salvato sul server Linux.`);
        showToast(`Preset "${presetName}" salvato.`);
        return;
      }
    } catch {
      // fallback to download
    }
    handleExportXml(presetName);
  };

  const handleExportXml = (customName?: string) => {
    const presetName = customName || `Dante-Linux-${new Date().toISOString().slice(0, 10)}`;
    const xml = exportPresetXml(devices, presetName);
    const blob = new Blob([xml], { type: 'application/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${presetName}.xml`;
    a.click();
    URL.revokeObjectURL(url);
    addEvent('Dante Control', 'Preset', `Esportato preset XML "${presetName}.xml".`);
    showToast(`Esportato ${presetName}.xml`);
  };

  const handleImportXmlText = (xmlText: string) => {
    try {
      const parsed = parsePresetXml(xmlText);
      let appliedDevices = 0;
      setDevices((prev) =>
        prev.map((dev) => {
          const patch = parsed.devices.find(
            (p) => p.name.toLowerCase() === dev.name.toLowerCase()
          );
          if (!patch) return dev;
          appliedDevices += 1;
          return {
            ...dev,
            sampleRate: patch.sampleRate ?? dev.sampleRate,
            encoding: patch.encoding ?? dev.encoding,
            latencyMs: patch.latencyMs ?? dev.latencyMs,
            aes67: {
              ...dev.aes67,
              enabled: patch.aes67Enabled ?? dev.aes67.enabled,
            },
            clock: {
              ...dev.clock,
              preferredLeader: patch.preferredLeader ?? dev.clock.preferredLeader,
              syncToExternal: patch.syncToExternal ?? dev.clock.syncToExternal,
            },
            txChannels: dev.txChannels.map((ch) => ({
              ...ch,
              label: patch.txLabels[ch.id] ?? ch.label,
            })),
            rxChannels: dev.rxChannels.map((ch) => ({
              ...ch,
              label: patch.rxLabels[ch.id] ?? ch.label,
            })),
            subscriptions: patch.subscriptions,
            multicastFlows: patch.multicastFlows.map((f) => ({
              ...f,
              createdAt: new Date().toISOString(),
            })),
          };
        })
      );
      addEvent(
        'Dante Control',
        'Preset',
        `Importato preset "${parsed.presetName}" (${appliedDevices} dispositivi aggiornati).`
      );
      showToast(`Preset "${parsed.presetName}" applicato (${appliedDevices} dispositivi).`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Errore lettura file XML.';
      addEvent('Dante Control', 'Preset', msg, 'error');
      showToast(msg, 'warn');
    }
  };

  const handleDeletePreset = async (id: string) => {
    try {
      const res = await fetch(`/api/presets/${id}`, { method: 'DELETE' });
      if (res.ok) {
        setSavedPresets((prev) => prev.filter((p) => p.id !== id));
        showToast('Preset eliminato.');
      }
    } catch {
      showToast('Impossibile eliminare il preset.', 'warn');
    }
  };

  const handleToggleRoute = (
    txDevice: DanteDevice,
    txChannelId: number,
    rxDevice: DanteDevice,
    rxChannelId: number,
    diagonalMode: boolean,
    diagonalSpan = 4
  ) => {
    if (rxDevice.security.locked) {
      showToast(`${rxDevice.name} è bloccato (Device Lock). Sbloccalo in Device View.`, 'warn');
      return;
    }

    const safeSpan = Math.max(1, Math.min(32, Math.floor(diagonalSpan)));
    const pairs = computeDiagonalPatchTargets(
      txDevice,
      txChannelId,
      rxDevice,
      rxChannelId,
      diagonalMode,
      safeSpan
    );
    if (pairs.length === 0) return;

    const firstPair = pairs[0];
    const alreadyConnected = rxDevice.subscriptions.some(
      (s) =>
        s.rxChannelId === firstPair.rxChannelId &&
        s.txDeviceName === txDevice.name &&
        s.txChannelLabel === firstPair.txLabel
    );

    // Snapshot previous subscriptions for the touched Rx channels so we can roll back on hardware NACK
    const previousSubsByRx = new Map(
      pairs.map((p) => [
        p.rxChannelId,
        rxDevice.subscriptions.find((s) => s.rxChannelId === p.rxChannelId),
      ])
    );

    const nowIso = new Date().toISOString();
    setDevices((prev) =>
      prev.map((d) => {
        if (d.id !== rxDevice.id) return d;
        const touchedRxIds = new Set(pairs.map((p) => p.rxChannelId));
        let nextSubs = d.subscriptions.filter((s) => !touchedRxIds.has(s.rxChannelId));
        if (!alreadyConnected) {
          for (const pair of pairs) {
            nextSubs.push({
              rxChannelId: pair.rxChannelId,
              txDeviceName: txDevice.name,
              txChannelLabel: pair.txLabel,
              createdAt: nowIso,
            });
          }
        }
        return { ...d, subscriptions: nextSubs };
      })
    );

    if (liveUdpEnabled) {
      setRouteStates((prev) => {
        const next = { ...prev };
        for (const pair of pairs) {
          next[`${rxDevice.id}:${pair.rxChannelId}`] = {
            status: 'pending',
            detail: alreadyConnected ? 'Invio scollegamento ARC…' : 'Invio connessione ARC…',
            txDeviceId: txDevice.id,
            txChannelId: pair.txChannelId,
            updatedAt: nowIso,
          };
        }
        return next;
      });
    }

    // Send real binary Dante ARC packet(s) via UDP backend (or log offline when UDP Live is OFF)
    for (const pair of pairs) {
      const seq = nextSeq();
      const routeKey = `${rxDevice.id}:${pair.rxChannelId}`;
      const frame = alreadyConnected
        ? encodeArcClearSubscriptionPacket(seq, pair.rxChannelId)
        : encodeArcSubscriptionPacket(seq, pair.rxChannelId, pair.txLabel, txDevice.name);
      void dispatchArcCommand(
        rxDevice,
        alreadyConnected
          ? { type: 'clear_subscription', rxChannelId: pair.rxChannelId }
          : {
              type: 'add_subscription',
              rxChannelId: pair.rxChannelId,
              txChannelLabel: pair.txLabel,
              txDeviceName: txDevice.name,
            },
        seq,
        frame
      ).then((result) => {
        const finalStatus = result.status;
        if (finalStatus === 'offline') {
          setRouteStates((prev) => {
            if (!prev[routeKey]) return prev;
            const next = { ...prev };
            delete next[routeKey];
            return next;
          });
          return;
        }

        const doneIso = new Date().toISOString();
        if (finalStatus === 'ack') {
          setRouteStates((prev) => ({
            ...prev,
            [routeKey]: {
              status: 'ack',
              detail: result.rttMs !== undefined ? `ACK ${result.rttMs} ms` : 'ACK',
              txDeviceId: txDevice.id,
              txChannelId: pair.txChannelId,
              updatedAt: doneIso,
            },
          }));
          window.setTimeout(() => {
            setRouteStates((prev) => {
              const curr = prev[routeKey];
              if (!curr || curr.status !== 'ack' || curr.updatedAt !== doneIso) return prev;
              const next = { ...prev };
              delete next[routeKey];
              return next;
            });
          }, 1800);
          return;
        }

        if (finalStatus === 'nack') {
          // Hardware explicitly rejected the route — restore prior subscription state
          const prevSub = previousSubsByRx.get(pair.rxChannelId);
          setDevices((prev) =>
            prev.map((d) => {
              if (d.id !== rxDevice.id) return d;
              const filtered = d.subscriptions.filter((s) => s.rxChannelId !== pair.rxChannelId);
              return { ...d, subscriptions: prevSub ? [...filtered, prevSub] : filtered };
            })
          );
          showToast(`NACK da ${rxDevice.name}: ${pair.rxLabel} non modificato.`, 'warn');
        } else if (finalStatus === 'timeout') {
          showToast(
            `Nessun ACK UDP da ${rxDevice.name} (${rxDevice.primaryNet.ip}:${rxDevice.arcPort ?? 4440}) su ${pair.rxLabel}.`,
            'warn'
          );
        }

        setRouteStates((prev) => ({
          ...prev,
          [routeKey]: {
            status: finalStatus,
            detail: result.note,
            txDeviceId: txDevice.id,
            txChannelId: pair.txChannelId,
            updatedAt: doneIso,
          },
        }));
      });
    }

    const actionText = alreadyConnected ? 'Rimossa connessione' : 'Connesso';
    const detail =
      pairs.length > 1
        ? `${actionText} blocco diagonale (${pairs.length} ch): ${txDevice.name} → ${rxDevice.name}`
        : `${actionText}: ${firstPair.txLabel}@${txDevice.name} → ${firstPair.rxLabel}@${rxDevice.name}`;
    addEvent(rxDevice.name, 'Routing', detail);
    showToast(detail);
  };

  const handleClearAllDeviceRx = (rxDeviceId: string) => {
    const rxDev = devices.find((d) => d.id === rxDeviceId);
    if (!rxDev || rxDev.security.locked) return;
    const count = rxDev.subscriptions.length;
    if (count === 0) return;
    for (const s of rxDev.subscriptions) {
      const seq = nextSeq();
      void dispatchArcCommand(
        rxDev,
        { type: 'clear_subscription', rxChannelId: s.rxChannelId },
        seq,
        encodeArcClearSubscriptionPacket(seq, s.rxChannelId)
      );
    }
    setRouteStates((prev) => {
      const next = { ...prev };
      for (const key of Object.keys(next)) {
        if (key.startsWith(`${rxDeviceId}:`)) delete next[key];
      }
      return next;
    });
    setDevices((prev) =>
      prev.map((d) => (d.id === rxDeviceId && !d.security.locked ? { ...d, subscriptions: [] } : d))
    );
    addEvent(rxDev.name, 'Routing', `Rimosse tutte le sottoscrizioni Rx (${count}) su ${rxDev.name}.`);
    showToast(`Scollegati ${count} canali Rx su ${rxDev.name}.`);
  };

  const handleTogglePreferredLeader = (deviceId: string) => {
    const dev = devices.find((d) => d.id === deviceId);
    if (!dev) return;
    const nextVal = !dev.clock.preferredLeader;
    setDevices((prev) =>
      prev.map((d) =>
        d.id === deviceId
          ? {
              ...d,
              clock: {
                ...d.clock,
                preferredLeader: nextVal,
                grandmasterChanges: d.clock.grandmasterChanges + 1,
              },
            }
          : d
      )
    );
    const seq = nextSeq();
    void dispatchArcCommand(
      dev,
      {
        type: 'set_clock_config',
        preferredLeader: nextVal,
        syncToExternal: dev.clock.syncToExternal,
        domain: dev.clock.domain,
        priority1: dev.clock.priority1,
      },
      seq,
      encodeArcSetClockConfig(seq, nextVal, dev.clock.syncToExternal, dev.clock.domain, dev.clock.priority1)
    );
    addEvent(
      dev.name,
      'Clock',
      `Preferred Leader ${nextVal ? 'abilitato' : 'disabilitato'} (ricalcolo BMCA eseguito).`
    );
  };

  const handleToggleSyncToExternal = (deviceId: string) => {
    const dev = devices.find((d) => d.id === deviceId);
    if (!dev) return;
    const nextVal = !dev.clock.syncToExternal;
    setDevices((prev) =>
      prev.map((d) =>
        d.id === deviceId
          ? {
              ...d,
              clock: {
                ...d.clock,
                syncToExternal: nextVal,
                grandmasterChanges: d.clock.grandmasterChanges + 1,
              },
            }
          : d
      )
    );
    const seq = nextSeq();
    void dispatchArcCommand(
      dev,
      {
        type: 'set_clock_config',
        preferredLeader: dev.clock.preferredLeader,
        syncToExternal: nextVal,
        domain: dev.clock.domain,
        priority1: dev.clock.priority1,
      },
      seq,
      encodeArcSetClockConfig(seq, dev.clock.preferredLeader, nextVal, dev.clock.domain, dev.clock.priority1)
    );
    addEvent(
      dev.name,
      'Clock',
      `Sync to External ${nextVal ? 'abilitato' : 'disabilitato'} (ricalcolo BMCA eseguito).`
    );
  };

  const handleToggleIdentify = (deviceId: string) => {
    const dev = devices.find((d) => d.id === deviceId);
    if (!dev) return;
    const nextEnabled = !dev.identifying;
    setDevices((prev) =>
      prev.map((d) => (d.id === deviceId ? { ...d, identifying: nextEnabled } : d))
    );
    const seq = nextSeq();
    void dispatchArcCommand(
      dev,
      { type: 'set_identify', enabled: nextEnabled },
      seq,
      encodeArcSetIdentify(seq, nextEnabled)
    );
    addEvent(
      dev.name,
      'Device',
      `Identify LED ${nextEnabled ? 'avviato' : 'fermato'} su ${dev.name}.`
    );
  };

  const handleUpdateDevice = (
    deviceId: string,
    updater: (d: DanteDevice) => DanteDevice,
    logMessage?: string,
    category: DanteEvent['category'] = 'Device'
  ) => {
    const dev = devices.find((d) => d.id === deviceId);
    const updated = dev ? updater(dev) : undefined;
    setDevices((prev) => prev.map((d) => (d.id === deviceId ? updater(d) : d)));

    if (dev && updated) {
      if (updated.sampleRate !== dev.sampleRate) {
        const seq = nextSeq();
        void dispatchArcCommand(
          dev,
          { type: 'set_sample_rate', sampleRate: updated.sampleRate },
          seq,
          encodeArcSetSampleRatePacket(seq, updated.sampleRate)
        );
      }
      if (updated.encoding !== dev.encoding) {
        const seq = nextSeq();
        void dispatchArcCommand(
          dev,
          { type: 'set_encoding', encoding: updated.encoding },
          seq,
          encodeArcSetEncoding(seq, updated.encoding)
        );
      }
      if (updated.latencyMs !== dev.latencyMs) {
        const seq = nextSeq();
        void dispatchArcCommand(
          dev,
          { type: 'set_latency', latencyMs: updated.latencyMs },
          seq,
          encodeArcSetLatency(seq, updated.latencyMs)
        );
      }
      if (
        updated.clock.preferredLeader !== dev.clock.preferredLeader ||
        updated.clock.syncToExternal !== dev.clock.syncToExternal ||
        updated.clock.domain !== dev.clock.domain ||
        updated.clock.priority1 !== dev.clock.priority1
      ) {
        const seq = nextSeq();
        void dispatchArcCommand(
          dev,
          {
            type: 'set_clock_config',
            preferredLeader: updated.clock.preferredLeader,
            syncToExternal: updated.clock.syncToExternal,
            domain: updated.clock.domain,
            priority1: updated.clock.priority1,
          },
          seq,
          encodeArcSetClockConfig(
            seq,
            updated.clock.preferredLeader,
            updated.clock.syncToExternal,
            updated.clock.domain,
            updated.clock.priority1
          )
        );
      }
      if (
        updated.aes67.enabled !== dev.aes67.enabled ||
        updated.aes67.prefix !== dev.aes67.prefix
      ) {
        const seq = nextSeq();
        void dispatchArcCommand(
          dev,
          { type: 'set_aes67', enabled: updated.aes67.enabled, prefix: updated.aes67.prefix },
          seq,
          encodeArcSetAes67Config(seq, updated.aes67.enabled, updated.aes67.prefix)
        );
      }
      if (updated.switchMode !== dev.switchMode) {
        const seq = nextSeq();
        void dispatchArcCommand(
          dev,
          { type: 'set_switch_mode', mode: updated.switchMode },
          seq,
          encodeArcSetSwitchMode(seq, updated.switchMode)
        );
      }
      if (
        updated.primaryNet.mode !== dev.primaryNet.mode ||
        updated.primaryNet.ip !== dev.primaryNet.ip ||
        updated.primaryNet.subnetMask !== dev.primaryNet.subnetMask ||
        updated.primaryNet.gateway !== dev.primaryNet.gateway
      ) {
        const seq = nextSeq();
        void dispatchArcCommand(
          dev,
          {
            type: 'set_network_config',
            iface: 'primary',
            mode: updated.primaryNet.mode,
            ip: updated.primaryNet.ip,
            subnetMask: updated.primaryNet.subnetMask,
            gateway: updated.primaryNet.gateway,
          },
          seq,
          encodeArcSetNetworkConfig(
            seq,
            'primary',
            updated.primaryNet.mode === 'DHCP',
            updated.primaryNet.ip,
            updated.primaryNet.subnetMask,
            updated.primaryNet.gateway
          )
        );
      }
      if (
        updated.secondaryNet.mode !== dev.secondaryNet.mode ||
        updated.secondaryNet.ip !== dev.secondaryNet.ip ||
        updated.secondaryNet.subnetMask !== dev.secondaryNet.subnetMask ||
        updated.secondaryNet.gateway !== dev.secondaryNet.gateway
      ) {
        const seq = nextSeq();
        void dispatchArcCommand(
          dev,
          {
            type: 'set_network_config',
            iface: 'secondary',
            mode: updated.secondaryNet.mode,
            ip: updated.secondaryNet.ip,
            subnetMask: updated.secondaryNet.subnetMask,
            gateway: updated.secondaryNet.gateway,
          },
          seq,
          encodeArcSetNetworkConfig(
            seq,
            'secondary',
            updated.secondaryNet.mode === 'DHCP',
            updated.secondaryNet.ip,
            updated.secondaryNet.subnetMask,
            updated.secondaryNet.gateway
          )
        );
      }
      if (
        updated.security.locked !== dev.security.locked ||
        updated.security.pin !== dev.security.pin
      ) {
        const seq = nextSeq();
        void dispatchArcCommand(
          dev,
          { type: 'set_device_lock', locked: updated.security.locked, pin: updated.security.pin },
          seq,
          encodeArcSetDeviceLock(seq, updated.security.locked, updated.security.pin)
        );
      }
      // Diff multicast flows added / removed
      for (const added of updated.multicastFlows) {
        if (!dev.multicastFlows.some((f) => f.id === added.id)) {
          const seq = nextSeq();
          void dispatchArcCommand(
            dev,
            {
              type: 'add_multicast_flow',
              address: added.address,
              port: added.port,
              channelIds: added.channelIds,
              isAes67: Boolean(added.isAes67),
            },
            seq,
            encodeArcAddMulticastFlow(seq, added.address, added.port, added.channelIds, Boolean(added.isAes67))
          );
        }
      }
      for (const removed of dev.multicastFlows) {
        if (!updated.multicastFlows.some((f) => f.id === removed.id)) {
          const seq = nextSeq();
          void dispatchArcCommand(
            dev,
            { type: 'delete_multicast_flow', address: removed.address },
            seq,
            encodeArcDeleteMulticastFlow(seq, removed.address)
          );
        }
      }
    }

    if (logMessage && dev) {
      addEvent(dev.name, category, logMessage);
      showToast(logMessage);
    }
  };

  const handleRenameDevice = (deviceId: string, newName: string) => {
    const oldDev = devices.find((d) => d.id === deviceId);
    if (!oldDev || oldDev.name === newName) return;
    const oldName = oldDev.name;
    // Update device name and propagate subscriptions referencing the old name
    setDevices((prev) =>
      prev.map((d) => ({
        ...d,
        name: d.id === deviceId ? newName : d.name,
        subscriptions: d.subscriptions.map((s) =>
          s.txDeviceName === oldName ? { ...s, txDeviceName: newName } : s
        ),
      }))
    );
    const nameSeq = nextSeq();
    void dispatchArcCommand(
      oldDev,
      { type: 'set_device_name', newName },
      nameSeq,
      encodeArcSetDeviceNamePacket(nameSeq, newName)
    );
    addEvent(newName, 'Device', `Dispositivo rinominato da "${oldName}" a "${newName}".`);
    showToast(`Rinominato in ${newName}`);
  };

  const handleRenameTxChannel = (deviceId: string, channelId: number, newLabel: string) => {
    const dev = devices.find((d) => d.id === deviceId);
    const ch = dev?.txChannels.find((c) => c.id === channelId);
    if (!dev || !ch || ch.label === newLabel) return;
    const oldLabel = ch.label;
    setDevices((prev) =>
      prev.map((d) => ({
        ...d,
        txChannels:
          d.id === deviceId
            ? d.txChannels.map((c) => (c.id === channelId ? { ...c, label: newLabel } : c))
            : d.txChannels,
        subscriptions: d.subscriptions.map((s) =>
          s.txDeviceName === dev.name && s.txChannelLabel === oldLabel
            ? { ...s, txChannelLabel: newLabel }
            : s
        ),
      }))
    );
    const txSeq = nextSeq();
    void dispatchArcCommand(
      dev,
      { type: 'set_tx_channel_name', channelId, newLabel },
      txSeq,
      encodeArcSetTxChannelNamePacket(txSeq, channelId, newLabel)
    );
    addEvent(dev.name, 'Device', `Canale Tx ${channelId} rinominato: "${oldLabel}" → "${newLabel}".`);
  };

  const handleRenameRxChannel = (deviceId: string, channelId: number, newLabel: string) => {
    const dev = devices.find((d) => d.id === deviceId);
    const ch = dev?.rxChannels.find((c) => c.id === channelId);
    if (!dev || !ch || ch.label === newLabel) return;
    setDevices((prev) =>
      prev.map((d) =>
        d.id === deviceId
          ? {
              ...d,
              rxChannels: d.rxChannels.map((c) =>
                c.id === channelId ? { ...c, label: newLabel } : c
              ),
            }
          : d
      )
    );
    const rxSeq = nextSeq();
    void dispatchArcCommand(
      dev,
      { type: 'set_rx_channel_name', channelId, newLabel },
      rxSeq,
      encodeArcSetRxChannelNamePacket(rxSeq, channelId, newLabel)
    );
    addEvent(dev.name, 'Device', `Canale Rx ${channelId} rinominato in "${newLabel}".`);
  };

  const handleAssignSubscription = (
    rxDeviceId: string,
    rxChannelId: number,
    txDeviceName: string,
    txChannelLabel: string
  ) => {
    const rxDev = devices.find((d) => d.id === rxDeviceId);
    if (!rxDev || rxDev.security.locked) return;
    setDevices((prev) =>
      prev.map((d) => {
        if (d.id !== rxDeviceId) return d;
        const filtered = d.subscriptions.filter((s) => s.rxChannelId !== rxChannelId);
        return {
          ...d,
          subscriptions: [
            ...filtered,
            {
              rxChannelId,
              txDeviceName,
              txChannelLabel,
              createdAt: new Date().toISOString(),
            },
          ],
        };
      })
    );
    const subSeq = nextSeq();
    void dispatchArcCommand(
      rxDev,
      { type: 'add_subscription', rxChannelId, txChannelLabel, txDeviceName },
      subSeq,
      encodeArcSubscriptionPacket(subSeq, rxChannelId, txChannelLabel, txDeviceName)
    );
    addEvent(
      rxDev.name,
      'Routing',
      `Assegnato ${txChannelLabel}@${txDeviceName} al canale Rx ${rxChannelId}.`
    );
  };

  const handleClearSubscription = (rxDeviceId: string, rxChannelId: number) => {
    const rxDev = devices.find((d) => d.id === rxDeviceId);
    if (!rxDev || rxDev.security.locked) return;
    setDevices((prev) =>
      prev.map((d) =>
        d.id === rxDeviceId
          ? { ...d, subscriptions: d.subscriptions.filter((s) => s.rxChannelId !== rxChannelId) }
          : d
      )
    );
    const clrSeq = nextSeq();
    void dispatchArcCommand(
      rxDev,
      { type: 'clear_subscription', rxChannelId },
      clrSeq,
      encodeArcClearSubscriptionPacket(clrSeq, rxChannelId)
    );
    addEvent(rxDev.name, 'Routing', `Rimossa sottoscrizione dal canale Rx ${rxChannelId}.`);
  };

  const handleAddDevice = (newDevice: DanteDevice) => {
    setDevices((prev) => [...prev, newDevice]);
    addEvent(newDevice.name, 'Device', `Dispositivo aggiunto alla rete (${newDevice.model}, ${newDevice.primaryNet.ip}).`);
    showToast(`${newDevice.name} aggiunto alla rete.`);
  };

  const activeDeviceView = deviceViewTarget
    ? devices.find((d) => d.id === deviceViewTarget.deviceId)
    : null;

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F5F7] dark:bg-[#0D1117] text-slate-900 dark:text-[#E6EDF3]">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onSavePreset={openSavePresetModal}
      />

      {/* Quiet Workspace Context Bar (unboxed metadata + secondary utility controls) */}
      <div className="px-5 py-2.5 border-b border-slate-200 dark:border-[#2B3340] bg-white/75 dark:bg-[#131820] flex flex-wrap items-center justify-between gap-3 text-[12px]">
        <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-400">
          <span className="tabular-nums font-medium text-slate-800 dark:text-slate-200">
            {devices.length} {devices.length === 1 ? 'dispositivo' : 'dispositivi'}
          </span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">
            {activeRouteCount} {activeRouteCount === 1 ? 'sottoscrizione attiva' : 'sottoscrizioni attive'}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Leader: <span className="font-mono text-slate-800 dark:text-slate-200">{leaderDevice?.name ?? 'Nessuno'}</span>
          </span>
          <span aria-hidden="true">·</span>
          <span className={issueCount > 0 ? 'text-amber-700 dark:text-amber-400 font-medium tabular-nums' : 'tabular-nums'}>
            {issueCount} {issueCount === 1 ? 'avviso' : 'avvisi'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const next = !liveUdpEnabled;
              setLiveUdpEnabled(next);
              showToast(
                next
                  ? 'Invio reale UDP ARC (porta 4440) attivato.'
                  : 'Modalità offline locale: i comandi vengono solo registrati nel Packet Inspector.'
              );
            }}
            aria-pressed={liveUdpEnabled}
            title="Attiva o sospendi l'invio reale dei pacchetti Dante ARC su UDP 4440"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-medium rounded-md border whitespace-nowrap transition-colors ${
              liveUdpEnabled
                ? 'text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700 bg-emerald-50/70 dark:bg-emerald-950/30 hover:bg-emerald-100/70 dark:hover:bg-emerald-950/50'
                : 'text-slate-600 dark:text-slate-400 border-slate-200 dark:border-[#2B3340] bg-transparent hover:bg-slate-200/60 dark:hover:bg-[#1C222B]'
            }`}
          >
            UDP Live: {liveUdpEnabled ? 'ON' : 'OFF'}
          </button>
          <button
            type="button"
            onClick={() => setShowAddDevice(true)}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-[#1C222B] rounded-md whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Nuovo Nodo
          </button>
          <button
            type="button"
            onClick={() => setDarkMode((v) => !v)}
            aria-label={darkMode ? 'Attiva tema chiaro' : 'Attiva tema scuro studio'}
            title={darkMode ? 'Tema chiaro' : 'Tema scuro studio'}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-[#1C222B] rounded-md whitespace-nowrap"
          >
            {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            {darkMode ? 'Chiaro' : 'Scuro'}
          </button>
        </div>
      </div>

      {/* Main Content Canvas */}
      <main className="flex-1 p-5 max-w-[1680px] w-full mx-auto">
        {activeTab === 'routing' && (
          <RoutingMatrix
            devices={devices}
            resolvedSubscriptions={resolvedSubscriptions}
            routeStates={routeStates}
            onToggleRoute={handleToggleRoute}
            onOpenDeviceView={(deviceId, initialSubTab = 'receive') =>
              setDeviceViewTarget({ deviceId, subTab: initialSubTab })
            }
            onClearAllDeviceRx={handleClearAllDeviceRx}
            onDiscoverLan={handleDiscoverLan}
            discoveringLan={discoveringLan}
            onOpenDiscovery={() => setActiveTab('discovery')}
            onOpenLinuxHost={() => setActiveTab('linux_host')}
            onOpenAddDevice={() => setShowAddDevice(true)}
          />
        )}

        <Suspense
          fallback={
            <div className="py-12 text-center text-[13px] text-slate-500 dark:text-slate-400">
              Caricamento vista…
            </div>
          }
        >
          {activeTab === 'clock' && (
            <ClockStatusView
              devices={devices}
              clockStates={clockStates}
              onTogglePreferredLeader={handleTogglePreferredLeader}
              onToggleSyncToExternal={handleToggleSyncToExternal}
              onOpenDeviceView={(deviceId, subTab = 'config') =>
                setDeviceViewTarget({ deviceId, subTab })
              }
            />
          )}

          {activeTab === 'device_info' && (
            <DeviceInfoView
              devices={devices}
              onToggleIdentify={handleToggleIdentify}
              onSyncDevice={handleSyncSingleDevice}
              onOpenDeviceView={(deviceId, subTab = 'config') =>
                setDeviceViewTarget({ deviceId, subTab })
              }
              onOpenAddDevice={() => setShowAddDevice(true)}
            />
          )}

          {activeTab === 'network_status' && (
            <NetworkStatusView
              devices={devices}
              onOpenDeviceView={(deviceId, subTab = 'network') =>
                setDeviceViewTarget({ deviceId, subTab })
              }
            />
          )}

          {activeTab === 'discovery' && (
            <SubnetDiscoveryView
              devices={devices}
              onSyncDevice={handleSyncSingleDevice}
              onAddPackets={addPackets}
              onNotify={(message, severity = 'info') => {
                addEvent('Subnet Discovery', 'Network', message, severity);
                showToast(message, severity === 'info' ? 'ok' : 'warn');
              }}
              onOpenRouting={() => setActiveTab('routing')}
            />
          )}

          {activeTab === 'events' && (
            <EventsView
              events={events}
              onClearEvents={() => {
                setEvents([]);
                showToast('Registro eventi svuotato.');
              }}
            />
          )}

          {activeTab === 'linux_host' && (
            <LinuxHostView
              devices={devices}
              savedPresets={savedPresets}
              packets={packets}
              liveUdpEnabled={liveUdpEnabled}
              onRefreshPresets={refreshPresets}
              onExportXml={() => handleExportXml()}
              onImportXmlText={handleImportXmlText}
              onDeletePreset={handleDeletePreset}
              onClearPackets={() => {
                setPackets([]);
                showToast('Cattura pacchetti svuotata.');
              }}
              onAddPacket={addPacket}
              onAddPackets={addPackets}
              onMergeDevices={mergeDiscoveredDevices}
              onSyncDeviceByIp={handleSyncSingleDevice}
              onLogLinuxEvent={(msg, sev = 'info') => addEvent('Linux Host', 'Linux', msg, sev)}
            />
          )}
        </Suspense>
      </main>

      {/* Device View Modal */}
      {activeDeviceView && deviceViewTarget && (
        <Suspense fallback={null}>
          <DeviceViewModal
            device={activeDeviceView}
            allDevices={devices}
            clockState={clockStates[activeDeviceView.id]}
            grandmasterMac={leaderDevice?.primaryNet.mac}
            resolvedSubscriptions={resolvedSubscriptions}
            initialSubTab={deviceViewTarget.subTab}
            onClose={() => setDeviceViewTarget(null)}
            onUpdateDevice={handleUpdateDevice}
            onRenameDevice={handleRenameDevice}
            onRenameTxChannel={handleRenameTxChannel}
            onRenameRxChannel={handleRenameRxChannel}
            onAssignSubscription={handleAssignSubscription}
            onClearSubscription={handleClearSubscription}
            onClearAllDeviceRx={handleClearAllDeviceRx}
          />
        </Suspense>
      )}

      {/* Add Device Modal */}
      {showAddDevice && (
        <Suspense fallback={null}>
          <AddDeviceModal
            existingDevices={devices}
            onClose={() => setShowAddDevice(false)}
            onAdd={handleAddDevice}
          />
        </Suspense>
      )}

      {/* Save Preset Modal */}
      {showSavePresetModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Salva Preset Dante"
          className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowSavePresetModal(false);
          }}
        >
          <form
            onSubmit={handleConfirmSavePreset}
            className="w-full max-w-md bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-xl p-5 flex flex-col gap-4 shadow-xl"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[15px] font-bold text-slate-900 dark:text-slate-100">
                Salva Preset Rete Dante
              </h2>
              <button
                type="button"
                onClick={() => setShowSavePresetModal(false)}
                aria-label="Chiudi salvataggio preset"
                className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[12.5px] text-slate-600 dark:text-slate-400">
              Lo snapshot XML ({devices.length} dispositivi, {activeRouteCount} sottoscrizioni) verrà salvato sul server Linux locale.
            </p>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="preset-name-input" className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                Nome Preset
              </label>
              <input
                id="preset-name-input"
                type="text"
                autoFocus
                maxLength={64}
                value={presetNameDraft}
                onChange={(e) => setPresetNameDraft(e.target.value)}
                className="px-3 py-2 text-[13px] font-mono bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
              />
              {presetSaveError && (
                <p className="text-[12px] text-red-700 dark:text-red-400">{presetSaveError}</p>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowSavePresetModal(false)}
                className="px-3 py-1.5 text-[12.5px] font-medium text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-[#2B3340] rounded-md hover:bg-slate-50 dark:hover:bg-[#1C222B]"
              >
                Annulla
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 text-[12.5px] font-medium text-white bg-cyan-800 hover:bg-cyan-900 dark:bg-cyan-500 dark:text-slate-950 dark:hover:bg-cyan-400 rounded-md"
              >
                Salva Preset
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Subtle Action Feedback Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-lg border text-[12.5px] font-medium shadow-md max-w-md ${
            toast.tone === 'warn'
              ? 'bg-amber-50 dark:bg-amber-950 text-amber-900 dark:text-amber-200 border-amber-300 dark:border-amber-700'
              : 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 border-slate-800 dark:border-slate-300'
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
