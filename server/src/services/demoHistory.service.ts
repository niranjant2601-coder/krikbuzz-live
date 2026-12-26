import {
  calculateEconomy,
  calculateStrikeRate,
  formatOvers,
  type DemoHistoryBatterRow,
  type DemoHistoryBowlerRow,
  type DemoHistoryInningsDetail,
  type DemoHistoryInningsSummary,
  type DemoMatchHistoryDetail,
  type DemoMatchHistorySummary,
  type TeamInfo
} from '@krikbuzz/shared';
import { MatchCycleModel } from '../models/MatchCycle.js';
import { DeliveryModel } from '../models/Delivery.js';
import { toDeliveryPayload } from '../ws/hub.js';

const MAX_DETAIL_DELIVERIES = 500;
const MAX_COMMENTARY_ITEMS = 200;

function extractWinner(resultText: string | null, teams: [TeamInfo, TeamInfo]): string | null {
  if (!resultText) return null;
  const lower = resultText.toLowerCase();
  for (const t of teams) {
    if (lower.startsWith(t.name.toLowerCase()) && lower.includes('won')) {
      return t.name;
    }
  }
  return null;
}

function summarizeInningsFromDeliveries(
  inningsNumber: 1 | 2,
  team: TeamInfo,
  deliveries: Array<any>
): DemoHistoryInningsDetail {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let wides = 0;
  let noBalls = 0;
  let extrasTotal = 0;

  const battersMap = new Map<string, DemoHistoryBatterRow>();
  const bowlersMap = new Map<
    string,
    { name: string; legalBalls: number; runsConceded: number; wickets: number; wides: number; noBalls: number }
  >();

  for (const d of deliveries) {
    runs = d.inningsRuns;
    wickets = d.inningsWickets;
    if (d.legalBall) legalBalls += 1;
    if (d.extraType === 'wide') wides += d.extraRuns;
    if (d.extraType === 'noball') noBalls += d.extraRuns;
    extrasTotal += d.extraRuns;

    const bat = battersMap.get(d.striker) ?? {
      name: d.striker,
      runs: 0,
      balls: 0,
      fours: 0,
      sixes: 0,
      strikeRate: 0,
      isOut: false,
      dismissalText: null
    };
    bat.runs += d.runsBat;
    if (d.extraType !== 'wide') bat.balls += 1;
    if (d.isBoundaryFour) bat.fours += 1;
    if (d.isBoundarySix) bat.sixes += 1;
    if (d.isWicket) {
      bat.isOut = true;
      bat.dismissalText = d.wicketType ? `${d.wicketType} b ${d.bowler}` : `out b ${d.bowler}`;
    }
    bat.strikeRate = calculateStrikeRate(bat.runs, bat.balls);
    battersMap.set(d.striker, bat);

    const bowl = bowlersMap.get(d.bowler) ?? {
      name: d.bowler,
      legalBalls: 0,
      runsConceded: 0,
      wickets: 0,
      wides: 0,
      noBalls: 0
    };
    if (d.legalBall) bowl.legalBalls += 1;
    bowl.runsConceded += d.totalRuns;
    if (d.isWicket && !(d.wicketType || '').toLowerCase().includes('run out')) bowl.wickets += 1;
    if (d.extraType === 'wide') bowl.wides += d.extraRuns;
    if (d.extraType === 'noball') bowl.noBalls += d.extraRuns;
    bowlersMap.set(d.bowler, bowl);
  }

  const bowlers: DemoHistoryBowlerRow[] = Array.from(bowlersMap.values()).map((bw) => ({
    name: bw.name,
    overs: formatOvers(bw.legalBalls),
    runsConceded: bw.runsConceded,
    wickets: bw.wickets,
    wides: bw.wides,
    noBalls: bw.noBalls,
    economy: calculateEconomy(bw.runsConceded, bw.legalBalls)
  }));

  return {
    inningsNumber,
    battingTeamName: team.name,
    battingTeamShortName: team.shortName,
    runs,
    wickets,
    overs: formatOvers(legalBalls),
    legalBalls,
    extrasTotal,
    wides,
    noBalls,
    batters: Array.from(battersMap.values()),
    bowlers
  };
}

/**
 * Returns bounded list of the latest completed demo cycles using indexed queries
 * without loading entire historical delivery collections into memory.
 */
