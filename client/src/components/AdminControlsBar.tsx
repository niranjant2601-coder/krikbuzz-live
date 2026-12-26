import { useState } from 'react';
import { FastForward, Pause, Play, RotateCcw, Shield } from 'lucide-react';
import { api } from '../lib/api.js';

interface AdminControlsBarProps {
  matchId: string;
  isOffline?: boolean;
}

export function AdminControlsBar({ matchId, isOffline = false }: AdminControlsBarProps) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const runAction = async (action: 'tick' | 'start' | 'pause' | 'reset') => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await api.simulateAction(matchId, action);
      setNotice(`Admin action '${res.status}' succeeded.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Admin action failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border-amber-500/30 px-4 py-3">
      <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
        <Shield className="h-4 w-4" aria-hidden="true" />
        <span>Admin Simulator Controls</span>
        {notice && <span className="font-normal text-slate-300">· {notice}</span>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy || isOffline}
          onClick={() => void runAction('tick')}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-navy-950 transition hover:bg-emerald-400 disabled:opacity-50"
        >
          <FastForward className="h-3.5 w-3.5" aria-hidden="true" />
          Simulate Ball
        </button>
        <button
          type="button"
          disabled={busy || isOffline}
          onClick={() => void runAction('start')}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-navy-850 px-2.5 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-slate-500 disabled:opacity-50"
        >
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
          Resume
        </button>
        <button
          type="button"
          disabled={busy || isOffline}
          onClick={() => void runAction('pause')}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-navy-850 px-2.5 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-slate-500 disabled:opacity-50"
        >
          <Pause className="h-3.5 w-3.5" aria-hidden="true" />
          Pause
        </button>
        <button
          type="button"
          disabled={busy || isOffline}
          onClick={() => void runAction('reset')}
          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-50"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          New Cycle
        </button>
      </div>
    </div>
  );
}
