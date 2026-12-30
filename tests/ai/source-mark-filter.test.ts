import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createSourceMarkFilter,
  createSourceMarkLog,
  type MarkExcerptFound,
} from '@/lib/ai/source-mark-filter';
import {
  filterCitationsForTurn,
  filterPassagesByAllowedCitations,
  isCitationAllowedForTurn,
  resolveTurnSources,
  type TurnCitationFilterOptions,
} from '@/lib/ai/turn-sources';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import type { SourcePassagePart } from '@/lib/content/step-sources';
import type { CitationRecord } from '@/lib/contracts';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import { makeSafeExcerpt } from '@/lib/lesson/citations';
import {
  CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL,
  CCDV_F_EXAM_GUIDE_PDF_URL,
  DEMO_F_EXAM_GUIDE_PDF_URL,
} from '@/lib/lesson/official-urls';
import { markKey } from '@/lib/lesson/source-words';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

function source(index: number, text: string | null, url = 'https://code.claude.com/docs/en/hooks') {
  const citation: CitationRecord = {
    index,
    chunkId: `c${index}`,
    docSlug: 'claude-code/hooks',
    sectionKey: `claude-code/hooks#s${index}`,
    docTitle: 'Hooks',
    headingPath: 'Hooks',
    citationUrl: url,
    scopeStatus: 'in_scope',
    excerpt: makeSafeExcerpt(text ?? 'Old excerpt.'),
    sourceStage: 'preload',
  };
  const parts: SourcePassagePart[] | null =
    text === null
      ? null
      : [{ chunkId: `c${index}`, chunkIndex: 0, contentSha256: 'x', citationUrl: url, text }];
  return { citation, parts };
}

const SOURCES = [
  source(1, 'Exit code 2 blocks the tool call.'),
  source(2, 'Compaction summarizes a long conversation.'),
  source(3, null),
  source(4, 'Exit code 2 sends stderr to the model.', 'https://evil.test/hooks'),
];

function run(text: string, chunk = text.length || 1, sources = SOURCES) {
  const found: MarkExcerptFound[] = [];
  const filter = createSourceMarkFilter({
    getCitations: () => sources.map((s) => s.citation),
    getPassages: () => new Map(sources.flatMap((s) => (s.parts ? [[s.citation.index, s.parts]] : []))),
    log: createSourceMarkLog((excerpt) => found.push(excerpt)),
  });
  const steps: string[] = [];
  for (let i = 0; i < text.length; i += chunk) steps.push(filter.write(text.slice(i, i + chunk)));
  steps.push(filter.finish());
  return { shown: steps.join(''), steps, found };
}

