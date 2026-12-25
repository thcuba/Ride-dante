import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  Cpu,
  Download,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Square,
  Terminal,
  Trash2,
  Volume2,
  AlertTriangle,
} from 'lucide-react';
import {
  ASIO_ALLOWED_BUFFER_SIZES,
  calculateAsioLatency,
  createDefaultAsioConfig,
  createDefaultVirtualSoundcardConfig,
  generateAes67DaemonJson,
  generateAes67PtpCommands,
  generateAsioBridgeProfileJson,
  generateFlexAsioTomlConfig,
  generatePipeWireAes67Config,
  generateWineAsioSetupScript,
  type Aes67Encoding,
  type Aes67PacketTimeMs,
  type Aes67SampleRate,
  type Aes67SignalSource,
  type AsioBufferSize,
  type AsioClockSource,
  type AsioConfig,
  type AsioHostBridgeMode,
  type AsioSampleFormat,
  type ChannelLevelMeter,
  type DiscoveredAes67Stream,
  type LinuxAudioToolsStatus,
  type VirtualRxStreamConfig,
  type VirtualSoundcardConfig,
  type VirtualStreamStats,
  type VirtualTxStreamConfig,
} from './aes67Engine';
import type { HostNetworkInterface } from './types';

interface VirtualSoundcardStatusPayload {
  running: boolean;
  startedAt: string | null;
  config: VirtualSoundcardConfig;
  sapListening: boolean;
  arcBridgeActive: boolean;
  conmonBridgeActive: boolean;
  txStats: VirtualStreamStats[];
  rxStats: VirtualStreamStats[];
  discoveredStreams: DiscoveredAes67Stream[];
  warnings: string[];
  linuxTools: LinuxAudioToolsStatus;
}

interface VirtualSoundcardViewProps {
  apiBaseUrl?: string;
  onSyncLocalBridge?: (ip: string, arcPort: number, conmonPort: number) => void;
  onNotify: (message: string, severity?: 'info' | 'warning' | 'error') => void;
}

type InnerTab = 'streams' | 'sap' | 'asio' | 'linux';

function meterWidthPct(dbfs: number): number {
  const clamped = Math.max(-60, Math.min(0, dbfs));
  return Math.round(((clamped + 60) / 60) * 100);
}

function MeterStrip({ levels }: { levels: ChannelLevelMeter[] }) {
  if (!levels || levels.length === 0) return <span className="text-[11px] text-slate-400">—</span>;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {levels.slice(0, 8).map((m) => {
        const pct = meterWidthPct(m.peakDbfs);
        const barColor =
          m.peakDbfs > -6
            ? 'bg-rose-500'
            : m.peakDbfs > -18
              ? 'bg-amber-500'
              : m.peakDbfs > -55
                ? 'bg-emerald-500'
                : 'bg-slate-300 dark:bg-slate-700';
        return (
          <div
            key={m.channel}
            title={`Ch ${m.channel}: Peak ${m.peakDbfs.toFixed(1)} dBFS · RMS ${m.rmsDbfs.toFixed(1)} dBFS`}
            className="flex items-center gap-1 font-mono text-[10px] text-slate-500 dark:text-slate-400"
          >
            <span className="w-3 text-right">{m.channel}</span>
            <div className="w-12 h-2 bg-slate-100 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-sm overflow-hidden">
              <div className={`h-full transition-all duration-150 ${barColor}`} style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })}
      {levels.length > 0 && (
        <span className="font-mono text-[10.5px] tabular-nums text-slate-600 dark:text-slate-300 ml-1">
          {Math.max(...levels.map((l) => l.peakDbfs)).toFixed(1)} dBFS
        </span>
      )}
    </div>
  );
}

function sourceLabel(src: Aes67SignalSource): string {
  switch (src) {
    case 'sine_1khz_minus20':
      return 'Tono 1 kHz (-20 dBFS)';
    case 'pink_minus20':
      return 'Pink Noise (-20 dBFS)';
    default:
      return 'Silenzio (0 PCM)';
  }
}

function normalizeApiBaseUrl(raw?: string): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

