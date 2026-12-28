import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

/** Every run asks for the model that graded the baseline. */
export const GRADER_MODEL = 'claude-sonnet-5-6';

const INSTALL_HINT = 'Claude Code is required to grade the replies. Install `claude` and sign in, then start again.';

// Only these reach the child. The rest could hold keys, or settings of the session that starts the run.
export const CHILD_ENV = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'XDG_CONFIG_HOME',
  'XDG_RUNTIME_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY',
  'NODE_EXTRA_CA_CERTS',
] as const;

export function claudeChildEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(
    CHILD_ENV.flatMap((name) => (source[name] ? [[name, source[name]]] : []))
  ) as NodeJS.ProcessEnv;
}

/**
 * Checks that Claude Code can grade before anything is spent: it starts, it is signed in, and the
 * grading model answers.
 */
export function requireClaudeCode(model: string = GRADER_MODEL): void {
  const env = claudeChildEnv();
  const claude = (args: string[], input = '') =>
    spawnSync('claude', args, { encoding: 'utf8', input, cwd: tmpdir(), env, timeout: 120_000 });

  if (claude(['--version']).status !== 0) throw new Error(INSTALL_HINT);

  let signedIn = false;
  try {
    signedIn = JSON.parse(claude(['auth', 'status', '--json']).stdout).loggedIn === true;
  } catch {
    // Unreadable output counts as signed out.
  }
  if (!signedIn) throw new Error('Claude Code is not signed in. Run `claude auth login`, then start again.');

  const call = claude(
    ['-p', '--safe-mode', '--strict-mcp-config', '--tools', '', '--no-session-persistence', '--model', model],
    'Reply with the word ready.'
  );
  if (call.status !== 0 || !call.stdout.trim()) {
    throw new Error(`Claude Code did not answer with the grading model ${model}. Check its usage limit and sign-in.`);
  }
}
