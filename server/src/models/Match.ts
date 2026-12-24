import mongoose, { Schema, type Document } from 'mongoose';
import type { BatterStats, BowlerStats, InningsSnapshot, TeamInfo } from '@krikbuzz/shared';

export interface MatchDocument extends Document {
  matchId: string;
  title: string;
  format: string;
  venue: string;
  oversPerInnings: number;
  currentCycleId: string;
  cycleNumber: number;
  status: 'live' | 'innings_break' | 'completed';
  currentInnings: 1 | 2;
  target: number | null;
  resultText: string | null;
  lastSeq: number;
  teams: [TeamInfo, TeamInfo];
  innings: [InningsSnapshot, InningsSnapshot | null];
  isPaused: boolean;
  lockOwner: string | null;
  lockExpiresAt: Date | null;
  updatedAt: Date;
  createdAt: Date;
}

const teamSchema = new Schema<TeamInfo>(
  {
    id: { type: String, required: true },
    name: { type: String, required: true },
    shortName: { type: String, required: true },
    primaryColor: { type: String, required: true },
    accentColor: { type: String, required: true }
  },
  { _id: false }
);

const batterStatsSchema = new Schema<BatterStats>(
  {
    playerId: { type: String, required: true },
    name: { type: String, required: true },
    teamId: { type: String, required: true },
    runs: { type: Number, required: true, default: 0 },
    balls: { type: Number, required: true, default: 0 },
    fours: { type: Number, required: true, default: 0 },
    sixes: { type: Number, required: true, default: 0 },
    strikeRate: { type: Number, required: true, default: 0 },
    isOut: { type: Boolean, required: true, default: false },
    dismissalText: { type: String }
  },
  { _id: false }
);

const bowlerStatsSchema = new Schema<BowlerStats>(
  {
    playerId: { type: String, required: true },
    name: { type: String, required: true },
    teamId: { type: String, required: true },
    legalBalls: { type: Number, required: true, default: 0 },
    overs: { type: String, required: true, default: '0.0' },
    runsConceded: { type: Number, required: true, default: 0 },
    wickets: { type: Number, required: true, default: 0 },
    wides: { type: Number, required: true, default: 0 },
    noBalls: { type: Number, required: true, default: 0 },
    economy: { type: Number, required: true, default: 0 }
  },
  { _id: false }
);

const inningsSchema = new Schema<InningsSnapshot>(
  {
    inningsNumber: { type: Number, enum: [1, 2], required: true },
    battingTeam: { type: teamSchema, required: true },
    bowlingTeam: { type: teamSchema, required: true },
    runs: { type: Number, required: true, default: 0 },
    wickets: { type: Number, required: true, default: 0 },
    legalBalls: { type: Number, required: true, default: 0 },
    overs: { type: String, required: true, default: '0.0' },
    runRate: { type: Number, required: true, default: 0 },
    extras: {
      wides: { type: Number, required: true, default: 0 },
      noBalls: { type: Number, required: true, default: 0 },
      total: { type: Number, required: true, default: 0 }
    },
    strikerId: { type: String, required: true },
    nonStrikerId: { type: String, required: true },
    currentBowlerId: { type: String, required: true },
    currentOverNumber: { type: Number, required: true, default: 1 },
    currentOverStarted: { type: Boolean, required: true, default: false },
    isCompleted: { type: Boolean, required: true, default: false },
    batters: { type: [batterStatsSchema], default: [] },
    bowlers: { type: [bowlerStatsSchema], default: [] }
  },
  { _id: false }
);

const matchSchema = new Schema<MatchDocument>(
  {
    matchId: { type: String, required: true, unique: true, index: true },
    title: { type: String, required: true },
    format: { type: String, required: true },
    venue: { type: String, required: true },
    oversPerInnings: { type: Number, required: true, default: 5 },
    currentCycleId: { type: String, required: true, index: true },
    cycleNumber: { type: Number, required: true, default: 1 },
    status: { type: String, enum: ['live', 'innings_break', 'completed'], required: true, default: 'live' },
    currentInnings: { type: Number, enum: [1, 2], required: true, default: 1 },
    target: { type: Number, default: null },
    resultText: { type: String, default: null },
    lastSeq: { type: Number, required: true, default: 0 },
    teams: { type: [teamSchema], required: true },
    innings: { type: [Schema.Types.Mixed], required: true },
    isPaused: { type: Boolean, required: true, default: false },
    lockOwner: { type: String, default: null },
    lockExpiresAt: { type: Date, default: null }
  },
  { timestamps: true }
);

// Keep innings subschema available for clarity
void inningsSchema;

export const MatchModel = mongoose.model<MatchDocument>('Match', matchSchema);
