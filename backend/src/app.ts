// The Express application: middleware, guards and routes. index.ts starts
// it; tests import it directly to exercise the real mount order.
// Import config first: it loads .env and validates required secrets (e.g.
// JWT_SECRET), throwing a clear error at startup if they are missing/weak.
import './lib/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';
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
import { resolveTrustProxy } from './lib/trustProxy';
import { accountClientLimiter } from './lib/loginThrottle';
import logger from './lib/logger';
import { allowedOrigins } from './lib/origins';
import { requireFirstPartyJsonPost, allowFirstPartyOrNavigation } from './lib/requestOrigin';
import { publicLimiter, authLimiter, exchangeLimiter, ssoLimiter } from './lib/limiters';

const app = express();

// Trust proxy: only peers at these addresses may set X-Forwarded-For, so
// req.ip (rate limiting, logging) can't be forged by a direct client. See
// lib/trustProxy.ts.
const trustProxy = resolveTrustProxy();
trustProxy.warnings.forEach((w) => logger.warn(w));
app.set('trust proxy', trustProxy.value);

// Refuse paths with an empty segment ("/api//admin/login"). Express routes
// them to the same handlers, but prefix-mounted guards and limiters don't
// match them, so a doubled slash would skip those protections.
app.use((req, res, next) => {
  if (req.path.includes('//')) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  next();
});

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

// Origins the frontend runs on (lib/origins.ts).
const origins = allowedOrigins();

// Middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      ...helmet.contentSecurityPolicy.getDefaultDirectives(),
      'frame-ancestors': ["'self'", ...origins],
    },
  },
}));
app.use(cors({
  origin: origins,
  credentials: true
}));
app.use(morgan('dev'));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
// Parse cookies before any route so authMiddleware can read the session cookie.
app.use(cookieParser());

// Health routes (/ = liveness probe, /detailed = admin-protected system health)
app.use('/health', healthRouter);

// Routes. Cross-site checks run before the limiters, so requests other sites
// trigger never spend a visitor's budget (lib/requestOrigin.ts).
app.use('/api/services', allowFirstPartyOrNavigation, publicLimiter, servicesRoutes);
app.use('/api/incidents', allowFirstPartyOrNavigation, publicLimiter, incidentsRoutes);
app.use('/api/admin/incidents', adminIncidentsRoutes);
app.use('/api/admin/maintenance', adminMaintenanceRoutes);
app.use('/api/admin/login', requireFirstPartyJsonPost, authLimiter, accountClientLimiter);
app.use('/api/admin/cas', allowFirstPartyOrNavigation, ssoLimiter);
app.use('/api/admin/oidc', allowFirstPartyOrNavigation, ssoLimiter);
app.use('/api/admin/saml', allowFirstPartyOrNavigation, ssoLimiter);
app.use('/api/admin/auth/exchange', requireFirstPartyJsonPost, exchangeLimiter);
app.use('/api/admin/oidc', oidcRoutes);
app.use('/api/admin/saml', samlRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/admin/categories', categoriesRoutes);
app.use('/api/admin/services', adminServicesRoutes);
app.use('/api/admin/users', usersRoutes);
app.use('/api/admin/notifications', notificationsRoutes);
app.use('/api/admin/api-keys', apiKeysRoutes);
app.use('/api/admin/webhooks', webhooksRoutes);
// Subscribing is a first-party JSON POST; the emailed verify/unsubscribe links
// are GETs, allowed as top-level navigations. The limiter is applied per route
// inside the router.
app.use('/api/subscriptions', (req, res, next) =>
  req.method === 'POST' ? requireFirstPartyJsonPost(req, res, next) : allowFirstPartyOrNavigation(req, res, next)
);
app.use('/api/subscriptions', subscriptionRoutes);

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

export default app;
