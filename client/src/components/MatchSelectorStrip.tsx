import { useRef } from 'react';
import { CalendarClock, ChevronLeft, ChevronRight, Radio, RefreshCw, Trophy, WifiOff } from 'lucide-react';
import type {
  ExternalMatchesResponse,
  ExternalMatchStatus,
  ExternalMatchSummary,
  MatchSummary
} from '@krikbuzz/shared';

export type MatchTabCategory = 'demo' | 'live' | 'upcoming' | 'completed';

interface MatchSelectorStripProps {
  activeCategory: MatchTabCategory;
  selectedMatchId: string; // 'demo' or 'ext:<id>'
  demoMatch: MatchSummary | null;
  externalResponse: ExternalMatchesResponse | null;
  externalLoading: boolean;
  externalError: string | null;
  isOffline: boolean;
  onSelectCategory: (cat: MatchTabCategory) => void;
  onSelectDemo: () => void;
  onSelectExternal: (match: ExternalMatchSummary) => void;
  onRefreshExternal: () => void;
}

const STATUS_STYLE: Record<ExternalMatchStatus, string> = {
  Live: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  Scheduled: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  Stumps: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  Lunch: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  Tea: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  'Innings Break': 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  'Rain Delay': 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  Interrupted: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  Delayed: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  Completed: 'bg-slate-700/60 text-slate-300 border-slate-600',
  Cancelled: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  Abandoned: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  'Data Unavailable': 'bg-rose-500/15 text-rose-300 border-rose-500/30'
};

const LIVE_STATUS_PRIORITY: Record<ExternalMatchStatus, number> = {
  Live: 0,
  'Innings Break': 1,
  Lunch: 2,
  Tea: 2,
  Stumps: 3,
  'Rain Delay': 4,
  Interrupted: 5,
  Delayed: 6,
  Scheduled: 7,
  'Data Unavailable': 8,
  Completed: 9,
  Abandoned: 10,
  Cancelled: 11
};

function parseStartMs(iso: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(normalizeIsoUtc(iso));
  return Number.isFinite(ms) ? ms : null;
}

function sortExternalMatches(matches: ExternalMatchSummary[], category: MatchTabCategory): ExternalMatchSummary[] {
  return [...matches].sort((a, b) => {
    const aMs = parseStartMs(a.dateTimeGMT);
    const bMs = parseStartMs(b.dateTimeGMT);
    if (category === 'upcoming') {
      if (aMs !== null && bMs !== null) return aMs - bMs;
      if (aMs !== null) return -1;
      if (bMs !== null) return 1;
      return a.name.localeCompare(b.name);
    }
    if (category === 'completed') {
      if (aMs !== null && bMs !== null) return bMs - aMs;
      if (aMs !== null) return -1;
      if (bMs !== null) return 1;
      return a.name.localeCompare(b.name);
    }
    const prioDiff = LIVE_STATUS_PRIORITY[a.status] - LIVE_STATUS_PRIORITY[b.status];
    if (prioDiff !== 0) return prioDiff;
    if (aMs !== null && bMs !== null) return bMs - aMs;
    return a.name.localeCompare(b.name);
  });
}

function normalizeIsoUtc(iso: string): string {
  const trimmed = iso.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(trimmed)) {
    return `${trimmed}Z`;
  }
  return trimmed;
}

function formatIstTime(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(normalizeIsoUtc(iso));
  if (Number.isNaN(d.getTime())) return null;
  return (
    d.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    }) + ' IST'
  );
}

