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
import { SequenceCounterModel } from '../../server/src/models/SequenceCounter.js';

let mongod: MongoMemoryServer;
let server: http.Server;
let baseUrl: string;

const clientDistDir = path.resolve(process.cwd(), 'client/dist');
const screenshotDir = path.resolve(process.cwd(), 'test-results/screenshots');

const MOCK_EXTERNAL_MATCHES = {
  configured: true,
  provider: 'cricketdata.org',
  status: 'ok',
  message: null,
  cachedAt: '2026-12-26T10:00:00.000Z',
  stale: false,
  quota: {
    dailyBudget: 90,
    callsUsed: 1,
    callsRemaining: 89,
    cacheTtlMs: 900000,
    utcDate: '2026-12-26'
  },
  matches: [
    {
      id: 'ext:ind-aus-mock-1',
      source: 'external',
      externalId: 'ind-aus-mock-1',
      name: 'India vs Australia, 2nd T20I (Mock Fixture)',
      tournament: 'Bilateral Series (Mocked)',
      matchType: 'T20',
      category: 'live',
      status: 'Live',
      statusText: 'India opt to bat',
      venue: 'M. Chinnaswamy Stadium, Bengaluru',
      dateTimeGMT: '2026-12-26T13:30:00Z',
      teams: [
        { name: 'India', shortName: 'IND' },
        { name: 'Australia', shortName: 'AUS' }
      ],
      score: [{ inning: 'India Inning 1', runs: 142, wickets: 3, overs: 15.2 }],
      target: null,
      resultText: null,
      matchStarted: true,
      matchEnded: false,
      bbbSupported: false,
      lastUpdatedAt: '2026-12-26T10:00:00.000Z',
      isStale: false,
      disclaimer: 'Delayed summary data via CricketData.org API (mocked in E2E test).'
    }
  ]
};

const MOCK_EXTERNAL_SCORECARD = {
  scorecard: {
    matchId: 'ext:ind-aus-mock-1',
    externalId: 'ind-aus-mock-1',
    source: 'external',
    lastUpdatedAt: '2026-12-26T10:00:00.000Z',
    isStale: false,
    dataUnavailableReason: null,
    innings: [
      {
        label: 'India Inning 1',
        batting: [
          { name: 'R. Sharma', dismissal: 'c Keeper b Starc', runs: 54, balls: 34, fours: 6, sixes: 3, strikeRate: 158.8 },
          { name: 'S. Yadav', dismissal: 'not out', runs: 41, balls: 24, fours: 4, sixes: 2, strikeRate: 170.8 }
        ],
        bowling: [
          { name: 'M. Starc', overs: '3.2', maidens: null, runs: 31, wickets: 1, economy: 9.3 }
        ],
        extrasText: '7 (w 5, nb 2)',
        totalText: '142/3 (15.2 ov)',
        fallOfWickets: [],
        yetToBat: []
      }
    ]
  }
};

test.beforeAll(async () => {
  if (!fs.existsSync(path.join(clientDistDir, 'sw.js'))) {
    throw new Error('Production build missing client/dist/sw.js. Run `npm run build` first.');
  }
  fs.mkdirSync(screenshotDir, { recursive: true });

  process.env.NODE_ENV = 'production';
  process.env.JWT_SECRET = 'playwright-theme-secret-at-least-32-chars-long-99';
  process.env.SIMULATION_ENABLED = 'false';
  process.env.GEMINI_API_KEY = '';
  process.env.GEMINI_COMMENTARY_ENABLED = 'false';
  process.env.CRICKET_API_KEY = '';
  process.env.CORS_ORIGIN = '*';

  mongod = await MongoMemoryServer.create();
  await connectDatabase(mongod.getUri());
  await Promise.all([
    UserModel.syncIndexes(),
    MatchModel.syncIndexes(),
    MatchCycleModel.syncIndexes(),
    DeliveryModel.syncIndexes(),
    PredictionModel.syncIndexes(),
    ChatMessageModel.syncIndexes(),
    AiCommentaryModel.syncIndexes(),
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
    UserModel.deleteMany({}),
    MatchModel.deleteMany({}),
    MatchCycleModel.deleteMany({}),
    DeliveryModel.deleteMany({}),
    PredictionModel.deleteMany({}),
    ChatMessageModel.deleteMany({}),
    AiCommentaryModel.deleteMany({}),
    SequenceCounterModel.deleteMany({})
  ]);
  await simulator.ensureMatchExists('demo');
  // Seed a realistic 7-ball demo state so scorecards, momentum, and insights render richly
  const seq = [4, 1, 6, 0, 2, 1, 4];
  for (let i = 0; i < seq.length; i++) {
    await simulator.simulateOneBall('demo', {
      legalBall: true,
      extraType: 'none',
      extraRuns: 0,
      runsBat: seq[i],
      isWicket: i === 3,
      wicketType: i === 3 ? 'caught' : null
    });
  }
});

async function waitForServiceWorkerControl(page: import('@playwright/test').Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve) => {
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
      });
    }
  });
}

