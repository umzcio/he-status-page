-- One-time maintenance steps the backend runs at startup (e.g. clearing
-- password hashes that match a published placeholder), recorded here so each
-- runs only once.
CREATE TABLE IF NOT EXISTS maintenance_tasks (
  name TEXT PRIMARY KEY,
  completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
