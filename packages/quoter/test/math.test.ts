import { describe, expect, it } from 'vitest';
import {
  MAX_SQRT_RATIO,
  MAX_TICK,
  MAX_UINT256,
  MIN_SQRT_RATIO,
  MIN_TICK,
  getSqrtRatioAtTick,
  getTickAtSqrtRatio,
  mulDiv,
  mulDivRoundingUp,
} from '../src';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x100000000;
  };
}

describe('TickMath', () => {
  it('matches the bounds of the contract', () => {
    expect(getSqrtRatioAtTick(MIN_TICK)).toBe(MIN_SQRT_RATIO);
    expect(getSqrtRatioAtTick(MAX_TICK)).toBe(MAX_SQRT_RATIO);
    expect(getSqrtRatioAtTick(0)).toBe(1n << 96n);
    expect(getTickAtSqrtRatio(MIN_SQRT_RATIO)).toBe(MIN_TICK);
    expect(getTickAtSqrtRatio(MAX_SQRT_RATIO - 1n)).toBe(MAX_TICK - 1);
  });

  it('rejects out of range inputs', () => {
    expect(() => getSqrtRatioAtTick(MAX_TICK + 1)).toThrow('tickOutOfRange');
    expect(() => getTickAtSqrtRatio(MIN_SQRT_RATIO - 1n)).toThrow('priceOutOfRange');
    expect(() => getTickAtSqrtRatio(MAX_SQRT_RATIO)).toThrow('priceOutOfRange');
  });

  it('getTickAtSqrtRatio is the greatest tick with price <= input', () => {
    const rand = rng(42);
    for (let i = 0; i < 3000; i++) {
      const tick = Math.floor(rand() * (MAX_TICK - MIN_TICK)) + MIN_TICK;
      const price = getSqrtRatioAtTick(tick);
      expect(getTickAtSqrtRatio(price)).toBe(tick);
      if (price > MIN_SQRT_RATIO) expect(getTickAtSqrtRatio(price - 1n)).toBe(tick - 1);
    }
  });
});

describe('FullMath', () => {
  it('rounds and reverts like the contract', () => {
    expect(mulDiv(7n, 3n, 2n)).toBe(10n);
    expect(mulDivRoundingUp(7n, 3n, 2n)).toBe(11n);
    expect(mulDiv(MAX_UINT256, MAX_UINT256, MAX_UINT256)).toBe(MAX_UINT256);
    expect(() => mulDiv(1n, 1n, 0n)).toThrow();
    expect(() => mulDiv(MAX_UINT256, 2n, 1n)).toThrow();
    expect(() => mulDivRoundingUp(MAX_UINT256, MAX_UINT256 - 1n, MAX_UINT256 - 2n)).toThrow();
  });
});
