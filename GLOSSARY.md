# Introspect

Exam preparation application for the Claude Certified Architect – Foundations (CCA-F / CCAR-F) certification, centered on active AI tutoring, interactive lessons, and scenario-based mock exams.

## Language

### Curriculum

**Course**:
The complete CCA-F exam preparation program, organized into five **Exam Domains** and concluding with four **Mock Exams**.
_Avoid_: Track, curriculum, program

**Exam Domain**:
One of the five official weighted subject areas defined by the CCA-F certification blueprint, containing a set of **Topics**.
_Avoid_: Section, module, category

**Task Statement**:
One of the 30 official `CCAR-F` v1.2 syllabus objectives (`1.1`–`5.6` within an **Exam Domain**) used to tag **Lessons**, graded questions, and official documentation chunks.
_Avoid_: Objective, sub-topic, learning outcome, competency

**Topic**:
A cohesive concept area within an **Exam Domain** consisting of one or more **Lessons** and one or more **Topic Tests** (by default, one end-of-topic test).
_Avoid_: Chapter, unit, sub-domain

**Lesson**:
An interactive instructional unit inside a **Topic**, led live by the **Tutor** through dialogue and **Interactive Widgets**.
_Avoid_: Article, tutorial, lecture, module

**Interactive Widget**:
A live visual or hands-on surface embedded within a **Lesson**—such as a simulation, configuration inspector, diagram, or scenario walkthrough—that the learner manipulates directly.
_Avoid_: Component, block, card, sandbox

**Stage**:
The persistent workspace alongside the **Tutor** conversation that hosts stateful **Interactive Widgets** across turns of a **Lesson**.
_Avoid_: Canvas, side panel, drawer, workbench

### Assessment & Adaptation

**Concept Check**:
An ungraded mid-**Lesson** comprehension question presented as an **Interactive Widget** during **Tutor**-led instruction, explicitly excluded from **Mastery**.
_Avoid_: Quick quiz, mini-test, knowledge check

**Topic Test**:
An unassisted graded assessment belonging to a **Topic**, consisting of single-best-answer multiple-choice questions (A–D) used to verify understanding of one or more **Lessons**.
_Avoid_: Quiz, check-in, practice test

**Mock Exam**:
One of four fixed, original, full-length unassisted simulations at the end of the **Course**, containing 60 single-best-answer multiple-choice questions (A–D) across four **Scenarios** under a 120-minute time limit.
_Avoid_: Final exam, practice exam, simulation

**Scenario**:
A realistic enterprise engineering case study shared across a group of questions inside a **Mock Exam** (or walked through inside a **Lesson**).
_Avoid_: Case, vignette, prompt

**Tutor**:
The active AI instructor that teaches every **Lesson**, conducts post-submission **Debriefs**, and recommends targeted **Lessons** or **Drills**; it never assists during an active **Topic Test** or **Mock Exam**.
_Avoid_: Assistant, chatbot, copilot, coach

**Debrief**:
A post-submission review led by the **Tutor** after a **Topic Test** or **Mock Exam**, explaining mistakes and recommending targeted **Lessons** or **Drills**.
_Avoid_: Review, feedback, recap

**Drill**:
An ungraded, **Tutor**-led remedial practice set of dynamic **Interactive Widgets** targeting missed **Task Statements**, explicitly excluded from **Mastery**.
_Avoid_: Practice test, mini-quiz, exercise

**Mastery**:
A learner's tracked proficiency level per **Topic** and **Exam Domain**, computed from graded **Topic Test** answers (separate from **Mock Exam** scores, whose misses instead flag weak **Task Statements** for follow-up).
_Avoid_: Progress, score, readiness
