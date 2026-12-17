import { MAX_SQRT_RATIO, MAX_TICK, MAX_UINT160, MAX_UINT256, MIN_SQRT_RATIO } from '../constants';
import { revert } from '../errors';

// Multipliers of TickMath.getSqrtRatioAtTick, one per bit of |tick| starting from 0x2.
const RATIO_MULTIPLIERS: readonly bigint[] = [
  0xfff97272373d413259a46990580e213an,
  0xfff2e50f5f656932ef12357cf3c7fdccn,
  0xffe5caca7e10e4e61c3624eaa0941cd0n,
  0xffcb9843d60f6159c9db58835c926644n,
  0xff973b41fa98c081472e6896dfb254c0n,
  0xff2ea16466c96a3843ec78b326b52861n,
  0xfe5dee046a99a2a811c461f1969c3053n,
  0xfcbe86c7900a88aedcffc83b479aa3a4n,
  0xf987a7253ac413176f2b074cf7815e54n,
  0xf3392b0822b70005940c7a398e4b70f3n,
  0xe7159475a2c29b7443b29c7fa6e889d9n,
  0xd097f3bdfd2022b8845ad8f792aa5825n,
  0xa9f746462d870fdf8a65dc1f90e061e5n,
  0x70d869a156d2a1b890bb3df62baf32f7n,
  0x31be135f97d08fd981231505542fcfa6n,
  0x9aa508b5b7a84e1c677de54f3e99bc9n,
  0x5d6af8dedb81196699c329225ee604n,
  0x2216e584f5fa1ea926041bedfe98n,
  0x48a170391f7dc42444e8fa2n,
];

/** TickMath.getSqrtRatioAtTick: Q64.96 sqrt price at `tick`, rounded up. */
export function getSqrtRatioAtTick(tick: number): bigint {
  const absTick = Math.abs(tick);
  if (!Number.isInteger(tick) || absTick > MAX_TICK) revert('tickOutOfRange');

  let ratio = (absTick & 0x1) !== 0 ? 0xfffcb933bd6fad37aa2d162d1a594001n : 0x100000000000000000000000000000000n;
  for (let i = 0; i < RATIO_MULTIPLIERS.length; i++) {
    if ((absTick & (0x2 << i)) !== 0) ratio = (ratio * RATIO_MULTIPLIERS[i]) >> 128n;
  }

  if (tick > 0) ratio = MAX_UINT256 / ratio;

  // Q128.128 to Q128.96, rounding up so getTickAtSqrtRatio stays consistent
  return ((ratio + 0xffffffffn) >> 32n) & MAX_UINT160;
}

function mostSignificantBit(x: bigint): bigint {
  return BigInt(x.toString(2).length - 1);
}

/** TickMath.getTickAtSqrtRatio: the greatest tick whose sqrt price is <= `price`. */
export function getTickAtSqrtRatio(price: bigint): number {
  if (price < MIN_SQRT_RATIO || price >= MAX_SQRT_RATIO) revert('priceOutOfRange');
  const ratio = price << 32n;

  const msb = mostSignificantBit(ratio);
  let r = msb >= 128n ? ratio >> (msb - 127n) : ratio << (127n - msb);

  // the low 64 bits of log2 are zero here, so adding the fraction bits equals the `or` of the contract
  let log2 = (msb - 128n) << 64n;
  for (let shift = 63n; shift >= 50n; shift--) {
    r = (r * r) >> 127n;
    const f = r >> 128n;
    log2 += f << shift;
    r >>= f;
  }

  const logSqrt10001 = log2 * 255738958999603826347141n; // Q128.128

  const tickLow = Number((logSqrt10001 - 3402992956809132418596140100660247210n) >> 128n);
  const tickHi = Number((logSqrt10001 + 291339464771989622907027621153398088495n) >> 128n);

  if (tickLow === tickHi) return tickLow;
  return getSqrtRatioAtTick(tickHi) <= price ? tickHi : tickLow;
}
