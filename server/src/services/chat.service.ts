import mongoose from 'mongoose';
import type { ChatMessagePayload, PublicUser } from '@krikbuzz/shared';
import { getEnv } from '../config/env.js';
import { MatchModel } from '../models/Match.js';
import { ChatMessageModel } from '../models/ChatMessage.js';
import { AppError } from '../utils/errors.js';
import { wsHub } from '../ws/hub.js';
import { moderateChatMessage } from './ai.service.js';
import { RollingWindowRateLimiter } from './rateLimit.service.js';

let rateLimiter: RollingWindowRateLimiter | null = null;
const recentMessagesByUser = new Map<string, { text: string; at: number }>();

export function getChatRateLimiter(): RollingWindowRateLimiter {
  if (!rateLimiter) {
    const env = getEnv();
    rateLimiter = new RollingWindowRateLimiter(env.chatRateLimitMax, env.chatRateLimitWindowMs);
  }
  return rateLimiter;
}

export function resetChatRateLimiters(): void {
  rateLimiter?.reset();
  rateLimiter = null;
  recentMessagesByUser.clear();
}

function toChatPayload(doc: any): ChatMessagePayload {
  return {
    id: String(doc._id),
    matchId: doc.matchId,
    matchCycleId: doc.matchCycleId,
    userId: String(doc.userId),
    userName: doc.userName,
    userRole: doc.userRole,
    text: doc.text,
    createdAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : String(doc.createdAt)
  };
}

export async function getRecentChatMessages(
  matchId: string,
  limit = 60
): Promise<ChatMessagePayload[]> {
  const docs = await ChatMessageModel.find({ matchId })
    .sort({ createdAt: -1 })
    .limit(Math.min(100, Math.max(1, limit)))
    .lean();

  return docs.reverse().map(toChatPayload);
}

export async function postChatMessage(params: {
  matchId: string;
  user: PublicUser;
  text: string;
}): Promise<ChatMessagePayload> {
  const match = await MatchModel.findOne({ matchId: params.matchId }).select('matchId currentCycleId').lean();
  if (!match) {
    throw new AppError(404, `Match '${params.matchId}' not found.`);
  }

  const normalized = params.text.trim().replace(/\s+/g, ' ');
  if (!normalized) {
    throw new AppError(400, 'Message cannot be empty.');
  }

  // 1. Enforce rolling rate limit (max 5 messages per 10 seconds per user)
  const limitKey = `${params.matchId}:${params.user.id}`;
  const rateCheck = getChatRateLimiter().checkAndConsume(limitKey);
  if (!rateCheck.allowed) {
    throw new AppError(
      429,
      `Rate limit exceeded. Maximum ${getEnv().chatRateLimitMax} messages per ${Math.round(getEnv().chatRateLimitWindowMs / 1000)} seconds. Please wait ${rateCheck.retryAfterSeconds}s.`,
      'RATE_LIMITED',
      { retryAfterSeconds: rateCheck.retryAfterSeconds }
    );
  }

  // 2. Duplicate message spam prevention within 5 seconds
  const now = Date.now();
  const prev = recentMessagesByUser.get(limitKey);
  if (prev && prev.text.toLowerCase() === normalized.toLowerCase() && now - prev.at < 5000) {
    throw new AppError(409, 'Duplicate message detected. Please wait a moment before reposting.', 'DUPLICATE_MESSAGE');
  }

  // 3. Genuine Gemini AI moderation (fail closed if AI unavailable!)
  let verdict;
  try {
    verdict = await moderateChatMessage(normalized);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Moderation service error';
    console.error('[ChatService] Moderation unavailable (failing closed):', detail);
    throw new AppError(
      503,
      'Chat moderation service is temporarily unavailable. Your message was not posted.',
      'MODERATION_UNAVAILABLE'
    );
  }

  if (!verdict.allowed) {
    throw new AppError(
      422,
      `Message blocked by AI moderation: ${verdict.reason}`,
      'MODERATION_REJECTED',
      { reason: verdict.reason }
    );
  }

  // 4. Persist approved message and broadcast to match room
  const created = await ChatMessageModel.create({
    matchId: params.matchId,
    matchCycleId: match.currentCycleId,
    userId: new mongoose.Types.ObjectId(params.user.id),
    userName: params.user.name,
    userRole: params.user.role,
    text: normalized
  });

  recentMessagesByUser.set(limitKey, { text: normalized, at: now });

  const payload = toChatPayload(created);
  wsHub.broadcast(params.matchId, {
    type: 'chat',
    message: payload
  });

  return payload;
}
