import { getExamContract } from '@/lib/content/exam-contracts';
import type { ChunkDocument } from '@/lib/pinecone/chunker';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { ingestCorpus } from '@/lib/pinecone/ingest';

/** Namespace named in `content/courses/ccdv-f/release-manifest.yaml`. */
export const CCDV_F_NAMESPACE = 'ccdv-f-knowledge-v1-1';

/** One line per page, exactly as `pdftotext -layout` prints it. */
const RUNNING_HEADER =
  'Claude Certification Program                                                    Exam guide';

/** Made-up text for the skills that the golden queries ask about. No official wording. */
const SKILL_TEXT: Readonly<Record<string, string>> = {
  'ccdvf-architecture-and-runtime-selection':
    'Decide when a developer should use a fixed workflow instead of an autonomous agent loop.',
  'ccdvf-messages-api-mechanics':
    'Covers streaming, vision, prompt caching and stop reasons in requests.',
  'ccdvf-integration-resilience':
    'Covers error classes, streaming events and Files API defects.',
  'ccdvf-claude-code-operation':
    'Covers Claude Code surfaces, settings and permission modes.',
  'ccdvf-claude-code-customization-and-extension':
    'Covers the extension mechanisms of Claude Code, such as hooks and plugins.',
  'ccdvf-prompt-injection-and-jailbreak-defense':
    'Covers prompt injection defense for text from strangers.',
  'ccdvf-deterministic-guardrails-and-least-privilege':
    'Covers deterministic guardrails that hold whatever the prompt says.',
  'ccdvf-api-key-and-credential-handling':
    'Covers API key handling for each environment, and a test of what a leaked key can do.',
  'ccdvf-tool-design-and-response-shaping': 'Covers tool design with short, useful results.',
  'ccdvf-mcp-server-development-and-integration':
    'Covers MCP server development over stdio and HTTP.',
  'ccdvf-capability-mechanism-selection':
    'Separate a built-in tool, a custom tool, a skill and an MCP server by who maintains it.',
};

/**
 * Synthetic page-separated (`\f`) layout text with sections `1.` through `15.` of the v1.1 guide.
 * Every `DROPPED` line belongs to a section that must never reach the index.
 */
export function buildCcdvFGuideLayoutText(): string {
  const contract = getExamContract('ccdv-f', '1.1');
  const domainBlock = (n: number): string[] => {
    const domain = contract.examDomains[n - 1];
    return [
      `Domain ${n}: ${domain.title} (${domain.weightPercent}%)`,
      '',
      `Intro prose for area ${n}.`,
      '',
      ...contract.taskStatements
        .filter((ts) => ts.domainId === domain.domainId)
        .flatMap((ts) => [
          ts.title,
          '',
          SKILL_TEXT[ts.taskStatementId] ?? `Made-up detail for ${ts.learner_label}.`,
          '',
        ]),
    ];
  };
  const pages: string[][] = [
    ['1. Introduction', 'DROPPED introduction.', '2. Purpose of the Certification', 'DROPPED purpose.'],
    [
      '3. Intended Audience',
      'DROPPED audience.',
      '4. Exam Details at a Glance',
      'Number of items         70, of which 60 are scored and 10 are unscored questions',
      'Time limit              120 minutes',
      'Passing score           Scaled passing score of 720 on a scale of 100 to 1,000',
      '5. Exam Content Outline (Blueprint)',
      'The blueprint lists eight areas and their weights.',
    ],
    [...domainBlock(1), ...domainBlock(2)],
    [...domainBlock(3), ...domainBlock(4), ...domainBlock(5)],
    [...domainBlock(6), ...domainBlock(7), ...domainBlock(8)],
    [
      '6. How to Prepare',
      'Practice the choice between a workflow and an agent with small projects.',
      '7. Sample Questions',
      'DROPPED samples intro.',
      'Sample 1',
      'DROPPED sample one.',
      'Sample 2',
      'DROPPED sample two.',
      'Sample 3',
      'DROPPED sample three.',
    ],
    [
      'Answer key and rationale',
      'DROPPED rationale.',
      '8. How the Exam Is Scored',
      'The scaled passing score is 720. Unscored questions do not change the scaled score.',
      '9. Registration and Scheduling',
      'DROPPED registration.',
    ],
    [
      '10. Exam Day',
      'DROPPED exam day.',
      '11. Retake Policy',
      'DROPPED retakes.',
      '12. Accommodations',
      'DROPPED accommodations.',
      '13. Exam Security',
      'DROPPED security.',
      '14. Validity and Renewal',
      'DROPPED validity.',
      '15. Document Control',
      'DROPPED document control.',
    ],
  ];
  return pages.map((lines) => [...lines, '', RUNNING_HEADER].join('\n')).join('\n\f');
}

