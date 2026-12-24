import type { PredictionBucket } from './types.js';

/**
 * Formats legal ball count into standard cricket overs notation (e.g., 9 -> "1.3").
 */
export function formatOvers(legalBalls: number): string {
  const safeBalls = Math.max(0, Math.floor(legalBalls));
  const completedOvers = Math.floor(safeBalls / 6);
  const ballsInOver = safeBalls % 6;
  return `${completedOvers}.${ballsInOver}`;
}

/**
 * Calculates run rate using legal balls (never decimal cricket over notation).
 * Formula: (runs / legalBalls) * 6
 */
export function calculateRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Number(((runs / legalBalls) * 6).toFixed(2));
}

/**
 * Calculates required run rate for the chasing team.
 * Returns null if target is already achieved or no legal balls remain.
 */
export function calculateRequiredRunRate(
  target: number,
  currentRuns: number,
  legalBallsBowled: number,
  totalLegalBalls: number
): number | null {
  const runsNeeded = target - currentRuns;
  if (runsNeeded <= 0) return 0;
  const ballsRemaining = totalLegalBalls - legalBallsBowled;
  if (ballsRemaining <= 0) return null;
  return Number(((runsNeeded / ballsRemaining) * 6).toFixed(2));
}

/**
 * Calculates batting strike rate: (runs / ballsFaced) * 100
 */
export function calculateStrikeRate(runs: number, ballsFaced: number): number {
  if (ballsFaced <= 0) return 0;
  return Number(((runs / ballsFaced) * 100).toFixed(2));
}

/**
 * Calculates bowling economy using legal balls: (runsConceded / legalBalls) * 6
 */
export function calculateEconomy(runsConceded: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Number(((runsConceded / legalBalls) * 6).toFixed(2));
}

/**
 * Produces a concise visual label for a delivery pill (e.g., "W", "6", "4", "•", "1wd", "1nb").
 */
export function formatEventLabel(params: {
  isWicket: boolean;
  extraType: 'none' | 'wide' | 'noball';
  runsBat: number;
  totalRuns: number;
}): string {
  if (params.isWicket) return 'W';
  if (params.extraType === 'wide') return `${params.totalRuns}wd`;
  if (params.extraType === 'noball') return params.runsBat > 0 ? `${params.totalRuns}nb` : 'nb';
  if (params.totalRuns === 0) return '•';
  return String(params.totalRuns);
}

/**
 * Maps an over's total runs (including extras) to a prediction bucket.
 */
export function getRunsBucket(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export const PREDICTION_BUCKETS: readonly PredictionBucket[] = ['0-5', '6-10', '11+'] as const;

/**
 * Scores a fan prediction against the actual over runs bucket.
 * Exact match: 10 points
 * Adjacent bucket: 3 points (e.g. 0-5 vs 6-10, 6-10 vs 11+)
 * Non-adjacent: 0 points (e.g. 0-5 vs 11+)
 */
export function scorePredictionBucket(
  predicted: PredictionBucket,
  actual: PredictionBucket
): number {
  const predictedIdx = PREDICTION_BUCKETS.indexOf(predicted);
  const actualIdx = PREDICTION_BUCKETS.indexOf(actual);
  if (predictedIdx === -1 || actualIdx === -1) return 0;
  const diff = Math.abs(predictedIdx - actualIdx);
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}
