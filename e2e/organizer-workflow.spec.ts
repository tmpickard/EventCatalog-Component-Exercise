import { expect, test } from '@playwright/test';

test.use({ trace: 'off' });

test('organizer registers, creates and edits an event, then loses protected access after logout', async ({
  page,
}) => {
  const email = 'organizer.ci@example.test';
  const password = 'Organizer-CI-Password-2026!';

  await page.goto('/register');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Display name').fill('CI Organizer');
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password').fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('status')).toHaveText('Your account is ready. Please log in.');

  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'Organizer dashboard' })).toBeVisible();

  await page.getByRole('link', { name: 'Create event' }).click();
  await page.getByLabel('Event name').fill('Seattle Trainer League');
  await page.getByRole('textbox', { name: 'City', exact: true }).fill('Seattle');
  await page.getByLabel('State').fill('WA');
  await page.getByLabel('Date').fill('2099-06-15');
  await page.getByLabel('Capacity').fill('20');
  await page.getByLabel('Format').selectOption('League');
  await page.getByRole('button', { name: 'Create Event' }).click();
  await expect(page.getByRole('heading', { name: 'Seattle Trainer League' })).toBeVisible();

  await page.getByRole('link', { name: 'Event Catalog', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Seattle Trainer League' })).toBeVisible();
  await page.getByRole('link', { name: 'Organizer dashboard' }).click();
  await page.getByRole('link', { name: 'Edit event' }).click();
  await page.getByLabel('Capacity').fill('42');
  await page.getByRole('button', { name: 'Save Changes' }).click();

  await expect(page.getByRole('heading', { name: 'Seattle Trainer League' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Seattle Trainer League' })).toBeVisible();
  await expect(
    page.locator('dl div').filter({ has: page.getByText('Capacity', { exact: true }) }),
  ).toContainText('42');

  const logoutResponse = page.waitForResponse(
    (response) => response.url().endsWith('/api/auth/logout') && response.status() === 204,
  );
  await page.getByRole('button', { name: 'Log out' }).click();
  await logoutResponse;
  await page.goto('/organizer/dashboard');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Log in' })).toBeVisible();
});
