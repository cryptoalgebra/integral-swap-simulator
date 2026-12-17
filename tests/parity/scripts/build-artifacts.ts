/**
 * Compiles the contracts the parity tests deploy, from commits pinned in artifacts.manifest.json,
 * and writes ABI + bytecode to tests/parity/artifacts/<target>.json (not committed).
 *
 *   pnpm parity:artifacts                 build every target from the pinned commits
 *   pnpm parity:artifacts core-1.3        build some targets
 *   pnpm parity:artifacts --pin           re-pin every ref to the current origin/<ref>, then build
 *
 * Repos come from ALGEBRA_REPO / PLUGINS_REPO if set, otherwise a blobless clone in tests/parity/.repos.
 * Solc comes from the Hardhat compiler cache, or is downloaded from binaries.soliditylang.org.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import path from 'node:path';

type RepoName = 'algebra' | 'plugins';

interface Manifest {
  repos: Record<RepoName, { url: string; env: string }>;
  pins: Record<RepoName, Record<string, string>>;
}

type Source = { repo: RepoName; ref: string; path: string } | { npm: string; path: string } | { local: string };

interface Target {
  name: string;
  solc: string;
  evmVersion: string;
  entries: string[];
  resolve(unit: string): Source;
  contracts: string[];
}

const PARITY_DIR = path.resolve(__dirname, '..');
const MANIFEST_PATH = path.join(PARITY_DIR, 'artifacts.manifest.json');
const OUT_DIR = path.join(PARITY_DIR, 'artifacts');
const SOLC_CACHE = path.join(PARITY_DIR, '.solc-cache');
const REPOS_DIR = path.join(PARITY_DIR, '.repos');

const manifest: Manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));

// ---------- repos ----------

const repoDirs: Partial<Record<RepoName, string>> = {};

function git(repo: RepoName, ...args: string[]): string {
  return execFileSync('git', ['-C', repoDir(repo), ...args], { encoding: 'utf8', maxBuffer: 64 << 20 });
}

function repoDir(repo: RepoName): string {
  if (repoDirs[repo]) return repoDirs[repo]!;
  const { url, env } = manifest.repos[repo];
  let dir = process.env[env];
  if (!dir) {
    dir = path.join(REPOS_DIR, repo);
    if (!existsSync(dir)) {
      mkdirSync(REPOS_DIR, { recursive: true });
      execFileSync('git', ['clone', '--filter=blob:none', '--no-checkout', url, dir], { stdio: 'inherit' });
    }
  }
  repoDirs[repo] = dir;
  return dir;
}

function pinnedCommit(repo: RepoName, ref: string): string {
  const sha = manifest.pins[repo][ref];
  if (!sha) throw new Error(`${repo}:${ref} is not pinned, run with --pin`);
  try {
    git(repo, 'cat-file', '-e', `${sha}^{commit}`);
  } catch {
    git(repo, 'fetch', 'origin', sha);
  }
  return sha;
}

function pinAll(): void {
  for (const repo of Object.keys(manifest.pins) as RepoName[]) {
    git(repo, 'fetch', 'origin');
    for (const ref of Object.keys(manifest.pins[repo])) {
      manifest.pins[repo][ref] = git(repo, 'rev-parse', `origin/${ref}`).trim();
      console.log(`pinned ${repo}:${ref} ${manifest.pins[repo][ref].slice(0, 10)}`);
    }
  }
  writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n');
}

const fileCache = new Map<string, string>();
function readSource(src: Source): string {
  if ('local' in src) return readFileSync(path.join(PARITY_DIR, src.local), 'utf8');
  if ('npm' in src) return readFileSync(path.join(PARITY_DIR, 'node_modules', src.npm, src.path), 'utf8');
  const key = `${src.repo}:${src.ref}:${src.path}`;
  if (!fileCache.has(key)) fileCache.set(key, git(src.repo, 'show', `${pinnedCommit(src.repo, src.ref)}:${src.path}`));
  return fileCache.get(key)!;
}

// ---------- resolvers ----------

function stripPrefix(unit: string, prefix: string): string | undefined {
  return unit.startsWith(prefix) ? unit.slice(prefix.length) : undefined;
}

const oz = (major: 4 | 5) => (unit: string): Source | undefined => {
  const rest = stripPrefix(unit, '@openzeppelin/contracts/');
  if (rest !== undefined) return { npm: major === 4 ? 'oz-v4' : 'oz-v5', path: rest };
  const up = stripPrefix(unit, '@openzeppelin/contracts-upgradeable/');
  if (up !== undefined) return { npm: 'oz-up-v4', path: up };
  return undefined;
};

/** Core sources keyed as `contracts/...` (the core repo layout), harness files from tests/parity/harness. */
function coreResolver(ref: string, ozMajor: 4 | 5, local: Record<string, string> = {}) {
  return (unit: string): Source => {
    if (local[unit]) return { local: local[unit] };
    const fromOz = oz(ozMajor)(unit);
    if (fromOz) return fromOz;
    if (unit.startsWith('contracts/')) return { repo: 'algebra', ref, path: `src/core/${unit}` };
    throw new Error(`cannot resolve ${unit}`);
  };
}

