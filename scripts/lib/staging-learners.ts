import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** WorkOS project `introspect`, Staging. Client IDs are public: they appear in every sign-in URL. */
export const STAGING_WORKOS_CLIENT_ID = 'client_01MAGCV1FND1BWKM7YTPD1CYFY';
/** The test Learner that docs/staging.md records. Only a Staging key of this project can see it. */
export const STAGING_MARKER_USER_ID = 'user_01MAGDEPJ3B8GNDQ46CXCMVTH9';

export const DEFAULT_LEARNERS_FILE = path.join(
  os.homedir(),
  '.local/state/introspect-staging-check/learners.json'
);
export const DEFAULT_EMAIL_TEMPLATE = 'introspect-check-{n}@example.com';

const WORKOS_USERS_URL = 'https://api.workos.com/user_management/users';
const CREATED_BY_KEY = 'introspect_created_by';
const CREATED_BY_VALUE = 'staging-check';

export interface StagingLearner {
  number: number;
  email: string;
  password: string;
  /** Null until WorkOS has confirmed the account with this password. */
  userId: string | null;
}

export interface StagingLearnersOptions {
  clientId: string;
  apiKey: string;
  file: string;
  count: number;
  emailTemplate?: string;
  dryRun?: boolean;
  fetchImpl?: typeof fetch;
  log: (line: string) => void;
}

interface WorkOsUser {
  id: string;
  email: string;
  metadata?: Record<string, string> | null;
}

