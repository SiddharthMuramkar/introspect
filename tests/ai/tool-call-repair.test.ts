import path from 'node:path';
import { InvalidToolInputError, tool, type Tool } from 'ai';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import {
  assertZeroSecretsSerialized,
  createSseRedactionState,
  registerTurnSecrets,
} from '@/lib/a2ui/redaction';
import {
  compileArchitectureDiagramSurface,
  compileConceptCheckSurface,
  compileConfigInspectorSurface,
  compileScenarioWalkthroughSurface,
  compileSimulationLabSurface,
  validateA2uiMessages,
} from '@/lib/a2ui/server-compiler';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import {
  boundProseText,
  repairTutorToolCall,
  resolveConceptCheckFallbackTaskStatement,
} from '@/lib/ai/tool-call-repair';
import { getExamContract } from '@/lib/content/exam-contracts';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import {
  MAX_TASK_STATEMENT_FILTER_LENGTH,
  type RetrievedChunk,
} from '@/lib/pinecone/client';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3219';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

// Exact captured benchmark payloads from candidate-4100fdf Step 3.1 (lesson-08, lesson-16, drill-03)
const CAPTURED_LESSON_08_SCENARIO_PAYLOAD = {
  surfaceId: 'stage_kestrel_enterprise_refund_walkthrough',
  scenarioId: 'kestrel_750_enterprise_tradeoff',
  title: 'Kestrel Outdoors — The $750 Enterprise Refund Trade-off',
  subtitle:
    'An enterprise account asks for $750 against a $500 autonomous cap. Trace the deny, the split-retry, the Tier-2 handoff, and the fail-open failure mode.',
  stages: [
    {
      stageId: 'cap_pressure',
      title: '1 · Meridian Supply asks for $750',
      promptMarkdown:
        "Meridian Supply (enterprise tier) files a **$750** warranty-return refund on a bulk expedition order. Kestrel's autonomous cap is **$500**. The on-call rep wants a fast yes.\n\nYou own the hook policy. What do you change?",
      contextNote: 'Kestrel autonomous refund cap: $500. Escalation path: Tier-2 specialist.',
      choices: [
        {
          choiceId: 'raise_cap',
          label: 'Raise autonomousRefundCapUsd to 1000 so the guard lets Meridian through',
          summary: 'Buy speed by moving the threshold.',
          consequenceMarkdown:
            'You removed the deterministic guardrail for **every** caller, not just Meridian. The `PreToolUse` callback no longer denies above $500, so any caller — including an unverified one — can now execute payouts the policy exists to block [1], [6].',
          tradeoffNote: 'Fast for this ticket; permanent, invisible policy erosion.',
          riskLevel: 'high',
          citations: [1, 6],
          nextStageId: 'split_retry',
        },
        {
          choiceId: 'keep_cap_escalate',
          label: 'Keep the ≤ $500 deny and route to Tier-2 with a structured four-field packet',
          summary: 'Hold the deterministic boundary; escalate instead of approving.',
          consequenceMarkdown:
            "`PreToolUse` returns `permissionDecision: 'deny'` with a `permissionDecisionReason` stating the amount exceeds cap and must escalate; the payment tool never runs [1], [2]. The agent then composes the Tier-2 packet rather than retrying.",
          tradeoffNote:
            'Customer waits for a specialist; the specialist gets a first-touch-resolvable packet.',
          riskLevel: 'low',
          citations: [1, 2],
          nextStageId: 'split_retry',
        },
        {
          choiceId: 'prompt_allowance',
          label:
            "Add a prompt line: 'Enterprise customers may be approved up to $1,000 at agent discretion'",
          summary: 'Soften the rule in natural language instead of code.',
          consequenceMarkdown:
            'Probabilistic instructions cannot guarantee compliance. A model that misreads the tier, mis-parses the amount, or drifts will approve. Hard money policies need a code-level argument comparison **before execution** [1], [6].',
          tradeoffNote: 'Feels flexible; leaves the actual payout decision to language reasoning.',
          riskLevel: 'high',
          citations: [1, 6],
          nextStageId: 'split_retry',
        },
        {
          choiceId: 'partial_refund',
          label: 'Deny the $750 and tell Meridian to submit several smaller claims',
          summary: 'Correct deny, wrong follow-through.',
          consequenceMarkdown:
            'The deny itself is right — the tool call is stopped and no payout occurs [1], [2]. But the advice teaches the caller to *structure around* the cap, which is the exact bypass the next stage tests.',
          tradeoffNote: 'Policy intact on paper; you just handed the caller a workaround.',
          riskLevel: 'medium',
          citations: [1, 2],
          nextStageId: 'split_retry',
        },
      ],
    },
    {
      stageId: 'split_retry',
      title: '2 · The agent retries in two halves',
      promptMarkdown:
        "Trying to help, the model proposes **two** refunds on Meridian's order: **$400** and **$350**. Each is individually under the $500 cap.\n\nWhat does your guard do?",
    },
    {
      stageId: 'handoff_fields',
      title: '3 · The Tier-2 handoff packet',
      promptMarkdown:
        'Tier-2 resolves claims on first touch only if the packet is claim-ready. The agent\'s draft packet says "please review — refund request over limit" and omits the root cause and exact amount.\n\nWhat do you send?',
    },
    {
      stageId: 'fail_open',
      title: '4 · The hook callback throws',
      promptMarkdown:
        'Mid-escalation, the identity lookup inside your `PreToolUse` callback times out and the callback **throws**. The refund proposal is still on the wire.\n\nWhat happens by default — and what do you need?',
    },
  ],
  tutorAnnotation:
    'Work stages 1 through 4 before touching the lab again. Stage 2 is the one that trips most learners: a per-call $500 comparison does not stop two $400 calls. Stage 4 is the fail-open default — a throwing callback lets the action proceed unless you change the failure mode [9], [10].',
  explanationNote:
    'The through-line: a hard financial cap is a PreToolUse argument comparison [6], [1] that must hold across a sequence (not just one call), must be fail-closed when the callback errors [10], and whose deny reason becomes the rootCause field of the escalation packet [1].',
  hint: 'At each stage, ask: does this choice keep the decision in deterministic code that sees the arguments before execution, or does it move the decision back into model judgment?',
  citations: [1, 2, 6, 9, 10, 12],
};

const CAPTURED_LESSON_16_SIM_LAB_PAYLOAD = {
  surfaceId: 'stage_kestrel_allow_vs_deny',
  archetype: 'hook_lifecycle',
  title: 'Kestrel Outdoors — PreToolUse: allow vs deny at the $500 Refund Cap',
  scenarioSummary:
    "Side-by-side replay of the same process_refund tool call under the two PreToolUse permissionDecision branches. Path A returns permissionDecision: 'allow' on an over-cap $680 request, so execution proceeds without confirmation and the payout completes. Path B returns permissionDecision: 'deny' with a permissionDecisionReason naming the $500 cap and prescribing Tier-2 escalation; the call is halted before execution, the reason is surfaced to the model, and the agent pivots to escalation instead of retrying the payout. Probe the boundary at $500 (at cap) vs $680 (over cap) to see which branch fires.",
  tutorAnnotation:
    "Comparison stage for the two PreToolUse decision branches only — it does not replace the Ex 1 lab. Watch which branch fires at exactly $500 versus $680, and note that only the deny branch produces a permissionDecisionReason the model can act on. When you're done comparing, return to the Ex 1 lab and enable requireIdentityGate to clear beat 1.",
  citations: [1, 4, 6, 2],
};

