import { defineConfig } from 'vitest/config';

const webstorageExecArgv: string[] = process.allowedNodeEnvironmentFlags.has(
  '--no-experimental-webstorage',
)
  ? ['--no-experimental-webstorage']
  : process.allowedNodeEnvironmentFlags.has('--no-webstorage')
    ? ['--no-webstorage']
    : [];

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 20_000,
    execArgv: webstorageExecArgv,
  },
});
