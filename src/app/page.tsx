import Link from 'next/link';
import { withAuth } from '@workos-inc/authkit-nextjs';
import { ArrowRight, LogIn, LogOut, ShieldCheck, Terminal, Workflow } from 'lucide-react';
import { LESSON_TITLE } from '@/lib/contracts';

export default async function HomePage() {
  const { user } = await withAuth();

  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden bg-slate-950 px-4 py-12">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,_rgba(99,102,241,0.16),_transparent_55%)]"
      />

      <div className="relative w-full max-w-xl rounded-2xl border border-slate-800 bg-slate-900/85 p-8 shadow-2xl shadow-black/60 backdrop-blur">
        <div className="mb-6 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-3 py-1 text-xs font-medium text-indigo-300">
            <Terminal className="h-3.5 w-3.5" />
            Introspect CCA-F Prototype
          </span>
          <span className="rounded-full border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs font-mono text-slate-300">
            Exam Domain 1 · Task Statements 1.4 – 1.5
          </span>
        </div>

        <h1 className="text-2xl font-semibold tracking-tight text-white">
          {LESSON_TITLE}
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-slate-300">
          Interactive A2UI v1.0 Lesson combining live Tutor guidance, Pinecone-grounded CCA-F
          documentation citations, and a persistent Stage hosting the Hook Lifecycle Simulation
          Lab, Config Inspector, and Architecture Diagram.
        </p>

        <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
            <div className="flex items-center gap-2 text-xs font-medium text-indigo-300">
              <Workflow className="h-4 w-4" />
              $0 RPC Interactive Lab
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Step through PreToolUse gates, PostToolUse normalization, and escalation handoff
              contracts deterministically.
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
            <div className="flex items-center gap-2 text-xs font-medium text-emerald-300">
              <ShieldCheck className="h-4 w-4" />
              WorkOS Staging Auth
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Session state, widget drafts, and telemetry persist per authenticated learner in
              PostgreSQL.
            </p>
          </div>
        </div>

        <div className="mt-8 border-t border-slate-800 pt-6">
          {user ? (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="text-xs text-slate-400">
                Signed in as{' '}
                <span className="font-mono text-slate-200">{user.email ?? user.id}</span>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <a
                  href="/sign-out"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3.5 py-2 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-white"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Sign out
                </a>
                <Link
                  href="/prototype/lesson-1-3"
                  className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-lg shadow-indigo-950/50 transition hover:bg-indigo-500"
                >
                  Open Lesson Workspace
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-xs text-slate-400">
                Authenticate with WorkOS Staging to launch your Lesson session.
              </span>
              <a
                href="/sign-in"
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white shadow-lg shadow-indigo-950/50 transition hover:bg-indigo-500"
              >
                <LogIn className="h-4 w-4" />
                Sign in with WorkOS Staging
              </a>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
