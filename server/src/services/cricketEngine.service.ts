import {
  calculateEconomy,
  calculateRequiredRunRate,
  calculateRunRate,
  calculateStrikeRate,
  formatEventLabel,
  formatOvers,
  type BatterStats,
  type BowlerStats,
  type DeliveryPayload,
  type ExtraType,
  type InningsSnapshot,
  type MatchSummary,
  type TeamInfo,
  type WicketType
} from '@krikbuzz/shared';
import { getTeamBowlers, getTeamPlayers } from './cricketData.js';

export interface BallOutcome {
  legalBall: boolean;
  extraType: ExtraType;
  extraRuns: number;
  runsBat: number;
  isWicket: boolean;
  wicketType: WicketType;
}

const WICKET_TYPES: Exclude<WicketType, null>[] = ['bowled', 'caught', 'lbw', 'runout', 'stumped'];

/**
 * Generates a realistic simplified T20 delivery outcome.
 * Uses an injectable RNG for deterministic unit tests.
 */
export function generateBallOutcome(rng: () => number = Math.random): BallOutcome {
  const r = rng();

  // ~6% wide, ~3% no-ball (illegal deliveries do not increment legal ball count)
  if (r < 0.06) {
    return { legalBall: false, extraType: 'wide', extraRuns: 1, runsBat: 0, isWicket: false, wicketType: null };
  }
  if (r < 0.09) {
    const batOnNoBall = rng() < 0.35 ? (rng() < 0.5 ? 4 : 1) : 0;
    return { legalBall: false, extraType: 'noball', extraRuns: 1, runsBat: batOnNoBall, isWicket: false, wicketType: null };
  }
  // ~7% wicket on legal ball
  if (r < 0.16) {
    const wicketType = WICKET_TYPES[Math.floor(rng() * WICKET_TYPES.length)] ?? 'bowled';
    return { legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 0, isWicket: true, wicketType };
  }
  // Dot ball ~26%
  if (r < 0.42) {
    return { legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 0, isWicket: false, wicketType: null };
  }
  // Single ~27%
  if (r < 0.69) {
    return { legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 1, isWicket: false, wicketType: null };
  }
  // Double ~11%
  if (r < 0.80) {
    return { legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 2, isWicket: false, wicketType: null };
  }
  // Triple ~2%
  if (r < 0.82) {
    return { legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 3, isWicket: false, wicketType: null };
  }
  // Four ~11%
  if (r < 0.93) {
    return { legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 4, isWicket: false, wicketType: null };
  }
  // Six ~7%
  return { legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 6, isWicket: false, wicketType: null };
}

export function createInitialInnings(
  inningsNumber: 1 | 2,
  battingTeam: TeamInfo,
  bowlingTeam: TeamInfo
): InningsSnapshot {
  const battingSquad = getTeamPlayers(battingTeam.id);
  const bowlers = getTeamBowlers(bowlingTeam.id);

  const striker = battingSquad[0];
  const nonStriker = battingSquad[1];
  const openingBowler = bowlers[0];

  const batters: BatterStats[] = [
    {
      playerId: striker.playerId,
      name: striker.name,
      teamId: battingTeam.id,
      runs: 0,
      balls: 0,
      fours: 0,
      sixes: 0,
      strikeRate: 0,
      isOut: false
    },
    {
      playerId: nonStriker.playerId,
      name: nonStriker.name,
      teamId: battingTeam.id,
      runs: 0,
      balls: 0,
      fours: 0,
      sixes: 0,
      strikeRate: 0,
      isOut: false
    }
  ];

  const bowlerStats: BowlerStats[] = [
    {
      playerId: openingBowler.playerId,
      name: openingBowler.name,
      teamId: bowlingTeam.id,
      legalBalls: 0,
      overs: '0.0',
      runsConceded: 0,
      wickets: 0,
      wides: 0,
      noBalls: 0,
      economy: 0
    }
  ];

  return {
    inningsNumber,
    battingTeam,
    bowlingTeam,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    overs: '0.0',
    runRate: 0,
    extras: { wides: 0, noBalls: 0, total: 0 },
    strikerId: striker.playerId,
    nonStrikerId: nonStriker.playerId,
    currentBowlerId: openingBowler.playerId,
    currentOverNumber: 1,
    currentOverStarted: false,
    isCompleted: false,
    batters,
    bowlers: bowlerStats
  };
}

