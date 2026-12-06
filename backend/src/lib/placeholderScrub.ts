import bcrypt from 'bcrypt';
import pool from '../db/connection';
import logger from './logger';
import { PLACEHOLDER_PASSWORDS } from './passwordPolicy';

const TASK = 'clear_placeholder_passwords';

/**
 * Clear every stored password hash that verifies against a published
 * placeholder (older versions seeded the first admin with "changeme"). Checking
 * the hash, not the typed string, catches every input bcrypt treats as equal.
 * Affected accounts become SSO-only until a super_admin sets a new password;
 * their sessions end and each change is written to the audit log. Runs once.
 */
export async function clearPlaceholderPasswords(): Promise<number> {
  const done = await pool.query('SELECT 1 FROM maintenance_tasks WHERE name = $1', [TASK]);
  if (done.rows.length > 0) return 0;

  const users = await pool.query('SELECT id, email, hashed_password FROM users WHERE hashed_password IS NOT NULL');
  let cleared = 0;
  for (const user of users.rows) {
    let matches = false;
    for (const placeholder of PLACEHOLDER_PASSWORDS) {
      if (await bcrypt.compare(placeholder, user.hashed_password)) {
        matches = true;
        break;
      }
    }
    if (!matches) continue;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'UPDATE users SET hashed_password = NULL, token_version = token_version + 1 WHERE id = $1',
        [user.id]
      );
      await client.query(
        'INSERT INTO admin_logs (user_id, action, details) VALUES (NULL, $1, $2)',
        ['password_placeholder_cleared', JSON.stringify({ targetUserId: user.id, email: user.email })]
      );
      await client.query('COMMIT');
      cleared++;
      logger.warn(
        { email: user.email },
        'Cleared a password that matched a published placeholder; the account is SSO-only until a super_admin sets a new password'
      );
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  await pool.query('INSERT INTO maintenance_tasks (name) VALUES ($1) ON CONFLICT DO NOTHING', [TASK]);
  return cleared;
}