const CASES: Array<[name: string, reply: string, shown: string]> = [
  ['a mark that fits', 'Exit code 2 blocks the call [1].', 'Exit code 2 blocks the call [1].'],
  ['a missing passage', 'Exit code 2 blocks the call [9].', 'Exit code 2 blocks the call.'],
  ['no word in common', 'A hook blocks the call [2].', 'A hook blocks the call.'],
  [
    'a sentence that points back to the one before it (demonstrative at start, no chaining)',
    "Compaction makes a short version. That's why early details vanish [2]. Your teammate gets it with the next pull [2].",
    "Compaction makes a short version. That's why early details vanish [2]. Your teammate gets it with the next pull.",
  ],
  [
    'a sentence that points back across a blank line after a marked sentence',
    "Compaction makes a short version [2].\n\nThat's why early details vanish [2].",
    "Compaction makes a short version [2].\n\nThat's why early details vanish [2].",
  ],
  [
    'a sentence that points back with a mid-sentence pronoun (it/them)',
    'Compaction makes a short version. Your teammate reads it on the next turn [2].',
    'Compaction makes a short version. Your teammate reads it on the next turn [2].',
  ],
  [
    'a sentence about something new after one that fits',
    'Compaction makes a short version. Early details vanish [2].',
    'Compaction makes a short version. Early details vanish.',
  ],
  ['a passage we do not know', 'Anything at all [3].', 'Anything at all [3].'],
  ['a link that is not official', 'Exit code 2 blocks the call [4].', 'Exit code 2 blocks the call.'],
  ['one of two', 'Exit code 2 blocks the call [1][2]. Next.', 'Exit code 2 blocks the call [1]. Next.'],
  ['the first of two', 'Exit code 2 blocks the call [9][1]. Next.', 'Exit code 2 blocks the call [1]. Next.'],
  ['marks with commas', 'Exit code 2 blocks it [9], [1] and [2].', 'Exit code 2 blocks it [1].'],
  ['good marks with commas', 'Exit code 2 blocks it [1], [3] and more.', 'Exit code 2 blocks it [1], [3] and more.'],
  ['brackets around it', 'A hook blocks the call ([2]). Next.', 'A hook blocks the call. Next.'],
  ['"see" around it', 'A hook blocks the call (see [2]).', 'A hook blocks the call.'],
  ['brackets that say more', 'A hook runs ([2] and a script).', 'A hook runs (and a script).'],
  ['a mark after the full stop', 'A hook runs. [2] Exit code 2 blocks. [1]', 'A hook runs. Exit code 2 blocks. [1]'],
  ['a mark on its own line', 'Exit code 2 blocks.\n[1]\n\nHooks run.\n[2]\nDone.', 'Exit code 2 blocks.\n[1]\n\nHooks run.\n\nDone.'],
  ['a mark at the start', '[1] says exit code 2 blocks. [2] says hooks run.', '[1] says exit code 2 blocks. says hooks run.'],
  ['words after the mark', 'Unlike middleware [1], exit code 2 stops it.', 'Unlike middleware [1], exit code 2 stops it.'],
  ['list items', '- Exit code 2 blocks [1]\n- Hooks run [2]\n1. Hooks run [2]', '- Exit code 2 blocks [1]\n- Hooks run\n1. Hooks run'],
  ['bold text', '**Hooks run [2]** and **exit code 2 blocks [1]**.', '**Hooks run** and **exit code 2 blocks [1]**.'],
  ['a table', '| Exit code 2 | blocks [1] |\n| Hook | runs [2] |', '| Exit code 2 | blocks [1] |\n| Hook | runs |'],
  ['a short sentence after a full one', 'Exit code 2 is special. It blocks [1].', 'Exit code 2 is special. It blocks [1].'],
  ['inline code', 'Read `items[9]` and `a [2]` first.', 'Read `items[9]` and `a [2]` first.'],
  ['a lone backtick', 'A ` hook runs [2].\nNext', 'A ` hook runs.\nNext'],
  ['a code block', 'Look:\n```js\nx [9] = a[2]\n```\nHooks run [2].', 'Look:\n```js\nx [9] = a[2]\n```\nHooks run.'],
  ['a cut-off mark', 'Exit code 2 blocks [1', 'Exit code 2 blocks'],
  ['other brackets', 'Use [name] and (see below) and a [ b.', 'Use [name] and (see below) and a [ b.'],
  ['abbreviations', 'Some codes, e.g. [1] exit code 2, block.', 'Some codes, e.g. [1] exit code 2, block.'],
];

