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
  // Topic 3: ccdvf-tools-and-mcp (#239)
  'platform/programmatic-tool-calling': `# Programmatic tool calling

## When to use programmatic calling

With programmatic tool calling, Claude writes one script that makes many tool calls in a row. The raw rows stay out of the context, and only the summary comes back.
`,
  'platform/parallel-tool-use': `# Parallel tool use

## Execution semantics

Claude can make several parallel tool calls at once when none of them needs the answer of another. Send all their \`tool_result\` blocks back in one user message.
`,
  'anthropic-research/writing-tools-for-agents': `# Writing tools for agents

## Optimizing tool responses for token efficiency

Use pagination, filtering or truncation to keep a tool response small. When you cut a response, tell the agent how to make a smaller search.
`,
  'platform/tool-use-overview': `# Tool use overview

## How tool use works

When the user leaves out a required tool parameter, Claude can ask for it. It can also guess, so say in the description what to do.
`,
  'mcp/server-concepts': `# Server concepts

## Core Server Features

Who controls each building block of an MCP server? The model controls tools, the application controls resources, and the user controls prompts.
`,
  'mcp/build-server': `# Build server

## Core MCP Concepts

When you build a STDIO-based MCP server, never print logs to stdout. Write them to stderr.
`,
  'mcp/inspector': `# Inspector

## Quickstart

Launch the MCP Inspector with npx to test and debug a server. It lists and calls the tools without a model.
`,
  'mcp/stdio': `# Stdio

## Receiving Messages

On the stdio transport, a server must not write anything to its \`stdout\` that is not a valid MCP message.
`,
  'mcp/streamable-http': `# Streamable http

## Security & Endpoint

A Streamable HTTP server must check the \`Origin\` header on all incoming connections, and answer 403 when it is invalid.
`,
  'mcp/authorization': `# Authorization

## The Authorization Flow: Step by Step

An MCP server answers 401 Unauthorized to a missing or invalid access token, and 403 Forbidden to a valid one that lacks a scope.
`,
  'mcp/security-best-practices': `# Security best practices

## Token Passthrough

Token passthrough is forbidden: an MCP server must not send the token of its caller on to a downstream API.
`,
  'platform/mcp-connector': `# Mcp connector

## Basic example

A Messages API request connects a remote server through the MCP connector: \`mcp_servers\` names it, and an \`mcp_toolset\` in \`tools\` switches its tools on.
`,
  'platform/tool-reference': `# Tool reference

## Anthropic-provided tools

Each Anthropic-provided tool has a type string and an execution side. Web search runs on the server, and bash (\`bash_20250124\`) runs on the client.
`,
  'platform/agent-skills-overview': `# Agent skills overview

## Using Skills

List a Skill in \`container.skills\` and include the code execution tool, because the Skill runs in its container.
`,
  'platform/define-tools': `# Define tools

## Forcing tool use

Some models return a 400 error for forced tool use. Leave \`tool_choice\` on \`auto\` there.
`,
  'platform/tool-search-tool': `# Tool search tool

## HTTP errors (400 status)

The tool search tool returns a 400 error when all tools set \`defer_loading\`. At least one tool must stay loaded.
`,
  'claude-code/mcp': `# Mcp

## Environment variable expansion in \`.mcp.json\`

Environment variable expansion fills \`\${VAR}\` in the entry of an MCP server in \`.mcp.json\`.
`,
  'agent-sdk/mcp': `# Mcp

## Add a server in code

Pass an MCP server to the Agent SDK in the \`mcpServers\` option of \`query()\`.
`,
  'claude-code/tools-reference': `# Tools reference

## Glob tool behavior

On macOS, Linux and WSL, Claude Code leaves the built-in Glob and Grep tools out by default.
`,
  'mcp/spec-server-tools': `# Spec server tools

## Error Handling

An MCP server reports a tool execution error in the result with \`isError: true\`. A protocol error is a JSON-RPC error instead.
`,
  'mcp/architecture-overview': `# Architecture overview

## Layers

In the MCP architecture, the data layer holds the messages, and the transport layer carries them.
`,
  'platform/structured-outputs': `# Structured outputs

## When to use structured outputs

Use structured outputs when the reply itself needs a fixed JSON shape, and strict tool use when the tool inputs need one.
`,
  'platform/structured-outputs-schema-rules': `# Structured outputs schema rules

## Unsupported features

Numerical constraints such as \`minimum\` and \`maximum\` are unsupported in a JSON Schema and return a 400 error.
`,
  'claude-code/skills': `# Skills

## Control who invokes a skill

With \`disable-model-invocation: true\`, only you invoke a skill in Claude Code, and Claude does not.
`,
  'claude-code/features-overview': `# Features overview

## Compare similar features

MCP vs Skill in Claude Code: MCP connects external services, and a skill adds knowledge.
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
    'Forced tool use not supported',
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
  // Topic 3: ccdvf-tools-and-mcp (#239)
  'platform/programmatic-tool-calling': [
    'How programmatic tool calling works',
    'The `allowed_callers` field',
    'Batch processing with loops',
    'Container expiration during tool call',
    'Tool restrictions',
    'Message formatting restrictions',
    'Token efficiency',
    'Why programmatic tool calling works',
  ],
  'platform/parallel-tool-use': [
    'Maximizing parallel tool use',
    'Disable parallel tool use',
    'Troubleshooting',
  ],
  'anthropic-research/writing-tools-for-agents': [
    'What is a tool?',
    'Choosing the right tools for agents',
    'Namespacing your tools',
    'Returning meaningful context from your tools',
    'Prompt-engineering your tool descriptions',
  ],
  'platform/tool-use-overview': [
    'When Claude uses tools',
    'Choose a tool',
    'Your own tools',
    'Anthropic-schema client tools',
    'Server tools',
  ],
  'mcp/server-concepts': [
    'How Tools Work',
    'How Resources Work',
    'How Prompts Work',
    'User Interaction Model',
    'Server Instructions',
  ],
  'mcp/build-server': ["What we'll be building", 'Test with commands', 'Troubleshooting'],
  'mcp/inspector': ['Inspecting published servers'],
  'mcp/stdio': ['Sending Messages', 'Backward Compatibility'],
  'mcp/streamable-http': [
    'Sending Messages',
    'Receiving Messages',
    'Protocol Version Header',
    'Backward Compatibility',
    'Earlier Streamable HTTP Revisions',
  ],
  'mcp/authorization': [
    'When Should You Use Authorization?',
    'Client Registration Approaches',
    'Opaque Tokens',
    'Deploying Beyond Localhost',
    'Common Pitfalls and How to Avoid Them',
  ],
  'mcp/security-best-practices': [
    'Risks',
    'Mitigation',
    'State Handle Hijacking',
    'Common Mistakes',
  ],
  'platform/mcp-connector': [
    'Key features',
    'When Claude uses MCP tools',
    'MCP server configuration',
    'Field descriptions',
    'Tool configuration options',
    'Denylist: disable specific tools',
    'Choose an MCP beta header',
    'Pin an MCP server’s tool list (beta)',
    'Multiple MCP servers',
    'Client-side MCP helpers',
    'Use MCP prompts',
    'Use MCP resources',
  ],
  'platform/tool-reference': [
    'Tool versioning',
    'Client toolsets',
    'Tool definition properties',
    '`allowed_callers` values',
    '`defer_loading` and prompt caching',
  ],
  'platform/agent-skills-overview': [
    'Why use Skills',
    'How Skills work',
    'Level 1: Metadata (always loaded)',
    'Level 2: Instructions (loaded when triggered)',
    'Level 3: Resources and code (loaded as needed)',
    'Where Skills work',
    'Claude API',
    'Claude Code',
    'Cross-surface availability',
    'Runtime environment constraints',
  ],
  'platform/define-tools': [
    'Specifying client tools',
    'Best practices for tool definitions',
    'Providing tool use examples',
    'Tool choice options',
    'Alternatives to forced tool use',
  ],
  'platform/tool-search-tool': [
    'How tool search works',
    'Deferred tool loading',
    'MCP integration',
    'Common mistakes',
    'When to use tool search',
    'Optimization tips',
  ],
  'claude-code/mcp': [
    'What you can do with MCP',
    'Option 1: Add a remote HTTP server',
    'Option 2: Add a remote SSE server',
    'Option 3: Add a local stdio server',
    'Option 4: Add a remote WebSocket server',
    'Project server approvals and workspace trust',
    'Disable a server without removing it',
    'MCP client runtimes',
    'Local scope',
    'Project scope',
    'User scope',
    'Scope hierarchy and precedence',
    'Unset variables without a default',
    'Authenticate with remote MCP servers',
    'Reference MCP resources',
    'Use skills from MCP servers',
    'Scale with MCP tool search',
    'Tool search for MCP server authors',
    'Execute MCP prompts',
  ],
  'agent-sdk/mcp': [
    'Add a server from a config file',
    'Tool naming convention',
    'Transport types',
    'stdio servers',
    'HTTP/SSE servers',
    'SDK MCP servers',
    'MCP tool search',
    'HTTP headers for remote servers',
    'OAuth2 authentication',
    'Error handling',
  ],
  'claude-code/tools-reference': [
    'Tools reference',
    'Grep tool behavior',
    'Bash tool behavior',
    'WebSearch tool behavior',
    'Check which tools are available',
  ],
  'mcp/spec-server-tools': [
    'User Interaction Model',
    'Listing Tools',
    'Calling Tools',
    'Tool Names',
    'Tool Result',
    'Structured Content',
    'Stateful Tools',
    'Security Considerations',
  ],
  'mcp/architecture-overview': [
    'Participants',
    'Data layer',
    'Transport layer',
    'Statelessness and discovery',
    'Primitives',
  ],
  'platform/structured-outputs': [
    'How structured outputs work',
    'Considerations',
    'Feature compatibility',
  ],
  'platform/structured-outputs-schema-rules': [
    'Supported features',
    'Regex patterns',
    'Additional internal limits',
  ],
  'claude-code/skills': [
    'Create your first skill',
    'Choose where skills load',
    'Skills from MCP servers',
    'Types of skill content',
    'Frontmatter reference',
    'How a skill gets its command name',
    'Add supporting files',
    'Skill content lifecycle',
    'Share skills',
    'Skill not triggering',
  ],
  'claude-code/features-overview': [
    'Match features to your goal',
    'Combine features',
    'Understand context costs',
    'Understand how features load',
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
