const COURSE_PILLARS = [
  {
    title: '5 Exam Domains, 38 Lessons',
    body: 'Covers every CCAR-F v1.2 Task Statement across agentic architecture, Claude Code workflows, MCP tool design, prompt engineering, and context reliability.',
  },
  {
    title: 'Live Tutor & Interactive Widgets',
    body: 'Study each Lesson with a source-cited Tutor and hands-on Stage labs—Configuration Inspectors, Architecture Diagrams, Simulation Labs, and Concept Checks.',
  },
  {
    title: '22 Topic Tests & 4 Mock Exams',
    body: 'Verify Mastery through unassisted Topic Tests and four original 60-question, 120-minute Mock Exams, followed by opt-in Tutor Debriefs on your misses.',
  },
] as const;

export function LandingPage() {
  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <header className="border-b border-line">
        <div className="mx-auto flex h-14 w-full max-w-5xl items-center justify-between px-5 sm:px-8">
          <span className="text-ui font-semibold text-accent">Introspect</span>
          <a href="/sign-in" className="btn-quiet">
            Sign in
          </a>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-col px-5 py-14 sm:px-8 sm:py-20">
        <section className="max-w-3xl">
          <p className="text-note text-ink-faint">
            Claude Certified Architect – Foundations (CCAR-F v1.2)
          </p>
          <h1 className="mt-4 font-display text-display text-balance text-ink">
            Master the Claude Certified Architect exam through active practice.
          </h1>
          <p className="mt-6 max-w-[56ch] text-lead text-ink-muted">
            A free, structured Course combining live Tutor-led Lessons grounded in official
            Anthropic and MCP documentation, hands-on Interactive Widgets, and strictly unassisted
            Topic Tests and timed Mock Exams.
          </p>

          <div className="mt-10 flex flex-wrap items-center gap-x-7 gap-y-3">
            <a href="/sign-in" className="btn-primary btn-lg">
              Get started
            </a>
            <a href="/sign-in?mode=sign-up" className="btn-quiet">
              Create free account
            </a>
          </div>
        </section>

        <section
          aria-labelledby="course-structure-heading"
          className="mt-16 border-t border-line pt-12"
        >
          <h2 id="course-structure-heading" className="text-ui font-medium text-ink-muted">
            Inside the Course
          </h2>
          <div className="mt-6 grid grid-cols-1 gap-5 md:grid-cols-3">
            {COURSE_PILLARS.map((item) => (
              <div key={item.title} className="panel p-6">
                <h3 className="text-body font-medium text-ink">{item.title}</h3>
                <p className="mt-2.5 text-ui text-ink-muted">{item.body}</p>
              </div>
            ))}
          </div>
        </section>

        <footer className="mt-16 border-t border-line pt-6">
          <p className="text-note text-ink-faint">
            Independent study Course for the Anthropic CCA-F (CCAR-F v1.2) certification.
          </p>
        </footer>
      </main>
    </div>
  );
}
