import { MAX_UINT128 } from '../constants';
import { revert } from '../errors';

/** LiquidityMath.addDelta: uint128 + int128 with the pool's custom errors. */
export function addDelta(x: bigint, y: bigint): bigint {
  const z = x + y;
  if (y < 0n) {
    if (z < 0n) revert('liquiditySub');
  } else if (z > MAX_UINT128) {
    revert('liquidityAdd');
  }
  return z;
}
