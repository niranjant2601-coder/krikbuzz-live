import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  clearTestDatabase,
  startTestHttpServer,
  startTestMongo,
  stopTestMongo
} from '../helpers/testDb.js';
import { simulator } from '../../server/src/services/simulator.service.js';
import { DeliveryModel } from '../../server/src/models/Delivery.js';
import { MatchModel } from '../../server/src/models/Match.js';
import { SequenceCounterModel } from '../../server/src/models/SequenceCounter.js';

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
    const replayDone = reconnecting.messages.find((m) => m.type === 'replay_complete');
    expect(replayDone).toBeDefined();
    // Must include all deliveries sent before replay_complete (DB cursor replay + buffered live balls)
    const ballsBeforeComplete = reconnecting.messages
      .slice(0, reconnecting.messages.indexOf(replayDone))
      .filter((m) => m.type === 'ball').length;
    expect(replayDone.replayedCount).toBe(ballsBeforeComplete);
    reconnecting.ws.close();
  });

  it('streams replay exceeding 120 missed deliveries via cursor with concurrent live balls (0 missing/dup/ooo)', async () => {
    // Seed 160 historical deliveries (seq 1..160)
    const { delivery } = await simulator.simulateOneBall('demo');
    const baseDoc = await DeliveryModel.findOne({ matchId: 'demo', seq: delivery.seq }).lean();
    const extraDocs = [];
    for (let seq = 2; seq <= 160; seq++) {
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
      MatchModel.updateOne({ matchId: 'demo' }, { $set: { lastSeq: 160 } }),
      SequenceCounterModel.updateOne({ _id: 'match:demo' }, { $set: { seq: 160 } }, { upsert: true })
    ]);

    // Reconnect from seq=10 -> 150 missed balls (11..160) while live balls 161 & 162 arrive concurrently
    const reconnecting = await connectClient(`${serverHandle.wsUrl}?matchId=demo&since=10`);
    const live1 = simulator.simulateOneBall('demo');
    await waitFor(() => reconnecting.messages.some((m) => m.type === 'replay_complete'), 8000);
    await live1;
    await simulator.simulateOneBall('demo');

    await waitFor(() => reconnecting.messages.filter((m) => m.type === 'ball').length >= 152, 8000);

    const receivedSeqs = reconnecting.messages
      .filter((m) => m.type === 'ball')
      .map((m) => m.seq);

    const expected = Array.from({ length: 152 }, (_, i) => i + 11);
    expect(receivedSeqs).toEqual(expected);
    reconnecting.ws.close();
  });
});
