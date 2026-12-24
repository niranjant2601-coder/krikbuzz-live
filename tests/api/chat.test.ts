import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  clearTestDatabase,
  createTestApp,
  createTestUser,
  startTestMongo,
  stopTestMongo
} from '../helpers/testDb.js';
import { simulator } from '../../server/src/services/simulator.service.js';
import { setTestAiOverrides } from '../../server/src/services/ai.service.js';
import { ChatMessageModel } from '../../server/src/models/ChatMessage.js';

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

describe('M5 – Fan Chat, Rate Limiting & AI Moderation', () => {
  it('persists approved messages and returns history', async () => {
    const fan = await createTestUser({ name: 'Chatter', email: 'chat@example.com' });
    setTestAiOverrides({
      moderator: async () => ({ allowed: true, reason: 'ok', provider: 'test-override' })
    });

    const post = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ text: 'What a thrilling match!' });

    expect(post.status).toBe(201);
    expect(post.body.message.userName).toBe('Chatter');
    expect(post.body.message.text).toBe('What a thrilling match!');

    const hist = await request(app).get('/api/matches/demo/chat');
    expect(hist.status).toBe(200);
    expect(hist.body.messages).toHaveLength(1);
  });

  it('rejects abusive messages with HTTP 422 and never persists them', async () => {
    const fan = await createTestUser({ name: 'Troller', email: 'troll@example.com' });
    setTestAiOverrides({
      moderator: async (text) => {
        if (text.toLowerCase().includes('idiot')) {
          return { allowed: false, reason: 'Personal insult / abusive language', provider: 'test-override' };
        }
        return { allowed: true, reason: 'ok', provider: 'test-override' };
      }
    });

    const res = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ text: 'You idiot bow better' });

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('MODERATION_REJECTED');

    const storedCount = await ChatMessageModel.countDocuments({ matchId: 'demo' });
    expect(storedCount).toBe(0);
  });

  it('fails closed with HTTP 503 when AI moderation is unavailable (never silently approves)', async () => {
    const fan = await createTestUser({ name: 'OfflineMod', email: 'offmod@example.com' });
    setTestAiOverrides({
      moderator: async () => {
        throw new Error('Moderation AI service unavailable (simulated 503 outage).');
      }
    });
    const res = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ text: 'Hello everyone!' });

    expect(res.status).toBe(503);
    expect(res.body.code).toBe('MODERATION_UNAVAILABLE');
    expect(await ChatMessageModel.countDocuments({ matchId: 'demo' })).toBe(0);
  });

  it('blocks duplicate messages within 5s with 409', async () => {
    const fan = await createTestUser({ name: 'Repeater', email: 'repeat@example.com' });
    setTestAiOverrides({
      moderator: async () => ({ allowed: true, reason: 'ok', provider: 'test-override' })
    });

    await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ text: 'Go Strikers!' })
      .expect(201);

    const dup = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ text: 'Go Strikers!' });

    expect(dup.status).toBe(409);
  });

  it('enforces rolling rate limit of 5 messages per 10 seconds with HTTP 429 and Retry-After', async () => {
    const fan = await createTestUser({ name: 'Spammer', email: 'spam@example.com' });
    setTestAiOverrides({
      moderator: async () => ({ allowed: true, reason: 'ok', provider: 'test-override' })
    });

    for (let i = 1; i <= 5; i++) {
      await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ text: `Unique cheer message #${i}` })
        .expect(201);
    }

    const sixth = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ text: 'Sixth message should be blocked' });

    expect(sixth.status).toBe(429);
    expect(sixth.body.code).toBe('RATE_LIMITED');
    expect(sixth.headers['retry-after']).toBeDefined();
  });
});
