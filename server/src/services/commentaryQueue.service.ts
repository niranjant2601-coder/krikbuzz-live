import type { DeliveryPayload } from '@krikbuzz/shared';
import { getEnv } from '../config/env.js';
import { AiCommentaryModel } from '../models/AiCommentary.js';
import { DeliveryModel } from '../models/Delivery.js';
import { wsHub } from '../ws/hub.js';
import { generateSingleBallCommentary } from './ai.service.js';

interface CommentaryJob {
  delivery: DeliveryPayload;
  key: string;
}

/**
 * Asynchronous background queue for generating single-ball AI commentary.
 *
 * Guarantees:
 * - Scoreboard broadcasts NEVER wait for AI latency.
 * - Bounded concurrency prevents flooding Gemini API.
 * - Deduplicates jobs by `${matchId}:${seq}` so each ball is generated once.
 * - Persists result in `AiCommentary` and updates `Delivery.commentary`.
 * - Broadcasts `{ type: 'commentary', matchId, seq, commentary, source }` over WebSocket.
 */
export class CommentaryQueueService {
  private readonly queue: CommentaryJob[] = [];
  private readonly queuedOrProcessed = new Set<string>();
  private activeWorkers = 0;
  private readonly maxQueueSize = 150;

  enqueue(delivery: DeliveryPayload): void {
    const key = `${delivery.matchId}:${delivery.seq}`;
    if (this.queuedOrProcessed.has(key)) return;

    this.queuedOrProcessed.add(key);

    // Prevent unbounded memory growth of dedupe set
    if (this.queuedOrProcessed.size > 5000) {
      const first = this.queuedOrProcessed.values().next().value;
      if (first) this.queuedOrProcessed.delete(first);
    }

    // If queue is backed up, drop oldest pending job (scoreboard unaffected; delivery still persisted)
    if (this.queue.length >= this.maxQueueSize) {
      this.queue.shift();
    }

    this.queue.push({ delivery, key });
    this.pump();
  }

  private pump(): void {
    const concurrency = Math.max(1, getEnv().geminiConcurrency);
    while (this.activeWorkers < concurrency && this.queue.length > 0) {
      const job = this.queue.shift()!;
      this.activeWorkers += 1;
      void this.processJob(job).finally(() => {
        this.activeWorkers -= 1;
        this.pump();
      });
    }
  }

  private async processJob(job: CommentaryJob): Promise<void> {
    const { delivery } = job;
    try {
      // Check DB first to avoid duplicate generation across restarts
      const existing = await AiCommentaryModel.findOne({
        matchId: delivery.matchId,
        seq: delivery.seq
      }).lean();

      if (existing) {
        return;
      }

      const result = await generateSingleBallCommentary(delivery);

      await AiCommentaryModel.updateOne(
        { matchId: delivery.matchId, seq: delivery.seq },
        {
          $setOnInsert: {
            matchId: delivery.matchId,
            matchCycleId: delivery.matchCycleId,
            seq: delivery.seq,
            commentary: result.text,
            source: result.source,
            model: result.model,
            attempts: result.attempts,
            latencyMs: result.latencyMs,
            errorMessage: result.errorMessage
          }
        },
        { upsert: true }
      );

      await DeliveryModel.updateOne(
        { matchId: delivery.matchId, seq: delivery.seq },
        {
          $set: {
            commentary: result.text,
            commentarySource: result.source
          }
        }
      );

      wsHub.broadcast(delivery.matchId, {
        type: 'commentary',
        matchId: delivery.matchId,
        seq: delivery.seq,
        commentary: result.text,
        source: result.source
      });
    } catch (err) {
      // Allow retry if persistence failed transiently
      this.queuedOrProcessed.delete(job.key);
      console.error(`[CommentaryQueue] Failed for ${job.key}:`, err);
    }
  }

  getQueueDepth(): number {
    return this.queue.length;
  }

  getActiveWorkers(): number {
    return this.activeWorkers;
  }

  clear(): void {
    this.queue.length = 0;
    this.queuedOrProcessed.clear();
  }
}

export const commentaryQueue = new CommentaryQueueService();
