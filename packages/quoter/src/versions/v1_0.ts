import { PluginFlags } from '../constants';
import { revert } from '../errors';
import { calculateSwap } from '../swapCalculation';
import type { PoolState } from '../state';
import {
  buildHookContext,
  buildQuote,
  checkUint16,
  defaultLimitSqrtPrice,
  hookCalled,
  isDynamicFee,
  rejectUnsupported,
  runBeforeSwap,
} from './common';
import type { SwapOptions, SwapQuote, SwapRequest, VersionAdapter } from './types';

/**
 * Integral 1.0 and 1.1.
 * The swap uses `lastFee`. A dynamic fee plugin changes it by calling `pool.setFee` in `beforeSwap`,
 * which needs the DYNAMIC_FEE flag. The new fee stays in the pool after the swap.
 * The hooks are called even when the plugin itself swaps.
 */
function quoteSwap(version: '1.0' | '1.1', state: PoolState, request: SwapRequest, options: SwapOptions = {}): SwapQuote {
  const limitSqrtPrice = request.limitSqrtPrice ?? defaultLimitSqrtPrice(request.zeroToOne);
  let fee = state.lastFee;

  if (hookCalled(state, PluginFlags.BEFORE_SWAP)) {
    const ctx = buildHookContext(state, request, limitSqrtPrice);
    const result = runBeforeSwap(version, ctx, options, isDynamicFee(state));
    rejectUnsupported(version, result, ['overrideFee', 'pluginFee', 'amountInDecrease']);
    if (result.lastFee !== undefined) {
      if (!isDynamicFee(state)) revert('dynamicFeeDisabled');
      fee = checkUint16(result.lastFee, 'lastFee');
    }
  }

  const calc = calculateSwap(state, {
    fee,
    zeroToOne: request.zeroToOne,
    amountRequired: request.amountRequired,
    limitSqrtPrice,
    onCross: options.onCross,
  });

  return buildQuote({ state, request, calc, fee, amountForCalculation: request.amountRequired, lastFeeAfter: fee });
}

export const integralV1_0: VersionAdapter = {
  version: '1.0',
  quoteSwap: (state, request, options) => quoteSwap('1.0', state, request, options),
};

export const integralV1_1: VersionAdapter = {
  version: '1.1',
  quoteSwap: (state, request, options) => quoteSwap('1.1', state, request, options),
};
