import { MAX_INT256, MAX_UINT128, MAX_UINT160, MAX_UINT256, MIN_INT256 } from '../constants';
import { require } from '../errors';

/** LowGasSafeMath.add(uint256, uint256) */
export function addU256(x: bigint, y: bigint): bigint {
  const z = x + y;
  require(z <= MAX_UINT256, 'uint256 add overflow');
  return z;
}

/** LowGasSafeMath.mul(uint256, uint256) */
export function mulU256(x: bigint, y: bigint): bigint {
  const z = x * y;
  require(z <= MAX_UINT256, 'uint256 mul overflow');
  return z;
}

/** LowGasSafeMath.add(int256, int256) */
export function addI256(x: bigint, y: bigint): bigint {
  const z = x + y;
  require(z >= MIN_INT256 && z <= MAX_INT256, 'int256 add overflow');
  return z;
}

/** LowGasSafeMath.sub(int256, int256) */
export function subI256(x: bigint, y: bigint): bigint {
  const z = x - y;
  require(z >= MIN_INT256 && z <= MAX_INT256, 'int256 sub overflow');
  return z;
}

/** SafeCast.toInt256(uint256) */
export function toInt256(y: bigint): bigint {
  require(y <= MAX_INT256, 'toInt256');
  return y;
}

/** SafeCast.toUint160(uint256) */
export function toUint160(y: bigint): bigint {
  require(y <= MAX_UINT160, 'toUint160');
  return y;
}

/** SafeCast.toUint128(uint256) */
export function toUint128(y: bigint): bigint {
  require(y <= MAX_UINT128, 'toUint128');
  return y;
}
