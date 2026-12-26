import type {
  ExternalBattingRow,
  ExternalBowlingRow,
  ExternalInningsScore,
  ExternalMatchCategory,
  ExternalMatchesResponse,
  ExternalMatchStatus,
  ExternalMatchSummary,
  ExternalScorecard,
  ExternalScorecardInnings,
  ExternalTeamMeta
} from '@krikbuzz/shared';
import { getEnv } from '../config/env.js';
import { CricketDataCache, ProviderQuotaManager } from './cricketDataCache.service.js';
import {
  ProviderError,
  type CricketDataProvider,
  type ProviderFetchResult,
  type ProviderQuotaHooks
} from './cricketProvider.types.js';

function toShortName(name: string, provided?: string): string {
  if (provided && provided.trim()) return provided.trim().toUpperCase().slice(0, 5);
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return words.map((w) => w[0]).join('').toUpperCase().slice(0, 4);
  return name.slice(0, 3).toUpperCase();
}

export function normalizeGmtIso(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // CricketData.org often omits trailing 'Z' on dateTimeGMT (e.g. "2026-12-25T06:30:00").
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(trimmed)) {
    return `${trimmed}Z`;
  }
  return trimmed;
}

/**
 * Cleans unambiguous provider inning labels (e.g. "uzbekistan Inning 1" -> "Uzbekistan Innings 1").
 * NEVER guesses a team for malformed multi-team strings like "Thailand,Uzbekistan Inning 1" —
 * preserves the trimmed original label transparently.
 */
export function normalizeInningLabel(rawLabel: unknown, teams: ExternalTeamMeta[]): string {
  const original = typeof rawLabel === 'string' ? rawLabel.trim() : '';
  if (!original) return 'Innings';

  // If comma-separated (e.g. "Thailand,Uzbekistan Inning 1"), do NOT guess which team batted.
  if (original.includes(',')) {
    return original;
  }

  const match = original.match(/^(.+?)\s+innings?\s*(\d+)?$/i);
  if (!match) return original;

  const teamPart = match[1].trim().toLowerCase();
  const inningNum = match[2] ? ` ${match[2]}` : '';

  const exactMatches = teams.filter((t) => t.name.trim().toLowerCase() === teamPart);
  if (exactMatches.length === 1) {
    return `${exactMatches[0].name} Innings${inningNum}`;
  }

  // Capitalize safely only if no ambiguity and no comma; otherwise preserve raw label
  return original;
}

const LIVE_STATUS_HINT_RE =
  /\b(need\s+\d+\s+run|trail\s+by|lead\s+by|opt(?:ed)?\s+to\s+(?:bat|field|bowl)|batting|bowling|req\s*rr|target\s+\d+|day\s+\d+|session\s+\d+)\b/i;

const TERMINAL_RESULT_RE = /\b(won\s+by|match\s+tied|tied\b|draw\b|drawn\b|super\s+over)\b/i;

function isTestOrMultiDay(matchType: string, name = '', statusText = ''): boolean {
  if (/^(test|first[- ]?class|fc|4day|3day)$/i.test(matchType.trim())) return true;
  // CricketData.org occasionally omits matchType on Test matches (e.g. SA vs ENG 2nd Test).
  return /\b\d+(?:st|nd|rd|th)\s+test\b|\btest\s+match\b|\bfirst[- ]?class\b|\bday\s+\d+\s*:|\bstumps\b|\blunch\b|\btea(?:\s+break)?\b/i.test(
    `${name} ${statusText}`
  );
}

/**
 * Deterministic, conservative match status classifier.
 * Priority:
 * 1. Terminal states (Abandoned / Cancelled / Completed) ALWAYS override score assumptions.
 * 2. Confirmed Rain Delay / Interrupted / Innings Break with an existing score MUST NOT appear under Upcoming.
 * 3. Stale historical fixtures (well past start without active confirmation) become Data Unavailable (never Live).
 * 4. Explicit unstarted wording ("Match not started", "Match starts at ...") beats inconsistent matchStarted:true.
 * 5. Never classifies every non-empty score array blindly as Live.
 */
