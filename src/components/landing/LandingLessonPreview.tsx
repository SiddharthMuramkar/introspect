'use client';

import { useState } from 'react';
import { ArrowDown, ArrowRight, ArrowUpRight, BookOpen, RotateCcw, Sparkles } from 'lucide-react';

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
  badgeClass: string;
}

const PREVIEW_SOURCES: Record<LandingPreviewQuestionItem['id'], readonly PreviewSourceBadge[]> = {
  harness: [
    {
      index: 1,
      category: 'Agent SDK',
      title: 'Agent loop',
      badgeClass: 'border-role-agent/35 bg-role-agent/12 text-role-agent',
    },
    {
      index: 2,
      category: 'Docs',
      title: 'Handle tool calls',
      badgeClass: 'border-role-tool/35 bg-role-tool/12 text-role-tool',
    },
  ],
  example: [
    {
      index: 1,
      category: 'Research',
      title: 'Building effective agents',
      badgeClass: 'border-role-user/35 bg-role-user/12 text-role-user',
    },
    {
      index: 2,
      category: 'Docs',
      title: 'Handle tool calls',
      badgeClass: 'border-role-tool/35 bg-role-tool/12 text-role-tool',
    },
  ],
};

const IDLE_PREVIEW_SOURCES: readonly PreviewSourceBadge[] = PREVIEW_SOURCES.harness;

const LOOP_STEPS = [
  {
    stepNumber: '1',
    label: 'Claude asks',
    roleLabel: 'Agent',
    badgeClass: 'border-role-agent/45 bg-role-agent/12 text-role-agent',
    borderClass: 'border-t-role-agent',
    surfaceClass: 'bg-role-agent/[0.05]',
    dotClass: 'bg-role-agent',
  },
  {
    stepNumber: '2',
    label: 'your code runs it',
    roleLabel: 'Tool',
    badgeClass: 'border-role-tool/45 bg-role-tool/12 text-role-tool',
    borderClass: 'border-t-role-tool',
    surfaceClass: 'bg-role-tool/[0.05]',
    dotClass: 'bg-role-tool',
  },
  {
    stepNumber: '3',
    label: 'Claude reads the result',
    roleLabel: 'Result',
    badgeClass: 'border-role-user/45 bg-role-user/12 text-role-user',
    borderClass: 'border-t-role-user',
    surfaceClass: 'bg-role-user/[0.05]',
    dotClass: 'bg-role-user',
  },
] as const;

