import { GoogleGenAI, Type } from '@google/genai';
import type { DeliveryPayload } from '@krikbuzz/shared';
import mongoose from 'mongoose';
import { getEnv } from '../config/env.js';
import { AiQuotaUsageModel } from '../models/AiQuotaUsage.js';
import {
  GEMINI_QUOTA_TIMEZONE,
  getGeminiQuotaDocMeta,
  getNextPacificMidnight,
  getPacificDateKey
} from '../utils/geminiQuotaTime.js';
import {
  buildFactualFallbackCommentary,
  clearGeminiCooldownOnSuccess,
  containsInventedShotDetails,
  ensureTodayQuotaDoc,
  getGeminiCooldownStatus,
  parseGeminiErrorDetails,
  recordGeminiProviderError,
  reserveGeminiCall,
  sanitizeAiStatusMessage,
  sanitizeSingleBallCommentary
} from './ai.service.js';

export interface BatchDeliveryInput {
  draftId: string;
  delivery: Pick<
    DeliveryPayload,
    | 'oversDisplay'
    | 'bowler'
    | 'striker'
    | 'extraType'
    | 'extraRuns'
    | 'runsBat'
    | 'totalRuns'
    | 'isWicket'
    | 'wicketType'
    | 'inningsRuns'
    | 'inningsWickets'
  >;
}

export interface BatchCommentaryItemResult {
  draftId: string;
  commentary: string;
  source: 'gemini' | 'fallback';
  model: string;
  errorMessage: string | null;
}

export interface BatchGenerationSummary {
  results: BatchCommentaryItemResult[];
  geminiSuccessCount: number;
  fallbackCount: number;
  missingCount: number;
  duplicateCount: number;
  invalidIdCount: number;
  rejectedValidationCount: number;
  apiCallsMade: number;
  latencyMs: number;
  promptTokens: number | null;
  outputTokens: number | null;
  finishReason: string | null;
  batchError: string | null;
}

export interface BatchProviderAdapter {
  generateBatch(params: {
    systemInstruction: string;
    prompt: string;
    model: string;
    maxOutputTokens: number;
  }): Promise<{
    rawText: string;
    promptTokens?: number | null;
    outputTokens?: number | null;
    finishReason?: string | null;
  }>;
}

let testBatchAdapter: BatchProviderAdapter | null = null;
let cachedClient: { key: string; client: GoogleGenAI } | null = null;

// Pacific Time (America/Los_Angeles) daily quota counter (never exceeds GEMINI_COMMENTARY_DAILY_BUDGET)
let quotaState = {
  quotaDate: getPacificDateKey(),
  dailyCallsUsed: 0,
  totalBatchGeminiLines: 0,
  totalBatchFallbackLines: 0,
  lastBatchAt: null as string | null,
  lastBatchError: null as string | null
};

export function setTestBatchAdapter(adapter: BatchProviderAdapter | null) {
  testBatchAdapter = adapter;
}

export function hasTestBatchAdapter(): boolean {
  return Boolean(testBatchAdapter);
}

export function resetBatchQuotaStateForTest() {
  quotaState = {
    quotaDate: getPacificDateKey(),
    dailyCallsUsed: 0,
    totalBatchGeminiLines: 0,
    totalBatchFallbackLines: 0,
    lastBatchAt: null,
    lastBatchError: null
  };
}

function rolloverQuotaIfNewDay() {
  const today = getPacificDateKey();
  if (quotaState.quotaDate !== today) {
    quotaState.quotaDate = today;
    quotaState.dailyCallsUsed = 0;
  }
}

/**
 * Atomically reserves 1 Gemini commentary API call against the persistent Pacific-date
 * daily budget AND combined total provider cap before calling Gemini.
 * Fails closed if MongoDB quota persistence is unavailable.
 */