export async function getRecentCompletedDemoMatches(
  matchId: string,
  limit = 5
): Promise<DemoMatchHistorySummary[]> {
  const safeLimit = Math.min(20, Math.max(1, limit));
  const cycles = await MatchCycleModel.find({ matchId, status: 'completed' })
    .sort({ cycleNumber: -1 })
    .limit(safeLimit)
    .lean();

  if (cycles.length === 0) return [];

  const cycleIds = cycles.map((c) => c.matchCycleId);
  // Bounded aggregation: pull only innings-end summary counts using indexed matchCycleId
  const agg = await DeliveryModel.aggregate([
    { $match: { matchId, matchCycleId: { $in: cycleIds } } },
    { $sort: { seq: 1 } },
    {
      $group: {
        _id: { matchCycleId: '$matchCycleId', innings: '$innings' },
        runs: { $last: '$inningsRuns' },
        wickets: { $last: '$inningsWickets' },
        legalBalls: { $sum: { $cond: ['$legalBall', 1, 0] } },
        extrasTotal: { $sum: '$extraRuns' },
        wides: { $sum: { $cond: [{ $eq: ['$extraType', 'wide'] }, '$extraRuns', 0] } },
        noBalls: { $sum: { $cond: [{ $eq: ['$extraType', 'noball'] }, '$extraRuns', 0] } }
      }
    }
  ]);

  const byCycle = new Map<string, Map<number, any>>();
  for (const row of agg) {
    const cid = row._id.matchCycleId as string;
    if (!byCycle.has(cid)) byCycle.set(cid, new Map());
    byCycle.get(cid)!.set(row._id.innings as number, row);
  }

  return cycles.map((c) => {
    const teams = c.teams as [TeamInfo, TeamInfo];
    const innMap = byCycle.get(c.matchCycleId) ?? new Map();
    const innings: DemoHistoryInningsSummary[] = ([1, 2] as const)
      .filter((num) => innMap.has(num))
      .map((num) => {
        const s = innMap.get(num);
        const team = teams[num - 1] ?? teams[0];
        return {
          inningsNumber: num,
          battingTeamName: team.name,
          battingTeamShortName: team.shortName,
          runs: s.runs ?? 0,
          wickets: s.wickets ?? 0,
          overs: formatOvers(s.legalBalls ?? 0),
          legalBalls: s.legalBalls ?? 0,
          extrasTotal: s.extrasTotal ?? 0,
          wides: s.wides ?? 0,
          noBalls: s.noBalls ?? 0
        };
      });

    return {
      matchId: c.matchId,
      matchCycleId: c.matchCycleId,
      cycleNumber: c.cycleNumber,
      teams,
      target: c.target ?? null,
      resultText: c.resultText ?? null,
      winnerName: extractWinner(c.resultText ?? null, teams),
      endedAt: c.endedAt ? new Date(c.endedAt).toISOString() : null,
      innings
    };
  });
}

/**
 * Reconstructs one specific completed match cycle strictly from its own indexed deliveries.
 * Never mixes matchCycleIds and never guesses missing fields.
 */
export async function getCompletedDemoMatchDetail(
  matchId: string,
  cycleId: string
): Promise<DemoMatchHistoryDetail | null> {
  const cycle = await MatchCycleModel.findOne({ matchId, matchCycleId: cycleId, status: 'completed' }).lean();
  if (!cycle) return null;

  const docs = await DeliveryModel.find({ matchId, matchCycleId: cycleId })
    .sort({ seq: 1 })
    .limit(MAX_DETAIL_DELIVERIES + 1)
    .lean();

  const truncated = docs.length > MAX_DETAIL_DELIVERIES;
  const boundedDocs = truncated ? docs.slice(0, MAX_DETAIL_DELIVERIES) : docs;
  const teams = cycle.teams as [TeamInfo, TeamInfo];

  const inn1Docs = boundedDocs.filter((d) => d.innings === 1);
  const inn2Docs = boundedDocs.filter((d) => d.innings === 2);

  const inningsDetails: DemoHistoryInningsDetail[] = [];
  if (inn1Docs.length > 0) inningsDetails.push(summarizeInningsFromDeliveries(1, teams[0], inn1Docs));
  if (inn2Docs.length > 0) inningsDetails.push(summarizeInningsFromDeliveries(2, teams[1] ?? teams[0], inn2Docs));

  const commentary = boundedDocs
    .slice(-MAX_COMMENTARY_ITEMS)
    .reverse()
    .map(toDeliveryPayload);

  return {
    matchId: cycle.matchId,
    matchCycleId: cycle.matchCycleId,
    cycleNumber: cycle.cycleNumber,
    teams,
    target: cycle.target ?? null,
    resultText: cycle.resultText ?? null,
    winnerName: extractWinner(cycle.resultText ?? null, teams),
    endedAt: cycle.endedAt ? new Date(cycle.endedAt).toISOString() : null,
    innings: inningsDetails.map(({ batters: _b, bowlers: _bw, ...sum }) => {
      void _b;
      void _bw;
      return sum;
    }),
    inningsDetails,
    commentary,
    truncated
  };
}
