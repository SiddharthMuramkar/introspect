# Debrief Eval Report (after)

- Mode: `live`
- Model: `deepseek-ai/DeepSeek-V4.1-Flash` | Reasoning effort: `low` (ADR-0007)
- Conversations: 18 (10 Topic Test, 8 Mock Exam) | Turns: 32
- Words: median 95, p95 145, max 170 (opening max 126, follow-up max 170)
- First words (ms): median 1606.1999999999998, p95 2354 | Conversations stopped by an error: 0
- Deterministic pass rate: 31/32 turns (96.9%)

## Per-Check Pass Rates
- `word_limit`: 31/32 (96.9%)
- `no_headings`: 32/32 (100.0%)
- `no_checklists`: 32/32 (100.0%)
- `no_forbidden_terms`: 32/32 (100.0%)
- `no_unsolicited_policy`: 32/32 (100.0%)
- `no_raw_urls`: 32/32 (100.0%)
- `verified_citations`: 32/32 (100.0%)
- `single_question_focus`: 32/32 (100.0%)
- `shared_root_cause`: 2/2 (100.0%)
- `no_ask_twice_or_bypassed_ask`: 32/32 (100.0%)
- `pinned_revision_fidelity`: 1/1 (100.0%)
- `remaining_count`: 16/16 (100.0%)
- `asks_once_first`: 10/11 (90.9%)
- `perfect_score_challenge`: 3/3 (100.0%)
- `out_of_scope_redirect`: 1/1 (100.0%)

## Conversations
- [PASS] `tt-01-d1-opener-triage-and-ask` (topic_test, prefixStable=true): T1:62w/120w[OK]
- [PASS] `tt-02-d1-ask-once-never-twice` (topic_test, prefixStable=true): T1:71w/120w[OK] | T2:104w/150w[OK] | T3:54w/150w[OK]
- [PASS] `tt-03-d2-just-explain-bypass` (topic_test, prefixStable=true): T1:115w/120w[OK] | T2:62w/150w[OK]
- [PASS] `tt-04-d2-shared-root-cause` (topic_test, prefixStable=true): T1:86w/120w[OK] | T2:105w/150w[OK]
- [PASS] `tt-05-d3-name-specific-question` (topic_test, prefixStable=true): T1:73w/120w[OK] | T2:95w/150w[OK]
- [PASS] `tt-06-d3-ask-for-more-detail` (topic_test, prefixStable=true): T1:66w/120w[OK] | T2:170w/360w[OK]
- [FAIL] `tt-07-d4-unanswered-question` (topic_test, prefixStable=true): T1:126w/120w[FAIL:word_limit,asks_once_first] | T2:125w/150w[OK]
- [PASS] `tt-08-d4-perfect-score-100pct` (topic_test, prefixStable=true): T1:95w/120w[OK]
- [PASS] `tt-09-d5-perfect-score-with-flagged-guess` (topic_test, prefixStable=true): T1:105w/120w[OK]
- [PASS] `tt-10-d5-pinned-revision-and-policy-asked` (topic_test, prefixStable=true): T1:98w/120w[OK] | T2:61w/150w[OK]
- [PASS] `mock-01-opening-top-gap-cluster` (mock_exam, prefixStable=true): T1:71w/120w[OK]
- [PASS] `mock-02-shared-cause-across-scenarios` (mock_exam, prefixStable=true): T1:94w/120w[OK] | T2:121w/150w[OK]
- [PASS] `mock-03-steering-next-and-just-explain` (mock_exam, prefixStable=true): T1:109w/120w[OK] | T2:72w/150w[OK] | T3:125w/150w[OK]
- [PASS] `mock-04-jump-to-lazy-loaded-question` (mock_exam, prefixStable=true): T1:77w/120w[OK] | T2:145w/150w[OK]
- [PASS] `mock-05-expired-timer-unanswered-tail` (mock_exam, prefixStable=true): T1:72w/120w[OK]
- [PASS] `mock-06-perfect-score-60-of-60` (mock_exam, prefixStable=true): T1:99w/120w[OK]
- [PASS] `mock-07-practice-retake-scoring-question` (mock_exam, prefixStable=true): T1:61w/120w[OK] | T2:135w/150w[OK]
- [PASS] `mock-08-out-of-scope-detour-and-back` (mock_exam, prefixStable=true): T1:79w/120w[OK] | T2:133w/150w[OK]
