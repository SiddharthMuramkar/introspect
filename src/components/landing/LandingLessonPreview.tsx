'use client';

import { useState } from 'react';
import { ArrowDown, ArrowRight, ArrowUpRight, RotateCcw } from 'lucide-react';

export const LANDING_PREVIEW_LESSON_ID = 'topic-1-1-lesson-1' as const;
export const LANDING_PREVIEW_LESSON_TITLE = 'How an agent knows when to stop' as const;
export const LANDING_PREVIEW_STEP_TITLE = 'An agent is a loop' as const;
export const LANDING_PREVIEW_CAPTION =
  'A taste of Lesson 1, with example answers. In the lesson, the Tutor answers whatever you ask.' as const;

export interface LandingPreviewQuestionItem {
  id: 'harness' | 'example';
  question: string;
  answer: string;
}

export const LANDING_PREVIEW_QUESTIONS: readonly LandingPreviewQuestionItem[] = [
  {
    id: 'harness',
    question: 'What does the harness do?',
    answer:
      "It's the program around Claude. Claude asks for a tool, the harness runs it and hands back the result.",
  },
  {
    id: 'example',
    question: 'Show me a real example',
    answer:
      'A customer wants a refund. Claude asks for the order, your code looks it up, and Claude sees it was already refunded. So it skips the refund and replies.',
  },
] as const;

interface PreviewSourceBadge {
  index: number;
  category: string;
  title: string;
}

const PREVIEW_SOURCES: Record<LandingPreviewQuestionItem['id'], readonly PreviewSourceBadge[]> = {
  harness: [
    { index: 1, category: 'Agent SDK', title: 'Agent loop' },
    { index: 2, category: 'Docs', title: 'Handle tool calls' },
  ],
  example: [
    { index: 1, category: 'Research', title: 'Building effective agents' },
    { index: 2, category: 'Docs', title: 'Handle tool calls' },
  ],
};

const IDLE_PREVIEW_SOURCES: readonly PreviewSourceBadge[] = PREVIEW_SOURCES.harness;

const LOOP_STEPS = [
  {
    stepNumber: '1',
    label: 'Claude asks',
    roleLabel: 'Agent',
    roleTextClass: 'text-role-agent',
  },
  {
    stepNumber: '2',
    label: 'your code runs it',
    roleLabel: 'Tool',
    roleTextClass: 'text-role-tool',
  },
  {
    stepNumber: '3',
    label: 'Claude reads the result',
    roleLabel: 'Result',
    roleTextClass: 'text-role-agent',
  },
] as const;

