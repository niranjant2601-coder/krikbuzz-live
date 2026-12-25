import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ChatMessagePayload,
  DeliveryPayload,
  LeaderboardEntry,
  MatchSummary,
  ServerWsMessage
} from '@krikbuzz/shared';
import { api } from '../lib/api.js';

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

interface UseMatchSocketResult {
  match: MatchSummary | null;
  balls: DeliveryPayload[];
  chatMessages: ChatMessagePayload[];
  leaderboard: LeaderboardEntry[];
  connectionStatus: ConnectionStatus;
  lastSeq: number;
  replayedCount: number;
  initialLoading: boolean;
  error: string | null;
  reconnectAttempt: number;
  retryNow: () => void;
  setChatMessages: React.Dispatch<React.SetStateAction<ChatMessagePayload[]>>;
  setMatch: React.Dispatch<React.SetStateAction<MatchSummary | null>>;
}

function buildWsUrl(matchId: string, sinceSeq: number): string {
  const configured = import.meta.env.VITE_WS_URL;
  if (configured) {
    const base = configured.replace(/\/$/, '');
    return `${base}/ws?matchId=${encodeURIComponent(matchId)}&since=${sinceSeq}`;
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${sinceSeq}`;
}

export function useMatchSocket(matchId: string): UseMatchSocketResult {
  const [match, setMatch] = useState<MatchSummary | null>(null);
  const [balls, setBalls] = useState<DeliveryPayload[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessagePayload[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('connecting');
  const [lastSeq, setLastSeq] = useState<number>(0);
  const [replayedCount, setReplayedCount] = useState<number>(0);
  const [initialLoading, setInitialLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [reconnectAttempt, setReconnectAttempt] = useState<number>(0);

  const lastSeqRef = useRef<number>(0);
  const seenSeqRef = useRef<Set<number>>(new Set());
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const pingTimerRef = useRef<number | null>(null);
  const attemptRef = useRef<number>(0);
  const unmountedRef = useRef<boolean>(false);

  const mergeBall = useCallback((ball: DeliveryPayload) => {
    if (seenSeqRef.current.has(ball.seq)) return;

    // Detect any unexpected sequence gap and trigger paginated REST catch-up (handles >120 missed balls)
    if (lastSeqRef.current > 0 && ball.seq > lastSeqRef.current + 1) {
      const gapTarget = ball.seq;
      const startCursor = lastSeqRef.current;
      void (async () => {
        try {
          let cursor = startCursor;
          const pageSize = 200;
          const recovered: DeliveryPayload[] = [];
          while (cursor < gapTarget - 1) {
            const res = await api.getBalls(ball.matchId, cursor, { limit: pageSize });
            if (res.balls.length === 0) break;
            for (const b of res.balls) {
              seenSeqRef.current.add(b.seq);
              recovered.push(b);
            }
            const nextCursor = res.balls[res.balls.length - 1].seq;
            if (nextCursor <= cursor || res.balls.length < pageSize) break;
            cursor = nextCursor;
          }
          if (recovered.length > 0 && !unmountedRef.current) {
            setBalls((prev) => {
              const bySeq = new Map<number, DeliveryPayload>();
              for (const b of prev) bySeq.set(b.seq, b);
              for (const b of recovered) bySeq.set(b.seq, b);
              return Array.from(bySeq.values())
                .sort((a, b) => b.seq - a.seq)
                .slice(0, 120);
            });
          }
        } catch {
          // Will be recovered on next reconnect
        }
      })();
    }

    seenSeqRef.current.add(ball.seq);
    if (ball.seq > lastSeqRef.current) {
      lastSeqRef.current = ball.seq;
      setLastSeq(ball.seq);
    }

    setBalls((prev) => {
      const next = [ball, ...prev.filter((b) => b.seq !== ball.seq)];
      next.sort((a, b) => b.seq - a.seq);
      return next.slice(0, 120);
    });
  }, []);

  const connectWs = useCallback(() => {
    if (unmountedRef.current) return;

    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }

    const since = lastSeqRef.current;
    setConnectionStatus(attemptRef.current > 0 ? 'reconnecting' : 'connecting');

    const ws = new WebSocket(buildWsUrl(matchId, since));
    wsRef.current = ws;

    ws.onopen = () => {
      if (unmountedRef.current) return;
      attemptRef.current = 0;
      setReconnectAttempt(0);
      setConnectionStatus('connected');
      setError(null);

      // Client heartbeat ping every 20s
      if (pingTimerRef.current) window.clearInterval(pingTimerRef.current);
      pingTimerRef.current = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 20000);
    };

    ws.onmessage = (event) => {
      if (unmountedRef.current) return;
      let msg: ServerWsMessage;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === 'ball') {
        mergeBall(msg);
      } else if (msg.type === 'commentary') {
        setBalls((prev) =>
          prev.map((b) =>
            b.seq === msg.seq
              ? { ...b, commentary: msg.commentary, commentarySource: msg.source }
              : b
          )
        );
      } else if (msg.type === 'snapshot') {
        setMatch(msg.match);
        setInitialLoading(false);
        if (msg.lastSeq > lastSeqRef.current) {
          lastSeqRef.current = msg.lastSeq;
          setLastSeq(msg.lastSeq);
        }
      } else if (msg.type === 'match_state') {
        setMatch(msg.match);
        setInitialLoading(false);
      } else if (msg.type === 'replay_complete') {
        if (msg.replayedCount > 0) {
          setReplayedCount(msg.replayedCount);
        }
        if (msg.lastSeq > lastSeqRef.current) {
          lastSeqRef.current = msg.lastSeq;
          setLastSeq(msg.lastSeq);
        }
      } else if (msg.type === 'leaderboard') {
        setLeaderboard(msg.leaderboard);
      } else if (msg.type === 'chat') {
        setChatMessages((prev) => {
          if (prev.some((m) => m.id === msg.message.id)) return prev;
          return [...prev, msg.message].slice(-100);
        });
      } else if (msg.type === 'error') {
        setError(msg.message);
      }
    };

    ws.onclose = () => {
      if (pingTimerRef.current) {
        window.clearInterval(pingTimerRef.current);
        pingTimerRef.current = null;
      }
      if (unmountedRef.current) return;

      // Exponential backoff: 1s, 2s, 4s, 8s, max 15s + small jitter
      attemptRef.current += 1;
      setReconnectAttempt(attemptRef.current);
      setConnectionStatus('reconnecting');
      const delayMs = Math.min(15000, 1000 * Math.pow(2, attemptRef.current - 1)) + Math.floor(Math.random() * 300);
      reconnectTimerRef.current = window.setTimeout(() => {
        connectWs();
      }, delayMs);
    };

    ws.onerror = () => {
      // onclose handles retry
    };
  }, [matchId, mergeBall]);

  const retryNow = useCallback(() => {
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    attemptRef.current = 0;
    setReconnectAttempt(0);
    connectWs();
  }, [connectWs]);

  useEffect(() => {
    unmountedRef.current = false;
    seenSeqRef.current.clear();
    lastSeqRef.current = 0;
    setLastSeq(0);
    setBalls([]);
    setInitialLoading(true);
    setError(null);

    // Load initial REST state in parallel (bounded to latest 120 balls for long-term scalability), then attach WebSocket
    Promise.all([
      api.getMatches(),
      api.getRecentBalls(matchId, 120),
      api.getLeaderboard(matchId),
      api.getChatHistory(matchId)
    ])
      .then(([matchesRes, ballsRes, lbRes, chatRes]) => {
        if (unmountedRef.current) return;
        const found = matchesRes.matches.find((m) => m.matchId === matchId) ?? matchesRes.matches[0] ?? null;
        setMatch(found);
        const orderedDesc = [...ballsRes.balls].sort((a, b) => b.seq - a.seq);
        for (const b of orderedDesc) {
          seenSeqRef.current.add(b.seq);
          if (b.seq > lastSeqRef.current) lastSeqRef.current = b.seq;
        }
        setLastSeq(lastSeqRef.current);
        setBalls(orderedDesc.slice(0, 120));
        setLeaderboard(lbRes.leaderboard);
        setChatMessages(chatRes.messages);
        setInitialLoading(false);
      })
      .catch((err) => {
        if (unmountedRef.current) return;
        setError(err instanceof Error ? err.message : 'Unable to reach match server.');
        setInitialLoading(false);
      })
      .finally(() => {
        if (!unmountedRef.current) {
          connectWs();
        }
      });

    return () => {
      unmountedRef.current = true;
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      if (pingTimerRef.current) window.clearInterval(pingTimerRef.current);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [matchId, connectWs]);

  return {
    match,
    balls,
    chatMessages,
    leaderboard,
    connectionStatus,
    lastSeq,
    replayedCount,
    initialLoading,
    error,
    reconnectAttempt,
    retryNow,
    setChatMessages,
    setMatch
  };
}
