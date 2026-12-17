import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    testTimeout: 10 * 60 * 1000,
    hookTimeout: 10 * 60 * 1000,
    // one RPC, keep the request rate low
    fileParallelism: false,
  },
});
