import type { FeeMode } from './constants';

export type IntegralVersion = '1.0' | '1.1' | '1.2' | '1.2.1' | '1.2.2' | '1.2.3' | '1.3';

export const INTEGRAL_VERSIONS: readonly IntegralVersion[] = ['1.0', '1.1', '1.2', '1.2.1', '1.2.2', '1.2.3', '1.3'];

/** An initialized tick, as stored in `pool.ticks(tick)`. */
export interface TickInfo {
  /** int128, the liquidity added when the price crosses the tick moving up */
  liquidityDelta: bigint;
  /** previous initialized tick in the linked list */
  prevTick: number;
  /** next initialized tick in the linked list */
  nextTick: number;
  /** total liquidity referencing the tick, needed only to apply mints and burns */
  liquidityTotal?: bigint;
}

/**
 * The part of the pool state that swaps read.
 * It mirrors the storage of AlgebraPool, including the `prevTickGlobal` and `nextTickGlobal` pointers.
 * The swap follows the same tick links as the contract, so edge cases (a price exactly on a tick) match.
 */
export interface PoolState {
  /** globalState.price, Q64.96 */
  sqrtPrice: bigint;
  /** globalState.tick */
  tick: number;
  /** globalState.lastFee, hundredths of a bip */
  lastFee: number;
  /** globalState.pluginConfig */
  pluginConfig: number;
  /** globalState.communityFee, per mille. Does not change swap amounts. */
  communityFee: number;
  /** active liquidity */
  liquidity: bigint;
  prevTickGlobal: number;
  nextTickGlobal: number;
  tickSpacing: number;
  /** Integral 1.3 only, 0 before */
  feeMode: FeeMode;
  /** initialized ticks. The MIN_TICK and MAX_TICK sentinels are optional. */
  ticks: ReadonlyMap<number, TickInfo>;
}
