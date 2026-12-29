'use client';

import { useEffect, useRef, type ReactNode, type Ref } from 'react';
import { Check, CheckCircle2, CircleDot, Code2, X, XCircle } from 'lucide-react';
import { highlightCodeLine, InlineText, type HighlightLanguage } from '../shared';

/** Boxes of the lab forms: code, reply, result and feedback, in the style of today's widgets. */

export interface CodePart {
  id: string;
  /** Plain name on the line above the code. Left out when the part belongs to the one before. */
  name?: string;
  /** Follows the name in the same style, such as "about 50,000". */
  detail?: string;
  /** May be empty: only the name line is shown then. */
  code: string;
  /** Highlighting language for `code`. Defaults to `'json'`; pass `'plain'` for plain-text parts (#170). */
  language?: HighlightLanguage;
  /** Beside the name: "Read from cache". */
  tag?: ReactNode;
  /** At the right of the part: "Up" and "Down". */
  actions?: ReactNode;
  /** Anchor `followNewest` scrolling to this part instead of the last part (#44, #66, #83). */
  followTarget?: boolean;
}

/**
 * A code box with a plain name above each part. It shows 14 lines (356 px), then scrolls inside.
 * With `followNewest` the newest part comes into view when `parts` changes. The page doesn't move.
 */
