# Tutor Tier and Effort by Kind of Turn

Replaces "**LithosAI Base** tier only" in [ADR-0006](./0006-typescript-nextjs-ai-sdk-v7-and-locked-base-max-inference.md) and the tier part of [ADR-0007](./0007-turn-scoped-tutor-reasoning-effort.md) (see [#157](https://github.com/SiddharthMuramkar/introspect/issues/157)). One server-side table, `TUTOR_TURN_POLICY` in `src/lib/ai/turn-policy.ts`, gives each kind of **Tutor** turn a tier, a reasoning effort and an output limit.

| Kind of turn | Setting off | Setting on | Most output tokens |
| --- | --- | --- | --- |
| Lesson chat (`lesson_chat`) | Base, `none` | Base, `none` | 4,096 |
| "Show me another way" (`show_another_way`) | Base, `low` | Ultra, `low` | 16,384 |
| Going over mistakes (`debrief`) | Base, `low` | Ultra, `low` | 16,384 |
| Extra practice (`drill`) | Base, `low` | Ultra, `low` | 16,384 |

The models are `deepseek-ai/DeepSeek-V4.1-Flash` (Base) and `deepseek-ai/DeepSeek-V4.1-Flash-ultra` (Ultra). The provider's model list was checked on 27 December 2026 and has no stronger DeepSeek model.

**The setting** is the server variable `TUTOR_ULTRA_ENABLED`. Only the exact value `1` turns it on. It is off by default, because `main` goes live at once, and it stays off in Production until the check on Staging in #157 has passed. Prices and limits don't depend on it. No request can choose a tier or an effort, and no page names one.

**A new view asked for in chat** starts as Lesson chat and becomes "Show me another way" ([ADR-0008](./0008-server-opened-widgets-and-tutor-tool-scope.md)). The larger amount is reserved first. From then on the turn uses the tier, effort and output limit of "Show me another way". If the larger amount is refused, the **Tutor** answers in words.

## Prices and reservations

Prices per million tokens, read in the provider's console on 27 December 2026. An early discount applies for now.

| Tier | Input, today / regular | Cached input, today / regular | Output, today / regular |
| --- | --- | --- | --- |
| Base | $0.15 / $0.30 | $0.003 / $0.006 | $0.60 / $1.20 |
| Ultra | $0.35 / $0.70 | $0.007 / $0.014 | $1.40 / $2.80 |

Each request to the model is booked at the regular price of the tier that answered it, so the caps still hold on the day the discount ends. Reasoning tokens count as output. A turn that uses two tiers is the sum of both.

A turn reserves 32,768 input tokens and its output limit, and is settled to its real use when it ends:

| Kind of turn | Base | Ultra |
| --- | --- | --- |
| Lesson chat | $0.014746 | not used |
| The other turns | $0.029492 | $0.068813 |

The caps stay at $10 a day, $200 a month and $1 a day for guests.

## Measurements of 27 December 2026

**Lesson chat.** The same 44 messages through three tiers and four efforts, 132 turns for each serious candidate. No arm left a turn unanswered. Three judges scored quality blind. p95 is the time that 95 of 100 turns stayed under.

| Tier, effort | Turns | First visible word, median / p95 | Whole reply, p95 | Cost per turn in the test |
| --- | --- | --- | --- | --- |
| **Base, none (chosen)** | 132 | **0.70 s / 1.43 s** | 2.0 s | $0.0006 |
| Base, low | 44 | 1.13 / 3.04 | 3.4 | $0.0014 |
| Base, high | 44 | 1.48 / 3.32 | 3.7 | $0.0015 |
| Base, max | 44 | 2.32 / 5.49 | 5.8 | $0.0011 |
| Ultra, none | 132 | 0.84 / 1.47 | 1.8 | $0.0011 |
| Ultra, low | 44 | 1.01 / 2.57 | 2.8 | $0.0032 |
| Ultra, high | 44 | 1.31 / 2.66 | 2.8 | $0.0033 |
| Ultra, max | 132 | 1.76 / 3.28 | 3.6 | $0.0021 |
| Ultra Chat, none | 132 | 0.87 / 1.30 | 1.5 | $0.0060 |
| Ultra Chat, low | 132 | 1.15 / 2.07 | 2.1 | $0.0069 |
| Ultra Chat, high | 132 | 1.11 / 2.02 | 2.1 | $0.0073 |
| Ultra Chat, max | 132 | 1.26 / 2.26 | 2.3 | $0.0089 |

Runs repeated the same messages, so prompt caching makes some costs look lower than they would be. Compare the tiers, not the exact cents.

**Turns where the Learner expects to wait,** through the real app:

| Turn | Tier, effort | Widget on screen, median / p95 | Result |
| --- | --- | --- | --- |
| Show me another way (12 each) | Base, low | 6.1 s / 8.7 s | 12 of 12 opened |
| | **Ultra, low (chosen)** | **3.4 s / 4.1 s** | 12 of 12, quality equal |
| | Ultra, high | 3.5 / 4.3 | 12 of 12, quality equal |
| | Ultra, max | 3.5 / 4.7 | 12 of 12, quality equal |
| Extra practice (6 each) | Base, low | 4.9 / 5.9 | 6 of 6 |
| | **Ultra, low (chosen)** | **2.9 / 7.3** | 6 of 6, quality equal |
| | Ultra, high | 3.3 / 4.0 | only 3 of 6 opened a widget |
| | Ultra, max | 7.9 / 9.6 | only 4 of 6, and worse content |
| Going over mistakes (32 turns each), first word | Base, low | 0.95 / 3.3 | 24 of 32 passed the wording checks |
| | **Ultra, low (chosen)** | **0.86 / 1.9** | 28 of 32, quality equal |
| | Ultra, max | 1.7 / 2.7 | 28 of 32, quality equal |

## Considered Options

- **Ultra with `max` everywhere:** too slow for chat, at 3.3 s p95 against a limit of 1.5 s, and not measurably better for any kind of turn. Nothing uses `max`.
- **Reasoning in Lesson chat:** on a scale of 5, every arm scored within 0.11 of Base without reasoning, which is inside the noise.
- **Ultra without reasoning in Lesson chat:** its first word isn't faster, it scored 0.2 lower in one round, and a real turn costs about 2.3 times as much.
- **Falling back to Base when Ultra is down:** rejected as in ADR-0006. The Learner gets the usual outage notice, and nothing switches tier silently.

## Consequences

- The limit of 1.5 s at p95 for first words stays and counts for Lesson chat only, as in the release check.
- Turning Ultra off again takes one change of the setting and a redeploy, and no new code.
- Extra practice runs as a **Debrief** turn, and the server learns which one it is only when the turn opens an activity. So the rows `debrief` and `drill` must stay equal, which a test checks. Telemetry records a **Debrief** turn that opened an activity with mode `drill`.
- A turn that a server crash left open doesn't store its tier. It is booked at Ultra prices when it reserved more than Base could cost.
- Everything else in ADR-0006 and ADR-0007 stays: the stack, `tool_choice: "auto"`, no switch for Learners, and an explicit error instead of a downgrade.
