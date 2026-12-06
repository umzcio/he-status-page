import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// backend/src/lib/config.ts validates JWT_SECRET at module-import time (fail-fast).
// Because the validation runs on import, we must reset the module registry and
// re-import dynamically for each scenario so the top-level check re-executes
// against the process.env we've set up for that test.
//
// config.ts also calls dotenv.config() against the repo-root .env. There is no
// .env file in this repo (only .env.example), so dotenv silently no-ops and
// never overwrites the process.env values set below — confirmed by inspecting
// the repo root and by these tests passing deterministically.

describe('backend/src/lib/config', () => {
  const ORIGINAL_ENV = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...ORIGINAL_ENV };
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it('throws when JWT_SECRET is missing', async () => {
    delete process.env.JWT_SECRET;
    await expect(import('../lib/config')).rejects.toThrow(/JWT_SECRET is unusable: it is not set/);
  });

  it('refuses values published in the example config, docs or tests', async () => {
    // The old .env.example value and the old test-suite value.
    for (const published of ['your-secret-key-change-in-production', 'a-valid-secret-that-is-long-enough']) {
      vi.resetModules();
      process.env.JWT_SECRET = published;
      await expect(import('../lib/config')).rejects.toThrow(/published example value/);
    }
  });

  it('refuses short or repetitive values', async () => {
    process.env.JWT_SECRET = 'short-secret';
    await expect(import('../lib/config')).rejects.toThrow(/shorter than 32/);
    vi.resetModules();
    process.env.JWT_SECRET = 'ab'.repeat(32);
    await expect(import('../lib/config')).rejects.toThrow(/too repetitive/);
  });

  it('exports JWT_SECRET for a random value', async () => {
    process.env.JWT_SECRET = process.env.TEST_JWT_SECRET!;
    const { JWT_SECRET } = await import('../lib/config');
    expect(JWT_SECRET).toBe(process.env.TEST_JWT_SECRET);
  });

  it('defaults JWT_EXPIRES_IN to 7d when unset', async () => {
    process.env.JWT_SECRET = process.env.TEST_JWT_SECRET!;
    delete process.env.JWT_EXPIRES_IN;
    const { JWT_EXPIRES_IN } = await import('../lib/config');
    expect(JWT_EXPIRES_IN).toBe('7d');
  });

  it('honors a custom JWT_EXPIRES_IN when set', async () => {
    process.env.JWT_SECRET = process.env.TEST_JWT_SECRET!;
    process.env.JWT_EXPIRES_IN = '1h';
    const { JWT_EXPIRES_IN } = await import('../lib/config');
    expect(JWT_EXPIRES_IN).toBe('1h');
  });
});
