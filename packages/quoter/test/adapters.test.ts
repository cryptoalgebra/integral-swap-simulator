import { describe, expect, it } from 'vitest';
import {
  AlgebraRevertError,
  FeeMode,
  PluginFlags,
  QuoteUnavailableError,
  applyModifyPosition,
  createPoolState,
  getSqrtRatioAtTick,
  quoteSwap,
  type PoolState,
} from '../src';

const L = 10n ** 24n;

function pool(overrides: Partial<PoolState> = {}): PoolState {
  const base = createPoolState({
    sqrtPrice: getSqrtRatioAtTick(0),
    ticks: [
      { tick: -600, liquidityDelta: L, liquidityTotal: L },
      { tick: -60, liquidityDelta: L, liquidityTotal: L },
      { tick: 60, liquidityDelta: -L, liquidityTotal: L },
      { tick: 600, liquidityDelta: -L, liquidityTotal: L },
    ],
    lastFee: 500,
  });
  return { ...base, ...overrides };
}

describe('swap math', () => {
  it('exact output of an exact input quote needs at most that input', () => {
    const state = pool();
    const exactIn = quoteSwap('1.2.3', state, { zeroToOne: true, amountRequired: 10n ** 22n });
    const exactOut = quoteSwap('1.2.3', state, { zeroToOne: true, amountRequired: -exactIn.amountOut });
    expect(exactOut.amountOut).toBe(exactIn.amountOut);
    expect(exactOut.amountIn <= exactIn.amountIn).toBe(true);
    expect(exactIn.ticksCrossed).toBeGreaterThan(0);
  });

  it('stops at the limit price with a partial fill', () => {
    const state = pool();
    const limit = getSqrtRatioAtTick(-30);
    const q = quoteSwap('1.3', state, { zeroToOne: true, amountRequired: 10n ** 30n, limitSqrtPrice: limit });
    expect(q.partialFill).toBe(true);
    expect(q.stateAfter.sqrtPrice).toBe(limit);
    expect(q.stateAfter.tick).toBe(-30);
  });

  it('pre-1.3 versions and 1.3 with the default fee mode give the same result', () => {
    const state = pool();
    const req = { zeroToOne: false, amountRequired: -(10n ** 21n) };
    expect(quoteSwap('1.0', state, req).amountIn).toBe(quoteSwap('1.3', state, req).amountIn);
  });

  it('fee on the output token charges the output', () => {
    const state = pool({ feeMode: FeeMode.TOKEN1 });
    const q = quoteSwap('1.3', state, { zeroToOne: true, amountRequired: 10n ** 20n });
    expect(q.feeInToken0).toBe(false);
    const noFee = quoteSwap('1.3', { ...state, lastFee: 0 }, { zeroToOne: true, amountRequired: 10n ** 20n });
    expect(q.amountOut + q.feeAmount).toBe(noFee.amountOut);
  });

  it('rejects invalid limits like the pool', () => {
    expect(() => quoteSwap('1.3', pool(), { zeroToOne: true, amountRequired: 1n, limitSqrtPrice: getSqrtRatioAtTick(10) })).toThrow(
      AlgebraRevertError,
    );
    expect(() => quoteSwap('1.3', pool(), { zeroToOne: true, amountRequired: 0n })).toThrow('zeroAmountRequired');
  });
});

