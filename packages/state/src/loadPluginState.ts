import type { IntegralVersion } from '@cryptoalgebra/integral-quoter';
import {
  WINDOW,
  type AdaptiveSlidingState,
  type BasePluginV2State,
  type DefaultPluginState,
  type NamiPluginState,
  type OracleSecurityState,
  type SecurityStatus,
  type SlidingFeeState,
  type ThenaPluginState,
  type Timepoint,
  type VolatilityOracleState,
} from '@cryptoalgebra/integral-quoter-plugins';
import { keccak256, zeroAddress, type Address, type PublicClient } from 'viem';
import { defaultPluginAbi, namiPluginAbi, securityRegistryAbi, slidingFeeAbi, thenaPluginAbi } from './abi';
import { createReader, type ReadOptions, type Reader } from './reader';

export interface LoadPluginStateOptions extends ReadOptions {
  /** how far past the loaded block quotes may go, in seconds. Default 1 hour. */
  horizonSeconds?: number;
  /** load the whole 24h oracle window when it holds at most this many timepoints. Default 2000. */
  maxFullWindow?: number;
  /**
   * Slots loaded after the last timepoint when the array has wrapped. Each write reads the next two
   * (the oldest timepoints), so this many writes can be replayed without a re-read. Default 256.
   */
  aheadSlots?: number;
  /** Transaction origins whose fee discounts are loaded for origin-dependent plugins. */
  discountOrigins?: readonly Address[];
}

export interface LoadedPluginState<S> {
  state: S;
  /** set when the plugin has a safety switch with a registry */
  securityRegistry?: Address;
  blockTimestamp: number;
  blockNumber: bigint;
}

const U16 = 65536;
const SAMPLES = 32;
const NYSE_FEE_SOURCE_HASH = '0xc5acf717d256fdd2d629a86a8c265b041585fa04e3d438d97c62614c30654995';

async function readAdaptiveFeeConfig(read: Reader, plugin: Address): Promise<DefaultPluginState['feeConfig']> {
  const [values] = await read([{ address: plugin, abi: defaultPluginAbi, functionName: 'feeConfig' }]);
  const [alpha1, alpha2, beta1, beta2, gamma1, gamma2, baseFee] = values.map(Number);
  return { alpha1, alpha2, beta1, beta2, gamma1, gamma2, baseFee };
}

function toTimepoint(raw: readonly unknown[]): Timepoint {
  return {
    initialized: raw[0] as boolean,
    blockTimestamp: Number(raw[1]),
    tickCumulative: raw[2] as bigint,
    volatilityCumulative: raw[3] as bigint,
    tick: Number(raw[4]),
    averageTick: Number(raw[5]),
    windowStartIndex: Number(raw[6]),
  };
}

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, k) => from + k);
}

/**
 * Loads the volatility oracle of a plugin: pointers plus the timepoints that swaps in
 * [now, now + horizon] read. The getters are the same in every plugin generation.
 */
export async function loadVolatilityOracleState(
  read: Reader,
  plugin: Address,
  now: number,
  options: Pick<LoadPluginStateOptions, 'horizonSeconds' | 'maxFullWindow' | 'aheadSlots'> = {},
): Promise<VolatilityOracleState> {
  const call = (functionName: string, args?: readonly unknown[]) => ({ address: plugin, abi: defaultPluginAbi, functionName, args });
  const horizon = options.horizonSeconds ?? 3600;
  const [timepointIndex, lastTimepointTimestamp, isInitialized] = await read([
    call('timepointIndex'),
    call('lastTimepointTimestamp'),
    call('isInitialized'),
  ]);

  const timepoints = new Map<number, Timepoint>();
  const fetch = async (indexes: number[]) => {
    const wanted = [...new Set(indexes.map((i) => ((i % U16) + U16) % U16))].filter((i) => !timepoints.has(i));
    const raw = await read(wanted.map((i) => call('timepoints', [BigInt(i)])));
    wanted.forEach((i, k) => timepoints.set(i, toTimepoint(raw[k])));
  };
  const ts = async (virtual: number) => {
    await fetch([virtual]);
    return timepoints.get(virtual % U16)!.blockTimestamp;
  };

  const last = Number(timepointIndex);
  // the last one, the oldest candidates, and a few next slots for writes in later blocks
  await fetch([last, 0, last + 1, last + 2, last + 3]);
  const wrapped = timepoints.get((last + 1) % U16)!.initialized;
  if (!wrapped) for (let i = last + 1; i <= last + 3; i++) timepoints.delete(i % U16);
  else await fetch(range(last + 1, last + (options.aheadSlots ?? 256)));

  // timepoints in [windowStart, last] hold the 24h window the swaps search
  const windowStart = timepoints.get(last)!.windowStartIndex;
  const right = windowStart <= last ? last : last + U16; // virtual index
  if (right - windowStart + 1 <= (options.maxFullWindow ?? 2000)) {
    await fetch(range(windowStart, right));
  } else {
    // only the timepoints around `t - WINDOW` for t in [now, now + horizon]
    const lo = await bracketStart(fetch, ts, windowStart, right, now - WINDOW);
    const hi = await bracketStart(fetch, ts, lo, right, now + horizon - WINDOW);
    await fetch(range(lo, Math.min(hi + 1, right)));
  }

  return { timepointIndex: last, lastTimepointTimestamp: Number(lastTimepointTimestamp), isInitialized, wrapped, timepoints };
}

