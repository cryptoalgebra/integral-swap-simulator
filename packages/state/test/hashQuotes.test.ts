import { getSqrtRatioAtTick, QuoteUnavailableError } from '@cryptoalgebra/integral-quoter';
import { encodeAbiParameters, encodeEventTopics, keccak256, padHex, zeroAddress, type Address, type Hex, type Log, type PublicClient } from 'viem';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createPluginBytecodeReader, hashWithoutImmutables, hashWithoutPoolAddress, loadPool, PLUGIN_KINDS, PoolTracker, quoteTracked,
} from '../src';
import { pluginUpgradeEventsAbi, poolEventsAbi } from '../src/events';
import * as catalog from '../src/pluginImplementations';

const POOL = '0x0000000000000000000000000000000000000011';
const FACTORY = '0x0000000000000000000000000000000000000022';
const PLUGIN = '0x0000000000000000000000000000000000000033';
const BEACON = '0x0000000000000000000000000000000000000044';
const IMPL_A = '0x0000000000000000000000000000000000000055';
const IMPL_B = '0x0000000000000000000000000000000000000066';
const CLONE = '0x0000000000000000000000000000000000000077';
const ERC1967 = '0x0000000000000000000000000000000000000088';
const INIT_HASH = '0xa18736c3ee97fe3c96c9428c0cc2a9116facec18e84f95f9da30543f8238a782';
const CODE_A = '0x6001';
const CODE_B = '0x6002';
const HASH_A = keccak256(CODE_A);
const HASH_B = keccak256(CODE_B);
const LOADED_PLUGIN = { state: {}, blockTimestamp: 100, blockNumber: 10n };

function snapshotClient(plugin: Address = PLUGIN) {
  const reads: Record<string, unknown> = {
    factory: FACTORY,
    POOL_INIT_CODE_HASH: INIT_HASH,
    globalState: [getSqrtRatioAtTick(0), 0, 100, 0, 0, true],
    liquidity: 10n ** 20n,
    tickSpacing: 60,
    prevTickGlobal: -887272,
    nextTickGlobal: 887272,
    tickTreeRoot: 0n,
    plugin,
    ticks: [0n, 0n, -887272, 887272],
    getActiveModuleNames: [],
  };
  const code: Record<string, Hex> = {
    [PLUGIN]: '0x610000',
    [IMPL_A]: CODE_A,
    [IMPL_B]: CODE_B,
    [CLONE]: `0x363d3d373d3d3d363d73${IMPL_A.slice(2)}5af43d82803e903d91602b57fd5bf3`,
    [ERC1967]: '0x610001',
  };
  const rpc = {
    readContract: vi.fn(async (call: { address: Address; functionName: string; blockNumber: bigint }) => {
      if (call.functionName === 'implementation' && call.address === BEACON) return call.blockNumber === 10n ? IMPL_A : IMPL_B;
      if (!(call.functionName in reads)) throw new Error(`Unexpected ${call.functionName}`);
      return reads[call.functionName];
    }),
    getBytecode: vi.fn(async ({ address }: { address: Address; blockNumber: bigint }) => code[address]),
    getStorageAt: vi.fn(async ({ address, slot }: { address: Address; slot: Hex; blockNumber: bigint }) => {
      if (address === PLUGIN && slot.startsWith('0xa3f0')) return padHex(BEACON, { size: 32 });
      if (address === ERC1967 && slot.startsWith('0x3608')) return padHex(IMPL_B, { size: 32 });
      return padHex(zeroAddress, { size: 32 });
    }),
    getBlock: vi.fn(async () => ({ timestamp: 100n })),
  };
  return { client: rpc as unknown as PublicClient, rpc };
}

afterEach(() => vi.restoreAllMocks());

