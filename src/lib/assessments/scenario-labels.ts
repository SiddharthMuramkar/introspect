const SCENARIO_PREFIX_RE = /^Scenario\s+\d+\s*[:—–-]\s*/i;

/**
 * Strips any leading `Scenario N:` / `Scenario N —` / `Scenario N -` prefix from a scenario title
 * so surfaces that render the scenario number never produce doubled `"Scenario 1: Scenario 1:"` labels.
 */
export function stripScenarioPrefix(title: string): string {
  const trimmed = title.trim();
  let current = trimmed;
  while (SCENARIO_PREFIX_RE.test(current)) {
    const next = current.replace(SCENARIO_PREFIX_RE, '').trim();
    if (!next || next === current) break;
    current = next;
  }
  return current || trimmed;
}

/**
 * Formats a scenario heading cleanly as `Scenario N: <cleanTitle>` without doubled prefixes.
 */
export function formatScenarioHeading(scenarioNumber: number, title: string): string {
  const cleanTitle = stripScenarioPrefix(title);
  if (!cleanTitle || /^Scenario\s+\d+$/i.test(cleanTitle)) {
    return `Scenario ${scenarioNumber}`;
  }
  return `Scenario ${scenarioNumber}: ${cleanTitle}`;
}
