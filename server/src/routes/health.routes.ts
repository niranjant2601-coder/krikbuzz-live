import { Router } from 'express';
import { getEnv } from '../config/env.js';
import { getAiStats, isGeminiConfigured, sanitizeAiStatusMessage } from '../services/ai.service.js';
import { getPersistentBatchQuotaStatus } from '../services/batchCommentary.service.js';
import { commentaryQueue } from '../services/commentaryQueue.service.js';
import { simulator } from '../services/simulator.service.js';

export const healthRouter = Router();

// Exact required contract: GET /api/health -> {"status":"ok"}
healthRouter.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

// Sanitized operational AI status & quota telemetry (NEVER exposes credentials, raw dumps, or future deliveries)
healthRouter.get('/ai/status', async (_req, res) => {
  const env = getEnv();
  const configured = isGeminiConfigured();
  let bufferDepth = 0;
  try {
    bufferDepth = await simulator.getPrivateBufferDepth(env.simulationMatchId);
  } catch {
    // Non-fatal if DB unavailable during health check
  }
  const rawStats = getAiStats();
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
    stats: {
      ...rawStats,
      lastError: sanitizeAiStatusMessage(rawStats.lastError)
    }
  });
});