/** The greatest virtual index in [left, right] with timestamp <= target, found with batched k-ary search. */
async function bracketStart(
  fetch: (indexes: number[]) => Promise<void>,
  ts: (virtual: number) => Promise<number>,
  left: number,
  right: number,
  target: number,
): Promise<number> {
  let lo = left;
  let hi = right;
  if ((await ts(lo)) > target) return lo;
  while (hi - lo > SAMPLES) {
    const step = Math.ceil((hi - lo) / SAMPLES);
    const points = range(0, SAMPLES).map((k) => Math.min(lo + k * step, hi));
    await fetch(points);
    let newLo = lo;
    let newHi = hi;
    for (const p of points) {
      if ((await ts(p)) <= target) newLo = p;
      else {
        newHi = p;
        break;
      }
    }
    [lo, hi] = [newLo, newHi];
  }
  await fetch(range(lo, hi));
  let found = lo;
  for (let p = lo; p <= hi; p++) if ((await ts(p)) <= target) found = p;
  return found;
}

/** The security registry of a plugin with a safety switch, and the pool status in it. */
export async function readSecurity(
  read: Reader,
  client: PublicClient,
  plugin: Address,
  pool: Address,
): Promise<{ registry?: Address; status?: SecurityStatus }> {
  let registry: Address;
  try {
    [registry] = await read([{ address: plugin, abi: defaultPluginAbi, functionName: 'getSecurityRegistry' }]);
  } catch {
    return {}; // the plugin has no safety switch
  }
  if (/^0x0{40}$/i.test(registry)) return {};
  const { result } = await client.simulateContract({
    address: registry,
    abi: securityRegistryAbi,
    functionName: 'getPoolStatus',
    args: [pool],
    blockNumber: read.blockNumber,
  });
  return { registry, status: Number(result) as SecurityStatus };
}

async function blockContext(client: PublicClient, options: ReadOptions) {
  const read = await createReader(client, options);
  const block = await client.getBlock({ blockNumber: read.blockNumber });
  return { read, now: Number(block.timestamp) };
}

/**
 * State of the default plugin: AlgebraBasePluginV1 (1.0, 1.1) or the 1.2.x / 1.3 default plugins.
 */
export async function loadDefaultPluginState(
  client: PublicClient,
  plugin: Address,
  pool: Address,
  version: IntegralVersion,
  options: LoadPluginStateOptions = {},
): Promise<LoadedPluginState<DefaultPluginState>> {
  return readAdaptiveFeeState(client, plugin, pool, options, version !== '1.0' && version !== '1.1');
}

export async function loadAdaptiveStoredFeeState(
  client: PublicClient,
  plugin: Address,
  pool: Address,
  options: LoadPluginStateOptions = {},
): Promise<LoadedPluginState<DefaultPluginState>> {
  return readAdaptiveFeeState(client, plugin, pool, options, true);
}

