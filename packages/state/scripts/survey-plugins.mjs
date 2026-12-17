import { readFile, rename, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { createPublicClient, http, parseAbi, zeroAddress } from 'viem';
import {
  arbitrum, avalanche, base, bsc, citrea, coreDao, flare, hemi, hyperEvm, mainnet, mantle, monad,
  plumeMainnet, polygon, robinhood, soneium, sonic, taiko, telos,
} from 'viem/chains';
import {
  createPluginBytecodeReader, fetchSubgraphPoolAddresses, findPluginImplementation, findVerifiedPluginFamily, listDeployments,
  readPoolFactory, readPoolInitCodeHash, resolvePluginKind, verifiedPluginModel,
} from '../dist/index.js';

const LANDING_URL = 'https://api.algebra.finance/api/landingData/';
const DAY_MS = 86_400_000;
const CHAINS = {
  Arbitrum: arbitrum, Avalanche: avalanche, Base: base, BSC: bsc, Citrea: citrea, 'Core DAO': coreDao,
  Ethereum: mainnet, Flare: flare, Hemi: hemi, Hyperliquid: hyperEvm, Mantle: mantle, Monad: monad,
  Plume: plumeMainnet, Polygon: polygon, Robinhood: robinhood, Soneium: soneium, Sonic: sonic,
  Taiko: taiko, Telos: telos,
};
const LANDING_NAMES = {
  'Telos:Swapsicle': 'Swapsicle Telos',
  'Mantle:Swapsicle': 'Swapsicle Mantle',
  'Taiko:Swapsicle': 'Swapsicle Taiko',
  'Base:QuickSwap V4': 'QuickSwap Base',
  'Polygon:QuickSwap V4': 'QuickSwap Polygon Integral',
  'Soneium:QuickSwap V4': 'QuickSwap Soneium',
  'Arbitrum:Camelot AMMv4': 'Camelot Integral',
  'Monad:Atlantis': 'Atlantis Monad',
  'Base:Nami': 'Nami Base',
  'Ethereum:Nami': 'Nami Ethereum',
  'Robinhood:Nami': 'Nami Robinhood',
  'Robinhood:KittenSwap': 'KittenSwap Robinhood',
};
const BATCH_RPC = {
  Base: 'https://base-rpc.publicnode.com',
  BSC: 'https://bsc-rpc.publicnode.com',
  Flare: flare.rpcUrls.default.http[0],
  Hyperliquid: 'https://hyperliquid-rpc.publicnode.com',
  Monad: monad.rpcUrls.default.http[0],
  Sonic: 'https://sonic-rpc.publicnode.com',
};
const OFFICIAL_POOL_LISTS = {
  'Base:0xf4502a98a15e82d66d28d2381e2f3a407ea45b83': 'https://api.nami.fi/api/v1/pools/list?chainIds=8453',
};
const FACTORY_LOG_STARTS = {
  'Hyperliquid:0x5f95e92c338e6453111fc55ee66d4aafcce661a7': '11017520',
};
const PLUGIN_ABI = parseAbi([
  'function plugin() view returns (address)',
  'function getActiveModuleNames() view returns (string[])',
]);
const FACTORY_EVENTS = parseAbi([
  'event Pool(address indexed token0, address indexed token1, address pool)',
  'event CustomPool(address indexed deployer, address indexed token0, address indexed token1, address pool)',
]);

const { values } = parseArgs({
  options: {
    'activity-days': { type: 'string', default: '60' },
    'min-tvl-usd': { type: 'string', default: '50000' },
    'volume-days': { type: 'string', default: '7' },
    'min-daily-volume-usd': { type: 'string', default: '1000' },
    'landing-data': { type: 'string' },
    'summary-only': { type: 'boolean' },
    plan: { type: 'boolean' },
    network: { type: 'string', multiple: true },
    dex: { type: 'string', multiple: true },
    out: { type: 'string' },
  },
});
const activityDays = Number(values['activity-days']);
const minTvlUSD = Number(values['min-tvl-usd']);
const volumeDays = Number(values['volume-days']);
const minDailyVolumeUSD = Number(values['min-daily-volume-usd']);
if (![activityDays, volumeDays].every((days) => Number.isSafeInteger(days) && days > 0) ||
    ![minTvlUSD, minDailyVolumeUSD].every((minimum) => Number.isFinite(minimum) && minimum >= 0)) {
  throw new Error('Expected positive integer day counts and nonnegative TVL and volume thresholds');
}

if (typeof process.loadEnvFile === 'function') {
  try { process.loadEnvFile(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

const now = Date.now();
const landing = values['landing-data']
  ? JSON.parse(await readFile(values['landing-data'], 'utf8'))
  : await fetch(LANDING_URL, { signal: AbortSignal.timeout(30_000) }).then(async (response) => {
    if (!response.ok) throw new Error(`landingData HTTP ${response.status}`);
    return response.json();
  });
if (!landing || typeof landing !== 'object' || Array.isArray(landing)) throw new Error('Invalid landingData response');

const deployments = listDeployments().filter((d) => d.version);
const networkFilter = values.network?.map((network) => network.toLowerCase());
const dexFilter = values.dex?.map((name) => name.toLowerCase());
if (networkFilter?.some((network) => !deployments.some((d) => d.network.toLowerCase() === network))) {
  throw new Error('Unknown Integral network in --network');
}
if (dexFilter?.some((name) => !deployments.some((d) => d.name.toLowerCase() === name))) {
  throw new Error('Unknown Integral DEX in --dex');
}
const report = {
  surveyedAt: new Date(now).toISOString(), activityDays, minTvlUSD, volumeDays, minDailyVolumeUSD,
  deployments: [], implementations: {},
};

function nonnegativeNumber(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function recentVolume(days) {
  if (!Array.isArray(days)) return {};
  const end = Math.floor(now / DAY_MS) * DAY_MS / 1000;
  const start = end - volumeDays * DAY_MS / 1000;
  const volumes = new Map();
  for (const day of days) {
    if (!Number.isSafeInteger(day?.date) || day.date < start || day.date >= end || volumes.has(day.date)) continue;
    const volume = nonnegativeNumber(day.volumeUSD);
    if (volume === undefined) return { volumeDataDays: volumes.size };
    volumes.set(day.date, volume);
  }
  const volumeUSD = [...volumes.values()].reduce((sum, volume) => sum + volume, 0);
  return { volumeUSD, dailyVolumeUSD: volumeUSD / volumeDays, volumeDataDays: volumes.size };
}

function activityFor(deployment) {
  const { network, name } = deployment;
  const landingKey = LANDING_NAMES[`${network}:${name}`] ?? name;
  const record = landing[landingKey];
  const tvlUSD = nonnegativeNumber(record?.now?.[0]?.totalValueLockedUSD);
  const lastDay = Array.isArray(record?.daysData)
    ? record.daysData.reduce((latest, day) => (
      Number.isSafeInteger(day?.date) && day.date * 1000 <= now ? Math.max(day.date, latest) : latest
    ), 0)
    : undefined;
  const metrics = {
    landingKey,
    tvlUSD,
    lastDay: lastDay ? new Date(lastDay * 1000).toISOString().slice(0, 10) : undefined,
    ...recentVolume(record?.daysData),
  };
  if (!record) return { ...metrics, status: 'missing-landing-data' };
  if (lastDay !== undefined && lastDay * 1000 < now - activityDays * DAY_MS) return { ...metrics, status: 'inactive' };
  if (tvlUSD !== undefined && tvlUSD < minTvlUSD) return { ...metrics, status: 'low-tvl' };
  if (tvlUSD === undefined || lastDay === undefined ||
      (minDailyVolumeUSD > 0 && metrics.dailyVolumeUSD === undefined)) return { ...metrics, status: 'missing-metrics' };
  if (metrics.dailyVolumeUSD < minDailyVolumeUSD) return { ...metrics, status: 'low-volume' };
  return { ...metrics, status: 'selected' };
}

function safeMessage(error) {
  const status = error.walk?.((cause) => typeof cause?.status === 'number')?.status;
  const message = String(error.shortMessage ?? error.message ?? error).replace(/https?:\/\/[^\s]+/g, '[URL]');
  const apiKey = process.env.THE_GRAPH_API_KEY;
  const redacted = apiKey ? message.replaceAll(apiKey, '[key]') : message;
  return `${status ? `HTTP ${status} ` : ''}${redacted}`.slice(0, 300);
}

function classifyQuoteModel(coreVersion, bytecode, modules) {
  const verified = verifiedPluginModel(bytecode.codeHash, coreVersion);
  if (verified) return { status: 'verified-bytecode', ...verified };
  const family = bytecode.poolIndependentCodeHash && findVerifiedPluginFamily(bytecode.poolIndependentCodeHash, coreVersion);
  if (family?.quoteModel) return { status: 'verified-family', ...family.quoteModel };
  if (modules?.length) {
    const candidate = resolvePluginKind(coreVersion, modules);
    if (candidate.kind === 'unsupported') return { status: 'unsupported-modules', note: candidate.note };
    if (candidate.kind !== 'none') return { status: 'module-candidate', ...candidate };
    return { status: 'modules-without-fee-model' };
  }
  return { status: bytecode.poolIndependentCodeHash ? 'unverified-family' : 'unidentified' };
}

async function fetchFactoryPoolAddresses(client, address, fromBlock, blockNumber, step) {
  if (fromBlock < 0n || fromBlock > blockNumber || step <= 0n) throw new RangeError('Invalid factory log range');
  const pools = new Set();
  const parallelRanges = 12;
  for (let start = fromBlock; start <= blockNumber; start += BigInt(parallelRanges) * step) {
    const ranges = Array.from({ length: parallelRanges }, (_, index) => start + BigInt(index) * step)
      .filter((first) => first <= blockNumber);
    const batches = await Promise.all(ranges.map((first) => client.getLogs({
      address, events: FACTORY_EVENTS, strict: true, fromBlock: first,
      toBlock: first + step - 1n < blockNumber ? first + step - 1n : blockNumber,
    })));
    for (const log of batches.flat()) pools.add(log.args.pool.toLowerCase());
  }
  return [...pools].sort();
}

async function fetchListedPoolAddresses(url, chainId) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Pool list HTTP ${response.status}`);
  const { data } = await response.json();
  if (!Array.isArray(data)) throw new Error('Invalid pool list response');
  const addresses = data.map((pool) => {
    if (pool.chainId !== chainId || !/^0x[0-9a-f]{40}$/i.test(pool.address)) {
      throw new Error('Pool list contains an invalid address or chain');
    }
    return pool.address.toLowerCase();
  });
  return [...new Set(addresses)].sort();
}

async function survey(deployment, row) {
  const { factory, name: dex, network, version: coreVersion } = deployment;
  const chain = CHAINS[network];
  const envNetwork = network.toUpperCase().replace(/\W+/g, '_');
  const subgraph = process.env[`SURVEY_SUBGRAPH_${factory.toUpperCase()}`] ?? deployment.subgraph;
  const apiKey = process.env.THE_GRAPH_API_KEY;
  const deploymentKey = `${network}:${factory.toLowerCase()}`;
  const poolList = OFFICIAL_POOL_LISTS[deploymentKey];
  const fallbackStart = FACTORY_LOG_STARTS[deploymentKey];
  let from = process.env[`SURVEY_FACTORY_LOGS_FROM_${factory.toUpperCase()}`];
  if (!from && !subgraph && !poolList && !fallbackStart) return 'missing-subgraph';
  const graphNeedsKey = subgraph?.includes('<API_KEY>') && !apiKey;
  if (!from && graphNeedsKey && !poolList && !fallbackStart) return 'missing-graph-key';
  const override = process.env[`SURVEY_RPC_${envNetwork}`];
  const batchRpc = override ? undefined : BATCH_RPC[network];
  const rpc = override ?? batchRpc ?? chain?.rpcUrls.default.http[0];
  if (!rpc) return 'missing-rpc';

  const client = createPublicClient({
    chain,
    batch: { multicall: { wait: 5 } },
    transport: http(rpc, {
      batch: batchRpc ? { batchSize: 12, wait: 10 } : false,
      timeout: 15_000,
      retryCount: 3,
      retryDelay: 500,
    }),
  });
  const chainId = await client.getChainId();
  if (chain && chainId !== chain.id) throw new Error(`RPC chain ${chainId} differs from registry network ${network}`);
  let indexed;
  if (!from && subgraph && !graphNeedsKey) {
    try {
      indexed = await fetchSubgraphPoolAddresses(subgraph.replace('<API_KEY>', apiKey ?? ''));
    } catch (error) {
      if (!poolList && !fallbackStart) throw error;
      row.subgraphError = safeMessage(error);
    }
  }
  const listed = !from && !indexed && poolList ? await fetchListedPoolAddresses(poolList, chainId) : undefined;
  if (!indexed && !listed) from ??= fallbackStart;
  const head = await client.getBlockNumber({ cacheTime: 0 });
  const stableHead = head > 5n ? head - 5n : head;
  const blockNumber = indexed && indexed.blockNumber > stableHead ? indexed.blockNumber : stableHead;
  const archiveRpc = from && process.env[`SURVEY_FACTORY_LOGS_RPC_${envNetwork}`];
  const logClient = archiveRpc
    ? createPublicClient({ chain, transport: http(archiveRpc, { timeout: 15_000, retryCount: 3, retryDelay: 500 }) })
    : client;
  if (archiveRpc && await logClient.getChainId() !== chainId) throw new Error(`Factory log RPC is on a different chain than ${network}`);
  const addresses = indexed?.addresses ?? listed ?? await fetchFactoryPoolAddresses(
    logClient, factory, BigInt(from), blockNumber, BigInt(process.env[`SURVEY_FACTORY_LOGS_STEP_${envNetwork}`] ?? '50000'),
  );
  const initCodeHash = await readPoolInitCodeHash(client, factory, blockNumber);
  Object.assign(row, {
    chainId, blockNumber: Number(blockNumber), initCodeHash, indexedPools: addresses.length,
    ...(indexed ? { poolSource: 'subgraph', subgraphBlock: Number(indexed.blockNumber) }
      : listed ? { poolSource: 'dex-api', poolSourceUrl: poolList }
        : { poolSource: 'factory-logs', factoryLogStartBlock: Number(from) }),
    foreignPools: 0, withoutPlugin: 0, plugins: 0, poolErrors: [],
  });
  const inspect = createPluginBytecodeReader(client, blockNumber);
  const moduleLists = new Map();
  for (let offset = 0; offset < addresses.length; offset += 16) {
    const batch = addresses.slice(offset, offset + 16);
    const results = await Promise.allSettled(batch.map(async (pool) => {
      const poolFactory = await readPoolFactory(client, pool, blockNumber);
      if (poolFactory.toLowerCase() !== factory.toLowerCase()) return { kind: 'foreignPools' };
      const plugin = await client.readContract({ address: pool, abi: PLUGIN_ABI, functionName: 'plugin', blockNumber });
      if (plugin === zeroAddress) return { kind: 'withoutPlugin' };
      const bytecode = await inspect(plugin, pool);
      const pluginKey = plugin.toLowerCase();
      let modules = moduleLists.get(pluginKey);
      if (!modules) {
        modules = client.readContract({
          address: plugin, abi: PLUGIN_ABI, functionName: 'getActiveModuleNames', blockNumber,
        }).catch(() => undefined);
        moduleLists.set(pluginKey, modules);
      }
      return { kind: 'plugins', plugin, bytecode, modules: await modules };
    }));
    results.forEach((result, index) => {
      const pool = batch[index];
      if (result.status === 'rejected') {
        row.poolErrors.push({ pool, error: safeMessage(result.reason) });
        return;
      }
      const observation = result.value;
      row[observation.kind]++;
      if (observation.kind !== 'plugins') return;
      const { plugin, modules, bytecode: { codeHash, ...identity } } = observation;
      const entry = report.implementations[codeHash] ??= { observations: [] };
      if (modules) entry.modules ??= modules;
      const known = findPluginImplementation(codeHash);
      if (known?.quoteModel) entry.quoteModel = known.quoteModel;
      entry.observations.push({
        source: 'pool', dex, network, chainId, coreVersion, poolFactory: factory, initCodeHash,
        blockNumber: Number(blockNumber), pool, plugin, ...identity, modules,
        model: classifyQuoteModel(coreVersion, observation.bytecode, modules),
      });
    });
  }
  if (row.poolErrors.length) return 'partial';
  if (row.indexedPools === row.foreignPools) return 'no-matching-pools';
  return listed ? 'listed-pools-checked' : 'complete';
}

function serializeReport() {
  const { implementations, ...summary } = report;
  return JSON.stringify(values['summary-only'] ? summary : report, null, 2) + '\n';
}

async function writeReport(path) {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, serializeReport());
  await rename(temporary, path);
}

function summarizePoolAddressGrouping() {
  const hashes = Object.entries(report.implementations);
  const groups = new Set();
  const templates = new Set();
  let checkedDirectObservations = 0;
  let normalizedDirectObservations = 0;
  for (const [hash, entry] of hashes) {
    for (const observation of entry.observations) {
      groups.add(observation.poolIndependentCodeHash ?? hash);
      templates.add(observation.bytecodeTemplateHash ?? observation.poolIndependentCodeHash ?? hash);
      if (observation.proxy === 'direct') checkedDirectObservations++;
      if (observation.poolIndependentCodeHash) normalizedDirectObservations++;
    }
  }
  return { rawCodeHashes: hashes.length, codeGroups: groups.size, bytecodeTemplates: templates.size, checkedDirectObservations, normalizedDirectObservations };
}

function summarizeDeploymentModels() {
  const index = new Map(report.deployments.map((row) => [`${row.network}:${row.factory.toLowerCase()}`, row]));
  const hashesByDeployment = new Map();
  const verifiedGroups = new Set();
  const poolsByStatus = {};
  for (const [hash, entry] of Object.entries(report.implementations)) {
    for (const observation of entry.observations) {
      const { network, poolFactory, poolIndependentCodeHash, model } = observation;
      const row = index.get(`${network}:${poolFactory.toLowerCase()}`);
      const hashes = hashesByDeployment.get(row) ?? { runtime: new Set(), groups: new Set(), templates: new Set() };
      hashesByDeployment.set(row, hashes);
      const models = row.models ??= {};
      const group = models[model.status] ??= { pools: 0, codeGroups: [] };
      group.pools++;
      const fingerprint = poolIndependentCodeHash ?? hash;
      poolsByStatus[model.status] = (poolsByStatus[model.status] ?? 0) + 1;
      if (model.status === 'verified-bytecode' || model.status === 'verified-family') verifiedGroups.add(fingerprint);
      hashes.runtime.add(hash);
      hashes.groups.add(fingerprint);
      hashes.templates.add(observation.bytecodeTemplateHash ?? fingerprint);
      if (!group.codeGroups.includes(fingerprint)) group.codeGroups.push(fingerprint);
    }
  }
  for (const [row, hashes] of hashesByDeployment) {
    row.rawCodeHashCount = hashes.runtime.size;
    row.codeGroupCount = hashes.groups.size;
    row.bytecodeTemplateCount = hashes.templates.size;
    row.verifiedCodeGroupCount = new Set([
      ...(row.models['verified-bytecode']?.codeGroups ?? []),
      ...(row.models['verified-family']?.codeGroups ?? []),
    ]).size;
  }
  report.quoteCoverage = { verifiedCodeGroupCount: verifiedGroups.size, poolsByStatus };
}

const selected = new Map();
for (const deployment of deployments) {
  const { name, network, factory } = deployment;
  if (networkFilter && !networkFilter.includes(network.toLowerCase())) continue;
  if (dexFilter && !dexFilter.includes(name.toLowerCase())) continue;
  const row = { name, network, factory, ...activityFor(deployment) };
  report.deployments.push(row);
  if (!values.plan && row.status === 'selected') {
    const peers = selected.get(network) ?? [];
    peers.push({ deployment, row });
    selected.set(network, peers);
  }
}

// Keep deployments on the same RPC sequential, while different networks make progress independently.
const networks = selected.values();
let checkpoint = Promise.resolve();
await Promise.all(Array.from({ length: Math.min(4, selected.size) }, async () => {
  for (const peers of networks) {
    for (const { deployment, row } of peers) {
      try {
        row.status = await survey(deployment, row);
      } catch (error) {
        row.status = 'failed';
        row.error = safeMessage(error);
      }
      console.error(`${row.network} ${row.name} ${row.status}${row.indexedPools === undefined ? '' : ` (${row.plugins} plugins / ${row.indexedPools} pools)`}`);
      if (values.out) {
        checkpoint = checkpoint.then(() => writeReport(values.out));
        await checkpoint;
      }
    }
  }
}));
report.poolAddressGrouping = summarizePoolAddressGrouping();
summarizeDeploymentModels();
if (values.out) await writeReport(values.out);
else process.stdout.write(serializeReport());
if (report.deployments.some((row) => [
  'failed', 'partial', 'no-matching-pools', 'missing-subgraph', 'missing-graph-key', 'missing-rpc',
].includes(row.status))) {
  process.exitCode = 1;
}
