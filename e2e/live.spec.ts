import { encodeTour } from '../tests/helpers/share';
import { FIXTURE_DATE } from '../tests/acceptance/ojp';
import { acceptanceTours } from '../tests/acceptance/tours';
import {
  BEFORE,
  expect,
  newTrip,
  pick,
  planShared,
  recordedFor,
  test,
  recordAnswers,
} from './fixtures';

// T5 (Interlaken Ost 09:04 → Kleine Scheidegg), lived through with a controlled clock.
// Live calls (/journey) are not recorded: the screen falls back to timetable times.
test('a trip under way: next step, progress, the marker on the line', async ({ page }) => {
  await page.clock.install({ time: new Date(`${FIXTURE_DATE}T07:50:00Z`) }); // 08:50 in Zürich
  await planShared(page, encodeTour({ ...acceptanceTours(FIXTURE_DATE).T5!, name: 'T5' }));

  // Before departure.
  await expect(page.getByText('Departure', { exact: true })).toBeVisible();
  await expect(page.getByText('in 14 min')).toBeVisible();
  await expect(page.locator('.trip-line .station.here')).toHaveCount(1);
  // Followed (0.63.0): the plan's controls behind Change trip; there another connection can
  // still be taken, and Done goes back.
  await expect(page.getByRole('group', { name: 'Alternatives' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Change trip' }).click();
  await expect(page.getByRole('group', { name: 'Alternatives' })).toBeVisible();
  // Changing, no live tile (0.63.2): the line keeps its marker. Under way nothing gone is
  // offered (0.65.0): the 09:04 being ridden is the earliest.
  await expect(page.locator('.next')).toHaveCount(0);
  await expect(page.locator('.trip-line .station.here')).toHaveCount(1);
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Alternatives' })).toHaveCount(0);
  // Followed: the next step; no progress bar (0.65.0: the line's marker says it).
  await expect(page.locator('.next')).toBeVisible();
  await expect(page.getByRole('progressbar')).toHaveCount(0);
  // On the train: the marker rides along, its stops open, passed ones grey.
  await page.clock.runFor('25:00');
  await expect(page.getByText(/Get off at Lauterbrunnen|Get off at Grindelwald/)).toBeVisible();
  await expect(page.locator('.trip-line .ride.here')).toHaveCount(1);
  await page.screenshot({ path: 'test-results/follow.png' });
  // Under way the route is not turned round: the line changes what lies ahead.
  await page.getByRole('button', { name: 'More' }).click();
  await expect(page.getByRole('button', { name: 'Duplicate' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reverse direction' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.trip-line .ride.here .mids li').first()).toBeVisible();
  await expect(page.locator('.here-mid')).toHaveCount(1);
  await expect(page.locator('.here-mid')).toHaveText('You are here');
  // The marker sits on the rail between the stop before and the one after it.
  const marker = await page.evaluate(() => {
    const row = document.querySelector('.trip-line .ride.here')!;
    const dot = getComputedStyle(row.querySelector('.rail')!, '::after');
    const rail = row.querySelector('.rail')!.getBoundingClientRect();
    const y = rail.top + parseFloat(dot.top) + parseFloat(dot.height) / 2;
    const mid = row.querySelector('.here-mid')!;
    const box = (e: Element | null) => e?.getBoundingClientRect();
    const before = box(mid.previousElementSibling);
    const after = box(mid.nextElementSibling);
    return {
      y,
      from: before ? before.top + before.height / 2 : rail.top,
      to: after ? after.top + after.height / 2 : rail.bottom,
    };
  });
  expect(marker.y).toBeGreaterThanOrEqual(marker.from - 1);
  expect(marker.y).toBeLessThanOrEqual(marker.to + 1);
  await expect(page.locator('.trip-line.live .passed').first()).toBeVisible();

  // The list's card of the trip under way says its next step, the time first (0.60.0: no bar
  // above the list); opening the app goes straight to Now.
  await page.goto('./#/trips');
  await expect(page.locator('.card.live .sub')).toHaveText(/ · \d\d:\d\d · Get off at /);
  await page.goto('./');
  await expect(page).toHaveURL(/#\/trip\/[\w-]+$/);
  // A reload stays where it was (only opening the app goes to the trip under way).
  await page.goto('./#/trips');
  await page.goto('./#/');
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Under way');
});

// One screen in every state (0.62.0): under way the trip is followed, and Change trip (0.63.0)
// gives the date, time and options as at any time, the live information over them; a change
// ahead is planned from where you are.
test('under way, Change trip: time and options there; a stop added ahead, undone', async ({
  page,
}) => {
  await page.clock.install({ time: new Date(`${FIXTURE_DATE}T07:50:00Z`) }); // planned at 08:50
  await planShared(page, encodeTour({ ...acceptanceTours(FIXTURE_DATE).T5!, name: 'T5' }));
  // 09:15, on the R62 (a trip is never planned from a time gone).
  await page.clock.runFor('25:00');
  const line = page.getByRole('list', { name: 'The trip', exact: true });
  await expect(page.locator('.next')).toBeVisible();
  // Followed: the line read only, no date, time or options.
  await expect(page.getByLabel('Leave from (time)')).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Alternatives' })).toHaveCount(0);
  await expect(line.locator('.station.entry').first().locator('button.m')).toHaveCount(0);
  // Change trip: the plan's own controls, as at any time.
  await page.getByRole('button', { name: 'Change trip' }).click();
  await expect(page.getByLabel('Leave from (time)')).toHaveCount(1);
  await expect(page.getByRole('group', { name: 'Alternatives' })).toBeVisible();
  // Nothing gone is offered under way (review, 0.65.0: Earlier asked for the 08:04, gone; an
  // unrecorded query fails this test). Since 0.68.0 the time and the options are those of what
  // lies ahead: from the train's next stop, the day no longer to choose.
  await expect(page.getByLabel('Date')).toHaveCount(0);
  await expect(page.locator('.when')).toContainText('Zweilütschinen · 09:17');
  const strip = page.getByRole('group', { name: 'Alternatives' });
  await expect(strip.locator('[aria-pressed="true"]')).toHaveText(/^09:17/);
  await page.getByRole('button', { name: 'Earlier connections' }).click();
  await expect(page.getByText('No earlier connection on this day.')).toBeVisible();
  // A panel open, then Done: closed with it, so Back is not taken by it (review, 0.65.0).
  await line.locator('.station', { hasText: 'Kleine Scheidegg' }).locator('button.m').click();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.locator('.panel')).toHaveCount(0);
  const taken = await page.evaluate(() => {
    const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(e);
    return e.defaultPrevented;
  });
  expect(taken).toBe(false);
  await page.getByRole('button', { name: 'Change trip' }).click();
  // No separate editor, no way-here line, no Update.
  await expect(page.locator('.trip-line')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Update trip' })).toHaveCount(0);
  // Where you set off: only Add after. Ahead: its own panel, as at any time.
  await line.locator('.station.entry').first().locator('button.m').click();
  await expect(page.locator('.panel').getByRole('button', { name: 'Add after' })).toBeVisible();
  await expect(page.locator('.panel').getByRole('button', { name: /^Remove/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await line.locator('.station', { hasText: 'Kleine Scheidegg' }).locator('button.m').click();
  await expect(page.locator('.panel').getByRole('button', { name: /^Remove/ })).toBeVisible();
  await page.keyboard.press('Escape');

  // A station added ahead, after where you set off: planned from where you are, then the
  // trip's; Undo takes it back.
  await line.locator('.station.entry').first().locator('button.m').click();
  await page.locator('.panel').getByRole('button', { name: 'Add after' }).click();
  await pick(page, 'Wengen');
  await expect(line.locator('.station.entry', { hasText: 'Wengen' })).toHaveCount(1, {
    timeout: 30_000,
  });
  // The way behind you as ridden: still the R62 you are on.
  await expect(page.locator('.trip-line .ride.here')).toHaveCount(1);
  await page.getByRole('button', { name: 'Undo last change' }).click();
  await expect(line.locator('.station', { hasText: 'Wengen' })).toHaveCount(0);
  await expect(line.locator('.station', { hasText: 'Kleine Scheidegg' })).toHaveCount(1);
});

test('before departure and after its day: edited in place', async ({ page }) => {
  await page.clock.install({ time: new Date(`${FIXTURE_DATE}T05:00:00Z`) }); // 06:00, hours before
  await planShared(page, encodeTour({ ...acceptanceTours(FIXTURE_DATE).T5!, name: 'T5' }));

  // Before departure: the timetable, every station a button for the panel; nothing live.
  await expect(page.locator('.hero-times')).toContainText('09:04');
  await expect(page.locator('.next')).toHaveCount(0);
  await page.locator('.trip-line .station.entry').first().getByRole('button').first().click();
  await expect(page.getByRole('button', { name: 'Add after' })).toBeVisible();
  await page.goto('./');
  await expect(page.getByRole('list', { name: 'Upcoming' }).getByRole('link')).toHaveCount(1);

  // The day after: no longer ahead, a past trip (0.52.0), still edited in place.
  await page.clock.setSystemTime(new Date(`2026-11-08T08:00:00Z`));
  await page.reload();
  await expect(page.getByRole('list', { name: 'Upcoming' })).toHaveCount(0);
  await page.getByText('Past trips (1)').click();
  await page.getByRole('list', { name: 'Past trips' }).getByRole('link').click();
  await expect(page.locator('.next')).toHaveCount(0);
  await page.locator('.trip-line .station.entry').first().getByRole('button').first().click();
  await expect(page.getByRole('button', { name: 'Add after' })).toBeVisible();
});

// T3 walks at Interlaken Ost and Thun: once passed, the stations beside a walk are grey all
// along their rail, not red where it is solid (they were, as fragments on the grey line).
test('under way, the stations beside a walk passed are grey', async ({ page }) => {
  await page.clock.install({ time: BEFORE });
  await planShared(page, encodeTour({ ...acceptanceTours(FIXTURE_DATE).T3!, name: 'T3' }));
  const [, arr] = (await page.locator('.hero-times').innerText()).match(/\d\d:\d\d/g)!;
  const end = Date.parse(`${FIXTURE_DATE}T${arr}:00+01:00`);
  await page.clock.fastForward(end - 20 * 60_000 - BEFORE.getTime());
  await expect(page.locator('.trip-line.live')).toBeVisible();
  const passed = page.locator('.trip-line.live .station.passed:is(.walk-from, .walk-to)');
  await expect(passed.first()).toBeVisible();
  const red = await passed.evaluateAll((els) => {
    const probe = document.createElement('i');
    probe.style.color = 'var(--rail)';
    document.body.append(probe);
    const rail = getComputedStyle(probe).color;
    probe.remove();
    return els.filter((li) =>
      getComputedStyle(li.querySelector('.rail')!, '::before').backgroundImage.includes(rail),
    ).length;
  });
  expect(red).toBe(0);
  // Each walk is one dotted line from the dot before to the dot after (drawn in pieces, the
  // dots bunched where rows met), also with a station's note open above it.
  const spans = () =>
    page.locator('.trip-line > li.ride.walk').evaluateAll((walks) =>
      walks.map((w) => {
        const rail = w.querySelector(':scope > .rail')!;
        const line = getComputedStyle(rail, '::before');
        const box = rail.getBoundingClientRect();
        const centre = (li: Element | null) => {
          const b = li!.querySelector('.dot')!.getBoundingClientRect();
          return b.top + b.height / 2;
        };
        const top = box.top + parseFloat(line.top);
        const bottom = box.top + parseFloat(line.top) + parseFloat(line.height);
        return [
          Math.abs(top - centre(w.previousElementSibling)) < 1.5,
          Math.abs(bottom - centre(w.nextElementSibling)) < 1.5,
        ];
      }),
    );
  expect((await spans()).flat().every(Boolean)).toBe(true);
  // A station the timetable added, beside a walk: a tap opens its note, the row grows.
  const added = page.locator('.trip-line .station.auto.walk-from');
  await added.locator('.m.locked').first().click();
  await expect(added.first().locator('.plan-panel')).toBeVisible();
  expect((await spans()).flat().every(Boolean)).toBe(true);
});

// The train reports another platform than the planned one: the line says so, both platforms.
test('a platform changed on the day shows on the line', async ({ page }) => {
  await page.clock.install({ time: new Date(`${FIXTURE_DATE}T07:50:00Z`) }); // 08:50 in Zürich
  const quay = (p: string) => `<Text xml:lang="de">${p}</Text>`;
  await page.route(/\/journey$/, (route) =>
    route.fulfill({
      contentType: 'application/xml',
      body:
        '<?xml version="1.0" encoding="utf-8"?><OJP xmlns:siri="http://www.siri.org.uk/siri" xmlns="http://www.vdv.de/ojp"><OJPResponse><siri:ServiceDelivery><OJPTripInfoDelivery><TripInfoResult>' +
        '<OnwardCall><siri:StopPointRef>ch:1:sloid:7492:0:94927</siri:StopPointRef><StopPointName>' +
        quay('Interlaken Ost') +
        `</StopPointName><PlannedQuay>${quay('2A')}</PlannedQuay><EstimatedQuay>${quay('3')}</EstimatedQuay>` +
        `<ServiceDeparture><TimetabledTime>${FIXTURE_DATE}T08:04:00Z</TimetabledTime></ServiceDeparture></OnwardCall>` +
        '</TripInfoResult></OJPTripInfoDelivery></siri:ServiceDelivery></OJPResponse></OJP>',
    }),
  );
  await planShared(page, encodeTour({ ...acceptanceTours(FIXTURE_DATE).T5!, name: 'T5' }));
  // Beside the station where you board (0.50.0), no longer on the train's row.
  const moved = page.locator('.trip-line .station .pl-at.moved').first();
  await expect(moved).toBeVisible();
  await expect(moved.locator('s')).toHaveText('Pl. 2A');
  await expect(moved.locator('b')).toHaveText('Pl. 3');
  await expect(moved.locator('.sr-only')).toHaveText('Changed: now Pl. 3, was Pl. 2A');
});

test('a delay is the timetable time and how late, never the expected time again', async ({
  page,
}) => {
  await page.clock.install({ time: new Date(`${FIXTURE_DATE}T07:50:00Z`) }); // 08:50 in Zürich
  await page.route(/\/journey$/, (route) =>
    route.fulfill({
      contentType: 'application/xml',
      body:
        '<?xml version="1.0" encoding="utf-8"?><OJP xmlns:siri="http://www.siri.org.uk/siri" xmlns="http://www.vdv.de/ojp"><OJPResponse><siri:ServiceDelivery><OJPTripInfoDelivery><TripInfoResult>' +
        '<OnwardCall><siri:StopPointRef>ch:1:sloid:7492:0:94927</siri:StopPointRef><StopPointName><Text xml:lang="de">Interlaken Ost</Text></StopPointName>' +
        `<ServiceDeparture><TimetabledTime>${FIXTURE_DATE}T08:04:00Z</TimetabledTime><EstimatedTime>${FIXTURE_DATE}T08:06:00Z</EstimatedTime></ServiceDeparture></OnwardCall>` +
        '</TripInfoResult></OJPTripInfoDelivery></siri:ServiceDelivery></OJPResponse></OJP>',
    }),
  );
  await planShared(page, encodeTour({ ...acceptanceTours(FIXTURE_DATE).T5!, name: 'T5' }));
  // Reported, 0.40.0: "17:56 +1" for a train planned at 17:55.
  const start = page.locator('.trip-line .station').first().locator('time').first();
  await expect(start).toHaveText(/^09:04 \+2/);
});

// At a station mid-trip (a stay), the rail is the way here down to its dot and ahead below it,
// as on a ride: the grey/red split sat at the top of the row (reported on Melide, 5 Nov 2026).
test('under way at a stay, the rail splits at the station’s dot', async ({ page }) => {
  await page.clock.install({ time: BEFORE });
  await planShared(page, encodeTour({ ...acceptanceTours(FIXTURE_DATE).T3!, name: 'T3' }));
  const here = page.locator('.trip-line.live > li.station.here:not(:first-child)');
  const [dep] = (await page.locator('.hero-times').innerText()).match(/\d\d:\d\d/g)!;
  await page.clock.fastForward(Date.parse(`${FIXTURE_DATE}T${dep}:00+01:00`) - BEFORE.getTime());
  for (let i = 0; i < 80 && !(await here.count()); i++) await page.clock.fastForward(5 * 60_000);
  await expect(here.first()).toBeVisible();
  const split = await here.first().evaluate((li) => {
    const rail = li.querySelector(':scope > .rail')!;
    const line = getComputedStyle(rail, '::before');
    const dot = (li.querySelector('.rail .dot') ?? rail).getBoundingClientRect();
    const top = rail.getBoundingClientRect().top + parseFloat(line.top);
    const stops = [...line.backgroundImage.matchAll(/(-?[\d.]+)px/g)].map((m) => Number(m[1]));
    return {
      image: line.backgroundImage,
      at: stops.find((x) => x > 0),
      dot: dot.top + dot.height / 2 - top,
    };
  });
  expect(split.image).toContain('linear-gradient');
  expect(split.at, split.image).toBeDefined();
  expect(Math.abs(split.at! - split.dot)).toBeLessThan(1.5);
});

// In a ride's stop list a delay stays beside its time, for a route station (a via row) as for
// any other stop: on via rows "+1" wrapped under the time (reported 5 Nov 2026).
test('a delay in a stop list stays on the time’s line, via rows included', async ({ page }) => {
  await page.clock.install({ time: BEFORE });
  await planShared(page, encodeTour({ ...acceptanceTours(FIXTURE_DATE).T1!, name: 'T1' }));
  for (const toggle of await page.locator('.trip-line .ride .mids-toggle').all())
    if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  await expect(page.locator('.trip-line .ride .mids li.via').first()).toBeVisible();
  const rows = await page.locator('.trip-line .ride .mids li:not(.here-mid)').evaluateAll((lis) =>
    lis.flatMap((li) => {
      const time = li.querySelector('time');
      if (!time) return [];
      const late = document.createElement('span');
      late.className = 'late';
      late.textContent = ' +12';
      time.append(late);
      const t = time.getBoundingClientRect();
      const n = (li.querySelector('.n') ??
        li.querySelector('.mid-name') ??
        li.querySelector('span:not(.late)'))!.getBoundingClientRect();
      return [
        {
          via: li.classList.contains('via'),
          oneLine: t.height < 24,
          beside: n.left >= t.right - 1,
        },
      ];
    }),
  );
  expect(rows.some((r) => r.via)).toBe(true);
  expect(rows.filter((r) => !r.oneLine || !r.beside)).toEqual([]);
});

// Put in after it left (0.49.0, reported: an already started trip could not be entered): today
// at 09:30, a trip from 09:00 is planned from 09:00 and is under way at once.
test('a trip already under way can be put in', async ({ page }) => {
  await page.clock.install({ time: new Date(`${FIXTURE_DATE}T08:30:00Z`) }); // 09:30 in Zurich
  await newTrip(page, 'Interlaken Ost');
  const time = page.getByLabel('Leave from (time)');
  await time.fill('09:00');
  await page.clock.runFor(1000);
  await expect(time).toHaveValue('09:00');
  await page.getByRole('button', { name: 'Add a station' }).click();
  await pick(page, 'Kleine Scheidegg');
  // Planned from 09:00, not from now: the 09:04 R62, already running (live on the line).
  await expect(page.locator('.trip-line.live')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('R62', { exact: true }).first()).toBeVisible();
  // Put in here, it stays open for changing: no switch to following under your hands.
  await expect(time).toBeVisible();
});

// A connection of what lies ahead, chosen like a station changed (0.68.0): the way ridden stays,
// and Undo takes it back. Before, picking the 11:34 on the 09:04 dropped the ride, for good.
test('under way, another connection is taken from where you are, undone', async ({ page }) => {
  await page.clock.install({ time: new Date(`${FIXTURE_DATE}T07:50:00Z`) });
  await planShared(page, encodeTour({ ...acceptanceTours(FIXTURE_DATE).T5!, name: 'T5' }));
  await page.clock.runFor('25:00'); // 09:15, on the R62 before Zweilütschinen
  await page.getByRole('button', { name: 'Change trip' }).click();
  const strip = page.getByRole('group', { name: 'Alternatives' });
  await strip.getByRole('button', { name: /^09:18/ }).click();
  const line = page.getByRole('list', { name: 'The trip', exact: true });
  await expect(line.locator('.station', { hasText: 'Grindelwald' }).first()).toBeVisible();
  // Still on the train you are on, from where you set off.
  await expect(line.locator('.ride.here')).toHaveCount(1);
  await expect(line.locator('.station').first()).toContainText('Interlaken Ost');
  await expect(line.locator('.station').first()).toContainText('09:04');
  await expect(strip.locator('[aria-pressed="true"]')).toHaveText(/^09:18/);
  await page.getByRole('button', { name: 'Undo last change' }).click();
  await expect(line.locator('.station', { hasText: 'Lauterbrunnen' }).first()).toBeVisible();
  await expect(line.locator('.station', { hasText: 'Grindelwald' })).toHaveCount(0);
  await expect(strip.locator('[aria-pressed="true"]')).toHaveText(/^09:17/);
});

// Reported 2 Jan 2027: another train taken, then the one planned tapped again, no longer among
// those found. It had lost its stations, and the trip crashed each time it was opened.
test('under way, back to the train first planned, not found any more', async ({ page }) => {
  await page.clock.install({ time: new Date(`${FIXTURE_DATE}T07:50:00Z`) });
  await planShared(page, encodeTour({ ...acceptanceTours(FIXTURE_DATE).T5!, name: 'T5' }));
  await page.clock.runFor('25:00');
  const line = page.getByRole('list', { name: 'The trip', exact: true });
  const end = await line.locator('.station').last().locator('.n').textContent();
  await page.route(/\/trip$/, async (route) => {
    const body = recordedFor('T5R', {
      from: 'Zweilütschinen',
      to: 'Kleine Scheidegg',
      time: `${FIXTURE_DATE}T09:16`,
    });
    const without = body.replace(/<TripResult>.*?<\/TripResult>/gs, (r) =>
      r.includes('<StartTime>' + FIXTURE_DATE + 'T08:17') ? '' : r,
    );
    expect(without).not.toBe(body);
    await route.fulfill({ contentType: 'application/xml', body: without });
  });
  await page.getByRole('button', { name: 'Change trip' }).click();
  const strip = page.getByRole('group', { name: 'Alternatives' });
  await strip.getByRole('button', { name: /^09:18/ }).click();
  await expect(strip.locator('[aria-pressed="true"]')).toHaveText(/^09:18/);
  await strip.getByRole('button', { name: /^09:17/ }).click();
  await expect(strip.locator('[aria-pressed="true"]')).toHaveText(/^09:17/);
  await expect(line.locator('.station').last()).toContainText(end!);
});

// The app takes you to be on a train once it has left; missed after all, one tap says so, and
// the next ones are offered from where it left you (0.68.0).
test('not on this train: the next ones from where it left', async ({ page }) => {
  await page.clock.install({ time: new Date(`${FIXTURE_DATE}T07:50:00Z`) });
  await planShared(page, encodeTour({ ...acceptanceTours(FIXTURE_DATE).T5!, name: 'T5' }));
  await page.clock.runFor('25:00');
  // The answer to the same question at 09:00: what has left by now is not offered.
  await page.route(/\/trip$/, (route) => {
    const q = JSON.parse(route.request().postData()!) as { origin: { name: string } };
    return q.origin.name === 'Interlaken Ost'
      ? route.fulfill({
          contentType: 'application/xml',
          body: recordedFor('T5', { from: 'Interlaken Ost', time: `${FIXTURE_DATE}T09:00` }),
        })
      : route.fallback();
  });
  await page.getByRole('button', { name: 'Change trip' }).click();
  await page.getByRole('button', { name: 'Not on this train?' }).click();
  await expect(page.locator('.when')).toContainText('Interlaken Ost');
  const strip = page.getByRole('group', { name: 'Alternatives' });
  await expect(strip.getByRole('button', { name: /^09:34/ })).toBeVisible();
  await expect(strip.getByRole('button', { name: /^(08|09:04)/ })).toHaveCount(0);
  await strip.getByRole('button', { name: /^09:34/ }).click();
  const line = page.getByRole('list', { name: 'The trip', exact: true });
  await expect(line.locator('.station').first()).toContainText('09:34');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.locator('.next')).toContainText('09:34');
  await expect(page.getByRole('button', { name: 'Undo last change' })).toBeVisible();
});

const tripInfo = (calls: string, cancelled = false) =>
  '<?xml version="1.0" encoding="utf-8"?><OJP xmlns:siri="http://www.siri.org.uk/siri" xmlns="http://www.vdv.de/ojp"><OJPResponse><siri:ServiceDelivery><OJPTripInfoDelivery><TripInfoResult>' +
  calls +
  (cancelled ? '<Service><Cancelled>true</Cancelled></Service>' : '') +
  '</TripInfoResult></OJPTripInfoDelivery></siri:ServiceDelivery></OJPResponse></OJP>';

test('a train cancelled: said in the card and on the list, with the way to another', async ({
  page,
}) => {
  await page.clock.install({ time: new Date(`${FIXTURE_DATE}T07:50:00Z`) });
  await page.route(/\/journey$/, (route) =>
    route.fulfill({ contentType: 'application/xml', body: tripInfo('', true) }),
  );
  await planShared(page, encodeTour({ ...acceptanceTours(FIXTURE_DATE).T5!, name: 'T5' }));
  const card = page.locator('.next');
  await expect(card).toContainText('R62 is cancelled');
  await expect(card.getByRole('button', { name: 'Change trip' })).toBeVisible();
  // Said once: no notice beside the card for the same train.
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.goto('./#/trips');
  await expect(page.locator('.card.live .sub')).toContainText('09:04 · R62 is cancelled');
});

// The list asks too (0.68.0: only the trip's screen did), and the last answer outlives a restart.
test('a delay is known on the list, and after a restart without the network', async ({ page }) => {
  await page.clock.install({ time: new Date(`${FIXTURE_DATE}T07:30:00Z`) }); // 08:30, not live yet
  let answer = true;
  await page.route(/\/journey$/, (route) =>
    answer
      ? route.fulfill({
          contentType: 'application/xml',
          body: tripInfo(
            '<OnwardCall><siri:StopPointRef>ch:1:sloid:7492:0:94927</siri:StopPointRef><StopPointName><Text xml:lang="de">Interlaken Ost</Text></StopPointName>' +
              `<ServiceDeparture><TimetabledTime>${FIXTURE_DATE}T08:04:00Z</TimetabledTime><EstimatedTime>${FIXTURE_DATE}T08:11:00Z</EstimatedTime></ServiceDeparture></OnwardCall>`,
          ),
        })
      : route.abort(),
  );
  await planShared(page, encodeTour({ ...acceptanceTours(FIXTURE_DATE).T5!, name: 'T5' }));
  await page.goto('./#/trips');
  await page.clock.runFor('16:00');
  const sub = page.locator('.card.live .sub');
  await expect(sub).toContainText('09:04 +7 · R62');
  answer = false;
  await page.reload();
  await expect(sub).toContainText('09:04 +7 · R62');
});

// Reported 2 Jan 2027: a TGV 89 min late kept without a word while trains went before it (0.72.0).
test('the next train very late: another is offered, taken on a tap, undone', async ({ page }) => {
  await page.clock.install({ time: new Date(`${FIXTURE_DATE}T07:50:00Z`) }); // 08:50 in Zürich
  const answer = recordAnswers(page);
  // What is asked once under way, from 09:04 on, is answered as the trip itself was.
  await page.route(/\/trip$/, (r) =>
    answer() ? r.fulfill({ contentType: 'application/xml', body: answer() }) : r.fallback(),
  );
  const call = (id: string, name: string, what: string, plan: string, est: string) =>
    `<OnwardCall><siri:StopPointRef>ch:1:sloid:${id}</siri:StopPointRef><StopPointName><Text xml:lang="de">${name}</Text></StopPointName>` +
    `<${what}><TimetabledTime>${FIXTURE_DATE}T${plan}:00Z</TimetabledTime><EstimatedTime>${FIXTURE_DATE}T${est}:00Z</EstimatedTime></${what}></OnwardCall>`;
  await page.route(/\/journey$/, (route) =>
    route.fulfill({
      contentType: 'application/xml',
      body: tripInfo(
        call('7492:0:94927', 'Interlaken Ost', 'ServiceDeparture', '08:04', '10:04') +
          call('7384:0:326658', 'Lauterbrunnen', 'ServiceArrival', '08:26', '10:26'),
      ),
    }),
  );
  await planShared(page, encodeTour({ ...acceptanceTours(FIXTURE_DATE).T5!, name: 'T5' }));
  const offer = page.locator('.notice', { hasText: 'in Kleine Scheidegg at' });
  await expect(offer).toContainText(
    'R62 at 09:34 from Interlaken Ost: in Kleine Scheidegg at 10:38',
  );
  await page.screenshot({ path: 'test-results/sooner.png' });
  await expect(page.getByRole('alert')).toHaveText('Connection in Lauterbrunnen will be missed');
  await offer.getByRole('button', { name: 'Take it' }).click();
  await expect(offer).toHaveCount(0);
  await expect(page.locator('.trip-line .station').first()).not.toContainText('09:04');
  await page.getByRole('button', { name: 'Undo last change' }).click();
  await expect(offer).toBeVisible();
  // Changing: the strip says both how late it leaves and how late it is there, or offers others.
  await page.getByRole('button', { name: 'Change trip' }).click();
  await expect(offer).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Alternatives' })).toBeVisible();
});
