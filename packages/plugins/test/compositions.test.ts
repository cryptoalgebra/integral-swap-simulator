import { describe, expect, it } from 'vitest';
import { PluginFlags, createPoolState, getSqrtRatioAtTick, type BeforeSwapContext } from '@cryptoalgebra/integral-quoter';
import {
  INITIAL_FEE_CONFIGURATION,
  SecurityStatus,
  adaptiveSlidingModel,
  basePluginV2Model,
  getCurrentFee,
  getFeeAndUpdateFactors,
  initialSlidingFeeState,
  quoteSwapWithPlugin,
  thenaPluginModel,
  type AdaptiveSlidingState,
  type BasePluginV2State,
  type ThenaPluginState,
  type VolatilityOracleState,
} from '../src';

const T0 = 1_700_000_000;
const ROUTER = '0x00000000000000000000000000000000000000aa';

function oracle(tick: number): VolatilityOracleState {
  return {
    timepointIndex: 0,
    lastTimepointTimestamp: T0,
    isInitialized: true,
    wrapped: false,
    timepoints: new Map([[0, { initialized: true, blockTimestamp: T0, tickCumulative: 0n, volatilityCumulative: 0n, tick, averageTick: tick, windowStartIndex: 0 }]]),
  };
}

const pool = createPoolState({
  sqrtPrice: getSqrtRatioAtTick(250),
  ticks: [
    { tick: -6000, liquidityDelta: 10n ** 22n },
    { tick: 6000, liquidityDelta: -(10n ** 22n) },
  ],
  lastFee: 500,
  pluginConfig: PluginFlags.BEFORE_SWAP | PluginFlags.DYNAMIC_FEE,
});

describe('ThenaBasePlugin', () => {
  const state: ThenaPluginState = {
    oracle: oracle(0),
    feeConfig: INITIAL_FEE_CONFIGURATION,
    sliding: initialSlidingFeeState(3000),
    slidingFeeEnabled: false,
    paused: false,
    discountIsActive: true,
    feeDiscounts: new Map([[ROUTER, 10_000]]),
  };
  const request = { zeroToOne: true, amountRequired: 10n ** 18n };
  const env = { blockTimestamp: T0 + 10, txOrigin: ROUTER };

  it('uses zero and persists it when the adaptive fee is fully discounted', () => {
    const r = quoteSwapWithPlugin('1.2', pool, request, { model: thenaPluginModel, state }, env);
    expect(r.quote.fee).toBe(0);
    expect(r.quote.stateAfter.lastFee).toBe(0);
    expect(r.pluginState.oracle.timepointIndex).toBe(1);
  });

  it('uses the existing pool fee when the discounted sliding override is zero', () => {
    const r = quoteSwapWithPlugin('1.2', pool, request, { model: thenaPluginModel, state: { ...state, slidingFeeEnabled: true } }, env);
    expect(r.quote.fee).toBe(pool.lastFee);
    expect(r.quote.stateAfter.lastFee).toBe(pool.lastFee);
  });

  it('requires the transaction origin for a discounted quote and replays the same oracle without it', () => {
    const noOrigin = { blockTimestamp: env.blockTimestamp };
    expect(() => thenaPluginModel.beforeSwap!(state, ctx(ROUTER), noOrigin)).toThrow('swap transaction origin');
    expect(thenaPluginModel.replaySwap!(state, ctx(), noOrigin)).toEqual(thenaPluginModel.beforeSwap!(state, ctx(), env).state);
  });
});

function ctx(sender = '0x0000000000000000000000000000000000000001', zeroToOne = true): BeforeSwapContext {
  return { state: pool, sender, recipient: sender, zeroToOne, amountRequired: 1n, limitSqrtPrice: 0n, withPaymentInAdvance: false, data: '0x' };
}

