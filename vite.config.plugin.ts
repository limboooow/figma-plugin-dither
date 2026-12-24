import { defineConfig } from 'vite';
import path from 'node:path';

export default defineConfig(({ mode }) => {
  const isRelease = mode === 'release';
  return {
    define: {
      __RELEASE__: JSON.stringify(isRelease),
    },
    esbuild: isRelease
      ? { pure: ['console.log', 'console.info', 'console.debug'] }
      : undefined,
    build: {
      outDir: path.resolve(__dirname, 'dist'),
      emptyOutDir: false,
      target: 'es2017',
      lib: {
        entry: path.resolve(__dirname, 'src/plugin/main.ts'),
        name: 'DitherVectorPlugin',
        formats: ['iife'],
        fileName: () => 'code.js',
      },
      rollupOptions: {
        output: {
          extend: true,
        },
      },
    },
  };
});
