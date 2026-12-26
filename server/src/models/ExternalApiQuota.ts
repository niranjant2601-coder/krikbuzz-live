import mongoose, { Schema } from 'mongoose';

/**
 * Persistent daily external cricket API quota accounting across server restarts.
 * Document _id format: `<provider>:YYYY-MM-DD` (UTC date — matches CricketData.org reset).
 * Independent of Gemini AiQuotaUsage.
 */
export interface ExternalApiQuotaDocument {
  _id: string;
  provider: string;
  utcDate: string;
  callsUsed: number;
  callsReserved: number;
  providerHitsToday: number | null;
  providerHitsLimit: number | null;
  cooldownUntil: Date | null;
  lastCallAt: Date | null;
  lastError: string | null;
}

const externalApiQuotaSchema = new Schema<ExternalApiQuotaDocument>(
  {
    _id: { type: String, required: true },
    provider: { type: String, required: true },
    utcDate: { type: String, required: true },
    callsUsed: { type: Number, required: true, default: 0 },
    callsReserved: { type: Number, required: true, default: 0 },
    providerHitsToday: { type: Number, default: null },
    providerHitsLimit: { type: Number, default: null },
    cooldownUntil: { type: Date, default: null },
    lastCallAt: { type: Date, default: null },
    lastError: { type: String, default: null }
  },
  { versionKey: false }
);

export const ExternalApiQuotaModel = mongoose.model<ExternalApiQuotaDocument>(
  'ExternalApiQuota',
  externalApiQuotaSchema
);