/** Short made-up pages for every doc but the guide. Headings give each chunk a valid section anchor. */
const CORE_DOC_MARKDOWN: Readonly<Record<string, string>> = {
  'agent-sdk/agent-loop': `# Agent loop

## How the loop runs

The loop sends your prompt, runs each client-executed tool that Claude asks for, and matches every \`tool_result\` to its \`tool_use_id\` before the next request.
`,
  'agent-sdk/overview': `# Agent SDK overview

## What the SDK gives you

The SDK runs the same loop as Claude Code inside your own program.
`,
  'platform/handling-stop-reasons': `# Handling stop reasons

## The stop_reason values

The Messages API can return these \`stop_reason\` values: \`tool_use\`, \`end_turn\`, \`max_tokens\`, \`pause_turn\` and \`refusal\`.
`,
  'platform/handle-tool-calls': `# Handle tool calls

## Report an error with is_error

When a tool execution failed, report it back to Claude in a \`tool_result\` block with \`is_error\` set to true.
`,
  'platform/how-tool-use-works': `# How tool use works

## The client-executed tool loop

Preserve the assistant \`tool_use\` blocks in the history, and match each \`tool_result\` block to its \`tool_use_id\` in the next user message.
`,
  'anthropic-research/building-effective-agents': `# Building effective agents

## When to use a workflow or an agent

A developer should use a fixed workflow when the steps are known, and an autonomous agent loop when they are not.
`,
  // Topic 1: ccdvf-requests (#233)
  'platform/working-with-messages': `# Using the Messages API

## Multiple conversational turns

Send the earlier conversation turns again in every Messages API request. The system prompt goes in the top-level \`system\` field.
`,
  'platform/files': `# Files API

## File types and content blocks

Point to an uploaded file by its \`file_id\`: a PDF in a \`document\` block, an image in an \`image\` block, and a dataset for code execution in a \`container_upload\` block.
`,
  'platform/messages-create': `# Create a Message

## Body parameters

The body parameter \`max_tokens\` limits how much Claude may write in one message.
`,
  'platform/server-tools': `# Server tools

## The server-side loop and pause\\_turn

To continue a paused server tool turn, such as a long web search, send the \`pause_turn\` reply back unchanged with the same tools.
`,
  'platform/vision': `# Vision

## Send images to Claude

A vision request can use three image sources: \`base64\` data, a \`url\`, or a \`file_id\`. Put the image before the text.
`,
  'platform/pdf-support': `# PDF support

## Check PDF requirements

PDF support has limits on the request size and the number of pages, and refuses password-protected files.
`,
  'platform/streaming': `# Streaming messages

## Event types

Streaming events arrive in order: \`message_start\`, then \`content_block_start\`, \`content_block_delta\` and \`content_block_stop\` for each block, then \`message_delta\` and a final \`message_stop\`.
`,
  'platform/strict-tool-use': `# Strict tool use

## Streaming strict tool calls

It is safe to run strict tool calls only when the stream ends with \`message_stop\` and the stop reason is \`tool_use\`.
`,
  'platform/handle-streaming-refusals': `# Streaming refusals

## What you’ll see

When a safety classifier stops a stream, the streaming refusal closes it in the normal way, with no error event.
`,
  'platform/handle-errors': `# Handle errors

## Handle an error in a stream

The SDK does not retry an error that arrives in a stream. Check its \`error.type\`, because the status is still 200.
`,
  'platform/errors': `# Claude API errors

## HTTP errors

The HTTP error statuses include 400 \`invalid_request_error\`, 429 \`rate_limit_error\`, 504 \`timeout_error\` and 529 \`overloaded_error\`. The SDK retries a failed request two times by default.
`,
  'platform/rate-limits': `# Claude API rate limits

## Reaching your spend cap

Tell the monthly spend cap from a rate limit on a 429: a rate limit has a \`retry-after\` header, and the spend cap has none.
`,
  'platform/server-side-fallback': `# Server-side fallback

## What server-side fallback does

Server-side fallback runs only after a refusal. A rate limit or an overload comes back as usual.
`,
  'claude-code/model-config': `# Model configuration

## Fallback model chains

When the primary model is overloaded, Claude Code can switch to the next model in the fallback model chain.
`,
  'platform/refusals-and-fallback': `# Refusals and fallback

## What you’ll see

A declined request has the status 200 and the \`stop_reason\` \`refusal\`. Get an answer from another model.
`,
  'platform/refusals-and-fallback-troubleshooting': `# Refusals and fallback troubleshooting

## A benign request was declined

An empty response or a repeated refusal has a fix: check the \`refusal\` first, then retry on a fallback model.
`,
  'platform/troubleshooting-tool-use': `# Troubleshooting tool use

## Claude flags tool results as prompt injection

Claude can decline when your app puts its own instructions inside a \`tool_result\`. Send them in a user turn.
`,
  // Topic 7: ccdvf-agent-rules (#243)
  'platform/tool-runner': `# Tool runner

## Overview

Use the beta tool runner to run the loop for you. Write the manual loop instead for human-in-the-loop approval, custom logging or conditional execution.
`,
  'agent-sdk/claude-code-features': `# Claude Code features

## Control filesystem settings with settingSources

When you omit \`settingSources\`, \`query()\` loads the user, project and local settings, hooks included. An empty array loads none of them.
`,
  'agent-sdk/modifying-system-prompts': `# System prompts in the SDK

## How system prompts work

When you do not set \`systemPrompt\`, the Agent SDK uses a minimal system prompt, unlike \`claude -p\`.
`,
  'platform/memory-tool': `# Memory tool

## Overview

The memory tool lets Claude store files in a memory directory, \`/memories\`, and read them back in later conversations. Your app runs each file operation.
`,
  'anthropic-research/effective-harnesses-for-long-running-agents': `# Long-running agents

## Feature list

A long-running agent can declare victory on the project too early. A feature list file shows it what is still missing.
`,
  'platform/managed-agents-session-observability': `# Inspect sessions

## Debugging tips

Review the tool results in the session viewer, because tool failures often explain unexpected agent behavior.
`,
  'platform/managed-agents-memory': `# Agent memory

## Overview

Each Managed Agents session starts with a fresh context. A memory store carries facts to the next session, and each user can get one memory store.
`,
  'agent-sdk/user-input': `# Approvals

## Respond to tool requests

Your \`canUseTool\` callback answers a tool approval request with allow, or with deny and a message that Claude reads.
`,
  'claude-code/hooks': `# Hooks reference

## Stop input

The \`stop_hook_active\` field tells a Stop hook that Claude is already continuing because of a stop hook. An 8-consecutive-continuation cap ends the turn.
`,
  'agent-sdk/permissions': `# SDK permissions

## Allow and deny rules

\`allowed_tools\` approves the tools in its list and does not limit which tools exist. Deny rules still count in \`bypassPermissions\` mode.
`,
  'agent-sdk/subagents': `# Subagents

## What subagents inherit

An Agent SDK subagent starts with its own prompt. It does not see the full conversation history of its parent, so put every fact it needs in the brief.
`,
  'claude-code/hooks-guide': `# Hooks guide

## Stop hook hits the block cap

A Stop hook that keeps Claude working is overridden after it blocks eight times in a row with no tool call. To fix it, exit early when \`stop_hook_active\` is true.
`,
  'agent-sdk/hooks': `# SDK hooks

## Block the action when a callback fails

When a \`PreToolUse\` callback throws or returns nothing and \`onFailure\` is not set, the tool call goes ahead. Set \`onFailure\` to \`"block"\` to refuse it.
`,
  'anthropic-articles/effective-context-engineering': `# Context engineering

## Structured note-taking

Structured note-taking means that the agent writes notes outside the context window and reads them later. It works next to compaction and sub-agent architectures.
`,
  'anthropic-research/multi-agent-research-system': `# A research system

## Production reliability and engineering challenges

Full production tracing showed why research agents were not finding obvious information.
`,
  'claude-code/memory': `# Memory in Claude Code

## CLAUDE.md vs auto memory

You write \`CLAUDE.md\` files. Claude writes auto memory itself. Both carry knowledge across Claude Code sessions.
`,
  'agent-sdk/sessions': `# SDK sessions

## Fork to explore alternatives

Resume a session by ID to continue it. Fork it to explore alternatives and keep the original unchanged.
`,
  'claude-code/best-practices': `# Best practices

## Steer the session

After two failed corrections, run \`/clear\` and write a better prompt.
`,
  'claude-code/common-workflows': `# Everyday workflows

## Resume previous conversations

To resume previous conversations, continue the latest one or choose one from a list.
`,
  'claude-code/sub-agents': `# Custom subagents

## Frontmatter reference

A custom subagent file needs the frontmatter fields \`name\` and \`description\`. Save it in \`.claude/agents/\`.
`,
  'claude-code/skills': `# Skills

## Run skills in a subagent

With \`context: fork\`, a skill runs in a subagent that starts without the conversation.
`,
};