async function reserveDailyBudgetCall(budget: number): Promise<{ allowed: boolean; reason: string | null }> {
  void budget;
  rolloverQuotaIfNewDay();
  const env = getEnv();
  const res = await reserveGeminiCall('batch_commentary');
  if (!res.allowed) {
    return {
      allowed: false,
      reason:
        res.reason === 'daily_exhausted'
          ? 'Gemini daily free-tier quota exhausted (waiting for Pacific Time midnight reset).'
          : res.reason === 'cooldown'
            ? 'Gemini short-term rate limit cooldown active.'
            : res.reason === 'total_budget'
              ? `Total daily Gemini provider budget (${env.geminiTotalDailyBudget} RPD) reached.`
              : res.reason === 'quota_unavailable'
                ? 'Gemini quota persistence unavailable — failing closed to protect budget.'
                : `Daily commentary budget (${env.geminiCommentaryDailyBudget} RPD) reached — reserved quota protected for Chat & Ask`
    };
  }
  const { docId } = getGeminiQuotaDocMeta();
  const doc = await AiQuotaUsageModel.findById(docId).lean();
  if (doc) quotaState.dailyCallsUsed = doc.callsUsed;
  return { allowed: true, reason: null };
}

async function persistBatchLineStats(geminiCount: number, fallbackCount: number, errorMsg: string | null): Promise<void> {
  if (mongoose.connection.readyState !== 1) return;
  try {
    const { docId } = await ensureTodayQuotaDoc();
    await AiQuotaUsageModel.updateOne(
      { _id: docId },
      {
        $inc: {
          geminiLinesGenerated: geminiCount,
          fallbackLinesGenerated: fallbackCount
        },
        $set: { lastCallAt: new Date(), lastError: errorMsg }
      }
    );
  } catch {
    // Non-fatal telemetry write error
  }
}

export async function getPersistentBatchQuotaStatus() {
  const env = getEnv();
  const sync = getBatchQuotaStatus();
  const now = new Date();
  const cooldown = await getGeminiCooldownStatus(now);
  const nextResetAt = getNextPacificMidnight(now).toISOString();
  if (mongoose.connection.readyState === 1) {
    try {
      const { docId } = await ensureTodayQuotaDoc(now);
      const doc = await AiQuotaUsageModel.findById(docId).lean();
      if (doc) {
        quotaState.dailyCallsUsed = doc.callsUsed;
        quotaState.totalBatchGeminiLines = Math.max(quotaState.totalBatchGeminiLines, doc.geminiLinesGenerated);
        quotaState.totalBatchFallbackLines = Math.max(quotaState.totalBatchFallbackLines, doc.fallbackLinesGenerated);
        quotaState.lastBatchError = sanitizeAiStatusMessage(doc.lastError);
        const totalCallsUsed =
          (doc.callsUsed ?? 0) + (doc.askCallsUsed ?? 0) + (doc.moderationCallsUsed ?? 0);
        return {
          ...sync,
          quotaDate: doc.quotaDate ?? sync.quotaDate,
          quotaTimezone: GEMINI_QUOTA_TIMEZONE,
          utcDate: doc.quotaDate ?? sync.quotaDate,
          nextResetAt,
          dailyCallsUsed: doc.callsUsed,
          dailyCallsRemaining: Math.max(0, sync.dailyBudget - doc.callsUsed),
          totalDailyBudget: env.geminiTotalDailyBudget,
          totalCallsUsed,
          totalCallsRemaining: Math.max(0, env.geminiTotalDailyBudget - totalCallsUsed),
          askCallsUsed: doc.askCallsUsed ?? 0,
          moderationCallsUsed: doc.moderationCallsUsed ?? 0,
          commentaryFallbackCalls: doc.commentaryFallbackCalls ?? 0,
          totalBatchGeminiLines: doc.geminiLinesGenerated,
          totalBatchFallbackLines: doc.fallbackLinesGenerated,
          lastBatchError: sanitizeAiStatusMessage(doc.lastError),
          cooldown,
          persistedInMongo: true
        };
      }
    } catch {
      // Fall through to non-persistent indicator
    }
  }
  return {
    ...sync,
    nextResetAt,
    totalDailyBudget: env.geminiTotalDailyBudget,
    lastBatchError: sanitizeAiStatusMessage(sync.lastBatchError),
    cooldown,
    persistedInMongo: false
  };
}