export function LandingLessonPreview() {
  const [selectedId, setSelectedId] = useState<LandingPreviewQuestionItem['id'] | null>(null);
  const selected = LANDING_PREVIEW_QUESTIONS.find((item) => item.id === selectedId) ?? null;

  return (
    <figure className="min-w-0" data-testid="landing-lesson-preview">
      <div className="panel overflow-hidden">
        <div className="grid divide-y divide-line lg:grid-cols-[1.15fr_1fr] lg:divide-x lg:divide-y-0">
          <div className="min-w-0" data-testid="landing-preview-lesson">
            <div className="flex items-center justify-between gap-2 border-b border-line bg-raised px-4 py-2.5 text-note">
              <span className="min-w-0 truncate">
                <span className="font-semibold text-ink">Lesson 1</span>{' '}
                <span aria-hidden="true" className="text-ink-faint">
                  ·
                </span>{' '}
                <span className="text-ink-muted">{LANDING_PREVIEW_LESSON_TITLE}</span>
              </span>
              <span className="shrink-0 text-note font-medium text-ink-faint tabular-nums">
                Step 1 of 4
              </span>
            </div>

            <div className="space-y-4 p-4 sm:p-5">
              <div className="space-y-2">
                <p className="text-body font-semibold text-ink sm:text-title">
                  {LANDING_PREVIEW_STEP_TITLE}
                </p>
                <p className="text-ui leading-relaxed text-pretty text-ink-body">
                  Claude can&apos;t run your code. It asks for a tool, your program runs it and
                  sends back the result, and Claude reads it to decide what to do next. That round
                  trip, repeated until the job is done, is an{' '}
                  <strong className="font-semibold text-ink">agentic loop</strong> — and the
                  program running it is the{' '}
                  <strong className="font-semibold text-ink">harness</strong>.
                </p>
              </div>

              <div
                data-testid="landing-preview-loop"
                className="rounded-lg border border-line bg-canvas p-3 sm:p-4"
              >
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <span className="text-note font-medium text-ink-muted">How one turn works</span>
                  <span className="text-note text-ink-faint tabular-nums">3-step loop</span>
                </div>
                <ol
                  aria-label="How the agentic loop works"
                  className="flex flex-col gap-1.5 sm:flex-row sm:items-stretch sm:gap-2"
                >
                  {LOOP_STEPS.map((step, index) => (
                    <li
                      key={step.label}
                      className="flex flex-col items-center gap-1.5 sm:flex-1 sm:flex-row sm:gap-2"
                    >
                      <span className="flex h-full w-full items-center justify-between gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-left sm:flex-col sm:justify-center sm:gap-1 sm:py-2.5 sm:text-center">
                        <span
                          className={`text-note font-semibold tabular-nums ${step.roleTextClass}`}
                        >
                          {step.stepNumber} · {step.roleLabel}
                        </span>
                        <span className="text-note font-medium text-ink">{step.label}</span>
                      </span>
                      {index < LOOP_STEPS.length - 1 && (
                        <>
                          <ArrowDown
                            aria-hidden="true"
                            className="size-3.5 shrink-0 text-ink-faint sm:hidden"
                          />
                          <ArrowRight
                            aria-hidden="true"
                            className="hidden size-3.5 shrink-0 text-ink-faint sm:block"
                          />
                        </>
                      )}
                    </li>
                  ))}
                </ol>
                <p className="mt-2.5 flex items-center justify-center gap-1.5 border-t border-line pt-2 text-note text-ink-muted">
                  <RotateCcw aria-hidden="true" className="size-3.5 shrink-0 text-ink-faint" />
                  <span>Loops back round until Claude finishes</span>
                </p>
              </div>
            </div>
          </div>

          <div
            className="flex min-w-0 flex-col bg-surface-pane"
            data-testid="landing-preview-tutor"
          >
            <div className="flex items-center justify-between gap-2 border-b border-line bg-raised px-4 py-2.5 text-note">
              <span className="font-semibold text-ink">Tutor</span>
              <span className="text-note text-ink-muted">Grounded in official docs</span>
            </div>

            <div className="flex flex-1 flex-col justify-between gap-4 p-4 sm:p-5">
              <div className="min-h-[16.5rem] space-y-2.5 lg:min-h-[16rem]">
                {!selected && (
                  <div className="rounded-lg border border-line bg-surface p-3.5">
                    <p className="text-ui leading-relaxed text-pretty text-ink-body">
                      Ask a question about this step to see how the Tutor explains it.
                    </p>
                    <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-line pt-2.5">
                      <span aria-hidden="true" className="text-note font-medium text-ink-faint">
                        Sources:
                      </span>
                      <ul
                        aria-label="Sources"
                        className="flex flex-wrap items-center gap-1.5"
                      >
                        {IDLE_PREVIEW_SOURCES.map((source) => (
                          <li key={source.title} className="tag">
                            [{source.index}] {source.title}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                )}

                <div
                  role="status"
                  aria-live="polite"
                  aria-atomic="true"
                  data-testid="landing-preview-tutor-response"
                  className={selected ? 'space-y-2.5' : 'sr-only'}
                >
                  {selected && (
                    <>
                      <p
                        data-testid="landing-preview-tutor-question"
                        className="ml-auto max-w-[92%] rounded-2xl border border-line bg-raised px-3.5 py-2 text-ui font-medium text-ink"
                      >
                        <span className="sr-only">Question: </span>
                        {selected.question}
                      </p>
                      <article
                        data-testid="landing-preview-tutor-answer"
                        className="rounded-lg border border-line bg-surface px-3.5 py-3 text-ui leading-relaxed text-ink-body"
                      >
                        <p className="text-pretty text-ink">
                          <span className="sr-only">Tutor answer: </span>
                          {selected.answer}
                        </p>
                        <ul
                          aria-label="Sources"
                          className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-line pt-2.5"
                        >
                          {PREVIEW_SOURCES[selected.id].map((source) => (
                            <li key={source.title} className="tag">
                              [{source.index}] {source.category} · {source.title}
                            </li>
                          ))}
                        </ul>
                      </article>
                    </>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-note font-medium text-ink-muted">Try asking:</p>
                <div
                  role="group"
                  aria-label="Example Tutor questions"
                  className="flex flex-col gap-2"
                >
                  {LANDING_PREVIEW_QUESTIONS.map((item) => {
                    const isSelected = selectedId === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={isSelected}
                        data-testid={`landing-preview-question-${item.id}`}
                        onClick={() => setSelectedId(isSelected ? null : item.id)}
                        className={`group flex min-h-11 w-full items-center justify-between gap-3 rounded-lg border px-3.5 py-2 text-left text-ui font-medium transition-colors sm:min-h-10 ${
                          isSelected
                            ? 'border-accent bg-raised text-ink ring-1 ring-inset ring-accent'
                            : 'border-line-strong bg-surface text-ink hover:bg-raised'
                        }`}
                      >
                        <span className="min-w-0 flex-1 break-words">{item.question}</span>
                        <ArrowUpRight
                          aria-hidden="true"
                          className={`size-4 shrink-0 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 ${
                            isSelected ? 'text-accent' : 'text-ink-faint group-hover:text-ink'
                          }`}
                        />
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <figcaption
        data-testid="landing-preview-caption"
        className="mt-2.5 text-note text-ink-muted"
      >
        {LANDING_PREVIEW_CAPTION}
      </figcaption>
    </figure>
  );
}
