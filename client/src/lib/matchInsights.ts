import {
  calculateRequiredRunRate,
  calculateRunRate,
  type DeliveryPayload,
  type MatchSummary
} from '@krikbuzz/shared';

/* ============================================================================
 * 1. WHAT YOU MISSED — Incremental, O(1)-memory reconnection summary
 * ========================================================================== */

export interface RecoveryBaseline {
  seq: number;
  matchCycleId: string;
  cycleNumber: number;
  innings: 1 | 2;
  runs: number;
  wickets: number;
  overs: string;
  battingTeamName: string;
}

export interface RecoveryHighlight {
  seq: number;
  oversDisplay: string;
  eventLabel: string;
  bowler: string;
  striker: string;
  innings: 1 | 2;
}

export interface SegmentCounts {
  deliveries: number;
  legalBalls: number;
  runs: number;
  wickets: number;
  fours: number;
  sixes: number;
  wides: number;
  noBalls: number;
  extraRuns: number;
}

export interface RecoveryAccumulator {
  baseline: RecoveryBaseline;
  /** Contiguous high watermark prevents duplicate counting in O(1) memory for ordered replays. */
  lastSeqSeen: number;
  /** Small bounded overflow set handles occasional out-of-order frames without unbounded memory. */
  recentSeqs: number[];
  totalDeliveries: number;
  gapDetected: boolean;
  inningsChanged: boolean;
  cycleChanged: boolean;
  latestCycleId: string;
  latestCycleNumber: number | null;
  latestInnings: 1 | 2;
  /** Stats strictly for the latest (cycle, innings) segment (never mixes cycles or innings). */
  segment: SegmentCounts;
  /** First-innings / prior-cycle counts tracked only as total delivery count note. */
  priorSegmentDeliveries: number;
  highlights: RecoveryHighlight[];
}

export interface MissedSummary {
  totalDeliveries: number;
  inningsChanged: boolean;
  cycleChanged: boolean;
  partial: boolean;
  before: RecoveryBaseline | null;
  after: {
    matchCycleId: string;
    cycleNumber: number;
    innings: 1 | 2;
    runs: number;
    wickets: number;
    overs: string;
    battingTeamName: string;
    status: MatchSummary['status'];
    target: number | null;
    requiredRuns: number | null;
    ballsRemaining: number | null;
  } | null;
  segment: SegmentCounts;
  priorSegmentDeliveries: number;
  highlights: RecoveryHighlight[];
}

function emptySegment(): SegmentCounts {
  return {
    deliveries: 0,
    legalBalls: 0,
    runs: 0,
    wickets: 0,
    fours: 0,
    sixes: 0,
    wides: 0,
    noBalls: 0,
    extraRuns: 0
  };
}

export function captureRecoveryBaseline(match: MatchSummary, lastSeq: number): RecoveryBaseline {
  const activeInnings = match.currentInnings === 2 && match.innings[1] ? match.innings[1] : match.innings[0];
  return {
    seq: Math.max(lastSeq, match.lastSeq),
    matchCycleId: match.matchCycleId,
    cycleNumber: match.cycleNumber,
    innings: match.currentInnings,
    runs: activeInnings.runs,
    wickets: activeInnings.wickets,
    overs: activeInnings.overs,
    battingTeamName: activeInnings.battingTeam.name
  };
}

export function createRecoveryAccumulator(baseline: RecoveryBaseline): RecoveryAccumulator {
  return {
    baseline,
    lastSeqSeen: baseline.seq,
    recentSeqs: [],
    totalDeliveries: 0,
    gapDetected: false,
    inningsChanged: false,
    cycleChanged: false,
    latestCycleId: baseline.matchCycleId,
    latestCycleNumber: baseline.cycleNumber,
    latestInnings: baseline.innings,
    segment: emptySegment(),
    priorSegmentDeliveries: 0,
    highlights: []
  };
}

const MAX_RECENT_SEQS = 128;
const MAX_HIGHLIGHTS = 5;

function wasSeqCounted(acc: RecoveryAccumulator, seq: number): boolean {
  if (seq <= acc.baseline.seq) return true;
  if (seq <= acc.lastSeqSeen) {
    // Ordered replays always advance lastSeqSeen by 1; anything at or below is already seen
    // unless a gap existed earlier — track recent out-of-order deliveries cleanly.
    return acc.recentSeqs.includes(seq) || !acc.gapDetected;
  }
  return false;
}

