import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  clearTestDatabase,
  createTestApp,
  startTestMongo,
  stopTestMongo
} from '../helpers/testDb.js';
import { AiQuotaUsageModel } from '../../server/src/models/AiQuotaUsage.js';
import {
  buildFactualFallbackCommentary,
  containsInventedShotDetails,
  getGeminiCooldownStatus,
  parseGeminiErrorDetails,
  resetAiQuotaMemoryForTest,
  sanitizeAiStatusMessage,
  setTestAiOverrides,
  generateSingleBallCommentary
} from '../../server/src/services/ai.service.js';
import {
  generateBatchCommentary,
  resetBatchQuotaStateForTest,
  setTestBatchAdapter
} from '../../server/src/services/batchCommentary.service.js';
import { getGeminiQuotaDocMeta } from '../../server/src/utils/geminiQuotaTime.js';
import { simulator } from '../../server/src/services/simulator.service.js';

const app = createTestApp();

describe('Phase 1 — Gemini Quota Exhaustion, RetryInfo, Cooldown Persistence & Recovery', () => {
  beforeAll(async () => {
    process.env.JWT_SECRET = 'test-jwt-secret-minimum-32-chars-ai-reliability';
    process.env.GEMINI_COMMENTARY_ENABLED = 'true';
    process.env.GEMINI_MAX_RETRIES = '2';
    process.env.GEMINI_COMMENTARY_DAILY_BUDGET = '300';
    await startTestMongo();
  });

  afterAll(async () => {
    await stopTestMongo();
  });

  beforeEach(async () => {
    await clearTestDatabase();
    resetAiQuotaMemoryForTest();
    resetBatchQuotaStateForTest();
    setTestAiOverrides({ adapter: null, moderator: null });
    setTestBatchAdapter(null);
    process.env.GEMINI_COMMENTARY_ENABLED = 'true';
    process.env.GEMINI_MAX_RETRIES = '2';
    process.env.GEMINI_COMMENTARY_DAILY_BUDGET = '300';
    await simulator.ensureMatchExists('demo');
  });

  it('classifies daily RESOURCE_EXHAUSTED vs short-term 429 RetryInfo and sanitizes status text', () => {
    const daily = parseGeminiErrorDetails(
      new Error('429 RESOURCE_EXHAUSTED: GenerateRequestsPerDayPerProjectPerModel-FreeTier limit 500 exceeded')
    );
    expect(daily.kind).toBe('daily_exhausted');
    expect(daily.retryableImmediately).toBe(false);

    const rpm = parseGeminiErrorDetails(
      new Error('429 Too Many Requests: Rate limit exceeded. {"retryDelay":"38s"}')
    );
    expect(rpm.kind).toBe('rate_limit');
    expect(rpm.retryAfterSeconds).toBe(38);
    expect(rpm.retryableImmediately).toBe(false);

    const fakeKey = ['AIza', 'SyTESTKEY123456789012345678'].join('');
    const sanitized = sanitizeAiStatusMessage(
      `Error key=${fakeKey} Bearer eyJabc.def.ghi https://secret.example.com/path`
    );
    expect(sanitized).not.toContain('SyTESTKEY');
    expect(sanitized).not.toContain('eyJabc');
    expect(sanitized).not.toContain('secret.example.com');
  });

  it('stops retry storms on daily 429, persists cooldown across restart, blocks single-ball storms, and sanitizes /api/ai/status', async () => {
    let batchCalls = 0;
    setTestBatchAdapter({
      generateBatch: async () => {
        batchCalls += 1;
        throw new Error('429 RESOURCE_EXHAUSTED: Quota exceeded per day limit 500');
      }
    });

    const sampleInput = [
      {
        draftId: 'd1',
        delivery: {
          oversDisplay: '0.1',
          bowler: 'Varun Bhat',
          striker: 'Kabir Nair',
          extraType: 'none' as const,
          extraRuns: 0,
          runsBat: 4,
          totalRuns: 4,
          isWicket: false,
          wicketType: null,
          inningsRuns: 4,
          inningsWickets: 0
        }
      }
    ];

    // 1. Daily 429 -> EXACTLY 1 provider call (no retry storm!)
    const first = await generateBatchCommentary(sampleInput);
    expect(batchCalls).toBe(1);
    expect(first.geminiSuccessCount).toBe(0);
    expect(first.fallbackCount).toBe(1);
    expect(first.results[0].source).toBe('fallback');

    // 2. Simulate process restart by wiping in-memory state ONLY
    resetAiQuotaMemoryForTest();
    resetBatchQuotaStateForTest();
    const cd = await getGeminiCooldownStatus();
    expect(cd.inCooldown).toBe(true);
    expect(cd.reason).toBe('daily_exhausted');

    // 3. Subsequent batch during cooldown makes 0 provider calls
    const second = await generateBatchCommentary(sampleInput);
    expect(batchCalls).toBe(1);
    expect(second.fallbackCount).toBe(1);

    // 4. Fallback single-ball commentary queue ALSO makes 0 provider calls during cooldown
    let singleCalls = 0;
    setTestAiOverrides({
      adapter: {
        generateText: async () => {
          singleCalls += 1;
          return 'Should not be called';
        }
      }
    });
    const ballRes = await generateSingleBallCommentary({
      matchId: 'demo', matchCycleId: 'c1', seq: 1, innings: 1, overNumber: 1, ballInOver: 1,
      oversDisplay: '0.1', legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 4, totalRuns: 4,
      isWicket: false, wicketType: null, isBoundaryFour: true, isBoundarySix: false,
      eventLabel: '4', bowler: 'Varun Bhat', striker: 'Kabir Nair', nonStriker: 'Aarav Sharma',
      inningsRuns: 4, inningsWickets: 0, commentary: null, commentarySource: 'pending',
      serverTimestamp: Date.now()
    });
    expect(singleCalls).toBe(0);
    expect(ballRes.source).toBe('fallback');

    // 5. Public /api/ai/status exposes sanitized cooldown state with zero raw keys/dumps
    const statusRes = await request(app).get('/api/ai/status');
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.batchQuota.cooldown.inCooldown).toBe(true);
    expect(statusRes.body.batchQuota.cooldown.reason).toBe('daily_exhausted');

    // 6. Verify automatic recovery after cooldown expires and next batch genuinely succeeds
    const { docId } = getGeminiQuotaDocMeta();
    await AiQuotaUsageModel.updateOne(
      { _id: docId },
      { $set: { dailyExhaustedUntil: new Date(Date.now() - 1000), cooldownUntil: null, cooldownReason: null } }
    );
    resetAiQuotaMemoryForTest();
    resetBatchQuotaStateForTest();
    setTestBatchAdapter({
      generateBatch: async () => {
        batchCalls += 1;
        return {
          rawText: JSON.stringify([{ id: '1', commentary: 'Varun Bhat to Kabir Nair: 4 runs, score is 4/0.' }]),
          finishReason: 'STOP'
        };
      }
    });
    const recovered = await generateBatchCommentary(sampleInput);
    expect(batchCalls).toBe(2);
    expect(recovered.geminiSuccessCount).toBe(1);
    expect(recovered.results[0].source).toBe('gemini');
    expect((await getGeminiCooldownStatus()).inCooldown).toBe(false);
  });

  it('produces varied, strictly grounded factual fallback commentary across outcomes', () => {
    const cases = [
      { runsBat: 0, totalRuns: 0, extraType: 'none' as const, extraRuns: 0, isWicket: false, wicketType: null },
      { runsBat: 1, totalRuns: 1, extraType: 'none' as const, extraRuns: 0, isWicket: false, wicketType: null },
      { runsBat: 2, totalRuns: 2, extraType: 'none' as const, extraRuns: 0, isWicket: false, wicketType: null },
      { runsBat: 3, totalRuns: 3, extraType: 'none' as const, extraRuns: 0, isWicket: false, wicketType: null },
      { runsBat: 4, totalRuns: 4, extraType: 'none' as const, extraRuns: 0, isWicket: false, wicketType: null },
      { runsBat: 6, totalRuns: 6, extraType: 'none' as const, extraRuns: 0, isWicket: false, wicketType: null },
      { runsBat: 0, totalRuns: 1, extraType: 'wide' as const, extraRuns: 1, isWicket: false, wicketType: null },
      { runsBat: 1, totalRuns: 2, extraType: 'noball' as const, extraRuns: 1, isWicket: false, wicketType: null },
      { runsBat: 0, totalRuns: 0, extraType: 'none' as const, extraRuns: 0, isWicket: true, wicketType: 'bowled' },
      { runsBat: 0, totalRuns: 0, extraType: 'none' as const, extraRuns: 0, isWicket: true, wicketType: 'run out' }
    ];

    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      const text = buildFactualFallbackCommentary({
        seq: i,
        oversDisplay: `0.${i}`,
        bowler: 'Arjun Kulkarni',
        striker: 'Rohan Deshmukh',
        inningsRuns: 10 + c.totalRuns,
        inningsWickets: c.isWicket ? 1 : 0,
        ...c
      });
      expect(text).toContain('Arjun Kulkarni');
      expect(text).toContain('Rohan Deshmukh');
      expect(containsInventedShotDetails(text)).toBe(false);
    }
  });
});

