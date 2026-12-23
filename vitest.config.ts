import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    reporters: ['default'],
    // Only stops a hung test. Hosted Windows runners take several times longer
    // than Linux for the same file work; speed is asserted by counting it.
    testTimeout: 30_000,
  },
});
