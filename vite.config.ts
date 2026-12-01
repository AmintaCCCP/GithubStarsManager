import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import legacy from '@vitejs/plugin-legacy';

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [
    react(),
    mode !== 'android' && legacy({
      targets: ['defaults', 'not IE 11', 'Chrome >= 60', 'Firefox >= 60', 'Safari >= 12', 'Edge >= 79'],
      additionalLegacyPolyfills: ['regenerator-runtime/runtime'],
      modernPolyfills: true,
    }),
  ],
  optimizeDeps: {
    include: ['lucide-react'],
  },
  build: {
    target: mode === 'android' ? 'chrome111' : undefined,
    // Warn before the 3,000 KiB hard budget enforced by check:bundle-size.
    chunkSizeWarningLimit: 2900,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react-dom') || id.includes('node_modules/react/')) {
            return 'react-vendor';
          }
          if (id.includes('node_modules/lucide-react')) {
            return 'ui-vendor';
          }
        },
      },
    },
  },
}));
