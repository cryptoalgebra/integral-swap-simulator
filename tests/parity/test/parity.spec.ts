/**
 * Differential test: random pools, positions, plugin settings and swaps on the real contracts of every Integral version.
 * Each swap is quoted by the TS library first and then executed on chain. Amounts, price, tick, liquidity,
 * tick pointers and the tick list must match exactly, and reverts must match.
 *
 *   VERSIONS=1.2.3,1.3 SEEDS=5 STEPS=300 pnpm parity
 */
import { expect } from 'chai';
import type { Interface } from 'ethers';
import { ethers, network } from 'hardhat';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createPublicClient, custom, type PublicClient } from 'viem';
import {
  AlgebraRevertError,
  INTEGRAL_VERSIONS,
  MAX_SQRT_RATIO,
  MAX_TICK,
  MIN_SQRT_RATIO,
  MIN_TICK,
  PluginFlags,
  applyModifyPosition,
  getSqrtRatioAtTick,
  quoteSwap,
  type IntegralVersion,
  type PoolState,
  type SwapHooks,
  type SwapQuote,
} from '@cryptoalgebra/integral-quoter';
import { PoolTracker, loadPoolState } from '@cryptoalgebra/integral-quoter-state';
import { checkTracker } from './tracking';

const VERSIONS = (process.env.VERSIONS?.split(',') ?? INTEGRAL_VERSIONS) as IntegralVersion[];
const SEEDS = Number(process.env.SEEDS ?? 3);
const STEPS = Number(process.env.STEPS ?? 150);

const { BEFORE_SWAP, DYNAMIC_FEE, AFTER_SWAP_CALCULATION, AMOUNT_DELTAS } = PluginFlags;

interface Artifact {
  commit: string;
  contracts: Record<string, { abi: any[]; bytecode: string }>;
}

function loadArtifact(version: string): Artifact {
  return JSON.parse(readFileSync(path.join(__dirname, '..', 'artifacts', `core-${version}.json`), 'utf8'));
}

// ---------- randomness ----------

class Rng {
  private s: bigint;
  constructor(seed: number) {
    this.s = BigInt(seed) * 0x9e3779b97f4a7c15n + 1n;
  }
  next(): number {
    // splitmix64
    this.s = (this.s + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
    let z = this.s;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
    z ^= z >> 31n;
    return Number(z >> 11n) / 2 ** 53;
  }
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }
  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)];
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  /** log-uniform in [10^lo, 10^hi] */
  bigLog(lo: number, hi: number): bigint {
    const exp = lo + this.next() * (hi - lo);
    const whole = Math.floor(exp);
    const mantissa = BigInt(Math.floor(10 ** (exp - whole) * 1e6));
    const v = (mantissa * 10n ** BigInt(whole)) / 1_000_000n;
    return v > 0n ? v : 1n;
  }
}

// ---------- helpers ----------

const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x instanceof Map ? [...x.entries()] : x));

function diffState(expected: PoolState, actual: PoolState): string[] {
  const out: string[] = [];
  for (const key of ['sqrtPrice', 'tick', 'lastFee', 'pluginConfig', 'liquidity', 'prevTickGlobal', 'nextTickGlobal', 'feeMode'] as const) {
    if (expected[key] !== actual[key]) out.push(`${key}: expected ${expected[key]} got ${actual[key]}`);
  }
  const keys = new Set([...expected.ticks.keys(), ...actual.ticks.keys()]);
  for (const t of keys) {
    const e = expected.ticks.get(t);
    const a = actual.ticks.get(t);
    if (!e || !a) {
      out.push(`tick ${t}: expected ${json(e)} got ${json(a)}`);
      continue;
    }
    if (e.liquidityDelta !== a.liquidityDelta || e.prevTick !== a.prevTick || e.nextTick !== a.nextTick) {
      out.push(`tick ${t}: expected ${json(e)} got ${json(a)}`);
    } else if (e.liquidityTotal !== undefined && a.liquidityTotal !== undefined && e.liquidityTotal !== a.liquidityTotal) {
      out.push(`tick ${t} liquidityTotal: expected ${e.liquidityTotal} got ${a.liquidityTotal}`);
    }
  }
  return out;
}

function revertName(error: any, ifaces: Interface[]): string | undefined {
  const data: string | undefined = error?.data ?? error?.error?.data ?? error?.info?.error?.data;
  if (!data || data === '0x') return undefined;
  for (const iface of ifaces) {
    try {
      const parsed = iface.parseError(data);
      if (parsed) return parsed.name;
    } catch {
      // not this interface
    }
  }
  return undefined;
}

