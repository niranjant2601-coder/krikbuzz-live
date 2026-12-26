import { useEffect, useState } from 'react';
import { AlertCircle, ArrowLeft, CalendarClock, Clock, FileSpreadsheet, MapPin } from 'lucide-react';
import type { ExternalMatchSummary, ExternalScorecard } from '@krikbuzz/shared';
import { api } from '../lib/api.js';

interface ExternalMatchViewProps {
  match: ExternalMatchSummary;
  isOffline: boolean;
  onBackToDemo: () => void;
}

export function ExternalMatchView({ match, isOffline, onBackToDemo }: ExternalMatchViewProps) {
  const [subTab, setSubTab] = useState<'overview' | 'scorecard'>('overview');
  const [scorecard, setScorecard] = useState<ExternalScorecard | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSubTab('overview');
    setScorecard(null);
    setError(null);
  }, [match.externalId]);

  useEffect(() => {
    if (subTab !== 'scorecard' || isOffline) return;
    let active = true;
    setLoading(true);
    setError(null);
    api
      .getExternalScorecard(match.externalId)
      .then((res) => {
        if (active) setScorecard(res.scorecard);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Scorecard unavailable.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [subTab, match.externalId, isOffline]);

  const normalizedStart =
    match.dateTimeGMT && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(match.dateTimeGMT.trim())
      ? `${match.dateTimeGMT.trim()}Z`
      : match.dateTimeGMT;
  const localStart = normalizedStart
    ? new Date(normalizedStart).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true
      }) + ' IST'
    : null;
  const updatedText =
    new Date(match.lastUpdatedAt).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    }) + ' IST';

  return (
    <div className="space-y-4">
      <div className="glass-card rounded-2xl p-4 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onBackToDemo}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-navy-900 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-slate-500"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Back to Demo Match
          </button>
          <span
            className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
              match.status === 'Rain Delay' ||
              match.status === 'Interrupted' ||
              match.status === 'Delayed' ||
              match.status === 'Innings Break' ||
              match.status === 'Stumps' ||
              match.status === 'Lunch' ||
              match.status === 'Tea'
                ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                : match.status === 'Cancelled' || match.status === 'Abandoned' || match.status === 'Data Unavailable'
                  ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                  : match.status === 'Live'
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-sky-500/30 bg-sky-500/10 text-sky-300'
            }`}
          >
            External Match · {match.status}
          </span>
        </div>

        <div>
          <h2 className="text-lg font-bold text-white sm:text-xl">{match.name}</h2>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
            <span>{match.matchType}</span>
            {match.tournament && <span>{match.tournament}</span>}
            {match.venue && (
              <span className="inline-flex items-center gap-1">
                <MapPin className="h-3 w-3" aria-hidden="true" />
                {match.venue}
              </span>
            )}
            {localStart && (
              <span className="inline-flex items-center gap-1">
                <CalendarClock className="h-3 w-3" aria-hidden="true" />
                {localStart}
              </span>
            )}
          </p>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2">
          {match.score.length > 0 ? (
            match.score.map((s, idx) => (
              <div
                key={idx}
                className="flex items-center justify-between rounded-xl border border-slate-800 bg-navy-950/60 px-4 py-3 text-xs tabular-nums"
              >
                <span className="font-semibold text-slate-200">{s.inning}</span>
                <span className="text-base font-extrabold text-white">
                  {s.runs}/{s.wickets}{' '}
                  <span className="text-xs font-normal text-slate-400">({s.overs} ov)</span>
                </span>
              </div>
            ))
          ) : (
            <p className="text-xs text-slate-400">{match.statusText}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-3 text-[11px] text-slate-400">
          <span className="inline-flex items-center gap-1 tabular-nums">
            <Clock className="h-3 w-3" aria-hidden="true" />
            Last updated: {updatedText}
            {match.isStale ? ' (cached / delayed)' : ''}
          </span>
          <span>{match.disclaimer}</span>
        </div>
      </div>

      <div className="flex items-center gap-2 border-b border-slate-800 pb-3" role="tablist" aria-label="Real match sections">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'overview'}
          onClick={() => setSubTab('overview')}
          className={`rounded-xl px-4 py-2 text-xs font-bold transition ${
            subTab === 'overview'
              ? 'bg-emerald-500 text-navy-950'
              : 'border border-slate-800 bg-navy-900 text-slate-300'
          }`}
        >
          Overview
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'scorecard'}
          onClick={() => setSubTab('scorecard')}
          className={`rounded-xl px-4 py-2 text-xs font-bold transition ${
            subTab === 'scorecard'
              ? 'bg-emerald-500 text-navy-950'
              : 'border border-slate-800 bg-navy-900 text-slate-300'
          }`}
        >
          Scorecard
        </button>
      </div>

      {subTab === 'overview' ? (
        <div className="glass-card rounded-2xl p-4 sm:p-5 text-xs text-slate-300 space-y-2">
          <p className="font-semibold text-white">{match.resultText || match.statusText}</p>
          <p className="text-slate-400">
            Predictions, Fan Chat, AI Commentary, and Ask the Match are scoped exclusively to the live simulated Demo Match so real and simulated data never mix.
          </p>
        </div>
      ) : isOffline ? (
        <div className="glass-card rounded-2xl p-5 text-xs text-slate-300">
          Detailed external scorecards require an internet connection.
        </div>
      ) : loading ? (
        <div className="glass-card h-36 animate-pulse rounded-2xl" aria-busy="true" />
      ) : error || !scorecard || scorecard.innings.length === 0 ? (
        <div className="glass-card flex items-start gap-2 rounded-2xl p-5 text-xs text-slate-300">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
          <span>{error || scorecard?.dataUnavailableReason || 'Detailed scorecard is unavailable for this match.'}</span>
        </div>
      ) : (
        <section className="glass-card rounded-2xl p-4 sm:p-5 space-y-4">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            <h3 className="text-sm font-bold text-white">External Scorecard</h3>
          </div>
          {scorecard.innings.map((inn, i) => (
            <div key={i} className="space-y-3 rounded-xl border border-slate-800 bg-navy-950/50 p-3.5">
              <h4 className="text-xs font-bold text-white">{inn.label}</h4>
              <div className="overflow-x-auto custom-scroll">
                <table className="w-full min-w-[460px] text-left text-xs">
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
                    {inn.batting.map((b, bi) => (
                      <tr key={bi}>
                        <td className="py-1.5 pr-2 font-semibold text-white">{b.name}</td>
                        <td className="py-1.5 pr-2 text-slate-400">{b.dismissal}</td>
                        <td className="py-1.5 px-2 text-right font-bold text-white">{b.runs}</td>
                        <td className="py-1.5 px-2 text-right text-slate-300">{b.balls}</td>
                        <td className="py-1.5 px-2 text-right text-slate-300">{b.fours}</td>
                        <td className="py-1.5 px-2 text-right text-slate-300">{b.sixes}</td>
                        <td className="py-1.5 pl-2 text-right text-slate-300">
                          {b.strikeRate !== null ? b.strikeRate.toFixed(1) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {(inn.extrasText || inn.totalText) && (
                <div className="flex flex-wrap justify-between gap-2 text-[11px] text-slate-300 tabular-nums">
                  <span>{inn.extrasText ? `Extras: ${inn.extrasText}` : ''}</span>
                  <span className="font-bold text-white">{inn.totalText ? `Total: ${inn.totalText}` : ''}</span>
                </div>
              )}
              {inn.bowling.length > 0 && (
                <div className="overflow-x-auto custom-scroll">
                  <table className="w-full min-w-[400px] text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                        <th className="py-1.5 pr-2">Bowler</th>
                        <th className="py-1.5 px-2 text-right">O</th>
                        <th className="py-1.5 px-2 text-right">M</th>
                        <th className="py-1.5 px-2 text-right">R</th>
                        <th className="py-1.5 px-2 text-right">W</th>
                        <th className="py-1.5 pl-2 text-right">Econ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60 tabular-nums">
                      {inn.bowling.map((bw, bwi) => (
                        <tr key={bwi}>
                          <td className="py-1.5 pr-2 font-semibold text-white">{bw.name}</td>
                          <td className="py-1.5 px-2 text-right text-slate-300">{bw.overs}</td>
                          <td className="py-1.5 px-2 text-right text-slate-300">
                            {bw.maidens !== null ? bw.maidens : '—'}
                          </td>
                          <td className="py-1.5 px-2 text-right text-slate-300">{bw.runs}</td>
                          <td className="py-1.5 px-2 text-right font-bold text-emerald-400">{bw.wickets}</td>
                          <td className="py-1.5 pl-2 text-right text-slate-300">
                            {bw.economy !== null ? bw.economy.toFixed(2) : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
