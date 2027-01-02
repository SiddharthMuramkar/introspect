import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { resolveVerifiedGradingSourceRefs } from '@/lib/assessments/grading';
import { getExamContract } from '@/lib/content/exam-contracts';
import { loadContentRelease, type LoadedContentRelease } from '@/lib/content/loader';
import { computeGuessingCapForSet } from '@/lib/content/qa/guessing-check';
import { evaluateReleaseGates } from '@/lib/content/qa/release-gates';
import type { ReleaseProfile } from '@/lib/content/qa/types';
import { validateContentRelease } from '@/lib/content/qa/validator';
import { selectStepSources, summarizeStepSources } from '@/lib/content/step-sources';
import { CCDV_F_EXAM_GUIDE_PDF_URL } from '@/lib/lesson/official-urls';
import { createInMemoryPineconeAdapter } from '@/lib/testing/adapters';
import { CCDV_F_NAMESPACE, buildCcdvFFixtureChunks } from '../helpers/ccdv-f-corpus-fixture';

const COURSE_DIR = 'content/courses/ccdv-f';
const contract = getExamContract('ccdv-f', '1.1');

const DOMAINS = [
  ['ccdvf-d1', 'Agents and Workflows', 17, 'Agents', 'How to build agents that stay on course'],
  ['ccdvf-d2', 'Applications and Integration', 20, 'Apps', 'Putting Claude into a real app'],
  ['ccdvf-d3', 'Claude Code', 8, 'Code', 'Setting up Claude Code for you and your team'],
  ['ccdvf-d4', 'Eval, Testing, and Debugging', 10, 'Testing', 'Finding out what goes wrong, and proving a fix'],
  ['ccdvf-d5', 'Model Selection and Optimization', 12, 'Models', 'Choosing a model and keeping the bill small'],
  ['ccdvf-d6', 'Prompt and Context Engineering', 15, 'Prompts', 'Asking clearly and getting answers you can use'],
  ['ccdvf-d7', 'Security and Safety', 8, 'Security', 'Keeping attackers and leaks out'],
  ['ccdvf-d8', 'Tools and MCP', 10, 'Tools', 'Giving Claude tools, skills and servers'],
] as const;

const TASK_STATEMENTS = [
  ['ccdvf-architecture-and-runtime-selection', 'ccdvf-d1', 'Architecture and Runtime Selection', 'Choose between fixed steps and an agent, and decide who runs it'],
  ['ccdvf-agent-sdk-construction-and-hooks', 'ccdvf-d1', 'Agent SDK Construction and Hooks', 'Build an agent in code, with hooks for the rules that must hold'],
  ['ccdvf-agent-pattern-diagnosis', 'ccdvf-d1', 'Agent Pattern Diagnosis', 'Find out why an agent forgets, goes in circles or stops too early'],
  ['ccdvf-messages-api-mechanics', 'ccdvf-d2', 'Messages API Mechanics', 'Build requests to Claude and read its replies'],
  ['ccdvf-application-boundary-and-surface-behavior', 'ccdvf-d2', 'Application Boundary and Surface Behavior', 'Know what reaches Claude and which instructions it follows'],
  ['ccdvf-configuration-and-sdlc-integration', 'ccdvf-d2', 'Configuration and SDLC Integration', 'Set up versions, settings and CI so that a change brings no surprise'],
  ['ccdvf-integration-resilience', 'ccdvf-d2', 'Integration Resilience', 'Handle broken streams, API errors and file uploads'],
  ['ccdvf-claude-code-operation', 'ccdvf-d3', 'Claude Code Operation', 'Use Claude Code in the right place with the right permissions'],
  ['ccdvf-claude-code-customization-and-extension', 'ccdvf-d3', 'Claude Code Customization and Extension', "Turn a team's routine into a rule file, skill, hook or plugin"],
  ['ccdvf-evaluation-design', 'ccdvf-d4', 'Evaluation Design', "Measure if your app's answers are good"],
  ['ccdvf-failure-mode-diagnosis', 'ccdvf-d4', 'Failure-Mode Diagnosis', 'Find out what went wrong, and if it was your code or Claude'],
  ['ccdvf-generation-mechanics-and-model-options', 'ccdvf-d5', 'Generation Mechanics and Model Options', 'Give Claude the thinking and the room that a task needs'],
  ['ccdvf-model-tier-selection-and-release-planning', 'ccdvf-d5', 'Model Tier Selection and Release Planning', 'Choose a model and plan the move to the next one'],
  ['ccdvf-cost-diagnosis-and-optimization', 'ccdvf-d5', 'Cost Diagnosis and Optimization', 'Find what makes the bill big and cut it'],
  ['ccdvf-context-management-for-long-running-sessions', 'ccdvf-d6', 'Context Management for Long-Running Sessions', 'Keep a long chat from filling up'],
  ['ccdvf-prompt-revision', 'ccdvf-d6', 'Prompt Revision', 'Fix a prompt and prove that it stays fixed'],
  ['ccdvf-structured-output-and-defensive-parsing', 'ccdvf-d6', 'Structured Output and Defensive Parsing', "Check Claude's data before your code uses it"],
  ['ccdvf-grounding-and-source-citation', 'ccdvf-d6', 'Grounding and Source Citation', 'Answer only from given documents, and name the source'],
  ['ccdvf-prompt-injection-and-jailbreak-defense', 'ccdvf-d7', 'Prompt Injection and Jailbreak Defense', "Stop a stranger's text from giving Claude orders"],
  ['ccdvf-deterministic-guardrails-and-least-privilege', 'ccdvf-d7', 'Deterministic Guardrails and Least Privilege', 'Block dangerous actions in code, whatever Claude is told'],
  ['ccdvf-api-key-and-credential-handling', 'ccdvf-d7', 'API Key and Credential Handling', 'Keep API keys out of the wrong hands'],
  ['ccdvf-tool-design-and-response-shaping', 'ccdvf-d8', 'Tool Design and Response Shaping', 'Write tools that Claude picks and uses well'],
  ['ccdvf-mcp-server-development-and-integration', 'ccdvf-d8', 'MCP Server Development and Integration', 'Build an MCP server and connect it to Claude'],
  ['ccdvf-capability-mechanism-selection', 'ccdvf-d8', 'Capability Mechanism Selection', 'Choose between a built-in tool, your own tool, a skill and a server'],
] as const;

/** In study order: ID, owning Exam Domain, title, Task Statements, summary. */
const TOPICS = [
  [
    'ccdvf-requests',
    'ccdvf-d2',
    'Talking to Claude from your code',
    ['ccdvf-messages-api-mechanics', 'ccdvf-integration-resilience'],
    'Send Claude text, pictures and files, show the answer while it is written, and handle cut-offs and API errors.',
  ],
  [
    'ccdvf-claude-code',
    'ccdvf-d3',
    'Working with Claude Code',
    ['ccdvf-claude-code-operation', 'ccdvf-claude-code-customization-and-extension'],
    'Pick where Claude Code runs and what it may do alone, and give a team the same rules, skills, subagents and plugins.',
  ],
  [
    'ccdvf-tools-and-mcp',
    'ccdvf-d8',
    'Tools and MCP servers',
    ['ccdvf-tool-design-and-response-shaping', 'ccdvf-mcp-server-development-and-integration', 'ccdvf-capability-mechanism-selection'],
    'Write a tool that Claude uses well, build and connect an MCP server, and choose between a tool, a skill and a server.',
  ],
  [
    'ccdvf-prompts-and-data',
    'ccdvf-d6',
    'Clear prompts and data you can save',
    ['ccdvf-prompt-revision', 'ccdvf-structured-output-and-defensive-parsing'],
    'Write a prompt with clear rules and examples, and get data back that your code can check before saving it.',
  ],
  [
    'ccdvf-documents-and-long-chats',
    'ccdvf-d6',
    'Your own documents and long chats',
    ['ccdvf-context-management-for-long-running-sessions', 'ccdvf-grounding-and-source-citation'],
    'Make Claude answer from given documents with sources, and keep a long chat from filling up.',
  ],
  [
    'ccdvf-agent-design',
    'ccdvf-d1',
    'Planning an agent',
    ['ccdvf-architecture-and-runtime-selection'],
    'Choose between fixed steps and a free agent, split the work, and decide who runs the agent and where.',
  ],
  [
    'ccdvf-agent-rules',
    'ccdvf-d1',
    'Keeping an agent on course',
    ['ccdvf-agent-sdk-construction-and-hooks', 'ccdvf-agent-pattern-diagnosis', 'ccdvf-tool-design-and-response-shaping'],
    'Build an agent whose rules always hold, pick a session up later, and find out why an agent went wrong.',
  ],
  [
    'ccdvf-test-and-debug',
    'ccdvf-d4',
    'Testing and finding faults',
    ['ccdvf-evaluation-design', 'ccdvf-failure-mode-diagnosis', 'ccdvf-prompt-revision'],
    'Measure an app on real cases, find a fault in a trace, and prove that a prompt fix worked.',
  ],
  [
    'ccdvf-production',
    'ccdvf-d2',
    'Going live and staying live',
    ['ccdvf-messages-api-mechanics', 'ccdvf-application-boundary-and-surface-behavior', 'ccdvf-configuration-and-sdlc-integration', 'ccdvf-claude-code-operation', 'ccdvf-prompt-revision'],
    'Cache what repeats, use a batch when the answer can wait, run Claude in CI, know what each surface loads, and update models, prompts and plugins without surprises.',
  ],
  [
    'ccdvf-model-and-cost',
    'ccdvf-d5',
    'Choosing a model and paying less',
    ['ccdvf-generation-mechanics-and-model-options', 'ccdvf-model-tier-selection-and-release-planning', 'ccdvf-cost-diagnosis-and-optimization', 'ccdvf-messages-api-mechanics'],
    'Set effort and limits, defend a choice of model with your own numbers, and find the fix that lowers a bill.',
  ],
  [
    'ccdvf-security',
    'ccdvf-d7',
    'Keeping an app safe',
    ['ccdvf-prompt-injection-and-jailbreak-defense', 'ccdvf-deterministic-guardrails-and-least-privilege', 'ccdvf-api-key-and-credential-handling', 'ccdvf-application-boundary-and-surface-behavior', 'ccdvf-prompt-revision'],
    'Treat outside text as data, limit what a fooled agent can do, and keep API keys safe.',
  ],
] as const;

