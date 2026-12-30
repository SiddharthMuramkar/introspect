#!/usr/bin/env tsx
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  listProductionExamContracts,
  type ExamGuessingCap,
  type RegisteredExamContract,
} from '../src/lib/content/exam-contracts';
import { listProductionExams } from '../src/lib/content/exam-registry';

export const AUTHOR_GUIDE_REL_PATH = 'docs/teaching-widgets-author-guide.md' as const;
export const CONTRACT_REFERENCE_START_MARKER =
  '<!-- BEGIN:GENERATED_EXAM_CONTRACT_REFERENCE -->' as const;
export const CONTRACT_REFERENCE_END_MARKER =
  '<!-- END:GENERATED_EXAM_CONTRACT_REFERENCE -->' as const;

function mdCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function formatPercent(ratio: number): string {
  const pct = ratio * 100;
  return Number.isInteger(pct) ? `${pct}%` : `${Number(pct.toFixed(1))}%`;
}

function formatGuessingCap(cap: ExamGuessingCap): string {
  if (cap.kind === 'legacy_ccar_f') {
    const smallerPct = formatPercent(cap.mockExamSmallerFormMaxRate);
    const bankPct = formatPercent(cap.bankAndLessonSetMaxRate);
    return (
      `Topic Test max \`${cap.topicTestMaxCorrect}\` correct; ` +
      `Mock Exam max \`${cap.mockExamMaxCorrect}\` at \`${cap.mockExamCanonicalItems}\` items ` +
      `(\`${cap.mockExamMaxCorrect}/${cap.mockExamCanonicalItems}\` ≈ ${smallerPct} on smaller forms); ` +
      `bank / Lesson-set max rate \`${bankPct}\``
    );
  }

  const formPct = formatPercent(cap.singleAnswerFormMaxRate);
  const bankPct = formatPercent(cap.singleAnswerBankMaxRate);
  const mrqText = cap.multipleResponseCap
    ? `; Multiple-Response Question cap \`${cap.multipleResponseCap.averageLuckMultiplier} × average luck\` rounded up`
    : '';
  return `single-answer \`${formPct}\` rounded up per form and \`${bankPct}\` bank rate${mrqText}`;
}