function CodeBox({
  label,
  headerRight,
  parts,
  followNewest = false,
  testId,
  boxRef,
}: {
  label: string;
  /** Takes the place of the number of lines. */
  headerRight?: ReactNode;
  parts: readonly CodePart[];
  followNewest?: boolean;
  testId: string;
  boxRef?: Ref<HTMLDivElement>;
}) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const newestRef = useRef<HTMLDivElement | null>(null);
  let lineCount = 0;
  const numbered = parts.map((part) => {
    const lines = part.code === '' ? [] : part.code.split('\n');
    const firstNumber = lineCount + 1;
    lineCount += lines.length;
    return { part, lines, firstNumber };
  });
  const contentKey = parts
    .map((p) => `${p.id}:${p.code.length}:${p.followTarget ? '1' : '0'}`)
    .join('|');
  let followIdx = parts.length - 1;
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    if (parts[i].followTarget) {
      followIdx = i;
      break;
    }
  }

  useEffect(() => {
    const body = bodyRef.current;
    const newest = newestRef.current;
    if (!followNewest || !body || !newest) return;
    const maxScrollTop = Math.max(0, body.scrollHeight - body.clientHeight);
    if (maxScrollTop <= 0) {
      body.scrollTop = 0;
      return;
    }
    const bodyTop = body.getBoundingClientRect().top;
    const rawTarget = body.scrollTop + (newest.getBoundingClientRect().top - bodyTop);
    const desired = Math.max(0, Math.min(maxScrollTop, rawTarget));
    const rows = body.querySelectorAll<HTMLElement>('[data-code-row]');
    let snapped = Math.round(desired);
    if (rows.length > 0) {
      let best = 0;
      for (const row of rows) {
        const rowTop = Math.round(body.scrollTop + (row.getBoundingClientRect().top - bodyTop));
        if (rowTop <= desired + 1) {
          best = rowTop;
        } else {
          break;
        }
      }
      snapped = Math.max(0, Math.min(maxScrollTop, best));
    }
    // Snap onto a whole row top so the first visible line and line number are never sliced.
    body.scrollTop = snapped;
  }, [followNewest, contentKey]);

  return (
    <div
      ref={boxRef}
      data-testid={testId}
      className="overflow-hidden rounded-xl border border-line bg-canvas"
    >
      <div className="flex items-center justify-between gap-2 border-b border-line bg-raised px-3.5 py-2 text-note">
        <span className="inline-flex items-center gap-1.5 font-medium text-ink">
          <Code2 className="size-3.5 shrink-0 text-role-user" aria-hidden="true" />
          {label}
        </span>
        {headerRight ?? (
          <span className="text-note text-ink-faint tabular-nums">
            {lineCount} {lineCount === 1 ? 'line' : 'lines'}
          </span>
        )}
      </div>
      <div className="py-2.5">
        <div
          ref={bodyRef}
          role="region"
          data-code-block="true"
          tabIndex={0}
          aria-label={label}
          className="max-h-[336px] overflow-x-auto overflow-y-auto font-mono text-note leading-6 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        >
          {numbered.map(({ part, lines, firstNumber }, idx) => (
            <div
              key={part.id}
              ref={idx === followIdx ? newestRef : undefined}
              data-testid={`lab-part-${part.id}`}
              className={!followNewest && idx > 0 && part.name !== undefined ? 'mt-2' : undefined}
            >
              {part.name !== undefined && (
                <div data-code-row="true" className="flex min-w-0 px-3 font-sans text-ink-muted">
                  <span aria-hidden="true" className="mr-4 w-7 shrink-0" />
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5">
                    <span className="font-medium">
                      <InlineText text={part.name} />
                    </span>
                    {part.detail && <span className="tabular-nums">{part.detail}</span>}
                    {part.tag}
                    {part.actions && <span className="ml-auto">{part.actions}</span>}
                  </div>
                </div>
              )}
              {lines.map((line, lineIdx) => {
                const indent = /^ +/.exec(line)?.[0].length ?? 0;
                return (
                  <div key={lineIdx} data-code-row="true" className="flex min-w-0 px-3">
                    <span
                      aria-hidden="true"
                      className="mr-4 w-7 shrink-0 select-none text-right text-ink-faint tabular-nums"
                    >
                      {firstNumber + lineIdx}
                    </span>
                    <code
                      style={
                        indent > 0
                          ? { paddingLeft: `${indent}ch`, textIndent: `-${indent}ch` }
                          : undefined
                      }
                      className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere] text-ink"
                    >
                      {highlightCodeLine(line, part.language ?? 'json')}
                    </code>
                    {lineIdx === 0 && part.name === undefined && part.actions && (
                      <span className="ml-3 shrink-0">{part.actions}</span>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** "Your program sends": the messages or parts of the next request. */
export function ProgramSendsBox(props: {
  parts: readonly CodePart[];
  followNewest?: boolean;
  boxRef?: Ref<HTMLDivElement>;
}) {
  return <CodeBox label="Your program sends" testId="lab-program-sends" {...props} />;
}

function splitReplyParts(
  code: string,
  headers?: ReadonlyArray<{ line: number; name: string }>
): CodePart[] {
  if (!headers || headers.length === 0) {
    return [{ id: 'reply', code }];
  }
  const lines = code.split('\n');
  const valid: Array<{ line: number; name: string }> = [];
  for (const header of [...headers].sort((a, b) => a.line - b.line)) {
    if (header.line < 1 || header.line > lines.length) continue;
    if (valid.length > 0 && valid[valid.length - 1].line === header.line) continue;
    valid.push(header);
  }
  if (valid.length === 0) {
    return [{ id: 'reply', code }];
  }
  const parts: CodePart[] = [];
  if (valid[0].line > 1) {
    parts.push({
      id: 'reply-0',
      code: lines.slice(0, valid[0].line - 1).join('\n'),
    });
  }
  for (let i = 0; i < valid.length; i += 1) {
    const start = valid[i].line - 1;
    const end = i + 1 < valid.length ? valid[i + 1].line - 1 : lines.length;
    parts.push({
      id: `reply-${parts.length}`,
      name: valid[i].name,
      code: lines.slice(start, end).join('\n'),
    });
  }
  return parts;
}

/** "Claude replies" with the tag "Example reply". Give it a new `key` for each reply. */
export function ClaudeRepliesBox({
  code,
  headers,
  boxRef,
}: {
  code: string;
  headers?: ReadonlyArray<{ line: number; name: string }>;
  boxRef?: Ref<HTMLDivElement>;
}) {
  return (
    <CodeBox
      label="Claude replies"
      testId="lab-claude-replies"
      boxRef={boxRef}
      parts={splitReplyParts(code, headers)}
      headerRight={
        <span className="inline-flex shrink-0 items-center rounded border border-line bg-surface px-1.5 py-0.5 text-note leading-none font-medium text-ink-muted">
          Example reply
        </span>
      }
    />
  );
}

/** "The API refuses" (#161), in the style of today's "Not quite" box. */
export function ApiErrorBox({
  code,
  why,
  boxRef,
}: {
  code: string;
  why: string;
  boxRef?: Ref<HTMLDivElement>;
}) {
  return (
    <FeedbackBox tone="wrong" title="The API refuses" boxRef={boxRef}>
      <code className="block font-mono text-note whitespace-pre-wrap [overflow-wrap:anywhere] text-ink">
        {code}
      </code>
      <span className="mt-1 block">
        <InlineText text={why} />
      </span>
    </FeedbackBox>
  );
}

/** The feedback of a Quick check: "Correct." in green, "Not quite." in red (#164). */
export function FeedbackBox({
  tone,
  title,
  children,
  boxRef,
}: {
  tone: 'right' | 'wrong';
  title: string;
  children: ReactNode;
  boxRef?: Ref<HTMLDivElement>;
}) {
  const right = tone === 'right';
  const Icon = right ? CheckCircle2 : XCircle;
  return (
    <div
      ref={boxRef}
      data-testid="lab-feedback"
      data-tone={tone}
      className={`flex items-start gap-3 rounded-lg border px-4 py-3 ${
        right ? 'border-ok/40 bg-ok/[0.08]' : 'border-bad/40 bg-bad/[0.08]'
      }`}
    >
      <Icon
        aria-hidden="true"
        className={`mt-0.5 size-5 shrink-0 ${right ? 'text-ok' : 'text-bad'}`}
      />
      <div className="min-w-0 flex-1">
        <p className={`text-body font-semibold ${right ? 'text-ok' : 'text-bad'}`}>{title}</p>
        <div className="mt-1 max-w-[68ch] text-ui break-words text-ink-muted">{children}</div>
      </div>
    </div>
  );
}

/**
 * The result box of the refund rules simulator: one line and one sentence. "neutral" is an old
 * result ("Run again") or the free play after the last round, like the simulator's "Ready" box.
 */
export function ResultBox({
  tone,
  line,
  why,
  boxRef,
  lineRef,
}: {
  tone: 'right' | 'wrong' | 'neutral';
  line: string;
  why?: string;
  boxRef?: Ref<HTMLDivElement>;
  /** The line alone, for the scroll after "Run". */
  lineRef?: Ref<HTMLParagraphElement>;
}) {
  const { box, icon, Icon } = {
    right: { box: 'border-ok/40 bg-ok/[0.08]', icon: 'text-ok', Icon: CheckCircle2 },
    wrong: { box: 'border-bad/45 bg-bad/[0.09]', icon: 'text-bad', Icon: XCircle },
    neutral: { box: 'border-line bg-canvas/70', icon: 'text-ink-muted', Icon: CircleDot },
  }[tone];
  return (
    <div
      ref={boxRef}
      data-testid="lab-result"
      data-tone={tone}
      className={`flex flex-wrap items-start gap-3 rounded-lg border px-4 py-3 text-ui ${box}`}
    >
      <Icon aria-hidden="true" className={`mt-0.5 size-5 shrink-0 ${icon}`} />
      <div className="min-w-0 flex-1 break-words">
        <p
          ref={lineRef}
          className={`${tone !== 'neutral' && why ? 'text-body font-semibold' : 'font-medium'} ${icon}`}
        >
          <InlineText text={line} />
        </p>
        {why && (
          <p className="mt-1 text-ink-muted">
            <InlineText text={why} />
          </p>
        )}
      </div>
    </div>
  );
}

export interface ResultRow {
  id: string;
  title: string;
  /** Second line, there from the start: the example reply or the case. */
  detail?: string | null;
  /** Null before the first run: the row then has no mark. */
  outcome: { right: boolean; text: string; changed: boolean } | null;
}

/**
 * The rows under the result, in the style of the refund rules simulator (#162).
 * Longer lists without details (such as #163 Step 4's seven families) render one line per row.
 */
export function ResultRows({
  rows,
  compact,
  boxRef,
}: {
  rows: readonly ResultRow[];
  compact?: boolean;
  boxRef?: Ref<HTMLOListElement>;
}) {
  const oneLine = compact ?? (rows.length > 4 && rows.every((row) => !row.detail));
  return (
    <ol ref={boxRef} data-testid="lab-rows" className="panel divide-y divide-line overflow-hidden">
      {rows.map(({ id, title, detail, outcome }) => {
        const look = !outcome
          ? ''
          : outcome.right
            ? ' border-l-[3px] border-l-ok'
            : ' border-l-[3px] border-l-bad bg-bad/[0.04]';
        return (
          <li
            key={id}
            data-testid={`lab-row-${id}`}
            data-right={outcome ? String(outcome.right) : undefined}
            className={`relative flex gap-3 px-4 text-ui sm:px-5 ${
              oneLine ? 'items-center py-2' : 'py-3'
            }${look}`}
          >
            {outcome && (
              <span
                aria-hidden="true"
                className={`${oneLine ? '' : 'mt-0.5 '}grid size-5 shrink-0 place-items-center`}
              >
                {outcome.right ? (
                  <Check className="size-5 text-ok" />
                ) : (
                  <X className="size-5 text-bad" />
                )}
              </span>
            )}
            {oneLine ? (
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
                <span className="font-medium text-ink">
                  {outcome && (
                    <span className="sr-only">{outcome.right ? 'Right: ' : 'Wrong: '}</span>
                  )}
                  <InlineText text={title} />
                </span>
                {outcome && (
                  <span className="min-w-0 text-ink-muted wrap-anywhere">
                    <InlineText text={outcome.text} />
                  </span>
                )}
                {outcome?.changed && (
                  <span className="inline-flex items-center rounded-full border border-line bg-raised px-2 py-0.5 text-note font-medium text-ink-muted @md:ml-auto">
                    Changed
                  </span>
                )}
              </div>
            ) : (
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <span className="font-medium text-ink">
                    {outcome && (
                      <span className="sr-only">{outcome.right ? 'Right: ' : 'Wrong: '}</span>
                    )}
                    <InlineText text={title} />
                  </span>
                  {outcome?.changed && (
                    <span className="inline-flex items-center rounded-full border border-line bg-raised px-2 py-0.5 text-note font-medium text-ink-muted @md:ml-auto">
                      Changed
                    </span>
                  )}
                </div>
                {detail && (
                  <p className="mt-1 text-ink-muted wrap-anywhere">
                    <InlineText text={detail} />
                  </p>
                )}
                {outcome && (
                  <p className="mt-1 text-ink-muted wrap-anywhere">
                    <InlineText text={outcome.text} />
                  </p>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** A small tag beside a name or below an answer. */
export function LabTag({
  tone,
  children,
}: {
  tone: 'right' | 'wrong' | 'plain';
  children: ReactNode;
}) {
  const look = {
    right: 'border-ok/40 bg-ok/15 font-semibold text-ok',
    wrong: 'border-bad/40 bg-bad/15 font-semibold text-bad',
    plain: 'border-line bg-raised font-medium text-ink-muted',
  }[tone];
  return (
    <span
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-sans text-note leading-none ${look}`}
    >
      {tone === 'right' && <CheckCircle2 aria-hidden="true" className="size-3.5" />}
      {tone === 'wrong' && <XCircle aria-hidden="true" className="size-3.5" />}
      {children}
    </span>
  );
}

/** "About 52,000 of 200,000 tokens" with the thin bar of the simulators under it (#169). */
export function SizeLine({
  tokens,
  limit,
  boxRef,
}: {
  tokens: number;
  limit: number;
  boxRef?: Ref<HTMLDivElement>;
}) {
  const text = `About ${tokens.toLocaleString('en-US')} of ${limit.toLocaleString('en-US')} tokens`;
  return (
    <div ref={boxRef} data-testid="lab-size-line" className="space-y-1.5">
      <p className="text-note text-ink-muted tabular-nums">{text}</p>
      <div
        role="progressbar"
        aria-label="Size of the request"
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={tokens}
        aria-valuetext={text}
        className="h-1.5 w-full overflow-hidden rounded-full bg-raised"
      >
        <div
          className="h-full rounded-full bg-role-tool transition-all"
          style={{ width: `${Math.min(100, (tokens / limit) * 100)}%` }}
        />
      </div>
    </div>
  );
}
