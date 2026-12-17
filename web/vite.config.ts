import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// BASE_PATH lets the examples live under a sub-path, e.g. GitHub Pages: BASE_PATH=/quiz-proctor-vision/
export default defineConfig({
  base: process.env.BASE_PATH ?? '/',
  build: {
    rollupOptions: {
      input: {
        examples: resolve(import.meta.dirname, 'index.html'),
        quiz: resolve(import.meta.dirname, 'quiz.html'),
        detection: resolve(import.meta.dirname, 'detection.html'),
      },
    },
  },
  test: { environment: 'node', include: ['test/**/*.test.ts'] },
});
