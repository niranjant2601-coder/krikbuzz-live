import mongoose, { Schema } from 'mongoose';

export interface AiCommentaryDocument {
  matchId: string;
  matchCycleId: string;
  seq: number;
  commentary: string;
  source: 'gemini' | 'fallback';
  model: string;
  attempts: number;
  latencyMs: number;
  errorMessage: string | null;
  createdAt: Date;
}

const aiCommentarySchema = new Schema<AiCommentaryDocument>(
  {
    matchId: { type: String, required: true, index: true },
    matchCycleId: { type: String, required: true },
    seq: { type: Number, required: true },
    commentary: { type: String, required: true },
    source: { type: String, enum: ['gemini', 'fallback'], required: true },
    model: { type: String, required: true },
    attempts: { type: Number, required: true, default: 1 },
    latencyMs: { type: Number, required: true, default: 0 },
    errorMessage: { type: String, default: null }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

aiCommentarySchema.index({ matchId: 1, seq: 1 }, { unique: true });

export const AiCommentaryModel = mongoose.model<AiCommentaryDocument>('AiCommentary', aiCommentarySchema);
