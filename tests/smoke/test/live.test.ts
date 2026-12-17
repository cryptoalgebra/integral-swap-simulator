/**
 * Smoke tests against live pools. Skipped for chains without an RPC.
 *
 *   SMOKE_ENV_FILE=/path/.env pnpm --filter smoke test        (the file holds ANKR_API_KEY)
 *   SMOKE_RPC_BASE=https://... SMOKE_BLOCK_BASE=12345 pnpm --filter smoke test
 */
import { describe, expect, it } from 'vitest';
import { PoolTracker, loadPool } from '@cryptoalgebra/integral-quoter-state';
import { clientFor, type ChainName } from '../src/env';
import { SMOKE_POOLS, type ExactPool, type ProbePool } from '../src/pools';
import { Rng, compareQuotes, diffTracked, poolBalances, randomCases } from '../src/support';

const QUOTES = Number(process.env.SMOKE_QUOTES ?? 40);
/** seconds of history the tracker replays before the compared block */
const TRACK_SECONDS = Number(process.env.SMOKE_TRACK_SECONDS ?? 6 * 3600);

/** blocks in TRACK_SECONDS, from the average block time of the last 1000 blocks */
async function trackBlocks(chain: ChainName, blockNumber: bigint): Promise<bigint> {
  const client = clientFor(chain)!;
  const [a, b] = await Promise.all([client.getBlock({ blockNumber: blockNumber - 1000n }), client.getBlock({ blockNumber })]);
  const blockTime = Number(b.timestamp - a.timestamp) / 1000;
  return BigInt(Math.ceil(TRACK_SECONDS / blockTime));
}

const blockCache = new Map<ChainName, bigint>();
async function pinnedBlock(chain: ChainName): Promise<bigint> {
  if (!blockCache.has(chain)) {
    const pinned = process.env[`SMOKE_BLOCK_${chain.toUpperCase()}`];
    // a few blocks behind the head, so every provider node has it
    blockCache.set(chain, pinned ? BigInt(pinned) : (await clientFor(chain)!.getBlockNumber({ cacheTime: 0 })) - 5n);
  }
  return blockCache.get(chain)!;
}

const exact = SMOKE_POOLS.filter((p): p is ExactPool => 'expect' in p);
const probes = SMOKE_POOLS.filter((p): p is ProbePool => 'probe' in p);

for (const p of exact) {
  const client = clientFor(p.chain);
  describe.skipIf(!client)(`${p.chain} ${p.dex} ${p.pair} (Integral ${p.version})`, () => {
    it(`detects ${p.expect} and quotes match the pool`, async () => {
      const blockNumber = await pinnedBlock(p.chain);
      // no plugin kind given: loadPool detects it
      const tracked = await loadPool(client!, { address: p.address, version: p.version }, { blockNumber });
      expect(tracked.pluginKind).toBe(p.expect);

      const balances = await poolBalances(client!, p.address, blockNumber);
      const cases = randomCases(new Rng(Number(blockNumber % 1000003n) || 1), tracked, balances, QUOTES);

      // eth_call at a block runs with that block's timestamp
      const same = await compareQuotes(client!, tracked, cases, tracked.blockTimestamp);
      // the next block: a new timestamp, so the plugin writes a new oracle timepoint first
      const next = tracked.blockTimestamp + 2;
      const nextBlock = await compareQuotes(client!, tracked, cases, next, next);
      console.log(
        `${p.chain} ${p.dex} block ${blockNumber}: ${same.matched} matched, ${same.reverts} reverts on both, ${same.mismatches.length} mismatches. ` +
          `Next block: ${nextBlock.matched} matched, ${nextBlock.mismatches.length} mismatches`,
      );
      const mismatches = [...same.mismatches, ...nextBlock.mismatches];
      expect(mismatches, mismatches.slice(0, 3).join('\n')).toEqual([]);
      expect(same.matched).toBeGreaterThan(QUOTES / 2);
    });

    it(`tracker follows ${TRACK_SECONDS / 3600}h of logs`, async () => {
      const blockNumber = await pinnedBlock(p.chain);
      const blocks = await trackBlocks(p.chain, blockNumber);
      const tracker = await PoolTracker.create(
        client!,
        { address: p.address, version: p.version },
        // the replay covers TRACK_SECONDS, so load the oracle window that far ahead
        { blockNumber: blockNumber - blocks, logsBatchSize: 50_000n, horizonSeconds: TRACK_SECONDS + 3600 },
      );
      await tracker.syncTo(blockNumber);
      const fresh = await loadPool(client!, { address: p.address, version: p.version }, { blockNumber });
      console.log(`${p.chain} ${p.dex} tracker over ${blocks} blocks: ${tracker.stats.blocks} blocks with logs, ${tracker.stats.logs} logs, re-reads ${JSON.stringify(tracker.stats.refreshes)}${tracker.stats.reasons.length ? ` (${tracker.stats.reasons.join("; ")})` : ""}`);
      const diffs = diffTracked(tracker.state, fresh);
      expect(diffs, diffs.slice(0, 10).join('\n')).toEqual([]);

      // the tracked state quotes like the chain, also for the next block
      const balances = await poolBalances(client!, p.address, blockNumber);
      const cases = randomCases(new Rng(7), tracker.state, balances, 10);
      const r = await compareQuotes(client!, tracker.state, cases, tracker.state.blockTimestamp + 2, tracker.state.blockTimestamp + 2);
      expect(r.mismatches, r.mismatches.slice(0, 3).join('\n')).toEqual([]);
    });
  });
}

for (const p of probes) {
  const client = clientFor(p.chain);
  describe.skipIf(!client)(`${p.chain} ${p.dex} ${p.pair} (Integral ${p.version}, probe)`, () => {
    it(`reports which models match (${p.reason})`, async () => {
      const blockNumber = await pinnedBlock(p.chain);
      const detected = await loadPool(client!, { address: p.address, version: p.version }, { blockNumber });
      console.log(`${p.chain} ${p.dex}: detected ${detected.pluginKind}`);
      const balances = await poolBalances(client!, p.address, blockNumber);
      for (const kind of p.probe) {
        let tracked;
        try {
          tracked = await loadPool(client!, { address: p.address, version: p.version, pluginKind: kind }, { blockNumber });
        } catch (e) {
          console.log(`${p.chain} ${p.dex} as ${kind}: cannot load (${(e as any).shortMessage ?? (e as Error).message})`);
          continue;
        }
        const cases = randomCases(new Rng(11), tracked, balances, QUOTES);
        const next = tracked.blockTimestamp + 2;
        const r = await compareQuotes(client!, tracked, cases, next, next);
        console.log(`${p.chain} ${p.dex} as ${kind}: ${r.matched} matched, ${r.mismatches.length} mismatches${r.mismatches[0] ? `\n  ${r.mismatches[0]}` : ''}`);
      }
    });
  });
}
