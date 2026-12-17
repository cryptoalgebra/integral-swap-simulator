/**
 * Port of VolatilityOracle.sol, identical in every Integral version from 1.0 to 1.3.
 * Only the timepoints the quote needs are loaded. Reading one that is not loaded throws
 * QuoteUnavailableError instead of guessing.
 */
import { QuoteUnavailableError, revert } from '@cryptoalgebra/integral-quoter';
import { i24, i56, u16, u32, u88 } from '../../internal/int';

export const WINDOW = 86400;
const UINT16_MODULO = 65536;

export interface Timepoint {
  initialized: boolean;
  blockTimestamp: number;
  /** int56 */
  tickCumulative: bigint;
  /** uint88 */
  volatilityCumulative: bigint;
  tick: number;
  averageTick: number;
  windowStartIndex: number;
}

export interface VolatilityOracleState {
  /** index of the last written timepoint */
  timepointIndex: number;
  lastTimepointTimestamp: number;
  isInitialized: boolean;
  /**
   * Whether the timepoint array has wrapped around 65536 at least once.
   * If not, every index after `timepointIndex` is known to be uninitialized and need not be loaded.
   */
  wrapped: boolean;
  /** loaded timepoints by index */
  timepoints: ReadonlyMap<number, Timepoint>;
}

const EMPTY: Timepoint = {
  initialized: false,
  blockTimestamp: 0,
  tickCumulative: 0n,
  volatilityCumulative: 0n,
  tick: 0,
  averageTick: 0,
  windowStartIndex: 0,
};

/** Read access to the timepoints of a state, with writes kept in a local overlay. */
export class Timepoints {
  private readonly written = new Map<number, Timepoint>();
  private lastIndex: number;
  private wrapped: boolean;

  constructor(private readonly state: VolatilityOracleState) {
    this.lastIndex = state.timepointIndex;
    this.wrapped = state.wrapped;
  }

  get(index: number): Timepoint {
    const i = u16(index);
    const tp = this.written.get(i) ?? this.state.timepoints.get(i);
    if (tp) return tp;
    if (!this.wrapped && i > this.lastIndex) return EMPTY;
    throw new QuoteUnavailableError(`volatility oracle timepoint ${i} is not loaded`);
  }

  set(index: number, tp: Timepoint): void {
    const i = u16(index);
    this.written.set(i, tp);
    if (i === 0 && this.lastIndex === UINT16_MODULO - 1) this.wrapped = true;
    this.lastIndex = i;
  }

  /** loaded indexes in [left, right] (virtual, right may exceed 65535), in order */
  loadedInRange(left: number, right: number): number[] {
    const out: number[] = [];
    const all = new Set<number>([...this.state.timepoints.keys(), ...this.written.keys()]);
    for (const i of all) {
      const virtual = i < left ? i + UINT16_MODULO : i;
      if (virtual >= left && virtual <= right) out.push(virtual);
    }
    return out.sort((a, b) => a - b);
  }

  toState(timepointIndex: number, lastTimepointTimestamp: number): VolatilityOracleState {
    const timepoints = new Map(this.state.timepoints);
    for (const [i, tp] of this.written) timepoints.set(i, tp);
    return { timepointIndex, lastTimepointTimestamp, isInitialized: this.state.isInitialized, wrapped: this.wrapped, timepoints };
  }
}

export function lteConsideringOverflow(a: number, b: number, currentTime: number): boolean {
  let res = a > currentTime;
  if (res === b > currentTime) res = a <= b;
  return res;
}

export function volatilityOnRange(dt: bigint, tick0: bigint, tick1: bigint, avgTick0: bigint, avgTick1: bigint): bigint {
  const k = tick1 - tick0 - (avgTick1 - avgTick0);
  const b = (tick0 - avgTick0) * dt;
  const sumOfSequence = dt * (dt + 1n);
  const sumOfSquares = sumOfSequence * (2n * dt + 1n);
  const v = (k ** 2n * sumOfSquares + 6n * b * k * sumOfSequence + 6n * dt * b ** 2n) / (6n * dt ** 2n);
  return BigInt.asUintN(256, v);
}

