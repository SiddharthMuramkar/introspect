export interface GoldenRetrievalQuery {
  id: string;
  query: string;
  category:
    | 'd1_hooks_and_loop'
    | 'd2_tools_and_mcp'
    | 'd3_claude_code_config'
    | 'd4_prompts_and_batch'
    | 'd5_context_and_reliability'
    | 'exact_symbol'
    | 'out_of_scope_rule';
  examDomain?: 'd1' | 'd2' | 'd3' | 'd4' | 'd5';
  productArea?: 'agent-sdk' | 'claude-code' | 'anthropic-api' | 'mcp' | 'exam-guide';
  symbols?: string[];
  /** At least one of these docSlugs must appear in top-5 for a hit */
  expectedDocSlugs: string[];
  /** Optional substring expected in matched chunk_text or heading_path for extra diagnostic precision */
  expectedTerm?: string;
  /** Optional expected section keys for anchor-regression verification */
  expectedSectionKeys?: string[];
  /** Optional Task Statements exercised by this query */
  taskStatements?: string[];
  /** Marks cross-domain / mixed-topic synthesis queries */
  isMixedTopic?: boolean;
}

/**
 * 30 labeled golden CCA-F v1.2 retrieval queries spanning:
 * - All 5 Exam Domains (d1–d5)
 * - Exact CLI flags, config files, and SDK symbols
 * - Mixed-topic / cross-domain queries
 * - §17 out-of-scope boundary queries
 */
