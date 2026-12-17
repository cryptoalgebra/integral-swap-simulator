import { describe, expect, it } from 'vitest';
import { QuoteUnavailableError } from '@cryptoalgebra/integral-quoter';
import {
  FEE_FACTOR_SHIFT,
  INITIAL_FEE_CONFIGURATION,
  Timepoints,
  adjustedFee,
  getAdaptiveFee,
  getCurrentFee,
  getFeeAndUpdateFactors,
  initialSlidingFeeState,
  lteConsideringOverflow,
  moveFeeFactors,
  volatilityOnRange,
  writeAndGetVolatility,
  type VolatilityOracleState,
} from '../src';

const ONE = 1n << FEE_FACTOR_SHIFT;

describe('sliding fee', () => {
  it('the factors always sum to 2', () => {
    let state = initialSlidingFeeState(3000);
    for (const [cur, last] of [[100, 0], [-500, 100], [40, -500], [0, 40], [7, 7]]) {
      state = { ...state, ...moveFeeFactors(state, cur, last, state.priceChangeFactor) };
      expect(state.zeroToOneFeeFactor + state.oneToZeroFeeFactor).toBe(2n * ONE);
    }
  });

  it('a price rise makes zeroToOne cheaper and oneToZero dearer', () => {
    const moved = moveFeeFactors(initialSlidingFeeState(3000), 200, 0, 1000);
    expect(moved.zeroToOneFeeFactor).toBeLessThan(ONE);
    expect(moved.oneToZeroFeeFactor).toBeGreaterThan(ONE);
  });

  it('clamps the factors at 0 and 2 on big moves', () => {
    expect(moveFeeFactors(initialSlidingFeeState(3000), 200000, 0, 1000)).toEqual({ zeroToOneFeeFactor: 0n, oneToZeroFeeFactor: 2n * ONE });
    // a fall reaches 2 only when price^2 rounds to zero, near the minimum tick
    expect(moveFeeFactors(initialSlidingFeeState(3000), -887272, 0, 1000)).toEqual({ zeroToOneFeeFactor: 2n * ONE, oneToZeroFeeFactor: 0n });
    const fall = moveFeeFactors(initialSlidingFeeState(3000), -200000, 0, 1000);
    expect(fall.zeroToOneFeeFactor).toBeLessThan(2n * ONE);
    expect(fall.zeroToOneFeeFactor).toBeGreaterThan(ONE);
  });

  it('the fee is at least 1 and at most uint16', () => {
    expect(adjustedFee(3000, { zeroToOneFeeFactor: 0n, oneToZeroFeeFactor: 2n * ONE }, true)).toBe(1);
    expect(adjustedFee(60000, { zeroToOneFeeFactor: 2n * ONE, oneToZeroFeeFactor: 0n }, true)).toBe(0xffff);
  });

  it('keeps the factors when the tick did not move, and takes a base fee override', () => {
    const state = initialSlidingFeeState(3000);
    const r = getFeeAndUpdateFactors(state, true, 10, 10, 500);
    expect(r.state).toBe(state);
    expect(r.fee).toBe(500);
  });
});

describe('adaptive fee', () => {
  it('is the base fee when both sigmoids are off', () => {
    expect(getCurrentFee(10n ** 12n, { ...INITIAL_FEE_CONFIGURATION, alpha1: 0, alpha2: 0 })).toBe(INITIAL_FEE_CONFIGURATION.baseFee);
  });

  it('grows with volatility up to alpha1 + alpha2 + baseFee', () => {
    let prev = 0;
    for (let v = 0n; v < 10n ** 9n; v = v * 3n + 1000n) {
      const fee = getAdaptiveFee(v, INITIAL_FEE_CONFIGURATION);
      expect(fee).toBeGreaterThanOrEqual(prev);
      prev = fee;
    }
    const { alpha1, alpha2, baseFee } = INITIAL_FEE_CONFIGURATION;
    expect(getAdaptiveFee(10n ** 15n, INITIAL_FEE_CONFIGURATION)).toBe(alpha1 + alpha2 + baseFee);
  });
});

describe('volatility oracle', () => {
  const tp = (ts: number, tick = 0) => ({
    initialized: true,
    blockTimestamp: ts,
    tickCumulative: 0n,
    volatilityCumulative: 0n,
    tick,
    averageTick: tick,
    windowStartIndex: 0,
  });

  it('compares timestamps across the uint32 wrap', () => {
    const now = 100; // just after the wrap
    expect(lteConsideringOverflow(2 ** 32 - 10, 50, now)).toBe(true);
    expect(lteConsideringOverflow(50, 2 ** 32 - 10, now)).toBe(false);
    expect(lteConsideringOverflow(10, 20, now)).toBe(true);
  });

  it('no volatility when the tick stays on its average', () => {
    expect(volatilityOnRange(100n, 5n, 5n, 5n, 5n)).toBe(0n);
    expect(volatilityOnRange(100n, 5n, 5n, 0n, 0n)).toBe(2500n);
  });

  it('missing timepoints throw unless they are known to be empty', () => {
    const state: VolatilityOracleState = { timepointIndex: 3, lastTimepointTimestamp: 30, isInitialized: true, wrapped: false, timepoints: new Map([[3, tp(30)]]) };
    const t = new Timepoints(state);
    expect(t.get(4).initialized).toBe(false); // after the last index of an unwrapped array
    expect(() => t.get(2)).toThrow(QuoteUnavailableError);
    expect(() => new Timepoints({ ...state, wrapped: true }).get(4)).toThrow(QuoteUnavailableError);
  });

  it('writes once per timestamp', () => {
    const state: VolatilityOracleState = { timepointIndex: 0, lastTimepointTimestamp: 1000, isInitialized: true, wrapped: false, timepoints: new Map([[0, tp(1000, 7)]]) };
    const same = writeAndGetVolatility(state, 1000, 50);
    expect(same.written).toBe(false);
    expect(same.state).toBe(state);
    const next = writeAndGetVolatility(state, 1060, 50);
    expect(next.written).toBe(true);
    expect(next.state.timepointIndex).toBe(1);
    expect(next.state.timepoints.get(1)).toMatchObject({ blockTimestamp: 1060, tick: 50, tickCumulative: 60n * 50n });
    expect(state.timepoints.has(1)).toBe(false); // the input is not mutated
  });

  it('an uninitialized oracle reverts the swap', () => {
    const state: VolatilityOracleState = { timepointIndex: 0, lastTimepointTimestamp: 0, isInitialized: false, wrapped: false, timepoints: new Map() };
    expect(() => writeAndGetVolatility(state, 1, 0)).toThrow('Not initialized');
  });
});
