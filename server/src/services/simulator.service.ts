import crypto from 'crypto';
import type { DeliveryPayload, MatchSummary } from '@krikbuzz/shared';
import { getEnv } from '../config/env.js';
import { DeliveryModel } from '../models/Delivery.js';
import { MatchModel, type MatchDocument } from '../models/Match.js';
import { MatchCycleModel } from '../models/MatchCycle.js';
import { PlayerModel } from '../models/Player.js';
import { nextMatchSeq } from '../models/SequenceCounter.js';
import { toDeliveryPayload, wsHub } from '../ws/hub.js';
import { commentaryQueue } from './commentaryQueue.service.js';
import { DEMO_PLAYERS, DEMO_TEAMS } from './cricketData.js';
import {
  applyBallOutcome,
  buildMatchSummary,
  createInitialInnings,
  generateBallOutcome,
  type BallOutcome,
  type EngineMatchState
} from './cricketEngine.service.js';
import { getLeaderboard, settlePredictionsForOver } from './prediction.service.js';

export interface SimulateTimings {
  dbReadMs: number;
  engineMs: number;
  dbWriteMs: number;
  broadcastMs: number;
  settlementMs: number;
  totalMs: number;
  overCompleted: boolean;
  inningsCompleted: boolean;
  matchCompleted: boolean;
}

