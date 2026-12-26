import { Router } from 'express';
import {
  askQuestionSchema,
  chatMessageSchema,
  predictionSchema,
  simulateActionSchema
} from '@krikbuzz/shared';
import { MatchModel } from '../models/Match.js';
import { DeliveryModel } from '../models/Delivery.js';
import {
  requireAdmin,
  requireAuth,
  type AuthenticatedRequest
} from '../middleware/auth.middleware.js';
import { answerMatchQuestion } from '../services/ask.service.js';
import { getRecentChatMessages, postChatMessage } from '../services/chat.service.js';
import {
  getLeaderboard,
  getUserPredictions,
  submitPrediction
} from '../services/prediction.service.js';
import { getCompletedDemoMatchDetail, getRecentCompletedDemoMatches } from '../services/demoHistory.service.js';
import { simulator } from '../services/simulator.service.js';
import { AppError, asyncHandler } from '../utils/errors.js';
import { toDeliveryPayload } from '../ws/hub.js';

export const matchRouter = Router();

// Exact contract: GET /api/matches
matchRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    const matchDocs = await MatchModel.find().sort({ matchId: 1 }).lean();
    const matches = await Promise.all(
      matchDocs.map((m) => simulator.getMatchSummary(m.matchId))
    );
    res.status(200).json({ matches: matches.filter(Boolean) });
  })
);

// Supporting detail endpoint: GET /api/matches/:id
matchRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const matchId = req.params.id.trim();
    const summary = await simulator.getMatchSummary(matchId);
    if (!summary) {
      throw new AppError(404, `Match '${matchId}' not found.`);
    }
    res.status(200).json({ match: summary });
  })
);

// Exact contract: GET /api/matches/:id/balls?since=<seq> -> {"balls":[...]}
// Optional query params (backward-compatible):
// - recent=<n> (1..200): returns the latest n balls (after since, if given) in ascending seq order for fast initial load.
// - limit=<n> (1..500): bounds ascending cursor page size for large reconnect replays.
matchRouter.get(
  '/:id/balls',
  asyncHandler(async (req, res) => {
    const matchId = req.params.id.trim();
    const matchExists = await MatchModel.exists({ matchId });
    if (!matchExists) {
      throw new AppError(404, `Match '${matchId}' not found.`);
    }

    const rawSince = req.query.since;
    let sinceSeq = 0;
    if (typeof rawSince === 'string' && rawSince.trim() !== '') {
      const parsed = Number.parseInt(rawSince, 10);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new AppError(400, 'Query parameter "since" must be a non-negative integer.');
      }
      sinceSeq = parsed;
    }

    const rawRecent = req.query.recent;
    let recentCount: number | null = null;
    if (typeof rawRecent === 'string' && rawRecent.trim() !== '') {
      const parsed = Number.parseInt(rawRecent, 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 200) {
        throw new AppError(400, 'Query parameter "recent" must be an integer between 1 and 200.');
      }
      recentCount = parsed;
    }

    const rawLimit = req.query.limit;
    let limitCount: number | null = null;
    if (typeof rawLimit === 'string' && rawLimit.trim() !== '') {
      const parsed = Number.parseInt(rawLimit, 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 500) {
        throw new AppError(400, 'Query parameter "limit" must be an integer between 1 and 500.');
      }
      limitCount = parsed;
    }

    const filter = {
      matchId,
      seq: { $gt: sinceSeq }
    };

    let docs;
    if (recentCount !== null) {
      docs = await DeliveryModel.find(filter)
        .sort({ seq: -1 })
        .limit(recentCount)
        .lean();
      docs.reverse();
    } else if (limitCount !== null) {
      docs = await DeliveryModel.find(filter)
        .sort({ seq: 1 })
        .limit(limitCount)
        .lean();
    } else {
      docs = await DeliveryModel.find(filter)
        .sort({ seq: 1 })
        .lean();
    }

    res.status(200).json({
      balls: docs.map(toDeliveryPayload)
    });
  })
);

// Exact contract: POST /api/matches/:id/predictions -> Body: {innings,over,bucket}
matchRouter.post(
  '/:id/predictions',
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const matchId = req.params.id.trim();
    const parsed = predictionSchema.parse(req.body);

    const prediction = await submitPrediction({
      matchId,
      userId: req.user!.id,
      userName: req.user!.name,
      innings: parsed.innings,
      over: parsed.over,
      bucket: parsed.bucket
    });

    res.status(201).json({ prediction });
  })
);

