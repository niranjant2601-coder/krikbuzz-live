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

describe('M1 – Authentication & Role Authorization', () => {
  it('signs up a new user as fan even if role=admin is supplied', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({
        name: 'Sneha Roy',
        email: 'Sneha@Example.com',
        password: 'StrongPassword123',
        role: 'admin'
      });

    expect(res.status).toBe(201);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.user.email).toBe('sneha@example.com');
    expect(res.body.user.role).toBe('fan');
    expect(res.body.user.passwordHash).toBeUndefined();
  });

  it('prevents duplicate email registration with 409', async () => {
    await request(app)
      .post('/api/auth/signup')
      .send({ name: 'Fan One', email: 'dup@example.com', password: 'Password123!' })
      .expect(201);

    const res = await request(app)
      .post('/api/auth/signup')
      .send({ name: 'Fan Two', email: 'DUP@example.com', password: 'Password123!' });

    expect(res.status).toBe(409);
  });

  it('validates signup input and returns 400 for invalid payloads', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ name: 'A', email: 'not-an-email', password: '123' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Validation failed');
  });

  it('logs in valid user and rejects wrong password with 401', async () => {
    await createTestUser({ name: 'Rahul', email: 'rahul@example.com', password: 'CorrectPassword1!' });

    const ok = await request(app)
      .post('/api/auth/login')
      .send({ email: 'rahul@example.com', password: 'CorrectPassword1!' });
    expect(ok.status).toBe(200);
    expect(typeof ok.body.token).toBe('string');
    expect(ok.body.user.email).toBe('rahul@example.com');

    const bad = await request(app)
      .post('/api/auth/login')
      .send({ email: 'rahul@example.com', password: 'WrongPassword!' });
    expect(bad.status).toBe(401);
  });

  it('enforces auth and admin role on POST /api/matches/:id/simulate', async () => {
    const fan = await createTestUser({ name: 'Fan User', email: 'fan@example.com', role: 'fan' });
    const admin = await createTestUser({ name: 'Admin User', email: 'admin@example.com', role: 'admin' });

    // Unauthenticated -> 401
    await request(app).post('/api/matches/demo/simulate').expect(401);

    // Fan -> 403
    await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fan.token}`)
      .expect(403);

    // Admin -> 200
    const adminRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ action: 'tick' });

    expect(adminRes.status).toBe(200);
    expect(adminRes.body.status).toBe('simulated');
    expect(adminRes.body.delivery.seq).toBe(1);
  });

  it('returns current user on GET /api/auth/me and rejects invalid JWT', async () => {
    const fan = await createTestUser({ name: 'Me User', email: 'me@example.com', role: 'fan' });

    const ok = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${fan.token}`);
    expect(ok.status).toBe(200);
    expect(ok.body.user.email).toBe('me@example.com');

    await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer invalid.jwt.token')
      .expect(401);
  });
});
