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
 * Every heading sits on the same page as in the real PDF, because the page number is part of the
 * key that a Lesson cites (`#page-7-...`).
 * Every `DROPPED` line belongs to a section that must never reach the index.
 */
export function buildCcdvFGuideLayoutText(): string {
  const contract = getExamContract('ccdv-f', '1.1');
  const skillsOf = (n: number) =>
    contract.taskStatements.filter((ts) => ts.domainId === contract.examDomains[n - 1].domainId);
  const domainIntro = (n: number): string[] => {
    const domain = contract.examDomains[n - 1];
    return [
      `Domain ${n}: ${domain.title} (${domain.weightPercent}%)`,
      '',
      `Intro prose for area ${n}.`,
      '',
    ];
  };
  const skillLines = (skills: ReturnType<typeof skillsOf>): string[] =>
    skills.flatMap((ts) => [
      ts.title,
      '',
      SKILL_TEXT[ts.taskStatementId] ?? `Made-up detail for ${ts.learner_label}.`,
      '',
    ]);
  const domainBlock = (n: number): string[] => [...domainIntro(n), ...skillLines(skillsOf(n))];
  const pages: string[][] = [
    ['1. Introduction', 'DROPPED introduction.', '2. Purpose of the Certification', 'DROPPED purpose.'],
    ['3. Intended Audience', 'DROPPED audience.'],
    [
      '4. Exam Details at a Glance',
      'Number of items         70, of which 60 are scored and 10 are unscored questions',
      'Time limit              120 minutes',
      'Passing score           Scaled passing score of 720 on a scale of 100 to 1,000',
      '5. Exam Content Outline (Blueprint)',
      'The blueprint lists eight areas and their weights.',
    ],
    // Areas 1 and 3 continue on the next page.
    [...domainIntro(1), ...skillLines(skillsOf(1).slice(0, 2))],
    [
      ...skillLines(skillsOf(1).slice(2)),
      ...domainBlock(2),
      ...domainIntro(3),
      ...skillLines(skillsOf(3).slice(0, 1)),
    ],
    [...skillLines(skillsOf(3).slice(1)), ...domainBlock(4), ...domainBlock(5)],
    [...domainBlock(6), ...domainBlock(7)],
    [
      ...domainBlock(8),
      '6. How to Prepare',
      'Practice the choice between a workflow and an agent with small projects.',
    ],
    ['7. Sample Questions', 'DROPPED samples intro.', 'Sample 1', 'DROPPED sample one.'],
    ['Sample 2', 'DROPPED sample two.', 'Sample 3', 'DROPPED sample three.'],
    [
      'Answer key and rationale',
      'DROPPED rationale.',
      '8. How the Exam Is Scored',
      'The scaled passing score is 720. Unscored questions do not change the scaled score.',
    ],
    ['9. Registration and Scheduling', 'DROPPED registration.'],
    ['10. Exam Day', 'DROPPED exam day.', '11. Retake Policy', 'DROPPED retakes.'],
    ['12. Accommodations', 'DROPPED accommodations.', '13. Exam Security', 'DROPPED security.'],
    [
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
  // Topic 2: ccdvf-claude-code (#238)
  'claude-code/debug-your-config': `# Debug your config

## Find out what loaded

When Claude Code ignores your configuration, \`/context\` shows what loaded into context for this session.
`,
  'claude-code/claude-code-on-the-web': `# Claude Code on the web

## Send a job to the cloud

\`claude --cloud\` starts a cloud session from your terminal. Push the branch first, because the cloud copy comes from the remote.
`,
  'claude-code/platforms': `# Platforms

## Choose a platform

Choose the terminal for scripting, the Desktop app for visual review, and a phone for work away from your computer.
`,
  'claude-code/permission-modes': `# Permission modes

## Pick a permission mode

In an unattended run, the permission mode \`dontAsk\` denies every tool call that needs approval.
`,
  'claude-code/remote-control': `# Remote control

## Steer your own computer

Remote Control works from your phone only while the local \`claude\` process keeps running.
`,
  'claude-code/cloud-environments': `# Cloud environments

## What a cloud session has

A cloud session carries over the CLAUDE.md in the repository, not your personal CLAUDE.md or the rest of your own setup.

## What carries over

A cloud session starts from a fresh clone of the repository, so only the committed part of your setup carries over.
`,
  'claude-code/desktop': `# Desktop

## What the Desktop app leaves out

The Desktop app is interactive only, so it has no \`--print\` or \`--output-format\`.
`,
  'claude-code/mobile': `# Mobile

## Use your phone

From the Claude app on your phone you can start and monitor cloud sessions.
`,
  'claude-code/sessions': `# Sessions

## Branch without losing the original

\`--fork-session\` makes a branch of a session and leaves the original intact.
`,
  'claude-code/checkpointing': `# Checkpointing

## What a rewind restores

\`/rewind\` restores files that Claude edited. It can miss file changes that a Bash command made.
`,
  'claude-code/quickstart': `# Quickstart

## Start your first session

Open your project folder and run \`claude\` to start your first Claude Code session.
`,
  'claude-code/features-overview': `# Features overview

## Compare the ways to extend Claude Code

Use a skill for a procedure, a subagent for separate work, and a Hook for a step that must always run.

## Compare similar features

MCP vs Skill in Claude Code: MCP connects external services, and a skill adds knowledge.
`,
  'claude-code/plugins-overview': `# Plugins overview

## Plugin or plain files

For one project, standalone \`.claude/\` files are enough. You need a plugin when several projects share them.
`,
  'claude-code/plugins-create': `# Plugins create

## The plugin folder

When you create a plugin, only \`plugin.json\` goes inside the \`.claude-plugin/\` folder.
`,
  'claude-code/plugins-components': `# Plugins components

## Bundled scripts

A plugin hook finds its bundled script through the path variable \`CLAUDE_PLUGIN_ROOT\`.
`,
  'claude-code/plugins-manifest-reference': `# Plugins manifest reference

## Manifest keys

In a plugin manifest, \`name\` is the only required key in \`plugin.json\`.
`,
  'claude-code/plugins-publish': `# Plugins publish

## Ship an update

Users keep the old copy of a plugin when you publish an update without a new version.
`,
  'claude-code/plugins-create-marketplace': `# Plugins create marketplace

## The marketplace file

When you create a marketplace, \`marketplace.json\` lists each plugin and where to find it.
`,
  'claude-code/plugins-install': `# Plugins install

## Install for a project

Project scope turns a plugin on for the repository, and each collaborator must still run the install command.
`,
  'claude-code/memory': `# Memory

## Rules with paths

A path-specific rule in \`.claude/rules/\` loads when Claude works on a file that its \`paths\` match.

## CLAUDE.md vs auto memory

You write \`CLAUDE.md\` files. Claude writes auto memory itself. Both carry knowledge across Claude Code sessions.

## Where instruction files live

\`CLAUDE.md\` files live in the project, in the home folder of the user, and in a managed place for the organization. Claude Code reads \`AGENTS.md\` when a repository has no \`CLAUDE.md\`.
`,
  'claude-code/best-practices': `# Best practices

## What to write down

An effective CLAUDE.md should include commands Claude cannot guess, and leave out what the code already shows.

## Steer the session

After two failed corrections of the same mistake in Claude Code, run \`/clear\` and write a better prompt.

After two failed corrections, run \`/clear\` and write a better prompt.

## Non-interactive mode

Best practices suggest that you run Claude from a script with non-interactive mode.
`,
  'claude-code/context-window': `# Context window

## Before the first prompt

Instructions and tool names fill part of the context window before you type your first prompt.

## What survives compaction

The project-root CLAUDE.md and rules without paths survive compaction in Claude Code. Rules with paths come back only on demand.
`,
  'claude-code/settings': `# Settings

## Which file wins

When settings files differ, the managed file wins, then local, then project, then user settings.

## Settings precedence

The settings precedence runs from managed settings to the command line, then local, project and user settings.
`,
  'claude-code/permissions': `# Permissions

## Rule order

Claude Code checks deny permission rules first, then ask, then allow.

## Rules in an untrusted folder

Committed \`permissions.allow\` rules do not apply in a folder that was never trusted. The deny rules still hold there.

## What a Bash rule doesn’t match

A Bash deny rule such as \`Bash(rm *)\` matches the command text. It is not a security boundary around the program.
`,
  'claude-code/hooks': `# Hooks

## What exit codes do

Exit code 2 in a PreToolUse hook stops the tool call. In a PostToolUse hook the tool already ran.

## Stop input

The \`stop_hook_active\` field tells a Stop hook that Claude is already continuing because of a stop hook. An 8-consecutive-continuation cap ends the turn.

## Block the action when a hook fails

When a \`PreToolUse\` hook fails or times out, the call can go ahead. Set \`onFailure\` to \`block\` to stop it.
`,
  'claude-code/hooks-guide': `# Hooks guide

## Format code after an edit

A PostToolUse hook can auto-format code after Claude edits a file.

## Stop hook hits the block cap

A Stop hook that keeps Claude working is overridden after it blocks eight times in a row with no tool call. To fix it, exit early when \`stop_hook_active\` is true.
`,
  'claude-code/skills': `# Skills

## Skip the approval question

\`allowed-tools\` lets a skill skip the approval question. It does not limit the skill to those tools.

## Control who invokes a skill

With \`disable-model-invocation: true\`, only you invoke a skill in Claude Code, and Claude does not.

## Run skills in a subagent

A skill with \`context: fork\` runs in a subagent of its own.

With \`context: fork\`, a skill runs in a subagent that starts without the conversation.
`,
  'claude-code/sub-agents': `# Subagents

## Tools a subagent gets

When its file omits the \`tools\` field, a custom subagent inherits the tools available to it.

## Choose between subagents and main conversation

Use the main conversation instead of a Claude Code subagent when the phases of a task share a lot of context.

Keep planning, implementation and testing in the main conversation when they share context.

## Frontmatter reference

A custom subagent file needs the frontmatter fields \`name\` and \`description\`. Save it in \`.claude/agents/\`.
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

Some newer models return a 400 error when \`tool_choice\` forces a tool call with \`any\` or a named tool.

## Specifying client tools

A tool definition has a name, a description, and an \`input_schema\`.
`,
  'platform/tool-search-tool': `# Tool search tool

## HTTP errors (400 status)

The tool search tool returns a 400 error when all tools set \`defer_loading\`. At least one tool must stay loaded.
`,
  'claude-code/mcp': `# Mcp

## Environment variable expansion in \`.mcp.json\`

Environment variable expansion fills \`\${VAR}\` in the entry of an MCP server in \`.mcp.json\`.

## Scale with MCP tool search

MCP tool search in Claude Code keeps tool definitions out of the context window until Claude needs them.

MCP tool search keeps tool definitions out of context until Claude needs them.

## Project-scoped servers

Claude Code asks you to approve project-scoped MCP servers from \`.mcp.json\` before it connects them.
`,
  'agent-sdk/mcp': `# Mcp

## Add a server in code

Pass an MCP server to the Agent SDK in the \`mcpServers\` option of \`query()\`.

## MCP tool search

The Agent SDK turns on MCP tool search for MCP servers with many tools.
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

JSON outputs with \`output_config.format\` and strict tool use work in the same request. Check the type of each block.

## Two kinds of structured outputs

Structured outputs with \`output_config.format\` shape the reply. Strict tool use shapes the input of a tool call.
`,
  'platform/structured-outputs-schema-rules': `# Structured outputs schema rules

## Unsupported features

Numerical constraints such as \`minimum\` and \`maximum\` are unsupported in a JSON Schema and return a 400 error.

The JSON Schema keywords \`minimum\`, \`maximum\`, and \`oneOf\` return a 400 error in structured outputs. The API accepts \`maxLength\` but does not enforce it.
`,
  // Topic 4: ccdvf-prompts-and-data (#240)
  'platform/prompt-engineering-be-clear': `# Prompting best practices

## Be clear and direct

Write specific prompt instructions. To test them, show the prompt to a colleague who knows little about the task.
`,
  'platform/prompt-engineering-xml-tags': `# Use XML tags

## Structure prompts with XML tags

Wrap instructions, context, and examples in separate XML tags, so that Claude does not mix them up.
`,
  'claude-code/code-review-customize': `# Code Review

## Use REVIEW\\.md for review-only rules

Rules for reviews alone belong in \`REVIEW.md\`. Rules for the whole project belong in \`CLAUDE.md\`, which Code Review also reads.
`,
  'platform/multishot-prompting': `# Multishot prompting

## Use examples effectively

Three to five few-shot examples give the best results. They should vary, so that Claude finds no accidental pattern.
`,
  'platform/reduce-hallucinations': `# Reduce hallucinations

## Basic hallucination minimization strategies

Let Claude admit uncertainty, so that it does not give false information.

To reduce hallucinations, let Claude say that it does not know. Tell it to use only the provided documents and not its general knowledge.
`,
  'platform/chain-prompts': `# Prompting best practices

## Chain complex prompts

Prompt chaining is still useful for a self-correction review step, because your code can look at each reply.

## Migration considerations

One of the migration considerations for prompts: pass thinking blocks back unchanged and keep the history append-only.
`,
  'platform/claude-prompting-best-practices': `# Prompting best practices

## Migrating away from prefilled responses

Replace a prefilled response with a direct instruction, and strip an occasional preamble in your own code.

## Long context prompting

Put long documents near the top of your prompt, above the query.

## Tool usage

If you ask “can you suggest some changes”, Claude may only suggest them. Tell Claude to change the function when you want it to act.
`,
  'platform/structured-outputs-earlier-models': `# Structured outputs on Claude 5.5 and earlier

## Enum value capitalization

On Claude 5.5 and earlier models, an \`enum\` value can come back with different capitalization and no error.
`,
  'platform/structured-outputs-sdk-helpers': `# Structured outputs SDK helpers

## How SDK transformation works

Most SDK helpers transform a schema that has unsupported constraints: they remove each one and add it to the description.
`,
  'platform/fine-grained-tool-streaming': `# Fine-grained tool streaming

## Handling invalid JSON in tool responses

When fine-grained tool streaming gives invalid JSON, return the unparseable tool input to Claude in a \`tool_result\` with \`is_error\` set to true.
`,
  'platform/structured-outputs-troubleshooting': `# Troubleshooting structured outputs

## The stop reason is \`schema_enforcement_failed\`

At \`schema_enforcement_failed\`, discard the reply and send the same request again. Parse the JSON only at \`end_turn\`.

## The API rejects the schema with a 400 error

When structured outputs return a 400 error for your schema, remove its unsupported features and send it again.
`,
  'platform/citations': `# Citations

## Get structured data with citations

To get a citation for each extracted value, ask for one line per field and parse the lines in your code.

## How citations work

Turn citations on for every document in a request, or for none. They do not work together with structured outputs.
`,
  // Topic 5: ccdvf-documents-and-long-chats (#241)
  'platform/prompt-caching-overview': `# Prompt caching

## How prompt caching works

Prompt caching reuses the longest matching prefix of a request, up to the block with a \`cache_control\` breakpoint. A cache entry lasts 5 minutes by default.

## Explicit cache breakpoints

Place \`cache_control\` breakpoints at the end of each part of the prompt that stays the same. The prompt caching lookback window goes back 20 blocks from a breakpoint.

## 1-hour cache duration

The 1-hour cache duration pays off when requests come more than 5 minutes apart. The 5-minute cache costs less to write.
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

## Temperature

Even with temperature set to 0, identical inputs can give different outputs across API calls. The page calls this non-determinism.

## Tokens

The glossary defines tokens as the small pieces of text a model reads and writes. It also defines temperature and latency.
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

As the token count in the context window grows, accuracy and recall degrade. The page calls this context rot.
`,
  'platform/context-editing': `# Context editing

## Configuration options for tool result clearing

Context editing can clear old tool results on the server. List a tool in \`exclude_tools\` to keep its results.
`,
  'platform/manage-tool-context': `# Manage tool context

## The four approaches

Pick the approach that matches what fills the context: tool search for tool definitions, context editing for old \`tool_result\` blocks, and prompt caching for the price of repeated ones.
`,
  'platform/preserved-thinking-prefix-checks': `# Preserved thinking prefix checks

## If your code changes the system prompt, tools, or history

On a model with preserved thinking, a request can fail with a 400 error after your code changes earlier turns, because the prefix of the thinking blocks is different.
`,
  'anthropic-articles/effective-context-engineering': `# Effective context engineering for AI agents

## Why context engineering is important to building capable agents

Context rot means that recall gets weaker as the context grows. Effective context engineering treats attention as a limited budget.

## Sub-agent architectures

In sub-agent architectures, each helper returns a condensed summary to the lead agent.

## Structured note-taking

Structured note-taking means that the agent writes notes outside the context window and reads them later. It works next to compaction and sub-agent architectures.
`,
  'agent-sdk/subagents': `# Subagents in the SDK

## What subagents inherit

In the Agent SDK, subagents inherit some settings from the parent. They do not see its conversation.

An Agent SDK subagent starts with its own prompt. It does not see the full conversation history of its parent, so put every fact it needs in the brief.

## Forked subagents

A forked subagent in the SDK starts with the parent conversation. Any other subagent starts without it.
`,
  'claude-code/common-workflows': `# Common workflows

## Get a quick codebase overview

Use common workflows in Claude Code to understand a new codebase. Start with a broad question.

## Resume previous conversations

To resume previous conversations, continue the latest one or choose one from a list.
`,
  'platform/compaction': `# Compaction overview

## Choose how to compact

With compaction on demand your code sends the request. Compaction at a token threshold runs inside your ordinary requests.
`,
  // Topic 6: ccdvf-agent-design (#242)
  'claude-code/workflows': `# Dynamic workflows

## When to use a workflow

With subagents, Claude decides turn by turn what runs next. With a dynamic workflow, a script that Claude wrote decides it.
`,
  'agent-sdk/observability': `# Observability with OpenTelemetry

## Attribute actions to your end users

Add the user to each run, and the \`tool_decision\` and \`tool_result\` telemetry events become a per-user audit trail of allowed and denied tool calls.

## Read agent traces

Agent traces hold one span for each model request, tool call and hook. Tracing is in beta.
`,
  'platform/managed-agents-secure-deployment-monitoring': `# Monitor your Managed Agents deployment

## Monitor sessions and review retention

Managed Agents keeps the session history until you delete the session. Copy the events to your own logs first.
`,
  'platform/managed-agents-multiagent-orchestration': `# Multiagent orchestration

## What to delegate

Three multiagent patterns work well: parallelization, specialization and escalation.
`,
  'agent-sdk/session-storage': `# Persist sessions to external storage

## Dual-write architecture

A \`SessionStore\` adapter gets a mirror of the local transcripts, so another host can resume the session.
`,
  'platform/api-and-data-retention': `# API and data retention

## Feature eligibility

Some API features need data retention, so they are not eligible for zero data retention.

## Features that store data

Some API features store data, such as batches and files, so they are not eligible for zero data retention.

## Model-specific data retention requirements

Covered Models require 30-day data retention, so they do not run under zero data retention.
`,
  'platform/managed-agents-overview': `# Managed Agents overview

## When to use Claude Managed Agents

Build custom agent loops with the Messages API. Use the managed harness for long-running tasks when you have no servers.
`,
  'agent-sdk/hosting': `# Hosting the Agent SDK

## State that lives on local disk

A hosted Agent SDK process loses its local state, such as session transcripts, when its container restarts.
`,
  'platform/managed-agents-migration': `# Migration to Managed Agents

## Features that move to your client

In a migration to Managed Agents, features such as hooks and \`max_turns\` move to your client.
`,
  'platform/managed-agents-choosing-an-environment': `# Choosing an agent environment

## What a self-hosted sandbox doesn’t change

With a self-hosted sandbox, the conversation history and tool results still go to Anthropic.
`,
  'agent-sdk/secure-deployment': `# Securely deploying AI agents

## Security boundaries

For an agent that you host, keep credentials outside its security boundary. A proxy adds them to each request.

## The proxy pattern

Run a proxy outside the agent. The proxy injects the credential, and the agent never sees it.
`,
  'anthropic-research/multi-agent-research-system': `# How we built a multi-agent research system

## Benefits of a multi-agent system

Wide research tasks are a good fit for a multi-agent system. Tasks with many dependencies between agents are not.

## Production reliability and engineering challenges

Full production tracing showed why research agents were not finding obvious information.

## Effective evaluation of agents

A single LLM call that scored every part of the rubric with one prompt was the most consistent, and matched human judgements best.
`,
  'agent-sdk/hooks': `# Hooks in the SDK

## Available hooks

The \`PostToolUse\` hook runs after a tool call, so your code can log its result.

## Block the action when a callback fails

When a \`PreToolUse\` callback throws or returns nothing and \`onFailure\` is not set, the tool call goes ahead. Set \`onFailure\` to \`"block"\` to refuse it.
`,
  'agent-sdk/sessions': `# Work with sessions

## Resume across hosts

An SDK session file is local to one machine. To resume it across hosts, share the file or use a store.

## Fork to explore alternatives

Resume a session by ID to continue it. Fork it to explore alternatives and keep the original unchanged.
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

## The default system prompt

By default the Agent SDK uses a minimal system prompt. Select the \`claude_code\` preset to get the prompt of Claude Code.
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

To debug a session, review its tool results first. Tool failures often explain unexpected agent behavior.
`,
  'platform/managed-agents-memory': `# Agent memory

## Overview

Each Managed Agents session starts with a fresh context. A memory store carries facts to the next session, and each user can get one memory store.
`,
  'agent-sdk/user-input': `# Approvals

## Respond to tool requests

Your \`canUseTool\` callback answers a tool approval request with allow, or with deny and a message that Claude reads.
`,
  'agent-sdk/permissions': `# SDK permissions

## Allow and deny rules

\`allowed_tools\` approves the tools in its list and does not limit which tools exist. Deny rules still count in \`bypassPermissions\` mode.
`,
  // Topic 8: ccdvf-test-and-debug (#248)
  'platform/develop-tests': `# Define success criteria and build evaluations

## Define your success criteria

Good success criteria are specific, measurable, achievable and relevant. Write down the number to reach on a held-out test set before you build evaluations.

Define measurable success criteria first, then build an evaluation from your own cases before you choose a model.

## Eval design principles

Set success criteria, then build evaluations that test the app with edge cases before launch.
`,
  'anthropic-research/demystifying-evals-for-ai-agents': `# Demystifying evals for AI agents

## Design the eval harness and graders

An LLM-as-judge is calibrated against human experts and may return Unknown. Grade the outcome, because a fixed order of tool calls is too rigid.
`,
  'claude-code/eval-builder': `# Test and tune code review with /eval-builder

## Read eval scores

Recall says how many of the known bugs the review caught. Noise says how many comments it made on healthy pull requests.
`,
  'anthropic-research/statistical-approach-to-model-evals': `# A statistical approach to model evaluations

## Recommendation #5: Use power analysis

A power analysis gives the number of questions that an eval needs to detect a small difference between two models.
`,
  'claude-code/plugin-evals': `# Test plugins with evals

## Grader types

A \`tool_used\` grader counts the calls to a tool. Set both \`min: 0\` and \`max: 0\` to assert that a forbidden tool was never called. A \`tool_order\` grader checks which call came first.
`,
  'platform/increase-consistency': `# Increase output consistency

## Specify the output format you want

To increase output consistency, name the exact output format. For JSON that must follow a schema, use structured outputs.
`,
  'platform/prompt-engineering-overview': `# Prompt engineering overview

## Before prompt engineering

Before prompt engineering, have success criteria, a way to test against them, and a first draft prompt. A different model can fix some failing evals faster than new wording.
`,
  'platform/optimizing-for-cost-and-intelligence': `# Optimizing for cost and intelligence

## Measure on your own workload

Pull real tasks from production logs and write outcome checks. Baseline the model tiers, run the winner in shadow on a traffic slice, then keep the suite running.

## Measure on your own cases

Measure cost and intelligence on your own evaluation cases before you move to another model.

## Compare models on cost per task

Compare models on cost per task, not per token. The failed runs are part of the cost per task.
`,
  'platform/model-deprecations': `# Model deprecations

## Migrating to replacements

Test your app with the replacement model well before the retirement date. Requests to a retired model fail.

## After the retirement date

When a deprecated model reaches its retirement date, requests to the retired model fail.
`,
  'platform/api-migration-2026-10-21': `# Migrating to API version 2026-10-21

## Sampling parameters are removed

In API version \`2026-10-21\`, a request that sends \`temperature\`, \`top_p\` or \`top_k\` returns a 400 error. No other setting replaces them.

In API version 2026-10-21, a request with \`temperature\`, \`top_p\` or \`top_k\` returns a 400 error.
`,
  'platform/tool-use-with-prompt-caching': `# Tool use with prompt caching

## Put a breakpoint in the tools array

Put the \`cache_control\` breakpoint on the last tool of the \`tools\` array. Changing the tool definitions invalidates the whole cache.
`,
  'platform/batch-processing': `# Message Batches API

## Results of a batch

Message Batches expire after 24 hours. Batch results can come back in any order, so match each one by its \`custom_id\`.
`,
  'platform/mid-conversation-system-messages': `# Mid-conversation system messages

## Add an operator instruction later

Add an operator instruction mid-conversation with a message whose role is \`system\`.

## Limitations

Keep untrusted content out of a mid-conversation system message, because Claude reads that message with operator authority.
`,
  'platform/system-prompts-release-notes': `# System prompts

## Updates for the apps

Updates to the system prompts of claude.ai and the mobile apps do not apply to the Claude API.
`,
  'claude-code/headless': `# Run Claude Code programmatically

## Choose an output format

Run \`claude -p\` and choose between the output formats \`text\`, \`json\` and \`stream-json\`.
`,
  'claude-code/github-actions': `# Claude Code GitHub Actions

## Set up the action

Set up Claude Code GitHub Actions with the \`ANTHROPIC_API_KEY\` repository secret.
`,
  'platform/model-ids-and-versions': `# Model IDs and versioning

## What a dateless ID means

A dateless model ID of a current model is a fixed snapshot, not an alias that moves to a newer version.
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
  // Topic 10: ccdvf-model-and-cost (#250)
  'platform/thinking-configuration': `# Thinking configuration

## Thinking types by model

The thinking type \`enabled\` with \`budget_tokens\` returns a 400 error on the newest models, and so does \`disabled\` on many models.
`,
  'platform/thinking-troubleshooting': `# Thinking troubleshooting

## The response stops before the answer is done

When thinking uses all of \`max_tokens\`, the response stops before the answer is done. Raise the limit or lower the effort.
`,
  'platform/effort': `# Effort

## Effort levels

The effort levels go from \`low\` through \`medium\`, \`high\` and \`xhigh\` to \`max\`. Effort is a signal, not a strict token budget.
`,
  'platform/thinking': `# Thinking

## Continue the conversation

A thinking block comes before the answer. To continue after a tool call, return the thinking block unchanged with the tool result. A changed thinking block returns an error.
`,
  'platform/thinking-comparing-effort-levels': `# Comparing effort levels

## Loop over the levels

Loop over the effort levels with the same question and compare \`thinking_tokens\` in each run.
`,
  'platform/thinking-adaptive': `# Adaptive thinking

## What adaptive thinking does

With adaptive thinking, Claude can skip the thinking block on an easy request and think longer on a hard one.
`,
  'platform/thinking-context-and-caching': `# Thinking context and caching

## Context window

Thinking from the current request counts toward \`max_tokens\` and the context window, and is billed as output.
`,
  'platform/choosing-a-model': `# Choosing the right model

## Model selection matrix

Start efficiency-first with Claude Haiku, or start capability-first with Claude Opus, then test your choice of model.
`,
  'platform/models-overview': `# Models overview

## Latest models

The table of the latest models compares comparative latency, price, context window and retirement date.
`,
  'platform/reduce-latency': `# Reduce latency

## How to measure latency

Baseline latency is the time for the whole answer. Time to first token (TTFT) is the wait until the first token.
`,
  'platform/pricing': `# Pricing

## Model pricing

Prices per MTok differ for base input, cache writes, cache hits and output tokens. The batch discount is half.
`,
  'platform/usage-cost-analytics-api': `# Usage and cost analytics API

## Cost endpoint

Group a usage and cost report by \`model\`, \`cost_type\` and \`token_type\` to see which line costs most.
`,
  'platform/task-budgets': `# Task budgets

## Task budgets are advisory, not enforced

A task budget is an advisory hint across the full agentic loop, not a hard cap.
`,
  'platform/managed-agents-budgets': `# Session budgets

## When a session reaches its budget

A Managed Agents session budget is a hard dollar cap. The session stops with \`budget_reached\`.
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
    'tool\\_use',
    'schema\\_enforcement\\_failed',
    'Handling tool use workflows',
    'Ensuring complete responses',
  ],
  'platform/handle-tool-calls': [
    'Handling errors with is\\_error',
    'Handling results from client tools',
  ],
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
    'Alternatives to a prefill',
    'Vision',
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
  'platform/handle-streaming-refusals': ['Overview', 'What to do'],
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
  'claude-code/model-config': [
    'Automatic model fallback',
    'Model aliases',
    'Setting your model',
    'Set a default model for new sessions',
  ],
  'platform/refusals-and-fallback': ['What refusals and fallback do', 'What to do', 'Best practices'],
  'platform/refusals-and-fallback-troubleshooting': [
    'Fallback is set up, and a refusal still came back',
    'Debugging tips',
  ],
  // Topic 2: ccdvf-claude-code (#238)
  'claude-code/debug-your-config': [
    'See what loaded into context',
    'Check resolved settings',
    'Check hooks',
    'Check common causes',
  ],
  'claude-code/claude-code-on-the-web': [
    'Move tasks between terminal and cloud',
    'Start a cloud session from your terminal',
    'Tips for cloud tasks',
    'Continue a cloud session in your terminal',
    'Teleport requirements',
    'Permission modes in cloud sessions',
    'Limitations',
  ],
  'claude-code/platforms': [
    'Where to run Claude Code',
    'Work when you are away from your terminal',
  ],
  'claude-code/permission-modes': [
    'Choose a permission mode',
    'Available modes',
    'Actions no mode auto-approves',
    'Which mode a session starts in',
    'Switch permission modes',
    'Auto-approve file edits with acceptEdits mode',
    'Analyze before you edit with plan mode',
    'Eliminate permission prompts with auto mode',
    'How auto mode evaluates actions',
    'Deny tool calls that need approval with dontAsk mode',
    'Skip all checks with bypassPermissions mode',
    'Protected paths',
  ],
  'claude-code/remote-control': [
    'Requirements',
    'Start a Remote Control session',
    'Connect from another device',
    'Remote Control vs cloud sessions',
    'Limitations',
  ],
  'claude-code/cloud-environments': [
    "What's available in cloud sessions",
    'What carries over from your setup',
    'Add personal preferences without committing to the repo',
    'Limitations in cloud sessions',
    'Setup scripts',
  ],
  'claude-code/desktop': [
    'Choose a permission mode',
    'Shared configuration',
    "What's not available in Desktop",
  ],
  'claude-code/mobile': [
    'Work from your phone',
    'Start and monitor cloud sessions',
    'Continue a local session with Remote Control',
    'Limitations',
  ],
  'claude-code/sessions': [
    'Resume a session',
    'What a resumed session restores',
    'Flags to pass again when you resume',
    'Permission mode on resume',
    'Resume by session ID or name',
    'Name your sessions',
    'Use the session picker',
    'Branch a session',
    'Manage context within a session',
  ],
  'claude-code/checkpointing': [
    'Automatic tracking',
    'Rewind and summarize',
    'Bash command changes not tracked',
    'Subagent edits not restored',
  ],
  'claude-code/quickstart': [
    'Step 2: Start your first session',
    'Shell commands',
    'Session commands',
  ],
  'claude-code/features-overview': [
    'Match features to your goal',
    'Build your setup over time',
    'Compare similar features',
    'Precedence among personal, project, and organization features',
    'Combine features',
    'Understand how features load',
    'Understand context costs',
  ],
  'claude-code/plugins-overview': [
    'Understand what a plugin is',
    'Decide whether you need a plugin',
    'What an enabled plugin adds to your sessions',
    'Get plugins from a marketplace',
    'Understand install scopes',
  ],
  'claude-code/plugins-create': [
    'Decide when to use a plugin',
    'Create your first plugin',
    'Plugin layout',
    'Develop without a marketplace',
    'Share the plugin through a repository',
    'Convert an existing `.claude/` setup',
  ],
  'claude-code/plugins-components': [
    'Explore the plugin directory',
    'Skills',
    'Agents',
    'Frontmatter fields in plugin agents',
    'Hooks',
    'Reference plugin paths and store data',
  ],
  'claude-code/plugins-manifest-reference': [
    'Manifest file',
    'Validate the manifest',
    '`name`',
    '`version`',
    'Environment variables',
    'Standard layout',
  ],
  'claude-code/plugins-publish': [
    'Choose how to distribute',
    'Prepare your plugin for release',
    'Share a plugin without a marketplace',
    'Control who can install',
    'Tell users how to install',
    'Ship updates to users',
  ],
  'claude-code/plugins-create-marketplace': [
    'Create a marketplace',
    'Add plugin entries',
    'Choose a plugin source',
    'Host your marketplace',
  ],
  'claude-code/plugins-install': [
    'Install a plugin',
    'Choose an install scope',
    'Add a marketplace',
    'Add a private marketplace',
    'Keep plugins updated',
    'Auto-update from a private marketplace',
  ],
  'claude-code/memory': [
    'CLAUDE.md vs auto memory',
    'When to add to CLAUDE.md',
    'Choose where to put CLAUDE.md files',
    'Write effective instructions',
    'Import additional files',
    'How CLAUDE.md files load',
    'Organize rules with `.claude/rules/`',
    'Set up rules',
    'Path-specific rules',
    'Share rules across projects with symlinks',
    'User-level rules',
    "Claude isn't following my CLAUDE.md",
    'My CLAUDE.md is too large',
    'Auto memory',
    'How it works',
    'Instructions seem lost after `/compact`',
    'Deploy organization-wide CLAUDE.md',
    'AGENTS.md',
    'When Claude Code reads AGENTS.md',
  ],
  'claude-code/best-practices': [
    'Keep CLAUDE.md short',
    'Scope rules to one part of the codebase',
    'Put team procedures in skills',
    "Enforce the rules that can't have exceptions",
    'Enforce steps with hooks',
    'Run Claude from a script',
    'Know what subagents cost',
    'Keep cost and context down',
    'What you can stop doing',
    'Deterministic and non-deterministic instructions',
    'Give Claude a check to run',
    'Enforce the check with a Stop hook',
  ],
  'claude-code/context-window': [
    'Explore the context window',
    'What survives compaction',
    'Check your own session',
    'What the timeline shows',
    'When your context fills up',
  ],
  'claude-code/settings': [
    'Compare the scope of each settings file',
    'Share settings with your team',
    'Settings precedence',
    'Lists merge instead of overriding',
    'A flag or environment variable sets the same thing',
    'Settings in cloud sessions',
  ],
  'claude-code/permissions': [
    'Manage permissions',
    'Permission modes',
    'Wildcard patterns',
    'Precedence among rules, hooks, and mods',
    'Settings precedence',
    'Project allow rules and workspace trust',
    'What runs before you trust a folder',
    'Permission system',
    'Extend permissions with hooks',
    'How permissions interact with sandboxing',
  ],
  'claude-code/hooks': [
    'Exit code output',
    'Exit code 2',
    'Other exit codes',
    'Exit code 2 behavior per event',
    'Block the action when a hook fails',
    'PreToolUse decision control',
    'PostToolUse',
    'PostToolUse decision control',
    'Common input fields',
    'JSON output',
    'Stop',
    'Stop decision control',
    'Prompt-based hooks',
    'Agent-based hooks',
    'Prompt and agent hook fields',
    'Timeouts',
    'PreToolUse',
  ],
  'claude-code/hooks-guide': [
    'What you can automate',
    'Auto-format code after edits',
    'Block edits to protected files',
    'Configure hook location',
    'Hooks and permission modes',
    'How hooks work',
    'Hook input',
    'Hook output',
    'Prompt-based hooks',
    'Agent-based hooks',
    'Limitations',
    'Hook not firing',
  ],
  'claude-code/skills': [
    'Resolve skills that share a name',
    'Frontmatter reference',
    'Run skills in a subagent',
    'Pre-approve tools for a skill',
    'Share skills',
    'Create your first skill',
    'Choose where skills load',
    'Skills from MCP servers',
    'Types of skill content',
    'How a skill gets its command name',
    'Add supporting files',
    'Skill content lifecycle',
    'Skill not triggering',
  ],
  'claude-code/sub-agents': [
    'Choose the subagent scope',
    'Write subagent files',
    'Frontmatter reference',
    'Available tools',
    'Restrict which tools a subagent can use',
    'Tools, permissions, and results of background subagents',
    'What loads at startup',
    'Isolate high-volume operations',
    'Restrict which subagents can be spawned',
    'Run parallel research',
    'Fork the current conversation',
    'Enable persistent memory',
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
    'Basic usage',
    'Streaming structured outputs',
    'When to use structured outputs',
    'Data handling',
  ],
  'platform/structured-outputs-schema-rules': [
    'Supported features',
    'Regex patterns',
    'Additional internal limits',
    'JSON Schema limitations',
    'Nonstandard keywords',
    'Property ordering',
  ],
  // Topic 4: ccdvf-prompts-and-data (#240)
  'platform/prompt-engineering-be-clear': ['Use examples effectively'],
  'claude-code/code-review-customize': [
    'Customize Code Review',
    'Use CLAUDE.md or AGENTS.md for project-wide rules',
  ],
  'platform/claude-prompting-best-practices': [
    'Be clear and direct',
    'Use examples effectively',
    'Structure prompts with XML tags',
    'Control the format of responses',
    'Chain complex prompts',
    'Workflows across multiple context windows',
    'State management best practices',
    'Subagent orchestration',
    'Minimizing hallucinations in agentic coding',
    'General principles',
    'Add context to improve performance',
    'Migrating away from prefilled responses',
  ],
  'platform/structured-outputs-earlier-models': ['Responses', 'Property ordering', 'Schema rules'],
  'platform/structured-outputs-sdk-helpers': ['Type inference', 'Constraints'],
  'platform/fine-grained-tool-streaming': [
    'How to use fine-grained tool streaming',
    'Accumulating tool input deltas',
  ],
  'platform/structured-outputs-troubleshooting': [
    'The JSON is cut off',
    'Claude refuses the request',
    'The API rejects the schema with a 400 error',
    'What the response contains',
    'SDK helpers',
  ],
  'platform/citations': [
    'How citations work',
    'Feature compatibility',
    'Response structure',
    'Citable versus non-citable content',
    'Token costs',
    'Get structured data with citations',
    'Choosing a document type',
    'Plain text documents',
    'PDF documents',
    'Custom content documents',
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
    'How prompt caching works',
    'Automatic caching',
    'How automatic caching works in multi-turn conversations',
    'Combining with block-level caching',
    'Edge cases',
    'How automatic prefix checking works',
    'When to use multiple breakpoints',
    'Prompts below the minimum',
    'Change instructions or tools and keep the cache',
    'Troubleshooting common issues',
    'When to use the 1-hour cache',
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
  'platform/glossary': [
    'Context window',
    'Tokens',
    'LLM',
    'RAG (retrieval augmented generation)',
    'Latency',
    'Temperature',
    'TTFT (time to first token)',
  ],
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
    'Context awareness',
  ],
  'platform/context-editing': [
    'Overview',
    'Tool result clearing',
    'Context editing occurs server-side',
    'Context editing and prompt caching',
    'Context editing response',
  ],
  'platform/manage-tool-context': ['Combining approaches'],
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
    'Why context engineering is important to building capable agents',
    'The anatomy of effective context',
  ],
  'platform/compaction': ['On-demand compaction options'],
  // Topic 6: ccdvf-agent-design (#242)
  'agent-sdk/agent-loop': [
    'The context window',
    'Tool permissions',
    'The loop at a glance',
    'Turns and messages',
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
    'What are agents?',
    'When (and when not) to use agents',
    'Building block: The augmented LLM',
    'Workflow: Prompt chaining',
    'Workflow: Orchestrator-workers',
    'Agents',
    'Combining and customizing these patterns',
  ],
  'claude-code/workflows': ['How a workflow runs', 'Behavior and limits'],
  'agent-sdk/observability': [
    'Control sensitive data in exports',
    'How telemetry flows from the SDK',
    'Enable telemetry export',
    'Link traces to your application',
    'Attribute actions to your end users',
  ],
  'platform/managed-agents-multiagent-orchestration': [
    'Hand work to other agents',
    'Dynamic workflows',
    'Tell the agent when to use a run',
  ],
  'agent-sdk/session-storage': [
    'The SessionStore interface',
    'Resume from the store',
    'Mirror writes are best-effort',
    'Retention',
  ],
  'platform/api-and-data-retention': [
    'How Anthropic approaches data retention',
    'Model-specific data retention requirements',
    'Messages API features',
    'Managed Agents features',
    'What Legacy ZDR covers',
    'What Legacy ZDR does not cover',
    'Feature eligibility',
    'Platform features',
    'Frequently asked questions',
  ],
  'platform/managed-agents-overview': [
    'Core concepts',
    'How it works',
    'Beta access',
    'Data handling',
  ],
  'agent-sdk/hosting': [
    'The subprocess model',
    'Long-running sessions',
    'Hybrid sessions',
    'Session and state persistence',
    'Scaling and concurrency',
  ],
  'platform/managed-agents-migration': [
    'What you stop managing',
    'What you control',
    'What changes',
  ],
  'platform/managed-agents-choosing-an-environment': [
    'Start with a cloud environment',
    'Compare the options',
    'When to choose a self-hosted sandbox',
    'What you take on and give up with a self-hosted sandbox',
    'Differences on cloud platforms',
  ],
  'agent-sdk/secure-deployment': [
    'Security principles',
    'Isolation technologies',
    'The proxy pattern',
    'Security boundaries',
    'Containers',
    'Virtual machines',
  ],
  'agent-sdk/subagents': [
    'Benefits of using subagents',
    'What subagents inherit',
    'Scale up with dynamic workflows',
    'Programmatic definition (recommended)',
    'AgentDefinition configuration',
    'Subagent reports',
    'Forked subagents',
    'Tool restrictions',
  ],
  'anthropic-research/multi-agent-research-system': [
    'Architecture overview for Research',
    'Prompt engineering and evaluations for research agents',
    'Effective evaluation of agents',
    'Production reliability and engineering challenges',
  ],
  'agent-sdk/hooks': [
    'How hooks work',
    'Outputs',
    'Available hooks',
    'Configure hooks',
    'Matchers',
    'Inputs',
    'Events that behave differently',
    'Hook not firing',
    'Hook timeout',
    'Session hooks not available in Python',
  ],
  'agent-sdk/sessions': [
    'Choose an approach',
    'Continue, resume, and fork',
    'Fork to explore alternatives',
    'Work with sessions',
    'Capture the session ID',
    'Resume by ID',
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
    'How system prompts work',
    'Load CLAUDE.md with the SDK',
    'Change the prompt of an existing session',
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
  'platform/managed-agents-session-observability': [
    'Inspect a session in the Console',
    'Track usage',
  ],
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
  'agent-sdk/permissions': [
    'How permissions are evaluated',
    'Available modes',
    'Accept edits mode (`acceptEdits`)',
    "Don't ask mode (`dontAsk`)",
    'Bypass permissions mode (`bypassPermissions`)',
  ],
  'claude-code/common-workflows': [
    'Run parallel sessions with worktrees',
    'Delegate research to subagents',
  ],
  'platform/troubleshooting-tool-use': ['Claude calls the wrong tool', 'Claude invents tool parameters'],
  // Topic 8: ccdvf-test-and-debug (#248)
  'platform/develop-tests': [
    'Common success criteria',
    'Eval design principles',
    'Example evals',
    'Grade your evaluations',
    'Tips for LLM-based grading',
    'Define your success criteria',
  ],
  'anthropic-research/demystifying-evals-for-ai-agents': [
    'Introduction',
    'The structure of an evaluation',
    'Why build evaluations?',
    'How to evaluate AI agents {#how-to-evaluate-ai-agents-}',
    'Code-based graders',
    'Human graders',
    'Capability vs. regression evals',
    'Evaluating coding agents',
    'Evaluating conversational agents',
    'How to think about non-determinism in evaluations for agents',
    'Collect tasks for the initial eval dataset',
    'Maintain and use the eval long-term',
    'Conclusion',
  ],
  'claude-code/eval-builder': ['Build a test set', 'Run an eval', 'Grow a test set', 'Tune `REVIEW.md`'],
  'anthropic-research/statistical-approach-to-model-evals': [
    'Recommendation #1: Use the Central Limit Theorem',
    'Recommendation #3: Reduce variance within questions',
    'Recommendation #4: Analyze paired differences',
    'Conclusion',
  ],
  'claude-code/plugin-evals': [
    'What happens in a run',
    'How a case is scored',
    'The no-plugin baseline',
    'Write and refine cases',
    'Choose and weight graders',
    'Choose graders that give a stable signal',
    'Run evals in CI',
    'Read the results',
    'What a grader can look at',
  ],
  'platform/increase-consistency': [
    'Prefill Claude’s response',
    'Constrain with examples',
    'Use retrieval for contextual consistency',
  ],
  'platform/prompt-engineering-overview': ['How to prompt engineer'],
  'platform/optimizing-for-cost-and-intelligence': [
    'Start here',
    'Audit prompts against the current model',
    'Compare models on cost per task',
    'Upgrade the model',
    'Tune effort',
    'Re-run failures at higher effort',
    'Why caching comes first',
    'Pick the cache duration',
    'Turn on caching',
    'What breaks the cache',
    'Batch work that can wait',
    'Measure on your own workload',
    'Set budgets and output caps',
    'Combine models',
  ],
  'platform/model-deprecations': [
    'Notifications',
    'Auditing model usage',
    'Deprecation downsides and mitigations',
    'Migrating to replacements',
    'Model status',
  ],
  'platform/api-migration-2026-10-21': ['Upgrade steps', 'Messages API'],
  'platform/tool-use-with-prompt-caching': [
    'cache\\_control on tool definitions',
    'What invalidates your cache',
    'Server tool results are cached automatically',
  ],
  'platform/batch-processing': [
    'How the Message Batches API works',
    'Batch limitations',
    'Retrieving batch results',
    'Best practices for effective batching',
    'FAQ',
    'Data handling',
  ],
  'platform/mid-conversation-system-messages': [
    'When to use a mid-conversation system message',
    'How it works',
    'Combining with prompt caching',
    'Limitations',
    'Placement after tool results',
  ],
  'claude-code/headless': [
    'Basic usage',
    'Start faster with bare mode',
    'Get structured output',
    'Stream responses',
    "Fail CI when a plugin or MCP server doesn't load",
    'Auto-approve tools',
  ],
  'claude-code/github-actions': [
    'Manual setup',
    'Interactive and automation modes',
    'Protect your credentials',
    'Action parameters',
    'Pass CLI arguments',
  ],
  'platform/model-ids-and-versions': [
    'The 4.6 generation and later',
    'Before the 4.6 generation',
    'Dateless IDs are pinned snapshots',
    'Model weights versus serving infrastructure',
  ],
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
  // Topic 10: ccdvf-model-and-cost (#250)
  'platform/thinking-configuration': [
    'Request field',
    'Display values',
    'Thinking and effort',
    'Output limit',
    'Sampling parameters',
  ],
  'platform/thinking-troubleshooting': [
    'The `thinking` field is empty',
    'Some responses have no thinking block',
    'Thinking blocks were modified',
    'Adaptive thinking not supported',
  ],
  'platform/effort': [
    'Set the effort level',
    'How effort works',
    'Default effort level',
    'Recommended effort levels',
    'Effort with tool use',
    'Effort with thinking',
    'Best practices',
  ],
  'platform/thinking': [
    'When to adjust thinking',
    'What thinking does',
    'Tune how much Claude thinks',
    'Considerations',
  ],
  'platform/thinking-comparing-effort-levels': ['Result', 'What you’ll notice'],
  'platform/thinking-adaptive': [
    'When to adjust adaptive thinking',
    'Use adaptive thinking',
    'Set how readily Claude thinks',
    'Steer thinking from the prompt',
    'Best practices',
    'Considerations',
  ],
  'platform/thinking-context-and-caching': ['Blocks kept by model', 'Prompt caching'],
  'platform/choosing-a-model': [
    'Establish key criteria',
    'Option 1: Start efficiency-first',
    'Option 2: Start capability-first',
    'Decide whether to upgrade or change models',
    'Combine models',
  ],
  'platform/models-overview': ['All models', 'Prompt and output performance'],
  'platform/reduce-latency': [
    '1. Choose the right model',
    '2. Optimize prompt and output length',
    '3. Stream responses',
  ],
  'platform/pricing': [
    'Prompt caching',
    'Fast mode pricing',
    'Batch processing',
    'Long context pricing',
    'Cost optimization strategies',
  ],
  'platform/usage-cost-analytics-api': ['Quick start', 'How results are shaped', 'Usage endpoint'],
  'platform/task-budgets': [
    'When to use task budgets',
    'Setting a task budget',
    'How the budget countdown works',
    'Measure your current usage',
    'Interaction with other parameters',
  ],
  'platform/managed-agents-budgets': [
    'Set a budget at session creation',
    'How list cost is measured',
    'Resume a session at its budget',
    'Monitor spend',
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
};

/** The chunker joins a section under about 100 tokens to its neighbor, so every section gets padding. */
const padding = (heading: string) => `Made-up text for the section "${heading}". `.repeat(12);

function buildDocMarkdown(docSlug: string): string {
  // Two sections with one heading would get two different section keys, so a cited heading that the
  // page already has (its title too) isn't added again. Every section gets its own padding.
  const sections = CORE_DOC_MARKDOWN[docSlug].trimEnd().split(/\n(?=## )/);
  const headingOf = (section: string) => section.split('\n', 1)[0].replace(/^#+ /, '');
  const present = new Set(sections.map((section) => headingOf(section).toLowerCase()));
  for (const heading of CITABLE_HEADINGS[docSlug] ?? []) {
    if (!present.has(heading.toLowerCase())) sections.push(`## ${heading}`);
  }
  return sections.map((section) => `${section}\n\n${padding(headingOf(section))}\n`).join('\n');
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
