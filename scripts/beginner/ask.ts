import { randomUUID } from 'node:crypto';
import { GET as lessonSession } from '@/app/api/lesson/session/route';
import { POST as lessonProgress } from '@/app/api/lesson/progress/route';
import { POST as tutor } from '@/app/api/tutor/route';
import { mergeCitations } from '@/lib/a2ui/client-surface-utils';
import { readTutorStream } from '@/lib/a2ui/workspace-client';
import type {
  CitationRecord,
  DataA2uiPayload,
  DataNewViewPayload,
  DataWidgetFallbackPayload,
  SessionStateResponse,
} from '@/lib/contracts';
import { listCitationRows, passagesOf } from '@/lib/db/tutor-sessions';
import { auditTutorProseCitations } from '@/lib/lesson/citations';
import { mintTestSessionToken, TEST_SESSION_COOKIE_NAME } from '@/lib/testing/adapters';
import type { ExamCode } from '@/lib/content/exam-registry';
import { stripCode } from '../lib/eval-run';
import { parseExamOption } from '../lib/exam-cli';
import type { PlannedItem, PlannedVisit } from './plan';
import type { RunItem, SavedSource } from './run-files';

export const APP_ORIGIN = 'http://127.0.0.1:3199';
const RUN_MAX_MS = 6 * 60 * 60 * 1000;

/** Returns the full passage that the app loaded for this chunk, if it did. */
export type PassageText = (chunkId: string) => string | undefined;

export interface OpenVisit extends PlannedVisit {
  exam: ExamCode;
  session: SessionStateResponse;
  headers: Record<string, string>;
}

async function readSession(headers: Record<string, string>, query: string): Promise<SessionStateResponse> {
  const res = await lessonSession(new Request(`${APP_ORIGIN}/api/lesson/session?${query}`, { headers }));
  if (!res.ok) throw new Error(`Lesson session failed with ${res.status}`);
  return res.json();
}

/** Signs in a new test Learner, opens the Lesson and moves to the Step, as the browser does. */
export async function openVisit(
  visit: PlannedVisit,
  options: { exam?: string } = {}
): Promise<OpenVisit> {
  const exam = parseExamOption(options.exam);
  const label = visit.items[0].itemId;
  const token = mintTestSessionToken({ workosUserId: `beginner-${randomUUID()}`, ttlMs: RUN_MAX_MS });
  const headers = {
    Cookie: `${TEST_SESSION_COOKIE_NAME}=${token}`,
    Origin: APP_ORIGIN,
    'Content-Type': 'application/json',
  };
  const beatIndex = visit.step - 1;
  let session = await readSession(
    headers,
    `exam=${encodeURIComponent(exam)}&lessonId=${encodeURIComponent(visit.lessonId)}`
  );
  if (beatIndex > 0) {
    const moved = await lessonProgress(new Request(`${APP_ORIGIN}/api/lesson/progress`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ exam, sessionId: session.sessionId, action: 'go_to_beat', beatIndex }),
    }));
    if (!moved.ok) throw new Error(`${label}: moving to Step ${visit.step} failed with ${moved.status}`);
  }
  // Reading the session again also repeats a source load that failed the first time.
  session = await readSession(
    headers,
    `exam=${encodeURIComponent(exam)}&sessionId=${encodeURIComponent(session.sessionId)}`
  );
  if (session.progress?.currentBeatIndex !== beatIndex) {
    throw new Error(`${label}: opened Step ${(session.progress?.currentBeatIndex ?? -1) + 1}, not Step ${visit.step}`);
  }
  if (!session.citations.length) throw new Error(`${label}: the Step has no sources`);
  return { ...visit, exam, session, headers };
}

