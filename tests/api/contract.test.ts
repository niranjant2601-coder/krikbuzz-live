import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  clearTestDatabase,
  createTestApp,
  startTestMongo,
  stopTestMongo
} from '../helpers/testDb.js';
import { simulator } from '../../server/src/services/simulator.service.js';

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
});
