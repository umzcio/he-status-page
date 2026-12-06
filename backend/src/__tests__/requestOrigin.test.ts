import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import http from 'http';
import { listen } from './helpers';

// Drives the real app (app.ts, real mount order) with a fake database that
// records every rate-limit increment, to prove which requests reach a limiter.
const query = vi.fn();
vi.mock('../db/connection', () => {
  const pool = {
    query: (...a: unknown[]) => query(...a),
    connect: async () => ({ query: (...a: unknown[]) => query(...a), release: () => undefined }),
  };
  return { __esModule: true, default: pool, pool };
});

let counted: string[];

function fakeQuery(sql: string, params: unknown[] = []) {
  if (/INSERT INTO rate_limits/.test(sql)) {
    counted.push(String(params[0]));
    return Promise.resolve({ rows: [{ hits: 1, reset_at: new Date(Date.now() + 60_000) }] });
  }
  return Promise.resolve({ rows: [] });
}

// Node's fetch() adds its own Sec-Fetch-* headers, so requests go through
// http.request to send exactly the headers a browser would.
function send(url: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.request(url, { method: opts.method ?? 'GET', headers: opts.headers }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

const CROSS_SITE_IMG = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'image' };
const CROSS_SITE_FRAME = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe' };
const CROSS_SITE_TOP = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
const SAME_SITE_IMG = { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'image' };
const FIRST_PARTY = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };

describe('request guards on the real app', () => {
  const ORIGINAL_ENV = process.env;
  let url: string;
  let close: () => Promise<void>;

  beforeEach(async () => {
    vi.resetModules();
    query.mockReset();
    query.mockImplementation(fakeQuery);
    counted = [];
    process.env = { ...ORIGINAL_ENV, JWT_SECRET: process.env.TEST_JWT_SECRET!, NODE_ENV: 'production', FRONTEND_URL: 'https://status.example.edu', PUBLIC_URL: 'https://status.example.edu' };
    const { default: app } = await import('../app');
    ({ url, close } = await listen(app));
  });

  afterEach(async () => {
    await close();
    process.env = ORIGINAL_ENV;
  });

  it.each([
    ['POST', '/api//admin/login'],
    ['POST', '/api/admin//login'],
    ['POST', '/api/admin//auth/exchange'],
    ['GET', '/api/admin//cas/login'],
    ['GET', '/api/admin//cas/callback'],
    ['POST', '/api/admin//cas/logout'],
    ['GET', '//api/services'],
    ['POST', '/api//subscriptions'],
  ])('%s %s (empty path segment) is refused before any handler or limiter', async (method, path) => {
    const res = await send(`${url}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...FIRST_PARTY },
      body: method === 'POST' ? '{}' : undefined,
    });
    expect(res.status).toBe(404);
    expect(counted).toEqual([]);
  });

  it.each([
    ['framed SSO login', '/api/admin/oidc/login', CROSS_SITE_FRAME],
    ['embedded SSO login', '/api/admin/cas/login', CROSS_SITE_IMG],
    ['same-site <img> to SSO login', '/api/admin/saml/login', SAME_SITE_IMG],
    ['cross-site <img> to the public API', '/api/services', CROSS_SITE_IMG],
    ['same-site <img> to the public API', '/api/incidents', SAME_SITE_IMG],
    ['cross-site <img> to a verify link', '/api/subscriptions/verify/abc', CROSS_SITE_IMG],
    ['framed unsubscribe link', '/api/subscriptions/unsubscribe/abc', CROSS_SITE_FRAME],
  ])('%s is refused without spending any budget', async (_label, path, headers) => {
    const res = await send(`${url}${path}`, { headers });
    expect(res.status).toBe(403);
    expect(counted).toEqual([]);
  });

  it.each([
    ['GET to the login endpoint', 'GET', '/api/admin/login', { 'Sec-Fetch-Site': 'same-site' }],
    ['GET with no Fetch Metadata', 'GET', '/api/admin/auth/exchange', {}],
    ['same-site JSON POST from a foreign origin', 'POST', '/api/admin/login', { 'Sec-Fetch-Site': 'same-site', Origin: 'https://other.example.edu', 'Content-Type': 'application/json' }],
    ['form post', 'POST', '/api/admin/login', { 'Content-Type': 'application/x-www-form-urlencoded' }],
  ])('%s never reaches the login/exchange limiters', async (_label, method, path, headers) => {
    const contentType = (headers as Record<string, string>)['Content-Type'];
    const body = method !== 'POST' ? undefined : contentType === 'application/json' ? '{}' : 'x=1';
    const res = await send(`${url}${path}`, { method, headers, body });
    expect([403, 405, 415]).toContain(res.status);
    expect(counted).toEqual([]);
  });

  it('lets a real IdP redirect (cross-site top-level navigation) through to the SSO limiter', async () => {
    const res = await send(`${url}/api/admin/oidc/callback?state=x`, { headers: CROSS_SITE_TOP });
    expect(res.status).toBe(302);
    expect(counted.some((k) => k.startsWith('sso:'))).toBe(true);
  });

  it('lets an emailed link (cross-site top-level navigation) through', async () => {
    const res = await send(`${url}/api/subscriptions/verify/abc`, { headers: CROSS_SITE_TOP });
    expect(res.status).toBe(400); // unknown token, but the route ran
    expect(counted.some((k) => k.startsWith('sub:'))).toBe(true);
  });

  it('accepts the frontend from an allowlisted origin', async () => {
    const res = await send(`${url}/api/services`, { headers: { 'Sec-Fetch-Site': 'same-site', Origin: 'https://status.example.edu' } });
    expect(res.status).not.toBe(403);
  });

  it('unknown paths under /api/subscriptions do not spend its budget', async () => {
    await send(`${url}/api/subscriptions/nope`, { headers: FIRST_PARTY });
    expect(counted.filter((k) => k.startsWith('sub:'))).toEqual([]);
  });

  it('a code exchange without this browser\'s sign-in cookie fails and is not counted', async () => {
    const res = await send(`${url}/api/admin/auth/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...FIRST_PARTY },
      body: JSON.stringify({ code: 'a'.repeat(64) }),
    });
    expect(res.status).toBe(400);
    expect(counted).toEqual([]);
    expect(query.mock.calls.some((c) => /UPDATE auth_codes/.test(c[0]))).toBe(false);
  });

  it('starting an SSO sign-in sets the flow cookie the exchange will require', async () => {
    process.env.CAS_BASE_URL = 'https://cas.example.edu/cas';
    const res = await send(`${url}/api/admin/cas/login`, { headers: { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' } });
    expect(res.status).toBe(302);
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/hsp_sso_flow=[0-9a-f]{64}/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=None/);
  });
});
