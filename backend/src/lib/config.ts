import path from 'path';
import dotenv from 'dotenv';
import type { SignOptions } from 'jsonwebtoken';

// Load environment variables from the repo-root .env as early as possible.
// This module is imported (transitively) before index.ts runs its own
// dotenv.config(), so we load here to guarantee env vars are present before
// the required-secret validation below executes. dotenv does not override
// variables already set in the process environment.
dotenv.config({ path: path.join(__dirname, '../../../.env') });

// Centralized runtime configuration with fail-fast validation.
// Reading this module validates required secrets at startup and throws a
// clear error if they are missing/weak — regardless of NODE_ENV.

// Values that have been published in this repository's examples, docs or
// tests. Anyone can sign session tokens with them, so they are never accepted.
const PUBLISHED_SECRETS = new Set([
  'your-secret-key-change-in-production',
  'a-valid-secret-that-is-long-enough',
  'changeme',
  'change-me',
  'secret',
]);

export const MIN_JWT_SECRET_LENGTH = 32;
const MIN_DISTINCT_CHARACTERS = 10;

/** Returns why `secret` is unusable as the session signing key, or null. */
export function jwtSecretProblem(secret: string | undefined): string | null {
  if (!secret) return 'it is not set';
  if (PUBLISHED_SECRETS.has(secret.trim().toLowerCase())) return 'it is a published example value';
  if (secret.length < MIN_JWT_SECRET_LENGTH) return `it is shorter than ${MIN_JWT_SECRET_LENGTH} characters`;
  if (new Set(secret).size < MIN_DISTINCT_CHARACTERS) return 'it is too repetitive to be random';
  return null;
}

function loadJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  const problem = jwtSecretProblem(secret);
  if (problem) {
    throw new Error(
      `JWT_SECRET is unusable: ${problem}. Generate one with \`openssl rand -hex 32\` ` +
        'and set it in .env. Refusing to start: anyone who knows the key can forge admin sessions.'
    );
  }
  return secret as string;
}

// Signing secret for admin/session JWTs. Evaluated (and validated) at import time.
export const JWT_SECRET: string = loadJwtSecret();

// JWT lifetime. Documented via JWT_EXPIRES_IN; defaults to 7 days.
export const JWT_EXPIRES_IN: SignOptions['expiresIn'] =
  (process.env.JWT_EXPIRES_IN || '7d') as SignOptions['expiresIn'];
