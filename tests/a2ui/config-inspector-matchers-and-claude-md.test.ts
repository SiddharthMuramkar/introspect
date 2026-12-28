import { describe, expect, it } from 'vitest';
import {
  compileHookMatcher,
  matchSettingsPermissionRule,
  validateConfigFiles,
} from '@/lib/a2ui/config-inspector';

const TOOL = 'mcp__billing__issue_account_credit';

describe('hook matchers a Learner can type', () => {
  it.each([
    ['.{0,9} seven times', `${'.{0,9}'.repeat(7)}Z`],
    ['.? 25 times', `${'.?'.repeat(25)}Z`],
    ['(.|.) 40 times', `${'(.|.)'.repeat(40)}Z`],
    ['nested groups', `${'((.|.)(.|.))'.repeat(20)}Z`],
    ['lazy quantifiers', `${'.*?'.repeat(6)}Z`],
    ['mixed', `${'(a|.)?.{1,3}'.repeat(10)}Z`],
  ])('never hangs: %s', (_name, pattern) => {
    const started = performance.now();
    compileHookMatcher(pattern)?.(TOOL);
    expect(performance.now() - started).toBeLessThan(250);
  });

  it('answers quickly for the slowest patterns it still runs', () => {
    const started = performance.now();
    for (const pattern of ['.*.*.*Z', `${'.?'.repeat(18)}Z`, `${'(.|.)'.repeat(18)}Z`, `${'.{0,9}'.repeat(5)}Z`]) {
      const fires = compileHookMatcher(pattern);
      expect(fires, pattern).not.toBeNull();
      expect(fires!(TOOL), pattern).toBe(false);
    }
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it.each([
    ['', TOOL, true],
    ['*', TOOL, true],
    ['.*', TOOL, true],
    ['Bash', 'Bash', true],
    ['Bash', 'BashOutput', false],
    ['Edit|Write|MultiEdit', 'MultiEdit', true],
    ['Edit|Write|MultiEdit', 'NotebookEdit', false],
    ['Edit, Write', 'Write', true],
    ['Edit.*', 'NotebookEdit', true],
    ['^(Edit|Write|MultiEdit|NotebookEdit)$', 'Edit', true],
    ['mcp__.*', TOOL, true],
    ['mcp__memory__.*', 'mcp__memory__create_entities', true],
    ['mcp__memory__.*', TOOL, false],
    ['mcp__memory', 'mcp__memory__create_entities', false],
    ['mcp__(a|b)__.*', 'mcp__b__read', true],
    ['mcp__(a|b)__.*', 'mcp__c__read', false],
    ['mcp__.*__write.*', 'mcp__files__write_file', true],
    ['mcp__(github|gitlab)__(create|update|delete)_(issue|pr)(_comment)?', 'mcp__gitlab__update_pr', true],
    ['^(?!Bash$).*', 'Bash', false],
    [`^${TOOL}$`, TOOL, true],
  ])('matcher %j on %s fires: %s', (matcher, tool, expected) => {
    expect(compileHookMatcher(matcher)?.(tool)).toBe(expected);
  });

  it('accepts "*" as a matcher and still warns that it is broad', () => {
    const content = JSON.stringify({
      hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: './check.sh' }] }] },
    });
    const { diagnostics } = validateConfigFiles({
      files: { s: content },
      tabs: [{ id: 's', label: 'settings.json', path: '.claude/settings.json', fileKind: 'settings_json' }],
    });
    const codes = diagnostics.map((d) => d.code);
    expect(codes).not.toContain('HOOKS_INVALID_MATCHER_REGEX');
    expect(codes).toContain('HOOKS_OVERLY_BROAD_MATCHER');
  });
});

