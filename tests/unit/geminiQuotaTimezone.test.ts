import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearTestDatabase, startTestMongo, stopTestMongo } from '../helpers/testDb.js';
import { AiQuotaUsageModel } from '../../server/src/models/AiQuotaUsage.js';
import { AiCommentaryModel } from '../../server/src/models/AiCommentary.js';
import {
  ensureTodayQuotaDoc,
  generateSingleBallCommentary,
  getGeminiCooldownStatus,
  parseGeminiErrorDetails,
  recordGeminiProviderError,
  reserveGeminiCall,
  resetAiQuotaMemoryForTest,
  setTestAiOverrides
} from '../../server/src/services/ai.service.js';
import {
  generateBatchCommentary,
  resetBatchQuotaStateForTest,
  setTestBatchAdapter
} from '../../server/src/services/batchCommentary.service.js';
import { getUtcDateKey } from '../../server/src/services/cricketDataCache.service.js';
import { simulator } from '../../server/src/services/simulator.service.js';
import {
  GEMINI_QUOTA_TIMEZONE,
  getGeminiQuotaDocMeta,
  getNextPacificMidnight,
  getPacificDateKey
} from '../../server/src/utils/geminiQuotaTime.js';

const sampleBatchInput = [
  {
    draftId: 'pt-1',
    delivery: {
      oversDisplay: '0.1',
      bowler: 'Varun Bhat',
      striker: 'Kabir Nair',
      extraType: 'none' as const,
      extraRuns: 0,
      runsBat: 2,
      totalRuns: 2,
      isWicket: false,
      wicketType: null,
      inningsRuns: 2,
      inningsWickets: 0
    }
  }
];