/** Algebra repo plugin (Integral 1.0 - 1.2.1), units keyed as `plugin/contracts/...`. */
function algebraPluginResolver(ref: string) {
  return (unit: string): Source => {
    const fromOz = oz(4)(unit);
    if (fromOz) return fromOz;
    const core = stripPrefix(unit, '@cryptoalgebra/integral-core/');
    if (core !== undefined) return { repo: 'algebra', ref, path: `src/core/${core}` };
    const periphery = stripPrefix(unit, '@cryptoalgebra/integral-periphery/');
    if (periphery !== undefined) return { repo: 'algebra', ref, path: `src/periphery/${periphery}` };
    const plugin = stripPrefix(unit, 'plugin/');
    if (plugin !== undefined) return { repo: 'algebra', ref, path: `src/plugin/${plugin}` };
    throw new Error(`cannot resolve ${unit}`);
  };
}

/** plugins-monorepo sources, units keyed by npm package name as the packages import each other. */
function pluginsMonorepoResolver(pluginsRef: string, coreRef: string, ozMajor: 4 | 5) {
  let dirs: Map<string, string> | undefined;
  const packageDirs = () => {
    if (dirs) return dirs;
    dirs = new Map();
    const sha = pinnedCommit('plugins', pluginsRef);
    for (const file of git('plugins', 'ls-tree', '-r', '--name-only', sha, 'packages').split('\n')) {
      const m = /^packages\/([^/]+)\/package\.json$/.exec(file);
      if (m) dirs.set(JSON.parse(git('plugins', 'show', `${sha}:${file}`)).name, m[1]);
    }
    return dirs;
  };
  return (unit: string): Source => {
    const fromOz = oz(ozMajor)(unit);
    if (fromOz) return fromOz;
    const core = stripPrefix(unit, '@cryptoalgebra/integral-core/');
    if (core !== undefined) return { repo: 'algebra', ref: coreRef, path: `src/core/${core}` };
    const periphery = stripPrefix(unit, '@cryptoalgebra/integral-periphery/');
    if (periphery !== undefined) return { repo: 'algebra', ref: coreRef, path: `src/periphery/${periphery}` };
    const almVault = stripPrefix(unit, '@cryptoalgebra/alm-vault/');
    if (almVault !== undefined) return { npm: '@cryptoalgebra/alm-vault', path: almVault };
    const testUtils = stripPrefix(unit, 'test-utils/');
    if (testUtils !== undefined) return { repo: 'plugins', ref: pluginsRef, path: `packages/test-utils/${testUtils}` };
    const m = /^(@cryptoalgebra\/[^/]+)\/(.*)$/.exec(unit);
    if (m && packageDirs().has(m[1])) return { repo: 'plugins', ref: pluginsRef, path: `packages/${packageDirs().get(m[1])}/${m[2]}` };
    throw new Error(`cannot resolve ${unit}`);
  };
}

// ---------- targets ----------

const CORE_ENTRIES = [
  'contracts/AlgebraFactory.sol',
  'contracts/AlgebraPoolDeployer.sol',
  'contracts/AlgebraCommunityVault.sol',
  'contracts/AlgebraVaultFactoryStub.sol',
  'contracts/test/MockTimeAlgebraPoolDeployer.sol',
  'contracts/test/MockTimeAlgebraPool.sol',
  'contracts/test/TestAlgebraCallee.sol',
  'contracts/test/TestERC20.sol',
  'contracts/test/MockPoolPlugin.sol',
];
const CORE_CONTRACTS = [
  'AlgebraFactory',
  'AlgebraPoolDeployer',
  'AlgebraCommunityVault',
  'AlgebraVaultFactoryStub',
  'MockTimeAlgebraPoolDeployer',
  'MockTimeAlgebraPool',
  'TestAlgebraCallee',
  'TestERC20',
  'MockPoolPlugin',
  'AlgebraPoolExtension',
  'HarnessFeePluginV1_0',
];
const V1_0_HARNESS = { 'contracts/test/HarnessFeePluginV1_0.sol': 'harness/HarnessFeePluginV1_0.sol' };

