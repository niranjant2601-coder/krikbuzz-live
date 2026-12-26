import mongoose from 'mongoose';
import type { ExternalQuotaInfo } from '@krikbuzz/shared';
import { ExternalApiQuotaModel } from '../models/ExternalApiQuota.js';

interface CacheEntry<T> {
  value: T;
  cachedAt: number;
  expiresAt: number;
  permanent?: boolean;
}

interface MemoryQuotaState {
  utcDate: string;
  callsUsed: number;
  providerHitsToday: number | null;
  providerHitsLimit: number | null;
  cooldownUntil: number;
  lastError: string | null;
}

export type QuotaCheckResult = {
  allowed: boolean;
  reason?: 'quota_exhausted' | 'cooldown' | 'quota_unavailable';
  retryAfterSeconds?: number;
};

/**
 * Returns YYYY-MM-DD in UTC so daily quota matches CricketData.org's UTC reset schedule
 * instead of resetting incorrectly at local midnight.
 */
export function getUtcDateKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Persistent daily quota manager backed by MongoDB (ExternalApiQuota collection)
 * with atomic pre-call reservation, provider-reported usage reconciliation,
 * Retry-After cooldown persistence, and safe in-memory fallback if DB is offline.
 * Completely independent of Gemini AiQuotaUsage.
 */
export class ProviderQuotaManager {
  private memory: MemoryQuotaState = {
    utcDate: getUtcDateKey(),
    callsUsed: 0,
    providerHitsToday: null,
    providerHitsLimit: null,
    cooldownUntil: 0,
    lastError: null
  };

  private isDbConnected(): boolean {
    return mongoose.connection.readyState === 1;
  }

  private getDocId(provider: string, utcDate: string): string {
    return `${provider}:${utcDate}`;
  }

  private rolloverMemoryIfNeeded(utcDate: string): void {
    if (this.memory.utcDate !== utcDate) {
      this.memory = {
        utcDate,
        callsUsed: 0,
        providerHitsToday: null,
        providerHitsLimit: null,
        cooldownUntil: 0,
        lastError: null
      };
    }
  }

  private async ensureDoc(provider: string, utcDate: string): Promise<string> {
    const _id = this.getDocId(provider, utcDate);
    try {
      await ExternalApiQuotaModel.updateOne(
        { _id },
        {
          $setOnInsert: {
            _id,
            provider,
            utcDate,
            callsUsed: 0,
            callsReserved: 0,
            providerHitsToday: null,
            providerHitsLimit: null,
            cooldownUntil: null,
            lastCallAt: null,
            lastError: null
          }
        },
        { upsert: true }
      );
    } catch (err: any) {
      // Ignore benign duplicate-key race from simultaneous upserts on same _id
      if (err?.code !== 11000) throw err;
    }
    return _id;
  }

  private evaluateDoc(
    doc: {
      callsUsed: number;
      providerHitsToday: number | null;
      cooldownUntil: Date | number | null;
    },
    dailyBudget: number,
    nowMs: number
  ): QuotaCheckResult {
    const cooldownMs =
      doc.cooldownUntil instanceof Date
        ? doc.cooldownUntil.getTime()
        : typeof doc.cooldownUntil === 'number'
          ? doc.cooldownUntil
          : 0;
    if (cooldownMs > nowMs) {
      return {
        allowed: false,
        reason: 'cooldown',
        retryAfterSeconds: Math.ceil((cooldownMs - nowMs) / 1000)
      };
    }
    const effectiveUsed = Math.max(doc.callsUsed, doc.providerHitsToday ?? 0);
    if (effectiveUsed >= dailyBudget) {
      return { allowed: false, reason: 'quota_exhausted' };
    }
    return { allowed: true };
  }

  /** Read-only check used before starting an operation or showing cached stale state. */
  async canCall(provider: string, dailyBudget: number): Promise<QuotaCheckResult> {
    const now = new Date();
    const utcDate = getUtcDateKey(now);
    this.rolloverMemoryIfNeeded(utcDate);

    if (!this.isDbConnected()) {
      // Fail closed: never bypass the persistent daily budget when MongoDB is disconnected
      return { allowed: false, reason: 'quota_unavailable' };
    }
    try {
      const doc = await ExternalApiQuotaModel.findById(this.getDocId(provider, utcDate)).lean();
      if (!doc) return { allowed: true };
      return this.evaluateDoc(doc, dailyBudget, now.getTime());
    } catch {
      return { allowed: false, reason: 'quota_unavailable' };
    }
  }

  /**
   * Atomically reserves 1 upstream HTTP request BEFORE sending fetch().
   * Fails closed if MongoDB is unavailable so disconnects cannot silently reset
   * or bypass the persistent daily budget.
   * Reserved hits are intentionally NOT refunded on errors/timeouts/retries.
   */
  async reserveCall(provider: string, dailyBudget: number): Promise<QuotaCheckResult> {
    const now = new Date();
    const utcDate = getUtcDateKey(now);
    this.rolloverMemoryIfNeeded(utcDate);

    if (!this.isDbConnected()) {
      return { allowed: false, reason: 'quota_unavailable' };
    }

    try {
      const _id = await this.ensureDoc(provider, utcDate);
      const reserved = await ExternalApiQuotaModel.findOneAndUpdate(
        {
          _id,
          callsUsed: { $lt: dailyBudget },
          $and: [
            { $or: [{ cooldownUntil: null }, { cooldownUntil: { $lte: now } }] },
            { $or: [{ providerHitsToday: null }, { providerHitsToday: { $lt: dailyBudget } }] }
          ]
        },
        {
          $inc: { callsUsed: 1, callsReserved: 1 },
          $set: { lastCallAt: now }
        },
        { new: true }
      ).lean();

      if (reserved) {
        this.memory.callsUsed = reserved.callsUsed;
        this.memory.providerHitsToday = reserved.providerHitsToday;
        this.memory.providerHitsLimit = reserved.providerHitsLimit;
        return { allowed: true };
      }

      const current = await ExternalApiQuotaModel.findById(_id).lean();
      if (!current) return { allowed: false, reason: 'quota_unavailable' };
      return this.evaluateDoc(current, dailyBudget, now.getTime());
    } catch {
      return { allowed: false, reason: 'quota_unavailable' };
    }
  }