async function readAdaptiveFeeState(
  client: PublicClient,
  plugin: Address,
  pool: Address,
  options: LoadPluginStateOptions,
  hasSafetySwitch: boolean,
): Promise<LoadedPluginState<DefaultPluginState>> {
  const { read, now } = await blockContext(client, options);
  const oracle = await loadVolatilityOracleState(read, plugin, now, options);
  const feeConfig = await readAdaptiveFeeConfig(read, plugin);
  const security = hasSafetySwitch ? await readSecurity(read, client, plugin, pool) : {};
  return {
    state: {
      oracle,
      feeConfig,
      securityStatus: security.status,
    },
    securityRegistry: security.registry,
    blockTimestamp: now,
    blockNumber: read.blockNumber,
  };
}

export async function loadNamiPluginState(
  client: PublicClient,
  plugin: Address,
  options: LoadPluginStateOptions = {},
): Promise<LoadedPluginState<NamiPluginState>> {
  const { read, now } = await blockContext(client, options);
  const call = (functionName: string) => ({ address: plugin, abi: namiPluginAbi, functionName });
  const [oracle, feeConfig, [bounds, feeOverride, [source, sourceEnabled], mevxExecutor]] = await Promise.all([
    loadVolatilityOracleState(read, plugin, now, options),
    readAdaptiveFeeConfig(read, plugin),
    read(['feeBounds', 'feeOverride', 'feeSource', 'getMevxExecutor'].map(call)),
  ]);
  let feeSource: NamiPluginState['feeSource'];
  let segmentFees: number[] = [];
  if (sourceEnabled) {
    const code = await client.getBytecode({ address: source, blockNumber: read.blockNumber });
    feeSource = code && keccak256(code) === NYSE_FEE_SOURCE_HASH ? 'nyse' : 'unknown';
    const [fees] = await read([call('segmentFees')]);
    segmentFees = fees.map(Number);
  }
  return {
    state: {
      oracle,
      feeConfig,
      bounds,
      feeOverride: { ...feeOverride, expiresAt: Number(feeOverride.expiresAt) },
      feeSource,
      segmentFees,
      mevxExecutor: mevxExecutor === zeroAddress ? undefined : mevxExecutor.toLowerCase(),
    },
    blockTimestamp: now,
    blockNumber: read.blockNumber,
  };
}

export async function loadOracleSecurityState(
  client: PublicClient,
  plugin: Address,
  pool: Address,
  options: LoadPluginStateOptions = {},
): Promise<LoadedPluginState<OracleSecurityState>> {
  const { read, now } = await blockContext(client, options);
  const [oracle, security] = await Promise.all([
    loadVolatilityOracleState(read, plugin, now, options),
    readSecurity(read, client, plugin, pool),
  ]);
  return {
    state: { oracle, securityStatus: security.status },
    securityRegistry: security.registry,
    blockTimestamp: now,
    blockNumber: read.blockNumber,
  };
}

/**
 * Sliding fee state. `style` picks the getters: `v2` for AlgebraBasePluginV2 of the Algebra repo
 * (s_feeFactors, s_priceChangeFactor, s_baseFee), `module` for the plugins-monorepo sliding fee module.
 */
export async function loadSlidingFeeState(read: Reader, plugin: Address, style: 'v2' | 'module'): Promise<SlidingFeeState> {
  const names = style === 'v2' ? ['s_feeFactors', 's_priceChangeFactor', 's_baseFee'] : ['feeFactors', 'priceChangeFactor', 'baseFee'];
  const [factors, priceChangeFactor, baseFee] = await read(names.map((functionName) => ({ address: plugin, abi: slidingFeeAbi, functionName })));
  return { zeroToOneFeeFactor: factors[0], oneToZeroFeeFactor: factors[1], priceChangeFactor: Number(priceChangeFactor), baseFee: Number(baseFee) };
}

/** Adaptive fee as the base of the sliding fee (gliquid, rabbit-hole, Camelot AMMv4 plugins). */
export async function loadAdaptiveSlidingState(
  client: PublicClient,
  plugin: Address,
  pool: Address,
  options: LoadPluginStateOptions = {},
): Promise<LoadedPluginState<AdaptiveSlidingState>> {
  return readAdaptiveSlidingState(client, plugin, pool, options, false);
}

