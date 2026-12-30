export function UnassistedPolicyRow({
  summary,
  testId,
}: {
  summary: string;
  testId?: string;
}) {
  return (
    <div className="basis-full border-t border-line pt-3">
      <dt className="text-ui font-semibold text-ink">Without the Tutor</dt>
      <dd data-testid={testId} className="mt-1 text-ui text-ink-muted">
        {summary}
      </dd>
    </div>
  );
}
