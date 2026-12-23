import { useEffect, useState } from 'react';
import {
  Activity,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Radio,
  RefreshCw,
  Send,
  Server,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  DanteDevice,
  LinuxHostInterface,
  LinuxScanResult,
  SavedPresetRecord,
} from '../types/dante';
import { generateLinuxCommands } from '../utils/danteEngine';
import type { CapturedProtocolPacket } from '../utils/danteProtocol';

interface ArcProbeResponse {
  status: 'reply' | 'timeout' | 'error';
  targetIp: string;
  port: number;
  txHex: string;
  rxHex?: string;
  decodedName?: string;
  rttMs?: number;
  note: string;
  error?: string;
}

interface MdnsBrowseResponse {
  status: 'ok' | 'sandbox';
  service: string;
  multicastAddress: string;
  queryHex: string;
  responses: Array<{ fromIp: string; size: number; textPreview: string }>;
  note: string;
}

type LinuxSubTab = 'interfaces' | 'inspector' | 'presets';

interface LinuxHostViewProps {
  devices: DanteDevice[];
  savedPresets: SavedPresetRecord[];
  packets: CapturedProtocolPacket[];
  liveUdpEnabled: boolean;
  onRefreshPresets: () => void;
  onExportXml: () => void;
  onImportXmlText: (xml: string) => void;
  onDeletePreset: (id: string) => void;
  onClearPackets: () => void;
  onAddPacket: (packet: CapturedProtocolPacket) => void;
  onAddPackets: (packets: CapturedProtocolPacket[]) => void;
  onMergeDevices: (devices: DanteDevice[]) => void;
  onSyncDeviceByIp: (ip: string) => Promise<{ ok: boolean; note: string }>;
  onLogLinuxEvent: (message: string, severity?: 'info' | 'warning') => void;
}

