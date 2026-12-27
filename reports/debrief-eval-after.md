# Debrief Eval Report (after)

- Mode: `live`
- Model: `deepseek-ai/DeepSeek-V4.1-Flash` | Reasoning effort: `low` (ADR-0007)
- Conversations: 18 (10 Topic Test, 8 Mock Exam) | Turns: 32
- Words: median 91.5, p95 136, max 245 (opening max 134, follow-up max 245)
- First words (ms): median 1658.5, p95 3058.9 | Conversations stopped by an error: 0
- Deterministic pass rate: 26/32 turns (81.3%)

## Per-Check Pass Rates
- `word_limit`: 31/32 (96.9%)
- `no_headings`: 32/32 (100.0%)
- `no_checklists`: 32/32 (100.0%)
- `no_forbidden_terms`: 32/32 (100.0%)
- `no_unsolicited_policy`: 32/32 (100.0%)
- `no_raw_urls`: 32/32 (100.0%)
- `verified_citations`: 32/32 (100.0%)
- `single_question_focus`: 32/32 (100.0%)
- `shared_root_cause`: 1/2 (50.0%)
- `no_ask_twice_or_bypassed_ask`: 32/32 (100.0%)
- `pinned_revision_fidelity`: 1/1 (100.0%)
- `remaining_count`: 16/16 (100.0%)
- `asks_once_first`: 7/11 (63.6%)
- `perfect_score_challenge`: 3/3 (100.0%)
- `out_of_scope_redirect`: 1/1 (100.0%)

## Conversations
- [PASS] `tt-01-d1-opener-triage-and-ask` (topic_test, prefixStable=true): T1:63w/120w[OK]
- [PASS] `tt-02-d1-ask-once-never-twice` (topic_test, prefixStable=true): T1:81w/120w[OK] | T2:92w/150w[OK] | T3:59w/150w[OK]
- [PASS] `tt-03-d2-just-explain-bypass` (topic_test, prefixStable=true): T1:87w/120w[OK] | T2:58w/150w[OK]
- [PASS] `tt-04-d2-shared-root-cause` (topic_test, prefixStable=true): T1:72w/120w[OK] | T2:127w/150w[OK]
- [FAIL] `tt-05-d3-name-specific-question` (topic_test, prefixStable=true): T1:80w/120w[FAIL:asks_once_first] | T2:70w/150w[OK]
- [FAIL] `tt-06-d3-ask-for-more-detail` (topic_test, prefixStable=true): T1:91w/120w[FAIL:asks_once_first] | T2:245w/360w[OK]
- [FAIL] `tt-07-d4-unanswered-question` (topic_test, prefixStable=true): T1:97w/120w[FAIL:asks_once_first] | T2:98w/150w[OK]
- [PASS] `tt-08-d4-perfect-score-100pct` (topic_test, prefixStable=true): T1:106w/120w[OK]
- [PASS] `tt-09-d5-perfect-score-with-flagged-guess` (topic_test, prefixStable=true): T1:105w/120w[OK]
- [PASS] `tt-10-d5-pinned-revision-and-policy-asked` (topic_test, prefixStable=true): T1:91w/120w[OK] | T2:71w/150w[OK]
- [PASS] `mock-01-opening-top-gap-cluster` (mock_exam, prefixStable=true): T1:99w/120w[OK]
- [FAIL] `mock-02-shared-cause-across-scenarios` (mock_exam, prefixStable=true): T1:89w/120w[FAIL:shared_root_cause] | T2:119w/150w[OK]
- [FAIL] `mock-03-steering-next-and-just-explain` (mock_exam, prefixStable=true): T1:134w/120w[FAIL:word_limit] | T2:81w/150w[OK] | T3:127w/150w[OK]
- [PASS] `mock-04-jump-to-lazy-loaded-question` (mock_exam, prefixStable=true): T1:84w/120w[OK] | T2:136w/150w[OK]
- [PASS] `mock-05-expired-timer-unanswered-tail` (mock_exam, prefixStable=true): T1:82w/120w[OK]
- [PASS] `mock-06-perfect-score-60-of-60` (mock_exam, prefixStable=true): T1:95w/120w[OK]
- [FAIL] `mock-07-practice-retake-scoring-question` (mock_exam, prefixStable=true): T1:79w/120w[FAIL:asks_once_first] | T2:104w/150w[OK]
- [PASS] `mock-08-out-of-scope-detour-and-back` (mock_exam, prefixStable=true): T1:114w/120w[OK] | T2:127w/150w[OK]
