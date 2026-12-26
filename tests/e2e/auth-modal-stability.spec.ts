import fs from 'fs';
import http from 'http';
import path from 'path';
import { expect, test } from '@playwright/test';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../../server/src/app.js';
import { connectDatabase, disconnectDatabase } from '../../server/src/config/db.js';
import { DeliveryModel } from '../../server/src/models/Delivery.js';
import { MatchCycleModel } from '../../server/src/models/MatchCycle.js';
import { MatchModel } from '../../server/src/models/Match.js';
import { PredictionModel } from '../../server/src/models/Prediction.js';
import { SequenceCounterModel } from '../../server/src/models/SequenceCounter.js';
import { UserModel } from '../../server/src/models/User.js';
import { simulator } from '../../server/src/services/simulator.service.js';
import { wsHub } from '../../server/src/ws/hub.js';
import { createTestUser } from '../helpers/testDb.js';

const CLIENT_DIST = path.resolve(process.cwd(), 'client/dist');
const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json'
};

let mongod: MongoMemoryServer;
let server: http.Server;
let baseUrl: string;

async function emitBalls(count: number, delayMs = 60) {
  for (let i = 0; i < count; i++) {
    await simulator.simulateOneBall('demo', {
      legalBall: true,
      extraType: 'none',
      extraRuns: 0,
      runsBat: i % 5 === 0 ? 4 : i % 7 === 0 ? 6 : 1,
      isWicket: i % 9 === 8,
      wicketType: i % 9 === 8 ? 'bowled' : null
    });
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
  }
}

