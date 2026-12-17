import { defineConfig } from 'vitest/config';

// BASE_PATH lets the demo live under a sub-path, e.g. GitHub Pages: BASE_PATH=/quiz-proctor-vision/
export default defineConfig({
  base: process.env.BASE_PATH ?? '/',
  test: { environment: 'node', include: ['test/**/*.test.ts'] },
});
