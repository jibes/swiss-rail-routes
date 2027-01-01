import { encodeTour } from '../tests/helpers/share';
import { FIXTURE_DATE } from '../tests/acceptance/ojp';
import { acceptanceTours } from '../tests/acceptance/tours';
import { BEFORE, expect, planShared, test } from './fixtures';

const NONE =
  '<OJP><OJPResponse><ServiceDelivery><OJPTripDelivery><ErrorCondition><TripProblemType>TRIP_NOTRIPFOUND</TripProblemType></ErrorCondition></OJPTripDelivery></ServiceDelivery></OJPResponse></OJP>';

// Every trip leaving soon is asked again when the app opens, not only one opened (0.71.0); a
// train gone is said on its card and one tap from another plan.
test('a train gone from the timetable: on the list, and planned again on a tap', async ({
  page,
}) => {
  await page.clock.install({ time: BEFORE });
  await planShared(page, encodeTour({ ...acceptanceTours(FIXTURE_DATE).T5!, name: 'T5' }));
  await page.goto('./#/');
  await expect(page.locator('.card .sub')).toContainText('09:04');
  await page.route(/\/trip$/, (r) => r.fulfill({ contentType: 'application/xml', body: NONE }));
  // Two days before it leaves, the app opened at the list.
  await page.clock.setSystemTime(new Date(`${FIXTURE_DATE}T08:00:00Z`).getTime() - 48 * 3_600_000);
  await page.reload();
  await expect(page.locator('.card .sub')).toContainText('R62 from Interlaken Ost is no longer');
  await page.unroute(/\/trip$/);
  await page.locator('.card').click();
  // Both trains gone: offered once.
  await expect(page.getByRole('button', { name: 'Plan again' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Plan again' }).click();
  await page.clock.runFor(2000);
  await expect(page.getByText('is no longer in the timetable')).toHaveCount(0);
  await expect(page.locator('.hero-times, .opt[aria-pressed="true"]').first()).toContainText(
    '09:04',
  );
});
