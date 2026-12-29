import { isRecord } from '../../shared/form';
import { buildSizeRequest, cleanSizeDraft } from './evaluate';
import type { SizeDraft, SizeScreen } from './types';

const MAX_TUTOR_SUMMARY_CHARS = 3_200;

type ControlSummary =
  | { label: string; selected: string; choices?: string[] }
  | { label: string; ticked: string[]; unticked?: string[] }
  | { label: string; value: string };

interface RequestPartSummary {
  name: string;
  size?: string;
  code?: string;
}

interface ReplySummary {
  code: string;
  why: string;
  error?: true;
  addedParts?: string[];
}

interface SizeTutorSummary {
  goal: string;
  controls: ControlSummary[];
  size?: string;
  percentOfLimit?: number;
  requestParts: RequestPartSummary[];
  reply: ReplySummary | null;
  status?: string;
}

function safePrefix(text: string, length: number): string {
  if (length <= 0) return '';
  if (length >= text.length) return text;
  const last = text.charCodeAt(length - 1);
  return last >= 0xd800 && last <= 0xdbff ? text.slice(0, length - 1) : text.slice(0, length);
}

function capText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const keep = Math.max(0, maxChars - 1);
  return `${safePrefix(text, keep).trimEnd()}…`;
}

function truncateStringToFit(
  text: string,
  testFits: (candidate: string) => boolean
): string | null {
  if (testFits(text)) return text;
  if (!testFits('…')) return null;

  let lo = 0;
  let hi = Math.max(0, text.length - 1);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (testFits(`${safePrefix(text, mid)}…`)) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  const trimmed = `${safePrefix(text, lo).trimEnd()}…`;
  return testFits(trimmed) ? trimmed : `${safePrefix(text, lo)}…`;
}

