import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExternalMatchSummary, ExternalScorecard } from '@krikbuzz/shared';
import {
  clearTestDatabase,
  createTestApp,
  startTestMongo,
  stopTestMongo
} from '../helpers/testDb.js';
import { simulator } from '../../server/src/services/simulator.service.js';
import { ExternalApiQuotaModel } from '../../server/src/models/ExternalApiQuota.js';
import { getUtcDateKey } from '../../server/src/services/cricketDataCache.service.js';
import {
  getExternalQuotaManagerForTest,
  normalizeCricketDataMatch,
  normalizeCricketDataScorecard,
  normalizeInningLabel,
  resetExternalCricketCachesForTest,
  setTestExternalCricketProvider
} from '../../server/src/services/externalCricket.service.js';
import { ProviderError, type CricketDataProvider } from '../../server/src/services/cricketProvider.types.js';

const app = createTestApp();
const FIXED_NOW_MS = Date.parse('2026-12-26T12:00:00Z');
const FIXED_NOW_ISO = '2026-12-26T12:00:00.000Z';

function makeMatch(overrides: Partial<ExternalMatchSummary> = {}): ExternalMatchSummary {
  return {
    id: 'ext:match-1',
    source: 'external',
    externalId: 'match-1',
    name: 'India vs England, 1st T20I',
    tournament: 'Test Series',
    matchType: 'T20',
    category: 'live',
    status: 'Live',
    statusText: 'India batting',
    venue: 'Wankhede Stadium',
    dateTimeGMT: '2026-12-26T10:30:00Z',
    teams: [
      { name: 'India', shortName: 'IND' },
      { name: 'England', shortName: 'ENG' }
    ],
    score: [{ inning: 'India Innings 1', runs: 112, wickets: 2, overs: 12.4 }],
    target: null,
    resultText: null,
    matchStarted: true,
    matchEnded: false,
    bbbSupported: false,
    lastUpdatedAt: FIXED_NOW_ISO,
    isStale: false,
    disclaimer: 'Delayed summary data via CricketData.org API (never synthetic).',
    ...overrides
  };
}

function makeScorecard(externalId: string): ExternalScorecard {
  return {
    matchId: `ext:${externalId}`,
    externalId,
    source: 'external',
    innings: [
      {
        label: 'uzbekistan Inning 1',
        batting: [{ name: 'A. Batter', dismissal: 'not out', runs: 52, balls: 33, fours: 6, sixes: 2, strikeRate: 157.6 }],
        bowling: [{ name: 'B. Bowler', overs: '3.0', maidens: null, runs: 22, wickets: 1, economy: 7.33 }],
        extrasText: '4 (w 4)',
        totalText: '112/2 (12.4 ov)',
        fallOfWickets: [],
        yetToBat: []
      }
    ],
    lastUpdatedAt: FIXED_NOW_ISO,
    isStale: false,
    dataUnavailableReason: null
  };
}

