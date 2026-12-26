import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { clearTestDatabase, startTestMongo, stopTestMongo } from '../helpers/testDb.js';
import { DeliveryModel } from '../../server/src/models/Delivery.js';
import { MatchCycleModel } from '../../server/src/models/MatchCycle.js';
import { getCompletedDemoMatchDetail, getRecentCompletedDemoMatches } from '../../server/src/services/demoHistory.service.js';

describe('Match history MongoDB index & explain(executionStats) verification', () => {
  beforeAll(async () => {
    await startTestMongo();
  });

  afterAll(async () => {
    await stopTestMongo();
  });

  beforeEach(async () => {
    await clearTestDatabase();
    await DeliveryModel.syncIndexes();
    await MatchCycleModel.syncIndexes();
  });

  it('uses IXSCAN (no COLLSCAN) for both /history aggregation and /history/:cycleId detail query across 12 cycles (720 deliveries)', async () => {
    const teams = [
      { id: 't1', name: 'Mumbai Strikers', shortName: 'MST', primaryColor: '#1d4ed8', accentColor: '#60a5fa' },
      { id: 't2', name: 'Bengaluru Pace', shortName: 'BLP', primaryColor: '#dc2626', accentColor: '#fca5a5' }
    ];

    const cycles: any[] = [];
    const deliveries: any[] = [];
    let seq = 1;
    for (let c = 1; c <= 12; c++) {
      const cycleId = `demo-cycle-${c}`;
      cycles.push({
        matchCycleId: cycleId,
        matchId: 'demo',
        cycleNumber: c,
        status: 'completed',
        teams,
        target: 60,
        resultText: 'Mumbai Strikers won by 10 runs',
        startedAt: new Date(Date.now() - (13 - c) * 600_000),
        endedAt: new Date(Date.now() - (12 - c) * 600_000)
      });

      for (let i = 0; i < 60; i++) {
        const innings = i < 30 ? 1 : 2;
        const ballIdx = i % 30;
        const over = Math.floor(ballIdx / 6);
        const ballInOver = (ballIdx % 6) + 1;
        deliveries.push({
          matchId: 'demo',
          matchCycleId: cycleId,
          seq: seq++,
          innings,
          over,
          overNumber: over + 1,
          ballInOver,
          oversDisplay: `${over}.${ballInOver}`,
          legalBall: true,
          extraType: 'none',
          extraRuns: 0,
          runsBat: 2,
          totalRuns: 2,
          isBoundaryFour: false,
          isBoundarySix: false,
          isWicket: false,
          wicketType: null,
          battingTeam: innings === 1 ? 'Mumbai Strikers' : 'Bengaluru Pace',
          bowlingTeam: innings === 1 ? 'Bengaluru Pace' : 'Mumbai Strikers',
          striker: 'Aarav Sharma',
          nonStriker: 'Rohan Deshmukh',
          bowler: 'Varun Bhat',
          inningsRuns: (ballIdx + 1) * 2,
          inningsWickets: 0,
          inningsLegalBalls: ballIdx + 1,
          runRate: 12,
          requiredRunRate: innings === 2 ? 12 : null,
          target: innings === 2 ? 61 : null,
          commentary: 'Varun Bhat to Aarav Sharma: 2 runs.',
          commentarySource: 'fallback',
          eventLabel: '2',
          matchStatus: 'live',
          resultText: null,
          timestamp: new Date(),
          serverTimestamp: Date.now()
        });
      }
    }

    await MatchCycleModel.insertMany(cycles);
    await DeliveryModel.insertMany(deliveries);

    const targetCycleIds = ['demo-cycle-12', 'demo-cycle-11', 'demo-cycle-10', 'demo-cycle-9', 'demo-cycle-8'];

    // Explain 1: /history aggregation pipeline
    const aggExplain: any = await DeliveryModel.collection
      .aggregate(
        [
          { $match: { matchId: 'demo', matchCycleId: { $in: targetCycleIds } } },
          { $sort: { seq: 1 } },
          {
            $group: {
              _id: { matchCycleId: '$matchCycleId', innings: '$innings' },
              runs: { $last: '$inningsRuns' },
              wickets: { $last: '$inningsWickets' },
              legalBalls: { $sum: { $cond: ['$legalBall', 1, 0] } }
            }
          }
        ],
        { explain: true }
      )
      .toArray();

    const aggExplainJson = JSON.stringify(aggExplain);
    expect(aggExplainJson).toContain('IXSCAN');
    expect(aggExplainJson).not.toContain('COLLSCAN');
    expect(aggExplainJson).toContain('matchId_1_matchCycleId_1_seq_1');

    // Explain 2: /history/:cycleId detail query
    const detailExplain: any = await DeliveryModel.find({
      matchId: 'demo',
      matchCycleId: 'demo-cycle-12'
    })
      .sort({ seq: 1 })
      .limit(501)
      .explain('executionStats');

    const detailPlanStr = JSON.stringify(detailExplain.queryPlanner?.winningPlan ?? {});
    expect(detailPlanStr).toContain('IXSCAN');
    expect(detailPlanStr).not.toContain('COLLSCAN');
    expect(detailPlanStr).toContain('matchId_1_matchCycleId_1_seq_1');
    expect(detailExplain.executionStats.nReturned).toBe(60);
    expect(detailExplain.executionStats.totalDocsExamined).toBe(60);
    expect(detailExplain.executionStats.totalKeysExamined).toBe(60);

    // Sanity check functional results
    const summaries = await getRecentCompletedDemoMatches('demo', 5);
    expect(summaries).toHaveLength(5);
    expect(summaries.map((s) => s.cycleNumber)).toEqual([12, 11, 10, 9, 8]);
    const detail = await getCompletedDemoMatchDetail('demo', 'demo-cycle-12');
    expect(detail?.inningsDetails).toHaveLength(2);
    expect(detail?.commentary.every((d) => d.matchCycleId === 'demo-cycle-12')).toBe(true);

    console.info(
      `[History-Explain] totalDeliveries=720 aggHasIXSCAN=true detailIndex=matchId_1_matchCycleId_1_seq_1 ` +
        `nReturned=${detailExplain.executionStats.nReturned} docsExamined=${detailExplain.executionStats.totalDocsExamined} ` +
        `keysExamined=${detailExplain.executionStats.totalKeysExamined}`
    );
  });
});
