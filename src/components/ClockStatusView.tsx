import { AlertTriangle, CheckCircle2, Clock, Radio } from 'lucide-react';
import type { ComputedClockState, DanteDevice } from '../types/dante';

interface ClockStatusViewProps {
  devices: DanteDevice[];
  clockStates: Record<string, ComputedClockState>;
  onTogglePreferredLeader: (deviceId: string) => void;
  onToggleSyncToExternal: (deviceId: string) => void;
  onOpenDeviceView: (deviceId: string, subTab?: 'config' | 'status') => void;
}

export function ClockStatusView({
  devices,
  clockStates,
  onTogglePreferredLeader,
  onToggleSyncToExternal,
  onOpenDeviceView,
}: ClockStatusViewProps) {
  const leaderDevice = devices.find(
    (d) => clockStates[d.id]?.role === 'Leader' || clockStates[d.id]?.role === 'External'
  );

  return (
    <div className="flex flex-col gap-4">
      {/* Unboxed BMCA Summary Line */}
      <div className="flex flex-wrap items-center justify-between gap-4 bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg px-4 py-3 text-[13px]">
        <div className="flex flex-wrap items-center gap-3 text-slate-700 dark:text-slate-300">
          <Clock className="w-4 h-4 text-cyan-800 dark:text-cyan-400 shrink-0" />
          <span>
            Clock Leader attivo:{' '}
            <strong className="font-mono text-slate-900 dark:text-slate-100">
              {leaderDevice ? leaderDevice.name : 'Nessuno'}
            </strong>
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
          <span className="font-mono text-[12px] tabular-nums">
            MAC: {leaderDevice?.primaryNet.mac && leaderDevice.primaryNet.mac !== '00:00:00:00:00:00' ? leaderDevice.primaryNet.mac : 'N/D'}
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
          <span className="text-[12px] text-slate-500 dark:text-slate-400">
            Protocollo: IEEE 1588 PTPv2 (BMCA automatico)
          </span>
        </div>
        <span className="text-[12px] text-slate-500 dark:text-slate-400">
          Modifica Preferred Leader o Sync to External per ricalcolare l’elezione in tempo reale
        </span>
      </div>

      {/* High-density Clock Status Table */}
      <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg overflow-x-auto">
        <table className="w-full border-collapse text-[12.5px]">
          <thead className="bg-slate-50 dark:bg-[#131820] border-b border-slate-200 dark:border-[#2B3340] text-slate-600 dark:text-slate-400 text-left">
            <tr>
              <th className="py-2.5 px-4 font-semibold">Dispositivo</th>
              <th className="py-2.5 px-3 font-semibold">Stato Sync</th>
              <th className="py-2.5 px-3 font-semibold">Clock Source / Leader</th>
              <th className="py-2.5 px-3 font-semibold text-center">Preferred Leader</th>
              <th className="py-2.5 px-3 font-semibold text-center">Enable Sync to External</th>
              <th className="py-2.5 px-3 font-semibold text-right">Offset (µs)</th>
              <th className="py-2.5 px-3 font-semibold text-right">Jitter (µs)</th>
              <th className="py-2.5 px-3 font-semibold text-right">Freq. (ppm)</th>
              <th className="py-2.5 px-4 font-semibold text-right">Cambi GM</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-[#2B3340]">
            {devices.map((dev) => {
              const state = clockStates[dev.id];
              const isLeader = state?.role === 'Leader' || state?.role === 'External';
              const isError = state?.role === 'Sync Error';

              return (
                <tr
                  key={dev.id}
                  className={`h-[42px] transition-colors ${
                    isLeader
                      ? 'bg-cyan-50/45 dark:bg-cyan-950/20'
                      : 'hover:bg-slate-50 dark:hover:bg-[#1C222B]'
                  }`}
                >
                  <td className="px-4 font-medium">
                    <button
                      type="button"
                      onClick={() => onOpenDeviceView(dev.id, 'config')}
                      className="text-slate-900 dark:text-slate-100 hover:text-cyan-800 dark:hover:text-cyan-300 hover:underline text-left"
                    >
                      {dev.name}
                    </button>
                    <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      {dev.sampleRate / 1000} kHz · Dominio {dev.clock.domain}
                    </div>
                  </td>
                  <td className="px-3">
                    {isError ? (
                      <span className="inline-flex items-center gap-1.5 text-red-700 dark:text-red-400 font-medium">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        Sync Error
                      </span>
                    ) : state?.role === 'External' ? (
                      <span className="inline-flex items-center gap-1.5 text-cyan-800 dark:text-cyan-300 font-semibold">
                        <Radio className="w-3.5 h-3.5" />
                        Leader (External)
                      </span>
                    ) : state?.role === 'Leader' ? (
                      <span className="inline-flex items-center gap-1.5 text-cyan-800 dark:text-cyan-300 font-semibold">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Clock Leader
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-medium">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Follower (Sync)
                      </span>
                    )}
                  </td>
                  <td className="px-3 font-mono text-[12px] text-slate-700 dark:text-slate-300">
                    <div>{state?.leaderDeviceName ?? '-'}</div>
                    <div className="text-[10.5px] text-slate-400">
                      {state?.leaderMac && state.leaderMac !== '00:00:00:00:00:00' ? state.leaderMac : 'MAC N/D'}
                    </div>
                  </td>
                  <td className="px-3 text-center">
                    <label className="inline-flex items-center justify-center cursor-pointer p-1">
                      <input
                        type="checkbox"
                        checked={dev.clock.preferredLeader}
                        onChange={() => onTogglePreferredLeader(dev.id)}
                        aria-label={`Preferred Leader per ${dev.name}`}
                        className="w-4 h-4 accent-cyan-700 cursor-pointer"
                      />
                    </label>
                  </td>
                  <td className="px-3 text-center">
                    <label className="inline-flex items-center justify-center cursor-pointer p-1">
                      <input
                        type="checkbox"
                        checked={dev.clock.syncToExternal}
                        onChange={() => onToggleSyncToExternal(dev.id)}
                        aria-label={`Enable Sync to External per ${dev.name}`}
                        className="w-4 h-4 accent-cyan-700 cursor-pointer"
                      />
                    </label>
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {isLeader ? '0.00' : dev.clock.offsetUs.toFixed(2)}
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {dev.clock.jitterUs.toFixed(2)}
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {isLeader ? '0.0' : (dev.clock.frequencyOffsetPpm >= 0 ? '+' : '') + dev.clock.frequencyOffsetPpm.toFixed(1)}
                  </td>
                  <td className="px-4 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    {dev.clock.grandmasterChanges}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {devices.length === 0 && (
          <div className="p-10 text-center text-[13px] text-slate-500 dark:text-slate-400">
            Nessun dispositivo Dante presente. Esegui una scansione mDNS / ARC da Linux Host oppure aggiungi un nodo manuale.
          </div>
        )}
      </div>
    </div>
  );
}