/**
 * Real section headings of the pages, checked 2026-12-31, that Lessons may cite. The text is made up.
 * A section too short for its own chunk is missing here, because the live index has no key for it.
 */
const CITABLE_HEADINGS: Readonly<Record<string, readonly string[]>> = {
  'platform/handling-stop-reasons': [
    'Quick reference',
    'max\\_tokens',
    'pause\\_turn',
    'refusal',
    'model\\_context\\_window\\_exceeded',
    'Always check stop\\_reason',
    'Handle truncated responses gracefully',
    'Implement retry logic for pause\\_turn',
    'Stop reasons versus errors',
    'Streaming considerations',
    'end\\_turn',
    'Handling tool use workflows',
    'Ensuring complete responses',
  ],
  'platform/handle-tool-calls': ['Handling errors with is\\_error'],
  'platform/how-tool-use-works': [
    'User-defined tools (client-executed)',
    'Server-executed tools',
    'The agentic loop (client tools)',
    'The server-side loop',
  ],
  'platform/working-with-messages': [
    'Basic request and response',
    'System role in messages',
    'Prefilling Claude’s response',
  ],
  'platform/files': [
    'How the Files API works',
    'Using a file in messages',
    'Working with other file formats',
    'Storage limits',
    'File expiration',
    'Error handling',
  ],
  'platform/messages-create': ['Headers', 'Returns'],
  'platform/server-tools': [
    'The server\\_tool\\_use block',
    'Mixing server tools and client tools in one turn',
  ],
  'platform/vision': [
    'Base64-encoded image example',
    'URL-based image example',
    'Files API image example',
    'Request limits',
    'Supported formats',
    'Resolution and token cost',
    'Limitations',
  ],
  'platform/pdf-support': ['How PDF support works', 'Estimate your costs'],
  'platform/streaming': [
    'Ping events',
    'Error events',
    'Input JSON delta',
    'Thinking delta',
    'Streaming request with tool use',
    'Claude 4.6 and later',
    'Error recovery best practices',
    'If the request enables Resumable Messages',
  ],
  'platform/strict-tool-use': ['When a call doesn’t match'],
  'platform/handle-streaming-refusals': ['What to do'],
  'platform/handle-errors': ['Catch errors by kind', 'Handle a specific error code'],
  'platform/errors': [
    'Retries',
    'Request size limits',
    'Error shapes',
    'Error codes',
    'SDK error types',
    'Request ID',
    'Long requests',
    'Prefill not supported',
  ],
  'platform/rate-limits': [
    'Spend limits',
    'Setting your own spend limit',
    'Rate limits',
    'Ramp limits',
    'Response headers',
  ],
  'platform/server-side-fallback': ['When to use server-side fallback', 'Considerations'],
  'claude-code/model-config': ['Automatic model fallback'],
  'platform/refusals-and-fallback': ['What refusals and fallback do', 'What to do', 'Best practices'],
  'platform/refusals-and-fallback-troubleshooting': [
    'Fallback is set up, and a refusal still came back',
  ],
  // Topic 7: ccdvf-agent-rules (#243)
  'agent-sdk/agent-loop': [
    'The loop at a glance',
    'Turns and messages',
    'Tool permissions',
    'Turns and budget',
    'What consumes context',
    'Automatic compaction',
    'Keep context efficient',
    'Sessions and continuity',
    'Handle the result',
    'Hooks',
  ],
  'agent-sdk/overview': ['Compare the Agent SDK to other Claude tools', 'Capabilities'],
  'anthropic-research/building-effective-agents': [
    'When (and when not) to use agents',
    'Building block: The augmented LLM',
    'Agents',
    'Combining and customizing these patterns',
  ],
  'platform/tool-runner': [
    'Basic usage',
    'Iterating over the tool runner',
    'Taking over message history',
    'Intercepting tool errors',
  ],
  'agent-sdk/claude-code-features': [
    'Use Claude Code features in the SDK',
    'What settingSources does not control',
    'CLAUDE.md load locations',
    'Hooks',
    'When to use which hook type',
  ],
  'agent-sdk/modifying-system-prompts': [
    'Decide on a starting point',
    'CLAUDE.md files for project-level instructions',
    'Custom system prompts',
    'Compare the four approaches',
  ],
  'platform/memory-tool': [
    'How it works',
    'Prompting guidance',
    'Memory expiration',
    'Using with compaction',
    'How the pattern works',
    'Key principle',
  ],
  'anthropic-research/effective-harnesses-for-long-running-agents': [
    'The long-running agent problem',
    'Incremental progress',
    'Testing',
    'Getting up to speed',
    'Agent failure modes and solutions',
  ],
  'platform/managed-agents-session-observability': ['Inspect a session in the Console'],
  'platform/managed-agents-memory': [
    'Attach a memory store to a session',
    'How the agent accesses memory',
    'Update a memory',
    'Delete a memory',
    'Best practices for memory management',
  ],
  'agent-sdk/user-input': [
    'Handle approvals and user input',
    'Detect when Claude needs input',
    'Handle tool approval requests',
    'Handle clarifying questions',
  ],
  'claude-code/hooks': [
    'Common input fields',
    'Exit code 2',
    'Other exit codes',
    'Block the action when a hook fails',
    'Exit code 2 behavior per event',
    'JSON output',
    'PreToolUse decision control',
    'PostToolUse',
    'PostToolUse decision control',
    'Stop',
    'Stop decision control',
    'Prompt-based hooks',
    'Agent-based hooks',
  ],
  'agent-sdk/permissions': [
    'How permissions are evaluated',
    'Available modes',
    'Accept edits mode (`acceptEdits`)',
    "Don't ask mode (`dontAsk`)",
    'Bypass permissions mode (`bypassPermissions`)',
  ],
  'agent-sdk/subagents': [
    'Programmatic definition (recommended)',
    'AgentDefinition configuration',
    'Subagent reports',
    'Forked subagents',
    'Tool restrictions',
  ],
  'claude-code/hooks-guide': [
    'How hooks work',
    'Hook input',
    'Hook output',
    'Configure hook location',
    'Prompt-based hooks',
    'Agent-based hooks',
    'Limitations',
    'Hook not firing',
  ],
  'agent-sdk/hooks': [
    'How hooks work',
    'Available hooks',
    'Configure hooks',
    'Matchers',
    'Inputs',
    'Outputs',
    'Events that behave differently',
    'Hook not firing',
    'Hook timeout',
    'Session hooks not available in Python',
  ],
  'anthropic-articles/effective-context-engineering': [
    'Why context engineering is important to building capable agents',
    'The anatomy of effective context',
    'Context engineering for long-horizon tasks',
    'Compaction',
    'Sub-agent architectures',
  ],
  'anthropic-research/multi-agent-research-system': [
    'Architecture overview for Research',
    'Prompt engineering and evaluations for research agents',
    'Effective evaluation of agents',
  ],
  'claude-code/memory': [
    'Write effective instructions',
    'How CLAUDE.md files load',
    'Auto memory',
    'How it works',
    "Claude isn't following my CLAUDE.md",
    'Instructions seem lost after `/compact`',
  ],
  'agent-sdk/sessions': [
    'Work with sessions',
    'Choose an approach',
    'Continue, resume, and fork',
    'Capture the session ID',
    'Resume by ID',
  ],
  'claude-code/best-practices': [
    'Deterministic and non-deterministic instructions',
    'Give Claude a check to run',
    'Enforce the check with a Stop hook',
    'Enforce steps with hooks',
  ],
  'claude-code/common-workflows': [
    'Run parallel sessions with worktrees',
    'Delegate research to subagents',
  ],
  'claude-code/sub-agents': ['Enable persistent memory'],
};

