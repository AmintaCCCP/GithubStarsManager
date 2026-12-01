import { AppLauncher } from '@capacitor/app-launcher';
import { isAndroidApp } from './appPlatform';

export function openExternalUrl(url: string): void {
  if (!isAndroidApp()) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }

  let parsed: URL;
  try {
    parsed = new URL(url, window.location.href);
  } catch {
    return;
  }
  if (!['https:', 'http:'].includes(parsed.protocol)) return;

  // Capacitor handles external navigation outside the app WebView.
  const fallback = () => window.location.assign(parsed.href);
  void AppLauncher.openUrl({ url: parsed.href }).then(({ completed }) => {
    if (!completed) fallback();
  }, fallback);
}
