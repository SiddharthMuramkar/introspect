# Official-Only Pinecone Document Index with Neon-Owned Lessons and Assessments

> **Amended ([#154](https://github.com/SiddharthMuramkar/introspect/issues/154); see [Sources per Step](#sources-per-step)):** The **Tutor**'s sources for a **Lesson** are now chosen per Step when content is published, from the whole index. The index still holds official sources only.

In v1, **Pinecone** runs on the **Builder** plan inside a dedicated Introspect project as a single `aws/us-east-1` serverless **Document Index** (`API 2026-10`) storing curated public official Anthropic and MCP documentation only, while all original authored **Lessons**, **Topic** mappings, **Topic Tests**, and **Mock Exams** live exclusively in **Neon** Postgres and join to Pinecone through stable page (`doc_slug`) and section (`section_key`) references. The immutable index schema declares integrated `llama-text-embed-v2` (1024d), unstemmed BM25 `full_text_search`, and upfront `pinecone-sparse-english-v0` on `chunk_text` (plus unstemmed FTS on `heading_path` and `identifiers`), addressed at runtime by exact versioned namespace name via **Neon**'s single atomic active-release pointer (`(content_release_id, pinecone_namespace)`, per `ADR-0004`).

## Considered Options

- **Indexing authored Lessons or Topic Test / Mock Exam rationales in Pinecone:** Simplifies semantic lookup across authored content, but weakens the hard assessment-isolation guarantee against unassisted **Topic Test** / **Mock Exam** leakage, mixes official citation provenance with app-authored prose, and couples **Course** edits to vector rebuilds.
- **Pinecone Assistant or external embedding APIs:** Reduces initial setup boilerplate, but Assistant's black-box ~400-token chunking splits code/JSON blocks and returns 1-hour GCS signed URLs instead of `#anchor` deep links, while external embedding APIs add an extra network hop and vendor failure mode.
- **Per-Exam Domain namespaces or Pinecone-stored `topic_ids`:** Partitioning by **Exam Domain** breaks single-call cross-domain RRF without reducing RU cost below the 0.25 GB billing floor, and indexing `topic_ids` in Pinecone forces re-ingestion whenever **Topics** are reorganized instead of mapping **Topics** to official **Task Statements** in **Neon**.
- **Runtime reads via standalone Pinecone `cca-f-knowledge-live` Namespace Alias:** Originally considered for standalone corpus swaps, but coupling corpus refreshes with authored **Lesson**/assessment ref updates via a two-phase swap (Pinecone alias then Neon release) creates a split-brain window; replaced for runtime reads by Neon's single atomic `(content_release_id, pinecone_namespace)` release pointer (`ADR-0004`, with `cca-f-knowledge-live` optional for ops/CLI convenience only).

## Consequences

- Zero assessment content exists in Pinecone, making unassisted **Topic Test** and **Mock Exam** leakage via RAG architecturally impossible; **Tutor** endpoints additionally enforce a server-side cross-tab `403` lock until submission, explicit abandonment, or timed expiry auto-submission.
- **Lessons** and **Debriefs** resolve the active Neon `(content_release_id, pinecone_namespace)` pair once per **Tutor** turn and deterministically fetch curated official chunks by `section_key`/`doc_slug` from that exact namespace before invoking `search_docs`, preserving LithosAI prefix caching and cutting reranker usage under Builder's 1,000 req/mo `bge-reranker-v2-m3` cap.
- Candidate `(content_release_id, pinecone_namespace)` pairs must pass Neon referential-integrity (`section_key`/`doc_slug`), content QA, and golden retrieval eval gates before single-transaction activation in Neon; **Neon** persists per-session citation snapshots (`citation_url`, `excerpt`, `corpus_version`) so resumed sessions serve historical `[n]` citations from saved evidence while routing new `search_docs` queries to the active namespace, and retired Pinecone namespaces stay retained through the rollback window and until in-flight reads finish.

## Sources per Step

A **Lesson** used to give the **Tutor** up to 16 passages of the pages it lists, in alphabetical order of their sections. That often left out the passage a Step is about.

- Publishing a content release now chooses the sources of each Step: the 14 passages closest to the Step's title and text, found in the whole index with the search the **Tutor** uses (dense and BM25 fused by rank, no filters, no reranker), and the Exam Guide's text for the **Lesson**'s **Task Statements**. Every Exam Guide passage is tagged with all 30 **Task Statements**, so that text is found by its heading.
- Passages marked `out_of_scope_rule` are never chosen. Several parts of one section share one source number. Of two pages with almost the same text, only the closer one is used.
- An author can pin a passage to a Step (`pinned_source_refs`, first and within the 14) or exclude one (`excluded_source_refs`).
- They are stored in **Neon** in `lesson_step_sources` for one `(content_release_id, pinecone_namespace)` pair, with their full text, outside the hashed content. They stay when the release is published again or rolled back. A release without them was published before this change, and the **Tutor** then uses the pages the **Lesson** lists.
- Publishing fails when a Step has no passage from the docs or none from the Exam Guide. This replaces the check that every page a **Lesson** lists is among its 16 passages. Activation checks the stored sources and doesn't choose again.

## Amended by [ADR-0010](./0010-four-exam-architecture.md) (2026-12-30, [#200](https://github.com/SiddharthMuramkar/introspect/issues/200) / [#202](https://github.com/SiddharthMuramkar/introspect/issues/202))

- Official documentation allowlists, Exam Guide passages, out-of-scope passage exclusions, Step source selection, and Pinecone namespaces are scoped per **Exam** (one namespace per **Exam**; no authored or graded content in the index).
- **Shared Lessons** omit home-exam guide citations in another **Exam**'s release copy and attach the target **Exam**'s guide passages by **Task Statement** (exam skill).
- Approved outside sources are added alongside Anthropic and MCP documentation:
  - **Exact indexed pages (must store license and credit metadata, displayed on source cards when present):** OWASP Top 10 for Large Language Model Applications, NIST AI Risk Management Framework (AI RMF) and its Generative AI Profile, and AWS circuit breaker architecture guidance.
  - **Link-only pages (allowed as reference links, never indexed as excerpts):** Google SRE Book and Microsoft Azure architecture guidance.

## Amended for Developer – Foundations (2026-12-31, [#232](https://github.com/SiddharthMuramkar/introspect/issues/232))

- Claude Help Center articles (`https://support.claude.com/en/articles/`) are now an official source, next to the Anthropic and MCP documentation. Other parts of that site stay out.
- They follow the same link rules as the other official sites: HTTPS only, no sign-in details or port in the link, and no authored or graded content. An article is indexed only when it's in the **Exam**'s own list of pages.
- Architect – Foundations doesn't use them. It stays at its 47 pages.

## Amended for the Professional Courses (2027-01-01, [#256](https://github.com/SiddharthMuramkar/introspect/issues/256) / [#275](https://github.com/SiddharthMuramkar/introspect/issues/275))

- Some official pages are on Anthropic sites that this ADR doesn't allow as a whole: `claude.dev`, `claude.com/docs`, `alignment.anthropic.com`, and the `/news/` and `/legal/` parts of `www.anthropic.com`. Each is allowed as one exact page, in `EXACT_OFFICIAL_PAGES`. The pages next to it stay refused.
- Each of these pages names the **Exams** that may use it. Every other **Exam** refuses it, as a link and in its index. Like any page, it's indexed only when it's in the **Exam**'s own list of pages.
- `https://code.claude.com/docs/en/approvals` is on the same list. Its address looks like authored content, which the index never holds. The rule against authored content stays as it was for every other address.
