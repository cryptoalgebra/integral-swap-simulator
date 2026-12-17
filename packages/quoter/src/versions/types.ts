import type { SwapHooks } from '../hooks';
import type { CrossInfo } from '../swapCalculation';
import type { IntegralVersion, PoolState } from '../state';

export interface SwapRequest {
  zeroToOne: boolean;
  /** pool convention: > 0 exact input, < 0 exact output */
  amountRequired: bigint;
  /** defaults to the widest allowed limit in the swap direction */
  limitSqrtPrice?: bigint;
  /** passed to hooks only */
  sender?: string;
  recipient?: string;
  withPaymentInAdvance?: boolean;
  data?: string;
}

export interface SwapOptions {
  /** plugin model, see SwapHooks */
  hooks?: SwapHooks;
  /**
   * The swap is made by the plugin itself, so the pool skips the hooks and uses the pool fee.
   */
  senderIsPlugin?: boolean;
  /**
   * When the plugin config lets the plugin change the swap and no hook model is given,
   * quote as if the plugin returned zeros instead of throwing QuoteUnavailableError.
   * The result is then a lower bound of the real fee impact, not an exact quote.
   */
  assumeNoPluginEffects?: boolean;
  onCross?: (info: CrossInfo) => void;
}

export interface SwapQuote {
  /** what the user pays (> 0) or receives (< 0), pool sign convention, includes plugin deltas */
  amount0: bigint;
  amount1: bigint;
  amountIn: bigint;
  amountOut: bigint;
  /** fee rate applied to the swap math, hundredths of a bip */
  fee: number;
  /** swap fee amount, in token0 if `feeInToken0` */
  feeAmount: bigint;
  feeInToken0: boolean;
  /** plugin deltas of 1.3, in the input and output token */
  pluginAmountIn: bigint;
  pluginAmountOut: bigint;
  /** the requested amount was not fully swapped (limit price or liquidity end reached) */
  partialFill: boolean;
  ticksCrossed: number;
  /** pool state after the swap. Plugin state is not tracked here. */
  stateAfter: PoolState;
}

export interface VersionAdapter {
  readonly version: IntegralVersion;
  quoteSwap(state: PoolState, request: SwapRequest, options?: SwapOptions): SwapQuote;
}
