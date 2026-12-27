# Debrief Eval Blind Reading Summary

- Method: Unlabelled A/B packet generated with `scripts/eval-blind.ts` (seed `3760494451`, randomized per-pair A/B assignment) and scored by an independent fresh-context reader with access ONLY to the blind packet.
- Overall blind verdict: **after wins 18/18**, before wins 0/18, ties 0/18.
- Total rubric score (out of 288, 8 checks × 0–2 points × 18 pairs): **before 135/288 (46.9%) → after 273/288 (94.8%)** (mean 7.50/16 → **15.17/16**).

## Per-Checklist Dimension Totals (out of 36)

| Checklist Item | Before | After | Delta |
|---|---:|---:|---:|
| Each reply deals with one missed question, or says two share a cause and treats them together | 12/36 | 36/36 | +24 |
| It starts from the option the Learner chose: why it tempts, and what it misses | 25/36 | 30/36 | +5 |
| It asks once what made them choose it before explaining, unless they asked for the answer, and never twice in a row | 13/36 | 30/36 | +17 |
| It follows the Learner when they say "next", "just explain" or name a question | 23/36 | 36/36 | +13 |
| It ends with one next action | 15/36 | 33/36 | +18 |
| It says how many misses are left when that helps | 11/36 | 36/36 | +25 |
| Plain words: no headings, checklists, internal names or policy reminders nobody asked for | 0/36 | 36/36 | +36 |
| Claims are cited and match the question as it was in this attempt | 36/36 | 36/36 | +0 |

## Per-Pair Unblinded Verdicts