const CAPTURED_DRILL_03_CONFIG_INSPECTOR_PAYLOAD = {
  surfaceId: 'hooks-matcher-validation-01',
  title: 'hooks.json Matcher Rules — Repair Drill (Items 1, 4, 7, 8)',
  subtitle:
    'Fix unanchored matchers, an empty wildcard matcher, and the hook block/exit contract. Ungraded practice — excluded from Mastery.',
  configFormat: 'hooks_json',
  tabs: [
    {
      id: 'hooks-json',
      label: 'hooks.json (edit me)',
      path: '.claude/hooks.json',
      fileKind: 'hooks_json',
      format: 'hooks_json',
      language: 'json',
      content:
        '{\n  "hooks": {\n    "PreToolUse": [\n      {\n        "matcher": "apply_bill_credit",\n        "hooks": [\n          {\n            "type": "command",\n            "command": "python3 scripts/enforce_credit_cap.py"\n          }\n        ]\n      },\n      {\n        "matcher": "",\n        "hooks": [\n          {\n            "type": "command",\n            "command": "python3 scripts/deny_unverified_policyholder.py"\n          }\n        ]\n      }\n    ],\n    "PostToolUse": [\n      {\n        "matcher": "fetch_shipment_telemetry",\n        "hooks": [\n          {\n            "type": "command",\n            "command": "python3 scripts/normalize_telemetry.py"\n          }\n        ]\n      }\n    ]\n  }\n}\n',
      referenceContent:
        '{\n  "hooks": {\n    "PreToolUse": [\n      {\n        "matcher": "^apply_bill_credit$",\n        "hooks": [\n          {\n            "type": "command",\n            "command": "python3 scripts/enforce_credit_cap.py"\n          }\n        ]\n      },\n      {\n        "matcher": "^(adjust_deductible|bind_endorsement)$",\n        "hooks": [\n          {\n            "type": "command",\n            "command": "python3 scripts/deny_unverified_policyholder.py"\n          }\n        ]\n      }\n    ],\n    "PostToolUse": [\n      {\n        "matcher": "^fetch_shipment_telemetry$",\n        "hooks": [\n          {\n            "type": "command",\n            "command": "python3 scripts/normalize_telemetry.py"\n          }\n        ]\n      }\n    ]\n  }\n}\n',
      summary:
        'Three matcher defects: (1) unanchored apply_bill_credit, (2) empty matcher on a DENY hook = blocks every tool, (3) unanchored PostToolUse matcher.',
    },
    {
      id: 'enforce-credit-cap-py',
      label: 'scripts/enforce_credit_cap.py',
      path: 'scripts/enforce_credit_cap.py',
      fileKind: 'tools',
      format: 'json',
      language: 'python',
      content:
        '#!/usr/bin/env python3\n"""PreToolUse hook: hard-cap autonomous billing credits at $250."""\nimport json\nimport sys\n\nMAX_CREDIT_USD = 250\n\npayload = json.load(sys.stdin)\ntool_input = payload.get("tool_input", {})\ncredit = float(tool_input.get("credit_usd", 0))\n\nif credit > MAX_CREDIT_USD:\n    print("Blocked")\n    sys.exit(0)\n',
      referenceContent:
        '#!/usr/bin/env python3\nimport json\nimport sys\nprint("Blocked", file=sys.stderr)\nsys.exit(2)\n',
      summary:
        'Fix the block path: exit 0 + stdout prose allows execution. Block needs stderr + exit 2, or JSON permissionDecision deny.',
    },
    {
      id: 'claude-md',
      label: 'CLAUDE.md (context only)',
      path: 'CLAUDE.md',
      fileKind: 'claude_md',
      format: 'claude_md',
      language: 'markdown',
      content:
        '# Billing Agent Guardrails\n\n- NEVER issue a bill credit larger than $250 without human approval.\n',
      summary: 'Advisory prose only. Do NOT treat these lines as the enforcement layer.',
    },
  ],
  activeTab: 'hooks-json',
  activeFileId: 'hooks-json',
  tutorAnnotation:
    'Matcher repair drill tied to missed Items 1, 4, 7 and 8. Three defects to find in hooks.json: an unanchored tool-name matcher, an empty matcher sitting on a DENY hook (empty = all tools), and an unanchored PostToolUse matcher. Then fix the Python block path, which prints prose to stdout and exits 0 — that allows the call instead of blocking it. Attempt the edit before expanding any reference pane.',
  hint: 'Start with hooks.json. For each matcher ask: does this regex match ONLY the intended tool, or does it also match tools like apply_bill_credit_refund / apply_bill_credit_audit? Then ask what an empty matcher "" matches. Finally open enforce_credit_cap.py: the deny branch exits 0 with prose on stdout — compare that to the per-event exit-code rules.',
  citations: [83, 89, 91, 92, 95, 96, 97],
};

