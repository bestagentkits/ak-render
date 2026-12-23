import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    reporters: ['default'],
    // Only stops a hung test: hosted Windows runners can take several times
    // longer than Linux. A test that guards speed states its own limit.
    testTimeout: 30_000,
  },
});
