import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Lock,
  Minus,
  Plus,
  Radar,
  Search,
  SlidersHorizontal,
  Volume2,
  X,
} from 'lucide-react';
import type { DanteDevice, ResolvedSubscription } from '../types/dante';
import { findMulticastFlowForChannel } from '../utils/danteEngine';

interface RoutingMatrixProps {
  devices: DanteDevice[];
  resolvedSubscriptions: ResolvedSubscription[];
  onToggleRoute: (
    txDevice: DanteDevice,
    txChannelId: number,
    rxDevice: DanteDevice,
    rxChannelId: number,
    diagonalMode: boolean
  ) => void;
  onOpenDeviceView: (deviceId: string, initialSubTab?: 'receive' | 'transmit' | 'status' | 'config' | 'network' | 'aes67') => void;
  onClearAllDeviceRx: (rxDeviceId: string) => void;
  onDiscoverLan?: () => void;
  discoveringLan?: boolean;
  onOpenLinuxHost?: () => void;
  onOpenAddDevice?: () => void;
}

type MatrixFilter = 'all' | 'connected' | 'multicast' | 'issues';

export function RoutingMatrix({
  devices,
  resolvedSubscriptions,
  onToggleRoute,
  onOpenDeviceView,
  onClearAllDeviceRx,
  onDiscoverLan,
  discoveringLan = false,
  onOpenLinuxHost,
  onOpenAddDevice,
}: RoutingMatrixProps) {
  const [expandedTx, setExpandedTx] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(devices.slice(0, 3).map((d) => [d.id, true]))
  );
  const [expandedRx, setExpandedRx] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(devices.slice(0, 4).map((d) => [d.id, true]))
  );
  const [txQuery, setTxQuery] = useState('');
  const [rxQuery, setRxQuery] = useState('');
  const [matrixFilter, setMatrixFilter] = useState<MatrixFilter>('all');
  const [diagonalMode, setDiagonalMode] = useState(false);
  const [showSignals, setShowSignals] = useState(true);
  const [hoveredTxKey, setHoveredTxKey] = useState<string | null>(null);
  const [hoveredRxKey, setHoveredRxKey] = useState<string | null>(null);
  const txFilterRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      txFilterRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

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
      if (r.status === 'sample_rate_mismatch' || r.status === 'unresolved' || r.status === 'flow_limit_exceeded') {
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
      | { kind: 'channel'; device: DanteDevice; channelId: number; label: string; isMulticast: boolean; key: string }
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
            isMulticast: Boolean(findMulticastFlowForChannel(dev, ch.id)),
            key: `txc:${dev.id}:${ch.id}:${idx}`,
          });
        });
      }
    }
    return cols;
  }, [txDevices, expandedTx, txQuery]);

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
          Avvia una scansione mDNS / ARC sulla rete locale da Linux Host, importa un preset XML oppure aggiungi manualmente un nodo audio.
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
          {onDiscoverLan && (
            <button
              type="button"
              onClick={onDiscoverLan}
              disabled={discoveringLan}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-[12px] font-medium bg-cyan-800 hover:bg-cyan-900 dark:bg-cyan-500 dark:text-slate-950 dark:hover:bg-cyan-400 text-white transition-colors cursor-pointer disabled:opacity-60"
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
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={txFilterRef}
              type="text"
              value={txQuery}
              onChange={(e) => setTxQuery(e.target.value)}
              placeholder="Filtra Trasmettitori (Tx)…"
              aria-label="Filtra Trasmettitori"
              className="pl-8 pr-3 py-1.5 w-48 text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-700/40"
            />
          </div>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={rxQuery}
              onChange={(e) => setRxQuery(e.target.value)}
              placeholder="Filtra Ricevitori (Rx)…"
              aria-label="Filtra Ricevitori"
              className="pl-8 pr-3 py-1.5 w-48 text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-700/40"
            />
          </div>

          <div
            role="group"
            aria-label="Filtro stato incroci"
            className="flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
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

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowSignals((v) => !v)}
            aria-pressed={showSignals}
            title="Mostra indicatori di presenza segnale audio sui canali attivi"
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
            title="Connette fino a 4 canali consecutivi in diagonale (1→1, 2→2...)"
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              diagonalMode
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
        className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg overflow-auto max-h-[calc(100vh-320px)]"
        onMouseLeave={() => {
          setHoveredTxKey(null);
          setHoveredRxKey(null);
        }}
      >
        <table className="border-collapse text-[12px] min-w-max">
          <thead className="sticky top-0 z-20 bg-slate-50 dark:bg-[#131820]">
            {/* Row 1: Dante Transmitters group header */}
            <tr>
              <th
                rowSpan={2}
                className="sticky left-0 z-30 bg-slate-50 dark:bg-[#131820] border-b border-r border-slate-200 dark:border-[#2B3340] p-3 text-left align-bottom min-w-[235px]"
              >
                <div className="text-[11px] font-semibold tracking-tight text-slate-500 dark:text-slate-400">
                  Dante Receivers (Rx) ↓ / Transmitters (Tx) →
                </div>
                <div className="mt-1 text-[11px] text-slate-400 dark:text-slate-500 font-normal">
                  Clicca su un incrocio per connettere o rimuovere
                </div>
              </th>
              {txDevices.map((dev) => {
                const isExp = Boolean(expandedTx[dev.id]);
                const q = txQuery.trim().toLowerCase();
                const colSpan = !isExp
                  ? 1
                  : q && !dev.name.toLowerCase().includes(q)
                    ? Math.max(1, dev.txChannels.filter((c) => c.label.toLowerCase().includes(q)).length)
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
                      onMouseEnter={() => setHoveredTxKey(col.key)}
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
                return (
                  <th
                    key={col.key}
                    onMouseEnter={() => setHoveredTxKey(col.key)}
                    className={`border-b border-r border-slate-200 dark:border-[#2B3340] w-[28px] h-[126px] p-0 align-bottom transition-colors ${
                      isHoveredCol
                        ? 'bg-cyan-50 dark:bg-cyan-950/40'
                        : col.isMulticast
                          ? 'bg-sky-50/70 dark:bg-sky-950/25'
                          : 'bg-white dark:bg-[#161B22]'
                    }`}
                  >
                    <div
                      title={`${col.device.name} · Ch ${col.channelId}: ${col.label}${col.isMulticast ? ' (Multicast)' : ''}`}
                      className="w-full h-full flex flex-col items-center justify-end pb-1.5 gap-1"
                    >
                      <span className="matrix-col-header font-mono text-[11px] font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap max-h-[96px] overflow-hidden text-ellipsis">
                        {col.label}
                      </span>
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
              const rxRows = isRxExpanded ? rxDev.rxChannels : [];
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
                  toggleRxDev={toggleRxDev}
                  onOpenDeviceView={onOpenDeviceView}
                  onClearAllDeviceRx={onClearAllDeviceRx}
                  onToggleRoute={onToggleRoute}
                  subLookup={subLookup}
                  pairSummary={pairSummary}
                  diagonalMode={diagonalMode}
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
            Sample rate mismatch / Irrisolto
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-4 inline-flex items-center justify-center rounded-sm bg-red-700 text-white">
              <X className="w-3 h-3" strokeWidth={2.5} />
            </span>
            Limite flussi superato
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-slate-500" />
            Dispositivo bloccato (sola lettura)
          </span>
        </div>
        <span className="text-[11px] font-mono tabular-nums text-slate-500">
          {diagonalMode
            ? 'Modalità Patch Diagonale attiva: 1 click collega fino a 4 canali consecutivi'
            : 'Suggerimento: usa "Patch Diagonale" per collegare rapidamente bus stereo/multicanale'}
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
    | { kind: 'channel'; device: DanteDevice; channelId: number; label: string; isMulticast: boolean; key: string }
  >;
  hoveredTxKey: string | null;
  hoveredRxKey: string | null;
  setHoveredTxKey: (k: string | null) => void;
  setHoveredRxKey: (k: string | null) => void;
  toggleRxDev: (id: string) => void;
  onOpenDeviceView: RoutingMatrixProps['onOpenDeviceView'];
  onClearAllDeviceRx: RoutingMatrixProps['onClearAllDeviceRx'];
  onToggleRoute: RoutingMatrixProps['onToggleRoute'];
  subLookup: Map<string, ResolvedSubscription>;
  pairSummary: Map<string, { total: number; multicast: number; issues: number }>;
  diagonalMode: boolean;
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
  toggleRxDev,
  onOpenDeviceView,
  onClearAllDeviceRx,
  onToggleRoute,
  subLookup,
  pairSummary,
  diagonalMode,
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
              {isRxExpanded && rxDevSubCount > 0 && !rxDev.security.locked && (
                confirmClear ? (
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
                )
              )}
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

        return (
          <tr key={rxRowKey} className="h-[26px]">
            <th
              scope="row"
              onMouseEnter={() => setHoveredRxKey(rxRowKey)}
              className={`sticky left-0 z-10 border-b border-r border-slate-200 dark:border-[#2B3340] pl-7 pr-2.5 py-0 text-left font-normal transition-colors ${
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
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        activeSub
                          ? 'bg-emerald-600'
                          : 'bg-slate-300 dark:bg-slate-700'
                      }`}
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
                    className="font-mono text-[9px] text-slate-400 truncate max-w-[74px]"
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

              return (
                <td
                  key={`${rxRowKey}:${col.key}`}
                  onMouseEnter={() => {
                    setHoveredTxKey(col.key);
                    setHoveredRxKey(rxRowKey);
                  }}
                  className={`border-b border-r border-slate-200 dark:border-[#2B3340] p-0 text-center transition-colors ${
                    isSelf
                      ? 'bg-slate-100/80 dark:bg-[#12161C]'
                      : isHoverCross
                        ? 'bg-cyan-50/75 dark:bg-cyan-950/35'
                        : 'bg-white dark:bg-[#161B22]'
                  }`}
                >
                  <button
                    type="button"
                    disabled={isSelf}
                    onClick={() => onToggleRoute(col.device, col.channelId, rxDev, rxCh.id, diagonalMode)}
                    aria-label={`${resolved ? 'Rimuovi connessione' : 'Connetti'} ${col.label}@${col.device.name} verso ${rxCh.label}@${rxDev.name}`}
                    title={
                      isSelf
                        ? 'Loopback interno non instradabile via rete'
                        : resolved
                          ? `${resolved.detail} (clicca per scollegare)`
                          : `${col.label}@${col.device.name} → ${rxCh.label}@${rxDev.name}${diagonalMode ? ' [Diagonale]' : ''}`
                    }
                    className={`w-[28px] h-[25px] flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-600 ${
                      isSelf ? 'cursor-not-allowed opacity-30' : 'cursor-pointer hover:bg-cyan-100/60 dark:hover:bg-cyan-900/40'
                    }`}
                  >
                    {resolved && visibleByFilter ? (
                      <CrosspointMarker status={resolved.status} />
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

function CrosspointMarker({ status }: { status: ResolvedSubscription['status'] }) {
  if (status === 'connected') {
    return (
      <span className="w-[18px] h-[18px] rounded-[3px] bg-emerald-700 text-white inline-flex items-center justify-center">
        <Check className="w-3 h-3" strokeWidth={3} />
      </span>
    );
  }
  if (status === 'multicast') {
    return (
      <span className="w-[18px] h-[18px] rounded-[3px] bg-sky-700 text-white inline-flex items-center justify-center font-mono text-[10px] font-semibold">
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
