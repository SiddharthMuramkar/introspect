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
  // Topic 11: ccdvf-security (#251)
  'platform/mitigate-jailbreaks': `# Mitigate jailbreaks and prompt injections

## Indirect prompt injection

Hand untrusted content, such as an inbound email, to Claude as a JSON-encoded string in a \`tool_result\` block.
`,
  'platform/managed-agents-secure-deployment': `# Secure your Managed Agents deployment

## Keep untrusted input away from powerful tools

Three designs let a managed agent read untrusted input and still act: split reading from acting, give it one narrow custom tool, or require a person’s approval on the powerful tools.
`,
  'platform/managed-agents-secure-deployment-risks': `# Security risks and sandbox boundaries

## Why this matters

Hidden instructions can steer a managed agent. The sandbox cannot stop everything that can go wrong: the agent can still put data in its own reply.
`,
  'platform/web-fetch-tool': `# Web fetch tool

## URL validation

To limit data exfiltration through the web fetch tool, list the sites it may reach in \`allowed_domains\`. URL validation refuses an address that appears only in Claude’s own output.
`,
  'platform/prompting-claude-sonnet-5-6': `# Prompting Claude Sonnet 5.6

## Reinforce system prompt rules

If the system prompt has confidential information, wrap the user text in JSON, so that Claude Sonnet 5.6 can tell it apart from your rules.
`,
  'platform/reduce-prompt-leak': `# Reduce prompt leak

## Before you try to reduce prompt leak

Try output screening first. Leak-resistant prompt engineering can reduce prompt leak, but it can also make the task harder.
`,
  'claude-code/sandboxing': `# Bash sandboxing overview

## Commands that Bash sandboxing covers

Bash sandboxing covers shell commands only. File tools, hooks and local MCP servers run outside the sandbox.
`,
  'claude-code/sandbox-environments': `# Choose a sandbox environment

## Choose an approach

Isolate an unattended Claude Code session in a sandbox environment such as a dev container or a virtual machine.
`,
  'platform/bash-tool': `# Bash tool

## Security

Validate the commands of the bash tool with an allowlist rather than a blocklist, because a blocklist misses the commands that nobody thought of.
`,
  'platform/usage-cost-api': `# Usage and Cost API (legacy)

## Filter usage by API keys and workspaces

Filter the usage report by \`api_key_ids\` and \`workspace_ids\` to see one key or one workspace.
`,
  'help-center/compromised-api-key': `If you suspect that your API key has been compromised, first revoke the key at once. Then create a new one.
`,
  'help-center/api-key-best-practices': `## 3. Handle API keys securely with environment variables and secrets {#h_b568d214ca}

Add your .env file to .gitignore, and use separate API keys for development, testing and production.
`,
  'platform/authentication': `# Authentication

## Requests sent from a browser

A browser-based application calls its own back end, and the back end calls the Claude API.
`,
  'platform/api-keys': `# Developer API keys

## Keep a key safe

For a leaked Developer API key, Disable can be undone and Delete is permanent.
`,
  'platform/admin-api-keys': `# Admin API keys and tokens

## Claude Console organizations

An Admin API key manages an organization. It cannot call Claude.
`,
  'platform/workspaces': `# Workspaces

## API keys and resource scoping

Files, message batches and skills are isolated resources: each one belongs to one workspace.
`,
  'platform/typescript-sdk': `# TypeScript SDK

## Browser usage

The option \`dangerouslyAllowBrowser\` turns on browser support in the TypeScript SDK. Do not use it on a live page, even for an internal tool.
`,
  'platform/get-api-key': `# Get your Claude API key

## Create a Developer API key

Click Create key. The Console shows the full key only once, so copy it to a safe place.
`,
  'claude-code/permissions': `# Configure permissions

## What a Bash rule doesn’t match

A Bash deny rule such as \`Bash(rm *)\` matches the command text. It is not a security boundary around the program.
`,
  'claude-code/hooks': `# Hooks reference

## Block the action when a hook fails

When a \`PreToolUse\` hook fails or times out, the call can go ahead. Set \`onFailure\` to \`block\` to stop it.
`,
  'agent-sdk/secure-deployment': `# Securely deploying AI agents

## The proxy pattern

Run a proxy outside the agent. The proxy injects the credential, and the agent never sees it.
`,
  'platform/develop-tests': `# Define success criteria and build evaluations

## Eval design principles

Set success criteria, then build evaluations that test the app with edge cases before launch.
`,
  'platform/mid-conversation-system-messages': `# Mid-conversation system messages

## Limitations

Keep untrusted content out of a mid-conversation system message, because Claude reads that message with operator authority.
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
  // Topic 11: ccdvf-security (#251)
  'platform/mitigate-jailbreaks': [
    'Jailbreaks and direct prompt injection',
    'Continuous monitoring',
    'Advanced: Chain safeguards',
  ],
  'platform/managed-agents-secure-deployment': [
    'Limit the network',
    'Keep credentials in vaults',
    'Restrict web search and web fetch',
    'Approve risky actions',
    'Give the agent the smallest tool set',
  ],
  'platform/managed-agents-secure-deployment-risks': ['What the sandbox can and cannot do'],
  'platform/web-fetch-tool': [
    'How web fetch works',
    'Tool definition',
    'Domain filtering',
    'URL sources',
  ],
  'platform/reduce-prompt-leak': ['Strategies to reduce prompt leak'],
  'claude-code/sandboxing': [
    'When to use Bash sandboxing',
    'Tools and programs that run outside the sandbox',
    'How permissions and sandboxing work together',
  ],
  'claude-code/sandbox-environments': [
    'Compare sandboxing approaches',
    'How isolation relates to permission modes',
    'Sandboxed Bash tool',
    'Custom container',
    'Virtual machine',
  ],
  'platform/bash-tool': ['Implement the bash tool'],
  'platform/usage-cost-api': ['Which API do you need?', 'Common use cases'],
  'help-center/api-key-best-practices': [
    '1. Never share your API key {#h_256252cfe7}',
    '2. Monitor usage and logs closely {#h_ec31d23364}',
    '4. Rotate API keys regularly {#h_6f66ef1259}',
    '6. Scan repositories for secrets {#h_6c353d2beb}',
    'Anthropic’s partnership with GitHub for API key protection {#h_a84ee1789f}',
    'What should I do if I suspect my API key has been compromised? {#h_aaca5e7a72}',
  ],
  'platform/authentication': [
    'Choose your path',
    'Sign in with the CLI',
    'Workload Identity Federation',
    'API keys',
  ],
  'platform/api-keys': [
    'Key types',
    'Scope',
    'Key expiration',
    'Create and use a key',
    'Replace a workspace key',
  ],
  'platform/admin-api-keys': ['What a Console Admin API key works with'],
  'platform/workspaces': [
    'How workspaces work',
    'Workspace limits',
    'Setting workspace limits',
    'Usage and cost tracking',
    'Environment separation',
    'Best practices',
  ],
  'platform/get-api-key': ['Use your Developer API key'],
  'claude-code/permissions': [
    'Permission system',
    'Manage permissions',
    'Permission modes',
    'Extend permissions with hooks',
    'How permissions interact with sandboxing',
  ],
  'claude-code/hooks': [
    'Prompt and agent hook fields',
    'Timeouts',
    'PreToolUse',
    'PreToolUse decision control',
    'Prompt-based hooks',
    'Agent-based hooks',
  ],
  'agent-sdk/secure-deployment': [
    'Security principles',
    'Security boundaries',
    'Isolation technologies',
    'Containers',
    'Virtual machines',
  ],
  'platform/develop-tests': [
    'Define your success criteria',
    'Common success criteria',
    'Grade your evaluations',
  ],
  'platform/mid-conversation-system-messages': [
    'When to use a mid-conversation system message',
    'How it works',
    'Placement after tool results',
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
