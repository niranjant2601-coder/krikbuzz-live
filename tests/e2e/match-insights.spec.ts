import { expect, test } from '@playwright/test';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connectDatabase, disconnectDatabase } from '../../server/src/config/db.js';
import { createApp } from '../../server/src/app.js';
import { wsHub } from '../../server/src/ws/hub.js';
import { simulator } from '../../server/src/services/simulator.service.js';
import { setTestAiOverrides } from '../../server/src/services/ai.service.js';
import { resetChatRateLimiters } from '../../server/src/services/chat.service.js';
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

test.beforeAll(async () => {
  if (!fs.existsSync(path.join(clientDistDir, 'sw.js'))) {
    throw new Error('Missing client/dist/sw.js. Run `npm run build` first.');
  }

  process.env.NODE_ENV = 'production';
  process.env.JWT_SECRET = 'playwright-insights-secret-at-least-32-chars-long';
  process.env.SIMULATION_ENABLED = 'false';
  process.env.GEMINI_API_KEY = '';
  process.env.GEMINI_COMMENTARY_ENABLED = 'false';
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
  resetChatRateLimiters();
  setTestAiOverrides({ adapter: null, moderator: null });
  await wsHub.close();
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await disconnectDatabase();
  await mongod.stop();
});

test.beforeEach(async () => {
  resetChatRateLimiters();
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

test.describe('Match Insights & What You Missed (Production Build, Zero Quota)', () => {
  test('collapsed by default, no first-load summary, shows recovery summary with details & dismiss, captures desktop/mobile screenshots', async ({ context, page }) => {
    await page.goto(baseUrl, { waitUntil: 'load' });
    await waitForServiceWorkerControl(page);

    // First-ever visit MUST NOT display What You Missed banner
    await expect(page.getByRole('status', { name: 'Reconnection recovery summary' })).toHaveCount(0);

    // Match Insights starts collapsed by default
    const insightsToggle = page.getByRole('button', { name: /Match Insights/i });
    await expect(insightsToggle).toHaveAttribute('aria-expanded', 'false');

    // Simulate 2 completed overs (Over 1: 6 runs, Over 2: 12 runs -> momentum +6)
    for (let i = 0; i < 6; i++) {
      await simulator.simulateOneBall('demo', {
        legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 1, isWicket: false, wicketType: null
      });
    }
    for (let i = 0; i < 6; i++) {
      await simulator.simulateOneBall('demo', {
        legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 2, isWicket: false, wicketType: null
      });
    }
    await expect(page.locator('header')).toContainText('Seq #12');

    // Disconnect with 0 missed deliveries -> reconnect -> NO false summary
    await context.setOffline(true);
    await context.setOffline(false);
    await expect(page.locator('header button[aria-live="polite"]')).toContainText('Live');
    await expect(page.getByRole('status', { name: 'Reconnection recovery summary' })).toHaveCount(0);

    // Now disconnect, emit 4 runs + 6 runs + wide + wicket, reconnect!
    await context.setOffline(true);
    await expect(page.getByText("You're offline. Showing the last saved scorecard.")).toBeVisible();

    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 4, isWicket: false, wicketType: null
    });
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 6, isWicket: false, wicketType: null
    });
    await simulator.simulateOneBall('demo', {
      legalBall: false, extraType: 'wide', extraRuns: 1, runsBat: 0, isWicket: false, wicketType: null
    });
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 0, isWicket: true, wicketType: 'bowled'
    });

    await context.setOffline(false);

    const banner = page.getByRole('status', { name: 'Reconnection recovery summary' });
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("You're back online!");
    await expect(banner).toContainText("Here's what you missed");
    await expect(banner).toContainText('4 deliveries recovered');
    await expect(banner).toContainText('11 runs');
    await expect(banner).toContainText('1 wicket');
    await expect(banner).toContainText('1 four');
    await expect(banner).toContainText('1 six');
    await expect(banner).toContainText('Before disconnect: 18/0');
    await expect(banner).toContainText('Current score: 29/1');

    // Expand details and verify legal balls + wides breakdown
    await banner.getByRole('button', { name: /Show details/i }).click();
    await expect(banner).toContainText('Legal balls in latest segment: 3');
    await expect(banner).toContainText('Wides: 1');

    // Expand Match Insights & verify Explain Score + glossary + Momentum (+6 runs!)
    await insightsToggle.click();
    await expect(insightsToggle).toHaveAttribute('aria-expanded', 'true');
    const insights = page.getByRole('region', { name: 'Match Insights' });
    await expect(insights).toContainText('Scoring increased by 6 runs.');
    await expect(insights).toContainText('29 runs and lost 1 wicket');
    await insights.getByRole('button', { name: /Explain cricket terms/i }).click();
    await expect(insights).toContainText('No-ball:');

    // Capture desktop screenshot & verify zero horizontal overflow
    await page.setViewportSize({ width: 1366, height: 768 });
    await expect(page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).resolves.toBe(true);
    fs.mkdirSync(path.resolve(process.cwd(), 'test-results/screenshots'), { recursive: true });
    await page.screenshot({ path: 'test-results/screenshots/insights-desktop.png', fullPage: true });

    // Capture mobile screenshot (375x667) & verify zero horizontal overflow
    await page.setViewportSize({ width: 375, height: 667 });
    await expect(page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).resolves.toBe(true);
    await page.screenshot({ path: 'test-results/screenshots/insights-mobile.png', fullPage: true });

    // Dismiss button hides banner cleanly
    await banner.getByRole('button', { name: /Dismiss recovery summary/i }).click();
    await expect(banner).toHaveCount(0);
  });

  test('offline reload renders Match Insights from saved scorecard without live claims, and auth modal stays undisrupted during live updates', async ({ context, page }) => {
    await page.goto(baseUrl, { waitUntil: 'load' });
    await waitForServiceWorkerControl(page);

    // Emit 2 balls then open auth modal and verify live updates don't close/interrupt it
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 4, isWicket: false, wicketType: null
    });
    await page.getByRole('button', { name: /Sign in/i }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await page.getByLabel('Email address').fill('typing@e2e.test');

    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 2, isWicket: false, wicketType: null
    });
    await expect(dialog).toBeVisible();
    await expect(page.getByLabel('Email address')).toHaveValue('typing@e2e.test');
    await page.keyboard.press('Escape');

    // Go offline, reload, open Match Insights -> shows saved scorecard explanation cleanly
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByText("You're offline. Showing the last saved scorecard.")).toBeVisible();
    await page.getByRole('button', { name: /Match Insights/i }).click();
    await expect(page.getByRole('region', { name: 'Match Insights' })).toContainText('In the last saved scorecard,');
    await expect(page.getByRole('region', { name: 'Match Insights' })).toContainText('6 runs');

    // Cycle changes while offline -> reconnect shows new match notification (not old comparison)
    await simulator.resetMatchCycle('demo');
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 6, isWicket: false, wicketType: null
    });
    await context.setOffline(false);

    const banner = page.getByRole('status', { name: 'Reconnection recovery summary' });
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('A new match started while you were away');
    await expect(banner).not.toContainText('Before disconnect:');
  });
});
