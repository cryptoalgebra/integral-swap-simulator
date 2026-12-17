import { existsSync, readFileSync } from 'node:fs';
import { createPublicClient, http, type Chain, type PublicClient } from 'viem';
import { arbitrum, base, bsc, mainnet, polygon } from 'viem/chains';

/** Reads KEY=value lines from SMOKE_ENV_FILE into process.env, without overriding what is set. */
function loadEnvFile(): void {
  const file = process.env.SMOKE_ENV_FILE;
  if (!file || !existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}
loadEnvFile();

export const CHAINS = {
  base: { chain: base, ankr: 'base' },
  bsc: { chain: bsc, ankr: 'bsc' },
  polygon: { chain: polygon, ankr: 'polygon' },
  ethereum: { chain: mainnet, ankr: 'eth' },
  arbitrum: { chain: arbitrum, ankr: 'arbitrum' },
} as const satisfies Record<string, { chain: Chain; ankr: string }>;
export type ChainName = keyof typeof CHAINS;

/** SMOKE_RPC_<CHAIN> if set, else Ankr with ANKR_API_KEY. Undefined when neither is set. */
export function rpcUrl(name: ChainName): string | undefined {
  const explicit = process.env[`SMOKE_RPC_${name.toUpperCase()}`];
  if (explicit) return explicit;
  const key = process.env.ANKR_API_KEY;
  return key ? `https://rpc.ankr.com/${CHAINS[name].ankr}/${key}` : undefined;
}

export function clientFor(name: ChainName): PublicClient | undefined {
  const url = rpcUrl(name);
  if (!url) return undefined;
  // the chain gives viem the multicall3 address, so the loaders batch their reads
  return createPublicClient({ chain: CHAINS[name].chain, transport: http(url, { retryCount: 5, retryDelay: 500 }) }) as PublicClient;
}
