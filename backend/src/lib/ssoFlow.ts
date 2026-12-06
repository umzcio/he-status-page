import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response, CookieOptions } from 'express';
import { cookieSecure } from './authCookies';

// Ties an SSO sign-in to the browser that started it.
//
// Starting a sign-in (CAS/OIDC/SAML login) sets a random, HttpOnly flow cookie.
// The IdP callback issues the one-time code bound to that cookie's hash, and
// the code exchange only succeeds when the same cookie comes back. A code
// minted in someone else's browser, e.g. in a link an attacker sends, can't be
// redeemed, so nobody can sign a victim in to the attacker's account (login
// CSRF) or replace their session.
//
// SameSite=None, because SAML IdPs return with a cross-site POST, which
// SameSite=Lax cookies don't accompany. It needs Secure, so plain-http dev
// (COOKIE_SECURE=false) falls back to Lax, where only the GET callbacks work.

export const SSO_FLOW_COOKIE = 'hsp_sso_flow';
const FLOW_TTL_MS = 10 * 60 * 1000;

function flowCookieOptions(): CookieOptions {
  const secure = cookieSecure();
  const options: CookieOptions = {
    path: '/',
    httpOnly: true,
    secure,
    sameSite: secure ? 'none' : 'lax',
  };
  if (process.env.COOKIE_DOMAIN) options.domain = process.env.COOKIE_DOMAIN;
  return options;
}

export function startSsoFlow(res: Response): void {
  res.cookie(SSO_FLOW_COOKIE, randomBytes(32).toString('hex'), { ...flowCookieOptions(), maxAge: FLOW_TTL_MS });
}

/** The binding for the flow this browser started, or null if it started none. */
export function ssoFlowBinding(req: Request): string | null {
  const value = req.cookies?.[SSO_FLOW_COOKIE];
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
    ? createHash('sha256').update(value).digest('hex')
    : null;
}

export function endSsoFlow(res: Response): void {
  res.clearCookie(SSO_FLOW_COOKIE, flowCookieOptions());
}
