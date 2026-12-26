import type {
  AuthResponse,
  ChatMessagePayload,
  DeliveryPayload,
  DemoMatchHistoryDetail,
  DemoMatchHistorySummary,
  ExternalMatchesResponse,
  ExternalScorecard,
  LeaderboardEntry,
  MatchSummary,
  PredictionBucket,
  PredictionRecord,
  PublicUser
} from '@krikbuzz/shared';

const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
const TOKEN_STORAGE_KEY = 'krikbuzz_token';

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
    else localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // ignore storage errors in restricted contexts
  }
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {})
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers
  });

  let data: any = null;
  try {
    data = await response.json();
  } catch {
    // Non-JSON response
  }

  if (!response.ok) {
    const message =
      (data && (data.error || data.message)) || `Request failed with status ${response.status}`;
    throw new ApiError(response.status, message, data?.code);
  }

  return data as T;
}

export const api = {
  health: () => request<{ status: string }>('/api/health'),

  signup: (payload: { name: string; email: string; password: string }) =>
    request<AuthResponse>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  login: (payload: { email: string; password: string }) =>
    request<AuthResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  me: () => request<{ user: PublicUser }>('/api/auth/me'),

  getMatches: () => request<{ matches: MatchSummary[] }>('/api/matches'),

  getBalls: (matchId: string, since = 0, options?: { recent?: number; limit?: number }) => {
    const params = new URLSearchParams({ since: String(since) });
    if (options?.recent !== undefined) params.set('recent', String(options.recent));
    if (options?.limit !== undefined) params.set('limit', String(options.limit));
    return request<{ balls: DeliveryPayload[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/balls?${params.toString()}`
    );
  },

  getRecentBalls: (matchId: string, count = 120) =>
    request<{ balls: DeliveryPayload[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/balls?recent=${count}`
    ),

  getLeaderboard: (matchId: string) =>
    request<{ leaderboard: LeaderboardEntry[] }>(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`),

  getMyPredictions: (matchId: string) =>
    request<{ predictions: PredictionRecord[] }>(`/api/matches/${encodeURIComponent(matchId)}/predictions/me`),

  submitPrediction: (
    matchId: string,
    payload: { innings: 1 | 2; over: number; bucket: PredictionBucket }
  ) =>
    request<{ prediction: PredictionRecord }>(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  getChatHistory: (matchId: string) =>
    request<{ messages: ChatMessagePayload[] }>(`/api/matches/${encodeURIComponent(matchId)}/chat`),

  sendChatMessage: (matchId: string, text: string) =>
    request<{ message: ChatMessagePayload }>(`/api/matches/${encodeURIComponent(matchId)}/chat`, {
      method: 'POST',
      body: JSON.stringify({ text })
    }),

  askMatch: (matchId: string, question: string) =>
    request<{ answer: string; grounded: boolean; refused: boolean; provider: string }>(
      `/api/matches/${encodeURIComponent(matchId)}/ask`,
      {
        method: 'POST',
        body: JSON.stringify({ question })
      }
    ),

  simulateAction: (matchId: string, action: 'tick' | 'start' | 'pause' | 'reset' = 'tick') =>
    request<{ status: string; delivery?: DeliveryPayload; match: MatchSummary }>(
      `/api/matches/${encodeURIComponent(matchId)}/simulate`,
      {
        method: 'POST',
        body: JSON.stringify({ action })
      }
    ),

  getExternalMatches: (category?: 'live' | 'upcoming' | 'completed') => {
    const query = category ? `?category=${encodeURIComponent(category)}` : '';
    return request<ExternalMatchesResponse>(`/api/cricket/matches${query}`);
  },

  getExternalScorecard: (externalId: string) =>
    request<{ scorecard: ExternalScorecard }>(
      `/api/cricket/matches/${encodeURIComponent(externalId)}/scorecard`
    ),

  getDemoHistory: (matchId: string, limit = 5) =>
    request<{ matches: DemoMatchHistorySummary[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/history?limit=${limit}`
    ),

  getDemoHistoryDetail: (matchId: string, cycleId: string) =>
    request<{ match: DemoMatchHistoryDetail }>(
      `/api/matches/${encodeURIComponent(matchId)}/history/${encodeURIComponent(cycleId)}`
    )
};
