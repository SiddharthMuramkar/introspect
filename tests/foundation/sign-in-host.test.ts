import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET as signInGet } from '@/app/(auth)/sign-in/google/route';
import { resetAllTestAdapters, setWorkOsTestAdapter } from '@/lib/testing/adapters';

const signIn = (host: string, path: string) =>
  signInGet(new Request(`https://${host}${path}`, { headers: { host } }));

describe('/sign-in/google host', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetAllTestAdapters();
  });

  it('starts sign-in on APP_ORIGIN, where the callback can read the verifier cookie', async () => {
    vi.stubEnv('APP_ORIGIN', 'https://app.example');
    const res = await signIn('www.other.example', '/sign-in/google?returnTo=%2Fmocks');
    expect(res.status).toBe(307);
    const location = new URL(res.headers.get('location')!);
    expect(`${location.origin}${location.pathname}`).toBe('https://app.example/sign-in/google');
    expect(location.searchParams.get('returnTo')).toBe('/mocks');
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it.each(['//evil.example/x', 'https://evil.example/x', '/\\evil.example'])(
    'does not forward the unsafe returnTo %s',
    async (returnTo) => {
      vi.stubEnv('APP_ORIGIN', 'https://app.example');
      const res = await signIn(
        'www.other.example',
        `/sign-in/google?returnTo=${encodeURIComponent(returnTo)}`
      );
      const location = new URL(res.headers.get('location')!);
      expect(location.origin).toBe('https://app.example');
      expect(location.searchParams.get('returnTo')).toBe('/course');
    }
  );

  it('goes straight to WorkOS on APP_ORIGIN, so it cannot loop', async () => {
    vi.stubEnv('APP_ORIGIN', 'https://app.example');
    setWorkOsTestAdapter({ getSignInUrl: async () => 'https://workos.example/authorize' });
    const res = await signIn('app.example', '/sign-in/google');
    // The provider=GoogleOAuth parameter is checked against real AuthKit in auth-flows.test.ts.
    expect(res.headers.get('location')).toBe('https://workos.example/authorize');
  });
});
