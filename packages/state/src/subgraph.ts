import type { IntegralVersion } from '@cryptoalgebra/integral-quoter';
import type { Address } from 'viem';
import { resolvePluginKind, type Deployment, type PluginResolution } from './deployments';
import type { PoolDescriptor } from './tracker';

export interface SubgraphPool extends PoolDescriptor {
  version: IntegralVersion;
  token0: { address: Address; symbol: string; decimals: number };
  token1: { address: Address; symbol: string; decimals: number };
  tickSpacing: number;
  tvlUSD: number;
  /** pool deployer, zero for pools of the main deployer. Missing on older subgraphs. */
  deployer?: Address;
  /** plugin modules reported by the subgraph. Missing on older subgraphs. */
  activeModules?: string[];
  plugin: PluginResolution;
}

export interface FetchPoolsOptions {
  /** subgraph URL, defaults to the deployment one with `apiKey` filled in */
  url?: string;
  apiKey?: string;
  /** pools below this TVL are skipped. Default 0. */
  minTvlUSD?: number;
  /** max pools, by TVL descending. Default 1000. */
  limit?: number;
}

const FULL_FIELDS = 'deployer plugin { id activeModules }';
const ZERO = '0x0000000000000000000000000000000000000000';

async function query(url: string, body: string, variables: Record<string, unknown>): Promise<any> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: body, variables }),
    signal: AbortSignal.timeout(45_000),
  });
  if (res.ok === false) throw new Error(`Subgraph HTTP ${res.status}`);
  const json: any = await res.json();
  if (json.errors?.length) throw new Error(json.errors.map((e: any) => e.message).join('; '));
  return json.data;
}

/** Returns every indexed pool address, including empty pools, from one subgraph block. */
export async function fetchSubgraphPoolAddresses(url: string): Promise<{ blockNumber: bigint; addresses: Address[] }> {
  const { _meta } = await query(url, '{ _meta { block { number } hasIndexingErrors } }', {});
  let block = _meta?.block?.number;
  if (!Number.isSafeInteger(block) || block < 0 || _meta.hasIndexingErrors) {
    throw new Error('Subgraph has no healthy indexed block');
  }
  for (let attempts = 0; ; attempts++) {
    try {
      return { blockNumber: BigInt(block), addresses: await fetchPoolIdsAt(url, block) };
    } catch (error) {
      // The gateway can route subsequent pages to indexers that lag behind the one that answered _meta.
      const message = error instanceof Error ? error.message : '';
      const available = [...message.matchAll(/missing block:\s*\d+,\s*latest:\s*(\d+)/gi)].map((match) => Number(match[1]));
      const fallback = Math.max(...available);
      if (attempts === 2 || !Number.isSafeInteger(fallback) || fallback >= block) throw error;
      block = fallback;
    }
  }
}

async function fetchPoolIdsAt(url: string, block: number): Promise<Address[]> {
  const addresses: Address[] = [];
  let after = '';
  while (true) {
    const data = await query(url, `query($block: Int!, $after: ID!) {
      pools(first: 1000, orderBy: id, orderDirection: asc, block: { number: $block }, where: { id_gt: $after }) { id }
    }`, { block, after });
    const page: { id: Address }[] = data.pools;
    for (const { id } of page) {
      if (!/^0x[0-9a-f]{40}$/i.test(id) || id <= after) throw new Error('Invalid pool cursor from subgraph');
      addresses.push(id);
      after = id;
    }
    if (page.length < 1000) return addresses;
  }
}

/**
 * Lists the pools of a deployment from its subgraph, by TVL. The plugin kind of each pool comes from the
 * plugin modules the subgraph reports, else from the deployment. Pools of custom pool deployers without
 * module data get `none`: their plugin is not known, so only pools whose plugin cannot change the swap quote.
 */
export async function fetchPoolsFromSubgraph(deployment: Deployment, options: FetchPoolsOptions = {}): Promise<SubgraphPool[]> {
  if (!deployment.version) throw new Error(`${deployment.name} is not an Integral deployment`);
  const url = options.url ?? deployment.subgraph?.replace('<API_KEY>', options.apiKey ?? '');
  if (!url) throw new Error(`${deployment.name} has no subgraph`);
  const limit = options.limit ?? 1000;
  const minTvl = String(options.minTvlUSD ?? 0);

  const run = async (extra: string) => {
    const pools: any[] = [];
    while (pools.length < limit) {
      const first = Math.min(1000, limit - pools.length);
      const data = await query(
        url,
        `query($first: Int!, $skip: Int!, $minTvl: BigDecimal!) {
          pools(first: $first, skip: $skip, orderBy: totalValueLockedUSD, orderDirection: desc, where: { totalValueLockedUSD_gt: $minTvl }) {
            id tickSpacing totalValueLockedUSD
            token0 { id symbol decimals } token1 { id symbol decimals }
            ${extra}
          }
        }`,
        { first, skip: pools.length, minTvl },
      );
      pools.push(...data.pools);
      if (data.pools.length < first) break;
    }
    return pools;
  };
  let raw: any[];
  try {
    raw = await run(FULL_FIELDS);
  } catch {
    raw = await run(''); // older schema without deployer and plugin
  }

  return raw.map((p): SubgraphPool => {
    const deployer: Address | undefined = p.deployer ?? undefined;
    const custom = deployer !== undefined && deployer.toLowerCase() !== ZERO;
    const activeModules: string[] | undefined = p.plugin?.activeModules?.length ? p.plugin.activeModules : undefined;
    let plugin: PluginResolution;
    if (activeModules) plugin = resolvePluginKind(deployment.version, activeModules);
    else if (custom) plugin = { kind: 'none', note: 'custom pool deployer without module data' };
    else plugin = deployment.plugin;
    return {
      address: p.id,
      version: deployment.version!,
      pluginKind: plugin.kind === 'unsupported' ? 'none' : plugin.kind,
      plugin,
      token0: { address: p.token0.id, symbol: p.token0.symbol, decimals: Number(p.token0.decimals) },
      token1: { address: p.token1.id, symbol: p.token1.symbol, decimals: Number(p.token1.decimals) },
      tickSpacing: Number(p.tickSpacing),
      tvlUSD: Number(p.totalValueLockedUSD),
      deployer,
      activeModules,
    };
  });
}
