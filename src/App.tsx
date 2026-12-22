import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Moon, Plus, RotateCcw, Sun, X } from 'lucide-react';
import { TopBar } from './components/TopBar';
import { RoutingMatrix } from './components/RoutingMatrix';
import { ClockStatusView } from './components/ClockStatusView';
import { DeviceInfoView } from './components/DeviceInfoView';
import { NetworkStatusView } from './components/NetworkStatusView';
import { EventsView } from './components/EventsView';
import { LinuxHostView } from './components/LinuxHostView';
import { DeviceViewModal, type DeviceViewSubTab } from './components/DeviceViewModal';
import { AddDeviceModal } from './components/AddDeviceModal';
import { INITIAL_DEVICES, INITIAL_EVENTS } from './data/seedNetwork';
import type { AppTab, DanteDevice, DanteEvent, SavedPresetRecord } from './types/dante';
import {
  computeClockStates,
  exportPresetXml,
  parsePresetXml,
  resolveAllSubscriptions,
} from './utils/danteEngine';
import {
  createArcLogEntry,
  encodeArcClearSubscriptionPacket,
  encodeArcGetDeviceNamePacket,
  encodeArcSetDeviceNamePacket,
  encodeArcSetTxChannelNamePacket,
  encodeArcSubscriptionPacket,
  type CapturedProtocolPacket,
} from './utils/danteProtocol';

const STORAGE_DEVICES_KEY = 'dante_linux_devices_v1';
const STORAGE_EVENTS_KEY = 'dante_linux_events_v1';
const STORAGE_THEME_KEY = 'dante_linux_theme_v1';

function loadStoredDevices(): DanteDevice[] {
  try {
    const raw = localStorage.getItem(STORAGE_DEVICES_KEY);
    if (!raw) return INITIAL_DEVICES;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : INITIAL_DEVICES;
  } catch {
    return INITIAL_DEVICES;
  }
}

