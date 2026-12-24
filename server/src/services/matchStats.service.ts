import {
  calculateRequiredRunRate,
  calculateRunRate,
  formatOvers,
  type BatterStats,
  type BowlerStats
} from '@krikbuzz/shared';
import { MatchModel } from '../models/Match.js';
import { DeliveryModel } from '../models/Delivery.js';

export interface DeterministicMatchFacts {
  matchId: string;
  matchCycleId: string;
  title: string;
  status: string;
  currentInnings: 1 | 2;
  oversPerInnings: number;
  battingTeam: string;
  bowlingTeam: string;
  score: string;
  runs: number;
  wickets: number;
  overs: string;
  legalBalls: number;
  runRate: number;
  target: number | null;
  requiredRuns: number | null;
  ballsRemaining: number | null;
  requiredRunRate: number | null;
  resultText: string | null;
  totalFours: number;
  totalSixes: number;
  totalBoundaries: number;
  totalExtras: number;
  totalWides: number;
  totalNoBalls: number;
  topScorer: BatterStats | null;
  bestBowler: BowlerStats | null;
  currentBatters: BatterStats[];
  currentBowler: BowlerStats | null;
  lastOverSummary: {
    innings: 1 | 2;
    overNumber: number;
    runs: number;
    wickets: number;
    events: string[];
  } | null;
  innings1Summary: {
    team: string;
    runs: number;
    wickets: number;
    overs: string;
    runRate: number;
  } | null;
}

/**
 * Computes ALL match statistics deterministically from MongoDB.
 * Ask the Match sends only these verified facts to Gemini.
 */
export async function computeMatchFacts(matchId: string): Promise<DeterministicMatchFacts | null> {
  const match = await MatchModel.findOne({ matchId }).lean();
  if (!match) return null;

  const activeInnings = match.currentInnings === 2 && match.innings[1]
    ? match.innings[1]
    : match.innings[0];

  const deliveries = await DeliveryModel.find({
    matchId,
    matchCycleId: match.currentCycleId
  })
    .sort({ seq: 1 })
    .lean();

  const totalFours = deliveries.filter((d) => d.isBoundaryFour).length;
  const totalSixes = deliveries.filter((d) => d.isBoundarySix).length;
  const totalWides = deliveries.filter((d) => d.extraType === 'wide').reduce((s, d) => s + d.extraRuns, 0);
  const totalNoBalls = deliveries.filter((d) => d.extraType === 'noball').reduce((s, d) => s + d.extraRuns, 0);
  const totalExtras = totalWides + totalNoBalls;

  // Gather all batters & bowlers across both innings of this cycle
  const allBatters: BatterStats[] = [];
  const allBowlers: BowlerStats[] = [];
  for (const inn of match.innings) {
    if (!inn) continue;
    allBatters.push(...inn.batters);
    allBowlers.push(...inn.bowlers);
  }

  const topScorer = [...allBatters]
    .sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] ?? null;

  const bestBowler = [...allBowlers]
    .filter((b) => b.legalBalls > 0 || b.wickets > 0 || b.runsConceded > 0)
    .sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)[0] ?? null;

  const currentBatters = activeInnings
    ? activeInnings.batters.filter(
        (b) => b.playerId === activeInnings.strikerId || b.playerId === activeInnings.nonStrikerId
      )
    : [];

  const currentBowler = activeInnings
    ? activeInnings.bowlers.find((b) => b.playerId === activeInnings.currentBowlerId) ?? null
    : null;

  // Last over summary (prefers most recently completed over when a new over just began)
  let lastOverSummary: DeterministicMatchFacts['lastOverSummary'] = null;
  if (deliveries.length > 0) {
    const lastDelivery = deliveries[deliveries.length - 1];
    const currentOverLegalCount = deliveries.filter(
      (d) =>
        d.innings === lastDelivery.innings &&
        d.overNumber === lastDelivery.overNumber &&
        d.legalBall
    ).length;

    const priorDeliveries = deliveries.filter(
      (d) => !(d.innings === lastDelivery.innings && d.overNumber === lastDelivery.overNumber)
    );

    const targetInnings =
      currentOverLegalCount >= 6 || priorDeliveries.length === 0
        ? lastDelivery.innings
        : priorDeliveries[priorDeliveries.length - 1].innings;

    const targetOverNumber =
      currentOverLegalCount >= 6 || priorDeliveries.length === 0
        ? lastDelivery.overNumber
        : priorDeliveries[priorDeliveries.length - 1].overNumber;

    const overBalls = deliveries.filter(
      (d) => d.innings === targetInnings && d.overNumber === targetOverNumber
    );

    lastOverSummary = {
      innings: targetInnings,
      overNumber: targetOverNumber,
      runs: overBalls.reduce((s, d) => s + d.totalRuns, 0),
      wickets: overBalls.filter((d) => d.isWicket).length,
      events: overBalls.map((d) => d.eventLabel)
    };
  }

  const totalMatchLegalBalls = match.oversPerInnings * 6;
  const activeRuns = activeInnings?.runs ?? 0;
  const activeWickets = activeInnings?.wickets ?? 0;
  const activeLegalBalls = activeInnings?.legalBalls ?? 0;
  const requiredRuns =
    match.currentInnings === 2 && match.target !== null
      ? Math.max(0, match.target - activeRuns)
      : null;
  const ballsRemaining =
    match.currentInnings === 2
      ? Math.max(0, totalMatchLegalBalls - activeLegalBalls)
      : null;
  const requiredRunRate =
    match.currentInnings === 2 && match.target !== null
      ? calculateRequiredRunRate(match.target, activeRuns, activeLegalBalls, totalMatchLegalBalls)
      : null;

  const inn1 = match.innings[0];

  return {
    matchId: match.matchId,
    matchCycleId: match.currentCycleId,
    title: match.title,
    status: match.status,
    currentInnings: match.currentInnings,
    oversPerInnings: match.oversPerInnings,
    battingTeam: activeInnings?.battingTeam.name ?? match.teams[0].name,
    bowlingTeam: activeInnings?.bowlingTeam.name ?? match.teams[1].name,
    score: `${activeRuns}/${activeWickets}`,
    runs: activeRuns,
    wickets: activeWickets,
    overs: formatOvers(activeLegalBalls),
    legalBalls: activeLegalBalls,
    runRate: calculateRunRate(activeRuns, activeLegalBalls),
    target: match.target,
    requiredRuns,
    ballsRemaining,
    requiredRunRate,
    resultText: match.resultText,
    totalFours,
    totalSixes,
    totalBoundaries: totalFours + totalSixes,
    totalExtras,
    totalWides,
    totalNoBalls,
    topScorer,
    bestBowler,
    currentBatters,
    currentBowler,
    lastOverSummary,
    innings1Summary: inn1
      ? {
          team: inn1.battingTeam.name,
          runs: inn1.runs,
          wickets: inn1.wickets,
          overs: inn1.overs,
          runRate: inn1.runRate
        }
      : null
  };
}
