import { describe, expect, it } from 'vitest';
import type { DeliveryPayload, InningsSnapshot, MatchSummary } from '@krikbuzz/shared';
import {
  CRICKET_GLOSSARY,
  buildChaseSummary,
  buildMomentumSummary,
  buildScoreExplanation,
  captureRecoveryBaseline,
  createRecoveryAccumulator,
  finalizeMissedSummary,
  recordRecoveryDelivery,
  selectRecentInningsDeliveries
} from '../../client/src/lib/matchInsights.js';

function makeInnings(overrides: Partial<InningsSnapshot> = {}): InningsSnapshot {
  return {
    inningsNumber: 1,
    battingTeam: {
      id: 't1',
      name: 'Bengaluru Pace',
      shortName: 'BLR',
      primaryColor: '#10b981',
      accentColor: '#34d399'
    },
    bowlingTeam: {
      id: 't2',
      name: 'Mumbai Strikers',
      shortName: 'MUM',
      primaryColor: '#38bdf8',
      accentColor: '#7dd3fc'
    },
    runs: 48,
    wickets: 2,
    legalBalls: 18,
    overs: '3.0',
    runRate: 16,
    extras: { wides: 1, noBalls: 0, total: 1 },
    strikerId: 'p1',
    nonStrikerId: 'p2',
    currentBowlerId: 'b1',
    currentOverNumber: 4,
    currentOverStarted: false,
    isCompleted: false,
    batters: [],
    bowlers: [],
    ...overrides
  };
}

function makeMatch(overrides: Partial<MatchSummary> = {}): MatchSummary {
  return {
    matchId: 'demo',
    title: 'Bengaluru Pace vs Mumbai Strikers',
    format: 'T20 Quick Sim (5 overs)',
    venue: 'Chinnaswamy Arena',
    oversPerInnings: 5,
    matchCycleId: 'demo-cycle-1',
    cycleNumber: 1,
    status: 'live',
    lastSeq: 18,
    currentInnings: 1,
    target: null,
    requiredRuns: null,
    ballsRemaining: null,
    requiredRunRate: null,
    resultText: null,
    teams: [
      { id: 't1', name: 'Bengaluru Pace', shortName: 'BLR', primaryColor: '#10b981', accentColor: '#34d399' },
      { id: 't2', name: 'Mumbai Strikers', shortName: 'MUM', primaryColor: '#38bdf8', accentColor: '#7dd3fc' }
    ],
    innings: [makeInnings(), null],
    recentBalls: [],
    updatedAt: '2026-12-26T04:00:00.000Z',
    ...overrides
  };
}

function makeBall(seq: number, overrides: Partial<DeliveryPayload> = {}): DeliveryPayload {
  return {
    id: `id-${seq}`,
    matchId: 'demo',
    matchCycleId: 'demo-cycle-1',
    seq,
    innings: 1,
    over: 0,
    overNumber: 1,
    ballInOver: ((seq - 1) % 6) + 1,
    oversDisplay: `0.${((seq - 1) % 6) + 1}`,
    legalBall: true,
    extraType: 'none',
    extraRuns: 0,
    runsBat: 1,
    totalRuns: 1,
    isBoundaryFour: false,
    isBoundarySix: false,
    isWicket: false,
    wicketType: null,
    battingTeam: 'Bengaluru Pace',
    bowlingTeam: 'Mumbai Strikers',
    striker: 'Aarav',
    nonStriker: 'Rohan',
    bowler: 'Arjun',
    inningsRuns: seq,
    inningsWickets: 0,
    inningsLegalBalls: seq,
    runRate: 6,
    requiredRunRate: null,
    target: null,
    commentary: null,
    commentarySource: 'fallback',
    eventLabel: '1',
    matchStatus: 'live',
    resultText: null,
    timestamp: '2026-12-26T04:00:00.000Z',
    serverTimestamp: 1700000000000 + seq * 2500,
    ...overrides
  };
}

