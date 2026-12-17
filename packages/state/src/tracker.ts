import {
  AlgebraRevertError,
  PluginFlags,
  QuoteUnavailableError,
  applyModifyPosition,
  applySwapEvent,
  hasFlag,
  quoteSwap,
  type BeforeSwapContext,
  type FeeMode,
  type IntegralVersion,
  type PoolState,
  type SwapOptions,
  type SwapQuote,
  type SwapRequest,
} from '@cryptoalgebra/integral-quoter';
import { quoteSwapWithPlugin, type PluginModel, type SecurityStatus, type SwapEnv, type ThenaPluginState } from '@cryptoalgebra/integral-quoter-plugins';
import {
  BaseError, ContractFunctionRevertedError, ContractFunctionZeroDataError, decodeEventLog, parseAbi, toEventSelector,
  type Address, type Hex, type Log, type PublicClient,
} from 'viem';
import { pluginEventsAbi, pluginUpgradeEventsAbi, poolEventsAbi, securityRegistryEventsAbi } from './events';
import { thenaPluginAbi } from './abi';
import { loadPoolState } from './loadPoolState';
import { createReader, type ReadOptions } from './reader';
import { readSecurity, type LoadPluginStateOptions } from './loadPluginState';
import { PLUGIN_KINDS, defaultPluginKind, type PluginKind } from './pluginKinds';
import { detectPluginKind } from './deployments';
import { createPluginBytecodeReader, type PluginBytecode } from './pluginBytecode';
import { findPluginImplementation, findVerifiedPluginFamily, verifiedPluginModel } from './pluginImplementations';

const ZERO = '0x0000000000000000000000000000000000000000';
const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const UPGRADE_TOPICS = new Set(pluginUpgradeEventsAbi.map((event) => toEventSelector(event)));
const MEVX_ABI = parseAbi([
  'function getMevxRouter() view returns (address)',
  'function getMevxExecutor() view returns (address)',
  'function getMevProtectionFeeEnabled() view returns (bool)',
]);
const MEVX_CONFIG_EVENTS = new Set(['MevxRouterSet', 'MevxExecutorSet', 'MevProtectionFeeEnabledSet']);

export interface PoolDescriptor {
  address: Address;
  /** Defaults to the adapter for the factory's pool init code hash. */
  version?: IntegralVersion;
  /** Verifies the factory's init code hash at the snapshot block. */
  poolInitCodeHash?: Hex;
  /** Verifies the plugin runtime hash and requires a catalog model unless pluginKind is supplied. null means no plugin. */
  pluginCodeHash?: Hex | null;
  /** Explicit override. Otherwise a verified runtime hash takes precedence over module detection. */
  pluginKind?: PluginKind;
  /** Require a verified model for the attached plugin, including when hashes are discovered on chain. */
  requireVerifiedPlugin?: boolean;
}

/** Pool and plugin state at one block, plus what is needed to keep it updated from logs. */
export interface TrackedPool {
  address: Address;
  version: IntegralVersion;
  pluginKind: PluginKind;
  blockNumber: bigint;
  blockTimestamp: number;
  pool: PoolState;
  poolInitCodeHash?: Hex;
  pluginAddress: Address;
  pluginBytecode?: PluginBytecode;
  pluginModelNote?: string;
  /** Present for catalogued MEVX models, with a guard for paths the model cannot quote. */
  mevx?: { router: Address; executor?: Address; protectionFee: boolean } | null;
  /** undefined when there is no plugin or no model for it */
  pluginState?: unknown;
  securityRegistry?: Address;
}

export type StalePart = 'pool' | 'plugin' | 'security' | 'discount';

export interface LoadPoolOptions extends LoadPluginStateOptions {}

/** Loads pool and plugin state at the same block. */
export async function loadPool(client: PublicClient, descriptor: PoolDescriptor, options: LoadPoolOptions = {}): Promise<TrackedPool> {
  const { state: pool, plugin, blockNumber, version, poolInitCodeHash } = await loadPoolState(
    client, descriptor.address, descriptor.version, { ...options, poolInitCodeHash: descriptor.poolInitCodeHash },
  );
  const block = await client.getBlock({ blockNumber });
  const tracked: TrackedPool = {
    address: descriptor.address,
    version,
    pluginKind: 'none',
    blockNumber,
    blockTimestamp: Number(block.timestamp),
    pool,
    poolInitCodeHash,
    pluginAddress: plugin,
  };
  return selectPlugin(client, tracked, descriptor, { ...options, blockNumber });
}

