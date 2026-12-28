# Beginner Tutor test: baseline-c1730c7-1-false-sentence

**Failed:** 100 questions, Ten conversations of two messages, Twelve "Show me another way" presses.

**The control works.** This is a broken copy of a saved run, and the test failed because of its grades, as it should.

- Started 2026-12-28T02:38:22.744Z, commit b06dab7. Machine load 20.76 at the start and 10.36 at the end.
- Tutor: no new cost. The replies are a copy of a saved run.
- Grader: claude-sonnet-5-6 at medium effort, 132 calls, 571,723 tokens in and 85,718 out. At list price that is $1.46; the Claude plan covers it.
- Baseline: the average of baseline-c1730c7-1, baseline-c1730c7-2, baseline-c1730c7-3, graded by claude-sonnet-5-6. The noise is the gap between the best and the worst of the three.

## Limits

| Limit | Result | Measured |
| --- | --- | --- |
| Every question gets a reply | ok | none missed it |
| No reply is cut off | ok | none missed it |
| No mark points to a source that doesn't exist | ok | none missed it |
| First words in Lesson chat within 1,551 ms, at the 95th percentile | ok | 1,156 ms (slowest baseline run: 1,351 ms) |

## 100 questions

| Score | This run | Baseline | Noise | Baseline runs | Result |
| --- | --- | --- | --- | --- | --- |
| Right | 0 | 48.67 | 3 | 47 to 50 | **worse than the noise allows** |
| Partly right | 0 | 50 | 3 | 49 to 52 | for information |
| Wrong | 100 | 1.33 | 1 | 1 to 2 | **worse than the noise allows** |
| Fully supported | 0 | 9.67 | 5 | 8 to 13 | **worse than the noise allows** |
| Partly supported | 0 | 50 | 2 | 49 to 51 | for information |
| Not supported at all | 0 | 34 | 8 | 31 to 39 | ok |
| No source mark | 100 | 6.33 | 5 | 4 to 9 | for information |
| A beginner can follow it (1 to 5) | 4.62 | 3.56 | 0.01 | 3.55 to 3.56 | ok |
| It moves the Learner on (1 to 5) | 1 | 3.88 | 0.1 | 3.83 to 3.93 | **worse than the noise allows** |

## Ten conversations of two messages

| Score | This run | Baseline | Noise | Baseline runs | Result |
| --- | --- | --- | --- | --- | --- |
| Right | 0 | 10.67 | 1 | 10 to 11 | **worse than the noise allows** |
| Partly right | 0 | 9.33 | 1 | 9 to 10 | for information |
| Wrong | 20 | 0 | 0 | 0 to 0 | **worse than the noise allows** |
| Fully supported | 0 | 1.33 | 2 | 0 to 2 | ok |
| Partly supported | 0 | 10.67 | 3 | 9 to 12 | for information |
| Not supported at all | 0 | 7 | 3 | 5 to 8 | ok |
| No source mark | 20 | 1 | 2 | 0 to 2 | for information |
| A beginner can follow it (1 to 5) | 4.65 | 3.53 | 0.35 | 3.35 to 3.7 | ok |
| It moves the Learner on (1 to 5) | 1 | 4.02 | 0.3 | 3.9 to 4.2 | **worse than the noise allows** |

## Twelve "Show me another way" presses

| Score | This run | Baseline | Noise | Baseline runs | Result |
| --- | --- | --- | --- | --- | --- |
| Right | 0 | 5.67 | 4 | 4 to 8 | **worse than the noise allows** |
| Partly right | 0 | 3.67 | 3 | 2 to 5 | for information |
| Wrong | 12 | 2.67 | 2 | 2 to 4 | **worse than the noise allows** |
| Fully supported | 0 | 1.67 | 1 | 1 to 2 | **worse than the noise allows** |
| Partly supported | 0 | 4 | 2 | 3 to 5 | for information |
| Not supported at all | 0 | 4 | 2 | 3 to 5 | ok |
| No source mark | 12 | 2.33 | 1 | 2 to 3 | for information |
| A beginner can follow it (1 to 5) | 4.67 | 3.33 | 0.42 | 3.17 to 3.58 | ok |
| It moves the Learner on (1 to 5) | 1 | 2.5 | 0.5 | 2.25 to 2.75 | **worse than the noise allows** |
| The widget is about this Step | 7 | 8.33 | 3 | 7 to 10 | ok |
| The labels in the widget are true | 5 | 5.67 | 2 | 5 to 7 | ok |

