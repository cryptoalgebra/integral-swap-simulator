import { createPoolState, getSqrtRatioAtTick, PluginFlags } from '@cryptoalgebra/integral-quoter';
import { describe, expect, it } from 'vitest';
import { INITIAL_FEE_CONFIGURATION, namiPluginModel, nyseFeeSegment, quoteSwapWithPlugin, type NamiPluginState } from '../src';

const timestamp = (iso: string) => Date.parse(iso) / 1000;
const now = timestamp('2026-12-15T14:30:00Z');
const pool = createPoolState({
  sqrtPrice: getSqrtRatioAtTick(0),
  ticks: [
    { tick: -6000, liquidityDelta: 10n ** 22n },
    { tick: 6000, liquidityDelta: -(10n ** 22n) },
  ],
  lastFee: 500,
  pluginConfig: PluginFlags.BEFORE_SWAP | PluginFlags.DYNAMIC_FEE,
});
const state: NamiPluginState = {
  oracle: {
    timepointIndex: 0,
    lastTimepointTimestamp: now,
    isInitialized: true,
    wrapped: false,
    timepoints: new Map([[0, {
      initialized: true, blockTimestamp: now, tickCumulative: 0n, volatilityCumulative: 0n,
      tick: 0, averageTick: 0, windowStartIndex: 0,
    }]]),
  },
  feeConfig: { ...INITIAL_FEE_CONFIGURATION, alpha1: 0, alpha2: 0, baseFee: 500 },
  bounds: { floor: 100, cap: 800, premium0For1: 0, premium1For0: 100, decayWindow: 100, maxDiscountBps: 2000 },
  feeOverride: { fee0For1: 300, fee1For0: 900, expiresAt: now + 50 },
  segmentFees: [],
};

function quoteFee(zeroToOne: boolean, blockTimestamp: number, s = state): number {
  return quoteSwapWithPlugin(
    '1.2.2', pool, { zeroToOne, amountRequired: 10n ** 18n }, { model: namiPluginModel, state: s }, { blockTimestamp },
  ).quote.fee;
}

describe('Nami fee override', () => {
  it('applies the directional discount limit and decays each override before clamping', () => {
    expect(quoteFee(true, now + 1)).toBe(400);
    expect(quoteFee(false, now + 1)).toBe(800);
    expect(quoteFee(true, now + 100)).toBe(450);
    expect(quoteFee(false, now + 100)).toBe(750);
    expect(quoteFee(false, now + 150)).toBe(600);
  });

  it('uses the NYSE source at the target timestamp and rejects unrecognized sources', () => {
    const config: NamiPluginState = {
      ...state,
      feeSource: 'nyse',
      segmentFees: [0, 0, 600, 900],
      feeOverride: { fee0For1: 0, fee1For0: 0, expiresAt: 0 },
    };
    expect(quoteFee(true, now + 10 * 60, config)).toBe(800);
    expect(quoteFee(true, now + 30 * 60, config)).toBe(750);
    expect(() => quoteFee(true, now, { ...config, feeSource: 'unknown' })).toThrow('Nami fee source');
  });

  it('uses the contract steps for DST, early closes, and holiday reopenings', () => {
    expect(nyseFeeSegment(timestamp('2026-03-09T13:31:59Z'))).toEqual([4, 2, 166]);
    expect(nyseFeeSegment(timestamp('2026-11-27T17:45:00Z'))).toEqual([2, 5, 5000]);
    expect(nyseFeeSegment(timestamp('2026-11-27T22:00:00Z'))).toEqual([0, 0, 0]);
    expect(nyseFeeSegment(timestamp('2026-12-28T01:15:00Z'))).toEqual([7, 1, 2500]);
  });
});