/** The chunker joins a section under about 100 tokens to its neighbor, so every section gets padding. */
const padding = (heading: string) => `Made-up text for the section "${heading}". `.repeat(12);

function buildDocMarkdown(docSlug: string): string {
  const sections = (CITABLE_HEADINGS[docSlug] ?? []).map(
    (heading) => `## ${heading}\n\n${padding(heading)}\n`
  );
  return [`${CORE_DOC_MARKDOWN[docSlug]}\n${padding(docSlug)}\n`, ...sections].join('\n');
}

/**
 * Runs the real ingest path for `ccdv-f` over the guide and all its docs with a fixture fetcher and a
 * capturing transport, so nothing touches the network or Pinecone.
 */
export async function buildCcdvFFixtureChunks(): Promise<{
  documents: ChunkDocument[];
  chunks: RetrievedChunk[];
}> {
  const documents: ChunkDocument[] = [];
  await ingestCorpus({
    examCode: 'ccdv-f',
    namespace: CCDV_F_NAMESPACE,
    fetcher: {
      fetchExamGuidePdfText: async () => buildCcdvFGuideLayoutText(),
      fetchMarkdown: async (entry) => buildDocMarkdown(entry.docSlug),
    },
    transport: {
      upsertDocuments: async (batch) => {
        documents.push(...batch);
        return { upsertedCount: batch.length };
      },
    },
  });
  const chunks = documents.map((doc) => ({
    id: doc._id,
    score: null,
    chunkText: doc.chunk_text,
    headingPath: doc.heading_path,
    sectionKey: doc.section_key,
    docSlug: doc.doc_slug,
    sourcePortal: doc.source_portal,
    examDomains: doc.exam_domains,
    taskStatements: doc.task_statements,
    productArea: doc.product_area,
    scopeStatus: doc.scope_status,
    symbols: doc.symbols,
    citationUrl: doc.citation_url,
    docTitle: doc.doc_title,
    docVersion: doc.doc_version,
    chunkIndex: doc.chunk_index,
    chunkCount: doc.chunk_count,
    ...(doc.pdf_page ? { pdfPage: doc.pdf_page } : {}),
  }));
  return { documents, chunks };
}
