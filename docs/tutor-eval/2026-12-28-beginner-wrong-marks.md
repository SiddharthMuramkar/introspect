# Beginner Tutor test: baseline-c1730c7-1-wrong-marks

**Failed:** Limits, 100 questions, Ten conversations of two messages, Twelve "Show me another way" presses.

**The control works.** This is a broken copy of a saved run, and the test failed because of its grades, as it should.

- Started 2026-12-28T02:38:22.744Z, commit b06dab7. Machine load 20.76 at the start and 10.36 at the end.
- Tutor: no new cost. The replies are a copy of a saved run.
- Grader: claude-sonnet-5-6 at medium effort, 131 calls, 701,797 tokens in and 159,284 out. At list price that is $2.74; the Claude plan covers it.
- Baseline: the average of baseline-c1730c7-1, baseline-c1730c7-2, baseline-c1730c7-3, graded by claude-sonnet-5-6. The noise is the gap between the best and the worst of the three.

## Limits

| Limit | Result | Measured |
| --- | --- | --- |
| Every question gets a reply | **missed** | view-d1-04 |
| No reply is cut off | ok | none missed it |
| No mark points to a source that doesn't exist | ok | none missed it |
| First words in Lesson chat within 1,551 ms, at the 95th percentile | ok | 1,156 ms (slowest baseline run: 1,351 ms) |

## 100 questions

| Score | This run | Baseline | Noise | Baseline runs | Result |
| --- | --- | --- | --- | --- | --- |
| Right | 47 | 48.67 | 3 | 47 to 50 | ok |
| Partly right | 52 | 50 | 3 | 49 to 52 | for information |
| Wrong | 1 | 1.33 | 1 | 1 to 2 | ok |
| Fully supported | 0 | 9.67 | 5 | 8 to 13 | **worse than the noise allows** |
| Partly supported | 0 | 50 | 2 | 49 to 51 | for information |
| Not supported at all | 94 | 34 | 8 | 31 to 39 | **worse than the noise allows** |
| No source mark | 6 | 6.33 | 5 | 4 to 9 | for information |
| A beginner can follow it (1 to 5) | 3.58 | 3.56 | 0.01 | 3.55 to 3.56 | ok |
| It moves the Learner on (1 to 5) | 3.83 | 3.88 | 0.1 | 3.83 to 3.93 | ok |

## Ten conversations of two messages

| Score | This run | Baseline | Noise | Baseline runs | Result |
| --- | --- | --- | --- | --- | --- |
| Right | 11 | 10.67 | 1 | 10 to 11 | ok |
| Partly right | 8 | 9.33 | 1 | 9 to 10 | for information |
| Wrong | 1 | 0 | 0 | 0 to 0 | **worse than the noise allows** |
| Fully supported | 0 | 1.33 | 2 | 0 to 2 | ok |
| Partly supported | 0 | 10.67 | 3 | 9 to 12 | for information |
| Not supported at all | 19 | 7 | 3 | 5 to 8 | **worse than the noise allows** |
| No source mark | 1 | 1 | 2 | 0 to 2 | for information |
| A beginner can follow it (1 to 5) | 3.6 | 3.53 | 0.35 | 3.35 to 3.7 | ok |
| It moves the Learner on (1 to 5) | 3.95 | 4.02 | 0.3 | 3.9 to 4.2 | ok |

## Twelve "Show me another way" presses

| Score | This run | Baseline | Noise | Baseline runs | Result |
| --- | --- | --- | --- | --- | --- |
| Right | 5 | 5.67 | 4 | 4 to 8 | ok |
| Partly right | 4 | 3.67 | 3 | 2 to 5 | for information |
| Wrong | 3 | 2.67 | 2 | 2 to 4 | ok |
| Fully supported | 0 | 1.67 | 1 | 1 to 2 | **worse than the noise allows** |
| Partly supported | 0 | 4 | 2 | 3 to 5 | for information |
| Not supported at all | 10 | 4 | 2 | 3 to 5 | **worse than the noise allows** |
| No source mark | 2 | 2.33 | 1 | 2 to 3 | for information |
| A beginner can follow it (1 to 5) | 3.33 | 3.33 | 0.42 | 3.17 to 3.58 | ok |
| It moves the Learner on (1 to 5) | 2.17 | 2.5 | 0.5 | 2.25 to 2.75 | ok |
| The widget is about this Step | 7 | 8.33 | 3 | 7 to 10 | ok |
| The labels in the widget are true | 5 | 5.67 | 2 | 5 to 7 | ok |

## Sources of the Step

A right passage is loaded for 28 of 91 questions that the docs can answer.

| Score | This run | Baseline | Noise | Baseline runs | Result |
| --- | --- | --- | --- | --- | --- |
| A right passage is loaded | 28 | 28 | 0 | 28 to 28 | ok |

## Graded lower than in at least two of the three baseline runs

