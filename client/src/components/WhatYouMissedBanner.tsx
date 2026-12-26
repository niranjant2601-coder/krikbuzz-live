import { useState } from 'react';
import { ChevronDown, ChevronUp, Wifi, X } from 'lucide-react';
import type { MissedSummary } from '../lib/matchInsights.js';

interface WhatYouMissedBannerProps {
  summary: MissedSummary;
  onDismiss: () => void;
}

export function WhatYouMissedBanner({ summary, onDismiss }: WhatYouMissedBannerProps) {
  const [expanded, setExpanded] = useState(false);

  const title = summary.cycleChanged
    ? 'A new match started while you were away'
    : summary.inningsChanged
      ? 'Innings changed while you were away'
      : "Here's what you missed";

  const { segment, after, before } = summary;
  const canCompareSameSegment = Boolean(before && after && !summary.cycleChanged && !summary.inningsChanged);

  return (
    <section
      role="status"
      aria-label="Reconnection recovery summary"
      className="rounded-2xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-100"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <Wifi className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
            <span className="font-bold text-white">You&apos;re back online!</span>
            <span className="text-emerald-200">{title}</span>
          </div>

          <div className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums text-emerald-100">
            <span>
              <strong>{summary.totalDeliveries}</strong>{' '}
              {summary.totalDeliveries === 1 ? 'delivery' : 'deliveries'} recovered
            </span>
            {segment.deliveries > 0 && (
              <>
                <span>
                  <strong>{segment.runs}</strong> {segment.runs === 1 ? 'run' : 'runs'}
                </span>
                <span>
                  <strong>{segment.wickets}</strong> {segment.wickets === 1 ? 'wicket' : 'wickets'}
                </span>
                <span>
                  <strong>{segment.fours}</strong> {segment.fours === 1 ? 'four' : 'fours'}
                </span>
                <span>
                  <strong>{segment.sixes}</strong> {segment.sixes === 1 ? 'six' : 'sixes'}
                </span>
              </>
            )}
          </div>

          {canCompareSameSegment && before && after && (
            <p className="text-[11px] text-emerald-200/90 tabular-nums">
              Before disconnect: <strong>{before.runs}/{before.wickets}</strong> ({before.overs}) · Current score:{' '}
              <strong>{after.runs}/{after.wickets}</strong> ({after.overs})
            </p>
          )}

          {summary.cycleChanged && after && (
            <p className="text-[11px] text-emerald-200/90 tabular-nums">
              Now showing Cycle #{after.cycleNumber} · {after.battingTeamName} {after.runs}/{after.wickets} ({after.overs})
            </p>
          )}

          {summary.inningsChanged && after && (
            <p className="text-[11px] text-emerald-200/90 tabular-nums">
              Now in Innings {after.innings} · {after.battingTeamName} {after.runs}/{after.wickets} ({after.overs})
            </p>
          )}

          {after && after.innings === 2 && after.status !== 'completed' && after.requiredRuns !== null && after.ballsRemaining !== null && (
            <p className="text-[11px] font-medium text-amber-200 tabular-nums">
              {after.requiredRuns === 0
                ? 'Target reached.'
                : `${after.requiredRuns} ${after.requiredRuns === 1 ? 'run' : 'runs'} needed from ${after.ballsRemaining} legal ${after.ballsRemaining === 1 ? 'ball' : 'balls'}.`}
            </p>
          )}

          {summary.partial && (
            <p className="text-[11px] text-amber-200/90">
              Showing verified recovered totals only (some delivery details were unavailable during sync).
            </p>
          )}

          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-300 underline-offset-2 hover:underline"
          >
            {expanded ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
            {expanded ? 'Hide details' : 'Show details'}
          </button>

          {expanded && (
            <div className="space-y-1.5 rounded-xl border border-emerald-500/20 bg-navy-950/60 p-3 text-[11px] text-slate-200">
              <p className="tabular-nums">
                Legal balls in latest segment: <strong>{segment.legalBalls}</strong> · Wides: <strong>{segment.wides}</strong> · No-balls:{' '}
                <strong>{segment.noBalls}</strong> · Extra runs: <strong>{segment.extraRuns}</strong>
              </p>
              {summary.priorSegmentDeliveries > 0 && (
                <p className="text-slate-400 tabular-nums">
                  {summary.priorSegmentDeliveries} earlier {summary.priorSegmentDeliveries === 1 ? 'delivery' : 'deliveries'} from the prior {summary.cycleChanged ? 'match cycle' : 'innings'} are kept separate.
                </p>
              )}
              {summary.highlights.length > 0 && (
                <ul className="space-y-1 border-t border-slate-800 pt-1.5">
                  {summary.highlights.map((h) => (
                    <li key={h.seq} className="tabular-nums text-slate-300">
                      <span className="font-bold text-emerald-300">{h.oversDisplay}</span> ({h.eventLabel}) — {h.bowler} to {h.striker}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss recovery summary"
          className="rounded-lg p-1 text-emerald-200/80 transition hover:bg-emerald-500/20 hover:text-white"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}
