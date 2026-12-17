import type { IntegralVersion } from '@cryptoalgebra/integral-quoter';
import type { Hex } from 'viem';
import data from './data/plugin-implementations.json';
import type { PluginKind } from './pluginKinds';

export interface PluginImplementation {
  /** Keccak-256 of the exact deployed runtime bytecode of the implementation. */
  readonly codeHash: Hex;
  readonly quoteModel: {
    readonly kind: Exclude<PluginKind, 'none'>;
    readonly note?: string;
  };
  readonly verifiedCoreVersions: readonly IntegralVersion[];
  /** Verified runtime hash with the embedded pool address cleared. */
  readonly poolIndependentCodeHash?: Hex;
  /** Run MEVX-specific checks when loading a pool. */
  readonly mevx?: true;
}

const IMPLEMENTATIONS = new Map<string, PluginImplementation>(
  Object.entries(data.implementations as Record<Hex, Omit<PluginImplementation, 'codeHash'>>)
    .map(([codeHash, entry]) => [codeHash, { codeHash: codeHash as Hex, ...entry }]),
);

/** Deployed plugin implementations with a verified quote model. */
export function listPluginImplementations(): readonly PluginImplementation[] {
  return [...IMPLEMENTATIONS.values()];
}

/** Finds an implementation by the hash of its deployed runtime bytecode. */
export function findPluginImplementation(codeHash: string): PluginImplementation | undefined {
  return IMPLEMENTATIONS.get(codeHash.toLowerCase());
}

/** Returns the catalog model when it has been checked with the selected core adapter. */
export function verifiedPluginModel(codeHash: string, version: IntegralVersion): PluginImplementation['quoteModel'] | undefined {
  const implementation = findPluginImplementation(codeHash);
  const adapter = (v: IntegralVersion) => v === '1.2.3' ? '1.2.2' : v;
  if (implementation?.verifiedCoreVersions.some((verifiedVersion) => adapter(verifiedVersion) === adapter(version))) {
    return implementation.quoteModel;
  }
  return undefined;
}

/** Finds a family with explicit quote verification for the selected core adapter. */
export function findVerifiedPluginFamily(codeHash: string, version: IntegralVersion): PluginImplementation | undefined {
  const hash = codeHash.toLowerCase();
  const matches = [...IMPLEMENTATIONS.values()].filter((implementation) =>
    implementation.poolIndependentCodeHash === hash && verifiedPluginModel(implementation.codeHash, version),
  );
  return matches.length === 1 ? matches[0] : undefined;
}
