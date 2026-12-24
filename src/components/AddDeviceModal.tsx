import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { DanteDevice, SampleRate } from '../types/dante';
import { validateDeviceName, validateIpv4 } from '../utils/danteEngine';

interface AddDeviceModalProps {
  existingDevices: DanteDevice[];
  onClose: () => void;
  onAdd: (device: DanteDevice) => void;
}

const TEMPLATES = [
  { id: 'linux', label: 'Host Linux PipeWire / AES67', manufacturer: 'Linux Audio Host', model: 'PipeWire AES67 Node', tx: 4, rx: 4, maxFlows: 16, aes67: true },
  { id: 'stagebox', label: 'Stagebox Compact 8x4', manufacturer: 'Allen & Heath', model: 'DT168 / Compact Stagebox', tx: 8, rx: 4, maxFlows: 16, aes67: true },
  { id: 'avio', label: 'Audinate Dante AVIO 2x2', manufacturer: 'Audinate', model: 'Dante AVIO Analog', tx: 2, rx: 2, maxFlows: 2, aes67: true },
  { id: 'wireless', label: 'Ricevitore Wireless 4x0', manufacturer: 'Sennheiser', model: 'EW-DX EM 4 Dante', tx: 4, rx: 0, maxFlows: 4, aes67: false },
];

export function AddDeviceModal({ existingDevices, onClose, onAdd }: AddDeviceModalProps) {
  const [templateId, setTemplateId] = useState(TEMPLATES[0].id);
  const [name, setName] = useState(`Linux-Node-${existingDevices.length + 1}`);
  const [ip, setIp] = useState(`192.168.10.${60 + existingDevices.length}`);
  const [sampleRate, setSampleRate] = useState<SampleRate>(48000);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const nameCheck = validateDeviceName(
      name,
      existingDevices.map((d) => d.name)
    );
    if (!nameCheck.valid) {
      setError(nameCheck.error ?? 'Nome non valido.');
      return;
    }
    if (!validateIpv4(ip)) {
      setError('Indirizzo IPv4 non valido.');
      return;
    }

    const tpl = TEMPLATES.find((t) => t.id === templateId) ?? TEMPLATES[0];
    const id = `dev-${Date.now()}`;
    const oct = (existingDevices.length + 10).toString(16).padStart(2, '0').toUpperCase();

    const newDev: DanteDevice = {
      id,
      name: name.trim(),
      manufacturer: tpl.manufacturer,
      model: tpl.model,
      productVersion: '1.4.0',
      danteVersion: '4.2.5.1',
      firmwareVersion: '1.4.0',
      switchMode: 'Switched',
      sampleRate,
      encoding: 'PCM24',
      latencyMs: 1.0,
      maxTxFlows: tpl.maxFlows,
      maxRxFlows: tpl.rx === 0 ? 0 : tpl.maxFlows,
      txChannels: Array.from({ length: tpl.tx }, (_, i) => ({
        id: i + 1,
        label: `Tx-${i + 1}`,
        signalDb: -24,
      })),
      rxChannels: Array.from({ length: tpl.rx }, (_, i) => ({
        id: i + 1,
        label: `Rx-${i + 1}`,
        signalDb: -28,
      })),
      subscriptions: [],
      multicastFlows: [],
      primaryNet: {
        mode: 'Static',
        ip: ip.trim(),
        subnetMask: '255.255.255.0',
        gateway: '192.168.10.1',
        mac: `52:54:00:D4:A0:${oct}`,
        linkUp: true,
        linkSpeedMbps: 1000,
        duplex: 'Full',
        rxErrors: 0,
        txErrors: 0,
        crcErrors: 0,
        droppedPackets: 0,
      },
      secondaryNet: {
        mode: 'DHCP',
        ip: '0.0.0.0',
        subnetMask: '0.0.0.0',
        gateway: '0.0.0.0',
        mac: `52:54:00:D4:A1:${oct}`,
        linkUp: false,
        linkSpeedMbps: 0,
        duplex: 'None',
        rxErrors: 0,
        txErrors: 0,
        crcErrors: 0,
        droppedPackets: 0,
      },
      clock: {
        preferredLeader: false,
        syncToExternal: false,
        domain: 0,
        ptpVersion: 'PTPv2',
        priority1: 128,
        priority2: 128,
        offsetUs: 0.55,
        jitterUs: 0.18,
        frequencyOffsetPpm: 0.3,
        grandmasterChanges: 0,
      },
      aes67: { supported: tpl.aes67, enabled: tpl.aes67, prefix: '239.69', sapIntervalSec: 30 },
      security: { locked: false, pin: '0000' },
      identifying: false,
      uptimeHours: 0.1,
      temperatureC: 36,
      latencyHistogram: [80, 15, 4, 1, 0, 0],
    };

    onAdd(newDev);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Aggiungi Dispositivo Dante"
      className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md bg-white dark:bg-[#161B22] border border-slate-200 dark:border-[#2B3340] rounded-xl overflow-hidden shadow-xl"
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-[#2B3340] bg-slate-50 dark:bg-[#131820]">
          <h2 className="text-[15px] font-bold text-slate-900 dark:text-slate-100">
            Aggiungi Dispositivo alla Rete
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi finestra"
            className="text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 p-1"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <label htmlFor="add-tpl" className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
              Profilo Hardware
            </label>
            <select
              id="add-tpl"
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
              className="px-3 py-1.5 text-[13px] bg-white dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
            >
              {TEMPLATES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label} ({t.tx} Tx / {t.rx} Rx)
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="add-name" className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
              Nome Dispositivo
            </label>
            <input
              id="add-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="px-3 py-1.5 font-mono text-[13px] bg-white dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="add-ip" className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                Indirizzo IPv4
              </label>
              <input
                id="add-ip"
                type="text"
                value={ip}
                onChange={(e) => setIp(e.target.value)}
                className="px-3 py-1.5 font-mono text-[13px] bg-white dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="add-sr" className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                Sample Rate
              </label>
              <select
                id="add-sr"
                value={sampleRate}
                onChange={(e) => setSampleRate(Number(e.target.value) as SampleRate)}
                className="px-3 py-1.5 font-mono text-[13px] bg-white dark:bg-[#0D1117] border border-slate-200 dark:border-[#2B3340] rounded-md"
              >
                <option value={44100}>44.1 kHz</option>
                <option value={48000}>48 kHz</option>
                <option value={88200}>88.2 kHz</option>
                <option value={96000}>96 kHz</option>
              </select>
            </div>
          </div>

          {error && <p className="text-[12px] text-red-700 dark:text-red-400">{error}</p>}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-[#2B3340]">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 text-[12.5px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1C222B] rounded-md"
            >
              Annulla
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 text-[12.5px] font-medium text-white bg-cyan-800 hover:bg-cyan-900 dark:bg-cyan-500 dark:text-slate-950 rounded-md"
            >
              Aggiungi
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