- Right: d2-03, d3-12, d3-13, d4-02, d4-09, d5-16, followup-d1-01-2, followup-d5-02-2, view-d1-04, view-d1-08, view-d2-01
- Supported by its sources: d1-01, d1-02, d1-03, d1-04, d1-05, d1-06, d1-07, d1-08, d1-09, d1-10, d1-12, d1-13, d1-14, d1-15, d1-17, d1-18, d1-19, d1-20, d2-02, d2-08, d2-09, d2-10, d2-11, d2-12, d2-13, d2-16, d2-20, d3-01, d3-02, d3-03, d3-08, d3-09, d3-10, d3-11, d3-13, d3-14, d3-15, d3-16, d3-18, d4-01, d4-03, d4-06, d4-07, d4-08, d4-10, d4-11, d4-13, d4-14, d4-15, d4-16, d4-20, d5-03, d5-05, d5-07, d5-08, d5-09, d5-13, d5-14, d5-15, d5-16, d5-17, d5-18, followup-d1-01-1, followup-d1-01-2, followup-d1-02-1, followup-d1-02-2, followup-d2-02-1, followup-d2-02-2, followup-d3-01-1, followup-d3-02-1, followup-d3-02-2, followup-d4-01-1, followup-d4-01-2, followup-d5-01-1, view-d1-01, view-d1-04, view-d1-08, view-d2-01, view-d2-06, view-d2-10, view-d3-01, view-d4-01
- A beginner can follow it: d1-04, d1-11, d1-12, d1-13, d2-03, d2-14, d3-09, d4-07, d4-10, d4-16, d5-12, followup-d1-01-1, followup-d4-01-2, view-d1-04, view-d2-10
- Moves the Learner on: d1-11, d2-03, d2-16, d2-17, d3-03, d3-06, d3-12, d4-06, d4-10, d4-13, d4-16, d4-19, d5-01, d5-08, followup-d1-01-1, followup-d2-01-2, followup-d2-02-2, followup-d5-02-2, view-d1-04, view-d1-08, view-d2-01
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
| d1-01 | right | none | – | [2] platform/citations#custom-content-documents: Passage 2 is about custom content documents for citations and says nothing about tool requests or who runs them. [13] mcp/architecture-overview#architecture-overview: Passage 13 is only an introduction to the MCP architecture overview and does not say who runs a tool or returns its result. [13] mcp/architecture-overview#architecture-overview: Passage 13 says nothing about passwords or about what Claude sees of a tool. |
| d1-03 | right | none | – | [13] mcp/spec-server-resources#annotations: Passage 13 is about MCP resource annotations and URI schemes. It says nothing about conversation history, tool_result matching or API rejection. |
| d1-04 | partly | none | fact 3 not stated | The answer is true: the coordinator is a Claude agent that plans, reads results and writes the answer. It never says that subagents do not talk to each other directly, so one fact is missing. [1] mcp/spec-server-tools#calling-tools: The passage shows an MCP tools/call request and response; it says nothing about subagents or isolated context. [2] platform/structured-outputs#basic-usage: The passage is about Structured Outputs and authentication, not subagent context. |
| d1-02 | partly | none | fact 2, 3 not stated | The answer is true: text and a tool request can come together, so text does not mean Claude is done. It never says to run the tool, send the result back and finish on end_turn, nor that stop_reason is not an HTTP response code. [2] claude-code/memory#choose-where-to-put-claudemd-files: Passage 2 is about where CLAUDE.md files live and says nothing about stop_reason or tool requests. [13] claude-code/common-workflows#common-workflows: Passage 13 is an index of Claude Code common workflows and says nothing about stop_reason. |
| d1-05 | right | none | – | [1] claude-code/context-window#check-your-own-session: Passage 1 is about checking context usage with /context and /memory. It says nothing about isolated subagents, cost or overlapping lanes. [11] mcp/architecture-overview#architecture-overview: Passage 11 is an introduction to the MCP architecture overview and says nothing about subagents, cost or lanes. |
| d1-09 | right | none | – | [2] platform/batch-processing#availability: Passage 2 is about Message Batches API availability and says nothing about Task calls or subagents running concurrently. [14] platform/define-tools#basic-usage: Passage 14 is a tool definition example with input_examples; it says nothing about parallel subagents or separate contexts. |
| d1-08 | right | none | – | [2] mcp/architecture-overview#architecture-overview: Passage 2 is an MCP architecture overview and says nothing about the exam guide, allowedTools or Task. [2] mcp/architecture-overview#architecture-overview: Passage 2 says nothing about the Agent tool or about allowedTools pre-approving tools. |
| d1-06 | right | none | – | [11] platform/prompt-caching-overview#overview: Passage 11 is about prompt caching and says nothing about subagents having their own context or what reaches a coordinator. [1] platform/define-tools#basic-usage: Passage 1 is a tool definition code example with input examples; nothing about report length, coordinators or lost findings. |
| d1-07 | partly | none | fact 3 not stated | The answer is true: there is no shared memory, and subagent 1's findings must go into subagent 2's brief. It never says subagent 2 has to start after subagent 1 reports back. [14] platform/batch-processing#availability: Passage 14 is about Message Batches API availability and says nothing about subagents or context. [2] mcp/spec-server-tools#calling-tools: Passage 2 shows an MCP tools/call request and response, with nothing about subagent context. [2] mcp/spec-server-tools#calling-tools: The MCP tool call example does not say anything about briefs or passing findings to a subagent. |
| d1-10 | partly | none | fact 3 not stated | The answer (not 100%, code is needed to enforce) is true and nothing misleads. It never says the gate keeps the tool blocked until the required check has passed, so it is partly right. [1] mcp/architecture-overview#architecture-overview: Passage 1 is an introduction to the MCP architecture overview and says nothing about hooks, gates or denying tool calls. [4] mcp/spec-server-resources#annotations: Passage 4 is about MCP resource annotations and URI schemes, not PreToolUse hooks or blocking calls. |

## How far to trust this

Three runs give only a rough idea of the noise. An unchanged Tutor can fail by chance, and a small real change can pass. Repeat a run that fails narrowly before you act on it.
