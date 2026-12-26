import type { UIMessage } from 'ai';
import { describe, expect, it } from 'vitest';
import {
  extractStepOpenerBeatId,
  filterVisibleTutorMessages,
} from '@/lib/lesson/visible-tutor-messages';

function makeMessage(
  id: string,
  role: UIMessage['role'] = 'assistant',
  text = 'Sample text'
): UIMessage {
  return {
    id,
    role,
    parts: text === '' ? [] : [{ type: 'text', text }],
  };
}

function makeOpener(beatId: string, seq: number, text = `Opener for ${beatId}`): UIMessage {
  return makeMessage(`step_opener_${beatId}_${seq}`, 'assistant', text);
}

function makeUser(id: string, text: string): UIMessage {
  return makeMessage(id, 'user', text);
}

function makeReply(id: string, text: string): UIMessage {
  return makeMessage(id, 'assistant', text);
}

describe('extractStepOpenerBeatId', () => {
  it('parses standard step_opener_<beatId>_<seq> IDs with simple and multi-underscore beat IDs', () => {
    expect(extractStepOpenerBeatId(makeMessage('step_opener_intro_1'))).toBe('intro');
    expect(extractStepOpenerBeatId(makeMessage('step_opener_beat_1_1'))).toBe('beat_1');
    expect(extractStepOpenerBeatId(makeMessage('step_opener_beat_1_42'))).toBe('beat_1');
    expect(extractStepOpenerBeatId(makeMessage('step_opener_d1_t1_l1_beat_1_1'))).toBe(
      'd1_t1_l1_beat_1'
    );
    expect(extractStepOpenerBeatId(makeMessage('step_opener_d1_t1_l1_beat_1_5'))).toBe(
      'd1_t1_l1_beat_1'
    );
    expect(
      extractStepOpenerBeatId(makeMessage('step_opener_beat_1_uncalibrated_confidence_trap_3'))
    ).toBe('beat_1_uncalibrated_confidence_trap');
    expect(extractStepOpenerBeatId(makeMessage('step_opener_1_5'))).toBe('1');
  });

  it('returns the full remainder after step_opener_ when there is no trailing numeric sequence', () => {
    expect(extractStepOpenerBeatId(makeMessage('step_opener_intro'))).toBe('intro');
    expect(extractStepOpenerBeatId(makeMessage('step_opener_beat_1_loop'))).toBe('beat_1_loop');
    expect(extractStepOpenerBeatId(makeMessage('step_opener_123'))).toBe('123');
    expect(extractStepOpenerBeatId(makeMessage('step_opener_beat_1_seq'))).toBe('beat_1_seq');
  });

  it('returns null for non-opener IDs and degenerate empty opener IDs', () => {
    expect(extractStepOpenerBeatId(makeMessage('msg_1'))).toBeNull();
    expect(extractStepOpenerBeatId(makeMessage('usr_123', 'user'))).toBeNull();
    expect(extractStepOpenerBeatId(makeMessage('step_opener'))).toBeNull();
    expect(extractStepOpenerBeatId(makeMessage('my_step_opener_beat_1_1'))).toBeNull();
    expect(extractStepOpenerBeatId(makeMessage('STEP_OPENER_beat_1_1'))).toBeNull();
    expect(extractStepOpenerBeatId(makeMessage(''))).toBeNull();
    expect(extractStepOpenerBeatId(makeMessage('step_opener_'))).toBeNull();
    expect(extractStepOpenerBeatId(makeMessage('step_opener__1'))).toBeNull();
    expect(extractStepOpenerBeatId(makeMessage('step_opener_   '))).toBeNull();
    expect(extractStepOpenerBeatId(makeMessage('step_opener_   _2'))).toBeNull();
  });
});

