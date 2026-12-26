import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    testTimeout: 30000,
    hookTimeout: 30000,
    fileParallelism: false,
    include: ['tests/**/*.test.ts'],
    env: {
      NODE_ENV: 'test',
      JWT_SECRET: 'test-jwt-secret-key-at-least-32-characters-long',
      SIMULATION_ENABLED: 'false',
      GEMINI_API_KEY: '',
      GEMINI_COMMENTARY_ENABLED: 'true',
      CRICKET_API_KEY: '',
      CHAT_RATE_LIMIT_MAX: '5',
      CHAT_RATE_LIMIT_WINDOW_MS: '10000'
    }
  }
});
