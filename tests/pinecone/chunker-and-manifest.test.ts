import { describe, expect, it } from 'vitest';
import { CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS } from '@/lib/content/schemas';
import { createSampleFingerprint } from '@/lib/content/qa/fingerprints';
import {
  CURATED_CORPUS_MANIFEST,
  EXAM_GUIDE_V1_2_PDF_URL,
  STAGING_CORPUS_MANIFEST,
  detectOutOfScopeSubtree,
  isApprovedCitationUrl,
  validateCorpusManifest,
  type CuratedDocEntry,
} from '@/lib/pinecone/corpus-manifest';
import {
  CHUNK_HARD_MAX_TOKENS,
  CHUNK_MIN_TOKENS,
  CHUNK_TARGET_MAX_TOKENS,
  CorpusRejectionError,
  chunkExamGuidePdfText,
  chunkMarkdownDocument,
  estimateTokens,
} from '@/lib/pinecone/chunker';
import { validateChunkDocumentSchema } from '@/lib/pinecone/index-schema';

function makeValidEntry(overrides: Partial<CuratedDocEntry> = {}): CuratedDocEntry {
  return {
    docSlug: 'agent-sdk/hooks',
    docTitle: 'Claude Agent SDK — Hooks',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.4', '1.5'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
    ...overrides,
  };
}

describe('Curated CCA-F v1.2 Corpus Manifest & Official URL Allowlist', () => {
  it('covers all 5 Exam Domains and all 30 Task Statements in official sources with zero §17 subtrees', () => {
    expect(CURATED_CORPUS_MANIFEST.length).toBeGreaterThanOrEqual(STAGING_CORPUS_MANIFEST.length);
    const validation = validateCorpusManifest(CURATED_CORPUS_MANIFEST);
    expect(validation).toEqual({ valid: true, errors: [] });

    const nonExamGuide = CURATED_CORPUS_MANIFEST.filter((e) => e.kind !== 'exam_guide_pdf');
    const coveredDomains = new Set(nonExamGuide.flatMap((e) => e.examDomains));
    expect([...coveredDomains].sort()).toEqual(['d1', 'd2', 'd3', 'd4', 'd5']);

    const coveredTaskStatements = new Set(nonExamGuide.flatMap((e) => e.taskStatements));
    for (const ts of CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS) {
      expect(coveredTaskStatements.has(ts), `Missing non-exam-guide coverage for TS ${ts}`).toBe(
        true
      );
    }

    // Verify coverage across the official documentation and research hosts.
    const hosts = new Set(CURATED_CORPUS_MANIFEST.map((e) => new URL(e.canonicalUrl).hostname));
    expect(hosts.has('code.claude.com')).toBe(true);
    expect(hosts.has('platform.claude.com')).toBe(true);
    expect(hosts.has('modelcontextprotocol.io')).toBe(true);
    expect(hosts.has('www.anthropic.com')).toBe(true);
    expect(CURATED_CORPUS_MANIFEST.some((e) => e.kind === 'exam_guide_pdf')).toBe(true);

    // Explicit scope_status coverage (core + conceptual_only)
    const scopeStatuses = new Set(CURATED_CORPUS_MANIFEST.map((e) => e.scopeStatus));
    expect(scopeStatuses.has('core')).toBe(true);
    expect(scopeStatuses.has('conceptual_only')).toBe(true);

    // Zero §17 subtrees anywhere in the manifest
    for (const entry of CURATED_CORPUS_MANIFEST) {
      expect(isApprovedCitationUrl(entry.canonicalUrl), `Disallowed canonicalUrl ${entry.canonicalUrl}`).toBe(true);
      expect(isApprovedCitationUrl(entry.sourceUrl), `Disallowed sourceUrl ${entry.sourceUrl}`).toBe(true);
      expect(detectOutOfScopeSubtree(entry.canonicalUrl, entry.docSlug).excluded).toBe(false);
    }
  });

  it('enforces the strict official URL allowlist and rejects §17 out-of-scope doc subtrees', () => {
    // Approved official URLs
    expect(isApprovedCitationUrl('https://code.claude.com/docs/en/agent-sdk/hooks#outputs')).toBe(true);
    expect(isApprovedCitationUrl('https://platform.claude.com/docs/en/build-with-claude/structured-outputs')).toBe(true);
    expect(isApprovedCitationUrl('https://modelcontextprotocol.io/specification/2026-07-28/server/tools')).toBe(true);
    expect(isApprovedCitationUrl('https://www.anthropic.com/research/building-effective-agents')).toBe(true);
    expect(isApprovedCitationUrl('https://claude.com/resources/articles/contextual-retrieval')).toBe(true);
    expect(isApprovedCitationUrl(`${EXAM_GUIDE_V1_2_PDF_URL}#page=25`)).toBe(true);

    // Non-allowlisted / insecure URLs
    expect(isApprovedCitationUrl('http://code.claude.com/docs/en/hooks')).toBe(false);
    expect(isApprovedCitationUrl('https://docs.anthropic.com/en/docs/hooks')).toBe(false);
    expect(isApprovedCitationUrl('https://evil.example/code.claude.com/docs/en/hooks')).toBe(false);
    expect(isApprovedCitationUrl('https://www.anthropic.com/pricing')).toBe(false);
    expect(isApprovedCitationUrl('https://claude.com/pricing')).toBe(false);
    expect(isApprovedCitationUrl(`${EXAM_GUIDE_V1_2_PDF_URL}#javascript:alert(1)`)).toBe(false);

    // §17 out-of-scope official doc subtrees
    const excludedUrls = [
      'https://code.claude.com/docs/en/amazon-bedrock',
      'https://code.claude.com/docs/en/google-vertex-ai',
      'https://code.claude.com/docs/en/microsoft-foundry',
      'https://code.claude.com/docs/en/voice-dictation',
      'https://code.claude.com/docs/en/iam',
      'https://code.claude.com/docs/en/sso',
      'https://code.claude.com/docs/en/enterprise-analytics',
      'https://platform.claude.com/docs/en/build-with-claude/vision',
      'https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool',
      'https://platform.claude.com/docs/en/build-with-claude/streaming',
      'https://platform.claude.com/docs/en/build-with-claude/embeddings',
      'https://platform.claude.com/docs/en/api/rate-limits',
      'https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization',
      'https://www.anthropic.com/research/ccar-p-exam-guide',
    ];
    for (const url of excludedUrls) {
      expect(isApprovedCitationUrl(url), `Should reject §17 subtree ${url}`).toBe(false);
      expect(detectOutOfScopeSubtree(url).excluded, `Should flag §17 subtree ${url}`).toBe(true);
    }
  });
});

