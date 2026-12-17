import { quoteTracked, loadPool, type PoolTracker, type TrackedPool } from '@cryptoalgebra/integral-quoter-state';
import type { PublicClient } from 'viem';
import { json } from './helpers';

type Rng = { int(lo: number, hi: number): number; chance(p: number): boolean; bigLog(lo: number, hi: number): bigint };

/** order independent */
const canon = (v: any) => (v && typeof v === 'object' && !(v instanceof Map) ? json(Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)))) : json(v));

function diffPool(t: TrackedPool, f: TrackedPool): string[] {
  const out: string[] = [];
  for (const key of ['sqrtPrice', 'tick', 'lastFee', 'pluginConfig', 'communityFee', 'liquidity', 'prevTickGlobal', 'nextTickGlobal', 'tickSpacing', 'feeMode'] as const) {
    if (t.pool[key] !== f.pool[key]) out.push(`pool.${key}: tracked ${t.pool[key]} fresh ${f.pool[key]}`);
  }
  const keys = new Set([...t.pool.ticks.keys(), ...f.pool.ticks.keys()]);
  for (const k of keys) {
    const a = t.pool.ticks.get(k);
    const b = f.pool.ticks.get(k);
    if (canon(a) !== canon(b)) out.push(`tick ${k}: tracked ${json(a)} fresh ${json(b)}`);
  }
  return out;
}

function diffPlugin(t: TrackedPool, f: TrackedPool): string[] {
  const out: string[] = [];
  if ((t.pluginState === undefined) !== (f.pluginState === undefined)) return ['plugin state presence differs'];
  if (t.pluginState === undefined) return out;
  const a = t.pluginState as any;
  const b = f.pluginState as any;
  const { timepoints: ta, ...oa } = a.oracle;
  const { timepoints: tb, ...ob } = b.oracle;
  if (canon(oa) !== canon(ob)) out.push(`oracle pointers: tracked ${json(oa)} fresh ${json(ob)}`);
  // the two loads may hold different timepoints, the shared ones must match
  for (const [i, tp] of tb as Map<number, unknown>) {
    if ((ta as Map<number, unknown>).has(i) && canon(ta.get(i)) !== canon(tp)) out.push(`timepoint ${i}: tracked ${json(ta.get(i))} fresh ${json(tp)}`);
  }
  if (!(ta as Map<number, unknown>).has(b.oracle.timepointIndex)) out.push(`tracked state lacks the last timepoint ${b.oracle.timepointIndex}`);
  for (const key of ['feeConfig', 'sliding', 'securityStatus']) {
    if (canon(a[key]) !== canon(b[key])) out.push(`${key}: tracked ${json(a[key])} fresh ${json(b[key])}`);
  }
  if (t.securityRegistry?.toLowerCase() !== f.securityRegistry?.toLowerCase()) out.push(`security registry ${t.securityRegistry} != ${f.securityRegistry}`);
  return out;
}

/**
 * Syncs the tracker from logs and checks it against a fresh load at the same block:
 * the whole pool state, the plugin state and quotes from both.
 */
export async function checkTracker(client: PublicClient, tracker: PoolTracker, rng: Rng, label: string): Promise<void> {
  await tracker.syncTo();
  const tracked = tracker.state;
  const fresh = await loadPool(client, tracked, { blockNumber: tracked.blockNumber, multicall: false });
  const diffs = [...diffPool(tracked, fresh), ...diffPlugin(tracked, fresh)];
  if (diffs.length) throw new Error(`${label} tracked state differs from a fresh load at block ${tracked.blockNumber}:\n${diffs.slice(0, 12).join('\n')}`);

  const ts = Number((await client.getBlock({ blockNumber: tracked.blockNumber })).timestamp) + rng.int(0, 120);
  for (let i = 0; i < 4; i++) {
    const request = { zeroToOne: rng.chance(0.5), amountRequired: rng.chance(0.5) ? rng.bigLog(10, 22) : -rng.bigLog(10, 20) };
    const run = (s: TrackedPool) => {
      try {
        const { quote, pluginState } = quoteTracked(s, request, { blockTimestamp: ts });
        // the tick lists are compared above, the map order differs
        const { ticks, ...after } = quote.stateAfter;
        const oracle = (pluginState as any)?.oracle;
        return json({ ...quote, stateAfter: after, ticks: ticks.size, oracleIndex: oracle?.timepointIndex, last: oracle && canon(oracle.timepoints.get(oracle.timepointIndex)) });
      } catch (e) {
        return `throws ${(e as Error).message}`;
      }
    };
    const a = run(tracked);
    const b = run(fresh);
    if (a !== b) throw new Error(`${label} quote from tracked state differs from a fresh load\n  tracked ${a}\n  fresh   ${b}`);
  }
}
