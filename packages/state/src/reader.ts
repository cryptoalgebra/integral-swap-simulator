import type { Abi, Address, PublicClient } from 'viem';

export interface ReadOptions {
  blockNumber?: bigint;
  /** batch each round into one multicall. Defaults to true when the client chain has multicall3. */
  multicall?: boolean;
}

export interface ContractCall {
  address: Address;
  abi: Abi;
  functionName: string;
  args?: readonly unknown[];
}

export type Reader = ((calls: ContractCall[]) => Promise<any[]>) & { blockNumber: bigint };

/** Reads a batch of calls at one block, with multicall when available. */
export async function createReader(client: PublicClient, options: ReadOptions = {}): Promise<Reader> {
  // viem caches the block number for the polling interval by default, which would read a stale state
  const blockNumber = options.blockNumber ?? (await client.getBlockNumber({ cacheTime: 0 }));
  const useMulticall = options.multicall ?? Boolean(client.chain?.contracts?.multicall3);
  const read = async (calls: ContractCall[]) => {
    if (calls.length === 0) return [];
    if (useMulticall) return client.multicall({ contracts: calls as any[], allowFailure: false, blockNumber });
    return Promise.all(calls.map((c) => client.readContract({ ...(c as any), blockNumber })));
  };
  return Object.assign(read, { blockNumber });
}
