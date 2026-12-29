import { MAX_NUMBER_FIELD_CHARS } from './limits';

/**
 * Controls, settings and the author's table: which row belongs to which settings.
 * Pure and free of zod, so the browser can use it too.
 */

export interface OptionsControl {
  type: 'options';
  id: string;
  label?: string;
  options: Array<{ id: string; label: string }>;
  /** Option that is chosen when the Step opens. */
  start: string;
  /** Four cards in one row. Without it, four cards stand two by two. */
  one_row?: boolean;
  /** Stacks option cards one below the other, e.g. for 5 choices in 1.4.2 Step 3. */
  stacked?: boolean;
  /** Shown in the same part of the box as the control above it. */
  joined?: boolean;
}

export interface TicksControl {
  type: 'ticks';
  id: string;
  label?: string;
  ticks: Array<{ id: string; label: string; start: boolean }>;
  joined?: boolean;
}

export interface NumberControl {
  type: 'number';
  id: string;
  label?: string;
  min: number;
  max: number;
  start: number;
  /** Shown below the field when the entry is not a whole number from `min` to `max`. */
  error: string;
  /** Together they cover `min` to `max` without a gap or an overlap. Each counts as one setting. */
  ranges: Array<{ id: string; from: number; to: number }>;
  joined?: boolean;
}

export type LabControl = OptionsControl | TicksControl | NumberControl;

/**
 * What the Learner has set, by control id: an option id, the tick boxes by id, or the text typed
 * into a number field. The text is kept as typed, so a wrong entry is still there after a reload.
 */
export type LabSettings = Record<string, string | Record<string, boolean>>;

/**
 * One value per variable: an options control gives its id and the option id, a number field its id
 * and the range id, and every tick box its own id with "true" or "false".
 */
export type LabValues = Record<string, string>;

/** `when` in content: each key must have one of the values. Several blocks mean "one of these". */
export type LabConditionBlock = Record<string, string | boolean | ReadonlyArray<string | boolean>>;
export type LabCondition = LabConditionBlock | ReadonlyArray<LabConditionBlock>;

export function startSettings(controls: readonly LabControl[]): LabSettings {
  const settings: LabSettings = {};
  for (const control of controls) {
    if (control.type === 'options') settings[control.id] = control.start;
    else if (control.type === 'number') settings[control.id] = String(control.start);
    else {
      settings[control.id] = Object.fromEntries(control.ticks.map((t) => [t.id, t.start]));
    }
  }
  return settings;
}

/** The whole number in a number field, or null when the entry is not allowed. */
export function readNumberEntry(control: NumberControl, entry: unknown): number | null {
  if (typeof entry !== 'string' || !/^\d+$/.test(entry.trim())) return null;
  const value = Number(entry.trim());
  return value >= control.min && value <= control.max ? value : null;
}

/**
 * Settings that fit the controls, taken from whatever a draft holds. An unknown control, option or
 * tick box is ignored, and a missing one falls back to `fallback`. A number entry is kept as typed.
 */
export function cleanSettings(
  controls: readonly LabControl[],
  raw: unknown,
  fallback: LabSettings = startSettings(controls)
): LabSettings {
  const given = isRecord(raw) ? raw : {};
  const settings: LabSettings = {};
  for (const control of controls) {
    const value = given[control.id];
    if (control.type === 'options') {
      settings[control.id] =
        typeof value === 'string' && control.options.some((o) => o.id === value)
          ? value
          : fallback[control.id];
    } else if (control.type === 'number') {
      settings[control.id] =
        typeof value === 'string' ? value.slice(0, MAX_NUMBER_FIELD_CHARS) : fallback[control.id];
    } else {
      const ticks = isRecord(value) ? value : {};
      const before = isRecord(fallback[control.id])
        ? (fallback[control.id] as Record<string, boolean>)
        : {};
      settings[control.id] = Object.fromEntries(
        control.ticks.map((t) => {
          const ticked = ticks[t.id];
          return [t.id, typeof ticked === 'boolean' ? ticked : (before[t.id] ?? t.start)];
        })
      );
    }
  }
  return settings;
}

/** The value of every variable, or null while a number field holds an entry that is not allowed. */
export function settingsToValues(
  controls: readonly LabControl[],
  settings: LabSettings
): LabValues | null {
  const values: LabValues = {};
  for (const control of controls) {
    const value = settings[control.id];
    if (control.type === 'options') {
      if (typeof value !== 'string') return null;
      values[control.id] = value;
    } else if (control.type === 'number') {
      const entry = readNumberEntry(control, value);
      const range = control.ranges.find((r) => entry !== null && entry >= r.from && entry <= r.to);
      if (!range) return null;
      values[control.id] = range.id;
    } else {
      const ticks = isRecord(value) ? value : {};
      for (const tick of control.ticks) values[tick.id] = String(ticks[tick.id] === true);
    }
  }
  return values;
}

/** Numbers the Learner typed, by control id, for texts such as "stopped after {limit} rounds". */
export function numbersInSettings(
  controls: readonly LabControl[],
  settings: LabSettings
): Record<string, number> {
  const numbers: Record<string, number> = {};
  for (const control of controls) {
    if (control.type !== 'number') continue;
    const entry = readNumberEntry(control, settings[control.id]);
    if (entry !== null) numbers[control.id] = entry;
  }
  return numbers;
}

