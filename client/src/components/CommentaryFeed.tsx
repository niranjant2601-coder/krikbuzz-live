import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, Clock, Sparkles } from 'lucide-react';
import type { DeliveryPayload } from '@krikbuzz/shared';
import { pluralize } from '../lib/matchInsights.js';

interface CommentaryFeedProps {
  balls: DeliveryPayload[];
  loading: boolean;
  isOffline?: boolean;
}

type CommentaryFilter = 'all' | 'boundaries' | 'wickets' | 'overs';

interface OverSummaryItem {
  key: string;
  matchCycleId: string;
  innings: 1 | 2;
  overNumber: number;
  endScore: string;
  runs: number;
  wickets: number;
  extras: number;
  wides: number;
  noBalls: number;
  chips: Array<{ seq: number; label: string; kind: 'wicket' | 'six' | 'four' | 'extra' | 'normal' }>;
  anchorSeq: number;
}

function getBadgeStyle(ball: DeliveryPayload): string {
  if (ball.isWicket) return 'bg-rose-500/20 text-rose-300 border-rose-500/40';
  if (ball.isBoundarySix) return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';
  if (ball.isBoundaryFour) return 'bg-sky-500/20 text-sky-300 border-sky-500/40';
  if (ball.extraType !== 'none') return 'bg-amber-500/20 text-amber-300 border-amber-500/40';
  return 'bg-navy-800 text-slate-300 border-slate-700';
}

function getChipStyle(kind: OverSummaryItem['chips'][number]['kind']): string {
  if (kind === 'wicket') return 'bg-rose-500/20 text-rose-300 border-rose-500/40';
  if (kind === 'six') return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';
  if (kind === 'four') return 'bg-sky-500/20 text-sky-300 border-sky-500/40';
  if (kind === 'extra') return 'bg-amber-500/20 text-amber-300 border-amber-500/40';
  return 'bg-navy-800 text-slate-300 border-slate-700';
}

function buildCompletedOverSummaries(balls: DeliveryPayload[]): OverSummaryItem[] {
  const byKey = new Map<string, DeliveryPayload[]>();
  const seenSeq = new Set<number>();

  for (const ball of balls) {
    if (seenSeq.has(ball.seq)) continue;
    seenSeq.add(ball.seq);
    const key = `${ball.matchCycleId}:${ball.innings}:${ball.overNumber}`;
    const arr = byKey.get(key) ?? [];
    arr.push(ball);
    byKey.set(key, arr);
  }

  const summaries: OverSummaryItem[] = [];
  for (const [key, list] of byKey.entries()) {
    const legalCount = list.filter((b) => b.legalBall).length;
    if (legalCount !== 6) continue;
    const asc = [...list].sort((a, b) => a.seq - b.seq);
    const last = asc[asc.length - 1];
    let runs = 0;
    let wickets = 0;
    let extras = 0;
    let wides = 0;
    let noBalls = 0;
    for (const b of asc) {
      runs += b.totalRuns;
      if (b.isWicket) wickets += 1;
      extras += b.extraRuns;
      if (b.extraType === 'wide') wides += b.extraRuns;
      if (b.extraType === 'noball') noBalls += b.extraRuns;
    }
    summaries.push({
      key,
      matchCycleId: last.matchCycleId,
      innings: last.innings,
      overNumber: last.overNumber,
      endScore: `${last.inningsRuns}/${last.inningsWickets}`,
      runs,
      wickets,
      extras,
      wides,
      noBalls,
      anchorSeq: last.seq,
      chips: asc.map((b) => ({
        seq: b.seq,
        label: b.eventLabel,
        kind: b.isWicket
          ? 'wicket'
          : b.isBoundarySix
            ? 'six'
            : b.isBoundaryFour
              ? 'four'
              : b.extraType !== 'none'
                ? 'extra'
                : 'normal'
      }))
    });
  }

  return summaries.sort((a, b) => b.anchorSeq - a.anchorSeq);
}

