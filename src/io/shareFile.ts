// A file handed over: the system's share sheet in the Android app (a WebView downloads nothing),
// a download in the browser.
import { isNative } from '../native';

/** Closing the share sheet is no failure. */
export const closedShare = (e: unknown) =>
  (e instanceof DOMException && e.name === 'AbortError') ||
  /cancel/i.test(e instanceof Error ? e.message : String(e));

export async function shareFile(name: string, type: string, text: string): Promise<void> {
  if (isNative) {
    const [{ Filesystem, Directory, Encoding }, { Share }] = await Promise.all([
      import('@capacitor/filesystem'),
      import('@capacitor/share'),
    ]);
    const { uri } = await Filesystem.writeFile({
      path: name,
      data: text,
      directory: Directory.Cache,
      encoding: Encoding.UTF8,
    });
    try {
      await Share.share({ title: name, files: [uri] });
    } catch (e) {
      if (!closedShare(e)) throw e;
    }
    return;
  }
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
