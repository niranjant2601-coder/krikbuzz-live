import mongoose, { Schema, type Document } from 'mongoose';
import type { ExtraType, WicketType } from '@krikbuzz/shared';

export interface DeliveryDocument extends Document {
  matchId: string;
  matchCycleId: string;
  seq: number;
  innings: 1 | 2;
  over: number;
  overNumber: number;
  ballInOver: number;
  oversDisplay: string;
  legalBall: boolean;
  extraType: ExtraType;
  extraRuns: number;
  runsBat: number;
  totalRuns: number;
  isBoundaryFour: boolean;
  isBoundarySix: boolean;
  isWicket: boolean;
  wicketType: WicketType;
  dismissedPlayer?: string;
  battingTeam: string;
  bowlingTeam: string;
  striker: string;
  nonStriker: string;
  bowler: string;
  inningsRuns: number;
  inningsWickets: number;
  inningsLegalBalls: number;
  runRate: number;
  requiredRunRate: number | null;
  target: number | null;
  commentary: string | null;
  commentarySource: 'gemini' | 'fallback' | 'pending';
  eventLabel: string;
  matchStatus: 'live' | 'innings_break' | 'completed';
  resultText: string | null;
  timestamp: Date;
  serverTimestamp: number;
}

const deliverySchema = new Schema<DeliveryDocument>(
  {
    matchId: { type: String, required: true, index: true },
    matchCycleId: { type: String, required: true, index: true },
    seq: { type: Number, required: true },
    innings: { type: Number, enum: [1, 2], required: true },
    over: { type: Number, required: true },
    overNumber: { type: Number, required: true },
    ballInOver: { type: Number, required: true },
    oversDisplay: { type: String, required: true },
    legalBall: { type: Boolean, required: true },
    extraType: { type: String, enum: ['none', 'wide', 'noball'], required: true },
    extraRuns: { type: Number, required: true },
    runsBat: { type: Number, required: true },
    totalRuns: { type: Number, required: true },
    isBoundaryFour: { type: Boolean, required: true, default: false },
    isBoundarySix: { type: Boolean, required: true, default: false },
    isWicket: { type: Boolean, required: true, default: false },
    wicketType: { type: String, enum: ['bowled', 'caught', 'lbw', 'runout', 'stumped', null], default: null },
    dismissedPlayer: { type: String },
    battingTeam: { type: String, required: true },
    bowlingTeam: { type: String, required: true },
    striker: { type: String, required: true },
    nonStriker: { type: String, required: true },
    bowler: { type: String, required: true },
    inningsRuns: { type: Number, required: true },
    inningsWickets: { type: Number, required: true },
    inningsLegalBalls: { type: Number, required: true },
    runRate: { type: Number, required: true },
    requiredRunRate: { type: Number, default: null },
    target: { type: Number, default: null },
    commentary: { type: String, default: null },
    commentarySource: { type: String, enum: ['gemini', 'fallback', 'pending'], default: 'pending' },
    eventLabel: { type: String, required: true },
    matchStatus: { type: String, enum: ['live', 'innings_break', 'completed'], required: true },
    resultText: { type: String, default: null },
    timestamp: { type: Date, default: Date.now },
    serverTimestamp: { type: Number, required: true }
  },
  { timestamps: false }
);

deliverySchema.index({ matchId: 1, seq: 1 }, { unique: true });
deliverySchema.index({ matchId: 1, matchCycleId: 1, seq: 1 });
deliverySchema.index({ matchId: 1, matchCycleId: 1, innings: 1, overNumber: 1 });

export const DeliveryModel = mongoose.model<DeliveryDocument>('Delivery', deliverySchema);
