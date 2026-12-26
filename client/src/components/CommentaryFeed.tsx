import { Sparkles, Clock } from 'lucide-react';
import type { DeliveryPayload } from '@krikbuzz/shared';

interface CommentaryFeedProps {
  balls: DeliveryPayload[];
  loading: boolean;
  isOffline?: boolean;
}

function getBadgeStyle(ball: DeliveryPayload): string {
  if (ball.isWicket) return 'bg-rose-500/20 text-rose-300 border-rose-500/40';
  if (ball.isBoundarySix) return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';
  if (ball.isBoundaryFour) return 'bg-sky-500/20 text-sky-300 border-sky-500/40';
  if (ball.extraType !== 'none') return 'bg-amber-500/20 text-amber-300 border-amber-500/40';
  return 'bg-navy-800 text-slate-300 border-slate-700';
}

export function CommentaryFeed({ balls, loading, isOffline = false }: CommentaryFeedProps) {
  return (
    <div className="glass-card flex h-[480px] flex-col rounded-2xl overflow-hidden">
      <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3 sm:px-5">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-emerald-400" aria-hidden="true" />
          <h2 className="text-sm font-bold text-white">
            {isOffline ? 'Saved Commentary (Offline)' : 'Ball-by-Ball Commentary'}
          </h2>
        </div>
        <span className="text-[11px] font-medium text-slate-400">
          {balls.length} deliveries
        </span>
      </div>

      <div className="custom-scroll flex-1 overflow-y-auto p-3 sm:p-4 space-y-2.5">
        {loading ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading commentary">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-16 animate-pulse rounded-xl bg-navy-800/70" />
            ))}
          </div>
        ) : balls.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center px-4">
            <Clock className="h-8 w-8 text-slate-600 mb-2" aria-hidden="true" />
            <p className="text-sm font-semibold text-slate-300">No deliveries yet</p>
            <p className="mt-1 text-xs text-slate-500">
              Commentary updates automatically as each ball is bowled.
            </p>
          </div>
        ) : (
          balls.map((ball) => (
            <article
              key={`${ball.matchCycleId}-${ball.seq}`}
              className="rounded-xl border border-slate-800/80 bg-navy-950/60 p-3 transition hover:border-slate-700 animate-slide-in"
            >
              <div className="flex items-start gap-3">
                <div className="flex flex-col items-center shrink-0 gap-1">
                  <span className="tabular-nums text-[11px] font-bold text-slate-400">
                    {ball.oversDisplay}
                  </span>
                  <span
                    className={`inline-flex h-7 min-w-[2.1rem] items-center justify-center rounded-lg border px-1.5 text-xs font-extrabold tabular-nums ${getBadgeStyle(
                      ball
                    )}`}
                  >
                    {ball.eventLabel}
                  </span>
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                    <span className="font-semibold text-slate-200 truncate">
                      {ball.bowler} to {ball.striker}
                    </span>
                    <span className="flex items-center gap-1.5 shrink-0 tabular-nums">
                      <span>Inn {ball.innings}</span>
                      <span>·</span>
                      <span>{ball.inningsRuns}/{ball.inningsWickets}</span>
                    </span>
                  </div>

                  <p className="mt-1.5 text-xs leading-relaxed text-slate-200">
                    {ball.commentary ?? (
                      <span className="italic text-slate-500">
                        Generating factual commentary line...
                      </span>
                    )}
                  </p>

                  <div className="mt-1.5 flex items-center gap-2 text-[10px] text-slate-500">
                    <span className="tabular-nums">seq #{ball.seq}</span>
                    {ball.commentarySource === 'gemini' && (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-semibold text-emerald-300">
                        Gemini AI
                      </span>
                    )}
                    {ball.commentarySource === 'fallback' && (
                      <span className="rounded bg-slate-700/60 px-1.5 py-0.5 font-semibold text-slate-300">
                        Factual fallback
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </article>
          ))
        )}
      </div>
    </div>
  );
}
