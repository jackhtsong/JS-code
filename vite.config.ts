import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('@xterm/')) return 'vendor-xterm';
          if (
            id.includes('@codemirror/lang-javascript') ||
            id.includes('@codemirror/lang-html') ||
            id.includes('@codemirror/lang-css') ||
            id.includes('@codemirror/lang-json') ||
            id.includes('@codemirror/lang-markdown') ||
            id.includes('@codemirror/lang-yaml') ||
            id.includes('@lezer/javascript') ||
            id.includes('@lezer/html') ||
            id.includes('@lezer/css') ||
            id.includes('@lezer/json') ||
            id.includes('@lezer/markdown') ||
            id.includes('@lezer/yaml')
          ) {
            return 'vendor-lang-web';
          }
          if (
            id.includes('@codemirror/lang-') ||
            id.includes('@lezer/python') ||
            id.includes('@lezer/rust') ||
            id.includes('@lezer/go') ||
            id.includes('@lezer/cpp')
          ) {
            return 'vendor-lang-sys';
          }
          if (
            id.includes('@codemirror/') ||
            id.includes('/codemirror/') ||
            id.includes('@lezer/')
          ) {
            return 'vendor-codemirror';
          }
          if (id.includes('lucide-react')) return 'vendor-icons';
          // Before the React rule, which `@xyflow/react/` also matches.
          if (/node_modules\/(@xyflow|@dagrejs|d3-|zustand|classcat|use-sync-external-store)/.test(id)) {
            return 'vendor-graph';
          }
          if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/scheduler/')) {
            return 'vendor-react';
          }
          return 'vendor-misc';
        },
      },
    },
  },
});
