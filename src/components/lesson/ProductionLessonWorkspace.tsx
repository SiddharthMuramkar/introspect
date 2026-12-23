'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { UIMessage } from 'ai';
import type {
  CitationRecord,
  DataTurnStatusPayload,
  LessonProgressDTO,
  SessionStateResponse,
  TeachingBeatDTO,
  TurnSummaryDTO,
} from '@/lib/contracts';
import { TopNav } from '@/components/chrome/TopNav';
import { CitationText } from './CitationText';
import { SOURCE_CARD_ID, SourceCard } from './SourceCard';

function makeClientId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function getMessagePlainText(msg: UIMessage): string {
  if (!Array.isArray(msg.parts)) return '';
  return msg.parts
    .filter((p): p is Extract<typeof p, { type: 'text' }> => p?.type === 'text')
    .map((p) => p.text)
    .join('\n');
}

function mergeCitations(
  existing: CitationRecord[],
  incoming: CitationRecord[]
): CitationRecord[] {
  const map = new Map<number, CitationRecord>();
  for (const c of existing) map.set(c.index, c);
  for (const c of incoming) map.set(c.index, c);
  return [...map.values()].sort((a, b) => a.index - b.index);
}

const DEFAULT_STARTERS = [
  'Walk me through this beat and check my understanding.',
  'Why does deterministic hook enforcement beat prompt instructions?',
  'Look up official PreToolUse hook decision rules.',
] as const;

export interface ProductionLessonWorkspaceProps {
  lessonId: string;
  learnerEmail: string | null;
  stillWorkingDelayMs?: number;
}

