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

function connectClient(url: string): Promise<{ ws: WebSocket; messages: any[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: any[] = [];
    ws.on('message', (data) => {
      try {
        messages.push(JSON.parse(data.toString()));
      } catch {
        // ignore
      }
    });
    ws.once('open', () => resolve({ ws, messages }));
    ws.once('error', reject);
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting for condition after ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('M3 – WebSocket Live Delivery, Replay & Heartbeats', () => {
  it('delivers live ball JSON with increasing seq and responds to ping', async () => {
    const client = await connectClient(`${serverHandle.wsUrl}?matchId=demo&since=0`);

    await waitFor(() => client.messages.some((m) => m.type === 'replay_complete'));

    client.ws.send(JSON.stringify({ type: 'ping' }));
    await waitFor(() => client.messages.some((m) => m.type === 'pong'));

    await simulator.simulateOneBall('demo');
    await simulator.simulateOneBall('demo');

    await waitFor(() => client.messages.filter((m) => m.type === 'ball').length === 2);

    const ballSeqs = client.messages.filter((m) => m.type === 'ball').map((m) => m.seq);
    expect(ballSeqs).toEqual([1, 2]);
    client.ws.close();
  });

  it('replays missed balls strictly in order without duplicates on reconnect', async () => {
    // Emit 5 balls before reconnecting client joins
    for (let i = 0; i < 5; i++) {
      await simulator.simulateOneBall('demo');
    }

    // Reconnect client claims last seen seq = 2 -> must receive 3, 4, 5 in order
    const reconnecting = await connectClient(`${serverHandle.wsUrl}?matchId=demo&since=2`);

    // Simultaneously emit ball 6 to exercise live-during-replay buffering
    const simPromise = simulator.simulateOneBall('demo');

    await waitFor(() => reconnecting.messages.some((m) => m.type === 'replay_complete'));
    await simPromise;

    await waitFor(() => reconnecting.messages.filter((m) => m.type === 'ball').length >= 4);

    // Emit ball 7 after replay finished
    await simulator.simulateOneBall('demo');
    await waitFor(() => reconnecting.messages.filter((m) => m.type === 'ball').length === 5);

    const receivedSeqs = reconnecting.messages
      .filter((m) => m.type === 'ball')
      .map((m) => m.seq);

    expect(receivedSeqs).toEqual([3, 4, 5, 6, 7]);
    reconnecting.ws.close();
  });
});
