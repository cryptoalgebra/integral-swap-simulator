import { FEE_DENOMINATOR, MAX_INT256, MAX_UINT256, PluginFlags, hasFlag } from '../constants';
import { QuoteUnavailableError, revert } from '../errors';
import { calculateSwap } from '../swapCalculation';
import type { PoolState } from '../state';
import {
  buildHookContext,
  buildQuote,
  checkUint24,
  defaultLimitSqrtPrice,
  hookCalled,
  isDynamicFee,
  rejectUnsupported,
  runBeforeSwap,
} from './common';
import type { SwapOptions, SwapQuote, SwapRequest, VersionAdapter } from './types';

function checkUint256(value: bigint, name: string): bigint {
  if (value < 0n || value > MAX_UINT256) throw new Error(`${name} must be a uint256, got ${value}`);
  return value;
}

/**
 * Integral 1.3.
 * - With DYNAMIC_FEE the `overrideFee` from `beforeSwap` is always the swap fee, including 0. Without it the pool uses `lastFee`.
 * - The fee mode picks the fee token. With a fee on the output the swap math charges the released amount.
 * - Plugin deltas (AMOUNT_DELTAS flag): `amountInDecrease` from `beforeSwap` (exact input),
 *   `amountInIncrease` (exact output) and `amountOutDecrease` (exact input) from `afterSwapCalculation`.
 */
function quoteSwap(state: PoolState, request: SwapRequest, options: SwapOptions = {}): SwapQuote {
  const { zeroToOne, amountRequired } = request;
  const limitSqrtPrice = request.limitSqrtPrice ?? defaultLimitSqrtPrice(zeroToOne);
  const deltasEnabled = hasFlag(state.pluginConfig, PluginFlags.AMOUNT_DELTAS);
  const ctx = buildHookContext(state, request, limitSqrtPrice);

  let fee = state.lastFee;
  let amountInDecrease = 0n;

  if (hookCalled(state, PluginFlags.BEFORE_SWAP) && !options.senderIsPlugin) {
    const result = runBeforeSwap('1.3', ctx, options, isDynamicFee(state) || deltasEnabled);
    rejectUnsupported('1.3', result, ['lastFee', 'pluginFee']);
    const overrideFee = checkUint24(result.overrideFee ?? 0, 'overrideFee');
    amountInDecrease = checkUint256(result.amountInDecrease ?? 0n, 'amountInDecrease');

    if (isDynamicFee(state)) {
      // zero is a valid fee here, not a fallback to the pool fee
      if (overrideFee >= Number(FEE_DENOMINATOR)) revert('invalidOverrideFee');
      fee = overrideFee;
    } else if (overrideFee > 0) {
      revert('dynamicFeeDisabled');
    }
    if (amountInDecrease !== 0n) {
      if (!deltasEnabled) revert('amountDeltasDisabled');
      if (amountRequired < 0n || amountInDecrease >= amountRequired) revert('invalidAmountInDecrease');
    }
  }

  const amountForCalculation = amountRequired - amountInDecrease;
  const calc = calculateSwap(state, {
    fee,
    zeroToOne,
    amountRequired: amountForCalculation,
    limitSqrtPrice,
    feeMode: state.feeMode,
    onCross: options.onCross,
  });

  let amountInIncrease = 0n;
  let amountOutDecrease = 0n;
  if (hookCalled(state, PluginFlags.AFTER_SWAP_CALCULATION) && !options.senderIsPlugin) {
    const model = options.hooks?.afterSwapCalculation;
    if (model) {
      const result = model({ ...ctx, amount0: calc.amount0, amount1: calc.amount1 });
      amountInIncrease = checkUint256(result.amountInIncrease ?? 0n, 'amountInIncrease');
      amountOutDecrease = checkUint256(result.amountOutDecrease ?? 0n, 'amountOutDecrease');
    } else if (deltasEnabled && !options.assumeNoPluginEffects) {
      throw new QuoteUnavailableError(
        `Integral 1.3 pool with pluginConfig ${state.pluginConfig} lets the plugin change the swap amounts, but no afterSwapCalculation model was given`,
      );
    }

    if ((amountInIncrease !== 0n || amountOutDecrease !== 0n) && !deltasEnabled) revert('amountDeltasDisabled');
    if (amountInIncrease > 0n && (amountRequired > 0n || amountInIncrease > MAX_INT256)) revert('invalidAmountInIncrease');
    if (amountOutDecrease > 0n) {
      if (amountRequired < 0n) revert('invalidAmountOutDecrease');
      const absOutput = zeroToOne ? -calc.amount1 : -calc.amount0;
      if (amountOutDecrease > absOutput) revert('invalidAmountOutDecrease');
    }
  }

  return buildQuote({
    state,
    request,
    calc,
    fee,
    amountForCalculation,
    amountInDecrease,
    amountInIncrease,
    amountOutDecrease,
  });
}

export const integralV1_3: VersionAdapter = { version: '1.3', quoteSwap };
