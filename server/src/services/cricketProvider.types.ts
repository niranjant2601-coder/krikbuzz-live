import type { ExternalMatchSummary, ExternalScorecard } from '@krikbuzz/shared';

export interface ProviderFetchResult<T> {
  data: T;
  retryAfterSeconds?: number;
  callsConsumed?: number;
}

/**
 * Provider-independent interface for real cricket match data sources.
 * Keeps external API specifics decoupled from routes, caching, and UI.
 */
export interface ProviderQuotaHooks {
  /** Atomically reserves 1 upstream HTTP request right before sending fetch(). */
  reserveCall: () => Promise<{ allowed: boolean; reason?: 'quota_exhausted' | 'cooldown' | 'quota_unavailable'; retryAfterSeconds?: number }>;
  /** Reconciles provider-reported usage (e.g. body.info.hitsToday / hitsLimit). */
  reconcileUsage: (hitsToday: number | null, hitsLimit: number | null) => Promise<void>;
  /** Records upstream error message without refunding the reserved hit. */
  recordError: (message: string) => Promise<void>;
}

export interface CricketDataProvider {
  readonly name: string;
  isConfigured(): boolean;
  fetchMatches(hooks?: ProviderQuotaHooks): Promise<ProviderFetchResult<ExternalMatchSummary[]>>;
  fetchScorecard(externalId: string, hooks?: ProviderQuotaHooks): Promise<ProviderFetchResult<ExternalScorecard>>;
}

export class ProviderError extends Error {
  constructor(
    public readonly code: 'unconfigured' | 'quota_exhausted' | 'rate_limited' | 'timeout' | 'unavailable' | 'invalid_response',
    message: string,
    public readonly retryAfterSeconds?: number
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}