export function classifyExternalMatchStatus(
  item: any,
  options: { hasScore: boolean; dateTimeGMT: string | null; matchType: string; nowMs?: number }
): { category: ExternalMatchCategory; status: ExternalMatchStatus } {
  const rawStatus = String(item?.status || '').trim().toLowerCase();
  const started = Boolean(item?.matchStarted);
  const ended = Boolean(item?.matchEnded);
  const { hasScore, dateTimeGMT, matchType } = options;
  const nowMs = options.nowMs ?? Date.now();

  // 1. Terminal states take absolute priority over score-based assumptions.
  if (/\b(abandoned|no result|called off|washed out)\b/i.test(rawStatus)) {
    return { category: 'completed', status: 'Abandoned' };
  }
  if (/\b(cancell?ed)\b/i.test(rawStatus)) {
    return { category: 'completed', status: 'Cancelled' };
  }
  if (ended || TERMINAL_RESULT_RE.test(rawStatus)) {
    return { category: 'completed', status: 'Completed' };
  }

  // Compute fixture age to detect stale upstream entries.
  const startMs = dateTimeGMT ? Date.parse(dateTimeGMT) : NaN;
  const ageMs = Number.isFinite(startMs) ? nowMs - startMs : null;
  const staleThresholdMs = isTestOrMultiDay(matchType, String(item?.name || ''), rawStatus)
    ? 6 * 24 * 60 * 60 * 1000
    : 18 * 60 * 60 * 1000;
  const isStaleHistorical = ageMs !== null && ageMs > staleThresholdMs;

  // 2. Explicit weather / stoppage / break states.
  if (/\b(rain|wet outfield|damp pitch)\b/i.test(rawStatus)) {
    if (hasScore) {
      return isStaleHistorical
        ? { category: 'completed', status: 'Data Unavailable' }
        : { category: 'live', status: 'Rain Delay' };
    }
    if (isStaleHistorical) {
      return { category: 'completed', status: 'Data Unavailable' };
    }
    return { category: started ? 'live' : 'upcoming', status: 'Rain Delay' };
  }

  if (/\b(interrupt(?:ed|ion)?|bad light|suspended|stoppage|halt(?:ed)?)\b/i.test(rawStatus)) {
    if (isStaleHistorical) {
      return { category: 'completed', status: 'Data Unavailable' };
    }
    return { category: hasScore || started ? 'live' : 'upcoming', status: 'Interrupted' };
  }

  if (/\bstumps\b/i.test(rawStatus)) {
    return isStaleHistorical
      ? { category: 'completed', status: 'Data Unavailable' }
      : { category: 'live', status: 'Stumps' };
  }

  if (/\blunch\b/i.test(rawStatus)) {
    return isStaleHistorical
      ? { category: 'completed', status: 'Data Unavailable' }
      : { category: 'live', status: 'Lunch' };
  }

  if (/\btea(?:\s+break)?\b/i.test(rawStatus)) {
    return isStaleHistorical
      ? { category: 'completed', status: 'Data Unavailable' }
      : { category: 'live', status: 'Tea' };
  }

  if (/\binnings break\b/i.test(rawStatus)) {
    return isStaleHistorical
      ? { category: 'completed', status: 'Data Unavailable' }
      : { category: 'live', status: 'Innings Break' };
  }

  if (/\b(delay(?:ed)?|postpon(?:ed)?)\b/i.test(rawStatus)) {
    if (isStaleHistorical) {
      return { category: 'completed', status: 'Data Unavailable' };
    }
    return { category: hasScore ? 'live' : 'upcoming', status: 'Delayed' };
  }

  // 3. Explicit unstarted wording beats inconsistent upstream matchStarted:true when no score exists.
  if (/\bmatch\s+(not started|starts at)\b/i.test(rawStatus) && !hasScore) {
    if (isStaleHistorical) {
      return { category: 'completed', status: 'Data Unavailable' };
    }
    return { category: 'upcoming', status: 'Scheduled' };
  }

  // 4. Active / started states with stale-history safeguard.
  if (isStaleHistorical) {
    return { category: 'completed', status: 'Data Unavailable' };
  }

  if (started) {
    return { category: 'live', status: 'Live' };
  }

  // Only treat an unflagged match with score as Live when status text also confirms active play.
  if (hasScore && LIVE_STATUS_HINT_RE.test(rawStatus)) {
    return { category: 'live', status: 'Live' };
  }

  // Ambiguous non-empty score without live/terminal status — do NOT falsely assume Live or Scheduled.
  if (hasScore) {
    return { category: 'live', status: 'Data Unavailable' };
  }

  return { category: 'upcoming', status: 'Scheduled' };
}

/**
 * Normalizes CricketData.org / CricAPI v1 JSON into strict internal types.
 * Never invents missing stats, players, or delivery events.
 */