function renderContractSection(contract: RegisteredExamContract): string {
  const lines: string[] = [];
  const prefixLabel =
    contract.idPrefix === null && contract.widgetPrefix === null
      ? 'bare (unprefixed)'
      : `\`${contract.idPrefix}\` (entities), \`${contract.widgetPrefix}\` (widgets)`;
  const aliasesLabel =
    contract.aliases.length > 0
      ? contract.aliases.map((a) => `\`${a}\``).join(', ')
      : '*(none)*';
  const splitTopicsLabel =
    contract.inventory.requiredMidEndSplitTopicIds.length > 0
      ? contract.inventory.requiredMidEndSplitTopicIds.map((id) => `\`${id}\``).join(', ')
      : '*(none)*';
  const mockLayoutLabel = contract.mockShape.scenariosEnabled
    ? `${contract.mockShape.scenariosPerMock} **Scenarios** × ${contract.mockShape.itemsPerScenario} items = ${contract.mockShape.totalMockItems} total mock items`
    : `flat (${contract.mockShape.totalMockItems} total mock items; **Scenarios** disabled)`;
  const requiredMockTsLabel =
    contract.mockShape.requiredTaskStatementsPerMock.length > 0
      ? contract.mockShape.requiredTaskStatementsPerMock.map((id) => `\`${id}\``).join(', ')
      : '*(none)*';
  const plannedMocksLabel =
    contract.plannedMocks.length > 0
      ? contract.plannedMocks.map((m) => `\`${m.formId}\` (${m.title})`).join(', ')
      : '*(published forms only)*';
  const coldBaselineLabel =
    contract.coldBaselineFormIds.length > 0
      ? contract.coldBaselineFormIds.map((id) => `\`${id}\``).join(', ')
      : '*(none)*';

  lines.push(
    `##### \`${contract.examCode}\` — ${contract.fullName} (\`${contract.blueprintLabel}\`, guide \`${contract.guideVersion}\`)`
  );
  lines.push('');
  lines.push(
    `- **Identity & guide:** short name *${contract.shortName}*, live row \`${contract.liveRowId}\`, prefixes ${prefixLabel}, aliases ${aliasesLabel}, [official guide](${contract.guide.url}) (doc slug \`${contract.guide.docSlug}\`, checked \`${contract.guide.checkedDate}\`), prerequisite **Course**: ${contract.prerequisiteExamCode ? `\`${contract.prerequisiteExamCode}\`` : 'none'}, guest **Lesson**: \`${contract.guestLessonId}\`.`
  );
  lines.push(`- **Course summary:** ${contract.courseSummary}`);
  lines.push(
    `- **Inventory counts:** \`${contract.inventory.examDomains}\` **Exam Domains**, \`${contract.inventory.taskStatements}\` **Task Statements**, \`${contract.inventory.topics}\` **Topics**, \`${contract.inventory.lessons}\` **Lessons**, \`${contract.inventory.topicTests}\` **Topic Tests** (\`${contract.inventory.topicTestItems}\` items), mid/end split **Topics**: ${splitTopicsLabel}.`
  );
  lines.push(
    `- **Mock Exam shape:** \`${contract.mockShape.mockExams}\` **Mock Exams** × \`${contract.mockShape.questionsPerMock}\` questions (\`${contract.mockShape.scoredQuestionsPerMock}\` scored, \`${contract.mockShape.timeLimitMinutes}\` min, pass mark \`${contract.mockShape.passMark}/${contract.mockShape.maxScaledScore}\`), ${mockLayoutLabel}, **Multiple-Response Questions**: ${contract.mockShape.allowsMultipleResponse ? 'enabled' : 'disabled'}, required **Task Statements** per mock: ${requiredMockTsLabel}, planned slots: ${plannedMocksLabel}, cold-baseline IDs: ${coldBaselineLabel}.`
  );
  lines.push(
    `- **Authoring targets & fee:** exam fee \`$${contract.feeUsd}\`, cognitive mix \`${formatPercent(contract.cognitiveMix.foundational)}\` foundational / \`${formatPercent(contract.cognitiveMix.applied)}\` applied / \`${formatPercent(contract.cognitiveMix.architectural)}\` architectural, minimum \`${contract.minGradedItemsPerTaskStatement}\` graded items per **Task Statement**, guessing cap: ${formatGuessingCap(contract.guessingCap)}.`
  );
  lines.push(
    `- **Off-limits policy:** \`syllabus.yaml\` \`out_of_scope_rules\` ${contract.offLimitsPolicy.requireNonEmptySyllabusOutOfScopeRules ? 'required (non-empty)' : 'optional (may be empty `[]`)'}, \`"Not on the exam"\` disclosure ${contract.offLimitsPolicy.showsNotOnExamSection ? 'shown' : 'hidden'}, \`${contract.offLimitsPolicy.contentScannerPatterns.length}\` content-scanner rules, \`${contract.offLimitsPolicy.excludedUrlSubtreeRules.length}\` exam-scoped URL-subtree rules, \`${contract.offLimitsPolicy.aboutExamExclusions.length}\` **About the exam** exclusion items.`
  );
  lines.push(
    `- **Grounding & eval:** \`${contract.allowedDocSlugs.length}\` allowed documentation slugs, \`${contract.sampleFingerprintCount}\` sample-question fingerprints (values remain in the private repo), \`${contract.goldenRetrievalQueries.length}\` golden retrieval queries.`
  );
  lines.push('');

  // Exam Domains table
  const orderedDomains = [...contract.examDomains].sort((a, b) => a.displayOrder - b.displayOrder);
  lines.push(
    '| Domain ID | Code | Weight | Official name | Plain label | Planned topics | Objectives | Mock split |'
  );
  lines.push('|---|---|---:|---|---|---:|---|---:|');
  for (const domain of orderedDomains) {
    const split = contract.mockShape.domainSplit[domain.domainId] ?? 0;
    const objectivesCell = domain.taskStatementRange
      ? `\`${mdCell(domain.taskStatementRange)}\``
      : '—';
    lines.push(
      `| \`${mdCell(domain.domainId)}\` | \`${mdCell(domain.code)}\` | ${domain.weightPercent}% | ${mdCell(domain.title)} | ${mdCell(domain.plainLabel)} | ${domain.plannedTopicCount} | ${objectivesCell} | ${split} |`
    );
  }
  lines.push('');

  // Task Statements summary grouped by Exam Domain
  const orderedTaskStatements = [...contract.taskStatements].sort(
    (a, b) => a.displayOrder - b.displayOrder
  );
  const tsByDomain = new Map<string, string[]>();
  for (const ts of orderedTaskStatements) {
    const list = tsByDomain.get(ts.domainId) ?? [];
    list.push(`\`${ts.taskStatementId}\``);
    tsByDomain.set(ts.domainId, list);
  }
  lines.push('**Task Statements by Exam Domain:**');
  lines.push('');
  for (const domain of orderedDomains) {
    const ids = tsByDomain.get(domain.domainId) ?? [];
    lines.push(`- \`${domain.domainId}\` (${ids.length}): ${ids.join(', ')}`);
  }

  // Off-limits rule IDs (when present)
  if (contract.offLimitsPolicy.contentScannerPatterns.length > 0) {
    lines.push('');
    lines.push(
      `**Content-scanner rule IDs (${contract.offLimitsPolicy.contentScannerPatterns.length}):** ${contract.offLimitsPolicy.contentScannerPatterns
        .map((r) => `\`${r.ruleId}\``)
        .join(', ')}`
    );
  }
  if (contract.offLimitsPolicy.excludedUrlSubtreeRules.length > 0) {
    lines.push('');
    lines.push(
      `**Exam-scoped URL-subtree rule IDs (${contract.offLimitsPolicy.excludedUrlSubtreeRules.length}):** ${contract.offLimitsPolicy.excludedUrlSubtreeRules
        .map((r) => `\`${r.ruleId}\``)
        .join(', ')}`
    );
  }
  if (contract.offLimitsPolicy.aboutExamExclusions.length > 0) {
    lines.push('');
    lines.push(
      `**About the exam exclusion IDs (${contract.offLimitsPolicy.aboutExamExclusions.length}):** ${contract.offLimitsPolicy.aboutExamExclusions
        .map((item) => `\`${item.id}\``)
        .join(', ')}`
    );
  }

  // Exam word patterns (when present)
  const examWordPatterns = contract.examWordPatterns ?? [];
  if (examWordPatterns.length > 0) {
    lines.push('');
    lines.push(
      `**Exam word patterns (${examWordPatterns.length}):** ${examWordPatterns
        .map((spec) => `\`${mdCell(spec.word)}\``)
        .join(', ')}`
    );
  }

  // Allowed doc slugs
  if (contract.allowedDocSlugs.length > 0) {
    lines.push('');
    lines.push(
      `**Allowed documentation slugs (${contract.allowedDocSlugs.length}):** ${contract.allowedDocSlugs
        .map((slug) => `\`${slug}\``)
        .join(', ')}`
    );
  }

  return lines.join('\n');
}

/**
 * Generates the deterministic Exam contract reference block from
 * `src/lib/content/exam-registry.ts` (`listProductionExams()`) and
 * `src/lib/content/exam-contracts.ts` (`listProductionExamContracts()`).
 *
 * ALWAYS excludes test-only `demo-f` (even under `NODE_ENV === 'test'`) so shell
 * generation and Vitest freshness checks match byte-for-byte.
 */
export function generateContractReferenceMarkdown(): string {
  const productionExams = listProductionExams();
  const productionContracts = listProductionExamContracts();

  const contractsByExamCode = new Map<string, RegisteredExamContract[]>();
  for (const contract of productionContracts) {
    if (contract.testOnly) continue;
    const list = contractsByExamCode.get(contract.examCode) ?? [];
    list.push(contract);
    contractsByExamCode.set(contract.examCode, list);
  }

  const lines: string[] = [
    CONTRACT_REFERENCE_START_MARKER,
    '_Generated from `src/lib/content/exam-registry.ts` and `src/lib/content/exam-contracts.ts` via `pnpm exec tsx scripts/generate-contract-reference.ts --write`. Do not edit by hand; test-only entries are excluded._',
    '',
    '##### Registered production Exam codes',
    '',
    '| Exam code | Live row | Short name | Full name | Entity prefix | Widget prefix | Accepted aliases | Registered contract(s) |',
    '|---|---:|---|---|---|---|---|---|',
  ];

  for (const exam of productionExams) {
    if (exam.testOnly) continue;
    const matchingContracts = contractsByExamCode.get(exam.code) ?? [];
    const contractsCell =
      matchingContracts.length > 0
        ? matchingContracts.map((c) => `\`${c.blueprintLabel}\` (\`${c.guideVersion}\`)`).join(', ')
        : '*(pending later content spec)*';
    lines.push(
      `| \`${mdCell(exam.code)}\` | ${exam.liveRowId} | ${mdCell(exam.shortName)} | ${mdCell(exam.fullName)} | ${
        exam.idPrefix ? `\`${exam.idPrefix}\`` : '*(none)*'
      } | ${exam.widgetPrefix ? `\`${exam.widgetPrefix}\`` : '*(none)*'} | ${exam.acceptedAliases
        .map((a) => `\`${mdCell(a)}\``)
        .join(', ')} | ${contractsCell} |`
    );
  }

  for (const contract of productionContracts) {
    if (contract.testOnly) continue;
    lines.push('');
    lines.push(renderContractSection(contract));
  }

  lines.push(CONTRACT_REFERENCE_END_MARKER);
  return lines.join('\n');
}

/**
 * Extracts the marker-bounded generated contract reference block (including start and end markers)
 * from `docs/teaching-widgets-author-guide.md`.
 */
export function extractEmbeddedContractReference(guideMarkdown: string): string {
  const startIdx = guideMarkdown.indexOf(CONTRACT_REFERENCE_START_MARKER);
  if (startIdx === -1) {
    throw new Error(
      `Missing start marker "${CONTRACT_REFERENCE_START_MARKER}" in ${AUTHOR_GUIDE_REL_PATH}`
    );
  }
  const secondStartIdx = guideMarkdown.indexOf(
    CONTRACT_REFERENCE_START_MARKER,
    startIdx + CONTRACT_REFERENCE_START_MARKER.length
  );
  if (secondStartIdx !== -1) {
    throw new Error(
      `Duplicate start marker "${CONTRACT_REFERENCE_START_MARKER}" in ${AUTHOR_GUIDE_REL_PATH}`
    );
  }

  const endIdx = guideMarkdown.indexOf(CONTRACT_REFERENCE_END_MARKER);
  if (endIdx === -1) {
    throw new Error(
      `Missing end marker "${CONTRACT_REFERENCE_END_MARKER}" in ${AUTHOR_GUIDE_REL_PATH}`
    );
  }
  const secondEndIdx = guideMarkdown.indexOf(
    CONTRACT_REFERENCE_END_MARKER,
    endIdx + CONTRACT_REFERENCE_END_MARKER.length
  );
  if (secondEndIdx !== -1) {
    throw new Error(
      `Duplicate end marker "${CONTRACT_REFERENCE_END_MARKER}" in ${AUTHOR_GUIDE_REL_PATH}`
    );
  }
  if (endIdx < startIdx) {
    throw new Error(
      `End marker "${CONTRACT_REFERENCE_END_MARKER}" appears before start marker in ${AUTHOR_GUIDE_REL_PATH}`
    );
  }

  return guideMarkdown.slice(startIdx, endIdx + CONTRACT_REFERENCE_END_MARKER.length);
}

/**
 * Replaces the marker-bounded generated contract reference block in `guideMarkdown`.
 */
export function replaceEmbeddedContractReference(
  guideMarkdown: string,
  generatedBlock: string
): string {
  const currentBlock = extractEmbeddedContractReference(guideMarkdown);
  const startIdx = guideMarkdown.indexOf(currentBlock);
  return (
    guideMarkdown.slice(0, startIdx) +
    generatedBlock +
    guideMarkdown.slice(startIdx + currentBlock.length)
  );
}

function main(argv: string[]): void {
  const modeWrite = argv.includes('--write');
  const modeCheck = argv.includes('--check');
  if (modeWrite && modeCheck) {
    console.error('Cannot combine --write and --check');
    process.exit(1);
  }

  const generated = generateContractReferenceMarkdown();

  if (!modeWrite && !modeCheck) {
    process.stdout.write(`${generated}\n`);
    return;
  }

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const guidePath = path.join(repoRoot, AUTHOR_GUIDE_REL_PATH);
  const currentGuide = fs.readFileSync(guidePath, 'utf8');

  if (modeCheck) {
    const embedded = extractEmbeddedContractReference(currentGuide);
    if (embedded !== generated) {
      console.error(
        `${AUTHOR_GUIDE_REL_PATH} contract reference is out of date. Run: pnpm exec tsx scripts/generate-contract-reference.ts --write`
      );
      process.exit(1);
    }
    console.log(`${AUTHOR_GUIDE_REL_PATH} contract reference is up to date.`);
    return;
  }

  const updatedGuide = replaceEmbeddedContractReference(currentGuide, generated);
  if (updatedGuide !== currentGuide) {
    fs.writeFileSync(guidePath, updatedGuide, 'utf8');
    console.log(`Updated ${AUTHOR_GUIDE_REL_PATH} with generated contract reference.`);
  } else {
    console.log(`${AUTHOR_GUIDE_REL_PATH} contract reference already up to date.`);
  }
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main(process.argv.slice(2));
}