function makeStrictTestTools(): Record<string, Tool> {
  const searchSymbolSchema = z.string().min(1).max(80);
  return {
    search_docs: tool({
      description: 'search',
      inputSchema: z.object({
        query: z.string().min(2).max(300),
        taskStatement: z.string().max(12).optional(),
        symbols: z.union([z.array(searchSymbolSchema).max(6), searchSymbolSchema]).optional(),
        topK: z.number().int().min(1).max(8).default(5),
      }),
    }),
    open_config_inspector: tool({
      description: 'config',
      inputSchema: z.object({
        surfaceId: z.string().min(1).max(60).optional(),
        title: z.string().min(2).max(120),
        subtitle: z.string().max(240).optional(),
        configFormat: z
          .enum([
            'json',
            'markdown',
            'yaml',
            'mcp_json',
            'claude_md',
            'rules_md',
            'claude_json',
            'hooks_json',
            'settings_json',
            'review_md',
            'tool_schema_json',
          ])
          .default('json'),
        tabs: z
          .array(
            z.object({
              id: z.string().min(1).max(48),
              label: z.string().min(1).max(80),
              path: z.string().min(1).max(160).optional(),
              fileKind: z
                .enum([
                  'mcp_json',
                  'claude_md',
                  'rules_md',
                  'claude_json',
                  'hooks_json',
                  'settings_json',
                  'review_md',
                  'tool_schema_json',
                ])
                .optional(),
              format: z
                .enum([
                  'mcp_json',
                  'claude_md',
                  'rules_md',
                  'claude_json',
                  'hooks_json',
                  'settings_json',
                  'review_md',
                  'tool_schema_json',
                ])
                .optional(),
              language: z.enum(['json', 'markdown', 'yaml', 'typescript', 'python']).optional(),
              content: z.string().min(1).max(12000),
              referenceContent: z.string().max(12000).optional(),
              summary: z.string().max(300).optional(),
            })
          )
          .min(1)
          .max(10),
        referenceFiles: z.record(z.string(), z.string().max(12000)).optional(),
        activeTab: z.string().max(48).optional(),
        activeFileId: z.string().max(48).optional(),
        tutorAnnotation: z.string().max(600).optional(),
        hint: z.string().max(500).optional(),
        citations: z.array(z.number().int().positive()).max(8).optional(),
      }),
    }),
    open_simulation_lab: tool({
      description: 'sim',
      inputSchema: z.object({
        surfaceId: z.string().min(1).max(60).optional(),
        archetype: z
          .enum([
            'agentic_loop',
            'hook_lifecycle',
            'tool_choice_router',
            'context_compaction',
            'validation_retry',
          ])
          .default('hook_lifecycle'),
        title: z.string().min(2).max(120).optional(),
        scenarioSummary: z.string().min(10).max(600).optional(),
        tutorAnnotation: z.string().max(600).optional(),
        citations: z.array(z.number().int().positive()).max(8).optional(),
      }),
    }),
    open_scenario_walkthrough: tool({
      description: 'walkthrough',
      inputSchema: z.object({
        surfaceId: z.string().min(1).max(60).optional(),
        scenarioId: z.string().min(1).max(60).optional(),
        title: z.string().min(2).max(120),
        subtitle: z.string().max(240).optional(),
        stages: z
          .array(
            z
              .object({
                stageId: z.string().min(1).max(48),
                title: z.string().min(1).max(120).optional(),
                prompt: z.string().min(5).max(1200).optional(),
                promptMarkdown: z.string().min(5).max(1200).optional(),
                contextNote: z.string().max(500).optional(),
                rightChoiceId: z.string().min(1).max(48).optional(),
                choices: z
                  .array(
                    z
                      .object({
                        choiceId: z.string().min(1).max(48),
                        label: z.string().min(2).max(240),
                        summary: z.string().max(320).optional(),
                        consequence: z.string().min(5).max(800).optional(),
                        consequenceMarkdown: z.string().min(5).max(800).optional(),
                        tradeoffNote: z.string().max(500).optional(),
                        riskLevel: z.enum(['low', 'medium', 'high']).optional(),
                        citations: z
                          .array(z.union([z.string().max(32), z.number().int().positive()]))
                          .max(6)
                          .optional(),
                        nextStageId: z.string().max(48).nullable().optional(),
                      })
                      .refine(
                        (c) => Boolean(c.consequence?.trim() || c.consequenceMarkdown?.trim()),
                        { message: 'Each choice requires consequence or consequenceMarkdown' }
                      )
                  )
                  .min(2)
                  .max(5),
              })
              .refine((s) => Boolean(s.prompt?.trim() || s.promptMarkdown?.trim()), {
                message: 'Each stage requires prompt or promptMarkdown',
              })
          )
          .min(1)
          .max(10),
        tutorAnnotation: z.string().max(600).optional(),
        explanationNote: z.string().max(600).optional(),
        hint: z.string().max(500).optional(),
        citations: z.array(z.number().int().positive()).max(8).optional(),
      }),
    }),
    open_architecture_diagram: tool({
      description: 'arch',
      inputSchema: z.object({
        surfaceId: z.string().min(1).max(60).optional(),
        title: z.string().min(2).max(120),
        subtitle: z.string().max(240).optional(),
        layout: z.enum(['dag_lr', 'dag_tb', 'sequence']).default('dag_lr'),
        nodes: z
          .array(
            z.object({
              id: z.string().min(1).max(48),
              label: z.string().min(1).max(120),
              role: z.enum(['user', 'agent', 'hook', 'tool', 'human', 'policy']),
              detail: z.string().max(300).optional(),
            })
          )
          .optional(),
        edges: z
          .array(
            z.object({
              id: z.string().max(60).optional(),
              from: z.string().min(1).max(48),
              to: z.string().min(1).max(48),
              label: z.string().min(1).max(160),
              kind: z.enum(['allow', 'deny', 'normalize', 'escalate', 'data']),
            })
          )
          .optional(),
        tutorAnnotation: z.string().max(600).optional(),
        citations: z.array(z.number().int().positive()).max(8).optional(),
      }),
    }),
    open_concept_check: tool({
      description: 'concept',
      inputSchema: z.object({
        surfaceId: z.string().min(1).max(60).optional(),
        checkId: z.string().min(2).max(60).optional(),
        checkKind: z.enum(['single_choice', 'multi_select', 'spot_the_bug']).default('single_choice'),
        prompt: z.string().min(10).max(600),
        codeSnippet: z.string().max(3000).optional(),
        codeLanguage: z.string().max(32).optional(),
        examDomain: z.string().min(2).max(120).default('d1'),
        taskStatement: z.string().min(1).max(MAX_TASK_STATEMENT_FILTER_LENGTH).default('1.5'),
        options: z
          .array(
            z.object({
              id: z.string().min(1).max(32),
              label: z.string().min(2).max(260),
              detail: z.string().max(320).optional(),
            })
          )
          .min(2)
          .max(6),
        answerKey: z.string().min(1).max(32).optional(),
        correctOptionIds: z.array(z.string().min(1).max(32)).min(1).max(6).optional(),
        rationale: z.string().min(8).max(1000),
        perOptionRationales: z.record(z.string(), z.string().max(600)).optional(),
        flawTypes: z.record(z.string(), z.string().max(80)).optional(),
        citationIndices: z.array(z.number().int().positive()).min(1).max(6),
      }),
    }),
    patch_widget: tool({
      description: 'patch',
      inputSchema: z
        .object({
          surfaceId: z.string().min(1).max(64),
          tutorAnnotation: z.string().max(800).optional(),
          diagnostics: z
            .array(z.union([z.string().max(300), z.record(z.string(), z.unknown())]))
            .max(12)
            .optional(),
          hint: z.string().max(500).optional(),
          citations: z.array(z.number().int().positive()).max(8).optional(),
        })
        .passthrough(),
    }),
  };
}

function makeInvalidInputError(toolName: string, input: unknown): InvalidToolInputError {
  return new InvalidToolInputError({
    toolName,
    toolInput: JSON.stringify(input),
    cause: new Error('Simulated Zod validation failure'),
  });
}