/** See `LabForm.tutorSummary`. Keep it under 3,200 characters as JSON: the prompt cuts it there. */
export function summarizeSizeForTutor({
  screen,
  draft,
  completed,
}: {
  screen: SizeScreen;
  draft: SizeDraft;
  completed: boolean;
}): Record<string, unknown> {
  const cleaned = cleanSizeDraft(screen, draft);
  const request = buildSizeRequest(screen, cleaned);

  const controls: ControlSummary[] = screen.controls.map((control) => {
    if (control.type === 'options') {
      const selectedId = cleaned.settings[control.id];
      const chosen =
        control.options.find((option) => option.id === selectedId) ??
        control.options.find((option) => option.id === control.start) ??
        control.options[0];
      return {
        label: control.label ?? 'Choice',
        selected: chosen?.label ?? '',
        choices: control.options.map((option) => option.label),
      };
    }
    if (control.type === 'ticks') {
      const state = isRecord(cleaned.settings[control.id])
        ? (cleaned.settings[control.id] as Record<string, boolean>)
        : {};
      return {
        label: control.label ?? 'Options',
        ticked: control.ticks.filter((tick) => state[tick.id] === true).map((tick) => tick.label),
        unticked: control.ticks.filter((tick) => state[tick.id] !== true).map((tick) => tick.label),
      };
    }
    const raw = cleaned.settings[control.id];
    return {
      label: control.label ?? 'Number',
      value: typeof raw === 'string' ? raw : String(control.start),
    };
  });

  const hasLimit = screen.limitTokens !== undefined;
  const requestParts: RequestPartSummary[] = request.parts.map((part) => ({
    name: part.name,
    ...(hasLimit && part.tokens !== undefined
      ? { size: `about ${part.tokens.toLocaleString('en-US')}` }
      : {}),
    code: part.code,
  }));

  const activeReply = !cleaned.changed ? screen.reply : null;
  const sizeFields =
    screen.limitTokens !== undefined
      ? (() => {
          const percentOfLimit =
            screen.limitTokens > 0
              ? Math.round((request.totalTokens / screen.limitTokens) * 100)
              : 0;
          return {
            size: `About ${request.totalTokens.toLocaleString('en-US')} of ${screen.limitTokens.toLocaleString('en-US')} tokens (about ${percentOfLimit}%)`,
            percentOfLimit,
          };
        })()
      : {};
  const summary: SizeTutorSummary = {
    goal: screen.goal,
    controls,
    ...sizeFields,
    requestParts,
    ...(activeReply !== null
      ? {
          reply: {
            code: activeReply.code,
            why: activeReply.why,
            ...(activeReply.error === true ? { error: true as const } : {}),
            ...(activeReply.addedParts.length > 0
              ? { addedParts: activeReply.addedParts.map((part) => part.name) }
              : {}),
          },
        }
      : {
          reply: null,
          status: screen.reply
            ? 'Controls changed after the last send; waiting for the next send.'
            : 'Not sent yet.',
        }),
  };

  const fits = (candidate: SizeTutorSummary): boolean =>
    JSON.stringify({ ...candidate, completed }).length <= MAX_TUTOR_SUMMARY_CHARS;

  if (fits(summary)) return { ...summary };

  // 1. Drop `code` from `requestParts` (keeping `name` and optional `size`).
  summary.requestParts = summary.requestParts.map(({ name, size }) =>
    size !== undefined ? { name, size } : { name }
  );
  if (fits(summary)) return { ...summary };

  // 2. Drop `choices` from `options` controls (keeping `label` and `selected`).
  summary.controls = summary.controls.map((control) => {
    if ('choices' in control) {
      return { label: control.label, selected: control.selected };
    }
    return control;
  });
  if (fits(summary)) return { ...summary };

  // 3. Truncate `reply.code` with '…' to fit cleanly within budget.
  if (summary.reply) {
    const active = summary.reply;
    const fittedCode = truncateStringToFit(active.code, (candidate) =>
      fits({ ...summary, reply: { ...active, code: candidate } })
    );
    if (fittedCode !== null) {
      summary.reply = { ...active, code: fittedCode };
      return { ...summary };
    }
    if (active.code.length > 1) {
      summary.reply = { ...active, code: '…' };
    }
  }

  // 4. Final safety trim on `reply.why`, `reply.addedParts`, `requestParts`, `controls`, and `goal`.
  if (summary.reply) {
    const active = summary.reply;
    const fittedWhy = truncateStringToFit(active.why, (candidate) =>
      fits({ ...summary, reply: { ...active, why: candidate } })
    );
    if (fittedWhy !== null) {
      summary.reply = { ...active, why: fittedWhy };
      return { ...summary };
    }
    if (active.why.length > 1) {
      summary.reply = { ...active, why: '…' };
    }
    if (summary.reply.addedParts && !fits(summary)) {
      summary.reply = {
        code: summary.reply.code,
        why: summary.reply.why,
        ...(summary.reply.error === true ? { error: true as const } : {}),
      };
      if (fits(summary)) return { ...summary };
    }
  }

  if (!fits(summary) && summary.requestParts.length > 0) {
    summary.requestParts = summary.requestParts.map(({ name, size }) =>
      size !== undefined ? { name: capText(name, 40), size } : { name: capText(name, 40) }
    );
    if (fits(summary)) return { ...summary };

    while (!fits(summary) && summary.requestParts.length > 0) {
      summary.requestParts = summary.requestParts.slice(0, -1);
    }
    if (fits(summary)) return { ...summary };
  }

  if (!fits(summary) && summary.controls.length > 0) {
    summary.controls = summary.controls.map((control) => {
      if ('selected' in control) {
        return { label: capText(control.label, 40), selected: capText(control.selected, 40) };
      }
      if ('ticked' in control) {
        return {
          label: capText(control.label, 40),
          ticked: control.ticked.map((item) => capText(item, 40)),
          ...(control.unticked
            ? { unticked: control.unticked.map((item) => capText(item, 40)) }
            : {}),
        };
      }
      return { label: capText(control.label, 40), value: capText(control.value, 40) };
    });
    if (fits(summary)) return { ...summary };

    summary.controls = summary.controls.map((control) => {
      if ('ticked' in control) {
        return { label: control.label, ticked: control.ticked };
      }
      return control;
    });
    if (fits(summary)) return { ...summary };

    while (!fits(summary) && summary.controls.length > 0) {
      summary.controls = summary.controls.slice(0, -1);
    }
    if (fits(summary)) return { ...summary };
  }

  if (!fits(summary)) {
    const fittedGoal = truncateStringToFit(summary.goal, (candidate) =>
      fits({ ...summary, goal: candidate })
    );
    if (fittedGoal !== null) {
      summary.goal = fittedGoal;
      return { ...summary };
    }
    summary.goal = '…';
  }

  return { ...summary };
}
