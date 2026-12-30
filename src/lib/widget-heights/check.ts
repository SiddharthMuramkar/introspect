import fs from 'node:fs';
import path from 'node:path';
import { readGitRefFileUtf8 } from '@/lib/look-lock/allowed-changes';
import { LOOK_LOCK_VIEWPORTS, type LookLockViewportId } from '@/lib/look-lock/manifest';

export const WIDGET_HEIGHTS_BASELINE_REL_PATH = 'tests/visual/widget-heights.baseline.json' as const;
export const WIDGET_MAX_DEFAULT_HEIGHT_PX = 1140 as const;

export type WidgetHeightsMeasured = Record<LookLockViewportId, Record<string, number>>;

export function widgetHeightsFileName(
  viewportId: LookLockViewportId,
  examCode?: string
): string {
  if (examCode && examCode.trim().length > 0) {
    return `widget-heights-${examCode.trim()}-${viewportId}.json`;
  }
  return `widget-heights-${viewportId}.json`;
}

export function mergePerCourseWidgetHeights(
  perCourse: ReadonlyArray<{ examCode: string; heights: Record<string, number> }>
): Record<string, number> {
  const merged: Record<string, number> = {};
  const ownerByKey = new Map<string, string>();
  for (const entry of perCourse) {
    for (const [key, heightPx] of Object.entries(entry.heights)) {
      const existingOwner = ownerByKey.get(key);
      if (existingOwner !== undefined) {
        throw new Error(
          `Duplicate widget height key "${key}" across courses "${existingOwner}" and "${entry.examCode}"`
        );
      }
      ownerByKey.set(key, entry.examCode);
      merged[key] = heightPx;
    }
  }
  return sortNumberRecord(merged);
}

export function loadMeasuredWidgetHeightsForCourses(params: {
  outputDir: string;
  examCodes: readonly string[];
  viewports?: readonly LookLockViewportId[];
}): WidgetHeightsMeasured {
  const viewports = params.viewports ?? LOOK_LOCK_VIEWPORTS.map((vp) => vp.id);
  const measured = {} as WidgetHeightsMeasured;

  for (const vpId of viewports) {
    const perCourse: Array<{ examCode: string; heights: Record<string, number> }> = [];
    for (const examCode of params.examCodes) {
      const perCoursePath = path.join(params.outputDir, widgetHeightsFileName(vpId, examCode));
      let resolvedPath = perCoursePath;
      if (!fs.existsSync(resolvedPath)) {
        const legacyPath = path.join(params.outputDir, widgetHeightsFileName(vpId));
        if (
          params.examCodes.length === 1 &&
          examCode === 'ccar-f' &&
          fs.existsSync(legacyPath)
        ) {
          resolvedPath = legacyPath;
        } else {
          throw new Error(
            `Missing measured widget heights file for course "${examCode}" at ${perCoursePath}`
          );
        }
      }
      const parsed = JSON.parse(fs.readFileSync(resolvedPath, 'utf8')) as Record<string, number>;
      perCourse.push({ examCode, heights: parsed });
    }
    measured[vpId] = mergePerCourseWidgetHeights(perCourse);
  }

  return measured;
}

export interface WidgetHeightsBaseline {
  schemaVersion: 1;
  maxDefaultHeightPx: number;
  viewports: WidgetHeightsMeasured;
}

export interface WidgetHeightsCheckResult {
  ok: boolean;
  usedInitialBaselineFromHead: boolean;
  checkedCount: number;
  violations: string[];
  message: string;
}

function sortNumberRecord(obj: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of Object.keys(obj).sort()) {
    out[key] = obj[key];
  }
  return out;
}

export function buildWidgetHeightsBaseline(
  measured: WidgetHeightsMeasured
): WidgetHeightsBaseline {
  const viewports = {} as WidgetHeightsMeasured;
  for (const vp of LOOK_LOCK_VIEWPORTS) {
    viewports[vp.id] = sortNumberRecord(measured[vp.id] ?? {});
  }
  return {
    schemaVersion: 1,
    maxDefaultHeightPx: WIDGET_MAX_DEFAULT_HEIGHT_PX,
    viewports,
  };
}

/**
 * Enforces Spec #136 / Ticket #142 Part 7 widget opening-height limits across both laptop viewports:
 * - No widget may open taller than `max(1140, savedHeight)`.
 * - A Step that gets a new widget later (not in saved heights) has a 1,140 px limit.
 * - On PRs where the target branch already has saved heights (`baseBaseline !== null`),
 *   limits are read from `baseBaseline` (never `headBaseline`), and raising or adding any
 *   saved height in `headBaseline` fails the check.
 * - Only when the target branch has no saved heights yet (`baseBaseline === null`) does
 *   the check use `headBaseline`.
 */