describe('Match Insights — What You Missed', () => {
  it('accurately counts runs, wickets, boundaries, wides, no-balls, and prevents duplicates', () => {
    const beforeMatch = makeMatch({ lastSeq: 10, innings: [makeInnings({ runs: 20, wickets: 1, overs: '1.4' }), null] });
    const baseline = captureRecoveryBaseline(beforeMatch, 10);
    const acc = createRecoveryAccumulator(baseline);

    const missed = [
      makeBall(11, { runsBat: 4, totalRuns: 4, isBoundaryFour: true, eventLabel: '4' }),
      makeBall(12, { runsBat: 6, totalRuns: 6, isBoundarySix: true, eventLabel: '6' }),
      makeBall(13, { legalBall: false, extraType: 'wide', extraRuns: 1, runsBat: 0, totalRuns: 1, eventLabel: '1wd' }),
      makeBall(14, { legalBall: false, extraType: 'noball', extraRuns: 1, runsBat: 4, totalRuns: 5, isBoundaryFour: true, eventLabel: '5nb' }),
      makeBall(15, { runsBat: 0, totalRuns: 0, isWicket: true, wicketType: 'bowled', eventLabel: 'W' }),
      // Duplicates must never double-count
      makeBall(12, { runsBat: 6, totalRuns: 6, isBoundarySix: true, eventLabel: '6' }),
      makeBall(15, { runsBat: 0, totalRuns: 0, isWicket: true, wicketType: 'bowled', eventLabel: 'W' }),
      // Stale ball at or below baseline must be ignored
      makeBall(10, { runsBat: 6, totalRuns: 6, isBoundarySix: true })
    ];

    for (const b of missed) recordRecoveryDelivery(acc, b);

    const afterMatch = makeMatch({ lastSeq: 15, innings: [makeInnings({ runs: 36, wickets: 2, overs: '2.1' }), null] });
    const summary = finalizeMissedSummary(acc, afterMatch, 5);

    expect(summary).not.toBeNull();
    expect(summary!.totalDeliveries).toBe(5);
    expect(summary!.segment).toEqual({
      deliveries: 5,
      legalBalls: 3,
      runs: 16,
      wickets: 1,
      fours: 2,
      sixes: 1,
      wides: 1,
      noBalls: 1,
      extraRuns: 2
    });
    expect(summary!.before?.runs).toBe(20);
    expect(summary!.after?.runs).toBe(36);
    expect(summary!.inningsChanged).toBe(false);
    expect(summary!.cycleChanged).toBe(false);
    expect(summary!.partial).toBe(false);
  });

  it('returns null when zero deliveries were missed', () => {
    const baseline = captureRecoveryBaseline(makeMatch({ lastSeq: 5 }), 5);
    const acc = createRecoveryAccumulator(baseline);
    expect(finalizeMissedSummary(acc, makeMatch({ lastSeq: 5 }), 0)).toBeNull();
  });

  it('handles 850+ missed deliveries incrementally with bounded memory', () => {
    const baseline = captureRecoveryBaseline(makeMatch({ lastSeq: 100 }), 100);
    const acc = createRecoveryAccumulator(baseline);

    for (let i = 1; i <= 850; i++) {
      const seq = 100 + i;
      const isFour = i % 10 === 0;
      const isSix = i % 25 === 0;
      const isWkt = i % 50 === 0;
      const isWide = i % 17 === 0;
      recordRecoveryDelivery(
        acc,
        makeBall(seq, {
          legalBall: !isWide,
          extraType: isWide ? 'wide' : 'none',
          extraRuns: isWide ? 1 : 0,
          runsBat: isSix ? 6 : isFour ? 4 : isWkt || isWide ? 0 : 1,
          totalRuns: isSix ? 6 : isFour ? 4 : isWkt ? 0 : 1,
          isBoundaryFour: isFour && !isSix && !isWkt && !isWide,
          isBoundarySix: isSix && !isWkt && !isWide,
          isWicket: isWkt && !isWide
        })
      );
    }

    expect(acc.recentSeqs.length).toBeLessThanOrEqual(128);
    expect(acc.highlights.length).toBeLessThanOrEqual(5);

    const summary = finalizeMissedSummary(acc, makeMatch({ lastSeq: 950 }), 850);
    expect(summary!.totalDeliveries).toBe(850);
    expect(summary!.segment.deliveries).toBe(850);
    expect(summary!.segment.wides).toBe(Math.floor(850 / 17)); // 50 wides
    expect(summary!.segment.legalBalls).toBe(800);
    expect(summary!.partial).toBe(false);
  });

  it('flags innings changes and never compares different innings scores', () => {
    const baseline = captureRecoveryBaseline(makeMatch({ lastSeq: 30, currentInnings: 1 }), 30);
    const acc = createRecoveryAccumulator(baseline);

    recordRecoveryDelivery(acc, makeBall(31, { innings: 1, totalRuns: 2 }));
    recordRecoveryDelivery(acc, makeBall(32, { innings: 2, totalRuns: 4, isBoundaryFour: true }));

    const afterMatch = makeMatch({
      lastSeq: 32,
      currentInnings: 2,
      target: 51,
      innings: [makeInnings({ runs: 50, isCompleted: true }), makeInnings({ inningsNumber: 2, runs: 4, legalBalls: 1, overs: '0.1' })]
    });
    const summary = finalizeMissedSummary(acc, afterMatch, 2);

    expect(summary!.inningsChanged).toBe(true);
    expect(summary!.cycleChanged).toBe(false);
    expect(summary!.before).toBeNull();
    expect(summary!.priorSegmentDeliveries).toBe(1);
    expect(summary!.segment.runs).toBe(4);
    expect(summary!.segment.deliveries).toBe(1);
  });

  it('flags new match cycles and isolates Cycle 2 stats from Cycle 1', () => {
    const baseline = captureRecoveryBaseline(makeMatch({ lastSeq: 40, matchCycleId: 'c1', cycleNumber: 1 }), 40);
    const acc = createRecoveryAccumulator(baseline);

    recordRecoveryDelivery(acc, makeBall(41, { matchCycleId: 'c1', totalRuns: 6, isBoundarySix: true }));
    recordRecoveryDelivery(acc, makeBall(42, { matchCycleId: 'c2', totalRuns: 1 }));

    const afterMatch = makeMatch({ matchCycleId: 'c2', cycleNumber: 2, lastSeq: 42 });
    const summary = finalizeMissedSummary(acc, afterMatch, 2);

    expect(summary!.cycleChanged).toBe(true);
    expect(summary!.before).toBeNull();
    expect(summary!.priorSegmentDeliveries).toBe(1);
    expect(summary!.segment.runs).toBe(1);
    expect(summary!.segment.sixes).toBe(0);
  });

  it('marks summary as partial when a sequence gap is detected', () => {
    const baseline = captureRecoveryBaseline(makeMatch({ lastSeq: 10 }), 10);
    const acc = createRecoveryAccumulator(baseline);
    recordRecoveryDelivery(acc, makeBall(11, { totalRuns: 2 }));
    recordRecoveryDelivery(acc, makeBall(15, { totalRuns: 4 })); // gap!

    const summary = finalizeMissedSummary(acc, makeMatch({ lastSeq: 15 }), 5);
    expect(summary!.partial).toBe(true);
    expect(summary!.totalDeliveries).toBe(5);
  });
});