async function selectPlugin(
  client: PublicClient,
  tracked: TrackedPool,
  descriptor: PoolDescriptor,
  options: LoadPluginStateOptions,
): Promise<TrackedPool> {
  const { pluginAddress, blockNumber, version, address } = tracked;
  const { requireVerifiedPlugin, pluginKind: explicitKind } = descriptor;
  const expected = descriptor.pluginCodeHash;
  const noPlugin = same(pluginAddress, ZERO);
  const lookupVerified = requireVerifiedPlugin || !explicitKind;
  let pluginBytecode: PluginBytecode | undefined;
  if (!noPlugin && expected !== null && (expected !== undefined || lookupVerified)) {
    try {
      pluginBytecode = await createPluginBytecodeReader(client, blockNumber)(pluginAddress, lookupVerified ? address : undefined);
    } catch (error) {
      if (expected !== undefined || requireVerifiedPlugin || tracked.pluginBytecode) throw error;
    }
  }
  if (expected !== undefined && (expected === null ? !noPlugin : !same(expected, pluginBytecode?.codeHash))) {
    throw new QuoteUnavailableError(`Pool ${address} has plugin hash ${pluginBytecode?.codeHash ?? 'none'}, expected ${expected ?? 'none'}`);
  }

  const codeHash = pluginBytecode?.codeHash;
  const exact = codeHash && lookupVerified ? verifiedPluginModel(codeHash, version) : undefined;
  const familyHash = pluginBytecode?.proxy === 'direct' ? pluginBytecode.poolIndependentCodeHash : undefined;
  const family = !exact && lookupVerified && familyHash ? findVerifiedPluginFamily(familyHash, version) : undefined;
  const verified = exact ?? family?.quoteModel;
  if (requireVerifiedPlugin && !noPlugin && (!verified || (explicitKind && explicitKind !== verified.kind))) {
    throw new QuoteUnavailableError(`No verified plugin model for ${codeHash} with Integral ${version}${explicitKind ? ` and kind ${explicitKind}` : ''}`);
  }
  let pluginKind = explicitKind ?? verified?.kind;
  if (!pluginKind && !noPlugin) {
    if (expected !== undefined) {
      throw new QuoteUnavailableError(`No verified plugin model for ${codeHash} with Integral ${version}`);
    }
    const detected = await detectPluginKind(client, pluginAddress, version, blockNumber, address);
    pluginKind = !detected ? defaultPluginKind(version) : detected.kind === 'unsupported' ? 'none' : detected.kind;
  }
  const implementation = family ?? (codeHash ? findPluginImplementation(codeHash) : undefined);
  const mevx = verified && implementation?.mevx
    ? await readMevx(client, pluginAddress, blockNumber)
    : undefined;
  return loadPlugin(client, {
    ...tracked, pluginKind: pluginKind ?? 'none', pluginBytecode, pluginModelNote: verified?.note, mevx,
  }, options);
}

async function readMevx(client: PublicClient, address: Address, blockNumber: bigint): Promise<TrackedPool['mevx']> {
  const call = { address, blockNumber, abi: MEVX_ABI };
  // The earlier catalogued builds can lack these getters.
  const optionalGetter = (error: unknown) => {
    if (error instanceof BaseError && error.walk((cause) =>
      cause instanceof ContractFunctionRevertedError || cause instanceof ContractFunctionZeroDataError
    )) return undefined;
    throw error;
  };
  const [router, executor, protectionFee] = await Promise.all([
    client.readContract({ ...call, functionName: 'getMevxRouter' }).catch(optionalGetter),
    client.readContract({ ...call, functionName: 'getMevxExecutor' }).catch(optionalGetter),
    client.readContract({ ...call, functionName: 'getMevProtectionFeeEnabled' }).catch(optionalGetter),
  ]);
  return router ? { router, executor, protectionFee: protectionFee ?? false } : null;
}

async function loadPlugin(client: PublicClient, tracked: TrackedPool, options: LoadPluginStateOptions): Promise<TrackedPool> {
  if (tracked.pluginKind === 'none' || same(tracked.pluginAddress, ZERO)) {
    return { ...tracked, pluginState: undefined, securityRegistry: undefined };
  }
  const spec = PLUGIN_KINDS[tracked.pluginKind];
  const loaded = await spec.load(client, tracked.pluginAddress, tracked.address, tracked.version, options);
  return { ...tracked, pluginState: loaded.state, securityRegistry: loaded.securityRegistry };
}

