import { describe, expect, it } from 'vitest';
import {
  calculateEconomy,
  calculateRequiredRunRate,
  calculateRunRate,
  calculateStrikeRate,
  formatEventLabel,
  formatOvers
} from '@krikbuzz/shared';
import {
  applyBallOutcome,
  createInitialInnings,
  type EngineMatchState
} from '../../server/src/services/cricketEngine.service.js';
import { DEMO_TEAMS } from '../../server/src/services/cricketData.js';

function createFreshState(oversPerInnings = 2): EngineMatchState {
  return {
    matchId: 'demo',
    matchCycleId: 'demo-cycle-1',
    oversPerInnings,
    status: 'live',
    currentInnings: 1,
    target: null,
    resultText: null,
    teams: DEMO_TEAMS,
    innings: [createInitialInnings(1, DEMO_TEAMS[0], DEMO_TEAMS[1]), null]
  };
}

describe('Cricket math helpers', () => {
  it('formats overs using legal balls only', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(1)).toBe('0.1');
    expect(formatOvers(5)).toBe('0.5');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(9)).toBe('1.3');
    expect(formatOvers(30)).toBe('5.0');
  });

  it('calculates run rate using legal balls (not decimal over notation)', () => {
    expect(calculateRunRate(0, 0)).toBe(0);
    // 18 runs in 9 legal balls (1.3 overs) -> (18/9)*6 = 12.00 (NOT 18/1.3)
    expect(calculateRunRate(18, 9)).toBe(12);
    expect(calculateRunRate(10, 6)).toBe(10);
    expect(calculateRunRate(10, 4)).toBe(15);
  });

  it('calculates required run rate accurately', () => {
    expect(calculateRequiredRunRate(50, 20, 12, 30)).toBe(10);
    expect(calculateRequiredRunRate(50, 50, 12, 30)).toBe(0);
    expect(calculateRequiredRunRate(50, 40, 30, 30)).toBeNull();
  });

  it('calculates strike rate and economy', () => {
    expect(calculateStrikeRate(0, 0)).toBe(0);
    expect(calculateStrikeRate(15, 10)).toBe(150);
    expect(calculateEconomy(12, 6)).toBe(12);
    expect(calculateEconomy(6, 0)).toBe(0);
  });

  it('formats delivery event labels clearly', () => {
    expect(formatEventLabel({ isWicket: true, extraType: 'none', runsBat: 0, totalRuns: 0 })).toBe('W');
    expect(formatEventLabel({ isWicket: false, extraType: 'wide', runsBat: 0, totalRuns: 1 })).toBe('1wd');
    expect(formatEventLabel({ isWicket: false, extraType: 'noball', runsBat: 4, totalRuns: 5 })).toBe('5nb');
    expect(formatEventLabel({ isWicket: false, extraType: 'noball', runsBat: 0, totalRuns: 1 })).toBe('nb');
    expect(formatEventLabel({ isWicket: false, extraType: 'none', runsBat: 0, totalRuns: 0 })).toBe('•');
    expect(formatEventLabel({ isWicket: false, extraType: 'none', runsBat: 6, totalRuns: 6 })).toBe('6');
  });
});

