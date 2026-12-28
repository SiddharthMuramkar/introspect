const INTROSPECT_STORAGE_PREFIXES = ['introspect:', 'introspect_'] as const;

let browserDraftStorageLocked = false;

/**
 * True from the moment a learner initiates Sign out until the sign-out request
 * fails or the page unloads. Prevents in-flight draft saves (or their 401
 * recovery callbacks) from re-creating `introspect:*` keys in localStorage or
 * sessionStorage after sign-out begins or after `purgeBrowserDraftStorage()`.
 */
export function isBrowserDraftStorageLocked(): boolean {
  return browserDraftStorageLocked;
}

export function resetBrowserDraftStorageLockForTests(): void {
  browserDraftStorageLocked = false;
}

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

function extractSignOutErrorMessage(body: unknown, fallback: string, status?: number): string {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const rec = body as { message?: unknown; error?: unknown };
    if (typeof rec.message === 'string' && rec.message.trim().length > 0) {
      return rec.message.trim();
    }
    if (typeof rec.error === 'string' && rec.error.trim().length > 0) {
      return rec.error.trim();
    }
    if (rec.error && typeof rec.error === 'object' && !Array.isArray(rec.error)) {
      const nestedMsg = (rec.error as { message?: unknown }).message;
      if (typeof nestedMsg === 'string' && nestedMsg.trim().length > 0) {
        return nestedMsg.trim();
      }
    }
  }
  if (status === 429) {
    return 'Too many requests right now. Wait a moment and try again.';
  }
  return fallback;
}

/**
 * Ends the server session via origin-checked POST /sign-out.
 * Only purges local browser drafts and redirects after the server confirms sign-out,
 * preventing active sessions from being stranded while discarding unsaved local work.
 */
export async function signOutAndPurgeDrafts(options?: {
  redirectTo?: string;
}): Promise<{ ok: boolean; error?: string }> {
  let redirectTo = options?.redirectTo ?? '/';
  browserDraftStorageLocked = true;
  let res: Response;
  try {
    res = await fetch('/sign-out', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
      },
    });
  } catch {
    browserDraftStorageLocked = false;
    return {
      ok: false,
      error: 'Could not sign out. Check your connection and try again.',
    };
  }

  const data = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) {
    browserDraftStorageLocked = false;
    return {
      ok: false,
      error: extractSignOutErrorMessage(
        data,
        'Could not sign out. Please try again.',
        res.status
      ),
    };
  }

  if (
    data &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    typeof (data as { redirectTo?: unknown }).redirectTo === 'string' &&
    (data as { redirectTo: string }).redirectTo.length > 0
  ) {
    redirectTo = (data as { redirectTo: string }).redirectTo;
  }

  purgeBrowserDraftStorage();
  if (typeof window !== 'undefined') {
    window.location.assign(redirectTo);
  }
  return { ok: true };
}
