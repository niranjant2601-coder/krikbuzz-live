import { expect, test } from '@playwright/test';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connectDatabase, disconnectDatabase } from '../../server/src/config/db.js';
import { createApp } from '../../server/src/app.js';
import { wsHub } from '../../server/src/ws/hub.js';
import { simulator } from '../../server/src/services/simulator.service.js';
import { UserModel } from '../../server/src/models/User.js';
import { MatchModel } from '../../server/src/models/Match.js';
import { MatchCycleModel } from '../../server/src/models/MatchCycle.js';
import { DeliveryModel } from '../../server/src/models/Delivery.js';
import { PredictionModel } from '../../server/src/models/Prediction.js';
import { ChatMessageModel } from '../../server/src/models/ChatMessage.js';
import { AiCommentaryModel } from '../../server/src/models/AiCommentary.js';
import { AiQuotaUsageModel } from '../../server/src/models/AiQuotaUsage.js';
import { ExternalApiQuotaModel } from '../../server/src/models/ExternalApiQuota.js';
import { SequenceCounterModel } from '../../server/src/models/SequenceCounter.js';

let mongod: MongoMemoryServer;
let server: http.Server;
let baseUrl: string;

const clientDistDir = path.resolve(process.cwd(), 'client/dist');
const shotDir = path.resolve(process.cwd(), 'test-results/phase-screenshots');

const todayIso = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
const tomorrowIso = new Date(Date.now() + 26 * 3600 * 1000).toISOString();

const MOCK_CRICKET = {
  configured: true,
  provider: 'cricketdata.org',
  status: 'ok',
  message: null,
  cachedAt: new Date().toISOString(),
  stale: false,
  quota: { dailyBudget: 90, callsUsed: 1, callsRemaining: 89, cacheTtlMs: 900000, utcDate: new Date().toISOString().slice(0, 10), persistent: true },
  matches: [
    {
      id: 'ext:sa-eng', source: 'external', externalId: 'sa-eng',
      name: 'South Africa vs England', tournament: 'England tour of South Africa, 2026-27',
      matchType: 'TEST', category: 'live', status: 'Live',
      statusText: 'Day 1: 3rd Session - South Africa opt to bat', venue: null,
      dateTimeGMT: '2026-12-26T08:00:00Z',
      teams: [{ name: 'England', shortName: 'ENG' }, { name: 'South Africa', shortName: 'RSA' }],
      score: [{ inning: 'South Africa Innings 1', runs: 152, wickets: 5, overs: 51.4 }],
      target: null, resultText: null, matchStarted: true, matchEnded: false, bbbSupported: false,
      lastUpdatedAt: new Date().toISOString(), isStale: false,
      disclaimer: 'Delayed summary data via CricketData.org API (mocked in E2E test).'
    },
    {
      id: 'ext:aus-nz', source: 'external', externalId: 'aus-nz',
      name: 'Australia vs New Zealand', tournament: 'New Zealand tour of Australia, 2026-27',
      matchType: 'TEST', category: 'live', status: 'Stumps',
      statusText: 'Day 1: Stumps - New Zealand opt to bowl', venue: null,
      dateTimeGMT: '2026-12-26T11:30:00Z',
      teams: [{ name: 'Australia', shortName: 'AUS' }, { name: 'New Zealand', shortName: 'NZ' }],
      score: [{ inning: 'Australia Innings 1', runs: 81, wickets: 3, overs: 29 }],
      target: null, resultText: null, matchStarted: true, matchEnded: false, bbbSupported: false,
      lastUpdatedAt: new Date().toISOString(), isStale: false,
      disclaimer: 'Delayed summary data via CricketData.org API (mocked in E2E test).'
    },
    {
      id: 'ext:bbl-live', source: 'external', externalId: 'bbl-live',
      name: 'Melbourne Stars vs Perth Scorchers', tournament: 'Big Bash League 2026-27',
      matchType: 'T20', category: 'live', status: 'Live',
      statusText: 'Perth Scorchers need 97 runs in 60 balls', venue: null,
      dateTimeGMT: '2026-12-26T10:15:00Z',
      teams: [{ name: 'Melbourne Stars', shortName: 'MLS' }, { name: 'Perth Scorchers', shortName: 'PRS' }],
      score: [
        { inning: 'Melbourne Stars Innings 1', runs: 179, wickets: 9, overs: 20 },
        { inning: 'Perth Scorchers Innings 1', runs: 83, wickets: 3, overs: 10 }
      ],
      target: null, resultText: null, matchStarted: true, matchEnded: false, bbbSupported: false,
      lastUpdatedAt: new Date().toISOString(), isStale: false,
      disclaimer: 'Delayed summary data via CricketData.org API (mocked in E2E test).'
    },
    {
      id: 'ext:up-today', source: 'external', externalId: 'up-today',
      name: 'Sample T20 Today', tournament: 'Domestic Series',
      matchType: 'T20', category: 'upcoming', status: 'Scheduled',
      statusText: 'Match not started', venue: null,
      dateTimeGMT: todayIso,
      teams: [{ name: 'Team A', shortName: 'TMA' }, { name: 'Team B', shortName: 'TMB' }],
      score: [], target: null, resultText: null, matchStarted: false, matchEnded: false, bbbSupported: false,
      lastUpdatedAt: new Date().toISOString(), isStale: false,
      disclaimer: 'Delayed summary data via CricketData.org API (mocked in E2E test).'
    },
    {
      id: 'ext:up-tmrw', source: 'external', externalId: 'up-tmrw',
      name: 'Sample ODI Tomorrow', tournament: 'Bilateral Series',
      matchType: 'ODI', category: 'upcoming', status: 'Scheduled',
      statusText: 'Match not started', venue: null,
      dateTimeGMT: tomorrowIso,
      teams: [{ name: 'Team C', shortName: 'TMC' }, { name: 'Team D', shortName: 'TMD' }],
      score: [], target: null, resultText: null, matchStarted: false, matchEnded: false, bbbSupported: false,
      lastUpdatedAt: new Date().toISOString(), isStale: false,
      disclaimer: 'Delayed summary data via CricketData.org API (mocked in E2E test).'
    },
    {
      id: 'ext:done-1', source: 'external', externalId: 'done-1',
      name: 'Brisbane Heat vs Sydney Sixers', tournament: 'Big Bash League 2026-27',
      matchType: 'T20', category: 'completed', status: 'Completed',
      statusText: 'Sydney Sixers won by 27 runs', venue: null,
      dateTimeGMT: '2026-12-26T07:00:00Z',
      teams: [{ name: 'Brisbane Heat', shortName: 'BRH' }, { name: 'Sydney Sixers', shortName: 'SYS' }],
      score: [
        { inning: 'Brisbane Heat Innings 1', runs: 142, wickets: 6, overs: 20 },
        { inning: 'Sydney Sixers Innings 1', runs: 169, wickets: 7, overs: 20 }
      ],
      target: null, resultText: 'Sydney Sixers won by 27 runs', matchStarted: true, matchEnded: true, bbbSupported: false,
      lastUpdatedAt: new Date().toISOString(), isStale: false,
      disclaimer: 'Delayed summary data via CricketData.org API (mocked in E2E test).'
    }
  ]
};

