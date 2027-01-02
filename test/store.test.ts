import { describe, expect, it } from 'vitest';
import { notNeeded, roomFor, storedLine } from '../src/store.ts';

const item = (name: string, count = 1, type = 1) => ({ name, type, count });

describe('notNeeded', () => {
  it('keeps the gear and the food', () => {
    const carried = ['stone_pickaxe', 'iron_axe', 'iron_helmet', 'red_bed', 'torch', 'bread', 'cobblestone', 'oak_log', 'stick', 'bedrock'];
    const left = notNeeded(carried.map((name) => item(name)), (name) => name === 'bread');
    expect(left.map((i) => i.name)).toEqual(['cobblestone', 'oak_log', 'stick', 'bedrock']);
  });
});

describe('roomFor', () => {
  it('adds the empty slots to the stacks that still take some', () => {
    const slots = [null, { type: 1, count: 60 }, { type: 2, count: 3 }, { type: 1, count: 64 }];
    expect(roomFor(slots, 1, 64)).toBe(64 + 4);
    expect(roomFor(slots.slice(1), 3, 64)).toBe(0);
    // things like a bucket of water don't stack
    expect(roomFor([null, { type: 5, count: 1 }], 5, 1)).toBe(1);
  });
});

describe('storedLine', () => {
  it('fits in a chat message however many kinds there are', () => {
    expect(storedLine([item('cobblestone', 64), item('dirt', 12)])).toBe('64 cobblestone and 12 dirt');
    const many = Array.from({ length: 30 }, (_, i) => item(`waxed_weathered_cut_copper_${i}`, 64));
    expect(storedLine(many)).toMatch(/_4 and 25 more kinds$/);
    expect(storedLine(many).length).toBeLessThan(200);
  });
});