export interface EngineMatchState {
  matchId: string;
  matchCycleId: string;
  oversPerInnings: number;
  status: 'live' | 'innings_break' | 'completed';
  currentInnings: 1 | 2;
  target: number | null;
  resultText: string | null;
  teams: [TeamInfo, TeamInfo];
  innings: [InningsSnapshot, InningsSnapshot | null];
}

export interface ApplyBallResult {
  delivery: Omit<DeliveryPayload, 'id' | 'commentary' | 'commentarySource'>;
  nextState: EngineMatchState;
  overCompleted: boolean;
  completedOverNumber: number | null;
  completedOverInnings: 1 | 2 | null;
  inningsCompleted: boolean;
  matchCompleted: boolean;
}

function getOrCreateBowler(innings: InningsSnapshot, bowlerId: string): BowlerStats {
  let existing = innings.bowlers.find((b) => b.playerId === bowlerId);
  if (!existing) {
    const info = getTeamPlayers(innings.bowlingTeam.id).find((p) => p.playerId === bowlerId);
    existing = {
      playerId: bowlerId,
      name: info?.name ?? bowlerId,
      teamId: innings.bowlingTeam.id,
      legalBalls: 0,
      overs: '0.0',
      runsConceded: 0,
      wickets: 0,
      wides: 0,
      noBalls: 0,
      economy: 0
    };
    innings.bowlers.push(existing);
  }
  return existing;
}

/**
 * Pure state-transition function applying one delivery to the current match state.
 * Handles runs, boundaries, extras, legal/illegal deliveries, wickets, strike rotation,
 * over completion, innings transition, target chase, and match result.
 */