// Supporting endpoint: GET /api/matches/:id/predictions/me
matchRouter.get(
  '/:id/predictions/me',
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const matchId = req.params.id.trim();
    const predictions = await getUserPredictions(matchId, req.user!.id);
    res.status(200).json({ predictions });
  })
);

// Exact contract: GET /api/matches/:id/leaderboard
matchRouter.get(
  '/:id/leaderboard',
  asyncHandler(async (req, res) => {
    const matchId = req.params.id.trim();
    const matchExists = await MatchModel.exists({ matchId });
    if (!matchExists) {
      throw new AppError(404, `Match '${matchId}' not found.`);
    }
    const leaderboard = await getLeaderboard(matchId);
    res.status(200).json({ leaderboard });
  })
);

// Supporting endpoint: GET /api/matches/:id/chat
matchRouter.get(
  '/:id/chat',
  asyncHandler(async (req, res) => {
    const matchId = req.params.id.trim();
    const matchExists = await MatchModel.exists({ matchId });
    if (!matchExists) {
      throw new AppError(404, `Match '${matchId}' not found.`);
    }
    const messages = await getRecentChatMessages(matchId);
    res.status(200).json({ messages });
  })
);

// Exact contract: POST /api/matches/:id/chat -> Body: {text}
matchRouter.post(
  '/:id/chat',
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const matchId = req.params.id.trim();
    const parsed = chatMessageSchema.parse(req.body);

    const message = await postChatMessage({
      matchId,
      user: req.user!,
      text: parsed.text
    });

    res.status(201).json({ message });
  })
);

// Exact contract: POST /api/matches/:id/ask -> Body: {question}, Response: {"answer":"..."}
matchRouter.post(
  '/:id/ask',
  asyncHandler(async (req, res) => {
    const matchId = req.params.id.trim();
    const parsed = askQuestionSchema.parse(req.body);

    const result = await answerMatchQuestion(matchId, parsed.question);
    res.status(200).json({
      answer: result.answer,
      grounded: result.grounded,
      refused: result.refused,
      provider: result.provider
    });
  })
);

// Supporting additive read-only endpoint: GET /api/matches/:id/history?limit=5
matchRouter.get(
  '/:id/history',
  asyncHandler(async (req, res) => {
    const matchId = req.params.id.trim();
    const rawLimit = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 5;
    const limit = Number.isFinite(rawLimit) ? Math.min(20, Math.max(1, rawLimit)) : 5;
    const matches = await getRecentCompletedDemoMatches(matchId, limit);
    res.status(200).json({ matches });
  })
);

// Supporting additive read-only endpoint: GET /api/matches/:id/history/:cycleId
matchRouter.get(
  '/:id/history/:cycleId',
  asyncHandler(async (req, res) => {
    const matchId = req.params.id.trim();
    const cycleId = req.params.cycleId.trim();
    if (!/^[a-zA-Z0-9_-]{3,120}$/.test(cycleId)) {
      throw new AppError(400, 'Invalid match cycle identifier.');
    }
    const detail = await getCompletedDemoMatchDetail(matchId, cycleId);
    if (!detail) {
      throw new AppError(404, `Completed match cycle '${cycleId}' not found.`);
    }
    res.status(200).json({ match: detail });
  })
);

// Exact contract: POST /api/matches/:id/simulate (Admin only)
matchRouter.post(
  '/:id/simulate',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const matchId = req.params.id.trim();
    const parsed = simulateActionSchema.parse(req.body);

    if (parsed.action === 'pause') {
      const match = await simulator.setPaused(matchId, true);
      res.status(200).json({ status: 'paused', match });
      return;
    }

    if (parsed.action === 'start') {
      const match = await simulator.setPaused(matchId, false);
      res.status(200).json({ status: 'running', match });
      return;
    }

    if (parsed.action === 'reset') {
      const match = await simulator.resetMatchCycle(matchId);
      res.status(200).json({ status: 'reset', match });
      return;
    }

    const { delivery, match } = await simulator.simulateOneBall(matchId);
    res.status(200).json({
      status: 'simulated',
      delivery,
      match
    });
  })
);