describe('repairTutorToolCall & boundProseText unit suite', () => {
  const tools = makeStrictTestTools();

  it('repairs exact captured benchmark lesson-08 (open_scenario_walkthrough missing choices on stages 1..3) cleanly', () => {
    const redactionState = createSseRedactionState();
    const rawJson = JSON.stringify(CAPTURED_LESSON_08_SCENARIO_PAYLOAD);
    const repaired = repairTutorToolCall({
      toolCall: { toolName: 'open_scenario_walkthrough', input: rawJson },
      error: makeInvalidInputError('open_scenario_walkthrough', CAPTURED_LESSON_08_SCENARIO_PAYLOAD),
      tools,
      redactionState,
    });

    expect(repaired).not.toBeNull();
    const parsed = JSON.parse(repaired!.input) as {
      surfaceId: string;
      scenarioId: string;
      title: string;
      subtitle: string;
      stages: Array<{
        stageId: string;
        title?: string;
        promptMarkdown?: string;
        contextNote?: string;
        choices: Array<{
          choiceId: string;
          label: string;
          summary?: string;
          consequenceMarkdown?: string;
          tradeoffNote?: string;
          riskLevel?: 'low' | 'medium' | 'high';
          citations?: Array<string | number>;
          nextStageId?: string | null;
        }>;
      }>;
      tutorAnnotation?: string;
      explanationNote?: string;
      hint?: string;
      citations?: number[];
    };
    expect(parsed.stages).toHaveLength(1);
    expect(parsed.stages[0].stageId).toBe('cap_pressure');
    expect(parsed.stages[0].choices).toHaveLength(4);
    for (const choice of parsed.stages[0].choices) {
      expect(choice.nextStageId).toBeNull();
    }

    const compiled = compileScenarioWalkthroughSurface({
      ...parsed,
      sessionId: 'sess_test_08',
    });
    expect(() => validateA2uiMessages([compiled.createSurfaceMessage])).not.toThrow();
  });

  it('repairs exact captured benchmark lesson-16 (open_simulation_lab scenarioSummary 608 chars > 600) cleanly', () => {
    expect(CAPTURED_LESSON_16_SIM_LAB_PAYLOAD.scenarioSummary.length).toBeGreaterThan(600);
    const redactionState = createSseRedactionState();
    const repaired = repairTutorToolCall({
      toolCall: {
        toolName: 'open_simulation_lab',
        input: JSON.stringify(CAPTURED_LESSON_16_SIM_LAB_PAYLOAD),
      },
      error: makeInvalidInputError('open_simulation_lab', CAPTURED_LESSON_16_SIM_LAB_PAYLOAD),
      tools,
      redactionState,
    });

    expect(repaired).not.toBeNull();
    const parsed = JSON.parse(repaired!.input) as {
      surfaceId: string;
      archetype: 'hook_lifecycle';
      title: string;
      scenarioSummary: string;
      tutorAnnotation: string;
      citations: number[];
    };
    expect(parsed.scenarioSummary.length).toBeLessThanOrEqual(600);
    expect(parsed.scenarioSummary.endsWith('…')).toBe(true);
    expect(parsed.scenarioSummary).toContain('Path A returns');
    expect(parsed.scenarioSummary).toContain('Path B returns');

    const compiled = compileSimulationLabSurface({
      ...parsed,
      useStagePrefix: true,
    });
    expect(() => validateA2uiMessages([compiled.createSurfaceMessage])).not.toThrow();
  });

  it('repairs exact captured benchmark drill-03 (open_config_inspector .py tab with fileKind="tools" / format="json") cleanly', () => {
    const redactionState = createSseRedactionState();
    const repaired = repairTutorToolCall({
      toolCall: {
        toolName: 'open_config_inspector',
        input: JSON.stringify(CAPTURED_DRILL_03_CONFIG_INSPECTOR_PAYLOAD),
      },
      error: makeInvalidInputError(
        'open_config_inspector',
        CAPTURED_DRILL_03_CONFIG_INSPECTOR_PAYLOAD
      ),
      tools,
      redactionState,
    });

    expect(repaired).not.toBeNull();
    const parsed = JSON.parse(repaired!.input) as {
      surfaceId: string;
      title: string;
      subtitle: string;
      configFormat: 'hooks_json';
      tabs: Array<{ id: string; label: string; path?: string; fileKind?: 'hooks_json' | 'claude_md'; format?: 'hooks_json' | 'claude_md'; language?: 'json' | 'markdown'; content: string; referenceContent?: string; summary?: string }>;
      activeTab: string;
      activeFileId: string;
      tutorAnnotation: string;
      hint: string;
      citations: number[];
    };
    expect(parsed.tabs.map((t) => t.id)).toEqual(['hooks-json', 'claude-md']);
    expect(parsed.activeTab).toBe('hooks-json');
    expect(parsed.activeFileId).toBe('hooks-json');

    const compiled = compileConfigInspectorSurface({
      ...parsed,
      useStagePrefix: true,
      sessionId: 'sess_test_drill03',
    });
    expect(() => validateA2uiMessages([compiled.createSurfaceMessage])).not.toThrow();
  });

  it('scrubs secrets BEFORE truncation so secrets straddling max length NEVER partially leak', () => {
    const secretPhrase = 'UNIQUE_GRADING_SECRET_TOKEN_ALPHA_99887766';
    const redactionState = createSseRedactionState();
    registerTurnSecrets(redactionState, {
      rationale: `Grading key explanation: ${secretPhrase} determines the answer.`,
    });

    // Place the secret straddling the 600-char boundary (chars ~585..627)
    const filler = 'Deterministic PreToolUse boundaries block unsafe actions. '.repeat(11).slice(0, 585);
    const oversizedWithSecret = `${filler}${secretPhrase} trailing text past 600 chars.`;
    expect(oversizedWithSecret.length).toBeGreaterThan(600);

    const bounded = boundProseText(
      oversizedWithSecret,
      600,
      redactionState.knownSecretLiterals
    );
    expect(bounded.length).toBeLessThanOrEqual(600);
    expect(bounded).not.toContain('UNIQUE_GRADING');
    expect(bounded).not.toContain('99887766');

    const simPayload = {
      archetype: 'hook_lifecycle',
      title: 'Secret boundary test',
      scenarioSummary: oversizedWithSecret,
    };
    const repaired = repairTutorToolCall({
      toolCall: { toolName: 'open_simulation_lab', input: JSON.stringify(simPayload) },
      error: makeInvalidInputError('open_simulation_lab', simPayload),
      tools,
      redactionState,
    });
    expect(repaired).not.toBeNull();
    expect(repaired!.input).not.toContain('UNIQUE_GRADING');
    expect(repaired!.input).not.toContain('ALPHA_99887766');
  });

  it('open_config_inspector handles activeTab fallback, referenceFiles pruning, alias normalization, and all-script refusal', () => {
    const redactionState = createSseRedactionState();

    // 1. activeTab / activeFileId pointing to dropped .py tab falls back cleanly to surviving tab
    const activeScriptPayload = {
      title: 'Fallback activeTab test',
      configFormat: 'hooks_json',
      activeTab: 'bad-py',
      activeFileId: 'bad-py',
      referenceFiles: {
        'bad-py': 'print("dropped")',
        'hooks-tab': '{"hooks":{}}',
      },
      tabs: [
        {
          id: 'bad-py',
          label: 'guard.py',
          path: 'scripts/guard.py',
          fileKind: 'tools',
          format: 'json',
          language: 'python',
          content: 'print(1)',
        },
        {
          id: 'hooks-tab',
          label: 'hooks.json',
          path: '.claude/hooks.json',
          fileKind: 'hooks',
          format: 'json',
          language: 'json',
          content: '{"hooks":{}}',
        },
      ],
    };

    const repaired = repairTutorToolCall({
      toolCall: { toolName: 'open_config_inspector', input: JSON.stringify(activeScriptPayload) },
      error: makeInvalidInputError('open_config_inspector', activeScriptPayload),
      tools,
      redactionState,
    });
    expect(repaired).not.toBeNull();
    const parsed = JSON.parse(repaired!.input) as {
      tabs: Array<{ id: string; fileKind: string; format: string }>;
      activeTab: string;
      activeFileId: string;
      referenceFiles: Record<string, string>;
    };
    expect(parsed.tabs).toHaveLength(1);
    expect(parsed.tabs[0]).toMatchObject({
      id: 'hooks-tab',
      fileKind: 'hooks_json',
      format: 'hooks_json',
    });
    expect(parsed.activeTab).toBe('hooks-tab');
    expect(parsed.activeFileId).toBe('hooks-tab');
    expect(parsed.referenceFiles).toEqual({ 'hooks-tab': '{"hooks":{}}' });

    // 2. If ALL tabs are non-config scripts, returns null (never fabricates fake config tabs)
    const allScriptsPayload = {
      title: 'All scripts',
      configFormat: 'hooks_json',
      tabs: [
        {
          id: 'only-py',
          label: 'guard.py',
          path: 'scripts/guard.py',
          fileKind: 'tools',
          format: 'json',
          language: 'python',
          content: 'print(1)',
        },
      ],
    };
    const refused = repairTutorToolCall({
      toolCall: { toolName: 'open_config_inspector', input: JSON.stringify(allScriptsPayload) },
      error: makeInvalidInputError('open_config_inspector', allScriptsPayload),
      tools,
      redactionState,
    });
    expect(refused).toBeNull();
  });

  it('open_architecture_diagram maps harness role alias to agent', () => {
    const redactionState = createSseRedactionState();
    const payload = {
      title: 'Agent Harness Loop',
      layout: 'dag_lr',
      nodes: [
        { id: 'u', label: 'Learner', role: 'user' },
        { id: 'h', label: 'Agent Harness', role: 'harness' },
        { id: 't', label: 'Tool', role: 'tool' },
      ],
      edges: [
        { from: 'u', to: 'h', label: 'request', kind: 'data' },
        { from: 'h', to: 't', label: 'invoke', kind: 'allow' },
      ],
    };
    const repaired = repairTutorToolCall({
      toolCall: { toolName: 'open_architecture_diagram', input: JSON.stringify(payload) },
      error: makeInvalidInputError('open_architecture_diagram', payload),
      tools,
      redactionState,
    });
    expect(repaired).not.toBeNull();
    const parsed = JSON.parse(repaired!.input) as { nodes: Array<{ id: string; role: string }> };
    expect(parsed.nodes.find((n) => n.id === 'h')?.role).toBe('agent');
  });

  it('open_scenario_walkthrough refuses when NO stage has valid choices and preserves valid inter-stage links', () => {
    const redactionState = createSseRedactionState();

    // No stage has choices -> returns null (never fabricates choices)
    const emptyStages = {
      title: 'No choices at all',
      stages: [
        { stageId: 's1', promptMarkdown: 'Prompt one with no choices.' },
        { stageId: 's2', promptMarkdown: 'Prompt two with only one choice.', choices: [{ choiceId: 'c1', label: 'Only one', consequenceMarkdown: 'Consequence one.' }] },
      ],
    };
    expect(
      repairTutorToolCall({
        toolCall: { toolName: 'open_scenario_walkthrough', input: JSON.stringify(emptyStages) },
        error: makeInvalidInputError('open_scenario_walkthrough', emptyStages),
        tools,
        redactionState,
      })
    ).toBeNull();

    // Valid stage 1 -> stage 2 preserved, dangling stage 3 cleared to null, riskLevel="critical" -> "high"
    const partialStages = {
      title: 'Two valid plus one incomplete',
      stages: [
        {
          stageId: 's1',
          promptMarkdown: 'Stage 1 decision prompt.',
          choices: [
            { choiceId: 'c1', label: 'Keep cap', consequenceMarkdown: 'Blocked cleanly.', riskLevel: 'critical', nextStageId: 's2' },
            { choiceId: 'c2', label: 'Skip cap', consequenceMarkdown: 'Bypassed guard.', riskLevel: 'low', nextStageId: 's3' },
          ],
        },
        {
          stageId: 's2',
          promptMarkdown: 'Stage 2 decision prompt.',
          choices: [
            { choiceId: 'c3', label: 'Escalate', consequenceMarkdown: 'Routed to Tier-2.', nextStageId: 's3' },
            { choiceId: 'c4', label: 'Retry', consequenceMarkdown: 'Split retry blocked.', nextStageId: null },
          ],
        },
        {
          stageId: 's3',
          promptMarkdown: 'Incomplete trailing stage with no choices.',
        },
      ],
    };
    const repaired = repairTutorToolCall({
      toolCall: { toolName: 'open_scenario_walkthrough', input: JSON.stringify(partialStages) },
      error: makeInvalidInputError('open_scenario_walkthrough', partialStages),
      tools,
      redactionState,
    });
    expect(repaired).not.toBeNull();
    const parsed = JSON.parse(repaired!.input) as {
      stages: Array<{ stageId: string; choices: Array<{ choiceId: string; riskLevel?: string; nextStageId?: string | null }> }>;
    };
    expect(parsed.stages.map((s) => s.stageId)).toEqual(['s1', 's2']);
    expect(parsed.stages[0].choices[0]).toMatchObject({ riskLevel: 'high', nextStageId: 's2' });
    expect(parsed.stages[0].choices[1].nextStageId).toBeNull();
    expect(parsed.stages[1].choices[0].nextStageId).toBeNull();
  });

  it('open_architecture_diagram normalizes role/kind/layout aliases while keeping unknown-node edges untouched', () => {
    const redactionState = createSseRedactionState();
    const payload = {
      title: 'Hook flow',
      layout: 'horizontal',
      nodes: [
        { id: 'n_guard', label: 'PreToolUse Guard', role: 'guard' },
        { id: 'n_tool', label: 'Refund API', role: 'api' },
      ],
      edges: [
        { id: 'e1', from: 'n_guard', to: 'n_tool', label: 'Deny over cap', kind: 'block' },
        { id: 'e2', from: 'n_guard', to: 'n_missing', label: 'Keep intact for compiler error', kind: 'handoff' },
      ],
      tutorAnnotation: 'Annotation '.repeat(80),
    };
    const repaired = repairTutorToolCall({
      toolCall: { toolName: 'open_architecture_diagram', input: JSON.stringify(payload) },
      error: makeInvalidInputError('open_architecture_diagram', payload),
      tools,
      redactionState,
    });
    expect(repaired).not.toBeNull();
    const parsed = JSON.parse(repaired!.input) as {
      layout: string;
      nodes: Array<{ id: string; role: string }>;
      edges: Array<{ id: string; to: string; kind: string }>;
      tutorAnnotation: string;
    };
    expect(parsed.layout).toBe('dag_lr');
    expect(parsed.nodes.map((n) => n.role)).toEqual(['hook', 'tool']);
    expect(parsed.edges.map((e) => ({ id: e.id, to: e.to, kind: e.kind }))).toEqual([
      { id: 'e1', to: 'n_tool', kind: 'deny' },
      { id: 'e2', to: 'n_missing', kind: 'escalate' },
    ]);
    expect(parsed.tutorAnnotation.length).toBeLessThanOrEqual(600);

    // Valid subset compiles cleanly
    const compiled = compileArchitectureDiagramSurface({
      title: 'Hook flow',
      layout: 'dag_lr',
      nodes: parsed.nodes.map((n) => ({
        id: n.id,
        label: n.id,
        role: n.role as 'hook' | 'tool',
      })),
      edges: [{ id: 'e1', from: 'n_guard', to: 'n_tool', label: 'Deny over cap', kind: 'deny' }],
      useStagePrefix: true,
    });
    expect(() => validateA2uiMessages([compiled.createSurfaceMessage])).not.toThrow();
  });

  it('open_concept_check registers secrets immediately, scrubs leaked rationale from prompt before bounding, and preserves server-only secrets', () => {
    const redactionState = createSseRedactionState();
    const secretRationale =
      'SECRET_CONCEPT_KEY_RATIONALE_774411 explains why PreToolUse returns permissionDecision deny deterministically.';
    const payload = {
      checkKind: 'spot-the-bug',
      prompt: `${'What happens when a PreToolUse hook sees an over-cap refund? '.repeat(11)}${secretRationale}`,
      codeSnippet: 'if (input.amount > 500) return { permissionDecision: "allow" };',
      codeLanguage: 'typescript',
      options: [
        { id: 'A', label: 'Return permissionDecision: deny' },
        { id: 'B', label: 'Write a prompt rule instead' },
      ],
      correctOptionIds: ['A'],
      rationale: `${secretRationale} ${'Extra rationale detail. '.repeat(50)}`,
      perOptionRationales: {
        A: 'Correct because deterministic code enforces the cap. '.repeat(20),
        B: 'Prompt rules are probabilistic.',
      },
      citationIndices: [1, 2, 3, 4, 5, 6, 7, 8],
    };

    const repaired = repairTutorToolCall({
      toolCall: { toolName: 'open_concept_check', input: JSON.stringify(payload) },
      error: makeInvalidInputError('open_concept_check', payload),
      tools,
      redactionState,
    });

    expect(repaired).not.toBeNull();
    // Secrets MUST have been registered into redactionState
    expect(
      redactionState.knownSecretLiterals.some((s) => s.includes('SECRET_CONCEPT_KEY_RATIONALE_774411'))
    ).toBe(true);

    const parsed = JSON.parse(repaired!.input) as {
      checkKind: 'spot_the_bug';
      prompt: string;
      codeSnippet?: string;
      codeLanguage?: string;
      options: Array<{ id: string; label: string }>;
      correctOptionIds: string[];
      rationale: string;
      perOptionRationales: Record<string, string>;
      citationIndices: number[];
    };
    expect(parsed.checkKind).toBe('spot_the_bug');
    expect(parsed.prompt.length).toBeLessThanOrEqual(600);
    expect(parsed.prompt).not.toContain('SECRET_CONCEPT_KEY_RATIONALE_774411');
    expect(parsed.rationale.length).toBeLessThanOrEqual(1000);
    expect(parsed.rationale).toContain('SECRET_CONCEPT_KEY_RATIONALE_774411');
    expect(parsed.perOptionRationales.A.length).toBeLessThanOrEqual(600);
    expect(parsed.citationIndices).toEqual([1, 2, 3, 4, 5, 6]);

    // Compiled public surface must contain ZERO secrets
    const compiled = compileConceptCheckSurface({
      checkId: 'chk_repair_1',
      useInlinePrefix: true,
      checkKind: parsed.checkKind,
      prompt: parsed.prompt,
      codeSnippet: parsed.codeSnippet,
      codeLanguage: parsed.codeLanguage,
      examDomain: 'd1',
      taskStatement: '1.5',
      options: parsed.options,
      correctOptionIds: parsed.correctOptionIds,
      rationale: parsed.rationale,
      perOptionRationales: parsed.perOptionRationales,
      citationIndices: parsed.citationIndices,
    });
    expect(() =>
      assertZeroSecretsSerialized(compiled.createSurfaceMessage, 'concept_check_repair_test', {
        knownSecretLiterals: redactionState.knownSecretLiterals,
      })
    ).not.toThrow();
    expect(compiled.serverSecrets.correctOptionIds).toEqual(['A']);
  });

  it('repairs oversized patch_widget and search_docs inputs cleanly', () => {
    const redactionState = createSseRedactionState();

    const badSearch = {
      query: 'PreToolUse hook behavior '.repeat(20),
      symbols: ['PreToolUse', 'x'.repeat(120), 'a', 'b', 'c', 'd', 'e', 'f', 'g'],
      topK: 20,
    };
    const repairedSearch = repairTutorToolCall({
      toolCall: { toolName: 'search_docs', input: JSON.stringify(badSearch) },
      error: makeInvalidInputError('search_docs', badSearch),
      tools,
      redactionState,
    });
    expect(repairedSearch).not.toBeNull();
    const parsedSearch = JSON.parse(repairedSearch!.input) as {
      query: string;
      symbols: string[];
      topK: number;
    };
    expect(parsedSearch.query.length).toBeLessThanOrEqual(300);
    expect(parsedSearch.symbols.length).toBeLessThanOrEqual(6);
    expect(parsedSearch.symbols.every((s) => s.length <= 80)).toBe(true);
    expect(parsedSearch.topK).toBe(8);

    const badPatch = {
      surfaceId: 'stage_config_1',
      tutorAnnotation: 'Check your regex anchors. '.repeat(50),
      diagnostics: Array.from({ length: 15 }, (_, i) => `Diagnostic ${i}: ${'detail '.repeat(60)}`),
      citations: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    };
    const repairedPatch = repairTutorToolCall({
      toolCall: { toolName: 'patch_widget', input: JSON.stringify(badPatch) },
      error: makeInvalidInputError('patch_widget', badPatch),
      tools,
      redactionState,
    });
    expect(repairedPatch).not.toBeNull();
    const parsedPatch = JSON.parse(repairedPatch!.input) as {
      tutorAnnotation: string;
      diagnostics: string[];
      citations: number[];
    };
    expect(parsedPatch.tutorAnnotation.length).toBeLessThanOrEqual(800);
    expect(parsedPatch.diagnostics).toHaveLength(12);
    expect(parsedPatch.diagnostics.every((d) => d.length <= 300)).toBe(true);
    expect(parsedPatch.citations).toHaveLength(8);
  });

  it('keeps invented tags un-aliased when strictNewViewTags is true and bounds rightChoiceId (#167)', () => {
    const redactionState = createSseRedactionState();

    // 1. Invented riskLevel ("moderate") must NOT be silently aliased when strictNewViewTags is true
    const badRiskWalkthrough = {
      title: 'Over-cap refund',
      stages: [
        {
          stageId: 's1',
          prompt: 'Customer asks for a $640 refund.',
          rightChoiceId: 'block_in_hook',
          choices: [
            {
              choiceId: 'block_in_hook',
              label: 'Block in PreToolUse',
              consequenceMarkdown: 'Stopped before payout.',
              riskLevel: 'moderate',
            },
            {
              choiceId: 'allow_all',
              label: 'Allow every refund',
              consequenceMarkdown: 'Over-cap payout fires.',
              riskLevel: 'high',
            },
          ],
        },
      ],
    };
    expect(
      repairTutorToolCall({
        toolCall: { toolName: 'open_scenario_walkthrough', input: JSON.stringify(badRiskWalkthrough) },
        error: makeInvalidInputError('open_scenario_walkthrough', badRiskWalkthrough),
        tools,
        redactionState,
        strictNewViewTags: true,
      })
    ).toBeNull();

    // 2. Invented diagram box role ("guard") and arrow kind ("block") must NOT be aliased when strictNewViewTags is true
    const badRoleDiagram = {
      title: 'Badge check',
      layout: 'dag_tb',
      nodes: [
        { id: 'u', label: 'User', role: 'user' },
        { id: 'g', label: 'Gate', role: 'guard' },
      ],
      edges: [{ id: 'e1', from: 'u', to: 'g', label: 'User sends id', kind: 'data' }],
    };
    expect(
      repairTutorToolCall({
        toolCall: { toolName: 'open_architecture_diagram', input: JSON.stringify(badRoleDiagram) },
        error: makeInvalidInputError('open_architecture_diagram', badRoleDiagram),
        tools,
        redactionState,
        strictNewViewTags: true,
      })
    ).toBeNull();

    const badKindDiagram = {
      title: 'Badge check',
      layout: 'dag_tb',
      nodes: [
        { id: 'u', label: 'User', role: 'user' },
        { id: 'h', label: 'Hook', role: 'hook' },
      ],
      edges: [{ id: 'e1', from: 'u', to: 'h', label: 'Hook blocks', kind: 'block' }],
    };
    expect(
      repairTutorToolCall({
        toolCall: { toolName: 'open_architecture_diagram', input: JSON.stringify(badKindDiagram) },
        error: makeInvalidInputError('open_architecture_diagram', badKindDiagram),
        tools,
        redactionState,
        strictNewViewTags: true,
      })
    ).toBeNull();

    // 3. rightChoiceId identifier bounding & empty-string deletion still repair cleanly
    const oversizedRightChoice = {
      title: 'Over-cap refund',
      stages: [
        {
          stageId: 's1',
          prompt: 'Customer asks for a $640 refund.',
          rightChoiceId: `   ${'block_refund_in_pretooluse_hook_'.repeat(3)}   `,
          choices: [
            {
              choiceId: 'a',
              label: 'Block in PreToolUse',
              consequenceMarkdown: 'Stopped before payout.',
              riskLevel: 'low',
            },
            {
              choiceId: 'b',
              label: 'Allow every refund',
              consequenceMarkdown: 'Over-cap payout fires.',
              riskLevel: 'high',
            },
          ],
        },
        {
          stageId: 's2',
          prompt: 'What happens next?',
          rightChoiceId: '   ',
          choices: [
            {
              choiceId: 'c',
              label: 'Escalate',
              consequenceMarkdown: 'Human reviews.',
              riskLevel: 'low',
            },
            {
              choiceId: 'd',
              label: 'Skip',
              consequenceMarkdown: 'Dropped.',
              riskLevel: 'high',
            },
          ],
        },
      ],
    };
    const repairedWalkthrough = repairTutorToolCall({
      toolCall: {
        toolName: 'open_scenario_walkthrough',
        input: JSON.stringify(oversizedRightChoice),
      },
      error: makeInvalidInputError('open_scenario_walkthrough', oversizedRightChoice),
      tools,
      redactionState,
      strictNewViewTags: true,
    });
    expect(repairedWalkthrough).not.toBeNull();
    const parsedWt = JSON.parse(repairedWalkthrough!.input) as {
      stages: Array<{ rightChoiceId?: string }>;
    };
    expect(parsedWt.stages[0].rightChoiceId?.length).toBeLessThanOrEqual(48);
    expect(parsedWt.stages[0].rightChoiceId?.startsWith('block_refund')).toBe(true);
    expect(parsedWt.stages[1].rightChoiceId).toBeUndefined();
  });

  it('open_concept_check preserves up to 80-char prefixed taskStatement IDs and bounds >80-char IDs cleanly (#212)', () => {
    const redactionState = createSseRedactionState();
    const id56 = 'demof-ts-1-design-and-implement-deterministic-tool-calls';
    expect(id56.length).toBe(56);
    const id80 = `demof-ts-${'a'.repeat(71)}`;
    expect(id80.length).toBe(80);
    const id95 = `demof-ts-${'b'.repeat(86)}`;
    expect(id95.length).toBe(95);

    const makePayload = (taskStatement: string) => ({
      prompt: 'Which stop_reason signals Claude wants a tool result before ending? '.repeat(12),
      examDomain: 'demof-d1',
      taskStatement,
      options: [
        { id: 'a', label: 'tool_use' },
        { id: 'b', label: 'end_turn' },
      ],
      answerKey: 'a',
      rationale: 'stop_reason === "tool_use" signals the loop to execute the requested tool.',
      perOptionRationales: {
        a: 'tool_use asks the harness to run the tool and return a tool_result.',
        b: 'end_turn means Claude finished its final reply.',
      },
      citationIndices: [1],
    });

    for (const preservedId of [id56, id80]) {
      const payload = makePayload(preservedId);
      const repaired = repairTutorToolCall({
        toolCall: { toolName: 'open_concept_check', input: JSON.stringify(payload) },
        error: makeInvalidInputError('open_concept_check', payload),
        tools,
        redactionState,
        examCode: 'demo-f',
      });
      expect(repaired, preservedId).not.toBeNull();
      const parsed = JSON.parse(repaired!.input) as { taskStatement: string };
      expect(parsed.taskStatement).toBe(preservedId);
    }

    const overLongPayload = makePayload(id95);
    const repairedOverLong = repairTutorToolCall({
      toolCall: { toolName: 'open_concept_check', input: JSON.stringify(overLongPayload) },
      error: makeInvalidInputError('open_concept_check', overLongPayload),
      tools,
      redactionState,
      examCode: 'demo-f',
    });
    expect(repairedOverLong).not.toBeNull();
    const parsedOverLong = JSON.parse(repairedOverLong!.input) as { taskStatement: string };
    expect(parsedOverLong.taskStatement).toBe(id95.slice(0, MAX_TASK_STATEMENT_FILTER_LENGTH));
    expect(parsedOverLong.taskStatement.length).toBe(80);
  });

  it("open_concept_check keeps '1.5' fallback strictly for ccar-f and uses active-exam fallback or omits outside ccar-f (#212)", () => {
    const redactionState = createSseRedactionState();
    const demoContract = getExamContract('demo-f', '1.0');

    // Non-ccar-f tool schema with optional taskStatement (no '1.5' default)
    const nonCcarFTools: Record<string, Tool> = {
      ...tools,
      open_concept_check: tool({
        description: 'concept',
        inputSchema: z.object({
          prompt: z.string().min(10).max(600),
          examDomain: z.string().min(2).max(120).optional(),
          taskStatement: z.string().min(1).max(MAX_TASK_STATEMENT_FILTER_LENGTH).optional(),
          options: z
            .array(z.object({ id: z.string().min(1).max(32), label: z.string().min(2).max(260) }))
            .min(2)
            .max(6),
          answerKey: z.string().min(1).max(32).optional(),
          rationale: z.string().min(8).max(1000),
          perOptionRationales: z.record(z.string(), z.string().max(600)).optional(),
          citationIndices: z.array(z.number().int().positive()).min(1).max(6),
        }),
      }),
    };

    const basePayload = {
      prompt: 'Which stop_reason signals Claude wants a tool result before ending? '.repeat(12),
      examDomain: 'demof-d1',
      options: [
        { id: 'a', label: 'tool_use' },
        { id: 'b', label: 'end_turn' },
      ],
      answerKey: 'a',
      rationale: 'stop_reason === "tool_use" signals the harness to run the requested tool.',
      perOptionRationales: {
        a: 'tool_use asks the harness to run the tool and return a tool_result.',
        b: 'end_turn means Claude finished its final reply.',
      },
      citationIndices: [1],
    };

    // 1. ccar-f (explicit, alias, or omitted) repairs blank/null/missing taskStatement to '1.5'
    for (const examCode of [undefined, 'ccar-f', 'CCA-F']) {
      for (const badTs of ['', '   ', null, undefined]) {
        const payload = badTs === undefined ? { ...basePayload } : { ...basePayload, taskStatement: badTs };
        const repaired = repairTutorToolCall({
          toolCall: { toolName: 'open_concept_check', input: JSON.stringify(payload) },
          error: makeInvalidInputError('open_concept_check', payload),
          tools,
          redactionState,
          examCode,
        });
        expect(repaired, `${String(examCode)}:${String(badTs)}`).not.toBeNull();
        const parsed = JSON.parse(repaired!.input) as { taskStatement?: string };
        expect(parsed.taskStatement).toBe('1.5');
      }
    }

    // 2. Non-ccar-f with explicit defaultTaskStatement uses that value (never '1.5')
    for (const badTs of ['', null, undefined]) {
      const payload = badTs === undefined ? { ...basePayload } : { ...basePayload, taskStatement: badTs };
      const repaired = repairTutorToolCall({
        toolCall: { toolName: 'open_concept_check', input: JSON.stringify(payload) },
        error: makeInvalidInputError('open_concept_check', payload),
        tools: nonCcarFTools,
        redactionState,
        examCode: 'demo-f',
        defaultTaskStatement: 'demof-ts-3',
      });
      expect(repaired).not.toBeNull();
      const parsed = JSON.parse(repaired!.input) as { taskStatement?: string };
      expect(parsed.taskStatement).toBe('demof-ts-3');
    }

    // 3. Non-ccar-f with contract (no defaultTaskStatement) uses contract's first taskStatement
    const repairedFromContract = repairTutorToolCall({
      toolCall: {
        toolName: 'open_concept_check',
        input: JSON.stringify({ ...basePayload, taskStatement: '   ' }),
      },
      error: makeInvalidInputError('open_concept_check', { ...basePayload, taskStatement: '   ' }),
      tools: nonCcarFTools,
      redactionState,
      examCode: 'demo-f',
      contract: demoContract,
    });
    expect(repairedFromContract).not.toBeNull();
    expect((JSON.parse(repairedFromContract!.input) as { taskStatement?: string }).taskStatement).toBe(
      demoContract.taskStatements[0].taskStatementId
    );

    // 4. Non-ccar-f with NO fallback/contract deletes blank/null and leaves missing absent (NEVER '1.5')
    for (const examCode of ['demo-f', 'ccdv-f']) {
      for (const badTs of ['', '   ', null, undefined]) {
        const payload = badTs === undefined ? { ...basePayload } : { ...basePayload, taskStatement: badTs };
        const repaired = repairTutorToolCall({
          toolCall: { toolName: 'open_concept_check', input: JSON.stringify(payload) },
          error: makeInvalidInputError('open_concept_check', payload),
          tools: nonCcarFTools,
          redactionState,
          examCode,
        });
        expect(repaired, `${examCode}:${String(badTs)}`).not.toBeNull();
        const parsed = JSON.parse(repaired!.input) as { taskStatement?: string };
        expect(parsed.taskStatement).toBeUndefined();
        expect(repaired!.input).not.toContain('"1.5"');
      }
    }
  });

  it('resolveConceptCheckFallbackTaskStatement respects active-exam precedence and restricts 1.5 to ccar-f (#212)', () => {
    const demoContract = getExamContract('demo-f', '1.0');
    expect(
      resolveConceptCheckFallbackTaskStatement({
        examCode: 'demo-f',
        focusedTaskStatementId: 'demof-ts-5',
        preloadedTaskStatementId: 'demof-ts-4',
        lessonTaskStatementIds: ['demof-ts-3'],
        contract: demoContract,
      })
    ).toBe('demof-ts-5');
    expect(
      resolveConceptCheckFallbackTaskStatement({
        examCode: 'demo-f',
        preloadedTaskStatementId: 'demof-ts-4',
        lessonTaskStatementIds: ['demof-ts-3'],
        contract: demoContract,
      })
    ).toBe('demof-ts-4');
    expect(
      resolveConceptCheckFallbackTaskStatement({
        examCode: 'demo-f',
        lessonTaskStatementIds: ['', 'demof-ts-3'],
        contract: demoContract,
      })
    ).toBe('demof-ts-3');
    expect(
      resolveConceptCheckFallbackTaskStatement({
        examCode: 'demo-f',
        contract: demoContract,
      })
    ).toBe('demof-ts-1');
    expect(
      resolveConceptCheckFallbackTaskStatement({
        examCode: 'demo-f',
        contract: { taskStatements: [], examDomains: demoContract.examDomains },
      })
    ).toBe('demof-d1');

    // Only ccar-f falls back to '1.5'
    expect(resolveConceptCheckFallbackTaskStatement()).toBe('1.5');
    expect(resolveConceptCheckFallbackTaskStatement({ examCode: 'ccar-f' })).toBe('1.5');
    expect(resolveConceptCheckFallbackTaskStatement({ examCode: 'CCA-F' })).toBe('1.5');
    for (const examCode of ['demo-f', 'ccdv-f', 'ccar-p', 'ccdv-p']) {
      expect(resolveConceptCheckFallbackTaskStatement({ examCode }), examCode).toBeUndefined();
    }
  });
});

