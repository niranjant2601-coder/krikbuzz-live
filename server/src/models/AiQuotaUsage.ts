import mongoose, { Schema } from 'mongoose';

/**
 * Persistent daily Gemini API quota accounting across server restarts.
 * Document _id format: `gemini:pt:YYYY-MM-DD` (America/Los_Angeles Pacific Time,
 * matching Google's official Gemini API RPD reset schedule).
 * Legacy `commentary:YYYY-MM-DD` (UTC) documents are never deleted or reset;
 * they are read-only migrated via `$setOnInsert` when first creating the
 * corresponding Pacific-date record.
 */
export interface AiQuotaUsageDocument {
  _id: string;
  utcDate: string;
  quotaDate?: string;
  quotaTimezone?: string;
  migratedFrom?: string[];
  callsUsed: number;
  askCallsUsed: number;
  moderationCallsUsed: number;
  commentaryFallbackCalls: number;
  geminiLinesGenerated: number;
  fallbackLinesGenerated: number;
  cooldownUntil: Date | null;
  dailyExhaustedUntil: Date | null;
  cooldownReason: 'rate_limit' | 'daily_exhausted' | null;
  lastCallAt: Date | null;
  lastError: string | null;
}

const aiQuotaUsageSchema = new Schema<AiQuotaUsageDocument>(
  {
    _id: { type: String, required: true },
    utcDate: { type: String, required: true },
    quotaDate: { type: String, default: undefined },
    quotaTimezone: { type: String, default: 'America/Los_Angeles' },
    migratedFrom: { type: [String], default: [] },
    callsUsed: { type: Number, required: true, default: 0 },
    askCallsUsed: { type: Number, required: true, default: 0 },
    moderationCallsUsed: { type: Number, required: true, default: 0 },
    commentaryFallbackCalls: { type: Number, required: true, default: 0 },
    geminiLinesGenerated: { type: Number, required: true, default: 0 },
    fallbackLinesGenerated: { type: Number, required: true, default: 0 },
    cooldownUntil: { type: Date, default: null },
    dailyExhaustedUntil: { type: Date, default: null },
    cooldownReason: { type: String, enum: ['rate_limit', 'daily_exhausted', null], default: null },
    lastCallAt: { type: Date, default: null },
    lastError: { type: String, default: null }
  },
  { versionKey: false }
);

export const AiQuotaUsageModel = mongoose.model<AiQuotaUsageDocument>(
  'AiQuotaUsage',
  aiQuotaUsageSchema
);
