import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
  AUTHOR_GUIDE_REL_PATH,
  extractEmbeddedContractReference,
  generateContractReferenceMarkdown,
} from '../../scripts/generate-contract-reference';
import {
  UnknownExamContractError,
  getDefaultCcarFContract,
  getExamContract,
  listProductionExamContracts,
} from '@/lib/content/exam-contracts';
import { listProductionExams } from '@/lib/content/exam-registry';
import { loadContentRelease } from '@/lib/content/loader';
import { runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { validateContentRelease } from '@/lib/content/qa/validator';
import type { WidgetAssetDocument } from '@/lib/content/schemas';
import { collectLabTexts } from '@/lib/labs/lab-schemas';
import { GuessAndRunLabSchema } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import {
  checkLearnerStringForBannedTerms,
  extractLearnerStringsFromAssetYaml,
  extractLearnerStringsFromSyllabusYaml,
  scanLessonYamlForBannedTerms,
} from '../helpers/learner-copy-scanner';

const REPO_ROOT = process.cwd();
const AUTHOR_GUIDE_PATH = path.join(REPO_ROOT, AUTHOR_GUIDE_REL_PATH);
const PREFIXED_EXAM_ID_RE = /\b(?:ccdvf|ccarp|ccdvp|demof)[-_]/i;

const tempDirsToClean: string[] = [];

afterEach(async () => {
  while (tempDirsToClean.length > 0) {
    const dir = tempDirsToClean.pop()!;
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

async function createTempReleaseDir(
  prefix: string,
  files: ReadonlyMap<string, string> | Record<string, string>
): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirsToClean.push(dir);
  const entries = files instanceof Map ? [...files.entries()] : Object.entries(files);
  for (const [relPath, content] of entries) {
    const fullPath = path.join(dir, relPath);
    await fsp.mkdir(path.dirname(fullPath), { recursive: true });
    await fsp.writeFile(fullPath, content, 'utf8');
  }
  return dir;
}

/**
 * Builds an environment representing a normal developer shell (neither `NODE_ENV=test`
 * nor `VITEST=true`), verifying shell behavior matches Vitest and excludes test-only `demo-f`.
 */
function buildNormalShellEnv(): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.NODE_ENV;
  delete env.VITEST;
  delete env.VITEST_POOL_ID;
  delete env.VITEST_WORKER_ID;
  return env as NodeJS.ProcessEnv;
}

function runTsxInNormalShell(scriptRelPath: string, args: string[]) {
  const tsxBin = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx');
  return spawnSync(tsxBin, [path.join(REPO_ROOT, scriptRelPath), ...args], {
    cwd: REPO_ROOT,
    env: buildNormalShellEnv(),
    encoding: 'utf8',
  });
}

function extractStandaloneExampleFiles(
  guideMarkdown: string,
  examCode: 'ccdv-f' | 'ccdv-p'
): Map<string, string> {
  const marker = `${examCode.toUpperCase().replace('-', '_')}_STANDALONE_EXAMPLE -->`;
  const start = `<!-- BEGIN:${marker}`;
  const startIdx = guideMarkdown.indexOf(start);
  const endIdx = guideMarkdown.indexOf(`<!-- END:${marker}`);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error(
      `Could not find standalone ${examCode} example markers in ${AUTHOR_GUIDE_REL_PATH}`
    );
  }
  const section = guideMarkdown.slice(startIdx + start.length, endIdx);
  const fileBlockRe = new RegExp(
    `<!--\\s*${examCode}-example:file=([^\\s]+)\\s*-->\\s*\`\`\`yaml\\r?\\n([\\s\\S]*?)\`\`\``,
    'g'
  );
  const files = new Map<string, string>();
  for (const match of section.matchAll(fileBlockRe)) {
    const relPath = match[1];
    const yamlContent = match[2];
    if (files.has(relPath)) {
      throw new Error(`Duplicate standalone ${examCode} example file "${relPath}"`);
    }
    files.set(relPath, yamlContent);
  }
  return files;
}

function buildMinimalCcarPSubsetFiles(overrides?: {
  outOfScopeRulesYaml?: string;
  extraLessonText?: string;
  extraSourceRef?: string;
}): Record<string, string> {
  const outOfScopeRulesYaml = overrides?.outOfScopeRulesYaml ?? 'out_of_scope_rules: []';
  const extraLessonText = overrides?.extraLessonText ?? '';
  const extraSourceRef = overrides?.extraSourceRef
    ? `\n  - { ref_type: doc_slug, ref_value: "${overrides.extraSourceRef}", scope_constraint: standard }`
    : '';

  return {
    'release-manifest.yaml': `schema_version: 1
version_label: local-ccar-p-check-v1
pinecone_namespace: ccar-p-local-v1
syllabus: syllabus.yaml
lessons:
  - lessons/ccarp-enterprise-lesson.yaml
widget_assets:
  - assets/ccarp_oauth_stream_lab.yaml
  - assets/ccarp_oauth_quiz_1.yaml
  - assets/ccarp_oauth_quiz_2.yaml
  - assets/ccarp_oauth_quiz_3.yaml
topic_tests: []
mock_exams: []
approvals: approvals.yaml
`,
    'syllabus.yaml': `syllabus_scope: subset
course_id: ccar-p-v1.1
title: Architect – Professional Local Check
exam_code: CCAR-P
exam_guide_version: "1.1"
summary: Compact Architect – Professional subset syllabus for CCAR-P scope validation.
exam_domains:
  - { domain_id: ccarp-d1, title: "Enterprise Agent Architecture", weight_percent: 15, display_order: 1 }
  - { domain_id: ccarp-d7, title: "Remote MCP & OAuth Federation", weight_percent: 15, display_order: 2 }
task_statements:
  - task_statement_id: ccarp-enterprise-oauth
    domain_id: ccarp-d7
    title: "Design CCAR-P remote MCP hosting with OAuth 2.0 and SSE streaming"
    learner_label: "Securing remote MCP servers with OAuth and streamed replies"
    description: "Architect CCAR-P integrations using OAuth 2.0 and text/event-stream responses."
    exam_guide_version: "1.1"
    is_v1_2_addition: false
    display_order: 1
topics:
  - topic_id: ccarp-topic-federation
    domain_id: ccarp-d7
    title: "CCAR-P Federation & Streaming"
    summary: "Cover CCAR-P OAuth and streaming integration patterns."
    task_statement_ids: [ccarp-enterprise-oauth]
    display_order: 1
${outOfScopeRulesYaml}
`,
    'lessons/ccarp-enterprise-lesson.yaml': `lesson_id: ccarp-enterprise-lesson
topic_id: ccarp-topic-federation
title: "CCAR-P Remote MCP OAuth & Streaming"
learner_title: "Remote MCP OAuth and streaming"
slug: ccarp-enterprise-lesson
display_order: 1
is_lab: false
learning_goal: "Design CCAR-P clients that pair OAuth 2.0 bearer credentials with Messages API streaming.${extraLessonText ? ` ${extraLessonText}` : ''}"
summary: "Subset lesson validating CCAR-P text, streaming, OAuth, and exam-guide/ccar-p-v1.1 source_refs."
task_statement_ids: [ccarp-enterprise-oauth]
v1_2_flags: []
core_source_refs:
  - { ref_type: doc_slug, ref_value: "exam-guide/ccar-p-v1.1", scope_constraint: standard }
  - { ref_type: doc_slug, ref_value: "platform/messages-streaming", scope_constraint: standard }
  - { ref_type: doc_slug, ref_value: "mcp/oauth", scope_constraint: standard }${extraSourceRef}
out_of_scope_guardrails: []
widget_asset_ids:
  - ccarp_oauth_stream_lab
quiz_asset_ids:
  - ccarp_oauth_quiz_1
  - ccarp_oauth_quiz_2
  - ccarp_oauth_quiz_3
teaching_beats:
  - beat_id: oauth_stream_step
    title: "Combine OAuth and SSE streaming"
    target_concept: "Validate CCAR-P OAuth 2.0 client credentials before opening text/event-stream replies."
    exam_traps: []
    check_goal: "Verify OAuth header handling during SSE streaming."
    asset_ids: [ccarp_oauth_stream_lab]
    learner:
      title: "Pair OAuth with streamed replies"
      explain: "For CCAR-P deployments with remote MCP hosting, your client attaches an OAuth 2.0 credential on setup and processes each content_block_delta over text/event-stream as it arrives."
      try_it: "Pick a guess, click Run, and compare both setup choices."
      opener: "Which setup keeps remote MCP streaming authorized?"
      starters:
        - "Why send OAuth credentials in the setup header?"
        - "How does text/event-stream deliver partial replies?"
        - "What fails if credentials are omitted?"
`,
    'assets/ccarp_oauth_stream_lab.yaml': `asset_id: ccarp_oauth_stream_lab
lesson_id: ccarp-enterprise-lesson
widget_kind: what_if_lab
title: "Authorize a streamed MCP request"
task_statement_ids: [ccarp-enterprise-oauth]
source_refs:
  - { ref_type: doc_slug, ref_value: "exam-guide/ccar-p-v1.1", scope_constraint: standard }
  - { ref_type: doc_slug, ref_value: "mcp/oauth", scope_constraint: standard }
lab:
  form: guess_and_run
  goal: "Authorize a remote MCP call and stream content_block_delta frames cleanly."
  controls:
    - type: options
      id: auth_setup
      label: "OAuth 2.0 setup"
      start: missing_header
      options:
        - { id: missing_header, label: "Omit bearer credential" }
        - { id: bearer_header, label: "Send OAuth 2.0 bearer header" }
  guess:
    label: "What happens when the stream starts?"
    options:
      - { id: opens, label: "Stream opens and delivers deltas" }
      - { id: rejects, label: "Server rejects the request" }
  rows:
    - id: mcp_stream
      title: "Remote MCP request over text/event-stream"
      outcomes:
        - when: { auth_setup: missing_header }
          right: false
          text: "The remote MCP server returns 401 before any content_block_delta frame is sent."
        - when: { auth_setup: bearer_header }
          right: true
          text: "OAuth 2.0 succeeds and text/event-stream frames arrive live for CCAR-P clients."
  results:
    - when: { mcp_stream: false }
      line: "The request was rejected."
      why: "Without an OAuth 2.0 bearer header, remote MCP hosting denies the connection."
    - when: { mcp_stream: true }
      line: "The stream opened cleanly."
      why: "Valid OAuth 2.0 credentials let the remote MCP server stream replies."
`,
    'assets/ccarp_oauth_quiz_1.yaml': `asset_id: ccarp_oauth_quiz_1
lesson_id: ccarp-enterprise-lesson
widget_kind: concept_check
title: "CCAR-P Streaming Check 1"
check_id: chk_ccarp_q1
check_kind: single_choice
covers_beat_id: oauth_stream_step
task_statement_ids: [ccarp-enterprise-oauth]
source_refs:
  - { ref_type: doc_slug, ref_value: "exam-guide/ccar-p-v1.1", scope_constraint: standard }
prompt_markdown: "Which HTTP status does a remote MCP server return when OAuth 2.0 credentials are missing?"
options:
  - { option_id: opt_k7m2p9x4, label: "Status 200 OK" }
  - { option_id: opt_v3n8q5r2, label: "Status 401 Unauthorized" }
  - { option_id: opt_w4c6t1b8, label: "Status 204 No Content response" }
  - { option_id: opt_h9j2f7d3, label: "Status 304 Not Modified, with cached body" }
server_only:
  correct_option_ids: [opt_v3n8q5r2]
  per_option_rationales:
    opt_k7m2p9x4: "Incorrect: missing OAuth credentials are not accepted as 200 OK."
    opt_v3n8q5r2: "Correct: an unauthenticated request fails with 401 Unauthorized."
    opt_w4c6t1b8: "Incorrect: 204 indicates a succeeded empty response, not missing auth."
    opt_h9j2f7d3: "Incorrect: 304 is for conditional cache validation, not OAuth failure."
  explanation_summary: "Protected remote MCP servers reject missing OAuth 2.0 headers with 401 Unauthorized."
  grading_source_refs:
    - { ref_type: doc_slug, ref_value: "mcp/oauth", scope_constraint: standard }
`,
    'assets/ccarp_oauth_quiz_2.yaml': `asset_id: ccarp_oauth_quiz_2
lesson_id: ccarp-enterprise-lesson
widget_kind: concept_check
title: "CCAR-P Streaming Check 2"
check_id: chk_ccarp_q2
check_kind: single_choice
covers_beat_id: oauth_stream_step
task_statement_ids: [ccarp-enterprise-oauth]
source_refs:
  - { ref_type: doc_slug, ref_value: "platform/messages-streaming", scope_constraint: standard }
prompt_markdown: "Which SSE event type delivers each incremental text chunk during Messages API streaming?"
options:
  - { option_id: opt_m4p8r2t6, label: "The ping frame" }
  - { option_id: opt_n9q3v7w5, label: "The message_stop event line" }
  - { option_id: opt_b6c2f8k4, label: "The content_block_delta event" }
  - { option_id: opt_d5g7h3j9, label: "The message_start header, before any output" }
server_only:
  correct_option_ids: [opt_b6c2f8k4]
  per_option_rationales:
    opt_m4p8r2t6: "Incorrect: ping frames only keep the SSE connection open."
    opt_n9q3v7w5: "Incorrect: message_stop closes the response stream at the end."
    opt_b6c2f8k4: "Correct: content_block_delta carries incremental output text."
    opt_d5g7h3j9: "Incorrect: message_start initializes metadata without text chunks."
  explanation_summary: "Clients read content_block_delta events to render streamed text as it arrives."
  grading_source_refs:
    - { ref_type: doc_slug, ref_value: "platform/messages-streaming", scope_constraint: standard }
`,
    'assets/ccarp_oauth_quiz_3.yaml': `asset_id: ccarp_oauth_quiz_3
lesson_id: ccarp-enterprise-lesson
widget_kind: concept_check
title: "CCAR-P Streaming Check 3"
check_id: chk_ccarp_q3
check_kind: single_choice
covers_beat_id: oauth_stream_step
task_statement_ids: [ccarp-enterprise-oauth]
source_refs:
  - { ref_type: doc_slug, ref_value: "mcp/oauth", scope_constraint: standard }
prompt_markdown: "When preparing for CCAR-P remote MCP hosting, where does the client send its OAuth bearer value?"
options:
  - { option_id: opt_q8w2x4z6, label: "In the Authorization header" }
  - { option_id: opt_p3r7t5v9, label: "In a URL hash tag" }
  - { option_id: opt_f5g9h2k7, label: "Inside an SSE comment line" }
  - { option_id: opt_c4d8m6n3, label: "Inside the response body, after shutdown" }
server_only:
  correct_option_ids: [opt_q8w2x4z6]
  per_option_rationales:
    opt_q8w2x4z6: "Correct: OAuth 2.0 bearer credentials go in the HTTP Authorization header."
    opt_p3r7t5v9: "Incorrect: URL fragments are never sent to the server in HTTP requests."
    opt_f5g9h2k7: "Incorrect: SSE comments are server-to-client keep-alive lines."
    opt_c4d8m6n3: "Incorrect: authentication must be sent on the outbound request."
  explanation_summary: "Clients present OAuth 2.0 bearer credentials in the HTTP Authorization request header."
  grading_source_refs:
    - { ref_type: doc_slug, ref_value: "mcp/oauth", scope_constraint: standard }
`,
  };
}

function buildMinimalCcdvPSubsetFiles(): Record<string, string> {
  return {
    'release-manifest.yaml': `schema_version: 1
version_label: local-ccdv-p-check-v1
pinecone_namespace: ccdv-p-local-v1
syllabus: syllabus.yaml
lessons:
  - lessons/ccdvp-caching-lesson.yaml
widget_assets:
  - assets/ccdvp_cache_prefix_lab.yaml
  - assets/ccdvp_cache_quiz_1.yaml
  - assets/ccdvp_cache_quiz_2.yaml
  - assets/ccdvp_cache_quiz_3.yaml
topic_tests: []
mock_exams: []
approvals: approvals.yaml
`,
    'syllabus.yaml': `syllabus_scope: subset
course_id: ccdv-p-v1.0
title: Developer – Professional Local Check
exam_code: CCDV-P
exam_guide_version: "1.0"
summary: Compact Developer – Professional subset syllabus covering an 8th Exam Domain without a registered contract.
exam_domains:
  - { domain_id: ccdvp-d8, title: "Production Reliability & Caching", weight_percent: 12, display_order: 1 }
task_statements:
  - task_statement_id: ccdvp-cache-prefixes
    domain_id: ccdvp-d8
    title: "Optimize repeated prefix reuse across streaming production services"
    learner_label: "Keeping repeated request prefixes stable in production services"
    description: "Place stable instructions ahead of dynamic turns across streaming workloads."
    exam_guide_version: "1.0"
    is_v1_2_addition: false
    display_order: 1
topics:
  - topic_id: ccdvp-topic-caching
    domain_id: ccdvp-d8
    title: "Production Caching"
    summary: "Keep request prefixes stable across consecutive calls."
    task_statement_ids: [ccdvp-cache-prefixes]
    display_order: 1
out_of_scope_rules: []
`,
    'lessons/ccdvp-caching-lesson.yaml': `lesson_id: ccdvp-caching-lesson
topic_id: ccdvp-topic-caching
title: "Production Prefix Stability"
learner_title: "Keeping prefixes stable in production"
slug: ccdvp-caching-lesson
display_order: 1
is_lab: false
learning_goal: "Structure streaming production requests so stable prefixes precede per-turn input."
summary: "Compact Developer – Professional lesson validating ccdv-p without a registered contract."
task_statement_ids: [ccdvp-cache-prefixes]
v1_2_flags: []
core_source_refs:
  - { ref_type: doc_slug, ref_value: "exam-guide/ccdv-p-v1.0", scope_constraint: standard }
  - { ref_type: doc_slug, ref_value: "platform/messages-streaming", scope_constraint: standard }
out_of_scope_guardrails: []
widget_asset_ids:
  - ccdvp_cache_prefix_lab
quiz_asset_ids:
  - ccdvp_cache_quiz_1
  - ccdvp_cache_quiz_2
  - ccdvp_cache_quiz_3
teaching_beats:
  - beat_id: prefix_order_step
    title: "Order static instructions ahead of live request data"
    target_concept: "Place stable rules ahead of changing timestamps so prefix reuse stays intact."
    exam_traps: []
    check_goal: "Pick the prefix ordering that maximizes reuse."
    asset_ids: [ccdvp_cache_prefix_lab]
    learner:
      title: "Keep repeated prefixes steady"
      explain: "When consecutive requests share long instructions, placing changing timestamps or user text at the top breaks prefix reuse for everything after them."
      try_it: "Pick a guess, click Run, and compare both placements."
      opener: "Which placement lets the second request reuse the first prefix?"
      starters:
        - "Why does an early timestamp break reuse?"
        - "Where should per-turn text go?"
        - "Does streaming change prefix order?"
`,
    'assets/ccdvp_cache_prefix_lab.yaml': `asset_id: ccdvp_cache_prefix_lab
lesson_id: ccdvp-caching-lesson
widget_kind: what_if_lab
title: "Place live request timestamps"
task_statement_ids: [ccdvp-cache-prefixes]
source_refs:
  - { ref_type: doc_slug, ref_value: "exam-guide/ccdv-p-v1.0", scope_constraint: standard }
lab:
  form: guess_and_run
  goal: "Keep the shared instructions reusable across consecutive streamed requests."
  controls:
    - type: options
      id: timestamp_slot
      label: "Where the request timestamp goes"
      start: before_rules
      options:
        - { id: before_rules, label: "Before the shared instructions" }
        - { id: after_rules, label: "After the shared instructions" }
  guess:
    label: "What happens on the second request?"
    options:
      - { id: reused, label: "The shared instructions are reused" }
      - { id: reread, label: "Everything is read from scratch" }
  rows:
    - id: prefix_row
      title: "Second request prefix match"
      outcomes:
        - when: { timestamp_slot: before_rules }
          right: false
          text: "The changing timestamp sits first, forcing the shared instructions to be read again."
        - when: { timestamp_slot: after_rules }
          right: true
          text: "The shared instructions stay identical at the start and are reused."
  results:
    - when: { prefix_row: false }
      line: "The prefix broke early."
      why: "Any change near the start invalidates everything that follows it."
    - when: { prefix_row: true }
      line: "The stable prefix was reused."
      why: "Keeping changing values after static instructions preserves prefix reuse."
`,
    'assets/ccdvp_cache_quiz_1.yaml': `asset_id: ccdvp_cache_quiz_1
lesson_id: ccdvp-caching-lesson
widget_kind: concept_check
title: "Prefix Reuse Check 1"
check_id: chk_ccdvp_q1
check_kind: single_choice
covers_beat_id: prefix_order_step
task_statement_ids: [ccdvp-cache-prefixes]
source_refs:
  - { ref_type: doc_slug, ref_value: "exam-guide/ccdv-p-v1.0", scope_constraint: standard }
prompt_markdown: "Where should per-request timestamps sit relative to static instructions?"
options:
  - { option_id: opt_k7m2p9x4, label: "Ahead of the static rules" }
  - { option_id: opt_v3n8q5r2, label: "After the static rules" }
  - { option_id: opt_w4c6t1b8, label: "Inside the HTTP method verb" }
  - { option_id: opt_h9j2f7d3, label: "Interleaved between each static sentence" }
server_only:
  correct_option_ids: [opt_v3n8q5r2]
  per_option_rationales:
    opt_k7m2p9x4: "Incorrect: placing a timestamp first invalidates the prefix after it."
    opt_v3n8q5r2: "Correct: placing changing values after static rules keeps the prefix stable."
    opt_w4c6t1b8: "Incorrect: HTTP method verbs do not carry prompt timestamps."
    opt_h9j2f7d3: "Incorrect: interleaving changing text breaks prefix matching immediately."
  explanation_summary: "Place dynamic per-request fields after static instructions so prefixes stay reusable."
  grading_source_refs:
    - { ref_type: doc_slug, ref_value: "exam-guide/ccdv-p-v1.0", scope_constraint: standard }
`,
    'assets/ccdvp_cache_quiz_2.yaml': `asset_id: ccdvp_cache_quiz_2
lesson_id: ccdvp-caching-lesson
widget_kind: concept_check
title: "Prefix Reuse Check 2"
check_id: chk_ccdvp_q2
check_kind: single_choice
covers_beat_id: prefix_order_step
task_statement_ids: [ccdvp-cache-prefixes]
source_refs:
  - { ref_type: doc_slug, ref_value: "exam-guide/ccdv-p-v1.0", scope_constraint: standard }
prompt_markdown: "What happens when the first block in a cached prompt changes between two calls?"
options:
  - { option_id: opt_m4p8r2t6, label: "Only the final turn is reread" }
  - { option_id: opt_n9q3v7w5, label: "Later blocks still match automatically" }
  - { option_id: opt_b6c2f8k4, label: "Every following block is reread" }
  - { option_id: opt_d5g7h3j9, label: "The API rejects the HTTP call with 409" }
server_only:
  correct_option_ids: [opt_b6c2f8k4]
  per_option_rationales:
    opt_m4p8r2t6: "Incorrect: prefix matching stops at the first difference."
    opt_n9q3v7w5: "Incorrect: changing an early block invalidates downstream cached segments."
    opt_b6c2f8k4: "Correct: prefix caching requires an exact match from the start."
    opt_d5g7h3j9: "Incorrect: a cache miss still succeeds normally without returning 409."
  explanation_summary: "Changing an early block invalidates cached prefix reuse for everything after it."
  grading_source_refs:
    - { ref_type: doc_slug, ref_value: "exam-guide/ccdv-p-v1.0", scope_constraint: standard }
`,
    'assets/ccdvp_cache_quiz_3.yaml': `asset_id: ccdvp_cache_quiz_3
lesson_id: ccdvp-caching-lesson
widget_kind: concept_check
title: "Prefix Reuse Check 3"
check_id: chk_ccdvp_q3
check_kind: single_choice
covers_beat_id: prefix_order_step
task_statement_ids: [ccdvp-cache-prefixes]
source_refs:
  - { ref_type: doc_slug, ref_value: "platform/messages-streaming", scope_constraint: standard }
prompt_markdown: "Which parts belong first in a request built for repeated prefix reuse?"
options:
  - { option_id: opt_q8w2x4z6, label: "Unchanging tools and policy rules" }
  - { option_id: opt_p3r7t5v9, label: "Random per-call trace identifiers" }
  - { option_id: opt_f5g9h2k7, label: "Current queue counts and clocks" }
  - { option_id: opt_c4d8m6n3, label: "Each user's newest message text, at line one" }
server_only:
  correct_option_ids: [opt_q8w2x4z6]
  per_option_rationales:
    opt_q8w2x4z6: "Correct: static tools and policy instructions belong at the start."
    opt_p3r7t5v9: "Incorrect: random IDs at the start invalidate every subsequent block."
    opt_f5g9h2k7: "Incorrect: live metrics change each call and belong after static content."
    opt_c4d8m6n3: "Incorrect: per-turn user input changes every call and belongs last."
  explanation_summary: "Put static tool definitions and instructions ahead of changing turn data."
  grading_source_refs:
    - { ref_type: doc_slug, ref_value: "platform/messages-streaming", scope_constraint: standard }
`,
  };
}

function buildMinimalCcarFSubsetFiles(params: {
  lessonText?: string;
  extraSourceRefs?: string[];
}): Record<string, string> {
  const extraRefsYaml = (params.extraSourceRefs ?? [])
    .map((ref) => `  - { ref_type: doc_slug, ref_value: "${ref}", scope_constraint: standard }`)
    .join('\n');

  return {
    'release-manifest.yaml': `schema_version: 1
version_label: local-ccar-f-sec17-check-v1
pinecone_namespace: ccar-f-local-v1
syllabus: syllabus.yaml
lessons:
  - lessons/topic-1-1-lesson-1.yaml
widget_assets:
  - assets/asset_ccarf_check_lab.yaml
  - assets/asset_ccarf_quiz_1.yaml
  - assets/asset_ccarf_quiz_2.yaml
  - assets/asset_ccarf_quiz_3.yaml
topic_tests: []
mock_exams: []
approvals: approvals.yaml
`,
    'syllabus.yaml': `syllabus_scope: subset
course_id: ccar-f-v1.2
title: CCAR-F Section 17 Check
exam_code: CCA-F
exam_guide_version: "1.2"
summary: Minimal CCAR-F subset syllabus for verifying all built-in Section 17 exclusions.
exam_domains:
  - { domain_id: d1, title: "Agentic Architecture & Orchestration", weight_percent: 27, display_order: 1 }
task_statements:
  - task_statement_id: "1.1"
    domain_id: d1
    title: "Design and implement agentic loops"
    description: "Run tools and inspect stop_reason."
    exam_guide_version: "1.2"
    is_v1_2_addition: false
    display_order: 1
topics:
  - topic_id: topic-1-1
    domain_id: d1
    title: "The agentic loop"
    summary: "Check Section 17 rules."
    task_statement_ids: ["1.1"]
    display_order: 1
out_of_scope_rules:
  - rule_id: sample_guard
    title: "Out of scope"
    section_ref: "CCAR-F v1.2 §17"
    description: "Stay in scope."
    redirect_concept: "Agentic loops"
    keywords: [unrelated_cloud_billing]
`,
    'lessons/topic-1-1-lesson-1.yaml': `lesson_id: topic-1-1-lesson-1
topic_id: topic-1-1
title: "Topic 1.1 · Lesson 1: Scope Check"
learner_title: "Scope check lesson"
slug: topic-1-1-lesson-1-scope-check
display_order: 1
is_lab: false
learning_goal: "Verify Architect Foundations Section 17 scope enforcement."
summary: "${(params.lessonText ?? 'Verify standard Architect Foundations agentic loop handling.').replace(/"/g, '\\"')}"
task_statement_ids: ["1.1"]
v1_2_flags: []
core_source_refs:
  - { ref_type: doc_slug, ref_value: "platform/handle-tool-calls", scope_constraint: standard }${extraRefsYaml ? `\n${extraRefsYaml}` : ''}
out_of_scope_guardrails: []
widget_asset_ids:
  - asset_ccarf_check_lab
quiz_asset_ids:
  - asset_ccarf_quiz_1
  - asset_ccarf_quiz_2
  - asset_ccarf_quiz_3
teaching_beats:
  - beat_id: beat_1
    title: "Step 1"
    target_concept: "Check agentic loop stop_reason handling."
    exam_traps: []
    check_goal: "Inspect tool_use vs end_turn."
    asset_ids: [asset_ccarf_check_lab]
    learner:
      title: "Check stop_reason handling"
      explain: "Check stop_reason after every reply to decide whether to run a tool or stop."
      try_it: "Pick a guess, click Run, and compare both choices."
      opener: "Which branch runs the tool?"
      starters: ["Why check stop_reason?", "When does the loop end?", "Who runs the tool?"]
`,
    'assets/asset_ccarf_check_lab.yaml': `asset_id: asset_ccarf_check_lab
lesson_id: topic-1-1-lesson-1
widget_kind: what_if_lab
title: "Branch on stop_reason"
task_statement_ids: ["1.1"]
source_refs:
  - { ref_type: doc_slug, ref_value: "platform/handle-tool-calls", scope_constraint: standard }
lab:
  form: guess_and_run
  goal: "Stop when Claude finishes and run the tool when requested."
  controls:
    - type: options
      id: stop_branch
      label: "When stop_reason is tool_use"
      start: stop_now
      options:
        - { id: stop_now, label: "Return text and exit" }
        - { id: run_tool, label: "Run the tool and send tool_result" }
  guess:
    label: "What happens next?"
    options:
      - { id: works, label: "The loop finishes the request" }
      - { id: stalls, label: "The tool never runs" }
  rows:
    - id: loop_row
      title: "Tool call request"
      outcomes:
        - when: { stop_branch: stop_now }
          right: false
          text: "Exiting early leaves the tool call unanswered."
        - when: { stop_branch: run_tool }
          right: true
          text: "Running the tool and sending tool_result lets Claude finish."
  results:
    - when: { loop_row: false }
      line: "The tool never ran."
      why: "A tool_use stop_reason requires running the tool before stopping."
    - when: { loop_row: true }
      line: "The loop completed cleanly."
      why: "Sending tool_result lets Claude produce the final answer."
`,
    'assets/asset_ccarf_quiz_1.yaml': `asset_id: asset_ccarf_quiz_1
lesson_id: topic-1-1-lesson-1
widget_kind: concept_check
title: "Scope Check Quiz 1"
check_id: chk_ccarf_q1
check_kind: single_choice
covers_beat_id: beat_1
task_statement_ids: ["1.1"]
source_refs:
  - { ref_type: doc_slug, ref_value: "platform/handle-tool-calls", scope_constraint: standard }
prompt_markdown: "Which stop_reason tells your program to execute a requested tool?"
options:
  - { option_id: opt_k7m2p9x4, label: "end_turn" }
  - { option_id: opt_v3n8q5r2, label: "tool_use" }
  - { option_id: opt_w4c6t1b8, label: "stop_sequence value" }
  - { option_id: opt_h9j2f7d3, label: "max_tokens, when output is cut off" }
server_only:
  correct_option_ids: [opt_v3n8q5r2]
  per_option_rationales:
    opt_k7m2p9x4: "Incorrect: end_turn means Claude finished without requesting a tool."
    opt_v3n8q5r2: "Correct: tool_use signals that your program should run the tool."
    opt_w4c6t1b8: "Incorrect: stop_sequence means a custom stop string was matched."
    opt_h9j2f7d3: "Incorrect: max_tokens means output hit the configured token cap."
  explanation_summary: "Inspect stop_reason for tool_use to detect pending tool calls."
  grading_source_refs:
    - { ref_type: doc_slug, ref_value: "platform/handle-tool-calls", scope_constraint: standard }
`,
    'assets/asset_ccarf_quiz_2.yaml': `asset_id: asset_ccarf_quiz_2
lesson_id: topic-1-1-lesson-1
widget_kind: concept_check
title: "Scope Check Quiz 2"
check_id: chk_ccarf_q2
check_kind: single_choice
covers_beat_id: beat_1
task_statement_ids: ["1.1"]
source_refs:
  - { ref_type: doc_slug, ref_value: "platform/handle-tool-calls", scope_constraint: standard }
prompt_markdown: "Who executes a client tool listed in Claude's tool_use block?"
options:
  - { option_id: opt_m4p8r2t6, label: "The model" }
  - { option_id: opt_n9q3v7w5, label: "A browser cookie" }
  - { option_id: opt_b6c2f8k4, label: "Your application code" }
  - { option_id: opt_d5g7h3j9, label: "An automatic retry cache, inside Claude" }
server_only:
  correct_option_ids: [opt_b6c2f8k4]
  per_option_rationales:
    opt_m4p8r2t6: "Incorrect: Claude asks for the tool call but does not run it."
    opt_n9q3v7w5: "Incorrect: browser cookies do not execute backend tools."
    opt_b6c2f8k4: "Correct: your application executes the tool and sends tool_result."
    opt_d5g7h3j9: "Incorrect: caching does not execute client-defined tools."
  explanation_summary: "Your application executes client tools and sends back tool_result blocks."
  grading_source_refs:
    - { ref_type: doc_slug, ref_value: "platform/handle-tool-calls", scope_constraint: standard }
`,
    'assets/asset_ccarf_quiz_3.yaml': `asset_id: asset_ccarf_quiz_3
lesson_id: topic-1-1-lesson-1
widget_kind: concept_check
title: "Scope Check Quiz 3"
check_id: chk_ccarf_q3
check_kind: single_choice
covers_beat_id: beat_1
task_statement_ids: ["1.1"]
source_refs:
  - { ref_type: doc_slug, ref_value: "platform/handle-tool-calls", scope_constraint: standard }
prompt_markdown: "Which stop_reason means Claude completed its response normally?"
options:
  - { option_id: opt_q8w2x4z6, label: "The end_turn status" }
  - { option_id: opt_p3r7t5v9, label: "The tool_use tag" }
  - { option_id: opt_f5g9h2k7, label: "The pause_turn continuation flag" }
  - { option_id: opt_c4d8m6n3, label: "The max_tokens cap, cutting off output" }
server_only:
  correct_option_ids: [opt_q8w2x4z6]
  per_option_rationales:
    opt_q8w2x4z6: "Correct: end_turn means Claude completed its turn normally."
    opt_p3r7t5v9: "Incorrect: tool_use means Claude is waiting for a tool result."
    opt_f5g9h2k7: "Incorrect: pause_turn pauses a long-running server turn."
    opt_c4d8m6n3: "Incorrect: max_tokens indicates truncated output."
  explanation_summary: "A normal completed assistant turn returns stop_reason end_turn."
  grading_source_refs:
    - { ref_type: doc_slug, ref_value: "platform/handle-tool-calls", scope_constraint: standard }
`,
  };
}

describe('Author guide generated contract reference freshness (#204)', () => {
  it('matches generateContractReferenceMarkdown() byte-for-byte and excludes test-only demo-f', () => {
    const guideMarkdown = fs.readFileSync(AUTHOR_GUIDE_PATH, 'utf8');
    const embedded = extractEmbeddedContractReference(guideMarkdown);
    const generated = generateContractReferenceMarkdown();

    expect(embedded).toBe(generated);

    // Excludes test-only demo-f even under Vitest (NODE_ENV === 'test')
    expect(process.env.NODE_ENV).toBe('test');
    expect(generated).not.toMatch(/demo-f|DEMO-F|demof-|demof_|Claude Certified Demo/i);

    // Reflects all production exams & registered production contracts
    for (const exam of listProductionExams()) {
      expect(generated).toContain(`\`${exam.code}\``);
      expect(generated).toContain(exam.fullName);
    }

    const ccarf = getDefaultCcarFContract();
    expect(listProductionExamContracts()).toEqual([
      ccarf,
      getExamContract('ccdv-f', '1.1'),
      getExamContract('ccar-p', '1.1'),
      getExamContract('ccdv-p', '1.0'),
    ]);
    expect(generated).toContain(ccarf.blueprintLabel);
    expect(generated).toContain(ccarf.courseSummary);
    expect(generated).toContain(ccarf.guide.docSlug);
    expect(generated).toContain(ccarf.guide.checkedDate);
    expect(generated).toContain(`$${ccarf.feeUsd}`);
    for (const mock of ccarf.plannedMocks) {
      expect(generated).toContain(`\`${mock.formId}\` (${mock.title})`);
    }
    for (const coldId of ccarf.coldBaselineFormIds) {
      expect(generated).toContain(`\`${coldId}\``);
    }
    for (const domain of ccarf.examDomains) {
      expect(generated).toContain(`\`${domain.domainId}\``);
      expect(generated).toContain(`\`${domain.code}\``);
      expect(generated).toContain(`${domain.weightPercent}%`);
      expect(generated).toContain(`| ${domain.plannedTopicCount} |`);
      if (domain.taskStatementRange) {
        expect(generated).toContain(`\`${domain.taskStatementRange}\``);
      }
    }
    for (const ts of ccarf.taskStatements) {
      expect(generated).toContain(`\`${ts.taskStatementId}\``);
    }
    for (const rule of ccarf.offLimitsPolicy.contentScannerPatterns) {
      expect(generated).toContain(`\`${rule.ruleId}\``);
    }
    for (const rule of ccarf.offLimitsPolicy.excludedUrlSubtreeRules) {
      expect(generated).toContain(`\`${rule.ruleId}\``);
    }
    for (const item of ccarf.offLimitsPolicy.aboutExamExclusions) {
      expect(generated).toContain(`\`${item.id}\``);
    }
    expect(generated).toContain(`**Exam word patterns (${ccarf.examWordPatterns.length}):**`);
    for (const spec of ccarf.examWordPatterns) {
      expect(generated).toContain(`\`${spec.word}\``);
    }
    for (const slug of ccarf.allowedDocSlugs) {
      expect(generated).toContain(`\`${slug}\``);
    }
    // Zero private sample-question fingerprint SHA-256 values in public guide
    expect(generated).not.toMatch(/[a-f0-9]{64}/);
    expect(generated).toContain(`\`${ccarf.sampleFingerprintCount}\` sample-question fingerprints`);
    expect(generated).toContain(`\`${ccarf.goldenRetrievalQueries.length}\` golden retrieval queries`);
  });

  it('covers the Developer Foundations contract and its authoring rules (#232)', () => {
    const generated = generateContractReferenceMarkdown();
    const block = generated.slice(generated.indexOf('CCDV-F v1.1'));
    const contract = getExamContract('ccdv-f', '1.1');
    for (const domain of contract.examDomains) {
      expect(block).toContain(`\`${domain.domainId}\``);
      expect(block).toContain(domain.title);
    }
    expect(contract.taskStatements).toHaveLength(24);
    for (const ts of contract.taskStatements) {
      expect(block).toContain(`\`${ts.taskStatementId}\``);
      expect(block).toContain(ts.title);
      expect(block).toContain(ts.learner_label!);
    }
    for (const rule of [
      '**ID prefixes:**',
      '**60-character save keys:**',
      '**Plain labels:**',
      '**Study order:**',
      '**Cross-domain Topics:**',
      '**Earlier-Topic remediation:**',
      '`pnpm content:cli validate --exam ccdv-f --public-only`',
      '`out_of_scope_rules` optional (may be empty `[]`)',
      '`--release-profile hidden_course`',
    ]) {
      expect(block, rule).toContain(rule);
    }
  });

  it('produces byte-for-byte identical output in a normal shell (NODE_ENV unset) and passes --check', () => {
    const stdoutRun = runTsxInNormalShell('scripts/generate-contract-reference.ts', []);
    expect(stdoutRun.status).toBe(0);
    expect(stdoutRun.stderr).toBe('');

    const shellOutput = stdoutRun.stdout.replace(/\r?\n$/, '');
    const vitestOutput = generateContractReferenceMarkdown();
    const guideEmbedded = extractEmbeddedContractReference(
      fs.readFileSync(AUTHOR_GUIDE_PATH, 'utf8')
    );

    expect(shellOutput).toBe(vitestOutput);
    expect(shellOutput).toBe(guideEmbedded);

    const checkRun = runTsxInNormalShell('scripts/generate-contract-reference.ts', ['--check']);
    expect(checkRun.status).toBe(0);
  });
});

describe('Author guide standalone ccdv-f example & multi-exam public-only validation (#204)', () => {
  it('validates the example Lesson against the real Developer Foundations syllabus by following Option D (#232)', async () => {
    const topicFolder = '$1/ccdvf-requests/';
    const files: Record<string, string> = {};
    for (const [rel, text] of extractStandaloneExampleFiles(fs.readFileSync(AUTHOR_GUIDE_PATH, 'utf8'), 'ccdv-f')) {
      files[rel.replace(/^(lessons|assets)\//, topicFolder)] = text
        .replace(/\b(lessons|assets)\//g, topicFolder)
        .replaceAll('ccdvf-topic-streaming', 'ccdvf-requests')
        .replaceAll('ccdvf-stream-events', 'ccdvf-messages-api-mechanics');
    }
    files['syllabus.yaml'] = fs.readFileSync(
      path.join(REPO_ROOT, 'content/courses/ccdv-f/syllabus.yaml'),
      'utf8'
    );

    const report = await validateContentRelease({
      publicDir: await createTempReleaseDir('introspect-ccdvf-option-d-', files),
      publicOnly: true,
      exam: 'ccdv-f',
    });
    expect(report.blockers).toEqual([]);
    expect(report.summary).toMatchObject({ topics: 11, lessons: 1, widgetAssets: 4 });
  });

  it('extracts a complete, copy-clean standalone ccdv-f example with prefixed IDs, learner_label, topic_study_order, and empty out_of_scope_rules', () => {
    const guideMarkdown = fs.readFileSync(AUTHOR_GUIDE_PATH, 'utf8');
    const files = extractStandaloneExampleFiles(guideMarkdown, 'ccdv-f');

    expect([...files.keys()].sort()).toEqual([
      'assets/ccdvf_stream_events_lab.yaml',
      'assets/ccdvf_stream_quiz_1.yaml',
      'assets/ccdvf_stream_quiz_2.yaml',
      'assets/ccdvf_stream_quiz_3.yaml',
      'lessons/ccdvf-streaming-lesson.yaml',
      'release-manifest.yaml',
      'syllabus.yaml',
    ]);

    const syllabusYaml = files.get('syllabus.yaml')!;
    const syllabus = parseYaml(syllabusYaml) as {
      syllabus_scope: string;
      exam_code: string;
      exam_domains: Array<{ domain_id: string }>;
      task_statements: Array<{ task_statement_id: string; learner_label?: string }>;
      topics: Array<{ topic_id: string }>;
      topic_study_order?: string[];
      out_of_scope_rules: unknown[];
    };
    expect(syllabus.syllabus_scope).toBe('subset');
    expect(syllabus.exam_code).toBe('ccdv-f');
    expect(syllabus.out_of_scope_rules).toEqual([]);
    expect(syllabus.exam_domains.some((d) => d.domain_id === 'ccdvf-d6')).toBe(true);
    expect(syllabus.topic_study_order).toEqual(['ccdvf-topic-oauth', 'ccdvf-topic-streaming']);
    for (const ts of syllabus.task_statements) {
      expect(ts.task_statement_id.startsWith('ccdvf-')).toBe(true);
      expect(typeof ts.learner_label).toBe('string');
      expect(ts.learner_label!.trim().length).toBeGreaterThan(0);
      expect(ts.learner_label).not.toMatch(/[\r\n]/);
      expect(ts.learner_label).not.toMatch(PREFIXED_EXAM_ID_RE);
      expect(
        checkLearnerStringForBannedTerms(
          { text: ts.learner_label!, followedByInterpolation: false },
          { tokenPolicy: 'api-economics' }
        )
      ).toEqual([]);
    }

    // Lesson YAML meets the author guide's 60-120 word explain window & passes copy scanner
    const lessonYaml = files.get('lessons/ccdvf-streaming-lesson.yaml')!;
    const lessonObj = parseYaml(lessonYaml) as {
      teaching_beats: Array<{ beat_id: string; learner: { explain: string } }>;
    };
    for (const beat of lessonObj.teaching_beats) {
      expect(beat.beat_id).not.toMatch(PREFIXED_EXAM_ID_RE);
      const explainWords = beat.learner.explain.trim().split(/\s+/).length;
      expect(explainWords).toBeGreaterThanOrEqual(60);
      expect(explainWords).toBeLessThanOrEqual(120);
    }
    const lessonCopyScan = scanLessonYamlForBannedTerms(
      'lessons/ccdvf-streaming-lesson.yaml',
      lessonYaml
    );
    expect(lessonCopyScan.violations).toEqual([]);

    // Syllabus learner strings pass copy scanner with zero prefixed exam IDs
    for (const entry of extractLearnerStringsFromSyllabusYaml('syllabus.yaml', syllabusYaml)) {
      expect(entry.text).not.toMatch(PREFIXED_EXAM_ID_RE);
      expect(
        checkLearnerStringForBannedTerms(entry, { tokenPolicy: 'api-economics' })
      ).toEqual([]);
    }

    // Lab YAML matches GuessAndRunLabSchema and passes full production A2UI + RPC dry-run
    const labDoc = parseYaml(files.get('assets/ccdvf_stream_events_lab.yaml')!) as {
      asset_id: string;
      lab: unknown;
    };
    expect(labDoc.asset_id).toMatch(/^ccdvf_[a-z0-9]+(?:_[a-z0-9]+)*$/);
    expect(`stage_${labDoc.asset_id}`.length).toBeLessThanOrEqual(60);
    expect(`inline_${labDoc.asset_id}`.length).toBeLessThanOrEqual(60);
    expect(GuessAndRunLabSchema.safeParse(labDoc.lab).success).toBe(true);
    const labDryRun = runWidgetAssetQaDryRun(labDoc as unknown as WidgetAssetDocument, 'ccdvf-d1');
    expect(labDryRun.errors).toEqual([]);
    expect(labDryRun.ok).toBe(true);

    // Every quiz asset passes full production ConceptCheck A2UI compilation + RPC dry-run
    for (const quizPath of [
      'assets/ccdvf_stream_quiz_1.yaml',
      'assets/ccdvf_stream_quiz_2.yaml',
      'assets/ccdvf_stream_quiz_3.yaml',
    ]) {
      const quizDoc = parseYaml(files.get(quizPath)!) as unknown as WidgetAssetDocument;
      const quizDryRun = runWidgetAssetQaDryRun(quizDoc, 'ccdvf-d1');
      expect(quizDryRun.errors).toEqual([]);
      expect(quizDryRun.ok).toBe(true);
    }

    // Zero learner-copy-scanner violations across extracted widget assets,
    // and zero prefixed exam IDs leaked into learner-facing strings
    for (const [relPath, yamlText] of files) {
      if (!relPath.startsWith('assets/')) continue;
      const assetObj = parseYaml(yamlText) as {
        asset_id: string;
        title?: string;
        prompt_markdown?: string;
        options?: Array<{ label?: string; detail?: string }>;
        lab?: unknown;
      };
      expect(`stage_${assetObj.asset_id}`.length).toBeLessThanOrEqual(60);
      expect(`inline_${assetObj.asset_id}`.length).toBeLessThanOrEqual(60);

      const strings = extractLearnerStringsFromAssetYaml(relPath, yamlText);
      const violations = strings.flatMap((entry) =>
        checkLearnerStringForBannedTerms(entry, { tokenPolicy: 'api-economics' }).map(
          (rule) => `${relPath}: ${rule} -> "${entry.text}"`
        )
      );
      expect(violations).toEqual([]);

      const learnerVisibleTexts: string[] = [
        ...(typeof assetObj.title === 'string' ? [assetObj.title] : []),
        ...(typeof assetObj.prompt_markdown === 'string' ? [assetObj.prompt_markdown] : []),
        ...(assetObj.options ?? []).flatMap((opt) =>
          [opt.label, opt.detail].filter((v): v is string => typeof v === 'string')
        ),
        ...collectLabTexts(assetObj.lab).map((t) => t.text),
      ];
      for (const text of learnerVisibleTexts) {
        expect(text).not.toMatch(PREFIXED_EXAM_ID_RE);
      }
    }
  });

  it('validates the extracted standalone ccdv-f example via validateContentRelease and content-cli in a normal shell', async () => {
    const guideMarkdown = fs.readFileSync(AUTHOR_GUIDE_PATH, 'utf8');
    const files = extractStandaloneExampleFiles(guideMarkdown, 'ccdv-f');
    const dir = await createTempReleaseDir('introspect-ccdvf-guide-', files);

    const report = await validateContentRelease({
      publicDir: dir,
      publicOnly: true,
    });
    expect(report.blockers).toEqual([]);
    expect(report.ok).toBe(true);

    const cliRun = runTsxInNormalShell('scripts/content-cli.ts', [
      'validate',
      '--public-only',
      '--dir',
      dir,
    ]);
    expect(cliRun.status).toBe(0);
    const parsedCli = JSON.parse(cliRun.stdout) as { ok: boolean; blockers: unknown[] };
    expect(parsedCli.ok).toBe(true);
    expect(parsedCli.blockers).toEqual([]);
  });

  it('validates the standalone ccdv-p example with questions that have several right answers (#275)', async () => {
    const files = extractStandaloneExampleFiles(
      fs.readFileSync(AUTHOR_GUIDE_PATH, 'utf8'),
      'ccdv-p'
    );
    const dir = await createTempReleaseDir('introspect-ccdvp-guide-', files);
    const report = await validateContentRelease({ publicDir: dir, exam: 'ccdv-p' });
    expect(report.blockers).toEqual([]);
    expect(report.ok).toBe(true);
    const loaded = await loadContentRelease({ dir, requireApprovals: false });
    expect(loaded.topicTests.flatMap((form) => form.items.map((item) => item.pick_count))).toEqual([
      2, 3,
    ]);

    const cliRun = runTsxInNormalShell('scripts/content-cli.ts', [
      'validate',
      '--exam',
      'ccdv-p',
      '--dir',
      dir,
    ]);
    expect(cliRun.status).toBe(0);
    expect(JSON.parse(cliRun.stdout)).toMatchObject({ ok: true, blockers: [] });

    // The same questions are refused by an exam without them.
    const architect = new Map(
      [...files].map(([name, text]) => [
        name.replaceAll('ccdvp', 'ccarp'),
        text
          .replaceAll('ccdvp', 'ccarp')
          .replaceAll('ccdv-p-v1.0', 'ccar-p-v1.1')
          .replaceAll('exam_code: ccdv-p', 'exam_code: ccar-p')
          .replaceAll('exam_guide_version: "1.0"', 'exam_guide_version: "1.1"'),
      ])
    );
    const refused = await validateContentRelease({
      publicDir: await createTempReleaseDir('introspect-ccarp-guide-', architect),
      exam: 'ccar-p',
    });
    expect(
      refused.blockers
        .filter((b) => b.code === 'MULTIPLE_RESPONSE_NOT_ALLOWED_BY_CONTRACT')
        .map((b) => /^Item "([^"]+)"/.exec(b.message)?.[1])
    ).toEqual(['ccarp-q-example-01', 'ccarp-q-example-02']);
  });

  it('validates public-only subsets for ccar-p, ccdv-p, and ccar-f in a normal shell while unregistered contracts still throw and demo-f is rejected outside tests', async () => {
    // 1. ccar-p with CCAR-P, streaming, OAuth text and exam-guide/ccar-p-v1.1 source_refs
    const ccarpDir = await createTempReleaseDir(
      'introspect-ccarp-subset-',
      buildMinimalCcarPSubsetFiles()
    );
    const ccarpReport = await validateContentRelease({
      publicDir: ccarpDir,
      publicOnly: true,
    });
    expect(ccarpReport.blockers).toEqual([]);
    expect(ccarpReport.ok).toBe(true);

    const ccarpCli = runTsxInNormalShell('scripts/content-cli.ts', [
      'validate',
      '--public-only',
      '--dir',
      ccarpDir,
    ]);
    expect(ccarpCli.status).toBe(0);
    const parsedCcarp = JSON.parse(ccarpCli.stdout) as { ok: boolean; blockers: unknown[] };
    expect(parsedCcarp.ok).toBe(true);
    expect(parsedCcarp.blockers).toEqual([]);

    // 2. ccdv-p (8th domain ccdvp-d8), a made-up subset of the registered exam
    const ccdvpDir = await createTempReleaseDir(
      'introspect-ccdvp-subset-',
      buildMinimalCcdvPSubsetFiles()
    );
    const ccdvpReport = await validateContentRelease({
      publicDir: ccdvpDir,
      publicOnly: true,
    });
    expect(ccdvpReport.blockers).toEqual([]);
    expect(ccdvpReport.ok).toBe(true);

    const ccdvpCli = runTsxInNormalShell('scripts/content-cli.ts', [
      'validate',
      '--public-only',
      '--dir',
      ccdvpDir,
    ]);
    expect(ccdvpCli.status).toBe(0);
    const parsedCcdvp = JSON.parse(ccdvpCli.stdout) as { ok: boolean; blockers: unknown[] };
    expect(parsedCcdvp.ok).toBe(true);
    expect(parsedCcdvp.blockers).toEqual([]);

    // 3. ccar-f clean subset in normal shell
    const ccarfDir = await createTempReleaseDir(
      'introspect-ccarf-subset-',
      buildMinimalCcarFSubsetFiles({})
    );
    const ccarfCli = runTsxInNormalShell('scripts/content-cli.ts', [
      'validate',
      '--public-only',
      '--dir',
      ccarfDir,
    ]);
    expect(ccarfCli.status).toBe(0);
    const parsedCcarf = JSON.parse(ccarfCli.stdout) as { ok: boolean; blockers: unknown[] };
    expect(parsedCcarf.ok).toBe(true);
    expect(parsedCcarf.blockers).toEqual([]);

    // 4. Direct contract lookups still throw on unregistered production pairs
    expect(() => getExamContract('ccdv-f', '1.0')).toThrow(UnknownExamContractError);
    expect(() => getExamContract('ccar-p', '1.0')).toThrow(UnknownExamContractError);
    expect(() => getExamContract('ccdv-p', '1.1')).toThrow(UnknownExamContractError);

    // 5. Test-only demo-f fixture is rejected in a normal shell (NODE_ENV unset)
    const demoCli = runTsxInNormalShell('scripts/content-cli.ts', [
      'validate',
      '--public-only',
      '--dir',
      'tests/fixtures/demo-f',
    ]);
    expect(demoCli.status).not.toBe(0);
  });

  it('still blocks syllabus.out_of_scope_rules keywords on non-ccar-f exams (ccdv-f and ccar-p)', async () => {
    const guideMarkdown = fs.readFileSync(AUTHOR_GUIDE_PATH, 'utf8');
    const ccdvFiles = extractStandaloneExampleFiles(guideMarkdown, 'ccdv-f');

    // 1. ccdv-f with a syllabus out_of_scope_rules match
    const customRuleYaml = `out_of_scope_rules:
  - rule_id: custom_ccdvf_guard
    title: "Disallowed legacy transport"
    section_ref: "CCDV-F v1.1 scope"
    description: "Legacy SOAP transport is out of scope."
    redirect_concept: "Messages API streaming"
    keywords: [legacy_soap_transport]`;

    const ccdvMutated = new Map(ccdvFiles);
    ccdvMutated.set(
      'syllabus.yaml',
      ccdvFiles.get('syllabus.yaml')!.replace('out_of_scope_rules: []', customRuleYaml)
    );
    ccdvMutated.set(
      'lessons/ccdvf-streaming-lesson.yaml',
      ccdvFiles
        .get('lessons/ccdvf-streaming-lesson.yaml')!
        .replace(
          'Compact Developer – Foundations lesson demonstrating streaming and OAuth validation.',
          'Compact lesson mentioning legacy_soap_transport to test syllabus rules.'
        )
    );
    const ccdvDir = await createTempReleaseDir('introspect-ccdvf-oos-', ccdvMutated);
    const ccdvReport = await validateContentRelease({ publicDir: ccdvDir, publicOnly: true });
    expect(ccdvReport.ok).toBe(false);
    expect(
      ccdvReport.blockers.some(
        (b) =>
          b.code === 'SECTION_17_EXCLUSION_VIOLATION' &&
          (b.detail as { ruleId?: string } | undefined)?.ruleId === 'custom_ccdvf_guard'
      )
    ).toBe(true);

    // 2. ccar-p with a syllabus out_of_scope_rules match
    const ccarpDir = await createTempReleaseDir(
      'introspect-ccarp-oos-',
      buildMinimalCcarPSubsetFiles({
        outOfScopeRulesYaml: `out_of_scope_rules:
  - rule_id: custom_ccarp_guard
    title: "Disallowed internal weight tuning"
    section_ref: "CCAR-P v1.1 scope"
    description: "Custom weight surgery is out of scope."
    redirect_concept: "Remote MCP OAuth"
    keywords: [forbidden_weight_surgery]`,
        extraLessonText: 'Avoid forbidden_weight_surgery in enterprise apps.',
      })
    );
    const ccarpReport = await validateContentRelease({ publicDir: ccarpDir, publicOnly: true });
    expect(ccarpReport.ok).toBe(false);
    expect(
      ccarpReport.blockers.some(
        (b) =>
          b.code === 'SECTION_17_EXCLUSION_VIOLATION' &&
          (b.detail as { ruleId?: string } | undefined)?.ruleId === 'custom_ccarp_guard'
      )
    ).toBe(true);
  });

  it('still blocks site-wide authored_content_forbidden on non-ccar-f exams across source_refs and URLs in text', async () => {
    const guideMarkdown = fs.readFileSync(AUTHOR_GUIDE_PATH, 'utf8');
    const ccdvFiles = extractStandaloneExampleFiles(guideMarkdown, 'ccdv-f');

    // 1. source_refs hitting authored_content_forbidden on ccdv-f
    const ccdvBadRef = new Map(ccdvFiles);
    ccdvBadRef.set(
      'lessons/ccdvf-streaming-lesson.yaml',
      ccdvFiles
        .get('lessons/ccdvf-streaming-lesson.yaml')!
        .replace('mcp/oauth', 'approvals/approvals.yaml')
    );
    const ccdvDir = await createTempReleaseDir('introspect-ccdvf-authored-ref-', ccdvBadRef);
    const ccdvReport = await validateContentRelease({ publicDir: ccdvDir, publicOnly: true });
    expect(ccdvReport.ok).toBe(false);
    expect(
      ccdvReport.blockers.some(
        (b) =>
          b.code === 'SECTION_17_EXCLUSION_VIOLATION' &&
          (b.detail as { ruleId?: string } | undefined)?.ruleId === 'authored_content_forbidden'
      )
    ).toBe(true);

    // 2. URL in text hitting authored_content_forbidden on ccar-p
    const ccarpDir = await createTempReleaseDir(
      'introspect-ccarp-authored-url-',
      buildMinimalCcarPSubsetFiles({
        extraLessonText:
          'Never link https://platform.claude.com/docs/en/content/answer_keys.yaml from prose.',
      })
    );
    const ccarpReport = await validateContentRelease({ publicDir: ccarpDir, publicOnly: true });
    expect(ccarpReport.ok).toBe(false);
    expect(
      ccarpReport.blockers.some(
        (b) =>
          b.code === 'SECTION_17_EXCLUSION_VIOLATION' &&
          (b.detail as { ruleId?: string } | undefined)?.ruleId === 'authored_content_forbidden'
      )
    ).toBe(true);
  });

  it('still rejects all 8 built-in CCAR-F §17 text exclusions and all 8 exam-scoped URL-subtree rules on ccar-f', async () => {
    const ccarfContract = getDefaultCcarFContract();
    const expectedTextRuleIds = ccarfContract.offLimitsPolicy.contentScannerPatterns.map(
      (r) => r.ruleId
    );
    const expectedSubtreeRuleIds = ccarfContract.offLimitsPolicy.excludedUrlSubtreeRules.map(
      (r) => r.ruleId
    );
    expect(expectedTextRuleIds).toHaveLength(8);
    expect(expectedSubtreeRuleIds).toHaveLength(8);

    // 1. All 8 built-in CCAR-F §17 text exclusions
    const textDir = await createTempReleaseDir(
      'introspect-ccarf-sec17-text-',
      buildMinimalCcarFSubsetFiles({
        lessonText: [
          'Amazon Bedrock deployment',
          'Claude Code Voice mode',
          'Enterprise SSO with SAML',
          'CCAR-P exam guide',
          'text/event-stream content_block_delta',
          'computer_use vision api',
          'fine-tuning and embedding model',
          'OAuth 2.0 and remote MCP hosting',
        ].join('; '),
      })
    );
    const textReport = await validateContentRelease({ publicDir: textDir, publicOnly: true });
    expect(textReport.ok).toBe(false);
    const matchedTextRules = new Set(
      textReport.blockers
        .filter((b) => b.code === 'SECTION_17_EXCLUSION_VIOLATION')
        .map((b) => (b.detail as { ruleId?: string } | undefined)?.ruleId)
        .filter((id): id is string => Boolean(id))
    );
    for (const ruleId of expectedTextRuleIds) {
      expect(matchedTextRules.has(ruleId)).toBe(true);
    }

    // 2. All 8 exam-scoped URL-subtree rules across source_refs
    const subtreeRefDir = await createTempReleaseDir(
      'introspect-ccarf-sec17-refs-',
      buildMinimalCcarFSubsetFiles({
        extraSourceRefs: [
          'platform/amazon-bedrock',
          'claude-code/voice-mode',
          'mcp/oauth',
          'exam-guide/ccar-p-v1.1',
          'platform/messages-streaming',
          'platform/vision',
          'platform/embeddings',
          'mcp/remote-mcp-hosting',
        ],
      })
    );
    const subtreeRefReport = await validateContentRelease({
      publicDir: subtreeRefDir,
      publicOnly: true,
    });
    expect(subtreeRefReport.ok).toBe(false);
    const matchedRefRules = new Set(
      subtreeRefReport.blockers
        .filter((b) => b.code === 'SECTION_17_EXCLUSION_VIOLATION')
        .map((b) => (b.detail as { ruleId?: string } | undefined)?.ruleId)
        .filter((id): id is string => Boolean(id))
    );
    for (const ruleId of expectedSubtreeRuleIds) {
      expect(matchedRefRules.has(ruleId)).toBe(true);
    }

    // 3. All 8 exam-scoped URL-subtree rules across URLs in text
    const subtreeUrlDir = await createTempReleaseDir(
      'introspect-ccarf-sec17-urls-',
      buildMinimalCcarFSubsetFiles({
        lessonText: [
          'https://platform.claude.com/docs/en/amazon-bedrock',
          'https://code.claude.com/docs/en/voice-mode',
          'https://platform.claude.com/docs/en/billing',
          'https://platform.claude.com/docs/en/ccar-p-v1.1',
          'https://platform.claude.com/docs/en/messages-streaming',
          'https://platform.claude.com/docs/en/vision',
          'https://platform.claude.com/docs/en/embeddings',
          'https://modelcontextprotocol.io/docs/remote-mcp-hosting',
        ].join(' '),
      })
    );
    const subtreeUrlReport = await validateContentRelease({
      publicDir: subtreeUrlDir,
      publicOnly: true,
    });
    expect(subtreeUrlReport.ok).toBe(false);
    const matchedUrlRules = new Set(
      subtreeUrlReport.blockers
        .filter((b) => b.code === 'SECTION_17_EXCLUSION_VIOLATION')
        .map((b) => (b.detail as { ruleId?: string } | undefined)?.ruleId)
        .filter((id): id is string => Boolean(id))
    );
    for (const ruleId of expectedSubtreeRuleIds) {
      expect(matchedUrlRules.has(ruleId)).toBe(true);
    }
  });
});
