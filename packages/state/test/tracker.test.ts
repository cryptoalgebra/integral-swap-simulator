import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type AbiEvent, type Address, type Log } from 'viem';
import { PluginFlags, createPoolState, getSqrtRatioAtTick, type IntegralVersion } from '@cryptoalgebra/integral-quoter';
import { INITIAL_FEE_CONFIGURATION, initialSlidingFeeState, type DefaultPluginState } from '@cryptoalgebra/integral-quoter-plugins';
import { applyBlockLogs, pluginEventsAbi, poolEventsAbi, securityRegistryEventsAbi, type TrackedPool } from '../src';

const POOL: Address = '0x00000000000000000000000000000000000000a1';
const PLUGIN: Address = '0x00000000000000000000000000000000000000b2';
const REGISTRY: Address = '0x00000000000000000000000000000000000000c3';
const USER: Address = '0x00000000000000000000000000000000000000d4';
const T0 = 1_700_000_000;
const L = 10n ** 20n;

/** an encoded log of one event variant, picked by name and input count */
function log(address: Address, abi: readonly AbiEvent[], name: string, args: Record<string, unknown>, logIndex = 0, inputs?: number): Log {
  const item = abi.find((e) => e.name === name && (inputs === undefined || e.inputs.length === inputs))!;
  const topics = encodeEventTopics({ abi: [item], eventName: name, args } as any);
  const plain = item.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(plain, plain.map((i) => args[i.name!]));
  return { address, topics, data, logIndex, blockNumber: 1n } as unknown as Log;
}
const poolLog = (name: string, args: Record<string, unknown>, logIndex = 0, inputs?: number) => log(POOL, poolEventsAbi as any, name, args, logIndex, inputs);

function tracked(version: IntegralVersion, overrides: Partial<TrackedPool> = {}): TrackedPool {
  const pool = createPoolState({
    sqrtPrice: getSqrtRatioAtTick(0),
    ticks: [
      { tick: -600, liquidityDelta: L, liquidityTotal: L },
      { tick: 600, liquidityDelta: -L, liquidityTotal: L },
    ],
    lastFee: 500,
    pluginConfig: PluginFlags.BEFORE_SWAP | PluginFlags.DYNAMIC_FEE,
  });
  const pluginState: DefaultPluginState = {
    oracle: {
      timepointIndex: 0,
      lastTimepointTimestamp: T0,
      isInitialized: true,
      wrapped: false,
      timepoints: new Map([[0, { initialized: true, blockTimestamp: T0, tickCumulative: 0n, volatilityCumulative: 0n, tick: 0, averageTick: 0, windowStartIndex: 0 }]]),
    },
    feeConfig: INITIAL_FEE_CONFIGURATION,
  };
  return {
    address: POOL,
    version,
    pluginKind: version === '1.0' || version === '1.1' ? 'base-plugin-v1' : 'default',
    blockNumber: 0n,
    blockTimestamp: T0,
    pool,
    pluginAddress: PLUGIN,
    pluginState,
    securityRegistry: REGISTRY,
    ...overrides,
  };
}

const swapArgs = (sender: Address) => ({
  sender,
  recipient: USER,
  amount0: 10n ** 15n,
  amount1: -(10n ** 15n),
  price: getSqrtRatioAtTick(-700),
  liquidity: 0n,
  tick: -700,
});
const block = { number: 1n, timestamp: T0 + 60 };