export class CricketSimulatorService {
  private readonly instanceId = `sim-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  private timer: NodeJS.Timeout | null = null;
  private isTicking = false;
  private pendingRestartAt: number | null = null;
  private playersSeeded = false;
  private readonly recentBallsCache = new Map<string, { cycleId: string; balls: DeliveryPayload[] }>();
  public lastTimings: SimulateTimings | null = null;

  /**
   * Ensures demo players (seeded once per process via bulkWrite) and the authoritative match exist in MongoDB.
   */
  async ensureMatchExists(matchId = getEnv().simulationMatchId): Promise<MatchDocument> {
    if (!this.playersSeeded) {
      const ops = Object.values(DEMO_PLAYERS)
        .flat()
        .map((p) => ({
          updateOne: {
            filter: { playerId: p.playerId },
            update: { $setOnInsert: p },
            upsert: true
          }
        }));
      if (ops.length > 0) {
        await PlayerModel.bulkWrite(ops, { ordered: false });
      }
      this.playersSeeded = true;
    }

    const existing = await MatchModel.findOne({ matchId });
    if (existing) return existing;

    const env = getEnv();
    const cycleNumber = 1;
    const matchCycleId = `${matchId}-cycle-${cycleNumber}-${Date.now()}`;
    const innings1 = createInitialInnings(1, DEMO_TEAMS[0], DEMO_TEAMS[1]);

    await MatchCycleModel.updateOne(
      { matchCycleId },
      {
        $setOnInsert: {
          matchCycleId,
          matchId,
          cycleNumber,
          status: 'live',
          teams: DEMO_TEAMS,
          target: null,
          resultText: null,
          startedAt: new Date()
        }
      },
      { upsert: true }
    );

    try {
      const created = await MatchModel.create({
        matchId,
        title: `${DEMO_TEAMS[0].name} vs ${DEMO_TEAMS[1].name}`,
        format: `T20 Express (${env.simulationOversPerInnings} Overs)`,
        venue: 'Krikbuzz Arena, Bengaluru',
        oversPerInnings: env.simulationOversPerInnings,
        currentCycleId: matchCycleId,
        cycleNumber,
        status: 'live',
        currentInnings: 1,
        target: null,
        resultText: null,
        lastSeq: 0,
        teams: DEMO_TEAMS,
        innings: [innings1, null],
        isPaused: false
      });
      return created;
    } catch (err: any) {
      if (err?.code === 11000) {
        return (await MatchModel.findOne({ matchId }))!;
      }
      throw err;
    }
  }

  /**
   * Acquires or renews an atomic MongoDB lease so only one simulator instance
   * generates deliveries for a given match at a time.
   */
  private async acquireLease(matchId: string): Promise<boolean> {
    const now = new Date();
    const ttlMs = getEnv().simulationLockTtlMs;
    const expiresAt = new Date(now.getTime() + ttlMs);

    const locked = await MatchModel.findOneAndUpdate(
      {
        matchId,
        $or: [
          { lockOwner: null },
          { lockOwner: this.instanceId },
          { lockExpiresAt: { $lte: now } }
        ]
      },
      {
        $set: {
          lockOwner: this.instanceId,
          lockExpiresAt: expiresAt
        }
      },
      { new: true }
    );

    return Boolean(locked);
  }

  async releaseLease(matchId: string): Promise<void> {
    await MatchModel.updateOne(
      { matchId, lockOwner: this.instanceId },
      { $set: { lockOwner: null, lockExpiresAt: null } }
    );
  }

  /**
   * Starts a fresh match cycle while preserving monotonically increasing `seq`!
   */
  async resetMatchCycle(matchId: string): Promise<MatchSummary> {
    const match = await this.ensureMatchExists(matchId);
    const nextCycleNumber = match.cycleNumber + 1;
    const nextCycleId = `${matchId}-cycle-${nextCycleNumber}-${Date.now()}`;

    // Close previous cycle record
    await MatchCycleModel.updateOne(
      { matchCycleId: match.currentCycleId },
      {
        $set: {
          status: 'completed',
          resultText: match.resultText,
          endedAt: new Date()
        }
      }
    );

    // Swap batting/bowling teams on restart for variety
    const rotatedTeams: [typeof DEMO_TEAMS[0], typeof DEMO_TEAMS[1]] =
      nextCycleNumber % 2 === 0 ? [DEMO_TEAMS[1], DEMO_TEAMS[0]] : [DEMO_TEAMS[0], DEMO_TEAMS[1]];

    const freshInnings1 = createInitialInnings(1, rotatedTeams[0], rotatedTeams[1]);

    await MatchCycleModel.create({
      matchCycleId: nextCycleId,
      matchId,
      cycleNumber: nextCycleNumber,
      status: 'live',
      teams: rotatedTeams,
      target: null,
      resultText: null,
      startedAt: new Date()
    });

    match.currentCycleId = nextCycleId;
    match.cycleNumber = nextCycleNumber;
    match.title = `${rotatedTeams[0].name} vs ${rotatedTeams[1].name}`;
    match.teams = rotatedTeams;
    match.status = 'live';
    match.currentInnings = 1;
    match.target = null;
    match.resultText = null;
    match.innings = [freshInnings1, null];
    match.isPaused = false;
    match.markModified('innings');
    match.markModified('teams');
    await match.save();

    this.pendingRestartAt = null;
    this.recentBallsCache.set(matchId, { cycleId: nextCycleId, balls: [] });

    const summary = buildMatchSummary(
      {
        ...match.toObject(),
        updatedAt: match.updatedAt ?? new Date()
      } as any,
      []
    );
    wsHub.broadcast(matchId, { type: 'match_state', match: summary });
    const leaderboard = await getLeaderboard(matchId, nextCycleId);
    wsHub.broadcast(matchId, { type: 'leaderboard', matchId, leaderboard });
    return summary;
  }

  /**
   * Simulates exactly one delivery (or restarts if previous cycle completed).
   * Persists delivery & updated match state BEFORE broadcasting over WebSocket.
   */
  async simulateOneBall(
    matchId = getEnv().simulationMatchId,
    forcedOutcome?: BallOutcome
  ): Promise<{ delivery: DeliveryPayload; match: MatchSummary }> {
    const tStart = Date.now();
    const match = await this.ensureMatchExists(matchId);
    const dbReadMs = Date.now() - tStart;

    if (match.status === 'completed') {
      await this.resetMatchCycle(matchId);
      return this.simulateOneBall(matchId, forcedOutcome);
    }

    const tEngine = Date.now();
    const plainMatch = match.toObject();
    const engineState: EngineMatchState = {
      matchId: plainMatch.matchId,
      matchCycleId: plainMatch.currentCycleId,
      oversPerInnings: plainMatch.oversPerInnings,
      status: plainMatch.status,
      currentInnings: plainMatch.currentInnings,
      target: plainMatch.target,
      resultText: plainMatch.resultText,
      teams: plainMatch.teams,
      innings: plainMatch.innings
    };

    const seq = await nextMatchSeq(matchId);
    const outcome = forcedOutcome ?? generateBallOutcome();
    const result = applyBallOutcome(engineState, outcome, seq, new Date());
    const engineMs = Date.now() - tEngine;

    // 1. PERSIST delivery AND updated match snapshot concurrently (never broadcast uncommitted!)
    const tWrite = Date.now();
    match.status = result.nextState.status;
    match.currentInnings = result.nextState.currentInnings;
    match.target = result.nextState.target;
    match.resultText = result.nextState.resultText;
    match.lastSeq = seq;
    match.innings = result.nextState.innings;
    match.markModified('innings');

    const [deliveryDoc] = await Promise.all([
      DeliveryModel.create({
        ...result.delivery,
        commentary: null,
        commentarySource: 'pending'
      }),
      match.save()
    ]);
    const dbWriteMs = Date.now() - tWrite;

    if (result.matchCompleted) {
      // Schedule automatic restart on next tick after brief pause (~5s)
      this.pendingRestartAt = Date.now() + 5000;
    }

    const payload = toDeliveryPayload(deliveryDoc);

    // Update in-memory recent balls cache for zero-query MatchSummary broadcast
    let cached = this.recentBallsCache.get(matchId);
    if (!cached || cached.cycleId !== match.currentCycleId) {
      cached = { cycleId: match.currentCycleId, balls: [] };
      this.recentBallsCache.set(matchId, cached);
    }
    cached.balls.push(payload);
    if (cached.balls.length > 18) cached.balls.shift();

    const summary = buildMatchSummary(
      {
        ...match.toObject(),
        updatedAt: match.updatedAt ?? new Date()
      } as any,
      [...cached.balls]
    );

    // 2. BROADCAST immediately (scoreboard never waits for AI commentary or settlement!)
    const tBroadcast = Date.now();
    wsHub.broadcastBall(matchId, payload);
    wsHub.broadcast(matchId, { type: 'match_state', match: summary });
    const broadcastMs = Date.now() - tBroadcast;

    // 3. Enqueue async non-blocking AI commentary generation
    commentaryQueue.enqueue(payload);

    // 4. Non-critical cycle archival & over prediction settlement AFTER delivery broadcast
    const tSettle = Date.now();
    if (result.matchCompleted) {
      await MatchCycleModel.updateOne(
        { matchCycleId: match.currentCycleId },
        {
          $set: {
            status: 'completed',
            target: match.target,
            resultText: match.resultText,
            endedAt: new Date()
          }
        }
      );
    }

    if (result.overCompleted && result.completedOverNumber !== null && result.completedOverInnings !== null) {
      await settlePredictionsForOver({
        matchId,
        matchCycleId: match.currentCycleId,
        innings: result.completedOverInnings,
        overNumber: result.completedOverNumber
      });
      const leaderboard = await getLeaderboard(matchId, match.currentCycleId);
      wsHub.broadcast(matchId, { type: 'leaderboard', matchId, leaderboard });
    }
    const settlementMs = Date.now() - tSettle;

    this.lastTimings = {
      dbReadMs,
      engineMs,
      dbWriteMs,
      broadcastMs,
      settlementMs,
      totalMs: Date.now() - tStart,
      overCompleted: result.overCompleted,
      inningsCompleted: result.inningsCompleted,
      matchCompleted: result.matchCompleted
    };

    return { delivery: payload, match: summary };
  }

  async getMatchSummary(matchId: string): Promise<MatchSummary | null> {
    const match = await MatchModel.findOne({ matchId }).lean();
    if (!match) return null;

    const recentDocs = await DeliveryModel.find({
      matchId,
      matchCycleId: match.currentCycleId
    })
      .sort({ seq: -1 })
      .limit(18)
      .lean();

    const recentBalls = recentDocs.reverse().map(toDeliveryPayload);
    return buildMatchSummary(match as any, recentBalls);
  }

  async setPaused(matchId: string, paused: boolean): Promise<MatchSummary> {
    await this.ensureMatchExists(matchId);
    await MatchModel.updateOne({ matchId }, { $set: { isPaused: paused } });
    const summary = (await this.getMatchSummary(matchId))!;
    wsHub.broadcast(matchId, { type: 'match_state', match: summary });
    return summary;
  }

  /**
   * Starts the always-running background simulation loop (continues even with 0 viewers).
   */
  async startLoop(): Promise<void> {
    const env = getEnv();
    if (!env.simulationEnabled || this.timer) return;

    const matchId = env.simulationMatchId;
    await this.ensureMatchExists(matchId);

    const intervalMs = Math.min(2800, Math.max(1000, env.simulationIntervalMs));

    const runTick = async () => {
      if (this.isTicking) return;
      this.isTicking = true;
      try {
        const hasLease = await this.acquireLease(matchId);
        if (!hasLease) return;

        const match = await MatchModel.findOne({ matchId }).select('status isPaused').lean();
        if (!match || match.isPaused) return;

        if (match.status === 'completed') {
          if (this.pendingRestartAt && Date.now() < this.pendingRestartAt) {
            return;
          }
          await this.resetMatchCycle(matchId);
          return;
        }

        await this.simulateOneBall(matchId);
      } catch (err) {
        console.error('[Simulator] Tick error:', err);
      } finally {
        this.isTicking = false;
      }
    };

    // Trigger first tick promptly on startup, then run on interval
    void runTick();
    this.timer = setInterval(() => {
      void runTick();
    }, intervalMs);
  }

  async stopLoop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    await this.releaseLease(getEnv().simulationMatchId);
  }
}

export const simulator = new CricketSimulatorService();
