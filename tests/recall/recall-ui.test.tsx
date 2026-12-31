import React from 'react';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  routerRefresh: vi.fn(),
  pathname: '/questions',
  latestWidgetCallbacks: null as {
    onSubmitConceptCheck: (
      surfaceId: string,
      selected: string | string[],
      submissionId?: string
    ) => void | Promise<void>;
    onRefreshSurfaceState?: (surfaceId: string) => Promise<unknown>;
  } | null,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: hoisted.routerRefresh,
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => hoisted.pathname,
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement('a', { href, ...rest }, children),
}));

vi.mock('@/components/a2ui/DynamicA2uiSurface', async () => {
  const ReactMod = await import('react');
  const { WidgetCallbacksContext } = await import('@/components/a2ui/ccaf-catalog-react');
  return {
    DynamicA2uiSurface: ({
      surface,
    }: {
      surface: { surfaceId: string; title: string; state?: { prompt?: string } };
    }) => {
      const callbacks = ReactMod.useContext(WidgetCallbacksContext);
      if (callbacks) {
        hoisted.latestWidgetCallbacks = {
          onSubmitConceptCheck: callbacks.onSubmitConceptCheck,
          onRefreshSurfaceState: callbacks.onRefreshSurfaceState,
        };
      }
      return ReactMod.createElement(
        'div',
        { 'data-mock-surface': surface.surfaceId },
        surface.state?.prompt ?? surface.title
      );
    },
  };
});

import { CourseHomeSkipRecallControl } from '@/components/course/CourseHomeSkipRecallControl';
import { CourseHomeView } from '@/components/course/CourseHomeView';
import {
  LessonEndScreen,
  LessonQuizNavButtons,
  LessonQuizPanel,
} from '@/components/lesson/LessonQuizPanel';
import { RecallQuestionsWorkspace } from '@/components/recall/RecallQuestionsWorkspace';
import type {
  ConceptCheckGradingResult,
  LessonQuizQuestionMetaDTO,
  PersistedSurfaceDTO,
} from '@/lib/contracts';
import type { CourseHomeDTO } from '@/lib/course/home-service';
import type { RecallQuestionMetaDTO, RecallSessionStateDTO } from '@/lib/recall/types';

function makeSurface(
  surfaceId: string,
  title: string,
  prompt: string,
  grading?: ConceptCheckGradingResult
): PersistedSurfaceDTO {
  return {
    surfaceId,
    placement: 'inline',
    widgetKind: 'concept_check',
    catalogId: 'ccaf.v1',
    title,
    revision: grading ? 2 : 1,
    isActiveStageTab: false,
    displayOrder: 0,
    assetId: null,
    state: {
      prompt,
      options: [
        { id: 'a', label: 'Option A' },
        { id: 'b', label: 'Option B' },
      ],
      ...(grading ? { grading } : {}),
    },
    createSurfaceMessage: {
      version: '1.0',
      createSurface: {
        surfaceId,
        catalogId: 'ccaf.v1',
        components: [{ id: 'root', component: 'ConceptCheck', prompt }],
        dataModel: {},
      },
    },
  };
}

function makeGrading(submissionId: string, isCorrect: boolean, rationale = 'Explanation'): ConceptCheckGradingResult {
  return {
    submissionId,
    selectedOptionId: isCorrect ? 'a' : 'b',
    isCorrect,
    correctOptionId: 'a',
    correctOptionIds: ['a'],
    rationale,
    perOptionRationales: {},
    citationIndices: [],
    attemptNumber: 1,
    scoredAt: '2026-06-16T14:00:00.000Z',
  };
}

const UNANSWERED_QUIZ_META: LessonQuizQuestionMetaDTO[] = [
  {
    questionIndex: 0,
    assetId: 'inline_rq_1_abc',
    surfaceId: 'inline_rq_1_abc',
    coversBeatId: '',
    coversBeatIndex: 0,
    coversStepTitle: '',
  },
  {
    questionIndex: 1,
    assetId: 'inline_rq_2_def',
    surfaceId: 'inline_rq_2_def',
    coversBeatId: '',
    coversBeatIndex: 0,
    coversStepTitle: '',
  },
];

// ---------------------------------------------------------------------------
// Minimal React 19 DOM harness for interactive client-component tests (#209)
// ---------------------------------------------------------------------------

type MiniListener = {
  listener: (ev: MiniEvent) => void;
  capture: boolean;
};

class MiniEvent {
  type: string;
  bubbles: boolean;
  cancelable: boolean;
  defaultPrevented = false;
  target: MiniNode | null = null;
  currentTarget: MiniNode | null = null;
  key = '';
  shiftKey = false;
  isComposing = false;
  keyCode = 0;
  private stopped = false;

