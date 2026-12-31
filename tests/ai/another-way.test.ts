import { describe, expect, it } from 'vitest';
import {
  buildNewViewIntroClosingInstruction,
  buildShowAnotherWayDirective,
  buildSimulationLabToolDescription,
  SHOW_ANOTHER_WAY_WORDS_ONLY_CLOSING_INSTRUCTION,
} from '@/lib/ai/another-way';
import { CITATION_PHRASES } from '@/lib/ai/prompt/citation-rules';
import { extractWrongFirstTry, firstTryLines } from '@/lib/ai/prompt/first-try-block';
import { lessonViewRulesSection } from '@/lib/ai/prompt/view-rules';
import { describeFinishedView } from '@/lib/ai/view-controls';
import { BOX_TAG_MEANINGS, RISK_TAG_MEANINGS } from '@/lib/ai/view-tags';
import type { SurfaceProjection } from '@/lib/contracts';

describe('lessonViewRulesSection (#167)', () => {
  it('states the compact #167 view rules, simulator guard, height cap, walkthrough rightChoiceId, and citation phrase without bloating normal turns', () => {
    const section = lessonViewRulesSection(['- Keep answers hidden.']);

    expect(section).toContain('- Keep answers hidden.');
    expect(section).toContain(CITATION_PHRASES.explainedInWords);
    expect(section).toMatch(/rightChoiceId/);
    expect(section).toMatch(/<= 2 decisions|at most 2 decisions/i);
    expect(section).toMatch(/1,140 px/i);
    expect(section).toMatch(/open_simulation_lab/);
    expect(section).toMatch(/From your tutor/i);
    expect(section.length).toBeLessThan(2100);
  });
});

describe('firstTryLines and extractWrongFirstTry (#167)', () => {
  const wrongFirstCheck: SurfaceProjection = {
    surfaceId: 'inline_asset_step_check',
    widgetKind: 'concept_check',
    placement: 'inline',
    revision: 2,
    summary: {
      prompt: 'Which hook blocks a refund before it runs?',
      checkKind: 'single_choice',
      options: [
        { id: 'opt_a', label: 'PostToolUse after payout' },
        { id: 'opt_b', label: 'PreToolUse returning deny' },
      ],
      firstAttempt: {
        selectedOptionId: 'opt_a',
        selectedOptionIds: ['opt_a'],
        isCorrect: false,
        feedback: 'PostToolUse runs only after the tool already executed.',
      },
    },
  };

  it('extracts the wrong first try for the step check and notes whether it is still open', () => {
    const wrong = extractWrongFirstTry([wrongFirstCheck], ['asset_step_check']);
    expect(wrong).toEqual({
      surfaceId: 'inline_asset_step_check',
      checkKind: 'single_choice',
      prompt: 'Which hook blocks a refund before it runs?',
      pickedLabels: ['PostToolUse after payout'],
      feedback: 'PostToolUse runs only after the tool already executed.',
      stillOpen: true,
    });
  });

  it('still extracts a wrong first try after grading finished, marking stillOpen false', () => {
    const gradedAfterWrongFirst: SurfaceProjection = {
      ...wrongFirstCheck,
      summary: {
        ...wrongFirstCheck.summary,
        grading: { isCorrect: true, correctOptionIds: ['opt_b'] },
      },
    };
    const wrong = extractWrongFirstTry([gradedAfterWrongFirst], ['asset_step_check']);
    expect(wrong?.stillOpen).toBe(false);
    expect(wrong?.pickedLabels).toEqual(['PostToolUse after payout']);
  });

  it('returns null when no check has a wrong first try', () => {
    const untouched: SurfaceProjection = {
      surfaceId: 'inline_asset_step_check',
      widgetKind: 'concept_check',
      placement: 'inline',
      revision: 1,
      summary: { prompt: 'Question?', options: [{ id: 'a', label: 'A' }] },
    };
    expect(extractWrongFirstTry([untouched])).toBeNull();
  });

  it('tells the Tutor in firstTryLines to focus a new view on the first-try mistake without revealing the answer', () => {
    const lines = firstTryLines([wrongFirstCheck]).join('\n');
    expect(lines).toContain('concept_check_between_tries');
    expect(lines).toContain('PostToolUse after payout');
    expect(lines).toMatch(/new view/i);
    expect(lines).toMatch(/NEVER/i);
  });
});

