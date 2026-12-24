import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET as signInGet } from '@/app/sign-in/route';
import { resetAllTestAdapters, setWorkOsTestAdapter } from '@/lib/testing/adapters';

const signIn = (host: string, path: string) =>
  signInGet(new Request(`https://${host}${path}`, { headers: { host } }));

describe('/sign-in host', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetAllTestAdapters();
  });

  it('starts sign-in on APP_ORIGIN, where the callback can read the verifier cookie', async () => {
    vi.stubEnv('APP_ORIGIN', 'https://app.example');
    const res = await signIn('www.other.example', '/sign-in?mode=sign-up&returnTo=%2Fmocks');
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe(
      'https://app.example/sign-in?mode=sign-up&returnTo=%2Fmocks'
    );
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('does not forward an unsafe returnTo', async () => {
    vi.stubEnv('APP_ORIGIN', 'https://app.example');
    const res = await signIn('www.other.example', '/sign-in?returnTo=//evil.example/x');
    expect(res.headers.get('location')).toBe('https://app.example/sign-in?mode=sign-in&returnTo=%2F');
  });

  it('goes straight to WorkOS on APP_ORIGIN, so it cannot loop', async () => {
    vi.stubEnv('APP_ORIGIN', 'https://app.example');
    setWorkOsTestAdapter({ getSignInUrl: async () => 'https://workos.example/authorize' });
    const res = await signIn('app.example', '/sign-in');
    expect(res.headers.get('location')).toBe('https://workos.example/authorize');
  });
});