export function CommentaryFeed({ balls, loading, isOffline = false }: CommentaryFeedProps) {
  const [filter, setFilter] = useState<CommentaryFilter>('all');
  const [pendingNewCount, setPendingNewCount] = useState(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const isScrolledDownRef = useRef(false);
  const prevTopSeqRef = useRef<number>(balls[0]?.seq ?? 0);

  useEffect(() => {
    const topSeq = balls[0]?.seq ?? 0;
    if (topSeq > prevTopSeqRef.current) {
      if (isScrolledDownRef.current) {
        const added = balls.filter((b) => b.seq > prevTopSeqRef.current).length;
        setPendingNewCount((c) => c + Math.max(1, added));
      } else {
        setPendingNewCount(0);
      }
    }
    prevTopSeqRef.current = topSeq;
  }, [balls]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const scrolledDown = el.scrollTop > 40;
    isScrolledDownRef.current = scrolledDown;
    if (!scrolledDown && pendingNewCount > 0) {
      setPendingNewCount(0);
    }
  };

  const jumpToNewest = () => {
    scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    setPendingNewCount(0);
    isScrolledDownRef.current = false;
  };

  const overSummaries = useMemo(() => buildCompletedOverSummaries(balls), [balls]);
  const summaryByAnchorSeq = useMemo(() => {
    const map = new Map<number, OverSummaryItem>();
    for (const s of overSummaries) map.set(s.anchorSeq, s);
    return map;
  }, [overSummaries]);

  const filteredBalls = useMemo(() => {
    if (filter === 'boundaries') return balls.filter((b) => b.isBoundaryFour || b.isBoundarySix);
    if (filter === 'wickets') return balls.filter((b) => b.isWicket);
    return balls;
  }, [balls, filter]);

  return (
    <div className="glass-card flex h-[480px] flex-col rounded-2xl overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-4 py-2.5 sm:px-5">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
          <h2 className="truncate text-sm font-bold text-white">
            {isOffline ? 'Saved Commentary (Offline)' : 'Ball-by-Ball Commentary'}
          </h2>
        </div>
        <span className="text-[11px] font-medium text-slate-400 tabular-nums">
          {balls.length} deliveries
        </span>
      </div>

      {/* Compact verified commentary filters */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/60 bg-navy-950/40 px-3 py-2 sm:px-4"
        role="group"
        aria-label="Commentary filters"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'boundaries', label: 'Boundaries' },
              { id: 'wickets', label: 'Wickets' },
              { id: 'overs', label: 'Overs' }
            ] as const
          ).map((item) => {
            const active = filter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(item.id)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                  active
                    ? 'bg-emerald-500 text-navy-950'
                    : 'border border-slate-700 bg-navy-900 text-slate-300 hover:border-slate-500'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        {pendingNewCount > 0 && (
          <button
            type="button"
            onClick={jumpToNewest}
            className="inline-flex items-center gap-1 rounded-full bg-emerald-500 px-2.5 py-1 text-[10px] font-bold text-navy-950 shadow transition hover:bg-emerald-400"
          >
            <ArrowUp className="h-3 w-3" aria-hidden="true" />
            New deliveries ({pendingNewCount})
          </button>
        )}
      </div>

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="custom-scroll flex-1 overflow-y-auto p-3 sm:p-4 space-y-2.5"
      >
        {loading ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading commentary">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-16 animate-pulse rounded-xl bg-navy-800/70" />
            ))}
          </div>
        ) : filter === 'overs' ? (
          overSummaries.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center px-4">
              <Clock className="h-8 w-8 text-slate-600 mb-2" aria-hidden="true" />
              <p className="text-sm font-semibold text-slate-300">No completed overs yet</p>
              <p className="mt-1 text-xs text-slate-500">
                End-of-over summaries appear once all 6 legal balls are recorded.
              </p>
            </div>
          ) : (
            overSummaries.map((ov) => (
              <article
                key={ov.key}
                className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-extrabold uppercase tracking-wider text-emerald-300">
                    End of Over {ov.overNumber}
                  </span>
                  <span className="tabular-nums font-bold text-white">
                    Inn {ov.innings} · {ov.endScore}
                  </span>
                </div>
                <p className="text-[11px] text-slate-300 tabular-nums">
                  This over: <strong className="text-white">{ov.runs}</strong> {pluralize(ov.runs, 'run')},{' '}
                  <strong className="text-white">{ov.wickets}</strong> {pluralize(ov.wickets, 'wicket')}
                  {ov.extras > 0 ? ` · ${ov.extras} ${pluralize(ov.extras, 'extra')} (${ov.wides} wd, ${ov.noBalls} nb)` : ''}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {ov.chips.map((c) => (
                    <span
                      key={c.seq}
                      className={`inline-flex h-6 min-w-[1.6rem] items-center justify-center rounded border px-1.5 text-[10px] font-bold tabular-nums ${getChipStyle(
                        c.kind
                      )}`}
                    >
                      {c.label}
                    </span>
                  ))}
                </div>
              </article>
            ))
          )
        ) : filteredBalls.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center px-4">
            <Clock className="h-8 w-8 text-slate-600 mb-2" aria-hidden="true" />
            <p className="text-sm font-semibold text-slate-300">
              {filter === 'all' ? 'No deliveries yet' : `No ${filter} in loaded feed`}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {filter === 'all'
                ? 'Commentary updates automatically as each ball is bowled.'
                : 'Switch back to All to inspect every recorded delivery.'}
            </p>
          </div>
        ) : (
          filteredBalls.map((ball) => {
            const overEnd = filter === 'all' ? summaryByAnchorSeq.get(ball.seq) : undefined;
            return (
              <div key={`${ball.matchCycleId}-${ball.seq}`} className="space-y-2">
                {overEnd && (
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-[11px]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-extrabold uppercase tracking-wider text-emerald-300">
                        End of Over {overEnd.overNumber}
                      </span>
                      <span className="tabular-nums font-bold text-white">
                        Inn {overEnd.innings} · {overEnd.endScore}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-slate-300 tabular-nums">
                      <span>
                        {overEnd.runs} {pluralize(overEnd.runs, 'run')}, {overEnd.wickets}{' '}
                        {pluralize(overEnd.wickets, 'wicket')}
                        {overEnd.extras > 0 ? ` (${overEnd.extras} ext)` : ''}
                      </span>
                      <span className="flex flex-wrap gap-1">
                        {overEnd.chips.map((c) => (
                          <span
                            key={c.seq}
                            className={`rounded border px-1 text-[10px] font-bold ${getChipStyle(c.kind)}`}
                          >
                            {c.label}
                          </span>
                        ))}
                      </span>
                    </div>
                  </div>
                )}

                <article className="rounded-xl border border-slate-800/80 bg-navy-950/60 p-3 transition hover:border-slate-700 animate-slide-in">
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

                      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
                        <span className="tabular-nums">seq #{ball.seq}</span>
                        <span className="truncate max-w-[140px]">{ball.matchCycleId}</span>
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
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
