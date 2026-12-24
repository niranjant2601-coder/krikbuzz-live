import mongoose from 'mongoose';
import {
  getRunsBucket,
  scorePredictionBucket,
  type LeaderboardEntry,
  type PredictionBucket,
  type PredictionRecord
} from '@krikbuzz/shared';
import { MatchModel } from '../models/Match.js';
import { DeliveryModel } from '../models/Delivery.js';
import { PredictionModel } from '../models/Prediction.js';
import { AppError } from '../utils/errors.js';

function toPredictionRecord(doc: any): PredictionRecord {
  return {
    id: String(doc._id),
    matchId: doc.matchId,
    matchCycleId: doc.matchCycleId,
    userId: String(doc.userId),
    userName: doc.userName,
    innings: doc.innings,
    over: doc.over,
    bucket: doc.bucket,
    status: doc.status,
    actualRuns: doc.actualRuns ?? null,
    actualBucket: doc.actualBucket ?? null,
    pointsAwarded: doc.pointsAwarded ?? null,
    createdAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : String(doc.createdAt),
    resolvedAt: doc.resolvedAt instanceof Date ? doc.resolvedAt.toISOString() : null
  };
}

/**
 * Submits a prediction for an upcoming over.
 *
 * Assumptions documented in ARCHITECTURE.md:
 * - Predictions use 1-indexed over numbers (over 1 = balls 0.1–0.6, over 2 = balls 1.1–1.6).
 * - An over locks as soon as its VERY FIRST delivery (including illegal wides/no-balls) is recorded.
 * - One prediction per fan per over per innings per match cycle (enforced by unique compound index).
 * - Innings 2 predictions may be submitted only while innings 2 is active or for future overs in innings 2.
 */
export async function submitPrediction(params: {
  matchId: string;
  userId: string;
  userName: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
}): Promise<PredictionRecord> {
  const match = await MatchModel.findOne({ matchId: params.matchId }).lean();
  if (!match) {
    throw new AppError(404, `Match '${params.matchId}' not found.`);
  }
  if (match.status === 'completed') {
    throw new AppError(409, 'Match has completed. Predictions open when the next cycle starts.');
  }
  if (params.over < 1 || params.over > match.oversPerInnings) {
    throw new AppError(
      400,
      `Over must be between 1 and ${match.oversPerInnings} for this match.`
    );
  }
  if (params.innings < match.currentInnings) {
    throw new AppError(409, `Innings ${params.innings} is already complete.`);
  }

  // Check if any delivery (including illegal deliveries) has already started for this innings + over
  const startedDelivery = await DeliveryModel.exists({
    matchId: params.matchId,
    matchCycleId: match.currentCycleId,
    innings: params.innings,
    overNumber: params.over
  });

  if (startedDelivery) {
    throw new AppError(
      409,
      `Predictions for Innings ${params.innings}, Over ${params.over} are locked because the over has already started.`,
      'PREDICTION_LOCKED'
    );
  }

  // Also check snapshot flag for extra safety
  const targetInningsSnapshot = match.innings[params.innings - 1];
  if (
    targetInningsSnapshot &&
    (targetInningsSnapshot.isCompleted ||
      params.over < targetInningsSnapshot.currentOverNumber ||
      (params.over === targetInningsSnapshot.currentOverNumber && targetInningsSnapshot.currentOverStarted))
  ) {
    throw new AppError(
      409,
      `Predictions for Innings ${params.innings}, Over ${params.over} are locked.`,
      'PREDICTION_LOCKED'
    );
  }

  try {
    const created = await PredictionModel.create({
      matchId: params.matchId,
      matchCycleId: match.currentCycleId,
      userId: new mongoose.Types.ObjectId(params.userId),
      userName: params.userName,
      innings: params.innings,
      over: params.over,
      bucket: params.bucket,
      status: 'pending'
    });
    return toPredictionRecord(created);
  } catch (err: any) {
    if (err?.code === 11000) {
      throw new AppError(
        409,
        `You have already predicted Innings ${params.innings}, Over ${params.over}.`,
        'DUPLICATE_PREDICTION'
      );
    }
    throw err;
  }
}