test.beforeAll(async () => {
  if (!fs.existsSync(path.join(clientDistDir, 'sw.js'))) {
    throw new Error('Run npm run build before running match-centre-polish.spec.ts.');
  }
  fs.mkdirSync(shotDir, { recursive: true });
  process.env.NODE_ENV = 'production';
  process.env.JWT_SECRET = 'playwright-phase-secret-at-least-32-chars-long-88';
  process.env.SIMULATION_ENABLED = 'false';
  process.env.GEMINI_API_KEY = '';
  process.env.GEMINI_COMMENTARY_ENABLED = 'false';
  process.env.CRICKET_API_KEY = '';
  process.env.CORS_ORIGIN = '*';

  mongod = await MongoMemoryServer.create();
  await connectDatabase(mongod.getUri());
  await Promise.all([
    UserModel.syncIndexes(), MatchModel.syncIndexes(), MatchCycleModel.syncIndexes(),
    DeliveryModel.syncIndexes(), PredictionModel.syncIndexes(), ChatMessageModel.syncIndexes(),
    AiCommentaryModel.syncIndexes(), AiQuotaUsageModel.syncIndexes(), ExternalApiQuotaModel.syncIndexes(),
    SequenceCounterModel.syncIndexes()
  ]);
  await simulator.ensureMatchExists('demo');

  const app = createApp();
  server = http.createServer(app);
  wsHub.setSnapshotProvider(async (matchId) => {
    const summary = await simulator.getMatchSummary(matchId);
    if (!summary) return null;
    return { type: 'snapshot', match: summary, replayedCount: 0, lastSeq: summary.lastSeq };
  });
  wsHub.attach(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as { port: number }).port;
  baseUrl = `http://127.0.0.1:${port}`;
});

test.afterAll(async () => {
  await wsHub.close();
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await disconnectDatabase();
  await mongod.stop();
});