export function normalizeCricketDataMatch(
  raw: any,
  fetchedAtIso: string,
  nowMs?: number
): ExternalMatchSummary | null {
  if (!raw || typeof raw.id !== 'string' || !raw.id.trim()) return null;
  if (!Array.isArray(raw.teams) || raw.teams.length < 2) return null;

  const teamInfoList: any[] = Array.isArray(raw.teamInfo) ? raw.teamInfo : [];
  const teams: ExternalTeamMeta[] = raw.teams.slice(0, 2).map((name: string) => {
    const info = teamInfoList.find(
      (t) => typeof t?.name === 'string' && t.name.toLowerCase() === String(name).toLowerCase()
    );
    return {
      name: String(name),
      shortName: toShortName(String(name), info?.shortname)
    };
  });

  const score: ExternalInningsScore[] = Array.isArray(raw.score)
    ? raw.score
        .filter((s: any) => typeof s?.r === 'number' && typeof s?.w === 'number')
        .map((s: any) => ({
          inning: normalizeInningLabel(s.inning, teams),
          runs: s.r,
          wickets: s.w,
          overs: typeof s.o === 'number' ? s.o : 0
        }))
    : [];

  const matchType =
    typeof raw.matchType === 'string' && raw.matchType.trim()
      ? raw.matchType.trim().toUpperCase()
      : 'Cricket';
  const dateTimeGMT = normalizeGmtIso(raw.dateTimeGMT);
  const { category, status } = classifyExternalMatchStatus(raw, {
    hasScore: score.length > 0,
    dateTimeGMT,
    matchType,
    nowMs
  });
  const rawName = String(raw.name || `${teams[0].name} vs ${teams[1].name}`);
  const statusText = typeof raw.status === 'string' && raw.status.trim() ? raw.status.trim() : status;
  const isTerminal = status === 'Completed' || status === 'Abandoned' || status === 'Cancelled';

  return {
    id: `ext:${raw.id.trim()}`,
    source: 'external',
    externalId: raw.id.trim(),
    name: rawName,
    tournament: typeof raw.series === 'string' && raw.series.trim() ? raw.series.trim() : null,
    matchType,
    category,
    status,
    statusText,
    venue: typeof raw.venue === 'string' && raw.venue.trim() ? raw.venue.trim() : null,
    dateTimeGMT,
    teams,
    score,
    target: null, // Only populated when explicitly provided — never guessed
    resultText: isTerminal ? statusText : null,
    matchStarted: Boolean(raw.matchStarted),
    matchEnded: Boolean(raw.matchEnded),
    bbbSupported: Boolean(raw.bbbEnabled),
    lastUpdatedAt: fetchedAtIso,
    isStale: false,
    disclaimer: 'Delayed summary data via CricketData.org API (never synthetic).'
  };
}

