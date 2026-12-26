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
let swOverrideBody: string | null = null;

const clientDistDir = path.resolve(process.cwd(), 'client/dist');

test.beforeAll(async () => {
  if (!fs.existsSync(path.join(clientDistDir, 'sw.js'))) {
    throw new Error('Production build missing client/dist/sw.js. Run `npm run build` before running PWA offline E2E tests.');
  }

  process.env.NODE_ENV = 'production';
  process.env.JWT_SECRET = 'playwright-pwa-secret-at-least-32-chars-long-123';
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
  server = http.createServer((req, res) => {
    if (swOverrideBody && req.url?.startsWith('/sw.js')) {
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate'
      });
      res.end(swOverrideBody);
      return;
    }
    app(req, res);
  });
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
  swOverrideBody = null;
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

test.describe('Bonus PWA — Offline Scorecard (Production Build, Zero Quota)', () => {
  test('manifest, icons, and generated service worker satisfy installability and strict cache rules', async ({ request }) => {
    const manifestRes = await request.get(`${baseUrl}/manifest.webmanifest`);
    expect(manifestRes.status()).toBe(200);
    expect(manifestRes.headers()['content-type']).toContain('manifest+json');

    const manifest = await manifestRes.json();
    expect(manifest.name).toBe('Krikbuzz Live');
    expect(manifest.short_name).toBe('Krikbuzz');
    expect(manifest.display).toBe('standalone');
    expect(manifest.theme_color).toBe('#050b18');
    expect(manifest.background_color).toBe('#050b18');
    expect(manifest.start_url).toBe('/');
    expect(Array.isArray(manifest.icons)).toBe(true);
    expect(manifest.icons.length).toBeGreaterThanOrEqual(3);

    for (const icon of manifest.icons) {
      const iconRes = await request.get(`${baseUrl}${icon.src}`);
      expect(iconRes.status()).toBe(200);
      expect((await iconRes.body()).length).toBeGreaterThan(200);
    }

    const swRes = await request.get(`${baseUrl}/sw.js`);
    expect(swRes.status()).toBe(200);
    expect(swRes.headers()['cache-control']).toContain('no-cache');
    const swText = await swRes.text();
    expect(swText).not.toContain('__CACHE_VERSION__');
    expect(swText).not.toContain('__PRECACHE_URLS__');
    expect(swText).toContain('/index.html');
    expect(swText).toContain('/assets/');
    expect(swText).toContain('/manifest.webmanifest');
  });

  test('saves public scorecard only, loads offline after reload, disables network actions, and passes desktop/mobile layout', async ({ context, page }) => {
    await page.goto(baseUrl, { waitUntil: 'load' });
    await waitForServiceWorkerControl(page);

    // Sign in so we prove auth works and ZERO auth/token data leaks into SW Cache Storage or IndexedDB
    await page.getByRole('button', { name: /Join free/i }).click();
    await page.getByLabel('Display name').fill('PWA Tester');
    await page.getByLabel('Email address').fill('pwa@e2e.test');
    await page.getByLabel('Password').fill('Password123!');
    await page.getByRole('button', { name: /Create fan account/i }).click();
    await expect(page.getByText('PWA Tester')).toBeVisible();

    // Emit live deliveries including boundary + wicket + wide to populate batters, bowler, and recent deliveries
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 4, isWicket: false, wicketType: null
    });
    await simulator.simulateOneBall('demo', {
      legalBall: false, extraType: 'wide', extraRuns: 1, runsBat: 0, isWicket: false, wicketType: null
    });
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 0, isWicket: true, wicketType: 'bowled'
    });
    await expect(page.locator('header')).toContainText('Seq #3');
    const summaryBefore = await simulator.getMatchSummary('demo');
    const cycleIdBefore = summaryBefore!.matchCycleId;
    const battingTeamName = summaryBefore!.innings[0].battingTeam.name;

    // Wait briefly for IndexedDB async write
    await page.waitForTimeout(250);

    // Verify SW cache contains ONLY static shell files — ZERO /api, /ws, auth, or tokens
    const cachedUrls = await page.evaluate(async () => {
      const names = await caches.keys();
      const urls: string[] = [];
      for (const name of names) {
        const cache = await caches.open(name);
        const reqs = await cache.keys();
        for (const r of reqs) urls.push(new URL(r.url).pathname);
      }
      return { names, urls };
    });
    expect(cachedUrls.names.some((n) => n.startsWith('krikbuzz-shell-'))).toBe(true);
    expect(cachedUrls.urls.some((u) => u.startsWith('/api'))).toBe(false);
    expect(cachedUrls.urls.some((u) => u.startsWith('/ws'))).toBe(false);

    // Verify IndexedDB holds ONLY public scorecard snapshot (no tokens, passwords, email, predictions, chat)
    const idbCheck = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('krikbuzz-offline', 1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const record = await new Promise<any>((resolve, reject) => {
        const tx = db.transaction('scorecards', 'readonly');
        const req = tx.objectStore('scorecards').get('demo');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      db.close();
      const serialized = JSON.stringify(record);
      return {
        keys: Object.keys(record || {}).sort(),
        hasToken: serialized.includes('eyJ') || serialized.includes('token'),
        hasPassword: serialized.includes('Password123') || serialized.includes('password'),
        hasEmail: serialized.includes('pwa@e2e.test'),
        matchCycleId: record?.matchCycleId,
        lastSeq: record?.lastSeq
      };
    });
    expect(idbCheck.keys).toEqual([
      'cycleNumber',
      'lastSeq',
      'match',
      'matchCycleId',
      'recentBalls',
      'savedAt',
      'matchId'
    ].sort());
    expect(idbCheck.hasToken).toBe(false);
    expect(idbCheck.hasPassword).toBe(false);
    expect(idbCheck.hasEmail).toBe(false);
    expect(idbCheck.matchCycleId).toBe(cycleIdBefore);
    expect(idbCheck.lastSeq).toBe(3);

    // Go OFFLINE and RELOAD the page!
    const reloadErrors: string[] = [];
    page.on('pageerror', (err) => reloadErrors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') reloadErrors.push(`console.error: ${msg.text()}`);
    });
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    const htmlLen = await page.evaluate(() => document.body.innerHTML.length);
    if (htmlLen === 0) {
      throw new Error(`Offline reload rendered blank body! Errors: ${reloadErrors.join(' | ')}`);
    }

    // Clear offline banner message + Saved (Offline) badge (NEVER Live!)
    await expect(page.getByText("You're offline. Showing the last saved scorecard.")).toBeVisible();
    await expect(page.getByText('Saved (Offline)')).toBeVisible();
    await expect(page.getByText(cycleIdBefore).first()).toBeVisible();
    await expect(page.getByText(/Last updated:/i)).toBeVisible();
    await expect(page.getByText(battingTeamName).first()).toBeVisible();
    const offlineScoreboard = page.getByRole('region', { name: 'Saved Offline Match Scoreboard' });
    await expect(offlineScoreboard.getByText('5/1', { exact: true })).toBeVisible();
    await expect(offlineScoreboard.getByText('(0.2 ov)', { exact: true })).toBeVisible();
    await expect(offlineScoreboard.getByText(/CRR:/i)).toBeVisible();
    await expect(offlineScoreboard.getByText(/Current Batters/i)).toBeVisible();
    await expect(offlineScoreboard.getByText(/Current Bowler/i)).toBeVisible();
    await expect(page.getByText(/Saved Commentary \(Offline\)/i)).toBeVisible();
    await expect(page.locator('header button[aria-live="polite"]')).toContainText('Offline');

    // Network-requiring controls MUST be disabled offline
    await expect(page.getByRole('textbox', { name: 'Chat message' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Send message' })).toBeDisabled();

    await page.getByRole('tab', { name: /Predictions & Board/i }).click();
    await expect(page.getByRole('radio', { name: /6-10/i })).toBeDisabled();
    await expect(page.getByRole('button', { name: /Offline — predictions disabled/i })).toBeDisabled();

    await page.getByRole('tab', { name: /Ask the Match/i }).click();
    await expect(page.getByRole('textbox', { name: 'Ask the match question' })).toBeDisabled();
    await expect(page.getByRole('button', { name: /^Ask$/i })).toBeDisabled();

    // Responsive check offline: Desktop (1366x768) & Mobile (375x667) have zero horizontal overflow
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.getByRole('tab', { name: /Commentary & Chat/i }).click();
    const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
    expect(desktopOverflow).toBe(true);

    await page.setViewportSize({ width: 375, height: 667 });
    const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
    expect(mobileOverflow).toBe(true);

    // Go back ONLINE -> token was NOT wiped during offline reload, user stays authenticated!
    await context.setOffline(false);
    await expect(page.getByText("You're offline. Showing the last saved scorecard.")).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
    await page.setViewportSize({ width: 1366, height: 768 });
    await expect(page.getByText('PWA Tester')).toBeVisible();
  });

  test('shows clear empty message on offline visit without cached scorecard data', async ({ context, page }) => {
    // First visit loads and caches the app shell via SW
    await page.goto(baseUrl, { waitUntil: 'load' });
    await waitForServiceWorkerControl(page);

    // Go offline first (prevents handleOffline from re-saving), then clear saved scorecards while keeping SW shell cache
    await context.setOffline(true);
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('krikbuzz-offline', 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains('scorecards')) {
            req.result.createObjectStore('scorecards', { keyPath: 'matchId' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('scorecards', 'readwrite');
        tx.objectStore('scorecards').clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    });

    await page.reload({ waitUntil: 'domcontentloaded' });

    await expect(page.getByText("You're offline. No saved scorecard is available yet.")).toBeVisible();
    await expect(page.getByText('No saved scorecard available offline')).toBeVisible();
    await expect(page.getByText(/Connect to the internet once/i)).toBeVisible();

    // Auth modal submit must also be disabled offline with clear notice
    await page.getByRole('button', { name: /Sign in/i }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(/Sign in and registration require an internet connection/i)).toBeVisible();
    await expect(dialog.locator('button[type="submit"]')).toBeDisabled();
    await page.keyboard.press('Escape');
  });

  test('recovers cleanly after match cycle changes while offline with zero duplicates', async ({ context, page }) => {
    await page.goto(baseUrl, { waitUntil: 'load' });
    await waitForServiceWorkerControl(page);

    // Cycle 1 balls #1..#2
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 1, isWicket: false, wicketType: null
    });
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 2, isWicket: false, wicketType: null
    });
    await expect(page.locator('header')).toContainText('Seq #2');
    await expect(page.getByText(/Cycle #1/i)).toBeVisible();

    // Go offline -> backend rotates to Cycle 2 and emits balls #3..#6!
    await context.setOffline(true);
    await expect(page.getByText("You're offline. Showing the last saved scorecard.")).toBeVisible();

    await simulator.resetMatchCycle('demo');
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 6, isWicket: false, wicketType: null
    });
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 4, isWicket: false, wicketType: null
    });
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 1, isWicket: false, wicketType: null
    });
    await simulator.simulateOneBall('demo', {
      legalBall: true, extraType: 'none', extraRuns: 0, runsBat: 0, isWicket: false, wicketType: null
    });

    // Reconnect online -> syncs to Cycle 2, seq #6, zero duplicates, banner removed
    await context.setOffline(false);
    await expect(page.getByText("You're offline. Showing the last saved scorecard.")).toHaveCount(0);
    await expect(page.locator('header')).toContainText('Seq #6');
    const liveScoreboard = page.getByRole('region', { name: 'Live Match Scoreboard' });
    await expect(liveScoreboard.getByText(/Cycle #2/i)).toBeVisible();
    await expect(liveScoreboard.getByText('11/0', { exact: true })).toBeVisible();

    const seqCounts = await page.evaluate(() => {
      const spans = Array.from(document.querySelectorAll('article span')).map((el) => el.textContent?.trim());
      return {
        s3: spans.filter((t) => t === 'seq #3').length,
        s4: spans.filter((t) => t === 'seq #4').length,
        s5: spans.filter((t) => t === 'seq #5').length,
        s6: spans.filter((t) => t === 'seq #6').length
      };
    });
    expect(seqCounts).toEqual({ s3: 1, s4: 1, s5: 1, s6: 1 });
  });

  test('new service worker deployment purges obsolete shell caches cleanly', async ({ page }) => {
    await page.goto(baseUrl, { waitUntil: 'load' });
    await waitForServiceWorkerControl(page);

    // Seed a simulated obsolete deployment cache
    await page.evaluate(async () => {
      const stale = await caches.open('krikbuzz-shell-staleold0000');
      await stale.put('/stale-marker', new Response('old-version'));
    });

    // Serve an updated sw.js with a new CACHE_VERSION from the real HTTP server
    const realSw = fs.readFileSync(path.join(clientDistDir, 'sw.js'), 'utf8');
    swOverrideBody = realSw.replace(/const CACHE_VERSION = '[^']+';/, "const CACHE_VERSION = 'v2deploy999';");

    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration('/');
      await reg?.update();
    });

    // Wait for v2 cache to activate and stale cache to be removed
    await expect
      .poll(async () => {
        return page.evaluate(async () => {
          const keys = await caches.keys();
          return {
            hasNew: keys.includes('krikbuzz-shell-v2deploy999'),
            hasOld: keys.includes('krikbuzz-shell-staleold0000')
          };
        });
      }, { timeout: 10000 })
      .toEqual({ hasNew: true, hasOld: false });
  });
});
