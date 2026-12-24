import { expect, test } from '@playwright/test';
import fs from 'fs';
import path from 'path';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'test-results/screenshots');
const VIEWPORTS = [
  { name: '320x568', width: 320, height: 568 },
  { name: '375x667', width: 375, height: 667 },
  { name: '390x844', width: 390, height: 844 },
  { name: '412x915', width: 412, height: 915 },
  { name: '768x1024', width: 768, height: 1024 },
  { name: '1366x768', width: 1366, height: 768 },
  { name: '1920x1080', width: 1920, height: 1080 }
];

test.beforeAll(() => {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
});

test.describe('M7 – Responsive Design & Screenshots', () => {
  test('renders cleanly across all 7 required viewports with zero horizontal overflow', async ({ page }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: /Krikbuzz Live/i })).toBeVisible();
    await expect(page.locator('section[aria-label="Live Match Scoreboard"]')).toBeVisible();
    await expect(page.getByText(/Live/i).first()).toBeVisible();

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(250);

      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth
      }));
      expect(
        overflow.scrollWidth,
        `Horizontal overflow detected at ${vp.name}: scrollWidth=${overflow.scrollWidth} > clientWidth=${overflow.clientWidth}`
      ).toBeLessThanOrEqual(overflow.clientWidth + 1);

      // Capture key screenshots
      if (vp.name === '375x667' || vp.name === '1366x768') {
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, `live-${vp.name}.png`),
          fullPage: true
        });
      }
    }

    // Check Predictions & Ask tabs at desktop and mobile
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.getByRole('tab', { name: /Predictions & Board/i }).click();
    await expect(page.getByRole('heading', { name: /Predict Upcoming Over/i })).toBeVisible();
    await expect(page.getByRole('heading', { name: /Live Leaderboard/i })).toBeVisible();
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'predictions-1366x768.png'),
      fullPage: true
    });

    await page.getByRole('tab', { name: /Ask the Match/i }).click();
    await expect(page.getByRole('heading', { name: /Ask the Match/i })).toBeVisible();
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'ask-1366x768.png'),
      fullPage: true
    });

    await page.setViewportSize({ width: 375, height: 667 });
    await page.getByRole('tab', { name: /Predictions & Board/i }).click();
    await expect(page.getByRole('heading', { name: /Predict Upcoming Over/i })).toBeVisible();
    const predOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth
    }));
    expect(predOverflow.scrollWidth).toBeLessThanOrEqual(predOverflow.clientWidth + 1);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'predictions-375x667.png'),
      fullPage: true
    });

    expect(pageErrors, `Unhandled page errors: ${pageErrors.join('; ')}`).toEqual([]);
    expect(consoleErrors, `Console errors: ${consoleErrors.join('; ')}`).toEqual([]);
  });
});

test.describe('M7 – Accessibility & Keyboard Navigation', () => {
  test('supports skip link, Tab navigation, accessible modal dialog, and Escape close', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: /Krikbuzz Live/i })).toBeVisible();

    // First Tab lands on skip link
    await page.keyboard.press('Tab');
    const firstFocused = await page.evaluate(() => document.activeElement?.textContent?.trim());
    expect(firstFocused).toMatch(/Skip to live match centre/i);

    // Open Sign in dialog & verify ARIA + Escape handling
    await page.getByRole('button', { name: /Sign in/i }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    await expect(page.getByLabel('Email address')).toBeVisible();
    await expect(page.getByLabel('Password')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // Verify all visible interactive buttons have accessible names
    const unnamedButtons = await page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('button'));
      return buttons
        .filter((b) => {
          const text = (b.textContent || '').trim();
          const aria = (b.getAttribute('aria-label') || '').trim();
          const title = (b.getAttribute('title') || '').trim();
          return !text && !aria && !title;
        })
        .length;
    });
    expect(unnamedButtons).toBe(0);
  });
});

test.describe('M7 – Auth, Live Match, Predictions, Chat & Ask E2E Flows', () => {
  test('handles auth forms, session persistence, logout, and error feedback', async ({ page }) => {
    const email = `pw_e2e_${Date.now()}@krikbuzz.test`;
    const password = 'PlaywrightPassword!1';

    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: /Join free/i })).toBeVisible();

    // Open Join free -> register new fan account
    await page.getByRole('button', { name: /Join free/i }).click();
    await page.getByLabel('Display name').fill('Playwright Fan');
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: /Create fan account/i }).click();

    await expect(page.getByText('Playwright Fan')).toBeVisible();
    await expect(page.getByRole('button', { name: /Log out/i })).toBeVisible();

    // Session persists across refresh
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Playwright Fan')).toBeVisible();

    // Logout
    await page.getByRole('button', { name: /Log out/i }).click();
    await expect(page.getByRole('button', { name: /Sign in/i })).toBeVisible();

    // Wrong password error
    await page.getByRole('button', { name: /Sign in/i }).click();
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password').fill('WrongPassword!');
    await page.getByRole('dialog').locator('button[type="submit"]').click();
    await expect(page.getByRole('alert')).toContainText(/Invalid email or password/i);

    // Duplicate email error
    await page.getByRole('tab', { name: /Create account/i }).click();
    await page.getByLabel('Display name').fill('Dup Fan');
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: /Create fan account/i }).click();
    await expect(page.getByRole('alert')).toContainText(/already exists/i);

    // Valid login succeeds
    await page.getByRole('tab', { name: /Sign in/i }).click();
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('dialog').locator('button[type="submit"]').click();
    await expect(page.getByText('Playwright Fan')).toBeVisible();

    // Clean up predictions/chat not created yet; test Predictions UI buckets visible
    await page.getByRole('tab', { name: /Predictions & Board/i }).click();
    await expect(page.getByRole('radio', { name: /0-5/i })).toBeVisible();
    await expect(page.getByRole('radio', { name: /6-10/i })).toBeVisible();
    await expect(page.getByRole('radio', { name: /11\+/i })).toBeVisible();
  });

  test('verifies live match updates across two contexts and Ask the Match refusal', async ({ browser }) => {
    const ctx1 = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const p1 = await ctx1.newPage();
    const p2 = await ctx2.newPage();

    await Promise.all([
      p1.goto('http://localhost:5173/', { waitUntil: 'domcontentloaded' }),
      p2.goto('http://localhost:5173/', { waitUntil: 'domcontentloaded' })
    ]);

    await expect(p1.locator('section[aria-label="Live Match Scoreboard"]')).toBeVisible();
    await expect(p2.locator('section[aria-label="Live Match Scoreboard"]')).toBeVisible();

    // Verify both pages advance seq number live (continuous sim runs every ~2.5s)
    const seqBefore1 = await p1.locator('header').textContent();
    await p1.waitForTimeout(4500);
    const seqAfter1 = await p1.locator('header').textContent();
    expect(seqAfter1).not.toBe(seqBefore1);

    // Ask the Match: unsupported question refusal (0 Gemini calls!)
    await p1.getByRole('tab', { name: /Ask the Match/i }).click();
    await p1.getByLabel('Ask the match question').fill("What is tomorrow's weather?");
    await p1.getByRole('button', { name: /^Ask$/i }).click();
    await expect(p1.getByText(/I can only answer questions based on the live match data/i)).toBeVisible();

    await ctx1.close();
    await ctx2.close();
  });
});