describe('applyBlockLogs: pool events', () => {
  it('applies a swap and replays the plugin', () => {
    const { tracked: t, stale } = applyBlockLogs(tracked('1.2.3'), [poolLog('Swap', swapArgs(USER), 0, 7)], block);
    expect(stale.size).toBe(0);
    expect(t.pool).toMatchObject({ tick: -700, liquidity: 0n, prevTickGlobal: -887272, nextTickGlobal: -600 });
    const oracle = (t.pluginState as DefaultPluginState).oracle;
    expect(oracle.timepointIndex).toBe(1);
    expect(oracle.timepoints.get(1)).toMatchObject({ blockTimestamp: T0 + 60, tick: 0 }); // the tick before the swap
    expect(t.blockNumber).toBe(1n);
  });

  it('decodes the 1.2 / 1.2.1 Swap with plugin fees', () => {
    const { tracked: t } = applyBlockLogs(tracked('1.2.1'), [poolLog('Swap', { ...swapArgs(USER), overrideFee: 3000, pluginFee: 0 }, 0, 9)], block);
    expect(t.pool.tick).toBe(-700);
  });

  it('skips the plugin replay for swaps of the plugin itself since 1.2, not before', () => {
    const v12 = applyBlockLogs(tracked('1.2.3'), [poolLog('Swap', swapArgs(PLUGIN), 0, 7)], block).tracked;
    expect((v12.pluginState as DefaultPluginState).oracle.timepointIndex).toBe(0);
    const v10 = applyBlockLogs(tracked('1.0'), [poolLog('Swap', swapArgs(PLUGIN), 0, 7)], block).tracked;
    expect((v10.pluginState as DefaultPluginState).oracle.timepointIndex).toBe(1);
  });

  it('applies mints, burns (both Burn variants) and settings in log order', () => {
    const logs = [
      poolLog('TickSpacing', { newTickSpacing: 10 }, 4),
      poolLog('Burn', { owner: USER, bottomTick: -120, topTick: 120, liquidityAmount: L, amount0: 0n, amount1: 0n, pluginFee: 0 }, 2, 7),
      poolLog('Mint', { sender: USER, owner: USER, bottomTick: -120, topTick: 120, liquidityAmount: 2n * L, amount0: 0n, amount1: 0n }, 1),
      poolLog('Fee', { fee: 777 }, 3),
      poolLog('PluginConfig', { newPluginConfig: 3 }, 5, 1),
    ];
    const { tracked: t } = applyBlockLogs(tracked('1.2'), logs, block);
    expect(t.pool.liquidity).toBe(2n * L);
    expect(t.pool.ticks.get(-120)?.liquidityTotal).toBe(L);
    expect(t.pool).toMatchObject({ tickSpacing: 10, lastFee: 777, pluginConfig: 3 });
  });

  it('decodes the 1.3 PluginConfig and FeeMode', () => {
    const item = (poolEventsAbi as readonly AbiEvent[]).filter((e) => e.name === 'PluginConfig')[1];
    const config = log(POOL, [item], 'PluginConfig', { newPluginConfig: 1 << 10 }, 0);
    const { tracked: t } = applyBlockLogs(tracked('1.3'), [config, poolLog('FeeMode', { feeModeNew: 2 }, 1)], block);
    expect(t.pool.pluginConfig).toBe(1 << 10);
    expect(t.pool.feeMode).toBe(2);
  });

  it('marks what logs cannot give as stale, with a reason', () => {
    const r = applyBlockLogs(tracked('1.3'), [poolLog('Plugin', { newPluginAddress: USER })], block);
    expect(r.stale.has('plugin')).toBe(true);
    expect(r.tracked.pluginAddress.toLowerCase()).toBe(USER);
    expect(r.reasons[0]).toContain('new plugin');
    expect(applyBlockLogs(tracked('1.3'), [poolLog('Initialize', { price: 1n << 96n, tick: 0 })], block).stale.has('pool')).toBe(true);
  });

  it('a replay that needs unloaded timepoints marks the plugin stale', () => {
    const t = tracked('1.3');
    const ps = t.pluginState as DefaultPluginState;
    const broken = { ...t, pluginState: { ...ps, oracle: { ...ps.oracle, wrapped: true } } };
    const r = applyBlockLogs(broken, [poolLog('Swap', swapArgs(USER), 0, 7)], block);
    expect(r.stale.has('plugin')).toBe(true);
    expect(r.reasons[0]).toContain('not loaded');
    expect(r.tracked.pool.tick).toBe(-700); // the pool still follows the event
  });

  it('ignores logs of other addresses and unknown events', () => {
    const other = { ...poolLog('Fee', { fee: 1 }), address: USER } as Log;
    const unknown = { ...poolLog('Fee', { fee: 1 }), topics: ['0x' + '11'.repeat(32)] } as unknown as Log;
    const { tracked: t, stale } = applyBlockLogs(tracked('1.3'), [other, unknown], block);
    expect(t.pool.lastFee).toBe(500);
    expect(stale.size).toBe(0);
  });
});

describe('applyBlockLogs: plugin and registry events', () => {
  it('updates both Hydrex fee switches from plugin events', () => {
    const snapshot = tracked('1.2.1', { pluginKind: 'hydrex' });
    snapshot.pluginState = { ...(snapshot.pluginState as DefaultPluginState), dynamicFeeEnabled: true, slidingFeeEnabled: false };
    const logs = [
      log(PLUGIN, pluginEventsAbi, 'DynamicFeeStatus', { isEnabled: false }, 0),
      log(PLUGIN, pluginEventsAbi, 'SlidingFeeStatus', { slidingFeeEnabled: true }, 1),
    ];
    const result = applyBlockLogs(snapshot, logs, block);
    expect(result.tracked.pluginState).toMatchObject({ dynamicFeeEnabled: false, slidingFeeEnabled: true });
    expect(result.stale.size).toBe(0);
  });

  it('applies a new fee configuration', () => {
    const feeConfig = { ...INITIAL_FEE_CONFIGURATION, baseFee: 42 };
    const { tracked: t } = applyBlockLogs(tracked('1.3'), [log(PLUGIN, pluginEventsAbi as any, 'FeeConfiguration', { feeConfig })], block);
    expect((t.pluginState as DefaultPluginState).feeConfig.baseFee).toBe(42);
  });

  it('applies sliding fee parameters', () => {
    const base = tracked('1.2.1', { pluginKind: 'base-plugin-v2' });
    const v2 = { ...base, pluginState: { oracle: (base.pluginState as DefaultPluginState).oracle, sliding: initialSlidingFeeState(3000) } };
    const logs = [log(PLUGIN, pluginEventsAbi as any, 'BaseFee', { baseFee: 250 }, 0), log(PLUGIN, pluginEventsAbi as any, 'PriceChangeFactor', { priceChangeFactor: 500n }, 1)];
    const { tracked: t } = applyBlockLogs(v2, logs, block);
    expect((t.pluginState as any).sliding).toMatchObject({ baseFee: 250, priceChangeFactor: 500 });
  });

  it('a registry change and status events of this pool mark the security stale', () => {
    const changed = applyBlockLogs(tracked('1.3'), [log(PLUGIN, pluginEventsAbi as any, 'SecurityRegistry', { registry: USER })], block);
    expect(changed.stale.has('security')).toBe(true);
    expect(changed.tracked.securityRegistry?.toLowerCase()).toBe(USER);

    const reg = (args: Record<string, unknown>, name: string) => log(REGISTRY, securityRegistryEventsAbi as any, name, args);
    expect(applyBlockLogs(tracked('1.3'), [reg({ pool: POOL, status: 1 }, 'PoolStatus')], block).stale.has('security')).toBe(true);
    expect(applyBlockLogs(tracked('1.3'), [reg({ pool: USER, status: 1 }, 'PoolStatus')], block).stale.size).toBe(0);
    expect(applyBlockLogs(tracked('1.3'), [reg({ status: 2 }, 'GlobalStatus')], block).stale.has('security')).toBe(true);
  });
});
