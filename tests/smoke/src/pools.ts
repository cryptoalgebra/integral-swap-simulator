import type { IntegralVersion } from '@cryptoalgebra/integral-quoter';
import type { PluginKind } from '@cryptoalgebra/integral-quoter-state';
import type { Address } from 'viem';
import type { ChainName } from './env';

interface PoolBase {
  chain: ChainName;
  dex: string;
  pair: string;
  address: Address;
  version: IntegralVersion;
}

/** A pool with an exact model: the detected plugin kind must be `expect` and quotes must match. */
export interface ExactPool extends PoolBase {
  expect: PluginKind;
}

/** A pool without an exact model: the test reports which models match, without asserting. */
export interface ProbePool extends PoolBase {
  probe: PluginKind[];
  reason: string;
}

export type SmokePool = ExactPool | ProbePool;

/** Live pools checked by the smoke tests. Integral 1.0 is covered by 1.1, it has the same plugin. */
export const SMOKE_POOLS: SmokePool[] = [
  { chain: 'base', dex: 'Henjin', pair: 'WETH/USDC', address: '0x3a619042a383EDB747d6B5eA915583C7CD844720', version: '1.1', expect: 'base-plugin-v1' },
  { chain: 'base', dex: 'Thirdfy', pair: 'WETH/USDC', address: '0x22e7E0885eA2FfA1E189d36f60f0c4c097378de5', version: '1.2', expect: 'default' },
  { chain: 'base', dex: 'Treble', pair: 'WETH/USDC', address: '0x82E4c6Da2d953F074329481CA3c770bA74A8961A', version: '1.2', expect: 'default' },
  { chain: 'base', dex: 'QuickSwap V4', pair: 'WETH/USDC', address: '0x5a9Ad2BB92B0B3E5C571FDD5125114E04E02be1a', version: '1.2.1', expect: 'default' },
  // Hydrex has both the modular beacon and the direct plugin with fee switches.
  { chain: 'base', dex: 'Hydrex', pair: 'WETH/USDC', address: '0x82dbe18346a8656dBB5E76F74bf3AE279cC16B29', version: '1.2.1', expect: 'default' },
  { chain: 'base', dex: 'Hydrex', pair: 'WETH/DEXTF', address: '0xc3f617c8a3da6d286c8f97af946a8f293632c852', version: '1.2.1', expect: 'hydrex' },
  { chain: 'polygon', dex: 'QuickSwap V4', pair: 'WETH/USDC', address: '0x99DA92949C86A68F7c6Abc097CFb4681368A1Bd1', version: '1.2.2', expect: 'default' },
  // sliding fee as AlgebraBasePluginV2, found by a probe: the default model misses, this one matches
  { chain: 'ethereum', dex: 'Cypher', pair: 'WETH/USDC', address: '0x7219CAd4953aAa39B1BbC74c3679d9579d9d8bdd', version: '1.2.1', expect: 'base-plugin-v2' },
  // adaptive fee as the sliding fee base, found by a probe
  { chain: 'arbitrum', dex: 'Camelot AMMv4', pair: 'WETH/USDC', address: '0x20CdEA535dcF2B93BcE5e4dB8786Ac5163E28d81', version: '1.2.1', expect: 'adaptive-sliding' },
  { chain: 'ethereum', dex: 'Theorem', pair: 'WETH/USDC', address: '0xb3dE912462955182f7C7F9cA5d9573Cdb38512C1', version: '1.2.3', expect: 'default' },
  { chain: 'base', dex: 'Nami', pair: 'WETH/USDC', address: '0x0E8AF367DbA0c9CB4674D38539eF3465A25a7237', version: '1.2.3', expect: 'nami' },
];
