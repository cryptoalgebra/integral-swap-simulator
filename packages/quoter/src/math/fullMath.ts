import { MAX_UINT256 } from '../constants';
import { require } from '../errors';

/**
 * FullMath.mulDiv: floor(a * b / denominator).
 * Reverts if denominator is 0 or the result does not fit in uint256.
 */
export function mulDiv(a: bigint, b: bigint, denominator: bigint): bigint {
  require(denominator > 0n, 'mulDiv: zero denominator');
  const result = (a * b) / denominator;
  require(result <= MAX_UINT256, 'mulDiv: overflow');
  return result;
}

/**
 * FullMath.mulDivRoundingUp: ceil(a * b / denominator).
 * Reverts if denominator is 0 or the rounded result does not fit in uint256.
 */
export function mulDivRoundingUp(a: bigint, b: bigint, denominator: bigint): bigint {
  require(denominator > 0n, 'mulDivRoundingUp: zero denominator');
  const product = a * b;
  let result = product / denominator;
  if (product % denominator > 0n) result += 1n;
  require(result <= MAX_UINT256, 'mulDivRoundingUp: overflow');
  return result;
}

/** FullMath.unsafeDivRoundingUp: ceil(x / y), and 0 when y is 0 as in the EVM. */
export function unsafeDivRoundingUp(x: bigint, y: bigint): bigint {
  if (y === 0n) return 0n;
  const q = x / y;
  return x % y > 0n ? q + 1n : q;
}