describe('buildShowAnotherWayDirective (#167)', () => {
  it('omits open_simulation_lab when no simulators are allowed and redirects simulator requests to another kind', () => {
    const directive = buildShowAnotherWayDirective({
      stepTitle: 'Write clear tool descriptions',
      stepIdea: 'Write unambiguous tool descriptions with input formats and boundaries.',
      widgetFocus: 'Comparing vague vs specific tool descriptions for order lookup.',
      earlierCases: ['Customer order lookup in the Step'],
      authoredWidgetKinds: ['concept_check'],
      existingExtraWidgetKinds: [],
      preferredWidgetKind: 'simulation_lab',
      openableSimulators: [],
      capReached: false,
    });

    expect(directive).not.toContain('open_simulation_lab:');
    expect(directive).toMatch(/simulator.*not available|no simulator/i);
    expect(directive).toMatch(/different kind|another kind/i);
    expect(directive).toContain('Comparing vague vs specific tool descriptions');
    expect(directive).toContain('Customer order lookup in the Step');
    expect(directive).toContain('rightChoiceId');
    expect(directive).toContain('perOptionRationales');
    expect(directive).toContain(BOX_TAG_MEANINGS.human);
    expect(directive).toContain(RISK_TAG_MEANINGS.low);
    expect(directive).toContain(RISK_TAG_MEANINGS.high);
    expect(directive).toMatch(/start to an end/i);
    expect(directive).toMatch(/draw no box/i);
  });

  it('offers open_simulation_lab with its own Lesson title and case when listed for the Step', () => {
    const directive = buildShowAnotherWayDirective({
      stepTitle: 'Block refunds over the limit',
      stepIdea: 'Enforce refund limits in PreToolUse before payout.',
      authoredWidgetKinds: ['concept_check'],
      existingExtraWidgetKinds: [],
      openableSimulators: [
        {
          archetype: 'hook_lifecycle',
          title: 'PreToolUse & PostToolUse Hook Gate Lab',
          scenarioSummary: 'Maya Chen asks for a $640 refund above the $500 limit.',
        },
      ],
      capReached: false,
    });

    expect(directive).toContain('open_simulation_lab');
    expect(directive).toContain('hook_lifecycle');
    expect(directive).toContain('PreToolUse & PostToolUse Hook Gate Lab');
    expect(directive).toMatch(/own Lesson.*title and case/i);
  });

  it('passes the wrong first try mistake into the directive and protects open answers', () => {
    const directive = buildShowAnotherWayDirective({
      stepTitle: 'Block over-cap refunds before they run',
      stepIdea: 'Stop over-limit refunds in PreToolUse with deny.',
      authoredWidgetKinds: ['concept_check'],
      existingExtraWidgetKinds: [],
      wrongFirstTry: {
        surfaceId: 'inline_cc_1',
        checkKind: 'single_choice',
        prompt: 'Which hook blocks a refund before payout?',
        pickedLabels: ['PostToolUse after payout'],
        feedback: 'PostToolUse runs only after the tool already executed.',
        stillOpen: true,
      },
      capReached: false,
    });

    expect(directive).toContain('PostToolUse after payout');
    expect(directive).toContain('PostToolUse runs only after the tool already executed.');
    expect(directive).toMatch(/still open|NEVER give away/i);
  });

  it('asks for a fresh third case in words on capReached and preserves citation phrase', () => {
    const directive = buildShowAnotherWayDirective({
      stepTitle: 'Branch on stop_reason',
      stepIdea: 'Branch on tool_use, end_turn, and max_tokens.',
      earlierCases: ['Billing triage loop', 'Pharmacy refill bot', 'Flight rebooking assistant'],
      authoredWidgetKinds: ['concept_check'],
      existingExtraWidgetKinds: ['architecture_diagram', 'scenario_walkthrough'],
      capReached: true,
    });

    expect(directive).toContain('[SHOW_ANOTHER_WAY_CAP_REACHED]');
    expect(directive).toContain('Billing triage loop');
    expect(directive).toContain('Flight rebooking assistant');
    expect(directive).toMatch(/different|fresh/i);
    expect(directive).toContain(CITATION_PHRASES.anotherWayInWords);
    expect(SHOW_ANOTHER_WAY_WORDS_ONLY_CLOSING_INSTRUCTION).toContain(
      CITATION_PHRASES.anotherWayInWords
    );
    expect(SHOW_ANOTHER_WAY_WORDS_ONLY_CLOSING_INSTRUCTION).toMatch(/do NOT promise/i);
  });
});

