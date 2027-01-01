'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { APPEARANCE_STORAGE_KEY } from '@/lib/brand';

export type AppearancePreference = 'system' | 'light' | 'dark';

const OPTIONS: ReadonlyArray<{ value: AppearancePreference; label: string }> = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

function parseAppearance(raw: string | null | undefined): AppearancePreference {
  if (raw === 'light' || raw === 'dark') return raw;
  return 'system';
}

function readStoredAppearance(): AppearancePreference {
  try {
    return parseAppearance(window.localStorage.getItem(APPEARANCE_STORAGE_KEY));
  } catch {
    return 'system';
  }
}

function applyColorSchemeMeta(preference: AppearancePreference): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (root?.dataset) {
    if (preference === 'system') {
      delete root.dataset.appearance;
    } else {
      root.dataset.appearance = preference;
    }
  }
  if (typeof document.querySelector !== 'function') return;
  let meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (!meta) {
    if (!document.head || typeof document.createElement !== 'function') return;
    meta = document.createElement('meta');
    meta.name = 'color-scheme';
    document.head.appendChild(meta);
  }
  meta.content = preference === 'system' ? 'light dark' : preference;
}

function persistAppearance(preference: AppearancePreference): void {
  try {
    if (preference === 'system') {
      window.localStorage.removeItem(APPEARANCE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(APPEARANCE_STORAGE_KEY, preference);
    }
  } catch {
    // Theme override is still applied in memory even when storage is blocked.
  }
}

export function AppearanceControl() {
  const [preference, setPreference] = useState<AppearancePreference>('system');
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    const stored = readStoredAppearance();
    setPreference(stored);
    applyColorSchemeMeta(stored);

    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== APPEARANCE_STORAGE_KEY) return;
      const next =
        event.key === null ? readStoredAppearance() : parseAppearance(event.newValue);
      setPreference(next);
      applyColorSchemeMeta(next);
    };

    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    window.addEventListener('storage', onStorage);
    return () => {
      if (typeof window.removeEventListener === 'function') {
        window.removeEventListener('storage', onStorage);
      }
    };
  }, []);

  const selectPreference = (next: AppearancePreference) => {
    setPreference(next);
    applyColorSchemeMeta(next);
    persistAppearance(next);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % OPTIONS.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + OPTIONS.length) % OPTIONS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = OPTIONS.length - 1;
    }

    if (nextIndex === null) return;
    event.preventDefault();
    const target = OPTIONS[nextIndex];
    selectPreference(target.value);
    buttonRefs.current[nextIndex]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label="Appearance"
      data-testid="appearance-control"
      className="grid grid-cols-3 gap-0.5 rounded-lg border border-line bg-raised p-0.5"
    >
      {OPTIONS.map((option, index) => {
        const selected = preference === option.value;
        return (
          <button
            key={option.value}
            ref={(el) => {
              buttonRefs.current[index] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => selectPreference(option.value)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={`inline-flex min-h-8 items-center justify-center rounded-md px-2 text-note transition-colors ${
              selected
                ? 'bg-surface font-semibold text-ink shadow-xs'
                : 'font-medium text-ink-muted hover:text-ink'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
