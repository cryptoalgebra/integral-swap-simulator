/**
 * Shared fee math from SlidingFeePlugin.sol (Algebra, Integral 1.2 / 1.2.1)
 * and SlidingFeeMath.sol (plugins-monorepo, 1.2.x / 1.3).
 * The fee factors move with the price change since `lastTick`, so a swap pays more in the direction
 * the price just moved and less in the other one.
 */
import { MAX_TICK, MIN_TICK, getSqrtRatioAtTick, mulDiv } from '@cryptoalgebra/integral-quoter';

export const FEE_FACTOR_SHIFT = 96n;
const ONE = 1n << FEE_FACTOR_SHIFT;
const FACTOR_DENOMINATOR = 1000n;

export interface SlidingFeeState {
  /** Q96, starts at 1 */
  zeroToOneFeeFactor: bigint;
  /** Q96, starts at 1. The two factors always sum to 2. */
  oneToZeroFeeFactor: bigint;
  /** per mille, how strongly the factors follow the price change. Default 1000. */
  priceChangeFactor: number;
  baseFee: number;
}

export function initialSlidingFeeState(baseFee: number, priceChangeFactor = 1000): SlidingFeeState {
  return { zeroToOneFeeFactor: ONE, oneToZeroFeeFactor: ONE, priceChangeFactor, baseFee };
}

/** SlidingFeeMath.moveFeeFactors */
export function moveFeeFactors(
  state: Pick<SlidingFeeState, 'zeroToOneFeeFactor' | 'oneToZeroFeeFactor'>,
  currentTick: number,
  lastTick: number,
  priceChangeFactor: number,
): { zeroToOneFeeFactor: bigint; oneToZeroFeeFactor: bigint } {
  const tickDelta = Math.max(MIN_TICK, Math.min(MAX_TICK, currentTick - lastTick));
  const sqrtPriceDelta = getSqrtRatioAtTick(tickDelta);
  // positive after the price went up (oneToZero prevalence)
  const priceChangeRatio = mulDiv(sqrtPriceDelta, sqrtPriceDelta, ONE) - ONE;
  const feeFactorImpact = (priceChangeRatio * BigInt(priceChangeFactor)) / FACTOR_DENOMINATOR;
  const newZeroToOne = state.zeroToOneFeeFactor - feeFactorImpact;
  if (newZeroToOne > 0n && newZeroToOne < 2n * ONE) {
    return {
      zeroToOneFeeFactor: BigInt.asUintN(128, newZeroToOne),
      oneToZeroFeeFactor: BigInt.asUintN(128, BigInt.asIntN(128, state.oneToZeroFeeFactor) + BigInt.asIntN(128, feeFactorImpact)),
    };
  }
  if (newZeroToOne <= 0n) return { zeroToOneFeeFactor: 0n, oneToZeroFeeFactor: 2n * ONE };
  return { zeroToOneFeeFactor: 2n * ONE, oneToZeroFeeFactor: 0n };
}

/** SlidingFeeMath.adjustedFee: the base fee scaled by the factor of the direction, at least 1. */
export function adjustedFee(baseFee: number, state: Pick<SlidingFeeState, 'zeroToOneFeeFactor' | 'oneToZeroFeeFactor'>, zeroToOne: boolean): number {
  const factor = zeroToOne ? state.zeroToOneFeeFactor : state.oneToZeroFeeFactor;
  const fee = (BigInt(baseFee) * factor) >> FEE_FACTOR_SHIFT;
  if (fee > 0xffffn) return 0xffff;
  if (fee === 0n) return 1;
  return Number(fee);
}

/**
 * getFeeAndUpdateFactors: moves the factors when the tick changed since `lastTick`, then returns the fee.
 * `baseFeeOverride` is for compositions that feed another fee (e.g. the adaptive fee) in as the base.
 */
export function getFeeAndUpdateFactors(
  state: SlidingFeeState,
  zeroToOne: boolean,
  currentTick: number,
  lastTick: number,
  baseFeeOverride?: number,
): { fee: number; state: SlidingFeeState } {
  let next = state;
  if (currentTick !== lastTick) next = { ...state, ...moveFeeFactors(state, currentTick, lastTick, state.priceChangeFactor) };
  return { fee: adjustedFee(baseFeeOverride ?? state.baseFee, next, zeroToOne), state: next };
}
