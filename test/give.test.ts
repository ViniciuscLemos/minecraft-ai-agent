import { describe, expect, it } from 'vitest';
import { giveLine, pickToGive } from '../src/give.ts';

const items = [
  { name: 'oak_log', type: 1, count: 12 },
  { name: 'birch_log', type: 2, count: 3 },
  { name: 'oak_log', type: 1, count: 4 },
  { name: 'cobblestone', type: 3, count: 20 },
  { name: 'stick', type: 4, count: 2 },
];

describe('pickToGive', () => {
  it('takes the exact name, adding up the stacks', () => {
    expect(pickToGive(items, 'oak_log', 14)).toEqual({ ok: true, stacks: [{ name: 'oak_log', type: 1, count: 14 }], total: 14 });
    expect(pickToGive(items, 'stick')).toMatchObject({ total: 2 });
  });

  it('understands the way people say it', () => {
    // "logs" is every kind of log, biggest pile first
    expect(pickToGive(items, 'logs', 18)).toEqual({
      ok: true,
      stacks: [
        { name: 'oak_log', type: 1, count: 16 },
        { name: 'birch_log', type: 2, count: 2 },
      ],
      total: 18,
    });
    expect(pickToGive(items, 'cobble', 5)).toMatchObject({ stacks: [{ name: 'cobblestone', count: 5 }] });
    expect(pickToGive(items, 'sticks')).toMatchObject({ stacks: [{ name: 'stick', count: 2 }] });
    expect(pickToGive(items, 'Birch Log')).toMatchObject({ stacks: [{ name: 'birch_log', count: 3 }] });
  });

  it('gives what it has when it has less than asked', () => {
    expect(pickToGive(items, 'stick', 10)).toMatchObject({ ok: true, total: 2 });
  });

  it('says what it has when it has none', () => {
    expect(pickToGive(items, 'diamond')).toEqual({
      ok: false,
      error: "I don't have any diamond. I have: oak_log, birch_log, cobblestone, stick",
    });
    expect(pickToGive([], 'dirt')).toEqual({ ok: false, error: "I don't have any dirt, my inventory is empty." });
  });
});

describe('giveLine', () => {
  it('lists what went', () => {
    expect(giveLine([{ name: 'stick', count: 2 }])).toBe('2 stick');
    expect(giveLine([{ name: 'oak_log', count: 16 }, { name: 'birch_log', count: 2 }])).toBe('16 oak_log and 2 birch_log');
  });
});
