import type { AppTab } from '../types/dante';

interface TopBarProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  onSavePreset: () => void;
}

const NAV_ITEMS: { id: AppTab; label: string }[] = [
  { id: 'routing', label: 'Routing' },
  { id: 'clock', label: 'Clock Status' },
  { id: 'device_info', label: 'Device Info' },
  { id: 'network_status', label: 'Network Status' },
  { id: 'discovery', label: 'Discovery' },
  { id: 'vsoundcard', label: 'Virtual Soundcard' },
  { id: 'events', label: 'Events' },
  { id: 'linux_host', label: 'Linux Host' },
];

export function TopBar({ activeTab, onSelectTab, onSavePreset }: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 flex flex-wrap md:flex-nowrap items-center justify-between gap-x-4 lg:gap-x-6 px-4 lg:px-5 md:h-14 bg-white dark:bg-[#161B22] border-b border-slate-200 dark:border-[#2B3340]">
      {/* Zone 1: Single text element wordmark */}
      <span className="order-1 h-12 md:h-auto flex items-center text-[15px] font-bold tracking-tight text-slate-900 dark:text-[#E6EDF3] whitespace-nowrap shrink-0">
        Dante Control Linux
      </span>

      {/* Zone 2: Primary navigation links (clean typography with bottom active rule) */}
      <nav
        aria-label="Navigazione principale"
        className="order-3 md:order-2 w-full md:w-auto flex items-center gap-4 lg:gap-5 overflow-x-auto no-scrollbar h-10 md:h-full border-t border-slate-100 dark:border-[#212834] md:border-t-0"
      >
        {NAV_ITEMS.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`relative h-full flex items-center text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-700/60 dark:focus-visible:ring-cyan-400/60 ${
                isActive
                  ? 'text-cyan-800 dark:text-cyan-300'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {item.label}
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute bottom-0 left-0 right-0 h-[2px] bg-cyan-700 dark:bg-cyan-400"
                />
              )}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: Single primary action */}
      <div className="order-2 md:order-3 flex items-center shrink-0 h-12 md:h-auto">
        <button
          type="button"
          onClick={onSavePreset}
          className="px-3.5 md:px-4 py-1.5 text-[13px] font-medium text-white bg-cyan-800 hover:bg-cyan-900 dark:bg-cyan-500 dark:text-slate-950 dark:hover:bg-cyan-400 rounded-md transition-colors duration-150 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-cyan-700 dark:focus-visible:ring-cyan-400"
        >
          Salva Preset
        </button>
      </div>
    </header>
  );
}