  constructor(
    type: string,
    init?: {
      bubbles?: boolean;
      cancelable?: boolean;
      key?: string;
      shiftKey?: boolean;
    }
  ) {
    this.type = type;
    this.bubbles = Boolean(init?.bubbles);
    this.cancelable = Boolean(init?.cancelable);
    this.key = init?.key ?? '';
    this.shiftKey = Boolean(init?.shiftKey);
  }
  preventDefault() {
    if (this.cancelable) this.defaultPrevented = true;
  }
  stopPropagation() {
    this.stopped = true;
  }
  stopImmediatePropagation() {
    this.stopped = true;
  }
  get _stopped() {
    return this.stopped;
  }
}

class MiniNode {
  nodeType: number;
  nodeName: string;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument | null;
  private listeners = new Map<string, MiniListener[]>();

  constructor(nodeType: number, nodeName: string, ownerDocument: MiniDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = ownerDocument;
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  get lastChild() {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join('');
  }
  set textContent(val: string) {
    for (const c of [...this.childNodes]) this.removeChild(c);
    if (val && this.ownerDocument) this.appendChild(this.ownerDocument.createTextNode(val));
  }
  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends MiniNode>(child: T, refNode: MiniNode | null): T {
    if (!refNode) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const i = this.childNodes.indexOf(refNode);
    if (i < 0) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(i, 0, child);
    return child;
  }
  removeChild<T extends MiniNode>(child: T): T {
    const i = this.childNodes.indexOf(child);
    if (i >= 0) {
      this.childNodes.splice(i, 1);
      child.parentNode = null;
    }
    return child;
  }
  addEventListener(type: string, listener: (ev: MiniEvent) => void, opts?: boolean | { capture?: boolean }) {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ listener, capture });
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, listener: (ev: MiniEvent) => void, opts?: boolean | { capture?: boolean }) {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((e) => !(e.listener === listener && e.capture === capture))
    );
  }
  _invoke(ev: MiniEvent, capture: boolean) {
    for (const entry of [...(this.listeners.get(ev.type) ?? [])]) {
      if (entry.capture !== capture) continue;
      ev.currentTarget = this;
      entry.listener(ev);
      if (ev._stopped) break;
    }
  }
  dispatchEvent(ev: MiniEvent): boolean {
    ev.target = this;
    const path: MiniNode[] = [];
    let cur: MiniNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    const win = this.ownerDocument?.defaultView;
    if (win) win._invoke(ev, true);
    for (let i = path.length - 1; i >= 0 && !ev._stopped; i -= 1) path[i]._invoke(ev, true);
    for (let i = 0; i < path.length && !ev._stopped; i += 1) {
      if (i > 0 && !ev.bubbles) break;
      path[i]._invoke(ev, false);
    }
    if (ev.bubbles && win && !ev._stopped) win._invoke(ev, false);
    return !ev.defaultPrevented;
  }
}

class MiniText extends MiniNode {
  private _data: string;
  constructor(data: string, ownerDocument: MiniDocument) {
    super(3, '#text', ownerDocument);
    this._data = data;
  }
  get nodeValue() {
    return this._data;
  }
  set nodeValue(v: string) {
    this._data = v;
  }
  get data() {
    return this._data;
  }
  set data(v: string) {
    this._data = v;
  }
  override get textContent() {
    return this._data;
  }
  override set textContent(v: string) {
    this._data = v;
  }
}

class MiniComment extends MiniNode {
  data: string;
  constructor(data: string, ownerDocument: MiniDocument) {
    super(8, '#comment', ownerDocument);
    this.data = data;
  }
}

class MiniElement extends MiniNode {
  readonly tagName: string;
  readonly style: Record<string, string> = {};
  private readonly attrs = new Map<string, string>();
  private _value = '';
  checked = false;
  disabled = false;
  scrollTop = 0;
  scrollHeight = 40;
  clientHeight = 40;
  oninput: unknown = null;
  onchange: unknown = null;
  onsubmit: unknown = null;
  onclick: unknown = null;
  onkeydown: unknown = null;