export function normalizeCricketDataScorecard(
  externalId: string,
  raw: any,
  fetchedAtIso: string,
  teams: ExternalTeamMeta[] = []
): ExternalScorecard {
  const rawCards: any[] = Array.isArray(raw?.scorecard) ? raw.scorecard : [];
  if (rawCards.length === 0) {
    return {
      matchId: `ext:${externalId}`,
      externalId,
      source: 'external',
      innings: [],
      lastUpdatedAt: fetchedAtIso,
      isStale: false,
      dataUnavailableReason: 'Detailed scorecard is not available for this match yet.'
    };
  }

  const innings: ExternalScorecardInnings[] = rawCards.map((card) => {
    const batting: ExternalBattingRow[] = Array.isArray(card?.batting)
      ? card.batting.map((b: any) => ({
          name: String(b?.batsman?.name || b?.batsman || 'Unknown batter'),
          dismissal: String(
            b?.['dismissal-text'] ||
              b?.['dismissal-info'] ||
              (b?.dismissal ? String(b.dismissal) : 'not out')
          ),
          runs: typeof b?.r === 'number' ? b.r : typeof b?.R === 'number' ? b.R : 0,
          balls: typeof b?.b === 'number' ? b.b : typeof b?.B === 'number' ? b.B : 0,
          fours: typeof b?.['4s'] === 'number' ? b['4s'] : 0,
          sixes: typeof b?.['6s'] === 'number' ? b['6s'] : 0,
          strikeRate: typeof b?.sr === 'number' ? b.sr : typeof b?.SR === 'number' ? b.SR : null
        }))
      : [];

    const bowling: ExternalBowlingRow[] = Array.isArray(card?.bowling)
      ? card.bowling.map((bw: any) => ({
          name: String(bw?.bowler?.name || bw?.bowler || 'Unknown bowler'),
          overs: String(bw?.o ?? bw?.O ?? '0'),
          maidens: typeof bw?.m === 'number' ? bw.m : typeof bw?.M === 'number' ? bw.M : null,
          runs: typeof bw?.r === 'number' ? bw.r : typeof bw?.R === 'number' ? bw.R : 0,
          wickets: typeof bw?.w === 'number' ? bw.w : typeof bw?.W === 'number' ? bw.W : 0,
          economy: typeof bw?.eco === 'number' ? bw.eco : typeof bw?.ECO === 'number' ? bw.ECO : null
        }))
      : [];

    const extrasObj = card?.extras;
    let extrasText: string | null = null;
    if (extrasObj && typeof extrasObj === 'object' && typeof extrasObj.t === 'number') {
      const parts: string[] = [];
      if (typeof extrasObj.w === 'number') parts.push(`w ${extrasObj.w}`);
      if (typeof extrasObj.nb === 'number') parts.push(`nb ${extrasObj.nb}`);
      if (typeof extrasObj.lb === 'number') parts.push(`lb ${extrasObj.lb}`);
      if (typeof extrasObj.b === 'number') parts.push(`b ${extrasObj.b}`);
      extrasText = `${extrasObj.t}${parts.length ? ` (${parts.join(', ')})` : ''}`;
    }

    const totalObj = card?.totals;
    const totalText =
      totalObj && typeof totalObj.R === 'number'
        ? `${totalObj.R}${typeof totalObj.W === 'number' ? `/${totalObj.W}` : ''}${totalObj.O ? ` (${totalObj.O} ov)` : ''}`
        : null;

    return {
      label: normalizeInningLabel(card?.inning, teams),
      batting,
      bowling,
      extrasText,
      totalText,
      fallOfWickets: Array.isArray(card?.fallofwickets) ? card.fallofwickets.map(String) : [],
      yetToBat: Array.isArray(card?.yettobat) ? card.yettobat.map(String) : []
    };
  });

  return {
    matchId: `ext:${externalId}`,
    externalId,
    source: 'external',
    innings,
    lastUpdatedAt: fetchedAtIso,
    isStale: false,
    dataUnavailableReason: null
  };
}

function parseRetryAfterHeader(header: string | null): number | undefined {
  if (!header) return undefined;
  const numeric = Number.parseInt(header, 10);
  if (Number.isFinite(numeric) && numeric > 0) return numeric;
  const parsedDate = Date.parse(header);
  if (Number.isFinite(parsedDate)) {
    const secs = Math.ceil((parsedDate - Date.now()) / 1000);
    return secs > 0 ? secs : undefined;
  }
  return undefined;
}

function parseCricScoreTeam(raw: unknown): ExternalTeamMeta {
  const str = typeof raw === 'string' ? raw.trim() : 'Team';
  const m = str.match(/^(.+?)\s*\[([^\]]+)\]\s*$/);
  if (m) {
    return { name: m[1].trim(), shortName: m[2].trim().toUpperCase().slice(0, 5) };
  }
  return { name: str, shortName: toShortName(str) };
}

function parseCricScoreInningsList(rawScore: unknown, teamName: string): ExternalInningsScore[] {
  if (typeof rawScore !== 'string') return [];
  const trimmed = rawScore.trim();
  if (!trimmed) return [];
  const segments = trimmed.split('&').map((s) => s.trim()).filter(Boolean);
  const parsed: ExternalInningsScore[] = [];
  segments.forEach((seg, idx) => {
    const m = seg.match(/^(\d+)\/(\d+)d?\s*\(([\d.]+)\)$/i);
    if (!m) return;
    parsed.push({
      inning: `${teamName} Innings ${idx + 1}`,
      runs: Number.parseInt(m[1], 10),
      wickets: Number.parseInt(m[2], 10),
      overs: Number.parseFloat(m[3])
    });
  });
  return parsed;
}

/**
 * Normalizes CricketData.org `/v1/cricScore` rows (unpaginated 7d past / live / 7d future).
 * Leaves missing fields (e.g. venue) honestly null and never invents stats.
 */
