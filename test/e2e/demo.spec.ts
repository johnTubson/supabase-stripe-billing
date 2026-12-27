import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const TURNSTILE = 'https://challenges.cloudflare.com/**';

/** Stands in for Cloudflare: a widget that passes at once and adds its form field, as theirs does. */
async function passHumanCheck(page: Page): Promise<void> {
  await page.route(TURNSTILE, (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `window.turnstile = {
        render(container, { callback }) {
          const field = document.createElement('input');
          Object.assign(field, { type: 'hidden', name: 'cf-turnstile-response', value: 'passed' });
          container.append(field);
          setTimeout(callback);
          return 'widget';
        },
        remove() {},
      };`,
    }),
  );
}

async function startDemo(page: Page): Promise<void> {
  await passHumanCheck(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the Demo' }).click();
  await expect(page.getByRole('heading', { name: 'Free Plan' })).toBeVisible();
}

async function subscribe(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Subscribe to Pro' }).click();
  await page.getByRole('button', { name: 'Pay and Subscribe' }).click();
  await expect(page.getByRole('heading', { name: 'Payment Confirmed' })).toBeVisible();
  await page.getByRole('link', { name: 'Go to Billing' }).click();
  await expect(page.getByRole('heading', { name: 'Pro Plan' })).toBeVisible();
}

async function openLab(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Failure Lab' }).click();
  await expect(page.getByRole('heading', { name: 'Failure Lab' })).toBeVisible();
  await expect(page.getByText('They Agree')).toBeVisible();
}

const timeline = (page: Page): ReturnType<Page['locator']> =>
  page.locator('section', { has: page.getByRole('heading', { name: 'Timeline' }) });

test('nobody gets in without the human check, and a blocked check says so', async ({ page }) => {
  await page.route(TURNSTILE, (route) => route.abort());
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the Demo' }).click();
  await expect(page.getByText('The check could not load.')).toBeVisible();
  await expect(page).toHaveURL('/');
  expect(await page.context().cookies()).toEqual([]);
});

test('a visitor pays, gets Pro and can add more projects', async ({ page }) => {
  await startDemo(page);
  await page.getByRole('link', { name: 'Projects' }).click();
  for (const name of ['Second', 'Third']) {
    await page.getByLabel('Project Name').fill(name);
    await page.getByRole('button', { name: 'Create Project' }).click();
    await expect(page.getByText(name, { exact: true })).toBeVisible();
  }
  await expect(page.getByText('reached the limit of the Free plan')).toBeVisible();

  await page.getByRole('link', { name: 'Upgrade to Pro' }).click();
  await subscribe(page);

  await page.getByRole('link', { name: 'Projects' }).click();
  await expect(page.getByRole('heading', { name: '3 of 100 Projects' })).toBeVisible();
  await page.getByRole('button', { name: 'Delete Third' }).click();
  await page.getByRole('button', { name: 'Confirm Deleting Third' }).click();
  await expect(page.getByRole('heading', { name: '2 of 100 Projects' })).toBeVisible();
});

test('a dropped webhook leaves the app wrong until it is reconciled', async ({ page }) => {
  await startDemo(page);
  await subscribe(page);
  await openLab(page);
  const comparison = page.getByRole('region', { name: 'Comparison' });

  await page.getByRole('button', { name: 'Drop Webhook & Cancel' }).click();
  await expect(comparison.getByText('They Disagree')).toBeVisible();
  await expect(comparison.getByText('canceled')).toBeVisible();
  await expect(comparison.getByText('active')).toBeVisible();
  await expect(timeline(page).getByText('Webhook dropped on purpose')).toBeVisible();

  await page.getByRole('link', { name: 'Billing', exact: true }).last().click();
  await expect(page.getByRole('heading', { name: 'Pro Plan' })).toBeVisible();
  await page.getByRole('link', { name: 'Failure Lab' }).click();

  await page.getByRole('button', { name: 'Reconcile Now' }).click();
  await expect(comparison.getByText('They Agree')).toBeVisible();
  await expect(page.getByText('active → canceled')).toBeVisible();

  await page.getByRole('link', { name: 'Billing', exact: true }).last().click();
  await expect(page.getByRole('heading', { name: 'Free Plan' })).toBeVisible();
});

test('repeated webhooks and a stalled worker do no harm', async ({ page }) => {
  await startDemo(page);
  await subscribe(page);
  await openLab(page);

  await page.getByRole('button', { name: 'Send Webhook 3 Times' }).click();
  await expect(timeline(page).getByText('Duplicate webhook ignored')).toHaveCount(2);

  await page.getByRole('button', { name: 'Stall the Worker' }).click();
  await expect(timeline(page).getByText('Late write rejected')).toHaveCount(1);
  await expect(page.getByText('They Agree')).toBeVisible();
});

test('another team stays hidden, from the lab and from its URL', async ({ page, browser }) => {
  await startDemo(page);
  const mine = page.url();
  await page.getByRole('link', { name: 'Failure Lab' }).click();
  await page.getByRole('button', { name: 'Read Their Projects' }).click();
  await expect(page.getByText('0 rows returned. The team has 2.')).toBeVisible();

  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(mine);
  await expect(stranger).toHaveURL('/');
  await startDemo(stranger);
  await stranger.goto(mine);
  await expect(stranger.getByRole('heading', { name: 'Page Not Found' })).toBeVisible();
});

test('the second team has its own plan', async ({ page }) => {
  await startDemo(page);
  await subscribe(page);
  await page.locator('summary').click();
  await page.getByRole('link', { name: 'Globex Labs' }).click();
  await expect(page.getByRole('heading', { name: 'Free Plan' })).toBeVisible();
});

test('a failed payment shows a warning and keeps Pro for now', async ({ page }) => {
  await startDemo(page);
  await subscribe(page);
  await page.getByRole('button', { name: 'Manage Subscription' }).click();
  await page.getByRole('button', { name: 'Fail the Next Payment' }).click();
  await expect(async () => {
    await page.reload();
    await expect(page.getByText('Payment failed. Your team keeps Pro until')).toBeVisible({
      timeout: 1_000,
    });
  }).toPass();
  await expect(page.getByRole('heading', { name: 'Pro Plan' })).toBeVisible();
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`every screen is accessible and fits a phone in ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 360, height: 740 });
    const check = async (name: string): Promise<void> => {
      await page.screenshot({
        path: `test-results/screens/${name}-${colorScheme}.png`,
        fullPage: true,
      });
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.map(({ id, nodes }) => `${name}: ${id} ${nodes[0]?.html}`)).toEqual([]);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${name} scrolls sideways`).toBe(0);
    };

    await page.goto('/');
    await check('landing');
    await startDemo(page);
    await check('billing');
    await subscribe(page);
    await page.getByRole('link', { name: 'Projects' }).click();
    await expect(page.getByRole('heading', { name: /of 100 Projects/ })).toBeVisible();
    await check('projects');
    await openLab(page);
    await page.getByRole('button', { name: 'Drop Webhook & Cancel' }).click();
    await expect(page.getByText('They Disagree')).toBeVisible();
    await page.getByRole('button', { name: 'Read Their Projects' }).click();
    await expect(page.getByText('0 rows returned')).toBeVisible();
    await check('lab');
  });
}

test('the demo works with the keyboard alone', async ({ page }) => {
  const pressUntilFocused = async (name: string | RegExp): Promise<void> => {
    const target = page.getByRole(/^(Skip|Failure)/.test(String(name)) ? 'link' : 'button', {
      name,
    });
    await expect(async () => {
      await page.keyboard.press('Tab');
      await expect(target).toBeFocused({ timeout: 50 });
    }).toPass({ intervals: [0] });
  };
  await passHumanCheck(page);
  await page.goto('/');
  await pressUntilFocused('Skip to Content');
  await pressUntilFocused('Try the Demo');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Free Plan' })).toBeVisible();
  await pressUntilFocused('Subscribe to Pro');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Pay and Subscribe' })).toBeVisible();
});
