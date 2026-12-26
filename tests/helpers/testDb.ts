import http from 'http';
import bcrypt from 'bcryptjs';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../../server/src/app.js';
import { connectDatabase, disconnectDatabase } from '../../server/src/config/db.js';
import { UserModel } from '../../server/src/models/User.js';
import { MatchModel } from '../../server/src/models/Match.js';
import { MatchCycleModel } from '../../server/src/models/MatchCycle.js';
import { DeliveryModel } from '../../server/src/models/Delivery.js';
import { PredictionModel } from '../../server/src/models/Prediction.js';
import { ChatMessageModel } from '../../server/src/models/ChatMessage.js';
import { AiCommentaryModel } from '../../server/src/models/AiCommentary.js';
import { AiQuotaUsageModel } from '../../server/src/models/AiQuotaUsage.js';
import { ExternalApiQuotaModel } from '../../server/src/models/ExternalApiQuota.js';
import { PrivateStagedDeliveryModel } from '../../server/src/models/PrivateStagedDelivery.js';
import { SequenceCounterModel } from '../../server/src/models/SequenceCounter.js';
import { setTestBatchAdapter, resetBatchQuotaStateForTest } from '../../server/src/services/batchCommentary.service.js';
import { signAuthToken } from '../../server/src/middleware/auth.middleware.js';
import { simulator } from '../../server/src/services/simulator.service.js';
import { resetChatRateLimiters } from '../../server/src/services/chat.service.js';
import { setTestAiOverrides } from '../../server/src/services/ai.service.js';
import { commentaryQueue } from '../../server/src/services/commentaryQueue.service.js';
import { wsHub } from '../../server/src/ws/hub.js';

let mongod: MongoMemoryServer | null = null;

export async function startTestMongo(): Promise<string> {
  if (!mongod) {
    mongod = await MongoMemoryServer.create();
  }
  const uri = mongod.getUri();
  await connectDatabase(uri);
  // Ensure indexes are built so unique constraints trigger deterministically
  await Promise.all([
    UserModel.syncIndexes(),
    MatchModel.syncIndexes(),
    MatchCycleModel.syncIndexes(),
    DeliveryModel.syncIndexes(),
    PredictionModel.syncIndexes(),
    ChatMessageModel.syncIndexes(),
    AiCommentaryModel.syncIndexes(),
    PrivateStagedDeliveryModel.syncIndexes(),
    SequenceCounterModel.syncIndexes()
  ]);
  return uri;
}

export async function stopTestMongo(): Promise<void> {
  await disconnectDatabase();
  if (mongod) {
    await mongod.stop();
    mongod = null;
  }
}

export async function clearTestDatabase(): Promise<void> {
  resetChatRateLimiters();
  setTestAiOverrides({ adapter: null, moderator: null });
  setTestBatchAdapter(null);
  resetBatchQuotaStateForTest();
  commentaryQueue.clear();
  await Promise.all([
    UserModel.deleteMany({}),
    MatchModel.deleteMany({}),
    MatchCycleModel.deleteMany({}),
    DeliveryModel.deleteMany({}),
    PredictionModel.deleteMany({}),
    ChatMessageModel.deleteMany({}),
    AiCommentaryModel.deleteMany({}),
    AiQuotaUsageModel.deleteMany({}),
    ExternalApiQuotaModel.deleteMany({}),
    PrivateStagedDeliveryModel.deleteMany({}),
    SequenceCounterModel.deleteMany({})
  ]);
}

export async function createTestUser(params: {
  name: string;
  email: string;
  password?: string;
  role?: 'fan' | 'admin';
}) {
  const password = params.password ?? 'Password123!';
  const passwordHash = await bcrypt.hash(password, 6);
  const doc = await UserModel.create({
    name: params.name,
    email: params.email.toLowerCase(),
    passwordHash,
    role: params.role ?? 'fan'
  });
  const token = signAuthToken({
    id: String(doc._id),
    email: doc.email,
    role: doc.role,
    name: doc.name
  });
  return { user: doc, id: String(doc._id), token, password };
}

export function createTestApp() {
  return createApp();
}

export async function startTestHttpServer(): Promise<{
  server: http.Server;
  port: number;
  baseUrl: string;
  wsUrl: string;
  close: () => Promise<void>;
}> {
  const app = createApp();
  const server = http.createServer(app);
  wsHub.setSnapshotProvider(async (matchId) => {
    const summary = await simulator.getMatchSummary(matchId);
    if (!summary) return null;
    return {
      type: 'snapshot',
      match: summary,
      replayedCount: 0,
      lastSeq: summary.lastSeq
    };
  });
  wsHub.attach(server);

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as { port: number };
  const port = address.port;

  return {
    server,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    close: async () => {
      await wsHub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}