describe('Gemini daily quota timezone (America/Los_Angeles), RetryInfo, migration & fail-closed guards', () => {
  beforeAll(async () => {
    process.env.JWT_SECRET = 'test-jwt-secret-minimum-32-chars-pacific-quota';
    process.env.GEMINI_COMMENTARY_ENABLED = 'true';
    process.env.GEMINI_COMMENTARY_DAILY_BUDGET = '300';
    process.env.GEMINI_TOTAL_DAILY_BUDGET = '500';
    process.env.GEMINI_MAX_RETRIES = '1';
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
    process.env.GEMINI_COMMENTARY_DAILY_BUDGET = '300';
    process.env.GEMINI_TOTAL_DAILY_BUDGET = '500';
    process.env.GEMINI_MAX_RETRIES = '1';
    await simulator.ensureMatchExists('demo');
  });

  it('1. computes next midnight accurately in December Pacific Standard Time (PST, UTC-8)', () => {
    const dec = new Date('2026-12-26T10:00:00.000Z'); // 02:00 PST on Dec 26
    expect(getPacificDateKey(dec)).toBe('2026-12-26');
    expect(getNextPacificMidnight(dec).toISOString()).toBe('2026-12-27T08:00:15.000Z');
    expect(GEMINI_QUOTA_TIMEZONE).toBe('America/Los_Angeles');
  });

  it('2. computes next midnight accurately in July Pacific Daylight Time (PDT, UTC-7)', () => {
    const jul = new Date('2026-07-15T10:00:00.000Z'); // 03:00 PDT on Jul 15
    expect(getPacificDateKey(jul)).toBe('2026-07-15');
    expect(getNextPacificMidnight(jul).toISOString()).toBe('2026-07-16T07:00:15.000Z');
  });

  it('3. handles spring-forward (23h day) and fall-back (25h day) DST transitions automatically', () => {
    // 2026 US Spring-Forward: Sunday March 8, 02:00 PST -> 03:00 PDT
    const beforeSpring = new Date('2026-03-08T09:00:00.000Z'); // 01:00 PST
    const afterSpring = new Date('2026-03-08T12:00:00.000Z'); // 05:00 PDT
    expect(getPacificDateKey(beforeSpring)).toBe('2026-03-08');
    expect(getNextPacificMidnight(beforeSpring).toISOString()).toBe('2026-03-09T07:00:15.000Z');
    expect(getNextPacificMidnight(afterSpring).toISOString()).toBe('2026-03-09T07:00:15.000Z');
    // 22h 0m 15s (not 23h) from 01:00 PST to next midnight PDT
    expect(getNextPacificMidnight(beforeSpring).getTime() - beforeSpring.getTime()).toBe((22 * 3600 + 15) * 1000);

    // 2026 US Fall-Back: Sunday Nov 1, 02:00 PDT -> 01:00 PST
    const beforeFall = new Date('2026-11-01T08:00:00.000Z'); // 01:00 PDT
    expect(getPacificDateKey(beforeFall)).toBe('2026-11-01');
    expect(getNextPacificMidnight(beforeFall).toISOString()).toBe('2026-11-02T08:00:15.000Z');
    // 24h 0m 15s (crossing the 25h day) from 01:00 PDT to next midnight PST
    expect(getNextPacificMidnight(beforeFall).getTime() - beforeFall.getTime()).toBe((24 * 3600 + 15) * 1000);
  });

  it('4. keeps previous Pacific quota window when UTC midnight occurs before Pacific midnight (CricketData stays UTC)', () => {
    // 2026-12-27 01:00 UTC is still 2026-12-26 17:00 PST
    const betweenMidnights = new Date('2026-12-27T01:00:00.000Z');
    const geminiMeta = getGeminiQuotaDocMeta(betweenMidnights);
    expect(geminiMeta.quotaDate).toBe('2026-12-26');
    expect(geminiMeta.docId).toBe('gemini:pt:2026-12-26');
    expect(geminiMeta.legacyCandidateIds).toContain('commentary:2026-12-26');
    expect(geminiMeta.legacyCandidateIds).toContain('commentary:2026-12-27');
    expect(getNextPacificMidnight(betweenMidnights).toISOString()).toBe('2026-12-27T08:00:15.000Z');

    // CricketData.org quota window MUST remain strictly UTC (untouched)
    expect(getUtcDateKey(betweenMidnights)).toBe('2026-12-27');
  });

  it('5. respects provider RetryInfo longer than calculated local Pacific midnight cooldown', async () => {
    const now = new Date('2026-12-27T01:00:00.000Z'); // ~7h until Pacific midnight
    const longRetrySec = 120000; // 33.3h > 7h
    const parsed = parseGeminiErrorDetails(
      new Error(`429 RESOURCE_EXHAUSTED: GenerateRequestsPerDay quota exceeded. {"retryDelay":"${longRetrySec}s"}`),
      now.getTime()
    );
    expect(parsed.kind).toBe('daily_exhausted');
    expect(parsed.retryAfterSeconds).toBe(longRetrySec);

    await recordGeminiProviderError(
      new Error(`429 RESOURCE_EXHAUSTED: GenerateRequestsPerDay quota exceeded. {"retryDelay":"${longRetrySec}s"}`),
      now
    );

    const status = await getGeminiCooldownStatus(now);
    const expectedMinMs = now.getTime() + longRetrySec * 1000;
    expect(status.inCooldown).toBe(true);
    expect(status.reason).toBe('daily_exhausted');
    expect(new Date(status.untilIso!).getTime()).toBeGreaterThanOrEqual(expectedMinMs);
    expect(new Date(status.untilIso!).getTime()).toBeGreaterThan(getNextPacificMidnight(now).getTime());
  });

  it('6. persists daily exhaustion across simulated server restart and 8. blocks repeated calls during cooldown', async () => {
    let calls = 0;
    setTestBatchAdapter({
      generateBatch: async () => {
        calls += 1;
        throw new Error('429 RESOURCE_EXHAUSTED: daily quota limit reached');
      }
    });

    await generateBatchCommentary(sampleBatchInput);
    expect(calls).toBe(1);

    // Wipe in-memory mirrors (simulated server restart)
    resetAiQuotaMemoryForTest();
    resetBatchQuotaStateForTest();

    const status = await getGeminiCooldownStatus();
    expect(status.inCooldown).toBe(true);
    expect(status.reason).toBe('daily_exhausted');

    await generateBatchCommentary(sampleBatchInput);
    expect(calls).toBe(1);

    let singleCalls = 0;
    setTestAiOverrides({
      adapter: {
        generateText: async () => {
          singleCalls += 1;
          return 'Should never be called during daily cooldown';
        }
      }
    });
    const fb = await generateSingleBallCommentary({
      id: 'b1', matchId: 'demo', matchCycleId: 'c1', seq: 1, innings: 1, over: 0, overNumber: 1,
      ballInOver: 1, oversDisplay: '0.1', legalBall: true, extraType: 'none', extraRuns: 0,
      runsBat: 1, totalRuns: 1, isBoundaryFour: false, isBoundarySix: false, isWicket: false,
      wicketType: null, battingTeam: 'A', bowlingTeam: 'B', striker: 'Kabir Nair', nonStriker: 'Rohan',
      bowler: 'Varun Bhat', inningsRuns: 1, inningsWickets: 0, inningsLegalBalls: 1, runRate: 6,
      requiredRunRate: null, target: null, commentary: null, commentarySource: 'pending', eventLabel: '1',
      matchStatus: 'live', resultText: null, timestamp: new Date().toISOString(), serverTimestamp: Date.now()
    });
    expect(singleCalls).toBe(0);
    expect(fb.source).toBe('fallback');
  });

  it('7. recovers cleanly after Pacific cooldown expires and clears lastError only on genuine success', async () => {
    const { docId } = getGeminiQuotaDocMeta();
    const past = new Date(Date.now() - 5000);
    await AiQuotaUsageModel.updateOne(
      { _id: docId },
      {
        $setOnInsert: {
          _id: docId,
          utcDate: getPacificDateKey(),
          quotaDate: getPacificDateKey(),
          quotaTimezone: GEMINI_QUOTA_TIMEZONE,
          callsUsed: 5
        },
        $set: {
          dailyExhaustedUntil: past,
          cooldownReason: 'daily_exhausted',
          lastError: 'Old exhausted error'
        }
      },
      { upsert: true }
    );

    setTestBatchAdapter({
      generateBatch: async () => ({
        rawText: JSON.stringify([{ id: '1', commentary: 'Varun Bhat to Kabir Nair: 2 runs, score is 2/0.' }]),
        finishReason: 'STOP'
      })
    });

    const recovered = await generateBatchCommentary(sampleBatchInput);
    expect(recovered.geminiSuccessCount).toBe(1);
    expect((await getGeminiCooldownStatus()).inCooldown).toBe(false);
    const doc = await AiQuotaUsageModel.findById(docId).lean();
    expect(doc?.dailyExhaustedUntil).toBeNull();
    expect(doc?.lastError).toBeNull();
  });

  it('9. safely migrates legacy UTC commentary:YYYY-MM-DD usage without deleting legacy records', async () => {
    const between = new Date('2026-12-27T01:00:00.000Z'); // Pacific: 2026-12-26, UTC: 2026-12-27
    const futureUntil = new Date('2026-12-27T08:00:15.000Z');

    await AiQuotaUsageModel.create([
      {
        _id: 'commentary:2026-12-26',
        utcDate: '2026-12-26',
        callsUsed: 140,
        askCallsUsed: 12,
        moderationCallsUsed: 25,
        commentaryFallbackCalls: 2,
        geminiLinesGenerated: 500,
        fallbackLinesGenerated: 20,
        dailyExhaustedUntil: null,
        cooldownReason: null,
        lastError: null
      },
      {
        _id: 'commentary:2026-12-27',
        utcDate: '2026-12-27',
        callsUsed: 180,
        askCallsUsed: 8,
        moderationCallsUsed: 10,
        commentaryFallbackCalls: 0,
        geminiLinesGenerated: 600,
        fallbackLinesGenerated: 5,
        dailyExhaustedUntil: futureUntil,
        cooldownReason: 'daily_exhausted',
        lastError: 'Exhausted'
      }
    ]);

    const meta = await ensureTodayQuotaDoc(between);
    expect(meta.docId).toBe('gemini:pt:2026-12-26');

    const migrated = await AiQuotaUsageModel.findById(meta.docId).lean();
    expect(migrated).not.toBeNull();
    expect(migrated?.quotaDate).toBe('2026-12-26');
    expect(migrated?.quotaTimezone).toBe('America/Los_Angeles');
    expect(migrated?.callsUsed).toBe(180); // max preserved
    expect(migrated?.askCallsUsed).toBe(12);
    expect(migrated?.moderationCallsUsed).toBe(25);
    expect(migrated?.dailyExhaustedUntil?.getTime()).toBe(futureUntil.getTime());
    expect(migrated?.cooldownReason).toBe('daily_exhausted');
    expect(migrated?.migratedFrom).toEqual(
      expect.arrayContaining(['commentary:2026-12-26', 'commentary:2026-12-27'])
    );

    // Legacy UTC documents MUST remain untouched and NOT deleted
    expect(await AiQuotaUsageModel.findById('commentary:2026-12-26').lean()).not.toBeNull();
    expect(await AiQuotaUsageModel.findById('commentary:2026-12-27').lean()).not.toBeNull();
  });

  it('enforces unified 300 commentary + 200 reserved <= 500 total provider daily cap', async () => {
    const now = new Date();
    const { docId } = await ensureTodayQuotaDoc(now);
    await AiQuotaUsageModel.updateOne(
      { _id: docId },
      { $set: { callsUsed: 300, askCallsUsed: 100, moderationCallsUsed: 99 } }
    );

    // Commentary blocked at 300 even though total is 499 < 500
    expect(await reserveGeminiCall('batch_commentary', now)).toEqual({
      allowed: false,
      reason: 'commentary_budget'
    });

    // 500th combined call succeeds for reserved Ask/Moderation
    expect(await reserveGeminiCall('ask', now)).toEqual({ allowed: true, reason: null });

    // 501st combined call is BLOCKED so total provider budget (500) can NEVER be exceeded
    expect(await reserveGeminiCall('moderation', now)).toEqual({
      allowed: false,
      reason: 'total_budget'
    });
    expect(await reserveGeminiCall('ask', now)).toEqual({
      allowed: false,
      reason: 'total_budget'
    });
  });

  it('fails closed when MongoDB quota persistence is unavailable (0 Gemini calls)', async () => {
    let calls = 0;
    setTestBatchAdapter({
      generateBatch: async () => {
        calls += 1;
        return { rawText: '[]' };
      }
    });

    const spy = vi.spyOn(mongoose.connection, 'readyState', 'get').mockReturnValue(0 as any);
    try {
      const res = await reserveGeminiCall('batch_commentary');
      expect(res).toEqual({ allowed: false, reason: 'quota_unavailable' });

      const batch = await generateBatchCommentary(sampleBatchInput);
      expect(calls).toBe(0);
      expect(batch.apiCallsMade).toBe(0);
      expect(batch.fallbackCount).toBe(1);
      expect(batch.results[0].source).toBe('fallback');
      expect(batch.batchError).toContain('quota persistence unavailable');
    } finally {
      spy.mockRestore();
    }
  });

  it('does not trigger a per-ball Gemini storm when the private batch staging buffer is empty', async () => {
    let singleCalls = 0;
    setTestAiOverrides({
      adapter: {
        generateText: async () => {
          singleCalls += 1;
          return 'Should not fire per-ball storm';
        }
      }
    });
    // Hold batch refill harmlessly so we isolate empty-buffer behavior
    setTestBatchAdapter({
      generateBatch: async () => {
        await new Promise((r) => setTimeout(r, 250));
        throw new Error('429 RESOURCE_EXHAUSTED: daily quota limit reached');
      }
    });

    const sim = await simulator.simulateOneBall('demo');
    expect(sim.delivery.seq).toBe(1);
    expect(sim.delivery.commentarySource).toBe('fallback');
    const saved = await AiCommentaryModel.findOne({ matchId: 'demo', seq: 1 }).lean();
    expect(saved?.source).toBe('fallback');
    expect(saved?.attempts).toBe(0);
    expect(singleCalls).toBe(0);
  });
});
