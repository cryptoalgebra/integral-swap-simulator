export * from './constants';
export * from './errors';
export * from './state';
export * from './hooks';
export * from './swapCalculation';
export * from './positions';
export * from './events';
export * from './stateBuilder';
export * from './versions';
export { mulDiv, mulDivRoundingUp, unsafeDivRoundingUp } from './math/fullMath';
export { getSqrtRatioAtTick, getTickAtSqrtRatio } from './math/tickMath';
export { getToken0Delta, getToken1Delta } from './math/tokenDeltaMath';
export { getNewPrice, movePriceTowardsTarget } from './math/priceMovementMath';
export type { PriceMovementResult } from './math/priceMovementMath';
export { addDelta } from './math/liquidityMath';

import type { IntegralVersion, PoolState } from './state';
import { getAdapter } from './versions';
import type { SwapOptions, SwapQuote, SwapRequest } from './versions/types';

/** Quotes a swap on a pool of the given Integral version. Throws AlgebraRevertError if the swap would revert. */
export function quoteSwap(version: IntegralVersion, state: PoolState, request: SwapRequest, options?: SwapOptions): SwapQuote {
  return getAdapter(version).quoteSwap(state, request, options);
}

/** Exact input quote: the output for `amountIn`, or undefined if the swap would revert. */
export function getAmountOut(
  version: IntegralVersion,
  state: PoolState,
  zeroToOne: boolean,
  amountIn: bigint,
  options?: SwapOptions,
): SwapQuote | undefined {
  try {
    return quoteSwap(version, state, { zeroToOne, amountRequired: amountIn }, options);
  } catch (e) {
    if (e instanceof Error && e.name === 'AlgebraRevertError') return undefined;
    throw e;
  }
}

/** Exact output quote: the input needed for `amountOut`, or undefined if the swap would revert. */
export function getAmountIn(
  version: IntegralVersion,
  state: PoolState,
  zeroToOne: boolean,
  amountOut: bigint,
  options?: SwapOptions,
): SwapQuote | undefined {
  try {
    return quoteSwap(version, state, { zeroToOne, amountRequired: -amountOut }, options);
  } catch (e) {
    if (e instanceof Error && e.name === 'AlgebraRevertError') return undefined;
    throw e;
  }
}
