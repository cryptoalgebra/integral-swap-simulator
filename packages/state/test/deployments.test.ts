import { QuoteUnavailableError } from '@cryptoalgebra/integral-quoter';
import { zeroAddress, type Hex, type PublicClient } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import { findDeployment, listDeployments, loadPoolState, resolvePluginKind } from '../src';

const poolAddress = '0x0000000000000000000000000000000000000001';
const factoryAddress = '0x0000000000000000000000000000000000000002';

function poolClient(initCodeHash: Hex) {
  const results: Record<string, unknown> = {
    factory: factoryAddress,
    POOL_INIT_CODE_HASH: initCodeHash,
    globalState: [1n << 96n, 0, 100, 0, 0, true],
    liquidity: 0n,
    tickSpacing: 60,
    prevTickGlobal: -887272,
    nextTickGlobal: 887272,
    tickTreeRoot: 0n,
    plugin: zeroAddress,
    ticks: [0n, 0n, -887272, 887272],
  };
  const readContract = vi.fn(async (call: { address: string; functionName: string; blockNumber: bigint }) => {
    if (!(call.functionName in results)) throw new Error(`Unexpected call to ${call.functionName}`);
    return results[call.functionName];
  });
  const client = { readContract } as unknown as PublicClient;
  return { client, readContract };
}

describe('deployments', () => {
  it('reads the registry', () => {
    const all = listDeployments();
    expect(all.length).toBeGreaterThan(30);
    const quickswap = all.find((d) => d.name === 'QuickSwap V4' && d.network === 'Base')!;
    expect(quickswap.version).toBe('1.2.1');
    expect(findDeployment(quickswap.factory.toLowerCase())?.name).toBe('QuickSwap V4');
  });

  it.each([
    ['Swapsicle', '0x177d5fbf994f4d130c008797563306f1a168dc689f81b2fa23b4396931014d91', '1.0'],
    ['Nest and Alandale', '0xe4894f29e2491e531db85584561de8b8869774d41313c860cf4089d80a51d8a4', '1.0'],
    ['Blackhole and Supernova', '0xeaa3eea3233916c82fe1281a51bd9cde844b7c4673c0714ca0028a57f5634752', '1.2.2'],
    ['SparkDEX', '0x28ca930dce4183e0e1f76abe6e52699579ae7beaeab98fac2b94e33c213f7d4a', '1.2.2'],
  ] as const)('uses the %s init code hash at the snapshot block', async (_partner, hash, version) => {
    const { client, readContract } = poolClient(hash);
    const loaded = await loadPoolState(client, poolAddress, { blockNumber: 123n });
    expect(loaded.version).toBe(version);
    expect(readContract).toHaveBeenNthCalledWith(1, expect.objectContaining({ address: poolAddress, functionName: 'factory' }));
    expect(readContract).toHaveBeenNthCalledWith(2, expect.objectContaining({ address: factoryAddress, functionName: 'POOL_INIT_CODE_HASH' }));
    expect(readContract.mock.calls.every(([call]) => call.blockNumber === 123n)).toBe(true);
  });

  it('requires an explicit version for an unknown init code hash', async () => {
    const { client, readContract } = poolClient(`0x${'0'.repeat(64)}`);
    await expect(loadPoolState(client, poolAddress, { blockNumber: 123n })).rejects.toThrow(QuoteUnavailableError);
    expect(readContract).toHaveBeenCalledTimes(2);

    readContract.mockClear();
    const loaded = await loadPoolState(client, poolAddress, '1.2.3', { blockNumber: 123n });
    expect(loaded.version).toBe('1.2.3');
    expect(readContract.mock.calls.some(([call]) => call.functionName === 'factory')).toBe(false);
  });

  it('maps modules to plugin kinds', () => {
    expect(resolvePluginKind('1.0', ['Dynamic Fee', 'TWAP Oracle', 'Farming']).kind).toBe('base-plugin-v1');
    expect(resolvePluginKind('1.2.2', ['Dynamic Fee', 'TWAP Oracle', 'Farming', 'Safety Switch', 'Limit Order']).kind).toBe('default');
    expect(resolvePluginKind('1.2.2', ['Dynamic Fee', 'TWAP Oracle', 'MEVX']).note).toContain('MEVX');
    expect(resolvePluginKind('1.2.1', ['Dynamic Fee', 'TWAP Oracle', 'Sliding Fee']).kind).toBe('unsupported');
    expect(resolvePluginKind('1.2.3', ['Dynamic Fee', 'Fee Override']).kind).toBe('unsupported');
    expect(resolvePluginKind(undefined, ['Dynamic Fee']).kind).toBe('unsupported');
    expect(resolvePluginKind('1.3', ['Volatility Oracle Plugin', 'Dynamic Fee Plugin', 'Farming Proxy Plugin', 'ALM', 'Security Plugin']).kind).toBe('default');
  });

  it('every Integral deployment gets a kind or a reason', () => {
    for (const d of listDeployments()) {
      if (d.plugin.kind === 'unsupported') expect(d.plugin.note, d.name).toBeTruthy();
    }
    // verified against live quotes
    expect(listDeployments().find((d) => d.name === 'Cypher')!.plugin.kind).toBe('base-plugin-v2');
    expect(listDeployments().find((d) => d.name === 'Camelot AMMv4')!.plugin.kind).toBe('adaptive-sliding');
    // the registry lists sliding fee for Hydrex, live pools are resolved per pool
    expect(listDeployments().find((d) => d.name === 'Hydrex')!.plugin.kind).toBe('unsupported');
  });
});
