import { describe, expect, it } from 'vitest';
import { PluginFlags, createPoolState, getSqrtRatioAtTick } from '@cryptoalgebra/integral-quoter';
import {
  INITIAL_FEE_CONFIGURATION,
  SecurityStatus,
  adaptiveStoredFeeModel,
  defaultPluginModel,
  getAdaptiveFee,
  oracleSecurityModel,
  quoteSwapWithPlugin,
  type DefaultPluginState,
  type Timepoint,
} from '../src';

const T0 = 1_700_000_000;

function pluginState(tick: number): DefaultPluginState {
  const tp0: Timepoint = {
    initialized: true,
    blockTimestamp: T0,
    tickCumulative: 0n,
    volatilityCumulative: 0n,
    tick,
    averageTick: tick,
    windowStartIndex: 0,
  };
  return {
    oracle: { timepointIndex: 0, lastTimepointTimestamp: T0, isInitialized: true, wrapped: false, timepoints: new Map([[0, tp0]]) },
    feeConfig: INITIAL_FEE_CONFIGURATION,
  };
}

const pool = createPoolState({
  sqrtPrice: getSqrtRatioAtTick(100),
  ticks: [
    { tick: -6000, liquidityDelta: 10n ** 22n },
    { tick: 6000, liquidityDelta: -(10n ** 22n) },
  ],
  lastFee: 500,
  pluginConfig: PluginFlags.BEFORE_SWAP | PluginFlags.DYNAMIC_FEE,
});

describe('default plugin', () => {
  it('a flat price gives the fee at zero volatility and writes one timepoint per block', () => {
    const plugin = { model: defaultPluginModel('1.3'), state: pluginState(100) };
    const req = { zeroToOne: true, amountRequired: 10n ** 18n };
    const first = quoteSwapWithPlugin('1.3', pool, req, plugin, { blockTimestamp: T0 + 60 });
    expect(first.quote.fee).toBe(getAdaptiveFee(0n, INITIAL_FEE_CONFIGURATION));
    expect(first.pluginState.oracle.timepointIndex).toBe(1);

    const sameBlock = quoteSwapWithPlugin('1.3', first.quote.stateAfter, req, { ...plugin, state: first.pluginState }, { blockTimestamp: T0 + 60 });
    expect(sameBlock.pluginState.oracle.timepointIndex).toBe(1);
  });

  it('1.0 sets the pool fee only on the first swap of a block', () => {
    const plugin = { model: defaultPluginModel('1.0'), state: pluginState(100) };
    const req = { zeroToOne: true, amountRequired: 10n ** 18n };
    const first = quoteSwapWithPlugin('1.0', pool, req, plugin, { blockTimestamp: T0 + 60 });
    expect(first.quote.stateAfter.lastFee).toBe(first.quote.fee);
    const pool2 = { ...first.quote.stateAfter, lastFee: 777 };
    const second = quoteSwapWithPlugin('1.0', pool2, req, { ...plugin, state: first.pluginState }, { blockTimestamp: T0 + 60 });
    expect(second.quote.fee).toBe(777);
  });

  it('volatility raises the fee', () => {
    let state = pluginState(100);
    let poolState = pool;
    const model = defaultPluginModel('1.3');
    let fee = 0;
    for (let i = 1; i <= 50; i++) {
      const r = quoteSwapWithPlugin('1.3', poolState, { zeroToOne: i % 2 === 0, amountRequired: 10n ** 21n }, { model, state }, { blockTimestamp: T0 + i * 60 });
      state = r.pluginState;
      poolState = r.quote.stateAfter;
      fee = r.quote.fee;
    }
    expect(fee).toBeGreaterThan(getAdaptiveFee(0n, INITIAL_FEE_CONFIGURATION));
  });

  it('the safety switch reverts swaps', () => {
    const state = { ...pluginState(100), securityStatus: SecurityStatus.BURN_ONLY };
    expect(() =>
      quoteSwapWithPlugin('1.3', pool, { zeroToOne: true, amountRequired: 1000n }, { model: defaultPluginModel('1.3'), state }, { blockTimestamp: T0 + 1 }),
    ).toThrow('BurnOnly');
  });

  it('updates the stored fee on a second same-block swap when the adaptive hook calls setFee every time', () => {
    const plugin = { model: adaptiveStoredFeeModel('1.0'), state: pluginState(100) };
    const req = { zeroToOne: true, amountRequired: 10n ** 18n };
    const r = quoteSwapWithPlugin('1.0', { ...pool, lastFee: 777 }, req, plugin, { blockTimestamp: T0 });
    expect(r.quote.fee).toBe(getAdaptiveFee(0n, INITIAL_FEE_CONFIGURATION));
    expect(r.quote.stateAfter.lastFee).toBe(r.quote.fee);
    expect(r.pluginState.oracle.timepointIndex).toBe(0);
  });

  it('advances the oracle of a pool with a security hook and a stored fee', () => {
    const req = { zeroToOne: true, amountRequired: 10n ** 18n };
    const storedFeePool = { ...pool, pluginConfig: PluginFlags.BEFORE_SWAP };
    const state = pluginState(100);
    const r = quoteSwapWithPlugin('1.2.1', storedFeePool, req, { model: oracleSecurityModel, state }, { blockTimestamp: T0 + 1 });
    expect(r.quote.fee).toBe(storedFeePool.lastFee);
    expect(r.pluginState.oracle.timepointIndex).toBe(1);
    expect(() => quoteSwapWithPlugin('1.2.1', storedFeePool, req, {
      model: oracleSecurityModel,
      state: { ...state, securityStatus: SecurityStatus.DISABLED },
    }, { blockTimestamp: T0 + 1 })).toThrow('PoolDisabled');
  });
});