function createNewTimepoint(last: Timepoint, blockTimestamp: number, tick: number, averageTick: number, windowStartIndex: number): Timepoint {
  const delta = BigInt(u32(blockTimestamp - last.blockTimestamp));
  return {
    initialized: true,
    blockTimestamp,
    tickCumulative: i56(last.tickCumulative + BigInt(tick) * delta),
    volatilityCumulative: u88(
      last.volatilityCumulative + u88(volatilityOnRange(delta, BigInt(tick), BigInt(tick), BigInt(last.averageTick), BigInt(averageTick))),
    ),
    tick,
    averageTick,
    windowStartIndex,
  };
}

interface TimepointsAt {
  beforeOrAt: Timepoint;
  atOrAfter: Timepoint;
  samePoint: boolean;
  indexBeforeOrAt: number;
}

/**
 * VolatilityOracle._getTimepointsAt.
 * The contract finds the bracket with a binary search. Timestamps strictly increase over the searched range,
 * so the bracket is unique up to a target that equals a timestamp, and both brackets give the same values.
 * We search only the loaded points and require the bracket to be two adjacent loaded indexes.
 */
function getTimepointsAt(tps: Timepoints, currentTime: number, target: number, lastIndex: number, oldestIndexIn: number): TimepointsAt {
  const last = tps.get(lastIndex);
  if (target === currentTime || lteConsideringOverflow(last.blockTimestamp, target, currentTime)) {
    return { beforeOrAt: last, atOrAfter: last, samePoint: true, indexBeforeOrAt: lastIndex };
  }

  let oldestIndex = oldestIndexIn;
  if (u32(last.blockTimestamp - target) <= WINDOW) oldestIndex = last.windowStartIndex;
  const oldest = tps.get(oldestIndex);

  if (!lteConsideringOverflow(oldest.blockTimestamp, target, currentTime)) {
    throw new QuoteUnavailableError('volatility oracle target is too old');
  }
  if (oldest.blockTimestamp === target) return { beforeOrAt: oldest, atOrAfter: oldest, samePoint: true, indexBeforeOrAt: oldestIndex };
  if (lastIndex === u16(oldestIndex + 1)) return { beforeOrAt: oldest, atOrAfter: last, samePoint: false, indexBeforeOrAt: oldestIndex };

  const left = oldestIndex;
  const right = lastIndex < oldestIndex ? lastIndex + UINT16_MODULO : lastIndex;
  const loaded = tps.loadedInRange(left, right);

  // the last loaded point at or before the target
  let lo = 0;
  let hi = loaded.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lteConsideringOverflow(tps.get(loaded[mid]).blockTimestamp, target, currentTime)) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (found < 0 || found + 1 >= loaded.length || loaded[found + 1] !== loaded[found] + 1) {
    throw new QuoteUnavailableError(`volatility oracle timepoints around timestamp ${target} are not loaded`);
  }
  const indexBeforeOrAt = loaded[found];
  return {
    beforeOrAt: tps.get(indexBeforeOrAt),
    atOrAfter: tps.get(indexBeforeOrAt + 1),
    samePoint: false,
    indexBeforeOrAt,
  };
}

export function getTickCumulativeAt(
  tps: Timepoints,
  time: number,
  secondsAgo: number,
  tick: number,
  lastIndex: number,
  oldestIndex: number,
): { tickCumulative: bigint; index: number } {
  const target = u32(time - secondsAgo);
  const { beforeOrAt, atOrAfter, samePoint, indexBeforeOrAt } = getTimepointsAt(tps, time, target, lastIndex, oldestIndex);
  const timestampBefore = beforeOrAt.blockTimestamp;
  const tickCumulativeBefore = beforeOrAt.tickCumulative;
  if (target === timestampBefore) return { tickCumulative: tickCumulativeBefore, index: indexBeforeOrAt };
  if (samePoint) {
    return { tickCumulative: i56(tickCumulativeBefore + BigInt(tick) * BigInt(u32(target - timestampBefore))), index: indexBeforeOrAt };
  }
  if (target === atOrAfter.blockTimestamp) return { tickCumulative: atOrAfter.tickCumulative, index: u16(indexBeforeOrAt + 1) };

  const timepointTimeDelta = BigInt(u32(atOrAfter.blockTimestamp - timestampBefore));
  const targetDelta = BigInt(u32(target - timestampBefore));
  return {
    tickCumulative: i56(tickCumulativeBefore + i56(i56(atOrAfter.tickCumulative - tickCumulativeBefore) / timepointTimeDelta) * targetDelta),
    index: indexBeforeOrAt,
  };
}