export function getBatchQuotaStatus() {
  rolloverQuotaIfNewDay();
  const env = getEnv();
  const budget = Math.min(env.geminiCommentaryDailyBudget, env.geminiTotalDailyBudget);
  return {
    quotaDate: quotaState.quotaDate,
    quotaTimezone: GEMINI_QUOTA_TIMEZONE,
    utcDate: quotaState.quotaDate,
    batchSize: env.geminiCommentaryBatchSize,
    refillAt: env.geminiCommentaryBatchRefillAt,
    dailyBudget: budget,
    totalDailyBudget: env.geminiTotalDailyBudget,
    dailyCallsUsed: quotaState.dailyCallsUsed,
    dailyCallsRemaining: Math.max(0, budget - quotaState.dailyCallsUsed),
    reservedForChatAndAsk: Math.max(0, env.geminiTotalDailyBudget - budget),
    totalBatchGeminiLines: quotaState.totalBatchGeminiLines,
    totalBatchFallbackLines: quotaState.totalBatchFallbackLines,
    lastBatchAt: quotaState.lastBatchAt,
    lastBatchError: quotaState.lastBatchError
  };
}

function getClient(): GoogleGenAI | null {
  const env = getEnv();
  if (!env.geminiApiKey || env.geminiApiKey.includes('your-gemini-api-key')) {
    return null;
  }
  if (!cachedClient || cachedClient.key !== env.geminiApiKey) {
    cachedClient = {
      key: env.geminiApiKey,
      // Intentionally omit httpOptions.retryOptions: in @google/genai v1.52.0 (apiCall),
      // omitting retryOptions executes fetch() directly with 0 SDK retries AND preserves
      // the full HTTP 429 JSON error body (RESOURCE_EXHAUSTED, GenerateRequestsPerDay, RetryInfo).
      // Passing retryOptions wraps fetch() in pRetry which strips the error body & status code.
      client: new GoogleGenAI({ apiKey: env.geminiApiKey })
    };
  }
  return cachedClient.client;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

function isRetryable(err: unknown): boolean {
  return parseGeminiErrorDetails(err).retryableImmediately;
}

/**
 * Validates ONE generated commentary line strictly against its OWN delivery data.
 * Rejects empty lines, invented shot/fielding terms, missing player names, or invented numbers.
 */
export function validateSingleBatchLine(
  commentary: string,
  delivery: BatchDeliveryInput['delivery']
): { valid: boolean; cleaned: string; reason: string | null } {
  const cleaned = sanitizeSingleBallCommentary(commentary);
  if (!cleaned) {
    return { valid: false, cleaned: '', reason: 'Empty commentary' };
  }
  if (containsInventedShotDetails(cleaned)) {
    return { valid: false, cleaned, reason: 'Contains invented shot or fielding details' };
  }

  const lower = cleaned.toLowerCase();
  if (!lower.includes(delivery.bowler.toLowerCase())) {
    return { valid: false, cleaned, reason: `Missing bowler name '${delivery.bowler}'` };
  }
  if (!lower.includes(delivery.striker.toLowerCase())) {
    return { valid: false, cleaned, reason: `Missing striker name '${delivery.striker}'` };
  }

  // Every numeric token mentioned in the commentary must belong strictly to this delivery's facts
  const allowedNumbers = new Set<string>([
    '0',
    '1',
    String(delivery.runsBat),
    String(delivery.extraRuns),
    String(delivery.totalRuns),
    String(delivery.inningsRuns),
    String(delivery.inningsWickets),
    delivery.oversDisplay
  ]);
  for (const part of delivery.oversDisplay.split('.')) {
    allowedNumbers.add(part);
  }

  const mentionedNumbers = cleaned.match(/\d+(?:\.\d+)?/g) ?? [];
  for (const token of mentionedNumbers) {
    const normalized = String(Number(token));
    if (!allowedNumbers.has(token) && !allowedNumbers.has(normalized)) {
      return {
        valid: false,
        cleaned,
        reason: `Contains unsupported number '${token}' not in delivery data`
      };
    }
  }

  // If delivery is NOT a wicket, commentary must not claim a wicket fell
  if (!delivery.isWicket && /\b(wicket|bowled out|dismissed|caught out|lbw)\b/i.test(cleaned)) {
    return { valid: false, cleaned, reason: 'Claimed a wicket on a non-wicket delivery' };
  }

  return { valid: true, cleaned, reason: null };
}

function buildAllFallbacks(
  items: BatchDeliveryInput[],
  reason: string,
  model: string,
  latencyMs: number,
  apiCallsMade: number
): BatchGenerationSummary {
  const results: BatchCommentaryItemResult[] = items.map((item) => ({
    draftId: item.draftId,
    commentary: buildFactualFallbackCommentary(item.delivery),
    source: 'fallback',
    model,
    errorMessage: reason
  }));
  quotaState.totalBatchFallbackLines += results.length;
  quotaState.lastBatchAt = new Date().toISOString();
  quotaState.lastBatchError = reason;

  return {
    results,
    geminiSuccessCount: 0,
    fallbackCount: results.length,
    missingCount: items.length,
    duplicateCount: 0,
    invalidIdCount: 0,
    rejectedValidationCount: 0,
    apiCallsMade,
    latencyMs,
    promptTokens: null,
    outputTokens: null,
    finishReason: null,
    batchError: reason
  };
}

/**
 * Generates grounded one-line commentary for a batch of up to 120 deliveries
 * using a single structured JSON Gemini request, preserving free-tier RPD budget.
 */
export async function generateBatchCommentary(
  items: BatchDeliveryInput[]
): Promise<BatchGenerationSummary> {
  if (items.length === 0) {
    return {
      results: [],
      geminiSuccessCount: 0,
      fallbackCount: 0,
      missingCount: 0,
      duplicateCount: 0,
      invalidIdCount: 0,
      rejectedValidationCount: 0,
      apiCallsMade: 0,
      latencyMs: 0,
      promptTokens: null,
      outputTokens: null,
      finishReason: null,
      batchError: null
    };
  }

  const env = getEnv();
  const start = Date.now();
  rolloverQuotaIfNewDay();

  if (!env.geminiCommentaryEnabled) {
    return buildAllFallbacks(items, 'Commentary disabled', 'factual-fallback', 0, 0);
  }

  if (!testBatchAdapter && !getClient()) {
    return buildAllFallbacks(items, 'GEMINI_API_KEY not configured', 'factual-fallback', 0, 0);
  }

  const persistentCooldown = await getGeminiCooldownStatus();
  if (persistentCooldown.inCooldown) {
    const msg =
      persistentCooldown.reason === 'daily_exhausted'
        ? 'Gemini daily free-tier quota exhausted (waiting for Pacific Time midnight reset).'
        : `Gemini short-term rate limit cooldown active (${persistentCooldown.retryAfterSeconds}s remaining).`;
    return buildAllFallbacks(items, msg, 'factual-fallback', 0, 0);
  }

  // Use compact numeric string IDs ("1".."120") inside the Gemini prompt/output
  // to eliminate ~5,000+ wasted UUID tokens per batch and prevent output truncation.
  const compactToDraftId = new Map<string, string>();
  const payload = items.map((item, idx) => {
    const compactId = String(idx + 1);
    compactToDraftId.set(compactId, item.draftId);
    return {
      id: compactId,
      overs: item.delivery.oversDisplay,
      bowler: item.delivery.bowler,
      striker: item.delivery.striker,
      extraType: item.delivery.extraType,
      extraRuns: item.delivery.extraRuns,
      runsBat: item.delivery.runsBat,
      totalRuns: item.delivery.totalRuns,
      isWicket: item.delivery.isWicket,
      wicketType: item.delivery.wicketType,
      score: `${item.delivery.inningsRuns}/${item.delivery.inningsWickets}`
    };
  });

  const systemInstruction = [
    'You are a concise cricket scoreboard narrator.',
    'For EVERY delivery object in the input JSON array, produce EXACTLY ONE short factual commentary sentence (under 14 words) describing ONLY that single delivery.',
    'CRITICAL GROUNDING RULES:',
    '- Return a compact JSON array of objects: [{"id":"...","commentary":"..."}].',
    '- Include EVERY input id EXACTLY ONCE with no missing or extra ids.',
    '- Always include BOTH the exact bowler name and striker name.',
    '- Use ONLY facts explicitly in that delivery object (bowler, striker, outcome, extraType, wicketType, score).',
    '- NEVER invent shot names (no cover drive, pull shot, yorker, bouncer, sweep), field positions (no long-on, midwicket, slips), speeds, crowd reactions, or extra statistics.'
  ].join('\n');

  const prompt = `Deliveries: ${JSON.stringify(payload)}`;
  const maxRetries = Math.max(0, Math.min(2, env.geminiMaxRetries));

  let apiCallsMade = 0;
  let lastErr: unknown = null;
  let blockedReason: string | null = null;
  let rawText = '';
  let promptTokens: number | null = null;
  let outputTokens: number | null = null;
  let finishReason: string | null = null;

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    // Atomically reserve 1 call against the persistent daily budget BEFORE calling Gemini
    // (ensures failed attempts and retries are counted faithfully, and honors persistent cooldown!)
    const reservation = await reserveDailyBudgetCall(env.geminiCommentaryDailyBudget);
    if (!reservation.allowed) {
      blockedReason = reservation.reason ?? 'Gemini commentary call blocked by quota guard.';
      break;
    }

    try {
      apiCallsMade += 1;

      if (testBatchAdapter) {
        const res = await withTimeout(
          testBatchAdapter.generateBatch({
            systemInstruction,
            prompt,
            model: env.geminiModel,
            maxOutputTokens: 8192
          }),
          env.geminiBatchTimeoutMs,
          'Batch AI test adapter'
        );
        rawText = res.rawText;
        promptTokens = res.promptTokens ?? null;
        outputTokens = res.outputTokens ?? null;
        finishReason = res.finishReason ?? 'STOP';
      } else {
        const client = getClient()!;
        const response = await withTimeout(
          client.models.generateContent({
            model: env.geminiModel,
            contents: prompt,
            config: {
              systemInstruction,
              temperature: 0.1,
              maxOutputTokens: 16384,
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    id: { type: Type.STRING },
                    commentary: { type: Type.STRING }
                  },
                  required: ['id', 'commentary']
                }
              }
            }
          }),
          env.geminiBatchTimeoutMs,
          'Gemini batch API'
        );
        rawText = (response.text ?? '').trim();
        promptTokens = response.usageMetadata?.promptTokenCount ?? null;
        outputTokens = response.usageMetadata?.candidatesTokenCount ?? null;
        finishReason = response.candidates?.[0]?.finishReason ?? null;
      }

      if (!rawText) throw new Error('Gemini returned empty batch response');
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      await recordGeminiProviderError(err);
      if (attempt <= maxRetries && isRetryable(err)) {
        await new Promise((r) => setTimeout(r, 800 * Math.pow(2, attempt - 1)));
        continue;
      }
      break;
    }
  }

  if (blockedReason) {
    console.warn(`[BatchCommentary] Batch of ${items.length} blocked by local quota guard: ${blockedReason}`);
    return buildAllFallbacks(items, blockedReason, env.geminiModel, Date.now() - start, apiCallsMade);
  }

  if (lastErr) {
    const errMsg = parseGeminiErrorDetails(lastErr).sanitizedMessage;
    console.warn(`[BatchCommentary] Batch of ${items.length} fell back after ${apiCallsMade} call(s): ${errMsg}`);
    await persistBatchLineStats(0, items.length, errMsg);
    return buildAllFallbacks(items, errMsg, env.geminiModel, Date.now() - start, apiCallsMade);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    const errMsg = `Malformed batch JSON: ${err instanceof Error ? err.message : String(err)}`;
    console.warn(`[BatchCommentary] ${errMsg}`);
    await persistBatchLineStats(0, items.length, errMsg);
    return buildAllFallbacks(items, errMsg, env.geminiModel, Date.now() - start, apiCallsMade);
  }

  if (!Array.isArray(parsed)) {
    const errMsg = 'Batch response was not a JSON array';
    console.warn(`[BatchCommentary] ${errMsg}`);
    await persistBatchLineStats(0, items.length, errMsg);
    return buildAllFallbacks(items, errMsg, env.geminiModel, Date.now() - start, apiCallsMade);
  }

  const inputById = new Map(items.map((item) => [item.draftId, item]));
  const acceptedById = new Map<string, BatchCommentaryItemResult>();
  const seenIds = new Set<string>();
  let duplicateCount = 0;
  let invalidIdCount = 0;
  let rejectedValidationCount = 0;

  for (const row of parsed) {
    const rawRowId = typeof row?.id === 'string' ? row.id : '';
    const mappedDraftId = compactToDraftId.get(rawRowId) ?? rawRowId;
    const rowText = typeof row?.commentary === 'string' ? row.commentary : '';
    const input = inputById.get(mappedDraftId);

    if (!input) {
      invalidIdCount += 1;
      continue;
    }
    if (seenIds.has(mappedDraftId)) {
      duplicateCount += 1;
      continue;
    }
    seenIds.add(mappedDraftId);

    const check = validateSingleBatchLine(rowText, input.delivery);
    if (!check.valid) {
      rejectedValidationCount += 1;
      acceptedById.set(mappedDraftId, {
        draftId: mappedDraftId,
        commentary: buildFactualFallbackCommentary(input.delivery),
        source: 'fallback',
        model: env.geminiModel,
        errorMessage: `Validation rejected: ${check.reason}`
      });
    } else {
      acceptedById.set(mappedDraftId, {
        draftId: mappedDraftId,
        commentary: check.cleaned,
        source: 'gemini',
        model: env.geminiModel,
        errorMessage: null
      });
    }
  }

  // Guarantee exact 1:1 output; fill any missing IDs with honest factual fallback
  let missingCount = 0;
  const results: BatchCommentaryItemResult[] = [];
  for (const item of items) {
    const existing = acceptedById.get(item.draftId);
    if (existing) {
      results.push(existing);
    } else {
      missingCount += 1;
      results.push({
        draftId: item.draftId,
        commentary: buildFactualFallbackCommentary(item.delivery),
        source: 'fallback',
        model: env.geminiModel,
        errorMessage: 'Missing from Gemini batch output'
      });
    }
  }

  const geminiSuccessCount = results.filter((r) => r.source === 'gemini').length;
  const fallbackCount = results.length - geminiSuccessCount;
  quotaState.totalBatchGeminiLines += geminiSuccessCount;
  quotaState.totalBatchFallbackLines += fallbackCount;
  quotaState.lastBatchAt = new Date().toISOString();
  // Clear previous transient error & persistent cooldown ONLY after a genuinely successful Gemini batch
  if (geminiSuccessCount > 0) {
    quotaState.lastBatchError = null;
    await clearGeminiCooldownOnSuccess();
  }
  await persistBatchLineStats(geminiSuccessCount, fallbackCount, quotaState.lastBatchError);

  return {
    results,
    geminiSuccessCount,
    fallbackCount,
    missingCount,
    duplicateCount,
    invalidIdCount,
    rejectedValidationCount,
    apiCallsMade,
    latencyMs: Date.now() - start,
    promptTokens,
    outputTokens,
    finishReason,
    batchError: null
  };
}