export function evaluateWidgetHeights(params: {
  measured: WidgetHeightsMeasured;
  baseBaseline: WidgetHeightsBaseline | null;
  headBaseline: WidgetHeightsBaseline | null;
  maxDefaultHeightPx?: number;
}): WidgetHeightsCheckResult {
  const defaultLimit = params.maxDefaultHeightPx ?? WIDGET_MAX_DEFAULT_HEIGHT_PX;
  const violations: string[] = [];

  const usingBase = params.baseBaseline !== null;
  const authoritative = usingBase ? params.baseBaseline! : params.headBaseline;

  if (!authoritative) {
    return {
      ok: false,
      usedInitialBaselineFromHead: false,
      checkedCount: 0,
      violations: [
        `Missing saved widget heights file (${WIDGET_HEIGHTS_BASELINE_REL_PATH}). Run \`pnpm heights:update\` to record initial heights.`,
      ],
      message: `Widget height check FAILED: missing ${WIDGET_HEIGHTS_BASELINE_REL_PATH}.`,
    };
  }

  if (authoritative.maxDefaultHeightPx > defaultLimit) {
    violations.push(
      `Saved maxDefaultHeightPx (${authoritative.maxDefaultHeightPx}) exceeds allowed default (${defaultLimit}px).`
    );
  }

  // On PRs against a branch that already has saved heights, forbid raising or adding saved heights.
  if (usingBase) {
    if (!params.headBaseline) {
      violations.push(
        `Saved heights file (${WIDGET_HEIGHTS_BASELINE_REL_PATH}) was removed in this pull request.`
      );
    } else {
      if (params.headBaseline.maxDefaultHeightPx > params.baseBaseline!.maxDefaultHeightPx) {
        violations.push(
          `Pull request raised maxDefaultHeightPx from ${params.baseBaseline!.maxDefaultHeightPx}px to ${params.headBaseline.maxDefaultHeightPx}px.`
        );
      }
      for (const vp of LOOK_LOCK_VIEWPORTS) {
        const baseMap = params.baseBaseline!.viewports[vp.id] ?? {};
        const headMap = params.headBaseline.viewports[vp.id] ?? {};
        for (const [key, headVal] of Object.entries(headMap)) {
          const baseVal = baseMap[key];
          if (baseVal === undefined) {
            violations.push(
              `Saved height added in PR for "${key}" at ${vp.id} (${headVal}px). New widgets must fit within ${defaultLimit}px without adding a saved height.`
            );
          } else if (headVal > baseVal) {
            violations.push(
              `Saved height raised in PR for "${key}" at ${vp.id}: was ${baseVal}px, PR changed it to ${headVal}px.`
            );
          }
        }
      }
    }
  }

  // Compare every measured live widget height against max(1140, authoritativeSavedHeight).
  let checkedCount = 0;
  for (const vp of LOOK_LOCK_VIEWPORTS) {
    const liveMap = params.measured[vp.id];
    if (!liveMap || Object.keys(liveMap).length === 0) {
      violations.push(`No measured widget heights were recorded for viewport ${vp.id}.`);
      continue;
    }
    const savedMap = authoritative.viewports[vp.id] ?? {};
    for (const [key, actualPx] of Object.entries(liveMap)) {
      checkedCount += 1;
      const savedPx = savedMap[key];
      const allowedPx = savedPx !== undefined ? Math.max(defaultLimit, savedPx) : defaultLimit;
      if (actualPx > allowedPx) {
        if (savedPx === undefined) {
          violations.push(
            `New widget "${key}" at ${vp.id} opened at ${actualPx}px, exceeding the ${defaultLimit}px limit.`
          );
        } else {
          violations.push(
            `Widget "${key}" at ${vp.id} opened at ${actualPx}px, exceeding its limit of ${allowedPx}px (max(${defaultLimit}px, saved ${savedPx}px)).`
          );
        }
      }
    }
  }

  const ok = violations.length === 0;
  return {
    ok,
    usedInitialBaselineFromHead: !usingBase,
    checkedCount,
    violations,
    message: ok
      ? `Widget height check PASSED (${checkedCount} step-widget measurements across both viewports).`
      : `Widget height check FAILED (${violations.length} violation(s)):\n${violations.map((v) => `  - ${v}`).join('\n')}`,
  };
}

function parseBaselineJson(raw: string, sourceLabel: string): WidgetHeightsBaseline {
  const parsed = JSON.parse(raw) as Partial<WidgetHeightsBaseline>;
  if (
    !parsed ||
    parsed.schemaVersion !== 1 ||
    typeof parsed.maxDefaultHeightPx !== 'number' ||
    !parsed.viewports
  ) {
    throw new Error(`Invalid widget heights baseline JSON in ${sourceLabel}`);
  }
  return parsed as WidgetHeightsBaseline;
}

/**
 * Loads saved widget heights from `baseRef` (on PRs) and from the working tree (`head`),
 * then evaluates live measured heights against the Part 7 rules.
 */
export function checkWidgetHeightsAgainstBase(params: {
  repoRoot: string;
  baseRef: string | null;
  measured: WidgetHeightsMeasured;
}): WidgetHeightsCheckResult {
  const { repoRoot, baseRef, measured } = params;
  const headPath = path.join(repoRoot, WIDGET_HEIGHTS_BASELINE_REL_PATH);
  const headBaseline = fs.existsSync(headPath)
    ? parseBaselineJson(fs.readFileSync(headPath, 'utf8'), headPath)
    : null;

  let baseBaseline: WidgetHeightsBaseline | null = null;
  if (baseRef) {
    const baseRaw = readGitRefFileUtf8(repoRoot, baseRef, WIDGET_HEIGHTS_BASELINE_REL_PATH);
    if (baseRaw !== null) {
      baseBaseline = parseBaselineJson(baseRaw, `${baseRef}:${WIDGET_HEIGHTS_BASELINE_REL_PATH}`);
    }
  }

  return evaluateWidgetHeights({
    measured,
    baseBaseline,
    headBaseline,
  });
}