describe('Markdown-AST Heading Chunker & Content Guard', () => {
  it('splits H1-H4 headings, ignores # comments inside code fences, preserves H5 inside H4, and generates deterministic IDs and prefixes', () => {
    const entry = makeValidEntry();
    const proseA =
      'PreToolUse hooks execute deterministically before any tool invocation runs in the Claude Agent SDK. ' +
      'Returning permissionDecision deny with an explicit permissionDecisionReason blocks unauthorized actions ' +
      'such as refunds above policy caps without relying on probabilistic prompt instructions alone. '.repeat(4);
    const proseB =
      'PostToolUse hooks inspect tool outputs after execution and normalize raw Unix timestamps or integer status codes ' +
      'into ISO-8601 dates and human-readable strings before Claude reasons over the tool_result block. '.repeat(4);

    const md = [
      '# Hooks Overview',
      '',
      proseA,
      '',
      '```bash',
      '# Not a markdown heading inside code fence',
      'claude -p --output-format json',
      '```',
      '',
      '## Lifecycle Events',
      '',
      '### PreToolUse Decision Control',
      '',
      proseA,
      '',
      '#### Hook Output Schema',
      '',
      proseB,
      '',
      '##### Field Notes (H5 stays in H4)',
      '',
      'Use `updatedInput` only when modifying arguments safely.',
    ].join('\n');

    const first = chunkMarkdownDocument(entry, md);
    const second = chunkMarkdownDocument(entry, md);

    expect(first).toEqual(second); // byte-identical deterministic output
    expect(first.length).toBeGreaterThanOrEqual(3);

    // No chunk heading path contains the bash comment
    expect(first.some((c) => c.heading_path.includes('Not a markdown heading'))).toBe(false);
    // H5 stayed inside H4 section body rather than creating an H5 heading_path
    expect(first.some((c) => c.heading_path.includes('Field Notes'))).toBe(false);
    expect(first.some((c) => c.chunk_text.includes('Field Notes (H5 stays in H4)'))).toBe(true);

    for (const chunk of first) {
      // Deterministic _id format: "{doc_slug}#{section_anchor}#{chunk_index:03d}"
      expect(chunk._id).toBe(
        `${entry.docSlug}#${chunk.section_anchor}#${String(chunk.chunk_index).padStart(3, '0')}`
      );
      expect(chunk.section_key).toBe(`${entry.docSlug}#${chunk.section_anchor}`);
      // [Doc Title > Heading Path] prefix
      expect(chunk.chunk_text.startsWith(`[${chunk.heading_path}]\n\n`)).toBe(true);
      expect(chunk.heading_path.startsWith(entry.docTitle)).toBe(true);
      // Hard max <= 800 tokens
      expect(estimateTokens(chunk.chunk_text)).toBeLessThanOrEqual(CHUNK_HARD_MAX_TOKENS);
      // Valid schema with zero forbidden fields
      expect(validateChunkDocumentSchema(chunk as unknown as Record<string, unknown>)).toEqual({
        valid: true,
        errors: [],
      });
    }
  });

  it('merges tiny sections under ~100 min tokens while keeping multi-chunk prose within 300-500 target and 10-15% prose overlap', () => {
    const entry = makeValidEntry();
    // Create a single long H2 section with ~1100 tokens of distinct sentences so it splits into 3 chunks
    const sentences: string[] = [];
    for (let i = 1; i <= 45; i++) {
      sentences.push(
        `Sentence_${String(i).padStart(2, '0')} explains deterministic PreToolUse validation step ${i} for multi-step workflows and structured escalation packets.`
      );
    }
    const md = [
      '## Tiny Intro',
      '',
      'Brief intro note about hooks.',
      '',
      '## Deterministic Enforcement Deep Dive',
      '',
      sentences.slice(0, 15).join(' '),
      '',
      sentences.slice(15, 30).join(' '),
      '',
      sentences.slice(30, 45).join(' '),
    ].join('\n');

    const chunks = chunkMarkdownDocument(entry, md);
    expect(chunks.length).toBeGreaterThanOrEqual(2);

    // Every chunk respects hard ceiling <= 800 tokens and tiny section merged (no micro-chunk < 100 tokens)
    for (const c of chunks) {
      const toks = estimateTokens(c.chunk_text);
      expect(toks).toBeLessThanOrEqual(CHUNK_HARD_MAX_TOKENS);
      expect(toks).toBeGreaterThanOrEqual(CHUNK_MIN_TOKENS);
    }

    // Multi-chunk section chunks target ~300-500 tokens (allowing final tail chunk to be smaller)
    const deepDive = chunks.filter((c) => c.section_anchor.includes('deterministic-enforcement'));
    expect(deepDive.length).toBeGreaterThanOrEqual(2);
    for (const c of deepDive.slice(0, -1)) {
      const toks = estimateTokens(c.chunk_text);
      expect(toks).toBeLessThanOrEqual(CHUNK_TARGET_MAX_TOKENS + 60);
    }

    // Verify 10-15% prose overlap between consecutive prose chunks in the same section
    const stripPrefix = (c: { heading_path: string; chunk_text: string }) =>
      c.chunk_text.slice(`[${c.heading_path}]\n\n`.length);

    const body0 = stripPrefix(deepDive[0]);
    const body1 = stripPrefix(deepDive[1]);
    const tailWords = body0.split(/\s+/).slice(-25);
    const matchedOverlapWords = tailWords.filter((w) => body1.slice(0, 450).includes(w));
    expect(matchedOverlapWords.length).toBeGreaterThanOrEqual(8);
  });

  it('keeps normal fenced code blocks intact and safely splits oversized code blocks preserving exact fence language', () => {
    const entry = makeValidEntry();
    const lines = Array.from(
      { length: 95 },
      (_, idx) =>
        `const rule_${String(idx + 1).padStart(2, '0')} = validateRefundThreshold({ orderId: "ord_${1000 + idx}", amountUsd: ${400 + idx}, decision: "deny" });`
    );
    const md = [
      '## Large TypeScript Hook Implementation',
      '',
      '```typescript',
      ...lines,
      '```',
    ].join('\n');

    const chunks = chunkMarkdownDocument(entry, md);
    expect(chunks.length).toBeGreaterThanOrEqual(2);

    for (const chunk of chunks) {
      expect(estimateTokens(chunk.chunk_text)).toBeLessThanOrEqual(CHUNK_HARD_MAX_TOKENS);
      // Every split chunk MUST preserve the exact opening fence language and matching closing fence
      expect(chunk.chunk_text).toContain('```typescript\n');
      const fenceLines = chunk.chunk_text.split('\n').filter((l) => /^```/.test(l.trim()));
      expect(fenceLines.length).toBe(2);
      expect(fenceLines[0].trim()).toBe('```typescript');
      expect(fenceLines[1].trim()).toBe('```');
    }

    // All 95 lines preserved across chunks without splitting mid-line
    const joined = chunks.map((c) => c.chunk_text).join('\n');
    expect(joined).toContain('const rule_01 =');
    expect(joined).toContain('const rule_95 =');

    // Normal-sized fenced code block stays completely intact inside a single chunk with no prose overlap inside
    const shortMd = [
      '## Compact Hook Example',
      '',
      'Before running the refund tool, inspect the payload deterministically. '.repeat(25),
      '',
      '```json',
      '{',
      '  "hookEventName": "PreToolUse",',
      '  "permissionDecision": "deny",',
      '  "permissionDecisionReason": "Refund exceeds $500 autonomous cap"',
      '}',
      '```',
      '',
      'After denial, Claude pivots directly to human escalation. '.repeat(25),
    ].join('\n');
    const shortChunks = chunkMarkdownDocument(entry, shortMd);
    const codeChunks = shortChunks.filter((c) => c.chunk_text.includes('```json'));
    expect(codeChunks).toHaveLength(1);
    expect(codeChunks[0].chunk_text).toContain('"hookEventName": "PreToolUse"');
    expect(codeChunks[0].chunk_text).toContain('"permissionDecisionReason": "Refund exceeds $500 autonomous cap"');
  });

  it('repeats Markdown table header and separator rows across every split table chunk', () => {
    const entry = makeValidEntry();
    const rows = Array.from(
      { length: 65 },
      (_, idx) =>
        `| HookEvent_${String(idx + 1).padStart(2, '0')} | PreToolUse / PostToolUse | Deterministic validation policy step ${idx + 1} with structured permissionDecision output |`
    );
    const md = [
      '## Hook Decision Reference Matrix',
      '',
      '| Event Name | Lifecycle Phase | Policy Behavior |',
      '| --- | --- | --- |',
      ...rows,
    ].join('\n');

    const chunks = chunkMarkdownDocument(entry, md);
    expect(chunks.length).toBeGreaterThanOrEqual(2);

    for (const chunk of chunks) {
      expect(estimateTokens(chunk.chunk_text)).toBeLessThanOrEqual(CHUNK_HARD_MAX_TOKENS);
      expect(chunk.chunk_text).toContain('| Event Name | Lifecycle Phase | Policy Behavior |');
      expect(chunk.chunk_text).toMatch(/\|\s*-+\s*\|\s*-+\s*\|\s*-+\s*\|/);
    }

    const joined = chunks.map((c) => c.chunk_text).join('\n');
    expect(joined).toContain('HookEvent_01');
    expect(joined).toContain('HookEvent_65');
  });

  it('hard-rejects non-allowlisted URLs, §17 out-of-scope doc subtrees, sample questions, and authored Lesson/Assessment content', () => {
    // 1. Disallowed URL
    expect(() =>
      chunkMarkdownDocument(
        makeValidEntry({
          sourceUrl: 'https://unofficial-blog.example/claude-hooks.md',
          canonicalUrl: 'https://unofficial-blog.example/claude-hooks',
        }),
        '## Hooks\n\nSome content.'
      )
    ).toThrow(CorpusRejectionError);

    // 2. §17 out-of-scope doc subtree (Bedrock / Voice / SSO / CCAR-P)
    expect(() =>
      chunkMarkdownDocument(
        makeValidEntry({
          docSlug: 'claude-code/amazon-bedrock',
          sourceUrl: 'https://code.claude.com/docs/en/amazon-bedrock.md',
          canonicalUrl: 'https://code.claude.com/docs/en/amazon-bedrock',
        }),
        '## Amazon Bedrock Setup\n\nConfigure AWS Bedrock credentials.'
      )
    ).toThrow(CorpusRejectionError);

    expect(() =>
      chunkMarkdownDocument(
        makeValidEntry({
          docSlug: 'claude-code/voice-dictation',
          sourceUrl: 'https://code.claude.com/docs/en/voice-dictation.md',
          canonicalUrl: 'https://code.claude.com/docs/en/voice-dictation',
        }),
        '## Voice Dictation\n\nHold spacebar to dictate.'
      )
    ).toThrow(CorpusRejectionError);

    // 3. Exam Guide sample questions inside markdown
    expect(() =>
      chunkMarkdownDocument(
        makeValidEntry(),
        [
          '## 9. Sample Questions',
          '',
          'Sample Question 1: A customer support agent processes refunds. Which option is best?',
          'A) Prompt instructions',
          'B) PreToolUse hook',
          'Correct Answer: B',
        ].join('\n')
      )
    ).toThrow(CorpusRejectionError);

    // 3b. Custom sample question fingerprint rejection
    expect(() =>
      chunkMarkdownDocument(
        makeValidEntry(),
        '## Hook Guidance\n\nA fintech compliance team deploys an agent that processes wire transfers over $10,000 without manager signoff.',
        {
          extraSampleQuestionFingerprints: [
            'fintech compliance team deploys an agent that processes wire transfers',
          ],
        }
      )
    ).toThrow(CorpusRejectionError);

    // 4. Authored Lesson / Assessment YAML content
    expect(() =>
      chunkMarkdownDocument(
        makeValidEntry(),
        [
          'lesson_id: topic-1-3-lesson-3',
          'teaching_beats:',
          '  - beat_id: beat_1_identity_gate',
          'answer_key:',
          '  correct_option_id: opt_k7m2p9x4',
          '  per_option_rationales:',
          '    opt_k7m2p9x4: Deterministic enforcement.',
        ].join('\n')
      )
    ).toThrow(CorpusRejectionError);
  });

  it('parses Exam Guide v1.2 PDF text keeping §4-§8 and §17 (#page=N, out_of_scope_rule) while excluding §9 Sample Questions', () => {
    const examEntry = CURATED_CORPUS_MANIFEST.find((e) => e.kind === 'exam_guide_pdf')!;
    const mockPdfText = [
      'Claude Certified Architect - Foundations Exam Guide v1.2\nCover Page',
      '4. Exam Content Outline\nDomain 1: Agentic Architecture & Orchestration (27%)\nTask Statement 1.5: Apply Agent SDK hooks\nUse PreToolUse hooks for deterministic tool interception and PostToolUse hooks for payload normalization across multi-step agent workflows.',
      '8. Preparation Exercises\nExercise 1: Build a Multi-Tool Support Agent with Hooks\nEnforce a $500 refund threshold using PreToolUse hooks with permissionDecision deny and construct structured human escalation handoff packets.',
      '9. Sample Questions\nSample Question 1: Which hook prevents a $640 refund before execution?\nA) Prompt only\nB) PreToolUse hook\nCorrect Answer: B\nExplanation: PreToolUse runs before execution.',
      '17. In-Scope and Out-of-Scope Topics\nOut-of-Scope Topics\nThe CCA-F v1.2 exam explicitly excludes streaming/SSE, vision, computer use, embeddings, fine-tuning, OAuth, pricing/rate-limit math, and Amazon Bedrock / Vertex AI deployment.',
    ].join('\f');

    const chunks = chunkExamGuidePdfText(examEntry, mockPdfText);
    expect(chunks.length).toBeGreaterThanOrEqual(3);

    // Zero §9 sample question text emitted
    expect(chunks.some((c) => /Sample Question 1|Correct Answer:\s*B/i.test(c.chunk_text))).toBe(false);

    // §17 tagged with out_of_scope_rule and #page=5
    const sec17 = chunks.find((c) => c.scope_status === 'out_of_scope_rule');
    expect(sec17).toBeDefined();
    expect(sec17?.pdf_page).toBe(5);
    expect(sec17?.citation_url).toBe(`${EXAM_GUIDE_V1_2_PDF_URL}#page=5`);

    // Blueprint/Exercise sections tagged core and #page=2 / #page=3
    const ex1 = chunks.find((c) => c.chunk_text.includes('Exercise 1'));
    expect(ex1).toBeDefined();
    expect(ex1?.pdf_page).toBe(3);
    expect(ex1?.citation_url).toBe(`${EXAM_GUIDE_V1_2_PDF_URL}#page=3`);
    expect(ex1?.scope_status).toBe('core');
  });

  it('content-cli-qa-gates-F6: keeps §9/§10 numbered sample questions (1..12) excluded, preserves §17 on numbered bullets, and rejects canonical SampleQuestionFingerprint matches', () => {
    const examEntry = CURATED_CORPUS_MANIFEST.find((e) => e.kind === 'exam_guide_pdf')!;
    const mockPdfText = [
      '4. Exam Content Outline\nDomain 1: Agentic Architecture & Orchestration (27%)\nTask Statement 1.5: Apply Agent SDK hooks.\nUse PreToolUse hooks for deterministic tool interception and PostToolUse hooks for payload normalization across multi-step agent workflows.',
      [
        '9. Sample Questions',
        '1. First sample question stem about coordinator delegation and subagent context isolation.',
        '3. A multi-agent coordinator delegates tasks to scoped subagents.',
        'Which configuration prevents unverified refunds from executing across multi-step tools?',
        '10. A developer deploys a customer support agent with multiple MCP servers.',
        'Which approach prevents over-cap refunds deterministically?',
        '12. Which scenario best applies Domain 1 hook enforcement for order lookups?',
        'A) System prompt only',
        'B) PreToolUse hook returning permissionDecision deny',
      ].join('\n'),
      [
        '10. Sample Question Answer Key',
        '3. B — PreToolUse executes deterministically before tool side effects.',
        '11. C — Scoped subagent handoffs prevent context pollution.',
      ].join('\n'),
      [
        '17. In-Scope and Out-of-Scope Topics',
        '1. Streaming and SSE transport formats are explicitly excluded.',
        '2. Amazon Bedrock and Google Vertex AI deployment configurations are excluded from CCA-F v1.2.',
      ].join('\n'),
    ].join('\f');

    const chunks = chunkExamGuidePdfText(examEntry, mockPdfText);
    const allText = chunks.map((c) => c.chunk_text).join('\n');

    // Zero §9 / §10 sample question or answer-key leakage
    expect(allText).not.toContain('First sample question stem');
    expect(allText).not.toContain('A multi-agent coordinator delegates tasks to scoped subagents');
    expect(allText).not.toContain('A developer deploys a customer support agent with multiple MCP');
    expect(allText).not.toContain('Which scenario best applies Domain 1 hook enforcement');
    expect(allText).not.toContain('Scoped subagent handoffs prevent context pollution');

    // §17 content preserved strictly with scope_status: 'out_of_scope_rule' (numbered bullets didn't flip scope to core!)
    const sec17Chunks = chunks.filter((c) => c.chunk_text.includes('Amazon Bedrock'));
    expect(sec17Chunks.length).toBeGreaterThanOrEqual(1);
    expect(sec17Chunks.every((c) => c.scope_status === 'out_of_scope_rule')).toBe(true);

    // Canonical SampleQuestionFingerprint (SHA-256 + shingle overlap) rejects matching markdown chunks
    const canonicalFp = createSampleFingerprint(
      'eg_v1_2_q07',
      'A financial compliance coordinator delegates transaction auditing to scoped subagents while blocking payouts over policy limits.'
    );
    expect(() =>
      chunkMarkdownDocument(
        makeValidEntry(),
        '## Policy Guidance\n\nA financial compliance coordinator delegates transaction auditing to scoped subagents while blocking payouts over policy limits cleanly.',
        { extraSampleQuestionFingerprints: [canonicalFp] }
      )
    ).toThrow(CorpusRejectionError);
  });
});