describe('quotes selected by bytecode hashes', () => {
  it('can clear every immutable at the offsets from a compiler artifact', () => {
    const first = `0x7f${padHex(POOL, { size: 32 }).slice(2)}7f${padHex(FACTORY, { size: 32 }).slice(2)}6005` as const;
    const second = `0x7f${padHex(CLONE, { size: 32 }).slice(2)}7f${padHex(IMPL_A, { size: 32 }).slice(2)}6005` as const;
    const refs = { 1: [{ start: 1, length: 32 }], 2: [{ start: 34, length: 32 }] };
    const expected = keccak256(`0x7f${'00'.repeat(32)}7f${'00'.repeat(32)}6005`);
    expect(hashWithoutImmutables(first, refs)).toBe(expected);
    expect(hashWithoutImmutables(second, refs)).toBe(expected);
    expect(() => hashWithoutImmutables(first, { 1: [{ start: 34, length: 128 }] })).toThrow(RangeError);
  });

  it('groups direct code that differs only in the pool address operands', () => {
    const runtime = (pool: Address, fee: string): Hex => (
      `0x73${pool.slice(2)}7f${padHex(pool, { size: 32 }).slice(2)}73${FACTORY.slice(2)}60${fee}`
    );
    const a = runtime(POOL, '01');
    const b = runtime(CLONE, '01');
    expect(keccak256(a)).not.toBe(keccak256(b));
    const grouped = hashWithoutPoolAddress(a, POOL);
    expect(grouped).toBe(keccak256(runtime(zeroAddress, '01')));
    expect(hashWithoutPoolAddress(b, CLONE)).toBe(grouped);
    expect(hashWithoutPoolAddress(runtime(CLONE, '02'), CLONE)).not.toBe(grouped);
    expect(hashWithoutPoolAddress(a, IMPL_A)).toBeUndefined();
  });

  it('leaves a pool address embedded inside a different PUSH operand intact', () => {
    const code = `0x7f${'01'.repeat(12)}${POOL.slice(2)}` as const;
    expect(hashWithoutPoolAddress(code, POOL)).toBeUndefined();
    expect(hashWithoutPoolAddress(`0x73${POOL.slice(2, -2)}`, POOL)).toBeUndefined();
  });

  it('hashes direct, beacon, ERC-1967 and clone implementations at the requested block', async () => {
    const { client, rpc } = snapshotClient();
    const inspect = createPluginBytecodeReader(client, 10n);
    await expect(inspect(IMPL_A)).resolves.toMatchObject({ proxy: 'direct', implementation: IMPL_A, codeHash: HASH_A });
    await expect(inspect(PLUGIN)).resolves.toMatchObject({ proxy: 'beacon', implementation: IMPL_A, beacon: BEACON, codeHash: HASH_A });
    await expect(inspect(CLONE)).resolves.toMatchObject({ proxy: 'clone', implementation: IMPL_A, codeHash: HASH_A });
    await expect(inspect(ERC1967)).resolves.toMatchObject({ proxy: 'erc1967', implementation: IMPL_B, codeHash: HASH_B });
    expect(rpc.getBytecode.mock.calls.every(([call]) => call.blockNumber === 10n)).toBe(true);
    expect(rpc.getStorageAt.mock.calls.every(([call]) => call.blockNumber === 10n)).toBe(true);
  });

  it('checks both hashes and refuses an unknown model when a plugin hash is supplied', async () => {
    const { client } = snapshotClient();
    const options = { blockNumber: 10n };
    const descriptor = { address: POOL, poolInitCodeHash: INIT_HASH } as const;
    await expect(loadPool(client, { ...descriptor, poolInitCodeHash: HASH_A }, options)).rejects.toThrow('init code hash');
    await expect(loadPool(client, { ...descriptor, pluginCodeHash: HASH_B }, options)).rejects.toThrow('plugin hash');
    await expect(loadPool(client, { ...descriptor, pluginCodeHash: HASH_A }, options)).rejects.toThrow('No verified plugin model');

    vi.spyOn(catalog, 'verifiedPluginModel').mockReturnValue({ kind: 'default' });
    vi.spyOn(PLUGIN_KINDS.default, 'load').mockResolvedValue(LOADED_PLUGIN);
    const tracked = await loadPool(client, { ...descriptor, pluginCodeHash: HASH_A }, options);
    expect(tracked).toMatchObject({ poolInitCodeHash: INIT_HASH, version: '1.2.1', pluginKind: 'default' });
    expect(tracked.pluginBytecode?.codeHash).toBe(HASH_A);
    expect(quoteTracked(tracked, { zeroToOne: true, amountRequired: 1000n }, { blockTimestamp: 101 }).quote.amountOut).toBeGreaterThan(0n);
  });

  it('can select a verified direct family after checking the exact hash', async () => {
    const { client, rpc } = snapshotClient(IMPL_A);
    const runtime = `0x73${POOL.slice(2)}6005` as const;
    rpc.getBytecode.mockResolvedValue(runtime);
    const family = catalog.findVerifiedPluginFamily(
      '0x701a99f8328ab09423eed3d9d67a368ff9818aab50d500f5d60c2d4ea54c6139', '1.2.1',
    );
    expect(family?.quoteModel?.kind).toBe('adaptive-sliding');
    expect(catalog.findVerifiedPluginFamily(family!.poolIndependentCodeHash!, '1.3')).toBeUndefined();
    const find = vi.spyOn(catalog, 'findVerifiedPluginFamily').mockReturnValue(family);
    vi.spyOn(PLUGIN_KINDS['adaptive-sliding'], 'load').mockResolvedValue(LOADED_PLUGIN);
    const tracked = await loadPool(client, { address: POOL, requireVerifiedPlugin: true }, { blockNumber: 10n });
    expect(find).toHaveBeenCalledWith(hashWithoutPoolAddress(runtime, POOL), '1.2.1');
    expect(tracked.pluginKind).toBe('adaptive-sliding');
  });

  it('requires a verified plugin when requested without a pinned hash', async () => {
    const { client } = snapshotClient();
    const descriptor = { address: POOL, requireVerifiedPlugin: true } as const;
    const options = { blockNumber: 10n };
    await expect(loadPool(client, descriptor, options)).rejects.toThrow('No verified plugin model');
    await expect(loadPool(snapshotClient(zeroAddress).client, descriptor, options)).resolves.toMatchObject({ pluginKind: 'none' });

    vi.spyOn(catalog, 'verifiedPluginModel').mockReturnValue({ kind: 'default' });
    vi.spyOn(PLUGIN_KINDS.default, 'load').mockResolvedValue(LOADED_PLUGIN);
    await expect(loadPool(client, descriptor, options)).resolves.toMatchObject({ pluginKind: 'default' });
    await expect(loadPool(client, { ...descriptor, pluginKind: 'base-plugin-v2' }, options)).rejects.toThrow('No verified plugin model');
  });

  it('accepts a pinned pool without a plugin and preserves an explicitly supplied model', async () => {
    const descriptor = { address: POOL, poolInitCodeHash: INIT_HASH } as const;
    const options = { blockNumber: 10n };
    const bare = await loadPool(snapshotClient(zeroAddress).client, { ...descriptor, pluginCodeHash: null }, options);
    expect(bare.pluginKind).toBe('none');
    const override = await loadPool(snapshotClient().client, { ...descriptor, pluginCodeHash: HASH_A, pluginKind: 'none' }, options);
    expect(override.pluginKind).toBe('none');
    expect(override.pluginBytecode?.codeHash).toBe(HASH_A);
  });

  it('reselects the model on a beacon upgrade and rejects a changed pin atomically', async () => {
    const { client } = snapshotClient();
    vi.spyOn(catalog, 'verifiedPluginModel').mockImplementation((hash) => (
      { kind: hash === HASH_A ? 'default' : 'base-plugin-v2' }
    ));
    vi.spyOn(PLUGIN_KINDS.default, 'load').mockResolvedValue(LOADED_PLUGIN);
    vi.spyOn(PLUGIN_KINDS['base-plugin-v2'], 'load').mockResolvedValue(LOADED_PLUGIN);
    const logs = [{
      address: BEACON,
      topics: encodeEventTopics({ abi: pluginUpgradeEventsAbi, eventName: 'Upgraded', args: { implementation: IMPL_B } }),
      data: '0x',
      logIndex: 0,
    }] as unknown as Log[];
    const block = { number: 11n, timestamp: 101 };
    const tracker = await PoolTracker.create(client, { address: POOL }, { blockNumber: 10n });
    expect(tracker.addresses()).toContain(BEACON);
    await expect(tracker.handleBlock(logs, block)).resolves.toEqual(new Set(['plugin']));
    expect(tracker.state).toMatchObject({ pluginAddress: PLUGIN, pluginKind: 'base-plugin-v2', pluginBytecode: { codeHash: HASH_B } });

    const pinned = await PoolTracker.create(client, { address: POOL, pluginCodeHash: HASH_A }, { blockNumber: 10n });
    await expect(pinned.handleBlock(logs, block)).rejects.toThrow(QuoteUnavailableError);
    expect(pinned.state.blockNumber).toBe(10n);

    const strict = await PoolTracker.create(client, { address: POOL, requireVerifiedPlugin: true }, { blockNumber: 10n });
    vi.spyOn(catalog, 'verifiedPluginModel').mockImplementation((hash) => hash === HASH_A ? { kind: 'default' } : undefined);
    await expect(strict.handleBlock(logs, block)).rejects.toThrow('No verified plugin model');
    expect(strict.state.blockNumber).toBe(10n);
  });

  it('resolves a replacement plugin at the event block', async () => {
    const { client, rpc } = snapshotClient();
    const tracker = await PoolTracker.create(client, { address: POOL }, { blockNumber: 10n });
    const logs = [{
      address: POOL,
      topics: encodeEventTopics({ abi: poolEventsAbi, eventName: 'Plugin' }),
      data: encodeAbiParameters([{ type: 'address' }], [CLONE]),
      logIndex: 0,
    }] as unknown as Log[];
    await tracker.handleBlock(logs, { number: 12n, timestamp: 102 });
    expect(tracker.state).toMatchObject({ pluginAddress: CLONE, pluginBytecode: { proxy: 'clone', codeHash: HASH_A } });
    expect(tracker.addresses()).not.toContain(BEACON);
    expect(rpc.getBytecode).toHaveBeenCalledWith({ address: CLONE, blockNumber: 12n });
  });
});
