import type { PoolState } from './state';

/** Arguments of the pool's `beforeSwap` hook call. */
export interface BeforeSwapContext {
  state: PoolState;
  sender: string;
  recipient: string;
  zeroToOne: boolean;
  /** as passed to `pool.swap`, > 0 exact input, < 0 exact output */
  amountRequired: bigint;
  limitSqrtPrice: bigint;
  withPaymentInAdvance: boolean;
  data: string;
}

/**
 * What a plugin's `beforeSwap` does to the swap. Which fields apply depends on the pool version:
 * - 1.0 / 1.1: `lastFee`, the value the plugin writes with `pool.setFee` during the hook.
 * - 1.2.x: `overrideFee` and `pluginFee` returned by the hook.
 *   1.2.0 also accepts a `lastFee` update through `pool.setFee`.
 * - 1.3: `overrideFee` and `amountInDecrease` returned by the hook.
 * Omitted fields mean the hook returned zero or did not call `setFee`.
 * A field the version does not support throws.
 */
export interface BeforeSwapResult {
  lastFee?: number;
  overrideFee?: number;
  pluginFee?: number;
  amountInDecrease?: bigint;
}

/** Arguments of the 1.3 `afterSwapCalculation` hook call. */
export interface AfterSwapCalculationContext extends BeforeSwapContext {
  /** pool side amounts of the swap math, without plugin deltas */
  amount0: bigint;
  amount1: bigint;
}

/** Plugin deltas returned by the 1.3 `afterSwapCalculation` hook. */
export interface AfterSwapCalculationResult {
  amountInIncrease?: bigint;
  amountOutDecrease?: bigint;
}

/**
 * Off-chain model of a plugin's effect on a swap.
 * Plugin packages implement this. Hooks run only when the matching flag is set in `pluginConfig`, as on chain.
 */
export interface SwapHooks {
  beforeSwap?(ctx: BeforeSwapContext): BeforeSwapResult;
  afterSwapCalculation?(ctx: AfterSwapCalculationContext): AfterSwapCalculationResult;
}