function coreTarget(version: string): Target {
  const ref = `integral-v${version}`;
  const pre13 = version !== '1.3';
  const local = version === '1.0' || version === '1.1' ? V1_0_HARNESS : {};
  return {
    name: `core-${version}`,
    solc: pre13 ? '0.8.20' : '0.8.26',
    evmVersion: pre13 ? 'paris' : 'cancun',
    entries: [...CORE_ENTRIES, ...(pre13 ? [] : ['contracts/AlgebraPoolExtension.sol']), ...Object.keys(local)],
    resolve: coreResolver(ref, pre13 ? 4 : 5, local),
    contracts: CORE_CONTRACTS,
  };
}

const UPGRADEABLE_PLUGIN_ENTRIES = [
  '@cryptoalgebra/default-plugin/contracts/AlgebraUpgradeablePlugin.sol',
  '@cryptoalgebra/default-plugin/contracts/AlgebraUpgradeablePluginFactory.sol',
  '@cryptoalgebra/volatility-oracle-plugin/contracts/VolatilityOraclePluginImplementation.sol',
  '@cryptoalgebra/dynamic-fee-plugin/contracts/DynamicFeePluginImplementation.sol',
  '@cryptoalgebra/farming-proxy-plugin/contracts/FarmingProxyPluginImplementation.sol',
  '@cryptoalgebra/alm-plugin/contracts/AlmPluginImplementation.sol',
  '@cryptoalgebra/safety-switch-plugin/contracts/SecurityPluginImplementation.sol',
  '@cryptoalgebra/safety-switch-plugin/contracts/SecurityRegistry.sol',
  '@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol',
];
const UPGRADEABLE_PLUGIN_CONTRACTS = [
  'AlgebraUpgradeablePlugin',
  'AlgebraUpgradeablePluginFactory',
  'VolatilityOraclePluginImplementation',
  'DynamicFeePluginImplementation',
  'FarmingProxyPluginImplementation',
  'AlmPluginImplementation',
  'SecurityPluginImplementation',
  'SecurityRegistry',
  'TransparentUpgradeableProxy',
];

const TARGETS: Target[] = [
  ...['1.0', '1.1', '1.2', '1.2.1', '1.2.2', '1.2.3', '1.3'].map(coreTarget),
  ...['1.0', '1.1'].map(
    (version): Target => ({
      name: `plugin-${version}`,
      solc: '0.8.20',
      evmVersion: 'paris',
      entries: ['plugin/contracts/AlgebraBasePluginV1.sol'],
      resolve: algebraPluginResolver(`integral-v${version}`),
      contracts: ['AlgebraBasePluginV1'],
    }),
  ),
  {
    name: 'plugin-1.2.1-v2',
    solc: '0.8.20',
    evmVersion: 'paris',
    entries: ['plugin/contracts/AlgebraBasePluginV2.sol'],
    resolve: algebraPluginResolver('integral-v1.2.1'),
    contracts: ['AlgebraBasePluginV2'],
  },
  {
    name: 'plugin-1.2.3',
    solc: '0.8.20',
    evmVersion: 'paris',
    entries: UPGRADEABLE_PLUGIN_ENTRIES,
    resolve: pluginsMonorepoResolver('1.2.3-master', 'integral-v1.2.3', 4),
    contracts: UPGRADEABLE_PLUGIN_CONTRACTS,
  },
  {
    name: 'plugin-1.3',
    solc: '0.8.26',
    evmVersion: 'cancun',
    entries: UPGRADEABLE_PLUGIN_ENTRIES,
    resolve: pluginsMonorepoResolver('1.3-base', 'integral-v1.3', 5),
    contracts: UPGRADEABLE_PLUGIN_CONTRACTS,
  },
  {
    // runtime code for the smoke tests, deployed with a state override in eth_call
    name: 'swap-simulator',
    solc: '0.8.20',
    evmVersion: 'paris',
    entries: ['SwapSimulator.sol'],
    resolve: (unit) => {
      if (unit === 'SwapSimulator.sol') return { local: 'harness/SwapSimulator.sol' };
      throw new Error(`cannot resolve ${unit}`);
    },
    contracts: ['SwapSimulator'],
  },
  {
    name: 'oracle-lib',
    solc: '0.8.26',
    evmVersion: 'cancun',
    entries: [
      '@cryptoalgebra/volatility-oracle-plugin/contracts/test/VolatilityOracleTest.sol',
      '@cryptoalgebra/dynamic-fee-plugin/contracts/test/AdaptiveFeeTest.sol',
    ],
    resolve: pluginsMonorepoResolver('1.3-base', 'integral-v1.3', 5),
    contracts: ['VolatilityOracleTest', 'AdaptiveFeeTest'],
  },
];

// ---------- compile ----------

function importsOf(source: string): string[] {
  const re = /import\s+(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]\s*;/g;
  const out: string[] = [];
  for (let m = re.exec(source); m; m = re.exec(source)) out.push(m[1]);
  return out;
}

