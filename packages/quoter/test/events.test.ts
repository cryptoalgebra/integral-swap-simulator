import { describe, expect, it } from 'vitest';
import {
  MAX_TICK,
  MIN_TICK,
  QuoteUnavailableError,
  applyModifyPosition,
  applySwapEvent,
  createPoolState,
  getSqrtRatioAtTick,
  quoteSwap,
  tickPointers,
} from '../src';

const L = 10n ** 20n;

function pool() {
  return createPoolState({
    sqrtPrice: getSqrtRatioAtTick(0),
    ticks: [
      { tick: -120, liquidityDelta: L, liquidityTotal: L },
      { tick: 120, liquidityDelta: -L, liquidityTotal: L },
    ],
    lastFee: 500,
    tickSpacing: 60,
  });
}

describe('tickPointers', () => {
  it('finds the neighbours, with the sentinels at the ends', () => {
    const { ticks } = pool();
    expect(tickPointers(ticks, 0)).toEqual({ prevTickGlobal: -120, nextTickGlobal: 120 });
    expect(tickPointers(ticks, -120)).toEqual({ prevTickGlobal: -120, nextTickGlobal: 120 });
    expect(tickPointers(ticks, -121)).toEqual({ prevTickGlobal: MIN_TICK, nextTickGlobal: -120 });
    expect(tickPointers(ticks, 120)).toEqual({ prevTickGlobal: 120, nextTickGlobal: MAX_TICK });
  });

  it('works without the sentinels in the map', () => {
    expect(tickPointers(new Map(), 5)).toEqual({ prevTickGlobal: MIN_TICK, nextTickGlobal: MAX_TICK });
  });
});

describe('applySwapEvent', () => {
  it('gives the state the swap math gives', () => {
    const state = pool();
    for (const req of [
      { zeroToOne: true, amountRequired: 10n ** 19n },
      { zeroToOne: false, amountRequired: 10n ** 19n },
      { zeroToOne: true, amountRequired: 10n ** 30n }, // crosses to the end of liquidity
    ]) {
      const q = quoteSwap('1.3', state, req);
      const fromEvent = applySwapEvent(state, { sqrtPrice: q.stateAfter.sqrtPrice, tick: q.stateAfter.tick, liquidity: q.stateAfter.liquidity });
      expect(fromEvent.prevTickGlobal).toBe(q.stateAfter.prevTickGlobal);
      expect(fromEvent.nextTickGlobal).toBe(q.stateAfter.nextTickGlobal);
    }
  });
});

describe('applyModifyPosition', () => {
  it('handles the sentinel ticks: they stay linked after a burn', () => {
    const state = { ...pool(), tickSpacing: 1 };
    const minted = applyModifyPosition(state, MIN_TICK, MAX_TICK, L);
    expect(minted.liquidity).toBe(2n * L);
    expect(minted.ticks.get(MIN_TICK)?.liquidityTotal).toBe(L);
    const burned = applyModifyPosition(minted, MIN_TICK, MAX_TICK, -L);
    expect(burned.ticks.get(MIN_TICK)).toMatchObject({ liquidityTotal: 0n, nextTick: -120 });
    expect(burned.ticks.get(MAX_TICK)).toMatchObject({ liquidityTotal: 0n, prevTick: 120 });
    expect(burned.liquidity).toBe(L);
  });

  it('a mint on an existing tick does not relink it', () => {
    const minted = applyModifyPosition(pool(), -120, 60, L);
    expect(minted.ticks.get(-120)).toMatchObject({ liquidityTotal: 2n * L, liquidityDelta: 2n * L, prevTick: MIN_TICK, nextTick: 60 });
    expect(minted.ticks.get(60)).toMatchObject({ prevTick: -120, nextTick: 120, liquidityDelta: -L });
    expect(minted.nextTickGlobal).toBe(60);
  });

  it('a zero delta returns the same state', () => {
    const state = pool();
    expect(applyModifyPosition(state, -120, 120, 0n)).toBe(state);
  });

  it('needs liquidityTotal to apply positions', () => {
    const state = createPoolState({ sqrtPrice: getSqrtRatioAtTick(0), ticks: [{ tick: -60, liquidityDelta: L }, { tick: 60, liquidityDelta: -L }], lastFee: 0 });
    expect(() => applyModifyPosition(state, -60, 60, L)).toThrow(QuoteUnavailableError);
  });

  it('a burn below zero reverts like the pool', () => {
    expect(() => applyModifyPosition(pool(), -120, 120, -2n * L)).toThrow('liquiditySub');
  });
});