test.describe('Authentication Modal Stability & Mobile UX Regression Suite', () => {
  test.beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = 'auth-stability-e2e-jwt-secret-min-32-chars';
    process.env.SIMULATION_ENABLED = 'false';
    process.env.GEMINI_API_KEY = '';
    process.env.GEMINI_COMMENTARY_ENABLED = 'false';
    process.env.CRICKET_API_KEY = '';

    mongod = await MongoMemoryServer.create();
    await connectDatabase(mongod.getUri());
    await Promise.all([
      UserModel.syncIndexes(),
      MatchModel.syncIndexes(),
      MatchCycleModel.syncIndexes(),
      DeliveryModel.syncIndexes(),
      PredictionModel.syncIndexes(),
      SequenceCounterModel.syncIndexes()
    ]);

    const app = createApp();
    app.get(/^(?!\/api\/|\/ws).*/, (req, res) => {
      const reqPath = req.path === '/' ? '/index.html' : req.path;
      const fullPath = path.join(CLIENT_DIST, reqPath);
      if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
        const ext = path.extname(fullPath);
        res.type(MIME_TYPES[ext] ?? 'application/octet-stream');
        res.sendFile(fullPath);
        return;
      }
      res.type('text/html').sendFile(path.join(CLIENT_DIST, 'index.html'));
    });

    server = http.createServer(app);
    wsHub.setSnapshotProvider(async (matchId) => {
      const m = await simulator.getMatchSummary(matchId);
      return m ? { type: 'snapshot', match: m, replayedCount: 0, lastSeq: m.lastSeq } : null;
    });
    wsHub.attach(server);

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  test.afterAll(async () => {
    await wsHub.close();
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
      SequenceCounterModel.deleteMany({})
    ]);
    await simulator.ensureMatchExists('demo');
    await simulator.simulateOneBall('demo');
  });

  test('1. Sign In email stays focused, preserves value & cursor across >=10 live deliveries', async ({ page }) => {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /^Sign in$/i }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const emailInput = dialog.getByLabel('Email address');
    await expect(emailInput).toBeFocused();

    // Type slowly while 10 live deliveries arrive and track selectionStart
    const emailText = 'fan.tester@example.com';
    for (let i = 0; i < 10; i++) {
      const chunk = emailText.slice(i * 2, i * 2 + 2);
      if (chunk) await page.keyboard.type(chunk);
      await emitBalls(1, 50);
      await expect(dialog).toBeVisible();
      const activeId = await page.evaluate(() => document.activeElement?.id ?? '');
      expect(activeId).toBe('auth-email');
    }
    const rest = emailText.slice(20);
    if (rest) await page.keyboard.type(rest);

    await expect(emailInput).toHaveValue(emailText);
    // Verify cursor stayed at end by typing one more character and checking it appends at the end
    // (HTML5 input[type="email"] exposes selectionStart as null in Chromium).
    await page.keyboard.type('x');
    await expect(emailInput).toHaveValue(`${emailText}x`);
  });

  test('2. CRITICAL — Sign In Password NEVER switches back to Email across >=10 live deliveries', async ({ page }) => {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /^Sign in$/i }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const emailInput = dialog.getByLabel('Email address');
    const passwordInput = dialog.getByLabel('Password');

    await emailInput.fill('viewer@example.com');
    await passwordInput.click();
    await expect(passwordInput).toBeFocused();

    const synthSecret = 'SyntheticPass123!';
    for (let i = 0; i < 10; i++) {
      if (i < 10) await page.keyboard.type(synthSecret[i]);
      await emitBalls(1, 60);
      const activeId = await page.evaluate(() => document.activeElement?.id ?? '');
      expect(activeId, `Delivery ${i + 1}: focus must stay on auth-password`).toBe('auth-password');
    }
    await page.keyboard.type(synthSecret.slice(10));
    await expect(passwordInput).toHaveValue(synthSecret);
  });

  test('3. Create Account preserves Name, Email, Password focus independently during live updates', async ({ page }) => {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Join free/i }).click();

    const dialog = page.getByRole('dialog');
    const nameInput = dialog.getByLabel('Display name');
    const emailInput = dialog.getByLabel('Email address');
    const passwordInput = dialog.getByLabel('Password');

    await nameInput.click();
    await page.keyboard.type('Ananya');
    await emitBalls(3, 40);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('auth-name');

    await emailInput.click();
    await page.keyboard.type('ananya@example.com');
    await emitBalls(3, 40);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('auth-email');

    await passwordInput.click();
    await page.keyboard.type('StrongPass99!');
    await emitBalls(4, 40);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('auth-password');

    await expect(nameInput).toHaveValue('Ananya');
    await expect(emailInput).toHaveValue('ananya@example.com');
    await expect(passwordInput).toHaveValue('StrongPass99!');
  });

  test('4. Keeps Sign In open, preserves values & active field during WebSocket disconnect/reconnect', async ({ page, context }) => {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText(/Real-Time Match Centre/i)).toBeVisible();

    await page.getByRole('button', { name: /^Sign in$/i }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Email address').fill('reconnect@example.com');
    await dialog.getByLabel('Password').click();
    await page.keyboard.type('ReconPass42!');

    // Go offline, generate missed balls, reconnect
    await context.setOffline(true);
    await page.waitForTimeout(300);
    await expect(dialog).toBeVisible();
    await emitBalls(4, 30);

    await context.setOffline(false);
    await page.waitForTimeout(1200);

    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Email address')).toHaveValue('reconnect@example.com');
    await expect(dialog.getByLabel('Password')).toHaveValue('ReconPass42!');
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('auth-password');
  });

  test('5. Remains open & stable across innings transition and complete match cycle rollover', async ({ page }) => {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /^Sign in$/i }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Email address').fill('rollover@example.com');
    await dialog.getByLabel('Password').click();
    await page.keyboard.type('RolloverPass1!');

    // Drive match to completion (innings break + innings 2 + completed) and reset to Cycle 2
    let summary = await simulator.getMatchSummary('demo');
    let guard = 0;
    while (summary && summary.status !== 'completed' && guard < 120) {
      const res = await simulator.simulateOneBall('demo', {
        legalBall: true,
        extraType: 'none',
        extraRuns: 0,
        runsBat: 2,
        isWicket: summary.currentInnings === 2 && guard % 2 === 0,
        wicketType: summary.currentInnings === 2 && guard % 2 === 0 ? 'caught' : null
      });
      summary = res.match;
      guard++;
    }
    expect(summary?.status).toBe('completed');
    await simulator.resetMatchCycle('demo');
    await emitBalls(2, 50);

    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Password')).toHaveValue('RolloverPass1!');
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('auth-password');
  });

  test('6. Mobile keyboard viewport resize, accidental backdrop drag, visibilitychange & autofill attributes', async ({ browser }) => {
    const mobileContext = await browser.newContext({
      viewport: { width: 360, height: 640 },
      hasTouch: true,
      isMobile: true
    });
    const page = await mobileContext.newPage();
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /^Sign in$/i }).click();

    const dialog = page.getByRole('dialog');
    const emailInput = dialog.getByLabel('Email address');
    const passwordInput = dialog.getByLabel('Password');

    // Verify autocomplete attributes for password managers & autofill
    await expect(emailInput).toHaveAttribute('autocomplete', 'username');
    await expect(passwordInput).toHaveAttribute('autocomplete', 'current-password');

    // Prevent unwanted mobile zoom (computed font-size >= 16px on small viewports)
    const emailFontSize = await emailInput.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(emailFontSize).toBeGreaterThanOrEqual(16);

    await emailInput.fill('android.fan@example.com');
    await passwordInput.click();
    await page.keyboard.type('MobilePass123!');

    // Simulate mobile keyboard shrinking viewport height (640 -> 340 -> 640) & orientation
    await page.setViewportSize({ width: 360, height: 340 });
    await emitBalls(2, 40);
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('button[type="submit"]')).toBeAttached();
    await page.setViewportSize({ width: 640, height: 360 });
    await emitBalls(1, 40);
    await expect(dialog).toBeVisible();
    await page.setViewportSize({ width: 360, height: 640 });
    await expect(dialog).toBeVisible();

    // Simulate app background / foreground visibilitychange BEFORE pointer drag
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await emitBalls(2, 40);
    await expect(dialog).toBeVisible();
    await expect(passwordInput).toHaveValue('MobilePass123!');
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('auth-password');

    // Simulate drag starting inside card and ending on backdrop -> MUST NOT close modal
    // (Note: mouse.down on card background naturally blurs the input to body, which is normal browser behavior.)
    const cardBox = await dialog.locator('.glass-card').boundingBox();
    expect(cardBox).not.toBeNull();
    await page.mouse.move(cardBox!.x + 20, cardBox!.y + 20);
    await page.mouse.down();
    await page.mouse.move(5, 5);
    await page.mouse.up();
    await expect(dialog).toBeVisible();
    await expect(passwordInput).toHaveValue('MobilePass123!');

    // Verify zero horizontal overflow across all 6 required mobile viewports
    for (const vp of [
      { width: 320, height: 568 },
      { width: 360, height: 640 },
      { width: 375, height: 667 },
      { width: 390, height: 844 },
      { width: 412, height: 915 },
      { width: 430, height: 932 }
    ]) {
      await page.setViewportSize(vp);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      expect(overflow, `No horizontal overflow at ${vp.width}x${vp.height}`).toBe(false);
    }

    // Create account autocomplete attributes check
    await dialog.getByRole('tab', { name: /Create account/i }).click();
    await expect(dialog.getByLabel('Display name')).toHaveAttribute('autocomplete', 'name');
    await expect(dialog.getByLabel('Email address')).toHaveAttribute('autocomplete', 'email');
    await expect(dialog.getByLabel('Password')).toHaveAttribute('autocomplete', 'new-password');

    await mobileContext.close();
  });

  test('7. Failed signup/login and duplicate rapid submits keep modal open with clear accessible error', async ({ page }) => {
    await createTestUser({ name: 'Existing Fan', email: 'exists@example.com', password: 'CorrectPassword1!' });

    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /^Sign in$/i }).click();
    const dialog = page.getByRole('dialog');

    // Wrong password keeps modal open & preserves email
    await dialog.getByLabel('Email address').fill('exists@example.com');
    await dialog.getByLabel('Password').fill('WrongPassword!');
    await dialog.locator('button[type="submit"]').click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(dialog.getByLabel('Email address')).toHaveValue('exists@example.com');

    // Duplicate email signup keeps modal open
    await dialog.getByRole('tab', { name: /Create account/i }).click();
    await dialog.getByLabel('Display name').fill('Dup User');
    await dialog.getByLabel('Email address').fill('exists@example.com');
    await dialog.getByLabel('Password').fill('StrongPass123!');
    await dialog.locator('button[type="submit"]').click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('alert')).toContainText(/already/i);

    // Delayed backend failure prevents duplicate concurrent requests
    let loginHits = 0;
    await page.route('**/api/auth/login', async (route) => {
      loginHits += 1;
      await new Promise((r) => setTimeout(r, 250));
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Temporary server outage' }) });
    });
    await dialog.getByRole('tab', { name: /Sign in/i }).click();
    await dialog.getByLabel('Email address').fill('exists@example.com');
    await dialog.getByLabel('Password').fill('CorrectPassword1!');
    const submitBtn = dialog.locator('button[type="submit"]');
    await submitBtn.click();
    await expect(submitBtn).toBeDisabled();
    await expect(dialog.getByRole('alert')).toContainText(/outage/i);
    expect(loginHits).toBe(1);
    await expect(dialog).toBeVisible();
    await page.unroute('**/api/auth/login');
  });

  test('8. Successful signup & login close modal once, update user, and preserve tab', async ({ page }) => {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('tab', { name: /Scorecard/i }).click();
    await page.getByRole('button', { name: /Join free/i }).click();

    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Display name').fill('New Fan');
    await dialog.getByLabel('Email address').fill('newfan@example.com');
    await dialog.getByLabel('Password').fill('NewFanPass123!');
    await dialog.locator('button[type="submit"]').click();

    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('New Fan')).toBeVisible();
    await expect(page.getByRole('tab', { name: /Scorecard/i })).toHaveAttribute('aria-selected', 'true');

    // Never store entered password in web storage
    const storedDump = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
    expect(storedDump).not.toContain('NewFanPass123!');
  });

  test('9. Keyboard navigation, Tab/Shift+Tab focus trap, Escape & focus restore after live balls', async ({ page }) => {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    const trigger = page.getByRole('button', { name: /Join free/i });
    await trigger.focus();
    await trigger.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await emitBalls(4, 40);

    const closeBtn = dialog.getByRole('button', { name: 'Close dialog' });
    const submitBtn = dialog.locator('button[type="submit"]');
    await closeBtn.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(submitBtn).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(closeBtn).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    // Focus MUST restore to the original trigger button even after live balls fired!
    await expect(trigger).toBeFocused();
  });

  test('10. Live scoreboard continues updating in background while Sign In modal is open', async ({ page }) => {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText(/Seq #1\b/).first()).toBeVisible();

    await page.getByRole('button', { name: /^Sign in$/i }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await emitBalls(5, 40);

    await expect(page.getByText(/Seq #6\b/).first()).toBeVisible();
    await expect(page.getByRole('dialog')).toBeVisible();
  });

  test('11. AuthModal DOM node is NEVER unmounted and recreated on individual deliveries', async ({ page }) => {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /^Sign in$/i }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    await page.evaluate(() => {
      const el = document.querySelector('[role="dialog"]');
      (window as any).__authDialogRef = el;
      (window as any).__authDialogRemoved = false;
      const obs = new MutationObserver(() => {
        if (el && !document.body.contains(el)) {
          (window as any).__authDialogRemoved = true;
        }
      });
      obs.observe(document.body, { childList: true, subtree: true });
      (window as any).__authObserver = obs;
    });

    await emitBalls(8, 40);
    const sameRef = await page.evaluate(() => ({
      same: document.querySelector('[role="dialog"]') === (window as any).__authDialogRef,
      removed: (window as any).__authDialogRemoved
    }));
    expect(sameRef.removed).toBe(false);
    expect(sameRef.same).toBe(true);
    await page.evaluate(() => (window as any).__authObserver?.disconnect());
  });

  test('12. Switching between Sign In and Create Account does not trigger navigation or reload', async ({ page }) => {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    const startUrl = page.url();
    await page.getByRole('button', { name: /^Sign in$/i }).click();
    const dialog = page.getByRole('dialog');

    await dialog.getByRole('tab', { name: /Create account/i }).click();
    await expect(dialog.getByRole('heading', { name: /Create your fan account/i })).toBeVisible();
    expect(page.url()).toBe(startUrl);

    await dialog.getByRole('tab', { name: /^Sign in$/i }).click();
    await expect(dialog.getByRole('heading', { name: /Sign in to Krikbuzz Live/i })).toBeVisible();
    expect(page.url()).toBe(startUrl);
  });
});
