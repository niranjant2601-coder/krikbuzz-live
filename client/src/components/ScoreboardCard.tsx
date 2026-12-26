import { Activity, MapPin, ShieldAlert, Trophy, WifiOff } from 'lucide-react';
import type { DeliveryPayload, MatchSummary } from '@krikbuzz/shared';
import { pluralize, selectRecentInningsDeliveries } from '../lib/matchInsights.js';

interface ScoreboardCardProps {
  match: MatchSummary | null;
  recentBalls: DeliveryPayload[];
  loading: boolean;
  isOffline?: boolean;
  lastSavedAt?: string | null;
}

function getBallPillClass(ball: DeliveryPayload): string {
  if (ball.isWicket) return 'bg-rose-500 text-white border-rose-400 shadow-rose-950/60';
  if (ball.isBoundarySix) return 'bg-emerald-500 text-navy-950 border-emerald-300 shadow-emerald-950/60';
  if (ball.isBoundaryFour) return 'bg-sky-500 text-navy-950 border-sky-300 shadow-sky-950/60';
  if (ball.extraType !== 'none') return 'bg-amber-500/20 text-amber-300 border-amber-500/40';
  if (ball.totalRuns === 0) return 'bg-navy-800 text-slate-400 border-slate-700';
  return 'bg-navy-700 text-slate-100 border-slate-600';
}