const PLACEHOLDER =
  /\{\s*(?:(\d+)\s*([+-])\s*([a-z][a-z0-9_]*)|([a-z][a-z0-9_]*)(?:\s*([+-])\s*(\d+))?)\s*\}/g;

/**
 * Fills `{id}` with the Learner's number, and supports simple integer offsets:
 * `{N - id}`, `{N + id}`, `{id + N}`, and `{id - N}`.
 */
export function fillNumbers(text: string, numbers: Record<string, number>): string {
  return text.replace(
    PLACEHOLDER,
    (
      whole,
      leftNum: string | undefined,
      leftOp: string | undefined,
      leftId: string | undefined,
      rightId: string | undefined,
      rightOp: string | undefined,
      rightNum: string | undefined
    ) => {
      const id = leftId ?? rightId;
      if (!id) return whole;
      const value = numbers[id];
      if (value === undefined) return whole;
      if (leftNum !== undefined) {
        const n = Number(leftNum);
        return String(leftOp === '+' ? n + value : n - value);
      }
      if (rightNum !== undefined) {
        const n = Number(rightNum);
        return String(rightOp === '+' ? value + n : value - n);
      }
      return String(value);
    }
  );
}

/** Ids used in the placeholders of `text`. */
export function placeholderIds(text: string): string[] {
  const ids: string[] = [];
  for (const m of text.matchAll(PLACEHOLDER)) {
    const id = m[3] ?? m[4];
    if (id) ids.push(id);
  }
  return ids;
}

/** Every value each variable can have, in the order of the controls. */
export function variableDomains(controls: readonly LabControl[]): Array<[string, string[]]> {
  return controls.flatMap((control): Array<[string, string[]]> => {
    if (control.type === 'options') return [[control.id, control.options.map((o) => o.id)]];
    if (control.type === 'number') return [[control.id, control.ranges.map((r) => r.id)]];
    return control.ticks.map((t): [string, string[]] => [t.id, ['true', 'false']]);
  });
}

/** How many combinations the domains have. */
export function countCombinations(domains: ReadonlyArray<readonly [string, readonly string[]]>): number {
  return domains.reduce((product, [, values]) => product * values.length, 1);
}

/** Every combination of the domains. Check `countCombinations` first. */
export function listCombinations(
  domains: ReadonlyArray<readonly [string, readonly string[]]>
): LabValues[] {
  return domains.reduce<LabValues[]>(
    (combos, [id, values]) => combos.flatMap((c) => values.map((v) => ({ ...c, [id]: v }))),
    [{}]
  );
}

function blockHolds(block: LabConditionBlock, values: LabValues): boolean {
  return Object.entries(block).every(([id, wanted]) =>
    (Array.isArray(wanted) ? wanted : [wanted]).some((v) => String(v) === values[id])
  );
}

/** True when the condition holds. No condition always holds. */
export function conditionHolds(when: LabCondition | undefined, values: LabValues): boolean {
  if (when === undefined) return true;
  return Array.isArray(when)
    ? when.some((block: LabConditionBlock) => blockHolds(block, values))
    : blockHolds(when as LabConditionBlock, values);
}

/** The one row of the author's table for these values. The schema makes sure there is exactly one. */
export function findRow<T extends { when?: LabCondition }>(rows: readonly T[], values: LabValues): T {
  const row = rows.find((r) => conditionHolds(r.when, values));
  if (!row) throw new Error(`No row for ${JSON.stringify(values)}`);
  return row;
}

/** Settings that give these values: the start of a range stands for its range. For table tests. */
export function settingsForValues(
  controls: readonly LabControl[],
  values: LabValues
): LabSettings {
  const settings: LabSettings = {};
  for (const control of controls) {
    if (control.type === 'options') settings[control.id] = values[control.id];
    else if (control.type === 'number') {
      const range = control.ranges.find((r) => r.id === values[control.id]);
      settings[control.id] = String(range?.from ?? control.start);
    } else {
      settings[control.id] = Object.fromEntries(
        control.ticks.map((t) => [t.id, values[t.id] === 'true'])
      );
    }
  }
  return settings;
}

/** Same settings, whatever the order of the keys. "3" and " 3" are the same number. */
export function sameSettings(
  controls: readonly LabControl[],
  a: LabSettings,
  b: LabSettings
): boolean {
  return controls.every((control) => {
    const left = a[control.id];
    const right = b[control.id];
    if (control.type === 'ticks') {
      return control.ticks.every(
        (t) => (isRecord(left) && left[t.id] === true) === (isRecord(right) && right[t.id] === true)
      );
    }
    if (control.type === 'number') {
      return String(left ?? '').trim() === String(right ?? '').trim();
    }
    return left === right;
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Controls as the browser gets them. The ranges of a number field stay on the server, because they
 * show at which number the result changes.
 */
export function publicControls(controls: readonly LabControl[]): LabControl[] {
  return controls.map((control) =>
    control.type === 'number' ? { ...control, ranges: [] } : control
  );
}
