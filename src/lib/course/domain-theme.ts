export interface DomainTheme {
  areaIndex: number;
  number: string;
  shortLabel: string;
  badgeClass: string;
  pillClass: string;
  railBg: string;
  dotBg: string;
  barBg: string;
  borderLeftClass: string;
  focusedTileClass: string;
}

export const DOMAIN_THEMES: Readonly<Record<string, DomainTheme>> = {
  d1: {
    areaIndex: 1,
    number: '01',
    shortLabel: 'Agents',
    badgeClass: 'border-role-agent/30 bg-role-agent/15 text-role-agent',
    pillClass: 'border-role-agent/35 bg-role-agent/15 text-role-agent',
    railBg: 'before:bg-role-agent',
    dotBg: 'bg-role-agent',
    barBg: 'bg-role-agent',
    borderLeftClass: 'border-l-role-agent',
    focusedTileClass: 'border-role-agent/55 bg-raised text-ink ring-1 ring-role-agent/25',
  },
  d2: {
    areaIndex: 2,
    number: '02',
    shortLabel: 'Tools & MCP',
    badgeClass: 'border-role-tool/30 bg-role-tool/15 text-role-tool',
    pillClass: 'border-role-tool/35 bg-role-tool/15 text-role-tool',
    railBg: 'before:bg-role-tool',
    dotBg: 'bg-role-tool',
    barBg: 'bg-role-tool',
    borderLeftClass: 'border-l-role-tool',
    focusedTileClass: 'border-role-tool/55 bg-raised text-ink ring-1 ring-role-tool/25',
  },
  d3: {
    areaIndex: 3,
    number: '03',
    shortLabel: 'Claude Code',
    badgeClass: 'border-role-hook/30 bg-role-hook/15 text-role-hook',
    pillClass: 'border-role-hook/35 bg-role-hook/15 text-role-hook',
    railBg: 'before:bg-role-hook',
    dotBg: 'bg-role-hook',
    barBg: 'bg-role-hook',
    borderLeftClass: 'border-l-role-hook',
    focusedTileClass: 'border-role-hook/55 bg-raised text-ink ring-1 ring-role-hook/25',
  },
  d4: {
    areaIndex: 4,
    number: '04',
    shortLabel: 'Prompts',
    badgeClass: 'border-role-policy/30 bg-role-policy/15 text-role-policy',
    pillClass: 'border-role-policy/35 bg-role-policy/15 text-role-policy',
    railBg: 'before:bg-role-policy',
    dotBg: 'bg-role-policy',
    barBg: 'bg-role-policy',
    borderLeftClass: 'border-l-role-policy',
    focusedTileClass: 'border-role-policy/55 bg-raised text-ink ring-1 ring-role-policy/25',
  },
  d5: {
    areaIndex: 5,
    number: '05',
    shortLabel: 'Context',
    badgeClass: 'border-role-user/30 bg-role-user/15 text-role-user',
    pillClass: 'border-role-user/35 bg-role-user/15 text-role-user',
    railBg: 'before:bg-role-user',
    dotBg: 'bg-role-user',
    barBg: 'bg-role-user',
    borderLeftClass: 'border-l-role-user',
    focusedTileClass: 'border-role-user/55 bg-raised text-ink ring-1 ring-role-user/25',
  },
};

export function getDomainTheme(
  domainId: string,
  displayOrder?: number,
  index = 0
): DomainTheme {
  const key = domainId.trim().toLowerCase();
  const preset = DOMAIN_THEMES[key];
  if (preset) {
    return preset;
  }

  const areaIndex = Math.max(1, displayOrder || index + 1);
  return {
    areaIndex,
    number: String(areaIndex).padStart(2, '0'),
    shortLabel: `Area ${areaIndex}`,
    badgeClass: 'border-accent/30 bg-accent/15 text-accent',
    pillClass: 'border-accent/35 bg-accent/15 text-accent',
    railBg: 'before:bg-accent',
    dotBg: 'bg-accent',
    barBg: 'bg-accent',
    borderLeftClass: 'border-l-accent',
    focusedTileClass: 'border-accent/55 bg-raised text-ink ring-1 ring-accent/25',
  };
}
