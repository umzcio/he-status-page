import rateLimit from 'express-rate-limit';
import type express from 'express';
import { PgRateLimitStore } from './pgRateLimitStore';
import { clientKey } from './clientKey';

// Per-client rate limiters (PostgreSQL-backed store persists across restarts).
// Keyed by clientKey(), which groups an IPv6 client's /64 into one bucket.
// Each is mounted behind a cross-site guard (lib/requestOrigin.ts).

// publicLimiter can be disabled when a load balancer/upstream proxy already
// rate limits these endpoints, to avoid redundant limiting.
export const publicLimiter: express.RequestHandler =
  process.env.RATE_LIMIT_PUBLIC_ENABLED !== 'false'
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
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => clientKey(req.ip),
  message: { error: 'Too many login attempts, please try again later' },
  store: new PgRateLimitStore('auth'),
});

// One-time code exchange: only failed exchanges count, so a genuine sign-in
// is never refused because of other requests from the same address. Requests
// with no sign-in flow cookie can never succeed and aren't counted.
export const exchangeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  skipSuccessfulRequests: true,
  skip: (req) => !req.cookies?.hsp_sso_flow,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => clientKey(req.ip),
  message: { error: 'Too many sign-in attempts, please try again later' },
  store: new PgRateLimitStore('exchange'),
});

// SSO redirects, callbacks and metadata. They only start or finish a flow at
// the IdP, so the budget is generous and separate from the others.
export const ssoLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => clientKey(req.ip),
  message: { error: 'Too many sign-in attempts, please try again later' },
  store: new PgRateLimitStore('sso'),
});

// Subscribe, verify and unsubscribe. Applied per route, so requests to
// unknown paths under /api/subscriptions don't spend it.
export const subscriptionLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => clientKey(req.ip),
  message: { error: 'Too many subscription attempts, please try again later' },
  store: new PgRateLimitStore('sub'),
});
