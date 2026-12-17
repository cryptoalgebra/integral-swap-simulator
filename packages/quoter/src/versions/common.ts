import { MAX_SQRT_RATIO, MAX_UINT128, MAX_UINT16, MAX_UINT24, MIN_SQRT_RATIO, PluginFlags, hasFlag } from '../constants';
import { QuoteUnavailableError, revert } from '../errors';
import type { BeforeSwapContext, BeforeSwapResult } from '../hooks';
import type { CalculateSwapResult } from '../swapCalculation';
import type { IntegralVersion, PoolState } from '../state';
import type { SwapOptions, SwapQuote, SwapRequest } from './types';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

export function defaultLimitSqrtPrice(zeroToOne: boolean): bigint {
  return zeroToOne ? MIN_SQRT_RATIO + 1n : MAX_SQRT_RATIO - 1n;
}

export function buildHookContext(state: PoolState, request: SwapRequest, limitSqrtPrice: bigint): BeforeSwapContext {
  return {
    state,
    sender: request.sender ?? ZERO_ADDRESS,
    recipient: request.recipient ?? ZERO_ADDRESS,
    zeroToOne: request.zeroToOne,
    amountRequired: request.amountRequired,
    limitSqrtPrice,
    withPaymentInAdvance: request.withPaymentInAdvance ?? false,
    data: request.data ?? '0x',
  };
}

/**
 * Runs the beforeSwap model if the pool would call the hook.
 * `pluginCanChangeSwap` says whether the flags let the plugin change this swap. A missing model then throws.
 */
export function runBeforeSwap(
  version: IntegralVersion,
  ctx: BeforeSwapContext,
  options: SwapOptions,
  pluginCanChangeSwap: boolean,
): BeforeSwapResult {
  const model = options.hooks?.beforeSwap;
  if (model) return model(ctx);
  if (pluginCanChangeSwap && !options.assumeNoPluginEffects) {
    throw new QuoteUnavailableError(
      `Integral ${version} pool with pluginConfig ${ctx.state.pluginConfig} lets the plugin change the swap, but no beforeSwap model was given`,
    );
  }
  return {};
}

export function hookCalled(state: PoolState, flag: number): boolean {
  return hasFlag(state.pluginConfig, flag);
}

export function rejectUnsupported(version: IntegralVersion, result: BeforeSwapResult, fields: (keyof BeforeSwapResult)[]): void {
  for (const field of fields) {
    const value = result[field];
    if (value !== undefined && value !== 0 && value !== 0n) {
      throw new Error(`beforeSwap result field "${field}" is not supported by Integral ${version}`);
    }
  }
}

export function checkUint(value: number, max: number, name: string): number {
  if (!Number.isInteger(value) || value < 0 || value > max) throw new Error(`${name} must be an integer in [0, ${max}], got ${value}`);
  return value;
}

export const checkUint16 = (value: number, name: string) => checkUint(value, MAX_UINT16, name);
export const checkUint24 = (value: number, name: string) => checkUint(value, MAX_UINT24, name);

export function isDynamicFee(state: PoolState): boolean {
  return hasFlag(state.pluginConfig, PluginFlags.DYNAMIC_FEE);
}

export interface QuoteParts {
  state: PoolState;
  request: SwapRequest;
  calc: CalculateSwapResult;
  fee: number;
  /** the amount given to the swap math */
  amountForCalculation: bigint;
  amountInDecrease?: bigint;
  amountInIncrease?: bigint;
  amountOutDecrease?: bigint;
  lastFeeAfter?: number;
}

export function buildQuote(parts: QuoteParts): SwapQuote {
  const { state, request, calc, fee } = parts;
  const zeroToOne = request.zeroToOne;
  const pluginAmountIn = (parts.amountInDecrease ?? 0n) + (parts.amountInIncrease ?? 0n);
  const pluginAmountOut = parts.amountOutDecrease ?? 0n;

  let { amount0, amount1 } = calc;
  // the user pays the plugin part of the input and receives less output
  if (zeroToOne) {
    amount0 += pluginAmountIn;
    amount1 += pluginAmountOut;
  } else {
    amount1 += pluginAmountIn;
    amount0 += pluginAmountOut;
  }

  // reserves are uint128, the pool supports only tokens with supply <= type(uint128).max
  const swappedIn = zeroToOne ? calc.amount0 : calc.amount1;
  if (swappedIn > MAX_UINT128) revert('overflow', 'swap input exceeds uint128 reserves');

  const spent = parts.amountForCalculation > 0n === zeroToOne ? calc.amount0 : calc.amount1;
  const partialFill = spent !== parts.amountForCalculation;

  return {
    amount0,
    amount1,
    amountIn: zeroToOne ? amount0 : amount1,
    amountOut: zeroToOne ? -amount1 : -amount0,
    fee,
    feeAmount: calc.feeAmount,
    feeInToken0: calc.feeInToken0,
    pluginAmountIn,
    pluginAmountOut,
    partialFill,
    ticksCrossed: calc.ticksCrossed,
    stateAfter: {
      ...state,
      sqrtPrice: calc.sqrtPrice,
      tick: calc.tick,
      liquidity: calc.liquidity,
      prevTickGlobal: calc.prevTickGlobal,
      nextTickGlobal: calc.nextTickGlobal,
      lastFee: parts.lastFeeAfter ?? state.lastFee,
    },
  };
}
