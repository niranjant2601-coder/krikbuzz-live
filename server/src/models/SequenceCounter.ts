import mongoose, { Schema } from 'mongoose';

export interface SequenceCounterDocument {
  _id: string;
  seq: number;
}

const sequenceCounterSchema = new Schema<SequenceCounterDocument>(
  {
    _id: { type: String, required: true },
    seq: { type: Number, required: true, default: 0 }
  },
  { versionKey: false }
);

export const SequenceCounterModel = mongoose.model<SequenceCounterDocument>(
  'SequenceCounter',
  sequenceCounterSchema
);

/**
 * Atomically allocates the next monotonically increasing integer sequence number
 * for a given match. Survives match restarts and server restarts.
 */
export async function nextMatchSeq(matchId: string): Promise<number> {
  const doc = await SequenceCounterModel.findOneAndUpdate(
    { _id: `match:${matchId}` },
    { $inc: { seq: 1 } },
    { new: true, upsert: true }
  ).lean();
  return doc!.seq;
}

export async function getCurrentMatchSeq(matchId: string): Promise<number> {
  const doc = await SequenceCounterModel.findById(`match:${matchId}`).lean();
  return doc?.seq ?? 0;
}
