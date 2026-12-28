import { z } from 'zod';
import { MAX_ONE_LINE_CHARS } from './limits';

/**
 * Text and id fields every lab form is built from. These files import only zod, so
 * `src/lib/content/schemas.ts` can import them without a cycle.
 */

/** Id of a card, control, part, row or fact. Never shown to the Learner. */
export const LabIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use a short id in lower case, such as "result_101"')
  // Ids become keys of the A2UI data model, where these names mean something else.
  .refine((id) => !['path', 'constructor', 'rationale', 'rationales'].includes(id), {
    message: 'This id is reserved',
  });

/** A label, name or title: one line. */
export const LabLineSchema = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .refine((text) => !text.includes('\n'), { message: 'Must be one line' });

/** A sentence or two shown to the Learner. */
export const LabSentenceSchema = z.string().trim().min(1).max(400);

/**
 * JSON or an API error as shown in a code box, with its line breaks. It is stored as text: the A2UI
 * data model treats a nested key called `path` as a pointer, and the author decides the line breaks.
 */
export const LabCodeSchema = z
  .string()
  .min(1)
  .max(2_000)
  .transform((text) => text.replace(/\s+$/, ''));

/** Code that has to fit on one line of the box. */
export const LabOneLineCodeSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_ONE_LINE_CHARS)
  .refine((text) => !text.includes('\n'), { message: 'Must be one line' });

/** One message in the box "Your program sends", with its plain name on the line above. */
export const LabMessageSchema = z.object({ name: LabLineSchema, code: LabCodeSchema }).strict();

export type LabMessage = z.infer<typeof LabMessageSchema>;

/** Adds an issue for every id that appears twice in `ids`. */
export function addDuplicateIdIssues(
  ids: readonly string[],
  what: string,
  path: Array<string | number>,
  ctx: z.RefinementCtx
): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) {
      ctx.addIssue({ code: 'custom', path, message: `Duplicate ${what} "${id}"` });
    }
    seen.add(id);
  }
}

/** Adds an issue when `code` is not one JSON message with a role and content, as the API docs show. */
export function addMessageJsonIssue(
  code: string,
  role: 'user' | 'assistant' | null,
  path: Array<string | number>,
  ctx: z.RefinementCtx
): void {
  try {
    const parsed = JSON.parse(code) as unknown;
    const message = parsed as { role?: unknown; content?: unknown } | null;
    if (
      typeof message !== 'object' ||
      message === null ||
      Array.isArray(message) ||
      (message.role !== 'user' && message.role !== 'assistant') ||
      message.content === undefined
    ) {
      ctx.addIssue({ code: 'custom', path, message: 'Must be one message with "role" and "content"' });
    } else if (role && message.role !== role) {
      ctx.addIssue({ code: 'custom', path, message: `Must be a message with the role "${role}"` });
    }
  } catch {
    ctx.addIssue({ code: 'custom', path, message: 'Must be valid JSON' });
  }
}
