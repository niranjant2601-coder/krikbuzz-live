import type { Server as HttpServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import type { DeliveryPayload, ServerWsMessage } from '@krikbuzz/shared';
import { DeliveryModel } from '../models/Delivery.js';

interface ManagedClient {
  ws: WebSocket;
  matchId: string;
  isAlive: boolean;
  isReplaying: boolean;
  lastSentSeq: number;
  ballBuffer: Array<{ type: 'ball' } & DeliveryPayload>;
  eventBuffer: ServerWsMessage[];
}

function toDeliveryPayload(doc: any): DeliveryPayload {
  return {
    id: String(doc._id),
    matchId: doc.matchId,
    matchCycleId: doc.matchCycleId,
    seq: doc.seq,
    innings: doc.innings,
    over: doc.over,
    overNumber: doc.overNumber,
    ballInOver: doc.ballInOver,
    oversDisplay: doc.oversDisplay,
    legalBall: doc.legalBall,
    extraType: doc.extraType,
    extraRuns: doc.extraRuns,
    runsBat: doc.runsBat,
    totalRuns: doc.totalRuns,
    isBoundaryFour: doc.isBoundaryFour,
    isBoundarySix: doc.isBoundarySix,
    isWicket: doc.isWicket,
    wicketType: doc.wicketType ?? null,
    dismissedPlayer: doc.dismissedPlayer,
    battingTeam: doc.battingTeam,
    bowlingTeam: doc.bowlingTeam,
    striker: doc.striker,
    nonStriker: doc.nonStriker,
    bowler: doc.bowler,
    inningsRuns: doc.inningsRuns,
    inningsWickets: doc.inningsWickets,
    inningsLegalBalls: doc.inningsLegalBalls,
    runRate: doc.runRate,
    requiredRunRate: doc.requiredRunRate ?? null,
    target: doc.target ?? null,
    commentary: doc.commentary ?? null,
    commentarySource: doc.commentarySource ?? 'pending',
    eventLabel: doc.eventLabel,
    matchStatus: doc.matchStatus,
    resultText: doc.resultText ?? null,
    timestamp: doc.timestamp instanceof Date ? doc.timestamp.toISOString() : String(doc.timestamp),
    serverTimestamp: doc.serverTimestamp
  };
}

export class MatchWebSocketHub {
  private wss: WebSocketServer | null = null;
  private readonly rooms = new Map<string, Set<ManagedClient>>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private readonly heartbeatIntervalMs: number;
  private snapshotProvider?: (matchId: string) => Promise<ServerWsMessage | null>;

  constructor(heartbeatIntervalMs = 25000) {
    this.heartbeatIntervalMs = heartbeatIntervalMs;
  }

  setSnapshotProvider(provider: (matchId: string) => Promise<ServerWsMessage | null>): void {
    this.snapshotProvider = provider;
  }

  attach(httpServer: HttpServer): void {
    if (this.wss) return;

    this.wss = new WebSocketServer({ server: httpServer, path: '/ws' });

    this.wss.on('connection', (ws, req) => {
      const url = new URL(req.url ?? '/ws', 'http://localhost');
      const matchId = (url.searchParams.get('matchId') || 'demo').trim();
      const rawSince = url.searchParams.get('since');
      const parsedSince = rawSince !== null && rawSince !== '' ? Number.parseInt(rawSince, 10) : null;
      const sinceSeq =
        parsedSince !== null && Number.isFinite(parsedSince) && parsedSince >= 0 ? parsedSince : null;

      if (!matchId || matchId.length > 64) {
        this.safeSend(ws, { type: 'error', message: 'Invalid matchId parameter.' });
        ws.close(4000, 'Invalid matchId');
        return;
      }

      const client: ManagedClient = {
        ws,
        matchId,
        isAlive: true,
        isReplaying: true,
        lastSentSeq: sinceSeq ?? 0,
        ballBuffer: [],
        eventBuffer: []
      };

      this.addClient(client);

      ws.on('pong', () => {
        client.isAlive = true;
      });

      ws.on('message', (data) => {
        try {
          const text = data.toString();
          const parsed = JSON.parse(text);
          if (parsed && parsed.type === 'ping') {
            this.safeSend(ws, { type: 'pong', ts: Date.now() });
          }
        } catch {
          // Ignore malformed client control messages
        }
      });

      ws.on('close', () => {
        this.removeClient(client);
      });

      ws.on('error', () => {
        this.removeClient(client);
      });

      // Perform race-free replay-to-live transition
      void this.performReplayAndAttachLive(client, sinceSeq);
    });

    this.heartbeatTimer = setInterval(() => {
      for (const clients of this.rooms.values()) {
        for (const client of clients) {
          if (!client.isAlive) {
            client.ws.terminate();
            this.removeClient(client);
            continue;
          }
          client.isAlive = false;
          try {
            client.ws.ping();
          } catch {
            this.removeClient(client);
          }
        }
      }
    }, this.heartbeatIntervalMs);
  }

  /**
   * Race-free replay algorithm:
   * 1. Client joins room with `isReplaying = true`, so any live broadcasts are buffered.
   * 2. Missed balls with `seq > sinceSeq` are read from MongoDB in ascending order.
   * 3. Missed balls are sent in strict ascending `seq` order, updating `lastSentSeq`.
   * 4. Buffered live balls arriving during DB read are deduplicated (`seq <= lastSentSeq` skipped),
   *    sorted by `seq`, and flushed in strict ascending order.
   * 5. `isReplaying` is switched to `false` and non-ball buffered events are flushed.
   */
  private async performReplayAndAttachLive(
    client: ManagedClient,
    sinceSeq: number | null
  ): Promise<void> {
    try {
      let replayedCount = 0;

      if (sinceSeq !== null) {
        // Stream missed deliveries via a MongoDB cursor so even large replays use bounded server memory
        const cursor = DeliveryModel.find({
          matchId: client.matchId,
          seq: { $gt: sinceSeq }
        })
          .sort({ seq: 1 })
          .cursor({ batchSize: 100 });

        for await (const doc of cursor) {
          if (client.ws.readyState !== WebSocket.OPEN) {
            await cursor.close();
            return;
          }
          const payload = toDeliveryPayload(doc);
          if (payload.seq > client.lastSentSeq) {
            this.safeSend(client.ws, { type: 'ball', ...payload });
            client.lastSentSeq = payload.seq;
            replayedCount += 1;
          }
        }
      }

      // Loop to drain any buffered live balls that arrived during replay/flush
      while (client.ballBuffer.length > 0 && client.ws.readyState === WebSocket.OPEN) {
        const batch = client.ballBuffer.splice(0, client.ballBuffer.length);
        batch.sort((a, b) => a.seq - b.seq);
        for (const ballMsg of batch) {
          if (ballMsg.seq > client.lastSentSeq) {
            this.safeSend(client.ws, ballMsg);
            client.lastSentSeq = ballMsg.seq;
            replayedCount += 1;
          }
        }
      }

      // Flip synchronously so subsequent broadcasts go directly to socket
      client.isReplaying = false;

      if (client.ws.readyState === WebSocket.OPEN) {
        this.safeSend(client.ws, {
          type: 'replay_complete',
          matchId: client.matchId,
          replayedCount,
          lastSeq: client.lastSentSeq
        });

        // Flush any buffered non-ball events (commentary, chat, leaderboard, match_state)
        const pendingEvents = client.eventBuffer.splice(0, client.eventBuffer.length);
        for (const evt of pendingEvents) {
          this.safeSend(client.ws, evt);
        }

        // Send initial match snapshot after replay completes
        if (this.snapshotProvider) {
          const snapshot = await this.snapshotProvider(client.matchId);
          if (snapshot && client.ws.readyState === WebSocket.OPEN) {
            this.safeSend(client.ws, snapshot);
          }
        }
      }
    } catch (err) {
      console.error('[WebSocketHub] Replay failed:', err);
      client.isReplaying = false;
      this.safeSend(client.ws, {
        type: 'error',
        message: 'Failed to replay missed deliveries. Please reconnect.'
      });
    }
  }

  private addClient(client: ManagedClient): void {
    let set = this.rooms.get(client.matchId);
    if (!set) {
      set = new Set();
      this.rooms.set(client.matchId, set);
    }
    set.add(client);
  }

  private removeClient(client: ManagedClient): void {
    const set = this.rooms.get(client.matchId);
    if (!set) return;
    set.delete(client);
    if (set.size === 0) {
      this.rooms.delete(client.matchId);
    }
  }

  private safeSend(ws: WebSocket, message: ServerWsMessage): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // Ignore transient send errors; heartbeat/close handles cleanup
    }
  }

  broadcastBall(matchId: string, delivery: DeliveryPayload): void {
    const clients = this.rooms.get(matchId);
    if (!clients || clients.size === 0) return;

    const msg: { type: 'ball' } & DeliveryPayload = { type: 'ball', ...delivery };
    const serialized = JSON.stringify(msg);

    for (const client of clients) {
      if (client.ws.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        continue;
      }
      if (client.isReplaying) {
        client.ballBuffer.push(msg);
        continue;
      }
      // Strict duplicate prevention
      if (delivery.seq <= client.lastSentSeq) {
        continue;
      }
      client.lastSentSeq = delivery.seq;
      try {
        client.ws.send(serialized);
      } catch {
        this.removeClient(client);
      }
    }
  }

  broadcast(matchId: string, message: Exclude<ServerWsMessage, { type: 'ball' }>): void {
    const clients = this.rooms.get(matchId);
    if (!clients || clients.size === 0) return;

    const serialized = JSON.stringify(message);
    for (const client of clients) {
      if (client.ws.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        continue;
      }
      if (client.isReplaying) {
        if (client.eventBuffer.length < 100) {
          client.eventBuffer.push(message);
        }
        continue;
      }
      try {
        client.ws.send(serialized);
      } catch {
        this.removeClient(client);
      }
    }
  }

  getClientCount(matchId?: string): number {
    if (matchId) {
      return this.rooms.get(matchId)?.size ?? 0;
    }
    let total = 0;
    for (const set of this.rooms.values()) {
      total += set.size;
    }
    return total;
  }

  async close(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const clients of this.rooms.values()) {
      for (const client of clients) {
        try {
          client.ws.close(1001, 'Server shutting down');
        } catch {
          // ignore
        }
      }
    }
    this.rooms.clear();

    if (this.wss) {
      await new Promise<void>((resolve) => {
        this.wss!.close(() => resolve());
      });
      this.wss = null;
    }
  }
}

export const wsHub = new MatchWebSocketHub();
export { toDeliveryPayload };
