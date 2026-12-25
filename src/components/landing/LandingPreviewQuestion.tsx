'use client';

import { useState } from 'react';
import { Check, X } from 'lucide-react';

const PREVIEW_CODE = `for (let turn = 0; turn < 3; turn++) {
  const res = await callClaude(messages);
  const text = extractText(res.content);
  if (text.includes("FINAL_ANSWER")) {
    return text;
  }
  …
}`;

interface PreviewOption {
  id: 'A' | 'B' | 'C' | 'D';
  label: string;
  isCorrect: boolean;
  explanation: string;
}

const PREVIEW_OPTIONS: readonly PreviewOption[] = [
  {
    id: 'A',
    label: 'Tell Claude to print FINAL_ANSWER only after calling three tools',
    isCorrect: false,
    explanation:
      'Prompting for a phrase like FINAL_ANSWER is unreliable: Claude may write it while explaining its plan, and the loop still ignores stop_reason === "max_tokens".',
  },
  {
    id: 'B',
    label: 'Branch strictly on res.stop_reason, with a generous safety cap',
    isCorrect: true,
    explanation:
      'Checking res.stop_reason tells your loop whether Claude wants a tool ("tool_use"), finished normally ("end_turn"), or was cut off ("max_tokens"), while a generous safety cap stops runaway loops without cutting off real work.',
  },
  {
    id: 'C',
    label: 'Keep the 3-turn ceiling and strip assistant text blocks',
    isCorrect: false,
    explanation:
      "A 3-turn ceiling cuts off multi-step lookups, and dropping Claude's messages breaks continuity without fixing text matching or max_tokens truncation.",
  },
  {
    id: 'D',
    label: "Switch tool_choice to 'none' on turn 2",
    isCorrect: false,
    explanation:
      'Turning off tools on a fixed turn stops Claude from finishing whenever an investigation needs more than two tool calls.',
  },
] as const;

export function LandingPreviewQuestion() {
  const [selectedId, setSelectedId] = useState<PreviewOption['id'] | null>(null);
  const selected = PREVIEW_OPTIONS.find((opt) => opt.id === selectedId) ?? null;

  return (
    <figure className="min-w-0">
      <div className="panel overflow-hidden" data-testid="landing-preview-question">
        <p className="border-b border-line px-5 py-3 text-note font-medium text-ink-muted">
          Quick check
        </p>
        <div className="space-y-4 p-5">
          <p className="text-ui text-ink">
            This billing triage agent often exits mid-investigation or returns cut-off answers.
            Which fix directly resolves the loop termination defect?
          </p>
          <pre
            tabIndex={0}
            className="overflow-x-auto rounded-lg bg-canvas px-3.5 py-3 font-mono text-note leading-relaxed text-ink-muted"
          >
            <code className="max-sm:whitespace-pre-wrap max-sm:wrap-anywhere">{PREVIEW_CODE}</code>
          </pre>
          <div role="group" aria-label="Answer choices" className="space-y-2">
            {PREVIEW_OPTIONS.map((option) => {
              const isPicked = selectedId === option.id;
              const resultAttr = isPicked
                ? option.isCorrect
                  ? 'right'
                  : 'wrong'
                : undefined;

              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={isPicked}
                  data-testid={`landing-preview-option-${option.id}`}
                  data-result={resultAttr}
                  onClick={() => setSelectedId(option.id)}
                  className={`choice w-full text-left text-ui transition-colors ${
                    isPicked ? 'bg-raised text-ink' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  <span className="w-4 shrink-0 font-semibold text-accent">{option.id}</span>
                  <span className="min-w-0 flex-1 break-words">{option.label}</span>
                  {isPicked && (
                    <span
                      aria-hidden="true"
                      className={`mt-0.5 shrink-0 ${option.isCorrect ? 'text-ok' : 'text-bad'}`}
                    >
                      {option.isCorrect ? <Check className="size-4" /> : <X className="size-4" />}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div role="status" aria-live="polite" className="empty:hidden">
            {selected && (
              <div
                data-testid="landing-preview-feedback"
                data-correct={selected.isCorrect ? 'true' : 'false'}
                className={`rounded-lg border px-4 py-3 text-ui ${
                  selected.isCorrect
                    ? 'border-ok bg-canvas text-ink'
                    : 'border-bad bg-canvas text-ink'
                }`}
              >
                <p className={`font-semibold ${selected.isCorrect ? 'text-ok' : 'text-bad'}`}>
                  {selected.isCorrect ? 'Right.' : 'Not quite.'}
                </p>
                <p className="mt-1 text-ink-muted">{selected.explanation}</p>
              </div>
            )}
          </div>
        </div>
      </div>
      <figcaption className="mt-3 text-note text-ink-faint">
        From Lesson 1: How an agent knows when to stop
      </figcaption>
    </figure>
  );
}
