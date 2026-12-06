// Import config first: it loads .env and validates required secrets (e.g.
// JWT_SECRET), throwing a clear error at startup if they are missing/weak.
import './lib/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import dotenv from 'dotenv';
import path from 'path';
import servicesRoutes from './routes/services';
import adminRoutes from './routes/admin';
import oidcRoutes from './routes/oidc';
import samlRoutes from './routes/saml';
import subscriptionRoutes from './routes/subscriptions';
import categoriesRoutes from './routes/categories';
import adminServicesRoutes from './routes/adminServices';
import usersRoutes from './routes/users';
import notificationsRoutes from './routes/notifications';
import apiKeysRoutes from './routes/apiKeys';
import webhooksRoutes from './routes/webhooks';
import healthRouter from './routes/health';
import incidentsRoutes from './routes/incidents';
import adminIncidentsRoutes from './routes/adminIncidents';
import adminMaintenanceRoutes from './routes/adminMaintenance';
import { startNotificationProcessor, stopNotificationProcessor } from './lib/notifications';
import { PgRateLimitStore } from './lib/pgRateLimitStore';
import { resolveTrustProxy } from './lib/trustProxy';
import { accountClientLimiter } from './lib/loginThrottle';
import { clientKey } from './lib/clientKey';
import { requireFirstPartyJson, allowCrossSiteNavigationOnly } from './lib/requestOrigin';
import logger from './lib/logger';
import { clearPlaceholderPasswords } from './lib/placeholderScrub';
import type { Server } from 'http';

dotenv.config({ path: path.join(__dirname, '../../.env') });

// JWT_SECRET is required and validated at import time by ./lib/config
// (imported at the top of this file), which throws a clear startup error if
// the secret is missing or shorter than 16 characters — in every environment.

const app = express();
const PORT = process.env.PORT || 3000;

// Trust proxy: only peers at these addresses may set X-Forwarded-For, so
// req.ip (rate limiting, logging) can't be forged by a direct client. See
// lib/trustProxy.ts.
const trustProxy = resolveTrustProxy();
trustProxy.warnings.forEach((w) => logger.warn(w));
app.set('trust proxy', trustProxy.value);

if (process.env.PASSWORD_LOGIN_ENABLED === 'true' && !process.env.TURNSTILE_SECRET_KEY) {
  logger.warn(
    'Password login is enabled without Turnstile: once an account\'s password-check budget is spent ' +
      '(e.g. by an attacker), its owner can only sign in by SSO until the window resets. ' +
      'Set TURNSTILE_SECRET_KEY to let owners through with a CAPTCHA.'
  );
}

if (process.env.SMTP_HOST && !process.env.TURNSTILE_SECRET_KEY && process.env.NODE_ENV === 'production') {
  logger.warn(
    'Email subscriptions are open without Turnstile. Abuse is bounded only by the per-client, ' +
      'per-recipient (1/hour) and site-wide (VERIFICATION_MAIL_PER_HOUR) verification mail limits. ' +
      'Set TURNSTILE_SECRET_KEY to require a CAPTCHA.'
  );
}

// Bind to loopback by default so only a same-host reverse proxy can reach the
// API. Containers and split-host deployments set HOST=0.0.0.0 explicitly.
const HOST = process.env.HOST || '127.0.0.1';

// Rate limiters (PostgreSQL-backed store persists across restarts). Keyed by
// clientKey(), which groups an IPv6 client's /64 into one bucket.
// publicLimiter can be disabled when a load balancer/upstream proxy already
// rate limits these endpoints, to avoid redundant limiting.
const publicLimiterEnabled = process.env.RATE_LIMIT_PUBLIC_ENABLED !== 'false';
const publicLimiter: express.RequestHandler = publicLimiterEnabled
  ? rateLimit({
      windowMs: 1 * 60 * 1000, // 1 minute
      max: 60,
      standardHeaders: true,
      legacyHeaders: false,
      keyGenerator: (req) => clientKey(req.ip),
      message: { error: 'Too many requests, please try again later' },
      store: new PgRateLimitStore('public'),
    })
  : (_req, _res, next) => next();

// Password login.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => clientKey(req.ip),
  message: { error: 'Too many login attempts, please try again later' },
  store: new PgRateLimitStore('auth'),
});

