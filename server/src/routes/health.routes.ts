import { Router } from 'express';
import { getAiStats, isGeminiConfigured } from '../services/ai.service.js';
import { commentaryQueue } from '../services/commentaryQueue.service.js';

export const healthRouter = Router();

// Exact required contract: GET /api/health -> {"status":"ok"}
healthRouter.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

// Honest AI status telemetry (no credentials exposed)
healthRouter.get('/ai/status', (_req, res) => {
  res.status(200).json({
    configured: isGeminiConfigured(),
    queueDepth: commentaryQueue.getQueueDepth(),
    activeWorkers: commentaryQueue.getActiveWorkers(),
    stats: getAiStats()
  });
});
