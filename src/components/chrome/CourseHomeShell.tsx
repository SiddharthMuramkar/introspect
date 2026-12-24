import Link from 'next/link';
import { TopNav } from './TopNav';

const EXAM_DOMAINS = [
  { id: 'D1', title: 'Agentic Architecture & Orchestration', weight: '27%', topics: 5 },
  { id: 'D2', title: 'Tool Design & MCP Integration', weight: '18%', topics: 4 },
  { id: 'D3', title: 'Claude Code Configuration & Workflows', weight: '20%', topics: 4 },
  { id: 'D4', title: 'Prompt Engineering & Structured Output', weight: '20%', topics: 3 },
  { id: 'D5', title: 'Context Management & Reliability', weight: '15%', topics: 3 },
] as const;

export interface CourseHomeShellProps {
  learnerEmail: string | null;
}

export function CourseHomeShell({ learnerEmail }: CourseHomeShellProps) {
  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <TopNav learnerEmail={learnerEmail} />

      <main className="mx-auto w-full max-w-5xl px-5 py-10 sm:px-8 sm:py-14">
        <section className="max-w-3xl">
          <p className="text-note text-ink-faint">CCA-F (CCAR-F v1.2) Course</p>
          <h1 className="mt-3 font-display text-display text-balance text-ink">
            Ready to start Domain 1.
          </h1>
          <p className="mt-4 max-w-[54ch] text-lead text-ink-muted">
            Begin with Lesson 1.1 or benchmark your current standing with an unassisted Mock Exam.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-x-7 gap-y-3">
            <Link href="/prototype/lesson-1-3" className="btn-primary btn-lg">
              Start studying
            </Link>
            <Link href="/mocks" className="btn-quiet">
              Take Mock Exam 1
            </Link>
            <Link href="/course/overview" className="btn-quiet">
              Course overview
            </Link>
          </div>
        </section>

        <section aria-labelledby="domains-heading" className="mt-14 border-t border-line pt-10">
          <h2 id="domains-heading" className="text-ui font-medium text-ink-muted">
            Exam Domains
          </h2>
          <ul className="mt-5 divide-y divide-line border-y border-line">
            {EXAM_DOMAINS.map((domain) => (
              <li
                key={domain.id}
                className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-4"
              >
                <div className="min-w-0">
                  <span className="font-mono text-note text-ink-faint">{domain.id}</span>{' '}
                  <span className="text-body text-ink">{domain.title}</span>
                </div>
                <div className="flex items-center gap-5 text-note text-ink-faint tabular-nums">
                  <span>{domain.topics} Topics</span>
                  <span>{domain.weight}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  );
}
