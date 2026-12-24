import mongoose, { Schema, type Document } from 'mongoose';
import type { PredictionBucket } from '@krikbuzz/shared';

export interface PredictionDocument extends Document {
  matchId: string;
  matchCycleId: string;
  userId: mongoose.Types.ObjectId;
  userName: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  status: 'pending' | 'resolved';
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  pointsAwarded: number | null;
  createdAt: Date;
  resolvedAt: Date | null;
}

const predictionSchema = new Schema<PredictionDocument>(
  {
    matchId: { type: String, required: true, index: true },
    matchCycleId: { type: String, required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    userName: { type: String, required: true },
    innings: { type: Number, enum: [1, 2], required: true },
    over: { type: Number, required: true, min: 1 },
    bucket: { type: String, enum: ['0-5', '6-10', '11+'], required: true },
    status: { type: String, enum: ['pending', 'resolved'], default: 'pending', required: true },
    actualRuns: { type: Number, default: null },
    actualBucket: { type: String, enum: ['0-5', '6-10', '11+', null], default: null },
    pointsAwarded: { type: Number, default: null },
    resolvedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

// Enforces: one prediction per fan per over per innings per match cycle (prevents race conditions!)
predictionSchema.index(
  { matchId: 1, matchCycleId: 1, userId: 1, innings: 1, over: 1 },
  { unique: true }
);
predictionSchema.index({ matchId: 1, matchCycleId: 1, innings: 1, over: 1, status: 1 });

export const PredictionModel = mongoose.model<PredictionDocument>('Prediction', predictionSchema);
