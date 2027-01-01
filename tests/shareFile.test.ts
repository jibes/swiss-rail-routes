// What leaves the app on Android (0.68.1): through the system's share sheet, as a WebView has no
// downloads and no `navigator.share`. And a link pasted, found in its message.
import { afterEach, expect, it, vi } from 'vitest';
import { sharedHash } from '../src/ui/share';

const share = vi.fn(async (_: unknown) => ({}));
const writeFile = vi.fn(async (o: { path: string }) => ({ uri: `file:///cache/${o.path}` }));

afterEach(() => {
  for (const m of ['@capacitor/share', '@capacitor/filesystem', '../src/native']) vi.doUnmock(m);
  vi.unstubAllGlobals();
});

async function native() {
  vi.resetModules();
  vi.doMock('@capacitor/share', () => ({ Share: { share } }));
  vi.doMock('@capacitor/filesystem', () => ({
    Filesystem: { writeFile },
    Directory: { Cache: 'CACHE' },
    Encoding: { UTF8: 'utf8' },
  }));
  vi.doMock('../src/native', () => ({ isNative: true, publicUrl: () => 'https://x.ch/' }));
  return { ...(await import('../src/io/shareFile')), ...(await import('../src/ui/share')) };
}

it('the calendar file and the link go to the share sheet', async () => {
  const { shareFile, shareLink } = await native();
  await shareFile('T-2026-11-07.ics', 'text/calendar', 'BEGIN:VCALENDAR');
  expect(writeFile.mock.calls[0]![0]).toMatchObject({ path: 'T-2026-11-07.ics' });
  expect(share).toHaveBeenLastCalledWith({
    title: 'T-2026-11-07.ics',
    files: ['file:///cache/T-2026-11-07.ics'],
  });
  expect(await shareLink('#/s/abc', 'T')).toBe('shared');
  expect(share).toHaveBeenLastCalledWith({ title: 'T', url: 'https://x.ch/#/s/abc' });
});

it('the share sheet closed: nothing copied; not there: the link copied', async () => {
  const { shareLink } = await native();
  const writeText = vi.fn(async () => undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  share.mockRejectedValueOnce(new Error('Share canceled'));
  expect(await shareLink('#/s/abc', 'T')).toBe('cancelled');
  expect(writeText).not.toHaveBeenCalled();
  share.mockRejectedValueOnce(new Error('not available'));
  expect(await shareLink('#/s/abc', 'T')).toBe('copied');
});

it('a shared link in a pasted message; the sync code is none', () => {
  expect(sharedHash('Look: https://jibes.github.io/swiss-rail-routes/#/s/1aB_-x see you')).toBe(
    '/s/1aB_-x',
  );
  expect(sharedHash('#/r/8507000~8505000?d=2026-11-07')).toBe('/r/8507000~8505000?d=2026-11-07');
  expect(sharedHash('https://x.ch/#/sync/abc')).toBeUndefined();
  expect(sharedHash('Bern')).toBeUndefined();
});
