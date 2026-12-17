/**
 * Differential test of the volatility oracle and adaptive fee ports against the Solidity libraries,
 * through their test harnesses. The libraries are byte-identical from Integral 1.0 to 1.3.
 *
 *   ORACLE_SEEDS=10 pnpm parity --grep oracle
 */
import { expect } from 'chai';
import {
  INITIAL_FEE_CONFIGURATION,
  Timepoints,
  WINDOW,
  getAdaptiveFee,
  getAverageTickCasted,
  getAverageVolatility,
  getOldestIndex,
  getTickCumulativeAt,
  writeTimepoint,
  type Timepoint,
  type VolatilityOracleState,
} from '@cryptoalgebra/integral-quoter-plugins';
import { Rng, deployFrom, json, loadArtifact, send } from './helpers';

const SEEDS = Number(process.env.ORACLE_SEEDS ?? 4);
const BATCHES = Number(process.env.ORACLE_BATCHES ?? 40);

function toTimepoint(raw: any): Timepoint {
  return {
    initialized: raw[0],
    blockTimestamp: Number(raw[1]),
    tickCumulative: raw[2],
    volatilityCumulative: raw[3],
    tick: Number(raw[4]),
    averageTick: Number(raw[5]),
    windowStartIndex: Number(raw[6]),
  };
}

/** Keeps only what a loader fetches: the window of the last timepoint, the last one, index 0 and the next index. */
function sparse(state: VolatilityOracleState): VolatilityOracleState {
  const tps = new Timepoints(state);
  const last = tps.get(state.timepointIndex);
  const keep = new Map<number, Timepoint>();
  const add = (i: number) => {
    const tp = state.timepoints.get(i & 0xffff);
    if (tp) keep.set(i & 0xffff, tp);
  };
  for (let i = last.windowStartIndex; ; i = (i + 1) & 0xffff) {
    add(i);
    if (i === state.timepointIndex) break;
  }
  add(0);
  add(state.timepointIndex + 1);
  return { ...state, timepoints: keep };
}

function randomAdvance(rng: Rng): number {
  const r = rng.next();
  if (r < 0.05) return 0; // same second, the write is skipped
  if (r < 0.6) return rng.int(1, 60);
  if (r < 0.85) return rng.int(60, 3600);
  if (r < 0.97) return rng.int(3600, WINDOW);
  return rng.int(WINDOW, 3 * WINDOW);
}

