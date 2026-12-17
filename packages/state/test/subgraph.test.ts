import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchPoolsFromSubgraph, fetchSubgraphPoolAddresses, listDeployments } from '../src';

const token = (id: string) => ({ id, symbol: id.slice(-4), decimals: '18' });
const pool = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  tickSpacing: '60',
  totalValueLockedUSD: '1000.5',
  token0: token('0x0000000000000000000000000000000000000001'),
  token1: token('0x0000000000000000000000000000000000000002'),
  ...extra,
});

function mockFetch(responses: unknown[]) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: { body: string }) => {
      calls.push(JSON.parse(init.body).query);
      return { json: async () => responses.shift() };
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

const deployment = listDeployments().find((d) => d.name === 'QuickSwap V4' && d.network === 'Base')!;

describe('fetchPoolsFromSubgraph', () => {
  it('resolves the plugin kind per pool from the reported modules', async () => {
    mockFetch([
      {
        data: {
          pools: [
            pool('0xa', { deployer: '0x0000000000000000000000000000000000000000', plugin: { id: '0xp', activeModules: ['Volatility Oracle Plugin', 'Dynamic Fee Plugin'] } }),
            pool('0xb', { deployer: '0x0000000000000000000000000000000000000000', plugin: { id: '0xq', activeModules: ['Dynamic Fee Plugin', 'Fee Override Plugin'] } }),
            pool('0xc', { deployer: '0x00000000000000000000000000000000000000cc', plugin: null }),
            pool('0xd', { deployer: '0x0000000000000000000000000000000000000000', plugin: null }),
          ],
        },
      },
    ]);
    const pools = await fetchPoolsFromSubgraph(deployment, { url: 'http://subgraph' });
    expect(pools.map((p) => p.plugin.kind)).toEqual(['default', 'unsupported', 'none', deployment.plugin.kind]);
    // unsupported pools are tracked without a model
    expect(pools[1].pluginKind).toBe('none');
    expect(pools[0]).toMatchObject({ version: '1.2.1', tickSpacing: 60, tvlUSD: 1000.5 });
  });

  it('falls back to the old schema without deployer and plugin', async () => {
    const calls = mockFetch([{ errors: [{ message: 'Type `Pool` has no field `deployer`' }] }, { data: { pools: [pool('0xa')] } }]);
    const pools = await fetchPoolsFromSubgraph(deployment, { url: 'http://subgraph' });
    expect(calls).toHaveLength(2);
    expect(calls[1]).not.toContain('deployer');
    expect(pools[0].plugin).toEqual(deployment.plugin);
  });

  it('pages by 1000 up to the limit', async () => {
    const page = (n: number, from: number) => ({ data: { pools: Array.from({ length: n }, (_, i) => pool(`0x${(from + i).toString(16)}`)) } });
    const calls = mockFetch([page(1000, 0), page(300, 1000)]);
    const pools = await fetchPoolsFromSubgraph(deployment, { url: 'http://subgraph', limit: 1500 });
    expect(pools).toHaveLength(1300);
    expect(calls).toHaveLength(2);
  });

  it('needs an Integral deployment and a subgraph', async () => {
    const legacy = listDeployments().find((d) => !d.version)!;
    await expect(fetchPoolsFromSubgraph(legacy)).rejects.toThrow('not an Integral');
    await expect(fetchPoolsFromSubgraph({ ...deployment, subgraph: undefined })).rejects.toThrow('no subgraph');
  });
});

it('pages through all pool addresses at a fixed indexed block', async () => {
  const pools = Array.from({ length: 1001 }, (_, i) => ({ id: `0x${(i + 1).toString(16).padStart(40, '0')}` }));
  mockFetch([
    { data: { _meta: { block: { number: 123 }, hasIndexingErrors: false } } },
    { data: { pools: pools.slice(0, 1000) } },
    { data: { pools: pools.slice(1000) } },
  ]);
  const result = await fetchSubgraphPoolAddresses('http://subgraph');
  expect(result).toEqual({ blockNumber: 123n, addresses: pools.map((pool) => pool.id) });
  const fetchCalls = vi.mocked(fetch).mock.calls;
  expect(JSON.parse(String(fetchCalls[1][1]?.body)).variables).toEqual({ block: 123, after: '' });
  expect(JSON.parse(String(fetchCalls[2][1]?.body)).variables).toEqual({ block: 123, after: pools[999].id });
});

it('restarts pagination when the next indexer has not reached the advertised block', async () => {
  const firstPage = Array.from({ length: 1000 }, (_, i) => ({ id: `0x${(i + 1).toString(16).padStart(40, '0')}` }));
  mockFetch([
    { data: { _meta: { block: { number: 123 }, hasIndexingErrors: false } } },
    { data: { pools: firstPage } },
    { errors: [{ message: 'Unavailable(missing block: 123, latest: 110)' }] },
    { data: { pools: [firstPage[0]] } },
  ]);
  expect(await fetchSubgraphPoolAddresses('http://subgraph')).toEqual({ blockNumber: 110n, addresses: [firstPage[0].id] });
  const fetchCalls = vi.mocked(fetch).mock.calls;
  expect(JSON.parse(String(fetchCalls[3][1]?.body)).variables).toEqual({ block: 110, after: '' });
});
