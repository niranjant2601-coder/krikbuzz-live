import { FileSpreadsheet } from 'lucide-react';
import type { MatchSummary } from '@krikbuzz/shared';

interface DetailedScorecardProps {
  match: MatchSummary | null;
  isOffline?: boolean;
}

export function DetailedScorecard({ match, isOffline = false }: DetailedScorecardProps) {
  if (!match) {
    return (
      <section className="glass-card rounded-2xl p-6 text-center text-xs text-slate-400">
        Scorecard data is not available yet.
      </section>
    );
  }

  const inningsList = match.innings.filter((inn): inn is NonNullable<typeof inn> => inn !== null);

  return (
    <section className="glass-card rounded-2xl p-4 sm:p-5 space-y-5" aria-label="Detailed Scorecard">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileSpreadsheet className="h-4 w-4 text-emerald-400" aria-hidden="true" />
          <h2 className="text-sm font-bold text-white">Detailed Scorecard</h2>
        </div>
        <span className="text-[11px] text-slate-400">
          {isOffline ? 'Saved snapshot (offline)' : 'Live simulation stats'} · Verified summary data only
        </span>
      </div>

      {inningsList.map((inn) => (
        <div key={inn.inningsNumber} className="space-y-3 rounded-xl border border-slate-800/80 bg-navy-950/50 p-3.5 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-white">
              Innings {inn.inningsNumber} — {inn.battingTeam.name}
            </h3>
            <span className="tabular-nums text-xs font-extrabold text-emerald-400">
              {inn.runs}/{inn.wickets} ({inn.overs} ov · CRR {inn.runRate.toFixed(2)})
            </span>
          </div>

          {/* Batting table */}
          <div className="overflow-x-auto custom-scroll">
            <table className="w-full min-w-[460px] text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="py-2 pr-2">Batter</th>
                  <th className="py-2 pr-2">Dismissal</th>
                  <th className="py-2 px-2 text-right">R</th>
                  <th className="py-2 px-2 text-right">B</th>
                  <th className="py-2 px-2 text-right">4s</th>
                  <th className="py-2 px-2 text-right">6s</th>
                  <th className="py-2 pl-2 text-right">SR</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 tabular-nums">
                {inn.batters.map((b) => {
                  const onStrike = !b.isOut && b.playerId === inn.strikerId && !inn.isCompleted;
                  return (
                    <tr key={b.playerId}>
                      <td className="py-2 pr-2 font-semibold text-white">
                        {b.name}
                        {onStrike && <span className="ml-1 text-emerald-400" title="On strike">*</span>}
                      </td>
                      <td className="py-2 pr-2 text-slate-400">
                        {b.isOut ? b.dismissalText || 'out' : 'not out'}
                      </td>
                      <td className="py-2 px-2 text-right font-bold text-white">{b.runs}</td>
                      <td className="py-2 px-2 text-right text-slate-300">{b.balls}</td>
                      <td className="py-2 px-2 text-right text-slate-300">{b.fours}</td>
                      <td className="py-2 px-2 text-right text-slate-300">{b.sixes}</td>
                      <td className="py-2 pl-2 text-right text-slate-300">{b.strikeRate.toFixed(1)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-navy-900/70 px-3 py-2 text-[11px] tabular-nums">
            <span className="text-slate-300">
              Extras: <strong className="text-white">{inn.extras.total}</strong> ({inn.extras.wides} wd, {inn.extras.noBalls} nb)
            </span>
            <span className="font-bold text-white">
              Total: {inn.runs}/{inn.wickets} ({inn.overs} ov)
            </span>
          </div>

          {/* Bowling table */}
          <div className="overflow-x-auto custom-scroll pt-1">
            <table className="w-full min-w-[420px] text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="py-2 pr-2">Bowler</th>
                  <th className="py-2 px-2 text-right">O</th>
                  <th className="py-2 px-2 text-right">M</th>
                  <th className="py-2 px-2 text-right">R</th>
                  <th className="py-2 px-2 text-right">W</th>
                  <th className="py-2 pl-2 text-right">Econ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 tabular-nums">
                {inn.bowlers.map((bw) => (
                  <tr key={bw.playerId}>
                    <td className="py-2 pr-2 font-semibold text-white">{bw.name}</td>
                    <td className="py-2 px-2 text-right text-slate-300">{bw.overs}</td>
                    <td className="py-2 px-2 text-right text-slate-400" title="Maidens not tracked in simplified T20 summary">
                      —
                    </td>
                    <td className="py-2 px-2 text-right text-slate-300">{bw.runsConceded}</td>
                    <td className="py-2 px-2 text-right font-bold text-emerald-400">{bw.wickets}</td>
                    <td className="py-2 pl-2 text-right text-slate-300">{bw.economy.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}

      <p className="text-[11px] text-slate-400">
        Note: Maidens, partnerships, fall of wickets, and yet-to-bat lists are not reconstructed from bounded delivery history and are shown only when supplied directly by the match source.
      </p>
    </section>
  );
}
