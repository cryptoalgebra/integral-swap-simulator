/**
 * End-to-end parity of the default plugin models: real pool + real plugin of each version,
 * random fee configurations, positions, time gaps (same second, minutes, more than a day) and swaps.
 * Every swap is quoted from loaded pool and plugin state first, then executed at the same timestamp.
 * Amounts, the fee, the pool state and the oracle state after the swap must match exactly.
 *
 *   PLUGIN_VERSIONS=1.3 PLUGIN_SEEDS=5 PLUGIN_STEPS=200 pnpm parity --grep plugin
 */
import { expect } from 'chai';
import { ethers, network } from 'hardhat';
import { createPublicClient, custom, type PublicClient } from 'viem';
import { AlgebraRevertError, MAX_TICK, MIN_TICK, getSqrtRatioAtTick, type IntegralVersion, type PoolState } from '@cryptoalgebra/integral-quoter';
import {
  INITIAL_FEE_CONFIGURATION,
  SecurityStatus,
  basePluginV2Model,
  defaultPluginModel,
  quoteSwapWithPlugin,
  type FeeConfiguration,
  type PluginModel,
  type VolatilityOracleState,
} from '@cryptoalgebra/integral-quoter-plugins';
import { PoolTracker, loadBasePluginV2State, loadDefaultPluginState, loadPoolState } from '@cryptoalgebra/integral-quoter-state';
import { checkTracker } from './tracking';
import { Rng, deployFrom, json, loadArtifact, send } from './helpers';

// a version runs its default plugin, '<version>-v2' runs AlgebraBasePluginV2 (sliding fee) of that version
const CASES = process.env.PLUGIN_CASES?.split(',') ?? ['1.0', '1.1', '1.2.3', '1.3', '1.2.1-v2'];
const SEEDS = Number(process.env.PLUGIN_SEEDS ?? 2);
const STEPS = Number(process.env.PLUGIN_STEPS ?? 120);

function randomFeeConfig(rng: Rng): FeeConfiguration {
  if (rng.chance(0.3)) return INITIAL_FEE_CONFIGURATION;
  const baseFee = rng.int(0, 3000);
  const zeroAlphas = rng.chance(0.1);
  const alpha1 = zeroAlphas ? 0 : rng.int(0, 30000);
  const alpha2 = zeroAlphas ? 0 : rng.int(0, 65535 - baseFee - alpha1);
  return {
    alpha1,
    alpha2,
    beta1: rng.int(0, 2000),
    beta2: rng.int(0, 200000),
    gamma1: rng.int(1, 200),
    gamma2: rng.int(1, 20000),
    baseFee,
  };
}

const feeConfigTuple = (c: FeeConfiguration) => [c.alpha1, c.alpha2, c.beta1, c.beta2, c.gamma1, c.gamma2, c.baseFee];

async function setNextTimestamp(ts: number) {
  await network.provider.send('evm_setNextBlockTimestamp', [ts]);
}

async function latestTimestamp(): Promise<number> {
  return Number((await ethers.provider.getBlock('latest'))!.timestamp);
}

type WithOracle = { oracle: VolatilityOracleState; sliding?: unknown };

function diffPlugin(expected: WithOracle, actual: WithOracle): string[] {
  const out: string[] = [];
  const e = expected.oracle;
  const a = actual.oracle;
  if (json(expected.sliding) !== json(actual.sliding)) out.push(`sliding ${json(expected.sliding)} != ${json(actual.sliding)}`);
  if (e.timepointIndex !== a.timepointIndex) out.push(`timepointIndex ${e.timepointIndex} != ${a.timepointIndex}`);
  if (e.lastTimepointTimestamp !== a.lastTimepointTimestamp) out.push(`lastTimepointTimestamp ${e.lastTimepointTimestamp} != ${a.lastTimepointTimestamp}`);
  const i = a.timepointIndex;
  if (json(e.timepoints.get(i)) !== json(a.timepoints.get(i))) out.push(`timepoint ${i}: ${json(e.timepoints.get(i))} != ${json(a.timepoints.get(i))}`);
  return out;
}

interface ScenarioOptions {
  /** fixed seconds between swaps instead of random gaps */
  steadyGap?: number;
  trackerStart?: number;
  trackerOptions?: { maxFullWindow: number; horizonSeconds: number };
  steps?: number;
}

