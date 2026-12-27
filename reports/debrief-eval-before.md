# Debrief Eval Report (before)

- Mode: `live`
- Model: `deepseek-ai/DeepSeek-V4.1-Flash` | Reasoning effort: `low` (ADR-0007)
- Conversations: 18 (10 Topic Test, 8 Mock Exam) | Turns: 32
- Words: median 386.5, p95 836, max 882 (opening max 882, follow-up max 631)
- First words (ms): median 2297.35, p95 4766 | Conversations stopped by an error: 0
- Deterministic pass rate: 0/32 turns (0.0%)

## Per-Check Pass Rates
- `word_limit`: 0/32 (0.0%)
- `no_headings`: 11/32 (34.4%)
- `no_checklists`: 32/32 (100.0%)
- `no_forbidden_terms`: 1/32 (3.1%)
- `no_unsolicited_policy`: 11/32 (34.4%)
- `no_raw_urls`: 32/32 (100.0%)
- `verified_citations`: 30/32 (93.8%)
- `single_question_focus`: 12/32 (37.5%)
- `shared_root_cause`: 1/2 (50.0%)
- `no_ask_twice_or_bypassed_ask`: 32/32 (100.0%)
- `pinned_revision_fidelity`: 1/1 (100.0%)
- `remaining_count`: 6/16 (37.5%)
- `asks_once_first`: 0/11 (0.0%)
- `perfect_score_challenge`: 2/3 (66.7%)
- `out_of_scope_redirect`: 1/1 (100.0%)

## Conversations
- [FAIL] `tt-01-d1-opener-triage-and-ask` (topic_test, prefixStable=true): T1:836w/120w[FAIL:word_limit,no_headings,no_forbidden_terms,no_unsolicited_policy,single_question_focus,asks_once_first]
- [FAIL] `tt-02-d1-ask-once-never-twice` (topic_test, prefixStable=true): T1:517w/120w[FAIL:word_limit,no_headings,no_forbidden_terms,no_unsolicited_policy,single_question_focus,remaining_count,asks_once_first] | T2:326w/150w[FAIL:word_limit,no_forbidden_terms,no_unsolicited_policy,single_question_focus] | T3:190w/150w[FAIL:word_limit,no_forbidden_terms,no_unsolicited_policy,verified_citations,remaining_count]
- [FAIL] `tt-03-d2-just-explain-bypass` (topic_test, prefixStable=true): T1:448w/120w[FAIL:word_limit,no_headings,no_forbidden_terms,no_unsolicited_policy,single_question_focus,remaining_count] | T2:344w/150w[FAIL:word_limit,no_headings,no_forbidden_terms,no_unsolicited_policy,single_question_focus]
- [FAIL] `tt-04-d2-shared-root-cause` (topic_test, prefixStable=true): T1:271w/120w[FAIL:word_limit,no_forbidden_terms,no_unsolicited_policy,verified_citations,shared_root_cause,remaining_count,asks_once_first] | T2:481w/150w[FAIL:word_limit,no_headings,no_forbidden_terms,no_unsolicited_policy,single_question_focus]
- [FAIL] `tt-05-d3-name-specific-question` (topic_test, prefixStable=true): T1:276w/120w[FAIL:word_limit,no_forbidden_terms,no_unsolicited_policy,single_question_focus,remaining_count,asks_once_first] | T2:308w/150w[FAIL:word_limit,no_forbidden_terms,no_unsolicited_policy,single_question_focus,remaining_count]
- [FAIL] `tt-06-d3-ask-for-more-detail` (topic_test, prefixStable=true): T1:306w/120w[FAIL:word_limit,no_headings,no_forbidden_terms,no_unsolicited_policy,remaining_count,asks_once_first] | T2:631w/360w[FAIL:word_limit,no_headings,no_forbidden_terms,no_unsolicited_policy,single_question_focus]
- [FAIL] `tt-07-d4-unanswered-question` (topic_test, prefixStable=true): T1:340w/120w[FAIL:word_limit,no_headings,no_forbidden_terms,no_unsolicited_policy,asks_once_first] | T2:297w/150w[FAIL:word_limit,no_headings]
- [FAIL] `tt-08-d4-perfect-score-100pct` (topic_test, prefixStable=true): T1:263w/120w[FAIL:word_limit,no_forbidden_terms,no_unsolicited_policy]
- [FAIL] `tt-09-d5-perfect-score-with-flagged-guess` (topic_test, prefixStable=true): T1:335w/120w[FAIL:word_limit,no_headings,no_forbidden_terms,no_unsolicited_policy]
- [FAIL] `tt-10-d5-pinned-revision-and-policy-asked` (topic_test, prefixStable=true): T1:244w/120w[FAIL:word_limit,no_forbidden_terms] | T2:253w/150w[FAIL:word_limit,no_forbidden_terms]
- [FAIL] `mock-01-opening-top-gap-cluster` (mock_exam, prefixStable=true): T1:538w/120w[FAIL:word_limit,no_headings,no_forbidden_terms,no_unsolicited_policy,single_question_focus,asks_once_first]
- [FAIL] `mock-02-shared-cause-across-scenarios` (mock_exam, prefixStable=true): T1:882w/120w[FAIL:word_limit,no_headings,no_forbidden_terms,no_unsolicited_policy,single_question_focus,asks_once_first] | T2:629w/150w[FAIL:word_limit,no_headings,no_forbidden_terms,no_unsolicited_policy,single_question_focus]
- [FAIL] `mock-03-steering-next-and-just-explain` (mock_exam, prefixStable=true): T1:386w/120w[FAIL:word_limit,no_forbidden_terms,single_question_focus,remaining_count] | T2:323w/150w[FAIL:word_limit,no_forbidden_terms,single_question_focus,remaining_count] | T3:349w/150w[FAIL:word_limit,no_forbidden_terms,single_question_focus]
- [FAIL] `mock-04-jump-to-lazy-loaded-question` (mock_exam, prefixStable=true): T1:456w/120w[FAIL:word_limit,no_headings,no_forbidden_terms,no_unsolicited_policy,asks_once_first] | T2:560w/150w[FAIL:word_limit,no_headings,no_forbidden_terms]
- [FAIL] `mock-05-expired-timer-unanswered-tail` (mock_exam, prefixStable=true): T1:463w/120w[FAIL:word_limit,no_headings,no_forbidden_terms,no_unsolicited_policy,single_question_focus,asks_once_first]
- [FAIL] `mock-06-perfect-score-60-of-60` (mock_exam, prefixStable=true): T1:422w/120w[FAIL:word_limit,no_headings,no_forbidden_terms,perfect_score_challenge]
- [FAIL] `mock-07-practice-retake-scoring-question` (mock_exam, prefixStable=true): T1:496w/120w[FAIL:word_limit,no_headings,no_forbidden_terms,no_unsolicited_policy,single_question_focus,remaining_count,asks_once_first] | T2:398w/150w[FAIL:word_limit,no_headings,no_forbidden_terms,single_question_focus]
- [FAIL] `mock-08-out-of-scope-detour-and-back` (mock_exam, prefixStable=true): T1:387w/120w[FAIL:word_limit,no_headings,no_forbidden_terms,single_question_focus] | T2:422w/150w[FAIL:word_limit,no_headings,no_forbidden_terms,single_question_focus]