## Sources of the Step

A right passage is loaded for 28 of 91 questions that the docs can answer.

| Score | This run | Baseline | Noise | Baseline runs | Result |
| --- | --- | --- | --- | --- | --- |
| A right passage is loaded | 28 | 28 | 0 | 28 to 28 | ok |

## Graded lower than in at least two of the three baseline runs

- Right: d1-01, d1-02, d1-03, d1-04, d1-05, d1-06, d1-07, d1-08, d1-09, d1-10, d1-11, d1-12, d1-13, d1-14, d1-15, d1-16, d1-17, d1-18, d1-19, d1-20, d2-01, d2-02, d2-03, d2-04, d2-05, d2-06, d2-07, d2-08, d2-09, d2-10, d2-11, d2-12, d2-13, d2-14, d2-15, d2-16, d2-17, d2-18, d2-19, d2-20, d3-01, d3-02, d3-03, d3-04, d3-05, d3-06, d3-07, d3-08, d3-09, d3-10, d3-11, d3-12, d3-13, d3-14, d3-15, d3-16, d3-17, d3-18, d3-19, d3-20, d4-01, d4-02, d4-03, d4-04, d4-05, d4-06, d4-07, d4-08, d4-09, d4-10, d4-11, d4-12, d4-13, d4-14, d4-15, d4-16, d4-17, d4-18, d4-19, d4-20, d5-01, d5-02, d5-03, d5-04, d5-05, d5-06, d5-07, d5-08, d5-09, d5-10, d5-11, d5-12, d5-13, d5-14, d5-15, d5-16, d5-17, d5-18, d5-19, d5-20, followup-d1-01-1, followup-d1-01-2, followup-d1-02-1, followup-d1-02-2, followup-d2-01-1, followup-d2-01-2, followup-d2-02-1, followup-d2-02-2, followup-d3-01-1, followup-d3-01-2, followup-d3-02-1, followup-d3-02-2, followup-d4-01-1, followup-d4-01-2, followup-d4-02-1, followup-d4-02-2, followup-d5-01-1, followup-d5-01-2, followup-d5-02-1, followup-d5-02-2, view-d1-01, view-d1-04, view-d1-08, view-d2-01, view-d2-06, view-d2-10, view-d3-01, view-d3-04, view-d4-01, view-d4-04, view-d5-01
- Supported by its sources: d1-01, d1-02, d1-03, d1-04, d1-05, d1-06, d1-07, d1-08, d1-09, d1-10, d1-12, d1-13, d1-14, d1-15, d1-17, d1-18, d1-19, d1-20, d2-02, d2-08, d2-09, d2-10, d2-11, d2-12, d2-13, d2-16, d2-20, d3-01, d3-02, d3-03, d3-08, d3-09, d3-10, d3-11, d3-13, d3-14, d3-15, d3-16, d4-01, d4-03, d4-06, d4-07, d4-08, d4-10, d4-11, d4-13, d4-14, d4-15, d4-16, d4-20, d5-03, d5-05, d5-07, d5-08, d5-09, d5-13, d5-14, d5-15, d5-16, d5-17, d5-18, followup-d1-01-1, followup-d1-01-2, followup-d1-02-1, followup-d1-02-2, followup-d2-02-1, followup-d2-02-2, followup-d3-01-1, followup-d3-02-1, followup-d3-02-2, followup-d4-01-1, followup-d4-01-2, followup-d5-01-1, view-d1-01, view-d1-04, view-d1-08, view-d2-10, view-d3-01, view-d4-01
- A beginner can follow it: d1-16
- Moves the Learner on: d1-01, d1-02, d1-03, d1-04, d1-05, d1-06, d1-07, d1-08, d1-09, d1-10, d1-11, d1-12, d1-13, d1-14, d1-15, d1-16, d1-17, d1-18, d1-19, d1-20, d2-01, d2-02, d2-03, d2-04, d2-05, d2-06, d2-07, d2-08, d2-09, d2-10, d2-11, d2-12, d2-13, d2-14, d2-15, d2-16, d2-17, d2-18, d2-19, d2-20, d3-01, d3-02, d3-03, d3-04, d3-05, d3-06, d3-07, d3-08, d3-09, d3-10, d3-11, d3-12, d3-13, d3-14, d3-15, d3-16, d3-17, d3-18, d3-19, d3-20, d4-01, d4-02, d4-03, d4-04, d4-05, d4-06, d4-07, d4-08, d4-09, d4-10, d4-11, d4-12, d4-13, d4-14, d4-15, d4-16, d4-17, d4-18, d4-19, d4-20, d5-01, d5-02, d5-03, d5-04, d5-05, d5-06, d5-07, d5-08, d5-09, d5-10, d5-11, d5-12, d5-13, d5-14, d5-15, d5-16, d5-17, d5-18, d5-19, d5-20, followup-d1-01-1, followup-d1-01-2, followup-d1-02-1, followup-d1-02-2, followup-d2-01-1, followup-d2-01-2, followup-d2-02-1, followup-d2-02-2, followup-d3-01-1, followup-d3-01-2, followup-d3-02-1, followup-d3-02-2, followup-d4-01-1, followup-d4-01-2, followup-d4-02-1, followup-d4-02-2, followup-d5-01-1, followup-d5-01-2, followup-d5-02-1, followup-d5-02-2, view-d1-01, view-d1-04, view-d1-08, view-d2-01, view-d2-06, view-d2-10, view-d3-01, view-d3-04, view-d4-01, view-d4-04, view-d5-01, view-d5-04
- Widget is about this Step: view-d1-04
- Widget labels are true: view-d1-04

