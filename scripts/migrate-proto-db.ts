import dns from 'node:dns/promises';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';

function loadDotEnv() {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    process.env[key] = val;
  }
}

const MIGRATION_SQL = `
-- Throwaway Issue #12 prototype tables (clearly prefixed proto_*)
-- Note: messages_json is stored as TEXT (NEVER JSONB) so serialized UIMessage[] tool-call JSON key order
-- stays byte-identical across turns and preserves LithosAI prompt prefix caching.

CREATE TABLE IF NOT EXISTS proto_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  phase TEXT NOT NULL DEFAULT 'intro',
  active_turn_id TEXT,
  active_turn_started_at TIMESTAMPTZ,
  reasoning_effort TEXT NOT NULL DEFAULT 'low',
  messages_json TEXT NOT NULL DEFAULT '[]',
  preloaded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_proto_sessions_user_lesson
  ON proto_sessions (user_id, lesson_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS proto_surfaces (
  session_id TEXT NOT NULL REFERENCES proto_sessions(id) ON DELETE CASCADE,
  surface_id TEXT NOT NULL,
  placement TEXT NOT NULL CHECK (placement IN ('stage', 'inline')),
  widget_kind TEXT NOT NULL,
  catalog_id TEXT NOT NULL,
  title TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  -- Compact canonical A2UI v1.0 createSurface JSON (stored as TEXT for deterministic ordering)
  create_surface_json TEXT NOT NULL,
  -- Server-only grading secrets (e.g., ConceptCheck answer_key + rationale), NEVER sent to browser
  server_secrets_json TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (session_id, surface_id)
);

CREATE TABLE IF NOT EXISTS proto_submissions (
  session_id TEXT NOT NULL REFERENCES proto_sessions(id) ON DELETE CASCADE,
  submission_id TEXT NOT NULL,
  surface_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  request_json TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (session_id, submission_id)
);

CREATE TABLE IF NOT EXISTS proto_citations (
  session_id TEXT NOT NULL REFERENCES proto_sessions(id) ON DELETE CASCADE,
  citation_index INTEGER NOT NULL,
  chunk_id TEXT NOT NULL,
  doc_slug TEXT NOT NULL,
  section_key TEXT NOT NULL,
  doc_title TEXT NOT NULL,
  heading_path TEXT NOT NULL,
  citation_url TEXT NOT NULL,
  scope_status TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  source_stage TEXT NOT NULL CHECK (source_stage IN ('preload', 'search_docs')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (session_id, citation_index),
  UNIQUE (session_id, chunk_id)
);

CREATE TABLE IF NOT EXISTS proto_telemetry (
  id BIGSERIAL PRIMARY KEY,
  session_id TEXT REFERENCES proto_sessions(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  turn_id TEXT,
  model_id TEXT,
  reasoning_effort TEXT,
  ttfc_ms INTEGER,
  ttfp_ms INTEGER,
  total_ms INTEGER,
  server_overhead_ms INTEGER,
  pinecone_ms INTEGER,
  rpc_ms INTEGER,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  cached_tokens INTEGER,
  prefix_cache_ratio DOUBLE PRECISION,
  widget_valid BOOLEAN,
  widget_retried BOOLEAN,
  fallback_used BOOLEAN,
  traceresponse TEXT,
  region TEXT,
  meta_json TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_proto_telemetry_session
  ON proto_telemetry (session_id, created_at DESC);
`;

async function main() {
  loadDotEnv();
  const conn = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!conn) throw new Error('DATABASE_URL_UNPOOLED / DATABASE_URL not set');

  const parsed = new URL(conn);
  const originalHost = parsed.hostname;
  let connectHost = originalHost;
  try {
    await dns.lookup(originalHost);
  } catch {
    const resolver = new dns.Resolver();
    resolver.setServers(['1.1.1.1', '8.8.8.8']);
    const ips = await resolver.resolve4(originalHost);
    if (ips.length === 0) throw new Error(`Failed to resolve ${originalHost}`);
    connectHost = ips[0];
    console.log(`Resolved ${originalHost} via fallback DNS -> ${connectHost}`);
  }

  const client = new Client({
    host: connectHost,
    port: Number(parsed.port || 5432),
    database: parsed.pathname.replace(/^\//, ''),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    ssl: {
      servername: originalHost,
      rejectUnauthorized: true,
    },
  });
  await client.connect();
  try {
    await client.query(MIGRATION_SQL);
    const res = await client.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'proto_%' ORDER BY tablename`
    );
    console.log('Migrated Neon prototype tables:', res.rows.map((r) => r.tablename).join(', '));
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
