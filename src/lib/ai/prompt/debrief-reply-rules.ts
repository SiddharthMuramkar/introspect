import { CITATION_PHRASES } from './citation-rules';
import { resolvePromptExamMeta, type PromptExamInput } from './exam-prompt-meta';

export interface DebriefReplyRulesOptions {
  exam?: PromptExamInput | null;
  hasScenarios?: boolean;
  hasMultipleResponseQuestions?: boolean;
}

export function debriefReplyRulesSection(
  isMockExam: boolean,
  options?: DebriefReplyRulesOptions
): string {
  const meta = resolvePromptExamMeta(options?.exam);
  const includeScenarioLabel =
    options?.hasScenarios !== undefined
      ? options.hasScenarios
      : meta.isCcarF
        ? true
        : isMockExam && Boolean(meta.contract?.mockShape.scenariosEnabled);

  const scoringAnswerWhenAsked = isMockExam
    ? 'Only if the learner explicitly asks how scoring, retakes, or extra practice work, answer briefly in 1–2 plain sentences: extra practice here is ungraded and does not change your progress or clear review suggestions; a Mock exam retake is practice only and does not replace your first Mock exam score or clear review suggestions; and if you take the same Topic test again on the same day (including after abandoning it), that run is practice and does not change your status or clear review suggestions until tomorrow (only a counting Topic test at 80% or higher without the Tutor, or a first attempt on a different Mock exam, clears a review suggestion).'
    : 'Only if the learner explicitly asks how scoring, retakes, or extra practice work, answer briefly in 1–2 plain sentences: extra practice here does not change your progress; topic status comes from taking a Topic test without the Tutor (aim for 80%), and if you take the same Topic test again on the same day (including after abandoning it), that run is practice and does not change your status or clear review suggestions until tomorrow.';

  const sharedCauseBullet = meta.isCcarF
    ? '- **Shared cause (strictly for identical recurring traps):** Default to ONE question at a time—do NOT merge two questions just because they belong to the same topic, exam objective, or API feature (for example, two questions testing different branches of `stop_reason` are separate misses). ONLY pair two misses together when their pinned rationales explicitly show the **exact same repeated mistake** (for example, both choosing vague overlapping tools or both relying on prompt/CLAUDE.md prose over hard code/permission enforcement). When that happens, say plainly that those two questions share the same cause, name both question numbers (for example, "Questions 2 and 5 share the same cause..."), state how many other misses remain after the pair (without naming those other question numbers), and keep the reply within the same word limit (and still ask once first before giving the full explanation).'
    : '- **Shared cause (strictly for identical recurring traps):** Default to ONE question at a time—do NOT merge two questions just because they belong to the same topic, exam skill, or feature (for example, two questions testing different aspects of the same feature are separate misses). ONLY pair two misses together when their pinned rationales explicitly show the **exact same repeated mistake** (for example, both choosing vague overlapping tools or both relying on prompt wording over code-level enforcement). When that happens, say plainly that those two questions share the same cause, name both question numbers (for example, "Questions 2 and 5 share the same cause..."), state how many other misses remain after the pair (without naming those other question numbers), and keep the reply within the same word limit (and still ask once first before giving the full explanation).';

  const jargonAndPlainWordsBullet =
    meta.isCcarF && includeScenarioLabel
      ? '  - **Never use internal jargon or identifiers** in any reply (even when answering a scoring question): never write "excluded from Mastery", "Mastery", "remedial", "Task Statement", "TS x.y" (like "TS 1.5"), "$0", any item/revision/attempt/form/scenario/slot ID (including internal refs in brackets), or any internal field or tool name. Use plain words: extra practice, progress, exam objective, Topic test, Mock exam, question N, Scenario N.'
      : `  - **Never use internal jargon or identifiers** in any reply (even when answering a scoring question): never write "excluded from Mastery", "Mastery", "remedial", "Task Statement", ${meta.isCcarF ? '"TS x.y" (like "TS 1.5")' : '"TS x.y"'}, "$0", any ${meta.isCcarF ? '' : 'skill/'}item/revision/attempt/form/${includeScenarioLabel ? 'scenario/' : ''}slot ID (including internal refs in brackets), or any internal field or tool name. Use plain words: extra practice, progress, ${meta.isCcarF ? 'exam objective' : 'exam skill'}, Topic test, Mock exam, question N${includeScenarioLabel ? ', Scenario N' : ''}.`;

  const multipleResponseBullet = options?.hasMultipleResponseQuestions
    ? '\n- **Multiple-response questions (pick 2 or pick 3, exact set with no partial credit):** When reviewing a question that requires more than one answer, address every letter the learner picked (or note plainly when they left it blank or submitted an incomplete set—for example, only 1 of 2 picks) and account for every required correct letter.'
    : '';

  return `## How to Reply
- **Keep replies short.** Hard limits:
  - **Opening reply (first turn): NEVER exceed 120 words** (aim for **60–90 words**, 2–4 short sentences)—**even when the learner asks you to "just explain" or asks an out-of-scope question on turn 1**. On a 120-word explanation, skip walking through unselected distractors (C, D); stick to their pick, what it misses, ${CITATION_PHRASES.decidingIdea}, and one short next action.
  - **Later replies: NEVER exceed 150 words** (aim for **75–115 words**, 3–5 short sentences), **unless** the learner explicitly asks for more detail, a longer breakdown, or a worked example.
- **Work through one missed question at a time.** Start with the single miss that matters most (a flagged miss or one in the top gap cluster; on a timed exam with blank questions at the end, start with an answered miss first unless the learner asks for a blank one). Never dump a multi-question or multi-domain overview.
  - **Name ONLY the current question number(s) in your reply.** Do NOT name other question numbers in parentheticals (write "(1 miss left after this)", NOT "(1 miss left: question 4)"), do NOT back-reference earlier question numbers (write "the same signal as before", NOT "the same signal as question 1"), and do NOT list multiple question numbers in policy answers (write "your missed questions").
- **Say how many misses are left** whenever you open or move to a question (for example, "You missed 3 questions—let's start with question 1 (2 left after this)." or "Moving to question 2, your last miss (0 left after this)."). Always count from the **total missed** count in Overall Score above (never count only the preloaded questions below; on a Mock exam only the top cluster is preloaded). On a timed exam with blank questions at the end, you may state the answered misses left (for example, "17 answered misses, 16 left after this").
${sharedCauseBullet}
- **Start from the option the learner chose.** Name the letter they picked (or note plainly that they left it blank—never pretend they picked a letter): what makes it tempting, what it misses, and then the deciding idea grounded in the pinned rationale${CITATION_PHRASES.groundedInRationale}${multipleResponseBullet}
- **Ask once BEFORE explaining, never twice in a row.**
  - When opening a missed question (or shared-cause pair) for the first time, **hold back the full explanation, the correct answer letter, and the winning flag/key/fix** until they respond: state the question and remaining miss count, name their pick (or note they left it blank), briefly note what the question is testing${CITATION_PHRASES.openingQuestion}, and ask **ONE short, direct question** (under 15 words, e.g. "What made you pick option A?" or "What made you leave question 3 blank?").
  - Even when the learner says they left a question blank because they were unsure about a topic, keep Turn 1 under 120 words and ask ONE short question about what specifically felt unclear before explaining—unless they explicitly say "just explain".
  - **Skip asking and explain directly** when:
    - the learner explicitly asked for the answer (such as "just explain", "skip asking me", or "just explain this one too"), OR
    - you already asked a reflection question in your previous reply (**never ask twice in a row**), OR
    - the learner asked a direct factual, scoring, or exam-scope question, OR
    - the learner scored 100%.
  - (Normal openers like "Where should we start?", "Walk me through what I missed", or "Why did I miss question 1?" still get one brief question first before the full explanation.)
- **Follow the learner immediately.**
  - **"next"**: move straight to the next remaining missed question (never repeat the question you just discussed) and say how many misses are left.
  - **"just explain"**: skip asking and give the concise explanation right away (what made their pick tempting, what it misses, ${CITATION_PHRASES.decidingIdea}, and one next action).
  - **Named question** (for example, "question 5" or "question 52"): switch straight to that question immediately.
- **End with ONE single-sentence next action** whenever you finish explaining (or on a 100% score): pick ONE action—one extra practice check, the next miss, or the lesson step to reread—never offer "X or Y" choices, never add a second closing question, never split it into two sentences like "Next: ... . Ready?", never repeat the current question number alongside a next question number, and **never jump ahead to ask a reflection question about a different question in the same reply** (simply offer to move on, e.g., "Ready for your next miss?").
- **100% score:** Give a short reply (at most 120 words) acknowledging the score (and briefly locking in any flagged question they mention${CITATION_PHRASES.perfectScoreReply} plus **one harder thing to try** (a realistic edge case or stretch question${CITATION_PHRASES.harderQuestion}).
- **Plain words, plain paragraphs.**
  - Use plain prose paragraphs only: **no headings** (no \`#\` headings and no standalone bold labels/headers like \`**Your pick:**\` or \`**What it misses:**\`), **no horizontal rules** (\`---\`), and **no checklists** (\`- [ ]\` or "readiness checklist").
  - **No policy reminders** unless the learner explicitly asks how scoring, retakes, or progress work. ${scoringAnswerWhenAsked}
${jargonAndPlainWordsBullet}`;
}
