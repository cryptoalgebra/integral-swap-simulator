import { AlgebraRevertError, MAX_SQRT_RATIO, MIN_SQRT_RATIO, getSqrtRatioAtTick } from '@cryptoalgebra/integral-quoter';
import { quoteTracked, type TrackedPool } from '@cryptoalgebra/integral-quoter-state';
import { parseAbi, type Address, type PublicClient } from 'viem';
import { simulateSwap, type SimulationResult } from './simulator';

export const json = (v: unknown) =>
  JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x instanceof Map ? [...x.entries()] : x));

/** order independent */
export const canon = (v: any) =>
  v && typeof v === 'object' && !(v instanceof Map) ? json(Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)))) : json(v);

export class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0 || 1;
  }
  next(): number {
    this.s ^= this.s << 13;
    this.s ^= this.s >>> 17;
    this.s ^= this.s << 5;
    return (this.s >>> 0) / 0x100000000;
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  /** log-uniform fraction in [10^lo, 10^hi] */
  logFraction(lo: number, hi: number): number {
    return 10 ** (lo + this.next() * (hi - lo));
  }
}

const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)']);
const poolTokens = parseAbi(['function token0() view returns (address)', 'function token1() view returns (address)']);

export async function poolBalances(client: PublicClient, pool: Address, blockNumber: bigint): Promise<[bigint, bigint]> {
  const [t0, t1] = await Promise.all(['token0', 'token1'].map((f) => client.readContract({ address: pool, abi: poolTokens, functionName: f as 'token0', blockNumber })));
  const [b0, b1] = await Promise.all([t0, t1].map((t) => client.readContract({ address: t, abi: erc20, functionName: 'balanceOf', args: [pool], blockNumber })));
  return [b0, b1];
}

export function scale(amount: bigint, fraction: number): bigint {
  const v = (amount * BigInt(Math.round(fraction * 1e9))) / 1_000_000_000n;
  return v > 0n ? v : 1n;
}

export interface QuoteCase {
  zeroToOne: boolean;
  amountRequired: bigint;
  limitSqrtPrice: bigint;
}

/** Random swaps sized from the pool balances, from dust to more than the pool holds. */
export function randomCases(rng: Rng, tracked: TrackedPool, balances: [bigint, bigint], count: number): QuoteCase[] {
  return Array.from({ length: count }, () => {
    const zeroToOne = rng.chance(0.5);
    const exactIn = rng.chance(0.5);
    const base = exactIn ? balances[zeroToOne ? 0 : 1] : balances[zeroToOne ? 1 : 0];
    const amount = scale(base > 0n ? base : 10n ** 18n, rng.logFraction(-9, exactIn ? 0.5 : 0.1));
    let limitSqrtPrice = zeroToOne ? MIN_SQRT_RATIO + 1n : MAX_SQRT_RATIO - 1n;
    if (rng.chance(0.2)) {
      const offset = Math.round(rng.logFraction(0, 3.5));
      limitSqrtPrice = getSqrtRatioAtTick(tracked.pool.tick + (zeroToOne ? -offset : offset));
    }
    return { zeroToOne, amountRequired: exactIn ? amount : -amount, limitSqrtPrice };
  });
}

export interface Comparison {
  matched: number;
  reverts: number;
  mismatches: string[];
}

/** Quotes each case with the library and on chain, and compares amounts, price, tick and liquidity. */
export async function compareQuotes(
  client: PublicClient,
  tracked: TrackedPool,
  cases: QuoteCase[],
  blockTimestamp: number,
  timestampOverride?: number,
  txOrigin?: Address,
): Promise<Comparison> {
  const out: Comparison = { matched: 0, reverts: 0, mismatches: [] };
  for (const c of cases) {
    let ts: string;
    try {
      const { quote } = quoteTracked(tracked, c, { blockTimestamp, txOrigin });
      ts = json({ ok: true, amount0: quote.amount0, amount1: quote.amount1, price: quote.stateAfter.sqrtPrice, tick: quote.stateAfter.tick, liquidity: quote.stateAfter.liquidity });
    } catch (e) {
      ts = e instanceof AlgebraRevertError ? 'revert' : `throws ${(e as Error).message}`;
    }
    const chain: SimulationResult = await simulateSwap(client, tracked.address, c.zeroToOne, c.amountRequired, c.limitSqrtPrice, tracked.blockNumber, timestampOverride, txOrigin);
    const onChain = chain.ok ? json(chain) : 'revert';
    if (ts === onChain) {
      if (chain.ok) out.matched++;
      else out.reverts++;
    } else {
      out.mismatches.push(`${json(c)}\n    lib   ${ts}\n    chain ${chain.ok ? onChain : `revert ${chain.error}`}`);
    }
  }
  return out;
}

/** Differences between a tracked state and a fresh load of the same block. */
export function diffTracked(t: TrackedPool, f: TrackedPool): string[] {
  const out: string[] = [];
  if (t.blockNumber !== f.blockNumber || t.blockTimestamp !== f.blockTimestamp) out.push(`block: tracked ${t.blockNumber} @ ${t.blockTimestamp}, fresh ${f.blockNumber} @ ${f.blockTimestamp}`);
  for (const key of ['sqrtPrice', 'tick', 'lastFee', 'pluginConfig', 'communityFee', 'liquidity', 'prevTickGlobal', 'nextTickGlobal', 'tickSpacing', 'feeMode'] as const) {
    if (t.pool[key] !== f.pool[key]) out.push(`pool.${key}: tracked ${t.pool[key]} fresh ${f.pool[key]}`);
  }
  for (const k of new Set([...t.pool.ticks.keys(), ...f.pool.ticks.keys()])) {
    if (canon(t.pool.ticks.get(k)) !== canon(f.pool.ticks.get(k))) out.push(`tick ${k}: tracked ${json(t.pool.ticks.get(k))} fresh ${json(f.pool.ticks.get(k))}`);
  }
  const a = t.pluginState as any;
  const b = f.pluginState as any;
  if ((a === undefined) !== (b === undefined)) return [...out, 'plugin state presence differs'];
  if (a) {
    const { timepoints: ta, ...oa } = a.oracle;
    const { timepoints: tb, ...ob } = b.oracle;
    if (canon(oa) !== canon(ob)) out.push(`oracle: tracked ${json(oa)} fresh ${json(ob)}`);
    for (const [i, tp] of tb as Map<number, unknown>) {
      if (ta.has(i) && canon(ta.get(i)) !== canon(tp)) out.push(`timepoint ${i}: tracked ${json(ta.get(i))} fresh ${json(tp)}`);
    }
    for (const key of [
      'feeConfig', 'sliding', 'dynamicFeeEnabled', 'slidingFeeEnabled', 'securityStatus', 'paused', 'discountIsActive', 'feeDiscounts',
      'bounds', 'feeOverride', 'feeSource', 'segmentFees', 'mevxExecutor',
    ]) {
      if (canon(a[key]) !== canon(b[key])) out.push(`${key}: tracked ${json(a[key])} fresh ${json(b[key])}`);
    }
  }
  return out;
}
