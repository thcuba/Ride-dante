import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  Radar,
  RefreshCw,
  Search,
  ServerCrash,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { DanteDevice } from '../types/dante';
import type { CapturedProtocolPacket } from '../utils/danteProtocol';
import {
  deriveLocalSubnetCidr,
  type DiscoveryDeviceStatus,
  type SubnetDiscoveryRecord,
  type SubnetScanResponse,
} from '../utils/subnetScanner';

interface HostInterfaceInfo {
  name: string;
  address: string;
  netmask: string;
  mac: string;
  cidr: string | null;
  family: string;
  internal: boolean;
}

interface SubnetOption {
  label: string;
  cidr: string;
  interfaceName: string;
  internal: boolean;
}

type StatusFilter = 'all' | 'online' | 'mdns_only' | 'offline';

interface SubnetDiscoveryViewProps {
  devices: DanteDevice[];
  onSyncDevice: (
    ip: string,
    port?: number,
    conmonPort?: number
  ) => Promise<{ ok: boolean; note: string }>;
  onAddPackets: (packets: CapturedProtocolPacket[]) => void;
  onNotify: (message: string, severity?: 'info' | 'warning' | 'error') => void;
  onOpenRouting?: () => void;
}

const ORIGIN_LABELS: Record<SubnetDiscoveryRecord['discoveredVia'], string> = {
  'subnet-arc': 'UDP ARC',
  avahi: 'Avahi mDNS',
  'mdns-raw': 'mDNS Raw',
};

function renderStatusCell(record: SubnetDiscoveryRecord) {
  switch (record.status) {
    case 'online':
      return (
        <div className="flex flex-col gap-0.5">
          <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            Online · ACK
          </span>
          {record.conmonOnline !== undefined && (
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {record.conmonOnline ? 'ConMon attivo' : 'ConMon non attivo'}
            </span>
          )}
        </div>
      );
    case 'mdns_only':
      return (
        <span className="inline-flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-400">
          <Wifi className="w-3.5 h-3.5 shrink-0" />
          Solo mDNS
        </span>
      );
    case 'nack':
      return (
        <span className="inline-flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-400">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          NACK
        </span>
      );
    case 'error':
      return (
        <span className="inline-flex items-center gap-1.5 font-medium text-red-700 dark:text-red-400">
          <ServerCrash className="w-3.5 h-3.5 shrink-0" />
          Errore
        </span>
      );
    case 'timeout':
    default:
      return (
        <span className="inline-flex items-center gap-1.5 font-medium text-slate-500 dark:text-slate-400">
          <WifiOff className="w-3.5 h-3.5 shrink-0" />
          Timeout
        </span>
      );
  }
}

function matchesStatusFilter(status: DiscoveryDeviceStatus, filter: StatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'online') return status === 'online';
  if (filter === 'mdns_only') return status === 'mdns_only';
  return status === 'nack' || status === 'timeout' || status === 'error';
}

function formatChannelSummary(row: SubnetDiscoveryRecord): string {
  if (row.txCount === undefined && row.rxCount === undefined) return '—';
  return `${row.txCount ?? 0} Tx / ${row.rxCount ?? 0} Rx`;
}

