# Introclaude

**Introclaude** is an independent exam preparation application for Anthropic's four Claude certification exams, with one **Course** per **Exam**, centered on active AI tutoring, interactive lessons, and full-length mock exams.

Learners see **Introclaude** everywhere in the product. Code, cookies, browser storage, headers, database/environment/package names, and infrastructure keep `introspect`.

## Language

Code, docs, and tickets use the canonical terms below and follow the `_Avoid_` lists. Learner-facing interface text uses each term's `_Learner label_` instead; `_Avoid_` lists apply to code and docs only.

### Curriculum

**Exam**:
One of the four Anthropic certifications Introclaude prepares for. Each has its own official guide, scope contract, live release, search namespace, and **Course**.
_Learner label_: Its short name or full name from the table below
_Avoid_: Certification, track, test

| Exam code | Short name | Full name | Blueprint ref | Exam Domains | Task Statements | Mock Exams | Exam fee |
|---|---|---|---|---:|---:|---|---:|
| `ccar-f` | Architect – Foundations | Claude Certified Architect – Foundations | CCAR-F v1.2 | 5 | 30 (numbered `1.1`–`5.6`) | 4 × 60 questions across 4 Scenarios | $125 |
| `ccdv-f` | Developer – Foundations | Claude Certified Developer – Foundations | CCDV-F v1.1 | 8 | 24 (named skills) | 2 × 70 flat questions | $125 |
| `ccar-p` | Architect – Professional | Claude Certified Architect – Professional | CCAR-P v1.1 | 7 | 39 (named skills) | 2 × 70 flat questions | $175 |
| `ccdv-p` | Developer – Professional | Claude Certified Developer – Professional | CCDV-P v1.0 | 8 | 25 (named skills) | 2 × 70 flat questions (includes Multiple-Response Questions) | $175 |

**Course**:
The complete preparation program for one **Exam**, organized into its **Exam Domains** and concluding with its **Mock Exams**.
_Learner label_: Course (for `/course`; never `Course Home`)
_Avoid_: Track, curriculum, program

**Home Course**:
The **Course** that owns a **Lesson**'s authored file, ID, and widgets.
_Learner label_: (never shown)
_Avoid_: Source course, parent course, original track

**Hidden Course**:
A published **Course** whose live timestamp (`live_since`) is empty. Only accounts granted hidden-course preview access by an authorized release identity can open it; visitors and ordinary learners see zero trace that it exists.
_Learner label_: (never shown)
_Avoid_: Draft, beta, preview course

**Chosen Exam**:
The **Exam** saved for a learner (`chosen_exam_id` on their account, or cookie `introspect-exam` for a visitor). Opening links while signed in never overwrites it; only the home page, the account menu, or an empty new account's first sign-in writes it.
_Learner label_: The **Exam**'s name
_Avoid_: Active course, current track, selected track

**Study Order**:
An optional ordered list of all **Topics** in a **Course** (`topic_study_order` in the syllabus, stored in **Course** release metadata) that governs the first **Lesson**, next **Lesson**, `Lesson n of N`, due **Topic Tests**, and tie-breaking while **Exam Domains** and **Topics** stay in guide order on screen.
_Learner label_: `Topic n of N` prefix on the **Topic** line only when **Study Order** differs from **Exam Domain** order; never shown otherwise
_Avoid_: Learning path, custom sequence

**Exam Domain**:
One of the official weighted subject areas in an **Exam**'s guide (five to eight), containing a set of **Topics**.
_Learner label_: Plain-English line shown above its official name, plus `"27% of the exam"` (never `D1 · 27%`). Each new **Exam** adds its own list.

#### Architect Foundations

- `d1` — *How agents work, alone and in teams* (Agentic Architecture & Orchestration)
- `d2` — *Giving Claude tools it can use without mistakes* (Tool Design & MCP Integration)
- `d3` — *Setting up Claude Code for a real project* (Claude Code Configuration & Workflows)
- `d4` — *Asking clearly and getting answers you can use* (Prompt Engineering & Structured Output)
- `d5` — *Keeping long tasks on track* (Context Management & Reliability)

_Avoid_: Section, module, category

**Task Statement**:
One official objective in an **Exam**'s guide, used to tag **Lessons**, graded questions, and official documentation. Architect Foundations numbers its 30 (`1.1`–`5.6`). The other three guides call theirs skills and do not number them. Code, database schemas, and tickets always use **Task Statement** across all four **Exams**.
_Learner label_: Exam objective (e.g., `Exam objective 1.1`; never `TS 1.1`) for Architect Foundations; `exam skill` using the skill's official guide name paired with its plain description line (`learner_label`) for the other **Exams** — never an ID or an invented number
_Avoid_: Objective, sub-topic, learning outcome, competency, skill (avoid bare `skill` in code, database columns, and tickets because Claude Code also has skills)

