import { useMemo, useState } from 'react';
import { AlertTriangle, Download, Info, Search, Trash2, XCircle } from 'lucide-react';
import type { DanteEvent, EventSeverity } from '../types/dante';

interface EventsViewProps {
  events: DanteEvent[];
  onClearEvents: () => void;
}

export function EventsView({ events, onClearEvents }: EventsViewProps) {
  const [severityFilter, setSeverityFilter] = useState<'all' | EventSeverity>('all');
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return events.filter((e) => {
      if (severityFilter !== 'all' && e.severity !== severityFilter) return false;
      if (!q) return true;
      return (
        e.message.toLowerCase().includes(q) ||
        e.source.toLowerCase().includes(q) ||
        e.category.toLowerCase().includes(q)
      );
    });
  }, [events, severityFilter, query]);

  const exportCsv = () => {
    const header = 'Timestamp,Severity,Category,Source,Message';
    const rows = filtered.map((e) =>
      [
        e.timestamp,
        e.severity,
        e.category,
        `"${e.source.replaceAll('"', '""')}"`,
        `"${e.message.replaceAll('"', '""')}"`,
      ].join(',')
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dante-events-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Cerca negli eventi…"
              aria-label="Cerca eventi"
              className="pl-8 pr-3 py-1.5 w-60 text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-700/40"
            />
          </div>

          <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md">
            {(
              [
                { id: 'all', label: `Tutti (${events.length})` },
                { id: 'info', label: 'Info' },
                { id: 'warning', label: 'Avvisi' },
                { id: 'error', label: 'Errori' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSeverityFilter(opt.id)}
                className={`px-2.5 py-1 text-[12px] font-medium rounded transition-colors whitespace-nowrap ${
                  severityFilter === opt.id
                    ? 'bg-white dark:bg-[#1C222B] text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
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
            onClick={exportCsv}
            disabled={filtered.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium border border-slate-200 dark:border-[#2B3340] rounded-md bg-white dark:bg-[#0D1117] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1C222B] disabled:opacity-40 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Esporta CSV
          </button>
          <button
            type="button"
            onClick={onClearEvents}
            disabled={events.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium border border-slate-200 dark:border-[#2B3340] rounded-md bg-white dark:bg-[#0D1117] text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-40 whitespace-nowrap"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Svuota Registro
          </button>
        </div>
      </div>

      <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg overflow-x-auto">
        <table className="w-full border-collapse text-[12.5px]">
          <thead className="bg-slate-50 dark:bg-[#131820] border-b border-slate-200 dark:border-[#2B3340] text-slate-600 dark:text-slate-400 text-left">
            <tr>
              <th className="py-2.5 px-4 font-semibold w-[160px]">Ora (UTC)</th>
              <th className="py-2.5 px-3 font-semibold w-[100px]">Livello</th>
              <th className="py-2.5 px-3 font-semibold w-[105px]">Categoria</th>
              <th className="py-2.5 px-3 font-semibold w-[170px]">Sorgente</th>
              <th className="py-2.5 px-4 font-semibold">Messaggio</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-[#2B3340]">
            {filtered.map((evt) => (
              <tr key={evt.id} className="hover:bg-slate-50 dark:hover:bg-[#1C222B]">
                <td className="py-2.5 px-4 font-mono text-[11.5px] tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                  {evt.timestamp.replace('T', ' ').slice(0, 19)}
                </td>
                <td className="py-2.5 px-3">
                  {evt.severity === 'error' ? (
                    <span className="inline-flex items-center gap-1 text-red-700 dark:text-red-400 font-medium text-[12px]">
                      <XCircle className="w-3.5 h-3.5" />
                      Errore
                    </span>
                  ) : evt.severity === 'warning' ? (
                    <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium text-[12px]">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      Avviso
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-400 text-[12px]">
                      <Info className="w-3.5 h-3.5" />
                      Info
                    </span>
                  )}
                </td>
                <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400">{evt.category}</td>
                <td className="py-2.5 px-3 font-mono text-[12px] text-slate-800 dark:text-slate-200">
                  {evt.source}
                </td>
                <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300">{evt.message}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {filtered.length === 0 && (
          <div className="p-10 text-center text-[13px] text-slate-500 dark:text-slate-400">
            Nessun evento nel registro per i filtri selezionati.
          </div>
        )}
      </div>
    </div>
  );
}