export const GOLDEN_RETRIEVAL_QUERIES: GoldenRetrievalQuery[] = [
  // === Domain 1: Agentic Architecture & Orchestration ===
  {
    id: 'q01_pretooluse_block',
    query: 'How does a PreToolUse hook block a tool call and return permissionDecision deny in the Claude Agent SDK?',
    category: 'd1_hooks_and_loop',
    examDomain: 'd1',
    taskStatements: ['1.4', '1.5'],
    expectedDocSlugs: ['agent-sdk/hooks', 'claude-code/hooks'],
    expectedTerm: 'PreToolUse',
  },
  {
    id: 'q02_posttooluse_normalize',
    query: 'How can PostToolUse hooks intercept and transform or inspect tool outputs after execution?',
    category: 'd1_hooks_and_loop',
    examDomain: 'd1',
    taskStatements: ['1.5'],
    expectedDocSlugs: ['agent-sdk/hooks', 'claude-code/hooks', 'exam-guide/ccar-f-v1.2'],
    expectedTerm: 'PostToolUse',
  },
  {
    id: 'q03_stop_reason_loop',
    query: 'How should the agentic loop branch on stop_reason tool_use versus end_turn?',
    category: 'd1_hooks_and_loop',
    examDomain: 'd1',
    taskStatements: ['1.1'],
    expectedDocSlugs: ['platform/handling-stop-reasons', 'platform/how-tool-use-works', 'exam-guide/ccar-f-v1.2'],
    expectedTerm: 'tool_use',
  },
  {
    id: 'q04_subagent_definition',
    query: 'How do you define subagents programmatically with AgentDefinition and restrict their tools?',
    category: 'd1_hooks_and_loop',
    examDomain: 'd1',
    taskStatements: ['1.2', '1.3'],
    expectedDocSlugs: ['agent-sdk/subagents'],
    expectedTerm: 'AgentDefinition',
  },
  {
    id: 'q05_session_resume_fork',
    query: 'When should you use resume versus fork_session to branch an existing Claude Agent SDK session?',
    category: 'd1_hooks_and_loop',
    examDomain: 'd1',
    taskStatements: ['1.7'],
    expectedDocSlugs: ['agent-sdk/sessions', 'exam-guide/ccar-f-v1.2'],
    expectedTerm: 'fork',
  },
  {
    id: 'q06_permission_modes',
    query: 'What are the permission modes available in the Claude Agent SDK like acceptEdits, dontAsk, and bypassPermissions?',
    category: 'd1_hooks_and_loop',
    examDomain: 'd1',
    taskStatements: ['1.4', '1.5'],
    expectedDocSlugs: ['agent-sdk/permissions'],
    expectedTerm: 'acceptEdits',
  },
  {
    id: 'q07_user_input_approvals',
    query: 'How does canUseTool handle interactive tool approval requests and user clarifying questions in the Agent SDK?',
    category: 'd1_hooks_and_loop',
    examDomain: 'd1',
    taskStatements: ['1.4', '5.2'],
    isMixedTopic: true,
    expectedDocSlugs: ['agent-sdk/user-input'],
    expectedTerm: 'canUseTool',
  },
  {
    id: 'q08_exam_guide_ex1_hooks',
    query: 'Exercise 1 multi-tool customer support agent hooks refund threshold enforcement and escalation handoff',
    category: 'd1_hooks_and_loop',
    examDomain: 'd1',
    taskStatements: ['1.4', '1.5'],
    expectedDocSlugs: ['exam-guide/ccar-f-v1.2'],
    expectedTerm: 'Exercise 1',
  },
  {
    id: 'q09_hook_exit_code_2',
    query: 'What happens when a Claude Code command hook exits with exit code 2 versus exit code 0?',
    category: 'd1_hooks_and_loop',
    taskStatements: ['1.5', '3.1'],
    isMixedTopic: true,
    expectedDocSlugs: ['claude-code/hooks', 'claude-code/hooks-guide'],
    expectedTerm: 'exit code 2',
  },

  // === Domain 2: Tool Design & MCP Integration ===
  {
    id: 'q10_tool_choice_forcing',
    query: 'How does tool_choice auto versus any versus tool work to force tool calls in the Claude API?',
    category: 'd2_tools_and_mcp',
    examDomain: 'd2',
    taskStatements: ['2.3'],
    expectedDocSlugs: ['platform/define-tools'],
    expectedTerm: 'tool_choice',
  },
  {
    id: 'q11_tool_error_is_error',
    query: 'How should tool execution errors be returned to Claude using is_error on a tool_result block?',
    category: 'd2_tools_and_mcp',
    examDomain: 'd2',
    taskStatements: ['2.2'],
    expectedDocSlugs: ['platform/handle-tool-calls', 'mcp/spec-server-tools'],
    expectedTerm: 'is_error',
  },
  {
    id: 'q12_mcp_iserror_spec',
    query: 'In the MCP specification how do server tools report tool execution errors with isError versus protocol errors?',
    category: 'd2_tools_and_mcp',
    examDomain: 'd2',
    taskStatements: ['2.2'],
    expectedDocSlugs: ['mcp/spec-server-tools'],
    expectedTerm: 'isError',
  },
  {
    id: 'q13_mcp_resources_read',
    query: 'How do MCP server resources expose URIs and handle resources/read requests?',
    category: 'd2_tools_and_mcp',
    examDomain: 'd2',
    taskStatements: ['2.4'],
    expectedDocSlugs: ['mcp/spec-server-resources'],
    expectedTerm: 'resources/read',
  },
  {
    id: 'q14_mcp_json_scope',
    query: 'Where is .mcp.json stored for project-scoped MCP servers versus ~/.claude.json in Claude Code?',
    category: 'd2_tools_and_mcp',
    examDomain: 'd2',
    taskStatements: ['2.4', '3.1'],
    isMixedTopic: true,
    expectedDocSlugs: ['claude-code/mcp'],
    expectedTerm: '.mcp.json',
  },
  {
    id: 'q15_builtin_tools_grep_glob',
    query: 'When should Claude Code use Grep versus Glob versus Read built-in tools?',
    category: 'd2_tools_and_mcp',
    examDomain: 'd2',
    taskStatements: ['2.5'],
    expectedDocSlugs: ['claude-code/tools-reference', 'exam-guide/ccar-f-v1.2'],
    expectedTerm: 'Grep',
  },

  // === Domain 3: Claude Code Configuration & Workflows ===
  {
    id: 'q16_claudemd_rules_paths',
    query: 'How does Claude Code load CLAUDE.md hierarchy and path-specific rules under .claude/rules/ with YAML frontmatter?',
    category: 'd3_claude_code_config',
    examDomain: 'd3',
    taskStatements: ['3.1', '3.3'],
    expectedDocSlugs: ['claude-code/memory', 'exam-guide/ccar-f-v1.2'],
    expectedTerm: '.claude/rules',
  },
  {
    id: 'q17_skills_context_fork',
    query: 'How do Claude Code skills configure SKILL.md frontmatter including context: fork and allowed-tools?',
    category: 'd3_claude_code_config',
    examDomain: 'd3',
    taskStatements: ['3.2'],
    expectedDocSlugs: ['claude-code/skills'],
    expectedTerm: 'SKILL.md',
  },
  {
    id: 'q18_headless_ci_flags',
    query: 'How do you run Claude Code headlessly in CI/CD with -p --output-format json and --json-schema?',
    category: 'd3_claude_code_config',
    examDomain: 'd3',
    taskStatements: ['3.6'],
    expectedDocSlugs: ['claude-code/headless'],
    expectedTerm: '--output-format',
  },
  {
    id: 'q19_review_md_customize',
    query: 'How does REVIEW.md customize automated pull request code review criteria in Claude Code?',
    category: 'd3_claude_code_config',
    examDomain: 'd3',
    taskStatements: ['3.6', '4.6'],
    isMixedTopic: true,
    expectedDocSlugs: ['claude-code/code-review-customize'],
    expectedTerm: 'REVIEW.md',
  },
  {
    id: 'q20_permissions_deny_precedence',
    query: 'How are allow, ask, and deny permission rules evaluated in Claude Code settings?',
    category: 'd3_claude_code_config',
    examDomain: 'd3',
    taskStatements: ['3.1'],
    expectedDocSlugs: ['claude-code/permissions', 'agent-sdk/permissions'],
    expectedTerm: 'deny',
  },

  // === Domain 4: Prompt Engineering & Structured Output ===
  {
    id: 'q21_structured_outputs_schema',
    query: 'How do Structured Outputs guarantee JSON Schema conformance and avoid syntax errors?',
    category: 'd4_prompts_and_batch',
    examDomain: 'd4',
    taskStatements: ['4.3', '4.4'],
    expectedDocSlugs: ['platform/structured-outputs'],
    expectedTerm: 'schema',
  },
  {
    id: 'q22_batch_custom_id',
    query: 'How does the Message Batches API use custom_id to correlate asynchronous batch results and handle 50% cost reduction?',
    category: 'd4_prompts_and_batch',
    examDomain: 'd4',
    taskStatements: ['4.5'],
    expectedDocSlugs: ['platform/batch-processing'],
    expectedTerm: 'custom_id',
  },
  {
    id: 'q23_reduce_hallucinations',
    query: 'What prompting techniques reduce hallucinations and enforce grounded quotes or abstention when information is missing?',
    category: 'd4_prompts_and_batch',
    examDomain: 'd4',
    taskStatements: ['4.2', '5.6'],
    isMixedTopic: true,
    expectedDocSlugs: ['platform/reduce-hallucinations'],
    expectedTerm: 'hallucination',
  },

  // === Domain 5: Context Management & Reliability ===
  {
    id: 'q24_compaction_api',
    query: 'How does server-side context compaction summarize older conversation turns when approaching context limits?',
    category: 'd5_context_and_reliability',
    examDomain: 'd5',
    taskStatements: ['5.1', '5.4'],
    expectedDocSlugs: ['platform/compaction', 'claude-code/context-window'],
    expectedTerm: 'compact',
  },
  {
    id: 'q25_context_window_slash_compact',
    query: 'How does /compact manage the Claude Code context window and what consumes context tokens?',
    category: 'd5_context_and_reliability',
    examDomain: 'd5',
    taskStatements: ['5.1', '5.4'],
    expectedDocSlugs: ['claude-code/context-window', 'agent-sdk/agent-loop'],
    expectedTerm: '/compact',
  },

  // === Exact-Symbol Probes (testing symbols metadata filter + BM25 identifiers) ===
  {
    id: 'q26_exact_symbol_hook_decision',
    query: 'hookEventName permissionDecision updatedInput',
    category: 'exact_symbol',
    symbols: ['PreToolUse', 'permissionDecision', 'hookEventName'],
    taskStatements: ['1.5'],
    expectedDocSlugs: ['agent-sdk/hooks', 'claude-code/hooks'],
    expectedTerm: 'permissionDecision',
  },
  {
    id: 'q27_exact_symbol_max_turns',
    query: '--max-turns --output-format --json-schema',
    category: 'exact_symbol',
    symbols: ['--output-format', '--json-schema'],
    taskStatements: ['3.6'],
    expectedDocSlugs: ['claude-code/headless'],
    expectedTerm: '--output-format',
  },

  // === §17 Out-of-Scope Rule & Mixed Cross-Domain Probes ===
  {
    id: 'q28_out_of_scope_section_17',
    query: 'Which topics are explicitly out of scope on the CCA-F exam such as fine-tuning, pricing, or Bedrock deployment?',
    category: 'out_of_scope_rule',
    expectedDocSlugs: ['exam-guide/ccar-f-v1.2'],
    expectedTerm: 'Out-of-Scope',
  },
  {
    id: 'q29_mixed_d1_d5_subagent_error_context',
    query: 'How should multi-agent subagents isolate context windows and propagate structured failure context back to the coordinator?',
    category: 'd5_context_and_reliability',
    taskStatements: ['1.2', '1.3', '5.3'],
    isMixedTopic: true,
    expectedDocSlugs: ['agent-sdk/subagents', 'anthropic-research/multi-agent-research-system'],
    expectedTerm: 'subagent',
  },
  {
    id: 'q30_out_of_scope_conceptual_caching_and_sec17',
    query: 'What are the conceptual benefits of prompt caching versus §17 out-of-scope streaming, vision, computer use, and OAuth topics?',
    category: 'out_of_scope_rule',
    taskStatements: ['5.1'],
    isMixedTopic: true,
    expectedDocSlugs: ['platform/prompt-caching-overview', 'exam-guide/ccar-f-v1.2'],
    expectedTerm: 'caching',
  },
];
