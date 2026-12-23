import { useMemo, useState } from 'react';
import { Lightbulb, Lock, Plus, RefreshCw, Search, Unlock } from 'lucide-react';
import type { DanteDevice } from '../types/dante';

interface DeviceInfoViewProps {
  devices: DanteDevice[];
  onToggleIdentify: (deviceId: string) => void;
  onSyncDevice?: (ip: string) => Promise<{ ok: boolean; note: string }>;
  onOpenDeviceView: (
    deviceId: string,
    subTab?: 'receive' | 'transmit' | 'status' | 'config' | 'network' | 'aes67'
  ) => void;
  onOpenAddDevice: () => void;
}

export function DeviceInfoView({
  devices,
  onToggleIdentify,
  onSyncDevice,
  onOpenDeviceView,
  onOpenAddDevice,
}: DeviceInfoViewProps) {
  const [query, setQuery] = useState('');
  const [syncingId, setSyncingId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return devices;
    return devices.filter(
      (d) =>
        d.name.toLowerCase().includes(q) ||
        d.model.toLowerCase().includes(q) ||
        d.manufacturer.toLowerCase().includes(q) ||
        d.primaryNet.ip.includes(q)
    );
  }, [devices, query]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg px-4 py-2.5">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Cerca nome, modello, produttore o IP…"
            aria-label="Cerca dispositivi"
            className="pl-8 pr-3 py-1.5 w-72 text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-700/40"
          />
        </div>
        <button
          type="button"
          onClick={onOpenAddDevice}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium text-slate-800 dark:text-slate-100 bg-slate-100 hover:bg-slate-200 dark:bg-[#1C222B] dark:hover:bg-[#262E3B] border border-slate-200 dark:border-[#2B3340] rounded-md whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          Aggiungi Dispositivo
        </button>
      </div>

      <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg overflow-x-auto">
        <table className="w-full border-collapse text-[12.5px]">
          <thead className="bg-slate-50 dark:bg-[#131820] border-b border-slate-200 dark:border-[#2B3340] text-slate-600 dark:text-slate-400 text-left">
            <tr>
              <th className="py-2.5 px-4 font-semibold">Dispositivo</th>
              <th className="py-2.5 px-3 font-semibold">Produttore / Modello</th>
              <th className="py-2.5 px-3 font-semibold">IP Primario / Secondario</th>
              <th className="py-2.5 px-3 font-semibold">Firmware / Dante</th>
              <th className="py-2.5 px-3 font-semibold text-right">Formato Audio</th>
              <th className="py-2.5 px-3 font-semibold text-right">Latenza</th>
              <th className="py-2.5 px-3 font-semibold">AES67</th>
              <th className="py-2.5 px-3 font-semibold">Lock</th>
              <th className="py-2.5 px-4 font-semibold text-right">Azioni</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-[#2B3340]">
            {filtered.map((dev) => (
              <tr
                key={dev.id}
                className="h-[46px] hover:bg-slate-50 dark:hover:bg-[#1C222B] transition-colors"
              >
                <td className="px-4 font-medium">
                  <button
                    type="button"
                    onClick={() => onOpenDeviceView(dev.id, 'config')}
                    className="text-slate-900 dark:text-slate-100 hover:text-cyan-800 dark:hover:text-cyan-300 hover:underline text-left"
                  >
                    {dev.name}
                  </button>
                  <div className="text-[11px] font-mono text-slate-400">
                    {dev.txChannels.length} Tx · {dev.rxChannels.length} Rx · {dev.switchMode}
                    {dev.lastSyncStatus && (
                      <span
                        className={
                          dev.lastSyncStatus === 'ack'
                            ? ' text-emerald-700 dark:text-emerald-400'
                            : dev.lastSyncStatus === 'nack'
                              ? ' text-red-700 dark:text-red-400'
                              : ' text-amber-700 dark:text-amber-400'
                        }
                      >
                        {' · UDP '}
                        {dev.lastSyncStatus.toUpperCase()}
                      </span>
                    )}
                  </div>
                </td>
                <td className="px-3 text-slate-700 dark:text-slate-300">
                  <div>{dev.model}</div>
                  <div className="text-[11px] text-slate-500">{dev.manufacturer}</div>
                </td>
                <td className="px-3 font-mono text-[11.5px] tabular-nums text-slate-700 dark:text-slate-300">
                  <div>
                    P: {dev.primaryNet.ip}{' '}
                    <span className="text-slate-400">({dev.primaryNet.mode})</span>
                  </div>
                  <div className="text-slate-500">
                    S: {dev.switchMode === 'Redundant' ? (dev.secondaryNet.ip || 'N/D') : 'Disabilitata'}
                  </div>
                </td>
                <td className="px-3 font-mono text-[11.5px] text-slate-600 dark:text-slate-400">
                  <div>FW {dev.firmwareVersion}</div>
                  <div className="text-slate-400">Dante {dev.danteVersion}</div>
                </td>
                <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                  <div>{dev.sampleRate / 1000} kHz</div>
                  <div className="text-[11px] text-slate-400">{dev.encoding}</div>
                </td>
                <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                  {dev.latencyMs.toFixed(2)} ms
                </td>
                <td className="px-3 text-[12px]">
                  <span
                    className={
                      dev.aes67.enabled
                        ? 'text-cyan-800 dark:text-cyan-300 font-medium'
                        : 'text-slate-500 dark:text-slate-400'
                    }
                  >
                    {dev.aes67.enabled ? 'Attivo' : 'Disattivo'}
                  </span>
                </td>
                <td className="px-3 text-[12px]">
                  {dev.security.locked ? (
                    <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium">
                      <Lock className="w-3.5 h-3.5" />
                      Bloccato
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
                      <Unlock className="w-3.5 h-3.5" />
                      Aperto
                    </span>
                  )}
                </td>
                <td className="px-4 text-right">
                  <div className="inline-flex items-center gap-2">
                    {onSyncDevice && (
                      <button
                        type="button"
                        disabled={syncingId === dev.id}
                        onClick={async () => {
                          setSyncingId(dev.id);
                          try {
                            await onSyncDevice(dev.primaryNet.ip);
                          } finally {
                            setSyncingId(null);
                          }
                        }}
                        title="Leggi nome, canali e sottoscrizioni reali via UDP 4440"
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border bg-white dark:bg-[#0D1117] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#2B3340] hover:bg-slate-50 dark:hover:bg-[#1C222B] disabled:opacity-50 whitespace-nowrap"
                      >
                        <RefreshCw className={`w-3 h-3 ${syncingId === dev.id ? 'animate-spin' : ''}`} />
                        Sync
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onToggleIdentify(dev.id)}
                      aria-pressed={dev.identifying}
                      title="Invia comando Identify (lampeggio LED pannello frontale)"
                      className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap ${
                        dev.identifying
                          ? 'bg-amber-500 text-slate-950 border-amber-500'
                          : 'bg-white dark:bg-[#0D1117] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#2B3340] hover:bg-slate-50 dark:hover:bg-[#1C222B]'
                      }`}
                    >
                      <Lightbulb className="w-3 h-3" />
                      {dev.identifying ? 'Identificazione…' : 'Identify'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenDeviceView(dev.id, 'config')}
                      className="px-2.5 py-1 text-[11px] font-medium text-cyan-800 dark:text-cyan-300 hover:underline whitespace-nowrap"
                    >
                      Device View
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {filtered.length === 0 && (
          <div className="p-10 text-center text-[13px] text-slate-500 dark:text-slate-400">
            {devices.length === 0
              ? 'Nessun dispositivo Dante presente sulla rete. Avvia una scansione mDNS / ARC in Linux Host oppure aggiungi un nodo.'
              : `Nessun dispositivo trovato per “${query}”.`}
          </div>
        )}
      </div>
    </div>
  );
}
