import { FeeMode, MAX_SQRT_RATIO, MIN_INT256, MIN_SQRT_RATIO } from './constants';
import { QuoteUnavailableError, revert } from './errors';
import { addDelta } from './math/liquidityMath';
import { movePriceTowardsTarget } from './math/priceMovementMath';
import { addI256, subI256, toInt256 } from './math/safeMath';
import { getSqrtRatioAtTick, getTickAtSqrtRatio } from './math/tickMath';
import type { PoolState } from './state';

/** Data of a crossed tick, the same values the 1.3 `afterCross` hook receives. */
export interface CrossInfo {
  zeroToOne: boolean;
  /** step input without the fee */
  stepSwapAmount: bigint;
  stepFeeAmount: bigint;
  tick: number;
  /** signed in the swap direction */
  liquidityDelta: bigint;
  /** active liquidity of the step, before the tick is crossed */
  liquidity: bigint;
}

export interface CalculateSwapParams {
  /** fee in hundredths of a bip, already resolved by the version adapter */
  fee: number;
  zeroToOne: boolean;
  /** > 0 exact input, < 0 exact output, already reduced by plugin deltas */
  amountRequired: bigint;
  limitSqrtPrice: bigint;
  /** Integral 1.3 fee mode, DEFAULT for earlier versions */
  feeMode?: FeeMode;
  onCross?: (info: CrossInfo) => void;
}

export interface CalculateSwapResult {
  /** pool side amounts, positive goes into the pool */
  amount0: bigint;
  amount1: bigint;
  sqrtPrice: bigint;
  tick: number;
  liquidity: bigint;
  prevTickGlobal: number;
  nextTickGlobal: number;
  /** total swap fee, including the community part */
  feeAmount: bigint;
  /** whether the fee is charged in token0 */
  feeInToken0: boolean;
  ticksCrossed: number;
}

/** Port of SwapCalculation._calculateSwap of Integral 1.3, which also covers earlier versions with the default fee mode. */
export function calculateSwap(state: PoolState, params: CalculateSwapParams): CalculateSwapResult {
  const { fee, zeroToOne, limitSqrtPrice, onCross } = params;
  let amountRequired = params.amountRequired;
  const feeMode = params.feeMode ?? FeeMode.DEFAULT;

  if (amountRequired === 0n) revert('zeroAmountRequired');
  if (amountRequired === MIN_INT256) revert('invalidAmountRequired');

  const amountRequiredInitial = amountRequired;
  const exactInput = amountRequired > 0n;
  const feeBig = BigInt(fee);

  let currentLiquidity = state.liquidity;
  let prevInitializedTick = state.prevTickGlobal;
  let nextInitializedTick = state.nextTickGlobal;
  let currentPrice = state.sqrtPrice;
  let currentTick = state.tick;
  if (currentPrice === 0n) revert('notInitialized');

  if (zeroToOne) {
    if (limitSqrtPrice >= currentPrice || limitSqrtPrice <= MIN_SQRT_RATIO) revert('invalidLimitSqrtPrice');
  } else if (limitSqrtPrice <= currentPrice || limitSqrtPrice >= MAX_SQRT_RATIO) {
    revert('invalidLimitSqrtPrice');
  }

  const feeTokenIsZero = feeMode === FeeMode.DEFAULT ? zeroToOne : feeMode === FeeMode.TOKEN0;
  const feeOnInput = feeTokenIsZero === zeroToOne;

  let amountCalculated = 0n;
  let feeAmountTotal = 0n;
  let ticksCrossed = 0;

  do {
    const nextTick = zeroToOne ? prevInitializedTick : nextInitializedTick;
    const stepSqrtPrice = currentPrice;
    const nextTickPrice = getSqrtRatioAtTick(nextTick);

    // move the price to the nearest of the next tick and the limit price
    const targetPrice = zeroToOne === nextTickPrice < limitSqrtPrice ? limitSqrtPrice : nextTickPrice;

    const step = movePriceTowardsTarget(feeOnInput, zeroToOne, currentPrice, targetPrice, currentLiquidity, amountRequired, feeBig);
    currentPrice = step.resultPrice;
    let stepInput = step.input;
    if (feeOnInput) stepInput += step.feeAmount; // otherwise the fee is already taken from the output

    if (exactInput) {
      amountRequired -= toInt256(stepInput);
      amountCalculated = subI256(amountCalculated, toInt256(step.output));
    } else {
      amountRequired += toInt256(step.output);
      amountCalculated = addI256(amountCalculated, toInt256(stepInput));
    }
    feeAmountTotal += step.feeAmount;

    if (currentPrice === nextTickPrice) {
      // crossing tick
      const tickData = state.ticks.get(nextTick);
      if (!tickData) throw new QuoteUnavailableError(`tick ${nextTick} is linked but missing from the pool state`);
      let liquidityDelta: bigint;
      if (zeroToOne) {
        liquidityDelta = -tickData.liquidityDelta;
        prevInitializedTick = tickData.prevTick;
        currentTick = nextTick - 1;
        nextInitializedTick = nextTick;
      } else {
        liquidityDelta = tickData.liquidityDelta;
        nextInitializedTick = tickData.nextTick;
        currentTick = nextTick;
        prevInitializedTick = nextTick;
      }
      onCross?.({
        zeroToOne,
        stepSwapAmount: feeOnInput ? stepInput - step.feeAmount : stepInput,
        stepFeeAmount: step.feeAmount,
        tick: nextTick,
        liquidityDelta,
        liquidity: currentLiquidity,
      });
      currentLiquidity = addDelta(currentLiquidity, liquidityDelta);
      ticksCrossed++;
    } else if (currentPrice !== stepSqrtPrice) {
      // the price moved but did not reach the target, so amountRequired is 0
      currentTick = getTickAtSqrtRatio(currentPrice);
      break;
    }
  } while (amountRequired !== 0n && currentPrice !== limitSqrtPrice);

  // spent amount can be less than requested, e.g. when the limit price is reached
  const amountSpent = amountRequiredInitial - amountRequired;
  const [amount0, amount1] = zeroToOne === exactInput ? [amountSpent, amountCalculated] : [amountCalculated, amountSpent];

  return {
    amount0,
    amount1,
    sqrtPrice: currentPrice,
    tick: currentTick,
    liquidity: currentLiquidity,
    prevTickGlobal: prevInitializedTick,
    nextTickGlobal: nextInitializedTick,
    feeAmount: feeAmountTotal,
    feeInToken0: feeTokenIsZero,
    ticksCrossed,
  };
}
