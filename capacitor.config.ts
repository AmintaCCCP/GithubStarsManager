import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.githubstarsmanager.mobile',
  appName: 'GitHub Stars Manager',
  webDir: 'dist',
  android: {
    minWebViewVersion: 111,
  },
  plugins: {
    SystemBars: {
      insetsHandling: 'native',
      initialViewportFitValueHint: 'contain',
    },
  },
  server: {
    errorPath: 'android-webview-error.html',
  },
};

export default config;
