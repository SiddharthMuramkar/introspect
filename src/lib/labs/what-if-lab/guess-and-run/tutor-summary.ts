import { isRecord } from '../../shared/form';
import { readNumberEntry, type LabControl, type LabSettings } from '../../shared/settings';
import { formatResultWhy, isRunOutOfDate } from './evaluate';
import type { GuessAndRunDraft, GuessAndRunScreen } from './types';

const MAX_TUTOR_SUMMARY_CHARS = 3200;
const STRING_CAPS = [220, 150, 100, 70, 45, 24] as const;

interface TutorRunRow {
  row: string;
  case?: string;
  right?: boolean;
  outcome?: string;
  changed?: true;
}

interface TutorLastRun {
  runNumber: number;
  outOfDate: boolean;
  goalReached: boolean;
  settingsUsed?: string[];
  expected?: string;
  outcome: string;
  why?: string;
  rows: TutorRunRow[];
}

interface TutorSummary {
  goal: string;
  goalReached: boolean;
  currentSettings: string[];
  selectedGuess?: string;
  lastRun: TutorLastRun | null;
  rows?: string[];
}

function describeControlValue(control: LabControl, settings: LabSettings): string {
  const raw = settings[control.id];
  if (control.type === 'number') {
    const parsed = readNumberEntry(control, raw);
    if (parsed !== null) return String(parsed);
    const shown = typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : 'blank';
    return `${shown} (invalid: ${control.error})`;
  }
  if (control.type === 'options') {
    const option = typeof raw === 'string' ? control.options.find((o) => o.id === raw) : undefined;
    return option ? option.label : 'not chosen';
  }
  const ticks = isRecord(raw) ? raw : {};
  return control.ticks
    .map((tick) => `${tick.label}: ${ticks[tick.id] === true ? 'on' : 'off'}`)
    .join(', ');
}

function describeSettings(controls: readonly LabControl[], settings: LabSettings): string[] {
  const items: string[] = [];
  for (const control of controls) {
    const valueText = describeControlValue(control, settings);
    const joinedWithoutLabel = control.joined === true && !control.label;
    if (joinedWithoutLabel && items.length > 0) {
      items[items.length - 1] = `${items[items.length - 1]}; ${valueText}`;
    } else {
      const label = control.label?.trim() || 'Setting';
      items.push(`${label}: ${valueText}`);
    }
  }
  return items;
}

function truncate(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  if (maxChars === 1) return '…';
  return `${text.slice(0, maxChars - 1).trimEnd()}…`;
}

function serializedLength(summary: TutorSummary, completed: boolean): number {
  return JSON.stringify({ ...summary, completed }).length;
}

function trimStrings(summary: TutorSummary, maxChars: number): TutorSummary {
  const next: TutorSummary = {
    goal: truncate(summary.goal, maxChars),
    goalReached: summary.goalReached,
    currentSettings: summary.currentSettings.map((item) => truncate(item, maxChars)),
    ...(summary.selectedGuess !== undefined
      ? { selectedGuess: truncate(summary.selectedGuess, maxChars) }
      : {}),
    lastRun: summary.lastRun
      ? {
          runNumber: summary.lastRun.runNumber,
          outOfDate: summary.lastRun.outOfDate,
          goalReached: summary.lastRun.goalReached,
          ...(summary.lastRun.settingsUsed
            ? {
                settingsUsed: summary.lastRun.settingsUsed.map((item) => truncate(item, maxChars)),
              }
            : {}),
          ...(summary.lastRun.expected !== undefined
            ? { expected: truncate(summary.lastRun.expected, maxChars) }
            : {}),
          outcome: truncate(summary.lastRun.outcome, maxChars),
          ...(summary.lastRun.why !== undefined
            ? { why: truncate(summary.lastRun.why, maxChars) }
            : {}),
          rows: summary.lastRun.rows.map((entry) => ({
            row: truncate(entry.row, maxChars),
            ...(entry.case !== undefined ? { case: truncate(entry.case, maxChars) } : {}),
            ...(entry.right !== undefined ? { right: entry.right } : {}),
            ...(entry.outcome !== undefined ? { outcome: truncate(entry.outcome, maxChars) } : {}),
            ...(entry.changed ? { changed: true as const } : {}),
          })),
        }
      : null,
    ...(summary.rows ? { rows: summary.rows.map((item) => truncate(item, maxChars)) } : {}),
  };
  return next;
}

