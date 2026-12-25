import mongoose, { Schema } from 'mongoose';

/**
 * PRIVATE INTERNAL-ONLY collection for pre-generated upcoming simulated deliveries.
 *
 * SECURITY & INTEGRITY GUARANTEE:
 * - NEVER queried by any public REST API route.
 * - NEVER broadcast over WebSockets prior to scheduled release.
 * - NEVER read by Ask the Match, Predictions, or Leaderboard services.
 * - Public `seq` is NOT assigned until release time.
 */
export interface PrivateStagedDeliveryDocument {
  matchId: string;
  draftId: string;
  draftOrder: number;
  matchCycleId: string;
  cycleNumber: number;
  teams: any[];
  title: string;
  outcome: Record<string, any>;
  deliveryData: Record<string, any>;
  nextState: Record<string, any>;
  overCompleted: boolean;
  completedOverNumber: number | null;
  completedOverInnings: 1 | 2 | null;
  inningsCompleted: boolean;
  matchCompleted: boolean;
  commentary: string;
  commentarySource: 'gemini' | 'fallback';
  commentaryModel: string;
  commentaryError: string | null;
  createdAt: Date;
}

const privateStagedDeliverySchema = new Schema<PrivateStagedDeliveryDocument>(
  {
    matchId: { type: String, required: true, index: true },
    draftId: { type: String, required: true, unique: true, index: true },
    draftOrder: { type: Number, required: true },
    matchCycleId: { type: String, required: true },
    cycleNumber: { type: Number, required: true },
    teams: { type: Schema.Types.Mixed, required: true },
    title: { type: String, required: true },
    outcome: { type: Schema.Types.Mixed, required: true },
    deliveryData: { type: Schema.Types.Mixed, required: true },
    nextState: { type: Schema.Types.Mixed, required: true },
    overCompleted: { type: Boolean, required: true },
    completedOverNumber: { type: Number, default: null },
    completedOverInnings: { type: Number, enum: [1, 2, null], default: null },
    inningsCompleted: { type: Boolean, required: true },
    matchCompleted: { type: Boolean, required: true },
    commentary: { type: String, required: true },
    commentarySource: { type: String, enum: ['gemini', 'fallback'], required: true },
    commentaryModel: { type: String, required: true },
    commentaryError: { type: String, default: null }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

privateStagedDeliverySchema.index({ matchId: 1, draftOrder: 1 }, { unique: true });

export const PrivateStagedDeliveryModel = mongoose.model<PrivateStagedDeliveryDocument>(
  'PrivateStagedDelivery',
  privateStagedDeliverySchema
);