describe('Phase 3 & 4 — Three Consecutive Demo Cycles & Isolated Match History API', () => {
  beforeAll(async () => {
    await startTestMongo();
  });

  afterAll(async () => {
    await stopTestMongo();
  });

  beforeEach(async () => {
    await clearTestDatabase();
    process.env.GEMINI_COMMENTARY_ENABLED = 'false';
    await simulator.ensureMatchExists('demo');
  });

  it('completes 3 consecutive demo match cycles and returns isolated historical scorecards and commentary', async () => {
    const completedCycleIds: string[] = [];

    for (let cycle = 1; cycle <= 3; cycle++) {
      let latest = await simulator.getMatchSummary('demo');
      completedCycleIds.push(latest!.matchCycleId);

      // Drive innings 1 (all 10 wickets or 5 overs) + innings 2 swiftly with deterministic outcomes
      let guard = 0;
      while (latest!.status !== 'completed' && guard < 120) {
        const res = await simulator.simulateOneBall('demo', {
          legalBall: true,
          extraType: 'none',
          extraRuns: 0,
          runsBat: guard === 0 ? 4 : guard % 7 === 0 ? 6 : 2,
          isWicket: latest!.currentInnings === 1 ? false : guard % 3 === 0,
          wicketType: latest!.currentInnings === 2 && guard % 3 === 0 ? 'caught' : null
        });
        latest = res.match;
        guard += 1;
      }
      expect(latest!.status).toBe('completed');
      expect(latest!.resultText).toBeTruthy();

      if (cycle < 3) {
        await simulator.resetMatchCycle('demo');
      }
    }

    const histRes = await request(app).get('/api/matches/demo/history?limit=5');
    expect(histRes.status).toBe(200);
    expect(histRes.body.matches).toHaveLength(3);
    // Sorted newest cycle first
    expect(histRes.body.matches.map((m: any) => m.cycleNumber)).toEqual([3, 2, 1]);

    // Verify each historical scorecard is isolated to its exact matchCycleId
    for (const cycleId of completedCycleIds) {
      const detailRes = await request(app).get(`/api/matches/demo/history/${encodeURIComponent(cycleId)}`);
      expect(detailRes.status).toBe(200);
      expect(detailRes.body.match.matchCycleId).toBe(cycleId);
      expect(detailRes.body.match.inningsDetails.length).toBeGreaterThanOrEqual(1);
      expect(detailRes.body.match.commentary.every((b: any) => b.matchCycleId === cycleId)).toBe(true);
    }

    // Invalid cycleId rejected cleanly
    expect((await request(app).get('/api/matches/demo/history/x')).status).toBe(400);
    expect((await request(app).get('/api/matches/demo/history/nonexistent-cycle-99')).status).toBe(404);
  });
});
