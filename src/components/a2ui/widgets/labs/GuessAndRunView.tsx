'use client';

import { useRef } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import type { LabControl, LabSettings } from '@/lib/labs/shared/settings';
import {
  canRunGuessAndRun,
  cleanGuessAndRunDraft,
  formatResultLine,
  formatResultWhy,
  isRunOutOfDate,
} from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import { findVerticalScrollContainer } from '@/lib/tutor/scroll-helpers';
import { ResultBox, ResultRows } from './boxes';
import {
  ControlGroup,
  ControlsPanel,
  OptionCards,
  SettingsControls,
  firstFocusableInput,
} from './controls';
import { ASK_ABOUT_RESULT, AskAboutButton, GoalLine, LabActions, LabFrame } from './LabFrame';
import { useLab } from './use-lab';

interface LastChangedControl {
  controlId: string;
  itemTestId?: string;
}

function findLastChangedElement(
  root: HTMLElement | null,
  last: LastChangedControl | null
): HTMLElement | null {
  if (!root || !last) return null;
  const controlEl = root.querySelector<HTMLElement>(
    `[data-testid="lab-control-${last.controlId}"]`
  );
  if (!controlEl) return null;
  if (last.itemTestId) {
    return (
      controlEl.querySelector<HTMLElement>(`[data-testid="${last.itemTestId}"]`) ?? controlEl
    );
  }
  return controlEl;
}

function buildRunAnnouncement(run: NonNullable<GuessAndRunScreen['run']>): string {
  const parts: string[] = [];
  if (run.goalReached) parts.push('Goal reached.');
  const line = formatResultLine(run);
  if (line) parts.push(line);
  const why = formatResultWhy(run);
  if (why) parts.push(why);
  const changedCount = Object.values(run.rows).filter((row) => row.changed).length;
  if (changedCount > 0) {
    parts.push(`${changedCount} ${changedCount === 1 ? 'row' : 'rows'} changed.`);
  }
  return parts.join(' ');
}

/** The "guess_and_run" form on screen (#162). Built from `useLab`, `LabFrame`, `boxes` and `controls`. */
export function GuessAndRunView({ context }: { context: ComponentContext }) {
  const controlsRef = useRef<HTMLDivElement>(null);
  const runBtnRef = useRef<HTMLButtonElement>(null);
  const resultLineRef = useRef<HTMLParagraphElement>(null);
  const lastChangedRef = useRef<LastChangedControl | null>(null);

  const lab = useLab<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>(context, {
    kind: 'what_if_lab',
    cleanDraft: cleanGuessAndRunDraft,
    afterAction: (action, next) => {
      if (action.type === 'reset') {
        lastChangedRef.current = null;
        const firstInput = firstFocusableInput(controlsRef.current);
        return {
          reveal: [firstInput],
          focus: firstInput,
          announce: 'Reset to starting settings.',
        };
      }
      const lastChangedEl = findLastChangedElement(controlsRef.current, lastChangedRef.current);
      lastChangedRef.current = null;
      let revealAnchor: HTMLElement | null = runBtnRef.current;
      if (lastChangedEl && resultLineRef.current) {
        const container = findVerticalScrollContainer(resultLineRef.current);
        const viewHeight = container
          ? container.clientHeight
          : typeof window !== 'undefined'
            ? window.innerHeight
            : 0;
        const viewTop = container ? container.getBoundingClientRect().top : 0;
        const changedRect = lastChangedEl.getBoundingClientRect();
        const resultRect = resultLineRef.current.getBoundingClientRect();
        const span = resultRect.bottom - changedRect.top;
        const maxSpan = viewHeight > 0 ? Math.max(0, viewHeight - 24) : Infinity;
        if (changedRect.top >= viewTop - 1 && span <= maxSpan) {
          revealAnchor = lastChangedEl;
        }
      }
      return {
        reveal: [revealAnchor, resultLineRef.current],
        focus: runBtnRef.current,
        announce: next.screen.run ? buildRunAnnouncement(next.screen.run) : undefined,
      };
    },
  });

  if (!lab) return null;

  const { screen, draft } = lab;
  const outOfDate = isRunOutOfDate(screen, draft);
  const goalReached = screen.run !== null && screen.run.goalReached && !outOfDate;

  const handleSettingChange = (patch: LabSettings, control: LabControl) => {
    let itemTestId: string | undefined;
    if (control.type === 'options') {
      const optionId = patch[control.id];
      itemTestId = typeof optionId === 'string' ? `lab-option-${optionId}` : undefined;
    } else if (control.type === 'ticks') {
      const tickObj = patch[control.id];
      const tickId =
        tickObj && typeof tickObj === 'object' ? Object.keys(tickObj)[0] : undefined;
      itemTestId = tickId ? `lab-tick-${tickId}` : undefined;
    }
    lastChangedRef.current = { controlId: control.id, itemTestId };
    lab.setDraft({ settings: patch });
  };

  return (
    <LabFrame lab={lab} testId="what-if-lab-widget">
      <div className="space-y-3">
        <GoalLine text={screen.goal} reached={goalReached} />
        <div ref={controlsRef}>
          <ControlsPanel>
            <SettingsControls
              controls={screen.controls}
              settings={draft.settings}
              disabled={lab.busy}
              onChange={handleSettingChange}
            />
            <ControlGroup label={screen.guess.label} testId="lab-control-guess">
              <OptionCards
                options={screen.guess.options}
                value={draft.guess}
                disabled={lab.busy}
                onChange={(guess) => lab.setDraft({ guess })}
              />
            </ControlGroup>
          </ControlsPanel>
        </div>
        <LabActions
          lab={lab}
          label="Run"
          busyLabel="Running…"
          actionType="run"
          canAct={canRunGuessAndRun(screen, draft)}
          actionRef={runBtnRef}
        />
        {screen.run &&
          (outOfDate ? (
            <ResultBox tone="neutral" line="Run again" lineRef={resultLineRef} />
          ) : (
            <ResultBox
              tone={screen.run.goalReached ? 'right' : 'wrong'}
              line={formatResultLine(screen.run)}
              why={formatResultWhy(screen.run)}
              lineRef={resultLineRef}
            />
          ))}
        <ResultRows
          rows={screen.rows.map((row) => ({
            id: row.id,
            title: row.title,
            detail: row.detail,
            outcome: screen.run ? (screen.run.rows[row.id] ?? null) : null,
          }))}
        />
        {screen.run && <AskAboutButton lab={lab} prompt={ASK_ABOUT_RESULT} />}
      </div>
    </LabFrame>
  );
}
