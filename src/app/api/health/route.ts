import { NextResponse } from 'next/server';
import { dbQuery } from '@/lib/db/pool';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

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
  const envOk = REQUIRED_ENV_KEYS.every((key) => {
    const value = process.env[key];
    return Boolean(value && value.trim().length > 0);
  });

  let dbOk = false;
  try {
    const res = await dbQuery<{ ok: number }>('SELECT 1 AS ok');
    dbOk = res.rows[0]?.ok === 1;
  } catch (err) {
    console.error('[health] DB check failed:', normalizeRedactedErrorClass(err) ?? 'unknown_error');
    dbOk = false;
  }

  const ok = dbOk && envOk;
  return NextResponse.json(
    {
      ok,
      dbOk,
      region,
      timestamp: new Date().toISOString(),
    },
    {
      status: ok ? 200 : 503,
      headers: {
        'Cache-Control': 'no-store',
      },
    }
  );
}
