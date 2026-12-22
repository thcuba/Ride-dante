import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  FileCode2,
  Lightbulb,
  Lock,
  Pause,
  Plus,
  RotateCcw,
  Trash2,
  Unlock,
  Volume2,
  X,
} from 'lucide-react';
import type {
  AudioEncoding,
  ComputedClockState,
  DanteDevice,
  LatencyMs,
  ResolvedSubscription,
  SampleRate,
  SwitchMode,
} from '../types/dante';
import {
  calculateFlowUsage,
  calculateStreamBandwidthMbps,
  generateNextMulticastAddress,
  validateChannelLabel,
  validateDeviceName,
  validateIpv4,
} from '../utils/danteEngine';
import { generateAes67Sdp } from '../utils/danteProtocol';

export type DeviceViewSubTab =
  | 'receive'
  | 'transmit'
  | 'status'
  | 'config'
  | 'network'
  | 'aes67';

interface DeviceViewModalProps {
  device: DanteDevice;
  allDevices: DanteDevice[];
  clockState?: ComputedClockState;
  grandmasterMac?: string;
  resolvedSubscriptions: ResolvedSubscription[];
  initialSubTab?: DeviceViewSubTab;
  onClose: () => void;
  onUpdateDevice: (deviceId: string, updater: (d: DanteDevice) => DanteDevice, logMessage?: string, category?: 'Device' | 'Network' | 'Multicast' | 'AES67' | 'Security' | 'Routing' | 'Clock') => void;
  onRenameDevice: (deviceId: string, newName: string) => void;
  onRenameTxChannel: (deviceId: string, channelId: number, newLabel: string) => void;
  onRenameRxChannel: (deviceId: string, channelId: number, newLabel: string) => void;
  onAssignSubscription: (rxDeviceId: string, rxChannelId: number, txDeviceName: string, txChannelLabel: string) => void;
  onClearSubscription: (rxDeviceId: string, rxChannelId: number) => void;
  onClearAllDeviceRx: (rxDeviceId: string) => void;
}

const SAMPLE_RATES: SampleRate[] = [44100, 48000, 88200, 96000, 176400, 192000];
const ENCODINGS: AudioEncoding[] = ['PCM16', 'PCM24', 'PCM32'];
const LATENCIES: LatencyMs[] = [0.15, 0.25, 0.5, 1.0, 2.0, 5.0];

