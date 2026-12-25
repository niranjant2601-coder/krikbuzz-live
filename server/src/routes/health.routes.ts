import { Router } from 'express';
import { getEnv } from '../config/env.js';
import { getAiStats, isGeminiConfigured } from '../services/ai.service.js';
import { getPersistentBatchQuotaStatus } from '../services/batchCommentary.service.js';
import { commentaryQueue } from '../services/commentaryQueue.service.js';
import { simulator } from '../services/simulator.service.js';

export const healthRouter = Router();

// Exact required contract: GET /api/health -> {"status":"ok"}
healthRouter.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

// Honest AI status & quota telemetry (NEVER exposes credentials or future deliveries)
healthRouter.get('/ai/status', async (_req, res) => {
  const env = getEnv();
  const configured = isGeminiConfigured();
  let bufferDepth = 0;
  try {
    bufferDepth = await simulator.getPrivateBufferDepth(env.simulationMatchId);
  } catch {
    // Non-fatal if DB unavailable during health check
  }
  res.status(200).json({
    configured,
    commentaryMode: !env.geminiCommentaryEnabled
      ? 'disabled'
      : configured
        ? 'batch-pregeneration'
        : 'fallback',
    bufferDepth,
    queueDepth: commentaryQueue.getQueueDepth(),
    activeWorkers: commentaryQueue.getActiveWorkers(),
    batchQuota: await getPersistentBatchQuotaStatus(),
    stats: getAiStats()
  });
});
