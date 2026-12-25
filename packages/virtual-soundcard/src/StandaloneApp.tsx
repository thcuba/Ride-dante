import { useCallback, useEffect, useState } from 'react';
import { Activity, Moon, Sun, X } from 'lucide-react';
import { VirtualSoundcardView } from './VirtualSoundcardView';

interface ToastState {
  message: string;
  severity: 'info' | 'warning' | 'error';
}

interface HealthSummary {
  ok: boolean;
  hostname?: string;
  platform?: string;
  port?: number;
  version?: string;
}

const THEME_STORAGE_KEY = 'vsc-theme';

export function StandaloneApp() {
  const [dark, setDark] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(THEME_STORAGE_KEY) !== 'light';
    } catch {
      return true;
    }
  });
  const [health, setHealth] = useState<HealthSummary | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (dark) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, dark ? 'dark' : 'light');
    } catch {
      // ignore storage errors
    }
  }, [dark]);

  useEffect(() => {
    let active = true;
    const checkHealth = async () => {
      try {
        const res = await fetch('/api/health');
        if (!res.ok) throw new Error('offline');
        const data = (await res.json()) as HealthSummary;
        if (active) setHealth(data);
      } catch {
        if (active) setHealth({ ok: false });
      }
    };
    void checkHealth();
    const timer = window.setInterval(() => {
      void checkHealth();
    }, 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const handleNotify = useCallback(
    (message: string, severity: 'info' | 'warning' | 'error' = 'info') => {
      setToast({ message, severity });
    },
    []
  );

  const serverOnline = health?.ok === true;

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F5F7] text-slate-900 dark:bg-[#0D1117] dark:text-[#E6EDF3]">
      <header className="sticky top-0 z-30 h-14 bg-white dark:bg-[#161B22] border-b border-slate-200 dark:border-[#2B3340] px-4 sm:px-6 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2.5 min-w-0 shrink-0">
          <div className="w-7 h-7 rounded bg-cyan-600/10 border border-cyan-600/30 flex items-center justify-center shrink-0">
            <Activity className="w-4 h-4 text-cyan-700 dark:text-cyan-400" />
          </div>
          <div className="min-w-0">
            <h1 className="text-[13.5px] font-semibold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap leading-tight">
              AES67 Virtual Soundcard
            </h1>
            <p className="hidden sm:block text-[10.5px] font-mono text-slate-500 dark:text-slate-400 leading-tight whitespace-nowrap">
              Standalone Module{health?.version ? ` v${health.version}` : ''}
            </p>
          </div>
        </div>

        <div className="hidden md:flex items-center gap-3 text-[11.5px] font-mono text-slate-600 dark:text-slate-400 whitespace-nowrap">
          <span className="inline-flex items-center gap-1.5">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                health === null
                  ? 'bg-slate-400'
                  : serverOnline
                    ? 'bg-emerald-500'
                    : 'bg-rose-500'
              }`}
            />
            {health === null
              ? 'Connessione...'
              : serverOnline
                ? 'Server locale attivo'
                : 'Server non raggiungibile'}
          </span>
          {serverOnline && health?.hostname && (
            <>
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                /
              </span>
              <span className="text-slate-700 dark:text-slate-300">{health.hostname}</span>
            </>
          )}
          {serverOnline && health?.port && (
            <>
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                /
              </span>
              <span className="tabular-nums">:{health.port}</span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setDark((prev) => !prev)}
            aria-label={dark ? 'Attiva tema chiaro' : 'Attiva tema scuro'}
            title={dark ? 'Tema chiaro' : 'Tema scuro'}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium border border-slate-200 dark:border-[#2B3340] rounded-md text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1E2530] whitespace-nowrap shrink-0 transition-colors"
          >
            {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{dark ? 'Chiaro' : 'Scuro'}</span>
          </button>
        </div>
      </header>

      <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 py-5">
        {health && !health.ok && (
          <div
            role="alert"
            className="mb-4 px-4 py-2.5 border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 rounded-md text-[12.5px] text-rose-800 dark:text-rose-300"
          >
            Impossibile contattare il server locale della Virtual Soundcard. Verifica che il servizio sia avviato su questa porta e riprova.
          </div>
        )}
        <VirtualSoundcardView onNotify={handleNotify} />
      </main>

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-4 right-4 z-40 max-w-sm px-3.5 py-2.5 rounded-md border text-[12px] flex items-center gap-2.5 bg-white dark:bg-[#161B22] ${
            toast.severity === 'error'
              ? 'border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-300'
              : toast.severity === 'warning'
                ? 'border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300'
                : 'border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
          }`}
        >
          <span className="flex-1 leading-snug">{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Chiudi notifica"
            className="p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
