import { Download, LogIn, LogOut, Radio, RefreshCw, Shield, User, Wifi, WifiOff } from 'lucide-react';
import type { PublicUser } from '@krikbuzz/shared';
import type { ConnectionStatus } from '../hooks/useMatchSocket.js';
import type { ThemePreference } from '../hooks/useTheme.js';
import { ThemeSwitcher } from './ThemeSwitcher.js';

interface NavbarProps {
  user: PublicUser | null;
  connectionStatus: ConnectionStatus;
  lastSeq: number;
  reconnectAttempt: number;
  theme?: ThemePreference;
  onThemeChange?: (next: ThemePreference) => void;
  canInstall?: boolean;
  onInstall?: () => void;
  onOpenAuth: (mode: 'login' | 'signup') => void;
  onLogout: () => void;
  onRetryConnection: () => void;
}

export function Navbar({
  user,
  connectionStatus,
  lastSeq,
  reconnectAttempt,
  theme = 'system',
  onThemeChange,
  canInstall = false,
  onInstall,
  onOpenAuth,
  onLogout,
  onRetryConnection
}: NavbarProps) {
  const statusConfig = {
    connected: {
      label: 'Live',
      dot: 'bg-emerald-400 animate-pulse-dot',
      pill: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
      Icon: Wifi
    },
    connecting: {
      label: 'Connecting',
      dot: 'bg-amber-400 animate-pulse',
      pill: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
      Icon: RefreshCw
    },
    reconnecting: {
      label: `Reconnecting${reconnectAttempt > 0 ? ` (${reconnectAttempt})` : ''}`,
      dot: 'bg-amber-400 animate-pulse',
      pill: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
      Icon: RefreshCw
    },
    disconnected: {
      label: 'Offline',
      dot: 'bg-rose-500',
      pill: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
      Icon: WifiOff
    }
  }[connectionStatus];

  const StatusIcon = statusConfig.Icon;

  return (
    <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-navy-950/90 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-3 py-2.5 sm:gap-3 sm:px-6 sm:py-3">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <div
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 shadow-lg shadow-emerald-950/60 sm:h-9 sm:w-9"
            aria-hidden="true"
          >
            <Radio className="h-4 w-4 text-navy-950 sm:h-5 sm:w-5" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-extrabold tracking-tight text-white sm:text-lg">
              Krikbuzz <span className="text-emerald-400">Live</span>
            </h1>
            <p className="hidden text-[11px] font-medium text-slate-400 sm:block">
              Real-Time Match Centre · Seq #{lastSeq}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
          {onThemeChange && <ThemeSwitcher theme={theme} onChange={onThemeChange} />}

          {canInstall && onInstall && (
            <button
              type="button"
              onClick={onInstall}
              className="hidden items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/20 sm:inline-flex"
              aria-label="Install Krikbuzz Live app"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Install</span>
            </button>
          )}

          <button
            type="button"
            onClick={connectionStatus === 'connected' ? undefined : onRetryConnection}
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-semibold transition sm:gap-1.5 sm:px-2.5 sm:text-xs ${statusConfig.pill} ${
              connectionStatus !== 'connected' ? 'cursor-pointer hover:brightness-110' : 'cursor-default'
            }`}
            aria-live="polite"
            title={connectionStatus === 'connected' ? `WebSocket synced at seq #${lastSeq}` : 'Click to reconnect'}
          >
            <span className={`h-2 w-2 rounded-full ${statusConfig.dot}`} aria-hidden="true" />
            <StatusIcon className="h-3.5 w-3.5 hidden sm:inline" aria-hidden="true" />
            <span>{statusConfig.label}</span>
          </button>

          {user ? (
            <div className="flex items-center gap-1.5 sm:gap-2">
              <div className="hidden items-center gap-1.5 rounded-lg border border-slate-700/80 bg-navy-850 px-2.5 py-1.5 text-xs sm:flex">
                {user.role === 'admin' ? (
                  <Shield className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                ) : (
                  <User className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                )}
                <span className="max-w-[120px] truncate font-medium text-slate-200">{user.name}</span>
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                    user.role === 'admin'
                      ? 'bg-amber-500/20 text-amber-300'
                      : 'bg-emerald-500/15 text-emerald-300'
                  }`}
                >
                  {user.role}
                </span>
              </div>
              <button
                type="button"
                onClick={onLogout}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-700 bg-navy-850 px-2.5 text-xs font-semibold text-slate-200 transition hover:border-slate-500 hover:bg-navy-800 sm:px-3"
                aria-label="Log out"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Log out</span>
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                onClick={() => onOpenAuth('login')}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-700 bg-navy-850 px-2.5 text-xs font-semibold text-slate-200 transition hover:border-slate-500 hover:bg-navy-800 sm:px-3"
              >
                <LogIn className="hidden h-3.5 w-3.5 sm:inline" aria-hidden="true" />
                <span>Sign in</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenAuth('signup')}
                className="hidden h-8 items-center rounded-lg bg-emerald-500 px-3 text-xs font-bold text-navy-950 transition hover:bg-emerald-400 sm:inline-flex"
              >
                Join free
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
