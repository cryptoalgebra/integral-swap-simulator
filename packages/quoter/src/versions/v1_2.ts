import { FEE_DENOMINATOR, MAX_UINT24, PluginFlags } from '../constants';
import { revert } from '../errors';
import { calculateSwap } from '../swapCalculation';
import type { PoolState } from '../state';
import {
  buildHookContext,
  buildQuote,
  checkUint16,
  checkUint24,
  defaultLimitSqrtPrice,
  hookCalled,
  isDynamicFee,
  rejectUnsupported,
  runBeforeSwap,
} from './common';
import type { SwapOptions, SwapQuote, SwapRequest, VersionAdapter } from './types';

type V1_2 = '1.2' | '1.2.1' | '1.2.2' | '1.2.3';

const MAX_FEE = Number(FEE_DENOMINATOR);

/** uint24 checked addition plus the `fee >= 1e6` check of _calculateSwap */
function addFees(a: number, b: number): number {
  const sum = a + b;
  if (sum > MAX_UINT24) revert('overflow', 'uint24 fee sum');
  if (sum >= MAX_FEE) revert('incorrectPluginFee');
  return sum;
}

/**
 * Integral 1.2.x.
 * `beforeSwap` returns `overrideFee` and `pluginFee`. The swap fee is `overrideFee + pluginFee`,
 * or `lastFee + pluginFee` when `overrideFee` is 0.
 * 1.2.0 accepts fees without the DYNAMIC_FEE flag. Since 1.2.1 that reverts.
 * The community and plugin fee split differs between patches but never changes the user amounts.
 */
function quoteSwap(version: V1_2, state: PoolState, request: SwapRequest, options: SwapOptions = {}): SwapQuote {
  const limitSqrtPrice = request.limitSqrtPrice ?? defaultLimitSqrtPrice(request.zeroToOne);
  let overrideFee = 0;
  let pluginFee = 0;
  let lastFee = state.lastFee;

  if (hookCalled(state, PluginFlags.BEFORE_SWAP) && !options.senderIsPlugin) {
    const ctx = buildHookContext(state, request, limitSqrtPrice);
    const pluginCanChangeFee = version === '1.2' || isDynamicFee(state);
    const result = runBeforeSwap(version, ctx, options, pluginCanChangeFee);
    rejectUnsupported(version, result, version === '1.2' ? ['amountInDecrease'] : ['lastFee', 'amountInDecrease']);
    if (version === '1.2' && result.lastFee !== undefined) {
      if (!isDynamicFee(state)) revert('dynamicFeeDisabled');
      lastFee = checkUint16(result.lastFee, 'lastFee');
    }
    overrideFee = checkUint24(result.overrideFee ?? 0, 'overrideFee');
    pluginFee = checkUint24(result.pluginFee ?? 0, 'pluginFee');
    if (version !== '1.2' && !isDynamicFee(state) && (overrideFee > 0 || pluginFee > 0)) revert('dynamicFeeDisabled');
  }

  let fee = lastFee;
  if (overrideFee !== 0) fee = addFees(overrideFee, pluginFee);
  else if (pluginFee !== 0) fee = addFees(fee, pluginFee);

  const calc = calculateSwap(state, {
    fee,
    zeroToOne: request.zeroToOne,
    amountRequired: request.amountRequired,
    limitSqrtPrice,
    onCross: options.onCross,
  });

  return buildQuote({ state, request, calc, fee, amountForCalculation: request.amountRequired, lastFeeAfter: lastFee });
}

function adapter(version: V1_2): VersionAdapter {
  return { version, quoteSwap: (state, request, options) => quoteSwap(version, state, request, options) };
}

export const integralV1_2 = adapter('1.2');
export const integralV1_2_1 = adapter('1.2.1');
export const integralV1_2_2 = adapter('1.2.2');
export const integralV1_2_3 = adapter('1.2.3');
