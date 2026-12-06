import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import { listen } from './helpers';

// The fake database answers with exactly the columns the query selects, so
// the response shows what each role can see.
const query = vi.fn();
vi.mock('../db/connection', () => {
  const pool = { query: (...a: unknown[]) => query(...a) };
  return { __esModule: true, default: pool, pool };
});

let role = 'viewer';
vi.mock('../routes/middleware/auth', () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    req.user = { id: 'u1', email: 'a@example.edu', role };
    next();
  },
  requireRole: () => (_req: any, _res: any, next: any) => next(),
}));
vi.mock('../routes/middleware/csrf', () => ({ requireCsrf: (_req: any, _res: any, next: any) => next() }));

const ROW: Record<string, unknown> = {
  id: 's1', name: 'Zoom', description: null, category: 'web', category_id: null, provider: null,
  external_link: null, display_order: 0, visible: true, created_at: null, updated_at: null,
  status_api_endpoint: 'https://internal.example.edu/health', status_api_type: 'ellucian',
  check_enabled: true, check_interval_minutes: 5,
  category_slug: null, category_display_name: null, status: 'operational', status_source: 'automated',
  status_message: 'ok', override_active: false,
};

function rowFor(sql: string) {
  const selected = sql.slice(sql.indexOf('SELECT') + 6, sql.indexOf('FROM services'));
  return Object.fromEntries(Object.entries(ROW).filter(([k]) => new RegExp(`\\b${k}\\b`).test(selected)));
}

const MONITORING = ['status_api_endpoint', 'status_api_type', 'check_enabled', 'check_interval_minutes'];

describe('GET /api/admin/services', () => {
  let url: string;
  let close: () => Promise<void>;

  beforeEach(async () => {
    vi.resetModules();
    query.mockReset();
    query.mockImplementation(async (sql: string) => ({ rows: [rowFor(sql)] }));
    const { default: routes } = await import('../routes/adminServices');
    const app = express();
    app.use('/api/admin/services', routes);
    ({ url, close } = await listen(app));
  });

  afterEach(async () => {
    await close();
  });

  it.each(['viewer', 'admin'])('gives a %s no monitoring configuration', async (r) => {
    role = r;
    const { services } = (await (await fetch(`${url}/api/admin/services`)).json()) as { services: Record<string, unknown>[] };
    expect(services[0]).toMatchObject({ id: 's1', name: 'Zoom', visible: true });
    for (const field of MONITORING) expect(services[0]).not.toHaveProperty(field);
  });

  it('gives a super_admin the full record', async () => {
    role = 'super_admin';
    const { services } = (await (await fetch(`${url}/api/admin/services`)).json()) as { services: Record<string, unknown>[] };
    for (const field of MONITORING) expect(services[0]).toHaveProperty(field);
  });

  it('never selects s.*', async () => {
    role = 'super_admin';
    await fetch(`${url}/api/admin/services`);
    expect(query.mock.calls[0][0]).not.toMatch(/s\.\*/);
  });
});
