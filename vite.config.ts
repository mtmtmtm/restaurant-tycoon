/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    // three.js is one ~540 kB vendor chunk on its own (cached apart from app code).
    chunkSizeWarningLimit: 600,
    rolldownOptions: {
      output: {
        // Keep three.js and React in their own long-cached chunks.
        codeSplitting: {
          groups: [
            { name: 'three', test: /node_modules[\/]three[\/]/ },
            { name: 'react', test: /node_modules[\/](react|react-dom|scheduler)[\/]/ },
          ],
        },
      },
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Full-day sims sit near 5s and trip the default when workers share a machine.
    testTimeout: 20_000,
  },
});