export function LinuxHostView({
  devices,
  savedPresets,
  packets,
  liveUdpEnabled,
  onRefreshPresets,
  onExportXml,
  onImportXmlText,
  onDeletePreset,
  onClearPackets,
  onAddPacket,
  onAddPackets,
  onMergeDevices,
  onSyncDeviceByIp,
  onLogLinuxEvent,
}: LinuxHostViewProps) {
  const [subTab, setSubTab] = useState<LinuxSubTab>('interfaces');
  const [hostname, setHostname] = useState('linux-audio');
  const [platform, setPlatform] = useState('Linux');
  const [interfaces, setInterfaces] = useState<LinuxHostInterface[]>([]);
  const [selectedIface, setSelectedIface] = useState('eth0');
  const [aes67Prefix, setAes67Prefix] = useState('239.69');
  const [loadingIfaces, setLoadingIfaces] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState<LinuxScanResult | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Packet Inspector & UDP probe state
  const [probeIp, setProbeIp] = useState('127.0.0.1');
  const [probing, setProbing] = useState(false);
  const [syncingIp, setSyncingIp] = useState(false);
  const [probeResult, setProbeResult] = useState<ArcProbeResponse | null>(null);
  const [browsingMdns, setBrowsingMdns] = useState(false);
  const [mdnsResult, setMdnsResult] = useState<MdnsBrowseResponse | null>(null);
  const [expandedPktId, setExpandedPktId] = useState<string | null>(null);
  const [protoFilter, setProtoFilter] = useState<'ALL' | CapturedProtocolPacket['protocol']>('ALL');

  const loadInterfaces = async () => {
    setLoadingIfaces(true);
    try {
      const res = await fetch('/api/network/interfaces');
      if (!res.ok) throw new Error('HTTP error');
      const data = await res.json();
      setHostname(data.hostname || 'linux-host');
      setPlatform(data.platform || 'Linux');
      const list: LinuxHostInterface[] = Array.isArray(data.interfaces) ? data.interfaces : [];
      setInterfaces(list);
      const preferred = list.find((i) => !i.internal) ?? list[0];
      if (preferred) setSelectedIface(preferred.name);
    } catch {
      setInterfaces([]);
    } finally {
      setLoadingIfaces(false);
    }
  };

  useEffect(() => {
    loadInterfaces();
    onRefreshPresets();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runNetworkScan = async () => {
    setScanning(true);
    try {
      const res = await fetch('/api/dante/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ interfaceName: selectedIface }),
      });
      if (!res.ok) throw new Error('Errore scansione');
      const data = await res.json();
      setScanResult(data as LinuxScanResult);
      if (Array.isArray(data.packets)) {
        onAddPackets(data.packets);
      }
      const discoveredDevices: DanteDevice[] = Array.isArray(data.devices) ? data.devices : [];
      if (discoveredDevices.length > 0) {
        onMergeDevices(discoveredDevices);
      }
      onLogLinuxEvent(
        `Scansione rete Linux su ${data.interfaceUsed}: modalità ${data.mode}, ${discoveredDevices.length} nodi Dante interrogati via ARC/mDNS.`,
        discoveredDevices.length > 0 || data.avahiAvailable ? 'info' : 'warning'
      );
    } catch {
      onLogLinuxEvent('Impossibile contattare il servizio locale /api/dante/discover.', 'warning');
    } finally {
      setScanning(false);
    }
  };

  const runDirectIpSync = async () => {
    const ip = probeIp.trim();
    if (!ip) return;
    setSyncingIp(true);
    setProbeResult(null);
    const res = await onSyncDeviceByIp(ip);
    setProbeResult({
      status: res.ok ? 'reply' : 'timeout',
      targetIp: ip,
      port: 4440,
      txHex: '',
      note: res.note,
    });
    setSyncingIp(false);
  };

  const runArcProbe = async (e: React.FormEvent) => {
    e.preventDefault();
    setProbing(true);
    setProbeResult(null);
    try {
      const res = await fetch('/api/dante/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip: probeIp.trim(), timeoutMs: 800 }),
      });
      const data: ArcProbeResponse = await res.json();
      if (!res.ok) {
        setProbeResult({
          status: 'error',
          targetIp: probeIp.trim(),
          port: 4440,
          txHex: '',
          note: data.error || 'Richiesta non valida.',
        });
        return;
      }
      setProbeResult(data);
      onAddPacket({
        id: `pkt-${Date.now()}-tx`,
        timestamp: new Date().toISOString(),
        direction: 'TX',
        protocol: 'ARC',
        port: 4440,
        target: `${data.targetIp}:4440`,
        opcodeName: 'GET_DEVICE_NAME',
        length: 10,
        summary: `Probe UDP ARC GetDeviceName (0x1002) → ${data.targetIp}:4440`,
        hexDump: data.txHex,
      });
      if (data.rxHex) {
        onAddPacket({
          id: `pkt-${Date.now()}-rx`,
          timestamp: new Date().toISOString(),
          direction: 'RX',
          protocol: 'ARC',
          port: 4440,
          target: `${data.targetIp}:4440`,
          opcodeName: 'GET_DEVICE_NAME_REPLY',
          length: data.rxHex.split('\n').length * 16,
          summary: data.decodedName
            ? `Risposta ARC: "${data.decodedName}" (${data.rttMs ?? 0} ms)`
            : `Risposta UDP ricevuta (${data.rttMs ?? 0} ms)`,
          hexDump: data.rxHex,
        });
      }
      onLogLinuxEvent(data.note, data.status === 'reply' ? 'info' : 'warning');
    } catch {
      setProbeResult({
        status: 'error',
        targetIp: probeIp.trim(),
        port: 4440,
        txHex: '',
        note: 'Impossibile raggiungere il backend locale /api/dante/probe.',
      });
    } finally {
      setProbing(false);
    }
  };

  const runMdnsBrowse = async () => {
    setBrowsingMdns(true);
    setMdnsResult(null);
    try {
      const res = await fetch('/api/dante/mdns-browse', { method: 'POST' });
      const data: MdnsBrowseResponse = await res.json();
      setMdnsResult(data);
      onAddPacket({
        id: `pkt-${Date.now()}-mdns`,
        timestamp: new Date().toISOString(),
        direction: 'TX',
        protocol: 'mDNS',
        port: 5353,
        target: data.multicastAddress,
        opcodeName: 'PTR_QUERY',
        length: 41,
        summary: `Query mDNS PTR ${data.service} (${data.responses.length} risposte)`,
        hexDump: data.queryHex,
      });
      onLogLinuxEvent(data.note, data.status === 'ok' ? 'info' : 'warning');
    } catch {
      onLogLinuxEvent('Impossibile eseguire query mDNS raw sul backend.', 'warning');
    } finally {
      setBrowsingMdns(false);
    }
  };

  const commands = generateLinuxCommands(selectedIface, aes67Prefix);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // Clipboard fallback ignored if blocked in iframe
    }
  };

  const handleFileImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onImportXmlText(reader.result);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const filteredPackets =
    protoFilter === 'ALL' ? packets : packets.filter((p) => p.protocol === protoFilter);

  return (
    <div className="flex flex-col gap-5">
      {/* Sub-navigation bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-[#2B3340]">
        <div role="tablist" aria-label="Sezioni Linux Host" className="flex items-center gap-6">
          {(
            [
              { id: 'interfaces', label: 'Interfacce & CLI', icon: Server },
              { id: 'inspector', label: `Packet Inspector (${packets.length})`, icon: Activity },
              { id: 'presets', label: `Preset XML (${savedPresets.length})`, icon: Download },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = subTab === item.id;
            return (
              <button
                key={item.id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => setSubTab(item.id)}
                className={`relative inline-flex items-center gap-2 pb-2.5 text-[13px] font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'text-cyan-800 dark:text-cyan-300'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {item.label}
                {active && (
                  <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-cyan-700 dark:bg-cyan-400" />
                )}
              </button>
            );
          })}
        </div>
        <span className="pb-2 text-[12px] font-mono text-slate-500">
          {hostname} · {platform} · UDP Live {liveUdpEnabled ? 'ON' : 'OFF'}
        </span>
      </div>

      {/* TAB 1: Interfaces & CLI */}
      {subTab === 'interfaces' && (
        <div className="flex flex-col gap-5">
          <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg p-5 flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                  Interfacce di Rete Host Linux
                </h2>
                <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Rilevamento reale via <span className="font-mono">os.networkInterfaces()</span> sul server locale.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={loadInterfaces}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium border border-slate-200 dark:border-[#2B3340] rounded-md bg-white dark:bg-[#0D1117] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1C222B]"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingIfaces ? 'animate-spin' : ''}`} />
                  Aggiorna
                </button>
                <button
                  type="button"
                  onClick={runNetworkScan}
                  disabled={scanning}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium text-white bg-cyan-800 hover:bg-cyan-900 dark:bg-cyan-500 dark:text-slate-950 dark:hover:bg-cyan-400 rounded-md disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-400"
                >
                  <Terminal className="w-3.5 h-3.5" />
                  {scanning ? 'Scansione in corso…' : 'Scansione mDNS / ARC'}
                </button>
              </div>
            </div>

            <div className="border border-slate-200 dark:border-[#2B3340] rounded-md overflow-x-auto">
              <table className="w-full border-collapse text-[12px]">
                <thead className="bg-slate-50 dark:bg-[#131820] border-b border-slate-200 dark:border-[#2B3340] text-slate-600 dark:text-slate-400 text-left">
                  <tr>
                    <th className="py-2 px-3 font-semibold">Usa</th>
                    <th className="py-2 px-3 font-semibold">Interfaccia</th>
                    <th className="py-2 px-3 font-semibold">Indirizzo IPv4</th>
                    <th className="py-2 px-3 font-semibold">Netmask</th>
                    <th className="py-2 px-3 font-semibold">MAC Address</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-[#2B3340] font-mono tabular-nums">
                  {interfaces.map((iface) => (
                    <tr
                      key={`${iface.name}-${iface.address}`}
                      className={`hover:bg-slate-50 dark:hover:bg-[#1C222B] ${
                        selectedIface === iface.name ? 'bg-cyan-50/50 dark:bg-cyan-950/25' : ''
                      }`}
                    >
                      <td className="py-2 px-3">
                        <input
                          type="radio"
                          name="linux-iface"
                          checked={selectedIface === iface.name}
                          onChange={() => setSelectedIface(iface.name)}
                          aria-label={`Seleziona interfaccia ${iface.name}`}
                          className="accent-cyan-700 cursor-pointer"
                        />
                      </td>
                      <td className="py-2 px-3 font-medium text-slate-900 dark:text-slate-100">
                        {iface.name}{' '}
                        {iface.internal && (
                          <span className="font-sans text-[11px] text-slate-400">(loopback)</span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-slate-700 dark:text-slate-300">{iface.address}</td>
                      <td className="py-2 px-3 text-slate-500">{iface.netmask}</td>
                      <td className="py-2 px-3 text-slate-500">{iface.mac}</td>
                    </tr>
                  ))}
                  {!loadingIfaces && interfaces.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-6 text-center font-sans text-slate-500">
                        Nessuna interfaccia IPv4 rilevata dal backend locale.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {scanResult && (
              <div className="border border-slate-200 dark:border-[#2B3340] bg-slate-50 dark:bg-[#0D1117] rounded-md p-3.5 text-[12px] flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    Esito scansione su <span className="font-mono">{scanResult.interfaceUsed}</span>
                  </span>
                  <span className="text-[11px] font-mono text-slate-500">
                    Avahi: {scanResult.avahiAvailable ? 'OK' : 'assente'} · PTP4L:{' '}
                    {scanResult.ptp4lAvailable ? 'OK' : 'assente'} · PipeWire:{' '}
                    {scanResult.pipewireAvailable ? 'OK' : 'assente'}
                  </span>
                </div>
                <ul className="list-disc pl-5 space-y-1 text-slate-700 dark:text-slate-300">
                  {scanResult.notes.map((n, i) => (
                    <li key={i}>{n}</li>
                  ))}
                </ul>
                {scanResult.rawOutput && (
                  <pre className="mt-1 p-2.5 bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded text-[11px] font-mono overflow-x-auto">
                    {scanResult.rawOutput}
                  </pre>
                )}
              </div>
            )}
          </section>

          <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg p-5 flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                  Configurazione Terminale Linux per Reti Dante / AES67
                </h2>
                <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Comandi generati dinamicamente per l’interfaccia <span className="font-mono">{selectedIface}</span>.
                </p>
              </div>
              <label className="flex items-center gap-2 text-[12px] text-slate-600 dark:text-slate-300">
                Prefisso Multicast AES67:
                <input
                  type="text"
                  value={aes67Prefix}
                  onChange={(e) => setAes67Prefix(e.target.value)}
                  className="w-24 px-2 py-1 font-mono text-[12px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {[
                { key: 'discovery', title: '01. Scoperta mDNS con Avahi', code: commands.discovery },
                { key: 'firewall', title: '02. Regole Firewall UFW (Porte Dante & PTP)', code: commands.firewall },
                { key: 'ptp', title: '03. Clock Sync IEEE 1588 con linuxptp', code: commands.ptp },
                { key: 'pipewire', title: '04. Bridge AES67 / SAP su PipeWire', code: commands.pipewireAes67 },
                { key: 'qos', title: '05. Link Tuning (EEE Off & Route Multicast)', code: commands.qos },
              ].map((item) => (
                <div
                  key={item.key}
                  className="border border-slate-200 dark:border-[#2B3340] rounded-md overflow-hidden flex flex-col"
                >
                  <div className="flex items-center justify-between px-3 py-2 bg-slate-50 dark:bg-[#131820] border-b border-slate-200 dark:border-[#2B3340]">
                    <span className="text-[12px] font-semibold text-slate-800 dark:text-slate-200">
                      {item.title}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyText(item.key, item.code)}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-cyan-800 dark:text-cyan-300 hover:underline"
                    >
                      {copiedKey === item.key ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          Copiato
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          Copia
                        </>
                      )}
                    </button>
                  </div>
                  <pre className="p-3 bg-slate-950 text-slate-100 text-[11px] font-mono leading-relaxed overflow-x-auto flex-1">
                    {item.code}
                  </pre>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: Packet Inspector & Real UDP Probes */}
      {subTab === 'inspector' && (
        <div className="flex flex-col gap-5">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Real UDP ARC Probe */}
            <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg p-5 flex flex-col gap-3">
              <div>
                <h2 className="text-[14px] font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Send className="w-4 h-4 text-cyan-800 dark:text-cyan-400" />
                  Probe ARC Diretto (UDP 4440)
                </h2>
                <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Invia un vero pacchetto binario Dante <span className="font-mono">0x27FF / opcode 0x1002 (GetDeviceName)</span> verso un IP sulla LAN tramite socket UDP Node.js.
                </p>
              </div>
              <form onSubmit={runArcProbe} className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={probeIp}
                  onChange={(e) => setProbeIp(e.target.value)}
                  placeholder="es. 192.168.10.20"
                  aria-label="Indirizzo IPv4 destinazione probe ARC"
                  className="flex-1 min-w-[160px] px-3 py-1.5 font-mono text-[12.5px] bg-slate-50 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
                />
                <button
                  type="submit"
                  disabled={probing || syncingIp}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[12px] font-medium text-white bg-cyan-800 hover:bg-cyan-900 dark:bg-cyan-500 dark:text-slate-950 dark:hover:bg-cyan-400 rounded-md disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-400 whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" />
                  {probing ? 'Invio…' : 'Probe Nome'}
                </button>
                <button
                  type="button"
                  onClick={runDirectIpSync}
                  disabled={probing || syncingIp}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[12px] font-medium text-slate-800 dark:text-slate-100 bg-white dark:bg-[#0D1117] hover:bg-slate-50 dark:hover:bg-[#1C222B] border border-slate-300 dark:border-[#2B3340] rounded-md disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingIp ? 'animate-spin' : ''}`} />
                  {syncingIp ? 'Sincronizzo…' : 'Connetti Nodo IP'}
                </button>
              </form>
              {probeResult && (
                <div className="border border-slate-200 dark:border-[#2B3340] bg-slate-50 dark:bg-[#0D1117] rounded-md p-3 flex flex-col gap-2 text-[12px]">
                  <p className={probeResult.status === 'reply' ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-slate-700 dark:text-slate-300'}>
                    {probeResult.note}
                  </p>
                  {probeResult.txHex && (
                    <pre className="p-2 bg-slate-950 text-slate-100 rounded font-mono text-[10.5px] overflow-x-auto">
                      {probeResult.txHex}
                    </pre>
                  )}
                  {probeResult.rxHex && (
                    <pre className="p-2 bg-slate-950 text-emerald-300 rounded font-mono text-[10.5px] overflow-x-auto">
                      {probeResult.rxHex}
                    </pre>
                  )}
                </div>
              )}
            </section>

            {/* Real Raw mDNS Browse */}
            <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg p-5 flex flex-col gap-3">
              <div>
                <h2 className="text-[14px] font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Radio className="w-4 h-4 text-cyan-800 dark:text-cyan-400" />
                  Query mDNS Raw (UDP 5353)
                </h2>
                <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Costruisce e invia una query DNS-SD PTR RFC-6762 per <span className="font-mono">_netaudio-arc._udp.local</span> a <span className="font-mono">224.0.0.251:5353</span> senza dipendere da Avahi.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={runMdnsBrowse}
                  disabled={browsingMdns}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[12px] font-medium text-white bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-white rounded-md disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-400 whitespace-nowrap"
                >
                  <Radio className="w-3.5 h-3.5" />
                  {browsingMdns ? 'Ascolto 1,1 s…' : 'Query mDNS Raw'}
                </button>
              </div>
              {mdnsResult && (
                <div className="border border-slate-200 dark:border-[#2B3340] bg-slate-50 dark:bg-[#0D1117] rounded-md p-3 flex flex-col gap-2 text-[12px]">
                  <p className="text-slate-700 dark:text-slate-300">{mdnsResult.note}</p>
                  <pre className="p-2 bg-slate-950 text-slate-100 rounded font-mono text-[10.5px] overflow-x-auto">
                    {mdnsResult.queryHex}
                  </pre>
                  {mdnsResult.responses.length > 0 && (
                    <ul className="divide-y divide-slate-200 dark:divide-[#2B3340] font-mono text-[11px]">
                      {mdnsResult.responses.map((r, i) => (
                        <li key={i} className="py-1.5">
                          <strong>{r.fromIp}</strong> ({r.size} B): {r.textPreview}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </section>
          </div>

          {/* Captured Binary Protocol Stream */}
          <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg p-5 flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                  Cattura Frame Binari (ARC / mDNS / SAP-SDP)
                </h2>
                <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Ogni azione su Routing, rinomina dispositivo o etichetta canale codifica il pacchetto Dante ARC reale in formato <span className="font-mono">0x27FF</span>. Clicca una riga per l’hex dump.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label="Filtra protocollo"
                  className="flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
                >
                  {(['ALL', 'ARC', 'mDNS', 'SAP/SDP'] as const).map((pf) => (
                    <button
                      key={pf}
                      type="button"
                      onClick={() => setProtoFilter(pf)}
                      className={`px-2.5 py-1 text-[11.5px] font-medium rounded ${
                        protoFilter === pf
                          ? 'bg-white dark:bg-[#1C222B] text-slate-900 dark:text-slate-100'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {pf === 'ALL' ? 'Tutti' : pf}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={onClearPackets}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1C222B]"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Svuota
                </button>
              </div>
            </div>

            <div className="border border-slate-200 dark:border-[#2B3340] rounded-md overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[12px]">
                  <thead className="bg-slate-50 dark:bg-[#131820] border-b border-slate-200 dark:border-[#2B3340] text-left text-slate-600 dark:text-slate-400">
                    <tr>
                      <th className="py-2 px-3 w-8" />
                      <th className="py-2 px-3 font-semibold">Ora</th>
                      <th className="py-2 px-3 font-semibold">Dir</th>
                      <th className="py-2 px-3 font-semibold">Proto</th>
                      <th className="py-2 px-3 font-semibold">Destinazione</th>
                      <th className="py-2 px-3 font-semibold">Opcode</th>
                      <th className="py-2 px-3 font-semibold text-right">Byte</th>
                      <th className="py-2 px-3 font-semibold">Riepilogo Decodificato</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-[#2B3340]">
                    {filteredPackets.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-8 text-center text-slate-500">
                          Nessun pacchetto catturato. Modifica un incrocio in Routing oppure invia un Probe ARC qui sopra.
                        </td>
                      </tr>
                    ) : (
                      filteredPackets.map((pkt) => {
                        const isOpen = expandedPktId === pkt.id;
                        return (
                          <PacketRow
                            key={pkt.id}
                            packet={pkt}
                            isOpen={isOpen}
                            copied={copiedKey === pkt.id}
                            onToggle={() => setExpandedPktId(isOpen ? null : pkt.id)}
                            onCopy={() => copyText(pkt.id, pkt.hexDump)}
                          />
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* TAB 3: XML Presets */}
      {subTab === 'presets' && (
        <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-lg p-5 flex flex-col gap-4 max-w-3xl">
          <div>
            <h2 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
              Preset XML Dante Controller
            </h2>
            <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-0.5">
              Esporta o importa la configurazione completa ({devices.length} dispositivi) in formato XML compatibile con Dante Controller.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onExportXml}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium border border-slate-200 dark:border-[#2B3340] rounded-md bg-white dark:bg-[#0D1117] text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1C222B]"
            >
              <Download className="w-3.5 h-3.5" />
              Scarica .xml
            </button>
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium border border-slate-200 dark:border-[#2B3340] rounded-md bg-white dark:bg-[#0D1117] text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1C222B] cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              Importa .xml
              <input
                type="file"
                accept=".xml,text/xml"
                onChange={handleFileImport}
                className="sr-only"
              />
            </label>
          </div>

          <div className="border-t border-slate-200 dark:border-[#2B3340] pt-4 flex flex-col gap-2">
            <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
              Preset salvati su disco locale ({savedPresets.length})
            </div>
            {savedPresets.length === 0 ? (
              <p className="text-[12px] text-slate-500 dark:text-slate-400 py-3">
                Nessun preset salvato sul server Linux. Usa il pulsante “Salva Preset” in alto per creare uno snapshot.
              </p>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-[#2B3340] border border-slate-200 dark:border-[#2B3340] rounded-md">
                {savedPresets.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between gap-2 px-3 py-2.5 text-[12px] hover:bg-slate-50 dark:hover:bg-[#1C222B]"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                        {p.name}
                      </div>
                      <div className="font-mono text-[10.5px] text-slate-500 tabular-nums">
                        {p.deviceCount} dev · {p.subscriptionCount} route ·{' '}
                        {p.updatedAt.slice(0, 16).replace('T', ' ')}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <button
                        type="button"
                        onClick={() => onImportXmlText(p.xml)}
                        className="text-[12px] font-medium text-cyan-800 dark:text-cyan-300 hover:underline"
                      >
                        Carica
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeletePreset(p.id)}
                        aria-label={`Elimina preset ${p.name}`}
                        className="text-slate-400 hover:text-red-700 dark:hover:text-red-400 p-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

function PacketRow({
  packet,
  isOpen,
  copied,
  onToggle,
  onCopy,
}: {
  packet: CapturedProtocolPacket;
  isOpen: boolean;
  copied: boolean;
  onToggle: () => void;
  onCopy: () => void;
}) {
  return (
    <>
      <tr
        onClick={onToggle}
        className="hover:bg-slate-50 dark:hover:bg-[#1C222B] cursor-pointer"
      >
        <td className="py-2 px-3 text-slate-400">
          {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        </td>
        <td className="py-2 px-3 font-mono text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
          {packet.timestamp.slice(11, 23)}
        </td>
        <td className="py-2 px-3 font-mono text-[11px] font-semibold">
          <span
            className={
              packet.direction === 'TX'
                ? 'text-cyan-800 dark:text-cyan-300'
                : 'text-emerald-700 dark:text-emerald-400'
            }
          >
            {packet.direction}
          </span>
        </td>
        <td className="py-2 px-3 font-mono text-[11px] text-slate-700 dark:text-slate-300">
          {packet.protocol}
        </td>
        <td className="py-2 px-3 font-mono text-[11px] text-slate-600 dark:text-slate-400 whitespace-nowrap">
          {packet.target}
        </td>
        <td className="py-2 px-3 font-mono text-[11px] text-slate-800 dark:text-slate-200 whitespace-nowrap">
          {packet.opcodeName}
        </td>
        <td className="py-2 px-3 font-mono text-[11px] text-slate-500 text-right tabular-nums">
          {packet.length}
        </td>
        <td className="py-2 px-3 text-slate-700 dark:text-slate-300 max-w-[360px] truncate">
          {packet.summary}
        </td>
      </tr>
      {isOpen && (
        <tr className="bg-slate-50 dark:bg-[#0D1117]">
          <td colSpan={8} className="p-3">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                Wireshark Hex + ASCII Dump ({packet.length} byte)
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCopy();
                }}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-cyan-800 dark:text-cyan-300 hover:underline"
              >
                {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copied ? 'Copiato' : 'Copia Hex'}
              </button>
            </div>
            <pre className="p-3 bg-slate-950 text-slate-100 rounded-md font-mono text-[11px] leading-relaxed overflow-x-auto">
              {packet.hexDump}
            </pre>
          </td>
        </tr>
      )}
    </>
  );
}
