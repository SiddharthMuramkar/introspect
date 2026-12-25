export default function MocksLoading() {
  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <main id="main-content" tabIndex={-1} className="page py-10 sm:py-14 focus:outline-none">
        <div role="status" aria-live="polite" className="space-y-8">
          <p className="text-note text-ink-faint">Loading mock exams…</p>
          <div className="max-w-3xl space-y-4">
            <div className="h-9 w-1/2 rounded-lg bg-raised" />
            <div className="h-5 w-full max-w-xl rounded bg-surface" />
          </div>
          <div className="space-y-4 border-t border-line pt-8">
            <div className="panel h-32 bg-surface" />
            <div className="panel h-32 bg-surface" />
          </div>
        </div>
      </main>
    </div>
  );
}
