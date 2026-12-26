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
  CricketDataOrgProvider,
  getExternalQuotaManagerForTest,
  normalizeCricScoreMatch,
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

  it('uses single-hit cricScore as primary across Live/Upcoming/Results, classifies Stumps/Lunch/Tea, handles malformed data, and falls back to paginated currentMatches safely', async () => {
    // 1. Multi-day Test with MISSING matchType stays Live 30 hours after Day 1 start
    const day2StartMs = Date.parse('2026-12-27T14:00:00Z');
    const saEng = normalizeCricketDataMatch(
      {
        id: '549686c8-e049-479d-8832-a253a3438830',
        name: 'South Africa vs England, 2nd Test, England tour of South Africa, 2026-27',
        teams: ['South Africa', 'England'],
        matchStarted: true,
        matchEnded: false,
        status: 'Day 1: 3rd Session - South Africa opt to bat',
        dateTimeGMT: '2026-12-26T08:00:00',
        score: [{ r: 152, w: 5, o: 51.4, inning: 'south africa Inning 1' }]
      },
      FIXED_NOW_ISO,
      day2StartMs
    );
    expect(saEng?.category).toBe('live');
    expect(saEng?.status).toBe('Live');
    expect(saEng?.score[0].inning).toBe('South Africa Innings 1');

    // 2. Stumps, Lunch, Tea, and Innings Break classify distinctly under live
    const ausNz = normalizeCricketDataMatch(
      {
        id: '5a984dfc', name: 'Australia vs New Zealand, 3rd Test', matchType: 'test',
        teams: ['Australia', 'New Zealand'], matchStarted: true, matchEnded: false,
        status: 'Day 1: Stumps - New Zealand opt to bowl', dateTimeGMT: '2026-12-26T11:30:00',
        score: [{ r: 81, w: 3, o: 29, inning: 'Australia Inning 1' }]
      },
      FIXED_NOW_ISO, FIXED_NOW_MS
    );
    expect(ausNz?.category).toBe('live');
    expect(ausNz?.status).toBe('Stumps');

    const lunchBreak = normalizeCricketDataMatch(
      {
        id: 'lunch-1', name: 'A vs B, 1st Test', teams: ['A', 'B'],
        matchStarted: true, matchEnded: false, status: 'Day 2: Lunch',
        dateTimeGMT: '2026-12-26T08:00:00', score: [{ r: 140, w: 2, o: 42, inning: 'A Inning 1' }]
      },
      FIXED_NOW_ISO, FIXED_NOW_MS
    );
    expect(lunchBreak?.status).toBe('Lunch');

    const teaBreak = normalizeCricketDataMatch(
      {
        id: 'tea-1', name: 'A vs B, 1st Test', teams: ['A', 'B'],
        matchStarted: true, matchEnded: false, status: 'Day 2: Tea',
        dateTimeGMT: '2026-12-26T08:00:00', score: [{ r: 240, w: 4, o: 72, inning: 'A Inning 1' }]
      },
      FIXED_NOW_ISO, FIXED_NOW_MS
    );
    expect(teaBreak?.category).toBe('live');
    expect(teaBreak?.status).toBe('Tea');

    const innBreak = normalizeCricketDataMatch(
      {
        id: 'ib-1', name: 'C vs D, 1st ODI', teams: ['C', 'D'],
        matchStarted: true, matchEnded: false, status: 'Innings Break',
        dateTimeGMT: '2026-12-26T08:00:00', score: [{ r: 270, w: 6, o: 50, inning: 'C Inning 1' }]
      },
      FIXED_NOW_ISO, FIXED_NOW_MS
    );
    expect(innBreak?.status).toBe('Innings Break');

    // 3. cricScore normalizer: multi-innings, declared scores, and malformed/partial rows
    const multiInn = normalizeCricScoreMatch(
      {
        id: 'cs-multi', dateTimeGMT: '2026-12-26T08:00:00', matchType: '',
        status: 'Day 3: Tea', ms: 'live',
        t1: 'England [ENG]', t2: 'South Africa [RSA]',
        t1s: '320/8d (98.2)', t2s: '250/10 (70) & 45/1 (14)',
        series: 'England tour of South Africa, 2026-27'
      },
      FIXED_NOW_ISO, FIXED_NOW_MS
    );
    expect(multiInn?.matchType).toBe('TEST');
    expect(multiInn?.status).toBe('Tea');
    expect(multiInn?.score).toHaveLength(3);
    expect(multiInn?.score[0]).toEqual({ inning: 'England Innings 1', runs: 320, wickets: 8, overs: 98.2 });
    expect(multiInn?.score[2]).toEqual({ inning: 'South Africa Innings 2', runs: 45, wickets: 1, overs: 14 });
    // Malformed row dropped cleanly; unparseable score never invents wickets
    expect(normalizeCricScoreMatch({ id: '', t1: 'A', t2: 'B' }, FIXED_NOW_ISO)).toBeNull();
    const partialCs = normalizeCricScoreMatch(
      { id: 'cs-part', ms: 'live', status: 'In progress', t1: 'Team X', t2: 'Team Y', t1s: '195 (62.3)', t2s: '' },
      FIXED_NOW_ISO, FIXED_NOW_MS
    );
    expect(partialCs?.score).toEqual([]);

    // 4. Primary fetchMatches uses EXACTLY ONE shared cricScore request across all 3 categories + deduplicates IDs
    process.env.CRICKET_API_KEY = 'mock-only-key-for-unit-test';
    const seenPrimaryUrls: string[] = [];
    let fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      seenPrimaryUrls.push(url);
      if (url.includes('/cricScore')) {
        return new Response(
          JSON.stringify({
            status: 'success',
            info: { hitsToday: 1, hitsLimit: 100 },
            data: [
              {
                id: '549686c8-e049-479d-8832-a253a3438830', dateTimeGMT: '2026-12-26T08:00:00', matchType: '',
                status: 'Day 1: 3rd Session - South Africa opt to bat', ms: 'live',
                t1: 'England [ENG]', t2: 'South Africa [RSA]', t1s: '', t2s: '152/5 (51.4)',
                series: 'England tour of South Africa, 2026-27'
              },
              {
                // Duplicate ID must be deduplicated cleanly
                id: '549686c8-e049-479d-8832-a253a3438830', dateTimeGMT: '2026-12-26T08:00:00', matchType: '',
                status: 'Day 1: 3rd Session', ms: 'live',
                t1: 'England [ENG]', t2: 'South Africa [RSA]', t1s: '', t2s: '150/5 (51)',
                series: 'England tour of South Africa, 2026-27'
              },
              {
                id: '5a984dfc-39ac-4833-9d0b-5b080533c12e', dateTimeGMT: '2026-12-26T11:30:00', matchType: 'test',
                status: 'Day 1: Stumps - New Zealand opt to bowl', ms: 'live',
                t1: 'Australia [AUS]', t2: 'New Zealand [NZ]', t1s: '81/3 (29)', t2s: '',
                series: 'New Zealand tour of Australia, 2026-27'
              },
              {
                id: '7938840e-ef01-4724-acbb-271c992160e9', dateTimeGMT: '2026-12-26T10:15:00', matchType: 't20',
                status: 'Perth Scorchers need 97 runs in 60 balls', ms: 'live',
                t1: 'Melbourne Stars [MLS]', t2: 'Perth Scorchers [PRS]', t1s: '179/9 (20)', t2s: '83/3 (10)',
                series: 'Big Bash League 2026-27'
              },
              {
                id: 'up-bbl', dateTimeGMT: '2026-12-29T08:15:00', matchType: 't20',
                status: 'Match starts at Dec 29, 08:15 GMT', ms: 'fixture',
                t1: 'Hobart Hurricanes [HBH]', t2: 'Melbourne Stars [MLS]', t1s: '', t2s: '',
                series: 'Big Bash League 2026-27'
              },
              {
                id: 'done-bbl', dateTimeGMT: '2026-12-26T07:00:00', matchType: 't20',
                status: 'Sydney Sixers won by 27 runs', ms: 'result',
                t1: 'Brisbane Heat [BRH]', t2: 'Sydney Sixers [SYS]', t1s: '142/6 (20)', t2s: '169/7 (20)',
                series: 'Big Bash League 2026-27'
              }
            ]
          }),
          { status: 200 }
        );
      }
      if (url.includes('/match_scorecard')) {
        return new Response(
          JSON.stringify({ status: 'success', data: { scorecard: [] } }),
          { status: 200 }
        );
      }
      return new Response('unexpected', { status: 500 });
    });

    try {
      const provider = new CricketDataOrgProvider();
      let reserved = 0;
      const result = await provider.fetchMatches({
        reserveCall: async () => { reserved += 1; return { allowed: true }; },
        reconcileUsage: async () => {},
        recordError: async () => {}
      });
      expect(reserved).toBe(1);
      expect(result.callsConsumed).toBe(1);
      expect(seenPrimaryUrls).toHaveLength(1);
      expect(seenPrimaryUrls[0]).toContain('/cricScore');

      const live = result.data.filter((m) => m.category === 'live');
      expect(live.map((m) => m.externalId).sort()).toEqual([
        '549686c8-e049-479d-8832-a253a3438830',
        '5a984dfc-39ac-4833-9d0b-5b080533c12e',
        '7938840e-ef01-4724-acbb-271c992160e9'
      ]);
      expect(result.data.find((m) => m.externalId === '549686c8-e049-479d-8832-a253a3438830')?.score[0].runs).toBe(152);
      expect(result.data.find((m) => m.externalId === '5a984dfc-39ac-4833-9d0b-5b080533c12e')?.status).toBe('Stumps');
      expect(result.data.filter((m) => m.category === 'upcoming').map((m) => m.externalId)).toEqual(['up-bbl']);
      expect(result.data.filter((m) => m.category === 'completed').map((m) => m.externalId)).toEqual(['done-bbl']);

      // Verify cricScore UUID works seamlessly with fetchScorecard
      const scRes = await provider.fetchScorecard('549686c8-e049-479d-8832-a253a3438830');
      expect(scRes.data.externalId).toBe('549686c8-e049-479d-8832-a253a3438830');
      expect(seenPrimaryUrls[1]).toContain('id=549686c8-e049-479d-8832-a253a3438830');

      // 5. Bounded fallback to paginated currentMatches when cricScore fails with HTTP 500
      fetchSpy.mockRestore();
      const fallbackUrls: string[] = [];
      fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        fallbackUrls.push(url);
        if (url.includes('/cricScore')) {
          return new Response('server error', { status: 500 });
        }
        if (url.includes('/currentMatches') && url.includes('offset=0')) {
          const completedPage = Array.from({ length: 25 }, (_, i) => ({
            id: `done-${i}`, name: `Team A vs Team B ${i}`, teams: ['Team A', 'Team B'],
            matchStarted: true, matchEnded: true, status: 'Team A won by 10 runs',
            dateTimeGMT: '2026-12-25T06:00:00'
          }));
          return new Response(JSON.stringify({ status: 'success', info: { totalRows: 26 }, data: completedPage }), { status: 200 });
        }
        if (url.includes('/currentMatches') && url.includes('offset=25')) {
          return new Response(
            JSON.stringify({
              status: 'success', info: { totalRows: 26 },
              data: [
                {
                  id: 'sa-eng-fb', name: 'South Africa vs England, 2nd Test', teams: ['South Africa', 'England'],
                  matchStarted: true, matchEnded: false, status: 'Day 1: 3rd Session - South Africa opt to bat',
                  dateTimeGMT: '2026-12-26T08:00:00', score: [{ r: 152, w: 5, o: 51.4, inning: 'south africa Inning 1' }]
                }
              ]
            }),
            { status: 200 }
          );
        }
        return new Response('not found', { status: 404 });
      });

      let fbReserved = 0;
      const fbResult = await provider.fetchMatches({
        reserveCall: async () => { fbReserved += 1; return { allowed: true }; },
        reconcileUsage: async () => {},
        recordError: async () => {}
      });
      expect(fbReserved).toBe(3); // 1 failed cricScore + 2 currentMatches pages
      expect(fallbackUrls.some((u) => u.includes('offset=25'))).toBe(true);
      expect(fbResult.data.filter((m) => m.category === 'live').map((m) => m.externalId)).toEqual(['sa-eng-fb']);

      // 6. Fallback MUST NOT fire on HTTP 429 rate_limited
      fetchSpy.mockRestore();
      const rateUrls: string[] = [];
      fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        rateUrls.push(String(input));
        return new Response('too many requests', { status: 429, headers: { 'retry-after': '60' } });
      });
      await expect(
        provider.fetchMatches({
          reserveCall: async () => ({ allowed: true }),
          reconcileUsage: async () => {},
          recordError: async () => {}
        })
      ).rejects.toThrow(/rate limit/i);
      expect(rateUrls).toHaveLength(1);
    } finally {
      fetchSpy.mockRestore();
      process.env.CRICKET_API_KEY = '';
    }
  });
});