function fitBudget(
  initial: TutorSummary,
  screen: GuessAndRunScreen,
  completed: boolean
): TutorSummary {
  if (serializedLength(initial, completed) <= MAX_TUTOR_SUMMARY_CHARS) return initial;

  // Stage 1: Drop row case details while preserving titles and outcomes.
  let current: TutorSummary = {
    ...initial,
    ...(initial.rows ? { rows: screen.rows.map((row) => row.title) } : {}),
    lastRun: initial.lastRun
      ? {
          ...initial.lastRun,
          rows: initial.lastRun.rows.map((entry) => {
            const copy = { ...entry };
            delete copy.case;
            return copy;
          }),
        }
      : null,
  };
  if (serializedLength(current, completed) <= MAX_TUTOR_SUMMARY_CHARS) return current;

  // Stage 2: Shorten long strings progressively.
  for (const cap of STRING_CAPS) {
    current = trimStrings(current, cap);
    if (serializedLength(current, completed) <= MAX_TUTOR_SUMMARY_CHARS) return current;
  }

  // Stage 3: Drop secondary fields and shorten lists until guaranteed within budget.
  if (current.lastRun?.settingsUsed) {
    current = { ...current, lastRun: { ...current.lastRun, settingsUsed: undefined } };
    delete current.lastRun!.settingsUsed;
    if (serializedLength(current, completed) <= MAX_TUTOR_SUMMARY_CHARS) return current;
  }

  if (current.lastRun) {
    const rows = [...current.lastRun.rows];
    while (rows.length > 0 && serializedLength({ ...current, lastRun: { ...current.lastRun, rows } }, completed) > MAX_TUTOR_SUMMARY_CHARS) {
      rows.pop();
    }
    current = { ...current, lastRun: { ...current.lastRun, rows } };
    if (serializedLength(current, completed) <= MAX_TUTOR_SUMMARY_CHARS) return current;
  } else if (current.rows) {
    const rows = [...current.rows];
    while (rows.length > 0 && serializedLength({ ...current, rows }, completed) > MAX_TUTOR_SUMMARY_CHARS) {
      rows.pop();
    }
    current = { ...current, rows };
    if (serializedLength(current, completed) <= MAX_TUTOR_SUMMARY_CHARS) return current;
  }

  if (current.lastRun?.why !== undefined) {
    const lastRun = { ...current.lastRun };
    delete lastRun.why;
    current = { ...current, lastRun };
    if (serializedLength(current, completed) <= MAX_TUTOR_SUMMARY_CHARS) return current;
  }

  const settings = [...current.currentSettings];
  while (settings.length > 0 && serializedLength({ ...current, currentSettings: settings }, completed) > MAX_TUTOR_SUMMARY_CHARS) {
    settings.pop();
  }
  current = { ...current, currentSettings: settings };

  return serializedLength(current, completed) <= MAX_TUTOR_SUMMARY_CHARS
    ? current
    : trimStrings(current, 12);
}

/** See `LabForm.tutorSummary`. Keep it under 3,200 characters as JSON: the prompt cuts it there. */
export function summarizeGuessAndRunForTutor(params: {
  screen: GuessAndRunScreen;
  draft: GuessAndRunDraft;
  completed: boolean;
}): Record<string, unknown> {
  const { screen, draft, completed } = params;
  const outOfDate = isRunOutOfDate(screen, draft);
  const currentSettings = describeSettings(screen.controls, draft.settings);
  const selectedGuess =
    draft.guess !== null
      ? screen.guess.options.find((o) => o.id === draft.guess)?.label
      : undefined;

  const summary: TutorSummary =
    screen.run === null
      ? {
          goal: screen.goal,
          goalReached: false,
          currentSettings,
          ...(selectedGuess ? { selectedGuess } : {}),
          lastRun: null,
          rows: screen.rows.map((row) => (row.detail ? `${row.title}: ${row.detail}` : row.title)),
        }
      : {
          goal: screen.goal,
          goalReached: screen.run.goalReached && !outOfDate,
          currentSettings,
          ...(selectedGuess ? { selectedGuess } : {}),
          lastRun: {
            runNumber: screen.run.number,
            outOfDate,
            goalReached: screen.run.goalReached,
            ...(outOfDate
              ? { settingsUsed: describeSettings(screen.controls, screen.run.settings) }
              : {}),
            ...(screen.run.guessed !== null ? { expected: screen.run.guessed } : {}),
            outcome: screen.run.line,
            why: formatResultWhy(screen.run),
            rows: screen.rows.map((row) => {
              const outcome = screen.run!.rows[row.id];
              return {
                row: row.title,
                ...(row.detail ? { case: row.detail } : {}),
                ...(outcome
                  ? {
                      right: outcome.right,
                      outcome: outcome.text,
                      ...(outcome.changed ? { changed: true as const } : {}),
                    }
                  : {}),
              };
            }),
          },
        };

  return fitBudget(summary, screen, completed) as unknown as Record<string, unknown>;
}