export function ScoreboardCard({
  match,
  recentBalls,
  loading,
  isOffline = false,
  lastSavedAt = null
}: ScoreboardCardProps) {
  if (!loading && !match && isOffline) {
    return (
      <section
        className="glass-card rounded-2xl border-amber-500/30 p-6 text-center sm:p-8"
        aria-label="Offline scorecard unavailable"
      >
        <WifiOff className="mx-auto mb-3 h-9 w-9 text-amber-400" aria-hidden="true" />
        <h2 className="text-base font-bold text-white">No saved scorecard available offline</h2>
        <p className="mx-auto mt-1.5 max-w-md text-xs text-slate-400">
          Connect to the internet once to load and save the latest public scorecard on this device.
        </p>
      </section>
    );
  }

  if (loading || !match) {
    return (
      <section className="glass-card rounded-2xl p-5 sm:p-6" aria-busy="true" aria-label="Loading live scoreboard">
        <div className="animate-pulse space-y-5">
          <div className="flex justify-between">
            <div className="h-4 w-40 rounded bg-navy-700" />
            <div className="h-5 w-20 rounded-full bg-navy-700" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="h-16 rounded-xl bg-navy-800" />
            <div className="h-16 rounded-xl bg-navy-800" />
          </div>
          <div className="flex gap-2">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-9 w-9 rounded-full bg-navy-800" />
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="h-24 rounded-xl bg-navy-800" />
            <div className="h-24 rounded-xl bg-navy-800" />
          </div>
        </div>
      </section>
    );
  }

  const activeInnings = match.currentInnings === 2 && match.innings[1] ? match.innings[1] : match.innings[0];
  const firstInnings = match.innings[0];
  const striker = activeInnings.batters.find((b) => b.playerId === activeInnings.strikerId);
  const nonStriker = activeInnings.batters.find((b) => b.playerId === activeInnings.nonStrikerId);
  const bowler = activeInnings.bowlers.find((b) => b.playerId === activeInnings.currentBowlerId);
  const lastTwelve = selectRecentInningsDeliveries(
    recentBalls,
    match.matchCycleId,
    match.currentInnings,
    12
  );

  const formattedSavedAt = lastSavedAt
    ? new Date(lastSavedAt).toLocaleString([], {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      })
    : null;

  return (
    <section
      className="glass-card overflow-hidden rounded-2xl shadow-xl shadow-black/30"
      aria-label={isOffline ? 'Saved Offline Match Scoreboard' : 'Live Match Scoreboard'}
    >
      {/* Top strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-gradient-to-r from-navy-850 via-navy-900 to-emerald-950/30 px-4 py-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
          {isOffline ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-2.5 py-0.5 font-bold uppercase tracking-wider text-amber-300">
              <WifiOff className="h-3 w-3" aria-hidden="true" />
              Saved (Offline)
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 font-bold uppercase tracking-wider text-emerald-300">
              <Activity className="h-3 w-3" aria-hidden="true" />
              {match.status === 'completed' ? 'Result · Simulation' : 'Live Simulation'}
            </span>
          )}
          <span className="font-semibold text-white">{match.format}</span>
          <span className="text-slate-600" aria-hidden="true">•</span>
          <span className="inline-flex items-center gap-1 text-slate-400">
            <MapPin className="h-3 w-3" aria-hidden="true" />
            {match.venue}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-medium text-slate-400">
          <span>
            Cycle #{match.cycleNumber} · Innings {match.currentInnings}/2
          </span>
          {isOffline && (
            <>
              <span className="text-slate-600" aria-hidden="true">•</span>
              <span className="tabular-nums text-amber-300/90">ID: {match.matchCycleId}</span>
            </>
          )}
          {isOffline && formattedSavedAt && (
            <>
              <span className="text-slate-600" aria-hidden="true">•</span>
              <span className="tabular-nums text-slate-300">Saved: {formattedSavedAt}</span>
            </>
          )}
        </div>
      </div>

      {/* Main score area */}
      <div className="p-4 sm:p-6">
        <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr] lg:items-center">
          <div>
            <div className="flex items-center gap-3">
              <div
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-xs font-extrabold text-white shadow-inner"
                style={{ backgroundColor: activeInnings.battingTeam.primaryColor }}
                aria-hidden="true"
              >
                {activeInnings.battingTeam.shortName}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  {isOffline ? 'Last saved batting' : 'Batting now'}
                </p>
                <h2 className="truncate text-lg font-bold text-white sm:text-xl">
                  {activeInnings.battingTeam.name}
                </h2>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-baseline gap-3">
              <span className="tabular-nums text-4xl font-extrabold tracking-tight text-white sm:text-5xl">
                {activeInnings.runs}/{activeInnings.wickets}
              </span>
              <span className="tabular-nums text-lg font-semibold text-emerald-400 sm:text-xl">
                ({activeInnings.overs} ov)
              </span>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-300">
              <span>
                CRR: <strong className="tabular-nums text-white">{activeInnings.runRate.toFixed(2)}</strong>
              </span>
              {match.requiredRunRate !== null && match.currentInnings === 2 && (
                <span>
                  RRR: <strong className="tabular-nums text-amber-300">{match.requiredRunRate.toFixed(2)}</strong>
                </span>
              )}
              <span>
                Extras: <strong className="tabular-nums text-white">{activeInnings.extras.total}</strong>{' '}
                <span className="text-slate-400">
                  ({activeInnings.extras.wides}wd, {activeInnings.extras.noBalls}nb)
                </span>
              </span>
            </div>
          </div>

          {/* Match situation / 1st innings summary */}
          <div className="space-y-2.5 rounded-xl border border-slate-800/90 bg-navy-950/70 p-4">
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-2 font-semibold text-slate-200">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: firstInnings.battingTeam.primaryColor }}
                  aria-hidden="true"
                />
                {firstInnings.battingTeam.name}
              </span>
              <span className="tabular-nums font-bold text-white">
                {firstInnings.runs}/{firstInnings.wickets}{' '}
                <span className="font-normal text-slate-400">({firstInnings.overs})</span>
              </span>
            </div>

            {match.currentInnings === 2 && match.innings[1] && (
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-2 font-semibold text-slate-200">
                  <span
                    className="inline-block h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: match.innings[1].battingTeam.primaryColor }}
                    aria-hidden="true"
                  />
                  {match.innings[1].battingTeam.name}
                </span>
                <span className="tabular-nums font-bold text-emerald-400">
                  {match.innings[1].runs}/{match.innings[1].wickets}{' '}
                  <span className="font-normal text-slate-400">({match.innings[1].overs})</span>
                </span>
              </div>
            )}

            <div className="border-t border-slate-800 pt-2.5 text-xs">
              {match.status === 'completed' && match.resultText ? (
                <p className="flex items-center gap-1.5 font-semibold text-emerald-300">
                  <Trophy className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {match.resultText}
                    {isOffline ? ' (saved snapshot)' : ' — Next cycle restarting shortly'}
                  </span>
                </p>
              ) : match.currentInnings === 2 && match.target !== null ? (
                (() => {
                  const needed = match.requiredRuns ?? 0;
                  const ballsLeft = match.ballsRemaining ?? 0;
                  return (
                    <p className="font-medium text-amber-300">
                      Target <span className="tabular-nums font-bold">{match.target}</span> · Need{' '}
                      <span className="tabular-nums font-bold">{needed}</span> {pluralize(needed, 'run')} from{' '}
                      <span className="tabular-nums font-bold">{ballsLeft}</span> legal {pluralize(ballsLeft, 'ball')}
                    </p>
                  );
                })()
              ) : (
                (() => {
                  const ballsLeft = Math.max(0, match.oversPerInnings * 6 - activeInnings.legalBalls);
                  return (
                    <p className="text-slate-400">
                      First innings in progress ·{' '}
                      <span className="tabular-nums font-medium text-slate-200">{ballsLeft}</span> legal{' '}
                      {pluralize(ballsLeft, 'ball')} remaining
                    </p>
                  );
                })()
              )}
            </div>
          </div>
        </div>

        {/* Recent deliveries strip */}
        <div className="mt-5 border-t border-slate-800/80 pt-4">
          <div className="mb-2 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            <span>Recent Deliveries</span>
            <span className="text-slate-500">Latest on right</span>
          </div>
          {lastTwelve.length === 0 ? (
            <p className="text-xs text-slate-500">Waiting for first delivery...</p>
          ) : (
            <div className="flex flex-wrap gap-2" role="list" aria-label="Recent delivery outcomes">
              {lastTwelve.map((ball) => (
                <span
                  key={ball.seq}
                  role="listitem"
                  title={`${ball.oversDisplay}: ${ball.bowler} to ${ball.striker} — ${ball.totalRuns} ${pluralize(ball.totalRuns, 'run')}`}
                  className={`inline-flex h-8 min-w-[2rem] items-center justify-center rounded-full border px-2 text-xs font-extrabold shadow-sm animate-slide-in tabular-nums ${getBallPillClass(
                    ball
                  )}`}
                >
                  {ball.eventLabel}
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Batters & Bowler tables */}
        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-slate-800/80 bg-navy-950/60 p-3.5">
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Current Batters
            </h3>
            <div className="space-y-2 text-xs">
              {[striker, nonStriker].filter(Boolean).map((batter) => {
                const isStriker = batter!.playerId === activeInnings.strikerId;
                return (
                  <div key={batter!.playerId} className="flex items-center justify-between gap-2">
                    <span className={`truncate font-semibold ${isStriker ? 'text-white' : 'text-slate-300'}`}>
                      {batter!.name}
                      {isStriker && (
                        <span className="ml-1 text-emerald-400" title="On strike" aria-label="(on strike)">
                          *
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 tabular-nums text-slate-300">
                      <strong className="text-white">{batter!.runs}</strong> ({batter!.balls}) ·{' '}
                      <span className="text-slate-400">
                        {batter!.fours}×4 {batter!.sixes}×6 · SR {batter!.strikeRate.toFixed(0)}
                      </span>
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800/80 bg-navy-950/60 p-3.5">
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Current Bowler
            </h3>
            {bowler ? (
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="truncate font-semibold text-white">{bowler.name}</span>
                <span className="shrink-0 tabular-nums text-slate-300">
                  <strong className="text-emerald-400">
                    {bowler.wickets}/{bowler.runsConceded}
                  </strong>{' '}
                  ({bowler.overs} ov) · Econ {bowler.economy.toFixed(1)}
                </span>
              </div>
            ) : (
              <p className="flex items-center gap-1.5 text-xs text-slate-500">
                <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" /> No bowler data yet.
              </p>
            )}
            {bowler && (
              <p className="mt-2 text-[11px] text-slate-400">
                Extras this spell: {bowler.wides} wd, {bowler.noBalls} nb
              </p>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