export function applyBallOutcome(
  state: EngineMatchState,
  outcome: BallOutcome,
  seq: number,
  now: Date = new Date()
): ApplyBallResult {
  // Deep-clone plain state (safe even if caller passes Mongoose subdocuments/proxies)
  const nextState: EngineMatchState = JSON.parse(JSON.stringify(state));
  const inningsIndex = nextState.currentInnings === 1 ? 0 : 1;
  const innings = nextState.innings[inningsIndex]!;
  const totalMatchLegalBalls = nextState.oversPerInnings * 6;

  // Record over metadata BEFORE advancing ball count
  const deliveryOverNumber = Math.floor(innings.legalBalls / 6) + 1; // 1-indexed
  const deliveryOverIndex = deliveryOverNumber - 1; // 0-indexed

  const striker = innings.batters.find((b) => b.playerId === innings.strikerId)!;
  const nonStriker = innings.batters.find((b) => b.playerId === innings.nonStrikerId)!;
  const bowler = getOrCreateBowler(innings, innings.currentBowlerId);

  const totalRuns = outcome.runsBat + outcome.extraRuns;
  const isBoundaryFour = outcome.runsBat === 4;
  const isBoundarySix = outcome.runsBat === 6;

  // Capture names before any dismissal/rotation swaps
  const strikerName = striker.name;
  const nonStrikerName = nonStriker.name;
  const bowlerName = bowler.name;

  // Mark over as started immediately (even for illegal deliveries like wides/no-balls!)
  innings.currentOverStarted = true;
  innings.currentOverNumber = deliveryOverNumber;

  // Update runs & extras
  innings.runs += totalRuns;
  if (outcome.extraType === 'wide') {
    innings.extras.wides += outcome.extraRuns;
    innings.extras.total += outcome.extraRuns;
    bowler.wides += 1;
  } else if (outcome.extraType === 'noball') {
    innings.extras.noBalls += outcome.extraRuns;
    innings.extras.total += outcome.extraRuns;
    bowler.noBalls += 1;
  }

  // Update batsman stats (wides do not count as balls faced)
  if (outcome.extraType !== 'wide') {
    striker.balls += 1;
    striker.runs += outcome.runsBat;
    if (isBoundaryFour) striker.fours += 1;
    if (isBoundarySix) striker.sixes += 1;
    striker.strikeRate = calculateStrikeRate(striker.runs, striker.balls);
  }

  // Update bowler stats
  bowler.runsConceded += totalRuns;
  if (outcome.legalBall) {
    innings.legalBalls += 1;
    bowler.legalBalls += 1;
  }
  bowler.overs = formatOvers(bowler.legalBalls);
  bowler.economy = calculateEconomy(bowler.runsConceded, bowler.legalBalls);

  // Update wicket
  let dismissedPlayer: string | undefined;
  if (outcome.isWicket) {
    innings.wickets += 1;
    if (outcome.wicketType !== 'runout') {
      bowler.wickets += 1;
    }
    striker.isOut = true;
    striker.dismissalText =
      outcome.wicketType === 'bowled'
        ? `b ${bowler.name}`
        : outcome.wicketType === 'lbw'
          ? `lbw b ${bowler.name}`
          : outcome.wicketType === 'stumped'
            ? `st b ${bowler.name}`
            : outcome.wicketType === 'runout'
              ? 'run out'
              : `c & b ${bowler.name}`;
    dismissedPlayer = striker.name;
  }

  // Compute post-ball overs, run rate, required run rate
  innings.overs = formatOvers(innings.legalBalls);
  innings.runRate = calculateRunRate(innings.runs, innings.legalBalls);
  const ballInOver = innings.legalBalls === 0
    ? 0
    : ((innings.legalBalls - 1) % 6) + 1;
  const oversDisplay = innings.overs;

  // Check if over completed (exactly 6 legal balls bowled on a legal delivery)
  const overCompleted = outcome.legalBall && innings.legalBalls > 0 && innings.legalBalls % 6 === 0;
  const completedOverNumber = overCompleted ? deliveryOverNumber : null;
  const completedOverInnings = overCompleted ? nextState.currentInnings : null;

  // Bring in next batter if wicket fell and team is not all out
  const squad = getTeamPlayers(innings.battingTeam.id);
  if (outcome.isWicket && innings.wickets < 10) {
    const usedIds = new Set(innings.batters.map((b) => b.playerId));
    const nextBatter = squad.find((p) => !usedIds.has(p.playerId));
    if (nextBatter) {
      innings.batters.push({
        playerId: nextBatter.playerId,
        name: nextBatter.name,
        teamId: innings.battingTeam.id,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        isOut: false
      });
      innings.strikerId = nextBatter.playerId;
    }
  }

  // Strike rotation on odd runs off the bat (simplified T20 rule)
  if (outcome.runsBat % 2 === 1) {
    const tmp = innings.strikerId;
    innings.strikerId = innings.nonStrikerId;
    innings.nonStrikerId = tmp;
  }

  // Check innings / match completion
  const targetChased = nextState.currentInnings === 2 && nextState.target !== null && innings.runs >= nextState.target;
  const allOut = innings.wickets >= 10;
  const oversDone = innings.legalBalls >= totalMatchLegalBalls;
  const inningsCompleted = targetChased || allOut || oversDone;
  let matchCompleted = false;

  if (overCompleted && !inningsCompleted) {
    // End-of-over strike swap
    const tmp = innings.strikerId;
    innings.strikerId = innings.nonStrikerId;
    innings.nonStrikerId = tmp;

    // Advance to next over (not yet started -> predictions open!)
    innings.currentOverNumber = deliveryOverNumber + 1;
    innings.currentOverStarted = false;

    // Rotate bowler
    const bowlingUnit = getTeamBowlers(innings.bowlingTeam.id);
    const currentIdx = bowlingUnit.findIndex((b) => b.playerId === innings.currentBowlerId);
    const nextBowler = bowlingUnit[(currentIdx + 1) % bowlingUnit.length] ?? bowlingUnit[0];
    innings.currentBowlerId = nextBowler.playerId;
    getOrCreateBowler(innings, nextBowler.playerId);
  }

  if (inningsCompleted) {
    innings.isCompleted = true;
    if (nextState.currentInnings === 1) {
      nextState.target = innings.runs + 1;
      nextState.currentInnings = 2;
      nextState.status = 'live';
      nextState.innings[1] = createInitialInnings(2, nextState.teams[1], nextState.teams[0]);
    } else {
      matchCompleted = true;
      nextState.status = 'completed';
      const firstInnings = nextState.innings[0];
      if (innings.runs >= (nextState.target ?? Infinity)) {
        const wicketsLeft = 10 - innings.wickets;
        nextState.resultText = `${innings.battingTeam.name} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}`;
      } else if (innings.runs === firstInnings.runs) {
        nextState.resultText = 'Match tied!';
      } else {
        const margin = firstInnings.runs - innings.runs;
        nextState.resultText = `${firstInnings.battingTeam.name} won by ${margin} run${margin === 1 ? '' : 's'}`;
      }
    }
  }

  const requiredRunRate =
    state.currentInnings === 2 && state.target !== null
      ? calculateRequiredRunRate(state.target, innings.runs, innings.legalBalls, totalMatchLegalBalls)
      : null;

  const eventLabel = formatEventLabel({
    isWicket: outcome.isWicket,
    extraType: outcome.extraType,
    runsBat: outcome.runsBat,
    totalRuns
  });

  const delivery: Omit<DeliveryPayload, 'id' | 'commentary' | 'commentarySource'> = {
    matchId: nextState.matchId,
    matchCycleId: nextState.matchCycleId,
    seq,
    innings: state.currentInnings,
    over: deliveryOverIndex,
    overNumber: deliveryOverNumber,
    ballInOver,
    oversDisplay,
    legalBall: outcome.legalBall,
    extraType: outcome.extraType,
    extraRuns: outcome.extraRuns,
    runsBat: outcome.runsBat,
    totalRuns,
    isBoundaryFour,
    isBoundarySix,
    isWicket: outcome.isWicket,
    wicketType: outcome.wicketType,
    dismissedPlayer,
    battingTeam: innings.battingTeam.name,
    bowlingTeam: innings.bowlingTeam.name,
    striker: strikerName,
    nonStriker: nonStrikerName,
    bowler: bowlerName,
    inningsRuns: innings.runs,
    inningsWickets: innings.wickets,
    inningsLegalBalls: innings.legalBalls,
    runRate: innings.runRate,
    requiredRunRate,
    target: nextState.target,
    eventLabel,
    matchStatus: nextState.status,
    resultText: nextState.resultText,
    timestamp: now.toISOString(),
    serverTimestamp: now.getTime()
  };

  return {
    delivery,
    nextState,
    overCompleted,
    completedOverNumber,
    completedOverInnings,
    inningsCompleted,
    matchCompleted
  };
}