export function normalizeCricScoreMatch(
  raw: any,
  fetchedAtIso: string,
  nowMs?: number
): ExternalMatchSummary | null {
  if (!raw || typeof raw.id !== 'string' || !raw.id.trim()) return null;
  if (!raw.t1 && !raw.t2) return null;

  const team1 = parseCricScoreTeam(raw.t1);
  const team2 = parseCricScoreTeam(raw.t2);
  const teams: ExternalTeamMeta[] = [team1, team2];
  const score: ExternalInningsScore[] = [
    ...parseCricScoreInningsList(raw.t1s, team1.name),
    ...parseCricScoreInningsList(raw.t2s, team2.name)
  ];

  const ms = String(raw.ms || '').toLowerCase();
  const matchStarted = ms === 'live' || ms === 'result' || score.length > 0;
  const matchEnded = ms === 'result';
  const name = `${team1.name} vs ${team2.name}`;
  const rawMatchType = typeof raw.matchType === 'string' && raw.matchType.trim()
    ? raw.matchType.trim().toUpperCase()
    : isTestOrMultiDay('', name, String(raw.status || ''))
      ? 'TEST'
      : 'Cricket';
  const dateTimeGMT = normalizeGmtIso(raw.dateTimeGMT);
  const { category, status } = classifyExternalMatchStatus(
    { name, status: raw.status, matchStarted, matchEnded },
    { hasScore: score.length > 0, dateTimeGMT, matchType: rawMatchType, nowMs }
  );
  const statusText = typeof raw.status === 'string' && raw.status.trim() ? raw.status.trim() : status;
  const isTerminal = status === 'Completed' || status === 'Abandoned' || status === 'Cancelled';

  return {
    id: `ext:${raw.id.trim()}`,
    source: 'external',
    externalId: raw.id.trim(),
    name,
    tournament: typeof raw.series === 'string' && raw.series.trim() ? raw.series.trim() : null,
    matchType: rawMatchType,
    category,
    status,
    statusText,
    venue: null,
    dateTimeGMT,
    teams,
    score,
    target: null,
    resultText: isTerminal ? statusText : null,
    matchStarted,
    matchEnded,
    bbbSupported: false,
    lastUpdatedAt: fetchedAtIso,
    isStale: false,
    disclaimer: 'Delayed summary data via CricketData.org API (never synthetic).'
  };
}

const CURRENT_MATCHES_PAGE_SIZE = 25;
const MAX_CURRENT_MATCH_PAGES = 4;

/**
 * Authorized CricketData.org v1 REST adapter (backend only — never leaks API key).
 * Reserves quota atomically right before EVERY upstream HTTP request (including
 * paginated currentMatches pages, cricScore top-up, scorecards, failures, and timeouts).
 */
export class CricketDataOrgProvider implements CricketDataProvider {
  readonly name = 'cricketdata.org';
  readonly selfReservesQuota = true;

  isConfigured(): boolean {
    const key = getEnv().cricketApiKey;
    return Boolean(key && !key.includes('your-') && !key.includes('replace-with'));
  }