/** ID, query, expected pages, expected term. */
const GOLDEN_QUERIES = [
  [
    'ccdvf_q01_blueprint_messages_api',
    'What does the Developer Foundations exam cover under Messages API Mechanics including streaming, vision, caching, and stop reasons?',
    ['exam-guide/ccdv-f-v1.1'],
    'Messages API Mechanics',
  ],
  [
    'ccdvf_q02_blueprint_resilience',
    'What error classes, streaming events, and Files API defects are tested in Integration Resilience on CCDV-F?',
    ['exam-guide/ccdv-f-v1.1'],
    'Integration Resilience',
  ],
  [
    'ccdvf_q03_blueprint_claude_code',
    'Which Claude Code surfaces, settings, permission modes, and extension mechanisms does Developer Foundations test?',
    ['exam-guide/ccdv-f-v1.1'],
    'Claude Code Operation',
  ],
  [
    'ccdvf_q04_blueprint_tools_mcp',
    'How does Developer Foundations separate Tool Design, MCP Server Development, and Capability Mechanism Selection?',
    ['exam-guide/ccdv-f-v1.1'],
    'Capability Mechanism Selection',
  ],
  [
    'ccdvf_q05_blueprint_security',
    'What does Developer Foundations test for prompt injection defense, deterministic guardrails, and API key handling?',
    ['exam-guide/ccdv-f-v1.1'],
    'API Key and Credential Handling',
  ],
  [
    'ccdvf_q06_blueprint_scoring',
    'How many scored and unscored questions, minutes, and scaled passing score does Claude Certified Developer Foundations use?',
    ['exam-guide/ccdv-f-v1.1'],
    '720',
  ],
  [
    'ccdvf_q07_stop_reason_values',
    'Which stop_reason values can the Messages API return including tool_use, end_turn, max_tokens, pause_turn, and refusal?',
    ['platform/handling-stop-reasons'],
    'pause_turn',
  ],
  [
    'ccdvf_q08_tool_use_loop',
    'How does the client-executed tool loop match tool_result blocks to tool_use_id and preserve assistant tool_use blocks?',
    ['platform/how-tool-use-works', 'agent-sdk/agent-loop'],
    'tool_use_id',
  ],
  [
    'ccdvf_q09_tool_is_error',
    'How do you report a failed tool execution back to Claude using is_error true on a tool_result block?',
    ['platform/handle-tool-calls'],
    'is_error',
  ],
  [
    'ccdvf_q10_effective_agents',
    'When should a developer use a fixed workflow instead of an autonomous agent loop?',
    ['anthropic-research/building-effective-agents', 'exam-guide/ccdv-f-v1.1'],
    'workflow',
  ],
  [
    'ccdvf_q11_request_fields',
    'Where do the system prompt and the earlier conversation turns go in a Messages API request?',
    ['platform/working-with-messages'],
    'system',
  ],
  [
    'ccdvf_q12_files_api_blocks',
    'Which content block takes a file_id from the Files API for a PDF, an image, or a dataset for code execution?',
    ['platform/files'],
    'container_upload',
  ],
  [
    'ccdvf_q13_max_tokens_field',
    'What does the max_tokens body parameter of Create a Message limit?',
    ['platform/messages-create'],
    'max_tokens',
  ],
  [
    'ccdvf_q14_pause_turn_continue',
    'How do I continue a paused server tool turn such as web search after pause_turn?',
    ['platform/server-tools', 'platform/handling-stop-reasons'],
    'pause_turn',
  ],
  [
    'ccdvf_q15_image_sources',
    'Which image sources can a vision request use, and should the image come before the text?',
    ['platform/vision'],
    'base64',
  ],
  [
    'ccdvf_q16_pdf_limits',
    'What are the PDF support limits on pages, request size, and password-protected files?',
    ['platform/pdf-support'],
    'pages',
  ],
  [
    'ccdvf_q17_stream_events',
    'In what order do streaming events such as content_block_delta, message_delta, and message_stop arrive?',
    ['platform/streaming'],
    'message_stop',
  ],
  [
    'ccdvf_q18_run_streamed_tool_calls',
    'When is it safe to run strict tool calls from a stream that ends with message_stop?',
    ['platform/strict-tool-use'],
    'message_stop',
  ],
  [
    'ccdvf_q19_streaming_refusal',
    'How does a stream end when a safety classifier stops it with a streaming refusal?',
    ['platform/handle-streaming-refusals'],
    'refusal',
  ],
  [
    'ccdvf_q20_sdk_stream_error',
    'Does the SDK retry an error that arrives in a stream, and which error.type should I check?',
    ['platform/handle-errors', 'platform/errors'],
    'error.type',
  ],
  [
    'ccdvf_q21_error_statuses',
    'What do the HTTP error statuses 400, 429, 504, and 529 mean, and how many times does the SDK retry?',
    ['platform/errors'],
    'overloaded_error',
  ],
  [
    'ccdvf_q22_retry_after_spend_cap',
    'How do I tell a rate limit with retry-after from the monthly spend cap on a 429?',
    ['platform/rate-limits', 'platform/errors'],
    'retry-after',
  ],
  [
    'ccdvf_q23_server_side_fallback',
    'Does server-side fallback run after a rate limit or an overload, or only after a refusal?',
    ['platform/server-side-fallback'],
    'overload',
  ],
  [
    'ccdvf_q24_fallback_model_chain',
    'How does a fallback model chain in Claude Code react when the primary model is overloaded?',
    ['claude-code/model-config'],
    'fallback',
  ],
  [
    'ccdvf_q25_refusal_response',
    'What does a declined request with stop_reason refusal and status 200 look like, and how do I get an answer from another model?',
    ['platform/refusals-and-fallback'],
    'refusal',
  ],
  [
    'ccdvf_q26_refusal_symptoms',
    'How do I fix an empty response or a repeated refusal that no fallback retried?',
    ['platform/refusals-and-fallback-troubleshooting'],
    'refusal',
  ],
  [
    'ccdvf_q27_tool_result_instructions',
    'Why does Claude decline when my app puts its own instructions inside a tool_result?',
    ['platform/troubleshooting-tool-use'],
    'tool_result',
  ],
  [
    'ccdvf_q28_debug_your_config',
    'Which command shows what loaded into context when Claude Code ignores my configuration?',
    ['claude-code/debug-your-config'],
    '/context',
  ],
  [
    'ccdvf_q29_cloud_flag_push_first',
    'Why must I push my branch before claude --cloud starts a cloud session from my terminal?',
    ['claude-code/claude-code-on-the-web'],
    '--cloud',
  ],
  [
    'ccdvf_q30_choose_a_platform',
    'Which platform should I choose for terminal scripting, visual review, or work away from my computer?',
    ['claude-code/platforms'],
    'Desktop',
  ],
  [
    'ccdvf_q31_unattended_permission_mode',
    'Which permission mode denies every tool call that needs approval in an unattended run?',
    ['claude-code/permission-modes'],
    'dontAsk',
  ],
  [
    'ccdvf_q32_remote_control_local_process',
    'Does Remote Control keep working from my phone after the local claude process stops?',
    ['claude-code/remote-control'],
    'Remote Control',
  ],
  [
    'ccdvf_q33_cloud_session_setup',
    'What carries over from my setup to a cloud session, and what about my personal CLAUDE.md?',
    ['claude-code/cloud-environments'],
    'CLAUDE.md',
  ],
  [
    'ccdvf_q34_desktop_interactive_only',
    'Can the Desktop app use --print and --output-format, or is it interactive only?',
    ['claude-code/desktop'],
    'interactive only',
  ],
  [
    'ccdvf_q35_phone_client',
    'What can I start and monitor in the Claude app on my phone?',
    ['claude-code/mobile'],
    'phone',
  ],
  [
    'ccdvf_q36_branch_a_session',
    'How do I branch a session with --fork-session and leave the original intact?',
    ['claude-code/sessions'],
    '--fork-session',
  ],
  [
    'ccdvf_q37_rewind_shell_changes',
    'Does /rewind undo file changes that a Bash command made?',
    ['claude-code/checkpointing'],
    '/rewind',
  ],
  [
    'ccdvf_q38_start_first_session',
    'How do I start my first Claude Code session in a project folder?',
    ['claude-code/quickstart'],
    'claude',
  ],
  [
    'ccdvf_q39_compare_extensions',
    'When should I use a skill, a subagent, or a hook to extend Claude Code?',
    ['claude-code/features-overview'],
    'Hook',
  ],
  [
    'ccdvf_q40_plugin_or_standalone',
    'Do I need a plugin, or are standalone .claude/ files enough for one project?',
    ['claude-code/plugins-overview'],
    'standalone',
  ],
  [
    'ccdvf_q41_plugin_folder_layout',
    'Which file goes inside the .claude-plugin/ folder when I create a plugin?',
    ['claude-code/plugins-create'],
    'plugin.json',
  ],
  [
    'ccdvf_q42_plugin_root_variable',
    'Which path variable does a plugin hook use for its bundled script?',
    ['claude-code/plugins-components', 'claude-code/plugins-manifest-reference'],
    'CLAUDE_PLUGIN_ROOT',
  ],
  [
    'ccdvf_q43_plugin_manifest_fields',
    'Which plugin manifest field is the only required key in plugin.json?',
    ['claude-code/plugins-manifest-reference'],
    'name',
  ],
  [
    'ccdvf_q44_ship_plugin_update',
    'Why do users keep the old copy when I publish a plugin update without a new version?',
    ['claude-code/plugins-publish'],
    'version',
  ],
  [
    'ccdvf_q45_marketplace_file',
    'What does the marketplace.json file list when I create a marketplace?',
    ['claude-code/plugins-create-marketplace'],
    'marketplace.json',
  ],
  [
    'ccdvf_q46_plugin_install_scope',
    'Does project scope install a plugin for each collaborator, or must they run the install command?',
    ['claude-code/plugins-install'],
    'scope',
  ],
  [
    'ccdvf_q47_path_rule_loading',
    'When does a path-specific rule in .claude/rules/ load?',
    ['claude-code/memory'],
    'paths',
  ],
  [
    'ccdvf_q48_effective_claude_md',
    'What should I include in an effective CLAUDE.md, and what should I leave out?',
    ['claude-code/best-practices', 'claude-code/memory'],
    'CLAUDE.md',
  ],
  [
    'ccdvf_q49_context_window_startup',
    'What fills the context window before I type my first prompt?',
    ['claude-code/context-window'],
    'context window',
  ],
  [
    'ccdvf_q50_settings_precedence',
    'Which settings file wins when managed, local, project, and user settings differ?',
    ['claude-code/settings'],
    'settings',
  ],
  [
    'ccdvf_q51_deny_ask_allow',
    'In what order does Claude Code check deny, ask, and allow permission rules?',
    ['claude-code/permissions'],
    'deny',
  ],
  [
    'ccdvf_q52_hook_exit_code',
    'What does exit code 2 do in a PreToolUse hook compared with a PostToolUse hook?',
    ['claude-code/hooks'],
    'PreToolUse',
  ],
  [
    'ccdvf_q53_format_after_edit_hook',
    'How do I auto-format code after Claude edits a file with a hook?',
    ['claude-code/hooks-guide', 'claude-code/hooks', 'claude-code/plugins-components'],
    'PostToolUse',
  ],
  [
    'ccdvf_q54_skill_allowed_tools',
    'Does allowed-tools limit a skill, or only skip the approval question?',
    ['claude-code/skills'],
    'allowed-tools',
  ],
  [
    'ccdvf_q55_subagent_tool_inheritance',
    'Which tools does a custom subagent inherit when its file omits the tools field?',
    ['claude-code/sub-agents'],
    'tools',
  ],
  [
    'ccdvf_q28_programmatic_tool_calling',
    'When should Claude call many tools from one script with programmatic tool calling, so that only the summary enters the context?',
    ['platform/programmatic-tool-calling'],
    'script',
  ],
  [
    'ccdvf_q29_parallel_tool_calls',
    'When can Claude make several parallel tool calls at once, and where do all their tool_result blocks go?',
    ['platform/parallel-tool-use'],
    'parallel',
  ],
  [
    'ccdvf_q30_truncated_tool_reply',
    'Should a tool response use pagination, filtering, or truncation, and how does it steer agents to a smaller search?',
    ['anthropic-research/writing-tools-for-agents'],
    'pagination',
  ],
  [
    'ccdvf_q31_missing_tool_input',
    'What does Claude do when the user leaves out a required tool parameter?',
    ['platform/tool-use-overview'],
    'required',
  ],
  [
    'ccdvf_q32_who_controls_primitives',
    'Who controls each building block of an MCP server: tools, resources, and prompts?',
    ['mcp/server-concepts'],
    'resources',
  ],
  [
    'ccdvf_q33_server_logs_stderr',
    'Why should print never write logs to stdout when I build a STDIO-based MCP server?',
    ['mcp/build-server'],
    'stdout',
  ],
  [
    'ccdvf_q34_inspector_calls_tools',
    'How do I launch the MCP Inspector with npx to test and debug a server?',
    ['mcp/inspector'],
    'inspector',
  ],
  [
    'ccdvf_q35_stdio_stdout_rule',
    'What must a server not write to its stdout on the stdio transport?',
    ['mcp/stdio'],
    'stdout',
  ],
  [
    'ccdvf_q36_origin_header',
    'Which Origin header check must a Streamable HTTP server make on incoming connections?',
    ['mcp/streamable-http'],
    'Origin',
  ],
  [
    'ccdvf_q37_token_401_403',
    'When does an MCP server answer an access token with 401 Unauthorized, and when with 403 Forbidden?',
    ['mcp/authorization'],
    '403',
  ],
  [
    'ccdvf_q38_token_passthrough',
    'Why is token passthrough forbidden when an MCP server calls a downstream API?',
    ['mcp/security-best-practices'],
    'passthrough',
  ],
  [
    'ccdvf_q39_connector_toolset',
    'How do mcp_servers and mcp_toolset connect a remote server in the Messages API MCP connector?',
    ['platform/mcp-connector'],
    'mcp_toolset',
  ],
  [
    'ccdvf_q40_anthropic_provided_tools',
    'Which type string and execution side, server or client, does each Anthropic-provided tool such as bash or web search have?',
    ['platform/tool-reference'],
    'bash_20250124',
  ],
  [
    'ccdvf_q41_api_skill_container',
    'How do I list a Skill in container.skills with the code execution tool?',
    ['platform/agent-skills-overview'],
    'container.skills',
  ],
  [
    'ccdvf_q42_forced_tool_choice',
    'Which models return a 400 error for forced tool use with tool_choice?',
    ['platform/define-tools'],
    'tool_choice',
  ],
  [
    'ccdvf_q43_all_tools_deferred',
    'Why does the tool search tool return a 400 error when all tools set defer_loading?',
    ['platform/tool-search-tool'],
    'defer_loading',
  ],
  [
    'ccdvf_q44_claude_code_mcp_scope',
    'How does environment variable expansion work for an MCP server in .mcp.json?',
    ['claude-code/mcp'],
    'expansion',
  ],
  [
    'ccdvf_q45_sdk_mcp_servers',
    'How do I pass an MCP server to the Agent SDK in the mcpServers option of query()?',
    ['agent-sdk/mcp'],
    'mcpServers',
  ],
  [
    'ccdvf_q46_claude_code_builtin_tools',
    'On which systems does Claude Code leave the built-in Glob and Grep tools out by default?',
    ['claude-code/tools-reference'],
    'Glob',
  ],
  [
    'ccdvf_q47_mcp_tool_execution_error',
    'How does an MCP server report a tool execution error with isError instead of a protocol error?',
    ['mcp/spec-server-tools'],
    'isError',
  ],
  [
    'ccdvf_q48_mcp_layers',
    'What do the data layer and the transport layer do in the MCP architecture?',
    ['mcp/architecture-overview'],
    'transport',
  ],
  [
    'ccdvf_q49_when_structured_outputs',
    'When should I use structured outputs instead of strict tool use?',
    ['platform/structured-outputs'],
    'structured outputs',
  ],
  [
    'ccdvf_q50_numeric_schema_bounds',
    'Which numerical constraints such as minimum and maximum are unsupported in a JSON Schema?',
    ['platform/structured-outputs-schema-rules'],
    'minimum',
  ],
  [
    'ccdvf_q51_manual_skill',
    'What does disable-model-invocation change about who invokes a skill in Claude Code?',
    ['claude-code/skills'],
    'disable-model-invocation',
  ],
  [
    'ccdvf_q52_mcp_or_skill',
    'MCP vs Skill in Claude Code: which one connects external services, and which one adds knowledge?',
    ['claude-code/features-overview'],
    'external',
  ],
  [
    'ccdvf_t4_q1_clear_instructions',
    'How specific should prompt instructions be, and how do I test them on a colleague?',
    ['platform/prompt-engineering-be-clear', 'platform/claude-prompting-best-practices'],
    'colleague',
  ],
  [
    'ccdvf_t4_q2_xml_tags',
    'Why wrap instructions, context, and examples in separate XML tags?',
    ['platform/prompt-engineering-xml-tags', 'platform/claude-prompting-best-practices'],
    'XML',
  ],
  [
    'ccdvf_t4_q3_review_rules_files',
    'Which rules belong in REVIEW.md and which in CLAUDE.md for Code Review?',
    ['claude-code/code-review-customize'],
    'REVIEW.md',
  ],
  [
    'ccdvf_t4_q4_number_of_examples',
    'How many few-shot examples give the best results, and how should they vary?',
    ['platform/multishot-prompting', 'platform/claude-prompting-best-practices'],
    'few-shot',
  ],
  [
    'ccdvf_t4_q5_admit_uncertainty',
    'How do I let Claude admit uncertainty, so that it does not give false information?',
    ['platform/reduce-hallucinations'],
    'uncertainty',
  ],
  [
    'ccdvf_t4_q6_json_and_strict_tool',
    'Can JSON outputs with output_config.format and strict tool use work in the same request?',
    ['platform/structured-outputs'],
    'output_config.format',
  ],
  [
    'ccdvf_t4_q7_forced_tool_error',
    'Which models return an error when tool_choice forces a tool call with any or a named tool?',
    ['platform/define-tools'],
    'tool_choice',
  ],
  [
    'ccdvf_t4_q8_prompt_chaining',
    'When is prompt chaining with a self-correction review step still useful?',
    ['platform/chain-prompts', 'platform/claude-prompting-best-practices'],
    'self-correction',
  ],
  [
    'ccdvf_t4_q9_schema_keywords_400',
    'Which JSON Schema keywords such as minimum, maximum, and oneOf return a 400 error in structured outputs?',
    ['platform/structured-outputs-schema-rules'],
    'oneOf',
  ],
  [
    'ccdvf_t4_q10_replace_prefill',
    'How do I replace a prefilled response and strip an occasional preamble?',
    ['platform/claude-prompting-best-practices', 'platform/working-with-messages'],
    'preamble',
  ],
  [
    'ccdvf_t4_q11_enum_capitalization',
    'Can an enum value come back with different capitalization on Claude 5.5 and earlier models?',
    ['platform/structured-outputs-earlier-models'],
    'capitalization',
  ],
  [
    'ccdvf_t4_q12_sdk_schema_helpers',
    'How do SDK helpers transform a schema that has unsupported constraints?',
    ['platform/structured-outputs-sdk-helpers'],
    'constraints',
  ],
  [
    'ccdvf_t4_q13_unparseable_tool_input',
    'How do I return unparseable tool input to Claude when fine-grained tool streaming gives invalid JSON?',
    ['platform/fine-grained-tool-streaming'],
    'is_error',
  ],
  [
    'ccdvf_t4_q14_schema_enforcement_failed',
    'Should my code discard the reply and send the same request again at schema_enforcement_failed?',
    ['platform/structured-outputs-troubleshooting', 'platform/handling-stop-reasons'],
    'schema_enforcement_failed',
  ],
  [
    'ccdvf_t4_q15_citation_per_value',
    'How do I get a citation for each extracted value with one line per field?',
    ['platform/citations'],
    'citation',
  ],
  [
    'ccdvf_t5_q01_cache_breakpoint_prefix',
    'Which part of a request does prompt caching reuse up to a cache_control breakpoint, and how long does a cache entry last?',
    ['platform/prompt-caching-overview'],
    'cache_control',
  ],
  [
    'ccdvf_t5_q02_empty_search_result',
    'What should a search tool return when no search results are found, and which fields does a search_result block need?',
    ['platform/search-results'],
    'No results found',
  ],
  [
    'ccdvf_t5_q03_real_time_data_tool',
    'When should a customer support agent call a tool for real-time data instead of using RAG?',
    ['platform/customer-support-chat'],
    'real-time',
  ],
  [
    'ccdvf_t5_q04_rag_definition',
    'What does retrieval augmented generation (RAG) mean in the glossary?',
    ['platform/glossary'],
    'retrieval',
  ],
  [
    'ccdvf_t5_q05_small_knowledge_base',
    'Can a knowledge base smaller than 200,000 tokens go into the prompt without contextual retrieval?',
    ['anthropic-research/contextual-retrieval'],
    '200,000 tokens',
  ],
  [
    'ccdvf_t5_q06_compaction_instructions',
    'What happens to the default summarization prompt when I send my own instructions with compaction on demand?',
    ['platform/compaction-on-demand'],
    'instructions',
  ],
  [
    'ccdvf_t5_q07_what_fills_the_window',
    'What counts toward the context window, and what error comes back when the prompt is too long?',
    ['platform/context-windows'],
    'context window',
  ],
  [
    'ccdvf_t5_q08_clear_old_tool_results',
    'How does context editing clear old tool results, and how do I exclude a tool with exclude_tools?',
    ['platform/context-editing'],
    'exclude_tools',
  ],
  [
    'ccdvf_t5_q09_match_context_pressure',
    'Which approach fits when tool definitions or old tool_result blocks fill the context: tool search, prompt caching, or context editing?',
    ['platform/manage-tool-context'],
    'tool search',
  ],
  [
    'ccdvf_t5_q10_allow_i_dont_know',
    'How do I reduce hallucinations by letting Claude say that it does not know and by using only the provided documents?',
    ['platform/reduce-hallucinations'],
    'general knowledge',
  ],
  [
    'ccdvf_t5_q11_citations_on_every_document',
    'Do citations have to be enabled on every document in a request, and do they work with structured outputs?',
    ['platform/citations'],
    'citations',
  ],
  [
    'ccdvf_t5_q12_schema_rejected',
    'Why does structured outputs return a 400 error for my schema, and which unsupported features do I remove?',
    ['platform/structured-outputs-troubleshooting'],
    'unsupported',
  ],
  [
    'ccdvf_t5_q13_documents_above_question',
    'Should long documents go at the top of the prompt, above the query?',
    ['platform/claude-prompting-best-practices', 'platform/chain-prompts'],
    'top of your prompt',
  ],
  [
    'ccdvf_t5_q14_edited_history_400',
    'Why does a request fail with a 400 error after my code changes earlier turns that hold preserved thinking blocks?',
    ['platform/preserved-thinking-prefix-checks'],
    'prefix',
  ],
  [
    'ccdvf_t5_q15_context_rot',
    'What is context rot, and why does effective context engineering call attention a limited budget?',
    ['anthropic-articles/effective-context-engineering'],
    'context rot',
  ],
  [
    'ccdvf_t5_q16_two_failed_corrections',
    'What should I do in Claude Code after two failed corrections of the same mistake?',
    ['claude-code/best-practices'],
    '/clear',
  ],
  [
    'ccdvf_t5_q17_what_survives_compact',
    'Which instructions survive compaction in Claude Code: the project-root CLAUDE.md or rules with paths?',
    ['claude-code/context-window'],
    'CLAUDE.md',
  ],
  [
    'ccdvf_t5_q18_subagent_or_main',
    'When should I use the main conversation instead of a Claude Code subagent?',
    ['claude-code/sub-agents'],
    'main conversation',
  ],
  [
    'ccdvf_t5_q19_write_tool_definition',
    'What goes into a tool definition: the name, the description, and the input_schema?',
    ['platform/define-tools'],
    'input_schema',
  ],
  [
    'ccdvf_t5_q20_mcp_tool_search',
    'How does MCP tool search in Claude Code keep tool definitions out of the context window?',
    ['claude-code/mcp', 'agent-sdk/mcp'],
    'tool search',
  ],
  [
    'ccdvf_t5_q21_sdk_mcp_tool_search',
    'How do I turn on MCP tool search for MCP servers in the Agent SDK?',
    ['agent-sdk/mcp', 'claude-code/mcp'],
    'tool search',
  ],
  [
    'ccdvf_t5_q22_subagents_inherit',
    'What do subagents inherit from the parent in the Agent SDK, and what do they not see?',
    ['agent-sdk/subagents'],
    'inherit',
  ],
  [
    'ccdvf_t5_q23_explore_codebase',
    'How do I use common workflows in Claude Code to understand a new codebase?',
    ['claude-code/common-workflows'],
    'codebase',
  ],
  [
    'ccdvf_t5_q24_migration_append_only',
    'Which migration considerations for prompts say to pass thinking blocks back unchanged and keep history append-only?',
    ['platform/chain-prompts', 'platform/claude-prompting-best-practices'],
    'append-only',
  ],
  [
    'ccdvf_t5_q25_compaction_kinds',
    'How do compaction on demand and compaction at a token threshold differ?',
    ['platform/compaction', 'platform/compaction-on-demand'],
    'threshold',
  ],
  [
    'ccdvf_t6_q01_fixed_path_or_agent',
    'Should my code keep a fixed path when the steps are known and a mistake is costly, or should an agent choose the path?',
    ['anthropic-research/building-effective-agents'],
    'fixed',
  ],
  [
    'ccdvf_t6_q02_who_holds_the_plan',
    'Who decides what runs next with subagents, and who with a dynamic workflow script?',
    ['claude-code/workflows'],
    'script',
  ],
  [
    'ccdvf_t6_q03_per_user_audit_trail',
    'Which Agent SDK telemetry events give a per-user audit trail of allowed and denied tool calls?',
    ['agent-sdk/observability'],
    'tool_decision',
  ],
  [
    'ccdvf_t6_q04_session_history_kept',
    'How long is session history kept in Managed Agents, and how do I copy the events to my own logs before I delete a session?',
    ['platform/managed-agents-secure-deployment-monitoring'],
    'session history',
  ],
  [
    'ccdvf_t6_q05_multiagent_patterns',
    'Which multiagent patterns work well: parallelization, specialization, or escalation?',
    ['platform/managed-agents-multiagent-orchestration'],
    'escalation',
  ],
  [
    'ccdvf_t6_q06_shared_session_store',
    'How does a SessionStore adapter mirror transcripts so that another host can resume the session?',
    ['agent-sdk/session-storage'],
    'SessionStore',
  ],
  [
    'ccdvf_t6_q07_retention_by_feature',
    'Which API features need data retention and are not eligible for zero data retention?',
    ['platform/api-and-data-retention'],
    'retention',
  ],
  [
    'ccdvf_t6_q08_own_loop_or_managed',
    'Should I build custom agent loops with the Messages API or use the managed harness for long-running tasks?',
    ['platform/managed-agents-overview'],
    'harness',
  ],
  [
    'ccdvf_t6_q09_hosted_process_state',
    'What local state does a hosted Agent SDK process lose when its container restarts?',
    ['agent-sdk/hosting'],
    'restart',
  ],
  [
    'ccdvf_t6_q10_moves_to_your_client',
    'Which features, such as hooks and max_turns, move to my client in a migration to Managed Agents?',
    ['platform/managed-agents-migration'],
    'max_turns',
  ],
  [
    'ccdvf_t6_q11_own_sandbox_history',
    'With a self-hosted sandbox, do the conversation history and tool results still go to Anthropic?',
    ['platform/managed-agents-choosing-an-environment'],
    'conversation history',
  ],
  [
    'ccdvf_t6_q12_credentials_outside',
    'How do I keep credentials outside the security boundary of an agent that I host?',
    ['agent-sdk/secure-deployment'],
    'boundary',
  ],
  [
    'ccdvf_t6_q13_forked_subagent',
    'Does a forked subagent in the SDK inherit the parent conversation?',
    ['agent-sdk/subagents', 'claude-code/sub-agents'],
    'fork',
  ],
  [
    'ccdvf_t6_q14_multi_agent_fit',
    'Which tasks are a good fit for a multi-agent research system, and which have too many dependencies between agents?',
    ['anthropic-research/multi-agent-research-system'],
    'dependencies',
  ],
  [
    'ccdvf_t6_q15_hook_after_tool',
    'Which hook runs after a tool call, so that I can log its result?',
    ['agent-sdk/hooks'],
    'PostToolUse',
  ],
  [
    'ccdvf_t6_q16_phases_share_context',
    'Should planning, implementation, and testing that share context stay in the main conversation or go to subagents?',
    ['claude-code/sub-agents'],
    'main conversation',
  ],
  [
    'ccdvf_t6_q17_condensed_summary',
    'How do sub-agent architectures return a condensed summary to the lead agent?',
    ['anthropic-articles/effective-context-engineering'],
    'summary',
  ],
  [
    'ccdvf_t6_q18_resume_on_another_host',
    'How do I resume an SDK session file across hosts?',
    ['agent-sdk/sessions', 'agent-sdk/session-storage'],
    'resume',
  ],
  [
    'ccdvf_t6_q19_mcp_tool_search',
    'How does MCP tool search keep tool definitions out of context until Claude needs them?',
    ['claude-code/mcp'],
    'tool search',
  ],
  [
    'ccdvf_t6_q20_skill_in_subagent',
    'How do I run a skill in a subagent with context: fork?',
    ['claude-code/skills'],
    'context: fork',
  ],
  [
    'ccdvf_t7_q01_tool_runner_or_manual_loop',
    'When should I write the manual loop instead of using the tool runner, for example for human-in-the-loop approval?',
    ['platform/tool-runner'],
    'manual loop',
  ],
  [
    'ccdvf_t7_q02_setting_sources_default',
    'Which settings, hooks included, does query() load when I omit settingSources, and what does an empty array do?',
    ['agent-sdk/claude-code-features'],
    'settingSources',
  ],
  [
    'ccdvf_t7_q03_default_system_prompt',
    'Which system prompt does the Agent SDK use when I do not set systemPrompt?',
    ['agent-sdk/modifying-system-prompts'],
    'minimal',
  ],
  [
    'ccdvf_t7_q04_memory_tool_directory',
    'How does the memory tool store files in a memory directory and read them back in later conversations?',
    ['platform/memory-tool'],
    '/memories',
  ],
  [
    'ccdvf_t7_q05_declares_victory_early',
    'Why does a long-running agent declare victory on the project too early, and how does a feature list help?',
    ['anthropic-research/effective-harnesses-for-long-running-agents'],
    'feature list',
  ],
  [
    'ccdvf_t7_q06_session_viewer_tool_failures',
    'Where does the session viewer show the tool failures that explain unexpected agent behavior?',
    ['platform/managed-agents-session-observability'],
    'tool failures',
  ],
  [
    'ccdvf_t7_q07_memory_store_per_user',
    'Does a Managed Agents session start with a fresh context, and should each user get one memory store?',
    ['platform/managed-agents-memory'],
    'memory store',
  ],
  [
    'ccdvf_t7_q08_can_use_tool_response',
    'How does a canUseTool callback answer a tool approval request with allow or deny?',
    ['agent-sdk/user-input'],
    'canUseTool',
  ],
  [
    'ccdvf_t7_q09_stop_hook_input',
    'What does the stop_hook_active field tell a Stop hook, and what is the 8-consecutive-continuation cap?',
    ['claude-code/hooks', 'claude-code/hooks-guide'],
    'stop_hook_active',
  ],
  [
    'ccdvf_t7_q10_allowed_tools_bypass',
    'Do deny rules still count in bypassPermissions mode, and does allowed_tools limit which tools exist?',
    ['agent-sdk/permissions'],
    'bypassPermissions',
  ],
  [
    'ccdvf_t7_q11_subagent_inherits',
    'What does an Agent SDK subagent inherit, and does it see the full conversation history of its parent?',
    ['agent-sdk/subagents'],
    'subagent',
  ],
  [
    'ccdvf_t7_q12_stop_hook_runs_forever',
    'How do I fix a Stop hook that keeps Claude working and blocks eight times in a row?',
    ['claude-code/hooks-guide', 'claude-code/hooks'],
    'eight times',
  ],
  [
    'ccdvf_t7_q13_callback_fails',
    'What happens to the tool call when a PreToolUse callback throws or returns nothing and onFailure is not set?',
    ['agent-sdk/hooks'],
    'onFailure',
  ],
  [
    'ccdvf_t7_q14_structured_note_taking',
    'What is structured note-taking, and how does it help next to compaction and sub-agent architectures?',
    ['anthropic-articles/effective-context-engineering'],
    'note-taking',
  ],
  [
    'ccdvf_t7_q15_production_tracing',
    'How did full production tracing show why research agents were not finding obvious information?',
    ['anthropic-research/multi-agent-research-system'],
    'tracing',
  ],
  [
    'ccdvf_t7_q16_auto_memory',
    'What is the difference between CLAUDE.md files and auto memory across Claude Code sessions?',
    ['claude-code/memory'],
    'auto memory',
  ],
  [
    'ccdvf_t7_q17_fork_session',
    'How do I resume a session by ID, or fork it to explore alternatives and keep the original unchanged?',
    ['agent-sdk/sessions'],
    'fork',
  ],
  [
    'ccdvf_t7_q18_clear_after_corrections',
    'Should I run /clear after two failed corrections and write a better prompt?',
    ['claude-code/best-practices'],
    '/clear',
  ],
  [
    'ccdvf_t7_q19_resume_previous_conversations',
    'How do I resume previous conversations or run parallel sessions with worktrees in common workflows?',
    ['claude-code/common-workflows'],
    'resume',
  ],
  [
    'ccdvf_t7_q20_custom_subagent_file',
    'Which frontmatter fields does a custom subagent file need, and where do I save it?',
    ['claude-code/sub-agents'],
    'frontmatter',
  ],
  [
    'ccdvf_t7_q21_skill_context_fork',
    'What does context: fork do when a skill runs in a subagent?',
    ['claude-code/skills'],
    'context: fork',
  ],
  // Topic 8: ccdvf-test-and-debug (#248)
  [
    'ccdvf_t8_q01_success_criteria',
    'What makes good success criteria measurable, and why check them on a held-out test set?',
    ['platform/develop-tests'],
    'held-out',
  ],
  [
    'ccdvf_t8_q02_calibrated_judge',
    'How is an LLM-as-judge calibrated against human experts, and when may it return Unknown?',
    ['anthropic-research/demystifying-evals-for-ai-agents'],
    'calibrated',
  ],
  [
    'ccdvf_t8_q03_recall_and_noise',
    'What do recall for known bugs and noise on healthy pull requests say about a review?',
    ['claude-code/eval-builder'],
    'recall',
  ],
  [
    'ccdvf_t8_q04_eval_size',
    'How many questions does an eval need to detect a small difference between two models?',
    ['anthropic-research/statistical-approach-to-model-evals'],
    'power analysis',
  ],
  [
    'ccdvf_t8_q05_forbidden_tool_call',
    'How does a tool_used grader assert that a forbidden tool was never called?',
    ['claude-code/plugin-evals'],
    'tool_used',
  ],
  [
    'ccdvf_t8_q06_output_consistency',
    'How do I increase output consistency when the output format changes between replies?',
    ['platform/increase-consistency'],
    'consistency',
  ],
  [
    'ccdvf_t8_q07_before_prompting',
    'What do I need before prompt engineering, and is every failing eval solved by a new prompt?',
    ['platform/prompt-engineering-overview'],
    'first draft prompt',
  ],
  [
    'ccdvf_t8_q08_own_workload',
    'How do I baseline model tiers on tasks from production logs and run the winner in shadow?',
    ['platform/optimizing-for-cost-and-intelligence'],
    'shadow',
  ],
  [
    'ccdvf_t8_q09_model_retirement',
    'When should I test a replacement model before the retirement date of a deprecated model?',
    ['platform/model-deprecations'],
    'retirement date',
  ],
  [
    'ccdvf_t8_q10_sampling_parameters',
    'What happens when a request sends temperature, top_p or top_k in API version 2026-10-21?',
    ['platform/api-migration-2026-10-21'],
    'top_k',
  ],
  [
    'ccdvf_t8_q11_single_judge_call',
    'Did a single LLM call with one rubric or several judges match human judgements best?',
    ['anthropic-research/multi-agent-research-system'],
    'judgements',
  ],
  [
    'ccdvf_t8_q12_context_rot',
    'Why do accuracy and recall degrade as the token count in the context window grows?',
    ['platform/context-windows'],
    'context rot',
  ],
  [
    'ccdvf_t8_q13_suggest_or_act',
    'Why does Claude only suggest some changes when I want it to act and change the function?',
    ['platform/claude-prompting-best-practices'],
    'suggest',
  ],
  [
    'ccdvf_t8_q14_debug_session',
    'How do I debug a session with unexpected agent behavior and review its tool failures?',
    ['platform/managed-agents-session-observability'],
    'tool failures',
  ],
  [
    'ccdvf_t8_q15_agent_traces',
    'Which span do agent traces hold for each model request and tool call?',
    ['agent-sdk/observability'],
    'span',
  ],
  [
    'ccdvf_t8_q16_temperature_zero',
    'Do identical inputs give identical outputs across API calls with temperature set to 0?',
    ['platform/glossary'],
    'non-determinism',
  ],
  // Topic 9: ccdvf-production (#249)
  [
    'ccdvf_t9_prompt_caching_breakpoints',
    'Where do I place cache_control breakpoints for prompt caching, and how far back does the lookback window go?',
    ['platform/prompt-caching-overview'],
    'cache_control',
  ],
  [
    'ccdvf_t9_cache_tool_definitions',
    'Where does the cache_control breakpoint go in a tools array, and what does changing the tool definitions invalidate?',
    ['platform/tool-use-with-prompt-caching'],
    'tools',
  ],
  [
    'ccdvf_t9_compare_models_on_cases',
    'How do I measure cost and intelligence on my own evaluation cases before I move to another model?',
    ['platform/optimizing-for-cost-and-intelligence'],
    'evaluation',
  ],
  [
    'ccdvf_t9_message_batches_window',
    'When do Message Batches expire, and in what order do the batch results come back by custom_id?',
    ['platform/batch-processing'],
    'custom_id',
  ],
  [
    'ccdvf_t9_structured_outputs_format',
    'How do structured outputs with output_config.format differ from strict tool use?',
    ['platform/structured-outputs'],
    'output_config.format',
  ],
  [
    'ccdvf_t9_data_retention_features',
    'Which API features are not eligible for zero data retention because they store data?',
    ['platform/api-and-data-retention'],
    'retention',
  ],
  [
    'ccdvf_t9_mid_conversation_system',
    'How do I add an operator instruction mid-conversation with a role system message?',
    ['platform/mid-conversation-system-messages'],
    'system',
  ],
  [
    'ccdvf_t9_app_system_prompt_updates',
    'Do the system prompt updates for claude.ai and the mobile apps apply to the Claude API?',
    ['platform/system-prompts-release-notes'],
    'API',
  ],
  [
    'ccdvf_t9_cloud_session_setup',
    'What carries over from my setup to a cloud session that starts from a fresh clone of the repository?',
    ['claude-code/cloud-environments'],
    'clone',
  ],
  [
    'ccdvf_t9_sdk_default_system_prompt',
    'Which system prompt does the Agent SDK use by default, and how do I select the claude_code preset?',
    ['agent-sdk/modifying-system-prompts'],
    'claude_code',
  ],
  [
    'ccdvf_t9_headless_output_formats',
    'How do I run claude -p and choose between the text, json and stream-json output formats?',
    ['claude-code/headless'],
    'stream-json',
  ],
  [
    'ccdvf_t9_settings_precedence',
    'What is the settings precedence between managed, command line, local, project and user settings?',
    ['claude-code/settings'],
    'precedence',
  ],
  [
    'ccdvf_t9_claude_md_locations',
    'Where do CLAUDE.md files live for the project, the user and the organization, and does Claude Code read AGENTS.md?',
    ['claude-code/memory'],
    'CLAUDE.md',
  ],
  [
    'ccdvf_t9_project_mcp_servers',
    'How does Claude Code approve project-scoped MCP servers from .mcp.json?',
    ['claude-code/mcp'],
    '.mcp.json',
  ],
  [
    'ccdvf_t9_github_actions_secret',
    'How do I set up Claude Code GitHub Actions with the ANTHROPIC_API_KEY repository secret?',
    ['claude-code/github-actions'],
    'ANTHROPIC_API_KEY',
  ],
  [
    'ccdvf_t9_allow_rules_untrusted_folder',
    'Do committed permissions.allow rules apply in a folder that was never trusted, and do deny rules still hold?',
    ['claude-code/permissions'],
    'permissions.allow',
  ],
  [
    'ccdvf_t9_run_claude_from_script',
    'How do best practices suggest that I run Claude from a script with non-interactive mode?',
    ['claude-code/best-practices'],
    'script',
  ],
  [
    'ccdvf_t9_model_id_snapshot',
    'Is a dateless model ID a fixed snapshot or an alias that moves to a newer version?',
    ['platform/model-ids-and-versions'],
    'snapshot',
  ],
  [
    'ccdvf_t9_retired_model_requests',
    'What happens to requests when a deprecated model reaches its retirement date?',
    ['platform/model-deprecations'],
    'retire',
  ],
  [
    'ccdvf_t9_agent_config_versions',
    'Does updating a managed agent create a new version of its system prompt configuration?',
    ['platform/managed-agents-agent-setup'],
    'version',
  ],
  [
    'ccdvf_t9_session_pins_agent_version',
    'How do I pin a session to a specific agent version instead of the latest?',
    ['platform/managed-agents-sessions'],
    'version',
  ],
  [
    'ccdvf_t9_plugin_dependency_range',
    'How do I constrain a plugin dependency to a version range in plugin.json?',
    ['claude-code/plugins-dependencies'],
    'dependencies',
  ],
  [
    'ccdvf_t10_q01_thinking_types_by_model',
    'Which models return a 400 error for thinking type enabled with budget_tokens or for disabled?',
    ['platform/thinking-configuration'],
    '400',
  ],
  [
    'ccdvf_t10_q02_empty_answer_after_thinking',
    'Why does the response stop before the answer is done when thinking uses all of max_tokens?',
    ['platform/thinking-troubleshooting'],
    'max_tokens',
  ],
  [
    'ccdvf_t10_q03_effort_levels_default',
    'Which effort levels exist from low to max, and is effort a strict token budget or a signal?',
    ['platform/effort'],
    'xhigh',
  ],
  [
    'ccdvf_t10_q04_thinking_block_before_answer',
    'What is a thinking block, and how do I return it unchanged with a tool result?',
    ['platform/thinking'],
    'thinking',
  ],
  [
    'ccdvf_t10_q05_compare_effort_runs',
    'How do thinking_tokens change when I loop over the effort levels with the same question?',
    ['platform/thinking-comparing-effort-levels'],
    'thinking_tokens',
  ],
  [
    'ccdvf_t10_q06_adaptive_skips_easy',
    'When does adaptive thinking skip the thinking block on an easy request?',
    ['platform/thinking-adaptive'],
    'adaptive',
  ],
  [
    'ccdvf_t10_q07_thinking_billed_as_output',
    'Does thinking from the current request count toward max_tokens and the context window, and is it billed as output?',
    ['platform/thinking-context-and-caching'],
    'output',
  ],
  [
    'ccdvf_t10_q08_model_selection_matrix',
    'Which model should I start with, efficiency-first or capability-first?',
    ['platform/choosing-a-model'],
    'Haiku',
  ],
  [
    'ccdvf_t10_q09_models_comparative_latency',
    'How do the latest models compare on comparative latency, price, context window, and retirement date?',
    ['platform/models-overview'],
    'latency',
  ],
  [
    'ccdvf_t10_q10_time_to_first_token',
    'What is the difference between baseline latency and time to first token (TTFT)?',
    ['platform/reduce-latency', 'platform/glossary'],
    'TTFT',
  ],
  [
    'ccdvf_t10_q11_price_per_token_type',
    'What are the prices per MTok for base input, cache writes, cache hits, and output tokens, and the batch discount?',
    ['platform/pricing'],
    'cache',
  ],
  [
    'ccdvf_t10_q12_cost_by_token_type',
    'How do I group a usage and cost report by model, cost type, and token type?',
    ['platform/usage-cost-analytics-api'],
    'token_type',
  ],
  [
    'ccdvf_t10_q13_task_budget_advisory',
    'Is a task budget a hard cap or an advisory hint across the full agentic loop?',
    ['platform/task-budgets'],
    'advisory',
  ],
  [
    'ccdvf_t10_q14_session_dollar_cap',
    'How does a Managed Agents session budget stop at a hard dollar cap with budget_reached?',
    ['platform/managed-agents-budgets'],
    'budget_reached',
  ],
  [
    'ccdvf_t10_q15_glossary_tokens',
    'How does the glossary define tokens, temperature, and latency?',
    ['platform/glossary'],
    'tokens',
  ],
  [
    'ccdvf_t10_q16_cache_ttl_choice',
    'When does the 1-hour cache duration pay off compared with the 5-minute cache?',
    ['platform/prompt-caching-overview', 'platform/pricing'],
    '1-hour',
  ],
  [
    'ccdvf_t10_q17_covered_models_retention',
    'Which Covered Models require 30-day data retention instead of zero data retention?',
    ['platform/api-and-data-retention'],
    '30-day',
  ],
  [
    'ccdvf_t10_q18_api_version_sampling',
    'What happens to temperature, top_p, and top_k in API version 2026-10-21?',
    ['platform/api-migration-2026-10-21', 'platform/thinking-configuration'],
    'temperature',
  ],
  [
    'ccdvf_t10_q19_measure_own_test_set',
    'How do I define measurable success criteria and build an evaluation before I choose a model?',
    ['platform/develop-tests'],
    'success criteria',
  ],
  [
    'ccdvf_t10_q20_cost_per_task',
    'How do I compare models on cost per task, with failed runs included?',
    ['platform/optimizing-for-cost-and-intelligence'],
    'cost per task',
  ],
  // Topic 11: ccdvf-security (#251)
  [
    'ccdvf_t11_q01_untrusted_tool_result',
    'How do I hand untrusted content such as an inbound email to Claude as a JSON-encoded tool_result?',
    ['platform/mitigate-jailbreaks'],
    'tool_result',
  ],
  [
    'ccdvf_t11_q02_reader_split_from_actor',
    'Which three designs let a managed agent read untrusted input and still act with powerful tools?',
    ['platform/managed-agents-secure-deployment'],
    'untrusted',
  ],
  [
    'ccdvf_t11_q03_sandbox_boundaries',
    'What can go wrong when hidden instructions steer a managed agent, and what can the sandbox not stop?',
    ['platform/managed-agents-secure-deployment-risks'],
    'sandbox',
  ],
  [
    'ccdvf_t11_q04_web_fetch_exfiltration',
    'How do I limit data exfiltration through the web fetch tool with allowed_domains and URL validation?',
    ['platform/web-fetch-tool'],
    'allowed_domains',
  ],
  [
    'ccdvf_t11_q05_wrap_user_text_in_json',
    'Why wrap user text in JSON when the system prompt of Claude Sonnet 5.6 has confidential information?',
    ['platform/prompting-claude-sonnet-5-6'],
    'JSON',
  ],
  [
    'ccdvf_t11_q06_screen_output_for_leaks',
    'Should I reduce prompt leak with output screening before leak-resistant prompt engineering?',
    ['platform/reduce-prompt-leak'],
    'leak',
  ],
  [
    'ccdvf_t11_q07_bash_sandbox_coverage',
    'Which commands does Bash sandboxing cover, and do file tools, hooks and MCP servers run outside the sandbox?',
    ['claude-code/sandboxing'],
    'sandbox',
  ],
  [
    'ccdvf_t11_q08_isolate_unattended_run',
    'Which sandbox environment isolates an unattended Claude Code session: a dev container or a virtual machine?',
    ['claude-code/sandbox-environments'],
    'container',
  ],
  [
    'ccdvf_t11_q09_bash_allowlist',
    'Why should the bash tool validate commands with an allowlist rather than a blocklist?',
    ['platform/bash-tool'],
    'allowlist',
  ],
  [
    'ccdvf_t11_q10_usage_by_key',
    'How do I filter the usage report by api_key_ids and workspace_ids?',
    ['platform/usage-cost-api'],
    'api_key_ids',
  ],
  [
    'ccdvf_t11_q11_compromised_key',
    'What should I do first if I suspect that my API key has been compromised?',
    ['help-center/compromised-api-key', 'help-center/api-key-best-practices'],
    'revok',
  ],
  [
    'ccdvf_t11_q12_env_file_and_separate_keys',
    'Why add .env to .gitignore and use separate API keys for development, testing and production?',
    ['help-center/api-key-best-practices'],
    '.gitignore',
  ],
  [
    'ccdvf_t11_q13_browser_app_back_end',
    'Should a browser-based application call the Claude API from its own back end?',
    ['platform/authentication', 'platform/typescript-sdk'],
    'back end',
  ],
  [
    'ccdvf_t11_q14_disable_or_delete_key',
    'What is the difference between Disable and Delete for a leaked Developer API key?',
    ['platform/api-keys'],
    'Disable',
  ],
  [
    'ccdvf_t11_q15_admin_key_scope',
    'Can an Admin API key call Claude, or does it only manage an organization?',
    ['platform/admin-api-keys', 'platform/authentication'],
    'Admin API key',
  ],
  [
    'ccdvf_t11_q16_workspace_isolation',
    'Which resources, such as files, message batches and skills, are isolated in one workspace?',
    ['platform/workspaces'],
    'workspace',
  ],
  [
    'ccdvf_t11_q17_dangerously_allow_browser',
    'What does dangerouslyAllowBrowser do in the TypeScript SDK, even for an internal tool?',
    ['platform/typescript-sdk'],
    'dangerouslyAllowBrowser',
  ],
  [
    'ccdvf_t11_q18_full_key_shown_once',
    'How many times does the Console show the full key after I click Create key?',
    ['platform/get-api-key'],
    'only once',
  ],
  [
    'ccdvf_t11_q19_bash_rule_limits',
    'Is a Bash deny rule such as Bash(rm *) a security boundary around the program?',
    ['claude-code/permissions'],
    'security boundary',
  ],
  [
    'ccdvf_t11_q20_hook_failure',
    'What happens when a PreToolUse hook fails or times out, and what does onFailure block change?',
    ['claude-code/hooks'],
    'onFailure',
  ],
  [
    'ccdvf_t11_q21_credential_proxy',
    'How does a proxy outside the agent inject a credential that the agent never sees?',
    ['agent-sdk/secure-deployment'],
    'proxy',
  ],
  [
    'ccdvf_t11_q22_attack_test_cases',
    'Which success criteria and evaluations test an app with edge cases before launch?',
    ['platform/develop-tests'],
    'success criteria',
  ],
  [
    'ccdvf_t11_q23_operator_authority',
    'Why must untrusted content stay out of a mid-conversation system message with operator authority?',
    ['platform/mid-conversation-system-messages'],
    'operator',
  ],
] as const;