describe('External Cricket Normalization, Classification, Persistent Quota & Isolation', () => {
  beforeAll(async () => {
    process.env.JWT_SECRET = 'test-jwt-secret-minimum-32-chars-external-cricket';
    process.env.CRICKET_API_KEY = '';
    process.env.EXTERNAL_CRICKET_DAILY_BUDGET = '90';
    process.env.EXTERNAL_CRICKET_CACHE_TTL_MS = '900000';
    process.env.EXTERNAL_CRICKET_SCORECARD_TTL_MS = '300000';
    await startTestMongo();
  });

  afterAll(async () => {
    await stopTestMongo();
  });

  beforeEach(async () => {
    await clearTestDatabase();
    await simulator.ensureMatchExists('demo');
    resetExternalCricketCachesForTest();
    setTestExternalCricketProvider(null);
    process.env.EXTERNAL_CRICKET_DAILY_BUDGET = '90';
    process.env.EXTERNAL_CRICKET_CACHE_TTL_MS = '900000';
    process.env.EXTERNAL_CRICKET_SCORECARD_TTL_MS = '300000';
  });

  afterEach(() => {
    vi.useRealTimers();
    setTestExternalCricketProvider(null);
  });

  it('classifies rain delay with score, interrupted, cancelled, abandoned, completed, stale, and ambiguous fixtures safely', () => {
    // 1. Live match with score
    const live = normalizeCricketDataMatch(
      {
        id: 'm1', name: 'A vs B', teams: ['India', 'Australia'],
        matchStarted: true, matchEnded: false, status: 'India batting',
        matchType: 't20', dateTimeGMT: '2026-12-26T10:30:00',
        score: [{ inning: 'India Inning 1', r: 90, w: 1, o: 10.2 }]
      },
      FIXED_NOW_ISO, FIXED_NOW_MS
    );
    expect(live?.status).toBe('Live');
    expect(live?.category).toBe('live');
    expect(live?.dateTimeGMT).toBe('2026-12-26T10:30:00Z');

    // 2. Rain delay WITH existing score and inconsistent matchStarted:false -> MUST NOT appear in Upcoming!
    const rainWithScore = normalizeCricketDataMatch(
      {
        id: 'sl-aus', name: 'Sri Lanka Women vs Australia Women, 1st ODI',
        teams: ['Sri Lanka Women', 'Australia Women'],
        matchStarted: false, matchEnded: false, status: 'Match delayed due to rain',
        matchType: 'odi', dateTimeGMT: '2026-12-26T08:00:00',
        score: [{ inning: 'Sri Lanka Women Inning 1', r: 92, w: 5, o: 21 }]
      },
      FIXED_NOW_ISO, FIXED_NOW_MS
    );
    expect(rainWithScore?.status).toBe('Rain Delay');
    expect(rainWithScore?.category).toBe('live');

    // 3. Interrupted / bad light with score -> live / Interrupted
    const interrupted = normalizeCricketDataMatch(
      {
        id: 'int-1', name: 'Eng vs SA', teams: ['England', 'South Africa'],
        matchStarted: true, matchEnded: false, status: 'Play interrupted due to bad light',
        matchType: 'test', dateTimeGMT: '2026-12-25T09:00:00Z',
        score: [{ inning: 'England Inning 1', r: 210, w: 4, o: 65 }]
      },
      FIXED_NOW_ISO, FIXED_NOW_MS
    );
    expect(interrupted?.status).toBe('Interrupted');
    expect(interrupted?.category).toBe('live');

    // 4. Terminal states (Completed / Cancelled / Abandoned) ALWAYS override score arrays
    const completed = normalizeCricketDataMatch(
      {
        id: 'm6', name: 'K vs L', teams: ['Team K', 'Team L'],
        matchStarted: true, matchEnded: true, status: 'Team K won by 14 runs (DLS method, rain)',
        dateTimeGMT: '2026-12-25T06:30:00',
        score: [{ inning: 'Team K Inning 1', r: 150, w: 6, o: 20 }]
      },
      FIXED_NOW_ISO, FIXED_NOW_MS
    );
    expect(completed?.status).toBe('Completed');
    expect(completed?.category).toBe('completed');
    expect(completed?.dateTimeGMT).toBe('2026-12-25T06:30:00Z');

    const abandoned = normalizeCricketDataMatch(
      {
        id: 'ab-1', name: 'X vs Y', teams: ['Team X', 'Team Y'],
        matchStarted: true, matchEnded: false, status: 'Match abandoned due to rain',
        dateTimeGMT: '2026-12-26T06:00:00Z',
        score: [{ inning: 'Team X Inning 1', r: 44, w: 1, o: 6.2 }]
      },
      FIXED_NOW_ISO, FIXED_NOW_MS
    );
    expect(abandoned?.status).toBe('Abandoned');
    expect(abandoned?.category).toBe('completed');

    const cancelled = normalizeCricketDataMatch(
      {
        id: 'cn-1', name: 'P vs Q', teams: ['Team P', 'Team Q'],
        matchStarted: false, matchEnded: false, status: 'Match cancelled',
        dateTimeGMT: '2026-12-27T06:00:00Z',
        score: []
      },
      FIXED_NOW_ISO, FIXED_NOW_MS
    );
    expect(cancelled?.status).toBe('Cancelled');
    expect(cancelled?.category).toBe('completed');

    // 5. Inconsistent upstream matchStarted:true on a future "Match starts at..." match -> Scheduled
    const upstreamQuirk = normalizeCricketDataMatch(
      {
        id: 'm7', name: 'Tbc vs Tbc', teams: ['Tbc', 'Tbc'],
        matchStarted: true, matchEnded: false, status: 'Match starts at Dec 27, 02:30 GMT',
        dateTimeGMT: '2026-12-27T02:30:00'
      },
      FIXED_NOW_ISO, FIXED_NOW_MS
    );
    expect(upstreamQuirk?.status).toBe('Scheduled');
    expect(upstreamQuirk?.category).toBe('upcoming');
    expect(upstreamQuirk?.dateTimeGMT).toBe('2026-12-27T02:30:00Z');

    // 6. Stale historical fixture (5 days old, unended) -> Data Unavailable (never Live!)
    const staleFixture = normalizeCricketDataMatch(
      {
        id: 'stale-1', name: 'Old vs Match', teams: ['Old', 'Match'],
        matchStarted: true, matchEnded: false, status: 'Match starts at Dec 21, 02:30 GMT',
        matchType: 't20', dateTimeGMT: '2026-12-21T02:30:00'
      },
      FIXED_NOW_ISO, FIXED_NOW_MS
    );
    expect(staleFixture?.status).toBe('Data Unavailable');
    expect(staleFixture?.category).toBe('completed');

    // 7. Ambiguous non-empty score without live/terminal wording is NOT blindly classified as Live
    const ambiguous = normalizeCricketDataMatch(
      {
        id: 'amb-1', name: 'U vs V', teams: ['U', 'V'],
        matchStarted: false, matchEnded: false, status: 'Pending update',
        matchType: 't20', dateTimeGMT: '2026-12-26T10:00:00Z',
        score: [{ inning: 'U Inning 1', r: 100, w: 3, o: 12 }]
      },
      FIXED_NOW_ISO, FIXED_NOW_MS
    );
    expect(ambiguous?.status).toBe('Data Unavailable');
    expect(ambiguous?.status).not.toBe('Live');
  });

  it('cleans unambiguous innings labels and preserves malformed multi-team labels without guessing', () => {
    const teams = [
      { name: 'Thailand', shortName: 'THAI' },
      { name: 'Uzbekistan', shortName: 'UZB' }
    ];
    expect(normalizeInningLabel('uzbekistan Inning 1', teams)).toBe('Uzbekistan Innings 1');
    expect(normalizeInningLabel('Thailand,Uzbekistan Inning 1', teams)).toBe('Thailand,Uzbekistan Inning 1');
    expect(normalizeInningLabel('  Unknown Team Inning 1  ', teams)).toBe('Unknown Team Inning 1');

    const empty = normalizeCricketDataScorecard('x1', { scorecard: [] }, FIXED_NOW_ISO);
    expect(empty.innings).toEqual([]);
    expect(empty.dataUnavailableReason).toMatch(/not available/i);
  });

  it('persists API quota in MongoDB across restarts, prevents concurrent overshoots, and reconciles provider hits', async () => {
    const qm = getExternalQuotaManagerForTest();
    const providerName = 'cricketdata.org';

    // 10 parallel reservations against budget=3 -> EXACTLY 3 allowed, 7 rejected
    const race = await Promise.all(Array.from({ length: 10 }, () => qm.reserveCall(providerName, 3)));
    expect(race.filter((r) => r.allowed)).toHaveLength(3);
    expect(race.filter((r) => !r.allowed && r.reason === 'quota_exhausted')).toHaveLength(7);

    // Simulate backend process restart by wiping ALL in-memory cache/quota state
    resetExternalCricketCachesForTest();
    const afterRestart = await qm.getQuotaInfo(providerName, 90, 900000);
    expect(afterRestart.persistent).toBe(true);
    expect(afterRestart.callsUsed).toBe(3);
    expect(afterRestart.callsRemaining).toBe(87);
    expect(afterRestart.utcDate).toBe(getUtcDateKey());

    // Confirm MongoDB document stores UTC key (never local midnight)
    const doc = await ExternalApiQuotaModel.findById(`${providerName}:${getUtcDateKey()}`).lean();
    expect(doc?.callsUsed).toBe(3);
    expect(doc?.callsReserved).toBe(3);

    // Provider-reported reconciliation (never moves backward)
    await qm.reconcileProviderUsage(providerName, 89, 100);
    await qm.reconcileProviderUsage(providerName, 40, 100); // stale out-of-order smaller report ignored!
    const reconciled = await qm.getQuotaInfo(providerName, 90, 900000);
    expect(reconciled.providerHitsToday).toBe(89);
    expect(reconciled.providerHitsLimit).toBe(100);
    expect(reconciled.callsRemaining).toBe(1);

    // Once provider-reported usage hits budget (90), reservations stop immediately
    await qm.reconcileProviderUsage(providerName, 90, 100);
    const blocked = await qm.reserveCall(providerName, 90);
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe('quota_exhausted');
  });

  it('returns honest unconfigured response when CRICKET_API_KEY is unset and rejects invalid params', async () => {
    const res = await request(app).get('/api/cricket/matches');
    expect(res.status).toBe(200);
    expect(res.body.configured).toBe(false);
    expect(res.body.status).toBe('unconfigured');
    expect(res.body.matches).toEqual([]);

    expect((await request(app).get('/api/cricket/matches/abc-123/scorecard')).status).toBe(503);
    expect((await request(app).get('/api/cricket/matches?category=invalid')).status).toBe(400);
    expect((await request(app).get('/api/cricket/matches/x/scorecard')).status).toBe(400);
  });

  it('caches match lists, filters categories, and deduplicates concurrent requests via singleflight', async () => {
    let fetchCalls = 0;
    const provider: CricketDataProvider = {
      name: 'mock-provider',
      isConfigured: () => true,
      fetchMatches: async () => {
        fetchCalls += 1;
        await new Promise((r) => setTimeout(r, 40));
        return {
          data: [
            makeMatch({ id: 'ext:live-1', externalId: 'live-1', category: 'live', status: 'Live' }),
            makeMatch({ id: 'ext:up-1', externalId: 'up-1', category: 'upcoming', status: 'Scheduled', matchStarted: false }),
            makeMatch({ id: 'ext:done-1', externalId: 'done-1', category: 'completed', status: 'Completed', matchEnded: true })
          ]
        };
      },
      fetchScorecard: async (id) => ({ data: makeScorecard(id) })
    };
    setTestExternalCricketProvider(provider);

    const parallel = await Promise.all([
      request(app).get('/api/cricket/matches'),
      request(app).get('/api/cricket/matches?category=live'),
      request(app).get('/api/cricket/matches?category=upcoming'),
      request(app).get('/api/cricket/matches?category=completed'),
      request(app).get('/api/cricket/matches')
    ]);
    expect(fetchCalls).toBe(1);
    expect(parallel[0].body.matches).toHaveLength(3);
    expect(parallel[1].body.matches[0].category).toBe('live');
    expect(parallel[2].body.matches[0].category).toBe('upcoming');
    expect(parallel[3].body.matches[0].category).toBe('completed');
    expect(parallel[0].body.quota.callsUsed).toBe(1);
    expect(parallel[0].body.quota.persistent).toBe(true);

    // Subsequent call served straight from cache (0 extra provider hits)
    expect((await request(app).get('/api/cricket/matches')).status).toBe(200);
    expect(fetchCalls).toBe(1);
  });

  it('handles timeout (504), quota exhaustion (429), Retry-After cooldown, and stale fallback', async () => {
    let mode: 'ok' | 'timeout' | 'rate_limit' | 'quota' = 'timeout';
    const provider: CricketDataProvider = {
      name: 'mock-provider',
      isConfigured: () => true,
      fetchMatches: async () => {
        if (mode === 'timeout') throw new ProviderError('timeout', 'Timed out');
        if (mode === 'rate_limit') throw new ProviderError('rate_limited', 'Rate limit hit', 120);
        if (mode === 'quota') throw new ProviderError('quota_exhausted', 'Daily quota hit', 3600);
        return { data: [makeMatch()] };
      },
      fetchScorecard: async (id) => {
        if (mode === 'timeout') throw new ProviderError('timeout', 'Timed out');
        if (mode === 'quota') throw new ProviderError('quota_exhausted', 'Daily quota hit', 3600);
        return { data: makeScorecard(id) };
      }
    };
    setTestExternalCricketProvider(provider);

    expect((await request(app).get('/api/cricket/matches/m100/scorecard')).status).toBe(504);
    const unavailable = await request(app).get('/api/cricket/matches');
    expect(unavailable.status).toBe(200);
    expect(unavailable.body.status).toBe('unavailable');
    expect(unavailable.body.matches).toEqual([]);

    // Daily budget exhaustion with populated cache -> serves stale marked isStale:true
    await ExternalApiQuotaModel.deleteMany({});
    resetExternalCricketCachesForTest();
    process.env.EXTERNAL_CRICKET_DAILY_BUDGET = '1';
    process.env.EXTERNAL_CRICKET_CACHE_TTL_MS = '5';
    mode = 'ok';
    const firstOk = await request(app).get('/api/cricket/matches');
    expect(firstOk.body.status).toBe('ok');

    await new Promise((r) => setTimeout(r, 20));
    const staleRes = await request(app).get('/api/cricket/matches');
    expect(staleRes.body.status).toBe('stale');
    expect(staleRes.body.stale).toBe(true);
    expect(staleRes.body.matches[0].isStale).toBe(true);

    // Uncached scorecard while budget exhausted -> 429
    expect((await request(app).get('/api/cricket/matches/uncached-1/scorecard')).status).toBe(429);

    // Persisted Retry-After cooldown blocks outbound calls cleanly even after in-memory reset
    await ExternalApiQuotaModel.deleteMany({});
    resetExternalCricketCachesForTest();
    process.env.EXTERNAL_CRICKET_DAILY_BUDGET = '90';
    mode = 'rate_limit';
    await request(app).get('/api/cricket/matches');
    resetExternalCricketCachesForTest(); // simulate restart during cooldown
    mode = 'ok';
    const cooling = await request(app).get('/api/cricket/matches');
    expect(cooling.body.status).toBe('unavailable');
    expect(cooling.body.message).toMatch(/cooling down/i);
  });

  it('caches completed match scorecards permanently, cleans unambiguous inning labels, and isolates demo', async () => {
    let scorecardCalls = 0;
    const provider: CricketDataProvider = {
      name: 'mock-provider',
      isConfigured: () => true,
      fetchMatches: async () => ({
        data: [
          makeMatch({
            id: 'ext:fin-99',
            externalId: 'fin-99',
            category: 'completed',
            status: 'Completed',
            matchEnded: true,
            teams: [
              { name: 'Thailand', shortName: 'THAI' },
              { name: 'Uzbekistan', shortName: 'UZB' }
            ]
          })
        ]
      }),
      fetchScorecard: async (id) => {
        scorecardCalls += 1;
        return { data: makeScorecard(id) };
      }
    };
    setTestExternalCricketProvider(provider);
    process.env.EXTERNAL_CRICKET_SCORECARD_TTL_MS = '10';

    await request(app).get('/api/cricket/matches');
    const sc1 = await request(app).get('/api/cricket/matches/fin-99/scorecard');
    expect(sc1.status).toBe(200);
    expect(sc1.body.scorecard.innings[0].label).toBe('Uzbekistan Innings 1');

    await new Promise((r) => setTimeout(r, 30));
    const sc2 = await request(app).get('/api/cricket/matches/fin-99/scorecard');
    expect(sc2.status).toBe(200);
    expect(scorecardCalls).toBe(1);

    const demoRes = await request(app).get('/api/matches');
    expect(demoRes.status).toBe(200);
    expect(demoRes.body.matches).toHaveLength(1);
    expect(demoRes.body.matches[0].matchId).toBe('demo');
  });

  it('fails closed (0 upstream calls) when quota storage is unavailable or disconnected', async () => {
    const qm = getExternalQuotaManagerForTest();
    let providerCalls = 0;
    const provider: CricketDataProvider = {
      name: 'mock-provider',
      isConfigured: () => true,
      fetchMatches: async () => {
        providerCalls += 1;
        return { data: [makeMatch()] };
      },
      fetchScorecard: async (id) => {
        providerCalls += 1;
        return { data: makeScorecard(id) };
      }
    };
    setTestExternalCricketProvider(provider);

    // First populate cache while DB is healthy
    process.env.EXTERNAL_CRICKET_CACHE_TTL_MS = '5';
    const okRes = await request(app).get('/api/cricket/matches');
    expect(okRes.status).toBe(200);
    expect(providerCalls).toBe(1);

    await new Promise((r) => setTimeout(r, 20)); // expire TTL

    // Simulate MongoDB quota read/write outage via spy
    const canSpy = vi.spyOn(qm, 'canCall').mockResolvedValue({ allowed: false, reason: 'quota_unavailable' });
    const resvSpy = vi.spyOn(qm, 'reserveCall').mockResolvedValue({ allowed: false, reason: 'quota_unavailable' });

    // Stale cached data served cleanly without making ANY upstream API call
    const staleWhileDown = await request(app).get('/api/cricket/matches');
    expect(staleWhileDown.status).toBe(200);
    expect(staleWhileDown.body.status).toBe('stale');
    expect(staleWhileDown.body.stale).toBe(true);
    expect(providerCalls).toBe(1);

    // Uncached scorecard returns HTTP 503 (never bypasses budget)
    const scUnavailable = await request(app).get('/api/cricket/matches/uncached-db-down/scorecard');
    expect(scUnavailable.status).toBe(503);
    expect(providerCalls).toBe(1);

    canSpy.mockRestore();
    resvSpy.mockRestore();
  });
});
