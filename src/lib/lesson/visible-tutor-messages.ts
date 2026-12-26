import type { TextUIPart, UIMessage } from 'ai';

// Kept zero-runtime-import (inline prefix instead of importing `./step-openers`,
// which pulls in server-only `pg` / DB helpers) so client components can safely import this module.
const STEP_OPENER_MESSAGE_ID_PREFIX = 'step_opener_' as const;
const TRAILING_SEQ_SUFFIX_RE = /_\d+$/;

function isAssistantStepOpener(msg: UIMessage | null | undefined): boolean {
  return Boolean(
    msg &&
      msg.role === 'assistant' &&
      typeof msg.id === 'string' &&
      msg.id.startsWith(STEP_OPENER_MESSAGE_ID_PREFIX)
  );
}

function getMessagePlainText(msg: UIMessage): string {
  if (!Array.isArray(msg.parts)) return '';
  return msg.parts
    .filter(
      (part): part is TextUIPart =>
        Boolean(part) && part.type === 'text' && typeof part.text === 'string'
    )
    .map((part) => part.text)
    .join('\n');
}

function getOpenerKey(msg: UIMessage): string {
  const beatId = extractStepOpenerBeatId(msg);
  if (beatId !== null) {
    return `beat:${beatId}`;
  }
  return `text:${getMessagePlainText(msg).trim()}`;
}

/**
 * Extracts the Teaching beat ID from a step-opener UIMessage ID matching
 * `step_opener_<beatId>_<seq>`. Beat IDs may themselves contain underscores
 * (e.g. `d1_t1_l1_beat_1`), so only the leading `step_opener_` prefix and a
 * single trailing `_\d+` sequence suffix are stripped. If no trailing `_\d+`
 * suffix is present, returns the non-empty remainder after `step_opener_`.
 */
export function extractStepOpenerBeatId(msg: UIMessage): string | null {
  if (!msg || typeof msg.id !== 'string' || !msg.id.startsWith(STEP_OPENER_MESSAGE_ID_PREFIX)) {
    return null;
  }

  const remainder = msg.id.slice(STEP_OPENER_MESSAGE_ID_PREFIX.length);
  if (!remainder) {
    return null;
  }

  const beatId = remainder.replace(TRAILING_SEQ_SUFFIX_RE, '');
  if (!beatId || beatId.trim().length === 0) {
    return null;
  }

  return beatId;
}

function hasNonEmptyUserText(msg: UIMessage): boolean {
  return msg.role === 'user' && getMessagePlainText(msg).trim().length > 0;
}

function hasLearnerReplyBeforeNextOpener(
  messages: ReadonlyArray<UIMessage>,
  openerKeys: ReadonlyArray<string | null>,
  openerIndex: number
): boolean {
  for (let k = openerIndex + 1; k < messages.length; k += 1) {
    if (openerKeys[k] !== null) {
      return false;
    }
    if (hasNonEmptyUserText(messages[k])) {
      return true;
    }
  }
  return false;
}

/**
 * Pure display-only filter for Tutor transcript messages.
 * Hides older duplicate assistant step openers when the learner did not reply
 * before the next step opener, while always keeping the newest copy of each
 * step opener and every non-opener message. Never mutates the input array or
 * any message object.
 */
export function filterVisibleTutorMessages(messages: ReadonlyArray<UIMessage>): UIMessage[] {
  const openerKeys: Array<string | null> = new Array(messages.length);
  const lastIndexByOpenerKey = new Map<string, number>();

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (isAssistantStepOpener(msg)) {
      const key = getOpenerKey(msg);
      openerKeys[i] = key;
      lastIndexByOpenerKey.set(key, i);
    } else {
      openerKeys[i] = null;
    }
  }

  const visible: UIMessage[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const openerKey = openerKeys[i];
    if (
      openerKey === null ||
      i === lastIndexByOpenerKey.get(openerKey) ||
      hasLearnerReplyBeforeNextOpener(messages, openerKeys, i)
    ) {
      visible.push(messages[i]);
    }
  }
  return visible;
}