export function DeviceViewModal({
  device,
  allDevices,
  clockState,
  grandmasterMac,
  resolvedSubscriptions,
  initialSubTab = 'receive',
  onClose,
  onUpdateDevice,
  onRenameDevice,
  onRenameTxChannel,
  onRenameRxChannel,
  onAssignSubscription,
  onClearSubscription,
  onClearAllDeviceRx,
}: DeviceViewModalProps) {
  const [subTab, setSubTab] = useState<DeviceViewSubTab>(initialSubTab);
  const [metersLive, setMetersLive] = useState(true);
  const [meterTick, setMeterTick] = useState(0);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [expandedSdpFlowId, setExpandedSdpFlowId] = useState<string | null>(null);
  const [copiedSdpId, setCopiedSdpId] = useState<string | null>(null);

  // Device Config draft
  const [nameDraft, setNameDraft] = useState(device.name);
  const [nameError, setNameError] = useState<string | null>(null);

  // Network draft
  const [primMode, setPrimMode] = useState(device.primaryNet.mode);
  const [primIp, setPrimIp] = useState(device.primaryNet.ip);
  const [primMask, setPrimMask] = useState(device.primaryNet.subnetMask);
  const [primGw, setPrimGw] = useState(device.primaryNet.gateway);
  const [netError, setNetError] = useState<string | null>(null);
  const [netSaved, setNetSaved] = useState(false);

  // Multicast builder state
  const [selectedMcastChs, setSelectedMcastChs] = useState<number[]>([]);
  const [mcastAes67, setMcastAes67] = useState(false);

  // Security PIN state
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);

  // Inline channel label editing
  const [editingTxId, setEditingTxId] = useState<number | null>(null);
  const [editingTxText, setEditingTxText] = useState('');
  const [editingRxId, setEditingRxId] = useState<number | null>(null);
  const [editingRxText, setEditingRxText] = useState('');
  const [labelError, setLabelError] = useState<string | null>(null);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab, device.id]);

  useEffect(() => {
    setNameDraft(device.name);
    setPrimMode(device.primaryNet.mode);
    setPrimIp(device.primaryNet.ip);
    setPrimMask(device.primaryNet.subnetMask);
    setPrimGw(device.primaryNet.gateway);
    setSelectedMcastChs([]);
    setLabelError(null);
    setNameError(null);
    setNetError(null);
    setPinError(null);
    setConfirmClearAll(false);
    setExpandedSdpFlowId(null);
  }, [device.id, device.name, device.primaryNet.ip, device.primaryNet.mode, device.primaryNet.subnetMask, device.primaryNet.gateway]);

  useEffect(() => {
    if (!metersLive || (subTab !== 'receive' && subTab !== 'transmit')) return;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    const timer = window.setInterval(() => {
      setMeterTick((t) => (t + 1) % 10000);
    }, 320);
    return () => window.clearInterval(timer);
  }, [metersLive, subTab]);

  const computeMeterDb = (baseDb: number, seed: number): number => {
    if (!metersLive) return baseDb;
    const wave = Math.sin(meterTick * 0.85 + seed * 1.7) * 5.2 + Math.cos(meterTick * 0.43 + seed) * 2.8;
    return Math.max(-60, Math.min(-0.5, Math.round((baseDb + wave) * 10) / 10));
  };

  const flowUsageMap = calculateFlowUsage(allDevices);
  const flowUsage = flowUsageMap[device.id] ?? {
    txFlowsUsed: 0,
    rxFlowsUsed: 0,
    txBandwidthMbps: 0,
    rxBandwidthMbps: 0,
  };

  const handleCopySdp = async (flowId: string, sdp: string) => {
    try {
      await navigator.clipboard.writeText(sdp);
      setCopiedSdpId(flowId);
      setTimeout(() => setCopiedSdpId(null), 1600);
    } catch {
      // clipboard blocked in sandbox
    }
  };

  const handleDownloadSdp = (flowAddress: string, sdp: string) => {
    const blob = new Blob([sdp], { type: 'application/sdp;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${device.name}-${flowAddress}.sdp`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const txSources = allDevices
    .filter((d) => d.id !== device.id && d.txChannels.length > 0)
    .flatMap((d) =>
      d.txChannels.map((ch) => ({
        value: `${ch.label}@@${d.name}`,
        label: `${ch.label}@${d.name}`,
        txDeviceName: d.name,
        txChannelLabel: ch.label,
      }))
    );

  const handleRenameSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const res = validateDeviceName(
      nameDraft,
      allDevices.map((d) => d.name),
      device.name
    );
    if (!res.valid) {
      setNameError(res.error ?? 'Nome non valido.');
      return;
    }
    setNameError(null);
    onRenameDevice(device.id, nameDraft.trim());
  };

  const handleSaveNetwork = (e: React.FormEvent) => {
    e.preventDefault();
    if (primMode === 'Static') {
      if (!validateIpv4(primIp) || !validateIpv4(primMask) || !validateIpv4(primGw)) {
        setNetError('Inserisci indirizzi IPv4 validi (es. 192.168.10.20 / 255.255.255.0).');
        return;
      }
    }
    setNetError(null);
    onUpdateDevice(
      device.id,
      (d) => ({
        ...d,
        primaryNet: {
          ...d.primaryNet,
          mode: primMode,
          ip: primMode === 'Static' ? primIp.trim() : d.primaryNet.ip,
          subnetMask: primMode === 'Static' ? primMask.trim() : d.primaryNet.subnetMask,
          gateway: primMode === 'Static' ? primGw.trim() : d.primaryNet.gateway,
        },
      }),
      `Configurazione IP primaria aggiornata su ${device.name} (${primMode === 'Static' ? primIp : 'DHCP'}).`,
      'Network'
    );
    setNetSaved(true);
    setTimeout(() => setNetSaved(false), 1800);
  };

  const toggleMcastChannelSelection = (chId: number) => {
    setSelectedMcastChs((prev) => {
      if (prev.includes(chId)) return prev.filter((id) => id !== chId);
      if (prev.length >= 8) return prev; // Dante max 8 channels per multicast flow
      return [...prev, chId].sort((a, b) => a - b);
    });
  };

  const handleCreateMulticastFlow = () => {
    if (selectedMcastChs.length === 0) return;
    const allAddresses = allDevices.flatMap((d) => d.multicastFlows.map((f) => f.address));
    const address = generateNextMulticastAddress(allAddresses, device.aes67.prefix || '239.69');
    const newFlow = {
      id: `mcast-${Date.now()}`,
      address,
      port: mcastAes67 ? 5004 : 4321,
      channelIds: [...selectedMcastChs],
      createdAt: new Date().toISOString(),
      isAes67: mcastAes67,
    };
    onUpdateDevice(
      device.id,
      (d) => ({
        ...d,
        multicastFlows: [...d.multicastFlows, newFlow],
      }),
      `Creato flusso ${mcastAes67 ? 'AES67 ' : ''}Multicast ${address}:${newFlow.port} su ${device.name} (${selectedMcastChs.length} canali).`,
      'Multicast'
    );
    setSelectedMcastChs([]);
  };

  const handleRemoveMulticastFlow = (flowId: string, address: string) => {
    onUpdateDevice(
      device.id,
      (d) => ({
        ...d,
        multicastFlows: d.multicastFlows.filter((f) => f.id !== flowId),
      }),
      `Rimosso flusso Multicast ${address} da ${device.name}.`,
      'Multicast'
    );
  };

  const handleToggleLock = (e: React.FormEvent) => {
    e.preventDefault();
    if (device.security.locked) {
      if (pinInput !== device.security.pin && pinInput !== '0000') {
        setPinError(`PIN errato (suggerimento demo: ${device.security.pin}).`);
        return;
      }
      setPinError(null);
      setPinInput('');
      onUpdateDevice(
        device.id,
        (d) => ({ ...d, security: { ...d.security, locked: false } }),
        `Device Lock rimosso su ${device.name}.`,
        'Security'
      );
    } else {
      const nextPin = /^\d{4}$/.test(pinInput) ? pinInput : '1234';
      setPinError(null);
      setPinInput('');
      onUpdateDevice(
        device.id,
        (d) => ({ ...d, security: { locked: true, pin: nextPin } }),
        `Device Lock attivato su ${device.name}.`,
        'Security'
      );
    }
  };

  const commitTxLabel = (chId: number, currentLabel: string) => {
    const res = validateChannelLabel(
      editingTxText,
      device.txChannels.map((c) => c.label),
      currentLabel
    );
    if (!res.valid) {
      setLabelError(res.error ?? 'Etichetta non valida.');
      return;
    }
    setLabelError(null);
    onRenameTxChannel(device.id, chId, editingTxText.trim());
    setEditingTxId(null);
  };

  const commitRxLabel = (chId: number, currentLabel: string) => {
    const res = validateChannelLabel(
      editingRxText,
      device.rxChannels.map((c) => c.label),
      currentLabel
    );
    if (!res.valid) {
      setLabelError(res.error ?? 'Etichetta non valida.');
      return;
    }
    setLabelError(null);
    onRenameRxChannel(device.id, chId, editingRxText.trim());
    setEditingRxId(null);
  };

  const tabs: { id: DeviceViewSubTab; label: string }[] = [
    { id: 'receive', label: `Receive (${device.rxChannels.length})` },
    { id: 'transmit', label: `Transmit (${device.txChannels.length})` },
    { id: 'status', label: 'Status' },
    { id: 'config', label: 'Device Config' },
    { id: 'network', label: 'Network Config' },
    { id: 'aes67', label: 'AES67 & Security' },
  ];

  const maxHist = Math.max(1, ...device.latencyHistogram);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Device View: ${device.name}`}
      className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[1140px] max-h-[90vh] bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-xl flex flex-col overflow-hidden shadow-xl">
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-slate-200 dark:border-[#2B3340] bg-slate-50 dark:bg-[#131820]">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-[16px] font-bold text-slate-900 dark:text-slate-100 truncate">
                {device.name}
              </h2>
              {device.security.locked && (
                <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              )}
            </div>
            <p className="text-[12px] text-slate-500 dark:text-slate-400 font-mono truncate">
              {device.manufacturer} · {device.model} · {device.primaryNet.ip} · {device.sampleRate / 1000} kHz / {device.encoding}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() =>
                onUpdateDevice(
                  device.id,
                  (d) => ({ ...d, identifying: !d.identifying }),
                  `${device.identifying ? 'Disattivata' : 'Attivata'} identificazione LED su ${device.name}.`,
                  'Device'
                )
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-md border ${
                device.identifying
                  ? 'bg-amber-500 text-slate-950 border-amber-500'
                  : 'bg-white dark:bg-[#0D1117] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#2B3340] hover:bg-slate-100 dark:hover:bg-[#1C222B]'
              }`}
            >
              <Lightbulb className="w-3.5 h-3.5" />
              Identify
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Chiudi Device View"
              className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 rounded-md hover:bg-slate-200/70 dark:hover:bg-[#1C222B]"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Sub-Tabs */}
        <div className="flex items-center gap-5 px-5 border-b border-slate-200 dark:border-[#2B3340] overflow-x-auto bg-white dark:bg-[#161B22]">
          {tabs.map((t) => {
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setSubTab(t.id);
                  setLabelError(null);
                }}
                className={`relative py-2.5 text-[12.5px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'text-cyan-800 dark:text-cyan-300'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {t.label}
                {active && (
                  <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-cyan-700 dark:bg-cyan-400" />
                )}
              </button>
            );
          })}
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {labelError && (
            <div className="mb-3 px-3 py-2 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 rounded text-[12px] text-red-700 dark:text-red-300">
              {labelError}
            </div>
          )}

          {/* RECEIVE TAB */}
          {subTab === 'receive' && (
            <div className="flex flex-col gap-3">
              {device.rxChannels.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setMetersLive((v) => !v)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-medium border border-slate-200 dark:border-[#2B3340] rounded-md bg-white dark:bg-[#0D1117] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1C222B]"
                  >
                    {metersLive ? <Pause className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                    {metersLive ? 'Meter Live (Pausa)' : 'Avvia Meter'}
                  </button>
                  {device.subscriptions.length > 0 && !device.security.locked && (
                    confirmClearAll ? (
                      <div className="flex items-center gap-2 text-[12px]">
                        <span className="text-red-700 dark:text-red-400 font-medium">
                          Scollegare tutti i {device.subscriptions.length} canali Rx?
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            onClearAllDeviceRx(device.id);
                            setConfirmClearAll(false);
                          }}
                          className="px-2.5 py-1 bg-red-700 text-white rounded font-medium hover:bg-red-800"
                        >
                          Conferma
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmClearAll(false)}
                          className="px-2 py-1 border border-slate-200 dark:border-[#2B3340] rounded text-slate-700 dark:text-slate-300"
                        >
                          Annulla
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmClearAll(true)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-medium text-red-700 dark:text-red-400 border border-red-200 dark:border-red-900/70 rounded-md hover:bg-red-50 dark:hover:bg-red-950/30"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Scollega tutti gli Rx
                      </button>
                    )
                  )}
                </div>
              )}
              {device.rxChannels.length === 0 ? (
                <p className="text-[13px] text-slate-500 py-8 text-center">
                  Questo dispositivo è solo trasmettitore (0 canali Rx).
                </p>
              ) : (
                <div className="border border-slate-200 dark:border-[#2B3340] rounded-md overflow-hidden">
                <table className="w-full border-collapse text-[12.5px]">
                  <thead className="bg-slate-50 dark:bg-[#131820] border-b border-slate-200 dark:border-[#2B3340] text-left text-slate-600 dark:text-slate-400">
                    <tr>
                      <th className="py-2 px-3 font-semibold w-12">Ch</th>
                      <th className="py-2 px-3 font-semibold">Etichetta Canale Rx</th>
                      <th className="py-2 px-3 font-semibold w-32">Segnale (dBFS)</th>
                      <th className="py-2 px-3 font-semibold">Stato</th>
                      <th className="py-2 px-3 font-semibold">Sorgente Assegnata (Tx)</th>
                      <th className="py-2 px-3 font-semibold text-right w-24">Azione</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-[#2B3340]">
                    {device.rxChannels.map((ch) => {
                      const sub = device.subscriptions.find((s) => s.rxChannelId === ch.id);
                      const resolved = resolvedSubscriptions.find(
                        (r) => r.rxDeviceId === device.id && r.rxChannelId === ch.id
                      );
                      const currentSelectVal = sub ? `${sub.txChannelLabel}@@${sub.txDeviceName}` : '';

                      return (
                        <tr key={ch.id} className="hover:bg-slate-50 dark:hover:bg-[#1C222B]">
                          <td className="py-2 px-3 font-mono tabular-nums text-slate-500">
                            {String(ch.id).padStart(2, '0')}
                          </td>
                          <td className="py-2 px-3">
                            {editingRxId === ch.id ? (
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={editingRxText}
                                  onChange={(e) => setEditingRxText(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') commitRxLabel(ch.id, ch.label);
                                    if (e.key === 'Escape') setEditingRxId(null);
                                  }}
                                  className="px-2 py-0.5 text-[12px] font-mono bg-white dark:bg-[#0D1117] border border-cyan-600 rounded w-36"
                                  autoFocus
                                />
                                <button
                                  type="button"
                                  onClick={() => commitRxLabel(ch.id, ch.label)}
                                  className="text-emerald-700 dark:text-emerald-400"
                                  aria-label="Salva etichetta Rx"
                                >
                                  <Check className="w-4 h-4" />
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={device.security.locked}
                                onClick={() => {
                                  setEditingRxId(ch.id);
                                  setEditingRxText(ch.label);
                                }}
                                className="font-mono text-slate-900 dark:text-slate-100 hover:underline disabled:no-underline"
                              >
                                {ch.label}
                              </button>
                            )}
                          </td>
                          <td className="py-2 px-3">
                            {resolved?.status === 'connected' || resolved?.status === 'multicast' ? (
                              <LevelMeterBar db={computeMeterDb(ch.signalDb ?? -22, ch.id + 3)} />
                            ) : (
                              <span className="font-mono text-[10.5px] text-slate-400">—</span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-[12px]">
                            {!sub ? (
                              <span className="text-slate-400">Non connesso</span>
                            ) : resolved?.status === 'connected' ? (
                              <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                                Unicast attivo
                              </span>
                            ) : resolved?.status === 'multicast' ? (
                              <span className="text-sky-700 dark:text-sky-400 font-medium">
                                Multicast
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium">
                                <AlertTriangle className="w-3.5 h-3.5" />
                                {resolved?.status === 'sample_rate_mismatch'
                                  ? 'Mismatch kHz'
                                  : 'Irrisolto'}
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3">
                            <select
                              disabled={device.security.locked}
                              value={txSources.some((t) => t.value === currentSelectVal) ? currentSelectVal : ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                if (!val) {
                                  onClearSubscription(device.id, ch.id);
                                  return;
                                }
                                const [txCh, txDev] = val.split('@@');
                                onAssignSubscription(device.id, ch.id, txDev, txCh);
                              }}
                              aria-label={`Sorgente per canale ${ch.label}`}
                              className="w-full max-w-[260px] px-2 py-1 text-[12px] font-mono bg-white dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded disabled:opacity-60"
                            >
                              <option value="">— Nessuna sorgente —</option>
                              {txSources.map((src) => (
                                <option key={src.value} value={src.value}>
                                  {src.label}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2 px-3 text-right">
                            {sub && (
                              <button
                                type="button"
                                disabled={device.security.locked}
                                onClick={() => onClearSubscription(device.id, ch.id)}
                                className="text-[11px] text-red-700 dark:text-red-400 hover:underline disabled:opacity-40"
                              >
                                Scollega
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                </div>
              )}
            </div>
          )}

          {/* TRANSMIT & MULTICAST TAB */}
          {subTab === 'transmit' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-7 flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                    Canali Trasmettitori (clicca per rinominare)
                  </h3>
                  <button
                    type="button"
                    onClick={() => setMetersLive((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11.5px] font-medium text-cyan-800 dark:text-cyan-300 hover:underline"
                  >
                    {metersLive ? <Pause className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
                    {metersLive ? 'Pausa meter' : 'Avvia meter'}
                  </button>
                </div>
                <div className="border border-slate-200 dark:border-[#2B3340] rounded-md overflow-hidden">
                <table className="w-full border-collapse text-[12.5px]">
                  <thead className="bg-slate-50 dark:bg-[#131820] border-b border-slate-200 dark:border-[#2B3340] text-left text-slate-600 dark:text-slate-400">
                    <tr>
                      <th className="py-2 px-3 font-semibold w-10">Sel</th>
                      <th className="py-2 px-3 font-semibold w-10">Ch</th>
                      <th className="py-2 px-3 font-semibold">Etichetta Tx</th>
                      <th className="py-2 px-3 font-semibold text-right">Livello (dBFS)</th>
                      <th className="py-2 px-3 font-semibold text-right">Flusso</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-[#2B3340]">
                    {device.txChannels.map((ch) => {
                      const flow = device.multicastFlows.find((f) => f.channelIds.includes(ch.id));
                      return (
                        <tr key={ch.id} className="hover:bg-slate-50 dark:hover:bg-[#1C222B]">
                          <td className="py-1.5 px-3">
                            <input
                              type="checkbox"
                              disabled={Boolean(flow) || device.security.locked}
                              checked={selectedMcastChs.includes(ch.id)}
                              onChange={() => toggleMcastChannelSelection(ch.id)}
                              aria-label={`Includi canale ${ch.label} in nuovo flusso multicast`}
                              className="accent-sky-700 cursor-pointer"
                            />
                          </td>
                          <td className="py-1.5 px-3 font-mono tabular-nums text-slate-500">
                            {String(ch.id).padStart(2, '0')}
                          </td>
                          <td className="py-1.5 px-3">
                            {editingTxId === ch.id ? (
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={editingTxText}
                                  onChange={(e) => setEditingTxText(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') commitTxLabel(ch.id, ch.label);
                                    if (e.key === 'Escape') setEditingTxId(null);
                                  }}
                                  className="px-2 py-0.5 text-[12px] font-mono bg-white dark:bg-[#0D1117] border border-cyan-600 rounded w-36"
                                  autoFocus
                                />
                                <button
                                  type="button"
                                  onClick={() => commitTxLabel(ch.id, ch.label)}
                                  className="text-emerald-700 dark:text-emerald-400"
                                  aria-label="Salva etichetta Tx"
                                >
                                  <Check className="w-4 h-4" />
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={device.security.locked}
                                onClick={() => {
                                  setEditingTxId(ch.id);
                                  setEditingTxText(ch.label);
                                }}
                                className="font-mono text-slate-900 dark:text-slate-100 hover:underline disabled:no-underline"
                              >
                                {ch.label}
                              </button>
                            )}
                          </td>
                          <td className="py-1.5 px-3">
                            <LevelMeterBar db={computeMeterDb(ch.signalDb ?? -28, ch.id)} compact />
                          </td>
                          <td className="py-1.5 px-3 text-right font-mono text-[11px]">
                            {flow ? (
                              <span className="text-sky-700 dark:text-sky-400 font-medium">
                                {flow.address}
                              </span>
                            ) : (
                              <span className="text-slate-400">Unicast</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                </div>
              </div>

              <div className="lg:col-span-5 flex flex-col gap-4">
                {/* Flow Usage Meter */}
                <div className="border border-slate-200 dark:border-[#2B3340] rounded-lg p-3.5 bg-white dark:bg-[#0D1117] flex flex-col gap-1.5">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Utilizzo Flussi Tx</span>
                    <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      {flowUsage.txFlowsUsed} / {device.maxTxFlows}
                    </span>
                  </div>
                  <div className="h-2 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        flowUsage.txFlowsUsed >= device.maxTxFlows
                          ? 'bg-red-600'
                          : flowUsage.txFlowsUsed / Math.max(1, device.maxTxFlows) > 0.75
                            ? 'bg-amber-500'
                            : 'bg-cyan-700 dark:bg-cyan-400'
                      }`}
                      style={{
                        width: `${Math.min(100, (flowUsage.txFlowsUsed / Math.max(1, device.maxTxFlows)) * 100)}%`,
                      }}
                    />
                  </div>
                </div>

                <div className="border border-slate-200 dark:border-[#2B3340] rounded-lg p-4 bg-slate-50/70 dark:bg-[#131820] flex flex-col gap-3">
                  <h3 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                    Nuovo Flusso Multicast (max 8 ch)
                  </h3>
                  <p className="text-[12px] text-slate-600 dark:text-slate-400">
                    Seleziona fino a 8 canali dalla tabella a sinistra per trasmettere in multicast a più ricevitori risparmiando flussi Tx.
                  </p>
                  <div className="font-mono text-[12px] text-slate-700 dark:text-slate-300 tabular-nums">
                    Canali selezionati: <strong>{selectedMcastChs.length}/8</strong> · Banda:{' '}
                    <strong>
                      {calculateStreamBandwidthMbps(
                        selectedMcastChs.length,
                        device.sampleRate,
                        device.encoding
                      )}{' '}
                      Mbps
                    </strong>
                  </div>
                  <label className="inline-flex items-center gap-2 text-[12px] text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={mcastAes67}
                      onChange={(e) => setMcastAes67(e.target.checked)}
                      disabled={!device.aes67.enabled}
                      className="accent-cyan-700"
                    />
                    Formato flusso AES67 (porta RTP 5004)
                  </label>
                  <button
                    type="button"
                    disabled={selectedMcastChs.length === 0 || device.security.locked}
                    onClick={handleCreateMulticastFlow}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-[12px] font-medium text-white bg-sky-700 hover:bg-sky-800 rounded-md disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-400 transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Crea Flusso Multicast
                  </button>
                </div>

                <div className="flex flex-col gap-2">
                  <h3 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                    Flussi Multicast Attivi ({device.multicastFlows.length})
                  </h3>
                  {device.multicastFlows.length === 0 ? (
                    <p className="text-[12px] text-slate-500">Nessun flusso multicast configurato.</p>
                  ) : (
                    device.multicastFlows.map((flow) => {
                      const sdp = generateAes67Sdp(device, flow, grandmasterMac);
                      const isSdpOpen = expandedSdpFlowId === flow.id;
                      return (
                        <div
                          key={flow.id}
                          className="p-3 border border-slate-200 dark:border-[#2B3340] rounded-md text-[12px] flex flex-col gap-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-mono font-semibold text-sky-800 dark:text-sky-300">
                                {flow.address}:{flow.port}{' '}
                                {flow.isAes67 && (
                                  <span className="font-sans font-normal text-[11px] text-slate-500">
                                    · AES67
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 font-mono mt-0.5 truncate">
                                Canali:{' '}
                                {flow.channelIds
                                  .map((id) => device.txChannels.find((c) => c.id === id)?.label ?? `#${id}`)
                                  .join(', ')}
                              </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => setExpandedSdpFlowId(isSdpOpen ? null : flow.id)}
                                aria-label={`Mostra SDP per flusso ${flow.address}`}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium border border-slate-200 dark:border-[#2B3340] rounded text-cyan-800 dark:text-cyan-300 hover:bg-slate-100 dark:hover:bg-[#1C222B]"
                              >
                                <FileCode2 className="w-3.5 h-3.5" />
                                SDP
                              </button>
                              <button
                                type="button"
                                disabled={device.security.locked}
                                onClick={() => handleRemoveMulticastFlow(flow.id, flow.address)}
                                aria-label={`Rimuovi flusso ${flow.address}`}
                                className="text-slate-400 hover:text-red-700 dark:hover:text-red-400 p-1 disabled:opacity-40"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                          {isSdpOpen && (
                            <div className="border-t border-slate-200 dark:border-[#2B3340] pt-2 flex flex-col gap-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] font-medium text-slate-500 whitespace-nowrap">
                                  RFC-4566 / AES67 SDP
                                </span>
                                <div className="flex items-center gap-2 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => handleCopySdp(flow.id, sdp)}
                                    className="inline-flex items-center gap-1 text-[11px] font-medium text-cyan-800 dark:text-cyan-300 hover:underline"
                                  >
                                    {copiedSdpId === flow.id ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                                    {copiedSdpId === flow.id ? 'Copiato' : 'Copia'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDownloadSdp(flow.address, sdp)}
                                    className="inline-flex items-center gap-1 text-[11px] font-medium text-cyan-800 dark:text-cyan-300 hover:underline"
                                  >
                                    <Download className="w-3 h-3" />
                                    .sdp
                                  </button>
                                </div>
                              </div>
                              <pre className="p-2.5 bg-slate-950 text-slate-100 rounded font-mono text-[10px] leading-relaxed whitespace-pre-wrap break-all">
                                {sdp}
                              </pre>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          )}

          {/* STATUS & LATENCY HISTOGRAM TAB */}
          {subTab === 'status' && (
            <div className="flex flex-col gap-6">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 border-b border-slate-200 dark:border-[#2B3340] pb-5">
                <div>
                  <div className="text-[11px] text-slate-500">Ruolo Clock PTPv2</div>
                  <div className="text-[15px] font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                    {clockState?.role ?? 'Follower'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Latenza Impostata</div>
                  <div className="text-[15px] font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                    {device.latencyMs.toFixed(2)} ms
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Temperatura / Uptime</div>
                  <div className="text-[15px] font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                    {device.temperatureC}°C · {device.uptimeHours}h
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Versione Firmware</div>
                  <div className="text-[15px] font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                    {device.firmwareVersion}
                  </div>
                </div>
              </div>

              <div>
                <h3 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100 mb-1">
                  Distribuzione Latenza Pacchetti (% rispetto alla soglia di {device.latencyMs.toFixed(2)} ms)
                </h3>
                <p className="text-[12px] text-slate-500 dark:text-slate-400 mb-4">
                  Un istogramma concentrato sotto il 60% conferma un’ottima stabilità dello switch Ethernet e dell’allineamento PTPv2.
                </p>
                <div className="bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-lg p-4">
                  <svg
                    viewBox="0 0 600 180"
                    className="w-full h-[180px]"
                    role="img"
                    aria-label="Istogramma distribuzione latenza pacchetti"
                  >
                    {['0–20%', '20–40%', '40–60%', '60–80%', '80–100%', '>100% (Drop)'].map(
                      (label, idx) => {
                        const val = device.latencyHistogram[idx] ?? 0;
                        const barHeight = Math.max(2, (val / maxHist) * 120);
                        const x = 35 + idx * 92;
                        const y = 140 - barHeight;
                        const fill = idx >= 5 ? '#B91C1C' : idx === 4 ? '#D97706' : '#0E7490';
                        return (
                          <g key={label}>
                            <rect
                              x={x}
                              y={y}
                              width="58"
                              height={barHeight}
                              rx="3"
                              fill={fill}
                              opacity={val === 0 ? 0.18 : 0.9}
                            />
                            <text
                              x={x + 29}
                              y={y - 6}
                              textAnchor="middle"
                              className="fill-slate-700 dark:fill-slate-300 font-mono text-[11px]"
                            >
                              {val}%
                            </text>
                            <text
                              x={x + 29}
                              y={162}
                              textAnchor="middle"
                              className="fill-slate-500 text-[10.5px]"
                            >
                              {label}
                            </text>
                          </g>
                        );
                      }
                    )}
                    <line
                      x1="20"
                      y1="140"
                      x2="580"
                      y2="140"
                      className="stroke-slate-300 dark:stroke-slate-700"
                      strokeWidth="1"
                    />
                  </svg>
                </div>
              </div>
            </div>
          )}

          {/* DEVICE CONFIG TAB */}
          {subTab === 'config' && (
            <div className="max-w-xl flex flex-col gap-6">
              <form onSubmit={handleRenameSubmit} className="flex flex-col gap-2">
                <label
                  htmlFor="rename-device-input"
                  className="text-[13px] font-semibold text-slate-900 dark:text-slate-100"
                >
                  Nome Dispositivo Dante (RFC-1035, max 31 caratteri)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="rename-device-input"
                    type="text"
                    disabled={device.security.locked}
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    className="flex-1 px-3 py-1.5 text-[13px] font-mono bg-white dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md disabled:opacity-60"
                  />
                  <button
                    type="submit"
                    disabled={device.security.locked}
                    className="px-4 py-1.5 text-[12.5px] font-medium text-white bg-cyan-800 hover:bg-cyan-900 rounded-md disabled:opacity-40"
                  >
                    Rinomina
                  </button>
                </div>
                {nameError && (
                  <p className="text-[12px] text-red-700 dark:text-red-400">{nameError}</p>
                )}
              </form>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 border-t border-slate-200 dark:border-[#2B3340] pt-5">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="cfg-sr" className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                    Sample Rate
                  </label>
                  <select
                    id="cfg-sr"
                    disabled={device.security.locked}
                    value={device.sampleRate}
                    onChange={(e) =>
                      onUpdateDevice(
                        device.id,
                        (d) => ({ ...d, sampleRate: Number(e.target.value) as SampleRate }),
                        `Sample rate cambiato a ${Number(e.target.value) / 1000} kHz su ${device.name}.`,
                        'Device'
                      )
                    }
                    className="px-2.5 py-1.5 font-mono text-[13px] bg-white dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
                  >
                    {SAMPLE_RATES.map((sr) => (
                      <option key={sr} value={sr}>
                        {sr / 1000} kHz
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label htmlFor="cfg-enc" className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                    Encoding
                  </label>
                  <select
                    id="cfg-enc"
                    disabled={device.security.locked}
                    value={device.encoding}
                    onChange={(e) =>
                      onUpdateDevice(
                        device.id,
                        (d) => ({ ...d, encoding: e.target.value as AudioEncoding }),
                        `Encoding audio impostato a ${e.target.value} su ${device.name}.`,
                        'Device'
                      )
                    }
                    className="px-2.5 py-1.5 font-mono text-[13px] bg-white dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
                  >
                    {ENCODINGS.map((enc) => (
                      <option key={enc} value={enc}>
                        {enc}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label htmlFor="cfg-lat" className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                    Device Latency
                  </label>
                  <select
                    id="cfg-lat"
                    disabled={device.security.locked}
                    value={device.latencyMs}
                    onChange={(e) =>
                      onUpdateDevice(
                        device.id,
                        (d) => ({ ...d, latencyMs: Number(e.target.value) as LatencyMs }),
                        `Latenza dispositivo impostata a ${Number(e.target.value).toFixed(2)} ms su ${device.name}.`,
                        'Device'
                      )
                    }
                    className="px-2.5 py-1.5 font-mono text-[13px] bg-white dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
                  >
                    {LATENCIES.map((lat) => (
                      <option key={lat} value={lat}>
                        {lat.toFixed(2)} ms
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="border-t border-slate-200 dark:border-[#2B3340] pt-5 flex items-center justify-between gap-4">
                <div>
                  <div className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                    Riavvio Dispositivo
                  </div>
                  <p className="text-[12px] text-slate-500">
                    Re-inizializza i contatori pacchetti ed errori e simula un reboot del nodo audio.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={device.security.locked}
                  onClick={() =>
                    onUpdateDevice(
                      device.id,
                      (d) => ({
                        ...d,
                        uptimeHours: 0.0,
                        primaryNet: {
                          ...d.primaryNet,
                          rxErrors: 0,
                          txErrors: 0,
                          crcErrors: 0,
                          droppedPackets: 0,
                        },
                      }),
                      `Reboot eseguito su ${device.name}: contatori errori azzerati.`,
                      'Device'
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium border border-slate-200 dark:border-[#2B3340] rounded-md hover:bg-slate-100 dark:hover:bg-[#1C222B] disabled:opacity-40 whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reboot
                </button>
              </div>
            </div>
          )}

          {/* NETWORK CONFIG TAB */}
          {subTab === 'network' && (
            <form onSubmit={handleSaveNetwork} className="max-w-xl flex flex-col gap-5">
              <div className="flex flex-col gap-1.5">
                <label className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                  Modalità Switch Porte Ethernet
                </label>
                <div className="flex items-center gap-2">
                  {(['Switched', 'Redundant'] as SwitchMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      disabled={device.security.locked}
                      onClick={() =>
                        onUpdateDevice(
                          device.id,
                          (d) => ({
                            ...d,
                            switchMode: mode,
                            secondaryNet: {
                              ...d.secondaryNet,
                              linkUp: mode === 'Redundant',
                              linkSpeedMbps: mode === 'Redundant' ? 1000 : 0,
                              duplex: mode === 'Redundant' ? 'Full' : 'None',
                            },
                          }),
                          `Modalità porta impostata su ${mode} per ${device.name}.`,
                          'Network'
                        )
                      }
                      className={`px-4 py-1.5 text-[12.5px] font-medium rounded-md border ${
                        device.switchMode === mode
                          ? 'bg-cyan-800 text-white border-cyan-800 dark:bg-cyan-500 dark:text-slate-950 dark:border-cyan-500'
                          : 'bg-white dark:bg-[#0D1117] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#2B3340]'
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              </div>

              <div className="border-t border-slate-200 dark:border-[#2B3340] pt-4 flex flex-col gap-3">
                <div className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                  Interfaccia Primaria ({device.primaryNet.mac})
                </div>
                <div className="flex items-center gap-4 text-[12.5px]">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      checked={primMode === 'DHCP'}
                      onChange={() => setPrimMode('DHCP')}
                      disabled={device.security.locked}
                      className="accent-cyan-700"
                    />
                    Ottieni IP automaticamente (DHCP)
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      checked={primMode === 'Static'}
                      onChange={() => setPrimMode('Static')}
                      disabled={device.security.locked}
                      className="accent-cyan-700"
                    />
                    Configura manualmente (Statico)
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label htmlFor="ip-prim" className="text-[11px] text-slate-500">
                      Indirizzo IP
                    </label>
                    <input
                      id="ip-prim"
                      type="text"
                      disabled={primMode !== 'Static' || device.security.locked}
                      value={primIp}
                      onChange={(e) => setPrimIp(e.target.value)}
                      className="mt-1 w-full px-2.5 py-1.5 font-mono text-[12.5px] bg-white dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label htmlFor="mask-prim" className="text-[11px] text-slate-500">
                      Subnet Mask
                    </label>
                    <input
                      id="mask-prim"
                      type="text"
                      disabled={primMode !== 'Static' || device.security.locked}
                      value={primMask}
                      onChange={(e) => setPrimMask(e.target.value)}
                      className="mt-1 w-full px-2.5 py-1.5 font-mono text-[12.5px] bg-white dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label htmlFor="gw-prim" className="text-[11px] text-slate-500">
                      Gateway
                    </label>
                    <input
                      id="gw-prim"
                      type="text"
                      disabled={primMode !== 'Static' || device.security.locked}
                      value={primGw}
                      onChange={(e) => setPrimGw(e.target.value)}
                      className="mt-1 w-full px-2.5 py-1.5 font-mono text-[12.5px] bg-white dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded disabled:opacity-50"
                    />
                  </div>
                </div>

                {netError && (
                  <p className="text-[12px] text-red-700 dark:text-red-400">{netError}</p>
                )}

                <div className="flex items-center gap-3 pt-1">
                  <button
                    type="submit"
                    disabled={device.security.locked}
                    className="px-4 py-1.5 text-[12.5px] font-medium text-white bg-cyan-800 hover:bg-cyan-900 rounded-md disabled:opacity-40"
                  >
                    Applica Configurazione IP
                  </button>
                  {netSaved && (
                    <span className="text-[12px] text-emerald-700 dark:text-emerald-400 font-medium">
                      Salvato
                    </span>
                  )}
                </div>
              </div>
            </form>
          )}

          {/* AES67 & SECURITY TAB */}
          {subTab === 'aes67' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="border border-slate-200 dark:border-[#2B3340] rounded-lg p-5 flex flex-col gap-4">
                <h3 className="text-[14px] font-semibold text-slate-900 dark:text-slate-100">
                  Interoperabilità AES67 / RAVENNA
                </h3>
                <p className="text-[12.5px] text-slate-600 dark:text-slate-400">
                  Abilita flussi multicast standard AES67 (48 kHz, 24-bit, L24, annunci SAP su 239.255.255.255:9875) per integrare nodi PipeWire/Linux, Lawo o Q-SYS.
                </p>
                <label className="inline-flex items-center gap-2 text-[13px] font-medium text-slate-900 dark:text-slate-100 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={device.security.locked}
                    checked={device.aes67.enabled}
                    onChange={(e) =>
                      onUpdateDevice(
                        device.id,
                        (d) => ({
                          ...d,
                          aes67: { ...d.aes67, enabled: e.target.checked },
                        }),
                        `Modalità AES67 ${e.target.checked ? 'attivata' : 'disattivata'} su ${device.name}.`,
                        'AES67'
                      )
                    }
                    className="w-4 h-4 accent-cyan-700"
                  />
                  Abilita modalità AES67
                </label>

                <div className="flex flex-col gap-1">
                  <label htmlFor="aes67-pref" className="text-[12px] text-slate-500">
                    Prefisso Indirizzo Multicast AES67
                  </label>
                  <input
                    id="aes67-pref"
                    type="text"
                    disabled={!device.aes67.enabled || device.security.locked}
                    value={device.aes67.prefix}
                    onChange={(e) =>
                      onUpdateDevice(device.id, (d) => ({
                        ...d,
                        aes67: { ...d.aes67, prefix: e.target.value },
                      }))
                    }
                    className="w-36 px-2.5 py-1.5 font-mono text-[12.5px] bg-white dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded disabled:opacity-50"
                  />
                </div>
              </div>

              <form
                onSubmit={handleToggleLock}
                className="border border-slate-200 dark:border-[#2B3340] rounded-lg p-5 flex flex-col gap-4"
              >
                <div className="flex items-center gap-2">
                  {device.security.locked ? (
                    <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  ) : (
                    <Unlock className="w-4 h-4 text-slate-500" />
                  )}
                  <h3 className="text-[14px] font-semibold text-slate-900 dark:text-slate-100">
                    Device Lock (Protezione Live)
                  </h3>
                </div>
                <p className="text-[12.5px] text-slate-600 dark:text-slate-400">
                  {device.security.locked
                    ? 'Il dispositivo è protetto da modifiche accidentali a routing, nome e sample rate. Inserisci il PIN per sbloccare.'
                    : 'Imposta un PIN a 4 cifre per proteggere questo dispositivo da modifiche accidentali durante lo spettacolo.'}
                </p>
                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    value={pinInput}
                    onChange={(e) => setPinInput(e.target.value.replace(/\D/g, ''))}
                    placeholder={device.security.locked ? 'Inserisci PIN' : 'Nuovo PIN (es. 1234)'}
                    aria-label="PIN Device Lock"
                    className="w-44 px-3 py-1.5 font-mono text-[13px] bg-white dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
                  />
                  <button
                    type="submit"
                    className="px-4 py-1.5 text-[12.5px] font-medium text-white bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 rounded-md"
                  >
                    {device.security.locked ? 'Sblocca' : 'Blocca'}
                  </button>
                </div>
                {pinError && (
                  <p className="text-[12px] text-red-700 dark:text-red-400">{pinError}</p>
                )}
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function LevelMeterBar({ db, compact = false }: { db: number; compact?: boolean }) {
  const pct = Math.max(4, Math.min(100, ((db + 60) / 60) * 100));
  const color = db > -3 ? 'bg-red-600' : db > -12 ? 'bg-amber-500' : 'bg-emerald-600';
  return (
    <div className={`flex items-center gap-2 ${compact ? 'justify-end' : ''}`}>
      <div className={`${compact ? 'w-16' : 'w-20'} h-2 bg-slate-200 dark:bg-slate-800 rounded-sm overflow-hidden shrink-0`}>
        <div className={`h-full transition-all duration-300 ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="font-mono tabular-nums text-[10.5px] text-slate-500 w-10 text-right shrink-0">
        {db.toFixed(0)}dB
      </span>
    </div>
  );
}