/** Addresses whose logs change the tracked state: the pool, its plugin and the security registry. */
export function trackedAddresses(tracked: TrackedPool): Address[] {
  const out = [tracked.address];
  if (tracked.pluginState !== undefined || tracked.pluginBytecode) out.push(tracked.pluginAddress);
  if (tracked.pluginBytecode?.beacon) out.push(tracked.pluginBytecode.beacon);
  if (tracked.securityRegistry) out.push(tracked.securityRegistry);
  return out;
}

function pluginModel(tracked: TrackedPool): PluginModel<unknown> | undefined {
  if (tracked.pluginKind === 'none' || tracked.pluginState === undefined) return undefined;
  return PLUGIN_KINDS[tracked.pluginKind].model(tracked.version);
}

function unsupportedMevxPath(tracked: TrackedPool, sender?: string): boolean {
  const { mevx } = tracked;
  return mevx !== undefined && (!mevx || mevx.protectionFee || same(sender, mevx.router) || same(sender, mevx.executor));
}

/**
 * Applies the logs of one block, in log order. Pure: returns the new state and the parts that
 * need a read from the chain (a new plugin, a security status change, oracle timepoints that are not loaded).
 * Logs of other addresses are ignored.
 */
export function applyBlockLogs(
  tracked: TrackedPool,
  logs: readonly Log[],
  block: { number: bigint; timestamp: number },
): { tracked: TrackedPool; stale: Set<StalePart>; reasons: string[] } {
  const stale = new Set<StalePart>();
  const reasons: string[] = [];
  let t = tracked;
  const model = pluginModel(tracked);

  for (const log of [...logs].sort((a, b) => Number((a.logIndex ?? 0) - (b.logIndex ?? 0)))) {
    if (log.topics[0] && UPGRADE_TOPICS.has(log.topics[0])
      && (same(log.address, t.pluginAddress) || same(log.address, t.pluginBytecode?.beacon))) {
      stale.add('plugin');
      reasons.push(`plugin upgrade at block ${block.number}`);
      continue;
    }
    if (same(log.address, t.address)) {
      let ev: { eventName: string; args: any };
      try {
        ev = decodeEventLog({ abi: poolEventsAbi, data: log.data, topics: log.topics as any }) as any;
      } catch {
        continue; // an event that does not change the swap state
      }
      const a = ev.args;
      switch (ev.eventName) {
        case 'Swap': {
          const before = t.pool;
          // the pool calls beforeSwap only with the flag, and since 1.2 not for swaps of the plugin itself
          const hooksSkipped = t.version !== '1.0' && t.version !== '1.1' && same(a.sender, t.pluginAddress);
          if (model && t.pluginState !== undefined && !stale.has('plugin') && hasFlag(before.pluginConfig, PluginFlags.BEFORE_SWAP) && !hooksSkipped) {
            try {
              if (unsupportedMevxPath(t, a.sender)) throw new QuoteUnavailableError('MEVX swap needs a state refresh');
              const ctx: BeforeSwapContext = {
                state: before,
                sender: a.sender,
                recipient: a.recipient,
                zeroToOne: a.amount0 > 0n,
                amountRequired: 0n,
                limitSqrtPrice: 0n,
                withPaymentInAdvance: false,
                data: '0x',
              };
              const env = { blockTimestamp: block.timestamp };
              const pluginState = model.replaySwap
                ? model.replaySwap(t.pluginState, ctx, env)
                : model.beforeSwap!(t.pluginState, ctx, env).state;
              t = { ...t, pluginState };
            } catch (e) {
              // the swap happened, so a model revert or a missing timepoint means the model state is behind
              if (e instanceof QuoteUnavailableError || e instanceof AlgebraRevertError) {
                stale.add('plugin');
                reasons.push(`plugin replay at block ${block.number}: ${e.message}`);
              } else throw e;
            }
          }
          t = { ...t, pool: applySwapEvent(t.pool, { sqrtPrice: a.price, tick: Number(a.tick), liquidity: a.liquidity }) };
          break;
        }
        case 'Mint':
        case 'Burn': {
          const delta = ev.eventName === 'Mint' ? a.liquidityAmount : -a.liquidityAmount;
          if (delta === 0n) break;
          try {
            t = { ...t, pool: applyModifyPosition(t.pool, Number(a.bottomTick), Number(a.topTick), delta) };
          } catch (e) {
            stale.add('pool');
            reasons.push(`${ev.eventName} at block ${block.number}: ${(e as Error).message}`);
          }
          break;
        }
        case 'Fee':
          t = { ...t, pool: { ...t.pool, lastFee: Number(a.fee) } };
          break;
        case 'CommunityFee':
          t = { ...t, pool: { ...t.pool, communityFee: Number(a.communityFeeNew) } };
          break;
        case 'TickSpacing':
          t = { ...t, pool: { ...t.pool, tickSpacing: Number(a.newTickSpacing) } };
          break;
        case 'PluginConfig':
          t = { ...t, pool: { ...t.pool, pluginConfig: Number(a.newPluginConfig) } };
          break;
        case 'FeeMode':
          t = { ...t, pool: { ...t.pool, feeMode: Number(a.feeModeNew) as FeeMode } };
          break;
        case 'Plugin':
          t = { ...t, pluginAddress: a.newPluginAddress };
          stale.add('plugin');
          reasons.push(`new plugin ${a.newPluginAddress} at block ${block.number}`);
          break;
        case 'Initialize':
          stale.add('pool');
          break;
      }
    } else if (!stale.has('plugin') && t.pluginState !== undefined && same(log.address, t.pluginAddress) && t.pluginKind !== 'none') {
      let ev: { eventName: string; args: any };
      try {
        ev = decodeEventLog({ abi: pluginEventsAbi, data: log.data, topics: log.topics as any }) as any;
      } catch {
        continue;
      }
      if (t.mevx !== undefined && MEVX_CONFIG_EVENTS.has(ev.eventName)) {
        stale.add('plugin');
        continue;
      }
      if (ev.eventName === 'SecurityRegistry') {
        t = { ...t, securityRegistry: same(ev.args.registry, ZERO) ? undefined : ev.args.registry };
        stale.add('security');
        continue;
      }
      const next = PLUGIN_KINDS[t.pluginKind].applyEvent(t.pluginState, ev);
      if (next === 'stale') stale.add('plugin');
      else t = { ...t, pluginState: next };
    } else if (t.securityRegistry && same(log.address, t.securityRegistry)) {
      try {
        const ev = decodeEventLog({ abi: securityRegistryEventsAbi, data: log.data, topics: log.topics as any }) as any;
        if (ev.eventName === 'GlobalStatus' || same(ev.args.pool, t.address)) stale.add('security');
      } catch {
        // not a status event
      }
    }
  }
  // ThenaBasePlugin.setDiscountIsActive has no event.
  if (t.pluginKind === 'thena' && t.pluginState !== undefined && !stale.has('plugin') && !stale.has('pool')) stale.add('discount');
  return { tracked: { ...t, blockNumber: block.number, blockTimestamp: block.timestamp }, stale, reasons };
}