function loadStoredEvents(): DanteEvent[] {
  try {
    const raw = localStorage.getItem(STORAGE_EVENTS_KEY);
    if (!raw) return INITIAL_EVENTS;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : INITIAL_EVENTS;
  } catch {
    return INITIAL_EVENTS;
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
  const [packets, setPackets] = useState<CapturedProtocolPacket[]>(() => [
    createArcLogEntry(encodeArcGetDeviceNamePacket(1), '192.168.10.11:4440', 'TX'),
    createArcLogEntry(
      encodeArcSubscriptionPacket(2, 1, 'Kick-In', 'Stagebox-Rio3224'),
      '192.168.10.11:4440',
      'TX'
    ),
  ]);
  const seqRef = useRef(3);
  const [toast, setToast] = useState<{ message: string; tone: 'ok' | 'warn' } | null>(null);

  const nextSeq = useCallback(() => {
    const val = seqRef.current;
    seqRef.current = (seqRef.current + 1) & 0xffff;
    return val;
  }, []);

  const addPacket = useCallback((pkt: CapturedProtocolPacket) => {
    setPackets((prev) => [pkt, ...prev].slice(0, 120));
  }, []);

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
    diagonalMode: boolean
  ) => {
    if (rxDevice.security.locked) {
      showToast(`${rxDevice.name} è bloccato (Device Lock). Sbloccalo in Device View.`, 'warn');
      return;
    }

    const txIdx = txDevice.txChannels.findIndex((c) => c.id === txChannelId);
    const rxIdx = rxDevice.rxChannels.findIndex((c) => c.id === rxChannelId);
    if (txIdx < 0 || rxIdx < 0) return;

    const span = diagonalMode ? Math.min(4, txDevice.txChannels.length - txIdx, rxDevice.rxChannels.length - rxIdx) : 1;
    const txChFirst = txDevice.txChannels[txIdx];
    const rxChFirst = rxDevice.rxChannels[rxIdx];
    const alreadyConnected = rxDevice.subscriptions.some(
      (s) =>
        s.rxChannelId === rxChFirst.id &&
        s.txDeviceName === txDevice.name &&
        s.txChannelLabel === txChFirst.label
    );

    setDevices((prev) =>
      prev.map((d) => {
        if (d.id !== rxDevice.id) return d;
        let nextSubs = [...d.subscriptions];
        for (let offset = 0; offset < span; offset++) {
          const tCh = txDevice.txChannels[txIdx + offset];
          const rCh = d.rxChannels[rxIdx + offset];
          nextSubs = nextSubs.filter((s) => s.rxChannelId !== rCh.id);
          if (!alreadyConnected) {
            nextSubs.push({
              rxChannelId: rCh.id,
              txDeviceName: txDevice.name,
              txChannelLabel: tCh.label,
              createdAt: new Date().toISOString(),
            });
          }
        }
        return { ...d, subscriptions: nextSubs };
      })
    );

    // Log real binary Dante ARC packet(s) for each channel changed
    for (let offset = 0; offset < span; offset++) {
      const tCh = txDevice.txChannels[txIdx + offset];
      const rCh = rxDevice.rxChannels[rxIdx + offset];
      const frame = alreadyConnected
        ? encodeArcClearSubscriptionPacket(nextSeq(), rCh.id)
        : encodeArcSubscriptionPacket(nextSeq(), rCh.id, tCh.label, txDevice.name);
      addPacket(createArcLogEntry(frame, `${rxDevice.primaryNet.ip}:4440`, 'TX'));
    }

    const actionText = alreadyConnected ? 'Rimossa connessione' : 'Connesso';
    const detail =
      span > 1
        ? `${actionText} blocco diagonale (${span} ch): ${txDevice.name} → ${rxDevice.name}`
        : `${actionText}: ${txChFirst.label}@${txDevice.name} → ${rxChFirst.label}@${rxDevice.name}`;
    addEvent(rxDevice.name, 'Routing', detail);
    showToast(detail);
  };

  const handleClearAllDeviceRx = (rxDeviceId: string) => {
    const rxDev = devices.find((d) => d.id === rxDeviceId);
    if (!rxDev || rxDev.security.locked) return;
    const count = rxDev.subscriptions.length;
    if (count === 0) return;
    for (const s of rxDev.subscriptions.slice(0, 8)) {
      addPacket(
        createArcLogEntry(
          encodeArcClearSubscriptionPacket(nextSeq(), s.rxChannelId),
          `${rxDev.primaryNet.ip}:4440`,
          'TX'
        )
      );
    }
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
    addEvent(
      dev.name,
      'Clock',
      `Sync to External ${nextVal ? 'abilitato' : 'disabilitato'} (ricalcolo BMCA eseguito).`
    );
  };

  const handleToggleIdentify = (deviceId: string) => {
    const dev = devices.find((d) => d.id === deviceId);
    if (!dev) return;
    setDevices((prev) =>
      prev.map((d) => (d.id === deviceId ? { ...d, identifying: !d.identifying } : d))
    );
    addEvent(
      dev.name,
      'Device',
      `Identify LED ${dev.identifying ? 'fermato' : 'avviato'} su ${dev.name}.`
    );
  };

  const handleTogglePrimaryLink = (deviceId: string) => {
    const dev = devices.find((d) => d.id === deviceId);
    if (!dev) return;
    const nextUp = !dev.primaryNet.linkUp;
    setDevices((prev) =>
      prev.map((d) =>
        d.id === deviceId
          ? {
              ...d,
              primaryNet: {
                ...d.primaryNet,
                linkUp: nextUp,
                linkSpeedMbps: nextUp ? 1000 : 0,
                duplex: nextUp ? 'Full' : 'None',
              },
            }
          : d
      )
    );
    addEvent(
      dev.name,
      'Network',
      nextUp
        ? `Collegamento primario ripristinato su ${dev.name} (1 Gbps Full Duplex).`
        : `Collegamento primario interrotto su ${dev.name} (Sync Error / failover ridondante).`,
      nextUp ? 'info' : 'error'
    );
  };

  const handleUpdateDevice = (
    deviceId: string,
    updater: (d: DanteDevice) => DanteDevice,
    logMessage?: string,
    category: DanteEvent['category'] = 'Device'
  ) => {
    const dev = devices.find((d) => d.id === deviceId);
    setDevices((prev) => prev.map((d) => (d.id === deviceId ? updater(d) : d)));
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
    addPacket(
      createArcLogEntry(
        encodeArcSetDeviceNamePacket(nextSeq(), newName),
        `${oldDev.primaryNet.ip}:4440`,
        'TX'
      )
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
    addPacket(
      createArcLogEntry(
        encodeArcSetTxChannelNamePacket(nextSeq(), channelId, newLabel),
        `${dev.primaryNet.ip}:4440`,
        'TX'
      )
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
    addPacket(
      createArcLogEntry(
        encodeArcSubscriptionPacket(nextSeq(), rxChannelId, txChannelLabel, txDeviceName),
        `${rxDev.primaryNet.ip}:4440`,
        'TX'
      )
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
    addPacket(
      createArcLogEntry(
        encodeArcClearSubscriptionPacket(nextSeq(), rxChannelId),
        `${rxDev.primaryNet.ip}:4440`,
        'TX'
      )
    );
    addEvent(rxDev.name, 'Routing', `Rimossa sottoscrizione dal canale Rx ${rxChannelId}.`);
  };

  const handleAddDevice = (newDevice: DanteDevice) => {
    setDevices((prev) => [...prev, newDevice]);
    addEvent(newDevice.name, 'Device', `Dispositivo aggiunto alla rete (${newDevice.model}, ${newDevice.primaryNet.ip}).`);
    showToast(`${newDevice.name} aggiunto alla rete.`);
  };

  const handleResetDemo = () => {
    setDevices(INITIAL_DEVICES);
    setEvents(INITIAL_EVENTS);
    showToast('Rete demo ripristinata ai valori iniziali.');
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
            {devices.length} dispositivi
          </span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">{activeRouteCount} sottoscrizioni attive</span>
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
            onClick={() => setShowAddDevice(true)}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-[#1C222B] rounded-md whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Nuovo Nodo
          </button>
          <button
            type="button"
            onClick={handleResetDemo}
            title="Ripristina configurazione demo iniziale"
            className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-[#1C222B] rounded-md whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset Demo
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
            onToggleRoute={handleToggleRoute}
            onOpenDeviceView={(deviceId, initialSubTab = 'receive') =>
              setDeviceViewTarget({ deviceId, subTab: initialSubTab })
            }
            onClearAllDeviceRx={handleClearAllDeviceRx}
          />
        )}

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
            onOpenDeviceView={(deviceId, subTab = 'config') =>
              setDeviceViewTarget({ deviceId, subTab })
            }
            onOpenAddDevice={() => setShowAddDevice(true)}
          />
        )}

        {activeTab === 'network_status' && (
          <NetworkStatusView
            devices={devices}
            onTogglePrimaryLink={handleTogglePrimaryLink}
            onOpenDeviceView={(deviceId, subTab = 'network') =>
              setDeviceViewTarget({ deviceId, subTab })
            }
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
            onRefreshPresets={refreshPresets}
            onExportXml={() => handleExportXml()}
            onImportXmlText={handleImportXmlText}
            onDeletePreset={handleDeletePreset}
            onClearPackets={() => {
              setPackets([]);
              showToast('Cattura pacchetti svuotata.');
            }}
            onAddPacket={addPacket}
            onLogLinuxEvent={(msg, sev = 'info') => addEvent('Linux Host', 'Linux', msg, sev)}
          />
        )}
      </main>

      {/* Device View Modal */}
      {activeDeviceView && deviceViewTarget && (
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
      )}

      {/* Add Device Modal */}
      {showAddDevice && (
        <AddDeviceModal
          existingDevices={devices}
          onClose={() => setShowAddDevice(false)}
          onAdd={handleAddDevice}
        />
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
