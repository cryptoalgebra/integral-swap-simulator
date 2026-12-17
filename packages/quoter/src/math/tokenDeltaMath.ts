import { Q96, RESOLUTION } from '../constants';
import { require } from '../errors';
import { mulDiv, mulDivRoundingUp, unsafeDivRoundingUp } from './fullMath';

/** TokenDeltaMath.getToken0Delta: token0 amount between two sqrt prices. */
export function getToken0Delta(priceLower: bigint, priceUpper: bigint, liquidity: bigint, roundUp: boolean): bigint {
  // the contract checks `priceUpper - priceLower < priceUpper` on wrapped math
  require(priceLower > 0n && priceLower <= priceUpper, 'getToken0Delta: invalid prices');
  const priceDelta = priceUpper - priceLower;
  const liquidityShifted = liquidity << RESOLUTION;

  return roundUp
    ? unsafeDivRoundingUp(mulDivRoundingUp(priceDelta, liquidityShifted, priceUpper), priceLower)
    : mulDiv(priceDelta, liquidityShifted, priceUpper) / priceLower;
}

/** TokenDeltaMath.getToken1Delta: token1 amount between two sqrt prices. */
export function getToken1Delta(priceLower: bigint, priceUpper: bigint, liquidity: bigint, roundUp: boolean): bigint {
  require(priceUpper >= priceLower, 'getToken1Delta: invalid prices');
  const priceDelta = priceUpper - priceLower;
  return roundUp ? mulDivRoundingUp(priceDelta, liquidity, Q96) : mulDiv(priceDelta, liquidity, Q96);
}