describe('Cricket engine state transitions', () => {
  it('handles wides and no-balls without advancing legal ball count', () => {
    let state = createFreshState(2);
    const openingStriker = state.innings[0].strikerId;

    // Wide ball (1 extra run, illegal, no ball faced by striker, locks over)
    const wideRes = applyBallOutcome(
      state,
      { legalBall: false, extraType: 'wide', extraRuns: 1, runsBat: 0, isWicket: false, wicketType: null },
      1
    );
    state = wideRes.nextState;
    expect(state.innings[0].runs).toBe(1);
    expect(state.innings[0].legalBalls).toBe(0);
    expect(state.innings[0].overs).toBe('0.0');
    expect(state.innings[0].extras.wides).toBe(1);
    expect(state.innings[0].currentOverStarted).toBe(true);
    expect(state.innings[0].batters.find((b) => b.playerId === openingStriker)?.balls).toBe(0);
    expect(wideRes.delivery.eventLabel).toBe('1wd');

    // No-ball with boundary four (5 total runs, illegal, counts as ball faced)
    const nbRes = applyBallOutcome(
      state,
      { legalBall: false, extraType: 'noball', extraRuns: 1, runsBat: 4, isWicket: false, wicketType: null },
      2
    );
    state = nbRes.nextState;
    expect(state.innings[0].runs).toBe(6);
    expect(state.innings[0].legalBalls).toBe(0);
    expect(state.innings[0].overs).toBe('0.0');
    expect(state.innings[0].extras.noBalls).toBe(1);
    expect(state.innings[0].extras.total).toBe(2);
    expect(state.innings[0].batters.find((b) => b.playerId === openingStriker)?.runs).toBe(4);
    expect(state.innings[0].batters.find((b) => b.playerId === openingStriker)?.fours).toBe(1);
    expect(nbRes.delivery.eventLabel).toBe('5nb');
  });

  it('rotates strike on odd runs and at end of over, and rotates bowler', () => {
    let state = createFreshState(2);
    const s1 = state.innings[0].strikerId;
    const s2 = state.innings[0].nonStrikerId;
    const b1 = state.innings[0].currentBowlerId;

    // Single rotates strike
    const single = applyBallOutcome(
      state,
      { legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 1, isWicket: false, wicketType: null },
      1
    );
    state = single.nextState;
    expect(state.innings[0].strikerId).toBe(s2);
    expect(state.innings[0].nonStrikerId).toBe(s1);

    // 5 more dot balls complete over 1 -> strike swaps again, bowler rotates, over 2 not started
    let seq = 2;
    let lastRes = single;
    for (let i = 0; i < 5; i++) {
      lastRes = applyBallOutcome(
        state,
        { legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 0, isWicket: false, wicketType: null },
        seq++
      );
      state = lastRes.nextState;
    }

    expect(lastRes.overCompleted).toBe(true);
    expect(lastRes.completedOverNumber).toBe(1);
    expect(state.innings[0].legalBalls).toBe(6);
    expect(state.innings[0].overs).toBe('1.0');
    expect(state.innings[0].currentOverNumber).toBe(2);
    expect(state.innings[0].currentOverStarted).toBe(false);
    expect(state.innings[0].strikerId).toBe(s1);
    expect(state.innings[0].currentBowlerId).not.toBe(b1);
  });

  it('handles wickets, brings in next batter, transitions innings, and finishes chase', () => {
    let state = createFreshState(1); // 1 over per innings = 6 legal balls
    const opener = state.innings[0].strikerId;

    // Ball 1: wicket
    const wkt = applyBallOutcome(
      state,
      { legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 0, isWicket: true, wicketType: 'bowled' },
      1
    );
    state = wkt.nextState;
    expect(state.innings[0].wickets).toBe(1);
    expect(state.innings[0].batters.find((b) => b.playerId === opener)?.isOut).toBe(true);
    expect(state.innings[0].strikerId).not.toBe(opener);

    // Balls 2-6: 5 sixes -> total 30/1 -> target 31, transition to innings 2
    let seq = 2;
    for (let i = 0; i < 5; i++) {
      const res = applyBallOutcome(
        state,
        { legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 6, isWicket: false, wicketType: null },
        seq++
      );
      state = res.nextState;
    }
    expect(state.currentInnings).toBe(2);
    expect(state.target).toBe(31);
    expect(state.innings[1]).not.toBeNull();

    // Chase down 31 with 6 sixes -> win by 10 wickets
    let matchDone = false;
    for (let i = 0; i < 6; i++) {
      const res = applyBallOutcome(
        state,
        { legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 6, isWicket: false, wicketType: null },
        seq++
      );
      state = res.nextState;
      if (res.matchCompleted) {
        matchDone = true;
        break;
      }
    }
    expect(matchDone).toBe(true);
    expect(state.status).toBe('completed');
    expect(state.resultText).toContain('won by 10 wickets');
  });
});
