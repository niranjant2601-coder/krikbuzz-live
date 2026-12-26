import { useEffect, useState } from 'react';
import { ArrowLeft, FileSpreadsheet, History, MessageSquareText, Trophy } from 'lucide-react';
import type { DemoMatchHistoryDetail, DemoMatchHistorySummary } from '@krikbuzz/shared';
import { api } from '../lib/api.js';
import { CommentaryFeed } from './CommentaryFeed.js';

interface RecentDemoResultsProps {
  matchId: string;
  currentCycleId: string | null;
  isOffline: boolean;
  onOpenCycle: (cycleId: string, initialTab: 'scorecard' | 'commentary') => void;
}

function formatIstDateTime(iso: string | null): string {
  if (!iso) return 'Time unavailable';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Time unavailable';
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

export function RecentDemoResults({
  matchId,
  currentCycleId,
  isOffline,
  onOpenCycle
}: RecentDemoResultsProps) {
  const [results, setResults] = useState<DemoMatchHistorySummary[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (isOffline) return;
    let active = true;
    setLoading(true);
    api
      .getDemoHistory(matchId, 5)
      .then((res) => {
        if (active) setResults(res.matches);
      })
      .catch(() => {
        // Non-fatal history fetch error
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [matchId, currentCycleId, isOffline]);

  if (isOffline || (results.length === 0 && !loading)) {
    return null;
  }

  return (
    <section className="glass-card rounded-2xl p-4 sm:p-5 space-y-3" aria-label="Recent Demo Results">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-emerald-400" aria-hidden="true" />
          <h2 className="text-sm font-bold text-white">Recent Demo Results</h2>
        </div>
        <span className="text-[11px] text-slate-400">
          Simulated history only · Separate from real CricketData results
        </span>
      </div>

      {loading && results.length === 0 ? (
        <div className="h-16 animate-pulse rounded-xl bg-navy-800/60" aria-busy="true" />
      ) : (
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {results.map((item) => (
            <article
              key={item.matchCycleId}
              className="flex flex-col justify-between rounded-xl border border-slate-800/80 bg-navy-950/60 p-3.5 text-xs space-y-2.5"
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400">
                  <span className="font-bold uppercase tracking-wider text-emerald-300">
                    Cycle #{item.cycleNumber}
                  </span>
                  <span className="truncate tabular-nums">{formatIstDateTime(item.endedAt)}</span>
                </div>
                <p className="font-bold text-white">
                  {item.teams[0].name} vs {item.teams[1].name}
                </p>
                <div className="space-y-1 tabular-nums text-[11px]">
                  {item.innings.map((inn) => (
                    <div key={inn.inningsNumber} className="flex items-center justify-between gap-2">
                      <span className="truncate text-slate-300">{inn.battingTeamName}</span>
                      <span className="shrink-0 font-bold text-white">
                        {inn.runs}/{inn.wickets} <span className="font-normal text-slate-400">({inn.overs})</span>
                      </span>
                    </div>
                  ))}
                </div>
                <p className="flex items-center gap-1 pt-1 text-[11px] font-semibold text-emerald-300">
                  <Trophy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{item.resultText || 'Result unavailable'}</span>
                </p>
                <p className="truncate text-[10px] text-slate-500 tabular-nums">ID: {item.matchCycleId}</p>
              </div>

              <div className="flex items-center gap-2 border-t border-slate-800 pt-2">
                <button
                  type="button"
                  onClick={() => onOpenCycle(item.matchCycleId, 'scorecard')}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-slate-700 bg-navy-900 px-2 py-1.5 text-[11px] font-semibold text-slate-200 transition hover:border-emerald-500/50"
                >
                  <FileSpreadsheet className="h-3 w-3" aria-hidden="true" />
                  View Scorecard
                </button>
                <button
                  type="button"
                  onClick={() => onOpenCycle(item.matchCycleId, 'commentary')}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-slate-700 bg-navy-900 px-2 py-1.5 text-[11px] font-semibold text-slate-200 transition hover:border-emerald-500/50"
                >
                  <MessageSquareText className="h-3 w-3" aria-hidden="true" />
                  View Commentary
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

interface DemoHistoryDetailViewProps {
  matchId: string;
  cycleId: string;
  initialTab: 'scorecard' | 'commentary';
  onBackToLiveDemo: () => void;
}

export function DemoHistoryDetailView({
  matchId,
  cycleId,
  initialTab,
  onBackToLiveDemo
}: DemoHistoryDetailViewProps) {
  const [tab, setTab] = useState<'scorecard' | 'commentary'>(initialTab);
  const [detail, setDetail] = useState<DemoMatchHistoryDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, cycleId]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    api
      .getDemoHistoryDetail(matchId, cycleId)
      .then((res) => {
        if (active) setDetail(res.match);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load match archive.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [matchId, cycleId]);

  return (
    <div className="space-y-4">
      <div className="glass-card rounded-2xl p-4 sm:p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onBackToLiveDemo}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-navy-950 transition hover:bg-emerald-400"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Back to Live Demo
          </button>
          <span className="rounded-full border border-slate-700 bg-navy-900 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-300">
            Archived Demo Match · Live simulation continues in background
          </span>
        </div>

        {loading ? (
          <div className="h-24 animate-pulse rounded-xl bg-navy-800/60" aria-busy="true" />
        ) : error || !detail ? (
          <p className="text-xs text-rose-300">{error || 'Historical match record not found.'}</p>
        ) : (
          <div className="space-y-2">
            <h2 className="text-lg font-bold text-white">
              {detail.teams[0].name} vs {detail.teams[1].name} · Cycle #{detail.cycleNumber}
            </h2>
            <p className="text-xs font-semibold text-emerald-300">{detail.resultText || 'Completed'}</p>
            <p className="text-[11px] text-slate-400 tabular-nums">
              ID: {detail.matchCycleId} · Completed: {formatIstDateTime(detail.endedAt)}
              {detail.target !== null ? ` · Target: ${detail.target}` : ''}
            </p>
          </div>
        )}
      </div>

      {detail && (
        <>
          <div className="flex items-center gap-2 border-b border-slate-800 pb-3" role="tablist" aria-label="Archived demo match views">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'scorecard'}
              onClick={() => setTab('scorecard')}
              className={`rounded-xl px-4 py-2 text-xs font-bold transition ${
                tab === 'scorecard' ? 'bg-emerald-500 text-navy-950' : 'border border-slate-800 bg-navy-900 text-slate-300'
              }`}
            >
              Scorecard
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'commentary'}
              onClick={() => setTab('commentary')}
              className={`rounded-xl px-4 py-2 text-xs font-bold transition ${
                tab === 'commentary' ? 'bg-emerald-500 text-navy-950' : 'border border-slate-800 bg-navy-900 text-slate-300'
              }`}
            >
              Commentary ({detail.commentary.length})
            </button>
          </div>

          {tab === 'scorecard' ? (
            <section className="glass-card rounded-2xl p-4 sm:p-5 space-y-4">
              {detail.truncated && (
                <p className="text-[11px] text-amber-300">
                  Note: Showing bounded archive slice (first 500 deliveries).
                </p>
              )}
              {detail.inningsDetails.map((inn) => (
                <div key={inn.inningsNumber} className="space-y-3 rounded-xl border border-slate-800 bg-navy-950/50 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-white">
                      Innings {inn.inningsNumber} — {inn.battingTeamName}
                    </h3>
                    <span className="tabular-nums text-xs font-extrabold text-emerald-400">
                      {inn.runs}/{inn.wickets} ({inn.overs} ov)
                    </span>
                  </div>
                  <div className="overflow-x-auto custom-scroll">
                    <table className="w-full min-w-[440px] text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                          <th className="py-1.5 pr-2">Batter</th>
                          <th className="py-1.5 pr-2">Dismissal</th>
                          <th className="py-1.5 px-2 text-right">R</th>
                          <th className="py-1.5 px-2 text-right">B</th>
                          <th className="py-1.5 px-2 text-right">4s</th>
                          <th className="py-1.5 px-2 text-right">6s</th>
                          <th className="py-1.5 pl-2 text-right">SR</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60 tabular-nums">
                        {inn.batters.map((b) => (
                          <tr key={b.name}>
                            <td className="py-1.5 pr-2 font-semibold text-white">{b.name}</td>
                            <td className="py-1.5 pr-2 text-slate-400">{b.isOut ? b.dismissalText || 'out' : 'not out'}</td>
                            <td className="py-1.5 px-2 text-right font-bold text-white">{b.runs}</td>
                            <td className="py-1.5 px-2 text-right text-slate-300">{b.balls}</td>
                            <td className="py-1.5 px-2 text-right text-slate-300">{b.fours}</td>
                            <td className="py-1.5 px-2 text-right text-slate-300">{b.sixes}</td>
                            <td className="py-1.5 pl-2 text-right text-slate-300">{b.strikeRate.toFixed(1)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="text-[11px] text-slate-300 tabular-nums">
                    Extras: <strong className="text-white">{inn.extrasTotal}</strong> ({inn.wides} wd, {inn.noBalls} nb)
                  </p>
                  <div className="overflow-x-auto custom-scroll">
                    <table className="w-full min-w-[380px] text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                          <th className="py-1.5 pr-2">Bowler</th>
                          <th className="py-1.5 px-2 text-right">O</th>
                          <th className="py-1.5 px-2 text-right">R</th>
                          <th className="py-1.5 px-2 text-right">W</th>
                          <th className="py-1.5 pl-2 text-right">Econ</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60 tabular-nums">
                        {inn.bowlers.map((bw) => (
                          <tr key={bw.name}>
                            <td className="py-1.5 pr-2 font-semibold text-white">{bw.name}</td>
                            <td className="py-1.5 px-2 text-right text-slate-300">{bw.overs}</td>
                            <td className="py-1.5 px-2 text-right text-slate-300">{bw.runsConceded}</td>
                            <td className="py-1.5 px-2 text-right font-bold text-emerald-400">{bw.wickets}</td>
                            <td className="py-1.5 pl-2 text-right text-slate-300">{bw.economy.toFixed(2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </section>
          ) : (
            <CommentaryFeed balls={detail.commentary} loading={false} />
          )}
        </>
      )}
    </div>
  );
}