export function SubnetDiscoveryView({
  devices,
  onSyncDevice,
  onAddPackets,
  onNotify,
  onOpenRouting,
}: SubnetDiscoveryViewProps) {
  const [subnetOptions, setSubnetOptions] = useState<SubnetOption[]>([
    { label: 'Loopback locale (127.0.0.1/32)', cidr: '127.0.0.1/32', interfaceName: 'lo', internal: true },
  ]);
  const [cidr, setCidr] = useState('127.0.0.1/32');
  const [arcPort, setArcPort] = useState('4440');
  const [includeMdns, setIncludeMdns] = useState(true);
  const [includeUnresponsive, setIncludeUnresponsive] = useState(false);

  const [scanning, setScanning] = useState(false);
  const [syncingIp, setSyncingIp] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [lastScan, setLastScan] = useState<SubnetScanResponse | null>(null);
  const [showNotes, setShowNotes] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  // Track IPs already synced into Routing
  const syncedIps = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of devices) {
      map.set(d.primaryNet.ip, d.name);
    }
    return map;
  }, [devices]);

  // Load host network interfaces to build safe CIDR options
  useEffect(() => {
    let cancelled = false;
    fetch('/api/network/interfaces')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { interfaces?: HostInterfaceInfo[] } | null) => {
        if (cancelled || !data?.interfaces) return;
        const seen = new Set<string>();
        const options: SubnetOption[] = [];

        for (const iface of data.interfaces) {
          const derived = deriveLocalSubnetCidr(iface.address, iface.netmask);
          if (!derived || seen.has(derived)) continue;
          seen.add(derived);
          options.push({
            label: `${iface.name} · ${derived}${iface.internal ? ' (loopback)' : ''}`,
            cidr: derived,
            interfaceName: iface.name,
            internal: iface.internal,
          });
        }

        if (!seen.has('127.0.0.1/32')) {
          options.push({
            label: 'lo · 127.0.0.1/32 (loopback)',
            cidr: '127.0.0.1/32',
            interfaceName: 'lo',
            internal: true,
          });
        }

        // Prefer non-loopback LAN interfaces first
        options.sort((a, b) => Number(a.internal) - Number(b.internal));
        if (options.length > 0) {
          setSubnetOptions(options);
          setCidr(options[0].cidr);
        }
      })
      .catch(() => {
        // Keep loopback fallback silently
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const handleRunScan = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (scanning) return;

    const trimmedCidr = cidr.trim();
    if (!trimmedCidr) {
      setScanError('Inserisci una subnet CIDR valida (es. 192.168.1.0/24 o 127.0.0.1/32).');
      return;
    }

    const parsedPort = Number(arcPort);
    const safePort =
      Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535 ? parsedPort : 4440;

    setScanning(true);
    setScanError(null);

    try {
      const res = await fetch('/api/dante/subnet-scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cidr: trimmedCidr,
          port: safePort,
          conmonPort: 8700,
          timeoutMs: 220,
          includeMdns,
          includeUnresponsive,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const msg = data?.error || 'Subnet non valida o rifiutata dal server.';
        setScanError(msg);
        onNotify(msg, 'warning');
        return;
      }

      if (Array.isArray(data.packets) && data.packets.length > 0) {
        onAddPackets(data.packets as CapturedProtocolPacket[]);
      }

      const scanResponse: SubnetScanResponse = {
        cidr: data.cidr,
        scannedHosts: data.scannedHosts,
        onlineCount: data.onlineCount,
        mdnsCount: data.mdnsCount,
        durationMs: data.durationMs,
        timestamp: data.timestamp,
        results: Array.isArray(data.results) ? data.results : [],
        notes: Array.isArray(data.notes) ? data.notes : [],
      };
      setLastScan(scanResponse);
      setCidr(data.cidr);

      const summary = `Scansione ${data.cidr}: ${data.onlineCount} online, ${data.mdnsCount} solo mDNS (${data.durationMs} ms).`;
      onNotify(summary, data.onlineCount > 0 ? 'info' : 'warning');
    } catch {
      const msg = 'Backend locale /api/dante/subnet-scan non raggiungibile.';
      setScanError(msg);
      onNotify(msg, 'error');
    } finally {
      setScanning(false);
    }
  };

  const handleSyncRow = async (row: SubnetDiscoveryRecord) => {
    if (syncingIp) return;
    setSyncingIp(row.ip);
    try {
      await onSyncDevice(row.ip, row.arcPort, 8700);
    } finally {
      setSyncingIp(null);
    }
  };

  const filteredResults = useMemo(() => {
    const rows = lastScan?.results ?? [];
    const q = searchQuery.trim().toLowerCase();
    return rows.filter((row) => {
      if (!matchesStatusFilter(row.status, statusFilter)) return false;
      if (!q) return true;
      return (
        row.ip.toLowerCase().includes(q) ||
        row.deviceName.toLowerCase().includes(q) ||
        (row.model?.toLowerCase().includes(q) ?? false) ||
        (row.manufacturer?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [lastScan, searchQuery, statusFilter]);

  const filterCounts = useMemo(() => {
    const rows = lastScan?.results ?? [];
    return {
      all: rows.length,
      online: rows.filter((r) => r.status === 'online').length,
      mdns_only: rows.filter((r) => r.status === 'mdns_only').length,
      offline: rows.filter(
        (r) => r.status === 'nack' || r.status === 'timeout' || r.status === 'error'
      ).length,
    };
  }, [lastScan]);

  return (
    <div className="flex flex-col gap-4">
      {/* Control Toolbar */}
      <form
        onSubmit={handleRunScan}
        className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg p-4 flex flex-col gap-3.5"
      >
        <div className="flex flex-wrap items-end gap-3">
          {/* Host interface selector */}
          <div className="flex flex-col gap-1 min-w-[200px] flex-1 sm:flex-none sm:w-[240px]">
            <label
              htmlFor="discovery-iface-select"
              className="text-[11.5px] font-medium text-slate-600 dark:text-slate-400"
            >
              Interfaccia rilevata
            </label>
            <select
              id="discovery-iface-select"
              value={subnetOptions.some((o) => o.cidr === cidr) ? cidr : ''}
              onChange={(e) => {
                if (e.target.value) setCidr(e.target.value);
              }}
              className="h-9 px-2.5 text-[13px] rounded-md border border-slate-300 dark:border-[#303947] bg-white dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-cyan-700/50 dark:focus:ring-cyan-400/50"
            >
              {!subnetOptions.some((o) => o.cidr === cidr) && (
                <option value="">Subnet personalizzata</option>
              )}
              {subnetOptions.map((opt) => (
                <option key={opt.cidr} value={opt.cidr}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {/* Editable CIDR input */}
          <div className="flex flex-col gap-1 min-w-[165px] flex-1 sm:flex-none sm:w-[195px]">
            <label
              htmlFor="discovery-cidr-input"
              className="text-[11.5px] font-medium text-slate-600 dark:text-slate-400"
            >
              Subnet CIDR (/24 – /32)
            </label>
            <input
              id="discovery-cidr-input"
              type="text"
              value={cidr}
              onChange={(e) => setCidr(e.target.value)}
              placeholder="192.168.10.0/24"
              spellCheck={false}
              className="h-9 px-2.5 font-mono text-[13px] rounded-md border border-slate-300 dark:border-[#303947] bg-white dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-cyan-700/50 dark:focus:ring-cyan-400/50"
            />
          </div>

          {/* ARC Port input */}
          <div className="flex flex-col gap-1 w-[100px]">
            <label
              htmlFor="discovery-port-input"
              className="text-[11.5px] font-medium text-slate-600 dark:text-slate-400"
            >
              Porta ARC
            </label>
            <input
              id="discovery-port-input"
              type="number"
              min={1024}
              max={65535}
              value={arcPort}
              onChange={(e) => setArcPort(e.target.value)}
              className="h-9 px-2.5 font-mono tabular-nums text-[13px] rounded-md border border-slate-300 dark:border-[#303947] bg-white dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-cyan-700/50 dark:focus:ring-cyan-400/50"
            />
          </div>

          {/* Primary Scan Action */}
          <button
            type="submit"
            disabled={scanning}
            className="h-9 px-4 w-full sm:w-auto inline-flex items-center justify-center gap-2 text-[13px] font-medium text-white bg-cyan-800 hover:bg-cyan-900 disabled:opacity-60 disabled:cursor-not-allowed dark:bg-cyan-500 dark:text-slate-950 dark:hover:bg-cyan-400 rounded-md transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-cyan-700 dark:focus-visible:ring-cyan-400"
          >
            {scanning ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Scansione…
              </>
            ) : (
              <>
                <Radar className="w-4 h-4" />
                Scansiona Subnet
              </>
            )}
          </button>
        </div>

        {/* Options row */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-slate-100 dark:border-[#212834]">
          <div className="flex flex-wrap items-center gap-5 text-[12.5px] text-slate-700 dark:text-slate-300">
            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeMdns}
                onChange={(e) => setIncludeMdns(e.target.checked)}
                className="w-3.5 h-3.5 rounded border-slate-300 dark:border-slate-600 text-cyan-700 focus:ring-cyan-600"
              />
              Include mDNS (Avahi / 224.0.0.251)
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeUnresponsive}
                onChange={(e) => setIncludeUnresponsive(e.target.checked)}
                className="w-3.5 h-3.5 rounded border-slate-300 dark:border-slate-600 text-cyan-700 focus:ring-cyan-600"
              />
              Mostra host offline / timeout
            </label>
          </div>
          <span className="text-[11.5px] text-slate-500 dark:text-slate-400">
            Ammesse solo reti RFC1918, link-local Dante e loopback (max 254 host)
          </span>
        </div>
      </form>

      {/* Validation / Error banner */}
      {scanError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 px-4 py-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-[13px] text-red-800 dark:text-red-300"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{scanError}</span>
        </div>
      )}

      {/* Summary Strip */}
      {lastScan && (
        <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg px-4 py-3 flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-3 text-[13px]">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-slate-700 dark:text-slate-300">
              <span>
                Subnet:{' '}
                <strong className="font-mono text-slate-900 dark:text-slate-100">
                  {lastScan.cidr}
                </strong>
              </span>
              <span aria-hidden="true" className="hidden sm:inline text-slate-300 dark:text-slate-600">
                ·
              </span>
              <span>
                <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {lastScan.scannedHosts}
                </strong>{' '}
                host scansionati
              </span>
              <span aria-hidden="true" className="hidden sm:inline text-slate-300 dark:text-slate-600">
                ·
              </span>
              <span className="text-emerald-700 dark:text-emerald-400">
                <strong className="font-mono tabular-nums">{lastScan.onlineCount}</strong> online
              </span>
              <span aria-hidden="true" className="hidden sm:inline text-slate-300 dark:text-slate-600">
                ·
              </span>
              <span className="text-amber-700 dark:text-amber-400">
                <strong className="font-mono tabular-nums">{lastScan.mdnsCount}</strong> solo mDNS
              </span>
              <span aria-hidden="true" className="hidden sm:inline text-slate-300 dark:text-slate-600">
                ·
              </span>
              <span className="text-slate-500 dark:text-slate-400">
                <strong className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                  {lastScan.durationMs}
                </strong>{' '}
                ms
              </span>
            </div>

            {lastScan.notes.length > 0 && (
              <button
                type="button"
                onClick={() => setShowNotes((prev) => !prev)}
                className="inline-flex items-center gap-1 text-[12px] font-medium text-slate-600 dark:text-slate-400 hover:text-cyan-800 dark:hover:text-cyan-300"
              >
                Note scansione ({lastScan.notes.length})
                {showNotes ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            )}
          </div>

          {showNotes && lastScan.notes.length > 0 && (
            <ul className="mt-1 pt-2 border-t border-slate-100 dark:border-[#212834] space-y-1 text-[12px] text-slate-600 dark:text-slate-400 list-disc pl-5">
              {lastScan.notes.map((note, idx) => (
                <li key={idx}>{note}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Filter Bar (when scan results exist) */}
      {lastScan && lastScan.results.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filtra IP, nome dispositivo o modello…"
              className="w-full h-9 pl-8.5 pr-3 text-[12.5px] rounded-md border border-slate-300 dark:border-[#303947] bg-white dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-cyan-700/50 dark:focus:ring-cyan-400/50"
            />
          </div>

          <div
            role="group"
            aria-label="Filtra per stato"
            className="inline-flex max-w-full overflow-x-auto rounded-md border border-slate-200 dark:border-[#2B3340] bg-white dark:bg-[#161B22] p-0.5 text-[12px]"
          >
            {(
              [
                { id: 'all', label: `Tutti (${filterCounts.all})` },
                { id: 'online', label: `Online (${filterCounts.online})` },
                { id: 'mdns_only', label: `Solo mDNS (${filterCounts.mdns_only})` },
                { id: 'offline', label: `Offline (${filterCounts.offline})` },
              ] as const
            ).map((opt) => {
              const active = statusFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStatusFilter(opt.id)}
                  className={`px-2.5 py-1 rounded font-medium whitespace-nowrap transition-colors ${
                    active
                      ? 'bg-cyan-800 text-white dark:bg-cyan-500 dark:text-slate-950'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Results Area */}
      {!lastScan ? (
        <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg px-6 py-14 text-center flex flex-col items-center gap-3">
          <Radar className="w-8 h-8 text-slate-400 dark:text-slate-500" />
          <div className="max-w-md space-y-1">
            <h2 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
              Scansione subnet locale Dante
            </h2>
            <p className="text-[13px] text-slate-500 dark:text-slate-400">
              Seleziona un&apos;interfaccia LAN o inserisci un blocco CIDR (da{' '}
              <code className="font-mono text-[12px]">/24</code> a{' '}
              <code className="font-mono text-[12px]">/32</code>) per rilevare i dispositivi audio
              compatibili tramite probe UDP ARC e annunci mDNS.
            </p>
          </div>
          <button
            type="button"
            disabled={scanning}
            onClick={() => void handleRunScan()}
            className="mt-1 h-9 px-4 inline-flex items-center gap-2 text-[13px] font-medium text-white bg-cyan-800 hover:bg-cyan-900 dark:bg-cyan-500 dark:text-slate-950 dark:hover:bg-cyan-400 rounded-md transition-colors"
          >
            <Radar className="w-4 h-4" />
            Avvia prima scansione
          </button>
        </div>
      ) : lastScan.results.length === 0 ? (
        <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg px-6 py-12 text-center flex flex-col items-center gap-2">
          <WifiOff className="w-7 h-7 text-slate-400 dark:text-slate-500" />
          <h2 className="text-[14.5px] font-semibold text-slate-900 dark:text-slate-100">
            Nessun dispositivo Dante rilevato in {lastScan.cidr}
          </h2>
          <p className="text-[12.5px] text-slate-500 dark:text-slate-400 max-w-md">
            Verifica che l&apos;hardware Dante sia sulla stessa VLAN/subnet, che la porta UDP{' '}
            <span className="font-mono">{arcPort || '4440'}</span> non sia filtrata dal firewall, o
            abilita &ldquo;Mostra host offline / timeout&rdquo; per ispezionare gli host sondati.
          </p>
        </div>
      ) : filteredResults.length === 0 ? (
        <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg px-6 py-10 text-center text-[13px] text-slate-500 dark:text-slate-400">
          Nessun risultato corrisponde ai filtri correnti.
        </div>
      ) : (
        <>
          {/* Desktop Table View */}
          <div className="hidden md:block bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg overflow-x-auto">
            <table className="w-full border-collapse text-[12.5px]">
              <thead className="bg-slate-50 dark:bg-[#131820] border-b border-slate-200 dark:border-[#2B3340] text-slate-600 dark:text-slate-400 text-left">
                <tr>
                  <th className="py-2.5 px-4 font-semibold">Indirizzo IP</th>
                  <th className="py-2.5 px-3 font-semibold">Nome Dispositivo</th>
                  <th className="py-2.5 px-3 font-semibold">Stato</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Canali</th>
                  <th className="py-2.5 px-3 font-semibold">Origine</th>
                  <th className="py-2.5 px-3 font-semibold text-right">RTT</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Azioni</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#2B3340]">
                {filteredResults.map((row) => {
                  const alreadyInRouting = syncedIps.has(row.ip);
                  const isSyncing = syncingIp === row.ip;
                  const canSync = row.status === 'online' || row.status === 'mdns_only';

                  return (
                    <tr
                      key={`${row.ip}:${row.arcPort}`}
                      className="h-[52px] hover:bg-slate-50 dark:hover:bg-[#1C222B] transition-colors"
                    >
                      <td className="px-4 font-mono tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {row.ip}
                        <span className="ml-1 text-[11px] text-slate-400">:{row.arcPort}</span>
                      </td>
                      <td className="px-3">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {row.deviceName}
                        </div>
                        {(row.manufacturer || row.model) && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {[row.manufacturer, row.model].filter(Boolean).join(' · ')}
                          </div>
                        )}
                      </td>
                      <td className="px-3 whitespace-nowrap">{renderStatusCell(row)}</td>
                      <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {formatChannelSummary(row)}
                      </td>
                      <td className="px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {ORIGIN_LABELS[row.discoveredVia]}
                      </td>
                      <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {row.rttMs !== undefined ? `${row.rttMs} ms` : '—'}
                      </td>
                      <td className="px-4 text-right whitespace-nowrap">
                        {canSync ? (
                          <div className="inline-flex items-center justify-end gap-2">
                            {alreadyInRouting && (
                              <button
                                type="button"
                                onClick={onOpenRouting}
                                className="inline-flex items-center gap-1 text-[11.5px] font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
                              >
                                In Routing
                                {onOpenRouting && <ArrowRight className="w-3 h-3" />}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isSyncing}
                              onClick={() => void handleSyncRow(row)}
                              className="h-7 px-2.5 inline-flex items-center gap-1.5 text-[12px] font-medium rounded border border-slate-300 dark:border-[#303947] bg-white dark:bg-[#0D1117] text-slate-800 dark:text-slate-200 hover:border-cyan-700 hover:text-cyan-800 dark:hover:border-cyan-400 dark:hover:text-cyan-300 disabled:opacity-60 transition-colors"
                            >
                              {isSyncing ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <RefreshCw className="w-3.5 h-3.5" />
                              )}
                              {alreadyInRouting ? 'Aggiorna' : 'Sincronizza'}
                            </button>
                          </div>
                        ) : (
                          <span className="text-[11.5px] text-slate-400">{row.detail}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Card Layout */}
          <div className="flex flex-col gap-2.5 md:hidden">
            {filteredResults.map((row) => {
              const alreadyInRouting = syncedIps.has(row.ip);
              const isSyncing = syncingIp === row.ip;
              const canSync = row.status === 'online' || row.status === 'mdns_only';

              return (
                <article
                  key={`${row.ip}:${row.arcPort}`}
                  className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg p-3.5 flex flex-col gap-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-[14px] text-slate-900 dark:text-slate-100 truncate">
                        {row.deviceName}
                      </div>
                      <div className="font-mono tabular-nums text-[12px] text-slate-500 dark:text-slate-400">
                        {row.ip}:{row.arcPort}
                      </div>
                    </div>
                    <div className="shrink-0 text-[12px]">{renderStatusCell(row)}</div>
                  </div>

                  {(row.manufacturer || row.model) && (
                    <div className="text-[12px] text-slate-500 dark:text-slate-400">
                      {[row.manufacturer, row.model].filter(Boolean).join(' · ')}
                    </div>
                  )}

                  <dl className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-100 dark:border-[#212834] text-[12px]">
                    <div>
                      <dt className="text-slate-500 dark:text-slate-400 text-[11px]">Canali</dt>
                      <dd className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                        {formatChannelSummary(row)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500 dark:text-slate-400 text-[11px]">Origine</dt>
                      <dd className="text-slate-800 dark:text-slate-200">
                        {ORIGIN_LABELS[row.discoveredVia]}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500 dark:text-slate-400 text-[11px]">RTT</dt>
                      <dd className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                        {row.rttMs !== undefined ? `${row.rttMs} ms` : '—'}
                      </dd>
                    </div>
                  </dl>

                  {canSync ? (
                    <div className="flex items-center justify-between gap-2 pt-1">
                      {alreadyInRouting ? (
                        <button
                          type="button"
                          onClick={onOpenRouting}
                          className="inline-flex items-center gap-1 text-[12px] font-medium text-emerald-700 dark:text-emerald-400"
                        >
                          In Routing
                          {onOpenRouting && <ArrowRight className="w-3.5 h-3.5" />}
                        </button>
                      ) : (
                        <span className="text-[11.5px] text-slate-400 truncate">{row.detail}</span>
                      )}
                      <button
                        type="button"
                        disabled={isSyncing}
                        onClick={() => void handleSyncRow(row)}
                        className="h-8 px-3 inline-flex items-center gap-1.5 text-[12.5px] font-medium rounded-md border border-slate-300 dark:border-[#303947] bg-white dark:bg-[#0D1117] text-slate-800 dark:text-slate-200 disabled:opacity-60 shrink-0"
                      >
                        {isSyncing ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" />
                        )}
                        {alreadyInRouting ? 'Aggiorna' : 'Sincronizza'}
                      </button>
                    </div>
                  ) : (
                    <div className="text-[11.5px] text-slate-400">{row.detail}</div>
                  )}
                </article>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