  /**
   * Reconciles provider-reported usage (e.g. CricketData.org `body.info.hitsToday`).
   * Uses $max so usage never moves backward if responses arrive out of order.
   */
  async reconcileProviderUsage(
    provider: string,
    hitsToday: number | null,
    hitsLimit: number | null
  ): Promise<void> {
    const validToday = typeof hitsToday === 'number' && Number.isFinite(hitsToday) && hitsToday >= 0
      ? Math.floor(hitsToday)
      : null;
    const validLimit = typeof hitsLimit === 'number' && Number.isFinite(hitsLimit) && hitsLimit > 0
      ? Math.floor(hitsLimit)
      : null;

    if (validToday === null && validLimit === null) return;

    const utcDate = getUtcDateKey();
    this.rolloverMemoryIfNeeded(utcDate);
    if (validToday !== null) {
      this.memory.providerHitsToday = Math.max(this.memory.providerHitsToday ?? 0, validToday);
    }
    if (validLimit !== null) {
      this.memory.providerHitsLimit = validLimit;
    }

    if (!this.isDbConnected()) return;
    try {
      const _id = await this.ensureDoc(provider, utcDate);
      const update: Record<string, any> = {};
      if (validToday !== null) {
        update.$max = { providerHitsToday: validToday };
      }
      if (validLimit !== null) {
        update.$set = { providerHitsLimit: validLimit };
      }
      await ExternalApiQuotaModel.updateOne({ _id }, update);
    } catch {
      // Never break response path on telemetry write failure
    }
  }

  async applyCooldown(provider: string, retryAfterSeconds: number): Promise<void> {
    const bounded = Math.min(3600, Math.max(10, Math.ceil(retryAfterSeconds)));
    const until = new Date(Date.now() + bounded * 1000);
    const utcDate = getUtcDateKey();
    this.rolloverMemoryIfNeeded(utcDate);
    this.memory.cooldownUntil = Math.max(this.memory.cooldownUntil, until.getTime());

    if (!this.isDbConnected()) return;
    try {
      const _id = await this.ensureDoc(provider, utcDate);
      await ExternalApiQuotaModel.updateOne({ _id }, { $max: { cooldownUntil: until } });
    } catch {
      // Memory cooldown still active
    }
  }

  async recordError(provider: string, message: string): Promise<void> {
    const safeMsg = message.slice(0, 200);
    const utcDate = getUtcDateKey();
    this.rolloverMemoryIfNeeded(utcDate);
    this.memory.lastError = safeMsg;

    if (!this.isDbConnected()) return;
    try {
      const _id = await this.ensureDoc(provider, utcDate);
      await ExternalApiQuotaModel.updateOne({ _id }, { $set: { lastError: safeMsg } });
    } catch {
      // Ignore secondary logging error
    }
  }

  async getQuotaInfo(provider: string, dailyBudget: number, cacheTtlMs: number): Promise<ExternalQuotaInfo> {
    const utcDate = getUtcDateKey();
    this.rolloverMemoryIfNeeded(utcDate);

    if (this.isDbConnected()) {
      try {
        const doc = await ExternalApiQuotaModel.findById(this.getDocId(provider, utcDate)).lean();
        const callsUsed = doc?.callsUsed ?? 0;
        const providerHitsToday = doc?.providerHitsToday ?? null;
        const effectiveUsed = Math.max(callsUsed, providerHitsToday ?? 0);
        return {
          dailyBudget,
          callsUsed,
          callsRemaining: Math.max(0, dailyBudget - effectiveUsed),
          cacheTtlMs,
          utcDate,
          providerHitsToday,
          providerHitsLimit: doc?.providerHitsLimit ?? null,
          persistent: true
        };
      } catch {
        // Fall through to in-memory snapshot
      }
    }

    const effectiveUsed = Math.max(this.memory.callsUsed, this.memory.providerHitsToday ?? 0);
    return {
      dailyBudget,
      callsUsed: this.memory.callsUsed,
      callsRemaining: Math.max(0, dailyBudget - effectiveUsed),
      cacheTtlMs,
      utcDate,
      providerHitsToday: this.memory.providerHitsToday,
      providerHitsLimit: this.memory.providerHitsLimit,
      persistent: false
    };
  }

  resetMemoryForTest(): void {
    this.memory = {
      utcDate: getUtcDateKey(),
      callsUsed: 0,
      providerHitsToday: null,
      providerHitsLimit: null,
      cooldownUntil: 0,
      lastError: null
    };
  }
}

export class CricketDataCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private readonly inFlight = new Map<string, Promise<T>>();

  getFresh(key: string): CacheEntry<T> | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.permanent || Date.now() < entry.expiresAt) return entry;
    return null;
  }

  getStale(key: string): CacheEntry<T> | null {
    return this.entries.get(key) ?? null;
  }

  set(key: string, value: T, ttlMs: number, permanent = false): void {
    const now = Date.now();
    this.entries.set(key, {
      value,
      cachedAt: now,
      expiresAt: now + ttlMs,
      permanent
    });
  }

  async singleflight(key: string, loader: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const promise = loader().finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  clear(): void {
    this.entries.clear();
    this.inFlight.clear();
  }
}