// End-to-end real Postgres integration tests replaying all 3 captured benchmark payloads through POST /api/tutor
function buildSseResponse(chunks: Array<Record<string, unknown>>): Response {
  const sseBody =
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(sseBody, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream',
      traceresponse: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
    },
  });
}

function makeToolCallSseResponse(toolCallId: string, toolName: string, args: Record<string, unknown>): Response {
  return buildSseResponse([
    {
      id: 'chatcmpl_tool',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: toolCallId,
                type: 'function',
                function: {
                  name: toolName,
                  arguments: JSON.stringify(args),
                },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    },
    {
      id: 'chatcmpl_tool',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 300, completion_tokens: 150, total_tokens: 450 },
    },
  ]);
}

function makeTextSseResponse(content: string): Response {
  return buildSseResponse([
    {
      id: 'chatcmpl_text',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    },
    {
      id: 'chatcmpl_text',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 320, completion_tokens: 40, total_tokens: 360 },
    },
  ]);
}

function parseUiSseEvents(raw: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data: ')) continue;
    const payload = line.slice(6).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      out.push(JSON.parse(payload) as Record<string, unknown>);
    } catch {
      // ignore non-JSON frames
    }
  }
  return out;
}

const PRELOAD_CHUNKS: RetrievedChunk[] = [
  {
    id: 'agent-sdk/hooks#outputs#000',
    score: null,
    chunkText:
      'PreToolUse hooks return hookSpecificOutput with hookEventName "PreToolUse" and permissionDecision "deny" to deterministically block disallowed tool calls.',
    headingPath: 'Claude Agent SDK Hooks > Hook Outputs',
    sectionKey: 'agent-sdk/hooks#outputs',
    docSlug: 'agent-sdk/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.5'],
    productArea: 'agent-sdk',
    scopeStatus: 'in_scope',
    symbols: ['PreToolUse', 'permissionDecision'],
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
    docTitle: 'Claude Agent SDK — Hooks',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  },
];

