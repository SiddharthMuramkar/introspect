'use client';

import { useState } from 'react';
import { Check, ChevronDown, ChevronRight, CornerDownLeft, RotateCcw } from 'lucide-react';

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

interface PreviewSource {
  index: number;
  category: string;
  title: string;
}

const PREVIEW_SOURCES: Record<LandingPreviewQuestionItem['id'], readonly PreviewSource[]> = {
  harness: [
    { index: 1, category: 'Agent SDK', title: 'Agent loop' },
    { index: 2, category: 'Docs', title: 'Handle tool calls' },
  ],
  example: [
    { index: 1, category: 'Research', title: 'Building effective agents' },
    { index: 2, category: 'Docs', title: 'Handle tool calls' },
  ],
};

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

function PreviewSources({
  sources,
  showCategory = true,
}: {
  sources: readonly PreviewSource[];
  showCategory?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-note text-ink-muted">
      <span aria-hidden="true" className="font-medium">
        Sources
      </span>
      <ul role="list" aria-label="Sources" className="flex flex-wrap gap-x-3 gap-y-1">
        {sources.map((source) => (
          <li key={source.title}>
            <span className="tabular-nums">[{source.index}]</span>{' '}
            {showCategory && `${source.category} · `}
            {source.title}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function LandingLessonPreview() {
  const [selectedId, setSelectedId] = useState<LandingPreviewQuestionItem['id'] | null>(null);
  const selected = LANDING_PREVIEW_QUESTIONS.find((item) => item.id === selectedId) ?? null;

  return (
    <figure className="min-w-0" data-testid="landing-lesson-preview">
      <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-xs">
        <div className="grid lg:grid-cols-[1.15fr_1fr]">
          <div className="min-w-0 bg-surface" data-testid="landing-preview-lesson">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-line px-4 py-2.5 text-note sm:px-5">
              <span className="min-w-0">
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

              <div data-testid="landing-preview-loop">
                <p className="mb-2.5 text-note font-medium text-ink-muted">How one turn works</p>
                <ol
                  role="list"
                  aria-label="How the agentic loop works"
                  className="grid grid-cols-1 gap-y-1 sm:grid-cols-3 sm:gap-x-6 sm:gap-y-0"
                >
                  {LOOP_STEPS.map((step, index) => (
                    <li key={step.label} className="relative flex flex-col">
                      <div className="flex flex-1 flex-col items-center justify-center gap-0.5 rounded-lg border border-line bg-raised px-3 py-2 text-center">
                        <span className={`text-note font-semibold tabular-nums ${step.roleTextClass}`}>
                          {step.stepNumber} · {step.roleLabel}
                        </span>
                        <span className="text-ui text-pretty wrap-anywhere text-ink">
                          {step.label}
                        </span>
                      </div>
                      {index < LOOP_STEPS.length - 1 && (
                        <>
                          <ChevronRight
                            aria-hidden="true"
                            className="pointer-events-none hidden size-4 text-ink-faint sm:absolute sm:-end-5 sm:top-1/2 sm:block sm:-translate-y-1/2"
                          />
                          <ChevronDown
                            aria-hidden="true"
                            className="mx-auto my-0.5 size-3.5 text-ink-faint sm:hidden"
                          />
                        </>
                      )}
                    </li>
                  ))}
                </ol>
                <p className="mt-2.5 flex items-center gap-2 text-note text-ink-muted">
                  <RotateCcw aria-hidden="true" className="size-3.5 shrink-0 text-ink-faint" />
                  <span>Loops back round until Claude finishes</span>
                </p>
              </div>
            </div>
          </div>

          <div
            className="flex min-w-0 flex-col border-t border-line bg-surface-pane lg:border-t-0 lg:border-s"
            data-testid="landing-preview-tutor"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-line px-4 py-2.5 text-note sm:px-5">
              <span className="font-semibold text-ink">Tutor</span>
              <span className="text-note text-ink-muted">Grounded in official docs</span>
            </div>

            <div className="flex flex-1 flex-col justify-between gap-4 p-4 sm:p-5">
              <div className="space-y-3">
                {!selected && (
                  <p className="text-ui leading-relaxed text-pretty text-ink-body">
                    Ask a question about this step to see how the Tutor explains it.
                  </p>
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
                        className="text-ui font-semibold text-pretty text-ink"
                      >
                        <span className="sr-only">Question: </span>
                        {selected.question}
                      </p>
                      <article
                        data-testid="landing-preview-tutor-answer"
                        className="space-y-3 text-ui leading-relaxed text-ink-body"
                      >
                        <p className="text-pretty">
                          <span className="sr-only">Tutor answer: </span>
                          {selected.answer}
                        </p>
                        <PreviewSources sources={PREVIEW_SOURCES[selected.id]} showCategory />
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
                        className={`flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left text-ui font-medium transition-colors sm:pointer-fine:min-h-10 ${
                          isSelected
                            ? 'border-accent bg-selection text-ink'
                            : 'border-line bg-surface text-ink hover:bg-raised-hover'
                        }`}
                      >
                        <span className="min-w-0 break-words">{item.question}</span>
                        {isSelected ? (
                          <Check aria-hidden="true" className="size-4 shrink-0 text-accent" />
                        ) : (
                          <CornerDownLeft
                            aria-hidden="true"
                            className="size-4 shrink-0 text-ink-muted"
                          />
                        )}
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