  constructor(tagName: string, ownerDocument: MiniDocument) {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = tagName.toUpperCase();
  }
  get value(): string {
    return this._value;
  }
  set value(v: string) {
    this._value = String(v);
  }
  get id() {
    return this.attrs.get('id') ?? '';
  }
  set id(v: string) {
    this.attrs.set('id', String(v));
  }
  get className() {
    return this.attrs.get('class') ?? '';
  }
  set className(v: string) {
    this.attrs.set('class', String(v));
  }
  get type() {
    return this.attrs.get('type') ?? '';
  }
  set type(v: string) {
    this.attrs.set('type', String(v));
  }
  get href() {
    return this.attrs.get('href') ?? '';
  }
  set href(v: string) {
    this.attrs.set('href', String(v));
  }
  setAttribute(name: string, val: string) {
    const key = name.toLowerCase();
    this.attrs.set(key, String(val));
    if (key === 'disabled') this.disabled = true;
    if (key === 'value') this.value = String(val);
  }
  removeAttribute(name: string) {
    const key = name.toLowerCase();
    this.attrs.delete(key);
    if (key === 'disabled') this.disabled = false;
  }
  getAttribute(name: string) {
    return this.attrs.get(name.toLowerCase()) ?? null;
  }
  hasAttribute(name: string) {
    return this.attrs.has(name.toLowerCase());
  }
  scrollTo() {}
  focus() {}
  attachEvent() {}
  detachEvent() {}
  matches() {
    return false;
  }
  hidePopover() {}
  showPopover() {}
  findAll(predicate: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (n: MiniNode) => {
      for (const c of n.childNodes) {
        if (c instanceof MiniElement) {
          if (predicate(c)) out.push(c);
          walk(c);
        }
      }
    };
    walk(this);
    return out;
  }
  findByTestId(testId: string): MiniElement | null {
    return this.findAll((el) => el.getAttribute('data-testid') === testId)[0] ?? null;
  }
  findById(id: string): MiniElement | null {
    return this.findAll((el) => el.getAttribute('id') === id)[0] ?? null;
  }
}

class MiniWindow extends MiniNode {
  document: MiniDocument;
  HTMLElement = MiniElement;
  HTMLTextAreaElement = MiniElement;
  HTMLInputElement = MiniElement;
  HTMLIFrameElement = class HTMLIFrameElement {};
  Element = MiniElement;
  Node = MiniNode;
  Event = MiniEvent;

  constructor(doc: MiniDocument) {
    super(0, '#window', doc);
    this.document = doc;
  }
  matchMedia() {
    return {
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
  }
  requestAnimationFrame(cb: (t: number) => void) {
    cb(0);
    return 1;
  }
  cancelAnimationFrame() {}
  getSelection() {
    return { anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0 };
  }
  setTimeout = globalThis.setTimeout.bind(globalThis);
  clearTimeout = globalThis.clearTimeout.bind(globalThis);
}

class MiniDocument extends MiniNode {
  body: MiniElement;
  documentElement: MiniElement;
  activeElement: MiniElement;
  defaultView: MiniWindow;
  oninput: unknown = null;
  onchange: unknown = null;
  onsubmit: unknown = null;
  onclick: unknown = null;
  onkeydown: unknown = null;

  constructor() {
    super(9, '#document', null);
    this.ownerDocument = this;
    this.documentElement = new MiniElement('html', this);
    this.body = new MiniElement('body', this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.activeElement = this.body;
    this.defaultView = new MiniWindow(this);
  }
  createElement(tag: string) {
    return new MiniElement(tag, this);
  }
  createElementNS(_ns: string, tag: string) {
    return new MiniElement(tag, this);
  }
  createTextNode(text: string) {
    return new MiniText(text, this);
  }
  createComment(text: string) {
    return new MiniComment(text, this);
  }
  getElementById(id: string) {
    return this.body.findById(id);
  }
}

function installMiniDom(): {
  doc: MiniDocument;
  container: MiniElement;
  cleanup: () => void;
} {
  const g = globalThis as Record<string, unknown>;
  const saved = {
    window: g.window,
    document: g.document,
    HTMLElement: g.HTMLElement,
    HTMLTextAreaElement: g.HTMLTextAreaElement,
    HTMLInputElement: g.HTMLInputElement,
    Element: g.Element,
    Node: g.Node,
    Event: g.Event,
    requestAnimationFrame: g.requestAnimationFrame,
    IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
  };
  const doc = new MiniDocument();
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  g.window = doc.defaultView;
  g.document = doc;
  g.HTMLElement = MiniElement;
  g.HTMLTextAreaElement = MiniElement;
  g.HTMLInputElement = MiniElement;
  g.Element = MiniElement;
  g.Node = MiniNode;
  g.Event = MiniEvent;
  g.requestAnimationFrame = doc.defaultView.requestAnimationFrame.bind(doc.defaultView);
  g.IS_REACT_ACT_ENVIRONMENT = true;

  return {
    doc,
    container,
    cleanup: () => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete g[k];
        else g[k] = v;
      }
    },
  };
}

function makeCourseHomeDto(overrides?: {
  examCode?: string;
  ctaHref?: string;
}): CourseHomeDTO {
  return {
    learnerId: 'learner_ui_test',
    contentReleaseId: 'rel_ui_test',
    serverNow: '2026-06-16T14:00:00.000Z',
    activeAttempt: null,
    course: {
      courseId: 'course-demo-f',
      title: 'Demo Foundations',
      examCode: overrides?.examCode ?? 'DEMO-F',
      examGuideVersion: '1.0',
      summary: 'Course summary',
    },
    primaryAction: {
      kind: 'recall_questions',
      isBrandNewLearner: false,
      label: 'Worth another look',
      headline: '2 questions from earlier lessons',
      description: 'The same ideas in new cases',
      ctaLabel: 'Answer 2 questions',
      ctaHref: overrides?.ctaHref ?? '/questions?exam=demo-f',
      lessonId: 'topic-1-1-lesson-1',
      topicId: 'topic-1-1',
      attemptId: null,
      secondaryActions: [],
    },
    openReviewFlags: [],
    examDomains: [],
    mockExams: [],
    totals: {
      publishedTopics: 1,
      publishedLessons: 2,
      completedLessons: 1,
      inProgressLessons: 0,
    },
  };
}