  private async requestJson(
    endpoint: string,
    params: Record<string, string>,
    hooks?: ProviderQuotaHooks
  ): Promise<any> {
    const env = getEnv();
    if (!this.isConfigured()) {
      throw new ProviderError('unconfigured', 'Real cricket API key is not configured.');
    }

    if (hooks) {
      const reservation = await hooks.reserveCall();
      if (!reservation.allowed) {
        throw new ProviderError(
          reservation.reason === 'quota_exhausted'
            ? 'quota_exhausted'
            : reservation.reason === 'cooldown'
              ? 'rate_limited'
              : 'unavailable',
          reservation.reason === 'quota_exhausted'
            ? 'Daily external cricket API budget reached.'
            : reservation.reason === 'cooldown'
              ? 'Real cricket provider temporarily cooling down after rate limit.'
              : 'External cricket quota storage is temporarily unavailable.',
          reservation.retryAfterSeconds
        );
      }
    }

    const url = new URL(`${env.externalCricketBaseUrl}/${endpoint}`);
    url.searchParams.set('apikey', env.cricketApiKey);
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, v);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), env.externalCricketTimeoutMs);

    try {
      const response = await fetch(url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal
      });

      const retryAfterSeconds = parseRetryAfterHeader(response.headers.get('retry-after'));
      if (response.status === 429) {
        await hooks?.recordError('HTTP 429 rate limited');
        throw new ProviderError(
          'rate_limited',
          'Real cricket provider rate limit reached.',
          retryAfterSeconds ?? 60
        );
      }
      if (!response.ok) {
        await hooks?.recordError(`HTTP ${response.status}`);
        throw new ProviderError(
          'unavailable',
          `Real cricket provider responded with HTTP ${response.status}.`,
          retryAfterSeconds
        );
      }

      const body: any = await response.json();
      const hitsToday = typeof body?.info?.hitsToday === 'number' ? body.info.hitsToday : null;
      const hitsLimit = typeof body?.info?.hitsLimit === 'number' ? body.info.hitsLimit : null;
      if (hitsToday !== null || hitsLimit !== null) {
        await hooks?.reconcileUsage(hitsToday, hitsLimit);
      }

      if (!body || body.status === 'failure') {
        const reason = String(body?.reason || body?.info?.message || 'Provider returned failure status.');
        await hooks?.recordError(reason);
        if (/limit|quota|blocked|hits/i.test(reason)) {
          throw new ProviderError('quota_exhausted', 'Real cricket API daily hit limit reached.', 3600);
        }
        throw new ProviderError('unavailable', reason);
      }
      return body;
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        await hooks?.recordError('Request timed out');
        throw new ProviderError('timeout', 'Real cricket provider request timed out.');
      }
      await hooks?.recordError('Network/provider unavailable');
      throw new ProviderError('unavailable', 'Unable to reach real cricket data provider right now.');
    } finally {
      clearTimeout(timer);
    }
  }

  async fetchMatches(hooks?: ProviderQuotaHooks): Promise<ProviderFetchResult<ExternalMatchSummary[]>> {
    const nowIso = new Date().toISOString();
    const byId = new Map<string, ExternalMatchSummary>();
    let callsConsumed = 0;

    // 1. Primary: unpaginated /v1/cricScore returns ~150 matches (live + upcoming + results)
    //    in ONE shared API request — 3x more quota-efficient than paginating currentMatches.
    let cricScoreSucceeded = false;
    try {
      const scoreBody = await this.requestJson('cricScore', {}, hooks);
      callsConsumed += 1;
      const scoreRows: any[] = Array.isArray(scoreBody?.data) ? scoreBody.data : [];
      for (const row of scoreRows) {
        const m = normalizeCricScoreMatch(row, nowIso);
        if (m && !byId.has(m.externalId)) {
          byId.set(m.externalId, m);
        }
      }
      cricScoreSucceeded = byId.size > 0;
    } catch (err) {
      // Never bypass quota exhaustion, cooldowns, or unavailable quota storage via fallback.
      if (
        err instanceof ProviderError &&
        (err.code === 'quota_exhausted' || err.code === 'rate_limited' || err.code === 'unconfigured')
      ) {
        throw err;
      }
      if (err instanceof Error && /quota storage/i.test(err.message)) {
        throw err;
      }
    }

    if (cricScoreSucceeded) {
      return { data: Array.from(byId.values()), callsConsumed };
    }

    // 2. Bounded fallback: paginated currentMatches (max 4 pages, atomic per-page quota check)
    //    only when cricScore fails or returns zero usable records.
    let offset = 0;
    for (let page = 0; page < MAX_CURRENT_MATCH_PAGES; page++) {
      let body: any;
      try {
        body = await this.requestJson('currentMatches', { offset: String(offset) }, hooks);
        callsConsumed += 1;
      } catch (err) {
        if (page === 0) throw err;
        break;
      }
      const rows: any[] = Array.isArray(body?.data) ? body.data : [];
      for (const row of rows) {
        const m = normalizeCricketDataMatch(row, nowIso);
        if (m && !byId.has(m.externalId)) {
          byId.set(m.externalId, m);
        }
      }
      const totalRows = typeof body?.info?.totalRows === 'number' ? body.info.totalRows : rows.length;
      offset += rows.length;
      if (rows.length < CURRENT_MATCHES_PAGE_SIZE || offset >= totalRows) {
        break;
      }
    }

    return { data: Array.from(byId.values()), callsConsumed };
  }

  async fetchScorecard(
    externalId: string,
    hooks?: ProviderQuotaHooks
  ): Promise<ProviderFetchResult<ExternalScorecard>> {
    const body = await this.requestJson('match_scorecard', { id: externalId }, hooks);
    const nowIso = new Date().toISOString();
    return {
      data: normalizeCricketDataScorecard(externalId, body?.data, nowIso),
      callsConsumed: 1
    };
  }
}

const matchesCache = new CricketDataCache<ExternalMatchSummary[]>();
const scorecardCache = new CricketDataCache<ExternalScorecard>();
const quotaManager = new ProviderQuotaManager();
const defaultProvider = new CricketDataOrgProvider();
let testProviderOverride: CricketDataProvider | null = null;

