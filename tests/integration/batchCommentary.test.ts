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
import {
  generateBatchCommentary,
  getBatchQuotaStatus,
  setTestBatchAdapter,
  validateSingleBatchLine
} from '../../server/src/services/batchCommentary.service.js';
import { DeliveryModel } from '../../server/src/models/Delivery.js';
import { AiCommentaryModel } from '../../server/src/models/AiCommentary.js';
import { PrivateStagedDeliveryModel } from '../../server/src/models/PrivateStagedDelivery.js';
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

describe('Batch Pre-Generation & Quota-Efficient AI Commentary', () => {
  it('validates each batch commentary line independently against its own delivery facts', () => {
    const ball = {
      oversDisplay: '1.2',
      bowler: 'Karthik Shetty',
      striker: 'Aarav Sharma',
      extraType: 'none' as const,
      extraRuns: 0,
      runsBat: 4,
      totalRuns: 4,
      isWicket: false,
      wicketType: null,
      inningsRuns: 14,
      inningsWickets: 1
    };

    expect(
      validateSingleBatchLine(
        'Karthik Shetty bowls to Aarav Sharma for 4 runs, score is 14/1.',
        ball
      ).valid
    ).toBe(true);

    // Rejects invented shot detail
    expect(
      validateSingleBatchLine(
        'Karthik Shetty bowls and Aarav Sharma hits a cover drive for 4 runs.',
        ball
      ).valid
    ).toBe(false);

    // Rejects missing player name
    expect(
      validateSingleBatchLine('Four runs scored, moving the score to 14/1.', ball).valid
    ).toBe(false);

    // Rejects invented number
    expect(
      validateSingleBatchLine(
        'Karthik Shetty bowls to Aarav Sharma for 4 runs, score is 99/1.',
        ball
      ).valid
    ).toBe(false);

    // Rejects false wicket claim
    expect(
      validateSingleBatchLine(
        'Karthik Shetty takes a wicket as Aarav Sharma is dismissed.',
        ball
      ).valid
    ).toBe(false);
  });

  it('handles missing IDs, duplicates, and invalid IDs honestly with factual fallback', async () => {
    setTestBatchAdapter({
      generateBatch: async ({ prompt }) => {
        const arr = JSON.parse(prompt.replace('Deliveries: ', ''));
        return {
          rawText: JSON.stringify([
            { id: arr[0].id, commentary: `${arr[0].bowler} bowls to ${arr[0].striker}, score ${arr[0].score}.` },
            { id: arr[0].id, commentary: `${arr[0].bowler} duplicate line for ${arr[0].striker}.` },
            { id: 'unknown-id', commentary: 'Should be ignored' }
            // arr[1] intentionally omitted
          ]),
          finishReason: 'STOP'
        };
      }
    });

    const summary = await generateBatchCommentary([
      {
        draftId: 'd-1',
        delivery: {
          oversDisplay: '0.1',
          bowler: 'Surya Kumar',
          striker: 'Aarav Sharma',
          extraType: 'none',
          extraRuns: 0,
          runsBat: 1,
          totalRuns: 1,
          isWicket: false,
          wicketType: null,
          inningsRuns: 1,
          inningsWickets: 0
        }
      },
      {
        draftId: 'd-2',
        delivery: {
          oversDisplay: '0.2',
          bowler: 'Surya Kumar',
          striker: 'Rohan Deshmukh',
          extraType: 'none',
          extraRuns: 0,
          runsBat: 4,
          totalRuns: 4,
          isWicket: false,
          wicketType: null,
          inningsRuns: 5,
          inningsWickets: 0
        }
      }
    ]);

    expect(summary.geminiSuccessCount).toBe(1);
    expect(summary.fallbackCount).toBe(1);
    expect(summary.duplicateCount).toBe(1);
    expect(summary.invalidIdCount).toBe(1);
    expect(summary.missingCount).toBe(1);
    expect(summary.results[0].source).toBe('gemini');
    expect(summary.results[1].source).toBe('fallback');
  });

  it('keeps staged deliveries strictly private, preserves predictions, and releases seq in order', async () => {
    const fan = await createTestUser({ name: 'Integrity Fan', email: 'integrity@example.com' });

    setTestBatchAdapter({
      generateBatch: async ({ prompt }) => {
        const arr = JSON.parse(prompt.replace('Deliveries: ', ''));
        return {
          rawText: JSON.stringify(
            arr.map((d: any) => ({
              id: d.id,
              commentary: `${d.bowler} bowls to ${d.striker}, total ${d.score}.`
            }))
          ),
          promptTokens: 500,
          outputTokens: 300,
          finishReason: 'STOP'
        };
      }
    });

    const prevBatch = process.env.GEMINI_COMMENTARY_BATCH_SIZE;
    const prevRefill = process.env.GEMINI_COMMENTARY_BATCH_REFILL_AT;
    process.env.GEMINI_COMMENTARY_BATCH_SIZE = '10';
    process.env.GEMINI_COMMENTARY_BATCH_REFILL_AT = '2';
    try {
      const refilled = await simulator.refillPrivateBatch('demo');
      expect(refilled.stagedCount).toBe(10);
      expect(refilled.geminiCount).toBe(10);

      // 1. Public API & DB MUST have ZERO deliveries leaked while staged!
      expect(await DeliveryModel.countDocuments({ matchId: 'demo' })).toBe(0);
      const matchBefore = await MatchModel.findOne({ matchId: 'demo' }).lean();
      expect(matchBefore?.lastSeq).toBe(0);
      const ballsRes = await request(app).get('/api/matches/demo/balls?since=0');
      expect(ballsRes.body.balls).toEqual([]);

      // 2. /api/ai/status exposes ONLY bufferDepth count, NEVER future delivery data
      const statusRes = await request(app).get('/api/ai/status');
      expect(statusRes.status).toBe(200);
      expect(statusRes.body.bufferDepth).toBe(10);
      expect(statusRes.body.batchQuota.dailyCallsUsed).toBe(1);
      expect(JSON.stringify(statusRes.body)).not.toContain('draft-');

      // 3. Over 1 prediction MUST still be open because nothing has been publicly released!
      const predRes = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ innings: 1, over: 1, bucket: '6-10' });
      expect(predRes.status).toBe(201);

      // 4. Release 3 deliveries -> seq assigned ONLY at release time (1, 2, 3) with gemini commentary attached
      const r1 = await simulator.simulateOneBall('demo');
      const r2 = await simulator.simulateOneBall('demo');
      const r3 = await simulator.simulateOneBall('demo');
      expect([r1.delivery.seq, r2.delivery.seq, r3.delivery.seq]).toEqual([1, 2, 3]);
      expect(r1.delivery.commentarySource).toBe('gemini');
      expect(await AiCommentaryModel.countDocuments({ matchId: 'demo', source: 'gemini' })).toBe(3);
      expect(await PrivateStagedDeliveryModel.countDocuments({ matchId: 'demo' })).toBe(7);

      // 5. Over 1 is now locked because ball 1 has been released
      const latePred = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ innings: 1, over: 1, bucket: '0-5' });
      expect(latePred.status).toBe(409);

      // 6. Manual cycle reset clears stale private staged deliveries
      await simulator.resetMatchCycle('demo');
      expect(await PrivateStagedDeliveryModel.countDocuments({ matchId: 'demo' })).toBe(0);
    } finally {
      if (prevBatch === undefined) delete process.env.GEMINI_COMMENTARY_BATCH_SIZE;
      else process.env.GEMINI_COMMENTARY_BATCH_SIZE = prevBatch;
      if (prevRefill === undefined) delete process.env.GEMINI_COMMENTARY_BATCH_REFILL_AT;
      else process.env.GEMINI_COMMENTARY_BATCH_REFILL_AT = prevRefill;
    }
  });

  it('enforces daily commentary budget cap to reserve quota for Chat & Ask', async () => {
    const prevBudget = process.env.GEMINI_COMMENTARY_DAILY_BUDGET;
    process.env.GEMINI_COMMENTARY_DAILY_BUDGET = '1';
    let calls = 0;

    setTestBatchAdapter({
      generateBatch: async ({ prompt }) => {
        calls += 1;
        const arr = JSON.parse(prompt.replace('Deliveries: ', ''));
        return {
          rawText: JSON.stringify(
            arr.map((d: any) => ({ id: d.id, commentary: `${d.bowler} to ${d.striker}, score ${d.score}.` }))
          )
        };
      }
    });

    try {
      const sample = [
        {
          draftId: 'b-1',
          delivery: {
            oversDisplay: '0.1',
            bowler: 'Surya Kumar',
            striker: 'Aarav Sharma',
            extraType: 'none' as const,
            extraRuns: 0,
            runsBat: 0,
            totalRuns: 0,
            isWicket: false,
            wicketType: null,
            inningsRuns: 0,
            inningsWickets: 0
          }
        }
      ];

      const first = await generateBatchCommentary(sample);
      const second = await generateBatchCommentary(sample);

      expect(first.apiCallsMade).toBe(1);
      expect(first.geminiSuccessCount).toBe(1);
      expect(second.apiCallsMade).toBe(0);
      expect(second.fallbackCount).toBe(1);
      expect(calls).toBe(1);
      expect(getBatchQuotaStatus().dailyCallsRemaining).toBe(0);
    } finally {
      if (prevBudget === undefined) delete process.env.GEMINI_COMMENTARY_DAILY_BUDGET;
      else process.env.GEMINI_COMMENTARY_DAILY_BUDGET = prevBudget;
    }
  });

  it('persists daily commentary quota in MongoDB and counts failed attempts/retries', async () => {
    const { getPersistentBatchQuotaStatus } = await import('../../server/src/services/batchCommentary.service.js');
    const prevRetries = process.env.GEMINI_MAX_RETRIES;
    process.env.GEMINI_MAX_RETRIES = '1';

    let attempts = 0;
    setTestBatchAdapter({
      generateBatch: async () => {
        attempts += 1;
        throw new Error('503 transient failure');
      }
    });

    try {
      const sample = [
        {
          draftId: 'retry-1',
          delivery: {
            oversDisplay: '0.1',
            bowler: 'Surya Kumar',
            striker: 'Aarav Sharma',
            extraType: 'none' as const,
            extraRuns: 0,
            runsBat: 1,
            totalRuns: 1,
            isWicket: false,
            wicketType: null,
            inningsRuns: 1,
            inningsWickets: 0
          }
        }
      ];

      const res = await generateBatchCommentary(sample);
      expect(res.fallbackCount).toBe(1);
      expect(attempts).toBe(2); // 1 initial + 1 retry
      expect(res.apiCallsMade).toBe(2);

      const persisted = await getPersistentBatchQuotaStatus();
      expect(persisted.persistedInMongo).toBe(true);
      expect(persisted.dailyCallsUsed).toBe(2);
      expect(persisted.lastBatchError).toContain('503 transient failure');

      // Recovery: next batch succeeds with genuine Gemini commentary -> clears lastBatchError in memory AND MongoDB
      setTestBatchAdapter({
        generateBatch: async ({ prompt }) => {
          const arr = JSON.parse(prompt.replace('Deliveries: ', ''));
          return {
            rawText: JSON.stringify(
              arr.map((d: any) => ({ id: d.id, commentary: `${d.bowler} bowls to ${d.striker}, score ${d.score}.` }))
            ),
            finishReason: 'STOP'
          };
        }
      });

      const recovered = await generateBatchCommentary(sample);
      expect(recovered.geminiSuccessCount).toBe(1);
      expect(recovered.fallbackCount).toBe(0);

      const afterRecovery = await getPersistentBatchQuotaStatus();
      expect(afterRecovery.lastBatchError).toBeNull();
      expect(getBatchQuotaStatus().lastBatchError).toBeNull();
    } finally {
      if (prevRetries === undefined) delete process.env.GEMINI_MAX_RETRIES;
      else process.env.GEMINI_MAX_RETRIES = prevRetries;
    }
  });
});
