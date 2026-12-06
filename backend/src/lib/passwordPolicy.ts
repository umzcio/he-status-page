// Password rules shared by the user API, the seed script and login.

export const MIN_PASSWORD_LENGTH = 12;

// Placeholders that have shipped in docs or examples. They are never accepted
// as a password, a login presenting one is refused, and any stored hash that
// verifies against one is cleared at startup (lib/placeholderScrub.ts).
export const PLACEHOLDER_PASSWORDS = ['changeme', 'change-me', 'change-me-in-production', 'password', 'admin'];
const KNOWN_PLACEHOLDERS = new Set(PLACEHOLDER_PASSWORDS);

// bcrypt stops at a NUL byte and repeats the key to fill 72 bytes, so inputs
// such as "changeme\0anything" hash exactly like "changeme". Passwords with NUL
// or other control characters are refused everywhere.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

export function hasControlCharacters(password: unknown): boolean {
  return typeof password === 'string' && CONTROL_CHARACTERS.test(password);
}

export function isKnownPlaceholderPassword(password: unknown): boolean {
  return typeof password === 'string' && KNOWN_PLACEHOLDERS.has(password.trim().toLowerCase());
}

/** Returns a reason the password is unacceptable, or null if it is fine. */
export function passwordProblem(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  }
  if (hasControlCharacters(password)) {
    return 'Password must not contain control characters';
  }
  if (isKnownPlaceholderPassword(password)) {
    return 'Password is a well-known placeholder; choose another';
  }
  return null;
}
