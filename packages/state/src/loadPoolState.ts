import {
  MAX_TICK,
  MIN_TICK,
  QuoteUnavailableError,
  type FeeMode,
  type IntegralVersion,
  type PoolState,
  type TickInfo,
} from '@cryptoalgebra/integral-quoter';
import type { Address, Hex, PublicClient } from 'viem';
import { algebraPoolStateAbi } from './abi';
import { readPoolFactory, readPoolInitCodeHash, resolvePoolVersion } from './deployments';
import { createReader, type ReadOptions } from './reader';

/** TickTree.SECOND_LAYER_OFFSET, ceil(-MIN_TICK / 256) */
const SECOND_LAYER_OFFSET = 3466;

type Call = { functionName: string; args?: readonly unknown[] };

export interface LoadPoolStateOptions extends ReadOptions {
  /** Expected factory POOL_INIT_CODE_HASH at the snapshot block. */
  poolInitCodeHash?: Hex;
}

export interface LoadedPool {
  state: PoolState;
  plugin: Address;
  blockNumber: bigint;
  version: IntegralVersion;
  poolInitCodeHash?: Hex;
}

function setBits(word: bigint): number[] {
  const bits: number[] = [];
  for (let i = 0; word > 0n; i++, word >>= 1n) if (word & 1n) bits.push(i);
  return bits;
}

/**
 * Reads the full swap state of an Integral pool at one block.
 * If the version is omitted, the factory's pool init code hash selects the adapter.
 * Walks the tick tree (root, second layer, leaves) and reads every initialized tick plus the MIN/MAX sentinels.
 * Takes 4 rounds of calls, each round is one multicall when available.
 */
export async function loadPoolState(
  client: PublicClient,
  pool: Address,
  versionOrOptions?: IntegralVersion | LoadPoolStateOptions,
  explicitOptions: LoadPoolStateOptions = {},
): Promise<LoadedPool> {
  const options = typeof versionOrOptions === 'object' ? versionOrOptions : explicitOptions;
  const reader = await createReader(client, options);
  const { blockNumber } = reader;
  const explicitVersion = typeof versionOrOptions === 'string' ? versionOrOptions : undefined;
  let poolInitCodeHash: Hex | undefined;
  if (!explicitVersion || options.poolInitCodeHash) {
    const factory = await readPoolFactory(client, pool, blockNumber);
    poolInitCodeHash = await readPoolInitCodeHash(client, factory, blockNumber);
    if (options.poolInitCodeHash && poolInitCodeHash.toLowerCase() !== options.poolInitCodeHash.toLowerCase()) {
      throw new QuoteUnavailableError(`Pool ${pool} has init code hash ${poolInitCodeHash}, expected ${options.poolInitCodeHash}`);
    }
  }
  const version = explicitVersion ?? resolvePoolVersion(poolInitCodeHash!);
  const read = (calls: Call[]) => reader(calls.map((call) => ({ address: pool, abi: algebraPoolStateAbi, ...call })));

  const isV13 = version === '1.3';
  const [globalState, liquidity, tickSpacing, prevTickGlobal, nextTickGlobal, tickTreeRoot, plugin, feeMode] = await read([
    { functionName: 'globalState' },
    { functionName: 'liquidity' },
    { functionName: 'tickSpacing' },
    { functionName: 'prevTickGlobal' },
    { functionName: 'nextTickGlobal' },
    { functionName: 'tickTreeRoot' },
    { functionName: 'plugin' },
    ...(isV13 ? [{ functionName: 'feeMode' }] : []),
  ]);

  // root bit i marks a non-empty second layer node i
  const secondLayerIndexes = setBits(BigInt(tickTreeRoot));
  const secondLayer: bigint[] = await read(secondLayerIndexes.map((i) => ({ functionName: 'tickTreeSecondLayer', args: [i] })));

  // second layer bit j of node i marks a non-empty leaf i * 256 + j - SECOND_LAYER_OFFSET
  const leafIndexes = secondLayerIndexes.flatMap((i, k) => setBits(secondLayer[k]).map((j) => i * 256 + j - SECOND_LAYER_OFFSET));
  const leaves: bigint[] = await read(leafIndexes.map((i) => ({ functionName: 'tickTable', args: [i] })));

  const initialized = new Set<number>(leafIndexes.flatMap((leaf, k) => setBits(leaves[k]).map((b) => leaf * 256 + b)));
  initialized.add(MIN_TICK);
  initialized.add(MAX_TICK);
  const tickList = [...initialized].sort((a, b) => a - b);
  const tickData: any[] = await read(tickList.map((t) => ({ functionName: 'ticks', args: [t] })));

  const ticks = new Map<number, TickInfo>();
  tickList.forEach((t, k) => {
    const [liquidityTotal, liquidityDelta, prevTick, nextTick] = tickData[k] as [bigint, bigint, number, number];
    ticks.set(t, { liquidityTotal, liquidityDelta, prevTick: Number(prevTick), nextTick: Number(nextTick) });
  });

  const [price, tick, lastFee, pluginConfig, communityFee] = globalState as [bigint, number, number, number, number];
  const state: PoolState = {
    sqrtPrice: price,
    tick: Number(tick),
    lastFee: Number(lastFee),
    pluginConfig: Number(pluginConfig),
    communityFee: Number(communityFee),
    liquidity,
    prevTickGlobal: Number(prevTickGlobal),
    nextTickGlobal: Number(nextTickGlobal),
    tickSpacing: Number(tickSpacing),
    feeMode: (isV13 ? Number(feeMode) : 0) as FeeMode,
    ticks,
  };
  return { state, plugin, blockNumber, version, poolInitCodeHash };
}
