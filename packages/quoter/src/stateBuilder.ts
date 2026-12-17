import { FeeMode, MAX_TICK, MIN_TICK } from './constants';
import { addDelta } from './math/liquidityMath';
import { getTickAtSqrtRatio } from './math/tickMath';
import type { PoolState, TickInfo } from './state';

export interface TickLiquidity {
  tick: number;
  /** liquidityNet, the liquidity added when the price crosses the tick moving up */
  liquidityDelta: bigint;
  liquidityTotal?: bigint;
}

export interface CreatePoolStateParams {
  sqrtPrice: bigint;
  /** defaults to getTickAtSqrtRatio(sqrtPrice). Pass globalState.tick when you have it: after a downward cross the pool tick is one below. */
  tick?: number;
  ticks: Iterable<TickLiquidity>;
  lastFee: number;
  pluginConfig?: number;
  communityFee?: number;
  tickSpacing?: number;
  feeMode?: FeeMode;
  /** defaults to the sum of liquidityDelta of the ticks at or below `tick` */
  liquidity?: bigint;
}

/**
 * Builds a PoolState from initialized ticks, for integrators who track liquidityNet themselves.
 * Links the ticks, adds the sentinels and derives prevTickGlobal / nextTickGlobal from `tick`.
 */
export function createPoolState(params: CreatePoolStateParams): PoolState {
  const tick = params.tick ?? getTickAtSqrtRatio(params.sqrtPrice);
  const entries = [...params.ticks].filter((t) => t.tick !== MIN_TICK && t.tick !== MAX_TICK && (t.liquidityTotal ?? 1n) !== 0n);
  entries.sort((a, b) => a.tick - b.tick);

  const keys = [MIN_TICK, ...entries.map((t) => t.tick), MAX_TICK];
  const ticks = new Map<number, TickInfo>();
  ticks.set(MIN_TICK, { liquidityDelta: 0n, prevTick: MIN_TICK, nextTick: keys[1], liquidityTotal: 0n });
  entries.forEach((t, i) => {
    if (i > 0 && entries[i - 1].tick === t.tick) throw new Error(`duplicate tick ${t.tick}`);
    ticks.set(t.tick, { liquidityDelta: t.liquidityDelta, prevTick: keys[i], nextTick: keys[i + 2], liquidityTotal: t.liquidityTotal });
  });
  ticks.set(MAX_TICK, { liquidityDelta: 0n, prevTick: keys[keys.length - 2], nextTick: MAX_TICK, liquidityTotal: 0n });

  let prevTickGlobal = MIN_TICK;
  let nextTickGlobal = MAX_TICK;
  let liquidity = 0n;
  for (const t of entries) {
    if (t.tick <= tick) {
      prevTickGlobal = t.tick;
      liquidity = addDelta(liquidity, t.liquidityDelta);
    } else {
      nextTickGlobal = t.tick;
      break;
    }
  }

  return {
    sqrtPrice: params.sqrtPrice,
    tick,
    lastFee: params.lastFee,
    pluginConfig: params.pluginConfig ?? 0,
    communityFee: params.communityFee ?? 0,
    liquidity: params.liquidity ?? liquidity,
    prevTickGlobal,
    nextTickGlobal,
    tickSpacing: params.tickSpacing ?? 60,
    feeMode: params.feeMode ?? FeeMode.DEFAULT,
    ticks,
  };
}