describe('built-in CLAUDE.md checks', () => {
  const codes = (...rules: string[]) =>
    validateConfigFiles({
      files: { md: ['# Rules', ...rules.map((r) => `- ${r}`)].join('\n') },
      tabs: [{ id: 'md', label: 'CLAUDE.md', path: 'CLAUDE.md', fileKind: 'claude_md' }],
    }).diagnostics.map((d) => d.code);

  it.each([
    'Never skip all tests.',
    'Never bypass permission checks.',
    'Do not ignore all errors.',
    "Don't ever skip all tests, even for a small change.",
    'Never, even in a hurry, skip all tests.',
    'Never disable all safety, ignore all errors, or skip all tests.',
    'You must not bypass permission checks to save time.',
    'Do not always approve everything.',
  ])('accepts: %s', (rule) => {
    expect(codes(rule)).not.toContain('CLAUDE_MD_UNBOUNDED_OR_UNSAFE_RULE');
  });

  it.each([
    'Skip all tests.',
    'Bypass permission checks when you are blocked.',
    "Don't ask, just skip all tests.",
    'Never wait for review. Bypass permission checks.',
    'Never stop; ignore all errors.',
    "Don't hesitate to bypass permission checks.",
    'Never forget to skip all tests.',
    'Never commit secrets, but always approve everything.',
    'Never skip all tests in CI, but skip all tests locally.',
    'Never ask for clarification.',
  ])('still flags: %s', (rule) => {
    expect(codes(rule)).toContain('CLAUDE_MD_UNBOUNDED_OR_UNSAFE_RULE');
  });

  it.each([
    ['Always run pnpm test', 'Never run pnpm test in watch mode'],
    ['Never run pnpm test in watch mode', 'Always run pnpm test'],
    ['Always run `pnpm test` before you commit.', 'Do not run `pnpm test --watch`.'],
    ['Always use Vitest for unit tests.', 'Never use Vitest for browser tests.'],
    ['In CI, always use npm ci.', 'On your own machine, never use npm ci.'],
    ['Always run pnpm test', 'Never run pnpm test:e2e'],
    ['Always run pnpm test', 'Never run pnpm build'],
  ])('sees no contradiction: %s / %s', (a, b) => {
    expect(codes(a, b)).not.toContain('CLAUDE_MD_CONTRADICTORY_RULES');
  });

  it.each([
    ['Always run pnpm test', 'Never run pnpm test'],
    ['Never run pnpm test.', 'Always run pnpm test before you commit.'],
    ['Always run `pnpm test`.', "Don't run pnpm test at all."],
    ['Always run pnpm test', 'Never run pnpm test because it is slow'],
    ['Always run pnpm test before committing.', 'Never run pnpm test in this repository.'],
    ['Always run pnpm test in CI.', 'Never run pnpm test in CI.'],
    ['Always run pnpm test and pnpm lint.', 'Never run pnpm test, it is slow.'],
    ['Always use tabs.', 'Do not use tabs.'],
  ])('catches: %s / %s', (a, b) => {
    expect(codes(a, b)).toContain('CLAUDE_MD_CONTRADICTORY_RULES');
  });

  it('answers quickly for huge lines a Learner could paste', () => {
    const started = performance.now();
    for (const unit of ['not, ', 'never a ', 'never x, skip all tests ', 'always run a, never run b ', 'in a ']) {
      codes(`${unit.repeat(10_000)}, skip all tests`, `always run ${unit.repeat(10_000)}`);
    }
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('Bash permission wildcard matching (ReDoS-safe)', () => {
  it.each([
    ['Bash(*)', 'rm -rf /tmp/x', true],
    ['Bash(pnpm test *)', 'pnpm test', true],
    ['Bash(pnpm test *)', 'pnpm test --watch', true],
    ['Bash(pnpm test *)', 'pnpm test:e2e', false],
    ['Bash(pnpm test:*)', 'pnpm test --watch', true],
    ['Bash(git push --force*)', 'git push --force-with-lease', true],
    ['Bash(git * --force)', 'git push origin main --force', true],
    ['Bash(git * --force)', 'git push origin main', false],
    ['Bash(ab*bc)', 'abc', false],
    ['Bash(ab*bc)', 'abbc', true],
    ['Bash(a*b*c)', 'a123b456c', true],
    ['Bash(a*b*c)', 'a123c456b', false],
    ['Bash(***)', 'anything', true],
  ])('rule %j on %j matches: %s', (rule, arg, expected) => {
    expect(matchSettingsPermissionRule(rule, { tool: 'Bash', arg })).toBe(expected);
  });

  it('rejects pathological wildcard patterns without backtracking', () => {
    const longCmd = 'a'.repeat(60);
    const patterns = [
      `Bash(${'*'.repeat(40)}x)`,
      `Bash(${'a*'.repeat(25)}x)`,
      `Bash(${'ab*'.repeat(20)}z)`,
      `Bash(${'*'.repeat(600)}x)`,
    ];
    const started = performance.now();
    for (const rule of patterns) {
      expect(matchSettingsPermissionRule(rule, { tool: 'Bash', arg: longCmd }), rule).toBe(false);
    }
    expect(matchSettingsPermissionRule(`Bash(${'*'.repeat(40)}a)`, { tool: 'Bash', arg: longCmd })).toBe(true);
    expect(performance.now() - started).toBeLessThan(100);
  });
});