export function recordRecoveryDelivery(acc: RecoveryAccumulator, ball: DeliveryPayload): void {
  if (wasSeqCounted(acc, ball.seq)) return;

  if (ball.seq > acc.lastSeqSeen + 1) {
    acc.gapDetected = true;
  }
  if (ball.seq > acc.lastSeqSeen) {
    acc.lastSeqSeen = ball.seq;
  }
  acc.recentSeqs.push(ball.seq);
  if (acc.recentSeqs.length > MAX_RECENT_SEQS) {
    acc.recentSeqs.shift();
  }

  acc.totalDeliveries += 1;

  // Detect cycle transition — reset segment counters so Cycle 1 never mixes into Cycle 2
  if (ball.matchCycleId !== acc.latestCycleId) {
    acc.cycleChanged = true;
    acc.inningsChanged = false;
    acc.priorSegmentDeliveries += acc.segment.deliveries;
    acc.segment = emptySegment();
    acc.highlights = [];
    acc.latestCycleId = ball.matchCycleId;
    acc.latestCycleNumber = null;
    acc.latestInnings = ball.innings;
  } else if (ball.innings !== acc.latestInnings) {
    // Detect innings transition within the same cycle — reset segment counters so Inn 1 never mixes into Inn 2
    acc.inningsChanged = true;
    acc.priorSegmentDeliveries += acc.segment.deliveries;
    acc.segment = emptySegment();
    acc.highlights = [];
    acc.latestInnings = ball.innings;
  }

  acc.segment.deliveries += 1;
  if (ball.legalBall) acc.segment.legalBalls += 1;
  acc.segment.runs += ball.totalRuns;
  if (ball.isWicket) acc.segment.wickets += 1;
  if (ball.isBoundaryFour) acc.segment.fours += 1;
  if (ball.isBoundarySix) acc.segment.sixes += 1;
  if (ball.extraType === 'wide') acc.segment.wides += 1;
  if (ball.extraType === 'noball') acc.segment.noBalls += 1;
  acc.segment.extraRuns += ball.extraRuns;

  if (ball.isWicket || ball.isBoundarySix || ball.isBoundaryFour) {
    if (acc.highlights.length < MAX_HIGHLIGHTS) {
      acc.highlights.push({
        seq: ball.seq,
        oversDisplay: ball.oversDisplay,
        eventLabel: ball.eventLabel,
        bowler: ball.bowler,
        striker: ball.striker,
        innings: ball.innings
      });
    }
  }
}

export function finalizeMissedSummary(
  acc: RecoveryAccumulator,
  currentMatch: MatchSummary | null,
  reportedReplayedCount?: number
): MissedSummary | null {
  const effectiveTotal = Math.max(acc.totalDeliveries, reportedReplayedCount ?? 0);
  if (effectiveTotal <= 0) return null;

  const partial = acc.gapDetected || (reportedReplayedCount !== undefined && reportedReplayedCount > acc.totalDeliveries);

  const cycleChanged =
    acc.cycleChanged ||
    (currentMatch !== null && currentMatch.matchCycleId !== acc.baseline.matchCycleId);
  const inningsChanged =
    !cycleChanged &&
    (acc.inningsChanged ||
      (currentMatch !== null && currentMatch.currentInnings !== acc.baseline.innings));

  const after = currentMatch
    ? (() => {
        const activeInn =
          currentMatch.currentInnings === 2 && currentMatch.innings[1]
            ? currentMatch.innings[1]
            : currentMatch.innings[0];
        return {
          matchCycleId: currentMatch.matchCycleId,
          cycleNumber: currentMatch.cycleNumber,
          innings: currentMatch.currentInnings,
          runs: activeInn.runs,
          wickets: activeInn.wickets,
          overs: activeInn.overs,
          battingTeamName: activeInn.battingTeam.name,
          status: currentMatch.status,
          target: currentMatch.target,
          requiredRuns: currentMatch.requiredRuns,
          ballsRemaining: currentMatch.ballsRemaining
        };
      })()
    : null;

  return {
    totalDeliveries: effectiveTotal,
    inningsChanged,
    cycleChanged,
    partial,
    // Never pair Cycle 1 or Innings 1 baseline score with a different cycle or innings
    before: cycleChanged || inningsChanged ? null : acc.baseline,
    after,
    segment: { ...acc.segment },
    priorSegmentDeliveries: acc.priorSegmentDeliveries,
    highlights: [...acc.highlights]
  };
}

