import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  clearTestDatabase,
  createTestApp,
  startTestMongo,
  stopTestMongo
} from '../helpers/testDb.js';
import { simulator } from '../../server/src/services/simulator.service.js';
import { setTestAiOverrides } from '../../server/src/services/ai.service.js';
import { AiCommentaryModel } from '../../server/src/models/AiCommentary.js';
import { DeliveryModel } from '../../server/src/models/Delivery.js';
import { commentaryQueue } from '../../server/src/services/commentaryQueue.service.js';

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

async function waitForDoc(seq: number, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const doc = await AiCommentaryModel.findOne({ matchId: 'demo', seq }).lean();
    if (doc) return doc;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`Timed out waiting for commentary doc seq=${seq}`);
}

describe('M6 – Async Non-Blocking Commentary Queue', () => {
  it('generates commentary asynchronously without blocking simulateOneBall and prevents duplicates', async () => {
    let calls = 0;
    setTestAiOverrides({
      adapter: {
        generateText: async () => {
          calls += 1;
          await new Promise((r) => setTimeout(r, 150));
          return 'Bowler concedes a run to the striker, keeping the innings moving.';
        }
      }
    });

    const start = Date.now();
    const { delivery } = await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 1, isWicket: false, wicketType: null
    });
    const simElapsed = Date.now() - start;

    // Scoreboard simulation must finish well before the 150ms AI delay completes
    expect(simElapsed).toBeLessThan(140);

    // Enqueue same delivery again to verify deduplication
    commentaryQueue.enqueue(delivery);

    const doc = await waitForDoc(delivery.seq);
    expect(doc.source).toBe('gemini');
    expect(calls).toBe(1);

    const savedDelivery = await DeliveryModel.findOne({ matchId: 'demo', seq: delivery.seq }).lean();
    expect(savedDelivery?.commentarySource).toBe('gemini');
    expect(savedDelivery?.commentary).toBe(doc.commentary);
  });

  it('records honest fallback source when Gemini is unavailable', async () => {
    setTestAiOverrides({
      adapter: {
        generateText: async () => {
          throw new Error('503 Service Unavailable (simulated outage)');
        }
      }
    });
    const { delivery } = await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 6, isWicket: false, wicketType: null
    });

    const doc = await waitForDoc(delivery.seq);
    expect(doc.source).toBe('fallback');
    expect(doc.commentary).toContain('SIX');

    const statusRes = await request(app).get('/api/ai/status');
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.stats.commentaryFallback).toBeGreaterThanOrEqual(1);
  });
});