describe('Match Insights — Cricket in Simple Words', () => {
  it('provides definitions for all 10 required cricket terms', () => {
    const terms = CRICKET_GLOSSARY.map((t) => t.term);
    expect(terms).toEqual([
      'Runs', 'Wickets', 'Overs', 'CRR', 'RRR', 'Target', 'Strike rate', 'Economy', 'Wide', 'No-ball'
    ]);
  });

  it('explains 1st innings safely at 0 legal balls and offline mode', () => {
    const lines = buildScoreExplanation(
      makeMatch({ innings: [makeInnings({ runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', runRate: 0 }), null] }),
      true
    );
    expect(lines[0]).toContain('In the last saved scorecard,');
    expect(lines.join(' ')).toContain('No legal balls have been bowled');
  });

  it('explains 2nd innings chase with exact runs/ball math', () => {
    const lines = buildScoreExplanation(
      makeMatch({
        currentInnings: 2,
        target: 96,
        innings: [
          makeInnings({ runs: 95, isCompleted: true }),
          makeInnings({ inningsNumber: 2, runs: 72, wickets: 3, legalBalls: 18, overs: '3.0', runRate: 24 })
        ]
      })
    );
    expect(lines.join(' ')).toContain('72 runs and lost 3 wickets');
    expect(lines.join(' ')).toContain('24 more runs from 12 legal balls');
    expect(lines.join(' ')).toContain('average of 2.00 runs per ball');
  });

  it('handles completed, all-out, tied matches, batting phrasing, and singular/plural grammar cleanly', () => {
    const tied = buildScoreExplanation(makeMatch({ status: 'completed', resultText: 'Match tied!' }));
    expect(tied[0]).toBe('The match finished tied. Match tied!.');

    const endedOffline = buildScoreExplanation(
      makeMatch({ status: 'completed', resultText: 'Bengaluru Pace won by 1 run' }),
      true
    );
    expect(endedOffline[0]).toBe('In the last saved scorecard, the match has ended: Bengaluru Pace won by 1 run.');

    const endedOnline = buildScoreExplanation(
      makeMatch({ status: 'completed', resultText: 'Bengaluru Pace won by 1 run' }),
      false
    );
    expect(endedOnline[0]).toBe('The match has ended: Bengaluru Pace won by 1 run.');

    const allOut = buildScoreExplanation(
      makeMatch({
        status: 'completed',
        resultText: 'Mumbai Strikers won by 10 runs',
        innings: [makeInnings({ wickets: 10, overs: '4.2' }), null]
      })
    );
    expect(allOut.join(' ')).toContain('all out');

    const singleBall = buildScoreExplanation(
      makeMatch({
        currentInnings: 2,
        target: 41,
        innings: [
          makeInnings({ runs: 40, isCompleted: true }),
          makeInnings({ inningsNumber: 2, runs: 40, wickets: 1, legalBalls: 1, overs: '0.1', runRate: 240 })
        ]
      })
    ).join(' ');
    expect(singleBall).toContain('They have faced 0.1 overs (1 legal ball)');
    expect(singleBall).not.toContain('They have bowled');
    expect(singleBall).not.toContain('1 legal balls');

    const needOne = buildScoreExplanation(
      makeMatch({
        currentInnings: 2,
        target: 41,
        innings: [
          makeInnings({ runs: 40, isCompleted: true }),
          makeInnings({ inningsNumber: 2, runs: 40, wickets: 1, legalBalls: 29, overs: '4.5', runRate: 8.28 })
        ]
      })
    ).join(' ');
    expect(needOne).toContain('They need 1 more run from 1 legal ball to reach 41.');
    expect(needOne).toContain('That is an average of 1.00 run per ball.');
  });
});

describe('Match Insights — Smart Chase Assistant', () => {
  it('returns null during first innings', () => {
    expect(buildChaseSummary(makeMatch({ currentInnings: 1 }))).toBeNull();
  });

  it('uses legal balls (3.5 overs = 23 legal balls, not decimal) and classifies pressure accurately', () => {
    // 5 overs = 30 legal balls; 3.5 overs = 23 legal balls -> 7 balls left
    const high = buildChaseSummary(
      makeMatch({
        currentInnings: 2,
        target: 60,
        innings: [
          makeInnings({ runs: 59, isCompleted: true }),
          makeInnings({ inningsNumber: 2, runs: 42, legalBalls: 23, overs: '3.5', runRate: 10.96 })
        ]
      })
    );
    expect(high!.ballsRemaining).toBe(7);
    expect(high!.runsNeeded).toBe(18);
    expect(high!.requiredRate).toBeCloseTo((18 / 7) * 6, 1);
    expect(high!.avgRunsPerBall).toBeCloseTo(18 / 7, 2);
    expect(high!.pressure).toBe('High scoring pressure');

    const onPace = buildChaseSummary(
      makeMatch({
        currentInnings: 2,
        target: 40,
        innings: [
          makeInnings({ runs: 39, isCompleted: true }),
          makeInnings({ inningsNumber: 2, runs: 24, legalBalls: 12, overs: '2.0' })
        ]
      })
    );
    expect(onPace!.pressure).toBe('On pace');

    const accel = buildChaseSummary(
      makeMatch({
        currentInnings: 2,
        target: 45,
        innings: [
          makeInnings({ runs: 44, isCompleted: true }),
          makeInnings({ inningsNumber: 2, runs: 16, legalBalls: 12, overs: '2.0' }) // CRR 8.0, RRR 9.67
        ]
      })
    );
    expect(accel!.pressure).toBe('Needs to accelerate');
  });

  it('handles target reached and chase ended safely without division by zero', () => {
    const won = buildChaseSummary(
      makeMatch({
        currentInnings: 2,
        target: 40,
        innings: [makeInnings(), makeInnings({ inningsNumber: 2, runs: 40, legalBalls: 24 })]
      })
    );
    expect(won!.pressure).toBe('Target reached');

    const lost = buildChaseSummary(
      makeMatch({
        currentInnings: 2,
        target: 60,
        status: 'completed',
        innings: [makeInnings(), makeInnings({ inningsNumber: 2, runs: 40, legalBalls: 30 })]
      })
    );
    expect(lost!.pressure).toBe('Chase ended');
    expect(lost!.requiredRate).toBeNull();
  });
});

describe('Match Insights — Recent Momentum', () => {
  it('compares latest two completed overs including extras, and ignores incomplete/other-cycle/other-innings balls', () => {
    const balls: DeliveryPayload[] = [
      // Over 1: 6 legal balls + 1 wide (1+1+1+1+1+1 + 1wd = 7 runs)
      makeBall(1, { overNumber: 1, totalRuns: 1 }),
      makeBall(2, { overNumber: 1, legalBall: false, extraType: 'wide', extraRuns: 1, runsBat: 0, totalRuns: 1 }),
      makeBall(3, { overNumber: 1, totalRuns: 1 }),
      makeBall(4, { overNumber: 1, totalRuns: 1 }),
      makeBall(5, { overNumber: 1, totalRuns: 1 }),
      makeBall(6, { overNumber: 1, totalRuns: 1 }),
      makeBall(7, { overNumber: 1, totalRuns: 1 }),
      // Duplicate seq=7 must not double-count
      makeBall(7, { overNumber: 1, totalRuns: 6, isBoundarySix: true }),
      // Over 2: 6 legal balls (4 + 6 + 1 + 0(W) + 2 + 0 = 13 runs, 1 wkt, 1 four, 1 six)
      makeBall(8, { overNumber: 2, runsBat: 4, totalRuns: 4, isBoundaryFour: true }),
      makeBall(9, { overNumber: 2, runsBat: 6, totalRuns: 6, isBoundarySix: true }),
      makeBall(10, { overNumber: 2, runsBat: 1, totalRuns: 1 }),
      makeBall(11, { overNumber: 2, runsBat: 0, totalRuns: 0, isWicket: true }),
      makeBall(12, { overNumber: 2, runsBat: 2, totalRuns: 2 }),
      makeBall(13, { overNumber: 2, runsBat: 0, totalRuns: 0 }),
      // Incomplete Over 3 (only 2 legal balls) must be ignored
      makeBall(14, { overNumber: 3, runsBat: 6, totalRuns: 6, isBoundarySix: true }),
      makeBall(15, { overNumber: 3, runsBat: 6, totalRuns: 6, isBoundarySix: true }),
      // Wrong cycle & wrong innings must be ignored
      makeBall(16, { matchCycleId: 'old-cycle', overNumber: 4, totalRuns: 30 }),
      makeBall(17, { innings: 2, overNumber: 1, totalRuns: 30 })
    ];

    const m = buildMomentumSummary(makeMatch({ currentInnings: 1 }), balls);
    expect(m.previousOver?.overNumber).toBe(1);
    expect(m.previousOver?.runs).toBe(7);
    expect(m.latestOver?.overNumber).toBe(2);
    expect(m.latestOver?.runs).toBe(13);
    expect(m.latestOver?.wickets).toBe(1);
    expect(m.latestOver?.fours).toBe(1);
    expect(m.latestOver?.sixes).toBe(1);
    expect(m.deltaRuns).toBe(6);
    expect(m.headline).toBe('Scoring increased by 6 runs.');
  });

  it('handles zero and one completed over gracefully', () => {
    expect(buildMomentumSummary(makeMatch(), []).latestOver).toBeNull();
    const oneOver = [1, 2, 3, 4, 5, 6].map((s) => makeBall(s, { overNumber: 1, totalRuns: 1 }));
    const res = buildMomentumSummary(makeMatch(), oneOver);
    expect(res.latestOver?.runs).toBe(6);
    expect(res.previousOver).toBeNull();
    expect(res.headline).toContain('Need one more completed over');
  });
});

describe('Scoreboard Recent Deliveries — Active Cycle & Innings Scoping', () => {
  it('shows only the 4 legal balls and 1 wide from innings 2, excluding innings 1 and prior cycles', () => {
    const balls = [
      // Prior cycle innings 2 (must be excluded)
      makeBall(10, { matchCycleId: 'c0', innings: 2, totalRuns: 6, eventLabel: '6' }),
      // Current cycle innings 1 (must be excluded once innings 2 starts!)
      ...Array.from({ length: 12 }, (_, idx) =>
        makeBall(11 + idx, { matchCycleId: 'c1', innings: 1, totalRuns: 1, eventLabel: '1' })
      ),
      // Current cycle innings 2: 4 legal balls + 1 wide (+ duplicate seq 25)
      makeBall(23, { matchCycleId: 'c1', innings: 2, legalBall: true, eventLabel: '4', totalRuns: 4, isBoundaryFour: true }),
      makeBall(24, { matchCycleId: 'c1', innings: 2, legalBall: false, extraType: 'wide', extraRuns: 1, totalRuns: 1, eventLabel: '1wd' }),
      makeBall(25, { matchCycleId: 'c1', innings: 2, legalBall: true, eventLabel: '•', totalRuns: 0 }),
      makeBall(25, { matchCycleId: 'c1', innings: 2, legalBall: true, eventLabel: '•', totalRuns: 0 }),
      makeBall(26, { matchCycleId: 'c1', innings: 2, legalBall: true, eventLabel: '2', totalRuns: 2 }),
      makeBall(27, { matchCycleId: 'c1', innings: 2, legalBall: true, eventLabel: '6', totalRuns: 6, isBoundarySix: true })
    ];

    const result = selectRecentInningsDeliveries(balls, 'c1', 2, 12);
    expect(result.map((b) => b.seq)).toEqual([23, 24, 25, 26, 27]);
    expect(result.map((b) => b.eventLabel)).toEqual(['4', '1wd', '•', '2', '6']);
  });

  it('caps at the latest 12 deliveries in ascending chronological order and resets on new cycle', () => {
    const balls = Array.from({ length: 18 }, (_, i) =>
      makeBall(100 + i, { matchCycleId: 'c2', innings: 1, eventLabel: `${i}` })
    ).reverse(); // intentionally unsorted input

    const result = selectRecentInningsDeliveries(balls, 'c2', 1, 12);
    expect(result).toHaveLength(12);
    expect(result.map((b) => b.seq)).toEqual(Array.from({ length: 12 }, (_, i) => 106 + i));
    expect(selectRecentInningsDeliveries(balls, 'c3', 1, 12)).toEqual([]);
  });
});
