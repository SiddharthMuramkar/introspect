export default function AttemptLoading() {
  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <main id="main-content" tabIndex={-1} className="page py-10 sm:py-14 focus:outline-none">
        <div role="status" aria-live="polite" className="space-y-6">
          <p className="text-note text-ink-faint">Loading assessment…</p>
          <div className="panel space-y-4 p-6">
            <div className="h-8 w-2/3 rounded-lg bg-raised" />
            <div className="h-5 w-full rounded bg-raised/70" />
            <div className="h-5 w-5/6 rounded bg-raised/70" />
          </div>
          <div className="space-y-3">
            <div className="panel h-14 bg-surface" />
            <div className="panel h-14 bg-surface" />
            <div className="panel h-14 bg-surface" />
            <div className="panel h-14 bg-surface" />
          </div>
        </div>
      </main>
    </div>
  );
}
