import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  Lock,
  Minus,
  Plus,
  Radar,
  Search,
  SlidersHorizontal,
  Volume2,
  X,
} from 'lucide-react';
import type {
  CrosspointSyncState,
  DanteDevice,
  ResolvedSubscription,
} from '../types/dante';
import {
  classifySignalDot,
  computeDiagonalPatchTargets,
  findMulticastFlowForChannel,
  type SignalDotLevel,
} from '../utils/danteEngine';

interface RoutingMatrixProps {
  devices: DanteDevice[];
  resolvedSubscriptions: ResolvedSubscription[];
  routeStates?: Record<string, CrosspointSyncState>;
  onToggleRoute: (
    txDevice: DanteDevice,
    txChannelId: number,
    rxDevice: DanteDevice,
    rxChannelId: number,
    diagonalMode: boolean
  ) => void;
  onOpenDeviceView: (
    deviceId: string,
    initialSubTab?: 'receive' | 'transmit' | 'status' | 'config' | 'network' | 'aes67'
  ) => void;
  onClearAllDeviceRx: (rxDeviceId: string) => void;
  onDiscoverLan?: () => void;
  discoveringLan?: boolean;
  onOpenDiscovery?: () => void;
  onOpenLinuxHost?: () => void;
  onOpenAddDevice?: () => void;
}

type MatrixFilter = 'all' | 'connected' | 'multicast' | 'issues';

interface HoveredCell {
  txDevice: DanteDevice;
  txChannelId: number;
  txLabel: string;
  txSignalDb?: number;
  rxDevice: DanteDevice;
  rxChannelId: number;
  rxLabel: string;
  rxSignalDb?: number;
}

const SIGNAL_DOT_CLASSES: Record<SignalDotLevel, string> = {
  clip: 'bg-red-600',
  hot: 'bg-amber-500',
  signal: 'bg-emerald-500',
  idle: 'bg-teal-600/80 dark:bg-teal-400/70',
  off: 'bg-slate-300 dark:bg-slate-700',
};

