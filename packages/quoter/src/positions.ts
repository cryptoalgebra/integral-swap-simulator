import { MAX_TICK, MIN_TICK } from './constants';
import { QuoteUnavailableError, revert } from './errors';
import { addDelta } from './math/liquidityMath';
import type { PoolState, TickInfo } from './state';

/**
 * Applies a mint (liquidityDelta > 0) or burn (< 0) to the pool state, as `_updatePositionTicksAndFees` does.
 * Needs `liquidityTotal` for the touched ticks and the MIN_TICK / MAX_TICK sentinels when the tick list changes.
 * Fee growth is not tracked.
 */
export function applyModifyPosition(state: PoolState, bottomTick: number, topTick: number, liquidityDelta: bigint): PoolState {
  if (liquidityDelta === 0n) return state;

  const ticks = new Map(state.ticks);
  // ticks present in the tick tree before this call, the search for neighbours uses only them
  const tree = new Set<number>(state.ticks.keys());

  const toggledBottom = updateTick(ticks, bottomTick, liquidityDelta, false);
  const toggledTop = updateTick(ticks, topTick, liquidityDelta, true);

  let prevTickGlobal = state.prevTickGlobal;
  let nextTickGlobal = state.nextTickGlobal;
  const remove = liquidityDelta < 0n;
  const toggle = (tick: number) => {
    [prevTickGlobal, nextTickGlobal] = addOrRemoveTick(ticks, tree, tick, state.tick, prevTickGlobal, nextTickGlobal, remove);
  };
  if (toggledBottom) toggle(bottomTick);
  if (toggledTop) toggle(topTick);

  let liquidity = state.liquidity;
  if (bottomTick <= state.tick && state.tick < topTick) liquidity = addDelta(liquidity, liquidityDelta);

  return { ...state, ticks, prevTickGlobal, nextTickGlobal, liquidity };
}

function getTick(ticks: Map<number, TickInfo>, tick: number): TickInfo {
  const data = ticks.get(tick);
  if (data) return data;
  if (tick === MIN_TICK || tick === MAX_TICK) {
    throw new QuoteUnavailableError(`sentinel tick ${tick} is missing from the pool state`);
  }
  return { liquidityDelta: 0n, prevTick: 0, nextTick: 0, liquidityTotal: 0n };
}

/** TickManagement.update without fee growth. Returns whether the tick flipped. */
function updateTick(ticks: Map<number, TickInfo>, tick: number, liquidityDelta: bigint, upper: boolean): boolean {
  const data = ticks.get(tick) ?? { liquidityDelta: 0n, prevTick: 0, nextTick: 0, liquidityTotal: 0n };
  if (data.liquidityTotal === undefined) {
    throw new QuoteUnavailableError(`liquidityTotal of tick ${tick} is unknown, positions cannot be applied`);
  }
  const totalBefore = data.liquidityTotal;
  const totalAfter = addDelta(totalBefore, liquidityDelta);
  ticks.set(tick, {
    ...data,
    liquidityDelta: upper ? data.liquidityDelta - liquidityDelta : data.liquidityDelta + liquidityDelta,
    liquidityTotal: totalAfter,
  });
  const flipped = totalAfter === 0n;
  return totalBefore === 0n ? !flipped : flipped;
}

/** TickStructure._addOrRemoveTick with the tree search done over the set of toggled ticks. */
function addOrRemoveTick(
  ticks: Map<number, TickInfo>,
  tree: Set<number>,
  tick: number,
  currentTick: number,
  prevInitializedTick: number,
  nextInitializedTick: number,
  remove: boolean,
): [number, number] {
  if (remove) {
    const data = getTick(ticks, tick);
    const { prevTick, nextTick } = data;
    if (tick === MIN_TICK || tick === MAX_TICK) {
      // the sentinels stay in the list
      ticks.set(tick, { liquidityDelta: 0n, prevTick, nextTick, liquidityTotal: 0n });
    } else {
      if (prevTick === nextTick) revert('require', 'tickIsNotInitialized');
      ticks.delete(tick);
      ticks.set(prevTick, { ...getTick(ticks, prevTick), nextTick });
      ticks.set(nextTick, { ...getTick(ticks, nextTick), prevTick });
    }
    tree.delete(tick);
    if (prevInitializedTick === tick) prevInitializedTick = prevTick;
    else if (nextInitializedTick === tick) nextInitializedTick = nextTick;
    return [prevInitializedTick, nextInitializedTick];
  }

  let prevTick: number;
  let nextTick: number;
  if (prevInitializedTick < tick && nextInitializedTick > tick) {
    [prevTick, nextTick] = [prevInitializedTick, nextInitializedTick];
    if (tick > currentTick) nextInitializedTick = tick;
    else prevInitializedTick = tick;
  } else {
    nextTick = MAX_TICK;
    for (const t of tree) if (t > tick && t < nextTick) nextTick = t;
    prevTick = getTick(ticks, nextTick).prevTick;
  }

  if (tick !== MIN_TICK && tick !== MAX_TICK) {
    if (!(prevTick < tick && nextTick > tick)) revert('require', 'tickInvalidLinks');
    ticks.set(tick, { ...getTick(ticks, tick), prevTick, nextTick });
    ticks.set(prevTick, { ...getTick(ticks, prevTick), nextTick: tick });
    ticks.set(nextTick, { ...getTick(ticks, nextTick), prevTick: tick });
  }
  tree.add(tick);
  return [prevInitializedTick, nextInitializedTick];
}
