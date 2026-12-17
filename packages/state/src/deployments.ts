import { QuoteUnavailableError, type IntegralVersion } from '@cryptoalgebra/integral-quoter';
import type { Address, PublicClient } from 'viem';
import registry from './data/algebra-dexes.json';
import type { PluginKind } from './pluginKinds';

/** One entry of algebra-dexes.json (cryptoalgebra/algebra-integrations). */
interface RegistryEntry {
  name: string;
  network: string;
  algebraVersion: string;
  initCodeHash: string;
  deployedAt: string;
  addresses: {
    poolDeployer: Address;
    factory: Address;
    swapRouter: Address;
    quoter: Address;
    quoterV2: Address | null;
    customPoolDeployers: Address[] | null;
  };
  defaultPluginModules: string[];
  subgraph: string | null;
}

export interface PluginResolution {
  kind: PluginKind | 'unsupported';
  /** why the kind was chosen, or what limits the exactness of the quotes */
  note?: string;
}

export interface Deployment {
  name: string;
  network: string;
  /** undefined for Algebra V1 / V1.9, which this library does not support */
  version?: IntegralVersion;
  factory: Address;
  poolDeployer: Address;
  customPoolDeployers: Address[];
  swapRouter: Address;
  initCodeHash: string;
  /** plugin modules of the default plugin, as listed in the registry */
  modules: string[];
  /** subgraph URL with an `<API_KEY>` placeholder */
  subgraph?: string;
  /** plugin kind of pools from the main pool deployer */
  plugin: PluginResolution;
}

const INTEGRAL_VERSIONS: Record<string, IntegralVersion> = {
  'Integral 1.0': '1.0',
  'Integral 1.1': '1.1',
  'Integral 1.2': '1.2',
  'Integral 1.2.1': '1.2.1',
  'Integral 1.2.2': '1.2.2',
  'Integral 1.2.3': '1.2.3',
  'Integral 1.3': '1.3',
};

/**
 * Compositions checked against live pools. Keyed by `network:name`.
 * Anything with sliding fee needs an entry here: each customer branch wires it its own way.
 * Hydrex is not here: its registry entry lists sliding fee, but the live Base pools run the default
 * modules (getActiveModuleNames), so per-pool detection decides.
 */
const VERIFIED: Record<string, PluginResolution> = {
  'Ethereum:Cypher': {
    kind: 'base-plugin-v2',
    note: 'sliding fee from the last oracle tick, as AlgebraBasePluginV2 (matched live quotes on the WETH/USDC pool)',
  },
  'Arbitrum:Camelot AMMv4': {
    kind: 'adaptive-sliding',
    note: 'adaptive fee as the sliding fee base (matched live quotes on the WETH/USDC pool)',
  },
};

/** Module names normalized to the names the registry uses. */
function normalizeModule(name: string): string {
  const n = name.toLowerCase();
  if (n.includes('sliding')) return 'Sliding Fee';
  if (n.includes('dynamic') || n.includes('adaptive')) return 'Dynamic Fee';
  if (n.includes('oracle') || n.includes('twap')) return 'TWAP Oracle';
  if (n.includes('farming')) return 'Farming';
  if (n.includes('security') || n.includes('safety')) return 'Safety Switch';
  if (n.includes('mevx')) return 'MEVX';
  if (n.includes('discount')) return 'Fee Discount';
  if (n.includes('reflex')) return 'Reflex';
  if (n.includes('limit')) return 'Limit Order';
  if (n.includes('override')) return 'Fee Override';
  if (n === 'alm' || n.includes('alm ')) return 'ALM';
  return name;
}

/** Modules that act only after the swap math (afterSwap) or only on mints, so they do not change quotes. */
const NEUTRAL = new Set(['TWAP Oracle', 'Farming', 'Limit Order', 'ALM', 'Safety Switch']);
/** Modules that change the fee only for some senders. Quotes stay exact for everyone else. */
const SENDER_DEPENDENT: Record<string, string> = {
  MEVX: 'swaps sent by the MEVX router pay a fee of 1',
  Reflex: 'swaps sent by the Reflex router pay a fee of 1',
  'Fee Discount': 'whitelisted tx.origin addresses get a discount',
};