/* ============================================================================
 * 2. CRICKET IN SIMPLE WORDS — Deterministic, template-based score explainer
 * ========================================================================== */

export interface CricketTermDefinition {
  term: string;
  meaning: string;
}

export const CRICKET_GLOSSARY: readonly CricketTermDefinition[] = [
  { term: 'Runs', meaning: 'Points scored by batters running between wickets or hitting boundaries (4 or 6).' },
  { term: 'Wickets', meaning: 'Outs lost by the batting team. At 10 wickets the team is all out.' },
  { term: 'Overs', meaning: 'Groups of 6 legal balls. 3.5 means 3 completed overs and 5 legal balls (23 balls, not 3.5 decimal).' },
  { term: 'CRR', meaning: 'Current Run Rate — average runs scored per 6-ball over so far.' },
  { term: 'RRR', meaning: 'Required Run Rate — average runs per over the chasing team must score to win.' },
  { term: 'Target', meaning: 'First innings score plus 1. Reaching the target wins the match.' },
  { term: 'Strike rate', meaning: 'Batter scoring speed: runs scored per 100 balls faced.' },
  { term: 'Economy', meaning: 'Bowler control: average runs conceded per 6-ball over.' },
  { term: 'Wide', meaning: 'Ball bowled too far to hit fairly. Adds 1 extra run and must be bowled again.' },
  { term: 'No-ball', meaning: 'Illegal delivery (e.g. overstepping). Adds 1 extra run plus any bat runs and must be bowled again.' }
] as const;

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return count === 1 ? singular : plural;
}

/**
 * Selects the latest deliveries for the scoreboard pill strip strictly scoped
 * to the active match cycle and innings, deduplicated by seq and ordered
 * chronologically (oldest -> latest on the right).
 */
export function selectRecentInningsDeliveries(
  recentBalls: DeliveryPayload[],
  matchCycleId: string,
  currentInnings: 1 | 2,
  limit = 12
): DeliveryPayload[] {
  const bySeq = new Map<number, DeliveryPayload>();
  for (const ball of recentBalls) {
    if (ball.matchCycleId !== matchCycleId || ball.innings !== currentInnings) {
      continue;
    }
    if (!bySeq.has(ball.seq)) {
      bySeq.set(ball.seq, ball);
    }
  }
  return Array.from(bySeq.values())
    .sort((a, b) => a.seq - b.seq)
    .slice(-Math.max(1, limit));
}

export function buildScoreExplanation(match: MatchSummary, isOffline = false): string[] {
  const activeInn = match.currentInnings === 2 && match.innings[1] ? match.innings[1] : match.innings[0];
  const team = activeInn.battingTeam.name;
  const totalLegalBalls = match.oversPerInnings * 6;
  const ballsLeft = Math.max(0, totalLegalBalls - activeInn.legalBalls);
  const runWord = pluralize(activeInn.runs, 'run');
  const wktWord = pluralize(activeInn.wickets, 'wicket');
  const lead = (onlineText: string, offlineText: string) =>
    isOffline ? `In the last saved scorecard, ${offlineText}` : onlineText;

  const lines: string[] = [];

  if (match.status === 'completed') {
    if (match.resultText && /tie|tied/i.test(match.resultText)) {
      lines.push(lead(`The match finished tied. ${match.resultText}.`, `the match finished tied. ${match.resultText}.`));
    } else if (match.resultText) {
      lines.push(lead(`The match has ended: ${match.resultText}.`, `the match has ended: ${match.resultText}.`));
    } else {
      lines.push(
        lead(
          `The match has ended with ${team} on ${activeInn.runs}/${activeInn.wickets}.`,
          `the match has ended with ${team} on ${activeInn.runs}/${activeInn.wickets}.`
        )
      );
    }
    if (activeInn.wickets >= 10) {
      lines.push(`${team} lost all 10 wickets (all out) in ${activeInn.overs} overs.`);
    }
    return lines;
  }

  lines.push(
    lead(
      `${team} has scored ${activeInn.runs} ${runWord} and lost ${activeInn.wickets} ${wktWord}.`,
      `${team} has scored ${activeInn.runs} ${runWord} and lost ${activeInn.wickets} ${wktWord}.`
    )
  );

  if (activeInn.legalBalls === 0) {
    lines.push('No legal balls have been bowled in this innings yet, so run rate is not meaningful yet.');
  } else {
    lines.push(
      `They have faced ${activeInn.overs} overs (${activeInn.legalBalls} legal ${pluralize(activeInn.legalBalls, 'ball')}) at ${activeInn.runRate.toFixed(2)} runs per over.`
    );
  }

  if (match.currentInnings === 2 && match.target !== null) {
    const needed = Math.max(0, match.target - activeInn.runs);
    if (needed === 0) {
      lines.push(`${team} has reached the target of ${match.target}.`);
    } else if (ballsLeft === 0) {
      lines.push(`No legal balls remain; ${team} finished ${needed} ${pluralize(needed, 'run')} short of ${match.target}.`);
    } else {
      const avgPerBall = (needed / ballsLeft).toFixed(2);
      const avgUnit = Number(avgPerBall) === 1 ? 'run' : 'runs';
      lines.push(
        `They need ${needed} more ${pluralize(needed, 'run')} from ${ballsLeft} legal ${pluralize(ballsLeft, 'ball')} to reach ${match.target}.`
      );
      lines.push(`That is an average of ${avgPerBall} ${avgUnit} per ball.`);
    }
  } else {
    lines.push(`First innings in progress with ${ballsLeft} legal ${pluralize(ballsLeft, 'ball')} left to set a target.`);
  }

  return lines;
}

