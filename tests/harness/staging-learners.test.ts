import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  STAGING_MARKER_USER_ID,
  STAGING_WORKOS_CLIENT_ID,
  createStagingLearners,
  deleteStagingLearners,
  parseLearnerRange,
  readLearnersFile,
  type StagingLearnersOptions,
} from '../../scripts/lib/staging-learners';

interface FakeUser {
  id: string;
  email: string;
  email_verified: boolean;
  password?: string;
  metadata: Record<string, string>;
}

/** Stands in for the WorkOS REST API. `writes` counts every request that changes something. */
function fakeWorkOs(options: { isStaging?: boolean; users?: FakeUser[] } = {}) {
  const users = new Map<string, FakeUser>((options.users ?? []).map((u) => [u.id, u]));
  if (options.isStaging !== false) {
    users.set(STAGING_MARKER_USER_ID, {
      id: STAGING_MARKER_USER_ID,
      email: 'documented@example.com',
      email_verified: true,
      metadata: {},
    });
  }
  const writes: string[] = [];
  let failNextCreate = false;
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const visible = ({ password: _password, ...user }: FakeUser) => user;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    expect(url.origin).toBe('https://api.workos.com');
    const method = init?.method ?? 'GET';
    if (method !== 'GET') writes.push(`${method} ${url.pathname}`);
    const id = url.pathname.match(/^\/user_management\/users\/([^/]+)$/)?.[1];
    if (id) {
      const user = users.get(id);
      if (!user) return json(404, { code: 'entity_not_found', message: 'not found' });
      if (method === 'GET') return json(200, visible(user));
      if (method === 'DELETE') {
        users.delete(id);
        return new Response(null, { status: 204 });
      }
      Object.assign(user, JSON.parse(String(init?.body)));
      return json(200, visible(user));
    }
    if (method === 'GET') {
      const email = url.searchParams.get('email');
      return json(200, { data: [...users.values()].filter((u) => u.email === email).map(visible) });
    }
    if (failNextCreate) {
      failNextCreate = false;
      return json(500, { code: 'server_error', message: String(init?.body) });
    }
    const body = JSON.parse(String(init?.body)) as Omit<FakeUser, 'id'>;
    const user: FakeUser = { ...body, id: `user_${users.size + 1}`, metadata: body.metadata ?? {} };
    users.set(user.id, user);
    return json(201, visible(user));
  }) as typeof fetch;
  return { users, writes, fetchImpl, failOnce: () => (failNextCreate = true) };
}

