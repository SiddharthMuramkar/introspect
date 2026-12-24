import 'server-only';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { canonicalUrl } from '@/lib/auth/request-context';
import { getCurrentLearner } from '@/lib/auth/session';

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

/** Sign-in cookies are host-only, so these pages only render on APP_ORIGIN. */
export async function requireCanonicalHost(path: string): Promise<void> {
  const target = canonicalUrl(await headers(), path);
  if (target) redirect(target);
}

export async function redirectIfSignedIn(returnTo: string): Promise<void> {
  // A failed lookup shows the form rather than an error page.
  const learner = await getCurrentLearner().catch(() => null);
  if (learner) redirect(returnTo);
}
