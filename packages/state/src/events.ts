import { parseAbi } from 'viem';

export const pluginUpgradeEventsAbi = parseAbi([
  'event Upgraded(address indexed implementation)',
  'event BeaconUpgraded(address indexed beacon)',
]);

/**
 * Pool events that change the swap state, for Integral 1.0 - 1.3.
 * Version variants have different signatures, so one ABI decodes every version by topic0:
 * Swap and Burn carry plugin fees in 1.2 / 1.2.1, PluginConfig is uint16 from 1.3.
 */
export const poolEventsAbi = parseAbi([
  'event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 price, uint128 liquidity, int24 tick)',
  'event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 price, uint128 liquidity, int24 tick, uint24 overrideFee, uint24 pluginFee)',
  'event Mint(address sender, address indexed owner, int24 indexed bottomTick, int24 indexed topTick, uint128 liquidityAmount, uint256 amount0, uint256 amount1)',
  'event Burn(address indexed owner, int24 indexed bottomTick, int24 indexed topTick, uint128 liquidityAmount, uint256 amount0, uint256 amount1)',
  'event Burn(address indexed owner, int24 indexed bottomTick, int24 indexed topTick, uint128 liquidityAmount, uint256 amount0, uint256 amount1, uint24 pluginFee)',
  'event Initialize(uint160 price, int24 tick)',
  'event Fee(uint16 fee)',
  'event CommunityFee(uint16 communityFeeNew)',
  'event TickSpacing(int24 newTickSpacing)',
  'event Plugin(address newPluginAddress)',
  'event PluginConfig(uint8 newPluginConfig)',
  'event PluginConfig(uint16 newPluginConfig)',
  'event FeeMode(uint8 feeModeNew)',
]);

/** Plugin events that change the state the plugin models read. */
export const pluginEventsAbi = parseAbi([
  'event MevxRouterSet(address oldMevxRouter, address newMevxRouter)',
  'event MevxExecutorSet(address oldMevxExecutor, address newMevxExecutor)',
  'event MevProtectionFeeEnabledSet(bool oldEnabled, bool newEnabled)',
  'event FeeConfiguration((uint16 alpha1, uint16 alpha2, uint32 beta1, uint32 beta2, uint16 gamma1, uint16 gamma2, uint16 baseFee) feeConfig)',
  'event BaseFee(uint16 baseFee)',
  'event PriceChangeFactor(uint256 priceChangeFactor)',
  'event SecurityRegistry(address registry)',
  'event SlidingFeeStatus(bool slidingFeeEnabled)',
  'event DynamicFeeStatus(bool isEnabled)',
  'event FeeTypeUpdated(bool oldFeeType, bool newFeeType)',
  'event PluginPaused()',
  'event PluginUnpaused()',
  'event FeeDiscountUpdated(address indexed usr, uint16 indexed discount)',
  'event FeeBoundsSet((uint16 floor, uint16 cap, uint16 premium0For1, uint16 premium1For0, uint32 decayWindow, uint16 maxDiscountBps) bounds)',
  'event FeeOverrideSet(uint16 fee0For1, uint16 fee1For0, uint40 expiresAt)',
  'event FeeOverrideCleared()',
  'event FeeSourceSet(address indexed source)',
  'event FeeSourceEnabled(bool enabled)',
  'event SegmentFeesSet(uint16[16] fees)',
]);

/** Security registry events. Any of them may change the status of a pool. */
export const securityRegistryEventsAbi = parseAbi(['event GlobalStatus(uint8 status)', 'event PoolStatus(address pool, uint8 status)']);
