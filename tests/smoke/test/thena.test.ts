import { MAX_SQRT_RATIO, MIN_SQRT_RATIO } from '@cryptoalgebra/integral-quoter';
import type { ThenaPluginState } from '@cryptoalgebra/integral-quoter-plugins';
import { loadPool, PoolTracker, quoteTracked } from '@cryptoalgebra/integral-quoter-state';
import { decodeFunctionResult, encodeAbiParameters, encodeFunctionData, keccak256, parseAbi, parseAbiParameters, toHex } from 'viem';
import { describe, expect, it } from 'vitest';
import { clientFor } from '../src/env';
import { SWAP_SIMULATOR_CODE } from '../src/simulatorCode';
import { compareQuotes, diffTracked, poolBalances, randomCases, Rng, scale } from '../src/support';

const client = clientFor('bsc');
const pools = [
  '0xba33814784f190063686abdbb46e3f9ab7628472',
  '0x7491c04dc4575e086a8ee31f7ce1c6d56fb7dcc1',
  '0xa8a949eb9474b01d9553acaa9dc9fd5c1d8c3ebc',
] as const;
const simulator = '0x00000000000000000000000000000000005157a7';
const origin = '0x000000000000000000000000000000000000a001';
const abi = parseAbi([
  'function simulate(address pool, bool zeroToOne, int256 amountRequired, uint160 limitSqrtPrice) returns (int256 amount0, int256 amount1, uint160 price, int24 tick, uint128 liquidity)',
]);
const initHash = '0xb3fc09be5eb433d99b1ec89fd8435aaf5ffea75c1879e19028aa2414a14b3c85' as const;
const codeHashes = [
  '0x0f6f9bd67c49ab26375243be3485ab12145cb743320adc370f28d854200de18c',
  '0x251114933fbd6168ea985c62830982b8ea84d1335fd16a49019326fd991f52c9',
  '0x01be4caa6d65c5de37f806b27c94936078e8c7627963e15a84654a26dbc2d981',
] as const;
const word = (value: bigint) => toHex(value, { size: 32 });

describe.skipIf(!client)('THENA Integral', () => {
  it('matches quotes for three direct instances', async () => {
    const blockNumber = await client!.getBlockNumber({ cacheTime: 0 }) - 8n;
    for (const [i, address] of pools.entries()) {
      const tracked = await loadPool(client!, { address, poolInitCodeHash: initHash, pluginCodeHash: codeHashes[i] }, { blockNumber, discountOrigins: [origin] });
      expect(tracked.pluginKind).toBe('thena');
      const balances = await poolBalances(client!, address, blockNumber);
      const cases = randomCases(new Rng(317 + i), tracked, balances, 8);
      const same = await compareQuotes(client!, tracked, cases, tracked.blockTimestamp, undefined, origin);
      const next = await compareQuotes(client!, tracked, cases, tracked.blockTimestamp + 1, tracked.blockTimestamp + 1, origin);
      expect([...same.mismatches, ...next.mismatches]).toEqual([]);
      expect(same.matched + next.matched).toBeGreaterThan(0);
      console.log({ address, blockNumber: String(blockNumber), same: same.matched, next: next.matched });
    }
  }, 120_000);

  it('syncs the tracker and refreshes the discount flag at the target block', async () => {
    const end = await client!.getBlockNumber({ cacheTime: 0 }) - 8n;
    const descriptor = { address: pools[0], poolInitCodeHash: initHash, pluginCodeHash: codeHashes[0] };
    const options = { discountOrigins: [origin] as const };
    const tracker = await PoolTracker.create(client!, descriptor, { ...options, blockNumber: end - 500n });
    await tracker.syncTo(end);
    const fresh = await loadPool(client!, descriptor, { ...options, blockNumber: end });
    expect(tracker.stats.refreshes.discount).toBeGreaterThan(0);
    expect(diffTracked(tracker.state, fresh)).toEqual([]);
    console.log({ blockNumber: String(end), logs: tracker.stats.logs, refreshes: tracker.stats.refreshes });
  }, 120_000);

  it('matches both fee modes across discounts, including a zero adaptive fee', async () => {
    const blockNumber = await client!.getBlockNumber({ cacheTime: 0 }) - 8n;
    const tracked = await loadPool(client!, { address: pools[0] }, { blockNumber, discountOrigins: [origin] });
    const state = tracked.pluginState as ThenaPluginState;
    expect(state.feeDiscounts.get(origin)).toBeDefined();
    const balances = await poolBalances(client!, tracked.address, blockNumber);
    const env = { blockTimestamp: tracked.blockTimestamp + 1, txOrigin: origin };
    // Storage slots from the Sourcify exact match for ThenaBasePlugin.
    const slot0 = BigInt((await client!.getStorageAt({ address: tracked.pluginAddress, slot: word(0n), blockNumber }))!);
    const discountSlot = keccak256(encodeAbiParameters(parseAbiParameters('address, uint256'), [origin, 65541n]));
    for (const slidingFeeEnabled of [false, true]) {
      for (const discount of [0, 2375, 10_000]) {
        const pluginState = { ...state, slidingFeeEnabled, paused: false, discountIsActive: true, feeDiscounts: new Map([[origin, discount]]) };
        const stateDiff = [
          { slot: word(0n), value: word((slot0 & ~0xffffn) | (slidingFeeEnabled ? 1n : 0n)) },
          { slot: word(65544n), value: word(1n) },
          { slot: discountSlot, value: word(BigInt(discount)) },
        ];
        for (const zeroToOne of [true, false]) {
          for (const exactIn of [true, false]) {
            const amount = scale(balances[zeroToOne === exactIn ? 0 : 1], 0.00001);
            const amountRequired = exactIn ? amount : -amount;
            const limitSqrtPrice = zeroToOne ? MIN_SQRT_RATIO + 1n : MAX_SQRT_RATIO - 1n;
            const request = { zeroToOne, amountRequired, limitSqrtPrice };
            const { quote } = quoteTracked({ ...tracked, pluginState }, request, env);
            const data = encodeFunctionData({ abi, functionName: 'simulate', args: [tracked.address, zeroToOne, amountRequired, limitSqrtPrice] });
            const actual = await client!.call({
              account: origin, to: simulator, data, blockNumber, blockOverrides: { time: BigInt(env.blockTimestamp) },
              stateOverride: [{ address: simulator, code: SWAP_SIMULATOR_CODE }, { address: tracked.pluginAddress, stateDiff }],
            });
            expect(decodeFunctionResult({ abi, functionName: 'simulate', data: actual.data! })).toEqual([
              quote.amount0, quote.amount1, quote.stateAfter.sqrtPrice, quote.stateAfter.tick, quote.stateAfter.liquidity,
            ]);
          }
        }
      }
    }
    console.log({ blockNumber: String(blockNumber), matched: 24 });
  }, 120_000);
});