const MOCK_SPLITS = {
  'ccdvf-mock-1': [12, 14, 6, 7, 8, 10, 6, 7],
  'ccdvf-mock-2': [12, 14, 5, 7, 9, 11, 5, 7],
} as const;

const readYaml = <T>(file: string): T =>
  parseYaml(fs.readFileSync(path.resolve(COURSE_DIR, file), 'utf8')) as T;

describe('Developer Foundations contract (#232)', () => {
  it('holds the identity and exam facts of the v1.1 guide', () => {
    expect(contract).toMatchObject({
      examCode: 'ccdv-f',
      guideVersion: '1.1',
      aliases: ['CCDV-F', 'ccdv-f-v1.1'],
      idPrefix: 'ccdvf-',
      widgetPrefix: 'ccdvf_',
      liveRowId: 2,
      shortName: 'Developer – Foundations',
      fullName: 'Claude Certified Developer – Foundations',
      blueprintLabel: 'CCDV-F v1.1',
      homeDescription: 'Build apps and agents with the Claude API. Starts from zero.',
      prerequisiteExamCode: null,
      guestLessonId: 'topic-1-1-lesson-1',
      guide: {
        version: '1.1',
        url: CCDV_F_EXAM_GUIDE_PDF_URL,
        docSlug: 'exam-guide/ccdv-f-v1.1',
        checkedDate: '2026-12-27',
      },
      feeUsd: 125,
      // No official page confirms the languages yet, so About the exam leaves the sentence out.
      verifiedLanguages: [],
      unscoredQuestions: 10,
      overviewExclusions: [],
      coldBaselineFormIds: [],
      examWordPatterns: [],
      sampleFingerprintCount: 3,
      testOnly: false,
    });
    expect(CCDV_F_EXAM_GUIDE_PDF_URL).toBe(
      'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1798161303/Claude_Certified_Developer_-_Foundations_Exam_Guide_Updated_Dec_7.pdf'
    );
    expect(contract.offLimitsPolicy).toEqual({
      requireNonEmptySyllabusOutOfScopeRules: false,
      showsNotOnExamSection: false,
      contentScannerPatterns: [],
      excludedUrlSubtreeRules: [],
      aboutExamExclusions: [],
    });
  });

  it('holds all 8 Exam Domains and all 24 Task Statements with their plain labels', () => {
    expect(
      contract.examDomains.map((d) => [d.domainId, d.title, d.weightPercent, d.barLabel, d.plainLabel])
    ).toEqual(DOMAINS);
    // The area strip and "Scores by exam area" (#224) read the same two lines of the spec.
    expect(contract.examDomains.map((d) => [d.shortLabel, d.plainLine])).toEqual(
      DOMAINS.map(([, , , barLabel, plainLabel]) => [barLabel, plainLabel])
    );
    expect(contract.examDomains.reduce((sum, d) => sum + d.weightPercent, 0)).toBe(100);
    expect(
      contract.taskStatements.map((t) => [t.taskStatementId, t.domainId, t.title, t.learner_label])
    ).toEqual(TASK_STATEMENTS);
  });

  it('holds the inventory, both Mock Exam splits, the per-skill floor and the guessing caps', () => {
    expect(contract.inventory).toEqual({
      examDomains: 8,
      taskStatements: 24,
      topics: 11,
      lessons: 50,
      topicTests: 11,
      topicTestItems: 98,
      requiredMidEndSplitTopicIds: [],
    });
    expect(contract.mockShape).toMatchObject({
      mockExams: 2,
      questionsPerMock: 70,
      scoredQuestionsPerMock: 60,
      timeLimitMinutes: 120,
      passMark: 720,
      maxScaledScore: 1000,
      scenariosEnabled: false,
      totalMockItems: 140,
      minMockItemsPerTaskStatement: 3,
      allowsMultipleResponse: false,
    });
    for (const [formId, counts] of Object.entries(MOCK_SPLITS)) {
      const split = contract.mockShape.domainSplitByFormId?.[formId];
      expect(split, formId).toEqual(
        Object.fromEntries(DOMAINS.map(([domainId], i) => [domainId, counts[i]]))
      );
      expect(counts.reduce<number>((a, b) => a + b, 0)).toBe(70);
    }

    const questions = (n: number) =>
      Array.from({ length: n }, () => ({
        options: ['a', 'b', 'c', 'd'].map((id) => ({ optionId: id, text: id })),
        correctOptionIds: ['a'],
      }));
    for (const [kind, size, cap] of [
      ['topic_test', 8, 3],
      ['topic_test', 10, 3],
      ['mock_exam', 70, 21],
    ] as const) {
      expect(
        computeGuessingCapForSet({
          kind,
          questions: questions(size),
          guessingCap: contract.guessingCap,
        }).limitCount
      ).toBe(cap);
    }
    for (const kind of ['lesson_set', 'bank_total'] as const) {
      expect(
        computeGuessingCapForSet({
          kind,
          questions: questions(98),
          guessingCap: contract.guessingCap,
        })
      ).toMatchObject({ limitKind: 'rate', limitRate: 0.3 });
    }
  });

  it('seeds the server-only corpus manifest with 176 pages and 242 golden queries', () => {
    expect(contract.corpusManifest.map((d) => [d.docSlug, d.canonicalUrl])).toEqual([
      ['exam-guide/ccdv-f-v1.1', CCDV_F_EXAM_GUIDE_PDF_URL],
      ['agent-sdk/agent-loop', 'https://code.claude.com/docs/en/agent-sdk/agent-loop'],
      ['agent-sdk/overview', 'https://code.claude.com/docs/en/agent-sdk/overview'],
      [
        'platform/handling-stop-reasons',
        'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
      ],
      [
        'platform/handle-tool-calls',
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls',
      ],
      [
        'platform/how-tool-use-works',
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works',
      ],
      [
        'anthropic-research/building-effective-agents',
        'https://www.anthropic.com/research/building-effective-agents',
      ],
      [
        'platform/working-with-messages',
        'https://platform.claude.com/docs/en/build-with-claude/working-with-messages',
      ],
      ['platform/files', 'https://platform.claude.com/docs/en/build-with-claude/files'],
      ['platform/messages-create', 'https://platform.claude.com/docs/en/api/messages/create'],
      ['platform/server-tools', 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/server-tools'],
      ['platform/vision', 'https://platform.claude.com/docs/en/build-with-claude/vision'],
      ['platform/pdf-support', 'https://platform.claude.com/docs/en/build-with-claude/pdf-support'],
      ['platform/streaming', 'https://platform.claude.com/docs/en/build-with-claude/streaming'],
      [
        'platform/strict-tool-use',
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/strict-tool-use',
      ],
      [
        'platform/handle-streaming-refusals',
        'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/handle-streaming-refusals',
      ],
      ['platform/handle-errors', 'https://platform.claude.com/docs/en/api/handle-errors'],
      ['platform/errors', 'https://platform.claude.com/docs/en/api/errors'],
      ['platform/rate-limits', 'https://platform.claude.com/docs/en/api/rate-limits'],
      [
        'platform/server-side-fallback',
        'https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/server-side-fallback',
      ],
      ['claude-code/model-config', 'https://code.claude.com/docs/en/model-config'],
      [
        'platform/refusals-and-fallback',
        'https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback',
      ],
      [
        'platform/refusals-and-fallback-troubleshooting',
        'https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/troubleshooting',
      ],
      [
        'platform/troubleshooting-tool-use',
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/troubleshooting-tool-use',
      ],
      ['claude-code/debug-your-config', 'https://code.claude.com/docs/en/debug-your-config'],
      ['claude-code/claude-code-on-the-web', 'https://code.claude.com/docs/en/claude-code-on-the-web'],
      ['claude-code/platforms', 'https://code.claude.com/docs/en/platforms'],
      ['claude-code/permission-modes', 'https://code.claude.com/docs/en/permission-modes'],
      ['claude-code/remote-control', 'https://code.claude.com/docs/en/remote-control'],
      ['claude-code/cloud-environments', 'https://code.claude.com/docs/en/cloud-environments'],
      ['claude-code/desktop', 'https://code.claude.com/docs/en/desktop'],
      ['claude-code/mobile', 'https://code.claude.com/docs/en/mobile'],
      ['claude-code/sessions', 'https://code.claude.com/docs/en/sessions'],
      ['claude-code/checkpointing', 'https://code.claude.com/docs/en/checkpointing'],
      ['claude-code/quickstart', 'https://code.claude.com/docs/en/quickstart'],
      ['claude-code/features-overview', 'https://code.claude.com/docs/en/features-overview'],
      ['claude-code/plugins-overview', 'https://code.claude.com/docs/en/plugins/overview'],
      ['claude-code/plugins-create', 'https://code.claude.com/docs/en/plugins/create'],
      ['claude-code/plugins-components', 'https://code.claude.com/docs/en/plugins/components'],
      [
        'claude-code/plugins-manifest-reference',
        'https://code.claude.com/docs/en/plugins/manifest-reference',
      ],
      ['claude-code/plugins-publish', 'https://code.claude.com/docs/en/plugins/publish'],
      [
        'claude-code/plugins-create-marketplace',
        'https://code.claude.com/docs/en/plugins/create-marketplace',
      ],
      ['claude-code/plugins-install', 'https://code.claude.com/docs/en/plugins/install'],
      ['claude-code/memory', 'https://code.claude.com/docs/en/memory'],
      ['claude-code/best-practices', 'https://code.claude.com/docs/en/best-practices'],
      ['claude-code/context-window', 'https://code.claude.com/docs/en/context-window'],
      ['claude-code/settings', 'https://code.claude.com/docs/en/settings'],
      ['claude-code/permissions', 'https://code.claude.com/docs/en/permissions'],
      ['claude-code/hooks', 'https://code.claude.com/docs/en/hooks'],
      ['claude-code/hooks-guide', 'https://code.claude.com/docs/en/hooks-guide'],
      ['claude-code/skills', 'https://code.claude.com/docs/en/skills'],
      ['claude-code/sub-agents', 'https://code.claude.com/docs/en/sub-agents'],
      [
        'platform/programmatic-tool-calling',
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/programmatic-tool-calling',
      ],
      [
        'platform/parallel-tool-use',
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/parallel-tool-use',
      ],
      [
        'anthropic-research/writing-tools-for-agents',
        'https://www.anthropic.com/research/writing-tools-for-agents',
      ],
      [
        'platform/tool-use-overview',
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview',
      ],
      [
        'mcp/server-concepts',
        'https://modelcontextprotocol.io/docs/2026-07-28/learn/server-concepts',
      ],
      ['mcp/build-server', 'https://modelcontextprotocol.io/docs/2026-07-28/develop/build-server'],
      ['mcp/inspector', 'https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector'],
      [
        'mcp/stdio',
        'https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio',
      ],
      [
        'mcp/streamable-http',
        'https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http',
      ],
      [
        'mcp/authorization',
        'https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/authorization',
      ],
      [
        'mcp/security-best-practices',
        'https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices',
      ],
      [
        'platform/mcp-connector',
        'https://platform.claude.com/docs/en/agents-and-tools/mcp-connector',
      ],
      [
        'platform/tool-reference',
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-reference',
      ],
      [
        'platform/agent-skills-overview',
        'https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview',
      ],
      [
        'platform/define-tools',
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools',
      ],
      [
        'platform/tool-search-tool',
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool',
      ],
      ['claude-code/mcp', 'https://code.claude.com/docs/en/mcp'],
      ['agent-sdk/mcp', 'https://code.claude.com/docs/en/agent-sdk/mcp'],
      ['claude-code/tools-reference', 'https://code.claude.com/docs/en/tools-reference'],
      [
        'mcp/spec-server-tools',
        'https://modelcontextprotocol.io/specification/2026-07-28/server/tools',
      ],
      ['mcp/architecture-overview', 'https://modelcontextprotocol.io/docs/learn/architecture'],
      [
        'platform/structured-outputs',
        'https://platform.claude.com/docs/en/build-with-claude/structured-outputs',
      ],
      [
        'platform/structured-outputs-schema-rules',
        'https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules',
      ],
      [
        'platform/prompt-engineering-be-clear',
        'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/be-clear-and-direct',
      ],
      [
        'platform/prompt-engineering-xml-tags',
        'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/use-xml-tags',
      ],
      [
        'claude-code/code-review-customize',
        'https://code.claude.com/docs/en/code-review-customize',
      ],
      [
        'platform/multishot-prompting',
        'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/multishot-prompting',
      ],
      [
        'platform/reduce-hallucinations',
        'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-hallucinations',
      ],
      [
        'platform/chain-prompts',
        'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/chain-prompts',
      ],
      [
        'platform/claude-prompting-best-practices',
        'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices',
      ],
      [
        'platform/structured-outputs-earlier-models',
        'https://platform.claude.com/docs/en/build-with-claude/structured-outputs/earlier-models',
      ],
      [
        'platform/structured-outputs-sdk-helpers',
        'https://platform.claude.com/docs/en/build-with-claude/structured-outputs/sdk-helpers',
      ],
      [
        'platform/fine-grained-tool-streaming',
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/fine-grained-tool-streaming',
      ],
      [
        'platform/structured-outputs-troubleshooting',
        'https://platform.claude.com/docs/en/build-with-claude/structured-outputs/troubleshooting',
      ],
      [
        'platform/citations',
        'https://platform.claude.com/docs/en/build-with-claude/citations',
      ],
      [
        'platform/prompt-caching-overview',
        'https://platform.claude.com/docs/en/build-with-claude/prompt-caching',
      ],
      [
        'platform/search-results',
        'https://platform.claude.com/docs/en/build-with-claude/search-results',
      ],
      [
        'platform/customer-support-chat',
        'https://platform.claude.com/docs/en/about-claude/use-case-guides/customer-support-chat',
      ],
      ['platform/glossary', 'https://platform.claude.com/docs/en/about-claude/glossary'],
      [
        'anthropic-research/contextual-retrieval',
        'https://www.anthropic.com/research/contextual-retrieval',
      ],
      [
        'platform/compaction-on-demand',
        'https://platform.claude.com/docs/en/build-with-claude/compaction-on-demand',
      ],
      [
        'platform/context-windows',
        'https://platform.claude.com/docs/en/build-with-claude/context-windows',
      ],
      [
        'platform/context-editing',
        'https://platform.claude.com/docs/en/build-with-claude/context-editing',
      ],
      [
        'platform/manage-tool-context',
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/manage-tool-context',
      ],
      [
        'platform/preserved-thinking-prefix-checks',
        'https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks',
      ],
      [
        'anthropic-articles/effective-context-engineering',
        'https://www.anthropic.com/research/effective-context-engineering-for-ai-agents',
      ],
      ['agent-sdk/subagents', 'https://code.claude.com/docs/en/agent-sdk/subagents'],
      ['claude-code/common-workflows', 'https://code.claude.com/docs/en/common-workflows'],
      ['platform/compaction', 'https://platform.claude.com/docs/en/build-with-claude/compaction'],
      ['claude-code/workflows', 'https://code.claude.com/docs/en/workflows'],
      ['agent-sdk/observability', 'https://code.claude.com/docs/en/agent-sdk/observability'],
      [
        'platform/managed-agents-secure-deployment-monitoring',
        'https://platform.claude.com/docs/en/managed-agents/secure-deployment-monitoring',
      ],
      [
        'platform/managed-agents-multiagent-orchestration',
        'https://platform.claude.com/docs/en/managed-agents/multiagent-orchestration',
      ],
      ['agent-sdk/session-storage', 'https://code.claude.com/docs/en/agent-sdk/session-storage'],
      [
        'platform/api-and-data-retention',
        'https://platform.claude.com/docs/en/manage-claude/api-and-data-retention',
      ],
      ['platform/managed-agents-overview', 'https://platform.claude.com/docs/en/managed-agents/overview'],
      ['agent-sdk/hosting', 'https://code.claude.com/docs/en/agent-sdk/hosting'],
      ['platform/managed-agents-migration', 'https://platform.claude.com/docs/en/managed-agents/migration'],
      [
        'platform/managed-agents-choosing-an-environment',
        'https://platform.claude.com/docs/en/managed-agents/choosing-an-environment',
      ],
      ['agent-sdk/secure-deployment', 'https://code.claude.com/docs/en/agent-sdk/secure-deployment'],
      [
        'anthropic-research/multi-agent-research-system',
        'https://www.anthropic.com/research/multi-agent-research-system',
      ],
      ['agent-sdk/hooks', 'https://code.claude.com/docs/en/agent-sdk/hooks'],
      ['agent-sdk/sessions', 'https://code.claude.com/docs/en/agent-sdk/sessions'],
      ['platform/tool-runner', 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-runner'],
      ['agent-sdk/claude-code-features', 'https://code.claude.com/docs/en/agent-sdk/claude-code-features'],
      [
        'agent-sdk/modifying-system-prompts',
        'https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts',
      ],
      ['platform/memory-tool', 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool'],
      [
        'anthropic-research/effective-harnesses-for-long-running-agents',
        'https://www.anthropic.com/research/effective-harnesses-for-long-running-agents',
      ],
      [
        'platform/managed-agents-session-observability',
        'https://platform.claude.com/docs/en/managed-agents/session-observability',
      ],
      ['platform/managed-agents-memory', 'https://platform.claude.com/docs/en/managed-agents/memory'],
      ['agent-sdk/user-input', 'https://code.claude.com/docs/en/agent-sdk/user-input'],
      ['agent-sdk/permissions', 'https://code.claude.com/docs/en/agent-sdk/permissions'],
      // Topic 8: ccdvf-test-and-debug (#248)
      ['platform/develop-tests', 'https://platform.claude.com/docs/en/test-and-evaluate/develop-tests'],
      [
        'anthropic-research/demystifying-evals-for-ai-agents',
        'https://www.anthropic.com/research/demystifying-evals-for-ai-agents',
      ],
      ['claude-code/eval-builder', 'https://code.claude.com/docs/en/eval-builder'],
      [
        'anthropic-research/statistical-approach-to-model-evals',
        'https://www.anthropic.com/research/statistical-approach-to-model-evals',
      ],
      ['claude-code/plugin-evals', 'https://code.claude.com/docs/en/plugin-evals'],
      [
        'platform/increase-consistency',
        'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/increase-consistency',
      ],
      [
        'platform/prompt-engineering-overview',
        'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/overview',
      ],
      [
        'platform/optimizing-for-cost-and-intelligence',
        'https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence',
      ],
      ['platform/model-deprecations', 'https://platform.claude.com/docs/en/about-claude/model-deprecations'],
      ['platform/api-migration-2026-10-21', 'https://platform.claude.com/docs/en/api/migration-2026-10-21'],
      [
        'platform/tool-use-with-prompt-caching',
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-use-with-prompt-caching',
      ],
      ['platform/batch-processing', 'https://platform.claude.com/docs/en/build-with-claude/batch-processing'],
      [
        'platform/mid-conversation-system-messages',
        'https://platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages',
      ],
      [
        'platform/system-prompts-release-notes',
        'https://platform.claude.com/docs/en/release-notes/system-prompts/overview',
      ],
      ['claude-code/headless', 'https://code.claude.com/docs/en/headless'],
      ['claude-code/github-actions', 'https://code.claude.com/docs/en/github-actions'],
      [
        'platform/model-ids-and-versions',
        'https://platform.claude.com/docs/en/about-claude/models/model-ids-and-versions',
      ],
      [
        'platform/managed-agents-agent-setup',
        'https://platform.claude.com/docs/en/managed-agents/agent-setup',
      ],
      ['platform/managed-agents-sessions', 'https://platform.claude.com/docs/en/managed-agents/sessions'],
      ['claude-code/plugins-dependencies', 'https://code.claude.com/docs/en/plugins/dependencies'],
      [
        'platform/thinking-configuration',
        'https://platform.claude.com/docs/en/build-with-claude/thinking/reference/configuration',
      ],
      [
        'platform/thinking-troubleshooting',
        'https://platform.claude.com/docs/en/build-with-claude/thinking-troubleshooting',
      ],
      ['platform/effort', 'https://platform.claude.com/docs/en/build-with-claude/effort'],
      ['platform/thinking', 'https://platform.claude.com/docs/en/build-with-claude/thinking'],
      [
        'platform/thinking-comparing-effort-levels',
        'https://platform.claude.com/docs/en/build-with-claude/thinking/examples/comparing-effort-levels',
      ],
      [
        'platform/thinking-adaptive',
        'https://platform.claude.com/docs/en/build-with-claude/thinking/adaptive',
      ],
      [
        'platform/thinking-context-and-caching',
        'https://platform.claude.com/docs/en/build-with-claude/thinking/reference/context-and-caching',
      ],
      [
        'platform/choosing-a-model',
        'https://platform.claude.com/docs/en/about-claude/models/choosing-a-model',
      ],
      ['platform/models-overview', 'https://platform.claude.com/docs/en/models/overview'],
      [
        'platform/reduce-latency',
        'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-latency',
      ],
      ['platform/pricing', 'https://platform.claude.com/docs/en/about-claude/pricing'],
      [
        'platform/usage-cost-analytics-api',
        'https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api',
      ],
      [
        'platform/task-budgets',
        'https://platform.claude.com/docs/en/build-with-claude/task-budgets',
      ],
      [
        'platform/managed-agents-budgets',
        'https://platform.claude.com/docs/en/managed-agents/budgets',
      ],
      // Topic 11: ccdvf-security (#251)
      [
        'platform/mitigate-jailbreaks',
        'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/mitigate-jailbreaks',
      ],
      [
        'platform/managed-agents-secure-deployment',
        'https://platform.claude.com/docs/en/managed-agents/secure-deployment',
      ],
      [
        'platform/managed-agents-secure-deployment-risks',
        'https://platform.claude.com/docs/en/managed-agents/secure-deployment-risks',
      ],
      [
        'platform/web-fetch-tool',
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-fetch-tool',
      ],
      [
        'platform/prompting-claude-sonnet-5-6',
        'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-6',
      ],
      [
        'platform/reduce-prompt-leak',
        'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-prompt-leak',
      ],
      ['claude-code/sandboxing', 'https://code.claude.com/docs/en/sandboxing'],
      ['claude-code/sandbox-environments', 'https://code.claude.com/docs/en/sandbox-environments'],
      ['platform/bash-tool', 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/bash-tool'],
      ['platform/usage-cost-api', 'https://platform.claude.com/docs/en/manage-claude/usage-cost-api'],
      [
        'help-center/compromised-api-key',
        'https://support.claude.com/en/articles/8384961-what-should-i-do-if-i-suspect-my-api-key-has-been-compromised',
      ],
      [
        'help-center/api-key-best-practices',
        'https://support.claude.com/en/articles/9767949-api-key-best-practices-keep-your-keys-safe-and-secure',
      ],
      ['platform/authentication', 'https://platform.claude.com/docs/en/manage-claude/authentication'],
      ['platform/api-keys', 'https://platform.claude.com/docs/en/manage-claude/api-keys'],
      ['platform/admin-api-keys', 'https://platform.claude.com/docs/en/manage-claude/admin-api-keys'],
      ['platform/workspaces', 'https://platform.claude.com/docs/en/manage-claude/workspaces'],
      ['platform/typescript-sdk', 'https://platform.claude.com/docs/en/cli-sdks-libraries/sdks/typescript'],
      ['platform/get-api-key', 'https://platform.claude.com/docs/en/get-api-key'],
    ]);
    expect(contract.allowedDocSlugs).toEqual(contract.corpusManifest.map((d) => d.docSlug));
    expect(
      contract.goldenRetrievalQueries.map((g) => [g.id, g.query, g.expectedDocSlugs, g.expectedTerm])
    ).toEqual(GOLDEN_QUERIES);
  });

  it('links graded answers to its own pages when the caller passes only the exam code', () => {
    const resolved = resolveVerifiedGradingSourceRefs(
      [
        { ref_type: 'section_key', ref_value: 'exam-guide/ccdv-f-v1.1#page=6' },
        { ref_type: 'doc_slug', ref_value: 'platform/handle-tool-calls' },
        // The other exam's guide can never become a page of this Course.
        { ref_type: 'section_key', ref_value: 'exam-guide/ccar-f-v1.2#page=7' },
      ],
      { examCode: 'ccdv-f' }
    );
    expect(resolved.map((r) => r.url)).toEqual([
      `${CCDV_F_EXAM_GUIDE_PDF_URL}#page=6`,
      'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls',
    ]);
  });
});

/** Mentions of the exam that stay, or that `shared-lessons.yaml` writes, because the v1.1 guide says it too. */
const TRUE_FOR_BOTH_EXAMS = [
  '(the exam says *deterministic*: same result every time)',
  '(the exam says *deterministic*)',
  '(the exam says *least privilege*)',
  'The exam guide says a rule in code',
  'The exam guide expects hooks to enforce required rules',
];

describe('Developer Foundations public Course folder (#232)', () => {
  it('agrees with the contract, keeps guide order on screen and study order apart', () => {
    const syllabus = readYaml<{
      exam_domains: Array<{ domain_id: string; title: string; weight_percent: number }>;
      task_statements: Array<Record<string, unknown>>;
      topics: Array<{
        topic_id: string;
        domain_id: string;
        title: string;
        summary: string;
        task_statement_ids: string[];
      }>;
      topic_study_order: string[];
      out_of_scope_rules: unknown[];
    }>('syllabus.yaml');
    expect(syllabus.exam_domains.map((d) => [d.domain_id, d.title, d.weight_percent])).toEqual(
      DOMAINS.map(([id, title, weight]) => [id, title, weight])
    );
    expect(syllabus.task_statements.map((t) => [t.task_statement_id, t.domain_id, t.title])).toEqual(
      TASK_STATEMENTS.map(([id, domainId, title]) => [id, domainId, title])
    );
    expect(syllabus.task_statements.some((t) => 'learner_label' in t)).toBe(false);
    expect(syllabus.out_of_scope_rules).toEqual([]);

    expect(syllabus.topic_study_order).toEqual(TOPICS.map(([id]) => id));
    const byId = new Map(syllabus.topics.map((t) => [t.topic_id, t]));
    expect(
      TOPICS.map(([id]) => {
        const t = byId.get(id);
        return [t?.topic_id, t?.domain_id, t?.title, t?.task_statement_ids, t?.summary];
      })
    ).toEqual(TOPICS);
    const domainOrder = syllabus.topics.map((t) => t.domain_id);
    expect(domainOrder).toEqual([...domainOrder].sort());
  });

  it('has one Lesson folder, one asset folder and one commented section per Topic', () => {
    expect(readYaml('release-manifest.yaml')).toMatchObject({ pinecone_namespace: CCDV_F_NAMESPACE });
    const topicIds = TOPICS.map(([id]) => id).sort();
    for (const kind of ['lessons', 'assets']) {
      expect(fs.readdirSync(path.resolve(COURSE_DIR, kind)).sort()).toEqual(topicIds);
    }
    // exam-words.yaml has no Topic sections, because the validator wants one alphabetical list.
    for (const file of ['release-manifest.yaml', 'guide-differences.yaml']) {
      const text = fs.readFileSync(path.resolve(COURSE_DIR, file), 'utf8');
      TOPICS.forEach(([id], i) => expect(text, file).toContain(`# Topic ${i + 1}: ${id} `));
    }
  });

  it('adapts every Shared Lesson and leaves no unlisted mention of the exam (#233)', async () => {
    const loaded = await loadContentRelease({ dir: COURSE_DIR, publicOnly: true, requireApprovals: false });
    const shared = loaded.lessons.filter((l) => l.sharedCopy);
    expect(shared.map((l) => [l.lesson.lesson_id, l.sharedCopy?.entry.display_order])).toEqual([
      ['topic-1-1-lesson-1', 1],
      ['topic-1-1-lesson-2', 5],
      ['topic-3-1-lesson-1', 1],
      ['topic-3-1-lesson-2', 2],
      ['topic-3-1-lesson-3', 3],
      ['topic-3-2-lesson-1', 5],
      ['topic-2-1-lesson-1', 1],
      ['topic-2-2-lesson-1', 2],
      ['topic-2-3-lesson-1', 4],
      ['topic-4-1-lesson-1', 1],
      ['topic-4-1-lesson-2', 2],
      ['topic-4-2-lesson-1', 3],
      ['topic-4-2-lesson-2', 4],
      ['topic-5-1-lesson-1', 1],
      ['topic-5-1-lesson-2', 3],
      ['topic-1-2-lesson-1', 1],
      ['topic-1-4-lesson-1', 2],
      ['topic-1-2-lesson-2', 4],
      ['topic-1-3-lesson-1', 1],
      ['topic-1-3-lesson-2', 2],
      ['topic-1-4-lesson-2', 4],
      ['topic-4-3-lesson-1', 2],
      ['topic-3-4-lesson-1', 3],
    ]);
    for (const { lesson, sharedCopy } of shared) {
      const { teaching_beats, checked_facts } = sharedCopy!.effectiveLesson;
      const texts = [
        ...teaching_beats.flatMap((b) => [
          b.target_concept,
          b.check_goal ?? '',
          ...b.exam_traps,
          b.learner.explain,
          ...b.learner.starters,
        ]),
        ...(checked_facts ?? []).flatMap((f) => [f.wrong_belief, f.fact]),
      ].map((text) => TRUE_FOR_BOTH_EXAMS.reduce((rest, said) => rest.replace(said, ''), text));
      expect(texts.filter((text) => /\bexam\b/i.test(text)), lesson.lesson_id).toEqual([]);
    }
  });

  it('passes public-only validation', async () => {
    const report = await validateContentRelease({
      publicDir: COURSE_DIR,
      publicOnly: true,
      exam: 'ccdv-f',
    });
    expect(report.blockers).toEqual([]);
    expect(report.ok).toBe(true);
  });
});

/** These load and check all 50 Lessons, which takes longer than the default limit on a busy machine. */
const WHOLE_COURSE_TIMEOUT_MS = 120_000;

describe('Release gates on Developer Foundations (#232)', () => {
  const load = () => loadContentRelease({ dir: COURSE_DIR, publicOnly: true, requireApprovals: false });

  async function gateCodes(loaded: LoadedContentRelease, releaseProfile: ReleaseProfile) {
    const { chunks } = await buildCcdvFFixtureChunks();
    const report = await evaluateReleaseGates({
      loaded,
      namespace: CCDV_F_NAMESPACE,
      releaseProfile,
      pineconeAdapter: createInMemoryPineconeAdapter([], {
        chunksByNamespace: { [CCDV_F_NAMESPACE]: chunks },
      }),
      enforceLatencyGate: false,
      stepSources: async (index) =>
        summarizeStepSources(
          await selectStepSources(
            loaded.lessons.map((l) => l.sharedCopy?.effectiveLesson ?? l.lesson),
            CCDV_F_NAMESPACE,
            index,
            { examCode: 'ccdv-f', guideVersion: '1.1', contract }
          )
        ),
    });
    return report.blockers;
  }

  it('skips every inventory count while the Course is hidden and requires them all to open it', async () => {
    const hidden = await gateCodes(await load(), 'hidden_course');
    // Approvals live in the private repo, so every Lesson lacks one here. Nothing else may block.
    expect(hidden.filter((b) => b.code !== 'GATE2_MISSING_APPROVAL')).toEqual([]);

    const loaded = await load();
    const full = new Set((await gateCodes(loaded, 'full_course')).map((b) => b.code));
    // Topics arrive one at a time, so these two hold until the last Lesson is in.
    const allLessonsIn = loaded.lessons.length === contract.inventory.lessons;
    for (const code of ['GATE1_LESSON_COUNT_MISMATCH', 'GATE1_TOPIC_MISSING_LESSON']) {
      expect(full.has(code), code).toBe(!allLessonsIn);
    }
    for (const code of [
      'GATE1_TOPIC_MISSING_END_TEST',
      'GATE1_TOPIC_TEST_COUNT_MISMATCH',
      'GATE1_MOCK_EXAM_COUNT_MISMATCH',
      'GATE1_MOCK_TASK_STATEMENT_BELOW_FLOOR',
    ]) {
      expect(full, code).toContain(code);
    }
  }, WHOLE_COURSE_TIMEOUT_MS);

  it('checks each Mock Exam against its own split, and 3 questions per skill over both', async () => {
    const loaded = await load();
    const skillsOf = (domainId: string) =>
      TASK_STATEMENTS.filter(([, owner]) => owner === domainId).map(([id]) => id);
    // One running index per area over both forms spreads the questions evenly over its skills.
    const used: Record<string, number> = {};
    const buildMock = (formId: keyof typeof MOCK_SPLITS) => ({
      form_id: formId,
      time_limit_seconds: 7200,
      items: DOMAINS.flatMap(([domainId], d) =>
        Array.from({ length: MOCK_SPLITS[formId][d] }, () => {
          const n = (used[domainId] = (used[domainId] ?? -1) + 1);
          const skills = skillsOf(domainId);
          const itemId = `ccdvf-q-${formId}-${domainId}-${n}`;
          return {
            item_id: itemId,
            content_version: 1,
            primary_task_statement_id: skills[n % skills.length],
            secondary_task_statement_ids: [],
            difficulty: 'applied',
            stem_markdown: `Made-up stem ${itemId}`,
            source_refs: [],
            status: 'active',
            options: [],
            answer_key: {
              correct_option_id: 'a',
              per_option_rationales: {},
              explanation_summary: '',
              grading_source_refs: [],
            },
          };
        })
      ),
    });
    const withMocks = (mocks: unknown[]) =>
      ({ ...loaded, mockExams: mocks }) as unknown as LoadedContentRelease;
    const mockCodes = async (mocks: unknown[]) =>
      (await gateCodes(withMocks(mocks), 'full_course')).filter((b) =>
        ['GATE1_MOCK_DOMAIN_SPLIT_MISMATCH', 'GATE1_MOCK_TASK_STATEMENT_BELOW_FLOOR'].includes(b.code)
      );

    const mock1 = buildMock('ccdvf-mock-1');
    const mock2 = buildMock('ccdvf-mock-2');
    expect(await mockCodes([mock1, mock2])).toEqual([]);

    // The two forms have different splits, so swapping their questions fails both.
    const swapped = await mockCodes([
      { ...mock1, items: mock2.items },
      { ...mock2, items: mock1.items },
    ]);
    expect(swapped.map((b) => [b.code, b.targetId])).toEqual([
      ['GATE1_MOCK_DOMAIN_SPLIT_MISMATCH', 'ccdvf-mock-1'],
      ['GATE1_MOCK_DOMAIN_SPLIT_MISMATCH', 'ccdvf-mock-2'],
    ]);

    // Moving one skill's questions to its neighbour keeps the split but breaks the floor.
    const [first, second] = skillsOf('ccdvf-d7');
    const starved = [mock1, mock2].map((mock) => ({
      ...mock,
      items: mock.items.map((item) =>
        item.primary_task_statement_id === first
          ? { ...item, primary_task_statement_id: second }
          : item
      ),
    }));
    const floor = await mockCodes(starved);
    expect(floor.map((b) => b.code)).toEqual(['GATE1_MOCK_TASK_STATEMENT_BELOW_FLOOR']);
    expect(floor[0].message).toContain(`${first}=0`);
  }, WHOLE_COURSE_TIMEOUT_MS);
});