describe('AlgebraBasePluginV2 (sliding fee)', () => {
  it('measures the price move from the last timepoint, also for later swaps in the block', () => {
    // the last timepoint saw tick 0, the pool is at 250 now
    const state: BasePluginV2State = { oracle: oracle(0), sliding: initialSlidingFeeState(3000) };
    const first = basePluginV2Model.beforeSwap!(state, ctx(), { blockTimestamp: T0 + 10 });
    expect(first.result.overrideFee).toBeLessThan(3000); // the price rose, zeroToOne is cheaper
    expect(first.state.oracle.timepoints.get(1)?.tick).toBe(250);

    // same block: the last timepoint now has tick 250, so the factors stay
    const second = basePluginV2Model.beforeSwap!(first.state, ctx(), { blockTimestamp: T0 + 10 });
    expect(second.state.sliding).toEqual(first.state.sliding);
    expect(second.result.overrideFee).toBe(first.result.overrideFee);
  });
});

describe('adaptive fee + sliding fee', () => {
  const state: AdaptiveSlidingState = {
    oracle: oracle(0),
    feeConfig: INITIAL_FEE_CONFIGURATION,
    sliding: initialSlidingFeeState(3000),
    slidingFeeEnabled: true,
    router: ROUTER,
  };

  it('scales the adaptive fee with the sliding factors', () => {
    const plain = adaptiveSlidingModel.beforeSwap!({ ...state, slidingFeeEnabled: false }, ctx(), { blockTimestamp: T0 + 10 });
    const sliding = adaptiveSlidingModel.beforeSwap!(state, ctx(), { blockTimestamp: T0 + 10 });
    // the tick moved from 0 to 250, so the volatility and the fee are above the minimum
    expect(plain.result.overrideFee).toBeGreaterThan(getCurrentFee(0n, INITIAL_FEE_CONFIGURATION));
    expect(plain.state.sliding).toBe(state.sliding);
    expect(sliding.result.overrideFee).toBeLessThan(plain.result.overrideFee!);
  });

  it('uses the fixed sliding base when Hydrex disables adaptive fees', () => {
    const r = adaptiveSlidingModel.beforeSwap!({ ...state, dynamicFeeEnabled: false }, ctx(), { blockTimestamp: T0 + 10 });
    const expected = getFeeAndUpdateFactors(state.sliding, true, 250, 0);
    expect(r.result.overrideFee).toBe(expected.fee);
    expect(r.state.sliding).toEqual(expected.state);
    expect(r.state.oracle.timepointIndex).toBe(1);
  });

  it('delegates fee selection to the pool when Hydrex disables both fee modes', () => {
    const pluginState = { ...state, dynamicFeeEnabled: false, slidingFeeEnabled: false };
    const request = { zeroToOne: true, amountRequired: 10n ** 18n };
    const r = quoteSwapWithPlugin('1.2.1', pool, request, { model: adaptiveSlidingModel, state: pluginState }, { blockTimestamp: T0 + 10 });
    expect(r.quote.fee).toBe(pool.lastFee);
    expect(r.pluginState.sliding).toBe(state.sliding);
    expect(r.pluginState.oracle.timepointIndex).toBe(1);
  });

  it('the router pays 1 and leaves the factors, but the timepoint is written', () => {
    const r = adaptiveSlidingModel.beforeSwap!(state, ctx(ROUTER), { blockTimestamp: T0 + 10 });
    expect(r.result.overrideFee).toBe(1);
    expect(r.state.sliding).toBe(state.sliding);
    expect(r.state.oracle.timepointIndex).toBe(1);
  });

  it('the safety switch reverts first', () => {
    expect(() => adaptiveSlidingModel.beforeSwap!({ ...state, securityStatus: SecurityStatus.DISABLED }, ctx(), { blockTimestamp: T0 + 10 })).toThrow(
      'PoolDisabled',
    );
  });

  it('chains through quoteSwapWithPlugin', () => {
    const a = quoteSwapWithPlugin('1.2.2', pool, { zeroToOne: false, amountRequired: 10n ** 20n }, { model: adaptiveSlidingModel, state }, { blockTimestamp: T0 + 10 });
    const b = quoteSwapWithPlugin('1.2.2', a.quote.stateAfter, { zeroToOne: true, amountRequired: 10n ** 20n }, { model: adaptiveSlidingModel, state: a.pluginState }, { blockTimestamp: T0 + 20 });
    expect(b.pluginState.oracle.timepointIndex).toBe(2);
    expect(b.pluginState.sliding).not.toEqual(a.pluginState.sliding);
  });
});
