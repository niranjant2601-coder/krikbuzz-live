import { connectDatabase, disconnectDatabase } from '../config/db.js';
import { getEnv } from '../config/env.js';
import { simulator } from '../services/simulator.service.js';

async function seedDemo() {
  const env = getEnv();
  if (!env.mongodbUri) {
    throw new Error('MONGODB_URI is required to seed demo match.');
  }
  await connectDatabase(env.mongodbUri);
  const match = await simulator.ensureMatchExists(env.simulationMatchId);
  console.log(`[SeedDemo] Match '${match.matchId}' ready (cycle=${match.currentCycleId}, lastSeq=${match.lastSeq}).`);
  await disconnectDatabase();
}

seedDemo().catch((err) => {
  console.error('[SeedDemo] Failed:', err.message);
  process.exit(1);
});
