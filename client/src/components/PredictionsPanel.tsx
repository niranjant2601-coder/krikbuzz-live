import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Lock, Target, Trophy } from 'lucide-react';
import {
  PREDICTION_BUCKETS,
  type LeaderboardEntry,
  type MatchSummary,
  type PredictionBucket,
  type PredictionRecord
} from '@krikbuzz/shared';
import { api } from '../lib/api.js';
import { useAuth } from '../hooks/useAuth.js';

interface PredictionsPanelProps {
  matchId: string;
  match: MatchSummary | null;
  leaderboard: LeaderboardEntry[];
  onOpenAuth: () => void;
  isOffline?: boolean;
}

export function PredictionsPanel({
  matchId,
  match,
  leaderboard,
  onOpenAuth,
  isOffline = false
}: PredictionsPanelProps) {
  const { user } = useAuth();
  const [myPredictions, setMyPredictions] = useState<PredictionRecord[]>([]);
  const [selectedBucket, setSelectedBucket] = useState<PredictionBucket>('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!user) {
      setMyPredictions([]);
      return;
    }
    api
      .getMyPredictions(matchId)
      .then((res) => setMyPredictions(res.predictions))
      .catch(() => {
        // Silent retry when match updates
      });
  }, [matchId, user, match?.matchCycleId, match?.lastSeq]);

  const activeInnings = match
    ? match.currentInnings === 2 && match.innings[1]
      ? match.innings[1]
      : match.innings[0]
    : null;

  // Next predictable over (if current over has already started, suggest currentOverNumber + 1)
  const targetInnings: 1 | 2 = match?.currentInnings ?? 1;
  let targetOver = 1;
  let canPredict = false;

  if (match && activeInnings && match.status !== 'completed') {
    const candidate = activeInnings.currentOverStarted
      ? activeInnings.currentOverNumber + 1
      : activeInnings.currentOverNumber;
    if (candidate <= match.oversPerInnings) {
      targetOver = candidate;
      canPredict = true;
    }
  }

  const existingForTarget = myPredictions.find(
    (p) => p.innings === targetInnings && p.over === targetOver
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isOffline) return;
    if (!user) {
      onOpenAuth();
      return;
    }
    if (!canPredict) return;

    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await api.submitPrediction(matchId, {
        innings: targetInnings,
        over: targetOver,
        bucket: selectedBucket
      });
      setMyPredictions((prev) => [res.prediction, ...prev]);
      setFeedback({
        type: 'success',
        text: `Locked in ${res.prediction.bucket} runs for Innings ${res.prediction.innings}, Over ${res.prediction.over}!`
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to submit prediction.'
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {/* Prediction card */}
      <section className="glass-card rounded-2xl p-4 sm:p-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Target className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            <h2 className="text-sm font-bold text-white">Predict Upcoming Over</h2>
          </div>
          <span className="rounded-full bg-navy-800 px-2.5 py-0.5 text-[11px] font-semibold text-slate-300">
            10 pts exact · 3 pts adjacent
          </span>
        </div>

        <p className="mt-2 text-xs text-slate-400">
          Pick total runs (including wides &amp; no-balls) before the over&apos;s very first ball is bowled.
        </p>

        {!match ? (
          <div className="mt-4 h-24 animate-pulse rounded-xl bg-navy-800/70" />
        ) : !canPredict ? (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-slate-700/80 bg-navy-950/70 p-3.5 text-xs text-slate-300">
            <Lock className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
            <span>
              {match.status === 'completed'
                ? 'Match cycle completed. Predictions open when the next cycle starts.'
                : `Final over of Innings ${match.currentInnings} is underway. Next predictions open next innings.`}
            </span>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-4 space-y-3">
            <div className="flex items-center justify-between rounded-xl bg-navy-950/80 px-3.5 py-2.5 text-xs">
              <span className="text-slate-400">Target Over</span>
              <span className="font-bold text-emerald-400">
                Innings {targetInnings} · Over {targetOver}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Select runs bucket">
              {PREDICTION_BUCKETS.map((bucket) => {
                const active = selectedBucket === bucket;
                return (
                  <button
                    key={bucket}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={isOffline || Boolean(existingForTarget)}
                    onClick={() => setSelectedBucket(bucket)}
                    className={`rounded-xl border px-3 py-3 text-center text-sm font-extrabold transition tabular-nums ${
                      active
                        ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300'
                        : 'border-slate-700 bg-navy-950/70 text-slate-200 hover:border-slate-500'
                    } disabled:cursor-not-allowed disabled:opacity-50`}
                  >
                    {bucket}
                    <span className="block text-[10px] font-medium text-slate-400">runs</span>
                  </button>
                );
              })}
            </div>

            {existingForTarget ? (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                <span>
                  Your pick for Over {targetOver}: <strong>{existingForTarget.bucket} runs</strong> (Pending)
                </span>
              </div>
            ) : (
              <button
                type="submit"
                disabled={isOffline || submitting}
                className="w-full rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-navy-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isOffline
                  ? 'Offline — predictions disabled'
                  : user
                    ? submitting
                      ? 'Submitting...'
                      : `Lock in ${selectedBucket} runs`
                    : 'Sign in to predict'}
              </button>
            )}

            {feedback && (
              <div
                role="alert"
                className={`flex items-start gap-2 rounded-xl border p-2.5 text-xs ${
                  feedback.type === 'success'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                    : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                }`}
              >
                {feedback.type === 'success' ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                ) : (
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" aria-hidden="true" />
                )}
                <span>{feedback.text}</span>
              </div>
            )}
          </form>
        )}

        {/* My predictions history */}
        <div className="mt-5 border-t border-slate-800 pt-4">
          <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Your Predictions (This Cycle)
          </h3>
          {!user ? (
            <p className="text-xs text-slate-500">Sign in to track your prediction history and points.</p>
          ) : myPredictions.length === 0 ? (
            <p className="text-xs text-slate-500">No predictions placed yet in this match cycle.</p>
          ) : (
            <div className="custom-scroll max-h-40 space-y-1.5 overflow-y-auto pr-1">
              {myPredictions.map((pred) => (
                <div
                  key={pred.id}
                  className="flex items-center justify-between rounded-lg bg-navy-950/70 px-3 py-2 text-xs"
                >
                  <span className="text-slate-300">
                    Inn {pred.innings} · Ov {pred.over}{' '}
                    <strong className="text-white">({pred.bucket})</strong>
                  </span>
                  {pred.status === 'resolved' ? (
                    <span
                      className={`font-bold tabular-nums ${
                        pred.pointsAwarded === 10
                          ? 'text-emerald-400'
                          : pred.pointsAwarded === 3
                            ? 'text-amber-300'
                            : 'text-slate-400'
                      }`}
                    >
                      {pred.actualRuns}r · +{pred.pointsAwarded} pts
                    </span>
                  ) : (
                    <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                      Pending
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Leaderboard card */}
      <section className="glass-card rounded-2xl p-4 sm:p-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Trophy className="h-4 w-4 text-amber-400" aria-hidden="true" />
            <h2 className="text-sm font-bold text-white">Live Leaderboard</h2>
          </div>
          <span className="text-[11px] font-medium text-slate-400">
            {leaderboard.length} fan{leaderboard.length === 1 ? '' : 's'}
          </span>
        </div>

        {leaderboard.length === 0 ? (
          <div className="mt-8 flex flex-col items-center justify-center text-center px-4">
            <Trophy className="h-8 w-8 text-slate-600 mb-2" aria-hidden="true" />
            <p className="text-sm font-semibold text-slate-300">No scores yet</p>
            <p className="mt-1 text-xs text-slate-500">
              Be the first fan to predict an upcoming over and claim #1!
            </p>
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="py-2 pr-2">#</th>
                  <th className="py-2 pr-2">Fan</th>
                  <th className="py-2 px-2 text-right">Exact</th>
                  <th className="py-2 px-2 text-right">Played</th>
                  <th className="py-2 pl-2 text-right">Pts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {leaderboard.map((entry) => {
                  const isMe = user?.id === entry.userId;
                  return (
                    <tr
                      key={entry.userId}
                      className={isMe ? 'bg-emerald-500/10 text-emerald-200' : 'text-slate-200'}
                    >
                      <td className="py-2.5 pr-2 font-bold tabular-nums">
                        {entry.rank === 1 ? '🥇' : entry.rank === 2 ? '🥈' : entry.rank === 3 ? '🥉' : entry.rank}
                      </td>
                      <td className="py-2.5 pr-2 font-semibold truncate max-w-[140px]">
                        {entry.userName} {isMe && <span className="text-[10px] text-emerald-400">(you)</span>}
                      </td>
                      <td className="py-2.5 px-2 text-right tabular-nums text-slate-400">
                        {entry.exactHits}
                      </td>
                      <td className="py-2.5 px-2 text-right tabular-nums text-slate-400">
                        {entry.resolvedCount}/{entry.predictionsCount}
                      </td>
                      <td className="py-2.5 pl-2 text-right font-extrabold tabular-nums text-emerald-400">
                        {entry.totalPoints}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
