const INTROSPECT_STORAGE_PREFIXES = ['introspect:', 'introspect_'] as const;

function purgeStorage(storage: Storage | undefined): number {
  if (!storage) return 0;
  let removed = 0;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key) continue;
      if (INTROSPECT_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      storage.removeItem(key);
      removed += 1;
    }
  } catch {
    // Ignore storage access errors in private/restricted browser contexts
  }
  return removed;
}

/**
 * Purges browser access to all local Introspect drafts across localStorage and
 * sessionStorage so a subsequent person on the same device cannot inspect or
 * overwrite a signed-out learner's work.
 */
export function purgeBrowserDraftStorage(): number {
  if (typeof window === 'undefined') return 0;
  return purgeStorage(window.localStorage) + purgeStorage(window.sessionStorage);
}

/**
 * Ends the server session via origin-checked POST /sign-out and purges local
 * browser drafts before redirecting to the signed-out landing page (or WorkOS logout URL).
 */
export async function signOutAndPurgeDrafts(options?: {
  redirectTo?: string;
}): Promise<void> {
  purgeBrowserDraftStorage();

  let redirectTo = options?.redirectTo ?? '/';
  try {
    const res = await fetch('/sign-out', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
      },
    });
    if (res.ok) {
      const data = (await res.json().catch(() => null)) as { redirectTo?: string } | null;
      if (data?.redirectTo && typeof data.redirectTo === 'string') {
        redirectTo = data.redirectTo;
      }
    }
  } finally {
    // Purge again in case any debounced autosave fired while sign-out was in flight
    purgeBrowserDraftStorage();
    if (typeof window !== 'undefined') {
      window.location.assign(redirectTo);
    }
  }
}