const CUSTOM_ERROR_REASONS = new Set([
  'zeroAmountRequired',
  'invalidAmountRequired',
  'notInitialized',
  'invalidLimitSqrtPrice',
  'dynamicFeeDisabled',
  'incorrectPluginFee',
  'invalidOverrideFee',
  'amountDeltasDisabled',
  'invalidAmountInDecrease',
  'invalidAmountInIncrease',
  'invalidAmountOutDecrease',
  'liquiditySub',
  'liquidityAdd',
  'tickOutOfRange',
  'priceOutOfRange',
]);

// ---------- scenario ----------

type Family = 'v1.0' | 'v1.2' | 'v1.3';
const familyOf = (v: IntegralVersion): Family => (v === '1.0' || v === '1.1' ? 'v1.0' : v === '1.3' ? 'v1.3' : 'v1.2');

const PLUGIN_CONFIGS: Record<Family, number[]> = {
  'v1.0': [0, BEFORE_SWAP, BEFORE_SWAP | DYNAMIC_FEE],
  'v1.2': [0, BEFORE_SWAP, BEFORE_SWAP | DYNAMIC_FEE],
  'v1.3': [
    0,
    BEFORE_SWAP,
    BEFORE_SWAP | DYNAMIC_FEE,
    BEFORE_SWAP | DYNAMIC_FEE | AFTER_SWAP_CALCULATION | AMOUNT_DELTAS,
    BEFORE_SWAP | AMOUNT_DELTAS,
    AFTER_SWAP_CALCULATION | AMOUNT_DELTAS,
    AFTER_SWAP_CALCULATION,
  ],
};

/** Mirror of the mock plugin storage, used both to configure the contract and as the TS hook model. */
interface PluginParams {
  // 1.0 / 1.1 harness
  nextFee: number;
  setFeeOnSwap: boolean;
  // 1.2.x MockPoolPlugin
  overrideFee: number;
  pluginFee: number;
  // 1.3 MockPoolPlugin
  dynamicFee: number;
  amountInDecrease: bigint;
  amountInIncrease: bigint;
  amountOutDecrease: bigint;
}

function hooksFor(family: Family, p: PluginParams): SwapHooks {
  if (family === 'v1.0') return { beforeSwap: () => (p.setFeeOnSwap ? { lastFee: p.nextFee } : {}) };
  if (family === 'v1.2') return { beforeSwap: () => ({ overrideFee: p.overrideFee, pluginFee: p.pluginFee }) };
  return {
    beforeSwap: () => ({ overrideFee: p.dynamicFee, amountInDecrease: p.amountInDecrease }),
    afterSwapCalculation: () => ({ amountInIncrease: p.amountInIncrease, amountOutDecrease: p.amountOutDecrease }),
  };
}

interface Position {
  bottom: number;
  top: number;
  liquidity: bigint;
}