test.beforeEach(async () => {
  await Promise.all([
    UserModel.deleteMany({}), MatchModel.deleteMany({}), MatchCycleModel.deleteMany({}),
    DeliveryModel.deleteMany({}), PredictionModel.deleteMany({}), ChatMessageModel.deleteMany({}),
    AiCommentaryModel.deleteMany({}), AiQuotaUsageModel.deleteMany({}), ExternalApiQuotaModel.deleteMany({}),
    SequenceCounterModel.deleteMany({})
  ]);
  await simulator.ensureMatchExists('demo');
});

async function completeDemoMatch(): Promise<void> {
  let summary = await simulator.getMatchSummary('demo');
  let guard = 0;
  while (summary!.status !== 'completed' && guard < 120) {
    const res = await simulator.simulateOneBall('demo', {
      legalBall: true,
      extraType: 'none',
      extraRuns: 0,
      runsBat: guard === 0 ? 4 : guard === 1 ? 6 : 2,
      isWicket: summary!.currentInnings === 1 ? false : guard % 3 === 0,
      wicketType: summary!.currentInnings === 2 && guard % 3 === 0 ? 'caught' : null
    });
    summary = res.match;
    guard += 1;
  }
}

test.describe('Phase 2–5 — Commentary, Cycle Transition, History & Real Cricket Polish', () => {
  test('commentary filters, end-of-over summaries, smooth cycle transition without reload, Recent Demo Results & auth modal preservation', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.evaluate(() => {
      localStorage.setItem('krikbuzz_theme', 'dark');
      (window as any).__noReloadToken = 'INTACT';
    });
    await page.reload({ waitUntil: 'networkidle' });
    await page.evaluate(() => { (window as any).__noReloadToken = 'INTACT'; });

    // Seed 1 full over (with 1 wide!) + 1 boundary + 1 wicket so End of Over card & filters shine
    const seq = [
      { legalBall: true, extraType: 'none' as const, extraRuns: 0, runsBat: 4, isWicket: false, wicketType: null },
      { legalBall: false, extraType: 'wide' as const, extraRuns: 1, runsBat: 0, isWicket: false, wicketType: null },
      { legalBall: true, extraType: 'none' as const, extraRuns: 0, runsBat: 1, isWicket: false, wicketType: null },
      { legalBall: true, extraType: 'none' as const, extraRuns: 0, runsBat: 0, isWicket: true, wicketType: 'bowled' },
      { legalBall: true, extraType: 'none' as const, extraRuns: 0, runsBat: 6, isWicket: false, wicketType: null },
      { legalBall: true, extraType: 'none' as const, extraRuns: 0, runsBat: 0, isWicket: false, wicketType: null },
      { legalBall: true, extraType: 'none' as const, extraRuns: 0, runsBat: 2, isWicket: false, wicketType: null }
    ];
    for (const o of seq) {
      await simulator.simulateOneBall('demo', o);
    }

    await expect(page.getByText(/End of Over 1/i).first()).toBeVisible();
    await page.screenshot({ path: path.join(shotDir, 'demo-scoreboard-dark.png'), fullPage: true });

    // Test commentary filters: Boundaries, Wickets, Overs
    const filterGroup = page.getByRole('group', { name: 'Commentary filters' });
    await filterGroup.getByRole('button', { name: 'Overs' }).click();
    await expect(page.getByText(/This over:/i)).toBeVisible();
    await page.screenshot({ path: path.join(shotDir, 'commentary-overs-dark.png'), fullPage: true });
    await filterGroup.getByRole('button', { name: 'Boundaries' }).click();
    await filterGroup.getByRole('button', { name: 'Wickets' }).click();
    await filterGroup.getByRole('button', { name: 'All' }).click();

    // Light mode scoreboard & detailed scorecard screenshots
    await page.evaluate(() => localStorage.setItem('krikbuzz_theme', 'light'));
    await page.reload({ waitUntil: 'networkidle' });
    await page.evaluate(() => { (window as any).__noReloadToken = 'INTACT'; });
    await page.screenshot({ path: path.join(shotDir, 'demo-scoreboard-light.png'), fullPage: true });
    await page.getByRole('tab', { name: /^Scorecard$/i }).click();
    await page.screenshot({ path: path.join(shotDir, 'detailed-scorecard-light.png'), fullPage: true });
    await page.getByRole('tab', { name: /Commentary & Chat/i }).click();

    // Open signup modal and type into name input — must survive live cycle transition!
    await page.getByRole('button', { name: /Join free/i }).click();
    const nameInput = page.getByLabel('Display name');
    await nameInput.fill('Mid-Transition User');

    // Complete Cycle #1 and roll over to Cycle #2 WITHOUT page reload
    await completeDemoMatch();
    await expect(page.locator('header')).toContainText('Seq #');
    await simulator.resetMatchCycle('demo');
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 4, isWicket: false, wicketType: null
    });

    // No reload occurred AND auth modal preserved user input!
    expect(await page.evaluate(() => (window as any).__noReloadToken)).toBe('INTACT');
    await expect(nameInput).toHaveValue('Mid-Transition User');
    await page.keyboard.press('Escape');

    // Dismissible previous result banner appears + Recent Demo Results lists Cycle #1
    await expect(page.getByText(/Cycle #1 finished:/i)).toBeVisible();
    await page.screenshot({ path: path.join(shotDir, 'match-completion-banner.png'), fullPage: true });

    await expect(page.getByRole('region', { name: 'Recent Demo Results' })).toBeVisible();
    await page.getByRole('button', { name: 'View Previous Match' }).click();
    await expect(page.getByText(/Archived Demo Match/i)).toBeVisible();
    await page.screenshot({ path: path.join(shotDir, 'previous-match-history.png'), fullPage: true });

    // Live cycle rolls again while user reads archived Cycle #1 -> user stays on Cycle #1!
    await completeDemoMatch();
    await simulator.resetMatchCycle('demo');
    await expect(page.getByText(/Archived Demo Match/i)).toBeVisible();
    await expect(page.getByRole('button', { name: /Back to Live Demo/i })).toBeVisible();
    await page.getByRole('button', { name: /Back to Live Demo/i }).click();
    await expect(page.getByText('Live Simulation').first()).toBeVisible();

    // Mobile dark screenshot
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => localStorage.setItem('krikbuzz_theme', 'dark'));
    await page.reload({ waitUntil: 'networkidle' });
    await page.screenshot({ path: path.join(shotDir, 'mobile-demo-dark.png'), fullPage: true });
  });

  test('Real Cricket tabs show SA vs ENG, AUS vs NZ Stumps, IST-grouped Upcoming, Results search/format filter, and stay selected across demo rollover', async ({ page }) => {
    await page.route('**/api/cricket/matches', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_CRICKET) });
    });

    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.evaluate(() => localStorage.setItem('krikbuzz_theme', 'dark'));
    await page.reload({ waitUntil: 'networkidle' });

    // Live Matches tab
    await page.getByRole('tab', { name: 'Live Matches' }).click();
    await expect(page.getByText('South Africa vs England')).toBeVisible();
    await expect(page.getByText('Australia vs New Zealand')).toBeVisible();
    await expect(page.getByText('Stumps', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Melbourne Stars vs Perth Scorchers')).toBeVisible();
    await page.screenshot({ path: path.join(shotDir, 'real-live-matches-dark.png'), fullPage: true });

    // Local format filter (zero extra API hits)
    await page.getByRole('group', { name: 'Format filters' }).getByRole('button', { name: 'TEST' }).click();
    await expect(page.getByText('South Africa vs England')).toBeVisible();
    await expect(page.getByText('Melbourne Stars vs Perth Scorchers')).toHaveCount(0);
    await page.getByRole('group', { name: 'Format filters' }).getByRole('button', { name: 'All' }).click();

    // Select SA vs ENG and rollover Demo match -> MUST stay on SA vs ENG!
    await page.getByText('South Africa vs England').click();
    await expect(page.getByText(/External Match · Live/i)).toBeVisible();
    await simulator.resetMatchCycle('demo');
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 6, isWicket: false, wicketType: null
    });
    await expect(page.getByText(/External Match · Live/i)).toBeVisible();

    // Upcoming grouped by Today / Tomorrow in Light Mode
    await page.evaluate(() => localStorage.setItem('krikbuzz_theme', 'light'));
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('tab', { name: 'Upcoming' }).click();
    await expect(page.getByText('Sample T20 Today')).toBeVisible();
    await expect(page.getByText('Sample ODI Tomorrow')).toBeVisible();
    await page.screenshot({ path: path.join(shotDir, 'real-upcoming-grouped-light.png'), fullPage: true });

    // Mobile light screenshot of Live Matches
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('tab', { name: 'Live Matches' }).click();
    await expect(page.getByText('South Africa vs England')).toBeVisible();
    await page.screenshot({ path: path.join(shotDir, 'mobile-live-matches-light.png'), fullPage: true });

    // Results dark screenshot + search filter
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.evaluate(() => localStorage.setItem('krikbuzz_theme', 'dark'));
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('tab', { name: 'Results' }).click();
    await expect(page.getByText('Brisbane Heat vs Sydney Sixers')).toBeVisible();
    await page.getByRole('searchbox', { name: /Filter matches by team or series/i }).fill('Sixers');
    await expect(page.getByText('Brisbane Heat vs Sydney Sixers')).toBeVisible();
    await page.screenshot({ path: path.join(shotDir, 'real-results-dark.png'), fullPage: true });
  });
});