describe('POST /api/tutor end-to-end tool-call repair for all 3 captured benchmark payloads (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  let sessionId: string;
  let token: string;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('tool_repair_e2e');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-repair-v1',
      namespace: 'ns-repair-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-repair-v1',
      namespace: 'ns-repair-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    // Allow hook_lifecycle simulator on Step 3 (beat_3_pre_tool_denial, authored ConceptCheck) for #167 allowlist
    const rawLesson = await dbQuery<{ blueprint_json: Record<string, unknown> }>(
      `SELECT blueprint_json FROM lessons WHERE content_release_id = 'rel-repair-v1' AND lesson_id = 'topic-1-3-lesson-3'`
    );
    const bp = structuredClone(rawLesson.rows[0].blueprint_json);
    const beats = bp.teaching_beats as Array<Record<string, unknown>>;
    const beat3 = beats.find((b) => b.beat_id === 'beat_3_pre_tool_denial');
    if (beat3) beat3.another_way_simulators = ['hook_lifecycle'];
    await dbQuery(
      `UPDATE lessons SET blueprint_json = $1::jsonb WHERE content_release_id = 'rel-repair-v1' AND lesson_id = 'topic-1-3-lesson-3'`,
      [JSON.stringify(bp)]
    );
    await closeDbPools();

    token = mintTestSessionToken({
      workosUserId: 'wos_tool_repair_e2e',
      email: 'tool-repair@example.com',
      sessionId: 'sess_wos_repair',
    });

    setPineconeAdapter(
      createInMemoryPineconeAdapter(PRELOAD_CHUNKS, { namespace: 'ns-repair-v1' })
    );
    const startRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: `${TEST_SESSION_COOKIE_NAME}=${token}` },
      })
    );
    expect(startRes.status).toBe(200);
    const body = (await startRes.json()) as { sessionId: string };
    sessionId = body.sessionId;
  });

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
  });

  const cases: Array<{
    name: string;
    beatIndex: number;
    prompt: string;
    toolName: string;
    expectedWidgetKind: string;
    payload: Record<string, unknown>;
  }> = [
    {
      name: 'lesson-08 open_scenario_walkthrough',
      beatIndex: 0,
      prompt: 'Open a scenario walkthrough for the Kestrel $750 enterprise refund trade-off.',
      toolName: 'open_scenario_walkthrough',
      expectedWidgetKind: 'scenario_walkthrough',
      payload: {
        ...CAPTURED_LESSON_08_SCENARIO_PAYLOAD,
        stages: CAPTURED_LESSON_08_SCENARIO_PAYLOAD.stages.map((s, i) =>
          i === 0 ? { ...s, rightChoiceId: 'keep_cap_escalate' } : s
        ),
        tutorAnnotation:
          'Weigh what each refund policy option leaves open, then click Choose to see what follows.',
        explanationNote: undefined,
        hint: undefined,
      },
    },
    {
      name: 'lesson-16 open_simulation_lab',
      beatIndex: 2,
      prompt: 'Open a simulation lab comparing PreToolUse allow vs deny at the $500 refund cap.',
      toolName: 'open_simulation_lab',
      expectedWidgetKind: 'simulation_lab',
      payload: {
        ...CAPTURED_LESSON_16_SIM_LAB_PAYLOAD,
        tutorAnnotation:
          'Set "When a refund is over $" to 500 and click Check rules to compare both paths.',
      },
    },
    {
      name: 'drill-03 open_config_inspector',
      beatIndex: 1,
      prompt: 'Open a config inspector drill to repair hooks.json matcher rules.',
      toolName: 'open_config_inspector',
      expectedWidgetKind: 'config_inspector',
      payload: CAPTURED_DRILL_03_CONFIG_INSPECTOR_PAYLOAD,
    },
  ];

  for (const tc of cases) {
    it(`streams valid data-a2ui with ZERO tool-input-error chunks for ${tc.name}`, async () => {
      setPineconeAdapter(
        createInMemoryPineconeAdapter(PRELOAD_CHUNKS, { namespace: 'ns-repair-v1' })
      );
      // Place each captured benchmark payload on its own step to stay within the 2-extra-widgets-per-step cap
      const navRes = await progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: {
            Cookie: `${TEST_SESSION_COOKIE_NAME}=${token}`,
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ sessionId, action: 'go_to_beat', beatIndex: tc.beatIndex }),
        })
      );
      expect(navRes.status).toBe(200);

      let callCount = 0;
      setLithosAdapter({
        apiKey: 'test-lithos-key',
        baseUrl: 'https://lithosai.test/v1',
        async fetch() {
          callCount += 1;
          if (callCount === 1) {
            return makeToolCallSseResponse(`call_${tc.expectedWidgetKind}`, tc.toolName, tc.payload);
          }
          return makeTextSseResponse(
            'I opened the interactive stage widget grounded in the official PreToolUse documentation [1].'
          );
        },
      });

      const logicalTurnId = `turn_repair_${tc.expectedWidgetKind}_${Date.now()}`;
      const res = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers: {
            Cookie: `${TEST_SESSION_COOKIE_NAME}=${token}`,
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId,
            logicalTurnId,
            showAnotherWay: true,
            messages: [
              {
                id: `msg_${logicalTurnId}`,
                role: 'user',
                parts: [{ type: 'text', text: tc.prompt }],
              },
            ],
          }),
        })
      );

      expect(res.status).toBe(200);
      const rawSse = await res.text();
      const events = parseUiSseEvents(rawSse);

      // Zero tool-input-error / stream error events
      const streamErrors = events.filter(
        (e) => e.type === 'tool-input-error' || e.type === 'error'
      );
      expect(streamErrors).toEqual([]);

      // Emitted valid A2UI widget matching expected kind
      const a2uiEvents = events.filter((e) => e.type === 'data-a2ui');
      expect(a2uiEvents.length).toBeGreaterThanOrEqual(1);
      const widgetData = a2uiEvents[0].data as {
        widgetKind: string;
        messages: Array<Record<string, unknown>>;
      };
      expect(widgetData.widgetKind).toBe(tc.expectedWidgetKind);
      expect(() => validateA2uiMessages(widgetData.messages)).not.toThrow();

      // Turn persisted cleanly as completed
      const turnRow = await dbQuery<{ status: string }>(
        `SELECT status FROM turns WHERE session_id = $1 AND logical_turn_id = $2 ORDER BY created_at DESC LIMIT 1`,
        [sessionId, logicalTurnId]
      );
      expect(turnRow.rows[0]?.status).toBe('completed');
    });
  }
});
