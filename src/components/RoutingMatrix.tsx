import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  RotateCcw,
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
  computeMatrixFilterCounts,
  computeNextGridCoord,
  findMulticastFlowForChannel,
  isIssueSubscription,
  subscriptionMatchesMatrixFilter,
  summarizeDevicePairs,
  type GridMoveDirection,
  type MatrixFilterMode,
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
    diagonalMode: boolean,
    diagonalSpan?: number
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

type TxColumn =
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
      colCoord: number;
    };

const SIGNAL_DOT_CLASSES: Record<SignalDotLevel, string> = {
  clip: 'bg-red-600',
  hot: 'bg-amber-500',
  signal: 'bg-emerald-500',
  idle: 'bg-teal-600/80 dark:bg-teal-400/70',
  off: 'bg-slate-300 dark:bg-slate-700',
};

const KEY_TO_DIRECTION: Record<string, GridMoveDirection | undefined> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Home: 'home',
  End: 'end',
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
  const [matrixFilter, setMatrixFilter] = useState<MatrixFilterMode>('all');
  const [diagonalMode, setDiagonalMode] = useState(false);
  const [diagonalSpan, setDiagonalSpan] = useState<2 | 4 | 8 | 16>(4);
  const [shiftHeld, setShiftHeld] = useState(false);
  const [showSignals, setShowSignals] = useState(true);
  const [hoveredTxKey, setHoveredTxKey] = useState<string | null>(null);
  const [hoveredRxKey, setHoveredRxKey] = useState<string | null>(null);
  const [hoveredCell, setHoveredCell] = useState<HoveredCell | null>(null);
  const txFilterRef = useRef<HTMLInputElement>(null);
  const matrixScrollRef = useRef<HTMLDivElement>(null);
  const pendingLocateRef = useRef<{ txDevId: string; txChId: number } | null>(null);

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
  const hasActiveFilter =
    txQuery.trim().length > 0 || rxQuery.trim().length > 0 || matrixFilter !== 'all';

  const filterCounts = useMemo(
    () => computeMatrixFilterCounts(resolvedSubscriptions),
    [resolvedSubscriptions]
  );

  const devicesByName = useMemo(
    () => new Map<string, DanteDevice>(devices.map((d) => [d.name, d])),
    [devices]
  );

  // Lookup map: `${rxDeviceId}:${rxChannelId}:${txDeviceName}:${txChannelLabel}` -> ResolvedSubscription
  const subLookup = useMemo(() => {
    const map = new Map<string, ResolvedSubscription>();
    for (const r of resolvedSubscriptions) {
      map.set(`${r.rxDeviceId}:${r.rxChannelId}:${r.txDeviceName}:${r.txChannelLabel}`, r);
    }
    return map;
  }, [resolvedSubscriptions]);

  // Track active Tx channels overall and channels matching the active status filter
  const { activeTxKeys, filteredTxKeys, filteredRxKeys, activeTxCountByDev } = useMemo(() => {
    const activeTx = new Set<string>();
    const filteredTx = new Set<string>();
    const filteredRx = new Set<string>();
    const txCountByDev = new Map<string, number>();

    for (const r of resolvedSubscriptions) {
      const txKey =
        r.txDeviceId && r.txChannelId !== undefined ? `${r.txDeviceId}:${r.txChannelId}` : null;
      if (txKey) {
        if (!activeTx.has(txKey) && r.txDeviceId) {
          txCountByDev.set(r.txDeviceId, (txCountByDev.get(r.txDeviceId) ?? 0) + 1);
        }
        activeTx.add(txKey);
      }
      if (subscriptionMatchesMatrixFilter(r, matrixFilter)) {
        filteredRx.add(`${r.rxDeviceId}:${r.rxChannelId}`);
        if (txKey) filteredTx.add(txKey);
      }
    }
    return {
      activeTxKeys: activeTx,
      filteredTxKeys: filteredTx,
      filteredRxKeys: filteredRx,
      activeTxCountByDev: txCountByDev,
    };
  }, [resolvedSubscriptions, matrixFilter]);

  const pairSummary = useMemo(
    () => summarizeDevicePairs(devices, resolvedSubscriptions),
    [devices, resolvedSubscriptions]
  );

  const unresolvedSubscriptions = useMemo(
    () => resolvedSubscriptions.filter((r) => isIssueSubscription(r)),
    [resolvedSubscriptions]
  );

  // Compute Tx device groups & exact columns together so header colSpan never drifts
  const { txDeviceGroups, txColumns, navigableColCount } = useMemo(() => {
    const q = txQuery.trim().toLowerCase();
    const groups: Array<{
      device: DanteDevice;
      isExpanded: boolean;
      channels: DanteDevice['txChannels'];
      colSpan: number;
    }> = [];
    const cols: TxColumn[] = [];
    let colCoord = 0;

    for (const dev of devices) {
      if (dev.txChannels.length === 0) continue;

      const nameMatch = !q || dev.name.toLowerCase().includes(q);
      let candidateChannels = nameMatch
        ? dev.txChannels
        : dev.txChannels.filter((c) => c.label.toLowerCase().includes(q));

      if (matrixFilter !== 'all') {
        candidateChannels = candidateChannels.filter((c) =>
          filteredTxKeys.has(`${dev.id}:${c.id}`)
        );
      }

      if (candidateChannels.length === 0) continue;

      const isExpanded = matrixFilter !== 'all' ? true : Boolean(expandedTx[dev.id]);
      groups.push({
        device: dev,
        isExpanded,
        channels: candidateChannels,
        colSpan: isExpanded ? candidateChannels.length : 1,
      });

      if (!isExpanded) {
        cols.push({ kind: 'device', device: dev, key: `txd:${dev.id}` });
      } else {
        candidateChannels.forEach((ch, idx) => {
          cols.push({
            kind: 'channel',
            device: dev,
            channelId: ch.id,
            label: ch.label,
            signalDb: ch.signalDb,
            isMulticast: Boolean(findMulticastFlowForChannel(dev, ch.id)),
            isActive: activeTxKeys.has(`${dev.id}:${ch.id}`),
            key: `txc:${dev.id}:${ch.id}:${idx}`,
            colCoord: colCoord++,
          });
        });
      }
    }

    return { txDeviceGroups: groups, txColumns: cols, navigableColCount: colCoord };
  }, [devices, txQuery, matrixFilter, filteredTxKeys, expandedTx, activeTxKeys]);

  // Compute Rx device groups with deterministic row coordinates for arrow-key navigation
  const { rxDeviceGroups, navigableRowCount } = useMemo(() => {
    const q = rxQuery.trim().toLowerCase();
    const groups: Array<{
      device: DanteDevice;
      isExpanded: boolean;
      rows: Array<{ channel: DanteDevice['rxChannels'][number]; rowCoord: number }>;
    }> = [];
    let rowCoord = 0;

    for (const dev of devices) {
      if (dev.rxChannels.length === 0) continue;

      const nameMatch = !q || dev.name.toLowerCase().includes(q);
      let candidateRows = nameMatch
        ? dev.rxChannels
        : dev.rxChannels.filter((c) => c.label.toLowerCase().includes(q));

      if (matrixFilter !== 'all') {
        candidateRows = candidateRows.filter((c) => filteredRxKeys.has(`${dev.id}:${c.id}`));
      }

      if (candidateRows.length === 0) continue;

      const isExpanded = matrixFilter !== 'all' ? true : Boolean(expandedRx[dev.id]);
      groups.push({
        device: dev,
        isExpanded,
        rows: isExpanded
          ? candidateRows.map((channel) => ({ channel, rowCoord: rowCoord++ }))
          : [],
      });
    }

    return { rxDeviceGroups: groups, navigableRowCount: rowCoord };
  }, [devices, rxQuery, matrixFilter, filteredRxKeys, expandedRx]);

  // Preview set of diagonal crosspoint keys when hovering/focusing with Patch Diagonale or Shift
  const diagonalPreviewSet = useMemo(() => {
    const set = new Set<string>();
    if (!hoveredCell || !effectiveDiagonal) return set;
    const pairs = computeDiagonalPatchTargets(
      hoveredCell.txDevice,
      hoveredCell.txChannelId,
      hoveredCell.rxDevice,
      hoveredCell.rxChannelId,
      true,
      diagonalSpan
    );
    for (const pair of pairs) {
      set.add(
        `${hoveredCell.rxDevice.id}:${pair.rxChannelId}:${hoveredCell.txDevice.id}:${pair.txChannelId}`
      );
    }
    return set;
  }, [hoveredCell, effectiveDiagonal, diagonalSpan]);

  const resetFilters = useCallback(() => {
    setTxQuery('');
    setRxQuery('');
    setMatrixFilter('all');
  }, []);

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

  const expandPair = useCallback((rxDevId: string, txDevId: string) => {
    setExpandedRx((prev) => ({ ...prev, [rxDevId]: true }));
    setExpandedTx((prev) => ({ ...prev, [txDevId]: true }));
  }, []);

  const handleLocateTxSource = useCallback(
    (txDeviceName: string, txChannelLabel: string) => {
      const txDev = devicesByName.get(txDeviceName);
      if (!txDev) return;
      const txCh = txDev.txChannels.find((c) => c.label === txChannelLabel);
      if (txCh) {
        pendingLocateRef.current = { txDevId: txDev.id, txChId: txCh.id };
      }
      setExpandedTx((prev) => ({ ...prev, [txDev.id]: true }));
      if (!txCh) return;
      const colKeyMatch = txColumns.find(
        (c) => c.kind === 'channel' && c.device.id === txDev.id && c.channelId === txCh.id
      );
      if (colKeyMatch) {
        pendingLocateRef.current = null;
        setHoveredTxKey(colKeyMatch.key);
        window.requestAnimationFrame(() => {
          const headerEl = matrixScrollRef.current?.querySelector<HTMLElement>(
            `[data-tx-ch="${txDev.id}:${txCh.id}"]`
          );
          headerEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
        });
      }
    },
    [devicesByName, txColumns]
  );

  // Complete pending Tx column highlight & scroll after expanding a collapsed Tx device
  useEffect(() => {
    const target = pendingLocateRef.current;
    if (!target) return;
    const colKeyMatch = txColumns.find(
      (c) => c.kind === 'channel' && c.device.id === target.txDevId && c.channelId === target.txChId
    );
    if (!colKeyMatch) return;
    pendingLocateRef.current = null;
    setHoveredTxKey(colKeyMatch.key);
    window.requestAnimationFrame(() => {
      const headerEl = matrixScrollRef.current?.querySelector<HTMLElement>(
        `[data-tx-ch="${target.txDevId}:${target.txChId}"]`
      );
      headerEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    });
  }, [txColumns]);

  const handleGridKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>, rowCoord: number, colCoord: number) => {
      const dir = KEY_TO_DIRECTION[e.key];
      if (!dir) return;
      const next = computeNextGridCoord(
        rowCoord,
        colCoord,
        dir,
        navigableRowCount,
        navigableColCount
      );
      if (!next) return;
      e.preventDefault();
      const target = matrixScrollRef.current?.querySelector<HTMLButtonElement>(
        `button[data-matrix-coord="${next.row}:${next.col}"]`
      );
      target?.focus();
    },
    [navigableRowCount, navigableColCount]
  );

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
          Avvia una scansione mDNS / ARC sulla rete locale o aggiungi manualmente i nodi audio
          (incluso il modulo separato Virtual Soundcard) per popolare la matrice di routing TX/RX.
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
      <div className="flex flex-wrap items-center justify-between gap-2.5 bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 sm:flex-none min-w-[140px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={txFilterRef}
              type="text"
              value={txQuery}
              onChange={(e) => setTxQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && txQuery) setTxQuery('');
              }}
              placeholder="Filtra Tx…"
              aria-label="Filtra Trasmettitori"
              className="pl-8 pr-7 py-1.5 w-full sm:w-48 text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-700/40"
            />
            {txQuery && (
              <button
                type="button"
                onClick={() => setTxQuery('')}
                aria-label="Svuota filtro Trasmettitori"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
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
              onKeyDown={(e) => {
                if (e.key === 'Escape' && rxQuery) setRxQuery('');
              }}
              placeholder="Filtra Rx…"
              aria-label="Filtra Ricevitori"
              className="pl-8 pr-7 py-1.5 w-full sm:w-48 text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-700/40"
            />
            {rxQuery && (
              <button
                type="button"
                onClick={() => setRxQuery('')}
                aria-label="Svuota filtro Ricevitori"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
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
                { id: 'all', label: 'Tutti', count: filterCounts.all },
                { id: 'connected', label: 'Connessi', count: filterCounts.connected },
                { id: 'multicast', label: 'Multicast', count: filterCounts.multicast },
                { id: 'issues', label: 'Avvisi', count: filterCounts.issues },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setMatrixFilter(opt.id)}
                aria-pressed={matrixFilter === opt.id}
                className={`px-2.5 py-1 text-[12px] font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1 ${
                  matrixFilter === opt.id
                    ? 'bg-white dark:bg-[#1C222B] text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <span>{opt.label}</span>
                {opt.id !== 'all' && (
                  <span
                    className={`font-mono text-[10px] tabular-nums ${
                      opt.id === 'issues' && opt.count > 0
                        ? 'text-amber-700 dark:text-amber-400 font-semibold'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {opt.count}
                  </span>
                )}
              </button>
            ))}
          </div>

          {hasActiveFilter && (
            <button
              type="button"
              onClick={resetFilters}
              aria-label="Azzera filtri matrice"
              className="inline-flex items-center gap-1 px-2 py-1.5 text-[11.5px] font-medium text-cyan-800 dark:text-cyan-300 hover:bg-cyan-50 dark:hover:bg-cyan-950/40 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              Azzera
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowSignals((v) => !v)}
            aria-pressed={showSignals}
            title="Mostra indicatori di presenza segnale audio (dBFS reali quando disponibili)"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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
            title={`Connette o rimuove fino a ${diagonalSpan} canali consecutivi in diagonale (o tieni premuto Shift)`}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              effectiveDiagonal
                ? 'bg-cyan-800 text-white border-cyan-800 dark:bg-cyan-500 dark:text-slate-950 dark:border-cyan-500'
                : 'bg-white dark:bg-[#0D1117] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#2B3340] hover:bg-slate-50 dark:hover:bg-[#1C222B]'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Patch Diagonale
          </button>
          {effectiveDiagonal && (
            <div
              role="group"
              aria-label="Numero canali patch diagonale"
              className="flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
            >
              {([2, 4, 8, 16] as const).map((span) => (
                <button
                  key={span}
                  type="button"
                  onClick={() => setDiagonalSpan(span)}
                  aria-pressed={diagonalSpan === span}
                  title={`Patch diagonale da ${span} canali`}
                  className={`px-1.5 py-1 font-mono text-[11px] tabular-nums rounded transition-colors cursor-pointer ${
                    diagonalSpan === span
                      ? 'bg-white dark:bg-[#1C222B] text-cyan-800 dark:text-cyan-300 font-semibold shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {span}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={expandAll}
            disabled={matrixFilter !== 'all'}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md hover:bg-slate-50 dark:hover:bg-[#1C222B] disabled:opacity-45 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            Espandi
          </button>
          <button
            type="button"
            onClick={collapseAll}
            disabled={matrixFilter !== 'all'}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md hover:bg-slate-50 dark:hover:bg-[#1C222B] disabled:opacity-45 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap shrink-0"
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
          <div className="flex items-center gap-3 shrink-0">
            {matrixFilter !== 'issues' && (
              <button
                type="button"
                onClick={() => setMatrixFilter('issues')}
                className="font-medium text-amber-900 dark:text-amber-200 underline underline-offset-2 hover:text-amber-700 whitespace-nowrap cursor-pointer"
              >
                Filtra avvisi
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenDeviceView(unresolvedSubscriptions[0].rxDeviceId, 'receive')}
              className="font-medium text-amber-900 dark:text-amber-200 underline underline-offset-2 hover:text-amber-700 whitespace-nowrap cursor-pointer"
            >
              Apri dispositivo
            </button>
          </div>
        </div>
      )}

      {/* Main Crosspoint Matrix Table */}
      <div
        ref={matrixScrollRef}
        className="bg-slate-50/50 dark:bg-[#0F131A] border border-slate-200 dark:border-[#2B3340] rounded-lg overflow-auto max-h-[calc(100vh-300px)] min-h-[240px]"
        onMouseLeave={() => {
          setHoveredTxKey(null);
          setHoveredRxKey(null);
          setHoveredCell(null);
        }}
      >
        {txDeviceGroups.length === 0 || rxDeviceGroups.length === 0 ? (
          <div className="px-6 py-12 flex flex-col items-center justify-center text-center gap-3">
            <p className="text-[13px] text-slate-600 dark:text-slate-400">
              {matrixFilter !== 'all'
                ? 'Nessun incrocio attivo corrisponde al filtro di stato selezionato.'
                : 'Nessun dispositivo o canale corrisponde al testo di ricerca.'}
            </p>
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[12px] font-medium bg-white dark:bg-[#0D1117] hover:bg-slate-50 dark:hover:bg-[#1C2128] text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-[#2B3340] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Azzera filtri
            </button>
          </div>
        ) : (
          <table className="border-collapse text-[12px] min-w-max">
            <thead className="sticky top-0 z-20 bg-slate-50 dark:bg-[#131820]">
              {/* Row 1: Dante Transmitters group header */}
              <tr>
                <th
                  rowSpan={2}
                  className="sticky left-0 z-30 bg-slate-50 dark:bg-[#131820] border-b border-r border-slate-200 dark:border-[#2B3340] p-2.5 sm:p-3 text-left align-bottom w-[162px] sm:w-[252px] min-w-[162px] sm:min-w-[252px] shadow-[2px_0_0_rgba(15,23,42,0.03)] dark:shadow-[2px_0_0_rgba(0,0,0,0.2)]"
                >
                  <div className="text-[11px] font-semibold tracking-tight text-slate-600 dark:text-slate-300 leading-snug">
                    Ricevitori (Rx) ↓ / Trasmettitori (Tx) →
                  </div>
                  <div className="mt-1 text-[10.5px] sm:text-[11px] text-slate-400 dark:text-slate-500 font-normal leading-snug">
                    1 click su un incrocio per connettere o scollegare
                  </div>
                </th>
                {txDeviceGroups.map((group) => {
                  const dev = group.device;
                  const isExp = group.isExpanded;
                  const activeTxCount = activeTxCountByDev.get(dev.id) ?? 0;
                  return (
                    <th
                      key={`txh:${dev.id}`}
                      colSpan={group.colSpan}
                      className="border-b border-r border-slate-200 dark:border-[#2B3340] px-1.5 py-2 text-left font-semibold bg-slate-100/85 dark:bg-[#1C222B] text-slate-800 dark:text-slate-100"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={() => toggleTxDev(dev.id)}
                          disabled={matrixFilter !== 'all'}
                          aria-expanded={isExp}
                          aria-label={`${isExp ? 'Comprimi' : 'Espandi'} trasmettitore ${dev.name}`}
                          className="inline-flex items-center justify-center gap-1 text-[11px] font-semibold hover:text-cyan-800 dark:hover:text-cyan-300 truncate max-w-[160px] cursor-pointer disabled:cursor-default"
                        >
                          {isExp ? (
                            <ChevronDown className="w-3.5 h-3.5 shrink-0 text-slate-500" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 shrink-0 text-slate-500" />
                          )}
                          {isExp && <span className="truncate">{dev.name}</span>}
                        </button>
                        {isExp && (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span
                              title={`${activeTxCount} ${activeTxCount === 1 ? 'canale Tx in uso' : 'canali Tx in uso'} su ${dev.txChannels.length}`}
                              className="font-mono text-[10px] font-normal text-slate-500 tabular-nums"
                            >
                              {activeTxCount}/{dev.txChannels.length}
                            </span>
                            <button
                              type="button"
                              onClick={() => onOpenDeviceView(dev.id, 'transmit')}
                              title={`Apri Device View per ${dev.name}`}
                              aria-label={`Apri Device View per ${dev.name}`}
                              className="text-[10.5px] font-medium text-cyan-800 dark:text-cyan-300 hover:underline px-0.5 cursor-pointer"
                            >
                              Config
                            </button>
                          </div>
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
                    const activeTxCount = activeTxCountByDev.get(col.device.id) ?? 0;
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
                          title={`Espandi ${col.device.name} (${col.device.txChannels.length} canali Tx, ${activeTxCount} attivi)`}
                          className="w-full h-full flex flex-col items-center justify-end pb-1.5 gap-1 hover:text-cyan-800 dark:hover:text-cyan-300 cursor-pointer"
                        >
                          <span className="matrix-col-header font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap max-h-[88px] overflow-hidden text-ellipsis">
                            {col.device.name}
                          </span>
                          <span className="font-mono text-[9px] text-slate-400 tabular-nums">
                            {activeTxCount > 0 ? `${activeTxCount}/` : ''}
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
                      data-tx-ch={`${col.device.id}:${col.channelId}`}
                      onMouseEnter={() => {
                        setHoveredTxKey(col.key);
                        setHoveredCell(null);
                      }}
                      className={`border-b border-r border-slate-200 dark:border-[#2B3340] w-[30px] sm:w-[28px] h-[126px] p-0 align-bottom transition-colors ${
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
                        <span
                          className={`matrix-col-header font-mono text-[11px] whitespace-nowrap max-h-[84px] overflow-hidden text-ellipsis ${
                            isHoveredCol
                              ? 'font-semibold text-cyan-900 dark:text-cyan-200'
                              : col.isActive
                                ? 'font-medium text-slate-900 dark:text-slate-100'
                                : 'font-normal text-slate-600 dark:text-slate-400'
                          }`}
                        >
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
              {rxDeviceGroups.map((group) => (
                <FragmentRows
                  key={`rxg:${group.device.id}`}
                  rxDev={group.device}
                  isRxExpanded={group.isExpanded}
                  rxDevSubCount={group.device.subscriptions.length}
                  rxRows={group.rows}
                  txColumns={txColumns}
                  devicesByName={devicesByName}
                  hoveredTxKey={hoveredTxKey}
                  hoveredRxKey={hoveredRxKey}
                  setHoveredTxKey={setHoveredTxKey}
                  setHoveredRxKey={setHoveredRxKey}
                  setHoveredCell={setHoveredCell}
                  toggleRxDev={toggleRxDev}
                  expandPair={expandPair}
                  expandTxDev={(txId) => setExpandedTx((prev) => ({ ...prev, [txId]: true }))}
                  locateTxSource={handleLocateTxSource}
                  onOpenDeviceView={onOpenDeviceView}
                  onClearAllDeviceRx={onClearAllDeviceRx}
                  onToggleRoute={onToggleRoute}
                  onGridKeyDown={handleGridKeyDown}
                  subLookup={subLookup}
                  routeStates={routeStates}
                  pairSummary={pairSummary}
                  diagonalPreviewSet={diagonalPreviewSet}
                  effectiveDiagonal={effectiveDiagonal}
                  diagonalSpan={diagonalSpan}
                  showSignals={showSignals}
                  matrixFilter={matrixFilter}
                />
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Live Crosshair Status Readout Strip */}
      <div
        aria-live="polite"
        className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-md border border-slate-200 dark:border-[#2B3340] bg-white dark:bg-[#161B22] text-[12px] min-h-[38px]"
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
                          : 'Clicca o premi Invio per connettere · Shift+Click per diagonale'}
            </span>
          </>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 w-full text-slate-500 dark:text-slate-400">
            <span>
              Passa il mouse o usa le frecce da tastiera su un incrocio per ispezionare sorgente,
              destinazione e sample rate.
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
            ? `Patch Diagonale attivo: 1 click collega/rimuove fino a ${diagonalSpan} canali consecutivi`
            : 'Scorciatoie: "/" filtro Tx · Frecce + Invio · Shift+Click diagonale'}
        </span>
      </div>
    </div>
  );
}

interface FragmentRowsProps {
  rxDev: DanteDevice;
  isRxExpanded: boolean;
  rxDevSubCount: number;
  rxRows: Array<{ channel: DanteDevice['rxChannels'][number]; rowCoord: number }>;
  txColumns: TxColumn[];
  devicesByName: Map<string, DanteDevice>;
  hoveredTxKey: string | null;
  hoveredRxKey: string | null;
  setHoveredTxKey: (k: string | null) => void;
  setHoveredRxKey: (k: string | null) => void;
  setHoveredCell: (cell: HoveredCell | null) => void;
  toggleRxDev: (id: string) => void;
  expandPair: (rxDevId: string, txDevId: string) => void;
  expandTxDev: (txDevId: string) => void;
  locateTxSource: (txDeviceName: string, txChannelLabel: string) => void;
  onOpenDeviceView: RoutingMatrixProps['onOpenDeviceView'];
  onClearAllDeviceRx: RoutingMatrixProps['onClearAllDeviceRx'];
  onToggleRoute: RoutingMatrixProps['onToggleRoute'];
  onGridKeyDown: (
    e: React.KeyboardEvent<HTMLButtonElement>,
    rowCoord: number,
    colCoord: number
  ) => void;
  subLookup: Map<string, ResolvedSubscription>;
  routeStates: Record<string, CrosspointSyncState>;
  pairSummary: Map<string, { total: number; multicast: number; issues: number }>;
  diagonalPreviewSet: Set<string>;
  effectiveDiagonal: boolean;
  diagonalSpan: number;
  showSignals: boolean;
  matrixFilter: MatrixFilterMode;
}

function FragmentRows({
  rxDev,
  isRxExpanded,
  rxDevSubCount,
  rxRows,
  txColumns,
  devicesByName,
  hoveredTxKey,
  hoveredRxKey,
  setHoveredTxKey,
  setHoveredRxKey,
  setHoveredCell,
  toggleRxDev,
  expandPair,
  expandTxDev,
  locateTxSource,
  onOpenDeviceView,
  onClearAllDeviceRx,
  onToggleRoute,
  onGridKeyDown,
  subLookup,
  routeStates,
  pairSummary,
  diagonalPreviewSet,
  effectiveDiagonal,
  diagonalSpan,
  showSignals,
  matrixFilter,
}: FragmentRowsProps) {
  const [confirmClear, setConfirmClear] = useState(false);

  // Reset confirmation prompt if device collapses or has no remaining subscriptions
  useEffect(() => {
    if (!isRxExpanded || rxDevSubCount === 0) {
      setConfirmClear(false);
    }
  }, [isRxExpanded, rxDevSubCount]);

  const rxSubByChannel = useMemo(() => {
    const map = new Map<number, DanteDevice['subscriptions'][number]>();
    for (const s of rxDev.subscriptions) {
      map.set(s.rxChannelId, s);
    }
    return map;
  }, [rxDev.subscriptions]);

  // Aggregate status per Tx source channel feeding this Rx device (used when Rx device is collapsed)
  const txChannelStatusIntoRx = useMemo(() => {
    const map = new Map<string, ResolvedSubscription['status']>();
    const rank = (st: ResolvedSubscription['status']) => {
      if (st === 'sample_rate_mismatch' || st === 'unresolved') return 4;
      if (st === 'flow_limit_exceeded') return 3;
      if (st === 'multicast') return 2;
      return 1;
    };
    for (const s of rxDev.subscriptions) {
      const resolved = subLookup.get(
        `${rxDev.id}:${s.rxChannelId}:${s.txDeviceName}:${s.txChannelLabel}`
      );
      const status = resolved?.status ?? 'unresolved';
      const key = `${s.txDeviceName}::${s.txChannelLabel}`;
      const prev = map.get(key);
      if (!prev || rank(status) > rank(prev)) {
        map.set(key, status);
      }
    }
    return map;
  }, [rxDev.id, rxDev.subscriptions, subLookup]);

  return (
    <>
      {/* Receiver Device Header Row */}
      <tr className="bg-slate-100/75 dark:bg-[#1C222B]">
        <th
          scope="row"
          className="sticky left-0 z-10 bg-slate-100 dark:bg-[#1C222B] border-b border-r border-slate-200 dark:border-[#2B3340] px-2.5 py-1.5 text-left w-[162px] sm:w-[252px] min-w-[162px] sm:min-w-[252px] shadow-[2px_0_0_rgba(15,23,42,0.03)] dark:shadow-[2px_0_0_rgba(0,0,0,0.2)]"
        >
          <div className="flex items-center justify-between gap-1.5">
            <button
              type="button"
              onClick={() => toggleRxDev(rxDev.id)}
              disabled={matrixFilter !== 'all'}
              aria-expanded={isRxExpanded}
              aria-label={`${isRxExpanded ? 'Comprimi' : 'Espandi'} ricevitore ${rxDev.name}`}
              className="inline-flex items-center gap-1 font-semibold text-slate-900 dark:text-slate-100 hover:text-cyan-800 dark:hover:text-cyan-300 truncate cursor-pointer disabled:cursor-default"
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
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                {rxDevSubCount}/{rxDev.rxChannels.length}
              </span>
              {isRxExpanded &&
                rxDevSubCount > 0 &&
                !rxDev.security.locked &&
                (confirmClear ? (
                  <span className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        onClearAllDeviceRx(rxDev.id);
                        setConfirmClear(false);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') setConfirmClear(false);
                      }}
                      aria-label={`Conferma scollegamento Rx su ${rxDev.name}`}
                      className="text-[10.5px] font-semibold text-red-700 dark:text-red-400 hover:underline cursor-pointer"
                    >
                      Conferma
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClear(false)}
                      aria-label={`Annulla scollegamento Rx su ${rxDev.name}`}
                      className="p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    title={`Scollega tutti i canali Rx di ${rxDev.name}`}
                    aria-label={`Scollega tutti i canali Rx di ${rxDev.name}`}
                    className="hidden sm:inline text-[10.5px] font-medium text-slate-500 hover:text-red-700 dark:hover:text-red-400 cursor-pointer"
                  >
                    Pulisci
                  </button>
                ))}
              <button
                type="button"
                onClick={() => onOpenDeviceView(rxDev.id, 'receive')}
                aria-label={`Configura ${rxDev.name}`}
                className="text-[11px] font-medium text-cyan-800 dark:text-cyan-300 hover:underline cursor-pointer"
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
                <button
                  type="button"
                  onClick={() => expandPair(rxDev.id, col.device.id)}
                  title={`${summary.total} ${summary.total === 1 ? 'connessione' : 'connessioni'} da ${col.device.name} verso ${rxDev.name} · Clicca per espandere entrambi`}
                  aria-label={`Espandi ${col.device.name} e ${rxDev.name} (${summary.total} ${summary.total === 1 ? 'connessione' : 'connessioni'})`}
                  className={`inline-flex items-center justify-center min-w-[22px] h-[20px] px-1 rounded-sm text-white font-semibold cursor-pointer transition-transform hover:scale-105 ${
                    summary.issues > 0
                      ? 'bg-amber-600 hover:bg-amber-700'
                      : summary.multicast > 0
                        ? 'bg-sky-700 hover:bg-sky-800'
                        : 'bg-emerald-700 hover:bg-emerald-800'
                  }`}
                >
                  {summary.total}
                </button>
              ) : !isRxExpanded && col.kind === 'channel' ? (
                (() => {
                  const feedStatus = txChannelStatusIntoRx.get(
                    `${col.device.name}::${col.label}`
                  );
                  if (!feedStatus) return null;
                  const dotClass =
                    feedStatus === 'sample_rate_mismatch' || feedStatus === 'unresolved'
                      ? 'bg-amber-600'
                      : feedStatus === 'flow_limit_exceeded'
                        ? 'bg-red-600'
                        : feedStatus === 'multicast'
                          ? 'bg-sky-600'
                          : 'bg-emerald-600';
                  return (
                    <button
                      type="button"
                      onClick={() => toggleRxDev(rxDev.id)}
                      title={`${col.label}@${col.device.name} alimenta ${rxDev.name} · Clicca per espandere`}
                      aria-label={`Espandi ${rxDev.name} per vedere la connessione da ${col.label}@${col.device.name}`}
                      className="w-full h-[26px] inline-flex items-center justify-center cursor-pointer hover:bg-emerald-100/60 dark:hover:bg-emerald-950/40"
                    >
                      <span className={`inline-block w-2 h-2 rounded-full ${dotClass}`} />
                    </button>
                  );
                })()
              ) : null}
            </td>
          );
        })}
      </tr>

      {/* Expanded Receiver Channel Rows */}
      {rxRows.map(({ channel: rxCh, rowCoord }) => {
        const rxRowKey = `rxc:${rxDev.id}:${rxCh.id}`;
        const isHoveredRow = hoveredRxKey === rxRowKey;
        const activeSub = rxSubByChannel.get(rxCh.id);
        const rxDotLevel = classifySignalDot(rxCh.signalDb, Boolean(activeSub));
        const rowSyncState = routeStates[`${rxDev.id}:${rxCh.id}`];

        return (
          <tr key={rxRowKey} className="h-[28px] sm:h-[26px]">
            <th
              scope="row"
              onMouseEnter={() => {
                setHoveredRxKey(rxRowKey);
                setHoveredCell(null);
              }}
              className={`group/rxrow sticky left-0 z-10 border-b border-r border-slate-200 dark:border-[#2B3340] pl-4 sm:pl-6 pr-2 py-0 text-left font-normal transition-colors w-[162px] sm:w-[252px] min-w-[162px] sm:min-w-[252px] shadow-[2px_0_0_rgba(15,23,42,0.03)] dark:shadow-[2px_0_0_rgba(0,0,0,0.2)] ${
                isHoveredRow
                  ? 'bg-cyan-50 dark:bg-cyan-950/40'
                  : 'bg-white dark:bg-[#161B22]'
              }`}
            >
              <div className="flex items-center justify-between gap-1.5 min-w-0">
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
                  <span
                    className={`font-mono text-[11px] truncate ${
                      isHoveredRow
                        ? 'font-medium text-cyan-900 dark:text-cyan-200'
                        : 'text-slate-800 dark:text-slate-200'
                    }`}
                  >
                    {rxCh.label}
                  </span>
                </div>
                {activeSub && (
                  <div className="hidden sm:flex items-center gap-0.5 shrink-0 max-w-[90px]">
                    {(() => {
                      const rowRes = subLookup.get(
                        `${rxDev.id}:${rxCh.id}:${activeSub.txDeviceName}:${activeSub.txChannelLabel}`
                      );
                      const tagColor =
                        rowRes?.status === 'sample_rate_mismatch' ||
                        rowRes?.status === 'unresolved'
                          ? 'text-amber-700 dark:text-amber-400'
                          : rowRes?.status === 'flow_limit_exceeded'
                            ? 'text-red-700 dark:text-red-400'
                            : rowRes?.status === 'multicast'
                              ? 'text-sky-700 dark:text-sky-400'
                              : 'text-emerald-700 dark:text-emerald-400';
                      return (
                        <button
                          type="button"
                          onClick={() =>
                            locateTxSource(activeSub.txDeviceName, activeSub.txChannelLabel)
                          }
                          title={`Riceve da ${activeSub.txChannelLabel}@${activeSub.txDeviceName} · Clicca per individuare colonna`}
                          className={`font-mono text-[9.5px] ${tagColor} hover:underline truncate cursor-pointer`}
                        >
                          {activeSub.txChannelLabel}
                        </button>
                      );
                    })()}
                    {!rxDev.security.locked && (
                      <button
                        type="button"
                        onClick={() => {
                          const srcDev = devicesByName.get(activeSub.txDeviceName);
                          const srcCh = srcDev?.txChannels.find(
                            (c) => c.label === activeSub.txChannelLabel
                          );
                          if (srcDev && srcCh) {
                            onToggleRoute(srcDev, srcCh.id, rxDev, rxCh.id, false);
                          } else {
                            onOpenDeviceView(rxDev.id, 'receive');
                          }
                        }}
                        aria-label={`Scollega ${rxCh.label}@${rxDev.name}`}
                        title={`Scollega ${activeSub.txChannelLabel}@${activeSub.txDeviceName}`}
                        className="opacity-0 group-hover/rxrow:opacity-100 focus-visible:opacity-100 p-0.5 rounded text-slate-400 hover:text-red-700 dark:hover:text-red-400 transition-opacity cursor-pointer"
                      >
                        <X className="w-2.5 h-2.5" strokeWidth={2.5} />
                      </button>
                    )}
                  </div>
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
                    {subFromDev && (() => {
                      const colRes = subLookup.get(
                        `${rxDev.id}:${rxCh.id}:${activeSub.txDeviceName}:${activeSub.txChannelLabel}`
                      );
                      const dotColor =
                        colRes?.status === 'sample_rate_mismatch' ||
                        colRes?.status === 'unresolved'
                          ? 'bg-amber-600'
                          : colRes?.status === 'flow_limit_exceeded'
                            ? 'bg-red-600'
                            : colRes?.status === 'multicast'
                              ? 'bg-sky-600'
                              : 'bg-emerald-600';
                      return (
                        <button
                          type="button"
                          onClick={() => expandTxDev(col.device.id)}
                          title={`Espandi ${col.device.name} per vedere il canale connesso (${activeSub.txChannelLabel})`}
                          aria-label={`Espandi ${col.device.name} per vedere ${activeSub.txChannelLabel}`}
                          className="w-full h-[26px] inline-flex items-center justify-center cursor-pointer hover:bg-emerald-100/60 dark:hover:bg-emerald-950/40"
                        >
                          <span className={`inline-block w-2 h-2 rounded-full ${dotColor}`} />
                        </button>
                      );
                    })()}
                  </td>
                );
              }

              const lookupKey = `${rxDev.id}:${rxCh.id}:${col.device.name}:${col.label}`;
              const resolved = subLookup.get(lookupKey);
              const isSelf = rxDev.id === col.device.id;
              const isLocked = rxDev.security.locked;
              const isDiagPreview = diagonalPreviewSet.has(
                `${rxDev.id}:${rxCh.id}:${col.device.id}:${col.channelId}`
              );
              const syncForThisCell =
                rowSyncState &&
                rowSyncState.txDeviceId === col.device.id &&
                rowSyncState.txChannelId === col.channelId
                  ? rowSyncState
                  : undefined;

              const cellInfo: HoveredCell = {
                txDevice: col.device,
                txChannelId: col.channelId,
                txLabel: col.label,
                txSignalDb: col.signalDb,
                rxDevice: rxDev,
                rxChannelId: rxCh.id,
                rxLabel: rxCh.label,
                rxSignalDb: rxCh.signalDb,
              };

              return (
                <td
                  key={`${rxRowKey}:${col.key}`}
                  onMouseEnter={() => {
                    setHoveredTxKey(col.key);
                    setHoveredRxKey(rxRowKey);
                    setHoveredCell(cellInfo);
                  }}
                  className={`border-b border-r border-slate-200 dark:border-[#2B3340] p-0 text-center transition-colors ${
                    isSelf
                      ? 'bg-slate-100/80 dark:bg-[#12161C] matrix-self-cell'
                      : isDiagPreview
                        ? 'bg-cyan-100/85 dark:bg-cyan-900/45'
                        : isHoverCross
                          ? 'bg-cyan-50/75 dark:bg-cyan-950/35'
                          : 'bg-white dark:bg-[#161B22]'
                  }`}
                >
                  <button
                    type="button"
                    aria-disabled={isSelf || isLocked}
                    data-matrix-coord={`${rowCoord}:${col.colCoord}`}
                    onFocus={() => {
                      setHoveredTxKey(col.key);
                      setHoveredRxKey(rxRowKey);
                      setHoveredCell(cellInfo);
                    }}
                    onKeyDown={(e) => onGridKeyDown(e, rowCoord, col.colCoord)}
                    onClick={(e) => {
                      if (isSelf || isLocked) return;
                      onToggleRoute(
                        col.device,
                        col.channelId,
                        rxDev,
                        rxCh.id,
                        effectiveDiagonal || e.shiftKey,
                        diagonalSpan
                      );
                    }}
                    aria-pressed={Boolean(resolved)}
                    aria-label={`${resolved ? 'Rimuovi connessione' : 'Connetti'} ${col.label}@${col.device.name} verso ${rxCh.label}@${rxDev.name}`}
                    title={
                      isSelf
                        ? 'Loopback interno non instradabile via rete'
                        : isLocked
                          ? `${rxDev.name} bloccato (Device Lock)`
                          : syncForThisCell?.status === 'pending'
                            ? syncForThisCell.detail
                            : syncForThisCell &&
                                (syncForThisCell.status === 'nack' ||
                                  syncForThisCell.status === 'timeout' ||
                                  syncForThisCell.status === 'error')
                              ? `${syncForThisCell.detail} (clicca per riprovare)`
                              : resolved
                                ? `${resolved.detail} (clicca per scollegare)`
                                : `${col.label}@${col.device.name} → ${rxCh.label}@${rxDev.name}${effectiveDiagonal ? ` [Diagonale ${diagonalSpan}ch]` : ''}`
                    }
                    className={`group/cell relative w-[30px] sm:w-[28px] h-[27px] sm:h-[25px] flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-600 ${
                      isDiagPreview ? 'ring-1 ring-inset ring-cyan-600/80 dark:ring-cyan-400/80' : ''
                    } ${
                      isSelf
                        ? 'cursor-not-allowed opacity-45'
                        : isLocked
                          ? 'cursor-not-allowed opacity-70'
                          : 'cursor-pointer hover:bg-cyan-100/70 dark:hover:bg-cyan-900/45'
                    }`}
                  >
                    {syncForThisCell?.status === 'pending' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-700 dark:text-cyan-400" />
                    ) : syncForThisCell?.status === 'nack' ||
                      syncForThisCell?.status === 'error' ? (
                      <span className="w-[18px] h-[18px] rounded-[3px] bg-red-700 text-white inline-flex items-center justify-center">
                        <X className="w-3 h-3" strokeWidth={3} />
                      </span>
                    ) : resolved ? (
                      <CrosspointMarker
                        status={
                          syncForThisCell?.status === 'timeout'
                            ? 'sample_rate_mismatch'
                            : resolved.status
                        }
                        acked={syncForThisCell?.status === 'ack'}
                        canDisconnect={!isLocked}
                      />
                    ) : !isSelf && !isLocked ? (
                      <span
                        aria-hidden="true"
                        className={`w-[16px] h-[16px] rounded-[3px] border inline-flex items-center justify-center transition-opacity ${
                          isDiagPreview
                            ? 'opacity-100 border-cyan-600 dark:border-cyan-400 bg-cyan-500/20 text-cyan-800 dark:text-cyan-200'
                            : 'opacity-0 group-hover/cell:opacity-100 group-focus-visible/cell:opacity-100 border-cyan-600/70 dark:border-cyan-400/70 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300'
                        }`}
                      >
                        <Plus className="w-2.5 h-2.5" strokeWidth={2.5} />
                      </span>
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
  canDisconnect = false,
}: {
  status: ResolvedSubscription['status'];
  acked?: boolean;
  canDisconnect?: boolean;
}) {
  const ring = acked ? 'ring-2 ring-emerald-400/80 dark:ring-emerald-300/70' : '';
  const base =
    'w-[18px] h-[18px] rounded-[3px] text-white inline-flex items-center justify-center transition-all duration-100 group-active/cell:scale-90';
  const disconnectOverlay = canDisconnect ? (
    <X
      className="w-3 h-3 hidden group-hover/cell:block group-focus-visible/cell:block"
      strokeWidth={3}
      aria-hidden="true"
    />
  ) : null;
  if (status === 'connected') {
    return (
      <span
        className={`${base} bg-emerald-700 ${canDisconnect ? 'group-hover/cell:bg-slate-700 group-focus-visible/cell:bg-slate-700' : ''} ${ring}`}
      >
        <Check
          className={`w-3 h-3 ${canDisconnect ? 'group-hover/cell:hidden group-focus-visible/cell:hidden' : ''}`}
          strokeWidth={3}
          aria-hidden="true"
        />
        {disconnectOverlay}
      </span>
    );
  }
  if (status === 'multicast') {
    return (
      <span
        className={`${base} bg-sky-700 ${canDisconnect ? 'group-hover/cell:bg-slate-700 group-focus-visible/cell:bg-slate-700' : ''} font-mono text-[10px] font-semibold ${ring}`}
      >
        <span className={canDisconnect ? 'group-hover/cell:hidden group-focus-visible/cell:hidden' : ''}>
          M
        </span>
        {disconnectOverlay}
      </span>
    );
  }
  if (status === 'sample_rate_mismatch' || status === 'unresolved') {
    return (
      <span
        className={`${base} bg-amber-600 ${canDisconnect ? 'group-hover/cell:bg-slate-700 group-focus-visible/cell:bg-slate-700' : ''}`}
      >
        <AlertTriangle
          className={`w-3 h-3 ${canDisconnect ? 'group-hover/cell:hidden group-focus-visible/cell:hidden' : ''}`}
          strokeWidth={2.4}
          aria-hidden="true"
        />
        {disconnectOverlay}
      </span>
    );
  }
  return (
    <span className={`${base} bg-red-700`}>
      <X className="w-3 h-3" strokeWidth={3} aria-hidden="true" />
    </span>
  );
}