describe('Recall mode in LessonQuizPanel, LessonQuizNavButtons, and LessonEndScreen (#184)', () => {
  it('offers Finish recall once all questions have answers', () => {
    const html = renderToStaticMarkup(
      React.createElement(LessonQuizNavButtons, {
        mode: 'recall',
        quizQuestions: UNANSWERED_QUIZ_META,
        questionIndex: 1,
        surfaces: [
          makeSurface('inline_rq_1_abc', 'Question 1', 'First prompt', makeGrading('s1', true)),
          makeSurface('inline_rq_2_def', 'Question 2', 'Second prompt', makeGrading('s2', true)),
        ],
        totalBeats: 0,
        busy: false,
        onSelectQuestion: () => {},
        onGoToStep: () => {},
        onFinishQuiz: () => {},
      })
    );

    expect(html).toContain('Finish recall');
  });

  it('renders Q1 bottom-left as "Back to course" link and Q2 as "Previous question" in recall mode', () => {
    const surfaces = [
      makeSurface('inline_rq_1_abc', 'Question 1', 'First prompt'),
      makeSurface('inline_rq_2_def', 'Question 2', 'Second prompt'),
    ];

    const q1Html = renderToStaticMarkup(
      React.createElement(LessonQuizNavButtons, {
        mode: 'recall',
        quizQuestions: UNANSWERED_QUIZ_META,
        questionIndex: 0,
        surfaces,
        totalBeats: 0,
        busy: false,
        onSelectQuestion: () => {},
        onGoToStep: () => {},
        onFinishQuiz: () => {},
      })
    );
    expect(q1Html).toContain('Back to course');
    expect(q1Html).toContain('href="/course"');
    expect(q1Html).not.toContain('Back to Step');

    const q2Html = renderToStaticMarkup(
      React.createElement(LessonQuizNavButtons, {
        mode: 'recall',
        quizQuestions: UNANSWERED_QUIZ_META,
        questionIndex: 1,
        surfaces,
        totalBeats: 0,
        busy: false,
        onSelectQuestion: () => {},
        onGoToStep: () => {},
        onFinishQuiz: () => {},
      })
    );
    expect(q2Html).toContain('Previous question');
    expect(q2Html).not.toContain('Back to course');
  });

  it('keeps pre-answer recall screen free of origin names, hides box on right answer, and shows refresher box on wrong answer', () => {
    const recallMetaUnanswered = new Map<number, RecallQuestionMetaDTO>([
      [
        0,
        {
          questionIndex: 0,
          surfaceId: 'inline_rq_1_abc',
          answered: false,
          isCorrect: null,
          lessonId: null,
          beatId: null,
          beatIndex: null,
          lessonTitle: null,
          stepTitle: null,
          stepHref: null,
        },
      ],
    ]);

    const unansweredHtml = renderToStaticMarkup(
      React.createElement(LessonQuizPanel, {
        mode: 'recall',
        recallMetaByQuestionIndex: recallMetaUnanswered,
        quizQuestions: UNANSWERED_QUIZ_META,
        questionIndex: 0,
        surfaces: [makeSurface('inline_rq_1_abc', 'Question 1', 'Neutral prompt')],
        retakeEpoch: 0,
        busy: false,
        widgetErrors: [],
        faultedSurfaceIds: {},
        onSelectQuestion: () => {},
        onGoToStep: () => {},
        onRetryLoad: () => {},
        onContinueInChat: () => {},
        renderConflictBanner: () => null,
      })
    );
    expect(unansweredHtml).toContain('Neutral prompt');
    expect(unansweredHtml).not.toContain('Need a quick refresher');
    expect(unansweredHtml).not.toContain('How agents loop');
    expect(unansweredHtml).not.toContain('Open the step');

    const recallMetaAnswered = new Map<number, RecallQuestionMetaDTO>([
      [
        0,
        {
          questionIndex: 0,
          surfaceId: 'inline_rq_1_abc',
          answered: true,
          isCorrect: true,
          lessonId: 'topic-1-1-lesson-1',
          beatId: 'beat_1_route_flow',
          beatIndex: 0,
          lessonTitle: 'How agents loop',
          stepTitle: 'Route flow',
          stepHref: '/lessons/topic-1-1-lesson-1?beat=beat_1_route_flow&from=questions',
        },
      ],
    ]);

    const rightHtml = renderToStaticMarkup(
      React.createElement(LessonQuizPanel, {
        mode: 'recall',
        recallMetaByQuestionIndex: recallMetaAnswered,
        quizQuestions: UNANSWERED_QUIZ_META,
        questionIndex: 0,
        surfaces: [makeSurface('inline_rq_1_abc', 'Question 1', 'Neutral prompt', makeGrading('s1', true))],
        retakeEpoch: 0,
        busy: false,
        widgetErrors: [],
        faultedSurfaceIds: {},
        onSelectQuestion: () => {},
        onGoToStep: () => {},
        onRetryLoad: () => {},
        onContinueInChat: () => {},
        renderConflictBanner: () => null,
      })
    );
    expect(rightHtml).not.toContain('quiz-missed-step-callout');
    expect(rightHtml).not.toContain('Need a quick refresher');

    const wrongMeta = new Map<number, RecallQuestionMetaDTO>([
      [
        0,
        {
          ...recallMetaAnswered.get(0)!,
          isCorrect: false,
        },
      ],
    ]);
    const wrongHtml = renderToStaticMarkup(
      React.createElement(LessonQuizPanel, {
        mode: 'recall',
        recallMetaByQuestionIndex: wrongMeta,
        quizQuestions: UNANSWERED_QUIZ_META,
        questionIndex: 0,
        surfaces: [makeSurface('inline_rq_1_abc', 'Question 1', 'Neutral prompt', makeGrading('s2', false))],
        retakeEpoch: 0,
        busy: false,
        widgetErrors: [],
        faultedSurfaceIds: {},
        onSelectQuestion: () => {},
        onGoToStep: () => {},
        onRetryLoad: () => {},
        onContinueInChat: () => {},
        renderConflictBanner: () => null,
      })
    );
    expect(wrongHtml).toContain('Need a quick refresher? This question is from How agents loop.');
    expect(wrongHtml).toContain('Open the step');
    expect(wrongHtml).toContain(
      'href="/lessons/topic-1-1-lesson-1?beat=beat_1_route_flow&amp;from=questions"'
    );
  });

  it('renders recall End screen with exact copy for 0, 1, and 2 missed questions and no retake or uncovered-steps copy', () => {
    const recallMeta = new Map<number, RecallQuestionMetaDTO>([
      [
        0,
        {
          questionIndex: 0,
          surfaceId: 'inline_rq_1_abc',
          answered: true,
          isCorrect: false,
          lessonId: 'topic-1-1-lesson-1',
          beatId: 'beat_1_route_flow',
          beatIndex: 0,
          lessonTitle: 'How agents loop',
          stepTitle: 'Route flow',
          stepHref: '/lessons/topic-1-1-lesson-1?beat=beat_1_route_flow&from=questions',
        },
      ],
      [
        1,
        {
          questionIndex: 1,
          surfaceId: 'inline_rq_2_def',
          answered: true,
          isCorrect: false,
          lessonId: 'topic-2-1-lesson-1',
          beatId: 'beat_1_tool_boundary',
          beatIndex: 0,
          lessonTitle: 'Tool boundaries',
          stepTitle: 'Boundaries',
          stepHref: '/lessons/topic-2-1-lesson-1?beat=beat_1_tool_boundary&from=questions',
        },
      ],
    ]);

    // 0 missed
    const html0 = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        mode: 'recall',
        recallMetaByQuestionIndex: recallMeta,
        quizQuestions: UNANSWERED_QUIZ_META,
        surfaces: [
          makeSurface('inline_rq_1_abc', 'Question 1', 'P1', makeGrading('s1', true)),
          makeSurface('inline_rq_2_def', 'Question 2', 'P2', makeGrading('s2', true)),
        ],
        totalBeats: 4,
        nextStep: null,
        busy: false,
        onGoToStep: () => {},
        onRetakeQuiz: () => {},
      })
    );
    expect(html0).toContain('Done for today');
    expect(html0).toContain('You got 2 out of 2');
    expect(html0).toContain('Nice work.');
    expect(html0).toContain('Back to course');
    expect(html0).not.toContain('Take the quiz again');
    expect(html0).not.toContain('lesson-end-uncovered-steps');

    // 1 missed
    const html1 = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        mode: 'recall',
        recallMetaByQuestionIndex: recallMeta,
        quizQuestions: UNANSWERED_QUIZ_META,
        surfaces: [
          makeSurface('inline_rq_1_abc', 'Question 1', 'P1', makeGrading('s1', false)),
          makeSurface('inline_rq_2_def', 'Question 2', 'P2', makeGrading('s2', true)),
        ],
        totalBeats: 4,
        nextStep: null,
        busy: false,
        onGoToStep: () => {},
        onRetakeQuiz: () => {},
      })
    );
    expect(html1).toContain('You got 1 out of 2');
    expect(html1).toContain('The one you missed comes back tomorrow.');
    expect(html1).toContain('Open the step');
    expect(html1).not.toContain('Take the quiz again');
    expect(html1).not.toContain('lesson-end-uncovered-steps');

    // 2 missed
    const html2 = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        mode: 'recall',
        recallMetaByQuestionIndex: recallMeta,
        quizQuestions: UNANSWERED_QUIZ_META,
        surfaces: [
          makeSurface('inline_rq_1_abc', 'Question 1', 'P1', makeGrading('s1', false)),
          makeSurface('inline_rq_2_def', 'Question 2', 'P2', makeGrading('s2', false)),
        ],
        totalBeats: 4,
        nextStep: null,
        busy: false,
        onGoToStep: () => {},
        onRetakeQuiz: () => {},
      })
    );
    expect(html2).toContain('You got 0 out of 2');
    expect(html2).toContain('The 2 you missed come back tomorrow.');
  });

  it('keeps default Lesson mode completely unchanged', () => {
    const lessonMeta: LessonQuizQuestionMetaDTO[] = [
      {
        questionIndex: 0,
        assetId: 'asset_q1',
        surfaceId: 'surf_q1',
        coversBeatId: 'beat_1',
        coversBeatIndex: 0,
        coversStepTitle: 'Intro Step',
      },
    ];
    const navHtml = renderToStaticMarkup(
      React.createElement(LessonQuizNavButtons, {
        quizQuestions: lessonMeta,
        questionIndex: 0,
        surfaces: [makeSurface('surf_q1', 'Q1', 'Prompt 1')],
        totalBeats: 3,
        busy: false,
        onSelectQuestion: () => {},
        onGoToStep: () => {},
        onFinishQuiz: () => {},
      })
    );
    expect(navHtml).toContain('Back to Step 3');

    const endHtml = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        quizQuestions: lessonMeta,
        surfaces: [makeSurface('surf_q1', 'Q1', 'Prompt 1', makeGrading('s1', false))],
        totalBeats: 3,
        nextStep: null,
        busy: false,
        onGoToStep: () => {},
        onRetakeQuiz: () => {},
      })
    );
    expect(endHtml).toContain('Lesson complete');
    expect(endHtml).toContain('Take the quiz again');
    expect(endHtml).toContain('Review Step 1:');
    expect(endHtml).toContain('lesson-end-uncovered-steps');
  });
});

