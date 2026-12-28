import { describe, expect, it } from 'vitest';
import {
  ensureBrowserDraftScopeForLearner,
  readLocalSurfaceDraft,
  writeLocalSurfaceDraft,
} from '@/lib/a2ui/draft-sync';
import {
  makeDebriefComposerDraftKey,
  makeLessonComposerDraftKey,
  readComposerDraft,
  writeComposerDraft,
} from '@/lib/tutor/composer-storage';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

const LESSON = 'topic-1-1-lesson-1';

describe('#158 text a guest typed for the Tutor', () => {
  it('follows the guest into the account they sign up for or sign in to', () => {
    const storage = new MemoryStorage();
    ensureBrowserDraftScopeForLearner('guest_1', storage, { isGuest: true });
    writeComposerDraft(makeLessonComposerDraftKey('guest_1', LESSON), 'And what about hooks?', storage);

    ensureBrowserDraftScopeForLearner('learner_1', storage, { isGuest: false });
    expect(readComposerDraft(makeLessonComposerDraftKey('learner_1', LESSON), storage)).toBe(
      'And what about hooks?'
    );
    expect(readComposerDraft(makeLessonComposerDraftKey('guest_1', LESSON), storage)).toBeNull();

    // The account is no guest: whoever signs in next on this browser gets nothing of it
    ensureBrowserDraftScopeForLearner('learner_2', storage, { isGuest: false });
    expect(readComposerDraft(makeLessonComposerDraftKey('learner_2', LESSON), storage)).toBeNull();
  });

  it('is the only thing that follows', () => {
    const storage = new MemoryStorage();
    ensureBrowserDraftScopeForLearner('guest_1', storage, { isGuest: true });
    writeComposerDraft(makeDebriefComposerDraftKey('guest_1', 'att_1'), 'x', storage);
    writeLocalSurfaceDraft(
      {
        learnerId: 'guest_1',
        sessionId: 's',
        surfaceId: 'w',
        baseRevision: 1,
        baseState: {},
        patch: { a: 1 },
        dirty: true,
        updatedAt: '2026-12-28T00:00:00Z',
      },
      storage
    );
    ensureBrowserDraftScopeForLearner('learner_1', storage);
    expect(storage.length).toBe(1);
    expect(readLocalSurfaceDraft('learner_1', 's', 'w', storage)).toBeNull();
  });

  it('does not follow from a guest to another guest', () => {
    const storage = new MemoryStorage();
    ensureBrowserDraftScopeForLearner('guest_1', storage, { isGuest: true });
    writeComposerDraft(makeLessonComposerDraftKey('guest_1', LESSON), 'mine', storage);
    ensureBrowserDraftScopeForLearner('guest_2', storage, { isGuest: true });
    expect(readComposerDraft(makeLessonComposerDraftKey('guest_2', LESSON), storage)).toBeNull();
  });
});
