/** Two's complement wrapping, to mirror unchecked Solidity arithmetic. */

export function wrapUint(x: bigint, bits: bigint): bigint {
  return BigInt.asUintN(Number(bits), x);
}

export function wrapInt(x: bigint, bits: bigint): bigint {
  return BigInt.asIntN(Number(bits), x);
}

export const u16 = (x: number | bigint): number => Number(BigInt.asUintN(16, BigInt(x)));
export const u32 = (x: number | bigint): number => Number(BigInt.asUintN(32, BigInt(x)));
export const i24 = (x: bigint): number => Number(BigInt.asIntN(24, x));
export const u88 = (x: bigint): bigint => BigInt.asUintN(88, x);
export const i56 = (x: bigint): bigint => BigInt.asIntN(56, x);

/** Solidity integer division, truncating toward zero. BigInt division already does that. */
export function sdiv(a: bigint, b: bigint): bigint {
  if (b === 0n) throw new Error('division by zero');
  return a / b;
}