describe('Staging test Learners (#157)', () => {
  let dir = '';
  let file = '';
  let lines: string[] = [];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'introspect-staging-learners-'));
    file = path.join(dir, 'state', 'learners.json');
    lines = [];
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const options = (
    api: ReturnType<typeof fakeWorkOs>,
    extra: Partial<StagingLearnersOptions> = {}
  ): StagingLearnersOptions => ({
    clientId: STAGING_WORKOS_CLIENT_ID,
    apiKey: 'sk_test_not_a_real_key',
    file,
    count: 14,
    fetchImpl: api.fetchImpl,
    log: (line) => lines.push(line),
    ...extra,
  });

  it('creates 14 verified Learners whose passwords exist only in a file for its owner', async () => {
    const api = fakeWorkOs();
    await createStagingLearners(options(api));

    const saved = readLearnersFile(file);
    expect(saved).toHaveLength(14);
    expect(new Set(saved.map((l) => l.email)).size).toBe(14);
    expect(new Set(saved.map((l) => l.password)).size).toBe(14);
    for (const learner of saved) {
      expect(learner.password.length).toBeGreaterThanOrEqual(24);
      expect(api.users.get(learner.userId!)).toMatchObject({
        email: learner.email,
        password: learner.password,
        email_verified: true,
      });
      expect(lines.join('\n')).not.toContain(learner.password);
    }
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
  });

  it('changes nothing on a second run, and only adds what a larger count asks for', async () => {
    const api = fakeWorkOs();
    await createStagingLearners(options(api));
    const before = fs.readFileSync(file, 'utf8');
    api.writes.length = 0;

    await createStagingLearners(options(api));
    expect(api.writes).toEqual([]);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);

    await createStagingLearners(options(api, { count: 16 }));
    expect(api.writes).toHaveLength(2);
    expect(readLearnersFile(file).slice(0, 14)).toEqual(JSON.parse(before).learners);
  });

  it('continues after a failed request without losing a password or showing the error body', async () => {
    const api = fakeWorkOs();
    await createStagingLearners(options(api, { count: 2 }));
    api.failOnce();
    const failure = await createStagingLearners(options(api)).catch((err: Error) => err);
    expect(failure).toBeInstanceOf(Error);
    for (const l of readLearnersFile(file)) expect((failure as Error).message).not.toContain(l.password);

    await createStagingLearners(options(api));
    for (const l of readLearnersFile(file)) {
      expect(api.users.get(l.userId!)?.password).toBe(l.password);
    }
    expect(api.users.size).toBe(15);
  });

  it('sets a new password when the file is gone, but only for an account it created', async () => {
    const api = fakeWorkOs();
    await createStagingLearners(options(api, { count: 1 }));
    fs.rmSync(file);
    await createStagingLearners(options(api, { count: 1 }));
    const [learner] = readLearnersFile(file);
    expect(api.users.get(learner.userId!)?.password).toBe(learner.password);
    expect(api.users.size).toBe(2);

    fs.rmSync(file);
    api.users.get(learner.userId!)!.metadata = {};
    api.writes.length = 0;
    await expect(createStagingLearners(options(api, { count: 1 }))).rejects.toThrow(/not created by this script/);
    expect(api.writes).toEqual([]);
  });

  it('refuses every environment that is not Staging before it writes anything', async () => {
    const other = fakeWorkOs({ isStaging: false });
    for (const bad of [
      options(fakeWorkOs(), { clientId: 'client_01MAGCV1PYTYEAZX7T16DW40MP' }),
      options(fakeWorkOs(), { apiKey: 'sk_live_not_a_real_key' }),
      // A sandbox key of another project passes the prefix check but cannot see the marker account.
      options(other),
    ]) {
      await expect(createStagingLearners(bad)).rejects.toThrow(/Staging/);
      await expect(deleteStagingLearners(bad)).rejects.toThrow(/Staging/);
    }
    expect(other.writes).toEqual([]);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('shows the plan in a dry run and writes nothing', async () => {
    const api = fakeWorkOs();
    await createStagingLearners(options(api, { dryRun: true }));
    expect(api.writes).toEqual([]);
    expect(fs.existsSync(file)).toBe(false);
    expect(lines.filter((l) => /would create/.test(l))).toHaveLength(14);
  });

  it('refuses to keep passwords inside a repository', async () => {
    const api = fakeWorkOs();
    fs.writeFileSync(path.join(dir, '.git'), 'gitdir: elsewhere');
    await expect(createStagingLearners(options(api))).rejects.toThrow(/repository/);
    expect(api.writes).toEqual([]);
  });

  it('deletes only the accounts it created, and has a dry run too', async () => {
    const api = fakeWorkOs();
    await createStagingLearners(options(api, { count: 3 }));
    const [first] = readLearnersFile(file);
    api.writes.length = 0;
    await deleteStagingLearners(options(api, { dryRun: true }));
    expect(api.writes).toEqual([]);

    api.users.get(first.userId!)!.metadata = {};
    await deleteStagingLearners(options(api));
    expect([...api.users.keys()].sort()).toEqual([STAGING_MARKER_USER_ID, first.userId!].sort());
    expect(readLearnersFile(file).map((l) => l.email)).toEqual([first.email]);
  });

  it('reads Learner ranges for the two runs', () => {
    expect(parseLearnerRange('1-7')).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(parseLearnerRange('8,10-11')).toEqual([8, 10, 11]);
    for (const bad of ['', '0-3', '7-1', 'a', '1,1']) expect(() => parseLearnerRange(bad)).toThrow();
  });
});
