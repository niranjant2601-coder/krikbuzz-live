import mongoose, { Schema } from 'mongoose';

/**
 * Persistent daily Gemini API quota accounting across server restarts.
 * Document _id format: `commentary:YYYY-MM-DD` (UTC date).
 */
export interface AiQuotaUsageDocument {
  _id: string;
  utcDate: string;
  callsUsed: number;
  geminiLinesGenerated: number;
  fallbackLinesGenerated: number;
  lastCallAt: Date | null;
  lastError: string | null;
}

const aiQuotaUsageSchema = new Schema<AiQuotaUsageDocument>(
  {
    _id: { type: String, required: true },
    utcDate: { type: String, required: true },
    callsUsed: { type: Number, required: true, default: 0 },
    geminiLinesGenerated: { type: Number, required: true, default: 0 },
    fallbackLinesGenerated: { type: Number, required: true, default: 0 },
    lastCallAt: { type: Date, default: null },
    lastError: { type: String, default: null }
  },
  { versionKey: false }
);

export const AiQuotaUsageModel = mongoose.model<AiQuotaUsageDocument>(
  'AiQuotaUsage',
  aiQuotaUsageSchema
);
