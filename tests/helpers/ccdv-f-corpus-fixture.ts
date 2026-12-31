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
  // Topic 5: ccdvf-documents-and-long-chats (#241)
  'platform/prompt-caching-overview': `# Prompt caching

## How prompt caching works

Prompt caching reuses the longest matching prefix of a request, up to the block with a \`cache_control\` breakpoint. A cache entry lasts 5 minutes by default.
`,
  'platform/search-results': `# Search results

## General best practices

When a search returns nothing, the search tool should return plain text such as "No results found." A \`search_result\` block needs a source, a title and content.
`,
  'platform/customer-support-chat': `# Customer support agent

## Integrate real-time data with tool use

A customer support agent should call a tool for real-time data, such as an account balance. RAG alone is not enough there.
`,
  'platform/glossary': `# Glossary

## RAG (retrieval augmented generation)

In this glossary, retrieval augmented generation (RAG) means that a search finds matching text at runtime, and your code sends it with the question.
`,
  'anthropic-research/contextual-retrieval': `# Introducing Contextual Retrieval

## A note on simply using a longer prompt

A knowledge base smaller than 200,000 tokens can go into the prompt whole, without contextual retrieval.
`,
  'platform/compaction-on-demand': `# Compaction on demand

## Write your own summarization prompt

In compaction on demand, your own \`instructions\` replace the default summarization prompt completely.
`,
  'platform/context-windows': `# Context windows

## How the context window works

Everything in a request counts toward the context window. A prompt that is too long comes back as a 400 error.
`,
  'platform/context-editing': `# Context editing

## Configuration options for tool result clearing

Context editing can clear old tool results on the server. List a tool in \`exclude_tools\` to keep its results.
`,
  'platform/manage-tool-context': `# Manage tool context

## The four approaches

Pick the approach that matches what fills the context: tool search for tool definitions, context editing for old \`tool_result\` blocks, and prompt caching for the price of repeated ones.
`,
  'platform/reduce-hallucinations': `# Reduce hallucinations

## Basic hallucination minimization strategies

To reduce hallucinations, let Claude say that it does not know. Tell it to use only the provided documents and not its general knowledge.
`,
  'platform/citations': `# Citations

## How citations work

Turn citations on for every document in a request, or for none. They do not work together with structured outputs.
`,
  'platform/structured-outputs-troubleshooting': `# Structured outputs troubleshooting

## The API rejects the schema with a 400 error

When structured outputs return a 400 error for your schema, remove its unsupported features and send it again.
`,
  'platform/claude-prompting-best-practices': `# Prompting best practices

## Long context prompting

Put long documents near the top of your prompt, above the query.
`,
  'platform/preserved-thinking-prefix-checks': `# Preserved thinking prefix checks

## If your code changes the system prompt, tools, or history

On a model with preserved thinking, a request can fail with a 400 error after your code changes earlier turns, because the prefix of the thinking blocks is different.
`,
  'anthropic-articles/effective-context-engineering': `# Effective context engineering for AI agents

## Why context engineering is important to building capable agents

Context rot means that recall gets weaker as the context grows. Effective context engineering treats attention as a limited budget.
`,
  'claude-code/best-practices': `# Best practices for Claude Code

## Steer the session

After two failed corrections of the same mistake in Claude Code, run \`/clear\` and write a better prompt.
`,
  'claude-code/context-window': `# Claude Code context window

## What survives compaction

The project-root CLAUDE.md and rules without paths survive compaction in Claude Code. Rules with paths come back only on demand.
`,
  'claude-code/sub-agents': `# Create custom subagents

## Choose between subagents and main conversation

Use the main conversation instead of a Claude Code subagent when the phases of a task share a lot of context.
`,
  'platform/define-tools': `# Define tools

## Specifying client tools

A tool definition has a name, a description, and an \`input_schema\`.
`,
  'claude-code/mcp': `# Connect Claude Code to tools via MCP

## Scale with MCP tool search

MCP tool search in Claude Code keeps tool definitions out of the context window until Claude needs them.
`,
  'agent-sdk/mcp': `# Connect to external tools with MCP

## MCP tool search

The Agent SDK turns on MCP tool search for MCP servers with many tools.
`,
  'agent-sdk/subagents': `# Subagents in the SDK

## What subagents inherit

In the Agent SDK, subagents inherit some settings from the parent. They do not see its conversation.
`,
  'claude-code/common-workflows': `# Common workflows

## Get a quick codebase overview

Use common workflows in Claude Code to understand a new codebase. Start with a broad question.
`,
  'platform/chain-prompts': `# Chain complex prompts

## Migration considerations

One of the migration considerations for prompts: pass thinking blocks back unchanged and keep the history append-only.
`,
  'platform/compaction': `# Compaction overview

## Choose how to compact

With compaction on demand your code sends the request. Compaction at a token threshold runs inside your ordinary requests.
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
  // Topic 5: ccdvf-documents-and-long-chats (#241)
  'platform/prompt-caching-overview': [
    'Pricing',
    'Understanding cache breakpoint costs',
    'Cache limitations',
    'What can be cached',
    'What cannot be cached',
    'What invalidates the cache',
    'Tracking cache performance',
    'Best practices for effective caching',
    '1-hour cache duration',
  ],
  'platform/search-results': [
    'How it works',
    'Search result schema',
    'Optional fields',
    'Claude’s response with citations',
    'Citation fields',
    'Citation control',
    'Limitations',
  ],
  'platform/customer-support-chat': [
    'Reduce long context latency with RAG',
    'Strengthen input and output guardrails',
  ],
  'platform/glossary': ['Context window', 'Tokens'],
  'anthropic-research/contextual-retrieval': [
    'A primer on RAG: scaling to larger knowledge bases',
    'The context conundrum in traditional RAG',
    'Implementation considerations',
  ],
  'platform/compaction-on-demand': [
    'How on-demand compaction works',
    'Request a summary',
    'Check the request before you send it',
    'Continue from the summary',
    'When to compact',
    'Errors',
    'Count compaction usage',
    'Limits and interactions with other features',
  ],
  'platform/context-windows': [
    'Context window sizes by model',
    'Manage context with compaction',
    'Context window overflow behavior',
  ],
  'platform/context-editing': [
    'Overview',
    'Tool result clearing',
    'Context editing occurs server-side',
    'Context editing and prompt caching',
    'Context editing response',
  ],
  'platform/manage-tool-context': ['Combining approaches'],
  'platform/citations': [
    'Citable versus non-citable content',
    'Token costs',
    'Feature compatibility',
    'Get structured data with citations',
    'Choosing a document type',
    'Plain text documents',
    'PDF documents',
    'Custom content documents',
    'Response structure',
  ],
  'platform/claude-prompting-best-practices': [
    'Structure prompts with XML tags',
    'Workflows across multiple context windows',
    'State management best practices',
    'Subagent orchestration',
    'Minimizing hallucinations in agentic coding',
  ],
  'platform/preserved-thinking-prefix-checks': [
    'Who the prefix check affects',
    'What must stay the same, and why',
    'What each model does when the prefix check fails',
    'What counts as a change',
  ],
  'anthropic-articles/effective-context-engineering': [
    'Context retrieval and agentic search',
    'Context engineering for long-horizon tasks',
    'Compaction',
    'Structured note-taking',
    'Sub-agent architectures',
  ],
  'claude-code/best-practices': [
    'Know what subagents cost',
    'Keep cost and context down',
    'What you can stop doing',
  ],
  'claude-code/context-window': [
    'Explore the context window',
    'What the timeline shows',
    'When your context fills up',
    'Check your own session',
  ],
  'claude-code/sub-agents': ['Isolate high-volume operations', 'What loads at startup'],
  'platform/define-tools': ['Best practices for tool definitions', 'Tool choice options'],
  'platform/compaction': ['On-demand compaction options'],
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