export function MatchSelectorStrip({
  activeCategory,
  selectedMatchId,
  demoMatch,
  externalResponse,
  externalLoading,
  externalError,
  isOffline,
  onSelectCategory,
  onSelectDemo,
  onSelectExternal,
  onRefreshExternal
}: MatchSelectorStripProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  const scrollBy = (delta: number) => {
    scrollerRef.current?.scrollBy({ left: delta, behavior: 'smooth' });
  };

  const categories: Array<{ id: MatchTabCategory; label: string }> = [
    { id: 'demo', label: 'Demo' },
    { id: 'live', label: 'Live Matches' },
    { id: 'upcoming', label: 'Upcoming' },
    { id: 'completed', label: 'Results' }
  ];

  const externalMatches = sortExternalMatches(
    (externalResponse?.matches ?? []).filter((m) =>
      activeCategory === 'demo' ? false : m.category === activeCategory
    ),
    activeCategory
  );

  const activeInn =
    demoMatch && demoMatch.currentInnings === 2 && demoMatch.innings[1]
      ? demoMatch.innings[1]
      : demoMatch?.innings[0];

  return (
    <section aria-label="Match selection" className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="tablist"
          aria-label="Match categories"
        >
          {categories.map((cat) => {
            const active = activeCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSelectCategory(cat.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? 'bg-emerald-500 text-navy-950'
                    : 'border border-slate-700 bg-navy-900 text-slate-300 hover:border-slate-500 hover:text-white'
                }`}
              >
                {cat.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          {activeCategory !== 'demo' && (
            <button
              type="button"
              disabled={isOffline || externalLoading}
              onClick={onRefreshExternal}
              aria-label="Refresh real cricket matches"
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-700 bg-navy-900 px-2.5 text-[11px] font-semibold text-slate-300 transition hover:border-slate-500 hover:text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${externalLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          )}
          {activeCategory !== 'demo' && externalMatches.length > 1 && (
            <div className="flex items-center gap-1 sm:hidden">
              <button
                type="button"
                onClick={() => scrollBy(-240)}
                aria-label="Scroll matches left"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700 bg-navy-900 text-slate-300"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => scrollBy(240)}
                aria-label="Scroll matches right"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700 bg-navy-900 text-slate-300"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </div>

      {activeCategory === 'demo' ? (
        <button
          type="button"
          onClick={onSelectDemo}
          className={`glass-card flex w-full flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 text-left transition ${
            selectedMatchId === 'demo'
              ? 'border-emerald-500/60 ring-1 ring-emerald-500/30'
              : 'hover:border-slate-600'
          }`}
        >
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-300">
              <Radio className="h-3 w-3" aria-hidden="true" />
              Live Simulation
            </span>
            <span className="truncate text-xs font-bold text-white">
              {demoMatch ? demoMatch.title : 'Demo T20 Match'}
            </span>
            <span className="hidden text-[11px] text-slate-400 sm:inline">
              {demoMatch?.format ?? 'T20 Express'}
            </span>
          </div>
          {activeInn && (
            <div className="flex items-center gap-2 text-xs tabular-nums">
              <span className="font-bold text-white">
                {activeInn.battingTeam.shortName} {activeInn.runs}/{activeInn.wickets}
              </span>
              <span className="text-slate-400">({activeInn.overs} ov)</span>
            </div>
          )}
        </button>
      ) : isOffline ? (
        <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 text-xs">
          <span className="flex items-center gap-2 text-slate-300">
            <WifiOff className="h-4 w-4 text-amber-400" aria-hidden="true" />
            Real cricket listings require an internet connection.
          </span>
          <button
            type="button"
            onClick={onSelectDemo}
            className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-navy-950 transition hover:bg-emerald-400"
          >
            Watch Demo Match
          </button>
        </div>
      ) : externalLoading && !externalResponse ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true" aria-label="Loading matches">
          {[0, 1].map((i) => (
            <div key={i} className="glass-card h-28 animate-pulse rounded-xl" />
          ))}
        </div>
      ) : externalError || externalMatches.length === 0 ? (
        <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-xl p-4 text-xs">
          <div className="space-y-1">
            <p className="font-semibold text-white">
              No live matches right now. You can explore our live cricket simulation.
            </p>
            <p className="text-[11px] text-slate-400">
              {externalError ||
                externalResponse?.message ||
                (activeCategory === 'upcoming'
                  ? 'No upcoming real fixtures returned by the configured provider.'
                  : activeCategory === 'completed'
                    ? 'No completed real match results returned by the configured provider.'
                    : 'No real-world live matches returned by the configured provider.')}
            </p>
          </div>
          <button
            type="button"
            onClick={onSelectDemo}
            className="rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-bold text-navy-950 transition hover:bg-emerald-400"
          >
            Watch Demo Match
          </button>
        </div>
      ) : (
        <div
          ref={scrollerRef}
          className="flex snap-x snap-mandatory gap-3 overflow-x-auto pb-1 custom-scroll sm:grid sm:grid-cols-2 sm:overflow-visible lg:grid-cols-3"
        >
          {externalMatches.map((m) => {
            const selected = selectedMatchId === m.id;
            const localTime = formatIstTime(m.dateTimeGMT);
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => onSelectExternal(m)}
                className={`glass-card min-w-[260px] snap-start rounded-xl p-3.5 text-left transition sm:min-w-0 ${
                  selected
                    ? 'border-emerald-500/70 ring-1 ring-emerald-500/30'
                    : 'hover:border-slate-500'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-[10px]">
                  <span
                    className={`rounded-full border px-2 py-0.5 font-bold uppercase tracking-wider ${
                      STATUS_STYLE[m.status]
                    }`}
                  >
                    {m.status}
                  </span>
                  <span className="truncate font-semibold text-slate-400">
                    {m.matchType}
                    {m.isStale ? ' · Delayed' : ''}
                  </span>
                </div>

                <p className="mt-2 truncate text-xs font-bold text-white" title={m.name}>
                  {m.name}
                </p>
                {m.tournament && (
                  <p className="truncate text-[10px] text-slate-400">{m.tournament}</p>
                )}

                <div className="mt-2 space-y-1 text-xs tabular-nums">
                  {m.score.length > 0 ? (
                    m.score.slice(0, 2).map((s, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-2">
                        <span className="truncate text-slate-300">{s.inning}</span>
                        <span className="shrink-0 font-bold text-white">
                          {s.runs}/{s.wickets} <span className="font-normal text-slate-400">({s.overs})</span>
                        </span>
                      </div>
                    ))
                  ) : (
                    <p className="flex items-center gap-1 text-[11px] text-slate-400">
                      {m.category === 'completed' ? (
                        <Trophy className="h-3 w-3 shrink-0" aria-hidden="true" />
                      ) : (
                        <CalendarClock className="h-3 w-3 shrink-0" aria-hidden="true" />
                      )}
                      <span>{localTime || m.statusText}</span>
                    </p>
                  )}
                </div>

                <p className="mt-2 truncate border-t border-slate-800/80 pt-1.5 text-[10px] text-slate-400">
                  {m.resultText ||
                    (m.category === 'live' ? m.statusText : m.venue || m.statusText)}
                  {m.score.length > 0 && localTime ? ` · ${localTime}` : ''}
                </p>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