describe('fee resolution per version', () => {
  const dyn = PluginFlags.BEFORE_SWAP | PluginFlags.DYNAMIC_FEE;
  const req = { zeroToOne: true, amountRequired: 10n ** 20n };

  it('1.0 uses the fee the plugin sets and keeps it', () => {
    const q = quoteSwap('1.0', pool({ pluginConfig: dyn }), req, { hooks: { beforeSwap: () => ({ lastFee: 3000 }) } });
    expect(q.fee).toBe(3000);
    expect(q.stateAfter.lastFee).toBe(3000);
    expect(() => quoteSwap('1.0', pool({ pluginConfig: PluginFlags.BEFORE_SWAP }), req, { hooks: { beforeSwap: () => ({ lastFee: 1 }) } })).toThrow(
      'dynamicFeeDisabled',
    );
  });

  it('1.2.x adds the plugin fee and falls back to lastFee', () => {
    const state = pool({ pluginConfig: dyn });
    expect(quoteSwap('1.2.3', state, req, { hooks: { beforeSwap: () => ({ overrideFee: 1000, pluginFee: 200 }) } }).fee).toBe(1200);
    expect(quoteSwap('1.2.3', state, req, { hooks: { beforeSwap: () => ({ pluginFee: 200 }) } }).fee).toBe(700);
    expect(quoteSwap('1.2.3', state, req, { hooks: { beforeSwap: () => ({}) } }).fee).toBe(500);
    expect(() => quoteSwap('1.2.3', state, req, { hooks: { beforeSwap: () => ({ overrideFee: 999_000, pluginFee: 1000 }) } })).toThrow(
      'incorrectPluginFee',
    );
  });

  it('1.2.0 accepts fees without DYNAMIC_FEE, later patches revert', () => {
    const state = pool({ pluginConfig: PluginFlags.BEFORE_SWAP });
    const hooks = { beforeSwap: () => ({ overrideFee: 1000 }) };
    expect(quoteSwap('1.2', state, req, { hooks }).fee).toBe(1000);
    expect(() => quoteSwap('1.2.1', state, req, { hooks })).toThrow('dynamicFeeDisabled');
  });

  it('1.3 applies a zero dynamic fee and ignores the hook for plugin swaps', () => {
    const state = pool({ pluginConfig: dyn });
    const hooks = { beforeSwap: () => ({ overrideFee: 0 }) };
    expect(quoteSwap('1.3', state, req, { hooks }).fee).toBe(0);
    expect(quoteSwap('1.3', state, req, { hooks, senderIsPlugin: true }).fee).toBe(500);
  });

  it('throws when the plugin can change the swap and no model is given', () => {
    expect(() => quoteSwap('1.3', pool({ pluginConfig: dyn }), req)).toThrow(QuoteUnavailableError);
    expect(quoteSwap('1.3', pool({ pluginConfig: dyn }), req, { assumeNoPluginEffects: true }).fee).toBe(0);
    expect(quoteSwap('1.3', pool({ pluginConfig: PluginFlags.BEFORE_SWAP }), req).fee).toBe(500);
  });

  it('1.3 applies plugin deltas to the user amounts', () => {
    const flags = PluginFlags.BEFORE_SWAP | PluginFlags.AFTER_SWAP_CALCULATION | PluginFlags.AMOUNT_DELTAS;
    const state = pool({ pluginConfig: flags });
    const plain = quoteSwap('1.3', pool(), { zeroToOne: true, amountRequired: 10n ** 20n - 10n ** 18n });
    const q = quoteSwap('1.3', state, req, {
      hooks: { beforeSwap: () => ({ amountInDecrease: 10n ** 18n }), afterSwapCalculation: () => ({ amountOutDecrease: 5n }) },
    });
    expect(q.amountIn).toBe(10n ** 20n);
    expect(q.amountOut).toBe(plain.amountOut - 5n);
    expect(q.pluginAmountIn).toBe(10n ** 18n);
    expect(() =>
      quoteSwap('1.3', state, { zeroToOne: true, amountRequired: -1000n }, { hooks: { beforeSwap: () => ({ amountInDecrease: 1n }) } }),
    ).toThrow('invalidAmountInDecrease');
  });
});

describe('positions', () => {
  it('mint then burn restores the state', () => {
    const state = pool();
    const minted = applyModifyPosition(state, -120, 1200, 5n * L);
    expect(minted.liquidity).toBe(state.liquidity + 5n * L);
    expect(minted.ticks.get(-120)?.prevTick).toBe(-600);
    expect(minted.prevTickGlobal).toBe(-60);
    const burned = applyModifyPosition(minted, -120, 1200, -5n * L);
    expect(burned.liquidity).toBe(state.liquidity);
    expect(burned.ticks.has(-120)).toBe(false);
    expect(burned.ticks.get(-600)?.nextTick).toBe(-60);
  });
});