describe('Exam-scoped recall UI links and client payloads (#209)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    hoisted.routerRefresh.mockReset();
    hoisted.latestWidgetCallbacks = null;
  });

  it('preserves custom courseHref on recall LessonQuizNavButtons and LessonEndScreen while defaulting to /course', () => {
    const surfaces = [
      makeSurface('inline_rq_1_abc', 'Question 1', 'First prompt', makeGrading('s1', true)),
    ];
    const navHtml = renderToStaticMarkup(
      React.createElement(LessonQuizNavButtons, {
        mode: 'recall',
        courseHref: '/course?exam=demo-f',
        quizQuestions: [UNANSWERED_QUIZ_META[0]],
        questionIndex: 0,
        surfaces,
        totalBeats: 0,
        busy: false,
        onSelectQuestion: () => {},
        onGoToStep: () => {},
        onFinishQuiz: () => {},
      })
    );
    expect(navHtml).toContain('href="/course?exam=demo-f"');

    const endHtmlWithHref = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        mode: 'recall',
        courseHref: '/course?exam=demo-f',
        recallMetaByQuestionIndex: new Map(),
        quizQuestions: [UNANSWERED_QUIZ_META[0]],
        surfaces,
        totalBeats: 0,
        nextStep: null,
        busy: false,
        onGoToStep: () => {},
        onRetakeQuiz: () => {},
      })
    );
    expect(endHtmlWithHref).toContain('href="/course?exam=demo-f"');

    const endHtmlDefault = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        mode: 'recall',
        recallMetaByQuestionIndex: new Map(),
        quizQuestions: [UNANSWERED_QUIZ_META[0]],
        surfaces,
        totalBeats: 0,
        nextStep: null,
        busy: false,
        onGoToStep: () => {},
        onRetakeQuiz: () => {},
      })
    );
    expect(endHtmlDefault).toContain('href="/course"');
  });

  it('CourseHomeView and CourseHomeSkipRecallControl send the resolved exam to POST /api/recall/skip', async () => {
    const env = installMiniDom();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, skippedLocalDate: '2026-06-16' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    let root: Root | null = null;

    try {
      const { createRoot } = await import('react-dom/client');
      root = createRoot(env.container as unknown as HTMLElement);

      // 1. Explicit examId="demo-f" on CourseHomeView
      await act(async () => {
        root!.render(
          React.createElement(CourseHomeView, {
            data: makeCourseHomeDto({ examCode: 'DEMO-F', ctaHref: '/questions?exam=demo-f' }),
            learnerEmail: 'learner@example.com',
            examId: 'demo-f',
          })
        );
      });
      const skipBtn = env.container.findByTestId('course-skip-recall-today');
      expect(skipBtn).not.toBeNull();
      await act(async () => {
        skipBtn!.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe('/api/recall/skip');
      expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ exam: 'demo-f' });
      expect(hoisted.routerRefresh).toHaveBeenCalledTimes(1);

      // 2. Derived exam from primaryAction.ctaHref when examId prop is omitted (fresh mount)
      fetchMock.mockClear();
      await act(async () => {
        root!.render(
          React.createElement(CourseHomeView, {
            key: 'derived-demof',
            data: makeCourseHomeDto({ examCode: 'CCA-F', ctaHref: '/questions?exam=demo-f' }),
            learnerEmail: 'learner@example.com',
          })
        );
      });
      const derivedSkipBtn = env.container.findByTestId('course-skip-recall-today');
      await act(async () => {
        derivedSkipBtn!.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ exam: 'demo-f' });

      // 3. Default ccar-f when examId is omitted on CourseHomeSkipRecallControl
      fetchMock.mockClear();
      await act(async () => {
        root!.render(
          React.createElement(CourseHomeSkipRecallControl, {
            key: 'fresh-ccarf',
          })
        );
      });
      const defaultSkipBtn = env.container.findByTestId('course-skip-recall-today');
      await act(async () => {
        defaultSkipBtn!.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ exam: 'ccar-f' });
    } finally {
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      vi.unstubAllGlobals();
      env.cleanup();
    }
  });

  it('RecallQuestionsWorkspace preserves courseHref and passes resolved exam on GET/POST /api/recall/session, POST /api/a2ui/rpc, POST /api/tutor, and POST /api/tutor/stop (handleStopTurn)', async () => {
    const env = installMiniDom();
    const calls: Array<{ url: string; method: string; body: Record<string, unknown> | null }> = [];

    const tutorStreamHandle: { close: (() => void) | null } = { close: null };
    const initialSession: RecallSessionStateDTO = {
      dailySessionId: 'rds_ui_demo',
      sessionId: 'tsr_ui_demo',
      examId: 'demo-f',
      localDate: '2026-06-16',
      contentReleaseId: 'rel_demof',
      currentQuestionIndex: 0,
      completed: false,
      completedAt: null,
      questions: [
        {
          questionIndex: 0,
          surfaceId: 'inline_rq_1_abc',
          answered: false,
          isCorrect: null,
          lessonId: null,
          beatId: null,
          beatIndex: null,
          lessonTitle: null,
          stepTitle: null,
          stepHref: null,
        },
        {
          questionIndex: 1,
          surfaceId: 'inline_rq_2_def',
          answered: false,
          isCorrect: null,
          lessonId: null,
          beatId: null,
          beatIndex: null,
          lessonTitle: null,
          stepTitle: null,
          stepHref: null,
        },
      ],
      surfaces: [
        makeSurface('inline_rq_1_abc', 'Question 1', 'First demo prompt'),
        makeSurface('inline_rq_2_def', 'Question 2', 'Second demo prompt'),
      ],
    };

    const fetchMock = vi.fn().mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      const body =
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : null;
      calls.push({ url, method, body });

      if (url.startsWith('/api/recall/session') && method === 'GET') {
        return new Response(JSON.stringify({ ok: true, session: initialSession }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/a2ui/rpc') {
        const surfaceId = String(body?.surfaceId ?? 'inline_rq_1_abc');
        const gradedSurface = makeSurface(
          surfaceId,
          surfaceId === 'inline_rq_1_abc' ? 'Question 1' : 'Question 2',
          'Prompt',
          makeGrading(String(body?.submissionId ?? 'sub_1'), true)
        );
        return new Response(
          JSON.stringify({
            ok: true,
            surface: gradedSurface,
            result: { isCorrect: true },
            recallMeta: {
              lessonId: 'topic-1-1-lesson-1',
              beatId: 'beat_1_route_flow',
              beatIndex: 0,
              lessonTitle: 'How agents loop',
              stepTitle: 'Route flow',
              stepHref: '/lessons/topic-1-1-lesson-1?beat=beat_1_route_flow&from=questions&exam=demo-f',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/recall/session' && method === 'POST') {
        return new Response(
          JSON.stringify({
            ok: true,
            currentQuestionIndex: body?.questionIndex ?? 1,
            completed: body?.action === 'complete',
            completedAt: body?.action === 'complete' ? '2026-06-16T14:05:00.000Z' : null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/tutor') {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            tutorStreamHandle.close = () => {
              try {
                controller.close();
              } catch {
                // Already closed or cancelled
              }
            };
          },
          cancel() {
            tutorStreamHandle.close = null;
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream',
            'X-Introspect-Turn-Id': 'turn_recall_demo_1',
          },
        });
      }
      if (url === '/api/tutor/stop') {
        tutorStreamHandle.close?.();
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    let root: Root | null = null;
    try {
      const { createRoot } = await import('react-dom/client');
      root = createRoot(env.container as unknown as HTMLElement);
      await act(async () => {
        root!.render(
          React.createElement(RecallQuestionsWorkspace, {
            initialSession,
            initialMessages: [],
            initialCitations: [],
            learnerEmail: 'learner@example.com',
            examId: 'demo-f',
            courseHref: '/course?exam=demo-f',
          })
        );
      });

      // Q1 bottom-left Back to course link preserves courseHref
      const backLink = env.container.findByTestId('quiz-back-to-course-link');
      expect(backLink?.getAttribute('href')).toBe('/course?exam=demo-f');
      expect(hoisted.latestWidgetCallbacks).not.toBeNull();

      // 1. GET /api/recall/session?exam=demo-f via onRefreshSurfaceState
      await act(async () => {
        await hoisted.latestWidgetCallbacks!.onRefreshSurfaceState!('inline_rq_1_abc');
      });
      expect(calls.some((c) => c.method === 'GET' && c.url === '/api/recall/session?exam=demo-f')).toBe(
        true
      );

      // 2. POST /api/a2ui/rpc with exam: 'demo-f' for Q1
      await act(async () => {
        await hoisted.latestWidgetCallbacks!.onSubmitConceptCheck('inline_rq_1_abc', 'a', 'sub_q1');
      });
      const rpcQ1 = calls.find((c) => c.url === '/api/a2ui/rpc' && c.body?.surfaceId === 'inline_rq_1_abc');
      expect(rpcQ1?.body?.exam).toBe('demo-f');

      // 3. POST /api/recall/session go_to_question with exam: 'demo-f'
      const nextBtn = env.container.findByTestId('quiz-next-button');
      expect(nextBtn).not.toBeNull();
      await act(async () => {
        nextBtn!.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });
      const navCall = calls.find(
        (c) => c.url === '/api/recall/session' && c.method === 'POST' && c.body?.action === 'go_to_question'
      );
      expect(navCall?.body).toMatchObject({
        sessionId: 'tsr_ui_demo',
        action: 'go_to_question',
        questionIndex: 1,
        exam: 'demo-f',
      });

      // 4. POST /api/tutor with exam: 'demo-f', then click Stop -> POST /api/tutor/stop with exam: 'demo-f'
      const composer = env.container.findById('recall-tutor-composer');
      expect(composer).not.toBeNull();
      const setNativeValue = Object.getOwnPropertyDescriptor(
        MiniElement.prototype,
        'value'
      )!.set!;
      await act(async () => {
        env.doc.activeElement = composer!;
        composer!.dispatchEvent(new MiniEvent('focus', { bubbles: false }));
        composer!.dispatchEvent(new MiniEvent('focusin', { bubbles: true }));
        setNativeValue.call(composer!, 'Give me a hint');
        composer!.dispatchEvent(new MiniEvent('input', { bubbles: true }));
        composer!.dispatchEvent(new MiniEvent('change', { bubbles: true }));
      });
      const form = env.container.findAll((el) => el.tagName === 'FORM')[0];
      expect(form).not.toBeUndefined();
      await act(async () => {
        composer!.dispatchEvent(new MiniEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }));
        await Promise.resolve();
        await Promise.resolve();
      });
      const tutorCall = calls.find((c) => c.url === '/api/tutor');
      expect(tutorCall?.body?.exam).toBe('demo-f');

      const stopBtn = env.container.findByTestId('tutor-stop-button');
      expect(stopBtn).not.toBeNull();
      await act(async () => {
        stopBtn!.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
      });
      const stopCall = calls.find((c) => c.url === '/api/tutor/stop');
      expect(stopCall?.body).toMatchObject({
        sessionId: 'tsr_ui_demo',
        turnId: 'turn_recall_demo_1',
        exam: 'demo-f',
      });
      expect(typeof stopCall?.body?.logicalTurnId).toBe('string');

      // 5. Submit Q2 and click Finish -> POST /api/recall/session complete with exam: 'demo-f' + End screen Back to course href
      await act(async () => {
        await hoisted.latestWidgetCallbacks!.onSubmitConceptCheck('inline_rq_2_def', 'a', 'sub_q2');
      });
      const finishBtn = env.container.findByTestId('quiz-finish-button');
      expect(finishBtn).not.toBeNull();
      await act(async () => {
        finishBtn!.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });
      const completeCall = calls.find(
        (c) => c.url === '/api/recall/session' && c.method === 'POST' && c.body?.action === 'complete'
      );
      expect(completeCall?.body).toMatchObject({
        sessionId: 'tsr_ui_demo',
        action: 'complete',
        exam: 'demo-f',
      });
      const endBackLinks = env.container.findAll(
        (el) => el.tagName === 'A' && el.getAttribute('href') === '/course?exam=demo-f'
      );
      expect(endBackLinks.length).toBeGreaterThanOrEqual(1);
    } finally {
      tutorStreamHandle.close?.();
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      vi.unstubAllGlobals();
      env.cleanup();
    }
  });
});