**Topic**:
A cohesive concept area within an **Exam Domain** consisting of one or more **Lessons** and one or more **Topic Tests** (by default, one end-of-topic test). Outside Architect Foundations, a **Topic** may also teach and test **Task Statements** that belong to other **Exam Domains**; it is still listed under the one **Exam Domain** that owns it.
_Learner label_: Topic
_Avoid_: Chapter, unit, sub-domain

**Lesson**:
An interactive instructional unit inside a **Topic** of one or more **Courses**, structured as a sequence of **Teaching beats** with the **Tutor** alongside and ending with a **Lesson Quiz**.
_Learner label_: Lesson
_Avoid_: Article, tutorial, lecture, module

**Shared Lesson**:
A **Lesson** used by more than one **Course**. It keeps one ID and one home file, is copied unchanged into another **Course**'s release, and has one completion per learner (finished once, finished everywhere). Unfinished Steps, widgets, and quiz load from its **Home Course**'s live release while surroundings, exam-specific sentences, sources, and **Tutor** scope come from the open **Exam**'s live release.
_Learner label_: Lesson
_Avoid_: Copied lesson, linked lesson, duplicated lesson

**Teaching beat**:
A single instructional step inside a **Lesson** that teaches one idea through plain explanation, one **Interactive Widget**, and an opening **Tutor** message.
_Learner label_: Step
_Avoid_: Slide, page, section, card

**Interactive Widget**:
A live visual or hands-on surface embedded within a **Lesson**, **Debrief**, or **Drill**—such as a simulation, configuration inspector, diagram, scenario walkthrough, **Concept Check**, **Request Lab**, or **What-if Lab**—that the learner manipulates directly.
_Learner label_: (never shown)
_Avoid_: Component, block, card, sandbox

**Request Lab**:
An **Interactive Widget** in which the learner is the program: they send a request, see Claude's example reply or the API's error, and change what goes into the next request. Its author writes every reply, so the **Tutor** never opens one.
_Learner label_: (never shown)
_Avoid_: API playground, request simulator, chat demo

**What-if Lab**:
An **Interactive Widget** with one goal, in which the learner guesses, changes one thing, and sees the result under it. In its second form they change one fact in a short case and another answer becomes the best one. Its author writes every result, so the **Tutor** never opens one.
_Learner label_: (never shown)
_Avoid_: Experiment, sandbox, scenario simulator

**Stage**:
The stateful **Interactive Widget** workspace inside a **Lesson** or **Debrief**, shown immediately when a **Teaching beat** opens and preserved across **Tutor** turns.
_Learner label_: (never shown)
_Avoid_: Canvas, side panel, drawer, workbench

### Assessment & Adaptation

**Concept Check**:
An ungraded comprehension question presented as an **Interactive Widget** inside a **Teaching beat** or a **Lesson Quiz**, explicitly excluded from **Mastery**.
_Learner label_: Quick check
_Avoid_: Quick quiz, mini-test, knowledge check

**Lesson Quiz**:
Three ungraded **Concept Checks** that end a **Lesson**; finishing them completes the **Lesson** at any score and never affects **Mastery** or review suggestions.
_Learner label_: Quiz
_Avoid_: End-of-lesson test, checkpoint, mini-exam

**Topic Test**:
An **Unassisted** graded assessment belonging to a **Topic**, made of multiple-choice questions in the formats its **Exam** uses, used to verify understanding of one or more **Lessons**.
_Learner label_: `Topic test` on a **Topic**'s page, `Topic test: <Topic>` everywhere else; when a **Topic** has two **Topic Tests**, `Topic test 1 of 2` and `Topic test 2 of 2` (or `Topic test 1 of 2: <Topic>` and `Topic test 2 of 2: <Topic>` elsewhere; never `Mid` or `End` tags)
_Avoid_: Quiz, check-in, practice test

**Mock Exam**:
A fixed, original, full-length **Unassisted** simulation at the end of a **Course** under a 120-minute time limit. Architect Foundations has four **Mock Exams**, each with 60 questions across four **Scenarios**. Every other **Course** starts with two **Mock Exams**, each a plain list of 70 questions (all 70 count inside Introclaude; on the real exam ten are unscored and unmarked).
_Learner label_: `Mock exam 1`, `Mock exam 2`, and so on, numbered within the **Course** (never raw subtitles)
_Avoid_: Final exam, practice exam, simulation

**Multiple-Response Question**:
A graded question over four options (A–D) that states how many answers to pick (2 or 3) and scores by exact-set match with zero partial credit. Used only for **Exams** whose guide includes the format (Developer – Professional).
_Learner label_: (never shown)
_Avoid_: Multi-select, select-all, checkbox question

