// Origins the frontend runs on, from FRONTEND_URL and PUBLIC_URL (each a
// comma-separated list). Used for CORS, CSP frame-ancestors and cross-site
// request checks. Localhost defaults are included only outside production.
export function allowedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const defaults = env.NODE_ENV !== 'production' ? ['http://localhost:3001', 'http://localhost:5173'] : [];
  const configured = [env.FRONTEND_URL, env.PUBLIC_URL]
    .filter((v): v is string => !!v)
    .flatMap((v) => v.split(','))
    .map((v) => v.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return Array.from(new Set([...defaults, ...configured]));
}
