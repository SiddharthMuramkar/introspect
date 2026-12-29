# Introclaude

**Introclaude** is an independent exam preparation application for the Claude Certified Architect – Foundations (CCA-F / CCAR-F) certification, centered on active AI tutoring, interactive lessons, and scenario-based mock exams.

Learners see **Introclaude** everywhere in the product. Code, cookies, browser storage, headers, database/environment/package names, and infrastructure keep `introspect`.

## Language

Code, docs, and tickets use the canonical terms below and follow the `_Avoid_` lists. Learner-facing interface text uses each term's `_Learner label_` instead; `_Avoid_` lists apply to code and docs only.

### Curriculum

**Course**:
The complete CCA-F exam preparation program, organized into five **Exam Domains** and concluding with four **Mock Exams**.
_Learner label_: Course (for `/course`; never `Course Home`)
_Avoid_: Track, curriculum, program

**Exam Domain**:
One of the five official weighted subject areas defined by the CCA-F certification blueprint, containing a set of **Topics**.
_Learner label_: Plain-English line shown above its official name, plus `"27% of the exam"` (never `D1 · 27%`):
- `d1` — *How agents work, alone and in teams* (Agentic Architecture & Orchestration)
- `d2` — *Giving Claude tools it can use without mistakes* (Tool Design & MCP Integration)
- `d3` — *Setting up Claude Code for a real project* (Claude Code Configuration & Workflows)
- `d4` — *Asking clearly and getting answers you can use* (Prompt Engineering & Structured Output)
- `d5` — *Keeping long tasks on track* (Context Management & Reliability)
_Avoid_: Section, module, category

**Task Statement**:
One of the 30 official `CCAR-F` v1.2 syllabus objectives (`1.1`–`5.6` within an **Exam Domain**) used to tag **Lessons**, graded questions, and official documentation.
_Learner label_: Exam objective (e.g., `Exam objective 1.1`; never `TS 1.1`)
_Avoid_: Objective, sub-topic, learning outcome, competency

**Topic**:
A cohesive concept area within an **Exam Domain** consisting of one or more **Lessons** and one or more **Topic Tests** (by default, one end-of-topic test).
_Learner label_: Topic
_Avoid_: Chapter, unit, sub-domain

**Lesson**:
An interactive instructional unit inside a **Topic**, structured as a sequence of **Teaching beats** with the **Tutor** alongside and ending with a **Lesson Quiz**.
_Learner label_: Lesson
_Avoid_: Article, tutorial, lecture, module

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
An **Unassisted** graded assessment belonging to a **Topic**, consisting of single-best-answer multiple-choice questions (A–D) used to verify understanding of one or more **Lessons**.
_Learner label_: `Topic test` on a **Topic**'s page, `Topic test: <Topic>` everywhere else; when a **Topic** has two **Topic Tests**, `Topic test 1 of 2` and `Topic test 2 of 2` (or `Topic test 1 of 2: <Topic>` and `Topic test 2 of 2: <Topic>` elsewhere; never `Mid` or `End` tags)
_Avoid_: Quiz, check-in, practice test

**Mock Exam**:
One of four fixed, original, full-length **Unassisted** simulations at the end of the **Course**, containing 60 single-best-answer multiple-choice questions (A–D) across four **Scenarios** under a 120-minute time limit.
_Learner label_: `Mock exam 1` through `Mock exam 4` (plain numbered names; never raw subtitles)
_Avoid_: Final exam, practice exam, simulation

**Scenario**:
A realistic enterprise engineering case study shared across a group of questions inside a **Mock Exam** (or walked through inside a **Lesson**).
_Learner label_: Scenario
_Avoid_: Case, vignette, prompt

**Unassisted**:
Completed with the **Tutor** disabled—the required condition for every **Topic Test** and **Mock Exam** attempt so **Mastery** and exam scores measure independent recall.
_Learner label_: Without the Tutor
_Avoid_: Solo, closed-book, proctored

**Tutor**:
The AI instructor beside every **Lesson** that answers questions, builds alternate **Interactive Widgets** when asked, conducts post-submission **Debriefs**, and leads **Drills**; it never assists during an active **Topic Test** or **Mock Exam**.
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
A learner's tracked proficiency level per **Topic** and **Exam Domain** (`Not Started`, `Needs Review`, `Developing`, `Mastered`), computed from graded **Topic Test** answers (separate from **Mock Exam** scores, whose misses instead flag weak **Task Statements** for follow-up).
_Learner label_: Not started, Needs review, Almost there, Mastered (for `Not Started`, `Needs Review`, `Developing`, `Mastered`)
_Avoid_: Progress, score, readiness

### Never shown in the interface

Internal engineering labels and shorthand never appear in learner-facing text:

- `$0`, `tokens` (as a cost or billing unit), `TS 1.1`, software/widget version numbers (e.g. `v1.0.0`), `"synced"` — _Learner label_: (never shown)

### Exam words in Lessons

Technical terms that appear on the exam (`deterministic`, `probabilistic`, `orthogonal`, `brittle`, `DAG`) never appear bare in learner-facing interface copy or Lesson text.

- **Allowed once per Lesson with a plain explanation:** A **Lesson** may introduce an exam word at most once, strictly next to a plain-English explanation—for example: `"enforced in code, every time (the exam says *deterministic*)"`.
- **Exception — `"Exam words"` row on About the exam:** The closed `"Exam words"` row on **About the exam** (`/course/overview`) lists exam terms alphabetically so Learners can look them up and jump to the Step that teaches each one. Each term stands directly next to a plain sentence of at most 25 words, so exam words are permitted inside that row.
- **Disallowed:** Using an exam word alone without a plain explanation, using the same exam word more than once in a **Lesson**, or using it anywhere in UI chrome outside Lesson prose and the `"Exam words"` row on **About the exam**.

> **Exam blueprint identifier exception:** The official exam blueprint code `(CCAR-F v1.2)` is distinct from software and widget version numbers and may appear at most once on the Landing page and at most once on the **About the exam** page.