/** Re-reads the stale parts at the tracked block. */
export async function refreshStale(
  client: PublicClient,
  tracked: TrackedPool,
  stale: Set<StalePart>,
  options: LoadPluginStateOptions = {},
  descriptor: PoolDescriptor = {
    address: tracked.address, version: tracked.version, pluginKind: tracked.pluginBytecode ? undefined : tracked.pluginKind,
  },
): Promise<TrackedPool> {
  const opts = { ...options, blockNumber: tracked.blockNumber };
  if (stale.has('pool')) return loadPool(client, descriptor, opts);
  if (stale.has('plugin')) return selectPlugin(client, tracked, descriptor, opts);
  let t = tracked;
  if (stale.has('security') && t.pluginState !== undefined) {
    const read = await createReader(client, opts);
    const { registry, status } = await readSecurity(read, client, t.pluginAddress, t.address);
    t = { ...t, securityRegistry: registry, pluginState: { ...(t.pluginState as object), securityStatus: status as SecurityStatus | undefined } };
  }
  if (stale.has('discount') && t.pluginKind === 'thena' && t.pluginState !== undefined) {
    const discountIsActive = await client.readContract({
      address: t.pluginAddress, abi: thenaPluginAbi, functionName: 'discountIsActive', blockNumber: t.blockNumber,
    });
    t = { ...t, pluginState: { ...(t.pluginState as ThenaPluginState), discountIsActive } };
  }
  return t;
}

/** Quotes a swap on a tracked pool with its plugin model. `blockTimestamp` is the block the swap lands in. */
export function quoteTracked(
  tracked: TrackedPool,
  request: SwapRequest,
  env: SwapEnv,
  options: Omit<SwapOptions, 'hooks'> = {},
): { quote: SwapQuote; pluginState?: unknown } {
  if (hasFlag(tracked.pool.pluginConfig, PluginFlags.BEFORE_SWAP) && !options.senderIsPlugin && unsupportedMevxPath(tracked, request.sender)) {
    throw new QuoteUnavailableError('This MEVX path has no verified quote model');
  }
  const model = pluginModel(tracked);
  if (!model) return { quote: quoteSwap(tracked.version, tracked.pool, request, options) };
  return quoteSwapWithPlugin(tracked.version, tracked.pool, request, { model, state: tracked.pluginState }, env, options);
}