function getAverageTick(
  tps: Timepoints,
  currentTime: number,
  tick: number,
  lastIndex: number,
  oldestIndex: number,
  lastTimestamp: number,
  lastTickCumulative: bigint,
): { avgTick: bigint; windowStartIndex: number } {
  const oldest = tps.get(oldestIndex);
  const currentTickCumulative = i56(lastTickCumulative + BigInt(tick) * BigInt(u32(currentTime - lastTimestamp)));
  if (!lteConsideringOverflow(oldest.blockTimestamp, u32(currentTime - WINDOW), currentTime)) {
    if (currentTime === oldest.blockTimestamp) return { avgTick: BigInt(tick), windowStartIndex: oldestIndex };
    return {
      avgTick: i56(currentTickCumulative - oldest.tickCumulative) / BigInt(u32(currentTime - oldest.blockTimestamp)),
      windowStartIndex: oldestIndex,
    };
  }

  if (lteConsideringOverflow(lastTimestamp, u32(currentTime - WINDOW), currentTime)) {
    return { avgTick: BigInt(tick), windowStartIndex: lastIndex };
  }
  const atStart = getTickCumulativeAt(tps, currentTime, WINDOW, tick, lastIndex, oldestIndex);
  return { avgTick: i56(currentTickCumulative - atStart.tickCumulative) / BigInt(WINDOW), windowStartIndex: atStart.index };
}

export function getAverageTickCasted(
  tps: Timepoints,
  time: number,
  tick: number,
  lastIndex: number,
  oldestIndex: number,
  lastTimestamp: number,
  lastTickCumulative: bigint,
): { avgTick: number; windowStartIndex: number } {
  const r = getAverageTick(tps, time, tick, lastIndex, oldestIndex, lastTimestamp, lastTickCumulative);
  return { avgTick: i24(r.avgTick), windowStartIndex: u16(r.windowStartIndex) };
}

export function getVolatilityCumulativeAt(
  tps: Timepoints,
  time: number,
  secondsAgo: number,
  tick: number,
  lastIndex: number,
  oldestIndex: number,
): bigint {
  const target = u32(time - secondsAgo);
  const { beforeOrAt, atOrAfter, samePoint } = getTimepointsAt(tps, time, target, lastIndex, oldestIndex);
  const timestampBefore = beforeOrAt.blockTimestamp;
  const volatilityCumulativeBefore = beforeOrAt.volatilityCumulative;
  if (target === timestampBefore) return volatilityCumulativeBefore;
  if (samePoint) {
    const { avgTick } = getAverageTickCasted(tps, target, tick, lastIndex, oldestIndex, timestampBefore, beforeOrAt.tickCumulative);
    const v = volatilityOnRange(BigInt(u32(target - timestampBefore)), BigInt(tick), BigInt(tick), BigInt(beforeOrAt.averageTick), BigInt(avgTick));
    return u88(volatilityCumulativeBefore + u88(v));
  }
  if (target === atOrAfter.blockTimestamp) return atOrAfter.volatilityCumulative;

  const timepointTimeDelta = BigInt(u32(atOrAfter.blockTimestamp - timestampBefore));
  const targetDelta = BigInt(u32(target - timestampBefore));
  return u88(volatilityCumulativeBefore + u88((u88(atOrAfter.volatilityCumulative - volatilityCumulativeBefore) / timepointTimeDelta) * targetDelta));
}

/** VolatilityOracle.getOldestIndex */
export function getOldestIndex(tps: Timepoints, lastIndex: number): number {
  const next = u16(lastIndex + 1);
  return tps.get(next).initialized ? next : 0;
}

