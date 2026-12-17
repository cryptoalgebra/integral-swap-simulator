import { MAX_TICK, MIN_TICK } from './constants';
import type { PoolState, TickInfo } from './state';

const sortedCache = new WeakMap<ReadonlyMap<number, TickInfo>, number[]>();

function sortedTicks(ticks: ReadonlyMap<number, TickInfo>): number[] {
  let sorted = sortedCache.get(ticks);
  if (!sorted) {
    sorted = [...ticks.keys()].sort((a, b) => a - b);
    sortedCache.set(ticks, sorted);
  }
  return sorted;
}

/**
 * prevTickGlobal / nextTickGlobal for a pool tick: the greatest initialized tick <= tick and the smallest one above it.
 * The pool keeps this invariant through swaps, mints and burns, so the pointers follow from the tick and the tick list.
 */
export function tickPointers(ticks: ReadonlyMap<number, TickInfo>, tick: number): { prevTickGlobal: number; nextTickGlobal: number } {
  const sorted = sortedTicks(ticks);
  let lo = 0;
  let hi = sorted.length - 1;
  let prev = MIN_TICK;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] <= tick) {
      prev = sorted[mid];
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const next = lo < sorted.length ? sorted[lo] : MAX_TICK;
  return { prevTickGlobal: prev, nextTickGlobal: next };
}

/** Pool state after a Swap event: the event carries the new price, tick and active liquidity. */
export function applySwapEvent(state: PoolState, event: { sqrtPrice: bigint; tick: number; liquidity: bigint }): PoolState {
  return {
    ...state,
    sqrtPrice: event.sqrtPrice,
    tick: event.tick,
    liquidity: event.liquidity,
    ...tickPointers(state.ticks, event.tick),
  };
}
