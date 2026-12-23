# TypeScript Next.js + Vercel AI SDK v7 Stack and Locked LithosAI Base `max` Inference

In v1, Introspect is built exclusively in **TypeScript** on **Next.js (App Router, React 19)** with **Vercel AI SDK v7** (`ai` + `@ai-sdk/openai-compatible`)—retiring the Python / Pydantic AI challenger—and permanently locks every **Tutor** inference call across **Lessons**, **Debriefs**, and **Drills** to `deepseek-ai/DeepSeek-V4.1-Flash` (**LithosAI Base** tier, `1214` checkpoint) with fixed `reasoning_effort: "max"` and `tool_choice: "auto"`. Zero runtime, API, UI, session, or degradation overrides are permitted.

## Considered Options

- **Split TypeScript frontend + Python / Pydantic AI backend service:** Adds a separate runtime, cross-language A2UI schema duplication, extra deployment topology, and network hops without improving **Interactive Widget** compilation or citation enforcement over server-side TypeScript `RendererState.commit`.
- **Exposing model tier (`base` vs. `fast`) or reasoning-effort (`none` / `low` / `max`) selectors or automatic quota/outage downgrades:** Useful during throwaway prototype benchmarking, but introduces inconsistent pedagogical quality, encourages unverified shallow explanations on subtle CCA-F hook/MCP edge cases, and creates untestable combinatorial surface area in production.
- **Using `createOpenAICompatible` factory defaults or forced `tool_choice`:** The convenience factory obscures LithosAI's flat 400 validation payloads and `reasoning_effort` body serialization, while forcing `tool_choice` suppresses thinking on LithosAI.

## Consequences

- All server and client contracts—including A2UI `v1.0` catalog schemas (`ADR-0001`), deterministic **Interactive Widget** RPCs, WorkOS AuthKit session verification, and Neon Postgres queries—share one TypeScript codebase and typecheck boundary.
- `src/lib/ai/lithosai.ts` instantiates `OpenAICompatibleChatLanguageModel` directly with `LITHOSAI_MODEL_ID = "deepseek-ai/DeepSeek-V4.1-Flash"`, `LITHOSAI_REASONING_EFFORT = "max"`, `LITHOSAI_TOOL_CHOICE = "auto"`, `includeUsage: true`, `supportsStructuredOutputs: true`, W3C `traceresponse` header capture, and a union error schema covering both OpenAI nested errors and LithosAI flat 400 validation payloads without matching valid SSE chunks.
- Every prototype model/effort toggle, request parameter (`reasoningEffort`, `modelVariant`, `set_effort`), and persisted effort column is removed; outbound request transformation unconditionally enforces `model`, `reasoning_effort: "max"`, and `tool_choice: "auto"` regardless of caller input.
- Under quota exhaustion or LithosAI outages, **Tutor** turns return an explicit retryable error rather than downgrading tier or reasoning effort, while deterministic **Interactive Widget** actions, **Topic Tests**, **Mock Exams**, and **Results** remain unaffected.