/** Sends one message to the Tutor and records what the Learner gets. Never throws. */
export async function askTutor(visit: OpenVisit, item: PlannedItem, passageText: PassageText): Promise<RunItem> {
  const { session, headers } = visit;
  const beatIndex = visit.step - 1;
  const saved: RunItem = {
    ...item,
    lessonId: visit.lessonId,
    step: visit.step,
    reply: '',
    marks: [],
    sources: {},
    invalidMarks: [],
    firstWordMs: null,
    totalMs: 0,
    status: 'no_status',
    cutOff: false,
    answered: false,
  };
  let citations: CitationRecord[] = session.citations;
  const surfaces: DataA2uiPayload[] = [];
  let newView: DataNewViewPayload | null = null;
  let fallback: DataWidgetFallbackPayload | null = null;

  const startedAt = performance.now();
  const elapsed = () => Math.round((performance.now() - startedAt) * 10) / 10;
  try {
    const res = await tutor(new Request(`${APP_ORIGIN}/api/tutor`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        exam: visit.exam,
        sessionId: session.sessionId,
        logicalTurnId: `lt_${randomUUID()}`,
        beatIndex,
        beatId: session.beats?.[beatIndex]?.beatId,
        lessonView: 'step',
        ...(item.part === 'new_view' ? { showAnotherWay: true } : {}),
        messages: [{ id: `usr_${randomUUID()}`, role: 'user', parts: [{ type: 'text', text: item.learnerText }] }],
      }),
    }));
    if (!res.ok || !res.body) {
      saved.status = `http_${res.status}`;
      const body = await res.json().catch(() => null);
      throw new Error(`The Tutor answered HTTP ${res.status} ${body?.code ?? ''}`.trim());
    }
    const { turnStatus, errorText } = await readTutorStream(res.body, {
      onText: reply => {
        saved.reply = reply;
        if (saved.firstWordMs === null && /\S/.test(reply)) saved.firstWordMs = elapsed();
      },
      onCitations: next => {
        citations = mergeCitations(citations, next);
        session.citations = citations;
      },
      onSurface: surface => { surfaces.push(surface); },
      onNewView: view => { newView = view; },
      onWidgetFallback: payload => { fallback = payload; },
    });
    if (turnStatus) saved.status = turnStatus.status;
    if (errorText) saved.error = errorText;
  } catch (error) {
    saved.error = error instanceof Error ? error.message : String(error);
  }
  saved.totalMs = elapsed();

  const hasText = /\S/.test(saved.reply);
  saved.cutOff = saved.status === 'incomplete_length' || (hasText && saved.status !== 'completed');
  saved.answered = hasText && saved.status !== 'incomplete_empty' && saved.status !== 'failed';
  if (!saved.answered) saved.error ??= `No reply (${saved.status})`;
  if (item.part === 'new_view') saved.widget = { newView, surfaces, fallback };

  const audit = auditTutorProseCitations(stripCode(saved.reply), new Set(citations.map(c => c.index)));
  saved.marks = audit.citedIndices;
  saved.invalidMarks = audit.invalidCitationIndices;
  const storedPassages = saved.marks.length > 0
    ? passagesOf(await listCitationRows(session.sessionId))
    : new Map();
  for (const mark of saved.marks) {
    const citation = citations.find(c => c.index === mark);
    if (!citation) continue;
    const parts = storedPassages.get(mark);
    if (parts && parts.length > 0) {
      saved.sources[mark] = {
        sectionKey: citation.sectionKey,
        chunkIds: parts.map((p: { chunkId: string }) => p.chunkId),
        title: [citation.docTitle, citation.headingPath].filter(Boolean).join(' · '),
        url: citation.citationUrl,
        fullText: parts.map((p: { text: string }) => p.text).join('\n\n'),
      } satisfies SavedSource;
      continue;
    }
    const fullText = passageText(citation.chunkId);
    if (fullText === undefined) saved.error ??= `The full passage behind [${mark}] was not recorded`;
    saved.sources[mark] = {
      sectionKey: citation.sectionKey,
      chunkIds: [citation.chunkId],
      title: [citation.docTitle, citation.headingPath].filter(Boolean).join(' · '),
      url: citation.citationUrl,
      fullText: fullText ?? '',
    } satisfies SavedSource;
  }
  return saved;
}
