'use client';

import { useEffect } from 'react';
import {
  INTROSPECT_TZ_COOKIE,
  INTROSPECT_TZ_MAX_AGE_SECONDS,
} from '@/lib/recall/calendar';

function readCookieValue(name: string): string | null {
  if (typeof document === 'undefined' || !document.cookie) return null;
  for (const pair of document.cookie.split(';')) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) continue;
    if (pair.slice(0, eqIdx).trim() === name) {
      return pair.slice(eqIdx + 1).trim();
    }
  }
  return null;
}

export function TimezoneCookieSync() {
  useEffect(() => {
    let tz: string | null = null;
    try {
      const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (typeof resolved === 'string' && resolved.trim()) {
        tz = resolved.trim();
      }
    } catch {
      tz = null;
    }
    if (!tz) {
      tz = String(new Date().getTimezoneOffset());
    }
    const encoded = encodeURIComponent(tz);
    if (readCookieValue(INTROSPECT_TZ_COOKIE) === encoded) return;
    document.cookie = `${INTROSPECT_TZ_COOKIE}=${encoded}; Path=/; Max-Age=${INTROSPECT_TZ_MAX_AGE_SECONDS}; SameSite=Lax`;
  }, []);

  return null;
}
