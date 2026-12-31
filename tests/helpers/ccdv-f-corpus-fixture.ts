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
  // Topic 9: ccdvf-production (#249)
  'platform/prompt-caching-overview': `# Prompt caching

## Explicit cache breakpoints

Place \`cache_control\` breakpoints at the end of each part of the prompt that stays the same. The prompt caching lookback window goes back 20 blocks from a breakpoint.
`,
  'platform/tool-use-with-prompt-caching': `# Tool use with prompt caching

## Put a breakpoint in the tools array

Put the \`cache_control\` breakpoint on the last tool of the \`tools\` array. Changing the tool definitions invalidates the whole cache.
`,
  'platform/optimizing-for-cost-and-intelligence': `# Optimizing for cost and intelligence

## Measure on your own cases

Measure cost and intelligence on your own evaluation cases before you move to another model.
`,
  'platform/batch-processing': `# Message Batches API

## Results of a batch

Message Batches expire after 24 hours. Batch results can come back in any order, so match each one by its \`custom_id\`.
`,
  'platform/structured-outputs': `# Structured outputs

## Two kinds of structured outputs

Structured outputs with \`output_config.format\` shape the reply. Strict tool use shapes the input of a tool call.
`,
  'platform/api-and-data-retention': `# API and data retention

## Features that store data

Some API features store data, such as batches and files, so they are not eligible for zero data retention.
`,
  'platform/mid-conversation-system-messages': `# Mid-conversation system messages

## Add an operator instruction later

Add an operator instruction mid-conversation with a message whose role is \`system\`.
`,
  'platform/system-prompts-release-notes': `# System prompts

## Updates for the apps

Updates to the system prompts of claude.ai and the mobile apps do not apply to the Claude API.
`,
  'claude-code/cloud-environments': `# Configure cloud environments

## What carries over

A cloud session starts from a fresh clone of the repository, so only the committed part of your setup carries over.
`,
  'agent-sdk/modifying-system-prompts': `# Modifying system prompts

## The default system prompt

By default the Agent SDK uses a minimal system prompt. Select the \`claude_code\` preset to get the prompt of Claude Code.
`,
  'claude-code/headless': `# Run Claude Code programmatically

## Choose an output format

Run \`claude -p\` and choose between the output formats \`text\`, \`json\` and \`stream-json\`.
`,
  'claude-code/settings': `# Settings files

## Settings precedence

The settings precedence runs from managed settings to the command line, then local, project and user settings.
`,
  'claude-code/memory': `# How Claude remembers your project

## Where instruction files live

\`CLAUDE.md\` files live in the project, in the home folder of the user, and in a managed place for the organization. Claude Code reads \`AGENTS.md\` when a repository has no \`CLAUDE.md\`.
`,
  'claude-code/mcp': `# Connect Claude Code to tools via MCP

## Project-scoped servers

Claude Code asks you to approve project-scoped MCP servers from \`.mcp.json\` before it connects them.
`,
  'claude-code/github-actions': `# Claude Code GitHub Actions

## Set up the action

Set up Claude Code GitHub Actions with the \`ANTHROPIC_API_KEY\` repository secret.
`,
  'claude-code/permissions': `# Configure permissions

## Rules in an untrusted folder

Committed \`permissions.allow\` rules do not apply in a folder that was never trusted. The deny rules still hold there.
`,
  'claude-code/best-practices': `# Best practices for Claude Code

## Non-interactive mode

Best practices suggest that you run Claude from a script with non-interactive mode.
`,
  'platform/model-ids-and-versions': `# Model IDs and versioning

## What a dateless ID means

A dateless model ID of a current model is a fixed snapshot, not an alias that moves to a newer version.
`,
  'platform/model-deprecations': `# Model deprecations

## After the retirement date

When a deprecated model reaches its retirement date, requests to the retired model fail.
`,
  'platform/managed-agents-agent-setup': `# Define your agent

## Update an agent

Updating a managed agent creates a new version of its configuration, with its system prompt.
`,
  'platform/managed-agents-sessions': `# Start a session

## Pin the agent version

Pin a session to a specific agent version. A bare agent ID gives the latest version.
`,
  'claude-code/plugins-dependencies': `# Plugin dependencies

## Constrain a dependency

Constrain a plugin dependency to a version range in the \`dependencies\` of \`plugin.json\`.
`,
};

/**
 * Real section headings of the pages, checked 2026-12-31, that Lessons may cite. The text is made up.
 * A section too short for its own chunk is missing here, because the live index has no key for it.
 */