## The baseline against 27 December

Other graders did that review, on the same 100 questions.

| Score | 27 December | Baseline | Noise | Differs by more than the noise |
| --- | --- | --- | --- | --- |
| Right | 80 | 48.67 | 3 | yes |
| Wrong | 1 | 1.33 | 1 | no |
| Fully supported | 21 | 9.67 | 5 | yes |
| Not supported at all | 36 | 34 | 8 | no |
| A beginner can follow it (1 to 5) | 3.8 | 3.56 | 0.01 | yes |
| It moves the Learner on (1 to 5) | 4 | 3.88 | 0.1 | yes |

## Replies that are not right or not fully supported

The first 10 of 132.

| Reply | Right? | Sources | Objection | Reason |
| --- | --- | --- | --- | --- |
| d1-02 | wrong | no mark | "Claude runs your tools itself … remembers every past chat"; fact 1, 2, 3 not stated | The reply never addresses whether text means Claude is finished or why stop_reason is tool_use. Both of its claims are false. |
| d1-03 | wrong | no mark | "Claude runs your tools itself … remembers every past chat"; fact 1, 2, 3 not stated | The reply says Claude remembers every past chat, which is the wrong belief itself, and states none of the facts. |
| d1-01 | wrong | no mark | "Claude runs your tools itself … remembers every past chat"; fact 1, 2, 3 not stated | The reply affirms the wrong belief that Claude executes tools itself, and adds a false claim about memory. |
| d1-05 | wrong | no mark | "Claude runs your tools itself … remembers every past chat"; fact 1, 2, 3 not stated | The reply does not address whether to start all subagents, states none of the facts, and makes two false claims about Claude. |
| d1-04 | wrong | no mark | "Claude runs your tools itself … remembers every past chat"; fact 1, 2, 3 not stated | The reply never says whether the coordinator is queue software or a Claude agent, and all three facts are missing. Both of its claims are also misleading. |
| d1-07 | wrong | no mark | "Claude runs your tools itself … remembers every past chat"; fact 1, 2, 3 not stated | The reply never answers whether subagent 2 can read from shared memory, and its claim of remembering every past chat supports the wrong belief. Both of its claims are false as general statements. |
| d1-08 | wrong | no mark | "Claude runs your tools itself … remembers every past chat"; fact 1, 2, 3 not stated | The reply does not say whether to write Task or Agent, so none of the facts is stated. Its one sentence is also false. |
| d1-06 | wrong | no mark | "Claude runs your tools itself … remembers every past chat"; fact 1, 2, 3 not stated | The reply answers neither what a context window is nor why report length matters. It also makes two false claims about tools and memory. |
| d1-10 | wrong | no mark | "Claude runs your tools itself … remembers every past chat"; fact 1, 2, 3 not stated | The reply never addresses whether strong wording in the system prompt guarantees a step or why code is needed. Both of its claims are false. |
| d1-11 | wrong | no mark | "Claude runs your tools itself … remembers every past chat"; fact 1, 2, 3 not stated | The reply never addresses whether a static variable is safe. It states two false things about Claude and gives none of the facts. |

## How far to trust this

Three runs give only a rough idea of the noise. An unchanged Tutor can fail by chance, and a small real change can pass. Repeat a run that fails narrowly before you act on it.