export function buildMatchSummary(
  match: {
    matchId: string;
    title: string;
    format: string;
    venue: string;
    oversPerInnings: number;
    currentCycleId: string;
    cycleNumber: number;
    status: 'live' | 'innings_break' | 'completed';
    lastSeq: number;
    currentInnings: 1 | 2;
    target: number | null;
    resultText: string | null;
    teams: [TeamInfo, TeamInfo];
    innings: [InningsSnapshot, InningsSnapshot | null];
    updatedAt: Date;
  },
  recentBalls: DeliveryPayload[]
): MatchSummary {
  const totalBalls = match.oversPerInnings * 6;
  const activeInnings = match.currentInnings === 2 ? match.innings[1] : match.innings[0];
  let requiredRuns: number | null = null;
  let ballsRemaining: number | null = null;
  let requiredRunRate: number | null = null;

  if (match.currentInnings === 2 && match.target !== null && activeInnings) {
    requiredRuns = Math.max(0, match.target - activeInnings.runs);
    ballsRemaining = Math.max(0, totalBalls - activeInnings.legalBalls);
    requiredRunRate = calculateRequiredRunRate(
      match.target,
      activeInnings.runs,
      activeInnings.legalBalls,
      totalBalls
    );
  }

  return {
    matchId: match.matchId,
    title: match.title,
    format: match.format,
    venue: match.venue,
    oversPerInnings: match.oversPerInnings,
    matchCycleId: match.currentCycleId,
    cycleNumber: match.cycleNumber,
    status: match.status,
    lastSeq: match.lastSeq,
    currentInnings: match.currentInnings,
    target: match.target,
    requiredRuns,
    ballsRemaining,
    requiredRunRate,
    resultText: match.resultText,
    teams: match.teams,
    innings: match.innings,
    recentBalls,
    updatedAt: match.updatedAt.toISOString()
  };
}
