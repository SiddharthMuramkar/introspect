import { NextResponse } from 'next/server';
import { dbQuery } from '@/lib/db/pool';

export const dynamic = 'force-dynamic';

const REQUIRED_ENV_KEYS = [
  'DATABASE_URL',
  'LITHOSAI_API_KEY',
  'PINECONE_API_KEY',
  'PINECONE_INDEX_HOST',
  'WORKOS_CLIENT_ID',
  'WORKOS_API_KEY',
  'WORKOS_COOKIE_PASSWORD',
] as const;

export async function GET() {
  const region = process.env.VERCEL_REGION || 'local';
  const envChecks: Record<string, boolean> = {};
  for (const key of REQUIRED_ENV_KEYS) {
    envChecks[key] = Boolean(process.env[key] && process.env[key]!.trim().length > 0);
  }
  const envOk = Object.values(envChecks).every(Boolean);

  let dbOk = false;
  let dbLatencyMs: number | null = null;
  const dbStart = performance.now();
  try {
    const res = await dbQuery<{ ok: number }>('SELECT 1 AS ok');
    dbOk = res.rows[0]?.ok === 1;
    dbLatencyMs = Math.round(performance.now() - dbStart);
  } catch (err) {
    console.error('[health] DB check failed:', err instanceof Error ? err.message : String(err));
    dbOk = false;
    dbLatencyMs = Math.round(performance.now() - dbStart);
  }

  return NextResponse.json(
    {
      ok: dbOk && envOk,
      region,
      dbOk,
      envOk,
      envChecks,
      dbLatencyMs,
      timestamp: new Date().toISOString(),
    },
    { status: dbOk ? 200 : 503 }
  );
}