describe('volatility oracle and adaptive fee', () => {
  const art = loadArtifact('oracle-lib');

  for (let seed = 1; seed <= SEEDS; seed++) {
    it(`random history ${seed}`, async () => {
      const rng = new Rng(seed);
      const oracle = await deployFrom(art, 'VolatilityOracleTest');
      const t0 = rng.int(1_600_000_000, 1_800_000_000);
      const tick = rng.int(-200_000, 200_000);
      await send(oracle.initialize({ time: t0, tick }));

      const tp0: Timepoint = { initialized: true, blockTimestamp: t0, tickCumulative: 0n, volatilityCumulative: 0n, tick, averageTick: tick, windowStartIndex: 0 };
      const state: VolatilityOracleState = { timepointIndex: 0, lastTimepointTimestamp: t0, isInitialized: true, wrapped: false, timepoints: new Map([[0, tp0]]) };
      await runHistory(`seed ${seed}`, rng, oracle, state, tick, t0);
    });
  }

  it('wrapped timepoint array', async () => {
    const rng = new Rng(7);
    const oracle = await deployFrom(art, 'VolatilityOracleTest');
    const t0 = 1_750_000_000;
    const tick = 1000;
    await send(oracle.initialize({ time: t0, tick }));

    // the last timepoint sits at 65400, the array has wrapped once: 65401 is the oldest slot
    const last = 65400;
    const points = new Map<number, Timepoint>();
    const old = (ts: number, wsi: number): Timepoint => ({
      initialized: true,
      blockTimestamp: ts,
      tickCumulative: BigInt(ts - t0) * 1000n,
      volatilityCumulative: BigInt(ts - (t0 - 30 * WINDOW)) * 7n,
      tick,
      averageTick: tick,
      windowStartIndex: wsi,
    });
    // age order: 65401 .. 65535, 0 .. 300 are the oldest, then 65300 .. 65399, then 65400
    let k = 0;
    for (const i of [...Array.from({ length: 135 }, (_, j) => 65401 + j), ...Array.from({ length: 301 }, (_, j) => j)]) {
      points.set(i, old(t0 - 20 * WINDOW + k++, i));
    }
    for (let i = 65300; i < 65400; i++) points.set(i, old(t0 - 2 * WINDOW - 100 + (i - 65300), 65300));
    points.set(last, old(t0, 65399));
    for (const [i, tp] of points) await send(oracle.writeTimepointDirectly(i, tp));
    await send(oracle.setState(t0, last));

    const state: VolatilityOracleState = { timepointIndex: last, lastTimepointTimestamp: t0, isInitialized: true, wrapped: true, timepoints: points };
    const end = await runHistory('wrapped', rng, oracle, state, tick, t0, 30);
    expect(end.timepointIndex).to.be.lessThan(last); // went past 65535
  });

  async function runHistory(
    label: string,
    rng: Rng,
    oracle: any,
    initial: VolatilityOracleState,
    initialTick: number,
    t0: number,
    batches = BATCHES,
  ): Promise<VolatilityOracleState> {
      let state = initial;
      let tick = initialTick;
      let time = t0;
      let checks = 0;

      for (let b = 0; b < batches; b++) {
        const updates = Array.from({ length: rng.int(1, 20) }, () => {
          const step = rng.chance(0.1) ? rng.int(-30_000, 30_000) : rng.int(-600, 600);
          return { advanceTimeBy: randomAdvance(rng), tick: Math.max(-887_000, Math.min(887_000, tick + step)) };
        });
        await send(oracle.batchUpdate(updates));

        // the harness writes with the tick before each update, then moves the tick
        const tps = new Timepoints(state);
        let index = state.timepointIndex;
        for (const u of updates) {
          time += u.advanceTimeBy;
          index = writeTimepoint(tps, index, time, tick).indexUpdated;
          tick = u.tick;
        }
        state = tps.toState(index, time);

        const ctx = `[${label} batch ${b}] time=${time} tick=${tick} index=${index}`;
        expect(Number(await oracle.index()), ctx).to.equal(index);
        const chainLast = toTimepoint(await oracle.timepoints(index));
        expect(json(chainLast), `${ctx} last timepoint`).to.equal(json(state.timepoints.get(index)));

        // the read a swap does right after the write
        for (const s of [state, sparse(state)]) {
          const t = new Timepoints(s);
          const v = getAverageVolatility(t, time, tick, index, getOldestIndex(t, index));
          expect(v, `${ctx} volatility`).to.equal(await oracle.getAverageVolatility());
        }

        // reads at a later time, between writes
        if (rng.chance(0.5)) {
          const by = randomAdvance(rng);
          await send(oracle.advanceTime(by));
          const later = time + by;
          const t = new Timepoints(state);
          const oldest = getOldestIndex(t, index);
          expect(getAverageVolatility(t, later, tick, index, oldest), `${ctx} volatility +${by}s`).to.equal(await oracle.getAverageVolatility());
          expect(getAverageTickCasted(t, later, tick, index, oldest, chainLast.blockTimestamp, chainLast.tickCumulative).avgTick, `${ctx} avg tick`).to.equal(
            Number(await oracle.getAverageTick()),
          );
          const ago = rng.int(0, Math.min(WINDOW, later - t0));
          expect(getTickCumulativeAt(t, later, ago, tick, index, oldest).tickCumulative, `${ctx} tickCumulative ${ago}s ago`).to.equal(
            await oracle.getTickCumulativeAt(ago),
          );
          time = later;
          checks++;
        }
        checks++;
      }
      console.log(`      ${label}: last index ${state.timepointIndex}, ${checks} checks`);
      return state;
  }

  it('adaptive fee matches for random volatilities', async () => {
    const feeTest = await deployFrom(art, 'AdaptiveFeeTest');
    const rng = new Rng(99);
    for (let i = 0; i < 400; i++) {
      const v = rng.chance(0.05) ? BigInt(rng.int(0, 100)) : rng.bigLog(0, 12);
      expect(getAdaptiveFee(v, INITIAL_FEE_CONFIGURATION), `volatility ${v}`).to.equal(Number(await feeTest.getFee(v)));
    }
  });
});