export function ProductionLessonWorkspace({
  lessonId,
  learnerEmail,
  stillWorkingDelayMs = 10_000,
}: ProductionLessonWorkspaceProps) {
  const [loading, setLoading] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string>('');
  const [lessonTitle, setLessonTitle] = useState<string>(lessonId);
  const [lessonSummary, setLessonSummary] = useState<string>('');
  const [pinnedReleaseId, setPinnedReleaseId] = useState<string>('');
  const [beats, setBeats] = useState<TeachingBeatDTO[]>([]);
  const [progress, setProgress] = useState<LessonProgressDTO | null>(null);
  const [messages, setMessages] = useState<UIMessage[]>([]);
  const [citations, setCitations] = useState<CitationRecord[]>([]);
  const [incompleteTurn, setIncompleteTurn] = useState<{
    logicalTurnId: string;
    status: 'incomplete_length' | 'incomplete_empty';
  } | null>(null);

  const [composerInput, setComposerInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [stillWorking, setStillWorking] = useState(false);
  const [streamingAssistantText, setStreamingAssistantText] = useState('');
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [turnError, setTurnError] = useState<string | null>(null);

  const [progressBusy, setProgressBusy] = useState(false);
  const [progressError, setProgressError] = useState<string | null>(null);
  const [followupOpen, setFollowupOpen] = useState(false);
  const [followupDraft, setFollowupDraft] = useState('');

  const [activeCitationIndex, setActiveCitationIndex] = useState<number | null>(null);

  const activeAbortRef = useRef<AbortController | null>(null);
  const activeTurnIdRef = useRef<string | null>(null);
  const stillWorkingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const citationPillRef = useRef<HTMLElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const clearStillWorkingTimer = useCallback(() => {
    if (stillWorkingTimerRef.current) {
      clearTimeout(stillWorkingTimerRef.current);
      stillWorkingTimerRef.current = null;
    }
    setStillWorking(false);
  }, []);

  const hydrateFromSession = useCallback((data: SessionStateResponse) => {
    setSessionId(data.sessionId);
    setLessonTitle(data.lessonTitle);
    setLessonSummary(data.lessonSummary ?? '');
    setPinnedReleaseId(data.pinnedContentReleaseId ?? '');
    setBeats(data.beats ?? []);
    setProgress(data.progress ?? null);
    setMessages(data.messages ?? []);
    setCitations(data.citations ?? []);

    const inc: TurnSummaryDTO | null | undefined = data.latestIncompleteTurn;
    if (
      inc &&
      (inc.status === 'incomplete_length' || inc.status === 'incomplete_empty')
    ) {
      setIncompleteTurn({
        logicalTurnId: inc.logicalTurnId,
        status: inc.status,
      });
    } else {
      setIncompleteTurn(null);
    }
  }, []);

  const fetchSession = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setSessionError(null);
      }
      try {
        const res = await fetch(
          `/api/lesson/session?lessonId=${encodeURIComponent(lessonId)}`,
          { cache: 'no-store', credentials: 'same-origin' }
        );
        if (res.status === 401) {
          window.location.href = `/sign-in?returnTo=${encodeURIComponent(`/lessons/${lessonId}`)}`;
          return;
        }
        if (!res.ok) {
          const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(errBody?.error || `Failed to load lesson (${res.status})`);
        }
        const data = (await res.json()) as SessionStateResponse;
        hydrateFromSession(data);
      } catch (err) {
        setSessionError(err instanceof Error ? err.message : 'Unable to load lesson');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [lessonId, hydrateFromSession]
  );

  useEffect(() => {
    void fetchSession(false);
    return () => {
      clearStillWorkingTimer();
      activeAbortRef.current?.abort();
    };
  }, [fetchSession, clearStillWorkingTimer]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ block: 'nearest' });
  }, [messages.length, streamingAssistantText, isStreaming]);

  const handleOpenCitation = useCallback((index: number, pill: HTMLElement) => {
    const card = document.getElementById(SOURCE_CARD_ID);
    if (citationPillRef.current !== pill && card?.matches(':popover-open')) {
      card.hidePopover();
    }
    citationPillRef.current = pill;
    setActiveCitationIndex(index);
  }, []);

  const executeTutorTurn = useCallback(
    async (params: {
      userText?: string;
      logicalTurnId: string;
      retry: boolean;
    }) => {
      if (!sessionId || isStreaming) return;

      setTurnError(null);
      setStatusNotice(null);
      setStreamingAssistantText('');
      setIsStreaming(true);

      // Start still-working timer (defaults strictly to 10,000ms in production)
      clearStillWorkingTimer();
      stillWorkingTimerRef.current = setTimeout(() => {
        setStillWorking(true);
      }, stillWorkingDelayMs);

      const controller = new AbortController();
      activeAbortRef.current = controller;
      activeTurnIdRef.current = null;

      let optimisticUserMsg: UIMessage | null = null;
      if (!params.retry && params.userText) {
        optimisticUserMsg = {
          id: makeClientId('usr'),
          role: 'user',
          parts: [{ type: 'text', text: params.userText }],
        };
        setMessages((prev) => [...prev, optimisticUserMsg!]);
      }

      if (params.retry) {
        setIncompleteTurn(null);
      }

      try {
        const res = await fetch('/api/tutor', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            sessionId,
            logicalTurnId: params.logicalTurnId,
            retry: params.retry,
            messages: optimisticUserMsg ? [optimisticUserMsg] : [],
          }),
        });

        const serverTurnId = res.headers.get('X-Introspect-Turn-Id');
        if (serverTurnId) {
          activeTurnIdRef.current = serverTurnId;
        }

        if (!res.ok) {
          const errJson = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(errJson?.error || `Tutor request failed (${res.status})`);
        }

        const contentType = res.headers.get('content-type') ?? '';
        if (contentType.includes('application/json')) {
          await fetchSession(true);
          return;
        }

        if (!res.body) {
          throw new Error('Empty response stream from tutor');
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let liveText = '';
        let receivedTurnStatus: DataTurnStatusPayload | null = null;

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            const events = buffer.split('\n\n');
            buffer = events.pop() ?? '';

            for (const eventChunk of events) {
              const lines = eventChunk.split('\n');
              for (const line of lines) {
                if (!line.startsWith('data:')) continue;
                const rawData = line.slice(5).trim();
                if (!rawData || rawData === '[DONE]') continue;

                try {
                  const parsed = JSON.parse(rawData) as Record<string, unknown>;
                  if (parsed.type === 'text-delta' && typeof parsed.delta === 'string') {
                    liveText += parsed.delta;
                    setStreamingAssistantText(liveText);
                  } else if (parsed.type === 'data-citation' && parsed.data) {
                    const dataObj = parsed.data as { citations?: CitationRecord[] };
                    if (Array.isArray(dataObj.citations)) {
                      setCitations((prev) => mergeCitations(prev, dataObj.citations!));
                    }
                  } else if (parsed.type === 'data-turn-status' && parsed.data) {
                    receivedTurnStatus = parsed.data as DataTurnStatusPayload;
                  } else if (parsed.type === 'error' && typeof parsed.errorText === 'string') {
                    setTurnError(parsed.errorText);
                  }
                } catch {
                  // Ignore malformed partial SSE frames
                }
              }
            }
          }
        } finally {
          reader.releaseLock();
        }

        if (
          receivedTurnStatus &&
          (receivedTurnStatus.status === 'incomplete_length' ||
            receivedTurnStatus.status === 'incomplete_empty')
        ) {
          setIncompleteTurn({
            logicalTurnId: receivedTurnStatus.logicalTurnId,
            status: receivedTurnStatus.status,
          });
        } else {
          setIncompleteTurn(null);
        }

        // Reconcile with authoritative committed Neon history & progress
        await fetchSession(true);
      } catch (err) {
        if (controller.signal.aborted) {
          setStatusNotice('Reply stopped.');
          await fetchSession(true);
        } else {
          setTurnError(err instanceof Error ? err.message : 'Tutor reply failed');
          await fetchSession(true);
        }
      } finally {
        clearStillWorkingTimer();
        activeAbortRef.current = null;
        activeTurnIdRef.current = null;
        setStreamingAssistantText('');
        setIsStreaming(false);
      }
    },
    [sessionId, isStreaming, stillWorkingDelayMs, clearStillWorkingTimer, fetchSession]
  );

  const handleSendMessage = (overrideText?: string) => {
    const trimmed = (overrideText ?? composerInput).trim();
    if (!trimmed || isStreaming || !sessionId) return;
    if (!overrideText) setComposerInput('');
    void executeTutorTurn({
      userText: trimmed,
      logicalTurnId: makeClientId('lt'),
      retry: false,
    });
  };

  const handleStopTurn = async () => {
    if (!isStreaming || !sessionId) return;
    const turnIdToStop = activeTurnIdRef.current ?? undefined;
    clearStillWorkingTimer();

    // Fence server turn atomically BEFORE/ALONGSIDE aborting the client stream
    const stopRequest = fetch('/api/tutor/stop', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId,
        ...(turnIdToStop ? { turnId: turnIdToStop } : {}),
      }),
    }).catch(() => {});

    activeAbortRef.current?.abort();
    await stopRequest;
    setStatusNotice('Reply stopped.');
  };

  const handleRetryIncomplete = () => {
    if (!incompleteTurn || isStreaming || !sessionId) return;
    void executeTutorTurn({
      logicalTurnId: incompleteTurn.logicalTurnId,
      retry: true,
    });
  };

  const handleProgressMutation = async (payload: Record<string, unknown>) => {
    if (!sessionId || progressBusy) return;
    setProgressBusy(true);
    setProgressError(null);
    try {
      const res = await fetch('/api/lesson/progress', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, ...payload }),
      });
      const body = (await res.json().catch(() => null)) as {
        progress?: LessonProgressDTO;
        error?: string;
      } | null;
      if (!res.ok) {
        throw new Error(body?.error || `Progress update failed (${res.status})`);
      }
      if (body?.progress) {
        setProgress(body.progress);
      }
    } catch (err) {
      setProgressError(err instanceof Error ? err.message : 'Unable to update progress');
    } finally {
      setProgressBusy(false);
    }
  };

  const handleAddFollowup = async (e: React.FormEvent) => {
    e.preventDefault();
    const note = followupDraft.trim();
    if (!note) return;
    await handleProgressMutation({ action: 'add_followup', note });
    setFollowupDraft('');
    setFollowupOpen(false);
  };

  const currentBeatIndex = progress?.currentBeatIndex ?? 0;
  const totalBeats = progress?.totalBeats ?? Math.max(1, beats.length);
  const currentBeat = beats[currentBeatIndex] ?? beats[0];
  const isClosingBeat = currentBeatIndex >= totalBeats - 1;
  const isCompleted = progress?.status === 'completed';

  const activeCitation = useMemo(
    () => citations.find((c) => c.index === activeCitationIndex),
    [citations, activeCitationIndex]
  );

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-canvas text-ink">
      <div className="shrink-0">
        <TopNav learnerEmail={learnerEmail} />
      </div>

      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-5 py-6 sm:px-8 sm:py-8">
          {loading ? (
            <p role="status" className="py-12 text-ui text-ink-muted">
              Opening your lesson…
            </p>
          ) : sessionError ? (
            <div role="alert" className="panel p-6">
              <p className="text-ui text-bad">{sessionError}</p>
              <button
                type="button"
                onClick={() => void fetchSession(false)}
                className="btn-secondary mt-4"
              >
                Try again
              </button>
            </div>
          ) : (
            <>
              <header className="space-y-2">
                <p className="text-note text-ink-faint">
                  Lesson · {lessonId}
                  {pinnedReleaseId ? ` · Pinned release ${pinnedReleaseId}` : ''}
                </p>
                <h1 className="font-display text-display text-balance text-ink">{lessonTitle}</h1>
                {lessonSummary && (
                  <p className="max-w-[65ch] text-lead text-ink-muted">{lessonSummary}</p>
                )}
              </header>

              {/* Beat Progression & Explicit Controls */}
              <section aria-label="Lesson beat progress" className="panel p-5">
                <div className="flex flex-wrap items-baseline justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-note text-ink-faint" data-testid="beat-indicator">
                      Beat {currentBeatIndex + 1} of {totalBeats}
                      {' · '}
                      <span className={isCompleted ? 'text-ok' : 'text-accent'}>
                        {isCompleted ? 'Completed' : 'In progress'}
                      </span>
                    </p>
                    {currentBeat && (
                      <h2 className="mt-1 text-body font-medium text-ink">{currentBeat.title}</h2>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-4 text-note text-ink-faint tabular-nums">
                    <span data-testid="completed-beats-count">
                      Completed: {progress?.completedBeats.length ?? 0}
                    </span>
                    <span data-testid="skipped-beats-count">
                      Skipped: {progress?.skippedBeats.length ?? 0}
                    </span>
                    <span data-testid="followups-count">
                      Follow-ups: {progress?.followups.length ?? 0}
                    </span>
                  </div>
                </div>

                {currentBeat?.targetConcept && (
                  <p className="mt-2 text-ui text-ink-muted">{currentBeat.targetConcept}</p>
                )}

                <div className="mt-4 flex flex-wrap items-center gap-3">
                  {!isClosingBeat && !isCompleted && (
                    <>
                      <button
                        type="button"
                        disabled={progressBusy}
                        onClick={() => void handleProgressMutation({ action: 'advance_beat' })}
                        className="btn-secondary"
                        data-testid="advance-beat-button"
                      >
                        Next beat
                      </button>
                      <button
                        type="button"
                        disabled={progressBusy}
                        onClick={() =>
                          void handleProgressMutation({
                            action: 'skip_beat',
                            reason: 'Skipped by learner',
                          })
                        }
                        className="btn-quiet"
                        data-testid="skip-beat-button"
                      >
                        Skip beat
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    disabled={progressBusy}
                    onClick={() => setFollowupOpen((v) => !v)}
                    className="btn-quiet"
                    data-testid="toggle-followup-button"
                  >
                    Save follow-up
                  </button>

                  <button
                    type="button"
                    disabled={progressBusy || !isClosingBeat || isCompleted}
                    onClick={() => void handleProgressMutation({ action: 'complete_lesson' })}
                    className="btn-secondary ml-auto"
                    data-testid="complete-lesson-button"
                  >
                    {isCompleted ? 'Lesson completed' : 'Complete lesson'}
                  </button>
                </div>

                {!isClosingBeat && !isCompleted && (
                  <p className="mt-2 text-note text-ink-faint">
                    Lesson completion unlocks at the closing beat ({totalBeats} of {totalBeats}).
                  </p>
                )}

                {followupOpen && (
                  <form onSubmit={handleAddFollowup} className="mt-3 flex flex-wrap gap-2">
                    <label htmlFor="followup-note-input" className="sr-only">
                      Follow-up note
                    </label>
                    <input
                      id="followup-note-input"
                      type="text"
                      value={followupDraft}
                      onChange={(e) => setFollowupDraft(e.target.value)}
                      placeholder="Add a follow-up topic to revisit later"
                      className="field min-w-0 flex-1"
                    />
                    <button
                      type="submit"
                      disabled={progressBusy || !followupDraft.trim()}
                      className="btn-secondary"
                      data-testid="save-followup-submit"
                    >
                      Save note
                    </button>
                  </form>
                )}

                {progressError && (
                  <p role="alert" className="mt-2 text-note text-bad">
                    {progressError}
                  </p>
                )}
              </section>

              {/* Verified Official Sources Bar */}
              {citations.length > 0 && (
                <section
                  aria-label="Verified official sources"
                  className="flex flex-wrap items-center gap-2"
                >
                  <span className="text-note text-ink-faint">Verified sources:</span>
                  {citations.map((c) => (
                    <button
                      key={c.index}
                      type="button"
                      popoverTarget={SOURCE_CARD_ID}
                      data-citation-index={c.index}
                      onClick={(e) => handleOpenCitation(c.index, e.currentTarget)}
                      className="citation-pill"
                      aria-label={`Source ${c.index}: ${c.docTitle}`}
                    >
                      {c.index}
                    </button>
                  ))}
                </section>
              )}

              {/* Live Tutor Conversation */}
              <section aria-label="Tutor conversation" className="flex flex-col gap-6 pb-4">
                {messages.length === 0 && !isStreaming && (
                  <div className="panel p-5">
                    <p className="text-ui text-ink-muted">
                      Ask a question or pick a prompt to begin Beat {currentBeatIndex + 1}.
                    </p>
                    <div className="mt-4 flex flex-wrap gap-3">
                      {DEFAULT_STARTERS.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          onClick={() => handleSendMessage(prompt)}
                          className="btn-secondary text-left"
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {messages.map((msg) => {
                  const isUser = msg.role === 'user';
                  const text = getMessagePlainText(msg);
                  if (!text) return null;
                  return (
                    <div
                      key={msg.id}
                      data-testid={isUser ? 'message-user' : 'message-assistant'}
                      className={isUser ? 'flex justify-end' : 'flex flex-col gap-2'}
                    >
                      <span className="sr-only">{isUser ? 'You said' : 'Tutor said'}</span>
                      {isUser ? (
                        <p className="max-w-[85%] rounded-2xl bg-raised px-4 py-2.5 text-body leading-normal break-words whitespace-pre-wrap text-ink">
                          {text}
                        </p>
                      ) : (
                        <CitationText
                          text={text}
                          citations={citations}
                          onOpenCitation={handleOpenCitation}
                        />
                      )}
                    </div>
                  );
                })}

                {isStreaming && streamingAssistantText && (
                  <div data-testid="message-assistant-streaming" className="flex flex-col gap-2">
                    <CitationText
                      text={streamingAssistantText}
                      citations={citations}
                      onOpenCitation={handleOpenCitation}
                    />
                  </div>
                )}

                {isStreaming && (
                  <div className="flex flex-col gap-1.5">
                    <p
                      role="status"
                      data-testid="tutor-reasoning-status"
                      className="text-ui text-ink-muted"
                    >
                      Tutor is reasoning…
                    </p>
                    {stillWorking && (
                      <p
                        role="status"
                        data-testid="tutor-still-working"
                        className="text-note text-warn"
                      >
                        Still working on a grounded reply… You can stop anytime.
                      </p>
                    )}
                  </div>
                )}

                {statusNotice && !isStreaming && (
                  <p
                    role="status"
                    data-testid="tutor-status-notice"
                    className="text-note text-ink-faint"
                  >
                    {statusNotice}
                  </p>
                )}

                {incompleteTurn && !isStreaming && (
                  <div
                    role="alert"
                    data-testid="incomplete-reply-banner"
                    className="panel border-warn p-4 text-ui"
                  >
                    <p className="text-ink">
                      {incompleteTurn.status === 'incomplete_length'
                        ? 'The Tutor reply hit its length ceiling before finishing. Your message is saved safely.'
                        : 'The Tutor returned an empty reply. Your message is saved safely.'}
                    </p>
                    <button
                      type="button"
                      onClick={handleRetryIncomplete}
                      className="btn-secondary mt-3"
                      data-testid="retry-reply-button"
                    >
                      Retry reply
                    </button>
                  </div>
                )}

                {turnError && !isStreaming && (
                  <div role="alert" className="panel border-bad p-4 text-ui text-bad">
                    {turnError}
                  </div>
                )}

                <div ref={chatEndRef} />
              </section>
            </>
          )}
        </div>
      </main>

      {/* Dedicated non-overlapping bottom composer bar with always-available Stop */}
      {!loading && !sessionError && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSendMessage();
          }}
          className="shrink-0 border-t border-line bg-canvas px-5 py-3 sm:px-8"
        >
          <div className="mx-auto flex w-full max-w-4xl items-end gap-2 rounded-3xl border border-line bg-surface p-1.5 focus-within:border-ink-faint">
            <label htmlFor="lesson-tutor-composer" className="sr-only">
              Message the tutor
            </label>
            <textarea
              id="lesson-tutor-composer"
              rows={1}
              value={composerInput}
              onChange={(e) => setComposerInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  e.preventDefault();
                  handleSendMessage();
                }
              }}
              placeholder="Ask the Tutor about this beat or look up official CCA-F docs"
              className="max-h-36 min-h-10 min-w-0 flex-1 resize-none bg-transparent px-3.5 py-2 text-body leading-normal text-ink outline-none placeholder:text-ink-faint"
            />
            {isStreaming ? (
              <button
                type="button"
                onClick={() => void handleStopTurn()}
                className="btn-secondary"
                data-testid="tutor-stop-button"
              >
                Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={!composerInput.trim() || !sessionId}
                className="btn-primary"
                data-testid="tutor-send-button"
              >
                Send
              </button>
            )}
          </div>
        </form>
      )}

      <SourceCard citation={activeCitation} />
    </div>
  );
}