test.describe('Dual Theme, Responsive Viewports & Match Centre (Mocked External API)', () => {
  test('Dark, Light, System theme switching persists across reload and works offline', async ({ context, page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await expect(page.getByText('Live Simulation').first()).toBeVisible();
    await waitForServiceWorkerControl(page);

    // System preference (dark) -> html.dark
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#060d18');

    // Cycle: system -> light
    const themeBtn = page.getByRole('button', { name: /Theme:/i });
    await themeBtn.click();
    await expect(page.locator('html')).toHaveClass(/light/);
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#f5f7fa');

    // Persist light theme across reload (zero flash)
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('html')).toHaveClass(/light/);
    expect(await page.evaluate(() => localStorage.getItem('krikbuzz_theme'))).toBe('light');

    // Cycle: light -> dark
    await themeBtn.click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    expect(await page.evaluate(() => localStorage.getItem('krikbuzz_theme'))).toBe('dark');

    // Cycle: dark -> system, test OS light preference dynamically
    await themeBtn.click();
    expect(await page.evaluate(() => localStorage.getItem('krikbuzz_theme'))).toBe('system');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).toHaveClass(/light/);

    // Offline theme switching still works and saves offline scorecard screenshot
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByText(/You're offline\. Showing the last saved scorecard\./i)).toBeVisible();
    await page.screenshot({ path: path.join(screenshotDir, '08-offline-scorecard.png'), fullPage: true });

    await page.getByRole('button', { name: /Theme:/i }).click();
    await expect(page.locator('html')).toHaveClass(/light/);
    await page.getByRole('button', { name: /Theme:/i }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await context.setOffline(false);
  });

  test('zero horizontal overflow across all 7 viewports in both Dark and Light modes + captures screenshots', async ({ page }) => {
    const viewports = [
      { width: 320, height: 568 },
      { width: 360, height: 800 },
      { width: 375, height: 667 },
      { width: 390, height: 844 },
      { width: 768, height: 1024 },
      { width: 1366, height: 768 },
      { width: 1920, height: 1080 }
    ];

    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await expect(page.getByText('Live Simulation').first()).toBeVisible();

    for (const mode of ['dark', 'light'] as const) {
      await page.evaluate((m) => localStorage.setItem('krikbuzz_theme', m), mode);
      await page.reload({ waitUntil: 'networkidle' });
      await expect(page.locator('html')).toHaveClass(new RegExp(mode));

      for (const vp of viewports) {
        await page.setViewportSize(vp);
        await page.waitForTimeout(80);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `Horizontal overflow in ${mode} mode at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);
      }

      // Desktop & mobile home screenshots
      await page.setViewportSize({ width: 1366, height: 768 });
      await page.waitForTimeout(100);
      await page.screenshot({
        path: path.join(screenshotDir, mode === 'dark' ? '01-dark-home.png' : '02-light-home.png'),
        fullPage: true
      });

      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(100);
      await page.screenshot({
        path: path.join(screenshotDir, mode === 'dark' ? '03-mobile-dark.png' : '04-mobile-light.png'),
        fullPage: true
      });
    }

    // Desktop detailed scorecard & Match Insights screenshots (in Light Mode for crisp contrast audit too)
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.getByRole('tab', { name: /^Scorecard$/i }).click();
    await expect(page.getByRole('region', { name: 'Detailed Scorecard' })).toBeVisible();
    await page.screenshot({ path: path.join(screenshotDir, '06-detailed-scorecard.png'), fullPage: true });

    await page.getByRole('tab', { name: /Commentary & Chat/i }).click();
    const insightsBtn = page.getByRole('button', { name: /Match Insights/i });
    if (await insightsBtn.count()) {
      await insightsBtn.first().click();
      await expect(page.getByText(/Explain Score/i).first()).toBeVisible();
    }
    await page.screenshot({ path: path.join(screenshotDir, '07-match-insights.png'), fullPage: true });
  });

  test('unavailable external cricket state shows fallback message and Watch Demo Match; mocked real match isolates demo features', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.evaluate(() => localStorage.setItem('krikbuzz_theme', 'dark'));
    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.getByText('Live Simulation').first()).toBeVisible();

    // 1. Unconfigured / empty real cricket response (live backend with empty CRICKET_API_KEY)
    await page.getByRole('tab', { name: 'Live Matches' }).click();
    await expect(
      page.getByText('No live matches right now. You can explore our live cricket simulation.')
    ).toBeVisible();
    await page.screenshot({ path: path.join(screenshotDir, '09-real-cricket-unavailable.png'), fullPage: true });

    await page.getByRole('button', { name: 'Watch Demo Match' }).click();
    await expect(page.getByText('Live Simulation').first()).toBeVisible();

    // 2. Mocked real cricket response -> select external match -> strictly isolate demo predictions/chat/AI
    await page.route('**/api/cricket/matches', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(MOCK_EXTERNAL_MATCHES)
      });
    });
    await page.route('**/api/cricket/matches/ind-aus-mock-1/scorecard', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(MOCK_EXTERNAL_SCORECARD)
      });
    });

    await page.getByRole('tab', { name: 'Live Matches' }).click();
    await page.getByRole('button', { name: 'Refresh real cricket matches' }).click();
    await expect(page.getByText('India vs Australia, 2nd T20I (Mock Fixture)')).toBeVisible();
    await page.getByText('India vs Australia, 2nd T20I (Mock Fixture)').click();

    await expect(page.getByText(/External Match · Live/i)).toBeVisible();
    // Demo-only features MUST be hidden on external matches
    await expect(page.getByRole('tab', { name: /Predictions & Board/i })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: /Ask the Match/i })).toHaveCount(0);
    await expect(page.getByRole('log', { name: 'Fan chat messages' })).toHaveCount(0);

    // Load mocked external scorecard tab
    await page.getByRole('tab', { name: /^Scorecard$/i }).click();
    await expect(page.getByText('R. Sharma')).toBeVisible();
    await expect(page.getByText('M. Starc')).toBeVisible();
    await page.waitForTimeout(220);
    await page.screenshot({ path: path.join(screenshotDir, '05-match-details-external.png'), fullPage: true });

    // Return to Demo Match restores mandatory simulation features
    await page.getByRole('button', { name: /Back to Demo Match/i }).click();
    await expect(page.getByRole('tab', { name: /Predictions & Board/i })).toBeVisible();
    await expect(page.getByRole('tab', { name: /Ask the Match/i })).toBeVisible();
  });
});
