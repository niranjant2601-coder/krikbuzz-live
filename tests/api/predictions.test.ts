import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  clearTestDatabase,
  createTestApp,
  createTestUser,
  startTestMongo,
  stopTestMongo
} from '../helpers/testDb.js';
import { simulator } from '../../server/src/services/simulator.service.js';
import { settlePredictionsForOver } from '../../server/src/services/prediction.service.js';
import { MatchModel } from '../../server/src/models/Match.js';

const app = createTestApp();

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

describe('M4 – Predictions & Leaderboard', () => {
  it('accepts prediction before over starts and rejects unauthenticated or duplicate predictions', async () => {
    const fan = await createTestUser({ name: 'Ananya', email: 'ananya@example.com' });

    await request(app)
      .post('/api/matches/demo/predictions')
      .send({ innings: 1, over: 1, bucket: '6-10' })
      .expect(401);

    const created = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });

    expect(created.status).toBe(201);
    expect(created.body.prediction.bucket).toBe('6-10');
    expect(created.body.prediction.status).toBe('pending');

    const dup = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 1, bucket: '11+' });

    expect(dup.status).toBe(409);
  });

  it('prevents concurrent duplicate predictions using DB unique constraint', async () => {
    const fan = await createTestUser({ name: 'Racer', email: 'racer@example.com' });

    const results = await Promise.all([
      request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ innings: 1, over: 2, bucket: '0-5' }),
      request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ innings: 1, over: 2, bucket: '6-10' }),
      request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ innings: 1, over: 2, bucket: '11+' })
    ]);

    const successes = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);
    expect(successes.length).toBe(1);
    expect(conflicts.length).toBe(2);
  });

  it('locks predictions immediately when first delivery (including illegal wide) starts', async () => {
    const fan = await createTestUser({ name: 'Late Fan', email: 'late@example.com' });

    // Bowl an illegal wide as very first ball of Over 1
    await simulator.simulateOneBall('demo', {
      legalBall: false,
      extraType: 'wide',
      extraRuns: 1,
      runsBat: 0,
      isWicket: false,
      wicketType: null
    });

    const late = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });

    expect(late.status).toBe(409);
    expect(late.body.code).toBe('PREDICTION_LOCKED');

    // Upcoming Over 2 should still be open!
    const nextOver = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 2, bucket: '6-10' });

    expect(nextOver.status).toBe(201);
  });

  it('scores predictions including extras, is idempotent, and ranks leaderboard accurately', async () => {
    const exactFan = await createTestUser({ name: 'Exact Fan', email: 'exact@example.com' });
    const adjFan = await createTestUser({ name: 'Adjacent Fan', email: 'adj@example.com' });
    const missFan = await createTestUser({ name: 'Miss Fan', email: 'miss@example.com' });

    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${exactFan.token}`)
      .send({ innings: 1, over: 1, bucket: '11+' })
      .expect(201);

    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${adjFan.token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' })
      .expect(201);

    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${missFan.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' })
      .expect(201);

    // Over 1: 1 wide (1) + 4 + 6 + 0 + 0 + 0 + 0 = 11 runs (bucket '11+' ONLY because wide counts!)
    await simulator.simulateOneBall('demo', {
      legalBall: false, extraType: 'wide', extraRuns: 1, runsBat: 0, isWicket: false, wicketType: null
    });
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 4, isWicket: false, wicketType: null
    });
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 6, isWicket: false, wicketType: null
    });
    for (let i = 0; i < 4; i++) {
      await simulator.simulateOneBall('demo', {
        legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 0, isWicket: false, wicketType: null
      });
    }

    // Re-running settlement MUST be idempotent (0 newly resolved)
    const match = await MatchModel.findOne({ matchId: 'demo' }).lean();
    const rerun = await settlePredictionsForOver({
      matchId: 'demo',
      matchCycleId: match!.currentCycleId,
      innings: 1,
      overNumber: 1
    });
    expect(rerun.resolvedCount).toBe(0);
    expect(rerun.actualRuns).toBe(11);
    expect(rerun.actualBucket).toBe('11+');

    const lbRes = await request(app).get('/api/matches/demo/leaderboard');
    expect(lbRes.status).toBe(200);
    expect(lbRes.body.leaderboard).toHaveLength(3);
    expect(lbRes.body.leaderboard[0].userName).toBe('Exact Fan');
    expect(lbRes.body.leaderboard[0].totalPoints).toBe(10);
    expect(lbRes.body.leaderboard[1].userName).toBe('Adjacent Fan');
    expect(lbRes.body.leaderboard[1].totalPoints).toBe(3);
    expect(lbRes.body.leaderboard[2].userName).toBe('Miss Fan');
    expect(lbRes.body.leaderboard[2].totalPoints).toBe(0);
  });
});
