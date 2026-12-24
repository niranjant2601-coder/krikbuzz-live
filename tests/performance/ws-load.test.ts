import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  clearTestDatabase,
  startTestHttpServer,
  startTestMongo,
  stopTestMongo
} from '../helpers/testDb.js';
import { simulator } from '../../server/src/services/simulator.service.js';

let serverHandle: Awaited<ReturnType<typeof startTestHttpServer>>;

beforeAll(async () => {
  await startTestMongo();
  serverHandle = await startTestHttpServer();
});

afterAll(async () => {
  await serverHandle.close();
  await stopTestMongo();
});

beforeEach(async () => {
  await clearTestDatabase();
  await simulator.ensureMatchExists('demo');
});

describe('M3 Performance – 50 Concurrent WebSocket Clients', () => {
  it('broadcasts every delivery to 50 simultaneous clients in <1s with 0 missing/dup/out-of-order', async () => {
    const CLIENT_COUNT = 50;
    const BALL_COUNT = 5;

    interface ClientTracker {
      ws: WebSocket;
      seqs: number[];
      latenciesMs: number[];
      replayDone: boolean;
    }

    const trackers: ClientTracker[] = await Promise.all(
      Array.from({ length: CLIENT_COUNT }, () =>
        new Promise<ClientTracker>((resolve, reject) => {
          const ws = new WebSocket(`${serverHandle.wsUrl}?matchId=demo&since=0`);
          const tracker: ClientTracker = { ws, seqs: [], latenciesMs: [], replayDone: false };
          ws.on('message', (data) => {
            const receivedAt = Date.now();
            const msg = JSON.parse(data.toString());
            if (msg.type === 'replay_complete') {
              tracker.replayDone = true;
            } else if (msg.type === 'ball') {
              tracker.seqs.push(msg.seq);
              tracker.latenciesMs.push(Math.max(0, receivedAt - msg.serverTimestamp));
            }
          });
          ws.once('open', () => resolve(tracker));
          ws.once('error', reject);
        })
      )
    );

    // Wait for all 50 clients to finish initial replay handshake
    const handshakeStart = Date.now();
    while (!trackers.every((t) => t.replayDone)) {
      if (Date.now() - handshakeStart > 5000) throw new Error('Clients failed to complete handshake');
      await new Promise((r) => setTimeout(r, 20));
    }

    for (let i = 0; i < BALL_COUNT; i++) {
      await simulator.simulateOneBall('demo');
      await new Promise((r) => setTimeout(r, 40));
    }

    const waitStart = Date.now();
    while (!trackers.every((t) => t.seqs.length >= BALL_COUNT)) {
      if (Date.now() - waitStart > 5000) break;
      await new Promise((r) => setTimeout(r, 20));
    }

    let missingEvents = 0;
    let duplicateEvents = 0;
    let outOfOrderEvents = 0;
    const allLatencies: number[] = [];

    const expected = [1, 2, 3, 4, 5];
    for (const t of trackers) {
      const seen = new Set<number>();
      let prev = 0;
      for (const s of t.seqs) {
        if (seen.has(s)) duplicateEvents += 1;
        seen.add(s);
        if (s < prev) outOfOrderEvents += 1;
        prev = s;
      }
      for (const e of expected) {
        if (!seen.has(e)) missingEvents += 1;
      }
      allLatencies.push(...t.latenciesMs);
      t.ws.close();
    }

    allLatencies.sort((a, b) => a - b);
    const avg = allLatencies.reduce((s, n) => s + n, 0) / Math.max(1, allLatencies.length);
    const p95 = allLatencies[Math.floor(allLatencies.length * 0.95)] ?? 0;
    const max = allLatencies[allLatencies.length - 1] ?? 0;

    console.info(
      `[WS-Load-Test] clients=${CLIENT_COUNT} balls=${BALL_COUNT} totalDeliveries=${allLatencies.length} ` +
        `missing=${missingEvents} duplicates=${duplicateEvents} outOfOrder=${outOfOrderEvents} ` +
        `latencyMs(avg=${avg.toFixed(1)}, p95=${p95}, max=${max})`
    );

    expect(missingEvents).toBe(0);
    expect(duplicateEvents).toBe(0);
    expect(outOfOrderEvents).toBe(0);
    expect(max).toBeLessThan(1000);
  });
});
