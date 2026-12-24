import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import path from 'node:path';

export default defineConfig(({ mode }) => {
  const isRelease = mode === 'release';
  return {
    root: path.resolve(__dirname, 'src/ui'),
    plugins: [react(), viteSingleFile()],
    define: {
      __RELEASE__: JSON.stringify(isRelease),
    },
    esbuild: isRelease
      ? { pure: ['console.log', 'console.info', 'console.debug'] }
      : undefined,
    build: {
      outDir: path.resolve(__dirname, 'dist'),
      emptyOutDir: false,
      target: 'es2020',
      assetsInlineLimit: 100_000_000,
      rollupOptions: {
        input: path.resolve(__dirname, 'src/ui/index.html'),
        output: {
          entryFileNames: 'ui.js',
        },
      },
    },
  };
});
