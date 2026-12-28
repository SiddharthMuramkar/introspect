import { z } from 'zod';
import type { LabWidgetKind } from './kinds';
import { getLabForm } from './registry';
import {
  isRecord,
  LAB_CHANGED_ELSEWHERE_MESSAGE,
  LabActionError,
  type LabState,
} from './shared/form';

/**
 * What every lab form shares on the server: opening, one action, the draft and the Tutor's view.
 * The surface code calls these four functions and knows nothing about forms.
 */

/** Keys of a lab surface's state. `lab` is server-written, `labDraft` is the Learner's. */
export interface LabSurfaceFields {
  lab: LabState;
  labDraft: Record<string, unknown>;
  completed: boolean;
}

const ResetActionSchema = z.object({ type: z.literal('reset') }).strict();

const LabActionArgsSchema = z.object({
  action: z.record(z.string(), z.unknown()),
  labDraft: z.record(z.string(), z.unknown()).default({}),
  /** `lab.actionCount` that the Learner saw. An older one means another tab has moved on. */
  actionCount: z.number().int().min(0),
});

function readLabState(state: Record<string, unknown>): LabState {
  const lab = state.lab;
  if (!isRecord(lab) || typeof lab.form !== 'string' || typeof lab.actionCount !== 'number') {
    throw new LabActionError('This exercise has no saved state', 400);
  }
  return lab as unknown as LabState;
}

function readLabSecret(secrets: Record<string, unknown> | null): Record<string, unknown> {
  if (!isRecord(secrets?.lab)) throw new LabActionError('This exercise has no results', 400);
  return secrets.lab;
}

export function openLab(kind: LabWidgetKind, lab: { form: string }): LabSurfaceFields {
  const opened = getLabForm(kind, lab.form).open(lab);
  return {
    lab: { form: lab.form, actionCount: 0, lastSubmissionId: null, screen: opened.screen },
    labDraft: opened.draft,
    completed: false,
  };
}

/** Merges a draft patch into the saved draft. Ids that this screen doesn't have are dropped. */
export function mergeLabDraft(
  kind: LabWidgetKind,
  state: Record<string, unknown>,
  patch: unknown
): Record<string, unknown> {
  const { form, screen } = readLabState(state);
  return getLabForm(kind, form).cleanDraft(screen, mergeRecords(state.labDraft, patch));
}

export function runLabAction(params: {
  kind: LabWidgetKind;
  state: Record<string, unknown>;
  secrets: Record<string, unknown> | null;
  args: Record<string, unknown>;
  submissionId: string;
}): LabSurfaceFields {
  const { kind, state, submissionId } = params;
  const parsed = LabActionArgsSchema.safeParse(params.args);
  if (!parsed.success) throw new LabActionError('Invalid lab action', 400);
  const args = parsed.data;

  const saved = readLabState(state);
  const lab = readLabSecret(params.secrets);
  if (args.actionCount !== saved.actionCount || saved.form !== lab.form) {
    throw new LabActionError(LAB_CHANGED_ELSEWHERE_MESSAGE, 409);
  }

  const progress = {
    form: saved.form,
    actionCount: saved.actionCount + 1,
    lastSubmissionId: submissionId,
  };
  if (ResetActionSchema.safeParse(args.action).success) {
    const opened = openLab(kind, lab as { form: string });
    return { ...opened, lab: { ...opened.lab, ...progress } };
  }

  const form = getLabForm(kind, saved.form);
  const action = form.actionSchema.safeParse(args.action);
  if (!action.success) throw new LabActionError('Invalid lab action', 400);
  const step = form.act({
    lab,
    screen: saved.screen,
    draft: mergeLabDraft(kind, state, args.labDraft),
    action: action.data,
  });
  return {
    lab: { ...progress, screen: step.screen },
    labDraft: step.draft,
    completed: step.completed,
  };
}

/** What the Tutor's prompt says about a lab. An unreadable state gives an empty summary. */
export function summarizeLabForTutor(
  kind: LabWidgetKind,
  state: Record<string, unknown>
): Record<string, unknown> {
  try {
    const { form, screen } = readLabState(state);
    const completed = state.completed === true;
    return {
      ...getLabForm(kind, form).tutorSummary({
        screen,
        draft: mergeLabDraft(kind, state, {}),
        completed,
      }),
      completed,
    };
  } catch {
    return {};
  }
}

/** Nested objects merge key by key. Lists and single values are replaced. */
function mergeRecords(base: unknown, patch: unknown): Record<string, unknown> {
  const merged: Record<string, unknown> = isRecord(base) ? { ...base } : {};
  if (!isRecord(patch)) return merged;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || key === '__proto__') continue;
    merged[key] = isRecord(value) && isRecord(merged[key]) ? mergeRecords(merged[key], value) : value;
  }
  return merged;
}