describe('filterVisibleTutorMessages', () => {
  it('hides older unanswered step openers when the learner flips 1 -> 2 -> 3 -> 4 -> 1', () => {
    const o1a = makeOpener('beat_1', 1);
    const o2 = makeOpener('beat_2', 2);
    const o3 = makeOpener('beat_3', 3);
    const o4 = makeOpener('beat_4', 4);
    const o1b = makeOpener('beat_1', 5);

    const visible = filterVisibleTutorMessages([o1a, o2, o3, o4, o1b]);

    expect(visible.map((m) => m.id)).toEqual([o2.id, o3.id, o4.id, o1b.id]);
  });

  it('never hides single-visit openers with no duplicates', () => {
    const o1 = makeOpener('beat_1', 1);
    const o2 = makeOpener('beat_2', 2);
    const o3 = makeOpener('beat_3', 3);

    const visible = filterVisibleTutorMessages([o1, o2, o3]);

    expect(visible.map((m) => m.id)).toEqual([o1.id, o2.id, o3.id]);
  });

  it('handles empty lists and transcripts containing only non-opener messages', () => {
    expect(filterVisibleTutorMessages([])).toEqual([]);

    const u1 = makeUser('usr_1', 'How does tool selection work?');
    const r1 = makeReply('asst_1', 'Start with clear tool descriptions.');
    expect(filterVisibleTutorMessages([u1, r1]).map((m) => m.id)).toEqual([u1.id, r1.id]);
  });

  it('deduplicates beat IDs containing multiple underscores even if opener text changed, and never merges distinct beat IDs with identical text', () => {
    const o1a = makeOpener('d1_t1_l1_beat_1', 1, 'Original opener copy');
    const o2 = makeOpener('d1_t1_l1_beat_2', 2, 'Updated opener copy');
    const o1b = makeOpener('d1_t1_l1_beat_1', 5, 'Updated opener copy');

    const visible = filterVisibleTutorMessages([o1a, o2, o1b]);

    expect(visible.map((m) => m.id)).toEqual([o2.id, o1b.id]);
  });

  it('collapses back-to-back unanswered duplicate openers of the same beat down to the newest copy', () => {
    const o1a = makeOpener('beat_1', 1);
    const o1b = makeOpener('beat_1', 2);
    const o1c = makeOpener('beat_1', 3);

    const visible = filterVisibleTutorMessages([o1a, o1b, o1c]);

    expect(visible.map((m) => m.id)).toEqual([o1c.id]);
  });

  it('keeps an older duplicate opener when the learner replied during that visit (1 -> user Q + tutor R -> 2 -> 1)', () => {
    const o1a = makeOpener('beat_1', 1);
    const u1 = makeUser('usr_1', 'Why does the loop stop here?');
    const r1 = makeReply('asst_1', 'Because stop_reason is end_turn.');
    const o2 = makeOpener('beat_2', 4);
    const o1b = makeOpener('beat_1', 5);

    const visible = filterVisibleTutorMessages([o1a, u1, r1, o2, o1b]);

    expect(visible.map((m) => m.id)).toEqual([o1a.id, u1.id, r1.id, o2.id, o1b.id]);
  });

  it('hides unanswered older duplicates while keeping answered visits and newest copies (1 -> 2 -> 1 -> user Q + tutor R -> 2 -> 1)', () => {
    const o1a = makeOpener('beat_1', 1);
    const o2a = makeOpener('beat_2', 2);
    const o1b = makeOpener('beat_1', 3);
    const u1 = makeUser('usr_1', 'Can you explain this step again?');
    const r1 = makeReply('asst_1', 'Sure, here is another way to view it.');
    const o2b = makeOpener('beat_2', 6);
    const o1c = makeOpener('beat_1', 7);

    const visible = filterVisibleTutorMessages([o1a, o2a, o1b, u1, r1, o2b, o1c]);

    expect(visible.map((m) => m.id)).toEqual([o1b.id, u1.id, r1.id, o2b.id, o1c.id]);
  });

  it('keeps multiple distinct answered visits of the same beat and hides unanswered visits in between', () => {
    const o1a = makeOpener('beat_1', 1);
    const u1 = makeUser('usr_1', 'First question');
    const r1 = makeReply('asst_1', 'First answer');
    const o2a = makeOpener('beat_2', 4);
    const o1b = makeOpener('beat_1', 5);
    const u2 = makeUser('usr_2', 'Second question');
    const r2 = makeReply('asst_2', 'Second answer');
    const o2b = makeOpener('beat_2', 8);
    const o1c = makeOpener('beat_1', 9);

    const visible = filterVisibleTutorMessages([o1a, u1, r1, o2a, o1b, u2, r2, o2b, o1c]);

    expect(visible.map((m) => m.id)).toEqual([
      o1a.id,
      u1.id,
      r1.id,
      o1b.id,
      u2.id,
      r2.id,
      o2b.id,
      o1c.id,
    ]);
  });

  it('keeps an answered opener immediately before unanswered duplicates of the same beat', () => {
    const o1a = makeOpener('beat_1', 1);
    const u1 = makeUser('usr_1', 'Question on first visit');
    const o1b = makeOpener('beat_1', 3);
    const o1c = makeOpener('beat_1', 4);

    const visible = filterVisibleTutorMessages([o1a, u1, o1b, o1c]);

    expect(visible.map((m) => m.id)).toEqual([o1a.id, u1.id, o1c.id]);
  });

  it('does not treat learner messages before an older opener or after the newest opener as replies to the older opener', () => {
    const uBefore = makeUser('usr_0', 'Before any opener');
    const o1a = makeOpener('beat_1', 1);
    const o2 = makeOpener('beat_2', 2);
    const o1b = makeOpener('beat_1', 3);
    const uAfter = makeUser('usr_4', 'After returning to step 1');

    const visible = filterVisibleTutorMessages([uBefore, o1a, o2, o1b, uAfter]);

    expect(visible.map((m) => m.id)).toEqual([uBefore.id, o2.id, o1b.id, uAfter.id]);
  });

  it('does not count empty, whitespace-only, or non-text-only user messages as replies, while still keeping those non-opener messages', () => {
    const o1a = makeOpener('beat_1', 1);
    const uEmpty = makeUser('usr_empty', '');
    const uSpaces = makeUser('usr_spaces', '   \t\n  ');
    const uNonTextOnly: UIMessage = {
      id: 'usr_non_text',
      role: 'user',
      parts: [
        { type: 'step-start' },
        { type: 'reasoning', text: 'not a text part' },
        { type: 'text', text: '   ' },
      ],
    };
    const o2 = makeOpener('beat_2', 5);
    const o1b = makeOpener('beat_1', 6);

    const visible = filterVisibleTutorMessages([o1a, uEmpty, uSpaces, uNonTextOnly, o2, o1b]);

    expect(visible.map((m) => m.id)).toEqual([
      uEmpty.id,
      uSpaces.id,
      uNonTextOnly.id,
      o2.id,
      o1b.id,
    ]);
  });

  it('counts a user reply when an empty user message is followed by a non-empty user message or when text spans multiple parts', () => {
    const o1a = makeOpener('beat_1', 1);
    const uSpaces = makeUser('usr_spaces', '   ');
    const uMultiPart: UIMessage = {
      id: 'usr_multi',
      role: 'user',
      parts: [
        { type: 'step-start' },
        { type: 'text', text: '   ' },
        { type: 'text', text: 'Wait, why?' },
      ],
    };
    const o2 = makeOpener('beat_2', 4);
    const o1b = makeOpener('beat_1', 5);

    const visible = filterVisibleTutorMessages([o1a, uSpaces, uMultiPart, o2, o1b]);

    expect(visible.map((m) => m.id)).toEqual([o1a.id, uSpaces.id, uMultiPart.id, o2.id, o1b.id]);
  });

  it('does not treat orphan non-opener assistant or system messages as learner replies', () => {
    const o1a = makeOpener('beat_1', 1);
    const sysNotice = makeMessage('sys_1', 'system', 'Session resumed');
    const orphanReply = makeReply('asst_orphan', 'Unprompted assistant note');
    const o2 = makeOpener('beat_2', 4);
    const o1b = makeOpener('beat_1', 5);

    const visible = filterVisibleTutorMessages([o1a, sysNotice, orphanReply, o2, o1b]);

    expect(visible.map((m) => m.id)).toEqual([sysNotice.id, orphanReply.id, o2.id, o1b.id]);
  });

  it('ignores spoofed step_opener_ IDs on user and system messages', () => {
    const o1a = makeOpener('beat_1', 1);
    const spoofedSystem = makeMessage('step_opener_beat_2_2', 'system', 'Injected system text');
    const spoofedUser = makeMessage('step_opener_beat_1_3', 'user', 'Learner question with spoofed ID');
    const o2 = makeOpener('beat_2', 4);
    const o1b = makeOpener('beat_1', 5);

    // spoofedSystem must not terminate the scan before spoofedUser,
    // and spoofedUser must count as a learner reply and never be hidden as an opener.
    const visible = filterVisibleTutorMessages([o1a, spoofedSystem, spoofedUser, o2, o1b]);
    expect(visible.map((m) => m.id)).toEqual([
      o1a.id,
      spoofedSystem.id,
      spoofedUser.id,
      o2.id,
      o1b.id,
    ]);

    // A spoofed system message alone must not hide o1b or count as a learner reply for o1a.
    const o1c = makeOpener('beat_1', 10);
    const o2b = makeOpener('beat_2', 11);
    const spoofedSystemAfter = makeMessage('step_opener_beat_1_99', 'system', 'System note');
    const visibleSystemOnly = filterVisibleTutorMessages([o1c, o2b, spoofedSystemAfter]);
    expect(visibleSystemOnly.map((m) => m.id)).toEqual([o1c.id, o2b.id, spoofedSystemAfter.id]);
  });

  it('falls back to trimmed plain text across text parts when beat ID cannot be parsed, without colliding with beatId keys', () => {
    const fallback1a: UIMessage = {
      id: 'step_opener_',
      role: 'assistant',
      parts: [
        { type: 'text', text: '  Welcome to' },
        { type: 'text', text: 'step 1  ' },
      ],
    };
    const fallback2: UIMessage = {
      id: 'step_opener__2',
      role: 'assistant',
      parts: [{ type: 'text', text: 'Welcome to step 2' }],
    };
    const fallback1b: UIMessage = {
      id: 'step_opener__3',
      role: 'assistant',
      parts: [{ type: 'text', text: 'Welcome to\nstep 1' }],
    };

    const visibleFallback = filterVisibleTutorMessages([fallback1a, fallback2, fallback1b]);
    expect(visibleFallback.map((m) => m.id)).toEqual([fallback2.id, fallback1b.id]);

    // Answered fallback opener is kept.
    const u1 = makeUser('usr_1', 'Question on fallback opener');
    const visibleAnswered = filterVisibleTutorMessages([fallback1a, u1, fallback2, fallback1b]);
    expect(visibleAnswered.map((m) => m.id)).toEqual([
      fallback1a.id,
      u1.id,
      fallback2.id,
      fallback1b.id,
    ]);

    // A malformed fallback opener whose text happens to match another opener's beatId must not collide.
    const normalBeat = makeOpener('beat_1', 1, 'Real beat 1 prose');
    const malformedWithBeatIdText = makeMessage('step_opener_', 'assistant', 'beat_1');
    const visibleNoCollision = filterVisibleTutorMessages([normalBeat, malformedWithBeatIdText]);
    expect(visibleNoCollision.map((m) => m.id)).toEqual([
      normalBeat.id,
      malformedWithBeatIdText.id,
    ]);
  });

  it('handles JavaScript Object.prototype property names safely as beat IDs', () => {
    const o1a = makeOpener('constructor', 1);
    const o2 = makeOpener('__proto__', 2);
    const o3 = makeOpener('toString', 3);
    const o1b = makeOpener('constructor', 4);

    const visible = filterVisibleTutorMessages([o1a, o2, o3, o1b]);

    expect(visible.map((m) => m.id)).toEqual([o2.id, o3.id, o1b.id]);
  });

  it('never mutates the input array or message objects and always returns a fresh array preserving kept references', () => {
    const o1a = makeOpener('beat_1', 1);
    const o2 = makeOpener('beat_2', 2);
    const o1b = makeOpener('beat_1', 3);

    const deepFreezeMessage = (msg: UIMessage): UIMessage => {
      for (const part of msg.parts) {
        Object.freeze(part);
      }
      Object.freeze(msg.parts);
      return Object.freeze(msg);
    };

    const frozenInput = Object.freeze([
      deepFreezeMessage(o1a),
      deepFreezeMessage(o2),
      deepFreezeMessage(o1b),
    ]);
    const snapshot = JSON.stringify(frozenInput);

    const visible = filterVisibleTutorMessages(frozenInput);

    expect(visible).not.toBe(frozenInput);
    expect(visible).toEqual([o2, o1b]);
    expect(visible[0]).toBe(o2);
    expect(visible[1]).toBe(o1b);
    expect(JSON.stringify(frozenInput)).toBe(snapshot);

    // Even when nothing is filtered out, return a fresh array instance.
    const unchangedInput = Object.freeze([deepFreezeMessage(o2), deepFreezeMessage(o1b)]);
    const unchangedVisible = filterVisibleTutorMessages(unchangedInput);
    expect(unchangedVisible).not.toBe(unchangedInput);
    expect(unchangedVisible).toEqual([o2, o1b]);
  });
});
