import { closedShare } from '../io/shareFile';
import { isNative, publicUrl } from '../native';

/** The system share sheet where there is one, else the clipboard. */
export async function shareLink(
  hash: string,
  title: string,
): Promise<'shared' | 'copied' | 'cancelled'> {
  const url = `${publicUrl()}${hash}`;
  // Android's WebView has no `navigator.share` (0.68.1: the link was only copied there).
  const share = isNative
    ? (await import('@capacitor/share')).Share
    : 'share' in navigator
      ? navigator
      : undefined;
  if (share) {
    try {
      await share.share({ title, url });
      return 'shared';
    } catch (e) {
      // Closed by the user: nothing happens. Refused (no permission, unsupported): copy.
      if (closedShare(e)) return 'cancelled';
    }
  }
  await navigator.clipboard.writeText(url);
  return 'copied';
}

/** A trip's or route's link in a text pasted (a message, a whole address): its `#…`, else none. */
export const sharedHash = (text: string): string | undefined =>
  /#(\/(?:s|j|r|t|tour)\/\S+)/.exec(text)?.[1];