async function runScenario(caseId: string, seed: number, opts: ScenarioOptions = {}) {
  const steps = opts.steps ?? STEPS;
  const v2 = caseId.endsWith('-v2');
  const version = caseId.replace(/-v2$/, '') as IntegralVersion;
  const rng = new Rng(seed * 7919 + caseId.length);
  const core = loadArtifact(`core-${version}`);
  const pluginArt = loadArtifact(`plugin-${caseId}`);
  const signers = await ethers.getSigners();
  const owner = signers[0];
  const client = createPublicClient({ transport: custom(network.provider as any) }) as PublicClient;
  const upgradeable = version === '1.2.3' || version === '1.3';

  // core, as in the core test fixtures
  const poolDeployerAddress = ethers.getCreateAddress({ from: owner.address, nonce: (await owner.getNonce()) + 1 });
  const factory = await deployFrom(core, 'AlgebraFactory', poolDeployerAddress);
  if (version === '1.3') await deployFrom(core, 'AlgebraPoolDeployer', factory.target, await factory.poolExtension());
  else await deployFrom(core, 'AlgebraPoolDeployer', factory.target);
  const vault = await deployFrom(core, 'AlgebraCommunityVault', factory.target, owner.address);
  await send(factory.setVaultFactory((await deployFrom(core, 'AlgebraVaultFactoryStub', vault.target)).target));

  const tokenA = await deployFrom(core, 'TestERC20', 2n ** 128n - 1n);
  const tokenB = await deployFrom(core, 'TestERC20', 2n ** 128n - 1n);
  const [t0, t1] = BigInt(tokenA.target) < BigInt(tokenB.target) ? [tokenA, tokenB] : [tokenB, tokenA];
  const mockDeployer = await deployFrom(core, 'MockTimeAlgebraPoolDeployer');
  await send(factory.grantRole(await factory.POOLS_ADMINISTRATOR_ROLE(), mockDeployer.target));
  await send(mockDeployer.deployMock(factory.target, t0.target, t1.target));
  const poolAddress: `0x${string}` = await mockDeployer.computeAddress(t0.target, t1.target);
  const pool: any = new ethers.Contract(poolAddress, core.contracts.MockTimeAlgebraPool.abi, owner);
  const callee = await deployFrom(core, 'TestAlgebraCallee');
  for (const t of [t0, t1]) await send(t.approve(callee.target, ethers.MaxUint256));

  // plugin
  let feeConfig = randomFeeConfig(rng);
  let plugin: any;
  let registry: any;
  const randomizeSliding = async () => {
    await send(plugin.setBaseFee(rng.pick([1, 100, 500, 3000, rng.int(1, 30000)])));
    await send(plugin.setPriceChangeFactor(rng.pick([0, 500, 1000, 1000, rng.int(0, 10000)])));
  };
  if (v2) {
    plugin = await deployFrom(pluginArt, 'AlgebraBasePluginV2', poolAddress, factory.target, owner.address, rng.int(1, 10000));
    await randomizeSliding();
  } else if (!upgradeable) {
    plugin = await deployFrom(pluginArt, 'AlgebraBasePluginV1', poolAddress, factory.target, owner.address);
    await send(plugin.changeFeeConfiguration(feeConfigTuple(feeConfig)));
  } else {
    const impls = [];
    for (const name of [
      'VolatilityOraclePluginImplementation',
      'DynamicFeePluginImplementation',
      'FarmingProxyPluginImplementation',
      'AlmPluginImplementation',
      'SecurityPluginImplementation',
    ]) {
      impls.push((await deployFrom(pluginArt, name)).target);
    }
    const factoryImpl = await deployFrom(pluginArt, 'AlgebraUpgradeablePluginFactory');
    const proxy = await deployFrom(pluginArt, 'TransparentUpgradeableProxy', factoryImpl.target, signers[signers.length - 1].address, '0x');
    const pluginFactory: any = new ethers.Contract(proxy.target as string, pluginArt.contracts.AlgebraUpgradeablePluginFactory.abi, owner);
    const pluginImpl = await deployFrom(pluginArt, 'AlgebraUpgradeablePlugin', factory.target, proxy.target, ...impls);
    await send(pluginFactory.initialize(factory.target, pluginImpl.target, feeConfigTuple(feeConfig)));
    registry = await deployFrom(pluginArt, 'SecurityRegistry', factory.target);
    await send(pluginFactory.setSecurityRegistry(registry.target));

    // beforeCreatePoolHook is only callable by the Algebra factory
    const factoryAddress = factory.target as string;
    await network.provider.send('hardhat_impersonateAccount', [factoryAddress]);
    await network.provider.send('hardhat_setBalance', [factoryAddress, '0x56BC75E2D63100000']);
    const factorySigner = await ethers.getSigner(factoryAddress);
    await send((pluginFactory.connect(factorySigner) as any).beforeCreatePoolHook(poolAddress, ethers.ZeroAddress, ethers.ZeroAddress, ethers.ZeroAddress, ethers.ZeroAddress, '0x'));
    await network.provider.send('hardhat_stopImpersonatingAccount', [factoryAddress]);
    plugin = new ethers.Contract(await pluginFactory.pluginByPool(poolAddress), pluginArt.contracts.AlgebraUpgradeablePlugin.abi, owner);
  }
  await send(pool.setPlugin(plugin.target));

  let now = await latestTimestamp();
  const startTick = rng.int(-50000, 50000);
  await setNextTimestamp(++now);
  await send(pool.initialize(getSqrtRatioAtTick(startTick) + rng.bigLog(0, 15)));

  const spacing = 60;
  const minTick = Math.ceil(MIN_TICK / spacing) * spacing;
  const maxTick = Math.floor(MAX_TICK / spacing) * spacing;
  for (let i = rng.int(3, 8); i > 0; i--) {
    const center = Math.round(startTick / spacing) * spacing;
    const bottom = rng.chance(0.2) ? minTick : center - rng.int(1, 300) * spacing;
    const top = rng.chance(0.2) ? maxTick : center + rng.int(1, 300) * spacing;
    await setNextTimestamp(++now);
    await send(callee.mint(poolAddress, owner.address, bottom, top, rng.bigLog(20, 24)));
  }

  const model: PluginModel<any> = v2 ? basePluginV2Model : defaultPluginModel(version);
  const load = async () => {
    const { state: poolState } = await loadPoolState(client, poolAddress, version, { multicall: false });
    // a small window limit exercises the partial loading too
    const options = { multicall: false, maxFullWindow: rng.chance(0.5) ? 4 : 2000, horizonSeconds: 4 * 86400 };
    const { state: pluginState } = v2
      ? await loadBasePluginV2State(client, plugin.target, options)
      : await loadDefaultPluginState(client, plugin.target, poolAddress, version, options);
    return { poolState, pluginState };
  };

  // the pool and plugin tracked from logs alone, checked against fresh loads
  // created at a random step, so it may start on a long oracle history
  const trackerStart = opts.trackerStart ?? rng.int(0, Math.floor(steps / 2));
  let tracker: PoolTracker | undefined;
  const createTracker = () =>
    PoolTracker.create(
    client,
    { address: poolAddress, version, pluginKind: v2 ? 'base-plugin-v2' : upgradeable ? 'default' : 'base-plugin-v1' },
    // a short horizon makes the replay run out of loaded timepoints, so the tracker must re-read the plugin
    { multicall: false, ...(opts.trackerOptions ?? { maxFullWindow: rng.chance(0.5) ? 4 : 2000, horizonSeconds: rng.pick([60, 4 * 86400]) }) },
    );
  let securityStatus: number = SecurityStatus.ENABLED;
  let expectedPlugin: any;
  let expectedPool: PoolState | undefined;
  const stats = { swaps: 0, reverts: 0, fees: new Set<number>(), sameBlock: 0 };

  for (let step = 0; step < steps; step++) {
    if (step === trackerStart) tracker = await createTracker();
    if (tracker && step % 20 === 19) await checkTracker(client, tracker, rng, `[${caseId} seed ${seed} step ${step}]`);
    const { poolState, pluginState } = await load();
    if (expectedPlugin) {
      const d = diffPlugin(expectedPlugin, pluginState);
      if (d.length) throw new Error(`[${version} seed ${seed} step ${step}] oracle state mismatch:\n${d.join('\n')}`);
    }
    if (expectedPool && (expectedPool.sqrtPrice !== poolState.sqrtPrice || expectedPool.lastFee !== poolState.lastFee)) {
      throw new Error(`[${version} seed ${seed} step ${step}] pool mismatch: ${json([expectedPool.sqrtPrice, expectedPool.lastFee])} != ${json([poolState.sqrtPrice, poolState.lastFee])}`);
    }

    // occasional admin actions
    if (opts.steadyGap === undefined && rng.chance(0.04)) {
      await setNextTimestamp(now);
      if (v2) await randomizeSliding();
      else {
        feeConfig = randomFeeConfig(rng);
        await send(plugin.changeFeeConfiguration(feeConfigTuple(feeConfig)));
      }
      expectedPlugin = expectedPool = undefined;
      continue;
    }
    // mostly enabled: a non-enabled pool goes back to enabled quickly
    if (opts.steadyGap === undefined && registry && (rng.chance(0.03) || (securityStatus !== SecurityStatus.ENABLED && rng.chance(0.3)))) {
      const status = securityStatus === SecurityStatus.ENABLED ? rng.pick([SecurityStatus.BURN_ONLY, SecurityStatus.DISABLED]) : SecurityStatus.ENABLED;
      securityStatus = status;
      await setNextTimestamp(now);
      await send(registry.setPoolsStatus([poolAddress], [status]));
      expectedPlugin = expectedPool = undefined;
      continue;
    }

    const gap = rng.next();
    const advance = opts.steadyGap !== undefined ? opts.steadyGap : gap < 0.25 ? 0 : gap < 0.7 ? rng.int(1, 120) : gap < 0.9 ? rng.int(120, 6 * 3600) : rng.int(6 * 3600, 3 * 86400);
    if (advance === 0) stats.sameBlock++;
    now += advance;

    const zeroToOne = rng.chance(0.5);
    const exactIn = rng.chance(0.6);
    const amount = rng.bigLog(14, 23);
    const request = { zeroToOne, amountRequired: exactIn ? amount : -amount, sender: callee.target as string, recipient: owner.address };

    let result: ReturnType<typeof quoteSwapWithPlugin<any>> | undefined;
    let tsError: unknown;
    try {
      result = quoteSwapWithPlugin(version, poolState, request, { model, state: pluginState }, { blockTimestamp: now });
    } catch (e) {
      if (!(e instanceof AlgebraRevertError)) throw e;
      tsError = e;
    }

    const fn = zeroToOne ? (exactIn ? 'swapExact0For1' : 'swap0ForExact1') : exactIn ? 'swapExact1For0' : 'swap1ForExact0';
    const limit = zeroToOne ? 4295128740n : 1461446703485210103287273052203988822378723970341n;
    if (result && result.quote.amountIn > (await (zeroToOne ? t0 : t1).balanceOf(owner.address))) continue;

    await setNextTimestamp(now);
    let receipt: any;
    let chainError: any;
    try {
      receipt = await send(callee[fn](poolAddress, amount, owner.address, limit));
    } catch (e) {
      chainError = e;
    }
    const ctx = `[${version} seed ${seed} step ${step}] t=${now} ${fn} ${amount} feeConfig=${json(feeConfig)}`;

    if (tsError) {
      if (!chainError) throw new Error(`${ctx}\nTS reverted (${(tsError as Error).message}) but the swap succeeded`);
      stats.reverts++;
      if (process.env.PLUGIN_DEBUG) console.log(ctx, (tsError as Error).message);
      expectedPlugin = expectedPool = undefined;
      continue;
    }
    if (chainError) throw new Error(`${ctx}\nchain reverted (${chainError.shortMessage ?? chainError.message}) but TS quoted ${json(result!.quote)}`);

    const ev = receipt.logs
      .filter((l: any) => l.address.toLowerCase() === poolAddress.toLowerCase())
      .map((l: any) => pool.interface.parseLog(l))
      .find((e: any) => e?.name === 'Swap');
    const q = result!.quote;
    const got = json([ev.args.amount0, ev.args.amount1, ev.args.price, Number(ev.args.tick)]);
    const want = json([q.amount0, q.amount1, q.stateAfter.sqrtPrice, q.stateAfter.tick]);
    if (got !== want) throw new Error(`${ctx}\nswap mismatch (TS fee ${q.fee})\n  chain ${got}\n  ts    ${want}`);

    stats.swaps++;
    stats.fees.add(q.fee);
    expectedPlugin = result!.pluginState;
    expectedPool = q.stateAfter;
  }
  tracker ??= await createTracker();
  await checkTracker(client, tracker, rng, `[${caseId} seed ${seed} end]`);
  return { tracker: tracker.stats.refreshes, swaps: stats.swaps, reverts: stats.reverts, distinctFees: stats.fees.size, sameBlock: stats.sameBlock };
}

describe('default plugin parity', () => {
  // a long oracle history loaded partially: the replay runs out of loaded timepoints and the tracker re-reads the plugin
  for (const caseId of ['1.0', '1.3', '1.2.1-v2']) {
    it(`${caseId} tracker re-reads the plugin when the oracle window is not loaded`, async () => {
      const stats = await runScenario(caseId, 1, { steadyGap: 600, steps: 220, trackerStart: 180, trackerOptions: { maxFullWindow: 4, horizonSeconds: 60 } });
      console.log(`      ${caseId} long history: ${json(stats)}`);
      expect(stats.tracker.plugin).to.be.greaterThan(0);
    });
  }

  for (const caseId of CASES) {
    describe(`Integral ${caseId}`, () => {
      for (let seed = 1; seed <= SEEDS; seed++) {
        it(`random scenario ${seed}`, async () => {
          const stats = await runScenario(caseId, seed);
          console.log(`      ${caseId} seed ${seed}: ${json(stats)}`);
          expect(stats.swaps).to.be.greaterThan(0);
        });
      }
    });
  }
});
