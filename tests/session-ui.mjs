import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : 'chromium' });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.addInitScript(() => {
    localStorage.setItem(
      'casamia:consent',
      JSON.stringify({ analytics: false, marketing: false, version: '2026-10', decidedAt: new Date().toISOString() }),
    );
  });
  await page.clock.install({ time: new Date('2026-10-18T12:00:00Z') });
  let activityRequests = 0;
  let expired = false;
  const home = {
    id: 'home',
    name: 'Nosso lar',
    ownerId: 'user',
    ownerName: 'Cliente',
    role: 'owner',
    discountCents: 0,
    moveDate: null,
    state: 'SP',
    city: null,
    spendingTier: 'equilibrado',
  };

  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/activity') {
      activityRequests++;
      return route.fulfill(expired ? { status: 401, json: { error: 'Sessão expirada' } } : { status: 204, body: '' });
    }
    if (path === '/api/bootstrap') {
      if (expired) return route.fulfill({ status: 401, json: { error: 'Faça login.' } });
      return route.fulfill({
        json: {
          user: { id: 'user', name: 'Cliente', email: 'test@example.invalid', isGuest: false, plan: 'monthly', onboardingCompleted: true },
          enxovais: [home],
          activeEnxoval: home,
          items: [],
          members: [{ id: 'user', name: 'Cliente', email: 'test@example.invalid', role: 'owner' }],
          categories: [],
        },
      });
    }
    if (path === '/api/billing/status') {
      return route.fulfill({
        json: {
          available: false, accessAllowed: true, isOwner: true, plan: 'monthly', status: 'active',
          renewsAt: null, cancelAtPeriodEnd: false, passExpiresAt: null, trialEndsAt: null,
          trialUsed: true, trialNotice: null, subscriptionId: null, canManage: false,
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto(`${process.env.SESSION_UI_URL ?? 'http://localhost:3000'}/app`);
  await page.locator('.workspace-app').waitFor();
  await page.waitForFunction(() => document.readyState === 'complete');
  assert.equal(activityRequests, 1, 'opening the app records activity once');
  await page.clock.fastForward(61000);
  assert.equal(activityRequests, 1, 'elapsed time alone never renews the session');
  const touched = page.waitForResponse(response => response.url().endsWith('/api/auth/activity'));
  await page.keyboard.press('ArrowDown');
  await touched;
  assert.equal(activityRequests, 2, 'trusted keyboard interaction records activity');
  await page.keyboard.press('ArrowDown');
  assert.equal(activityRequests, 2, 'interactions are throttled');
  await page.clock.fastForward(61000);
  expired = true;
  await page.keyboard.press('ArrowDown');
  await page.getByRole('button', { name: 'Entrar no meu enxoval' }).waitFor({ timeout: 10000 });
  assert.equal(await page.locator('.workspace-app').count(), 0);
  console.log('PASS: real interaction refreshes activity, idle time does not, expired session clears signed-in UI.');
} finally {
  await browser.close();
}
