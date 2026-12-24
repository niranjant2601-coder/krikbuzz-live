import mongoose, { Schema, type Document } from 'mongoose';
import type { TeamInfo } from '@krikbuzz/shared';

export interface MatchCycleDocument extends Document {
  matchCycleId: string;
  matchId: string;
  cycleNumber: number;
  status: 'live' | 'innings_break' | 'completed';
  teams: [TeamInfo, TeamInfo];
  target: number | null;
  resultText: string | null;
  startedAt: Date;
  endedAt: Date | null;
}

const teamInfoSchema = new Schema<TeamInfo>(
  {
    id: { type: String, required: true },
    name: { type: String, required: true },
    shortName: { type: String, required: true },
    primaryColor: { type: String, required: true },
    accentColor: { type: String, required: true }
  },
  { _id: false }
);

const matchCycleSchema = new Schema<MatchCycleDocument>(
  {
    matchCycleId: { type: String, required: true, unique: true, index: true },
    matchId: { type: String, required: true, index: true },
    cycleNumber: { type: Number, required: true },
    status: { type: String, enum: ['live', 'innings_break', 'completed'], required: true, default: 'live' },
    teams: { type: [teamInfoSchema], required: true },
    target: { type: Number, default: null },
    resultText: { type: String, default: null },
    startedAt: { type: Date, default: Date.now },
    endedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

matchCycleSchema.index({ matchId: 1, cycleNumber: -1 });

export const MatchCycleModel = mongoose.model<MatchCycleDocument>('MatchCycle', matchCycleSchema);
