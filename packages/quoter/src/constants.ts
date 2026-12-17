export const Q96 = 1n << 96n;
export const Q128 = 1n << 128n;
export const RESOLUTION = 96n;

export const MAX_UINT256 = (1n << 256n) - 1n;
export const MAX_UINT160 = (1n << 160n) - 1n;
export const MAX_UINT128 = (1n << 128n) - 1n;
export const MAX_INT256 = (1n << 255n) - 1n;
export const MIN_INT256 = -(1n << 255n);
export const MAX_UINT24 = (1 << 24) - 1;
export const MAX_UINT16 = (1 << 16) - 1;

/** Fees are in hundredths of a bip, i.e. 1e-6 */
export const FEE_DENOMINATOR = 1_000_000n;
export const COMMUNITY_FEE_DENOMINATOR = 1_000n;

export const MIN_TICK = -887272;
export const MAX_TICK = 887272;
export const MIN_SQRT_RATIO = 4295128739n;
export const MAX_SQRT_RATIO = 1461446703485210103287273052203988822378723970342n;

/** Token in which the swap fee is charged. Only Integral 1.3 has modes other than DEFAULT. */
export const FeeMode = {
  /** fee in the input token of each swap */
  DEFAULT: 0,
  /** fee always in token0 */
  TOKEN0: 1,
  /** fee always in token1 */
  TOKEN1: 2,
} as const;
export type FeeMode = (typeof FeeMode)[keyof typeof FeeMode];

/** Hook flags of `globalState.pluginConfig` (see Plugins.sol). */
export const PluginFlags = {
  BEFORE_SWAP: 1,
  AFTER_SWAP: 1 << 1,
  BEFORE_POSITION_MODIFY: 1 << 2,
  AFTER_POSITION_MODIFY: 1 << 3,
  BEFORE_FLASH: 1 << 4,
  AFTER_FLASH: 1 << 5,
  AFTER_INIT: 1 << 6,
  DYNAMIC_FEE: 1 << 7,
  /** Integral 1.3+ */
  AFTER_CROSS: 1 << 8,
  /** Integral 1.3+ */
  AFTER_SWAP_CALCULATION: 1 << 9,
  /** Integral 1.3+ */
  AMOUNT_DELTAS: 1 << 10,
} as const;

export function hasFlag(pluginConfig: number, flag: number): boolean {
  return (pluginConfig & flag) !== 0;
}
