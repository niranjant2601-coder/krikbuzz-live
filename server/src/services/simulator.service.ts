import crypto from 'crypto';
import type { DeliveryPayload, MatchSummary } from '@krikbuzz/shared';
import { getEnv } from '../config/env.js';
import { DeliveryModel } from '../models/Delivery.js';
import { AiCommentaryModel } from '../models/AiCommentary.js';
import { MatchModel, type MatchDocument } from '../models/Match.js';
import { MatchCycleModel } from '../models/MatchCycle.js';
import { PlayerModel } from '../models/Player.js';
import { PrivateStagedDeliveryModel } from '../models/PrivateStagedDelivery.js';
import { nextMatchSeq } from '../models/SequenceCounter.js';
import { toDeliveryPayload, wsHub } from '../ws/hub.js';
import { buildFactualFallbackCommentary, getGeminiCooldownStatus, isGeminiConfigured } from './ai.service.js';
import { generateBatchCommentary, hasTestBatchAdapter, type BatchDeliveryInput } from './batchCommentary.service.js';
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
  private loopRunning = false;
  private isTicking = false;
  private pendingRestartAt: number | null = null;
  private playersSeeded = false;
  private readonly recentBallsCache = new Map<string, { cycleId: string; balls: DeliveryPayload[] }>();
  private readonly batchRefillInFlight = new Set<string>();
  public bufferExhaustionEvents = 0;
  public lastTimings: SimulateTimings | null = null;

  /**
   * Returns only the count of privately staged deliveries (never exposes future data!).
   */
  async getPrivateBufferDepth(matchId = getEnv().simulationMatchId): Promise<number> {
    return PrivateStagedDeliveryModel.countDocuments({ matchId });
  }

  /**
   * Clears all privately staged deliveries for a match (used on manual reset or tests).
   */
  async clearPrivateBuffer(matchId: string): Promise<void> {
    await PrivateStagedDeliveryModel.deleteMany({ matchId });
  }

  /**
   * Privately pre-generates a batch of upcoming deliveries + validated Gemini commentary.
   * Public `seq` is NOT incremented and nothing is exposed until each ball's scheduled release.
   */
  async refillPrivateBatch(matchId: string): Promise<{ stagedCount: number; geminiCount: number; fallbackCount: number }> {
    const env = getEnv();
    if (!env.geminiCommentaryEnabled || (!isGeminiConfigured() && !hasTestBatchAdapter())) {
      return { stagedCount: 0, geminiCount: 0, fallbackCount: 0 };
    }
    if (this.batchRefillInFlight.has(matchId)) {
      return { stagedCount: 0, geminiCount: 0, fallbackCount: 0 };
    }

    this.batchRefillInFlight.add(matchId);
    try {
      const batchSize = env.geminiCommentaryBatchSize;
      const lastStaged = await PrivateStagedDeliveryModel.findOne({ matchId })
        .sort({ draftOrder: -1 })
        .lean();

      let nextDraftOrder = (lastStaged?.draftOrder ?? 0) + 1;
      let cursorState: EngineMatchState;
      let cursorCycleNumber: number;
      let cursorTeams: [typeof DEMO_TEAMS[0], typeof DEMO_TEAMS[1]];
      let cursorTitle: string;

      if (lastStaged) {
        cursorState = JSON.parse(JSON.stringify(lastStaged.nextState));
        cursorCycleNumber = lastStaged.cycleNumber;
        cursorTeams = lastStaged.teams as [typeof DEMO_TEAMS[0], typeof DEMO_TEAMS[1]];
        cursorTitle = lastStaged.title;
      } else {
        const match = await this.ensureMatchExists(matchId);
        const plain = match.toObject();
        cursorState = {
          matchId: plain.matchId,
          matchCycleId: plain.currentCycleId,
          oversPerInnings: plain.oversPerInnings,
          status: plain.status,
          currentInnings: plain.currentInnings,
          target: plain.target,
          resultText: plain.resultText,
          teams: plain.teams,
          innings: plain.innings
        };
        cursorCycleNumber = plain.cycleNumber;
        cursorTeams = plain.teams as [typeof DEMO_TEAMS[0], typeof DEMO_TEAMS[1]];
        cursorTitle = plain.title;
      }

      const drafts: Array<{
        draftId: string;
        draftOrder: number;
        matchCycleId: string;
        cycleNumber: number;
        teams: [typeof DEMO_TEAMS[0], typeof DEMO_TEAMS[1]];
        title: string;
        outcome: BallOutcome;
        deliveryData: Record<string, any>;
        nextState: EngineMatchState;
        overCompleted: boolean;
        completedOverNumber: number | null;
        completedOverInnings: 1 | 2 | null;
        inningsCompleted: boolean;
        matchCompleted: boolean;
      }> = [];

      const batchInputs: BatchDeliveryInput[] = [];

      for (let i = 0; i < batchSize; i++) {
        // Handle seamless match cycle rollover inside private simulation
        if (cursorState.status === 'completed') {
          cursorCycleNumber += 1;
          const nextCycleId = `${matchId}-cycle-${cursorCycleNumber}-${Date.now()}-${i}`;
          cursorTeams =
            cursorCycleNumber % 2 === 0
              ? [DEMO_TEAMS[1], DEMO_TEAMS[0]]
              : [DEMO_TEAMS[0], DEMO_TEAMS[1]];
          cursorTitle = `${cursorTeams[0].name} vs ${cursorTeams[1].name}`;
          cursorState = {
            matchId,
            matchCycleId: nextCycleId,
            oversPerInnings: cursorState.oversPerInnings,
            status: 'live',
            currentInnings: 1,
            target: null,
            resultText: null,
            teams: cursorTeams,
            innings: [createInitialInnings(1, cursorTeams[0], cursorTeams[1]), null]
          };
        }

        const outcome = generateBallOutcome();
        const draftId = `draft-${crypto.randomUUID()}`;
        const result = applyBallOutcome(cursorState, outcome, 0, new Date());

        drafts.push({
          draftId,
          draftOrder: nextDraftOrder++,
          matchCycleId: cursorState.matchCycleId,
          cycleNumber: cursorCycleNumber,
          teams: JSON.parse(JSON.stringify(cursorTeams)),
          title: cursorTitle,
          outcome,
          deliveryData: JSON.parse(JSON.stringify(result.delivery)),
          nextState: result.nextState,
          overCompleted: result.overCompleted,
          completedOverNumber: result.completedOverNumber,
          completedOverInnings: result.completedOverInnings,
          inningsCompleted: result.inningsCompleted,
          matchCompleted: result.matchCompleted
        });

        batchInputs.push({
          draftId,
          delivery: {
            oversDisplay: result.delivery.oversDisplay,
            bowler: result.delivery.bowler,
            striker: result.delivery.striker,
            extraType: result.delivery.extraType,
            extraRuns: result.delivery.extraRuns,
            runsBat: result.delivery.runsBat,
            totalRuns: result.delivery.totalRuns,
            isWicket: result.delivery.isWicket,
            wicketType: result.delivery.wicketType,
            inningsRuns: result.delivery.inningsRuns,
            inningsWickets: result.delivery.inningsWickets
          }
        });

        cursorState = result.nextState;
      }

      const batchResult = await generateBatchCommentary(batchInputs);
      const commentaryById = new Map(batchResult.results.map((r) => [r.draftId, r]));

      const docs = drafts.map((d) => {
        const comm = commentaryById.get(d.draftId);
        return {
          matchId,
          draftId: d.draftId,
          draftOrder: d.draftOrder,
          matchCycleId: d.matchCycleId,
          cycleNumber: d.cycleNumber,
          teams: d.teams,
          title: d.title,
          outcome: d.outcome,
          deliveryData: d.deliveryData,
          nextState: d.nextState,
          overCompleted: d.overCompleted,
          completedOverNumber: d.completedOverNumber,
          completedOverInnings: d.completedOverInnings,
          inningsCompleted: d.inningsCompleted,
          matchCompleted: d.matchCompleted,
          commentary: comm?.commentary ?? '',
          commentarySource: comm?.source ?? 'fallback',
          commentaryModel: comm?.model ?? 'factual-fallback',
          commentaryError: comm?.errorMessage ?? null
        };
      });

      await PrivateStagedDeliveryModel.insertMany(docs, { ordered: true });
      return {
        stagedCount: docs.length,
        geminiCount: batchResult.geminiSuccessCount,
        fallbackCount: batchResult.fallbackCount
      };
    } catch (err) {
      console.error('[Simulator] Private batch refill failed:', err);
      return { stagedCount: 0, geminiCount: 0, fallbackCount: 0 };
    } finally {
      this.batchRefillInFlight.delete(matchId);
    }
  }

  private maybeTriggerBackgroundRefill(matchId: string): void {
    const env = getEnv();
    if (!env.geminiCommentaryEnabled || (!isGeminiConfigured() && !hasTestBatchAdapter())) return;
    if (this.batchRefillInFlight.has(matchId)) return;

    void Promise.all([
      this.getPrivateBufferDepth(matchId),
      getGeminiCooldownStatus()
    ]).then(([depth, cd]) => {
      if (cd.inCooldown) return;
      if (depth < env.geminiCommentaryBatchRefillAt) {
        void this.refillPrivateBatch(matchId);
      }
    });
  }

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
    await this.clearPrivateBuffer(matchId);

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

    // Peek the next privately pre-generated staged delivery (delete ONLY after public persistence succeeds
    // so a transient write error or crash never drops a staged delivery!)
    if (!forcedOutcome) {
      const staged = await PrivateStagedDeliveryModel.findOne({ matchId })
        .sort({ draftOrder: 1 })
        .lean();

      if (staged) {
        const now = new Date();
        // Handle seamless match cycle rollover if this staged ball starts a new cycle
        if (staged.matchCycleId !== match.currentCycleId) {
          await MatchCycleModel.updateOne(
            { matchCycleId: match.currentCycleId },
            { $set: { status: 'completed', resultText: match.resultText, endedAt: now } }
          );
          await MatchCycleModel.updateOne(
            { matchCycleId: staged.matchCycleId },
            {
              $setOnInsert: {
                matchCycleId: staged.matchCycleId,
                matchId,
                cycleNumber: staged.cycleNumber,
                status: 'live',
                teams: staged.teams,
                target: null,
                resultText: null,
                startedAt: now
              }
            },
            { upsert: true }
          );
          match.currentCycleId = staged.matchCycleId;
          match.cycleNumber = staged.cycleNumber;
          match.teams = staged.teams as any;
          match.title = staged.title;
          match.markModified('teams');
          this.recentBallsCache.set(matchId, { cycleId: staged.matchCycleId, balls: [] });
        }

        const seq = await nextMatchSeq(matchId);
        const deliveryToSave = {
          ...staged.deliveryData,
          matchId,
          matchCycleId: staged.matchCycleId,
          seq,
          commentary: staged.commentary,
          commentarySource: staged.commentarySource,
          timestamp: now,
          serverTimestamp: now.getTime()
        };

        const tWrite = Date.now();
        const nextState = staged.nextState as unknown as EngineMatchState;
        match.status = nextState.status;
        match.currentInnings = nextState.currentInnings;
        match.target = nextState.target;
        match.resultText = nextState.resultText;
        match.lastSeq = seq;
        match.innings = nextState.innings;
        match.markModified('innings');

        const [deliveryDoc] = await Promise.all([
          DeliveryModel.create(deliveryToSave),
          AiCommentaryModel.updateOne(
            { matchId, seq },
            {
              $setOnInsert: {
                matchId,
                matchCycleId: staged.matchCycleId,
                seq,
                commentary: staged.commentary,
                source: staged.commentarySource,
                model: staged.commentaryModel,
                attempts: 1,
                latencyMs: 0,
                errorMessage: staged.commentaryError
              }
            },
            { upsert: true }
          ),
          match.save()
        ]);
        // Now safely delete the staged record strictly AFTER public persistence committed!
        await PrivateStagedDeliveryModel.deleteOne({ _id: staged._id });
        const dbWriteMs = Date.now() - tWrite;

        const payload = toDeliveryPayload(deliveryDoc);
        let cached = this.recentBallsCache.get(matchId);
        if (!cached || cached.cycleId !== match.currentCycleId) {
          cached = { cycleId: match.currentCycleId, balls: [] };
          this.recentBallsCache.set(matchId, cached);
        }
        cached.balls.push(payload);
        if (cached.balls.length > 18) cached.balls.shift();

        const summary = buildMatchSummary(
          { ...match.toObject(), updatedAt: match.updatedAt ?? now } as any,
          [...cached.balls]
        );

        const tBroadcast = Date.now();
        wsHub.broadcastBall(matchId, payload);
        wsHub.broadcast(matchId, { type: 'match_state', match: summary });
        const broadcastMs = Date.now() - tBroadcast;

        const tSettle = Date.now();
        if (staged.matchCompleted) {
          this.pendingRestartAt = Date.now() + 5000;
          await MatchCycleModel.updateOne(
            { matchCycleId: match.currentCycleId },
            { $set: { status: 'completed', target: match.target, resultText: match.resultText, endedAt: now } }
          );
        }
        if (staged.overCompleted && staged.completedOverNumber !== null && staged.completedOverInnings !== null) {
          await settlePredictionsForOver({
            matchId,
            matchCycleId: match.currentCycleId,
            innings: staged.completedOverInnings,
            overNumber: staged.completedOverNumber
          });
          const leaderboard = await getLeaderboard(matchId, match.currentCycleId);
          wsHub.broadcast(matchId, { type: 'leaderboard', matchId, leaderboard });
        }
        const settlementMs = Date.now() - tSettle;

        this.lastTimings = {
          dbReadMs,
          engineMs: 0,
          dbWriteMs,
          broadcastMs,
          settlementMs,
          totalMs: Date.now() - tStart,
          overCompleted: staged.overCompleted,
          inningsCompleted: staged.inningsCompleted,
          matchCompleted: staged.matchCompleted
        };

        this.maybeTriggerBackgroundRefill(matchId);
        return { delivery: payload, match: summary };
      }

      // Buffer empty -> record exhaustion event and trigger non-blocking refill
      this.bufferExhaustionEvents += 1;
      this.maybeTriggerBackgroundRefill(matchId);
    }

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

    const isBufferExhaustionFallback =
      !forcedOutcome &&
      getEnv().geminiCommentaryEnabled &&
      (isGeminiConfigured() || hasTestBatchAdapter());
    const fallbackText = isBufferExhaustionFallback
      ? buildFactualFallbackCommentary({ ...result.delivery, seq })
      : null;

    const [deliveryDoc] = await Promise.all([
      DeliveryModel.create({
        ...result.delivery,
        commentary: fallbackText,
        commentarySource: isBufferExhaustionFallback ? 'fallback' : 'pending'
      }),
      isBufferExhaustionFallback
        ? AiCommentaryModel.updateOne(
            { matchId, seq },
            {
              $setOnInsert: {
                matchId,
                matchCycleId: match.currentCycleId,
                seq,
                commentary: fallbackText,
                source: 'fallback',
                model: 'factual-fallback',
                attempts: 0,
                latencyMs: 0,
                errorMessage: 'Private batch buffer empty — factual fallback used to prevent per-ball Gemini storm'
              }
            },
            { upsert: true }
          )
        : Promise.resolve(null),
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

    // 3. Enqueue async single-ball commentary ONLY for explicit/direct test calls —
    // when the batch staging buffer is empty in normal continuous mode, NEVER trigger
    // a per-ball Gemini request storm; the background batch refill handles recovery.
    if (!isBufferExhaustionFallback) {
      commentaryQueue.enqueue(payload);
    } else if (fallbackText) {
      wsHub.broadcast(matchId, {
        type: 'commentary',
        matchId,
        seq,
        commentary: fallbackText,
        source: 'fallback'
      });
    }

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
   * Uses a drift-compensated setTimeout scheduler instead of setInterval so a slightly
   * slow DB round-trip never silently skips an entire 2.5s tick into a 5s gap.
   */
  async startLoop(): Promise<void> {
    const env = getEnv();
    if (!env.simulationEnabled || this.loopRunning) return;

    const matchId = env.simulationMatchId;
    await this.ensureMatchExists(matchId);

    const intervalMs = Math.min(2800, Math.max(1000, env.simulationIntervalMs));
    this.loopRunning = true;

    const runTick = async () => {
      if (!this.loopRunning || this.isTicking) return;
      const tickStart = Date.now();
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
        if (this.loopRunning) {
          const elapsed = Date.now() - tickStart;
          const nextDelay = Math.max(50, intervalMs - elapsed);
          this.timer = setTimeout(() => {
            void runTick();
          }, nextDelay);
        }
      }
    };

    void runTick();
  }

  async stopLoop(): Promise<void> {
    this.loopRunning = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.releaseLease(getEnv().simulationMatchId);
  }
}

export const simulator = new CricketSimulatorService();