/** Error messages carry the status and code only: a response body can repeat what was sent. */
async function callWorkOs(
  options: Pick<StagingLearnersOptions, 'apiKey' | 'fetchImpl'>,
  method: string,
  suffix: string,
  body?: Record<string, unknown>
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await (options.fetchImpl ?? fetch)(`${WORKOS_USERS_URL}${suffix}`, {
    method,
    headers: {
      authorization: `Bearer ${options.apiKey}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok && res.status !== 404) {
    const code = typeof data.code === 'string' && /^[a-z_]{1,60}$/.test(data.code) ? ` ${data.code}` : '';
    throw new Error(`WorkOS ${method} failed (${res.status}${code}).`);
  }
  return { status: res.status, data };
}

/** Three independent signs. All must say Staging, and none of them changes anything. */
export async function assertStagingWorkOs(
  options: Pick<StagingLearnersOptions, 'clientId' | 'apiKey' | 'fetchImpl'>
): Promise<void> {
  if (options.clientId !== STAGING_WORKOS_CLIENT_ID) {
    throw new Error('Refusing: WORKOS_CLIENT_ID is not the Staging client.');
  }
  if (!options.apiKey.startsWith('sk_test_')) {
    throw new Error('Refusing: WORKOS_API_KEY is not a Staging key.');
  }
  const marker = await callWorkOs(options, 'GET', `/${STAGING_MARKER_USER_ID}`);
  if (marker.status !== 200 || marker.data.id !== STAGING_MARKER_USER_ID) {
    throw new Error(
      'Refusing: this key does not open the introspect Staging environment (its documented test Learner is not there).'
    );
  }
}

function assertOutsideRepository(file: string): void {
  for (let dir = path.dirname(path.resolve(file)); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) {
      throw new Error('Refusing to keep passwords inside a repository. Choose another --file.');
    }
    if (dir === path.dirname(dir)) return;
  }
}

export function readLearnersFile(file: string): StagingLearner[] {
  if (!fs.existsSync(file)) return [];
  if ((fs.statSync(file).mode & 0o077) !== 0) {
    throw new Error(`Other users can read ${file}. Run chmod 600 on it first.`);
  }
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    clientId?: string;
    learners?: StagingLearner[];
  };
  if (parsed.clientId !== STAGING_WORKOS_CLIENT_ID || !Array.isArray(parsed.learners)) {
    throw new Error(`${file} is not a Staging Learners file.`);
  }
  return parsed.learners;
}

function writeLearnersFile(file: string, learners: readonly StagingLearner[]): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  const body = { clientId: STAGING_WORKOS_CLIENT_ID, learners };
  fs.writeFileSync(temp, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temp, file);
}

function wasCreatedHere(user: WorkOsUser): boolean {
  return user.metadata?.[CREATED_BY_KEY] === CREATED_BY_VALUE;
}

export async function createStagingLearners(options: StagingLearnersOptions): Promise<void> {
  const template = options.emailTemplate ?? DEFAULT_EMAIL_TEMPLATE;
  if (!template.includes('{n}')) throw new Error('The email template needs {n}.');
  if (!Number.isInteger(options.count) || options.count < 1 || options.count > 99) {
    throw new Error('--count must be between 1 and 99.');
  }
  await assertStagingWorkOs(options);
  assertOutsideRepository(options.file);

  const learners = readLearnersFile(options.file);
  let created = 0;
  for (let number = 1; number <= options.count; number += 1) {
    const known = learners.find((l) => l.number === number);
    if (known?.userId) continue;

    const email = known?.email ?? template.replace('{n}', String(number).padStart(2, '0'));
    const found = await callWorkOs(options, 'GET', `?email=${encodeURIComponent(email)}`);
    const existing = ((found.data.data ?? []) as WorkOsUser[]).find((u) => u.email === email);
    if (existing && !wasCreatedHere(existing)) {
      throw new Error(`${email} exists in Staging and was not created by this script. Use --email-template.`);
    }
    if (options.dryRun) {
      options.log(`Learner ${number}: would ${existing ? 'set a new password for' : 'create'} ${email}`);
      continue;
    }

    // Saved before the request, so a crash never leaves an account whose password nobody has.
    const learner: StagingLearner = known ?? {
      number,
      email,
      password: `${crypto.randomBytes(24).toString('base64url')}-aA1`,
      userId: null,
    };
    if (!known) learners.push(learner);
    learners.sort((a, b) => a.number - b.number);
    writeLearnersFile(options.file, learners);

    const account = {
      password: learner.password,
      email_verified: true,
      metadata: { [CREATED_BY_KEY]: CREATED_BY_VALUE },
    };
    const saved = existing
      ? await callWorkOs(options, 'PUT', `/${existing.id}`, account)
      : await callWorkOs(options, 'POST', '', { email, ...account });
    if (typeof saved.data.id !== 'string') throw new Error(`WorkOS returned no account for ${email}.`);
    learner.userId = saved.data.id;
    writeLearnersFile(options.file, learners);
    created += 1;
    options.log(`Learner ${number}: ${existing ? 'new password for' : 'created'} ${email}`);
  }
  options.log(
    options.dryRun
      ? 'Dry run: nothing was changed.'
      : `${created} changed, ${options.count - created} already in place. Passwords: ${options.file}`
  );
}

export async function deleteStagingLearners(
  options: Omit<StagingLearnersOptions, 'count'>
): Promise<void> {
  await assertStagingWorkOs(options);
  let learners = readLearnersFile(options.file);
  for (const learner of [...learners]) {
    if (learner.userId) {
      const found = await callWorkOs(options, 'GET', `/${learner.userId}`);
      if (found.status === 200 && !wasCreatedHere(found.data as unknown as WorkOsUser)) {
        options.log(`Learner ${learner.number}: kept, because this script did not create ${learner.email}`);
        continue;
      }
      if (options.dryRun) {
        options.log(`Learner ${learner.number}: would delete ${learner.email}`);
        continue;
      }
      if (found.status === 200) await callWorkOs(options, 'DELETE', `/${learner.userId}`);
    }
    if (options.dryRun) continue;
    learners = learners.filter((l) => l !== learner);
    writeLearnersFile(options.file, learners);
    options.log(`Learner ${learner.number}: deleted ${learner.email}`);
  }
  if (options.dryRun) options.log('Dry run: nothing was changed.');
}

/** `1-7` or `8,10-11`. */
export function parseLearnerRange(raw: string): number[] {
  const numbers = raw.split(',').flatMap((part) => {
    const match = part.trim().match(/^([1-9]\d?)(?:-([1-9]\d?))?$/);
    if (!match) throw new Error(`Invalid Learner range: "${raw}"`);
    const from = Number(match[1]);
    const to = Number(match[2] ?? match[1]);
    if (to < from) throw new Error(`Invalid Learner range: "${raw}"`);
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  });
  if (new Set(numbers).size !== numbers.length) throw new Error(`A Learner is named twice: "${raw}"`);
  return numbers;
}