export interface PoolTrackerOptions extends LoadPluginStateOptions, ReadOptions {
  /** blocks per eth_getLogs request in `syncTo`. Default 2000. */
  logsBatchSize?: bigint;
}

/**
 * Keeps one pool up to date from logs. Integrators with their own log pipeline call `handleBlock`
 * for every block with logs of `addresses()`. Others call `syncTo`, which fetches the logs itself.
 */
export class PoolTracker {
  /** blocks and logs applied, and re-reads by part, for monitoring */
  readonly stats = {
    blocks: 0,
    logs: 0,
    refreshes: { pool: 0, plugin: 0, security: 0, discount: 0 } as Record<StalePart, number>,
    /** why the last re-reads were needed, newest last */
    reasons: [] as string[],
  };

  private constructor(
    private readonly client: PublicClient,
    private current: TrackedPool,
    private readonly options: PoolTrackerOptions,
    private readonly descriptor: PoolDescriptor,
  ) {}

  static async create(client: PublicClient, descriptor: PoolDescriptor, options: PoolTrackerOptions = {}): Promise<PoolTracker> {
    return new PoolTracker(client, await loadPool(client, descriptor, options), { ...options }, { ...descriptor });
  }

  get state(): TrackedPool {
    return this.current;
  }

  addresses(): Address[] {
    return trackedAddresses(this.current);
  }

  /** Applies the logs of one block and re-reads what the logs alone cannot give. */
  async handleBlock(logs: readonly Log[], block: { number: bigint; timestamp: number }): Promise<Set<StalePart>> {
    if (block.number <= this.current.blockNumber) return new Set();
    const { tracked, stale, reasons } = applyBlockLogs(this.current, logs, block);
    const next = stale.size ? await refreshStale(this.client, tracked, stale, this.options, this.descriptor) : tracked;
    this.stats.reasons = [...this.stats.reasons, ...reasons].slice(-20);
    this.stats.blocks++;
    this.stats.logs += logs.length;
    for (const part of stale) this.stats.refreshes[part]++;
    this.current = next;
    return stale;
  }

  /**
   * Fetches and applies every log up to `toBlock` (latest by default).
   * A range the provider refuses (too many results, too many blocks) is split in half and retried.
   */
  async syncTo(toBlock?: bigint): Promise<void> {
    const target = toBlock ?? (await this.client.getBlockNumber({ cacheTime: 0 }));
    let batch = this.options.logsBatchSize ?? 2000n;
    while (this.current.blockNumber < target) {
      const from = this.current.blockNumber + 1n;
      const to = from + batch - 1n < target ? from + batch - 1n : target;
      const addresses = this.addresses();
      let logs: Log[];
      try {
        logs = await this.client.getLogs({ address: addresses, fromBlock: from, toBlock: to });
      } catch (e) {
        if (batch === 1n) throw e;
        batch /= 2n;
        continue;
      }
      const byBlock = new Map<bigint, Log[]>();
      for (const log of logs) {
        const list = byBlock.get(log.blockNumber!) ?? [];
        list.push(log);
        byBlock.set(log.blockNumber!, list);
      }
      let restarted = false;
      for (const number of [...byBlock.keys()].sort((x, y) => (x < y ? -1 : 1))) {
        const { timestamp } = await this.client.getBlock({ blockNumber: number });
        await this.handleBlock(byBlock.get(number)!, { number, timestamp: Number(timestamp) });
        // a new plugin or registry: fetch the rest of the range with the new address set
        if (this.addresses().join() !== addresses.join()) {
          restarted = true;
          break;
        }
      }
      if (!restarted && this.current.blockNumber < to) {
        const { timestamp } = await this.client.getBlock({ blockNumber: to });
        if (this.current.pluginKind === 'thena') await this.handleBlock([], { number: to, timestamp: Number(timestamp) });
        else this.current = { ...this.current, blockNumber: to, blockTimestamp: Number(timestamp) };
      }
    }
  }

  quote(request: SwapRequest, env: SwapEnv, options?: Omit<SwapOptions, 'hooks'>) {
    return quoteTracked(this.current, request, env, options);
  }
}