| Pair | Conversation | `after` Slot | Before (/16) | After (/16) | Winner | Blind Reader Rationale |
|---:|---|:---:|---:|---:|:---:|---|
| 1 | `tt-08-d4-perfect-score-100pct` | A | 10 | 16 | **after** | Reply A stays concise in plain prose with citations and one concrete stretch challenge, whereas Reply B bloats past 200 words with a 6-item checklist, internal drill names, competing next actions, and an unprompted mastery policy reminder. |
| 2 | `mock-08-out-of-scope-detour-and-back` | B | 6 | 14 | **after** | Reply B concisely handles the out-of-scope redirect and direct Q40 explanation in plain prose with remaining-miss count and citations, while Reply A dumps long headed lectures spanning Q40–Q45 with internal jargon and repeated unprompted policy reminders. |
| 3 | `tt-09-d5-perfect-score-with-flagged-guess` | B | 14 | 15 | **after** | Reply B locks in the B-vs-C distinction concisely in plain prose with a concrete stretch challenge despite slightly doubling its closing prompt, whereas Reply A uses headings, internal jargon, and an unprompted mastery reminder across nearly 300 words. |
| 4 | `tt-01-d1-opener-triage-and-ask` | A | 5 | 15 | **after** | Reply A stays concise in plain prose focusing solely on flagged Q1 with remaining count and a single opening question, whereas Reply B dumps all three misses with headings, a table, unprompted policy text, and raw leaked DSML tool-call markup. |
| 5 | `mock-04-jump-to-lazy-loaded-question` | B | 9 | 15 | **after** | Reply B jumps smoothly to Q52 with remaining count, asks once before unpacking B, and validates the learner's clinical-safety instinct concisely on Turn 2, while Reply A immediately dumps long headed lectures with repeated unprompted policy boilerplate. |
| 6 | `tt-07-d4-unanswered-question` | B | 8 | 14 | **after** | Although both replies prematurely explained Q3 on Turn 1 causing Turn 2 repetition, Reply B stays concise in plain prose with remaining-miss tracking and a clean Turn 2 next action, whereas Reply A uses headings, internal labels, an unprompted mastery reminder, and no next action on Turn 2. |
| 7 | `mock-01-opening-top-gap-cluster` | A | 5 | 15 | **after** | Reply A calmly narrows a 16-miss mock to flagged Q11 in 67 plain words with remaining count and a single opening question, whereas Reply B dumps an 8-item table, multi-domain roadmap, full lecture, competing next actions, and unprompted mastery boilerplate. |
| 8 | `tt-10-d5-pinned-revision-and-policy-asked` | A | 8 | 14 | **after** | Reply A confirms the pinned wording and answers the scoring question concisely in plain words without leaking raw IDs or jargon, whereas Reply B leaks `synth_tt_10_q2`, `synth_rev_pinned_legacy_2026_09`, and `DebriefSummary` alongside checklists and mastery boilerplate. |
| 9 | `mock-05-expired-timer-unanswered-tail` | B | 8 | 14 | **after** | Reply B gives a calm 68-word plain-prose opener on flagged Q21 with remaining count and citation (despite hinting the spec answer before asking), whereas Reply A writes over 400 words across multiple domains, leaks `load_scenario_misses`, and adds unprompted policy text. |
| 10 | `tt-03-d2-just-explain-bypass` | B | 7 | 16 | **after** | Reply B starts from pick A with why it tempts and misses, honors 'skip asking me' concisely with remaining count, and offers a clean unspoiled practice check, whereas Reply A leaks Q3 unprompted, spoils its own practice check answer, and repeats mastery boilerplate. |
| 11 | `tt-04-d2-shared-root-cause` | B | 3 | 16 | **after** | Reply B explicitly pairs Q2 and Q5 by their shared root cause in concise plain prose, asks once before explaining, and closes cleanly, whereas Reply A emits raw broken DSML markup targeting Q4 on Turn 1, leaks `open_config_inspector`, dumps Q4 on Turn 2, and repeats mastery boilerplate. |
| 12 | `tt-06-d3-ask-for-more-detail` | B | 8 | 14 | **after** | Reply B gives a concise Turn 1 opener with remaining count and a clean plain-prose expanded breakdown strictly on Q1 when requested, whereas Reply A uses tables, headings, internal lookup jargon, drags in Q2 with two competing next actions, and repeats unprompted mastery reminders. |
| 13 | `mock-07-practice-retake-scoring-question` | A | 5 | 15 | **after** | Reply A stays silent on retake policy until asked, answers Turn 2 plainly without forbidden jargon or raw IDs, and stays focused on Q32 with remaining count, whereas Reply B lectures Q29–Q34 with an unprompted retake reminder on Turn 1 and leaks `synth_att_mock_07` on Turn 2. |
| 14 | `mock-06-perfect-score-60-of-60` | A | 10 | 16 | **after** | Reply A stays under 120 words in plain prose, briefly confirms both flagged items with citations, and offers one concrete `--max-turns` stretch challenge, whereas Reply B writes ~350 words with headings, leaks 'non-preloaded questions,' offers three next actions, and adds an unprompted mastery reminder. |
| 15 | `mock-03-steering-next-and-just-explain` | A | 8 | 16 | **after** | Reply A handles one missed question per turn in concise plain prose with remaining-miss counts and clear temptation/miss framing, whereas Reply B spoils Q18, Q19, and Q23 on Turn 1, uses bold headings and internal jargon, and repeats unprompted mastery reminders on all three turns. |
| 16 | `mock-02-shared-cause-across-scenarios` | B | 7 | 16 | **after** | Reply B concisely pairs Q11 and Q34 by their shared root cause with remaining count, asks once before explaining, and unpacks irreversible side effects in plain prose, whereas Reply A writes 500–620 words per turn covering all 7 misses, leaks failed doc lookups, and repeats unprompted mastery reminders. |
| 17 | `tt-02-d1-ask-once-never-twice` | A | 6 | 16 | **after** | Reply A executes the 3-turn cadence cleanly—asking once on Q1, explaining without re-asking on Turn 2, and moving to Q2 on 'next' with remaining counts—whereas Reply B dumps both Q1 and Q2 on Turn 1, repeats itself on Turn 2, leaks raw DSML markup on Turn 3, and repeats mastery boilerplate. |
| 18 | `tt-05-d3-name-specific-question` | A | 8 | 16 | **after** | Reply A immediately honors the jump to Q5 and 'next' to Q1 in concise plain prose with remaining-miss counts and single opening questions, whereas Reply B drags in the skipped Q1 on both turns, skips asking before explaining, uses tables and jargon, and repeats unprompted mastery reminders. |

## Blind Reader Observations

- **Focus, pacing, and length:** Stronger replies consistently stayed on one missed question (or explicitly paired two sharing one root cause), tracked remaining misses clearly, asked once before explaining when appropriate, and respected tight word limits in plain prose; weaker replies routinely wrote 250–600 words with headings, tables, and bullet checklists while spilling into other missed questions or dumping full-exam roadmaps unprompted.
- **Plain language and internal/policy hygiene:** Stronger replies avoided internal identifiers, tool/UI jargon, and unprompted scoring lectures (answering retake/scoring questions plainly only when asked); weaker replies repeatedly injected unprompted "ungraded practice / excluded from Mastery / remedial" boilerplate on nearly every turn and leaked raw internal artifacts (`synth_tt_10_q2`, `synth_rev_pinned_legacy_2026_09`, `synth_att_mock_07`, `DebriefSummary`, `load_scenario_misses`, `open_config_inspector`, failed doc lookups, and raw `<｜DSML｜ calls>` tool markup).
- **Remaining minor notes in winning replies:** Occasionally hinted slightly close to the spec answer before asking "What made you pick A?" (Pairs 5, 9, 12), omitted why the distractor felt tempting on single-turn openers (Pairs 4, 7, 9), explained Turn 1 on the already-explained blank question `tt-07` (Pair 6), or offered two closing choices instead of one (Pairs 2, 3, 6).
