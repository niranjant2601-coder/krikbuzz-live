import http from 'http';
import { createApp } from './app.js';
import { connectDatabase, disconnectDatabase } from './config/db.js';
import { assertServerSecrets, getEnv } from './config/env.js';
import { simulator } from './services/simulator.service.js';
import { wsHub } from './ws/hub.js';

async function bootstrap() {
  assertServerSecrets();
  const env = getEnv();

  await connectDatabase(env.mongodbUri);
  console.log('[DB] Connected to MongoDB.');

  await simulator.ensureMatchExists(env.simulationMatchId);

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

  server.listen(env.port, () => {
    console.log(`[Server] Krikbuzz Live API listening on http://localhost:${env.port}`);
    console.log(`[WS] WebSocket hub attached at ws://localhost:${env.port}/ws?matchId=${env.simulationMatchId}&since=0`);
    if (!env.geminiApiKey || env.geminiApiKey.includes('your-gemini-api-key')) {
      console.warn(
        '[AI] GEMINI_API_KEY is not configured. Commentary will use factual fallback, Ask the Match will use deterministic stats, and Chat moderation will safely return HTTP 503.'
      );
    }
  });

  await simulator.startLoop();
  console.log(`[Simulator] Continuous simulation active for match '${env.simulationMatchId}' every ~${env.simulationIntervalMs}ms.`);

  const shutdown = async (signal: string) => {
    console.log(`\n[Server] Received ${signal}. Shutting down gracefully...`);
    await simulator.stopLoop();
    await wsHub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await disconnectDatabase();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  console.error('[Bootstrap] Fatal startup error:', err);
  process.exit(1);
});