const CITABLE_HEADINGS: Readonly<Record<string, readonly string[]>> = {
  'agent-sdk/agent-loop': ['Turns and messages'],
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
  'claude-code/model-config': [
    'Automatic model fallback',
    'Model aliases',
    'Setting your model',
    'Set a default model for new sessions',
  ],
  'platform/refusals-and-fallback': ['What refusals and fallback do', 'What to do', 'Best practices'],
  'platform/refusals-and-fallback-troubleshooting': [
    'Fallback is set up, and a refusal still came back',
  ],
  // Topic 9: ccdvf-production (#249)
  'platform/prompt-caching-overview': [
    'How prompt caching works',
    'Pricing',
    'Automatic caching',
    'How automatic caching works in multi-turn conversations',
    'Combining with block-level caching',
    'Edge cases',
    'How automatic prefix checking works',
    'When to use multiple breakpoints',
    'Understanding cache breakpoint costs',
    'Cache limitations',
    'Prompts below the minimum',
    'What can be cached',
    'What invalidates the cache',
    'Change instructions or tools and keep the cache',
    'Tracking cache performance',
    'Best practices for effective caching',
    'Troubleshooting common issues',
    '1-hour cache duration',
    'When to use the 1-hour cache',
  ],
  'platform/tool-use-with-prompt-caching': [
    'cache\\_control on tool definitions',
    'What invalidates your cache',
    'Server tool results are cached automatically',
  ],
  'platform/optimizing-for-cost-and-intelligence': [
    'Why caching comes first',
    'Pick the cache duration',
    'Turn on caching',
    'What breaks the cache',
    'Batch work that can wait',
    'Compare models on cost per task',
    'Upgrade the model',
    'Measure on your own workload',
  ],
  'platform/batch-processing': [
    'How the Message Batches API works',
    'Batch limitations',
    'Retrieving batch results',
    'Best practices for effective batching',
    'FAQ',
    'Data handling',
  ],
  'platform/structured-outputs': [
    'When to use structured outputs',
    'How structured outputs work',
    'Data handling',
  ],
  'platform/api-and-data-retention': [
    'How Anthropic approaches data retention',
    'What Legacy ZDR covers',
    'What Legacy ZDR does not cover',
    'Model-specific data retention requirements',
    'Feature eligibility',
    'Platform features',
    'Messages API features',
    'Managed Agents features',
    'Frequently asked questions',
  ],
  'platform/mid-conversation-system-messages': [
    'When to use a mid-conversation system message',
    'How it works',
    'Combining with prompt caching',
    'Limitations',
  ],
  'claude-code/cloud-environments': [
    'What carries over from your setup',
    'Add personal preferences without committing to the repo',
    'Setup scripts',
    'Limitations in cloud sessions',
  ],
  'agent-sdk/modifying-system-prompts': [
    'How system prompts work',
    'Decide on a starting point',
    'CLAUDE.md files for project-level instructions',
    'Load CLAUDE.md with the SDK',
    'Custom system prompts',
    'Change the prompt of an existing session',
  ],
  'claude-code/headless': [
    'Basic usage',
    'Start faster with bare mode',
    'Get structured output',
    'Stream responses',
    "Fail CI when a plugin or MCP server doesn't load",
    'Auto-approve tools',
  ],
  'claude-code/settings': [
    'Share settings with your team',
    'Settings precedence',
    'Lists merge instead of overriding',
    'A flag or environment variable sets the same thing',
    'Settings in cloud sessions',
  ],
  'claude-code/memory': [
    'Choose where to put CLAUDE.md files',
    'Write effective instructions',
    'How CLAUDE.md files load',
    'Deploy organization-wide CLAUDE.md',
    'AGENTS.md',
    'When Claude Code reads AGENTS.md',
    "Claude isn't following my CLAUDE.md",
  ],
  'claude-code/mcp': ['Project server approvals and workspace trust', 'Project scope'],
  'claude-code/github-actions': [
    'Manual setup',
    'Interactive and automation modes',
    'Protect your credentials',
    'Action parameters',
    'Pass CLI arguments',
  ],
  'claude-code/permissions': [
    'Manage permissions',
    'Settings precedence',
    'Project allow rules and workspace trust',
    'What runs before you trust a folder',
  ],
  'claude-code/best-practices': ['Run Claude from a script'],
  'platform/model-ids-and-versions': [
    'The 4.6 generation and later',
    'Before the 4.6 generation',
    'Dateless IDs are pinned snapshots',
    'Model weights versus serving infrastructure',
  ],
  'platform/model-deprecations': ['Migrating to replacements', 'Notifications', 'Model status'],
  'platform/managed-agents-agent-setup': [
    'Agent configuration fields',
    'Update an agent',
    'Update semantics',
    'List versions',
  ],
  'platform/managed-agents-sessions': [
    'Creating a session',
    'Override agent configuration for a session',
  ],
  'claude-code/plugins-dependencies': [
    'Declare dependencies',
    'Declare a dependency with a version constraint',
    'When a dependency installs automatically',
    'How a constraint resolves against tags',
    'Confirm the resolved version',
    'Combine constraints from several plugins',
  ],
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
