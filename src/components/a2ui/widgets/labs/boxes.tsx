'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { Check, CheckCircle2, CircleDot, RotateCcw, X, XCircle } from 'lucide-react';
import {
  highlightCodeLine,
  InlineText,
  WIDGET_ROLE_META,
  type HighlightLanguage,
  type WidgetRoleKey,
} from '../shared';
import { plainLabText } from './LabFrame';

/** Boxes of the lab forms: code, reply, result and feedback, in the Apple Inset Grouped language. */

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
  /** Restrained 6px semantic role dot beside the part name. */
  roleDot?: WidgetRoleKey;
  /** Adds subtle row-group hover feedback for movable blocks. */
  hoverable?: boolean;
  /** Optional divider rendered immediately before this part (e.g. prompt cache prefix break). */
  dividerBefore?: ReactNode;
}

/** Parses inline backtick spans into real `.prose-code` chips so literal backticks never show. */
function renderBacktickChips(text: string): ReactNode {
  const segments = text.split(/(`[^`\n]+`)/g);
  if (segments.length === 1) return text;
  return segments.map((segment, index) =>
    segment.startsWith('`') && segment.endsWith('`') && segment.length >= 2 ? (
      <code key={index} className="prose-code">
        {segment.slice(1, -1)}
      </code>
    ) : (
      segment
    )
  );
}

/**
 * A code box with a plain name above each part. It shows 14 lines (336 px), then scrolls inside.
 * With `followNewest` the newest part comes into view when `parts` changes. The page doesn't move.
 */
function CodeBox({
  label,
  headerRight,
  parts,
  followNewest = false,
  maxHeightClass = 'max-h-[336px]',
  testId,
  boxRef,
}: {
  label: string;
  /** Takes the place of the number of lines. */
  headerRight?: ReactNode;
  parts: readonly CodePart[];
  followNewest?: boolean;
  maxHeightClass?: string;
  testId: string;
  boxRef?: Ref<HTMLDivElement>;
}) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const newestRef = useRef<HTMLDivElement | null>(null);
  const [scrollState, setScrollState] = useState({
    scrollable: false,
    top: false,
    bottom: false,
  });

  const updateScrollState = useCallback(() => {
    const body = bodyRef.current;
    if (!body) return;
    const scrollable = body.scrollHeight > body.clientHeight + 1;
    const top = scrollable && body.scrollTop > 2;
    const bottom = scrollable && body.scrollTop + body.clientHeight < body.scrollHeight - 2;
    setScrollState((prev) =>
      prev.scrollable === scrollable && prev.top === top && prev.bottom === bottom
        ? prev
        : { scrollable, top, bottom }
    );
  }, []);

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
    if (!body) return;
    updateScrollState();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateScrollState);
    observer.observe(body);
    return () => observer.disconnect();
  }, [contentKey, updateScrollState]);

  useEffect(() => {
    const body = bodyRef.current;
    const newest = newestRef.current;
    if (!followNewest || !body || !newest) return;
    const maxScrollTop = Math.max(0, body.scrollHeight - body.clientHeight);
    if (maxScrollTop <= 0) {
      body.scrollTop = 0;
      updateScrollState();
      return;
    }
    const bodyTop = body.getBoundingClientRect().top;
    const targetEl = newest.querySelector<HTMLElement>('[data-code-row]') ?? newest;
    const rawTarget = body.scrollTop + (targetEl.getBoundingClientRect().top - bodyTop);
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
    updateScrollState();
  }, [followNewest, contentKey, updateScrollState]);

  const showLineRanges = parts.length > 1;

  return (
    <div
      ref={boxRef}
      data-testid={testId}
      className="overflow-hidden rounded-xl border border-code-line bg-code-bg forced-colors:border-[ButtonBorder]"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-code-line bg-raised px-3.5 py-1.5 text-note forced-colors:border-[ButtonBorder]">
        <span className="font-medium text-ink">{label}</span>
        {headerRight ?? (
          <span className="inline-flex items-center gap-1.5 text-note text-ink-muted tabular-nums">
            <span>
              {lineCount} {lineCount === 1 ? 'line' : 'lines'}
            </span>
            {scrollState.bottom && <span className="text-ink-faint">· Scroll</span>}
          </span>
        )}
      </div>
      <div className="py-2 relative">
        <div
          ref={bodyRef}
          role="region"
          data-code-block="true"
          tabIndex={scrollState.scrollable ? 0 : undefined}
          aria-label={label}
          onScroll={updateScrollState}
          className={`${maxHeightClass} overflow-y-auto overscroll-contain font-mono text-note leading-[1.85] outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent`}
        >
          {numbered.map(({ part, lines, firstNumber }, idx) => {
            const spacingClass =
              idx > 0 && part.name !== undefined ? (followNewest ? 'pt-2' : 'mt-2') : '';
            const hoverClass = part.hoverable
              ? 'rounded-lg transition-colors hover:bg-raised-hover'
              : '';
            const partClass = [spacingClass, hoverClass].filter(Boolean).join(' ') || undefined;
            const rangeLabel =
              showLineRanges && lines.length > 1 && !part.detail
                ? `L${firstNumber}–${firstNumber + lines.length - 1}`
                : null;
            return (
              <div
                key={part.id}
                ref={idx === followIdx ? newestRef : undefined}
                data-testid={`lab-part-${part.id}`}
                className={partClass}
              >
                {part.dividerBefore}
                {part.name !== undefined && (
                  <div data-code-row="true" className="flex min-w-0 px-3 font-sans text-ink-muted">
                    <span aria-hidden="true" className="mr-4 w-7 shrink-0" />
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1.5">
                      {part.roleDot && (
                        <span
                          aria-hidden="true"
                          className={`size-1.5 shrink-0 rounded-full forced-colors:bg-[Highlight] ${WIDGET_ROLE_META[part.roleDot].dotClass}`}
                        />
                      )}
                      <span className="font-medium text-ink-body">
                        <InlineText text={part.name} />
                      </span>
                      {part.detail && (
                        <span className="text-ink-faint tabular-nums">{part.detail}</span>
                      )}
                      {rangeLabel && (
                        <span className="hidden text-ink-faint tabular-nums @sm:inline">
                          {rangeLabel}
                        </span>
                      )}
                      {part.tag}
                      {part.actions && <span className="ml-auto">{part.actions}</span>}
                    </div>
                  </div>
                )}
                {lines.map((line, lineIdx) => {
                  const indent = /^ +/.exec(line)?.[0].length ?? 0;
                  const hasInlineActions =
                    lineIdx === 0 && part.name === undefined && Boolean(part.actions);
                  const codeStyle =
                    indent > 0
                      ? { paddingLeft: `${indent}ch`, textIndent: `-${indent}ch` }
                      : undefined;
                  if (hasInlineActions) {
                    return (
                      <div
                        key={lineIdx}
                        data-code-row="true"
                        className="grid min-w-0 grid-cols-[1.75rem_minmax(0,1fr)] gap-x-4 px-3 @md:flex @md:items-start @md:gap-x-0"
                      >
                        <div className="col-span-2 mb-1 flex items-center justify-end font-sans @md:order-3 @md:mb-0 @md:ml-3 @md:shrink-0">
                          {part.actions}
                        </div>
                        <span
                          aria-hidden="true"
                          className="w-7 shrink-0 select-none text-right font-sans text-ink-muted tabular-nums @md:order-1 @md:mr-4"
                        >
                          {firstNumber + lineIdx}
                        </span>
                        <code
                          style={codeStyle}
                          className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] text-ink @md:order-2 @md:flex-1"
                        >
                          {highlightCodeLine(line, part.language ?? 'json')}
                        </code>
                      </div>
                    );
                  }
                  return (
                    <div key={lineIdx} data-code-row="true" className="flex min-w-0 px-3">
                      <span
                        aria-hidden="true"
                        className="mr-4 w-7 shrink-0 select-none text-right font-sans text-ink-muted tabular-nums"
                      >
                        {firstNumber + lineIdx}
                      </span>
                      <code
                        style={codeStyle}
                        className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere] text-ink"
                      >
                        {highlightCodeLine(line, part.language ?? 'json')}
                      </code>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-0 top-0 h-5 bg-linear-to-b from-code-bg to-transparent transition-opacity duration-150 forced-colors:hidden ${
            scrollState.top ? 'opacity-100' : 'opacity-0'
          }`}
        />
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-linear-to-t from-code-bg to-transparent transition-opacity duration-150 forced-colors:hidden ${
            scrollState.bottom ? 'opacity-100' : 'opacity-0'
          }`}
        />
      </div>
    </div>
  );
}

/** "Your program sends": the messages or parts of the next request. */
export function ProgramSendsBox(props: {
  parts: readonly CodePart[];
  followNewest?: boolean;
  maxHeightClass?: string;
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
      roleDot: 'agent',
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
      headerRight={<span className="text-ink-muted">Example reply</span>}
    />
  );
}

/** "The API refuses" (#161), styled calmly with inline backticks rendered as real `.prose-code` chips. */
export function ApiErrorBox({
  code,
  why,
  boxRef,
}: {
  code: string;
  why: string;
  boxRef?: Ref<HTMLDivElement>;
}) {
  const hasBackticks = /`[^`\n]+`/.test(code);
  return (
    <FeedbackBox tone="wrong" title="The API refuses" boxRef={boxRef}>
      {hasBackticks ? (
        <p className="mt-1 text-note whitespace-pre-wrap [overflow-wrap:anywhere] text-ink-body">
          {renderBacktickChips(code)}
        </p>
      ) : (
        <code className="mt-1 block font-mono text-note whitespace-pre-wrap [overflow-wrap:anywhere] text-code-ink">
          {code}
        </code>
      )}
      {why && (
        <span className="mt-1.5 block text-ink-body">
          <InlineText text={why} />
        </span>
      )}
    </FeedbackBox>
  );
}

function StatusCallout({
  tone,
  testId,
  prominentTitle,
  title,
  children,
  boxRef,
  lineRef,
}: {
  tone: 'right' | 'wrong' | 'neutral';
  testId: 'lab-feedback' | 'lab-result';
  prominentTitle: boolean;
  title: ReactNode;
  children?: ReactNode;
  boxRef?: Ref<HTMLDivElement>;
  lineRef?: Ref<HTMLParagraphElement>;
}) {
  const { surface, icon, Icon } = {
    right: {
      surface: 'border-ok/35 bg-ok-soft',
      icon: 'text-ok',
      Icon: CheckCircle2,
    },
    wrong: {
      surface: 'border-bad/40 bg-bad-soft',
      icon: 'text-bad',
      Icon: XCircle,
    },
    neutral: {
      surface: 'border-line bg-raised',
      icon: 'text-ink-muted',
      Icon: CircleDot,
    },
  }[tone];
  return (
    <div
      ref={boxRef}
      data-testid={testId}
      data-tone={tone}
      className={`flex items-start gap-3 rounded-xl border px-3.5 py-2.5 text-ui forced-colors:border-[ButtonBorder] ${surface}`}
    >
      <Icon aria-hidden="true" className={`mt-0.5 size-5 shrink-0 ${icon}`} />
      <div className="min-w-0 max-w-[68ch] flex-1 break-words">
        <p
          ref={lineRef}
          className={`${prominentTitle ? 'text-body font-semibold' : 'font-medium'} ${icon}`}
        >
          {title}
        </p>
        {children}
      </div>
    </div>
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
  return (
    <StatusCallout
      tone={tone}
      testId="lab-feedback"
      prominentTitle
      title={title}
      boxRef={boxRef}
    >
      <div className="mt-1 text-ui text-ink-body">{children}</div>
    </StatusCallout>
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
  return (
    <StatusCallout
      tone={tone}
      testId="lab-result"
      prominentTitle={tone !== 'neutral' && Boolean(why)}
      title={<InlineText text={line} />}
      boxRef={boxRef}
      lineRef={lineRef}
    >
      {why && (
        <p className="mt-1 text-ink-body">
          <InlineText text={why} />
        </p>
      )}
    </StatusCallout>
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
 * The rows under the result, in the Apple Inset Grouped card language (#162).
 * Longer lists without details (such as #163 Step 4's seven families) render one line per row.
 */
export function ResultRows({
  rows,
  compact,
  stale = false,
  boxRef,
}: {
  rows: readonly ResultRow[];
  compact?: boolean;
  /** Keeps outcomes from a previous run when settings changed (`outOfDate`). */
  stale?: boolean;
  boxRef?: Ref<HTMLOListElement>;
}) {
  const oneLine = compact ?? (rows.length > 4 && rows.every((row) => !row.detail));
  return (
    <ol
      ref={boxRef}
      data-testid="lab-rows"
      data-stale={stale ? 'true' : undefined}
      className={`overflow-hidden rounded-xl border border-line divide-y divide-line forced-colors:border-[ButtonBorder] ${
        stale ? 'bg-surface-pane' : 'bg-surface shadow-[var(--shadow-card)]'
      }`}
    >
      {rows.map(({ id, title, detail, outcome }) => {
        const isStaleOutcome = Boolean(outcome && stale);
        const rail = !outcome
          ? ''
          : isStaleOutcome
            ? ' border-l-[3px] border-l-line-strong'
            : outcome.right
              ? ' border-l-[3px] border-l-ok'
              : ' border-l-[3px] border-l-bad';
        const titleColor = isStaleOutcome ? 'text-ink-muted' : 'text-ink';
        const bodyColor = 'text-ink-muted';
        const iconColor = !outcome
          ? ''
          : isStaleOutcome
            ? 'text-ink-faint'
            : outcome.right
              ? 'text-ok'
              : 'text-bad';
        const changedBadge = outcome?.changed ? (
          <span
            className={
              isStaleOutcome
                ? 'inline-flex items-center rounded-full border border-line bg-raised px-2 py-0 text-note font-normal text-ink-faint @md:ml-auto'
                : 'inline-flex items-center rounded-full border border-accent/30 bg-selection px-2 py-0 text-note font-medium text-accent @md:ml-auto'
            }
          >
            Changed
          </span>
        ) : null;
        return (
          <li
            key={id}
            data-testid={`lab-row-${id}`}
            data-right={outcome ? String(outcome.right) : undefined}
            className={`relative flex gap-2.5 px-3.5 text-ui ${
              oneLine ? 'items-center py-2' : 'py-2.5'
            }${rail}`}
          >
            {outcome && (
              <span
                aria-hidden="true"
                className={`${oneLine ? '' : 'mt-0.5 '}grid size-5 shrink-0 place-items-center`}
              >
                {outcome.right ? (
                  <Check className={`size-5 ${iconColor}`} />
                ) : (
                  <X className={`size-5 ${iconColor}`} />
                )}
              </span>
            )}
            {oneLine ? (
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
                <span className={`font-medium ${titleColor}`}>
                  {outcome && (
                    <span className="sr-only">
                      {isStaleOutcome ? 'Previous run: ' : ''}
                      {outcome.right ? 'Right: ' : 'Wrong: '}
                    </span>
                  )}
                  <InlineText text={title} />
                </span>
                {outcome && (
                  <span className={`min-w-0 wrap-anywhere ${bodyColor}`}>
                    <InlineText text={outcome.text} />
                  </span>
                )}
                {changedBadge}
              </div>
            ) : (
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <span className={`font-medium ${titleColor}`}>
                    {outcome && (
                      <span className="sr-only">
                        {isStaleOutcome ? 'Previous run: ' : ''}
                        {outcome.right ? 'Right: ' : 'Wrong: '}
                      </span>
                    )}
                    <InlineText text={title} />
                  </span>
                  {changedBadge}
                </div>
                {detail && (
                  <p className={`mt-1 wrap-anywhere ${bodyColor}`}>
                    <InlineText text={detail} />
                  </p>
                )}
                {outcome && (
                  <p className={`mt-1 wrap-anywhere ${bodyColor}`}>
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
  tone: 'right' | 'wrong' | 'plain' | 'repeat';
  children: ReactNode;
}) {
  const toneClass = {
    right: 'bg-ok-soft font-medium text-ok',
    wrong: 'bg-bad-soft font-medium text-bad',
    plain: 'bg-raised font-medium text-ink-muted',
    repeat: 'bg-warn-soft font-medium text-warn',
  }[tone];
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-sans text-note ${toneClass}`}
    >
      {tone === 'right' && <CheckCircle2 aria-hidden="true" className="size-3.5 shrink-0" />}
      {tone === 'wrong' && <XCircle aria-hidden="true" className="size-3.5 shrink-0" />}
      {tone === 'repeat' && <RotateCcw aria-hidden="true" className="size-3.5 shrink-0" />}
      {children}
    </span>
  );
}

export interface SizeSegment {
  id: string;
  name: string;
  tokens: number;
  role: WidgetRoleKey;
}

/** "About 52,000 of 200,000 tokens" with a proportional color-coded segmented bar and 80% tick (#169). */
export function SizeLine({
  tokens,
  limit,
  segments,
  boxRef,
}: {
  tokens: number;
  limit: number;
  segments?: readonly SizeSegment[];
  boxRef?: Ref<HTMLDivElement>;
}) {
  const safeLimit = limit > 0 ? limit : 1;
  const clampedTokens = Math.max(0, Math.min(tokens, safeLimit));
  const ratio = tokens / safeLimit;
  const isOverLimit = limit > 0 && tokens > limit;
  const isHigh = !isOverLimit && ratio >= 0.8;
  const fillClass = isOverLimit ? 'bg-bad' : isHigh ? 'bg-warn' : 'bg-ink-muted';
  const percent = Math.max(0, Math.min(100, ratio * 100));
  const baseText = `About ${tokens.toLocaleString('en-US')} of ${limit.toLocaleString('en-US')} tokens`;
  const valueText = isOverLimit ? `${baseText} (over limit)` : baseText;
  const activeSegments = (segments ?? []).filter((segment) => segment.tokens > 0);
  const scaleDenom = isOverLimit ? Math.max(tokens, safeLimit) : safeLimit;

  return (
    <div
      ref={boxRef}
      data-testid="lab-size-line"
      data-over-limit={isOverLimit ? 'true' : undefined}
      className="space-y-1.5 rounded-xl border border-line bg-surface px-3.5 py-2.5 shadow-[var(--shadow-card)] forced-colors:border-[ButtonBorder]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p
          className={`text-note tabular-nums ${
            isOverLimit ? 'font-medium text-bad' : 'text-ink-muted'
          }`}
        >
          {baseText}
        </p>
        {isOverLimit ? (
          <span className="inline-flex items-center rounded-full bg-bad-soft px-2 py-0.5 text-note font-semibold text-bad">
            Over limit
          </span>
        ) : (
          <span
            className={`text-note tabular-nums ${
              isHigh ? 'font-medium text-warn' : 'text-ink-faint'
            }`}
          >
            {Math.round(ratio * 100)}%
          </span>
        )}
      </div>
      <div
        role="progressbar"
        aria-label="Size of the request"
        aria-valuemin={0}
        aria-valuemax={safeLimit}
        aria-valuenow={clampedTokens}
        aria-valuetext={valueText}
        className={`relative flex h-2.5 w-full overflow-hidden rounded-full bg-raised outline forced-colors:outline-[ButtonBorder] ${
          isOverLimit ? 'outline-bad' : 'outline-line'
        }`}
      >
        {activeSegments.length > 0 ? (
          activeSegments.map((segment, index) => {
            const segPercent = Math.max(0, Math.min(100, (segment.tokens / scaleDenom) * 100));
            return (
              <div
                key={segment.id}
                className={`h-full shrink-0 transition-[width] duration-200 forced-colors:bg-[Highlight] ${
                  WIDGET_ROLE_META[segment.role].dotClass
                }${index > 0 ? ' border-l border-surface' : ''}`}
                style={{ width: `${segPercent}%` }}
              />
            );
          })
        ) : (
          <div
            className={`h-full rounded-full transition-[width] duration-200 forced-colors:bg-[Highlight] ${fillClass}`}
            style={{ width: `${percent}%` }}
          />
        )}
        <span
          aria-hidden="true"
          title="80% threshold"
          className="pointer-events-none absolute inset-y-0 left-[80%] w-0.5 bg-warn forced-colors:bg-[CanvasText]"
        />
      </div>
      {activeSegments.length > 0 && (
        <ul
          aria-label="Request size by part"
          className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-note text-ink-muted tabular-nums"
        >
          {activeSegments.map((segment) => (
            <li key={segment.id} className="inline-flex min-w-0 items-center gap-1.5">
              <span
                aria-hidden="true"
                className={`size-2 shrink-0 rounded-full forced-colors:bg-[Highlight] ${WIDGET_ROLE_META[segment.role].dotClass}`}
              />
              <span className="truncate text-ink-body">{plainLabText(segment.name)}</span>
              <span className="text-ink-faint">{segment.tokens.toLocaleString('en-US')}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