describe('buildNewViewIntroClosingInstruction (#167)', () => {
  it('embeds exact finished-view title, buttons, and citation phrase', () => {
    const finished = describeFinishedView({
      kind: 'architecture_diagram',
      input: {
        title: 'Tool loop path',
        layout: 'dag_tb',
        nodes: [
          { id: 'u', label: 'Request', role: 'user' },
          { id: 'a', label: 'Loop', role: 'agent' },
        ],
        edges: [{ id: 'e1', from: 'u', to: 'a', label: 'User sends task', kind: 'data' }],
      },
    });
    const note = buildNewViewIntroClosingInstruction(finished);

    expect(note).toContain('Title: Tool loop path');
    expect(note).toContain('"Ask about this"');
    expect(note).toContain(CITATION_PHRASES.newViewIntro);
    expect(note).toMatch(/open check/i);
  });
});

describe('Exam-aware open_simulation_lab description and non-home simulator sanitization (#212)', () => {
  const EXPECTED_CCAR_F_DESCRIPTION =
    'Open a persistent Stage SimulationLab backed by a deterministic $0 declarative state machine across all 5 CCA-F archetypes (agentic_loop, hook_lifecycle, tool_choice_router, context_compaction, validation_retry). On a Lesson step it opens with its own Lesson title and case; leave tutorAnnotation blank unless you have a very short 1-sentence note so the view stays within the 1,140 px opening height.';

  it('keeps exact #203 CCA-F tool description for ccar-f and drops "all 5 CCA-F archetypes" outside ccar-f', () => {
    expect(buildSimulationLabToolDescription()).toBe(EXPECTED_CCAR_F_DESCRIPTION);
    expect(buildSimulationLabToolDescription('ccar-f')).toBe(EXPECTED_CCAR_F_DESCRIPTION);
    expect(buildSimulationLabToolDescription('CCA-F')).toBe(EXPECTED_CCAR_F_DESCRIPTION);

    for (const examCode of ['demo-f', 'ccdv-f', 'ccar-p', 'ccdv-p']) {
      const desc = buildSimulationLabToolDescription(examCode);
      expect(desc, examCode).not.toContain('CCA-F');
      expect(desc, examCode).not.toContain('all 5 CCA-F archetypes');
      for (const archetype of [
        'agentic_loop',
        'hook_lifecycle',
        'tool_choice_router',
        'context_compaction',
        'validation_retry',
      ]) {
        expect(desc, `${examCode}:${archetype}`).toContain(archetype);
      }
    }
  });

  it('strips all Exam objective(s) forms from borrowed simulator summaries outside Home Course while keeping ccar-f Home Course unchanged', () => {
    const simulators = [
      {
        archetype: 'agentic_loop' as const,
        title: 'Agentic Loop Lab (Exam objective 1.1)',
        scenarioSummary:
          'Exam objective 1.1 trap: verify stop_reason branches cleanly — Exam objectives 4.3 & 4.4.',
      },
    ];

    const nonHomeByFlag = buildShowAnotherWayDirective({
      stepTitle: 'Branch on stop_reason',
      stepIdea: 'Check stop_reason after each Messages API call.',
      authoredWidgetKinds: ['concept_check'],
      existingExtraWidgetKinds: [],
      openableSimulators: simulators,
      capReached: false,
      examCode: 'ccar-f',
      isHomeCourse: false,
    });
    expect(nonHomeByFlag).not.toMatch(/Exam\s+objectives?/i);
    expect(nonHomeByFlag).toContain('Agentic Loop Lab');
    expect(nonHomeByFlag).toContain('Verify stop_reason branches cleanly.');

    const nonHomeByExam = buildShowAnotherWayDirective({
      stepTitle: 'Branch on stop_reason',
      stepIdea: 'Check stop_reason after each Messages API call.',
      authoredWidgetKinds: ['concept_check'],
      existingExtraWidgetKinds: [],
      openableSimulators: simulators,
      capReached: false,
      examCode: 'demo-f',
    });
    expect(nonHomeByExam).not.toMatch(/Exam\s+objectives?/i);
    expect(nonHomeByExam).toContain('Verify stop_reason branches cleanly.');

    const ccarFHome = buildShowAnotherWayDirective({
      stepTitle: 'Branch on stop_reason',
      stepIdea: 'Check stop_reason after each Messages API call.',
      authoredWidgetKinds: ['concept_check'],
      existingExtraWidgetKinds: [],
      openableSimulators: simulators,
      capReached: false,
      examCode: 'ccar-f',
      isHomeCourse: true,
    });
    expect(ccarFHome).toContain('Exam objective 1.1');
  });
});
