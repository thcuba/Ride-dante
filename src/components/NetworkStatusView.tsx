import { AlertTriangle, CheckCircle2, Network } from 'lucide-react';
import type { DanteDevice } from '../types/dante';
import { calculateFlowUsage, detectSubnetMismatches } from '../utils/danteEngine';

interface NetworkStatusViewProps {
  devices: DanteDevice[];
  onOpenDeviceView: (deviceId: string, subTab?: 'network') => void;
}

export function NetworkStatusView({
  devices,
  onOpenDeviceView,
}: NetworkStatusViewProps) {
  const usage = calculateFlowUsage(devices);
  const subnetMismatches = new Set(detectSubnetMismatches(devices));
  const totalTxBandwidth = Object.values(usage).reduce((s, u) => s + u.txBandwidthMbps, 0);
  const totalRxBandwidth = Object.values(usage).reduce((s, u) => s + u.rxBandwidthMbps, 0);
  const firstIp = devices[0]?.primaryNet.ip;
  const primarySubnetLabel = firstIp
    ? `${firstIp.split('.').slice(0, 3).join('.')}.0/24`
    : 'Nessuna subnet rilevata';

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-4 bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg px-4 py-3 text-[13px]">
        <div className="flex flex-wrap items-center gap-3 text-slate-700 dark:text-slate-300">
          <Network className="w-4 h-4 text-cyan-800 dark:text-cyan-400 shrink-0" />
          <span>
            Traffico stimato rete audio:{' '}
            <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {totalTxBandwidth.toFixed(1)} Mbps Tx
            </strong>
            <span className="mx-1.5 text-slate-400">/</span>
            <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {totalRxBandwidth.toFixed(1)} Mbps Rx
            </strong>
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
          <span className="text-[12px] text-slate-500 dark:text-slate-400">
            Subnet primaria: {primarySubnetLabel}
          </span>
        </div>
        {devices.length === 0 ? (
          <span className="text-[12px] text-slate-500 dark:text-slate-400">
            In attesa di nodi di rete
          </span>
        ) : subnetMismatches.size > 0 ? (
          <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-amber-700 dark:text-amber-400">
            <AlertTriangle className="w-4 h-4" />
            {subnetMismatches.size} conflitti di subnet rilevati
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="w-4 h-4" />
            Tutti i nodi attivi sulla stessa subnet
          </span>
        )}
      </div>

      <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg overflow-x-auto">
        <table className="w-full border-collapse text-[12.5px]">
          <thead className="bg-slate-50 dark:bg-[#131820] border-b border-slate-200 dark:border-[#2B3340] text-slate-600 dark:text-slate-400 text-left">
            <tr>
              <th className="py-2.5 px-4 font-semibold">Dispositivo</th>
              <th className="py-2.5 px-3 font-semibold">Link Primario</th>
              <th className="py-2.5 px-3 font-semibold">Link Secondario</th>
              <th className="py-2.5 px-3 font-semibold">Modalità Switch</th>
              <th className="py-2.5 px-3 font-semibold text-right">Flussi Tx</th>
              <th className="py-2.5 px-3 font-semibold text-right">Flussi Rx</th>
              <th className="py-2.5 px-3 font-semibold text-right">Banda Tx / Rx</th>
              <th className="py-2.5 px-3 font-semibold text-right">Errori (Rx/CRC/Drop)</th>
              <th className="py-2.5 px-4 font-semibold text-right">Diagnostica</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-[#2B3340]">
            {devices.map((dev) => {
              const u = usage[dev.id] ?? {
                txFlowsUsed: 0,
                rxFlowsUsed: 0,
                txBandwidthMbps: 0,
                rxBandwidthMbps: 0,
              };
              const isMismatch = subnetMismatches.has(dev.id);
              const isSlowLink = dev.primaryNet.linkUp && dev.primaryNet.linkSpeedMbps === 100;
              const totalErrors =
                dev.primaryNet.rxErrors + dev.primaryNet.crcErrors + dev.primaryNet.droppedPackets;

              return (
                <tr
                  key={dev.id}
                  className="h-[48px] hover:bg-slate-50 dark:hover:bg-[#1C222B] transition-colors"
                >
                  <td className="px-4 font-medium">
                    <button
                      type="button"
                      onClick={() => onOpenDeviceView(dev.id, 'network')}
                      className="text-slate-900 dark:text-slate-100 hover:text-cyan-800 dark:hover:text-cyan-300 hover:underline text-left"
                    >
                      {dev.name}
                    </button>
                    <div className="font-mono text-[11px] text-slate-400">
                      {dev.primaryNet.ip}
                      {isMismatch && (
                        <span className="ml-2 text-amber-700 dark:text-amber-400 font-sans font-medium">
                          Subnet errata
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-3">
                    {!dev.primaryNet.linkUp ? (
                      <span className="inline-flex items-center gap-1 text-red-700 dark:text-red-400 font-medium">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        Link Down
                      </span>
                    ) : isSlowLink ? (
                      <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium font-mono tabular-nums text-[12px]">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        100 Mbps Full
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-mono tabular-nums text-[12px]">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        1 Gbps Full
                      </span>
                    )}
                  </td>
                  <td className="px-3 font-mono tabular-nums text-[12px] text-slate-600 dark:text-slate-400">
                    {dev.switchMode !== 'Redundant'
                      ? 'Non attiva'
                      : dev.secondaryNet.linkUp
                        ? `${dev.secondaryNet.linkSpeedMbps / 1000} Gbps Full`
                        : 'Link Down'}
                  </td>
                  <td className="px-3 text-slate-700 dark:text-slate-300">{dev.switchMode}</td>
                  <td
                    className={`px-3 text-right font-mono tabular-nums ${
                      u.txFlowsUsed > dev.maxTxFlows
                        ? 'text-red-700 dark:text-red-400 font-semibold'
                        : 'text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {u.txFlowsUsed} / {dev.maxTxFlows}
                  </td>
                  <td
                    className={`px-3 text-right font-mono tabular-nums ${
                      u.rxFlowsUsed > dev.maxRxFlows
                        ? 'text-red-700 dark:text-red-400 font-semibold'
                        : 'text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {u.rxFlowsUsed} / {dev.maxRxFlows}
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {u.txBandwidthMbps.toFixed(1)} / {u.rxBandwidthMbps.toFixed(1)} Mbps
                  </td>
                  <td
                    className={`px-3 text-right font-mono tabular-nums ${
                      totalErrors > 0
                        ? 'text-amber-700 dark:text-amber-400 font-medium'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {dev.primaryNet.rxErrors} / {dev.primaryNet.crcErrors} / {dev.primaryNet.droppedPackets}
                  </td>
                  <td className="px-4 text-right">
                    <button
                      type="button"
                      onClick={() => onOpenDeviceView(dev.id, 'network')}
                      className="text-[11.5px] font-medium text-cyan-800 dark:text-cyan-300 hover:underline whitespace-nowrap"
                    >
                      IP Config
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {devices.length === 0 && (
          <div className="p-10 text-center text-[13px] text-slate-500 dark:text-slate-400">
            Nessuna interfaccia dispositivo da monitorare. Esegui una scansione mDNS / ARC da Linux Host oppure aggiungi un nodo manuale.
          </div>
        )}
      </div>
    </div>
  );
}