/** VolatilityOracle.write. Returns the new last index and the oldest index (0 for an early return). */
export function writeTimepoint(tps: Timepoints, lastIndex: number, blockTimestamp: number, tick: number): { indexUpdated: number; oldestIndex: number } {
  const last = tps.get(lastIndex);
  if (last.blockTimestamp === blockTimestamp) return { indexUpdated: lastIndex, oldestIndex: 0 };

  const indexUpdated = u16(lastIndex + 1);
  let oldestIndex = 0;
  if (tps.get(indexUpdated).initialized) oldestIndex = indexUpdated;

  const avg = getAverageTickCasted(tps, blockTimestamp, tick, lastIndex, oldestIndex, last.blockTimestamp, last.tickCumulative);
  let windowStartIndex = avg.windowStartIndex;
  if (windowStartIndex === indexUpdated) windowStartIndex = u16(windowStartIndex + 1);
  tps.set(indexUpdated, createNewTimepoint(last, blockTimestamp, tick, avg.avgTick, windowStartIndex));
  if (oldestIndex === indexUpdated) oldestIndex = u16(oldestIndex + 1);
  return { indexUpdated, oldestIndex };
}

/** VolatilityOracle.getAverageVolatility */
export function getAverageVolatility(tps: Timepoints, currentTime: number, tick: number, lastIndex: number, oldestIndex: number): bigint {
  const lastTimepoint = tps.get(lastIndex);
  const timeAtLastTimepoint = lastTimepoint.blockTimestamp === currentTime;
  let lastCumulativeVolatility = lastTimepoint.volatilityCumulative;
  const windowStartIndex = lastTimepoint.windowStartIndex;

  if (!timeAtLastTimepoint) {
    lastCumulativeVolatility = getVolatilityCumulativeAt(tps, currentTime, 0, tick, lastIndex, oldestIndex);
  }

  let oldestTimestamp = tps.get(oldestIndex).blockTimestamp;
  if (lteConsideringOverflow(oldestTimestamp, u32(currentTime - WINDOW), currentTime)) {
    let cumulativeVolatilityAtStart: bigint;
    if (timeAtLastTimepoint) {
      const start = tps.get(windowStartIndex);
      const next = tps.get(windowStartIndex + 1);
      oldestTimestamp = start.blockTimestamp;
      cumulativeVolatilityAtStart = start.volatilityCumulative;
      const timeDeltaBetweenPoints = BigInt(u32(next.blockTimestamp - oldestTimestamp));
      if (timeDeltaBetweenPoints === 0n) throw new Error('VolatilityOracle: division by zero');
      cumulativeVolatilityAtStart = u88(
        cumulativeVolatilityAtStart +
          u88(u88(next.volatilityCumulative - cumulativeVolatilityAtStart) * BigInt(u32(currentTime - WINDOW - oldestTimestamp))) /
            timeDeltaBetweenPoints,
      );
    } else {
      cumulativeVolatilityAtStart = getVolatilityCumulativeAt(tps, currentTime, WINDOW, tick, lastIndex, oldestIndex);
    }
    return u88(lastCumulativeVolatility - cumulativeVolatilityAtStart) / BigInt(WINDOW);
  }
  if (currentTime !== oldestTimestamp) {
    const oldestVolatilityCumulative = tps.get(oldestIndex).volatilityCumulative;
    let unbiasedDenominator = u32(currentTime - oldestTimestamp);
    if (unbiasedDenominator > 1) unbiasedDenominator--;
    return u88(lastCumulativeVolatility - oldestVolatilityCumulative) / BigInt(unbiasedDenominator);
  }
  return 0n;
}

/**
 * The write and read a swap does in `beforeSwap`: writes a timepoint at `blockTimestamp` with the pool tick
 * before the swap (once per block), then returns the 24h average volatility at that time.
 */
export function writeAndGetVolatility(
  state: VolatilityOracleState,
  blockTimestamp: number,
  tick: number,
  readVolatility = true,
): { state: VolatilityOracleState; volatilityAverage: bigint; written: boolean } {
  if (!state.isInitialized) revert('pluginRevert', 'Not initialized');
  const tps = new Timepoints(state);
  let { timepointIndex, lastTimepointTimestamp } = state;
  const written = lastTimepointTimestamp !== blockTimestamp;
  if (written) {
    timepointIndex = writeTimepoint(tps, timepointIndex, blockTimestamp, tick).indexUpdated;
    lastTimepointTimestamp = blockTimestamp;
  }
  const volatilityAverage = readVolatility
    ? getAverageVolatility(tps, blockTimestamp, tick, timepointIndex, getOldestIndex(tps, timepointIndex))
    : 0n;
  return { state: written ? tps.toState(timepointIndex, lastTimepointTimestamp) : state, volatilityAverage, written };
}
