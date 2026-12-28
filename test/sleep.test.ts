import { describe, expect, it } from 'vitest';
import { bedProblem, isBed, isNight, tooEarlyLine } from '../src/sleep.ts';

describe('isNight', () => {
  it('follows the hours when a bed works', () => {
    expect([0, 6000, 12_540, 23_459].map(isNight)).toEqual([false, false, false, false]);
    expect([12_541, 18_000, 23_458].map(isNight)).toEqual([true, true, true]);
  });
});

describe('isBed', () => {
  it('takes any color, and nothing that only sounds like one', () => {
    expect(['white_bed', 'light_blue_bed'].every(isBed)).toBe(true);
    expect(['bedrock', 'oak_planks'].some(isBed)).toBe(false);
  });
});

describe('tooEarlyLine', () => {
  it('counts the real minutes until night', () => {
    expect(tooEarlyLine(6000)).toBe("It's still day. Beds work in about 6 min.");
    expect(tooEarlyLine(12_500)).toBe("It's still day. Beds work in about 1 min.");
    // just before dawn it's the next evening that counts
    expect(tooEarlyLine(23_500)).toBe("It's still day. Beds work in about 11 min.");
  });
});

describe('bedProblem', () => {
  it('says what is wrong in plain words', () => {
    expect(bedProblem('there are monsters nearby')).toBe("I can't sleep, there are monsters nearby.");
    expect(bedProblem('the bed is occupied')).toBe('Someone is already in that bed.');
    expect(bedProblem('bot is not sleeping')).toBe("I couldn't get into the bed: bot is not sleeping.");
  });
});
