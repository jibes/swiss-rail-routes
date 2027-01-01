import { encodeTour } from '../tests/helpers/share';
import { FIXTURE_DATE } from '../tests/acceptance/ojp';
import { acceptanceTours } from '../tests/acceptance/tours';
import { BEFORE, expect, newTrip, test } from './fixtures';

// Europe (0.33.0): a station abroad found by name (Transitous, asked as you type since 0.66.1),
// and the leg to it planned by Transitous; the GA ends at the border, and it says so.
test('a station abroad: found as you type, planned there, the GA said to end at the border', async ({
  page,
}) => {
  await page.clock.install({ time: BEFORE });
  await newTrip(page, 'Zürich HB');
  await page.getByRole('button', { name: 'Add a station' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByPlaceholder('Station, scenic line or past trip').fill('München Hbf');
  // Asked once the text rests, under the Swiss ones, no tap first (13 Nov 2026).
  await expect(sheet.getByRole('heading', { name: 'Abroad' })).toBeVisible();
  // Found, so nothing says none was (0.68.1); Enter takes the first result, abroad too.
  await expect(sheet.getByRole('button', { name: /^München Hbf/ }).first()).toBeVisible();
  await expect(sheet.getByText('No station found')).toHaveCount(0);
  await sheet.getByPlaceholder('Station, scenic line or past trip').press('Enter');
  const line = page.getByRole('list', { name: 'The trip' });
  await expect(line.locator('li.station').filter({ hasText: 'München Hbf' })).toHaveCount(1);
  // Planned through Transitous: the train and the GA's end.
  await expect(page.getByText(/not covered by GA or day pass/).first()).toBeVisible({
    timeout: 15_000,
  });
});

test('the search: none found said once all is asked; a shared link pasted opens it', async ({
  page,
}) => {
  await page.clock.install({ time: BEFORE });
  const asked: string[] = [];
  page.on('request', (r) => r.url().includes('/eu/stops') && asked.push(r.postData() ?? ''));
  await page.goto('./');
  await page.getByRole('button', { name: 'New trip' }).click();
  const search = page.getByPlaceholder('Station, scenic line or past trip');
  await search.fill('Qqxyzz');
  await expect(page.getByText('No station found')).toHaveCount(0);
  await page.clock.runFor(600);
  await expect(page.getByText('No station found')).toBeVisible();
  const link = encodeTour({ ...acceptanceTours(FIXTURE_DATE).T5!, name: 'T5' });
  await search.fill(`Our trip: https://jibes.github.io/swiss-rail-routes/${link}`);
  await page.clock.runFor(600);
  await page.getByRole('button', { name: 'Open shared trip' }).click();
  await expect(page.getByRole('button', { name: 'Plan this trip' })).toBeVisible();
  // An address is asked nowhere.
  expect(asked).toHaveLength(1);
});

test('stations that cannot be loaded: said, and Try again gets them', async ({ page }) => {
  let down = true;
  await page
    .context()
    .route('**/data/stops.v1.json', (r) =>
      down ? r.fulfill({ status: 404, body: '' }) : r.continue(),
    );
  await page.goto('./');
  await page.getByRole('button', { name: 'New trip' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('Stations could not be loaded')).toBeVisible();
  down = false;
  await sheet.getByRole('button', { name: 'Try again' }).click();
  await sheet.getByPlaceholder('Station, scenic line or past trip').fill('Bern');
  await expect(sheet.getByRole('button', { name: /^Bern/ }).first()).toBeVisible();
});