/** Hydrex direct plugins store independent flags for adaptive and sliding fee. */
export async function loadHydrexPluginState(
  client: PublicClient,
  plugin: Address,
  pool: Address,
  options: LoadPluginStateOptions = {},
): Promise<LoadedPluginState<AdaptiveSlidingState>> {
  return readAdaptiveSlidingState(client, plugin, pool, options, true);
}

async function readAdaptiveSlidingState(
  client: PublicClient,
  plugin: Address,
  pool: Address,
  options: LoadPluginStateOptions,
  hasDynamicFeeToggle: boolean,
): Promise<LoadedPluginState<AdaptiveSlidingState>> {
  const { read, now } = await blockContext(client, options);
  const oracle = await loadVolatilityOracleState(read, plugin, now, options);
  const sliding = await loadSlidingFeeState(read, plugin, 'v2');
  const [feeConfig, slidingFeeEnabled, dynamicFeeEnabled] = await read([
    { address: plugin, abi: defaultPluginAbi, functionName: 'feeConfig' },
    { address: plugin, abi: slidingFeeAbi, functionName: 'slidingFeeEnabled' },
    ...(hasDynamicFeeToggle ? [{ address: plugin, abi: slidingFeeAbi, functionName: 'dynamicFeeEnabled' }] : []),
  ]);
  const security = await readSecurity(read, client, plugin, pool);
  return {
    state: {
      oracle,
      sliding,
      slidingFeeEnabled,
      ...(hasDynamicFeeToggle ? { dynamicFeeEnabled } : {}),
      securityStatus: security.status,
      feeConfig: {
        alpha1: Number(feeConfig[0]),
        alpha2: Number(feeConfig[1]),
        beta1: Number(feeConfig[2]),
        beta2: Number(feeConfig[3]),
        gamma1: Number(feeConfig[4]),
        gamma2: Number(feeConfig[5]),
        baseFee: Number(feeConfig[6]),
      },
    },
    securityRegistry: security.registry,
    blockTimestamp: now,
    blockNumber: read.blockNumber,
  };
}

/** State of AlgebraBasePluginV2 (Algebra repo, Integral 1.2 / 1.2.1): oracle plus sliding fee. */
export async function loadBasePluginV2State(
  client: PublicClient,
  plugin: Address,
  options: LoadPluginStateOptions = {},
): Promise<LoadedPluginState<BasePluginV2State>> {
  const { read, now } = await blockContext(client, options);
  const oracle = await loadVolatilityOracleState(read, plugin, now, options);
  const sliding = await loadSlidingFeeState(read, plugin, 'v2');
  return { state: { oracle, sliding }, blockTimestamp: now, blockNumber: read.blockNumber };
}

export async function loadThenaPluginState(
  client: PublicClient,
  plugin: Address,
  options: LoadPluginStateOptions = {},
): Promise<LoadedPluginState<ThenaPluginState>> {
  const { read, now } = await blockContext(client, options);
  const origins = [...new Set((options.discountOrigins ?? []).map((origin) => origin.toLowerCase()))];
  const [oracle, sliding, [feeConfig, slidingFeeEnabled, paused, discountIsActive, ...discounts]] = await Promise.all([
    loadVolatilityOracleState(read, plugin, now, options),
    loadSlidingFeeState(read, plugin, 'v2'),
    read([
      { address: plugin, abi: defaultPluginAbi, functionName: 'feeConfig' },
      ...['feeType', 'paused', 'discountIsActive'].map((functionName) => ({ address: plugin, abi: thenaPluginAbi, functionName })),
      ...origins.map((origin) => ({ address: plugin, abi: thenaPluginAbi, functionName: 'feeDiscount', args: [origin] })),
    ]),
  ]);
  const [alpha1, alpha2, beta1, beta2, gamma1, gamma2, baseFee] = feeConfig.map(Number);
  return {
    state: {
      oracle,
      sliding,
      slidingFeeEnabled,
      paused,
      discountIsActive,
      feeDiscounts: new Map(origins.map((origin, i) => [origin, Number(discounts[i])])),
      feeConfig: { alpha1, alpha2, beta1, beta2, gamma1, gamma2, baseFee },
    },
    blockTimestamp: now,
    blockNumber: read.blockNumber,
  };
}