function collectSources(target: Target): { sources: Record<string, { content: string }>; commits: Set<string> } {
  const sources: Record<string, { content: string }> = {};
  const commits = new Set<string>();
  const queue = [...target.entries];
  while (queue.length) {
    const unit = queue.pop()!;
    if (sources[unit]) continue;
    const src = target.resolve(unit);
    if ('repo' in src) commits.add(`${src.repo}:${src.ref}@${pinnedCommit(src.repo, src.ref)}`);
    const content = readSource(src);
    sources[unit] = { content };
    for (const imp of importsOf(content)) {
      queue.push(imp.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(unit), imp)) : imp);
    }
  }
  return { sources, commits };
}

function solcPlatform(): string {
  const p = platform();
  if (p === 'win32') return 'windows-amd64';
  if (p === 'darwin') return 'macosx-amd64';
  return 'linux-amd64';
}

async function findSolc(version: string): Promise<string> {
  const plat = solcPlatform();
  const fromEnv = process.env[`SOLC_${version.replace(/\./g, '_')}`];
  if (fromEnv) return fromEnv;
  const dirs = [
    path.join(process.env.LOCALAPPDATA ?? '', 'hardhat-nodejs', 'Cache', 'compilers-v2', plat),
    path.join(homedir(), '.cache', 'hardhat-nodejs', 'compilers-v2', plat),
    path.join(homedir(), 'Library', 'Caches', 'hardhat-nodejs', 'compilers-v2', plat),
    SOLC_CACHE,
  ];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    const file = readdirSync(dir).find((f) => f.includes(`-v${version}+commit.`) && !f.endsWith('.json'));
    if (file) return path.join(dir, file);
  }
  const list = (await (await fetch(`https://binaries.soliditylang.org/${plat}/list.json`)).json()) as { releases: Record<string, string> };
  const file = list.releases[version];
  if (!file) throw new Error(`solc ${version} is not published for ${plat}`);
  mkdirSync(SOLC_CACHE, { recursive: true });
  const target = path.join(SOLC_CACHE, file);
  writeFileSync(target, Buffer.from(await (await fetch(`https://binaries.soliditylang.org/${plat}/${file}`)).arrayBuffer()));
  chmodSync(target, 0o755);
  return target;
}

async function build(target: Target): Promise<void> {
  const { sources, commits } = collectSources(target);
  const input = {
    language: 'Solidity',
    sources,
    settings: {
      evmVersion: target.evmVersion,
      // the upgradeable plugin reads the pool address from proxy code at an offset that needs the optimizer on
      optimizer: { enabled: true, runs: 200 },
      metadata: { bytecodeHash: 'none' },
      outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } },
    },
  };
  const solc = await findSolc(target.solc);
  const raw = execFileSync(solc, ['--standard-json'], { input: JSON.stringify(input), maxBuffer: 1 << 30, encoding: 'utf8' });
  const output = JSON.parse(raw);
  const errors = (output.errors ?? []).filter((e: any) => e.severity === 'error');
  if (errors.length) throw new Error(`solc errors in ${target.name}:\n${errors.map((e: any) => e.formattedMessage).join('\n')}`);

  const contracts: Record<string, { abi: unknown; bytecode: string; deployedBytecode: string }> = {};
  for (const file of Object.keys(output.contracts)) {
    for (const [name, c] of Object.entries<any>(output.contracts[file])) {
      if (!target.contracts.includes(name)) continue;
      if (contracts[name]) throw new Error(`duplicate contract ${name} in ${target.name}`);
      contracts[name] = { abi: c.abi, bytecode: '0x' + c.evm.bytecode.object, deployedBytecode: '0x' + c.evm.deployedBytecode.object };
    }
  }
  const missing = target.contracts.filter((c) => !contracts[c] && c !== 'AlgebraPoolExtension' && c !== 'HarnessFeePluginV1_0');
  if (missing.length) throw new Error(`${target.name}: missing ${missing.join(', ')}`);

  mkdirSync(OUT_DIR, { recursive: true });
  const out = { target: target.name, sources: [...commits].sort(), solc: target.solc, evmVersion: target.evmVersion, contracts };
  writeFileSync(path.join(OUT_DIR, `${target.name}.json`), JSON.stringify(out));
  console.log(`${target.name}: ${Object.keys(contracts).length} contracts from ${[...commits].join(', ')}`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--pin')) pinAll();
  const only = args.filter((a) => !a.startsWith('--'));
  for (const target of TARGETS) if (only.length === 0 || only.includes(target.name)) await build(target);
  // a cache key for CI: changes when the manifest or this script changes
  const key = createHash('sha256').update(readFileSync(MANIFEST_PATH)).update(readFileSync(__filename)).digest('hex').slice(0, 16);
  writeFileSync(path.join(OUT_DIR, '.key'), key);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