**Scenario**:
A realistic enterprise engineering case study shared across a group of questions inside an Architect Foundations **Mock Exam** (or walked through inside a **Lesson**).
_Learner label_: Scenario
_Avoid_: Case, vignette, prompt

**Unassisted**:
Completed with the **Tutor** disabled—the required condition for every **Topic Test** and **Mock Exam** attempt so **Mastery** and exam scores measure independent recall.
_Learner label_: Without the Tutor
_Avoid_: Solo, closed-book, proctored

**Tutor**:
The AI instructor beside every **Lesson** that answers questions, builds alternate **Interactive Widgets** when asked, conducts post-submission **Debriefs**, and leads **Drills**; it never assists during an active **Topic Test** or **Mock Exam**. It answers for the **Chosen Exam** (or the exam of the open page) and never quotes another **Exam**'s guide.
_Learner label_: Tutor
_Avoid_: Assistant, chatbot, copilot, coach

**Debrief**:
A post-submission review led by the **Tutor** after a **Topic Test** or **Mock Exam**, explaining mistakes and recommending targeted **Lessons** or **Drills**.
_Learner label_: Go over your mistakes
_Avoid_: Review, feedback, recap

**Drill**:
An ungraded, **Tutor**-led remedial practice set of dynamic **Interactive Widgets** targeting missed **Task Statements**, explicitly excluded from **Mastery**.
_Learner label_: Extra practice
_Avoid_: Practice test, mini-quiz, exercise

**Mastery**:
A learner's tracked proficiency level per **Topic** and **Exam Domain** (`Not Started`, `Needs Review`, `Developing`, `Mastered`), computed from graded **Topic Test** answers (separate from **Mock Exam** scores, whose misses instead flag weak **Task Statements** for follow-up). Each graded answer counts for the **Topic** whose test asked it and for the **Exam Domain** that owns the question's **Task Statement**, even when another **Exam Domain** owns that **Topic**. Each **Exam** computes and displays its own **Mastery** separately.
_Learner label_: Not started, Needs review, Almost there, Mastered (for `Not Started`, `Needs Review`, `Developing`, `Mastered`)
_Avoid_: Progress, score, readiness

**Fix Round**:
A short per-**Exam** set of recommended Steps opened from missed graded questions after a **Topic Test** or **Mock Exam** so a learner can close gaps before retaking; finishing a first **Mock Exam** closes only that **Exam**'s open **Fix Round**, while Steps already opened or ticked count across **Courses**.
_Learner label_: `Worth another look` / review list wording already on screen
_Avoid_: Remediation loop, study sprint

**Daily Questions**:
A per-**Exam** daily spaced-repetition set of up to five due returning questions from finished **Lessons** in that **Exam**'s live release, excluding unanswered questions already open in another open **Exam**'s set for the same day, with independent `"Skip today"` state per **Exam**.
_Learner label_: `Questions from earlier lessons`
_Avoid_: Flashcards, daily quiz, spaced-rep queue

### Never shown in the interface

Internal engineering labels and shorthand never appear in learner-facing text:

- `$0`, `tokens` (as an Introclaude running cost, quota, usage, or billing unit in app interface copy and **Tutor** chrome — **Lessons** teaching Claude API sizing and token economics may discuss token budgets, limits, usage, and costs), `TS 1.1`, prefixed exam IDs (`ccdvf-…`, `ccarp-…`, `ccdvp-…`), software/widget version numbers (e.g. `v1.0.0`), `"synced"` — _Learner label_: (never shown)

### Exam words in Lessons

Technical terms that appear on an **Exam** (`deterministic`, `probabilistic`, `orthogonal`, `brittle`, `DAG`) never appear bare in learner-facing interface copy or **Lesson** text.

- **Allowed once per Lesson with a plain explanation:** A **Lesson** may introduce an exam word at most once, strictly next to a plain-English explanation—for example: `"enforced in code, every time (the exam says *deterministic*)"`. A **Shared Lesson** says `"the exam says"` only when that is true for every **Exam** that uses it; exam-specific wording lives in that **Course**'s shared-lessons replacements.
- **Exception — `"Exam words"` row on About the exam:** The closed `"Exam words"` row on **About the exam** (`/course/overview`) lists the open **Exam**'s exam terms alphabetically so Learners can look them up and jump to the Step that teaches each one. Each term stands directly next to a plain sentence of at most 25 words, so exam words are permitted inside that row.
- **Disallowed:** Using an exam word alone without a plain explanation, using the same exam word more than once in a **Lesson**, or using it anywhere in UI chrome outside **Lesson** prose and the `"Exam words"` row on **About the exam**.

> **Exam blueprint identifier exception:** Each **Exam**'s official blueprint code — such as `(CCAR-F v1.2)` — is distinct from software and widget version numbers and may appear at most once per **Exam** on the Landing page and at most once on its **About the exam** page.