export function setTestExternalCricketProvider(provider: CricketDataProvider | null): void {
  testProviderOverride = provider;
}

export function resetExternalCricketCachesForTest(): void {
  matchesCache.clear();
  scorecardCache.clear();
  quotaManager.resetMemoryForTest();
}

export function getExternalQuotaManagerForTest(): ProviderQuotaManager {
  return quotaManager;
}

function getActiveProvider(): CricketDataProvider {
  return testProviderOverride ?? defaultProvider;
}

function buildHooks(providerName: string, budget: number): ProviderQuotaHooks {
  return {
    reserveCall: () => quotaManager.reserveCall(providerName, budget),
    reconcileUsage: (hitsToday, hitsLimit) =>
      quotaManager.reconcileProviderUsage(providerName, hitsToday, hitsLimit),
    recordError: (message) => quotaManager.recordError(providerName, message)
  };
}

function isSelfReserving(provider: CricketDataProvider): boolean {
  return Boolean((provider as { selfReservesQuota?: boolean }).selfReservesQuota);
}

export async function getExternalMatches(
  categoryFilter?: 'live' | 'upcoming' | 'completed'
): Promise<ExternalMatchesResponse> {
  const env = getEnv();
  const provider = getActiveProvider();
  const ttlMs = env.externalCricketCacheTtlMs;
  const budget = env.externalCricketDailyBudget;
  const filterByCat = (list: ExternalMatchSummary[]) =>
    categoryFilter ? list.filter((m) => m.category === categoryFilter) : list;

  if (!provider.isConfigured()) {
    return {
      configured: false,
      provider: provider.name,
      status: 'unconfigured',
      message: 'Real cricket API key is not configured on this server. Explore our live simulation below.',
      matches: [],
      cachedAt: null,
      stale: false,
      quota: await quotaManager.getQuotaInfo(provider.name, budget, ttlMs)
    };
  }

  const fresh = matchesCache.getFresh('currentMatches');
  if (fresh) {
    return {
      configured: true,
      provider: provider.name,
      status: 'ok',
      message: null,
      matches: filterByCat(fresh.value),
      cachedAt: new Date(fresh.cachedAt).toISOString(),
      stale: false,
      quota: await quotaManager.getQuotaInfo(provider.name, budget, ttlMs)
    };
  }

  const gate = await quotaManager.canCall(provider.name, budget);
  const staleEntry = matchesCache.getStale('currentMatches');
  if (!gate.allowed) {
    return {
      configured: true,
      provider: provider.name,
      status: staleEntry ? 'stale' : gate.reason === 'quota_exhausted' ? 'quota_exhausted' : 'unavailable',
      message:
        gate.reason === 'quota_exhausted'
          ? 'Daily external cricket API budget reached. Showing last cached data if available.'
          : gate.reason === 'quota_unavailable'
            ? 'External cricket quota storage is temporarily unavailable. Showing cached data if available.'
            : 'Real cricket provider temporarily cooling down after rate limit.',
      matches: staleEntry ? filterByCat(staleEntry.value.map((m) => ({ ...m, isStale: true }))) : [],
      cachedAt: staleEntry ? new Date(staleEntry.cachedAt).toISOString() : null,
      stale: Boolean(staleEntry),
      quota: await quotaManager.getQuotaInfo(provider.name, budget, ttlMs)
    };
  }

  try {
    const hooks = buildHooks(provider.name, budget);
    const freshData = await matchesCache.singleflight('currentMatches', async () => {
      if (!isSelfReserving(provider)) {
        const resv = await quotaManager.reserveCall(provider.name, budget);
        if (!resv.allowed) {
          throw new ProviderError(
            resv.reason === 'quota_exhausted'
              ? 'quota_exhausted'
              : resv.reason === 'cooldown'
                ? 'rate_limited'
                : 'unavailable',
            resv.reason === 'quota_exhausted'
              ? 'Daily external cricket API budget reached.'
              : resv.reason === 'cooldown'
                ? 'Real cricket provider temporarily cooling down after rate limit.'
                : 'External cricket quota storage is temporarily unavailable.',
            resv.retryAfterSeconds
          );
        }
      }
      const result = await provider.fetchMatches(hooks);
      matchesCache.set('currentMatches', result.data, ttlMs);
      return result.data;
    });

    return {
      configured: true,
      provider: provider.name,
      status: 'ok',
      message: null,
      matches: filterByCat(freshData),
      cachedAt: new Date().toISOString(),
      stale: false,
      quota: await quotaManager.getQuotaInfo(provider.name, budget, ttlMs)
    };
  } catch (err) {
    if (err instanceof ProviderError && err.retryAfterSeconds) {
      await quotaManager.applyCooldown(provider.name, err.retryAfterSeconds);
    } else if (err instanceof ProviderError && err.code === 'quota_exhausted') {
      await quotaManager.applyCooldown(provider.name, 3600);
    }
    if (!isSelfReserving(provider) && err instanceof Error) {
      await quotaManager.recordError(provider.name, err.message);
    }

    const message =
      err instanceof ProviderError ? err.message : 'Real cricket provider is temporarily unavailable.';

    return {
      configured: true,
      provider: provider.name,
      status: staleEntry
        ? 'stale'
        : err instanceof ProviderError && err.code === 'quota_exhausted'
          ? 'quota_exhausted'
          : 'unavailable',
      message,
      matches: staleEntry ? filterByCat(staleEntry.value.map((m) => ({ ...m, isStale: true }))) : [],
      cachedAt: staleEntry ? new Date(staleEntry.cachedAt).toISOString() : null,
      stale: Boolean(staleEntry),
      quota: await quotaManager.getQuotaInfo(provider.name, budget, ttlMs)
    };
  }
}

