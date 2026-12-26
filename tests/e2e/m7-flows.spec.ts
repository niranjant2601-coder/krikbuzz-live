import { expect, test } from '@playwright/test';
import http from 'http';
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

test.beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'playwright-e2e-secret-at-least-32-chars-long';
  process.env.SIMULATION_ENABLED = 'false';
  process.env.GEMINI_API_KEY = '';
  process.env.GEMINI_COMMENTARY_ENABLED = 'false';
  process.env.CHAT_RATE_LIMIT_MAX = '5';
  process.env.CHAT_RATE_LIMIT_WINDOW_MS = '10000';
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

  setTestAiOverrides({
    moderator: async (text) => {
      if (/\b(idiot|loser|worthless|abuse)\b/i.test(text)) {
        return { allowed: false, reason: 'Synthetic test: abusive language blocked', provider: 'test-override' };
      }
      return { allowed: true, reason: 'ok', provider: 'test-override' };
    }
  });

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

test.describe('M7 Controlled Browser Flows (Mocked AI, Zero Quota)', () => {
  test('chat submit, 422 abusive rejection, and 429 rate-limit feedback in browser UI', async ({ page }) => {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Join free/i }).click();
    await page.getByLabel('Display name').fill('Chat Tester');
    await page.getByLabel('Email address').fill('chat@e2e.test');
    await page.getByLabel('Password').fill('Password123!');
    await page.getByRole('button', { name: /Create fan account/i }).click();
    await expect(page.getByText('Chat Tester')).toBeVisible();

    const input = page.getByRole('textbox', { name: 'Chat message' });
    const sendBtn = page.getByRole('button', { name: 'Send message' });

    // 1. Valid chat message -> appears in chat log
    await input.fill('Awesome cricket match!');
    await sendBtn.click();
    await expect(page.getByRole('log', { name: 'Fan chat messages' })).toContainText('Awesome cricket match!');

    // 2. Abusive message -> 422 alert shown, NEVER appears in chat log
    await input.fill('You are an idiot loser');
    await sendBtn.click();
    await expect(page.getByRole('alert')).toContainText(/blocked by AI moderation/i);
    await expect(page.getByRole('log', { name: 'Fan chat messages' })).not.toContainText('You are an idiot loser');

    // 3. Fill remaining rate-limit window (3 more allowed -> total 5 consumed incl. rejected? No, limiter consumes on attempt)
    for (let i = 1; i <= 4; i++) {
      await input.fill(`Cheer message number ${i}`);
      await sendBtn.click();
      await page.waitForTimeout(120);
    }

    // 6th rapid message -> HTTP 429 rate limit alert shown in UI
    await expect(page.getByRole('alert')).toContainText(/Rate limit exceeded/i);
  });

  test('prediction submission, locking, over settlement, and live leaderboard update', async ({ page }) => {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Join free/i }).click();
    await page.getByLabel('Display name').fill('Predictor Fan');
    await page.getByLabel('Email address').fill('pred@e2e.test');
    await page.getByLabel('Password').fill('Password123!');
    await page.getByRole('button', { name: /Create fan account/i }).click();
    await expect(page.getByText('Predictor Fan')).toBeVisible();

    // Switch to Predictions & Board tab and lock in '6-10' for Innings 1, Over 1
    await page.getByRole('tab', { name: /Predictions & Board/i }).click();
    await expect(page.getByText(/Innings 1 · Over 1/i)).toBeVisible();
    await page.getByRole('radio', { name: /6-10/i }).click();
    await page.getByRole('button', { name: /Lock in 6-10 runs/i }).click();
    await expect(page.getByText(/Your pick for Over 1:/i)).toBeVisible();

    // Simulate 1st ball (wide = 1 extra) -> Over 1 locks immediately & target shifts to Over 2
    await simulator.simulateOneBall('demo', {
      legalBall: false, extraType: 'wide', extraRuns: 1, runsBat: 0, isWicket: false, wicketType: null
    });
    await expect(page.getByText(/Innings 1 · Over 2/i)).toBeVisible();

    // Complete Over 1 with total 8 runs (1wd + 4 + 2 + 1 + 0 + 0 + 0) -> bucket '6-10' -> +10 pts!
    const rest = [4, 2, 1, 0, 0, 0];
    for (const r of rest) {
      await simulator.simulateOneBall('demo', {
        legalBall: true, extraType: 'none', extraRuns: 0, runsBat: r, isWicket: false, wicketType: null
      });
    }

    // Live leaderboard updates without manual refresh!
    const table = page.locator('table');
    await expect(table).toContainText('Predictor Fan');
    await expect(table).toContainText('10');
    await expect(page.getByText(/8r · \+10 pts/i)).toBeVisible();
  });

  test('disconnect and reconnect recovers missed deliveries in order without duplicates', async ({ context, page }) => {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Live', { exact: true }).first()).toBeVisible();

    // Receive initial ball #1 live
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 1, isWicket: false, wicketType: null
    });
    await expect(page.locator('header')).toContainText('Seq #1');

    // Simulate network drop -> emit balls #2, #3, #4 while offline
    await context.setOffline(true);
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 4, isWicket: false, wicketType: null
    });
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 6, isWicket: false, wicketType: null
    });
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 2, isWicket: false, wicketType: null
    });

    // Restore network & click reconnect pill if backoff waiting
    await context.setOffline(false);
    const statusBtn = page.locator('header button[aria-live="polite"]');
    if ((await statusBtn.textContent())?.match(/Reconnecting|Offline/i)) {
      await statusBtn.click();
    }

    // Client recovers up to Seq #4 with zero duplicate commentary articles
    await expect(page.locator('header')).toContainText('Seq #4');
    await expect(page.getByText('seq #2', { exact: true })).toBeVisible();
    await expect(page.getByText('seq #3', { exact: true })).toBeVisible();
    await expect(page.getByText('seq #4', { exact: true })).toBeVisible();
    const seqCounts = await page.evaluate(() => {
      const spans = Array.from(document.querySelectorAll('article span')).map((el) => el.textContent?.trim());
      return {
        s1: spans.filter((t) => t === 'seq #1').length,
        s2: spans.filter((t) => t === 'seq #2').length,
        s3: spans.filter((t) => t === 'seq #3').length,
        s4: spans.filter((t) => t === 'seq #4').length
      };
    });
    expect(seqCounts).toEqual({ s1: 1, s2: 1, s3: 1, s4: 1 });
  });

  test('Ask the Match preserves history across tabs/ticks, clears on new match cycle, and ignores delayed stale responses', async ({ page }) => {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Live', { exact: true }).first()).toBeVisible();

    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 4, isWicket: false, wicketType: null
    });
    await expect(page.locator('header')).toContainText('Seq #1');

    // Open Ask the Match tab and ask a Cycle 1 question
    await page.getByRole('tab', { name: /Ask the Match/i }).click();
    const askPanel = page.getByRole('tabpanel', { name: 'Ask the Match' });
    const askInput = askPanel.getByRole('textbox', { name: 'Ask the match question' });
    await askInput.fill('What is the current score?');
    await askPanel.getByRole('button', { name: /^Ask$/i }).click();
    await expect(askPanel.getByText('Snapshot', { exact: false }).first()).toBeVisible();
    await expect(askPanel.getByRole('article').getByText('What is the current score?')).toBeVisible();

    // Switch tab away, emit another ball in SAME cycle, switch back -> Q&A MUST be preserved
    await page.getByRole('tab', { name: /Commentary & Chat/i }).click();
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 2, isWicket: false, wicketType: null
    });
    await expect(page.locator('header')).toContainText('Seq #2');
    await page.getByRole('tab', { name: /Ask the Match/i }).click();
    await expect(askPanel.getByRole('article').getByText('What is the current score?')).toBeVisible();

    // Intercept next /ask request to simulate delayed stale response from Cycle 1
    let releaseStale!: () => void;
    const staleGate = new Promise<void>((resolve) => { releaseStale = resolve; });
    await page.route('**/api/matches/demo/ask', async (route) => {
      await staleGate;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          answer: 'STALE_CYCLE_1_ANSWER_MUST_NOT_APPEAR',
          grounded: true,
          refused: false,
          provider: 'deterministic'
        })
      });
    });

    await askInput.fill('Delayed cycle 1 question');
    await askPanel.getByRole('button', { name: /^Ask$/i }).click();
    await expect(askPanel.getByRole('button', { name: /^Ask$/i })).toBeDisabled();

    // Start Cycle 2 while Cycle 1 request is still in flight
    await simulator.resetMatchCycle('demo');

    // Old Q&A clears, notice appears, loading resets
    await expect(askPanel.getByText(/A new match cycle has started/i)).toBeVisible();
    await expect(askPanel.getByRole('article').getByText('What is the current score?')).toHaveCount(0);
    await expect(askPanel.getByRole('button', { name: /^Ask$/i })).toBeEnabled();

    // Release delayed Cycle 1 response -> MUST be ignored!
    releaseStale();
    await page.waitForTimeout(250);
    await expect(askPanel.getByText('STALE_CYCLE_1_ANSWER_MUST_NOT_APPEAR')).toHaveCount(0);
    await expect(askPanel.getByText('Delayed cycle 1 question')).toHaveCount(0);

    // Unroute and verify Cycle 2 question uses live fresh Cycle 2 stats
    await page.unroute('**/api/matches/demo/ask');
    await askInput.fill('What is the current score in cycle 2?');
    await askPanel.getByRole('button', { name: /^Ask$/i }).click();
    await expect(askPanel.getByRole('article').getByText('What is the current score in cycle 2?')).toBeVisible();
    await expect(askPanel.getByText('Snapshot', { exact: false }).first()).toBeVisible();
  });

  test('AuthModal focuses first input on open, traps Tab/Shift+Tab, and restores focus on Escape', async ({ page }) => {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    const joinBtn = page.getByRole('button', { name: /Join free/i });
    await joinBtn.focus();
    await joinBtn.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(page.getByLabel('Display name')).toBeFocused();

    // Escape closes dialog and restores focus to trigger button
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(joinBtn).toBeFocused();

    // Focus trap: wait for initial input focus, then Shift+Tab from first button wraps to last focusable
    await joinBtn.click();
    await expect(dialog).toBeVisible();
    await expect(page.getByLabel('Display name')).toBeFocused();
    const closeBtn = dialog.getByRole('button', { name: 'Close dialog' });
    const submitBtn = dialog.locator('button[type="submit"]');
    await closeBtn.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(submitBtn).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(closeBtn).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });
});