/* ============================================================================
 * 3. SMART CHASE ASSISTANT — Legal-ball chase math & pressure label
 * ========================================================================== */

export type ChasePressureLabel = 'On pace' | 'Needs to accelerate' | 'High scoring pressure' | 'Target reached' | 'Chase ended';

export interface ChaseSummary {
  battingTeam: string;
  target: number;
  runsNeeded: number;
  ballsRemaining: number;
  legalBallsBowled: number;
  currentRate: number | null;
  requiredRate: number | null;
  avgRunsPerBall: number | null;
  pressure: ChasePressureLabel;
  howCalculated: string;
}

export function buildChaseSummary(match: MatchSummary): ChaseSummary | null {
  if (match.currentInnings !== 2 || !match.innings[1] || match.target === null) {
    return null;
  }

  const inn2 = match.innings[1];
  const totalLegalBalls = match.oversPerInnings * 6;
  const legalBallsBowled = inn2.legalBalls;
  const ballsRemaining = Math.max(0, totalLegalBalls - legalBallsBowled);
  const runsNeeded = Math.max(0, match.target - inn2.runs);
  const requiredRate = calculateRequiredRunRate(match.target, inn2.runs, legalBallsBowled, totalLegalBalls);
  const currentRate = legalBallsBowled >= 6 ? calculateRunRate(inn2.runs, legalBallsBowled) : null;
  const avgRunsPerBall = ballsRemaining > 0 && runsNeeded > 0 ? Number((runsNeeded / ballsRemaining).toFixed(2)) : null;

  if (runsNeeded === 0) {
    return {
      battingTeam: inn2.battingTeam.name,
      target: match.target,
      runsNeeded: 0,
      ballsRemaining,
      legalBallsBowled,
      currentRate,
      requiredRate: 0,
      avgRunsPerBall: 0,
      pressure: 'Target reached',
      howCalculated: 'Current score has reached or passed the first innings total plus 1.'
    };
  }

  if (match.status === 'completed' || ballsRemaining === 0 || inn2.wickets >= 10) {
    return {
      battingTeam: inn2.battingTeam.name,
      target: match.target,
      runsNeeded,
      ballsRemaining,
      legalBallsBowled,
      currentRate,
      requiredRate: null,
      avgRunsPerBall: null,
      pressure: 'Chase ended',
      howCalculated: 'Innings ended before the target was reached (all legal balls used or all out).'
    };
  }

  let pressure: ChasePressureLabel;
  let howCalculated: string;

  const rrr = requiredRate ?? 0;
  if (currentRate !== null) {
    const gap = rrr - currentRate;
    if (rrr <= currentRate && rrr < 11) {
      pressure = 'On pace';
      howCalculated = `On pace because required rate (${rrr.toFixed(2)}) is at or below current rate (${currentRate.toFixed(2)}) and below 11.00.`;
    } else if (rrr >= 11 || gap > 3) {
      pressure = 'High scoring pressure';
      howCalculated = `High pressure when required rate is 11.00+ or more than 3.00 runs/over above current rate (${currentRate.toFixed(2)}).`;
    } else {
      pressure = 'Needs to accelerate';
      howCalculated = `Needs to accelerate because required rate (${rrr.toFixed(2)}) is 0.01–3.00 runs/over above current rate (${currentRate.toFixed(2)}).`;
    }
  } else {
    if (rrr >= 11) {
      pressure = 'High scoring pressure';
    } else if (rrr >= 8) {
      pressure = 'Needs to accelerate';
    } else {
      pressure = 'On pace';
    }
    howCalculated = 'Early innings (< 6 legal balls): based on required rate only (On pace < 8, Accelerate 8–10.99, High 11+).';
  }

  return {
    battingTeam: inn2.battingTeam.name,
    target: match.target,
    runsNeeded,
    ballsRemaining,
    legalBallsBowled,
    currentRate,
    requiredRate,
    avgRunsPerBall,
    pressure,
    howCalculated
  };
}

