import type { UIMessage } from 'ai';
import type { PoolClient } from 'pg';
import type { TeachingBeatDTO } from '@/lib/contracts';
import { withTransaction } from '@/lib/db/pool';
import {
  listTutorSessionMessages,
  type StoredMessageRow,
} from '@/lib/db/tutor-sessions';
import { getServerClock } from '@/lib/testing/adapters';

export const STEP_OPENER_MESSAGE_ID_PREFIX = 'step_opener_' as const;

export function isStepOpenerMessage(msg: UIMessage | null | undefined): boolean {
  return Boolean(msg && typeof msg.id === 'string' && msg.id.startsWith(STEP_OPENER_MESSAGE_ID_PREFIX));
}

function extractMessageText(rawMessageText: string): string {
  try {
    const parsed = JSON.parse(rawMessageText) as {
      parts?: Array<{ type?: string; text?: string }>;
    };
    if (Array.isArray(parsed?.parts)) {
      return parsed.parts
        .filter((p) => p?.type === 'text' && typeof p.text === 'string')
        .map((p) => p.text)
        .join('\n')
        .trim();
    }
  } catch {
    // Plain text fallback
  }
  return rawMessageText.trim();
}

function buildStepOpenerUiMessage(beatId: string, seq: number, openerText: string): UIMessage {
  return {
    id: `${STEP_OPENER_MESSAGE_ID_PREFIX}${beatId}_${seq}`,
    role: 'assistant',
    parts: [{ type: 'text', text: openerText }],
  };
}

/**
 * Idempotently seeds the initial step's authored Tutor opener into `messages`
 * (with `turn_id = NULL`, zero LithosAI calls) ONLY when the session has zero
 * messages and the active step has an authored `learner.opener`.
 */
export async function ensureInitialStepOpenerMessage(params: {
  sessionId: string;
  beat: TeachingBeatDTO | undefined;
  existingMessages: StoredMessageRow[];
}): Promise<StoredMessageRow[]> {
  const openerText = params.beat?.learner?.opener?.trim() ?? '';
  if (!openerText || params.existingMessages.length > 0 || !params.beat) {
    return params.existingMessages;
  }

  const beatId = params.beat.beatId;
  const now = getServerClock().now();

  await withTransaction(async (client) => {
    await client.query(`SELECT id FROM tutor_sessions WHERE id = $1 FOR NO KEY UPDATE`, [
      params.sessionId,
    ]);
    const existingRes = await client.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM messages WHERE session_id = $1`,
      [params.sessionId]
    );
    if (Number(existingRes.rows[0]?.cnt ?? 0) > 0) {
      return;
    }

    const msg = buildStepOpenerUiMessage(beatId, 1, openerText);
    await client.query(
      `INSERT INTO messages (session_id, turn_id, seq, role, message_text, created_at)
       VALUES ($1, NULL, 1, 'assistant', $2, $3)`,
      [params.sessionId, JSON.stringify(msg), now]
    );
  });

  return listTutorSessionMessages(params.sessionId);
}

/**
 * In-transaction core of `appendStepOpenerMessage`: caller must already hold
 * `tutor_sessions FOR NO KEY UPDATE` (or `FOR UPDATE`).
 */
export async function appendStepOpenerMessageInTx(
  client: PoolClient,
  params: {
    sessionId: string;
    beat: TeachingBeatDTO | undefined;
    now: Date;
  }
): Promise<boolean> {
  const openerText = params.beat?.learner?.opener?.trim() ?? '';
  if (!openerText || !params.beat) {
    return false;
  }

  const latestRes = await client.query<{
    seq: number;
    role: 'user' | 'assistant';
    message_text: string;
    max_reserved_seq: number | null;
  }>(
    `SELECT
       m.seq,
       m.role,
       m.message_text,
       (
         SELECT MAX(t.anchor_seq + 1)
           FROM turns t
          WHERE t.session_id = $1
            AND t.anchor_seq IS NOT NULL
       ) AS max_reserved_seq
       FROM messages m
      WHERE m.session_id = $1
      ORDER BY m.seq DESC
      LIMIT 1`,
    [params.sessionId]
  );

  const latest = latestRes.rows[0];
  let maxReservedSeq = Number(latest?.max_reserved_seq ?? 0);
  if (!latest) {
    const turnMaxRes = await client.query<{ max_reserved_seq: number | null }>(
      `SELECT MAX(anchor_seq + 1) AS max_reserved_seq
         FROM turns
        WHERE session_id = $1
          AND anchor_seq IS NOT NULL`,
      [params.sessionId]
    );
    maxReservedSeq = Number(turnMaxRes.rows[0]?.max_reserved_seq ?? 0);
  }
  const latestSeq = Number(latest?.seq ?? 0);
  const hasTurnAfterLatestMessage = maxReservedSeq > latestSeq;

  if (
    latest &&
    !hasTurnAfterLatestMessage &&
    latest.role === 'assistant' &&
    extractMessageText(latest.message_text) === openerText
  ) {
    return false;
  }

  const nextSeq = Math.max(latestSeq, maxReservedSeq) + 1;
  const msg = buildStepOpenerUiMessage(params.beat.beatId, nextSeq, openerText);
  await client.query(
    `INSERT INTO messages (session_id, turn_id, seq, role, message_text, created_at)
     VALUES ($1, NULL, $2, 'assistant', $3, $4)`,
    [params.sessionId, nextSeq, JSON.stringify(msg), params.now]
  );
  return true;
}

/**
 * Appends the newly entered step's authored Tutor opener at the end of `messages`
 * (with `turn_id = NULL`, zero LithosAI calls). Guards against back-to-back
 * duplicate inserts if the very last message is already the identical opener.
 */
export async function appendStepOpenerMessage(params: {
  sessionId: string;
  beat: TeachingBeatDTO | undefined;
}): Promise<StoredMessageRow[]> {
  const openerText = params.beat?.learner?.opener?.trim() ?? '';
  if (!openerText || !params.beat) {
    return listTutorSessionMessages(params.sessionId);
  }

  const now = getServerClock().now();

  await withTransaction(async (client) => {
    await client.query(`SELECT id FROM tutor_sessions WHERE id = $1 FOR NO KEY UPDATE`, [
      params.sessionId,
    ]);
    await appendStepOpenerMessageInTx(client, {
      sessionId: params.sessionId,
      beat: params.beat,
      now,
    });
  });

  return listTutorSessionMessages(params.sessionId);
}
