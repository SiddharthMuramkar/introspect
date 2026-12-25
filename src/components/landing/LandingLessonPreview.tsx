'use client';

import { useState } from 'react';
import { ArrowDown, ArrowRight, RotateCcw } from 'lucide-react';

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

const LOOP_STEPS = [
  'Claude asks',
  'your code runs it',
  'Claude reads the result',
] as const;

export function LandingLessonPreview() {
  const [selectedId, setSelectedId] = useState<LandingPreviewQuestionItem['id'] | null>(null);
  const selected = LANDING_PREVIEW_QUESTIONS.find((item) => item.id === selectedId) ?? null;

  return (
    <figure className="min-w-0" data-testid="landing-lesson-preview">
      <div className="panel overflow-hidden">
        <div className="grid divide-y divide-line lg:grid-cols-[1.15fr_1fr] lg:divide-x lg:divide-y-0">
          <div className="min-w-0" data-testid="landing-preview-lesson">
            <div className="border-b border-line px-4 py-2.5 text-note font-medium text-ink-muted">
              Lesson 1 · {LANDING_PREVIEW_LESSON_TITLE}
            </div>
            <div className="space-y-3.5 p-4 sm:p-5">
              <h2 className="text-body font-semibold text-ink sm:text-title">
                {LANDING_PREVIEW_STEP_TITLE}
              </h2>
              <p className="text-ui text-ink-muted">
                Claude can&apos;t run your code. It asks for a tool, your program runs it and sends
                back the result, and Claude reads it to decide what to do next. That round trip,
                repeated until the job is done, is an{' '}
                <strong className="font-semibold text-ink">agentic loop</strong> — and the program
                running it is the <strong className="font-semibold text-ink">harness</strong>.
              </p>

              <div
                data-testid="landing-preview-loop"
                className="rounded-lg border border-line bg-canvas p-3"
              >
                <ol
                  aria-label="How the agentic loop works"
                  className="flex flex-col gap-1.5 sm:flex-row sm:items-center"
                >
                  {LOOP_STEPS.map((label, index) => (
                    <li
                      key={label}
                      className="flex flex-col items-center gap-1.5 sm:flex-1 sm:flex-row"
                    >
                      <span className="flex w-full items-center justify-center rounded-md border border-line bg-raised px-2.5 py-2 text-center text-note font-medium text-ink">
                        {label}
                      </span>
                      {index < LOOP_STEPS.length - 1 && (
                        <>
                          <ArrowDown
                            aria-hidden="true"
                            className="size-3.5 shrink-0 text-accent sm:hidden"
                          />
                          <ArrowRight
                            aria-hidden="true"
                            className="hidden size-3.5 shrink-0 text-accent sm:block"
                          />
                        </>
                      )}
                    </li>
                  ))}
                </ol>
                <p className="mt-2.5 flex items-center justify-center gap-1.5 border-t border-line pt-2 text-note text-ink-muted">
                  <RotateCcw aria-hidden="true" className="size-3.5 shrink-0 text-accent" />
                  <span>Loops back round until Claude finishes</span>
                </p>
              </div>
            </div>
          </div>

          <div className="flex min-w-0 flex-col" data-testid="landing-preview-tutor">
            <div className="border-b border-line px-4 py-2.5 text-note font-medium text-ink-muted">
              Tutor
            </div>
            <div className="flex flex-1 flex-col justify-between gap-3.5 p-4 sm:p-5">
              <div className="space-y-2.5">
                {!selected && (
                  <p className="text-ui text-ink-muted">
                    Ask a question about this step to see how the Tutor explains it.
                  </p>
                )}

                <div
                  role="status"
                  aria-live="polite"
                  aria-atomic="true"
                  data-testid="landing-preview-tutor-response"
                  className="space-y-2.5 empty:hidden"
                >
                  {selected && (
                    <>
                      <p
                        data-testid="landing-preview-tutor-question"
                        className="ml-auto max-w-[92%] rounded-lg bg-raised px-3.5 py-2 text-ui font-medium text-ink"
                      >
                        {selected.question}
                      </p>
                      <p
                        data-testid="landing-preview-tutor-answer"
                        className="rounded-lg border border-line bg-canvas px-3.5 py-2.5 text-ui text-ink"
                      >
                        {selected.answer}
                      </p>
                    </>
                  )}
                </div>
              </div>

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
                      onClick={() => setSelectedId(item.id)}
                      className={`flex min-h-11 w-full items-center justify-between gap-3 rounded-lg border px-3.5 py-2 text-left text-ui font-medium transition-colors sm:min-h-10 ${
                        isSelected
                          ? 'border-accent bg-canvas text-ink'
                          : 'border-line bg-raised text-ink hover:border-ink-faint'
                      }`}
                    >
                      <span className="min-w-0 flex-1 break-words">{item.question}</span>
                      <ArrowRight
                        aria-hidden="true"
                        className="size-4 shrink-0 text-accent"
                      />
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>

      <figcaption
        data-testid="landing-preview-caption"
        className="mt-2.5 text-note text-ink-faint"
      >
        {LANDING_PREVIEW_CAPTION}
      </figcaption>
    </figure>
  );
}
