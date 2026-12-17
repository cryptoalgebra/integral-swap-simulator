import { describe, expect, it } from 'vitest';
import {
  FeeMode,
  MAX_UINT128,
  PluginFlags,
  createPoolState,
  getAmountIn,
  getAmountOut,
  getNewPrice,
  getSqrtRatioAtTick,
  quoteSwap,
  unsafeDivRoundingUp,
  type PoolState,
} from '../src';

const L = 10n ** 24n;
const { BEFORE_SWAP, DYNAMIC_FEE, AFTER_SWAP_CALCULATION, AMOUNT_DELTAS } = PluginFlags;

function pool(overrides: Partial<PoolState> = {}): PoolState {
  return {
    ...createPoolState({
      sqrtPrice: getSqrtRatioAtTick(0),
      ticks: [
        { tick: -6000, liquidityDelta: L, liquidityTotal: L },
        { tick: 6000, liquidityDelta: -L, liquidityTotal: L },
      ],
      lastFee: 500,
    }),
    ...overrides,
  };
}

describe('1.3 plugin deltas', () => {
  const deltas = BEFORE_SWAP | AFTER_SWAP_CALCULATION | AMOUNT_DELTAS;

  it('rejects deltas in the wrong direction or above the output', () => {
    const state = pool({ pluginConfig: deltas });
    // beforeSwap is called too, so it needs a model
    const inc = { hooks: { beforeSwap: () => ({}), afterSwapCalculation: () => ({ amountInIncrease: 1n }) } };
    expect(() => quoteSwap('1.3', state, { zeroToOne: true, amountRequired: 1000n }, inc)).toThrow('invalidAmountInIncrease');
    expect(quoteSwap('1.3', state, { zeroToOne: true, amountRequired: -1000n }, inc).pluginAmountIn).toBe(1n);

    const dec = (n: bigint) => ({ hooks: { beforeSwap: () => ({}), afterSwapCalculation: () => ({ amountOutDecrease: n }) } });
    expect(() => quoteSwap('1.3', state, { zeroToOne: true, amountRequired: -1000n }, dec(1n))).toThrow('invalidAmountOutDecrease');
    expect(() => quoteSwap('1.3', state, { zeroToOne: true, amountRequired: 1000n }, dec(10n ** 9n))).toThrow('invalidAmountOutDecrease');
  });

  it('rejects deltas without the AMOUNT_DELTAS flag', () => {
    const state = pool({ pluginConfig: BEFORE_SWAP | AFTER_SWAP_CALCULATION });
    expect(() =>
      quoteSwap('1.3', state, { zeroToOne: true, amountRequired: 1000n }, { hooks: { beforeSwap: () => ({ amountInDecrease: 1n }) } }),
    ).toThrow('amountDeltasDisabled');
    expect(() =>
      quoteSwap('1.3', state, { zeroToOne: true, amountRequired: 1000n }, { hooks: { afterSwapCalculation: () => ({ amountOutDecrease: 1n }) } }),
    ).toThrow('amountDeltasDisabled');
  });

  it('rejects an override fee at the denominator', () => {
    const state = pool({ pluginConfig: BEFORE_SWAP | DYNAMIC_FEE });
    expect(() => quoteSwap('1.3', state, { zeroToOne: true, amountRequired: 1000n }, { hooks: { beforeSwap: () => ({ overrideFee: 1_000_000 }) } })).toThrow(
      'invalidOverrideFee',
    );
  });
});

describe('hook rules per version', () => {
  const hooks = { beforeSwap: () => ({ lastFee: 3000 }) };
  const dyn = pool({ pluginConfig: BEFORE_SWAP | DYNAMIC_FEE });

  it('1.0 calls the hooks for swaps of the plugin itself, 1.2+ does not', () => {
    expect(quoteSwap('1.0', dyn, { zeroToOne: true, amountRequired: 1000n }, { hooks, senderIsPlugin: true }).fee).toBe(3000);
    const override = { beforeSwap: () => ({ overrideFee: 3000 }) };
    expect(quoteSwap('1.2.3', dyn, { zeroToOne: true, amountRequired: 1000n }, { hooks: override, senderIsPlugin: true }).fee).toBe(500);
  });

  it('a result field the version does not have is a programming error', () => {
    expect(() => quoteSwap('1.3', dyn, { zeroToOne: true, amountRequired: 1000n }, { hooks: { beforeSwap: () => ({ pluginFee: 1 }) } })).toThrow(
      'not supported by Integral 1.3',
    );
    expect(() => quoteSwap('1.2.3', dyn, { zeroToOne: true, amountRequired: 1000n }, { hooks })).toThrow('not supported');
  });

  it('hooks are not called without BEFORE_SWAP', () => {
    let called = false;
    quoteSwap('1.3', pool(), { zeroToOne: true, amountRequired: 1000n }, { hooks: { beforeSwap: () => ((called = true), {}) } });
    expect(called).toBe(false);
  });
});

describe('fee on the output token', () => {
  it('exact output delivers the requested amount for both fee tokens', () => {
    for (const feeMode of [FeeMode.TOKEN0, FeeMode.TOKEN1]) {
      for (const zeroToOne of [true, false]) {
        const q = quoteSwap('1.3', pool({ feeMode }), { zeroToOne, amountRequired: -(10n ** 20n) });
        expect(q.amountOut).toBe(10n ** 20n);
        expect(q.feeInToken0).toBe(feeMode === FeeMode.TOKEN0);
      }
    }
  });
});

describe('helpers and limits', () => {
  it('getAmountOut / getAmountIn return undefined on a revert', () => {
    expect(getAmountOut('1.3', pool(), true, 0n)).toBeUndefined();
    expect(getAmountIn('1.3', pool(), true, 10n ** 18n)?.amountOut).toBe(10n ** 18n);
  });

  it('an input above uint128 reverts as the pool reserves would', () => {
    const big = createPoolState({
      sqrtPrice: getSqrtRatioAtTick(0),
      ticks: [
        { tick: -887220, liquidityDelta: 10n ** 37n },
        { tick: 887220, liquidityDelta: -(10n ** 37n) },
      ],
      lastFee: 0,
    });
    expect(() => quoteSwap('1.3', big, { zeroToOne: true, amountRequired: MAX_UINT128 + 10n })).toThrow('uint128');
  });

  it('getNewPrice takes the mulDiv path for amounts above uint160', () => {
    const price = getSqrtRatioAtTick(0);
    const huge = 1n << 170n;
    // 2^170 * 2^96 / 2^127 = 2^139 keeps the price in uint160
    expect(getNewPrice(price, 1n << 127n, huge, false, true)).toBe(price + (1n << 139n));
    // the same amount out of tiny liquidity goes below zero
    expect(() => getNewPrice(price, 1n, huge, false, false)).toThrow();

    // into tiny liquidity mulDiv overflows first, as in the contract
    expect(() => getNewPrice(price, 1n, huge, false, true)).toThrow('mulDiv');
  });

  it('unsafeDivRoundingUp by zero is zero, as in the EVM', () => {
    expect(unsafeDivRoundingUp(5n, 0n)).toBe(0n);
    expect(unsafeDivRoundingUp(5n, 2n)).toBe(3n);
  });
});