// One-time code exchange: only failed exchanges count, so a genuine sign-in
// is never refused because of other requests from the same address.
const exchangeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => clientKey(req.ip),
  message: { error: 'Too many sign-in attempts, please try again later' },
  store: new PgRateLimitStore('exchange'),
});

// SSO redirects, callbacks and metadata. They only start or finish a flow at
// the IdP, so the budget is generous and separate from the others.
const ssoLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => clientKey(req.ip),
  message: { error: 'Too many sign-in attempts, please try again later' },
  store: new PgRateLimitStore('sso'),
});

const subscriptionLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => clientKey(req.ip),
  message: { error: 'Too many subscription attempts, please try again later' },
  store: new PgRateLimitStore('sub'),
});

// Allowed origins for CORS and CSP frame-ancestors. Derived from FRONTEND_URL
// and PUBLIC_URL env vars (each supports a comma-separated list). Localhost
// defaults are included only outside production. No hardcoded hostnames.
const defaultOrigins =
  process.env.NODE_ENV !== 'production' ? ['http://localhost:3001', 'http://localhost:5173'] : [];
const configuredOrigins = [process.env.FRONTEND_URL, process.env.PUBLIC_URL]
  .filter((v): v is string => !!v)
  .flatMap((v) => v.split(','))
  .map((v) => v.trim())
  .filter(Boolean);
const allowedOrigins = Array.from(new Set([...defaultOrigins, ...configuredOrigins]));

// Middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      ...helmet.contentSecurityPolicy.getDefaultDirectives(),
      'frame-ancestors': ["'self'", ...allowedOrigins],
    },
  },
}));
app.use(cors({
  origin: allowedOrigins,
  credentials: true
}));
app.use(morgan('dev'));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
// Parse cookies before any route so authMiddleware can read the session cookie.
app.use(cookieParser());

// Health routes (/ = liveness probe, /detailed = admin-protected system health)
app.use('/health', healthRouter);

// Routes with rate limiting
app.use('/api/services', publicLimiter, servicesRoutes);
app.use('/api/incidents', publicLimiter, incidentsRoutes);
app.use('/api/admin/incidents', adminIncidentsRoutes);
app.use('/api/admin/maintenance', adminMaintenanceRoutes);
// Cross-site checks run before the limiters, so requests other sites trigger
// never spend a visitor's budget (lib/requestOrigin.ts).
app.use('/api/admin/login', requireFirstPartyJson, authLimiter, accountClientLimiter);
app.use('/api/admin/cas', allowCrossSiteNavigationOnly, ssoLimiter);
app.use('/api/admin/oidc', allowCrossSiteNavigationOnly, ssoLimiter);
app.use('/api/admin/saml', allowCrossSiteNavigationOnly, ssoLimiter);
app.use('/api/admin/auth/exchange', requireFirstPartyJson, exchangeLimiter);
app.use('/api/admin/oidc', oidcRoutes);
app.use('/api/admin/saml', samlRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/admin/categories', categoriesRoutes);
app.use('/api/admin/services', adminServicesRoutes);
app.use('/api/admin/users', usersRoutes);
app.use('/api/admin/notifications', notificationsRoutes);
app.use('/api/admin/api-keys', apiKeysRoutes);
app.use('/api/admin/webhooks', webhooksRoutes);
// Subscribing is first-party JSON only. The verify/unsubscribe links are GETs
// opened from email, so only the POST is restricted.
app.use('/api/subscriptions', (req, res, next) =>
  req.method === 'POST' ? requireFirstPartyJson(req, res, next) : next()
);
app.use('/api/subscriptions', subscriptionLimiter, subscriptionRoutes);

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Error handler
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  // Always log the real error server-side.
  logger.error({ err }, 'Unhandled error');

  const status = err.status || 500;

  // In production, never leak internal error details to clients for 5xx errors;
  // return a generic message. In development, surface the real message to aid debugging.
  if (process.env.NODE_ENV === 'production' && status >= 500) {
    return res.status(status).json({ error: 'Internal server error' });
  }

  res.status(status).json({
    error: err.message || 'Internal server error'
  });
});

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
