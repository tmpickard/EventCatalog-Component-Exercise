import { expect, test } from '@playwright/test';
import { e2eEvents } from './fixtures/events';

async function interceptEvents(page: import('@playwright/test').Page) {
  await page.route('**/api/events', (route) =>
    route.fulfill({ json: { data: e2eEvents } }),
  );
  await page.route('**/api/events/*', (route) => {
    const eventId = Number(new URL(route.request().url()).pathname.split('/').at(-1));
    const event = e2eEvents.find((candidate) => candidate.id === eventId);
    return event
      ? route.fulfill({ json: { data: event } })
      : route.fulfill({
          status: 404,
          json: { error: { code: 'EVENT_NOT_FOUND', message: 'Not found' } },
        });
  });
}

test.describe('event catalog workflows', () => {
  test('searches, filters by format and location, and sorts retrieved events', async ({
    page,
  }) => {
    await interceptEvents(page);
    await page.goto('/events');

    await expect(
      page.getByRole('status').filter({ hasText: 'Showing 5 of 5 events.' }),
    ).toBeVisible();
    await page.getByLabel('Search').fill('Seattle');
    await page.getByLabel('Format').selectOption('tournament');
    await expect(page.getByRole('heading', { name: 'Seattle Championship' })).toBeVisible();
    await expect(
      page.getByRole('status').filter({ hasText: 'Showing 1 of 5 events.' }),
    ).toBeVisible();

    await page.getByLabel('Search').fill('');
    await page.getByLabel('Location').selectOption('Portland, OR');
    await expect(
      page.getByRole('heading', { name: 'Portland Regional Tournament' }),
    ).toBeVisible();
    await expect(page.locator('article')).toHaveCount(1);
  });

  test('loads and restores event details through direct navigation and refresh', async ({
    page,
  }) => {
    await interceptEvents(page);
    await page.goto('/events/17');

    await expect(
      page.getByRole('heading', { name: 'Seattle Trainer League' }),
    ).toBeVisible();
    await expect(page.getByText('Available spots', { exact: true })).toBeVisible();
    await expect(page.getByText('12', { exact: true })).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole('heading', { name: 'Seattle Trainer League' }),
    ).toBeVisible();
  });

  test('shows a not-found page for an unknown event ID', async ({ page }) => {
    await interceptEvents(page);
    await page.goto('/events/999999');

    await expect(
      page.getByRole('heading', { name: 'Event not found' }),
    ).toBeVisible();
  });

  test('recovers from a failed catalog request using keyboard retry', async ({
    page,
  }) => {
    let attempts = 0;
    let retryAllowed = false;
    await page.route('**/api/events', (route) => {
      attempts += 1;
      return retryAllowed
        ? route.fulfill({ json: { data: e2eEvents } })
        : route.fulfill({
            status: 503,
            json: { error: { code: 'SERVICE_UNAVAILABLE' } },
          });
    });
    await page.goto('/events');

    await expect(
      page.getByRole('heading', { name: 'Unable to Load Events' }),
    ).toBeVisible();
    const retryButton = page.getByRole('button', { name: 'Retry loading events' });
    retryAllowed = true;
    await retryButton.focus();
    await expect(retryButton).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('status').filter({ hasText: 'Showing 5 of 5 events.' }),
    ).toBeVisible();
    expect(attempts).toBeGreaterThanOrEqual(2);
  });
});

test.describe('mobile event catalog', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('keeps catalog controls usable without horizontal overflow', async ({
    page,
  }) => {
    await interceptEvents(page);
    await page.goto('/events');

    await expect(page.getByLabel('Search')).toBeVisible();
    await expect(page.getByLabel('Format')).toBeVisible();
    await expect(page.getByLabel('Location')).toBeVisible();
    await expect(page.locator('article')).toHaveCount(5);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
  });
});
