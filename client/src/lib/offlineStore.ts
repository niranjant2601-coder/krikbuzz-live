import type { DeliveryPayload, MatchSummary } from '@krikbuzz/shared';

/**
 * IndexedDB store for the PUBLIC offline scorecard snapshot only.
 *
 * SECURITY GUARANTEE:
 * - Never stores JWT tokens, passwords, user profiles, private predictions,
 *   chat messages, admin controls, or API keys.
 * - Stores only the explicitly whitelisted public MatchSummary and up to
 *   18 recent public DeliveryPayload entries.
 */
export interface OfflineScorecardRecord {
  matchId: string;
  matchCycleId: string;
  cycleNumber: number;
  lastSeq: number;
  savedAt: string;
  match: MatchSummary;
  recentBalls: DeliveryPayload[];
}

const DB_NAME = 'krikbuzz-offline';
const DB_VERSION = 1;
const STORE_NAME = 'scorecards';
const MAX_SAVED_BALLS = 18;

function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'matchId' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Unable to open IndexedDB.'));
  });
}

function sanitizePublicBall(ball: DeliveryPayload): DeliveryPayload {
  return {
    id: ball.id,
    matchId: ball.matchId,
    matchCycleId: ball.matchCycleId,
    seq: ball.seq,
    innings: ball.innings,
    over: ball.over,
    overNumber: ball.overNumber,
    ballInOver: ball.ballInOver,
    oversDisplay: ball.oversDisplay,
    legalBall: ball.legalBall,
    extraType: ball.extraType,
    extraRuns: ball.extraRuns,
    runsBat: ball.runsBat,
    totalRuns: ball.totalRuns,
    isBoundaryFour: ball.isBoundaryFour,
    isBoundarySix: ball.isBoundarySix,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    dismissedPlayer: ball.dismissedPlayer,
    battingTeam: ball.battingTeam,
    bowlingTeam: ball.bowlingTeam,
    striker: ball.striker,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    inningsRuns: ball.inningsRuns,
    inningsWickets: ball.inningsWickets,
    inningsLegalBalls: ball.inningsLegalBalls,
    runRate: ball.runRate,
    requiredRunRate: ball.requiredRunRate,
    target: ball.target,
    commentary: ball.commentary,
    commentarySource: ball.commentarySource,
    eventLabel: ball.eventLabel,
    matchStatus: ball.matchStatus,
    resultText: ball.resultText,
    timestamp: ball.timestamp,
    serverTimestamp: ball.serverTimestamp
  };
}

function sanitizePublicMatch(match: MatchSummary): MatchSummary {
  return {
    matchId: match.matchId,
    matchCycleId: match.matchCycleId,
    cycleNumber: match.cycleNumber,
    title: match.title,
    format: match.format,
    venue: match.venue,
    oversPerInnings: match.oversPerInnings,
    status: match.status,
    currentInnings: match.currentInnings,
    target: match.target,
    requiredRuns: match.requiredRuns,
    ballsRemaining: match.ballsRemaining,
    requiredRunRate: match.requiredRunRate,
    resultText: match.resultText,
    lastSeq: match.lastSeq,
    teams: match.teams,
    innings: match.innings,
    recentBalls: match.recentBalls.slice(-MAX_SAVED_BALLS).map(sanitizePublicBall),
    updatedAt: match.updatedAt
  };
}

export async function saveOfflineScorecard(
  match: MatchSummary,
  recentBalls: DeliveryPayload[]
): Promise<void> {
  if (!isIndexedDbAvailable()) return;

  const cleanBalls = recentBalls
    .filter((b) => b.matchId === match.matchId)
    .sort((a, b) => b.seq - a.seq)
    .slice(0, MAX_SAVED_BALLS)
    .map(sanitizePublicBall);

  const highestBallSeq = cleanBalls.length > 0 ? cleanBalls[0].seq : 0;
  const record: OfflineScorecardRecord = {
    matchId: match.matchId,
    matchCycleId: match.matchCycleId,
    cycleNumber: match.cycleNumber,
    lastSeq: Math.max(match.lastSeq, highestBallSeq),
    savedAt: new Date().toISOString(),
    match: sanitizePublicMatch(match),
    recentBalls: cleanBalls
  };

  let db: IDBDatabase | null = null;
  try {
    db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to write offline scorecard.'));
    });
  } catch {
    // Gracefully degrade when storage is blocked or full
  } finally {
    db?.close();
  }
}

export async function loadOfflineScorecard(matchId: string): Promise<OfflineScorecardRecord | null> {
  if (!isIndexedDbAvailable()) return null;

  let db: IDBDatabase | null = null;
  try {
    db = await openDatabase();
    const record = await new Promise<OfflineScorecardRecord | undefined>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(matchId);
      req.onsuccess = () => resolve(req.result as OfflineScorecardRecord | undefined);
      req.onerror = () => reject(req.error ?? new Error('Failed to read offline scorecard.'));
    });
    return record ?? null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}