export function RoutingMatrix({
  devices,
  resolvedSubscriptions,
  routeStates = {},
  onToggleRoute,
  onOpenDeviceView,
  onClearAllDeviceRx,
  onDiscoverLan,
  discoveringLan = false,
  onOpenDiscovery,
  onOpenLinuxHost,
  onOpenAddDevice,
}: RoutingMatrixProps) {
  const [expandedTx, setExpandedTx] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(devices.slice(0, 4).map((d) => [d.id, true]))
  );
  const [expandedRx, setExpandedRx] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(devices.slice(0, 4).map((d) => [d.id, true]))
  );
  const seenDeviceIdsRef = useRef<Set<string>>(new Set(devices.map((d) => d.id)));

  const [txQuery, setTxQuery] = useState('');
  const [rxQuery, setRxQuery] = useState('');
  const [matrixFilter, setMatrixFilter] = useState<MatrixFilter>('all');
  const [diagonalMode, setDiagonalMode] = useState(false);
  const [shiftHeld, setShiftHeld] = useState(false);
  const [showSignals, setShowSignals] = useState(true);
  const [hoveredTxKey, setHoveredTxKey] = useState<string | null>(null);
  const [hoveredRxKey, setHoveredRxKey] = useState<string | null>(null);
  const [hoveredCell, setHoveredCell] = useState<HoveredCell | null>(null);
  const txFilterRef = useRef<HTMLInputElement>(null);

  // Auto-expand newly discovered/added devices while preserving explicit user collapse toggles
  useEffect(() => {
    const newIds: string[] = [];
    for (const dev of devices) {
      if (!seenDeviceIdsRef.current.has(dev.id)) {
        seenDeviceIdsRef.current.add(dev.id);
        newIds.push(dev.id);
      }
    }
    if (newIds.length === 0) return;

    setExpandedTx((prev) => {
      const next = { ...prev };
      let expandedCount = Object.values(next).filter(Boolean).length;
      for (const id of newIds) {
        if (devices.length <= 6 || expandedCount < 4) {
          next[id] = true;
          expandedCount += 1;
        }
      }
      return next;
    });
    setExpandedRx((prev) => {
      const next = { ...prev };
      let expandedCount = Object.values(next).filter(Boolean).length;
      for (const id of newIds) {
        if (devices.length <= 6 || expandedCount < 4) {
          next[id] = true;
          expandedCount += 1;
        }
      }
      return next;
    });
  }, [devices]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') setShiftHeld(true);
      if (e.key !== '/') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      txFilterRef.current?.focus();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') setShiftHeld(false);
    };
    const onBlur = () => setShiftHeld(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  const effectiveDiagonal = diagonalMode || shiftHeld;

  const txDevices = useMemo(() => {
    const q = txQuery.trim().toLowerCase();
    return devices
      .filter((d) => d.txChannels.length > 0)
      .filter((d) => {
        if (!q) return true;
        return (
          d.name.toLowerCase().includes(q) ||
          d.txChannels.some((c) => c.label.toLowerCase().includes(q))
        );
      });
  }, [devices, txQuery]);

  const rxDevices = useMemo(() => {
    const q = rxQuery.trim().toLowerCase();
    return devices
      .filter((d) => d.rxChannels.length > 0)
      .filter((d) => {
        if (!q) return true;
        return (
          d.name.toLowerCase().includes(q) ||
          d.rxChannels.some((c) => c.label.toLowerCase().includes(q))
        );
      });
  }, [devices, rxQuery]);

  // Fast lookup map: `${rxDeviceId}:${rxChannelId}:${txDeviceName}:${txChannelLabel}` -> ResolvedSubscription
  const subLookup = useMemo(() => {
    const map = new Map<string, ResolvedSubscription>();
    for (const r of resolvedSubscriptions) {
      map.set(`${r.rxDeviceId}:${r.rxChannelId}:${r.txDeviceName}:${r.txChannelLabel}`, r);
    }
    return map;
  }, [resolvedSubscriptions]);

  // Track which Tx channels are currently feeding at least one active Rx route
  const activeTxKeys = useMemo(() => {
    const set = new Set<string>();
    for (const r of resolvedSubscriptions) {
      if (r.txDeviceId && r.txChannelId !== undefined) {
        set.add(`${r.txDeviceId}:${r.txChannelId}`);
      }
    }
    return set;
  }, [resolvedSubscriptions]);

  // Summary map per device pair for collapsed intersections
  const pairSummary = useMemo(() => {
    const map = new Map<string, { total: number; multicast: number; issues: number }>();
    for (const r of resolvedSubscriptions) {
      const txDev = devices.find((d) => d.name === r.txDeviceName);
      if (!txDev) continue;
      const key = `${r.rxDeviceId}::${txDev.id}`;
      const curr = map.get(key) ?? { total: 0, multicast: 0, issues: 0 };
      curr.total += 1;
      if (r.status === 'multicast') curr.multicast += 1;
      if (
        r.status === 'sample_rate_mismatch' ||
        r.status === 'unresolved' ||
        r.status === 'flow_limit_exceeded'
      ) {
        curr.issues += 1;
      }
      map.set(key, curr);
    }
    return map;
  }, [resolvedSubscriptions, devices]);

  const unresolvedSubscriptions = useMemo(
    () =>
      resolvedSubscriptions.filter(
        (r) =>
          r.status === 'unresolved' ||
          r.status === 'sample_rate_mismatch' ||
          r.status === 'flow_limit_exceeded'
      ),
    [resolvedSubscriptions]
  );

  // Preview set of diagonal crosspoint keys when hovering with Patch Diagonale or Shift
  const diagonalPreviewSet = useMemo(() => {
    const set = new Set<string>();
    if (!hoveredCell || !effectiveDiagonal) return set;
    const pairs = computeDiagonalPatchTargets(
      hoveredCell.txDevice,
      hoveredCell.txChannelId,
      hoveredCell.rxDevice,
      hoveredCell.rxChannelId,
      true,
      4
    );
    for (const pair of pairs) {
      set.add(
        `${hoveredCell.rxDevice.id}:${pair.rxChannelId}:${hoveredCell.txDevice.id}:${pair.txChannelId}`
      );
    }
    return set;
  }, [hoveredCell, effectiveDiagonal]);

  const expandAll = () => {
    setExpandedTx(Object.fromEntries(devices.map((d) => [d.id, true])));
    setExpandedRx(Object.fromEntries(devices.map((d) => [d.id, true])));
  };

  const collapseAll = () => {
    setExpandedTx({});
    setExpandedRx({});
  };

  const toggleTxDev = (id: string) => {
    setExpandedTx((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleRxDev = (id: string) => {
    setExpandedRx((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const txColumns = useMemo(() => {
    const cols: Array<
      | { kind: 'device'; device: DanteDevice; key: string }
      | {
          kind: 'channel';
          device: DanteDevice;
          channelId: number;
          label: string;
          signalDb?: number;
          isMulticast: boolean;
          isActive: boolean;
          key: string;
        }
    > = [];
    for (const dev of txDevices) {
      const isExpanded = Boolean(expandedTx[dev.id]);
      if (!isExpanded) {
        cols.push({ kind: 'device', device: dev, key: `txd:${dev.id}` });
      } else {
        const q = txQuery.trim().toLowerCase();
        const visibleChs =
          q && !dev.name.toLowerCase().includes(q)
            ? dev.txChannels.filter((c) => c.label.toLowerCase().includes(q))
            : dev.txChannels;
        visibleChs.forEach((ch, idx) => {
          cols.push({
            kind: 'channel',
            device: dev,
            channelId: ch.id,
            label: ch.label,
            signalDb: ch.signalDb,
            isMulticast: Boolean(findMulticastFlowForChannel(dev, ch.id)),
            isActive: activeTxKeys.has(`${dev.id}:${ch.id}`),
            key: `txc:${dev.id}:${ch.id}:${idx}`,
          });
        });
      }
    }
    return cols;
  }, [txDevices, expandedTx, txQuery, activeTxKeys]);

  const cellMatchesFilter = (sub: ResolvedSubscription | undefined): boolean => {
    if (matrixFilter === 'all') return true;
    if (!sub) return false;
    if (matrixFilter === 'connected') return sub.status === 'connected';
    if (matrixFilter === 'multicast') return sub.status === 'multicast';
    if (matrixFilter === 'issues') {
      return (
        sub.status === 'unresolved' ||
        sub.status === 'sample_rate_mismatch' ||
        sub.status === 'flow_limit_exceeded'
      );
    }
    return true;
  };

  // Resolved status for the currently hovered crosspoint readout strip
  const hoveredResolved = hoveredCell
    ? subLookup.get(
        `${hoveredCell.rxDevice.id}:${hoveredCell.rxChannelId}:${hoveredCell.txDevice.name}:${hoveredCell.txLabel}`
      )
    : undefined;
  const hoveredSyncState = hoveredCell
    ? routeStates[`${hoveredCell.rxDevice.id}:${hoveredCell.rxChannelId}`]
    : undefined;

  if (devices.length === 0) {
    return (
      <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg px-6 py-16 flex flex-col items-center justify-center text-center">
        <div className="w-11 h-11 rounded-lg bg-slate-100 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] flex items-center justify-center mb-4">
          <Radar className="w-5 h-5 text-cyan-700 dark:text-cyan-400" />
        </div>
        <h2 className="text-[16px] font-semibold text-slate-900 dark:text-slate-100 tracking-tight">
          Nessun dispositivo Dante rilevato
        </h2>
        <p className="mt-1.5 max-w-md text-[13px] text-slate-600 dark:text-slate-400 leading-relaxed">
          Avvia una scansione mDNS / ARC sulla rete locale oppure aggiungi manualmente i nodi audio
          per popolare la matrice di routing TX/RX.
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
          {onOpenDiscovery && (
            <button
              type="button"
              onClick={onOpenDiscovery}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-[12px] font-medium bg-cyan-800 hover:bg-cyan-900 dark:bg-cyan-500 dark:text-slate-950 dark:hover:bg-cyan-400 text-white transition-colors cursor-pointer"
            >
              <Radar className="w-3.5 h-3.5" />
              Subnet Discovery
            </button>
          )}
          {onDiscoverLan && (
            <button
              type="button"
              onClick={onDiscoverLan}
              disabled={discoveringLan}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-[12px] font-medium bg-white dark:bg-[#0D1117] hover:bg-slate-50 dark:hover:bg-[#1C2128] text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-[#2B3340] transition-colors cursor-pointer disabled:opacity-60"
            >
              <Radar className={`w-3.5 h-3.5 ${discoveringLan ? 'animate-spin' : ''}`} />
              {discoveringLan ? 'Scansione LAN…' : 'Scansiona Rete Dante'}
            </button>
          )}
          {onOpenLinuxHost && (
            <button
              type="button"
              onClick={onOpenLinuxHost}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-[12px] font-medium bg-white dark:bg-[#0D1117] hover:bg-slate-50 dark:hover:bg-[#1C2128] text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-[#2B3340] transition-colors cursor-pointer"
            >
              Linux Host
            </button>
          )}
          {onOpenAddDevice && (
            <button
              type="button"
              onClick={onOpenAddDevice}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-[12px] font-medium bg-white dark:bg-[#0D1117] hover:bg-slate-50 dark:hover:bg-[#1C2128] text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-[#2B3340] transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Aggiungi Nodo
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Contextual Matrix Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 sm:flex-none min-w-[140px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={txFilterRef}
              type="text"
              value={txQuery}
              onChange={(e) => setTxQuery(e.target.value)}
              placeholder="Filtra Tx (nome/canale)…"
              aria-label="Filtra Trasmettitori"
              className="pl-8 pr-7 py-1.5 w-full sm:w-52 text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-700/40"
            />
            {txQuery && (
              <button
                type="button"
                onClick={() => setTxQuery('')}
                aria-label="Svuota filtro Trasmettitori"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <div className="relative flex-1 sm:flex-none min-w-[140px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={rxQuery}
              onChange={(e) => setRxQuery(e.target.value)}
              placeholder="Filtra Rx (nome/canale)…"
              aria-label="Filtra Ricevitori"
              className="pl-8 pr-7 py-1.5 w-full sm:w-52 text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-700/40"
            />
            {rxQuery && (
              <button
                type="button"
                onClick={() => setRxQuery('')}
                aria-label="Svuota filtro Ricevitori"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div
            role="group"
            aria-label="Filtro stato incroci"
            className="flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md overflow-x-auto max-w-full"
          >
            {(
              [
                { id: 'all', label: 'Tutti' },
                { id: 'connected', label: 'Connessi' },
                { id: 'multicast', label: 'Multicast' },
                { id: 'issues', label: `Avvisi (${unresolvedSubscriptions.length})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setMatrixFilter(opt.id)}
                className={`px-2.5 py-1 text-[12px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  matrixFilter === opt.id
                    ? 'bg-white dark:bg-[#1C222B] text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowSignals((v) => !v)}
            aria-pressed={showSignals}
            title="Mostra indicatori di presenza segnale audio (dBFS reali quando disponibili)"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              showSignals
                ? 'bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                : 'bg-white dark:bg-[#0D1117] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#2B3340] hover:bg-slate-50 dark:hover:bg-[#1C222B]'
            }`}
          >
            <Volume2 className="w-3.5 h-3.5" />
            Livelli
          </button>
          <button
            type="button"
            onClick={() => setDiagonalMode((v) => !v)}
            aria-pressed={diagonalMode}
            title="Connette o rimuove fino a 4 canali consecutivi in diagonale (o tieni premuto Shift)"
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              effectiveDiagonal
                ? 'bg-cyan-800 text-white border-cyan-800 dark:bg-cyan-500 dark:text-slate-950 dark:border-cyan-500'
                : 'bg-white dark:bg-[#0D1117] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#2B3340] hover:bg-slate-50 dark:hover:bg-[#1C222B]'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Patch Diagonale
          </button>
          <button
            type="button"
            onClick={expandAll}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md hover:bg-slate-50 dark:hover:bg-[#1C222B] whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            Espandi
          </button>
          <button
            type="button"
            onClick={collapseAll}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md hover:bg-slate-50 dark:hover:bg-[#1C222B] whitespace-nowrap shrink-0"
          >
            <Minus className="w-3.5 h-3.5" />
            Comprimi
          </button>
        </div>
      </div>

      {/* Warning banner for unresolved or mismatched subscriptions */}
      {unresolvedSubscriptions.length > 0 && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/70 rounded-lg text-[12px] text-amber-900 dark:text-amber-200"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700 dark:text-amber-400" />
            <span className="font-medium">
              {unresolvedSubscriptions.length}{' '}
              {unresolvedSubscriptions.length === 1
                ? 'sottoscrizione richiede attenzione'
                : 'sottoscrizioni richiedono attenzione'}
              :
            </span>
            <span className="font-mono text-[11px] truncate">
              {unresolvedSubscriptions[0].detail}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onOpenDeviceView(unresolvedSubscriptions[0].rxDeviceId, 'receive')}
            className="font-medium text-amber-900 dark:text-amber-200 underline underline-offset-2 hover:text-amber-700 whitespace-nowrap shrink-0"
          >
            Apri dispositivo
          </button>
        </div>
      )}

      {/* Main Crosspoint Matrix Table */}
      <div
        className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg overflow-auto max-h-[calc(100vh-340px)]"
        onMouseLeave={() => {
          setHoveredTxKey(null);
          setHoveredRxKey(null);
          setHoveredCell(null);
        }}
      >
        <table className="border-collapse text-[12px] min-w-max">
          <thead className="sticky top-0 z-20 bg-slate-50 dark:bg-[#131820]">
            {/* Row 1: Dante Transmitters group header */}
            <tr>
              <th
                rowSpan={2}
                className="sticky left-0 z-30 bg-slate-50 dark:bg-[#131820] border-b border-r border-slate-200 dark:border-[#2B3340] p-2.5 sm:p-3 text-left align-bottom min-w-[168px] sm:min-w-[235px]"
              >
                <div className="text-[11px] font-semibold tracking-tight text-slate-500 dark:text-slate-400">
                  Ricevitori (Rx) ↓ / Trasmettitori (Tx) →
                </div>
                <div className="mt-1 text-[10.5px] sm:text-[11px] text-slate-400 dark:text-slate-500 font-normal">
                  Clicca su un incrocio per connettere o rimuovere
                </div>
              </th>
              {txDevices.map((dev) => {
                const isExp = Boolean(expandedTx[dev.id]);
                const q = txQuery.trim().toLowerCase();
                const colSpan = !isExp
                  ? 1
                  : q && !dev.name.toLowerCase().includes(q)
                    ? Math.max(
                        1,
                        dev.txChannels.filter((c) => c.label.toLowerCase().includes(q)).length
                      )
                    : dev.txChannels.length;
                return (
                  <th
                    key={`txh:${dev.id}`}
                    colSpan={colSpan}
                    className="border-b border-r border-slate-200 dark:border-[#2B3340] px-1.5 py-2 text-left font-semibold bg-slate-100/80 dark:bg-[#1C222B] text-slate-800 dark:text-slate-100"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <button
                        type="button"
                        onClick={() => toggleTxDev(dev.id)}
                        aria-expanded={isExp}
                        aria-label={`${isExp ? 'Comprimi' : 'Espandi'} trasmettitore ${dev.name}`}
                        className="inline-flex items-center justify-center gap-1 text-[11px] font-semibold hover:text-cyan-800 dark:hover:text-cyan-300 truncate max-w-[160px]"
                      >
                        {isExp ? (
                          <ChevronDown className="w-3.5 h-3.5 shrink-0 text-slate-500" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5 shrink-0 text-slate-500" />
                        )}
                        {isExp && <span className="truncate">{dev.name}</span>}
                      </button>
                      {isExp && (
                        <button
                          type="button"
                          onClick={() => onOpenDeviceView(dev.id, 'transmit')}
                          title={`Apri Device View per ${dev.name}`}
                          aria-label={`Apri Device View per ${dev.name}`}
                          className="text-[10px] font-normal text-cyan-800 dark:text-cyan-300 hover:underline px-1 shrink-0"
                        >
                          Config
                        </button>
                      )}
                    </div>
                  </th>
                );
              })}
            </tr>

            {/* Row 2: Individual rotated Tx channel labels */}
            <tr>
              {txColumns.map((col) => {
                const isHoveredCol = hoveredTxKey === col.key;
                if (col.kind === 'device') {
                  return (
                    <th
                      key={col.key}
                      onMouseEnter={() => {
                        setHoveredTxKey(col.key);
                        setHoveredCell(null);
                      }}
                      className={`border-b border-r border-slate-200 dark:border-[#2B3340] w-[36px] h-[126px] p-0 align-bottom transition-colors ${
                        isHoveredCol
                          ? 'bg-cyan-50 dark:bg-cyan-950/40'
                          : 'bg-slate-50 dark:bg-[#131820]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => toggleTxDev(col.device.id)}
                        title={`Espandi ${col.device.name} (${col.device.txChannels.length} canali Tx)`}
                        className="w-full h-full flex flex-col items-center justify-end pb-1.5 gap-1 hover:text-cyan-800 dark:hover:text-cyan-300"
                      >
                        <span className="matrix-col-header font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap max-h-[96px] overflow-hidden text-ellipsis">
                          {col.device.name}
                        </span>
                        <span className="font-mono text-[9px] text-slate-400 tabular-nums">
                          {col.device.txChannels.length}ch
                        </span>
                      </button>
                    </th>
                  );
                }

                const txDotLevel = classifySignalDot(col.signalDb, col.isActive);
                return (
                  <th
                    key={col.key}
                    onMouseEnter={() => {
                      setHoveredTxKey(col.key);
                      setHoveredCell(null);
                    }}
                    className={`border-b border-r border-slate-200 dark:border-[#2B3340] w-[28px] h-[126px] p-0 align-bottom transition-colors ${
                      isHoveredCol
                        ? 'bg-cyan-50 dark:bg-cyan-950/40'
                        : col.isMulticast
                          ? 'bg-sky-50/70 dark:bg-sky-950/25'
                          : 'bg-white dark:bg-[#161B22]'
                    }`}
                  >
                    <div
                      title={`${col.device.name} · Ch ${col.channelId}: ${col.label}${col.isMulticast ? ' (Multicast)' : ''}${col.signalDb !== undefined ? ` · ${col.signalDb.toFixed(1)} dBFS` : ''}`}
                      className="w-full h-full flex flex-col items-center justify-end pb-1.5 gap-1"
                    >
                      <span className="matrix-col-header font-mono text-[11px] font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap max-h-[84px] overflow-hidden text-ellipsis">
                        {col.label}
                      </span>
                      {showSignals && (
                        <span
                          aria-hidden="true"
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${SIGNAL_DOT_CLASSES[txDotLevel]}`}
                        />
                      )}
                      <span className="font-mono text-[9px] text-slate-400 tabular-nums">
                        {col.isMulticast ? 'M' : String(col.channelId).padStart(2, '0')}
                      </span>
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody>
            {rxDevices.map((rxDev) => {
              const isRxExpanded = Boolean(expandedRx[rxDev.id]);
              const qRx = rxQuery.trim().toLowerCase();
              const rxRows = !isRxExpanded
                ? []
                : qRx && !rxDev.name.toLowerCase().includes(qRx)
                  ? rxDev.rxChannels.filter((c) => c.label.toLowerCase().includes(qRx))
                  : rxDev.rxChannels;
              const rxDevSubCount = rxDev.subscriptions.length;

              return (
                <FragmentRows
                  key={`rxg:${rxDev.id}`}
                  rxDev={rxDev}
                  isRxExpanded={isRxExpanded}
                  rxDevSubCount={rxDevSubCount}
                  rxRows={rxRows}
                  txColumns={txColumns}
                  hoveredTxKey={hoveredTxKey}
                  hoveredRxKey={hoveredRxKey}
                  setHoveredTxKey={setHoveredTxKey}
                  setHoveredRxKey={setHoveredRxKey}
                  setHoveredCell={setHoveredCell}
                  toggleRxDev={toggleRxDev}
                  onOpenDeviceView={onOpenDeviceView}
                  onClearAllDeviceRx={onClearAllDeviceRx}
                  onToggleRoute={onToggleRoute}
                  subLookup={subLookup}
                  routeStates={routeStates}
                  pairSummary={pairSummary}
                  diagonalPreviewSet={diagonalPreviewSet}
                  effectiveDiagonal={effectiveDiagonal}
                  showSignals={showSignals}
                  cellMatchesFilter={cellMatchesFilter}
                />
              );
            })}
          </tbody>
        </table>

        {txDevices.length === 0 || rxDevices.length === 0 ? (
          <div className="p-10 text-center text-[13px] text-slate-500 dark:text-slate-400">
            Nessun dispositivo corrisponde al filtro corrente. Prova a rimuovere il testo di ricerca.
          </div>
        ) : null}
      </div>

      {/* Live Crosshair Status Readout Strip */}
      <div
        aria-live="polite"
        className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-md border border-slate-200 dark:border-[#2B3340] bg-white dark:bg-[#161B22] text-[12px] min-h-[36px]"
      >
        {hoveredCell ? (
          <>
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="font-mono text-slate-900 dark:text-slate-100 font-medium truncate">
                {hoveredCell.txLabel}
                <span className="text-slate-400 font-normal">@{hoveredCell.txDevice.name}</span>
              </span>
              <ArrowRight className="w-3.5 h-3.5 text-cyan-700 dark:text-cyan-400 shrink-0" />
              <span className="font-mono text-slate-900 dark:text-slate-100 font-medium truncate">
                {hoveredCell.rxLabel}
                <span className="text-slate-400 font-normal">@{hoveredCell.rxDevice.name}</span>
              </span>
              <span className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                {hoveredCell.txDevice.sampleRate / 1000} kHz →{' '}
                {hoveredCell.rxDevice.sampleRate / 1000} kHz
              </span>
              {hoveredCell.txDevice.sampleRate !== hoveredCell.rxDevice.sampleRate && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Mismatch
                </span>
              )}
              {(hoveredCell.txSignalDb !== undefined || hoveredCell.rxSignalDb !== undefined) && (
                <span className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                  (
                  {hoveredCell.txSignalDb !== undefined
                    ? `Tx ${hoveredCell.txSignalDb.toFixed(1)}`
                    : ''}
                  {hoveredCell.txSignalDb !== undefined && hoveredCell.rxSignalDb !== undefined
                    ? ' / '
                    : ''}
                  {hoveredCell.rxSignalDb !== undefined
                    ? `Rx ${hoveredCell.rxSignalDb.toFixed(1)}`
                    : ''}{' '}
                  dBFS)
                </span>
              )}
            </div>
            <span className="text-[11.5px] font-medium text-slate-600 dark:text-slate-300 shrink-0">
              {hoveredCell.txDevice.id === hoveredCell.rxDevice.id
                ? 'Stesso dispositivo (loopback interno disabilitato)'
                : hoveredCell.rxDevice.security.locked
                  ? 'Ricevitore bloccato (Device Lock)'
                  : hoveredSyncState?.status === 'pending'
                    ? 'Invio pacchetto UDP ARC…'
                    : hoveredSyncState &&
                        (hoveredSyncState.status === 'nack' ||
                          hoveredSyncState.status === 'timeout' ||
                          hoveredSyncState.status === 'error')
                      ? hoveredSyncState.detail
                      : hoveredResolved
                        ? `${hoveredResolved.detail} · Clicca per scollegare`
                        : effectiveDiagonal
                          ? `Anteprima diagonale (${diagonalPreviewSet.size} ch) · Clicca per connettere`
                          : 'Clicca per connettere · Shift+Click per diagonale'}
            </span>
          </>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 w-full text-slate-500 dark:text-slate-400">
            <span>
              Passa il mouse su un incrocio per ispezionare sorgente, destinazione, sample rate e
              stato UDP.
            </span>
            <span className="font-mono text-[11px] tabular-nums">
              {devices.length} {devices.length === 1 ? 'dispositivo' : 'dispositivi'} ·{' '}
              {resolvedSubscriptions.length}{' '}
              {resolvedSubscriptions.length === 1 ? 'connessione attiva' : 'connessioni attive'}
            </span>
          </div>
        )}
      </div>

      {/* Unboxed Matrix Legend */}
      <div className="flex flex-wrap items-center justify-between gap-4 px-1 text-[12px] text-slate-600 dark:text-slate-400">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-4 inline-flex items-center justify-center rounded-sm bg-emerald-700 text-white">
              <Check className="w-3 h-3" strokeWidth={2.5} />
            </span>
            Unicast connesso
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-4 inline-flex items-center justify-center rounded-sm bg-sky-700 text-white font-mono text-[10px] font-semibold">
              M
            </span>
            Multicast attivo
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-4 inline-flex items-center justify-center rounded-sm bg-amber-600 text-white">
              <AlertTriangle className="w-3 h-3" />
            </span>
            Mismatch / Timeout / Irrisolto
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-4 inline-flex items-center justify-center rounded-sm bg-red-700 text-white">
              <X className="w-3 h-3" strokeWidth={2.5} />
            </span>
            Errore / Limite flussi
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-slate-500" />
            Bloccato
          </span>
        </div>
        <span className="text-[11px] font-mono tabular-nums text-slate-500">
          {effectiveDiagonal
            ? 'Patch Diagonale attivo: 1 click collega/rimuove fino a 4 canali consecutivi'
            : 'Suggerimento: premi "/" per filtrare Tx · Shift+Click per Patch Diagonale'}
        </span>
      </div>
    </div>
  );
}

interface FragmentRowsProps {
  rxDev: DanteDevice;
  isRxExpanded: boolean;
  rxDevSubCount: number;
  rxRows: DanteDevice['rxChannels'];
  txColumns: Array<
    | { kind: 'device'; device: DanteDevice; key: string }
    | {
        kind: 'channel';
        device: DanteDevice;
        channelId: number;
        label: string;
        signalDb?: number;
        isMulticast: boolean;
        isActive: boolean;
        key: string;
      }
  >;
  hoveredTxKey: string | null;
  hoveredRxKey: string | null;
  setHoveredTxKey: (k: string | null) => void;
  setHoveredRxKey: (k: string | null) => void;
  setHoveredCell: (cell: HoveredCell | null) => void;
  toggleRxDev: (id: string) => void;
  onOpenDeviceView: RoutingMatrixProps['onOpenDeviceView'];
  onClearAllDeviceRx: RoutingMatrixProps['onClearAllDeviceRx'];
  onToggleRoute: RoutingMatrixProps['onToggleRoute'];
  subLookup: Map<string, ResolvedSubscription>;
  routeStates: Record<string, CrosspointSyncState>;
  pairSummary: Map<string, { total: number; multicast: number; issues: number }>;
  diagonalPreviewSet: Set<string>;
  effectiveDiagonal: boolean;
  showSignals: boolean;
  cellMatchesFilter: (sub: ResolvedSubscription | undefined) => boolean;
}

function FragmentRows({
  rxDev,
  isRxExpanded,
  rxDevSubCount,
  rxRows,
  txColumns,
  hoveredTxKey,
  hoveredRxKey,
  setHoveredTxKey,
  setHoveredRxKey,
  setHoveredCell,
  toggleRxDev,
  onOpenDeviceView,
  onClearAllDeviceRx,
  onToggleRoute,
  subLookup,
  routeStates,
  pairSummary,
  diagonalPreviewSet,
  effectiveDiagonal,
  showSignals,
  cellMatchesFilter,
}: FragmentRowsProps) {
  const [confirmClear, setConfirmClear] = useState(false);

  return (
    <>
      {/* Receiver Device Header Row */}
      <tr className="bg-slate-100/75 dark:bg-[#1C222B]">
        <th
          scope="row"
          className="sticky left-0 z-10 bg-slate-100 dark:bg-[#1C222B] border-b border-r border-slate-200 dark:border-[#2B3340] px-2.5 py-1.5 text-left"
        >
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => toggleRxDev(rxDev.id)}
              aria-expanded={isRxExpanded}
              aria-label={`${isRxExpanded ? 'Comprimi' : 'Espandi'} ricevitore ${rxDev.name}`}
              className="inline-flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100 hover:text-cyan-800 dark:hover:text-cyan-300 truncate"
            >
              {isRxExpanded ? (
                <ChevronDown className="w-3.5 h-3.5 shrink-0 text-slate-500" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 shrink-0 text-slate-500" />
              )}
              <span className="truncate">{rxDev.name}</span>
              {rxDev.security.locked && (
                <Lock className="w-3 h-3 shrink-0 text-slate-500" aria-label="Bloccato" />
              )}
            </button>
            <div className="flex items-center gap-2 shrink-0">
              <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                {rxDevSubCount}/{rxDev.rxChannels.length}
              </span>
              {isRxExpanded &&
                rxDevSubCount > 0 &&
                !rxDev.security.locked &&
                (confirmClear ? (
                  <button
                    type="button"
                    onClick={() => {
                      onClearAllDeviceRx(rxDev.id);
                      setConfirmClear(false);
                    }}
                    aria-label={`Conferma scollegamento Rx su ${rxDev.name}`}
                    className="text-[10.5px] font-semibold text-red-700 dark:text-red-400 hover:underline"
                  >
                    Conferma
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    title={`Scollega tutti i canali Rx di ${rxDev.name}`}
                    aria-label={`Scollega tutti i canali Rx di ${rxDev.name}`}
                    className="text-[10.5px] font-medium text-slate-500 hover:text-red-700 dark:hover:text-red-400"
                  >
                    Pulisci
                  </button>
                ))}
              <button
                type="button"
                onClick={() => onOpenDeviceView(rxDev.id, 'receive')}
                aria-label={`Configura ${rxDev.name}`}
                className="text-[11px] font-medium text-cyan-800 dark:text-cyan-300 hover:underline"
              >
                Info
              </button>
            </div>
          </div>
        </th>

        {txColumns.map((col) => {
          const summary = pairSummary.get(`${rxDev.id}::${col.device.id}`);
          const hasAny = summary && summary.total > 0;
          const isHoverCol = hoveredTxKey === col.key;
          return (
            <td
              key={`rxh:${rxDev.id}:${col.key}`}
              onMouseEnter={() => {
                setHoveredTxKey(col.key);
                setHoveredRxKey(`rxd:${rxDev.id}`);
                setHoveredCell(null);
              }}
              className={`border-b border-r border-slate-200 dark:border-[#2B3340] h-[28px] text-center font-mono text-[10px] tabular-nums ${
                isHoverCol ? 'bg-cyan-50/70 dark:bg-cyan-950/30' : ''
              }`}
            >
              {!isRxExpanded && col.kind === 'device' && hasAny ? (
                <span
                  title={`${summary.total} connessioni da ${col.device.name} verso ${rxDev.name}`}
                  className={`inline-flex items-center justify-center min-w-[22px] h-[20px] px-1 rounded-sm text-white font-semibold ${
                    summary.issues > 0
                      ? 'bg-amber-600'
                      : summary.multicast > 0
                        ? 'bg-sky-700'
                        : 'bg-emerald-700'
                  }`}
                >
                  {summary.total}
                </span>
              ) : null}
            </td>
          );
        })}
      </tr>

      {/* Expanded Receiver Channel Rows */}
      {rxRows.map((rxCh) => {
        const rxRowKey = `rxc:${rxDev.id}:${rxCh.id}`;
        const isHoveredRow = hoveredRxKey === rxRowKey;
        const activeSub = rxDev.subscriptions.find((s) => s.rxChannelId === rxCh.id);
        const rxDotLevel = classifySignalDot(rxCh.signalDb, Boolean(activeSub));
        const rowSyncState = routeStates[`${rxDev.id}:${rxCh.id}`];

        return (
          <tr key={rxRowKey} className="h-[26px]">
            <th
              scope="row"
              onMouseEnter={() => {
                setHoveredRxKey(rxRowKey);
                setHoveredCell(null);
              }}
              className={`sticky left-0 z-10 border-b border-r border-slate-200 dark:border-[#2B3340] pl-5 sm:pl-7 pr-2.5 py-0 text-left font-normal transition-colors ${
                isHoveredRow
                  ? 'bg-cyan-50 dark:bg-cyan-950/40'
                  : 'bg-white dark:bg-[#161B22]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  {showSignals && (
                    <span
                      aria-hidden="true"
                      title={
                        rxCh.signalDb !== undefined
                          ? `${rxCh.signalDb.toFixed(1)} dBFS`
                          : activeSub
                            ? 'Sottoscrizione attiva'
                            : 'Nessun segnale'
                      }
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${SIGNAL_DOT_CLASSES[rxDotLevel]}`}
                    />
                  )}
                  <span className="font-mono text-[10px] text-slate-400 tabular-nums w-4 text-right shrink-0">
                    {String(rxCh.id).padStart(2, '0')}
                  </span>
                  <span className="font-mono text-[11px] text-slate-800 dark:text-slate-200 truncate">
                    {rxCh.label}
                  </span>
                </div>
                {activeSub && (
                  <span
                    title={`Riceve da ${activeSub.txChannelLabel}@${activeSub.txDeviceName}`}
                    className="hidden sm:inline font-mono text-[9px] text-slate-400 truncate max-w-[74px]"
                  >
                    {activeSub.txChannelLabel}
                  </span>
                )}
              </div>
            </th>

            {txColumns.map((col) => {
              const isHoverCross = isHoveredRow || hoveredTxKey === col.key;
              if (col.kind === 'device') {
                const subFromDev = activeSub && activeSub.txDeviceName === col.device.name;
                return (
                  <td
                    key={`${rxRowKey}:${col.key}`}
                    onMouseEnter={() => {
                      setHoveredTxKey(col.key);
                      setHoveredRxKey(rxRowKey);
                      setHoveredCell(null);
                    }}
                    className={`border-b border-r border-slate-200 dark:border-[#2B3340] text-center p-0 ${
                      isHoverCross
                        ? 'bg-cyan-50/70 dark:bg-cyan-950/30'
                        : 'bg-slate-50/70 dark:bg-[#131820]'
                    }`}
                  >
                    {subFromDev && (
                      <span
                        title={`Espandi ${col.device.name} per vedere il canale connesso`}
                        className="inline-block w-2 h-2 rounded-full bg-emerald-600/80"
                      />
                    )}
                  </td>
                );
              }

              const lookupKey = `${rxDev.id}:${rxCh.id}:${col.device.name}:${col.label}`;
              const resolved = subLookup.get(lookupKey);
              const visibleByFilter = cellMatchesFilter(resolved);
              const isSelf = rxDev.id === col.device.id;
              const isDiagPreview = diagonalPreviewSet.has(
                `${rxDev.id}:${rxCh.id}:${col.device.id}:${col.channelId}`
              );
              const syncForThisCell =
                rowSyncState &&
                rowSyncState.txDeviceId === col.device.id &&
                rowSyncState.txChannelId === col.channelId
                  ? rowSyncState
                  : undefined;

              return (
                <td
                  key={`${rxRowKey}:${col.key}`}
                  onMouseEnter={() => {
                    setHoveredTxKey(col.key);
                    setHoveredRxKey(rxRowKey);
                    setHoveredCell({
                      txDevice: col.device,
                      txChannelId: col.channelId,
                      txLabel: col.label,
                      txSignalDb: col.signalDb,
                      rxDevice: rxDev,
                      rxChannelId: rxCh.id,
                      rxLabel: rxCh.label,
                      rxSignalDb: rxCh.signalDb,
                    });
                  }}
                  className={`border-b border-r border-slate-200 dark:border-[#2B3340] p-0 text-center transition-colors ${
                    isSelf
                      ? 'bg-slate-100/80 dark:bg-[#12161C]'
                      : isDiagPreview
                        ? 'bg-cyan-100/80 dark:bg-cyan-900/45'
                        : isHoverCross
                          ? 'bg-cyan-50/75 dark:bg-cyan-950/35'
                          : 'bg-white dark:bg-[#161B22]'
                  }`}
                >
                  <button
                    type="button"
                    disabled={isSelf}
                    onClick={(e) =>
                      onToggleRoute(
                        col.device,
                        col.channelId,
                        rxDev,
                        rxCh.id,
                        effectiveDiagonal || e.shiftKey
                      )
                    }
                    aria-pressed={Boolean(resolved)}
                    aria-label={`${resolved ? 'Rimuovi connessione' : 'Connetti'} ${col.label}@${col.device.name} verso ${rxCh.label}@${rxDev.name}`}
                    title={
                      isSelf
                        ? 'Loopback interno non instradabile via rete'
                        : syncForThisCell?.status === 'pending'
                          ? syncForThisCell.detail
                          : syncForThisCell &&
                              (syncForThisCell.status === 'nack' ||
                                syncForThisCell.status === 'timeout' ||
                                syncForThisCell.status === 'error')
                            ? `${syncForThisCell.detail} (clicca per riprovare)`
                            : resolved
                              ? `${resolved.detail} (clicca per scollegare)`
                              : `${col.label}@${col.device.name} → ${rxCh.label}@${rxDev.name}${effectiveDiagonal ? ' [Diagonale]' : ''}`
                    }
                    className={`relative w-[28px] h-[25px] flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-600 ${
                      isDiagPreview ? 'ring-1 ring-inset ring-cyan-600/80 dark:ring-cyan-400/80' : ''
                    } ${
                      isSelf
                        ? 'cursor-not-allowed opacity-30'
                        : 'cursor-pointer hover:bg-cyan-100/60 dark:hover:bg-cyan-900/40'
                    }`}
                  >
                    {syncForThisCell?.status === 'pending' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-700 dark:text-cyan-400" />
                    ) : syncForThisCell?.status === 'nack' ||
                      syncForThisCell?.status === 'error' ? (
                      <span className="w-[18px] h-[18px] rounded-[3px] bg-red-700 text-white inline-flex items-center justify-center">
                        <X className="w-3 h-3" strokeWidth={3} />
                      </span>
                    ) : resolved && visibleByFilter ? (
                      <CrosspointMarker
                        status={
                          syncForThisCell?.status === 'timeout'
                            ? 'sample_rate_mismatch'
                            : resolved.status
                        }
                        acked={syncForThisCell?.status === 'ack'}
                      />
                    ) : null}
                  </button>
                </td>
              );
            })}
          </tr>
        );
      })}
    </>
  );
}

function CrosspointMarker({
  status,
  acked = false,
}: {
  status: ResolvedSubscription['status'];
  acked?: boolean;
}) {
  const ring = acked ? 'ring-2 ring-emerald-400/80 dark:ring-emerald-300/70' : '';
  if (status === 'connected') {
    return (
      <span
        className={`w-[18px] h-[18px] rounded-[3px] bg-emerald-700 text-white inline-flex items-center justify-center ${ring}`}
      >
        <Check className="w-3 h-3" strokeWidth={3} />
      </span>
    );
  }
  if (status === 'multicast') {
    return (
      <span
        className={`w-[18px] h-[18px] rounded-[3px] bg-sky-700 text-white inline-flex items-center justify-center font-mono text-[10px] font-semibold ${ring}`}
      >
        M
      </span>
    );
  }
  if (status === 'sample_rate_mismatch' || status === 'unresolved') {
    return (
      <span className="w-[18px] h-[18px] rounded-[3px] bg-amber-600 text-white inline-flex items-center justify-center">
        <AlertTriangle className="w-3 h-3" strokeWidth={2.4} />
      </span>
    );
  }
  return (
    <span className="w-[18px] h-[18px] rounded-[3px] bg-red-700 text-white inline-flex items-center justify-center">
      <X className="w-3 h-3" strokeWidth={3} />
    </span>
  );
}