describe('source mark filter', () => {
  describe.each(CASES)('%s', (_name, reply, shown) => {
    it.each([1, 2, 3, 7, 1000])('in pieces of %i', (chunk) => {
      expect(run(reply, chunk).shown).toBe(shown);
    });
  });

  it('never shows a wrong mark for a moment', () => {
    let visible = '';
    for (const step of run('A hook runs [2]. Exit code 2 blocks [1]. More [9].', 1).steps) {
      visible += step;
      expect(visible).not.toMatch(/\[(?:2|9)|\[$/);
    }
  });

  it('sends text on at once, except behind a mark that does not fit so far', () => {
    const { steps } = run('A hook runs before the call', 1);
    expect(steps.slice(0, 7).join('')).toBe('A hook');
    const filter = run('Exit code 2 blocks [1] at', 25);
    expect(filter.steps[0]).toBe('Exit code 2 blocks [1] at');
  });

  it('opens the same number at two facts', () => {
    const text = [
      'Hooks are shell commands that run at set points in the loop. '.repeat(7),
      'Exit code 2 blocks the tool call.',
      'Filler about nothing in particular. '.repeat(12),
      'The timeout for a command is 60 seconds.',
    ].join('\n\n');
    const reply = 'Exit code 2 blocks the tool call [1]. The timeout is 60 seconds [1].';
    for (const chunk of [1, 5, 1000]) {
      const { shown, found } = run(reply, chunk, [source(1, text)]);
      expect(shown).toBe(reply);
      expect(found.map((f) => f.excerpt.slice(0, 34))).toEqual([
        'Exit code 2 blocks the tool call. ',
        'The timeout for a command is 60 se',
      ]);
      expect(found.map((f) => f.mark)).toEqual([
        markKey(reply.slice(0, reply.indexOf('[1]'))),
        markKey(reply.slice(0, reply.lastIndexOf('[1]'))),
      ]);
    }
  });

  it('opens the card at the fact for a pointing-back sentence and a mid-sentence mark', () => {
    const text = [
      'Hooks are shell commands that run at set points in the loop. '.repeat(7),
      'Exit code 2 blocks the tool call before it runs.',
    ].join('\n\n');
    const pointingBackDemonstrative =
      'Exit code 2 stops the tool call.\n\nThat is why nothing changes on disk [1].';
    const pointingBackPronoun =
      'Exit code 2 stops the tool call. Your teammate sees it in stderr [1].';
    const midSentence = 'Unlike middleware [1], exit code 2 stops the call.';
    for (const reply of [pointingBackDemonstrative, pointingBackPronoun, midSentence]) {
      for (const chunk of [1, 7, 1000]) {
        const { shown, found } = run(reply, chunk, [source(1, text)]);
        expect(shown).toBe(reply);
        expect(found).toHaveLength(1);
        expect(found[0].excerpt).toMatch(/^Exit code 2 blocks the tool call/);
      }
    }
  });

  it('opens the card at the fact for every mark in an "and"/"or" group', () => {
    const filler = 'Hooks are shell commands that run at set points in the loop. '.repeat(7);
    const fact1 = 'Exit code 2 blocks the tool call before it runs.';
    const fact2 = 'Stderr output is sent back to the model as feedback.';
    const sources = [
      source(1, `${filler}\n\n${fact1}`),
      source(2, `${filler}\n\n${fact2}`),
    ];
    const replies = [
      'Exit code 2 blocks the tool call and sends stderr [1] and [2].',
      'Exit code 2 blocks the tool call and sends stderr [1] or [2].',
      'Exit code 2 blocks the tool call and sends stderr (see [1] and [2]).',
      'Exit code 2 blocks the tool call and sends stderr [1], [2] and [1].',
    ];
    for (const reply of replies) {
      for (const chunk of [1, 5, 1000]) {
        const { shown, found } = run(reply, chunk, sources);
        expect(shown).toBe(reply);
        const expected = [...reply.matchAll(/\[(\d+)\]/g)].map((m) => ({
          index: Number(m[1]),
          mark: markKey(reply.slice(0, m.index)),
          prefix: Number(m[1]) === 1 ? fact1 : fact2,
        }));
        expect(found).toHaveLength(expected.length);
        for (const item of expected) {
          const hit = found.find((f) => f.index === item.index && f.mark === item.mark);
          expect(hit, `${reply} [${item.index}] @ ${item.mark}`).toBeDefined();
          expect(hit?.excerpt.startsWith(item.prefix)).toBe(true);
        }
      }
    }
  });

  it('names no other place when the card already shows the fact', () => {
    expect(run('Exit code 2 blocks the call [1].').found).toEqual([]);
  });

  it('stays fast on a long line without a full stop', () => {
    const start = performance.now();
    run('word [2] '.repeat(400), 4);
    expect(performance.now() - start).toBeLessThan(5000);
  });
});

function customSource(params: {
  index: number;
  docSlug: string;
  sectionKey?: string;
  url: string;
  text: string | null;
}) {
  const citation: CitationRecord = {
    index: params.index,
    chunkId: `c${params.index}`,
    docSlug: params.docSlug,
    sectionKey: params.sectionKey ?? `${params.docSlug}#s${params.index}`,
    docTitle: params.docSlug,
    headingPath: params.docSlug,
    citationUrl: params.url,
    scopeStatus: 'in_scope',
    excerpt: makeSafeExcerpt(params.text ?? 'Stored excerpt.'),
    sourceStage: 'preload',
  };
  const parts: SourcePassagePart[] | null =
    params.text === null
      ? null
      : [
          {
            chunkId: `c${params.index}`,
            chunkIndex: 0,
            contentSha256: `sha_${params.index}`,
            citationUrl: params.url,
            text: params.text,
          },
        ];
  return { citation, parts };
}

function runWithFilter(
  text: string,
  chunk: number,
  sources: ReturnType<typeof customSource>[],
  opts: { examCode?: string; citationFilter?: TurnCitationFilterOptions | null }
) {
  const found: MarkExcerptFound[] = [];
  const filter = createSourceMarkFilter({
    getCitations: () => sources.map((s) => s.citation),
    getPassages: () =>
      new Map(sources.flatMap((s) => (s.parts ? [[s.citation.index, s.parts]] : []))),
    log: createSourceMarkLog((excerpt) => found.push(excerpt)),
    ...opts,
  });
  const steps: string[] = [];
  for (let i = 0; i < text.length; i += chunk) steps.push(filter.write(text.slice(i, i + chunk)));
  steps.push(filter.finish());
  return { shown: steps.join(''), found };
}

describe('Part 2 active-exam citation filtering in source-mark-filter & turn-sources (#212)', () => {
  const filler = 'Background introduction explaining general concepts for new readers. '.repeat(8);

  const MIXED_SOURCES = [
    customSource({
      index: 1,
      docSlug: 'platform/handling-stop-reasons',
      url: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#tool-use',
      text: `${filler}\n\nWhen stop_reason is tool_use, execute the requested tool and return tool_result.`,
    }),
    customSource({
      index: 2,
      docSlug: 'claude-code/hooks',
      url: 'https://code.claude.com/docs/en/hooks#pretooluse',
      text: `${filler}\n\nPreToolUse hooks exit with code 2 to block a tool call before execution.`,
    }),
    customSource({
      index: 3,
      docSlug: 'exam-guide/ccar-f-v1.2',
      url: `${CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL}#page=4`,
      text: null,
    }),
    customSource({
      index: 4,
      docSlug: 'exam-guide/demo-f-v1.0',
      url: `${DEMO_F_EXAM_GUIDE_PDF_URL}#page=2`,
      text: null,
    }),
    customSource({
      index: 5,
      docSlug: 'external/owasp-llm-top-10',
      url: 'https://genai.owasp.org/llm-top-10/',
      text: `${filler}\n\nPrompt injection requires strict boundary checks on untrusted input.`,
    }),
    customSource({
      index: 6,
      docSlug: 'platform/claude-in-amazon-bedrock',
      url: 'https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock',
      text: `${filler}\n\nAmazon Bedrock hosts Claude models via AWS IAM credentials.`,
    }),
    customSource({
      index: 7,
      docSlug: 'external/google-sre-book',
      url: 'https://sre.google/sre-book/table-of-contents/',
      text: `${filler}\n\nError budgets track reliability targets across services.`,
    }),
  ];

  it('strips Home-exam, other-exam, and unmanifested marks on demo-f turns (even when passage words match or passage is unknown) and never fires onExcerpt for stripped marks', () => {
    const reply =
      'When stop_reason is tool_use, run the tool [1], [2]. ' +
      'The Home guide discusses hooks [3]. ' +
      'The demo exam guide covers tool loops [4]. ' +
      'Prompt injection requires strict boundary checks [5].';
    const expected =
      'When stop_reason is tool_use, run the tool [1]. ' +
      'The Home guide discusses hooks. ' +
      'The demo exam guide covers tool loops [4]. ' +
      'Prompt injection requires strict boundary checks.';

    for (const chunk of [1, 3, 1000]) {
      const { shown, found } = runWithFilter(reply, chunk, MIXED_SOURCES, { examCode: 'demo-f' });
      expect(shown, `chunk=${chunk}`).toBe(expected);
      expect(found.map((f) => f.index)).toEqual([1]);
    }
  });

  it('strips other-exam guides, external pages, and explicitly forbidden platform URLs on mixed-exam ccar-f turns', () => {
    const reply =
      'PreToolUse hooks exit with code 2 to block a tool call [2]. ' +
      'Architect guide notes domain weights [3]. ' +
      'Demo guide covers loops [4]. ' +
      'Prompt injection requires boundary checks [5]. ' +
      'Amazon Bedrock hosts Claude models [6]. ' +
      'Error budgets track reliability targets [7].';
    const expected =
      'PreToolUse hooks exit with code 2 to block a tool call [2]. ' +
      'Architect guide notes domain weights [3]. ' +
      'Demo guide covers loops. ' +
      'Prompt injection requires boundary checks. ' +
      'Amazon Bedrock hosts Claude models. ' +
      'Error budgets track reliability targets.';

    for (const chunk of [1, 5, 1000]) {
      const { shown, found } = runWithFilter(reply, chunk, MIXED_SOURCES, { examCode: 'ccar-f' });
      expect(shown, `chunk=${chunk}`).toBe(expected);
      expect(found.map((f) => f.index)).toEqual([2]);
    }
  });

  it('supports custom Part 2 manifest/contract filtering (allows indexable OWASP & ccdv-f guide, blocks linkOnly Google SRE and other-exam guides)', () => {
    const ccdvFilter: TurnCitationFilterOptions = {
      examCode: 'ccdv-f',
      manifest: [
        {
          docSlug: 'exam-guide/ccdv-f-v1.0',
          sourceUrl: CCDV_F_EXAM_GUIDE_PDF_URL,
          canonicalUrl: CCDV_F_EXAM_GUIDE_PDF_URL,
          kind: 'exam_guide_pdf',
        },
        {
          docSlug: 'external/owasp-llm-top-10',
          sourceUrl: 'https://genai.owasp.org/llm-top-10/',
          canonicalUrl: 'https://genai.owasp.org/llm-top-10/',
          kind: 'html_article',
        },
        {
          docSlug: 'external/google-sre-book',
          sourceUrl: 'https://sre.google/sre-book/table-of-contents/',
          canonicalUrl: 'https://sre.google/sre-book/table-of-contents/',
          kind: 'html_article',
          linkOnly: true,
        },
      ],
    };

    const ccdvSources = [
      ...MIXED_SOURCES,
      customSource({
        index: 8,
        docSlug: 'exam-guide/ccdv-f-v1.0',
        url: `${CCDV_F_EXAM_GUIDE_PDF_URL}#page=1`,
        text: null,
      }),
    ];

    const reply =
      'Developer guide defines exam domains [8]. ' +
      'Prompt injection requires strict boundary checks [5]. ' +
      'Error budgets track reliability targets [7]. ' +
      'Architect guide notes hooks [3]. ' +
      'Demo guide notes loops [4].';
    const expected =
      'Developer guide defines exam domains [8]. ' +
      'Prompt injection requires strict boundary checks [5]. ' +
      'Error budgets track reliability targets. ' +
      'Architect guide notes hooks. ' +
      'Demo guide notes loops.';

    const { shown, found } = runWithFilter(reply, 3, ccdvSources, { citationFilter: ccdvFilter });
    expect(shown).toBe(expected);
    expect(found.map((f) => f.index)).toEqual([5]);
  });

  it('rejects spoofed cross-exam guide sectionKeys and filters passages strictly to allowed indices', () => {
    const spoofedCcarFGuide = {
      docSlug: 'platform/handling-stop-reasons',
      sectionKey: 'exam-guide/ccar-f-v1.2#page=2',
      citationUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
    };
    const spoofedCcdvGuide = {
      docSlug: 'platform/handling-stop-reasons',
      sectionKey: 'exam-guide/ccdv-f-v1.0#page=1',
      citationUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
    };
    expect(isCitationAllowedForTurn(spoofedCcarFGuide, { examCode: 'demo-f' })).toBe(false);
    expect(isCitationAllowedForTurn(spoofedCcdvGuide, { examCode: 'ccar-f' })).toBe(false);

    const allowedForDemo = filterCitationsForTurn(
      MIXED_SOURCES.map((s) => s.citation),
      { examCode: 'demo-f' }
    );
    expect(allowedForDemo.map((c) => c.index)).toEqual([1, 4]);

    const rawPassages = new Map(
      MIXED_SOURCES.flatMap((s) => (s.parts ? [[s.citation.index, s.parts] as const] : []))
    );
    const filteredPassages = filterPassagesByAllowedCitations(rawPassages, allowedForDemo);
    expect([...filteredPassages.keys()]).toEqual([1]);
  });
});

describe('resolveTurnSources Part 2 filtering preserves persisted Neon citations (real Postgres, #212)', () => {
  let db: IsolatedTestDatabase;
  let sessionId: string;
  let turnId: string;
  let learnerId: string;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('turn_sources_part2');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-turn-src-v1',
      namespace: 'ns-turn-src-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-turn-src-v1',
      namespace: 'ns-turn-src-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    const learnerRes = await dbQuery<{ id: string }>(
      `INSERT INTO learners (workos_user_id, email)
       VALUES ('wos_turn_src_part2', 'turn-src-part2@example.com')
       RETURNING id::text AS id`
    );
    learnerId = learnerRes.rows[0].id;

    sessionId = 'sess_turn_src_part2';
    await dbQuery(
      `INSERT INTO tutor_sessions (id, learner_id, session_kind, lesson_id, pinned_content_release_id, pinned_corpus_namespace)
       VALUES ($1, $2::uuid, 'lesson', 'topic-1-3-lesson-3', 'rel-turn-src-v1', 'ns-turn-src-v1')`,
      [sessionId, learnerId]
    );

    turnId = 'turn_src_part2_running';
    await dbQuery(
      `INSERT INTO turns (id, session_id, learner_id, logical_turn_id, status, generation, lease_expires_at)
       VALUES ($1, $2, $3::uuid, 'logical_turn_part2', 'running', 1, now() + interval '10 minutes')`,
      [turnId, sessionId, learnerId]
    );

    // Seed persisted Neon citations from an earlier Home-exam (ccar-f) turn:
    // [1] claude-code/hooks (ccar-f only — must STAY in Neon for prior popovers, NEVER leak into demo-f turn)
    // [2] exam-guide/ccar-f-v1.2 (ccar-f guide — must STAY in Neon, NEVER leak into demo-f turn)
    // [3] platform/handling-stop-reasons (shared with demo-f — allowed)
    await dbQuery(
      `INSERT INTO citations (
         session_id, citation_index, chunk_id, content_sha256, doc_slug, section_key,
         doc_title, heading_path, citation_url, excerpt, corpus_version, source_stage,
         passage_parts, section_identity
       ) VALUES
       (
         $1, 1, 'claude-code/hooks#pre#000', 'sha_hook_1', 'claude-code/hooks', 'claude-code/hooks#pre',
         'Claude Code Hooks', 'Hooks > PreToolUse', 'https://code.claude.com/docs/en/hooks#pretooluse',
         'Exit code 2 blocks tool calls.', '2026-12-23', 'search_docs',
         '[{"chunkId":"claude-code/hooks#pre#000","chunkIndex":0,"contentSha256":"sha_hook_1","citationUrl":"https://code.claude.com/docs/en/hooks#pretooluse","text":"Exit code 2 blocks tool calls."}]'::jsonb,
         'claude-code/hooks#pre'
       ),
       (
         $1, 2, 'exam-guide/ccar-f-v1.2#page=4#000', 'sha_guide_2', 'exam-guide/ccar-f-v1.2', 'exam-guide/ccar-f-v1.2#page=4',
         'CCAR-F Exam Guide', 'Exam Guide > Page 4', $2,
         'Architect exam domain weights.', '2026-12-23', 'preload',
         $3::jsonb,
         'exam-guide/ccar-f-v1.2#page=4'
       ),
       (
         $1, 3, 'platform/handling-stop-reasons#tool-use#000', 'sha_stop_3', 'platform/handling-stop-reasons', 'platform/handling-stop-reasons#tool-use',
         'Handling Stop Reasons', 'Stop Reasons > tool_use', 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#tool-use',
         'stop_reason tool_use requests a tool run.', '2026-12-23', 'search_docs',
         '[{"chunkId":"platform/handling-stop-reasons#tool-use#000","chunkIndex":0,"contentSha256":"sha_stop_3","citationUrl":"https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#tool-use","text":"stop_reason tool_use requests a tool run."}]'::jsonb,
         'platform/handling-stop-reasons#tool-use'
       )`,
      [
        sessionId,
        `${CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL}#page=4`,
        JSON.stringify([
          {
            chunkId: 'exam-guide/ccar-f-v1.2#page=4#000',
            chunkIndex: 0,
            contentSha256: 'sha_guide_2',
            citationUrl: `${CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL}#page=4`,
            text: 'Architect exam domain weights.',
          },
        ]),
      ]
    );

    // Seed stored Step sources for beat_1 containing one disallowed ccar-f doc and one allowed demo-f doc
    await dbQuery(
      `INSERT INTO lesson_step_sources (
         content_release_id, pinecone_namespace, lesson_id, beat_id, rank, origin,
         section_key, doc_slug, doc_title, heading_path, citation_url, scope_status,
         corpus_version, closest_chunk_id, parts
       ) VALUES
       (
         'rel-turn-src-v1', 'ns-turn-src-v1', 'topic-1-3-lesson-3', 'beat_1_part2_test', 1, 'docs',
         'claude-code/hooks#post', 'claude-code/hooks', 'Claude Code Hooks', 'Hooks > PostToolUse',
         'https://code.claude.com/docs/en/hooks#posttooluse', 'in_scope', '2026-12-23',
         'claude-code/hooks#post#000',
         '[{"chunkId":"claude-code/hooks#post#000","chunkIndex":0,"contentSha256":"sha_post_1","citationUrl":"https://code.claude.com/docs/en/hooks#posttooluse","text":"PostToolUse runs after execution."}]'::jsonb
       ),
       (
         'rel-turn-src-v1', 'ns-turn-src-v1', 'topic-1-3-lesson-3', 'beat_1_part2_test', 2, 'docs',
         'agent-sdk/agent-loop#overview', 'agent-sdk/agent-loop', 'Agent Loop', 'Agent SDK > Agent Loop',
         'https://code.claude.com/docs/en/agent-sdk/agent-loop#overview', 'in_scope', '2026-12-23',
         'agent-sdk/agent-loop#overview#000',
         '[{"chunkId":"agent-sdk/agent-loop#overview#000","chunkIndex":0,"contentSha256":"sha_loop_2","citationUrl":"https://code.claude.com/docs/en/agent-sdk/agent-loop#overview","text":"The agent loop iterates until end_turn."}]'::jsonb
       )`
    );
  });

  afterAll(async () => {
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    await db.drop();
  });

  it('filters Step sources, active citations, changedCitations, searchCitations, and passages for demo-f while leaving prior ccar-f rows untouched in Neon', async () => {
    const resolved = await resolveTurnSources({
      lessonContext: null,
      debriefContext: null,
      recallContext: {
        sessionId,
        lessonId: 'topic-1-3-lesson-3',
        beatId: 'beat_1_part2_test',
        shownContent: ['Earlier reply citing [1] and [2].'],
      },
      citations: [],
      activeRelease: {
        contentReleaseId: 'rel-turn-src-v1',
        pineconeNamespace: 'ns-turn-src-v1',
        corpusVersion: '2026-12-23',
        versionLabel: 'v1',
        manifestHash: 'hash_turn_src_v1',
        activatedAt: new Date().toISOString(),
        activatedBy: 'test',
      },
      beatIndex: 0,
      lessonView: 'step',
      quizQuestionIndex: 0,
      fencedTurn: { turnId, expectedGeneration: 1, learnerId },
      examCode: 'demo-f',
    });

    // Only allowed demo-f Step source and shared search citation appear in active turn
    expect(resolved.stepSources.map((s) => s.source.docSlug)).toEqual(['agent-sdk/agent-loop']);
    expect(resolved.citations.map((c) => c.docSlug).sort()).toEqual([
      'agent-sdk/agent-loop',
      'platform/handling-stop-reasons',
    ]);
    expect(resolved.changedCitations.map((c) => c.docSlug)).toEqual(['agent-sdk/agent-loop']);
    expect(resolved.searchCitations.map((c) => c.docSlug)).toEqual([
      'platform/handling-stop-reasons',
    ]);
    expect([...resolved.passages.keys()].sort((a, b) => a - b)).toEqual(
      resolved.citations.map((c) => c.index).sort((a, b) => a - b)
    );

    // Persisted Neon citations rows [1] (claude-code/hooks) and [2] (ccar-f guide) remain 100% untouched!
    const persisted = await dbQuery<{
      citation_index: number;
      doc_slug: string;
      citation_url: string;
    }>(
      `SELECT citation_index, doc_slug, citation_url
         FROM citations
        WHERE session_id = $1
        ORDER BY citation_index ASC`,
      [sessionId]
    );
    expect(persisted.rows.map((r) => ({ index: r.citation_index, docSlug: r.doc_slug }))).toEqual([
      { index: 1, docSlug: 'claude-code/hooks' },
      { index: 2, docSlug: 'exam-guide/ccar-f-v1.2' },
      { index: 3, docSlug: 'platform/handling-stop-reasons' },
      { index: 4, docSlug: 'agent-sdk/agent-loop' },
    ]);

    // Fallback path (no stored Step sources for beat) also enforces Part 2 filtering
    const fallbackCitations: CitationRecord[] = [
      {
        index: 1,
        chunkId: 'c1',
        docSlug: 'claude-code/hooks',
        sectionKey: 'claude-code/hooks#pre',
        docTitle: 'Hooks',
        headingPath: 'Hooks',
        citationUrl: 'https://code.claude.com/docs/en/hooks#pretooluse',
        scopeStatus: 'in_scope',
        excerpt: 'Hooks',
        sourceStage: 'preload',
      },
      {
        index: 2,
        chunkId: 'c2',
        docSlug: 'exam-guide/ccar-f-v1.2',
        sectionKey: 'exam-guide/ccar-f-v1.2#page=4',
        docTitle: 'CCAR-F Guide',
        headingPath: 'Page 4',
        citationUrl: `${CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL}#page=4`,
        scopeStatus: 'in_scope',
        excerpt: 'Guide',
        sourceStage: 'preload',
      },
      {
        index: 3,
        chunkId: 'c3',
        docSlug: 'platform/handling-stop-reasons',
        sectionKey: 'platform/handling-stop-reasons#tool-use',
        docTitle: 'Stop Reasons',
        headingPath: 'tool_use',
        citationUrl:
          'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#tool-use',
        scopeStatus: 'in_scope',
        excerpt: 'stop_reason',
        sourceStage: 'search_docs',
      },
    ];
    const fallbackResolved = await resolveTurnSources({
      lessonContext: null,
      debriefContext: null,
      recallContext: {
        sessionId,
        lessonId: 'topic-1-3-lesson-3',
        beatId: 'beat_without_stored_sources',
        shownContent: [],
      },
      citations: fallbackCitations,
      activeRelease: {
        contentReleaseId: 'rel-turn-src-v1',
        pineconeNamespace: 'ns-turn-src-v1',
        corpusVersion: '2026-12-23',
        versionLabel: 'v1',
        manifestHash: 'hash_turn_src_v1',
        activatedAt: new Date().toISOString(),
        activatedBy: 'test',
      },
      beatIndex: 0,
      lessonView: 'step',
      quizQuestionIndex: 0,
      fencedTurn: { turnId, expectedGeneration: 1, learnerId },
      examCode: 'demo-f',
    });
    expect(fallbackResolved.citations.map((c) => c.docSlug)).toEqual([
      'platform/handling-stop-reasons',
    ]);
    expect(fallbackResolved.prefixCitations).toEqual([]);
    expect(fallbackResolved.searchCitations.map((c) => c.docSlug)).toEqual([
      'platform/handling-stop-reasons',
    ]);
    expect([...fallbackResolved.passages.keys()]).toEqual([3]);
  });
});