export function LandingLessonPreview() {
  const [selectedId, setSelectedId] = useState<LandingPreviewQuestionItem['id'] | null>(null);
  const selected = LANDING_PREVIEW_QUESTIONS.find((item) => item.id === selectedId) ?? null;

  return (
    <figure className="min-w-0" data-testid="landing-lesson-preview">
      <div className="panel relative overflow-hidden border-line shadow-[0_24px_60px_-28px_rgb(0_0_0/0.8)]">
        <div
          aria-hidden="true"
          className="h-[2px] w-full bg-gradient-to-r from-accent/90 via-accent/45 to-accent/10"
        />
        <div className="grid divide-y divide-line lg:grid-cols-[1.15fr_1fr] lg:divide-x lg:divide-y-0">
          <div className="min-w-0" data-testid="landing-preview-lesson">
            <div className="flex items-center justify-between gap-2 border-b border-line bg-raised/45 px-3.5 py-2 text-note sm:px-4 sm:py-2.5">
              <span className="inline-flex min-w-0 items-center gap-2">
                <BookOpen aria-hidden="true" className="size-3.5 shrink-0 text-accent" />
                <span className="truncate">
                  <span className="font-semibold text-accent">Lesson 1</span>{' '}
                  <span aria-hidden="true" className="text-ink-faint">
                    ·
                  </span>{' '}
                  <span className="font-medium text-ink-body">
                    {LANDING_PREVIEW_LESSON_TITLE}
                  </span>
                </span>
              </span>
              <span className="shrink-0 rounded-full border border-line bg-canvas/80 px-2 py-0.5 text-[11px] font-medium text-ink-muted tabular-nums">
                Step 1 of 4
              </span>
            </div>

            <div className="space-y-3 p-3.5 sm:space-y-4 sm:p-5">
              <div className="space-y-1.5 sm:space-y-2">
                <h2 className="text-body font-semibold text-ink sm:text-title">
                  {LANDING_PREVIEW_STEP_TITLE}
                </h2>
                <p className="text-ui leading-relaxed text-ink-body">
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
                className="rounded-lg border border-line bg-canvas p-2.5 sm:p-3.5"
              >
                <div className="mb-2 flex items-center justify-between gap-2 sm:mb-2.5">
                  <span className="text-note font-medium text-ink-muted">How one turn works</span>
                  <span className="text-note text-ink-faint tabular-nums">3-step loop</span>
                </div>
                <ol
                  aria-label="How the agentic loop works"
                  className="flex flex-col gap-1 sm:flex-row sm:items-stretch sm:gap-1.5"
                >
                  {LOOP_STEPS.map((step, index) => (
                    <li
                      key={step.label}
                      className="flex flex-col items-center gap-1 sm:flex-1 sm:flex-row sm:gap-1.5"
                    >
                      <span
                        className={`flex h-full w-full items-center justify-between gap-2 rounded-md border border-line border-t-2 px-2.5 py-1.5 text-left transition-colors sm:flex-col sm:justify-center sm:gap-1.5 sm:py-2.5 sm:text-center ${step.borderClass} ${step.surfaceClass}`}
                      >
                        <span
                          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] leading-none font-semibold tabular-nums ${step.badgeClass}`}
                        >
                          <span
                            aria-hidden="true"
                            className={`size-1.5 rounded-full ${step.dotClass}`}
                          />
                          <span>
                            {step.stepNumber} · {step.roleLabel}
                          </span>
                        </span>
                        <span className="text-note font-semibold text-ink">{step.label}</span>
                      </span>
                      {index < LOOP_STEPS.length - 1 && (
                        <>
                          <ArrowDown
                            aria-hidden="true"
                            className="size-3 shrink-0 text-accent sm:hidden"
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
                <p className="mt-2 flex items-center justify-center gap-1.5 border-t border-line/80 pt-1.5 text-note text-ink-muted sm:mt-2.5 sm:pt-2">
                  <RotateCcw aria-hidden="true" className="size-3.5 shrink-0 text-accent" />
                  <span>Loops back round until Claude finishes</span>
                </p>
              </div>
            </div>
          </div>

          <div
            className="flex min-w-0 flex-col bg-surface-pane"
            data-testid="landing-preview-tutor"
          >
            <div className="flex items-center justify-between gap-2 border-b border-line bg-raised/45 px-3.5 py-2 text-note sm:px-4 sm:py-2.5">
              <span className="inline-flex items-center gap-2 font-semibold text-ink">
                <span
                  aria-hidden="true"
                  className="size-2 shrink-0 rounded-full bg-ok ring-2 ring-ok/20"
                />
                <span>Tutor</span>
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-accent/30 bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent">
                <BookOpen aria-hidden="true" className="size-3 shrink-0" />
                <span>Official docs</span>
              </span>
            </div>

            <div className="flex flex-1 flex-col justify-between gap-3 p-3.5 sm:gap-4 sm:p-5">
              <div className="space-y-2.5">
                {!selected && (
                  <div className="rounded-xl border border-line bg-surface/90 p-3 shadow-[inset_0_1px_0_0_rgb(255_255_255/0.03)] sm:p-3.5">
                    <p className="text-ui leading-relaxed text-ink-body">
                      Ask a question about this step to see how the Tutor explains it.
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-line/80 pt-2 sm:mt-3 sm:pt-2.5">
                      <span className="text-[11px] font-medium text-ink-muted">Grounded in:</span>
                      {IDLE_PREVIEW_SOURCES.map((source) => (
                        <span
                          key={source.title}
                          className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] leading-tight font-medium ${source.badgeClass}`}
                        >
                          <span className="font-semibold tabular-nums">[{source.index}]</span>
                          <span>{source.title}</span>
                        </span>
                      ))}
                    </div>
                  </div>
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
                        className="ml-auto max-w-[92%] rounded-2xl border border-accent/25 bg-raised px-3.5 py-2 text-ui font-medium text-ink"
                      >
                        {selected.question}
                      </p>
                      <p
                        data-testid="landing-preview-tutor-answer"
                        className="rounded-xl border border-line bg-surface/95 px-3.5 py-3 text-ui leading-relaxed text-ink-body shadow-[inset_0_1px_0_0_rgb(255_255_255/0.03)]"
                      >
                        <span
                          aria-hidden="true"
                          className="mb-1.5 flex items-center justify-between gap-2"
                        >
                          <span className="inline-flex items-center gap-1.5 text-note font-semibold text-accent">
                            <Sparkles aria-hidden="true" className="size-3.5 shrink-0" />
                            <span>Tutor</span>
                          </span>
                          <span className="rounded-md border border-code-line bg-code-bg px-1.5 py-0.5 text-[11px] font-medium text-code-ink">
                            Verified docs
                          </span>
                        </span>
                        <span className="text-ink">{selected.answer}</span>
                        <span
                          aria-hidden="true"
                          className="ml-1 inline-flex items-center rounded border border-accent/40 bg-raised px-1 py-0.5 align-baseline text-[11px] leading-none font-semibold text-accent tabular-nums"
                        >
                          1
                        </span>
                        <span className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-line/80 pt-2.5">
                          {PREVIEW_SOURCES[selected.id].map((source) => (
                            <span
                              key={source.title}
                              className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] leading-tight font-medium ${source.badgeClass}`}
                            >
                              <span className="font-semibold tabular-nums">[{source.index}]</span>
                              <span>
                                {source.category} · {source.title}
                              </span>
                            </span>
                          ))}
                        </span>
                      </p>
                    </>
                  )}
                </div>
              </div>

              <div className="space-y-1.5 sm:space-y-2">
                <p className="text-note font-medium text-ink-muted">Try asking:</p>
                <div
                  role="group"
                  aria-label="Example Tutor questions"
                  className="flex flex-col gap-1.5 sm:gap-2"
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
                        className={`group flex min-h-11 w-full items-center justify-between gap-3 rounded-lg border px-3.5 py-2 text-left text-ui font-medium transition-colors sm:min-h-10 ${
                          isSelected
                            ? 'border-accent/75 bg-accent/12 text-ink shadow-[inset_0_1px_0_0_rgb(252_224_177/0.12)]'
                            : 'border-line bg-surface/95 text-ink hover:border-accent/55 hover:bg-raised'
                        }`}
                      >
                        <span className="min-w-0 flex-1 break-words">{item.question}</span>
                        <ArrowUpRight
                          aria-hidden="true"
                          className={`size-4 shrink-0 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 ${
                            isSelected
                              ? 'text-accent'
                              : 'text-ink-muted group-hover:text-accent'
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
        className="mt-2 text-note text-ink-muted sm:mt-2.5"
      >
        {LANDING_PREVIEW_CAPTION}
      </figcaption>
    </figure>
  );
}