/**
 * Idempotently settles all pending predictions for a completed over.
 * Calculates actual runs INCLUDING extras (wides & no-balls).
 * Safe to invoke repeatedly: uses atomic conditional update `status: 'pending'`.
 */
export async function settlePredictionsForOver(params: {
  matchId: string;
  matchCycleId: string;
  innings: 1 | 2;
  overNumber: number;
}): Promise<{ resolvedCount: number; actualRuns: number; actualBucket: PredictionBucket }> {
  const deliveries = await DeliveryModel.find({
    matchId: params.matchId,
    matchCycleId: params.matchCycleId,
    innings: params.innings,
    overNumber: params.overNumber
  })
    .select('totalRuns')
    .lean();

  const actualRuns = deliveries.reduce((sum, d) => sum + d.totalRuns, 0);
  const actualBucket = getRunsBucket(actualRuns);

  const pendingPredictions = await PredictionModel.find({
    matchId: params.matchId,
    matchCycleId: params.matchCycleId,
    innings: params.innings,
    over: params.overNumber,
    status: 'pending'
  }).lean();

  let resolvedCount = 0;
  const now = new Date();

  for (const pred of pendingPredictions) {
    const points = scorePredictionBucket(pred.bucket, actualBucket);
    const updated = await PredictionModel.findOneAndUpdate(
      { _id: pred._id, status: 'pending' },
      {
        $set: {
          status: 'resolved',
          actualRuns,
          actualBucket,
          pointsAwarded: points,
          resolvedAt: now
        }
      },
      { new: true }
    );
    if (updated) resolvedCount += 1;
  }

  return { resolvedCount, actualRuns, actualBucket };
}

/**
 * Computes the ranked leaderboard for the given match.
 * Scoped to the current match cycle (so restarted loops never mix scores).
 */
export async function getLeaderboard(matchId: string, cycleId?: string): Promise<LeaderboardEntry[]> {
  let targetCycleId = cycleId;
  if (!targetCycleId) {
    const match = await MatchModel.findOne({ matchId }).select('currentCycleId').lean();
    if (!match) return [];
    targetCycleId = match.currentCycleId;
  }

  const rows = await PredictionModel.aggregate<{
    _id: mongoose.Types.ObjectId;
    userName: string;
    totalPoints: number;
    predictionsCount: number;
    resolvedCount: number;
    exactHits: number;
    adjacentHits: number;
    earliestResolved: Date | null;
  }>([
    { $match: { matchId, matchCycleId: targetCycleId } },
    {
      $group: {
        _id: '$userId',
        userName: { $last: '$userName' },
        totalPoints: { $sum: { $ifNull: ['$pointsAwarded', 0] } },
        predictionsCount: { $sum: 1 },
        resolvedCount: {
          $sum: { $cond: [{ $eq: ['$status', 'resolved'] }, 1, 0] }
        },
        exactHits: {
          $sum: { $cond: [{ $eq: ['$pointsAwarded', 10] }, 1, 0] }
        },
        adjacentHits: {
          $sum: { $cond: [{ $eq: ['$pointsAwarded', 3] }, 1, 0] }
        },
        earliestResolved: { $min: '$resolvedAt' }
      }
    },
    {
      $sort: {
        totalPoints: -1,
        exactHits: -1,
        resolvedCount: -1,
        userName: 1
      }
    },
    { $limit: 50 }
  ]);

  return rows.map((row, idx) => ({
    rank: idx + 1,
    userId: String(row._id),
    userName: row.userName,
    totalPoints: row.totalPoints,
    predictionsCount: row.predictionsCount,
    resolvedCount: row.resolvedCount,
    exactHits: row.exactHits,
    adjacentHits: row.adjacentHits
  }));
}

export async function getUserPredictions(
  matchId: string,
  userId: string
): Promise<PredictionRecord[]> {
  const match = await MatchModel.findOne({ matchId }).select('currentCycleId').lean();
  if (!match) return [];

  const docs = await PredictionModel.find({
    matchId,
    matchCycleId: match.currentCycleId,
    userId: new mongoose.Types.ObjectId(userId)
  })
    .sort({ innings: -1, over: -1 })
    .lean();

  return docs.map(toPredictionRecord);
}
