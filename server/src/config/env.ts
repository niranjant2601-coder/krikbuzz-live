import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load root .env if present, then local server/.env without overriding existing process.env.
// Never load local real credentials during automated test runs (NODE_ENV=test / VITEST).
if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
  dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
  dotenv.config({ path: path.resolve(__dirname, '../../.env') });
}

function parseIntEnv(key: string, fallback: number): number {
  const raw = process.env[key];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getEnv() {
  return {
    nodeEnv: process.env.NODE_ENV || 'development',
    port: parseIntEnv('PORT', 5000),
    corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
    mongodbUri: process.env.MONGODB_URI || '',
    jwtSecret: process.env.JWT_SECRET || '',
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
    simulationEnabled: process.env.SIMULATION_ENABLED !== 'false',
    simulationIntervalMs: parseIntEnv('SIMULATION_INTERVAL_MS', 2500),
    simulationMatchId: process.env.SIMULATION_MATCH_ID || 'demo',
    simulationOversPerInnings: parseIntEnv('SIMULATION_OVERS_PER_INNINGS', 5),
    simulationLockTtlMs: parseIntEnv('SIMULATION_LOCK_TTL_MS', 15000),
    geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
    geminiModel: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    geminiTimeoutMs: parseIntEnv('GEMINI_TIMEOUT_MS', 8000),
    geminiMaxRetries: Number.parseInt(process.env.GEMINI_MAX_RETRIES || '2', 10) || 2,
    geminiConcurrency: parseIntEnv('GEMINI_CONCURRENCY', 2),
    geminiCommentaryEnabled: process.env.GEMINI_COMMENTARY_ENABLED !== 'false',
    geminiCommentaryBatchSize: Math.min(120, Math.max(1, parseIntEnv('GEMINI_COMMENTARY_BATCH_SIZE', 120))),
    geminiCommentaryBatchRefillAt: Math.min(60, Math.max(1, parseIntEnv('GEMINI_COMMENTARY_BATCH_REFILL_AT', 30))),
    geminiCommentaryDailyBudget: parseIntEnv('GEMINI_COMMENTARY_DAILY_BUDGET', 300),
    geminiTotalDailyBudget: parseIntEnv('GEMINI_TOTAL_DAILY_BUDGET', 500),
    geminiBatchTimeoutMs: parseIntEnv('GEMINI_BATCH_TIMEOUT_MS', 45000),
    chatRateLimitMax: parseIntEnv('CHAT_RATE_LIMIT_MAX', 5),
    chatRateLimitWindowMs: parseIntEnv('CHAT_RATE_LIMIT_WINDOW_MS', 10000),
    adminEmail: (process.env.ADMIN_EMAIL || '').trim().toLowerCase(),
    adminPassword: process.env.ADMIN_PASSWORD || '',
    adminName: process.env.ADMIN_NAME || 'Match Admin',
    demoFanEmail: (process.env.DEMO_FAN_EMAIL || '').trim().toLowerCase(),
    demoFanPassword: process.env.DEMO_FAN_PASSWORD || '',
    demoFanName: process.env.DEMO_FAN_NAME || 'Demo Fan',
    cricketDataProvider: (process.env.CRICKET_DATA_PROVIDER || 'cricketdata').trim().toLowerCase(),
    cricketApiKey: (process.env.CRICKET_API_KEY || '').trim(),
    externalCricketBaseUrl: (process.env.EXTERNAL_CRICKET_BASE_URL || 'https://api.cricapi.com/v1').replace(/\/$/, ''),
    externalCricketDailyBudget: parseIntEnv('EXTERNAL_CRICKET_DAILY_BUDGET', 90),
    externalCricketCacheTtlMs: parseIntEnv('EXTERNAL_CRICKET_CACHE_TTL_MS', 900000),
    externalCricketScorecardTtlMs: parseIntEnv('EXTERNAL_CRICKET_SCORECARD_TTL_MS', 300000),
    externalCricketTimeoutMs: parseIntEnv('EXTERNAL_CRICKET_TIMEOUT_MS', 8000)
  };
}

export function assertServerSecrets() {
  const env = getEnv();
  if (!env.jwtSecret || env.jwtSecret.length < 16) {
    throw new Error('JWT_SECRET must be configured with at least 16 characters.');
  }
  if (!env.mongodbUri && env.nodeEnv !== 'test') {
    throw new Error('MONGODB_URI must be configured.');
  }
}
