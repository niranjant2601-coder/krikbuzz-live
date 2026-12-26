import { useState } from 'react';
import { BookOpen, ChevronDown, ChevronUp, Gauge, TrendingUp } from 'lucide-react';
import type { DeliveryPayload, MatchSummary } from '@krikbuzz/shared';
import {
  CRICKET_GLOSSARY,
  buildChaseSummary,
  buildMomentumSummary,
  buildScoreExplanation,
  pluralize
} from '../lib/matchInsights.js';

interface MatchInsightsProps {
  match: MatchSummary | null;
  balls: DeliveryPayload[];
  isOffline?: boolean;
}

const PRESSURE_BADGE: Record<string, string> = {
  'On pace': 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  'Needs to accelerate': 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  'High scoring pressure': 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  'Target reached': 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  'Chase ended': 'bg-slate-700/60 text-slate-300 border-slate-600'
};

export function MatchInsights({ match, balls, isOffline = false }: MatchInsightsProps) {
  const [open, setOpen] = useState(false);
  const [glossaryOpen, setGlossaryOpen] = useState(false);

  if (!match) return null;

  const explanationLines = buildScoreExplanation(match, isOffline);
  const chase = buildChaseSummary(match);
  const momentum = buildMomentumSummary(match, balls);

  return (
    <section className="glass-card rounded-2xl overflow-hidden" aria-label="Match Insights">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls="match-insights-body"
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-navy-850/60 sm:px-6"
      >
        <div className="min-w-0">
          <h2 className="text-sm font-bold text-white">Match Insights</h2>
          <p className="text-[11px] text-slate-400">
            Explain Score · Chase Situation · Recent Momentum · Rule-based (no AI)
          </p>
        </div>
        {open ? (
          <ChevronUp className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
        ) : (
          <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
        )}
      </button>

      {open && (
        <div
          id="match-insights-body"
          className="grid gap-3 border-t border-slate-800/80 p-4 sm:p-5 lg:grid-cols-3"
        >
          {/* Explain Score */}
          <div className="rounded-xl border border-slate-800/80 bg-navy-950/60 p-3.5 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-bold text-white">
              <BookOpen className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              <h3>Explain Score</h3>
            </div>
            <div className="space-y-1 text-xs leading-relaxed text-slate-200">
              {explanationLines.map((line, idx) => (
                <p key={idx}>{line}</p>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setGlossaryOpen((v) => !v)}
              aria-expanded={glossaryOpen}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-300 underline-offset-2 hover:underline"
            >
              {glossaryOpen ? 'Hide cricket terms' : 'Explain cricket terms'}
            </button>
            {glossaryOpen && (
              <dl className="space-y-1.5 border-t border-slate-800 pt-2 text-[11px]">
                {CRICKET_GLOSSARY.map((item) => (
                  <div key={item.term}>
                    <dt className="inline font-semibold text-slate-100">{item.term}: </dt>
                    <dd className="inline text-slate-400">{item.meaning}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>

          {/* Chase Situation */}
          <div className="rounded-xl border border-slate-800/80 bg-navy-950/60 p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-white">
                <Gauge className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                <h3>Chase Situation</h3>
              </div>
              {chase && (
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                    PRESSURE_BADGE[chase.pressure] ?? PRESSURE_BADGE['Chase ended']
                  }`}
                >
                  {chase.pressure}
                </span>
              )}
            </div>

            {!chase ? (
              <p className="text-xs leading-relaxed text-slate-400">
                Chase guidance appears automatically in the second innings once a target is set.
              </p>
            ) : (
              <div className="space-y-1.5 text-xs text-slate-200 tabular-nums">
                <p>
                  <strong>{chase.runsNeeded}</strong> {chase.runsNeeded === 1 ? 'run' : 'runs'} needed from{' '}
                  <strong>{chase.ballsRemaining}</strong> legal {chase.ballsRemaining === 1 ? 'ball' : 'balls'}
                </p>
                {chase.requiredRate !== null && chase.runsNeeded > 0 && (
                  <p className="text-slate-300">
                    Required rate: <strong className="text-white">{chase.requiredRate.toFixed(2)}</strong>
                    {chase.currentRate !== null && (
                      <>
                        {' '}· Current rate: <strong className="text-white">{chase.currentRate.toFixed(2)}</strong>
                      </>
                    )}
                  </p>
                )}
                {chase.avgRunsPerBall !== null && chase.runsNeeded > 0 && (
                  <p className="text-slate-300">
                    Average required: <strong className="text-white">{chase.avgRunsPerBall.toFixed(2)}</strong> runs per ball
                  </p>
                )}
                <p className="border-t border-slate-800 pt-1.5 text-[11px] leading-relaxed text-slate-400">
                  {chase.howCalculated}
                </p>
              </div>
            )}
          </div>

          {/* Recent Momentum */}
          <div className="rounded-xl border border-slate-800/80 bg-navy-950/60 p-3.5 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-bold text-white">
              <TrendingUp className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
              <h3>Recent Momentum</h3>
            </div>
            <p className="text-xs leading-relaxed text-slate-200">{momentum.headline}</p>
            {momentum.previousOver && (
              <p className="text-[11px] text-slate-400 tabular-nums">
                Previous completed over (Ov {momentum.previousOver.overNumber}):{' '}
                <strong className="text-slate-200">
                  {momentum.previousOver.runs} {pluralize(momentum.previousOver.runs, 'run')}
                </strong>
              </p>
            )}
            {momentum.latestOver && (
              <div className="space-y-1 rounded-lg border border-slate-800 bg-navy-900/70 p-2.5 text-[11px] text-slate-300 tabular-nums">
                <p className="font-semibold text-white">
                  Latest completed over (Ov {momentum.latestOver.overNumber}): {momentum.latestOver.runs}{' '}
                  {momentum.latestOver.runs === 1 ? 'run' : 'runs'}
                </p>
                <p>
                  Wickets: <strong>{momentum.latestOver.wickets}</strong> · Fours:{' '}
                  <strong>{momentum.latestOver.fours}</strong> · Sixes:{' '}
                  <strong>{momentum.latestOver.sixes}</strong> · Extras:{' '}
                  <strong>{momentum.latestOver.extras}</strong>
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