/* ============================================================================
 * 4. MATCH MOMENTUM — Completed-over comparison from loaded deliveries only
 * ========================================================================== */

export interface CompletedOverStats {
  overNumber: number;
  runs: number;
  wickets: number;
  fours: number;
  sixes: number;
  extras: number;
}

export interface MomentumSummary {
  latestOver: CompletedOverStats | null;
  previousOver: CompletedOverStats | null;
  deltaRuns: number | null;
  headline: string;
}

export function buildMomentumSummary(match: MatchSummary, balls: DeliveryPayload[]): MomentumSummary {
  // Strictly scope to the active match cycle and innings — never mix cycles or innings
  const seenSeqs = new Set<number>();
  const byOver = new Map<
    number,
    { legalBalls: number; runs: number; wickets: number; fours: number; sixes: number; extras: number }
  >();

  for (const ball of balls) {
    if (ball.matchCycleId !== match.matchCycleId || ball.innings !== match.currentInnings) {
      continue;
    }
    if (seenSeqs.has(ball.seq)) continue;
    seenSeqs.add(ball.seq);

    const bucket = byOver.get(ball.overNumber) ?? {
      legalBalls: 0,
      runs: 0,
      wickets: 0,
      fours: 0,
      sixes: 0,
      extras: 0
    };
    if (ball.legalBall) bucket.legalBalls += 1;
    bucket.runs += ball.totalRuns;
    if (ball.isWicket) bucket.wickets += 1;
    if (ball.isBoundaryFour) bucket.fours += 1;
    if (ball.isBoundarySix) bucket.sixes += 1;
    bucket.extras += ball.extraRuns;
    byOver.set(ball.overNumber, bucket);
  }

  // Only include genuinely completed overs (all 6 legal deliveries present)
  const completed: CompletedOverStats[] = Array.from(byOver.entries())
    .filter(([, s]) => s.legalBalls === 6)
    .sort((a, b) => a[0] - b[0])
    .map(([overNumber, s]) => ({
      overNumber,
      runs: s.runs,
      wickets: s.wickets,
      fours: s.fours,
      sixes: s.sixes,
      extras: s.extras
    }));

  if (completed.length === 0) {
    return {
      latestOver: null,
      previousOver: null,
      deltaRuns: null,
      headline: 'Not enough completed overs in the loaded feed yet to show momentum.'
    };
  }

  const latestOver = completed[completed.length - 1];
  if (completed.length === 1) {
    return {
      latestOver,
      previousOver: null,
      deltaRuns: null,
      headline: `Over ${latestOver.overNumber} is complete (${latestOver.runs} runs). Need one more completed over to compare momentum.`
    };
  }

  const previousOver = completed[completed.length - 2];
  const deltaRuns = latestOver.runs - previousOver.runs;
  let headline: string;
  if (deltaRuns > 0) {
    headline = `Scoring increased by ${deltaRuns} ${deltaRuns === 1 ? 'run' : 'runs'}.`;
  } else if (deltaRuns < 0) {
    const abs = Math.abs(deltaRuns);
    headline = `Scoring dropped by ${abs} ${abs === 1 ? 'run' : 'runs'}.`;
  } else {
    headline = 'Scoring stayed level with the previous completed over.';
  }

  return {
    latestOver,
    previousOver,
    deltaRuns,
    headline
  };
}
