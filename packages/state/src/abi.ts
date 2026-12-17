/** Pool getters shared by Integral 1.0 - 1.3. `pluginConfig` is uint8 before 1.3, which decodes the same as uint16. */
export const algebraPoolStateAbi = [
  {
    type: 'function',
    name: 'globalState',
    stateMutability: 'view',
    inputs: [],
    outputs: [
      { name: 'price', type: 'uint160' },
      { name: 'tick', type: 'int24' },
      { name: 'lastFee', type: 'uint16' },
      { name: 'pluginConfig', type: 'uint16' },
      { name: 'communityFee', type: 'uint16' },
      { name: 'unlocked', type: 'bool' },
    ],
  },
  { type: 'function', name: 'liquidity', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint128' }] },
  { type: 'function', name: 'tickSpacing', stateMutability: 'view', inputs: [], outputs: [{ type: 'int24' }] },
  { type: 'function', name: 'prevTickGlobal', stateMutability: 'view', inputs: [], outputs: [{ type: 'int24' }] },
  { type: 'function', name: 'nextTickGlobal', stateMutability: 'view', inputs: [], outputs: [{ type: 'int24' }] },
  { type: 'function', name: 'tickTreeRoot', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint32' }] },
  { type: 'function', name: 'plugin', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'feeMode', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] },
  {
    type: 'function',
    name: 'tickTreeSecondLayer',
    stateMutability: 'view',
    inputs: [{ type: 'int16' }],
    outputs: [{ type: 'uint256' }],
  },
  { type: 'function', name: 'tickTable', stateMutability: 'view', inputs: [{ type: 'int16' }], outputs: [{ type: 'uint256' }] },
  {
    type: 'function',
    name: 'ticks',
    stateMutability: 'view',
    inputs: [{ type: 'int24' }],
    outputs: [
      { name: 'liquidityTotal', type: 'uint256' },
      { name: 'liquidityDelta', type: 'int128' },
      { name: 'prevTick', type: 'int24' },
      { name: 'nextTick', type: 'int24' },
      { name: 'outerFeeGrowth0Token', type: 'uint256' },
      { name: 'outerFeeGrowth1Token', type: 'uint256' },
    ],
  },
] as const;

/** Getters shared by AlgebraBasePluginV1 (1.0, 1.1) and the 1.2.x / 1.3 default plugins. */
export const defaultPluginAbi = [
  { type: 'function', name: 'timepointIndex', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint16' }] },
  { type: 'function', name: 'lastTimepointTimestamp', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint32' }] },
  { type: 'function', name: 'isInitialized', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] },
  {
    type: 'function',
    name: 'feeConfig',
    stateMutability: 'view',
    inputs: [],
    outputs: [
      { name: 'alpha1', type: 'uint16' },
      { name: 'alpha2', type: 'uint16' },
      { name: 'beta1', type: 'uint32' },
      { name: 'beta2', type: 'uint32' },
      { name: 'gamma1', type: 'uint16' },
      { name: 'gamma2', type: 'uint16' },
      { name: 'baseFee', type: 'uint16' },
    ],
  },
  {
    type: 'function',
    name: 'timepoints',
    stateMutability: 'view',
    inputs: [{ type: 'uint256' }],
    outputs: [
      { name: 'initialized', type: 'bool' },
      { name: 'blockTimestamp', type: 'uint32' },
      { name: 'tickCumulative', type: 'int56' },
      { name: 'volatilityCumulative', type: 'uint88' },
      { name: 'tick', type: 'int24' },
      { name: 'averageTick', type: 'int24' },
      { name: 'windowStartIndex', type: 'uint16' },
    ],
  },
  { type: 'function', name: 'getSecurityRegistry', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
] as const;

/** getPoolStatus is not marked view, so it is read with a simulated call. */
export const securityRegistryAbi = [
  { type: 'function', name: 'getPoolStatus', stateMutability: 'nonpayable', inputs: [{ type: 'address' }], outputs: [{ type: 'uint8' }] },
] as const;

/** Sliding fee getters: `s_*` in AlgebraBasePluginV2 (Algebra repo), plain names in the plugins-monorepo module. */
const feeFactorsOutputs = [
  { name: 'zeroToOneFeeFactor', type: 'uint128' },
  { name: 'oneToZeroFeeFactor', type: 'uint128' },
] as const;
export const slidingFeeAbi = [
  { type: 'function', name: 's_feeFactors', stateMutability: 'view', inputs: [], outputs: feeFactorsOutputs },
  { type: 'function', name: 's_priceChangeFactor', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint16' }] },
  { type: 'function', name: 's_baseFee', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint16' }] },
  { type: 'function', name: 'feeFactors', stateMutability: 'view', inputs: [], outputs: feeFactorsOutputs },
  { type: 'function', name: 'priceChangeFactor', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint16' }] },
  { type: 'function', name: 'baseFee', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint16' }] },
  { type: 'function', name: 'slidingFeeEnabled', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'dynamicFeeEnabled', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] },
] as const;

export const thenaPluginAbi = [
  { type: 'function', name: 'feeType', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'paused', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'discountIsActive', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'feeDiscount', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint16' }] },
] as const;
import { parseAbi } from 'viem';


export const namiPluginAbi = parseAbi([
  'function feeBounds() view returns ((uint16 floor, uint16 cap, uint16 premium0For1, uint16 premium1For0, uint32 decayWindow, uint16 maxDiscountBps))',
  'function feeOverride() view returns ((uint16 fee0For1, uint16 fee1For0, uint40 expiresAt))',
  'function feeSource() view returns (address source, bool enabled)',
  'function segmentFees() view returns (uint16[16])',
  'function getMevxExecutor() view returns (address)',
]);