/** The plugin kind for a set of modules, or `unsupported` with the reason. */
export function resolvePluginKind(version: IntegralVersion | undefined, modules: readonly string[], key?: string): PluginResolution {
  if (!version) return { kind: 'unsupported', note: 'Algebra V1 / V1.9 pools are not supported' };
  if (key && VERIFIED[key]) return VERIFIED[key];
  const names = new Set(modules.map(normalizeModule));
  if (names.size === 0) return { kind: 'none' };
  if (names.has('Sliding Fee')) return { kind: 'unsupported', note: 'sliding fee composition is not verified for this deployment' };
  if (names.has('Fee Override')) return { kind: 'unsupported', note: 'Fee Override requires a verified implementation hash' };
  const unknown = [...names].filter((m) => m !== 'Dynamic Fee' && !NEUTRAL.has(m) && !SENDER_DEPENDENT[m]);
  if (unknown.length) return { kind: 'unsupported', note: `no model for ${unknown.join(', ')}` };
  if (!names.has('Dynamic Fee')) return { kind: 'none' };
  const limits = [...names].filter((m) => SENDER_DEPENDENT[m]).map((m) => SENDER_DEPENDENT[m]);
  return {
    kind: version === '1.0' || version === '1.1' ? 'base-plugin-v1' : 'default',
    note: limits.length ? `exact except: ${limits.join('; ')}` : undefined,
  };
}

const DEPLOYMENTS: Deployment[] = (registry as RegistryEntry[]).map((e) => {
  const version = INTEGRAL_VERSIONS[e.algebraVersion];
  return {
    name: e.name,
    network: e.network,
    version,
    factory: e.addresses.factory,
    poolDeployer: e.addresses.poolDeployer,
    customPoolDeployers: e.addresses.customPoolDeployers ?? [],
    swapRouter: e.addresses.swapRouter,
    initCodeHash: e.initCodeHash,
    modules: e.defaultPluginModules,
    subgraph: e.subgraph ?? undefined,
    plugin: resolvePluginKind(version, e.defaultPluginModules, `${e.network}:${e.name}`),
  };
});

/** All Algebra deployments from the algebra-integrations registry. */
export function listDeployments(): readonly Deployment[] {
  return DEPLOYMENTS;
}

/** Finds a deployment by its factory or pool deployer address. */
export function findDeployment(address: string): Deployment | undefined {
  const a = address.toLowerCase();
  return DEPLOYMENTS.find(
    (d) =>
      d.factory.toLowerCase() === a || d.poolDeployer.toLowerCase() === a || d.customPoolDeployers.some((c) => c.toLowerCase() === a),
  );
}

const activeModulesAbi = [
  { type: 'function', name: 'getActiveModuleNames', stateMutability: 'pure', inputs: [], outputs: [{ type: 'string[]' }] },
] as const;

const slidingV2Abi = [
  { type: 'function', name: 's_feeFactors', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint128' }, { type: 'uint128' }] },
] as const;
const poolFactoryAbi = [{ type: 'function', name: 'factory', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] }] as const;
const poolInitCodeHashAbi = [
  { type: 'function', name: 'POOL_INIT_CODE_HASH', stateMutability: 'view', inputs: [], outputs: [{ type: 'bytes32' }] },
] as const;

