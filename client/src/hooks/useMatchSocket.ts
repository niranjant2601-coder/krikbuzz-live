import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ChatMessagePayload,
  DeliveryPayload,
  LeaderboardEntry,
  MatchSummary,
  ServerWsMessage
} from '@krikbuzz/shared';
import { api } from '../lib/api.js';
import { loadOfflineScorecard, saveOfflineScorecard } from '../lib/offlineStore.js';
import {
  captureRecoveryBaseline,
  createRecoveryAccumulator,
  finalizeMissedSummary,
  recordRecoveryDelivery,
  type MissedSummary,
  type RecoveryAccumulator,
  type RecoveryBaseline
} from '../lib/matchInsights.js';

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
  isOffline: boolean;
  isUsingCachedData: boolean;
  lastSavedAt: string | null;
  missedSummary: MissedSummary | null;
  dismissMissedSummary: () => void;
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
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>(() =>
    typeof navigator !== 'undefined' && !navigator.onLine ? 'disconnected' : 'connecting'
  );
  const [lastSeq, setLastSeq] = useState<number>(0);
  const [replayedCount, setReplayedCount] = useState<number>(0);
  const [initialLoading, setInitialLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [reconnectAttempt, setReconnectAttempt] = useState<number>(0);
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [isUsingCachedData, setIsUsingCachedData] = useState<boolean>(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [missedSummary, setMissedSummary] = useState<MissedSummary | null>(null);

  const lastSeqRef = useRef<number>(0);
  const seenSeqRef = useRef<Set<number>>(new Set());
  const matchRef = useRef<MatchSummary | null>(null);
  const ballsRef = useRef<DeliveryPayload[]>([]);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const pingTimerRef = useRef<number | null>(null);
  const summaryFlushTimerRef = useRef<number | null>(null);
  const attemptRef = useRef<number>(0);
  const unmountedRef = useRef<boolean>(false);
  const offlineRef = useRef<boolean>(typeof navigator !== 'undefined' ? !navigator.onLine : false);
  const hasSyncedOnceRef = useRef<boolean>(false);
  const recoveryBaselineRef = useRef<RecoveryBaseline | null>(null);
  const recoveryAccRef = useRef<RecoveryAccumulator | null>(null);
  const pendingSummaryRef = useRef<{ acc: RecoveryAccumulator; reportedReplayedCount: number } | null>(null);

  const dismissMissedSummary = useCallback(() => {
    setMissedSummary(null);
  }, []);

  const persistSnapshot = useCallback((nextMatch: MatchSummary, nextBalls: DeliveryPayload[]) => {
    const savedIso = new Date().toISOString();
    setLastSavedAt(savedIso);
    void saveOfflineScorecard(nextMatch, nextBalls);
  }, []);

  const hydrateFromCache = useCallback(async (id: string): Promise<boolean> => {
    const cached = await loadOfflineScorecard(id);
    if (unmountedRef.current || !cached) return false;

    matchRef.current = cached.match;
    ballsRef.current = cached.recentBalls;
    seenSeqRef.current.clear();
    for (const b of cached.recentBalls) {
      seenSeqRef.current.add(b.seq);
    }
    const maxSeq = Math.max(cached.lastSeq, cached.match.lastSeq);
    lastSeqRef.current = maxSeq;

    setMatch(cached.match);
    setBalls(cached.recentBalls);
    setLastSeq(maxSeq);
    setLastSavedAt(cached.savedAt);
    setIsUsingCachedData(true);
    setInitialLoading(false);
    setError(null);
    hasSyncedOnceRef.current = true;
    // Use the saved offline scorecard as the recovery baseline when connectivity returns
    recoveryBaselineRef.current = captureRecoveryBaseline(cached.match, maxSeq);
    return true;
  }, []);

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
              const next = Array.from(bySeq.values())
                .sort((a, b) => b.seq - a.seq)
                .slice(0, 120);
              ballsRef.current = next;
              return next;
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
      const sliced = next.slice(0, 120);
      ballsRef.current = sliced;
      return sliced;
    });
  }, []);

  const refreshSideData = useCallback(
    async (id: string) => {
      if (offlineRef.current) return;
      try {
        const [matchesRes, lbRes, chatRes] = await Promise.all([
          api.getMatches(),
          api.getLeaderboard(id),
          api.getChatHistory(id)
        ]);
        if (unmountedRef.current || offlineRef.current) return;
        const found = matchesRes.matches.find((m) => m.matchId === id) ?? matchesRes.matches[0] ?? null;
        if (found) {
          matchRef.current = found;
          setMatch(found);
          setIsUsingCachedData(false);
          setError(null);
          persistSnapshot(found, ballsRef.current);
        }
        setLeaderboard(lbRes.leaderboard);
        setChatMessages(chatRes.messages);
      } catch {
        // WebSocket reconnect still handles core delivery sync
      }
    },
    [persistSnapshot]
  );

  const closeSocketCleanly = useCallback(() => {
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (pingTimerRef.current) {
      window.clearInterval(pingTimerRef.current);
      pingTimerRef.current = null;
    }
    if (summaryFlushTimerRef.current) {
      window.clearTimeout(summaryFlushTimerRef.current);
      summaryFlushTimerRef.current = null;
    }
    if (wsRef.current) {
      wsRef.current.onclose = null;
      wsRef.current.onerror = null;
      wsRef.current.onmessage = null;
      wsRef.current.close();
      wsRef.current = null;
    }
  }, []);

  const connectWs = useCallback(() => {
    if (unmountedRef.current) return;
    if (offlineRef.current) {
      setConnectionStatus('disconnected');
      return;
    }

    closeSocketCleanly();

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

      // Only start an incremental missed-delivery summary on genuine reconnects (never first-ever load)
      if (recoveryBaselineRef.current) {
        recoveryAccRef.current = createRecoveryAccumulator(recoveryBaselineRef.current);
      } else {
        recoveryAccRef.current = null;
      }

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
        if (recoveryAccRef.current) {
          recordRecoveryDelivery(recoveryAccRef.current, msg);
        }
        mergeBall(msg);
      } else if (msg.type === 'commentary') {
        setBalls((prev) => {
          const next = prev.map((b) =>
            b.seq === msg.seq
              ? { ...b, commentary: msg.commentary, commentarySource: msg.source }
              : b
          );
          ballsRef.current = next;
          return next;
        });
      } else if (msg.type === 'snapshot') {
        matchRef.current = msg.match;
        hasSyncedOnceRef.current = true;
        setMatch(msg.match);
        setInitialLoading(false);
        setIsUsingCachedData(false);
        setError(null);
        if (msg.lastSeq > lastSeqRef.current) {
          lastSeqRef.current = msg.lastSeq;
          setLastSeq(msg.lastSeq);
        }
        if (pendingSummaryRef.current) {
          if (summaryFlushTimerRef.current) {
            window.clearTimeout(summaryFlushTimerRef.current);
            summaryFlushTimerRef.current = null;
          }
          const pending = pendingSummaryRef.current;
          pendingSummaryRef.current = null;
          const summary = finalizeMissedSummary(pending.acc, msg.match, pending.reportedReplayedCount);
          if (summary) {
            setMissedSummary(summary);
          }
        }
        persistSnapshot(msg.match, ballsRef.current);
      } else if (msg.type === 'match_state') {
        matchRef.current = msg.match;
        hasSyncedOnceRef.current = true;
        setMatch(msg.match);
        setInitialLoading(false);
        setIsUsingCachedData(false);
        if (msg.match.lastSeq > lastSeqRef.current) {
          lastSeqRef.current = msg.match.lastSeq;
          setLastSeq(msg.match.lastSeq);
        }
        persistSnapshot(msg.match, ballsRef.current);
      } else if (msg.type === 'replay_complete') {
        if (msg.replayedCount > 0) {
          setReplayedCount(msg.replayedCount);
        }
        if (msg.lastSeq > lastSeqRef.current) {
          lastSeqRef.current = msg.lastSeq;
          setLastSeq(msg.lastSeq);
        }
        if (recoveryAccRef.current) {
          const acc = recoveryAccRef.current;
          recoveryAccRef.current = null;
          recoveryBaselineRef.current = null;
          if (acc.totalDeliveries > 0 || msg.replayedCount > 0) {
            pendingSummaryRef.current = { acc, reportedReplayedCount: msg.replayedCount };
            // Fallback flush in case snapshot is delayed or omitted
            if (summaryFlushTimerRef.current) window.clearTimeout(summaryFlushTimerRef.current);
            summaryFlushTimerRef.current = window.setTimeout(() => {
              summaryFlushTimerRef.current = null;
              if (unmountedRef.current || !pendingSummaryRef.current) return;
              const pending = pendingSummaryRef.current;
              pendingSummaryRef.current = null;
              const summary = finalizeMissedSummary(pending.acc, matchRef.current, pending.reportedReplayedCount);
              if (summary) setMissedSummary(summary);
            }, 350);
          }
        }
        if (matchRef.current) {
          persistSnapshot(matchRef.current, ballsRef.current);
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

      if (hasSyncedOnceRef.current && matchRef.current && !recoveryBaselineRef.current) {
        recoveryBaselineRef.current = captureRecoveryBaseline(matchRef.current, lastSeqRef.current);
      }
      recoveryAccRef.current = null;

      if (offlineRef.current) {
        setConnectionStatus('disconnected');
        if (matchRef.current) {
          setIsUsingCachedData(true);
        }
        return;
      }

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
  }, [matchId, mergeBall, closeSocketCleanly, persistSnapshot]);

  const retryNow = useCallback(() => {
    if (offlineRef.current) return;
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    attemptRef.current = 0;
    setReconnectAttempt(0);
    connectWs();
  }, [connectWs]);

  useEffect(() => {
    const handleOffline = () => {
      offlineRef.current = true;
      setIsOffline(true);
      if (hasSyncedOnceRef.current && matchRef.current && !recoveryBaselineRef.current) {
        recoveryBaselineRef.current = captureRecoveryBaseline(matchRef.current, lastSeqRef.current);
      }
      recoveryAccRef.current = null;
      closeSocketCleanly();
      setConnectionStatus('disconnected');
      if (matchRef.current) {
        persistSnapshot(matchRef.current, ballsRef.current);
        setIsUsingCachedData(true);
      }
    };

    const handleOnline = () => {
      offlineRef.current = false;
      setIsOffline(false);
      // Keep isUsingCachedData=true until fresh REST or WS snapshot succeeds
      retryNow();
      void refreshSideData(matchId);
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [matchId, closeSocketCleanly, persistSnapshot, retryNow, refreshSideData]);

  useEffect(() => {
    unmountedRef.current = false;
    seenSeqRef.current.clear();
    lastSeqRef.current = 0;
    matchRef.current = null;
    ballsRef.current = [];
    hasSyncedOnceRef.current = false;
    recoveryBaselineRef.current = null;
    recoveryAccRef.current = null;
    pendingSummaryRef.current = null;
    setLastSeq(0);
    setBalls([]);
    setMissedSummary(null);
    setInitialLoading(true);
    setError(null);

    const startsOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    offlineRef.current = startsOffline;
    setIsOffline(startsOffline);

    if (startsOffline) {
      setConnectionStatus('disconnected');
      void hydrateFromCache(matchId).then((found) => {
        if (!found && !unmountedRef.current) {
          setInitialLoading(false);
        }
      });
      return () => {
        unmountedRef.current = true;
        closeSocketCleanly();
      };
    }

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
        const orderedDesc = [...ballsRes.balls].sort((a, b) => b.seq - a.seq);
        for (const b of orderedDesc) {
          seenSeqRef.current.add(b.seq);
          if (b.seq > lastSeqRef.current) lastSeqRef.current = b.seq;
        }
        ballsRef.current = orderedDesc.slice(0, 120);
        matchRef.current = found;

        setMatch(found);
        setLastSeq(lastSeqRef.current);
        setBalls(ballsRef.current);
        setLeaderboard(lbRes.leaderboard);
        setChatMessages(chatRes.messages);
        setIsUsingCachedData(false);
        setInitialLoading(false);

        if (found) {
          hasSyncedOnceRef.current = true;
          persistSnapshot(found, ballsRef.current);
        }
      })
      .catch(async (err) => {
        if (unmountedRef.current) return;
        const hadCache = await hydrateFromCache(matchId);
        if (!hadCache && !unmountedRef.current) {
          setError(err instanceof Error ? err.message : 'Unable to reach match server.');
          setInitialLoading(false);
        }
      })
      .finally(() => {
        if (!unmountedRef.current && !offlineRef.current) {
          connectWs();
        }
      });

    return () => {
      unmountedRef.current = true;
      closeSocketCleanly();
    };
  }, [matchId, connectWs, closeSocketCleanly, hydrateFromCache, persistSnapshot]);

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
    isOffline,
    isUsingCachedData,
    lastSavedAt,
    missedSummary,
    dismissMissedSummary,
    retryNow,
    setChatMessages,
    setMatch
  };
}
