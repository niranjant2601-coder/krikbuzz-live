import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  clearTestDatabase,
  createTestApp,
  startTestMongo,
  stopTestMongo
} from '../helpers/testDb.js';
import { simulator } from '../../server/src/services/simulator.service.js';
import { DeliveryModel } from '../../server/src/models/Delivery.js';
import { MatchModel } from '../../server/src/models/Match.js';
import { SequenceCounterModel } from '../../server/src/models/SequenceCounter.js';

async function seedHistoricalDeliveries(matchId: string, count: number): Promise<void> {
  const { delivery } = await simulator.simulateOneBall(matchId);
  if (count <= 1) return;
  const baseDoc = await DeliveryModel.findOne({ matchId, seq: delivery.seq }).lean();
  const extraDocs = [];
  for (let seq = 2; seq <= count; seq++) {
    const { _id, ...rest } = baseDoc!;
    void _id;
    extraDocs.push({
      ...rest,
      seq,
      serverTimestamp: rest.serverTimestamp + seq * 1000,
      timestamp: new Date(rest.timestamp.getTime() + seq * 1000)
    });
  }
  await DeliveryModel.insertMany(extraDocs, { ordered: true });
  await Promise.all([
    MatchModel.updateOne({ matchId }, { $set: { lastSeq: count } }),
    SequenceCounterModel.updateOne({ _id: `match:${matchId}` }, { $set: { seq: count } }, { upsert: true })
  ]);
}

const app = createTestApp();

beforeAll(async () => {
  await startTestMongo();
});

afterAll(async () => {
  await stopTestMongo();
});

beforeEach(async () => {
  await clearTestDatabase();
  await simulator.ensureMatchExists('demo');
});

describe('Required API Contracts', () => {
  it('GET /api/health returns exact {"status":"ok"}', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('GET /api/matches includes always-live demo match', async () => {
    const res = await request(app).get('/api/matches');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.matches)).toBe(true);
    expect(res.body.matches.some((m: any) => m.matchId === 'demo')).toBe(true);
  });

  it('GET /api/matches/:id/balls?since=<seq> returns balls strictly after seq in ascending order', async () => {
    await simulator.simulateOneBall('demo');
    await simulator.simulateOneBall('demo');
    await simulator.simulateOneBall('demo');
    await simulator.simulateOneBall('demo');

    const res = await request(app).get('/api/matches/demo/balls?since=2');
    expect(res.status).toBe(200);
    expect(res.body.balls.map((b: any) => b.seq)).toEqual([3, 4]);

    const badSince = await request(app).get('/api/matches/demo/balls?since=-5');
    expect(badSince.status).toBe(400);

    await request(app).get('/api/matches/nonexistent/balls?since=0').expect(404);
  });

  it('GET /api/matches/:id/leaderboard returns array response', async () => {
    const res = await request(app).get('/api/matches/demo/leaderboard');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.leaderboard)).toBe(true);
  });

  it('POST /api/matches/:id/ask returns {"answer":"..."}', async () => {
    await simulator.simulateOneBall('demo');
    const res = await request(app)
      .post('/api/matches/demo/ask')
      .send({ question: 'What is the current score?' });

    expect(res.status).toBe(200);
    expect(typeof res.body.answer).toBe('string');
    expect(res.body.answer.length).toBeGreaterThan(0);
  });

  it('supports bounded ?recent=120 and paginated ?limit= while preserving backward-compatible ?since=0', async () => {
    await seedHistoricalDeliveries('demo', 160);

    // Bounded initial load returns latest 120 in ascending seq order (41..160)
    const recentRes = await request(app).get('/api/matches/demo/balls?recent=120');
    expect(recentRes.status).toBe(200);
    expect(recentRes.body.balls).toHaveLength(120);
    expect(recentRes.body.balls[0].seq).toBe(41);
    expect(recentRes.body.balls[119].seq).toBe(160);

    // Combined ?since=140&recent=10 returns latest 10 strictly after 140 (151..160)
    const comboRes = await request(app).get('/api/matches/demo/balls?since=140&recent=10');
    expect(comboRes.status).toBe(200);
    expect(comboRes.body.balls.map((b: any) => b.seq)).toEqual([
      151, 152, 153, 154, 155, 156, 157, 158, 159, 160
    ]);

    // Paginated ascending replay (?since=0&limit=50, then ?since=50&limit=50)
    const page1 = await request(app).get('/api/matches/demo/balls?since=0&limit=50');
    expect(page1.status).toBe(200);
    expect(page1.body.balls).toHaveLength(50);
    expect(page1.body.balls[0].seq).toBe(1);
    expect(page1.body.balls[49].seq).toBe(50);

    const page2 = await request(app).get('/api/matches/demo/balls?since=50&limit=50');
    expect(page2.status).toBe(200);
    expect(page2.body.balls).toHaveLength(50);
    expect(page2.body.balls[0].seq).toBe(51);
    expect(page2.body.balls[49].seq).toBe(100);

    // Backward-compatible contract: ?since=0 without recent/limit returns ALL 160 deliveries
    const allRes = await request(app).get('/api/matches/demo/balls?since=0');
    expect(allRes.status).toBe(200);
    expect(allRes.body.balls).toHaveLength(160);
    expect(allRes.body.balls[0].seq).toBe(1);
    expect(allRes.body.balls[159].seq).toBe(160);

    // Validation bounds
    await request(app).get('/api/matches/demo/balls?recent=0').expect(400);
    await request(app).get('/api/matches/demo/balls?recent=201').expect(400);
    await request(app).get('/api/matches/demo/balls?limit=0').expect(400);
    await request(app).get('/api/matches/demo/balls?limit=501').expect(400);
  });
});