async function runScenario(version: IntegralVersion, seed: number) {
  const rng = new Rng(seed * 1000 + INTEGRAL_VERSIONS.indexOf(version));
  const family = familyOf(version);
  const art = loadArtifact(version);
  const [owner] = await ethers.getSigners();
  const client = createPublicClient({ transport: custom(network.provider as any) }) as PublicClient;

  const deploy = async (name: string, ...args: unknown[]): Promise<any> => {
    const c = art.contracts[name];
    const contract = await new ethers.ContractFactory(c.abi, c.bytecode, owner).deploy(...args);
    await contract.waitForDeployment();
    return contract;
  };
  const send = async (p: Promise<any>) => (await p).wait();

  // core deployment, same flow as the core test fixtures
  const poolDeployerAddress = ethers.getCreateAddress({ from: owner.address, nonce: (await owner.getNonce()) + 1 });
  const factory = await deploy('AlgebraFactory', poolDeployerAddress);
  if (version === '1.3') await deploy('AlgebraPoolDeployer', factory.target, await factory.poolExtension());
  else await deploy('AlgebraPoolDeployer', factory.target);
  const vault = await deploy('AlgebraCommunityVault', factory.target, owner.address);
  const stub = await deploy('AlgebraVaultFactoryStub', vault.target);
  await send(factory.setVaultFactory(stub.target));

  // the pool supports only tokens with supply <= uint128 max
  const tokenA = await deploy('TestERC20', 2n ** 128n - 1n);
  const tokenB = await deploy('TestERC20', 2n ** 128n - 1n);
  const mockDeployer = await deploy('MockTimeAlgebraPoolDeployer');
  await send(factory.grantRole(await factory.POOLS_ADMINISTRATOR_ROLE(), mockDeployer.target));
  // deployMock keeps the given token order, so sort first
  const [t0, t1] = BigInt(tokenA.target) < BigInt(tokenB.target) ? [tokenA, tokenB] : [tokenB, tokenA];
  await send(mockDeployer.deployMock(factory.target, t0.target, t1.target));
  const poolAddress: string = await mockDeployer.computeAddress(t0.target, t1.target);
  const pool: any = new ethers.Contract(poolAddress, art.contracts.MockTimeAlgebraPool.abi, owner);
  const callee = await deploy('TestAlgebraCallee');
  for (const t of [t0, t1]) await send(t.approve(callee.target, ethers.MaxUint256));

  // price exactly on a tick sometimes, to hit the boundary cases
  const startTick = rng.int(-60000, 60000);
  const startPrice = getSqrtRatioAtTick(startTick) + (rng.chance(0.3) ? 0n : rng.bigLog(0, 20));
  await send(pool.initialize(startPrice));

  let tickSpacing = 60;
  const setTickSpacing = async (ts: number) => {
    if (ts === tickSpacing) return;
    await send(pool.setTickSpacing(ts));
    tickSpacing = ts;
  };
  await setTickSpacing(rng.pick([1, 10, 60, 200]));

  // plugin
  const plugin = family === 'v1.0' ? await deploy('HarnessFeePluginV1_0') : await deploy('MockPoolPlugin', poolAddress);
  await send(pool.setPlugin(plugin.target));
  const setConfig = async () => send(pool.setPluginConfig(rng.pick(PLUGIN_CONFIGS[family])));
  await setConfig();
  if (version === '1.3') {
    const mode = rng.pick([0, 1, 2]);
    if (mode !== 0) await send(pool.setFeeMode(mode));
  }

  const params: PluginParams = {
    nextFee: 0,
    setFeeOnSwap: false,
    overrideFee: 0,
    pluginFee: 0,
    dynamicFee: 0,
    amountInDecrease: 0n,
    amountInIncrease: 0n,
    amountOutDecrease: 0n,
  };
  // mostly settings the flags allow, sometimes invalid ones to compare the reverts
  const randomizePlugin = async (config: number, exactIn: boolean, amount: bigint) => {
    const valid = rng.chance(0.85);
    const dynamic = (config & DYNAMIC_FEE) !== 0 || (version === '1.2' && (config & BEFORE_SWAP) !== 0);
    const deltas = (config & AMOUNT_DELTAS) !== 0;
    if (family === 'v1.0') {
      params.nextFee = rng.pick([0, 1, 100, 500, 3000, 10000, 65535]);
      params.setFeeOnSwap = (dynamic || !valid) && rng.chance(0.7);
      await send(plugin.setNextFee(params.nextFee, params.setFeeOnSwap));
    } else if (family === 'v1.2') {
      const allowed = dynamic || !valid;
      params.overrideFee = allowed ? rng.pick([0, 0, 100, 3000, 50000, 999_999]) : 0;
      params.pluginFee = allowed ? rng.pick([0, 0, 0, 50, 1000, 500_000]) : 0;
      if (valid && params.overrideFee + params.pluginFee >= 1_000_000) params.pluginFee = 0;
      await send(plugin.setPluginFees(params.overrideFee, params.pluginFee));
    } else {
      const fees = [0, 0, 1, 500, 3000, 100_000, 500_000, 999_999];
      const dynamicFee = dynamic ? rng.pick(valid ? fees : [...fees, 1_000_000]) : valid ? 0 : rng.pick(fees);
      const useDeltas = (deltas || !valid) && rng.chance(0.5);
      const inDec = !useDeltas ? 0n : valid ? (exactIn ? (amount * BigInt(rng.int(0, 999))) / 1000n : 0n) : rng.bigLog(0, 24);
      const inInc = !useDeltas ? 0n : valid ? (exactIn ? 0n : rng.bigLog(0, 24)) : rng.bigLog(0, 24);
      const outDec = !useDeltas || (valid && !exactIn) ? 0n : rng.bigLog(0, 18);
      if (dynamicFee !== params.dynamicFee) await send(plugin.setDynamicFee(dynamicFee));
      if (inDec !== params.amountInDecrease) await send(plugin.setAmountInDecrease(inDec));
      if (inInc !== params.amountInIncrease) await send(plugin.setAmountInIncrease(inInc));
      if (outDec !== params.amountOutDecrease) await send(plugin.setAmountOutDecrease(outDec));
      Object.assign(params, { dynamicFee, amountInDecrease: inDec, amountInIncrease: inInc, amountOutDecrease: outDec });
    }
  };

  const positions: Position[] = [];

  const load = async () => (await loadPoolState(client, poolAddress as `0x${string}`, version, { multicall: false })).state;

  const mint = async (state: PoolState): Promise<PoolState | null> => {
    const minTick = Math.ceil(MIN_TICK / tickSpacing) * tickSpacing;
    const maxTick = Math.floor(MAX_TICK / tickSpacing) * tickSpacing;
    let bottom: number;
    let top: number;
    if (rng.chance(0.1)) {
      [bottom, top] = [minTick, maxTick];
    } else {
      const center = Math.round(state.tick / tickSpacing) * tickSpacing;
      bottom = Math.max(minTick, center - rng.int(-20, 200) * tickSpacing);
      top = Math.min(maxTick, bottom + rng.int(1, 200) * tickSpacing);
    }
    if (bottom >= top) return null;
    const liquidity = rng.bigLog(3, 25);
    let receipt;
    try {
      receipt = await send(callee.mint(poolAddress, owner.address, bottom, top, liquidity));
    } catch {
      return null;
    }
    const ev = receipt.logs.map((l: any) => pool.interface.parseLog(l)).find((e: any) => e?.name === 'Mint');
    const minted: bigint = ev.args.liquidityAmount;
    positions.push({ bottom, top, liquidity: minted });
    return applyModifyPosition(state, bottom, top, minted);
  };

  const burn = async (state: PoolState): Promise<PoolState | null> => {
    if (positions.length === 0) return null;
    const idx = rng.int(0, positions.length - 1);
    const pos = positions[idx];
    const amount = rng.chance(0.5) ? pos.liquidity : (pos.liquidity * BigInt(rng.int(1, 999))) / 1000n;
    if (amount === 0n) return null;
    await send(pool.burn(pos.bottom, pos.top, amount, '0x'));
    pos.liquidity -= amount;
    if (pos.liquidity === 0n) positions.splice(idx, 1);
    return applyModifyPosition(state, pos.bottom, pos.top, -amount);
  };

  let state = await load();
  for (let i = rng.int(3, 12); i > 0; i--) {
    const next = await mint(state);
    if (next) state = next;
  }

  const ifaces = [pool.interface, plugin.interface];
  // the pool tracked from logs alone, checked against fresh loads
  const tracker = await PoolTracker.create(client, { address: poolAddress as `0x${string}`, pluginKind: 'none' }, { multicall: false });
  expect(tracker.state.version).to.equal(version === '1.2.3' ? '1.2.2' : version);
  const stats = { swaps: 0, reverts: 0, partial: 0, crossed: 0, unaffordable: 0 };

  for (let step = 0; step < STEPS; step++) {
    if (step % 25 === 24) await checkTracker(client, tracker, rng, `[${version} seed ${seed} step ${step}]`);
    const actual = await load();
    const diff = diffState(state, actual);
    if (diff.length) throw new Error(`[${version} seed ${seed} step ${step}] state mismatch before op:\n${diff.slice(0, 10).join('\n')}`);
    state = actual;

    const op = rng.next();
    if (op < 0.1) {
      state = (await mint(state)) ?? (await load());
      continue;
    }
    if (op < 0.17) {
      state = (await burn(state)) ?? (await load());
      continue;
    }
    if (op < 0.21) {
      await setConfig();
      state = await load();
      continue;
    }
    if (op < 0.24) {
      try {
        await send(pool.setFee(rng.pick([0, 100, 500, 3000, 10000, 50000])));
      } catch {
        // reverts when the dynamic fee is active
      }
      state = await load();
      continue;
    }
    if (op < 0.26) {
      try {
        await setTickSpacing(rng.pick([1, 10, 60, 200]));
      } catch {
        // ignore
      }
      state = await load();
      continue;
    }

    // swap
    const zeroToOne = rng.chance(0.5);
    const exactIn = rng.chance(0.5);
    const amount = rng.chance(0.1) ? BigInt(rng.int(1, 1000)) : rng.bigLog(0, 26);
    let limitSqrtPrice: bigint;
    const limitKind = rng.next();
    if (limitKind < 0.5) {
      limitSqrtPrice = zeroToOne ? MIN_SQRT_RATIO + 1n : MAX_SQRT_RATIO - 1n;
    } else if (limitKind < 0.93) {
      const offset = rng.int(0, 6000);
      const tick = Math.max(MIN_TICK + 1, Math.min(MAX_TICK - 1, state.tick + (zeroToOne ? -offset : offset)));
      limitSqrtPrice = getSqrtRatioAtTick(tick);
    } else {
      // usually on the wrong side of the price
      limitSqrtPrice = getSqrtRatioAtTick(Math.max(MIN_TICK, Math.min(MAX_TICK, state.tick + rng.int(-100, 100))));
    }

    await randomizePlugin(state.pluginConfig, exactIn, amount);

    const request = {
      zeroToOne,
      amountRequired: exactIn ? amount : -amount,
      limitSqrtPrice,
      sender: callee.target as string,
      recipient: owner.address,
    };
    let quote: SwapQuote | undefined;
    let tsError: AlgebraRevertError | undefined;
    try {
      quote = quoteSwap(version, state, request, { hooks: hooksFor(family, params) });
    } catch (e) {
      if (!(e instanceof AlgebraRevertError)) throw e;
      tsError = e;
    }

    // only swaps the caller can pay for are comparable
    if (quote && quote.amountIn > (await (zeroToOne ? t0 : t1).balanceOf(owner.address))) {
      stats.unaffordable++;
      continue;
    }

    const fn = zeroToOne ? (exactIn ? 'swapExact0For1' : 'swap0ForExact1') : exactIn ? 'swapExact1For0' : 'swap1ForExact0';
    let receipt: any;
    let chainError: any;
    try {
      receipt = await send(callee[fn](poolAddress, amount, owner.address, limitSqrtPrice));
    } catch (e) {
      chainError = e;
    }

    const ctx = () =>
      `[${version} seed ${seed} step ${step}] ${fn} amount=${amount} limit=${limitSqrtPrice} plugin=${json(params)} ` +
      `price=${state.sqrtPrice} tick=${state.tick} L=${state.liquidity} fee=${state.lastFee} config=${state.pluginConfig} feeMode=${state.feeMode}`;

    if (tsError) {
      if (!chainError) throw new Error(`${ctx()}\nTS reverted with ${tsError.message} but the chain swap succeeded`);
      const name = revertName(chainError, ifaces);
      if (CUSTOM_ERROR_REASONS.has(tsError.reason) && name !== undefined) {
        expect(name, `${ctx()} revert reason`).to.equal(tsError.reason);
      }
      stats.reverts++;
      state = await load();
      continue;
    }
    if (chainError) {
      throw new Error(`${ctx()}\nchain reverted (${revertName(chainError, ifaces) ?? chainError.shortMessage ?? chainError.message}) but TS quoted ${json(quote)}`);
    }

    const ev = receipt.logs
      .filter((l: any) => l.address.toLowerCase() === poolAddress.toLowerCase())
      .map((l: any) => pool.interface.parseLog(l))
      .find((e: any) => e?.name === 'Swap');
    const q = quote!;
    const got = { amount0: ev.args.amount0, amount1: ev.args.amount1, price: ev.args.price, tick: Number(ev.args.tick), liquidity: ev.args.liquidity };
    const want = { amount0: q.amount0, amount1: q.amount1, price: q.stateAfter.sqrtPrice, tick: q.stateAfter.tick, liquidity: q.stateAfter.liquidity };
    if (json(got) !== json(want)) throw new Error(`${ctx()}\nswap mismatch\n  chain ${json(got)}\n  ts    ${json(want)}`);

    stats.swaps++;
    if (q.partialFill) stats.partial++;
    stats.crossed += q.ticksCrossed;
    state = q.stateAfter;
  }

  await checkTracker(client, tracker, rng, `[${version} seed ${seed} end]`);
  return stats;
}

describe('parity with the Algebra Integral contracts', () => {
  for (const version of VERSIONS) {
    describe(`Integral ${version}`, () => {
      for (let seed = 1; seed <= SEEDS; seed++) {
        it(`random scenario ${seed}`, async () => {
          const stats = await runScenario(version, seed);
          console.log(`      ${version} seed ${seed}: ${json(stats)}`);
          expect(stats.swaps).to.be.greaterThan(0);
        });
      }
    });
  }
});
