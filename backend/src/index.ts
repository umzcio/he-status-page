// Import config first: it loads .env and validates required secrets (e.g.
// JWT_SECRET), throwing a clear error at startup if they are missing/weak.
import './lib/config';
import dotenv from 'dotenv';
import path from 'path';
import type { Server } from 'http';
import app from './app';
import { startNotificationProcessor, stopNotificationProcessor } from './lib/notifications';
import { clearPlaceholderPasswords } from './lib/placeholderScrub';
import logger from './lib/logger';

dotenv.config({ path: path.join(__dirname, '../../.env') });

const PORT = process.env.PORT || 3000;

// Bind to loopback by default so only a same-host reverse proxy can reach the
// API. Containers and split-host deployments set HOST=0.0.0.0 explicitly.
const HOST = process.env.HOST || '127.0.0.1';

let server: Server | undefined;

// Clear any password hash matching a published placeholder before accepting
// requests (a one-time step; see lib/placeholderScrub.ts). If it can't run,
// refuse to start rather than serve logins with a known password in place.
clearPlaceholderPasswords()
  .then(() => {
    server = app.listen(Number(PORT), HOST, () => {
      logger.info({ host: HOST, port: PORT, env: process.env.NODE_ENV, frontendUrl: process.env.FRONTEND_URL }, 'HE Status API started');

      // Start notification queue processor
      startNotificationProcessor();
    });
  })
  .catch((err) => {
    logger.fatal({ err }, 'Startup check of stored passwords failed (have the database migrations run?)');
    process.exit(1);
  });

// Graceful shutdown
function shutdown(signal: string) {
  logger.info({ signal }, 'Shutting down gracefully');

  // Stop the notification queue processor so no new work is picked up mid-shutdown.
  stopNotificationProcessor();

  if (!server) process.exit(0);
  server.close(async () => {
    logger.info('HTTP server closed');
    try {
      const { pool } = await import('./db/connection');
      await pool.end();
      logger.info('Database pool closed');
    } catch (err) {
      logger.error({ err }, 'Error closing database pool');
    }
    process.exit(0);
  });

  // Force exit after 10s if graceful shutdown stalls
  setTimeout(() => {
    logger.fatal('Graceful shutdown timed out, forcing exit');
    process.exit(1);
  }, 10000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