export async function getExternalScorecard(externalId: string): Promise<ExternalScorecard> {
  const env = getEnv();
  const provider = getActiveProvider();
  const ttlMs = env.externalCricketScorecardTtlMs;
  const budget = env.externalCricketDailyBudget;

  if (!provider.isConfigured()) {
    throw new ProviderError('unconfigured', 'Real cricket API key is not configured on this server.');
  }

  const cacheKey = `scorecard:${externalId}`;
  const fresh = scorecardCache.getFresh(cacheKey);
  if (fresh) {
    return fresh.value;
  }

  const staleEntry = scorecardCache.getStale(cacheKey);
  const gate = await quotaManager.canCall(provider.name, budget);
  if (!gate.allowed) {
    if (staleEntry) {
      return { ...staleEntry.value, isStale: true };
    }
    throw new ProviderError(
      gate.reason === 'quota_exhausted'
        ? 'quota_exhausted'
        : gate.reason === 'cooldown'
          ? 'rate_limited'
          : 'unavailable',
      gate.reason === 'quota_exhausted'
        ? 'Daily external cricket API budget reached.'
        : gate.reason === 'cooldown'
          ? 'Real cricket provider temporarily cooling down.'
          : 'External cricket quota storage is temporarily unavailable.',
      gate.retryAfterSeconds
    );
  }

  const cachedMatches = matchesCache.getStale('currentMatches')?.value ?? [];
  const knownMatch = cachedMatches.find((m) => m.externalId === externalId);
  const isTerminal =
    knownMatch?.status === 'Completed' ||
    knownMatch?.status === 'Abandoned' ||
    knownMatch?.status === 'Cancelled';

  try {
    const hooks = buildHooks(provider.name, budget);
    return await scorecardCache.singleflight(cacheKey, async () => {
      if (!isSelfReserving(provider)) {
        const resv = await quotaManager.reserveCall(provider.name, budget);
        if (!resv.allowed) {
          throw new ProviderError(
            resv.reason === 'quota_exhausted' ? 'quota_exhausted' : 'rate_limited',
            resv.reason === 'quota_exhausted'
              ? 'Daily external cricket API budget reached.'
              : 'Real cricket provider temporarily cooling down.',
            resv.retryAfterSeconds
          );
        }
      }
      const res = await provider.fetchScorecard(externalId, hooks);
      const cleanedScorecard: ExternalScorecard = knownMatch?.teams?.length
        ? {
            ...res.data,
            innings: res.data.innings.map((inn) => ({
              ...inn,
              label: normalizeInningLabel(inn.label, knownMatch.teams)
            }))
          }
        : res.data;
      scorecardCache.set(cacheKey, cleanedScorecard, isTerminal ? 24 * 60 * 60 * 1000 : ttlMs, isTerminal);
      return cleanedScorecard;
    });
  } catch (err) {
    if (err instanceof ProviderError && err.retryAfterSeconds) {
      await quotaManager.applyCooldown(provider.name, err.retryAfterSeconds);
    }
    if (!isSelfReserving(provider) && err instanceof Error) {
      await quotaManager.recordError(provider.name, err.message);
    }
    if (staleEntry) {
      return { ...staleEntry.value, isStale: true };
    }
    throw err;
  }
}
