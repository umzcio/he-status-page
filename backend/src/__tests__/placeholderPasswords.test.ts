import { describe, it, expect, beforeEach, vi } from 'vitest';
import bcrypt from 'bcrypt';

const query = vi.fn();
const clientQuery = vi.fn();
vi.mock('../db/connection', () => {
  const pool = {
    query: (...a: unknown[]) => query(...a),
    connect: async () => ({ query: (...a: unknown[]) => clientQuery(...a), release: () => undefined }),
  };
  return { __esModule: true, default: pool, pool };
});

describe('bcrypt-equivalent placeholder inputs', () => {
  it('are what this guards against: bcrypt cycles the key with its NUL, so a repeated form matches', async () => {
    const hash = bcrypt.hashSync('changeme', 4);
    expect(await bcrypt.compare('changeme\u0000'.repeat(8), hash)).toBe(true);
  });

  it('are refused by the password policy (create, reset, seed)', async () => {
    const { passwordProblem } = await import('../lib/passwordPolicy');
    expect(passwordProblem('changeme\u0000padding-to-12-chars')).toMatch(/control characters/);
    expect(passwordProblem('a-long\tunique-passphrase')).toMatch(/control characters/);
    expect(passwordProblem('a-long-unique-passphrase')).toBeNull();
  });
});

describe('clearPlaceholderPasswords', () => {
  beforeEach(() => {
    vi.resetModules();
    query.mockReset();
    clientQuery.mockReset();
    clientQuery.mockResolvedValue({ rows: [] });
  });

  it('clears hashes that verify against a placeholder, logs it, and runs once', async () => {
    const legacy = bcrypt.hashSync('changeme', 4);
    const strong = bcrypt.hashSync('a-long-unique-passphrase', 4);
    query.mockImplementation(async (sql: string) => {
      if (/FROM maintenance_tasks/.test(sql)) return { rows: [] };
      if (/FROM users WHERE hashed_password IS NOT NULL/.test(sql)) {
        return { rows: [{ id: 'u1', email: 'old@example.edu', hashed_password: legacy }, { id: 'u2', email: 'ok@example.edu', hashed_password: strong }] };
      }
      return { rows: [] };
    });
    const { clearPlaceholderPasswords } = await import('../lib/placeholderScrub');
    expect(await clearPlaceholderPasswords()).toBe(1);

    const updates = clientQuery.mock.calls.filter((c) => /UPDATE users SET hashed_password = NULL/.test(c[0]));
    expect(updates.map((c) => c[1][0])).toEqual(['u1']);
    expect(clientQuery.mock.calls.some((c) => /INSERT INTO admin_logs/.test(c[0]) && /password_placeholder_cleared/.test(String(c[1])))).toBe(true);
    expect(query.mock.calls.some((c) => /INSERT INTO maintenance_tasks/.test(c[0]))).toBe(true);
  });

  it('does nothing once the task has completed', async () => {
    query.mockImplementation(async (sql: string) => (/FROM maintenance_tasks/.test(sql) ? { rows: [{ 1: 1 }] } : { rows: [] }));
    const { clearPlaceholderPasswords } = await import('../lib/placeholderScrub');
    expect(await clearPlaceholderPasswords()).toBe(0);
    expect(query.mock.calls.some((c) => /FROM users/.test(c[0]))).toBe(false);
  });
});
