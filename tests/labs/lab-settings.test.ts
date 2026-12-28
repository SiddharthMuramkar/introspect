import { describe, expect, it } from 'vitest';
import { listOrders, listPieceOrders, moveItem, placeParts } from '@/lib/labs/shared/orders';
import {
  cleanSettings,
  fillNumbers,
  findRow,
  publicControls,
  readNumberEntry,
  sameSettings,
  settingsForValues,
  settingsToValues,
  startSettings,
  type LabCondition,
  type LabControl,
  type NumberControl,
} from '@/lib/labs/shared/settings';

const LIMIT: NumberControl = {
  type: 'number',
  id: 'limit',
  label: 'Limit',
  min: 1,
  max: 50,
  start: 3,
  error: 'Enter a whole number from 1 to 50.',
  ranges: [
    { id: 'low', from: 1, to: 8 },
    { id: 'high', from: 9, to: 50 },
  ],
};
const CONTROLS: LabControl[] = [
  LIMIT,
  {
    type: 'ticks',
    id: 'fields',
    label: 'Fields',
    ticks: [
      { id: 'size', label: 'Size', start: true },
      { id: 'photos', label: 'Photos', start: false },
    ],
  },
];

describe('Lab settings', () => {
  it('reads only whole numbers inside the limits', () => {
    expect(['1', '50', ' 7 '].map((e) => readNumberEntry(LIMIT, e))).toEqual([1, 50, 7]);
    for (const entry of ['', '0', '51', '2.5', '-3', '1e1', 'ten', 5]) {
      expect(readNumberEntry(LIMIT, entry), String(entry)).toBeNull();
    }
  });

  it('keeps a wrong entry as typed and drops ids it does not know', () => {
    const cleaned = cleanSettings(CONTROLS, {
      limit: '2.5',
      fields: { photos: true, unknown: true },
      other: 'x',
    });
    expect(cleaned).toEqual({ limit: '2.5', fields: { size: true, photos: true } });
    expect(settingsToValues(CONTROLS, cleaned)).toBeNull();
    expect(cleanSettings(CONTROLS, null)).toEqual(startSettings(CONTROLS));
  });

  it('turns settings into values and back', () => {
    const values = { limit: 'high', size: 'false', photos: 'true' };
    expect(settingsToValues(CONTROLS, settingsForValues(CONTROLS, values))).toEqual(values);
  });

  it('finds a row by a list of values or a list of blocks', () => {
    const rows: Array<{ id: string; when: LabCondition }> = [
      { id: 'a', when: { limit: 'low' } },
      { id: 'b', when: [{ limit: 'high', size: true }, { limit: 'high', photos: [true] }] },
      { id: 'c', when: { limit: ['high'], size: false, photos: false } },
    ];
    expect(findRow(rows, { limit: 'high', size: 'false', photos: 'true' }).id).toBe('b');
    expect(findRow(rows, { limit: 'high', size: 'false', photos: 'false' }).id).toBe('c');
    expect(() => findRow(rows.slice(1), { limit: 'low' })).toThrow(/No row/);
  });

  it('fills the number and what is left of a total', () => {
    expect(fillNumbers('{limit} done, {8 - limit} missing, {other}', { limit: 3 })).toBe(
      '3 done, 5 missing, {other}'
    );
  });

  it('compares settings without the order of keys', () => {
    const start = startSettings(CONTROLS);
    expect(sameSettings(CONTROLS, start, { fields: { photos: false, size: true }, limit: '3 ' })).toBe(
      true
    );
    expect(sameSettings(CONTROLS, start, { ...start, limit: '4' })).toBe(false);
  });

  it('keeps the ranges out of the browser, because they show where the result changes', () => {
    expect(JSON.stringify(publicControls(CONTROLS))).not.toContain('high');
  });
});

describe('Orders', () => {
  it('lists every order of pieces and parts', () => {
    expect(listPieceOrders(['a', 'b', 'c'])).toHaveLength(15);
    expect(listOrders(['a', 'b', 'c'])).toHaveLength(6);
  });

  it('moves an item and stops at the ends', () => {
    expect(moveItem(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(moveItem(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c']);
  });

  it('keeps fixed parts in their place', () => {
    const parts = [{ id: 'first', fixed: true }, { id: 'x' }, { id: 'y' }, { id: 'last', fixed: true }];
    expect(placeParts(parts, ['y', 'x']).map((p) => p.id)).toEqual(['first', 'y', 'x', 'last']);
  });
});
