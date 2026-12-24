import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  clearTestDatabase,
  createTestUser,
  startTestMongo,
  stopTestMongo
} from '../helpers/testDb.js';
import { simulator } from '../../server/src/services/simulator.service.js';
import { DeliveryModel } from '../../server/src/models/Delivery.js';
import { getLeaderboard, submitPrediction } from '../../server/src/services/prediction.service.js';

beforeAll(async () => {
  await startTestMongo();
});

afterAll(async () => {
  await stopTestMongo();
});

beforeEach(async () => {
  await clearTestDatabase();
  await simulator.ensureMatchExists('demo');
});

describe('M2 – Simulator Persistence, Sequence Continuity & Cycle Isolation', () => {
  it('preserves monotonically increasing seq across match cycle resets and isolates predictions', async () => {
    const fan = await createTestUser({ name: 'Cycle Fan', email: 'cycle@example.com' });

    await submitPrediction({
      matchId: 'demo',
      userId: fan.id,
      userName: fan.user.name,
      innings: 1,
      over: 1,
      bucket: '6-10'
    });

    // Simulate 6 legal balls (completes over 1 and scores prediction)
    for (let i = 0; i < 6; i++) {
      await simulator.simulateOneBall('demo', {
        legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 1, isWicket: false, wicketType: null
      });
    }

    const lbCycle1 = await getLeaderboard('demo');
    expect(lbCycle1).toHaveLength(1);
    expect(lbCycle1[0].totalPoints).toBe(10);

    // Reset match cycle (simulates automatic loop restart)
    const restarted = await simulator.resetMatchCycle('demo');
    expect(restarted.cycleNumber).toBe(2);
    expect(restarted.status).toBe('live');

    // Old cycle predictions must NOT bleed into new cycle leaderboard
    const lbCycle2 = await getLeaderboard('demo');
    expect(lbCycle2).toHaveLength(0);

    // Sequence number MUST continue strictly from 6 -> 7!
    const nextBall = await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 4, isWicket: false, wicketType: null
    });
    expect(nextBall.delivery.seq).toBe(7);

    const allSeqs = (await DeliveryModel.find({ matchId: 'demo' }).sort({ seq: 1 }).lean()).map((d) => d.seq);
    expect(allSeqs).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});
