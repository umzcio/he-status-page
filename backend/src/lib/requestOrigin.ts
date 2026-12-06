import type { Request, Response, NextFunction } from 'express';
import { allowedOrigins } from './origins';

// Cross-site request rejection.
//
// Any page a visitor opens can make their browser send requests to this API:
// form posts, <img>/<iframe> loads and `no-cors` fetches need no permission.
// Such requests could change state or spend the visitor's rate-limit budget.
// Browsers label every request with Fetch Metadata (Sec-Fetch-Site / -Mode /
// -Dest) and, on cross-origin and POST requests, Origin; a page can't forge
// either. These guards run before any rate limiter, so requests other sites
// trigger never count against a visitor.

/**
 * A request from the frontend itself: same origin, typed in or bookmarked, a
 * client that sends no Fetch Metadata (curl, server-side fetch), or a
 * cross-origin request whose Origin is one of ours. Same-site (another
 * subdomain) counts as foreign unless its Origin is allowlisted.
 */
export function isFirstParty(req: Request): boolean {
  const site = req.get('sec-fetch-site');
  if (!site || site === 'same-origin' || site === 'none') return true;
  const origin = req.get('origin');
  return !!origin && allowedOrigins().includes(origin);
}

/** A top-level document navigation: a link followed, a redirect, a form submitted in the main window. */
export function isTopLevelNavigation(req: Request): boolean {
  return req.get('sec-fetch-mode') === 'navigate' && req.get('sec-fetch-dest') === 'document';
}

/**
 * For the login and code-exchange endpoints: only a first-party JSON POST may
 * pass (and so reach the limiters). A cross-site page can't send
 * `Content-Type: application/json` without a CORS preflight, which the CORS
 * allowlist refuses, so the JSON rule also covers browsers without Fetch
 * Metadata.
 */
export function requireFirstPartyJsonPost(req: Request, res: Response, next: NextFunction): void {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  if (!isFirstParty(req)) {
    res.status(403).json({ error: 'Cross-site requests are not allowed' });
    return;
  }
  if (!req.is('application/json')) {
    res.status(415).json({ error: 'Content-Type must be application/json' });
    return;
  }
  next();
}

/**
 * For endpoints other sites may legitimately send people to (SSO login and
 * IdP callbacks, emailed verify/unsubscribe links) and the public read API:
 * first-party requests, or top-level document navigations. Framed, embedded
 * and background requests from other sites are refused.
 */
export function allowFirstPartyOrNavigation(req: Request, res: Response, next: NextFunction): void {
  if (!isFirstParty(req) && !isTopLevelNavigation(req)) {
    res.status(403).json({ error: 'Cross-site requests are not allowed' });
    return;
  }
  next();
}