/** Factory constants for the pinned Algebra releases and reviewed partner builds. */
const CORE_VERSIONS_BY_HASH = new Map<string, IntegralVersion>([
  // Releases pinned in tests/parity/artifacts.manifest.json.
  ['0xf96d2474815c32e070cd63233f06af5413efc5dcb430aee4ff18cc29007c562d', '1.0'],
  ['0x4b9e4a8044ce5695e06fce9421a63b6f5c3db8a561eebb30ea4c775469e36eaf', '1.1'],
  ['0xb3fc09be5eb433d99b1ec89fd8435aaf5ffea75c1879e19028aa2414a14b3c85', '1.2'],
  ['0xa18736c3ee97fe3c96c9428c0cc2a9116facec18e84f95f9da30543f8238a782', '1.2.1'],
  ['0x62441ebe4e4315cf3d49d5957f94d66b253dbabe7006f34ad7f70947e60bf15c', '1.2.2'],
  ['0xba2ea717bf4070dbd310b812ecdc46d08e90acf2c57a8b9da803c4c1d40dd23c', '1.3'],
  // Swapsicle on Telos and Mantle. Early Integral core with different vault wiring and optimizer settings.
  ['0x177d5fbf994f4d130c008797563306f1a168dc689f81b2fa23b4396931014d91', '1.0'],
  // Nest and Alandale. The pool uses a shorter community fee transfer interval.
  ['0xe4894f29e2491e531db85584561de8b8869774d41313c860cf4089d80a51d8a4', '1.0'],
  // Blackhole and Supernova. Different initial fee, tick spacing and fee transfer interval.
  ['0xeaa3eea3233916c82fe1281a51bd9cde844b7c4673c0714ca0028a57f5634752', '1.2.2'],
  // SparkDEX on Flare. The pool adds a factory-only call for FTSO delegation.
  ['0x28ca930dce4183e0e1f76abe6e52699579ae7beaeab98fac2b94e33c213f7d4a', '1.2.2'],
]);

export async function readPoolFactory(client: PublicClient, pool: Address, blockNumber?: bigint): Promise<Address> {
  return client.readContract({ address: pool, abi: poolFactoryAbi, functionName: 'factory', blockNumber });
}

export async function readPoolInitCodeHash(client: PublicClient, factory: Address, blockNumber: bigint) {
  return client.readContract({ address: factory, abi: poolInitCodeHashAbi, functionName: 'POOL_INIT_CODE_HASH', blockNumber });
}

/** Selects a core adapter by the factory's pool init code hash. */
export function resolvePoolVersion(initCodeHash: string): IntegralVersion {
  const hash = initCodeHash.toLowerCase();
  const coreVersion = CORE_VERSIONS_BY_HASH.get(hash);
  if (coreVersion) return coreVersion;
  const versions = new Set<IntegralVersion>();
  for (const deployment of DEPLOYMENTS) {
    if (deployment.initCodeHash.toLowerCase() !== hash || !deployment.version) continue;
    // Both patches use the same swap rules, including when they share an init code hash.
    versions.add(deployment.version === '1.2.3' ? '1.2.2' : deployment.version);
  }
  if (versions.size === 1) return [...versions][0];

  const reason = versions.size ? 'Ambiguous' : 'Unknown';
  throw new QuoteUnavailableError(`${reason} pool init code hash ${hash}. Pass an explicit Integral version.`);
}

/**
 * The plugin kind of a live plugin:
 * 1. from `getActiveModuleNames()`, which the upgradeable plugins of 1.2.x and 1.3 have;
 * 2. else, for a sliding fee plugin (it has `s_feeFactors()`), from the verified entry of the pool's deployment,
 *    found through `pool.factory()`. Sliding fee plugins are wired differently per deployment, so without a
 *    verified entry the result is `unsupported`;
 * 3. else undefined: a plugin without a module list, the default plugin of the version is the best guess.
 */
export async function detectPluginKind(
  client: PublicClient,
  plugin: Address,
  version: IntegralVersion,
  blockNumber?: bigint,
  pool?: Address,
): Promise<(PluginResolution & { modules: string[] }) | undefined> {
  if (/^0x0{40}$/i.test(plugin)) return { kind: 'none', modules: [] };
  try {
    const modules = await client.readContract({ address: plugin, abi: activeModulesAbi, functionName: 'getActiveModuleNames', blockNumber });
    return { ...resolvePluginKind(version, modules), modules: [...modules] };
  } catch {
    // no module list
  }
  try {
    await client.readContract({ address: plugin, abi: slidingV2Abi, functionName: 's_feeFactors', blockNumber });
  } catch {
    return undefined;
  }
  const deployment = pool ? findDeployment(await readPoolFactory(client, pool, blockNumber)) : undefined;
  const verified = deployment ? VERIFIED[`${deployment.network}:${deployment.name}`] : undefined;
  return {
    ...(verified ?? { kind: 'unsupported', note: 'sliding fee plugin of an unverified deployment' }),
    modules: ['Sliding Fee'],
  };
}
