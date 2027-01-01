export interface DomainTheme {
  areaIndex: number;
  number: string;
  shortLabel: string;
  /** Quiet neutral badge with subtle border — avoids rainbow card washes. */
  badgeClass: string;
  /** Alias for quiet neutral pill; pair with `dotBg` for restrained single-dot domain identity. */
  pillClass: string;
  /** Restrained neutral border rail (no multi-hue vertical neon stripes). */
  railBg: string;
  /** Single small equal-luminance indicator dot per domain. */
  dotBg: string;
  /** Full-opacity domain role fill for crisp 3–4px proportional exam-weight stripe. */
  barBg: string;
  /** Restrained neutral left border fallback. */
  borderLeftClass: string;
}

const NEUTRAL_BADGE = 'border-line bg-raised text-ink-muted';

/**
 * Equal-luminance six-role color cycle mapped by `(areaNumber - 1) mod 6` using
 * existing role CSS tokens only (zero new tokens or classes).
 * 1: role-agent, 2: role-tool, 3: role-hook, 4: role-policy, 5: role-user,
 * 6: role-human, 7: role-agent, 8: role-tool.
 */
const SIX_ROLE_CYCLE: ReadonlyArray<{ readonly dotBg: string; readonly barBg: string }> = [
  { dotBg: 'bg-role-agent', barBg: 'bg-role-agent' },
  { dotBg: 'bg-role-tool', barBg: 'bg-role-tool' },
  { dotBg: 'bg-role-hook', barBg: 'bg-role-hook' },
  { dotBg: 'bg-role-policy', barBg: 'bg-role-policy' },
  { dotBg: 'bg-role-user', barBg: 'bg-role-user' },
  { dotBg: 'bg-role-human', barBg: 'bg-role-human' },
] as const;

export const DOMAIN_THEMES: Readonly<Record<string, DomainTheme>> = {
  d1: {
    areaIndex: 1,
    number: '01',
    shortLabel: 'Agents',
    badgeClass: NEUTRAL_BADGE,
    pillClass: NEUTRAL_BADGE,
    railBg: 'before:bg-line',
    dotBg: 'bg-role-agent',
    barBg: 'bg-role-agent',
    borderLeftClass: 'border-l-line-strong',
  },
  d2: {
    areaIndex: 2,
    number: '02',
    shortLabel: 'Tools & MCP',
    badgeClass: NEUTRAL_BADGE,
    pillClass: NEUTRAL_BADGE,
    railBg: 'before:bg-line',
    dotBg: 'bg-role-tool',
    barBg: 'bg-role-tool',
    borderLeftClass: 'border-l-line-strong',
  },
  d3: {
    areaIndex: 3,
    number: '03',
    shortLabel: 'Claude Code',
    badgeClass: NEUTRAL_BADGE,
    pillClass: NEUTRAL_BADGE,
    railBg: 'before:bg-line',
    dotBg: 'bg-role-hook',
    barBg: 'bg-role-hook',
    borderLeftClass: 'border-l-line-strong',
  },
  d4: {
    areaIndex: 4,
    number: '04',
    shortLabel: 'Prompts',
    badgeClass: NEUTRAL_BADGE,
    pillClass: NEUTRAL_BADGE,
    railBg: 'before:bg-line',
    dotBg: 'bg-role-policy',
    barBg: 'bg-role-policy',
    borderLeftClass: 'border-l-line-strong',
  },
  d5: {
    areaIndex: 5,
    number: '05',
    shortLabel: 'Context',
    badgeClass: NEUTRAL_BADGE,
    pillClass: NEUTRAL_BADGE,
    railBg: 'before:bg-line',
    dotBg: 'bg-role-user',
    barBg: 'bg-role-user',
    borderLeftClass: 'border-l-line-strong',
  },
};

export function getDomainTheme(
  domainId: string,
  displayOrder?: number,
  index = 0,
  shortLabelOverride?: string | null
): DomainTheme {
  const key = domainId.trim().toLowerCase();
  const trimmedOverride = shortLabelOverride?.trim() || null;
  const preset = DOMAIN_THEMES[key];
  if (preset) {
    if (trimmedOverride && trimmedOverride !== preset.shortLabel) {
      return { ...preset, shortLabel: trimmedOverride };
    }
    return preset;
  }

  const areaIndex = Math.max(1, displayOrder || index + 1);
  const rolePalette = SIX_ROLE_CYCLE[(areaIndex - 1) % SIX_ROLE_CYCLE.length];
  return {
    areaIndex,
    number: String(areaIndex).padStart(2, '0'),
    shortLabel: trimmedOverride ?? `Area ${areaIndex}`,
    badgeClass: NEUTRAL_BADGE,
    pillClass: NEUTRAL_BADGE,
    railBg: 'before:bg-line',
    dotBg: rolePalette.dotBg,
    barBg: rolePalette.barBg,
    borderLeftClass: 'border-l-line-strong',
  };
}
