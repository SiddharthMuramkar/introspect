import type { UIMessage } from 'ai';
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
  let inserted = false;

  await withTransaction(async (client) => {
    await client.query(`SELECT id FROM tutor_sessions WHERE id = $1 FOR UPDATE`, [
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
    inserted = true;
  });

  if (!inserted) {
    return listTutorSessionMessages(params.sessionId);
  }
  return listTutorSessionMessages(params.sessionId);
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

  const beatId = params.beat.beatId;
  const now = getServerClock().now();

  await withTransaction(async (client) => {
    await client.query(`SELECT id FROM tutor_sessions WHERE id = $1 FOR UPDATE`, [
      params.sessionId,
    ]);
    const latestRes = await client.query<{
      seq: number;
      role: 'user' | 'assistant';
      message_text: string;
    }>(
      `SELECT seq, role, message_text
         FROM messages
        WHERE session_id = $1
        ORDER BY seq DESC
        LIMIT 1`,
      [params.sessionId]
    );

    const latest = latestRes.rows[0];
    if (
      latest &&
      latest.role === 'assistant' &&
      extractMessageText(latest.message_text) === openerText
    ) {
      return;
    }

    const nextSeq = Number(latest?.seq ?? 0) + 1;
    const msg = buildStepOpenerUiMessage(beatId, nextSeq, openerText);
    await client.query(
      `INSERT INTO messages (session_id, turn_id, seq, role, message_text, created_at)
       VALUES ($1, NULL, $2, 'assistant', $3, $4)`,
      [params.sessionId, nextSeq, JSON.stringify(msg), now]
    );
  });

  return listTutorSessionMessages(params.sessionId);
}
