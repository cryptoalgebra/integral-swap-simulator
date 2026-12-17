import { QuoteUnavailableError } from '@cryptoalgebra/integral-quoter';
import { hexToBytes, keccak256, parseAbi, zeroAddress, type Address, type Hex, type PublicClient } from 'viem';

const IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const BEACON_SLOT = '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50';
const IMPLEMENTATION_ABI = parseAbi(['function implementation() view returns (address)']);
const CLONE = /^0x363d3d373d3d3d363d73([0-9a-f]{40})5af43d82803e903d91602b57fd5bf3$/i;

export interface PluginBytecode {
  implementation: Address;
  codeHash: Hex;
  /** Inventory grouping for a direct plugin with the supplied pool address in its runtime code. */
  poolIndependentCodeHash?: Hex;
  /** Inventory only. A known bytecode template with additional immutable address operands cleared. */
  bytecodeTemplateHash?: Hex;
  proxy: 'direct' | 'beacon' | 'erc1967' | 'clone';
  beacon?: Address;
}

type ImmutableReferences = Readonly<Record<string, readonly { start: number; length: number }[]>>;

/** Hashes runtime code after zeroing the immutable ranges reported by its Solidity compiler output. */
export function hashWithoutImmutables(code: Hex, immutableReferences: ImmutableReferences): Hex {
  const bytes = hexToBytes(code);
  for (const references of Object.values(immutableReferences)) {
    for (const { start, length } of references) {
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || length < 1 || start + length > bytes.length) {
        throw new RangeError(`Invalid immutable range at ${start} with length ${length}`);
      }
      bytes.fill(0, start, start + length);
    }
  }
  return keccak256(bytes);
}

/**
 * Hashes runtime code with PUSH20 and zero-extended PUSH32 operands equal to the pool address cleared.
 * Returns undefined when no such operand exists. Keeps all other bytes, including Solidity metadata.
 */
export function hashWithoutPoolAddress(code: Hex, pool: Address): Hex | undefined {
  const bytes = hexToBytes(code);
  return clearPoolAddress(bytes, pool) ? keccak256(bytes) : undefined;
}

function clearPoolAddress(bytes: Uint8Array, pool: Address): boolean {
  const address = hexToBytes(pool);
  if (address.length !== 20 || address.every((byte) => byte === 0)) return false;
  let changed = false;
  for (let index = 0; index < bytes.length;) {
    const size = bytes[index++] - 0x5f;
    if (size < 1 || size > 32) continue;
    const end = index + size;
    if (end > bytes.length) break;
    if (size === 20 || size === 32) {
      const start = end - 20;
      const padding = bytes.subarray(index, start);
      const operand = bytes.subarray(start, end);
      if (padding.every((byte) => byte === 0) && address.every((byte, offset) => byte === operand[offset])) {
        bytes.fill(0, start, end);
        changed = true;
      }
    }
    index = end;
  }
  return changed;
}

// KittenSwap on HyperEVM. Each inner list holds PUSH32 operands for the same address.
// The template hash checks every other byte, including the compiler metadata.
// In the 5803-byte template the variable address is returned by creator().
// In the 5743-byte template the two addresses are returned by vault() and launchToken().
const TEMPLATES: ReadonlyMap<number, { hash: Hex; addressOperands: readonly (readonly number[])[] }> = new Map([
  [5803, {
    hash: '0xdddf29b97db5db4b89b8960b81c90111fed5d42871b6bb09cc048dcafd54ca87',
    addressOperands: [[479, 4106, 4159]],
  }],
  [5743, {
    hash: '0x2b3f99d86597bb07d9235aa21c82550bfed0a077d94880f410028d30f30f72a2',
    addressOperands: [[490, 1597, 1921], [2096, 4963]],
  }],
]);

function matchBytecodeTemplate(bytesWithoutPool: Uint8Array): Hex | undefined {
  const template = TEMPLATES.get(bytesWithoutPool.length);
  if (!template) return undefined;
  for (const operands of template.addressOperands) {
    const word = bytesWithoutPool.slice(operands[0], operands[0] + 32);
    if (word.slice(0, 12).some(Boolean)) return undefined;
    for (const start of operands) {
      if (bytesWithoutPool[start - 1] !== 0x7f || !word.every((byte, i) => byte === bytesWithoutPool[start + i])) return undefined;
      bytesWithoutPool.fill(0, start, start + 32);
    }
  }
  return keccak256(bytesWithoutPool) === template.hash ? template.hash : undefined;
}

/** Reuse one inspector when reading multiple pools at the same block. */
export function createPluginBytecodeReader(client: PublicClient, blockNumber: bigint) {
  const hashes = new Map<string, Promise<Hex>>();
  const beacons = new Map<string, Promise<Address>>();
  const plugins = new Map<string, Promise<PluginBytecode & { directCode?: Hex }>>();

  async function codeAt(address: Address): Promise<Hex> {
    const code = await client.getBytecode({ address, blockNumber });
    if (!code || code === '0x') throw new QuoteUnavailableError(`No plugin bytecode at ${address} on block ${blockNumber}`);
    return code;
  }

  async function slotAddress(address: Address, slot: Hex): Promise<Address | undefined> {
    const word = await client.getStorageAt({ address, slot, blockNumber });
    const match = word?.match(/^0x0{24}([0-9a-f]{40})$/i);
    if (!match || `0x${match[1]}` === zeroAddress) return undefined;
    return `0x${match[1]}`;
  }

  async function inspect(address: Address): Promise<PluginBytecode & { directCode?: Hex }> {
    const code = await codeAt(address);
    const clone = CLONE.exec(code);
    let proxy: PluginBytecode['proxy'] = 'direct';
    let implementation = address;
    let beacon: Address | undefined;
    if (clone) {
      proxy = 'clone';
      implementation = `0x${clone[1]}`;
    } else {
      const target = await slotAddress(address, IMPLEMENTATION_SLOT);
      if (target) {
        proxy = 'erc1967';
        implementation = target;
      } else {
        beacon = await slotAddress(address, BEACON_SLOT);
        if (beacon) {
          proxy = 'beacon';
          const key = beacon.toLowerCase();
          const pending = beacons.get(key) ?? client.readContract({
            address: beacon, abi: IMPLEMENTATION_ABI, functionName: 'implementation', blockNumber,
          });
          beacons.set(key, pending);
          implementation = await pending;
        }
      }
    }

    if (proxy === 'direct') return { proxy, implementation, codeHash: keccak256(code), directCode: code };
    const key = implementation.toLowerCase();
    const pending = hashes.get(key) ?? codeAt(implementation).then(keccak256);
    hashes.set(key, pending);
    return { proxy, implementation, beacon, codeHash: await pending };
  }

  return async (plugin: Address, pool?: Address): Promise<PluginBytecode> => {
    const key = plugin.toLowerCase();
    const pending = plugins.get(key) ?? inspect(plugin);
    plugins.set(key, pending);
    const { directCode, ...bytecode } = await pending;
    if (!pool || !directCode) return bytecode;
    const bytes = hexToBytes(directCode);
    if (!clearPoolAddress(bytes, pool)) return bytecode;
    const poolIndependentCodeHash = keccak256(bytes);
    const bytecodeTemplateHash = matchBytecodeTemplate(bytes);
    return { ...bytecode, poolIndependentCodeHash, ...(bytecodeTemplateHash ? { bytecodeTemplateHash } : {}) };
  };
}