export function VirtualSoundcardView({
  apiBaseUrl = '',
  onSyncLocalBridge,
  onNotify,
}: VirtualSoundcardViewProps) {
  const normalizedBaseUrl = useMemo(() => normalizeApiBaseUrl(apiBaseUrl), [apiBaseUrl]);
  const apiUrl = useCallback(
    (path: string) => `${normalizedBaseUrl}${path}`,
    [normalizedBaseUrl]
  );

  const [innerTab, setInnerTab] = useState<InnerTab>('streams');
  const [interfaces, setInterfaces] = useState<HostNetworkInterface[]>([]);
  const [config, setConfig] = useState<VirtualSoundcardConfig>(() =>
    createDefaultVirtualSoundcardConfig('127.0.0.1', 'lo')
  );
  const [status, setStatus] = useState<VirtualSoundcardStatusPayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [expandedSdp, setExpandedSdp] = useState<string | null>(null);
  const initializedRef = useRef(false);

  // Add Tx stream draft
  const [txDraftName, setTxDraftName] = useState('VSC-Tx-2');
  const [txDraftAddr, setTxDraftAddr] = useState('239.69.1.11');
  const [txDraftPort, setTxDraftPort] = useState(5004);
  const [txDraftChannels, setTxDraftChannels] = useState(2);
  const [txDraftSource, setTxDraftSource] = useState<Aes67SignalSource>('sine_1khz_minus20');

  // Add Rx stream draft
  const [rxDraftName, setRxDraftName] = useState('AES67-In-1');
  const [rxDraftAddr, setRxDraftAddr] = useState('239.69.1.20');
  const [rxDraftPort, setRxDraftPort] = useState(5004);
  const [rxDraftChannels, setRxDraftChannels] = useState(2);
  const [rxDraftEncoding, setRxDraftEncoding] = useState<Aes67Encoding>('L24');

  const pollStatus = useCallback(async (syncConfig = false) => {
    try {
      const res = await fetch(apiUrl('/api/vsoundcard/status'));
      if (!res.ok) return;
      const data = (await res.json()) as VirtualSoundcardStatusPayload;
      setStatus(data);
      if (syncConfig && !initializedRef.current) {
        setConfig(data.config);
        initializedRef.current = true;
      }
    } catch {
      // Transient fetch errors ignored during background poll
    }
  }, [apiUrl]);

  useEffect(() => {
    void pollStatus(true);
    fetch(apiUrl('/api/network/interfaces'))
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && Array.isArray(data.interfaces)) {
          setInterfaces(data.interfaces as HostNetworkInterface[]);
        }
      })
      .catch(() => {
        // fallback to loopback option only
      });
    const id = window.setInterval(() => {
      void pollStatus(false);
    }, 1000);
    return () => window.clearInterval(id);
  }, [apiUrl, pollStatus]);

  const txStatsById = useMemo(() => {
    const map = new Map<string, VirtualStreamStats>();
    for (const s of status?.txStats ?? []) map.set(s.id, s);
    return map;
  }, [status]);

  const rxStatsById = useMemo(() => {
    const map = new Map<string, VirtualStreamStats>();
    for (const s of status?.rxStats ?? []) map.set(s.id, s);
    return map;
  }, [status]);

  const totalTxMbps = useMemo(
    () => (status?.txStats ?? []).reduce((sum, s) => sum + s.bitrateMbps, 0),
    [status]
  );
  const totalRxMbps = useMemo(
    () => (status?.rxStats ?? []).reduce((sum, s) => sum + s.bitrateMbps, 0),
    [status]
  );

  const asioConfig: AsioConfig = useMemo(
    () => config.asio ?? createDefaultAsioConfig(config.rxChannels, config.txChannels),
    [config.asio, config.rxChannels, config.txChannels]
  );
  const asioLatency = useMemo(
    () => calculateAsioLatency(config.sampleRate, asioConfig.bufferSizeSamples, config.packetTimeMs),
    [config.sampleRate, asioConfig.bufferSizeSamples, config.packetTimeMs]
  );

  const pipewireConf = useMemo(() => generatePipeWireAes67Config(config), [config]);
  const daemonJson = useMemo(() => generateAes67DaemonJson(config), [config]);
  const ptpCommands = useMemo(() => generateAes67PtpCommands(config), [config]);
  const wineAsioScript = useMemo(() => generateWineAsioSetupScript(config), [config]);
  const flexAsioToml = useMemo(() => generateFlexAsioTomlConfig(config), [config]);
  const asioProfileJson = useMemo(() => generateAsioBridgeProfileJson(config), [config]);

  const updateAsio = (patch: Partial<AsioConfig>) => {
    void handleApplyConfig({
      ...config,
      asio: { ...asioConfig, ...patch },
    });
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      onNotify('Impossibile copiare negli appunti.', 'warning');
    }
  };

  const handleDownload = (filename: string, content: string, mime = 'text/plain') => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleStart = async (overrideCfg?: VirtualSoundcardConfig) => {
    const targetCfg = overrideCfg ?? config;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(apiUrl('/api/vsoundcard/start'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: targetCfg }),
      });
      const data = await res.json();
      if (!res.ok) {
        const msg = data?.error || 'Errore avvio Virtual Soundcard.';
        setErrorMsg(msg);
        onNotify(msg, 'error');
        return;
      }
      setStatus(data);
      setConfig(data.config);
      onNotify(
        `Virtual Soundcard "${data.config.deviceName}" avviata (${data.config.sampleRate / 1000} kHz · ${data.config.encoding}).`,
        'info'
      );
    } catch (err) {
      const msg = (err as Error).message;
      setErrorMsg(msg);
      onNotify(msg, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(apiUrl('/api/vsoundcard/stop'), { method: 'POST' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        const msg = data?.error || 'Errore arresto Virtual Soundcard.';
        setErrorMsg(msg);
        onNotify(msg, 'error');
        return;
      }
      setStatus(data);
      onNotify('Virtual Soundcard arrestata (SAP delete inviato).', 'info');
    } catch (err) {
      const msg = (err as Error).message || 'Impossibile contattare il server.';
      setErrorMsg(msg);
      onNotify(msg, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleApplyConfig = async (nextCfg: VirtualSoundcardConfig) => {
    setConfig(nextCfg);
    if (status?.running) {
      await handleStart(nextCfg);
    } else {
      try {
        const res = await fetch(apiUrl('/api/vsoundcard/config'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ config: nextCfg }),
        });
        const data = await res.json();
        if (!res.ok) {
          setErrorMsg(data?.error || 'Configurazione non valida.');
          return;
        }
        setErrorMsg(null);
        setStatus(data);
      } catch {
        setErrorMsg('Impossibile salvare la configurazione: server non raggiungibile.');
      }
    }
  };

  const handleSapAnnounce = async () => {
    try {
      const res = await fetch(apiUrl('/api/vsoundcard/sap-announce'), { method: 'POST' });
      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        onNotify(errData?.error || 'Errore invio annuncio SAP.', 'warning');
        return;
      }
      setStatus(await res.json());
      onNotify('Annuncio SAP/SDP inviato su UDP 9875.', 'info');
    } catch {
      onNotify('Errore invio annuncio SAP.', 'warning');
    }
  };

  const handleClearDiscovered = async () => {
    try {
      const res = await fetch(apiUrl('/api/vsoundcard/discovered'), { method: 'DELETE' });
      if (!res.ok) {
        onNotify('Errore azzeramento stream SAP scoperti.', 'warning');
        return;
      }
      await pollStatus(false);
    } catch {
      onNotify('Errore di rete durante la pulizia degli stream SAP.', 'warning');
    }
  };

  const handleAddTxStream = () => {
    const stream: VirtualTxStreamConfig = {
      id: `tx-aes67-${Date.now()}`,
      name: txDraftName.trim() || `VSC-Tx-${config.txStreams.length + 1}`,
      address: txDraftAddr.trim(),
      port: Number(txDraftPort),
      channels: Number(txDraftChannels),
      encoding: config.encoding,
      sampleRate: config.sampleRate,
      packetTimeMs: config.packetTimeMs,
      payloadType: 96,
      ptpDomain: config.ptpDomain,
      signalSource: txDraftSource,
      enabled: true,
    };
    const nextCfg = { ...config, txStreams: [...config.txStreams, stream] };
    void handleApplyConfig(nextCfg);
  };

  const handleAddRxStream = (preset?: Partial<VirtualRxStreamConfig>) => {
    const stream: VirtualRxStreamConfig = {
      id: `rx-aes67-${Date.now()}`,
      name: preset?.name || rxDraftName.trim() || `AES67-In-${config.rxStreams.length + 1}`,
      address: preset?.address || rxDraftAddr.trim(),
      port: preset?.port ?? Number(rxDraftPort),
      channels: preset?.channels ?? Number(rxDraftChannels),
      encoding: preset?.encoding || rxDraftEncoding,
      sampleRate: preset?.sampleRate || config.sampleRate,
      payloadType: preset?.payloadType ?? 96,
      enabled: true,
    };
    const nextCfg = { ...config, rxStreams: [...config.rxStreams, stream] };
    void handleApplyConfig(nextCfg);
    if (preset) setInnerTab('streams');
  };

  const handleRemoveTx = (id: string) => {
    void handleApplyConfig({
      ...config,
      txStreams: config.txStreams.filter((s) => s.id !== id),
    });
  };

  const handleRemoveRx = (id: string) => {
    void handleApplyConfig({
      ...config,
      rxStreams: config.rxStreams.filter((s) => s.id !== id),
    });
  };

  const handleToggleTx = (id: string) => {
    void handleApplyConfig({
      ...config,
      txStreams: config.txStreams.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s)),
    });
  };

  const handleChangeTxSource = (id: string, signalSource: Aes67SignalSource) => {
    void handleApplyConfig({
      ...config,
      txStreams: config.txStreams.map((s) => (s.id === id ? { ...s, signalSource } : s)),
    });
  };

  const interfaceOptions = useMemo(() => {
    const opts = [{ name: 'lo', address: '127.0.0.1' }];
    for (const iface of interfaces) {
      if (iface.address && !opts.some((o) => o.address === iface.address)) {
        opts.push({ name: iface.name, address: iface.address });
      }
    }
    return opts;
  }, [interfaces]);

  const running = Boolean(status?.running);
  const tools = status?.linuxTools;

  return (
    <div className="space-y-4">
      {/* Top Engine Control Bar */}
      <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-[12.5px]">
          <span
            className={`inline-flex items-center gap-1.5 font-semibold ${
              running
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <Activity className="w-4 h-4" />
            {running ? 'Attiva · AES67 Live' : 'Arrestata'}
          </span>
          <span aria-hidden="true" className="hidden sm:inline text-slate-300 dark:text-slate-600">·</span>
          <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
            Tx {totalTxMbps.toFixed(2)} Mbps
          </span>
          <span aria-hidden="true" className="hidden sm:inline text-slate-300 dark:text-slate-600">·</span>
          <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
            Rx {totalRxMbps.toFixed(2)} Mbps
          </span>
          <span aria-hidden="true" className="hidden sm:inline text-slate-300 dark:text-slate-600">·</span>
          <span className="font-mono text-slate-600 dark:text-slate-400">
            SAP 9875: {status?.sapListening ? 'ON' : 'OFF'}
          </span>
          {status?.arcBridgeActive && (
            <>
              <span aria-hidden="true" className="hidden sm:inline text-slate-300 dark:text-slate-600">·</span>
              <span className="font-mono text-cyan-800 dark:text-cyan-300">
                ARC :{config.danteArcPort} ON
              </span>
            </>
          )}
          {asioConfig.enabled && (
            <>
              <span aria-hidden="true" className="hidden sm:inline text-slate-300 dark:text-slate-600">·</span>
              <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                ASIO {asioConfig.bufferSizeSamples} smp (~{asioLatency.totalRoundTripMs.toFixed(1)} ms)
              </span>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {status?.arcBridgeActive && onSyncLocalBridge && (
            <button
              type="button"
              onClick={() => onSyncLocalBridge(config.bindIp, config.danteArcPort, config.danteConmonPort)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium border border-cyan-600/40 text-cyan-800 dark:text-cyan-300 hover:bg-cyan-50 dark:hover:bg-cyan-950/30 rounded-md"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Sincronizza in Routing
            </button>
          )}
          <button
            type="button"
            onClick={handleSapAnnounce}
            disabled={!running && !status?.sapListening}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium border border-slate-200 dark:border-[#2B3340] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1E2530] disabled:opacity-50 rounded-md"
          >
            <Radio className="w-3.5 h-3.5" />
            Annuncia SAP
          </button>
          {running ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleStop()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[12px] font-medium bg-rose-700 hover:bg-rose-800 text-white rounded-md disabled:opacity-50"
            >
              <Square className="w-3.5 h-3.5" />
              Arresta Soundcard
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleStart()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[12px] font-medium bg-cyan-800 hover:bg-cyan-900 dark:bg-cyan-500 dark:text-slate-950 dark:hover:bg-cyan-400 text-white rounded-md disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5" />
              Avvia Soundcard
            </button>
          )}
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex items-center gap-5 overflow-x-auto no-scrollbar border-b border-slate-200 dark:border-[#2B3340] px-1">
        {(
          [
            { id: 'streams', label: 'Stream AES67', icon: Volume2 },
            {
              id: 'sap',
              label: `Discovery SAP (${status?.discoveredStreams.length ?? 0})`,
              icon: Radio,
            },
            { id: 'asio', label: 'ASIO Bridge', icon: Cpu },
            { id: 'linux', label: 'Integrazione Linux', icon: Terminal },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = innerTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setInnerTab(tab.id)}
              className={`relative shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 pb-2.5 text-[12.5px] font-medium transition-colors ${
                active
                  ? 'text-cyan-800 dark:text-cyan-300'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              {tab.label}
              {active && (
                <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-cyan-700 dark:bg-cyan-400" />
              )}
            </button>
          );
        })}
      </div>

      {(errorMsg || (status?.warnings?.length ?? 0) > 0) && (
        <div className="bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/50 rounded-lg px-4 py-2.5 text-[12px] text-amber-800 dark:text-amber-300 space-y-1">
          {errorMsg && (
            <div className="flex items-center gap-2 font-medium">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
          {status?.warnings?.map((w, i) => (
            <div key={i} className="font-mono text-[11px]">
              {w}
            </div>
          ))}
        </div>
      )}

      {innerTab === 'streams' && (
        <div className="space-y-4">
          {/* Core Identity & Audio Config */}
          <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h3 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                Configurazione Virtual Soundcard &amp; Clock AES67
              </h3>
              <label className="inline-flex items-center gap-2 text-[12px] text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.danteArcBridge}
                  onChange={(e) =>
                    void handleApplyConfig({ ...config, danteArcBridge: e.target.checked })
                  }
                  className="accent-cyan-700 w-3.5 h-3.5"
                />
                Bridge Dante ARC (:4440) / ConMon (:8700)
              </label>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3 text-[12px]">
              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400">Nome Nodo</span>
                <input
                  type="text"
                  value={config.deviceName}
                  onChange={(e) => setConfig({ ...config, deviceName: e.target.value })}
                  onBlur={() => void handleApplyConfig(config)}
                  className="w-full px-2.5 py-1.5 font-mono text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100"
                />
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400">Interfaccia / IP</span>
                <select
                  value={config.bindIp}
                  onChange={(e) => {
                    const sel = interfaceOptions.find((o) => o.address === e.target.value);
                    void handleApplyConfig({
                      ...config,
                      bindIp: e.target.value,
                      interfaceName: sel?.name ?? config.interfaceName,
                    });
                  }}
                  className="w-full px-2 py-1.5 font-mono text-[11.5px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100"
                >
                  {interfaceOptions.map((o) => (
                    <option key={o.address} value={o.address}>
                      {o.name} ({o.address})
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400">Sample Rate</span>
                <select
                  value={config.sampleRate}
                  onChange={(e) =>
                    void handleApplyConfig({
                      ...config,
                      sampleRate: Number(e.target.value) as Aes67SampleRate,
                    })
                  }
                  className="w-full px-2 py-1.5 font-mono text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100"
                >
                  <option value={48000}>48 kHz</option>
                  <option value={96000}>96 kHz</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400">Encoding</span>
                <select
                  value={config.encoding}
                  onChange={(e) =>
                    void handleApplyConfig({
                      ...config,
                      encoding: e.target.value as Aes67Encoding,
                    })
                  }
                  className="w-full px-2 py-1.5 font-mono text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100"
                >
                  <option value="L24">L24 (24-bit)</option>
                  <option value="L16">L16 (16-bit)</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400">Packet Time</span>
                <select
                  value={config.packetTimeMs}
                  onChange={(e) =>
                    void handleApplyConfig({
                      ...config,
                      packetTimeMs: Number(e.target.value) as Aes67PacketTimeMs,
                    })
                  }
                  className="w-full px-2 py-1.5 font-mono text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100"
                >
                  <option value={1}>1 ms (48 camp.)</option>
                  <option value={0.25}>0.25 ms (12 camp.)</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400">Dominio PTPv2</span>
                <input
                  type="number"
                  min={0}
                  max={127}
                  value={config.ptpDomain}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      ptpDomain: Math.max(0, Math.min(127, Number(e.target.value) || 0)),
                    })
                  }
                  onBlur={() => void handleApplyConfig(config)}
                  className="w-full px-2.5 py-1.5 font-mono text-[12px] tabular-nums bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100"
                />
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400">Canali Tx / Rx</span>
                <div className="flex items-center gap-1.5">
                  <select
                    aria-label="Canali Tx Virtual Soundcard"
                    value={config.txChannels}
                    onChange={(e) =>
                      void handleApplyConfig({ ...config, txChannels: Number(e.target.value) })
                    }
                    className="w-full px-1.5 py-1.5 font-mono text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100"
                  >
                    {[2, 4, 8, 16, 32].map((n) => (
                      <option key={n} value={n}>{n}</option>
                    ))}
                  </select>
                  <select
                    aria-label="Canali Rx Virtual Soundcard"
                    value={config.rxChannels}
                    onChange={(e) =>
                      void handleApplyConfig({ ...config, rxChannels: Number(e.target.value) })
                    }
                    className="w-full px-1.5 py-1.5 font-mono text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100"
                  >
                    {[2, 4, 8, 16, 32].map((n) => (
                      <option key={n} value={n}>{n}</option>
                    ))}
                  </select>
                </div>
              </label>
            </div>
          </div>

          {/* Tx Streams Table */}
          <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-[#2B3340] flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                  Flussi AES67 Tx (Trasmissione RTP + SAP)
                </h3>
                <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                  Invia veri pacchetti RTP RFC-3550 (L16/L24) e annunci SAP/SDP su UDP 9875.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                <input
                  type="text"
                  value={txDraftName}
                  onChange={(e) => setTxDraftName(e.target.value)}
                  placeholder="Nome flusso"
                  className="w-28 px-2 py-1 font-mono text-[11.5px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
                />
                <input
                  type="text"
                  value={txDraftAddr}
                  onChange={(e) => setTxDraftAddr(e.target.value)}
                  placeholder="239.69.1.x"
                  className="w-28 px-2 py-1 font-mono text-[11.5px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
                />
                <input
                  type="number"
                  value={txDraftPort}
                  onChange={(e) => setTxDraftPort(Number(e.target.value))}
                  aria-label="Porta RTP Tx"
                  className="w-16 px-2 py-1 font-mono text-[11.5px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
                />
                <select
                  value={txDraftChannels}
                  onChange={(e) => setTxDraftChannels(Number(e.target.value))}
                  aria-label="Canali flusso Tx"
                  className="px-1.5 py-1 font-mono text-[11.5px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
                >
                  {[1, 2, 4, 8, 16].map((c) => (
                    <option key={c} value={c}>{c} ch</option>
                  ))}
                </select>
                <select
                  value={txDraftSource}
                  onChange={(e) => setTxDraftSource(e.target.value as Aes67SignalSource)}
                  aria-label="Sorgente segnale Tx"
                  className="px-1.5 py-1 text-[11.5px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
                >
                  <option value="silence">Silenzio</option>
                  <option value="sine_1khz_minus20">Tono 1 kHz</option>
                  <option value="pink_minus20">Pink Noise</option>
                </select>
                <button
                  type="button"
                  onClick={handleAddTxStream}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 font-medium rounded-md"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Aggiungi Tx
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-[12px]">
                <thead className="bg-slate-50 dark:bg-[#0D1117] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-[#2B3340]">
                  <tr>
                    <th className="text-left px-4 py-2 font-medium">Flusso</th>
                    <th className="text-left px-3 py-2 font-medium">Destinazione</th>
                    <th className="text-left px-3 py-2 font-medium">Formato</th>
                    <th className="text-left px-3 py-2 font-medium">Sorgente PCM</th>
                    <th className="text-right px-3 py-2 font-medium">Pacchetti / Banda</th>
                    <th className="text-left px-3 py-2 font-medium">Livelli Reali (Peak dBFS)</th>
                    <th className="text-right px-4 py-2 font-medium">Azioni</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#2B3340]/60">
                  {config.txStreams.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-6 text-center text-slate-500 dark:text-slate-400">
                        Nessun flusso Tx configurato.
                      </td>
                    </tr>
                  ) : (
                    config.txStreams.map((s) => {
                      const st = txStatsById.get(s.id);
                      return (
                        <tr key={s.id} className="align-middle">
                          <td className="px-4 py-2.5">
                            <label className="inline-flex items-center gap-2 font-mono font-medium text-slate-900 dark:text-slate-100">
                              <input
                                type="checkbox"
                                checked={s.enabled}
                                onChange={() => handleToggleTx(s.id)}
                                className="accent-cyan-700"
                              />
                              {s.name}
                            </label>
                          </td>
                          <td className="px-3 py-2.5 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            {s.address}:{s.port}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-slate-600 dark:text-slate-400">
                            {s.channels}ch · {s.encoding} · {s.sampleRate / 1000}k
                          </td>
                          <td className="px-3 py-2.5">
                            <select
                              value={s.signalSource}
                              onChange={(e) =>
                                handleChangeTxSource(s.id, e.target.value as Aes67SignalSource)
                              }
                              aria-label={`Sorgente per ${s.name}`}
                              className="px-2 py-1 text-[11.5px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
                            >
                              <option value="silence">{sourceLabel('silence')}</option>
                              <option value="sine_1khz_minus20">{sourceLabel('sine_1khz_minus20')}</option>
                              <option value="pink_minus20">{sourceLabel('pink_minus20')}</option>
                            </select>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            <div>{(st?.packets ?? 0).toLocaleString('it-IT')} pkt</div>
                            <div className="text-[10.5px] text-slate-400">
                              {(st?.bitrateMbps ?? 0).toFixed(2)} Mbps
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <MeterStrip levels={st?.levels ?? []} />
                          </td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-1.5">
                            {st?.sdp && (
                              <button
                                type="button"
                                onClick={() => void handleCopy(`sdp-${s.id}`, st.sdp || '')}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] border border-slate-200 dark:border-[#2B3340] rounded hover:bg-slate-50 dark:hover:bg-[#1E2530]"
                              >
                                {copiedKey === `sdp-${s.id}` ? (
                                  <Check className="w-3 h-3 text-emerald-600" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                                SDP
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleRemoveTx(s.id)}
                              aria-label={`Rimuovi flusso Tx ${s.name}`}
                              className="inline-flex items-center p-1 text-slate-400 hover:text-rose-600 rounded"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Rx Streams Table */}
          <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-[#2B3340] flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                  Flussi AES67 Rx (Ricezione RTP &amp; Misura Jitter / Livelli)
                </h3>
                <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                  Decodifica stream L16/L24 in ingresso, misura perdita pacchetti, jitter RFC-3550 e Peak/RMS reali.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                <input
                  type="text"
                  value={rxDraftName}
                  onChange={(e) => setRxDraftName(e.target.value)}
                  placeholder="Nome flusso"
                  className="w-28 px-2 py-1 font-mono text-[11.5px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
                />
                <input
                  type="text"
                  value={rxDraftAddr}
                  onChange={(e) => setRxDraftAddr(e.target.value)}
                  placeholder="239.69.1.x"
                  className="w-28 px-2 py-1 font-mono text-[11.5px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
                />
                <input
                  type="number"
                  value={rxDraftPort}
                  onChange={(e) => setRxDraftPort(Number(e.target.value))}
                  aria-label="Porta RTP Rx"
                  className="w-16 px-2 py-1 font-mono text-[11.5px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
                />
                <select
                  value={rxDraftChannels}
                  onChange={(e) => setRxDraftChannels(Number(e.target.value))}
                  aria-label="Canali flusso Rx"
                  className="px-1.5 py-1 font-mono text-[11.5px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
                >
                  {[1, 2, 4, 8, 16].map((c) => (
                    <option key={c} value={c}>{c} ch</option>
                  ))}
                </select>
                <select
                  value={rxDraftEncoding}
                  onChange={(e) => setRxDraftEncoding(e.target.value as Aes67Encoding)}
                  aria-label="Encoding flusso Rx"
                  className="px-1.5 py-1 font-mono text-[11.5px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
                >
                  <option value="L24">L24</option>
                  <option value="L16">L16</option>
                </select>
                <button
                  type="button"
                  onClick={() => handleAddRxStream()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 font-medium rounded-md"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Aggiungi Rx
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-[12px]">
                <thead className="bg-slate-50 dark:bg-[#0D1117] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-[#2B3340]">
                  <tr>
                    <th className="text-left px-4 py-2 font-medium">Flusso</th>
                    <th className="text-left px-3 py-2 font-medium">Indirizzo</th>
                    <th className="text-left px-3 py-2 font-medium">Formato</th>
                    <th className="text-right px-3 py-2 font-medium">Pacchetti / Persi</th>
                    <th className="text-right px-3 py-2 font-medium">Jitter / Banda</th>
                    <th className="text-left px-3 py-2 font-medium">Livelli Reali (Peak dBFS)</th>
                    <th className="text-right px-4 py-2 font-medium">Azioni</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#2B3340]/60">
                  {config.rxStreams.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-6 text-center text-slate-500 dark:text-slate-400">
                        Nessun flusso Rx attivo. Aggiungi uno stream sopra o sottoscrivine uno dalla scheda Discovery SAP.
                      </td>
                    </tr>
                  ) : (
                    config.rxStreams.map((s) => {
                      const st = rxStatsById.get(s.id);
                      return (
                        <tr key={s.id} className="align-middle">
                          <td className="px-4 py-2.5 font-mono font-medium text-slate-900 dark:text-slate-100">
                            {s.name}
                          </td>
                          <td className="px-3 py-2.5 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            {s.address}:{s.port}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-slate-600 dark:text-slate-400">
                            {s.channels}ch · {s.encoding} · {s.sampleRate / 1000}k
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                            <span className="text-slate-800 dark:text-slate-200">
                              {(st?.packets ?? 0).toLocaleString('it-IT')}
                            </span>
                            <span className="text-slate-400"> / </span>
                            <span
                              className={
                                (st?.lostPackets ?? 0) > 0
                                  ? 'text-rose-600 font-semibold'
                                  : 'text-emerald-700 dark:text-emerald-400'
                              }
                            >
                              {st?.lostPackets ?? 0}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            <div>{(st?.jitterUs ?? 0).toFixed(1)} µs</div>
                            <div className="text-[10.5px] text-slate-400">
                              {(st?.bitrateMbps ?? 0).toFixed(2)} Mbps
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <MeterStrip levels={st?.levels ?? []} />
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <button
                              type="button"
                              onClick={() => handleRemoveRx(s.id)}
                              aria-label={`Rimuovi flusso Rx ${s.name}`}
                              className="inline-flex items-center p-1 text-slate-400 hover:text-rose-600 rounded"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {innerTab === 'sap' && (
        <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-[#2B3340] flex items-center justify-between gap-3">
            <div>
              <h3 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                Flussi AES67 rilevati via SAP/SDP (239.255.255.255:9875)
              </h3>
              <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                Gli annunci ricevuti in UDP vengono decodificati secondo RFC-2974 / RFC-4566.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleClearDiscovered()}
                className="px-2.5 py-1 text-[12px] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1E2530]"
              >
                Svuota
              </button>
            </div>
          </div>

          {(status?.discoveredStreams.length ?? 0) === 0 ? (
            <div className="px-4 py-10 text-center text-[12.5px] text-slate-500 dark:text-slate-400">
              Nessun annuncio SAP ricevuto. Avvia la Virtual Soundcard o attiva AES67 sui nodi della LAN.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-[#2B3340]/60">
              {status!.discoveredStreams.map((item) => (
                <div key={item.key} className="px-4 py-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-3 text-[12px]">
                    <div className="space-y-0.5">
                      <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                        {item.sessionName}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {item.address}:{item.port} · {item.channels}ch · {item.encoding} ·{' '}
                        {item.sampleRate / 1000} kHz · ptime {item.packetTimeMs} ms · PTPv2 D
                        {item.ptpDomain} · Origine {item.originIp}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setExpandedSdp(expandedSdp === item.key ? null : item.key)}
                        className="px-2.5 py-1 text-[11.5px] border border-slate-200 dark:border-[#2B3340] rounded-md"
                      >
                        {expandedSdp === item.key ? 'Nascondi SDP' : 'Vedi SDP'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          handleAddRxStream({
                            name: item.sessionName.slice(0, 31),
                            address: item.address,
                            port: item.port,
                            channels: item.channels,
                            encoding: item.encoding,
                            sampleRate: item.sampleRate === 96000 ? 96000 : 48000,
                            payloadType: item.payloadType,
                          })
                        }
                        className="px-2.5 py-1 text-[11.5px] font-medium bg-cyan-800 hover:bg-cyan-900 text-white rounded-md"
                      >
                        Ricevi Stream
                      </button>
                    </div>
                  </div>
                  {expandedSdp === item.key && (
                    <pre className="text-[11px] font-mono bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md p-3 overflow-x-auto text-slate-700 dark:text-slate-300">
                      {item.sdpRaw}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {innerTab === 'asio' && (
        <div className="space-y-4">
          {/* ASIO Profile Config Card */}
          <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                  Profilo di compatibilità ASIO (Low-Latency DAW Bridge)
                </h3>
                <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                  Allinea buffer, formato PCM e clock PTPv2 per collegare DAW compatibili ASIO tramite{' '}
                  <strong className="font-medium text-slate-700 dark:text-slate-300">WineASIO + PipeWire-JACK</strong>{' '}
                  (Linux) o{' '}
                  <strong className="font-medium text-slate-700 dark:text-slate-300">FlexASIO / driver ASIO nativo</strong>{' '}
                  (Windows). Un browser o server Node.js non sostituisce una DLL kernel ASIO firmata.
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-[12px] font-medium text-slate-700 dark:text-slate-300 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={asioConfig.enabled}
                  onChange={(e) => updateAsio({ enabled: e.target.checked })}
                  className="accent-cyan-700 w-3.5 h-3.5"
                />
                Profilo ASIO attivo
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 text-[12px]">
              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400">Nome Driver ASIO</span>
                <input
                  type="text"
                  value={asioConfig.driverName}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      asio: { ...asioConfig, driverName: e.target.value },
                    })
                  }
                  onBlur={() => updateAsio({ driverName: asioConfig.driverName })}
                  className="w-full px-2.5 py-1.5 font-mono text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100"
                />
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400">Modalità Bridge</span>
                <select
                  value={asioConfig.bridgeMode}
                  onChange={(e) =>
                    updateAsio({ bridgeMode: e.target.value as AsioHostBridgeMode })
                  }
                  className="w-full px-2 py-1.5 text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100"
                >
                  <option value="wineasio_pipewire">WineASIO + PipeWire (Linux)</option>
                  <option value="flexasio_wasapi">FlexASIO WASAPI (Windows)</option>
                  <option value="native_dante_vs">Driver ASIO nativo / DVS</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400">Buffer Size (campioni)</span>
                <select
                  value={asioConfig.bufferSizeSamples}
                  onChange={(e) =>
                    updateAsio({
                      bufferSizeSamples: Number(e.target.value) as AsioBufferSize,
                    })
                  }
                  className="w-full px-2 py-1.5 font-mono text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100"
                >
                  {ASIO_ALLOWED_BUFFER_SIZES.map((sz) => (
                    <option key={sz} value={sz}>
                      {sz} campioni
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400">Formato Sample ASIO</span>
                <select
                  value={asioConfig.sampleFormat}
                  onChange={(e) =>
                    updateAsio({ sampleFormat: e.target.value as AsioSampleFormat })
                  }
                  className="w-full px-2 py-1.5 font-mono text-[11.5px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100"
                >
                  <option value="ASIOSTInt24LSB">Int24 LSB (24-bit)</option>
                  <option value="ASIOSTInt32LSB">Int32 LSB (32-bit)</option>
                  <option value="ASIOSTFloat32LSB">Float32 LSB (32-bit f)</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400">Clock Source</span>
                <select
                  value={asioConfig.clockSource}
                  onChange={(e) =>
                    updateAsio({ clockSource: e.target.value as AsioClockSource })
                  }
                  className="w-full px-2 py-1.5 text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100"
                >
                  <option value="ptp_aes67">PTPv2 / AES67</option>
                  <option value="internal_asio">Interno ASIO</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-slate-500 dark:text-slate-400">Canali ASIO In / Out</span>
                <div className="flex items-center gap-1.5">
                  <select
                    aria-label="Canali ASIO Input"
                    value={asioConfig.inputChannels}
                    onChange={(e) => updateAsio({ inputChannels: Number(e.target.value) })}
                    className="w-full px-1.5 py-1.5 font-mono text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100"
                  >
                    {[2, 4, 8, 16, 32].map((n) => (
                      <option key={n} value={n}>{n}</option>
                    ))}
                  </select>
                  <select
                    aria-label="Canali ASIO Output"
                    value={asioConfig.outputChannels}
                    onChange={(e) => updateAsio({ outputChannels: Number(e.target.value) })}
                    className="w-full px-1.5 py-1.5 font-mono text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100"
                  >
                    {[2, 4, 8, 16, 32].map((n) => (
                      <option key={n} value={n}>{n}</option>
                    ))}
                  </select>
                </div>
              </label>
            </div>

            {/* Real-time Latency Budget Strip */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100 dark:border-[#212834] text-[12.5px]">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-slate-600 dark:text-slate-400">
                <span>
                  Sample Rate:{' '}
                  <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {config.sampleRate / 1000} kHz
                  </strong>
                </span>
                <span>
                  Buffer 1-way:{' '}
                  <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {asioLatency.oneWayBufferMs.toFixed(2)} ms
                  </strong>
                </span>
                <span>
                  Round-Trip Buffer:{' '}
                  <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {asioLatency.roundTripBufferMs.toFixed(2)} ms
                  </strong>
                </span>
                <span>
                  Rete AES67 (ptime):{' '}
                  <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {asioLatency.aes67NetworkMs.toFixed(2)} ms
                  </strong>
                </span>
                <span>
                  Latenza totale stimata:{' '}
                  <strong
                    className={`font-mono tabular-nums ${
                      asioLatency.totalRoundTripMs > 20
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-emerald-700 dark:text-emerald-400'
                    }`}
                  >
                    {asioLatency.totalRoundTripMs.toFixed(2)} ms
                  </strong>
                </span>
              </div>
              {asioLatency.oneWayBufferMs < 1.0 && (
                <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-amber-700 dark:text-amber-400">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Buffer molto aggressivo: alto carico CPU / rischio xrun
                </span>
              )}
            </div>
          </div>

          {/* Real Host ASIO Readiness */}
          <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg p-4 space-y-3">
            <h3 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
              Stato bridge ASIO rilevato sull&apos;host
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2 text-[11.5px] font-mono">
              {[
                ['pw-jack', tools?.pwJack],
                ['jackd', tools?.jackd],
                ['pipewire', tools?.pipewire],
                ['wine', tools?.wine],
                ['wineasio', tools?.wineasioInstalled],
              ].map(([name, ok]) => (
                <div
                  key={String(name)}
                  className={`px-2.5 py-1.5 rounded-md border text-center ${
                    ok
                      ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                      : 'border-slate-200 dark:border-[#2B3340] bg-slate-50 dark:bg-[#0D1117] text-slate-500 dark:text-slate-400'
                  }`}
                >
                  <div>{String(name)}</div>
                  <div className="text-[10px]">{ok ? 'Rilevato' : 'Assente'}</div>
                </div>
              ))}
            </div>
            {(tools?.windowsAsioDrivers?.length ?? 0) > 0 ? (
              <div className="text-[12px] text-slate-700 dark:text-slate-300">
                Driver ASIO Windows registrati:{' '}
                <span className="font-mono">{tools!.windowsAsioDrivers.join(', ')}</span>
              </div>
            ) : (
              <div className="text-[11.5px] text-slate-500 dark:text-slate-400">
                Nessun driver ASIO di sistema Windows (
                <code className="font-mono">HKLM\SOFTWARE\ASIO</code>) rilevato su questo host.
              </div>
            )}
          </div>

          {/* Ready-to-use ASIO Export Blocks */}
          {[
            {
              key: 'wineasio',
              title: 'Script WineASIO + PipeWire-JACK per Linux (setup-wineasio.sh)',
              filename: 'setup-wineasio.sh',
              content: wineAsioScript,
              mime: 'text/x-shellscript',
            },
            {
              key: 'flexasio',
              title: 'Profilo FlexASIO WASAPI Exclusive per Windows (FlexASIO.toml)',
              filename: 'FlexASIO.toml',
              content: flexAsioToml,
              mime: 'text/plain',
            },
            {
              key: 'asio-json',
              title: 'Profilo Bridge ASIO ↔ AES67 (asio-aes67-profile.json)',
              filename: 'asio-aes67-profile.json',
              content: asioProfileJson,
              mime: 'application/json',
            },
          ].map((block) => (
            <div
              key={block.key}
              className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg overflow-hidden"
            >
              <div className="px-4 py-2.5 border-b border-slate-200 dark:border-[#2B3340] flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-200">
                  {block.title}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopy(block.key, block.content)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] border border-slate-200 dark:border-[#2B3340] rounded-md"
                  >
                    {copiedKey === block.key ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    Copia
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDownload(block.filename, block.content, block.mime)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] border border-slate-200 dark:border-[#2B3340] rounded-md"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Scarica
                  </button>
                </div>
              </div>
              <pre className="p-4 text-[11.5px] font-mono leading-relaxed overflow-x-auto bg-slate-50 dark:bg-[#0D1117] text-slate-700 dark:text-slate-300">
                {block.content}
              </pre>
            </div>
          ))}
        </div>
      )}

      {innerTab === 'linux' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg p-4 space-y-3">
            <div>
              <h3 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                Strumenti Audio Linux rilevati sull&apos;host
              </h3>
              <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                Il motore integrato gestisce RTP/SAP AES67 in userspace; per esporre la scheda virtuale in DAW (Reaper, Ardour, Carla) usa le configurazioni PipeWire o RAVENNA/ALSA qui sotto.
              </p>
            </div>
            <div className="grid grid-cols-3 md:grid-cols-5 lg:grid-cols-9 gap-2 text-[11.5px] font-mono">
              {[
                ['pipewire', tools?.pipewire],
                ['pw-cli', tools?.pwCli],
                ['pactl', tools?.pactl],
                ['jackd', tools?.jackd],
                ['aplay', tools?.aplay],
                ['arecord', tools?.arecord],
                ['ptp4l', tools?.ptp4l],
                ['snd_aloop', tools?.sndAloopLoaded],
                ['ravenna_lkm', tools?.ravennaLkmLoaded],
              ].map(([name, ok]) => (
                <div
                  key={String(name)}
                  className={`px-2.5 py-1.5 rounded-md border text-center ${
                    ok
                      ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                      : 'border-slate-200 dark:border-[#2B3340] bg-slate-50 dark:bg-[#0D1117] text-slate-500 dark:text-slate-400'
                  }`}
                >
                  <div>{String(name)}</div>
                  <div className="text-[10px]">{ok ? 'OK' : 'Assente'}</div>
                </div>
              ))}
            </div>
          </div>

          {[
            {
              key: 'standalone',
              title: 'Avvio pacchetto standalone (processo e UI separati su porta 3001)',
              filename: 'start-vsoundcard.sh',
              content:
                '# Avvio indipendente del pacchetto Virtual Soundcard (senza Dante Control Linux):\ncd packages/virtual-soundcard\nnpm install\nnpm run build\nnpm run start\n\n# Oppure con porta/host personalizzati:\nVSOUNDCARD_PORT=3001 VSOUNDCARD_HOST=127.0.0.1 npm run start\n\n# Creazione archivio distribuibile (.tar.gz + .sha256):\nnpm run pack:archive\n',
              mime: 'text/plain',
            },
            {
              key: 'pipewire',
              title: 'PipeWire Virtual Soundcard AES67 (50-aes67-vsoundcard.conf)',
              filename: '50-aes67-vsoundcard.conf',
              content: pipewireConf,
              mime: 'text/plain',
            },
            {
              key: 'daemon',
              title: 'aes67-linux-daemon / RAVENNA ALSA (daemon.conf)',
              filename: 'aes67-daemon.json',
              content: daemonJson,
              mime: 'application/json',
            },
            {
              key: 'ptp4l',
              title: 'Sincronizzazione PTPv2 IEEE 1588-2008 (ptp4l)',
              filename: 'aes67-ptp4l.cfg',
              content: ptpCommands,
              mime: 'text/plain',
            },
          ].map((block) => (
            <div
              key={block.key}
              className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg overflow-hidden"
            >
              <div className="px-4 py-2.5 border-b border-slate-200 dark:border-[#2B3340] flex items-center justify-between gap-3">
                <span className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-200">
                  {block.title}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopy(block.key, block.content)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] border border-slate-200 dark:border-[#2B3340] rounded-md"
                  >
                    {copiedKey === block.key ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    Copia
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDownload(block.filename, block.content, block.mime)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] border border-slate-200 dark:border-[#2B3340] rounded-md"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Scarica
                  </button>
                </div>
              </div>
              <pre className="p-4 text-[11.5px] font-mono leading-relaxed overflow-x-auto bg-slate-50 dark:bg-[#0D1117] text-slate-700 dark:text-slate-300">
                {block.content}
              </pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
