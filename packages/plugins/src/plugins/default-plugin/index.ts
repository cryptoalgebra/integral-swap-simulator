import { revert, type IntegralVersion } from '@cryptoalgebra/integral-quoter';
import type { PluginModel } from '../../model';
import { getCurrentFee, type FeeConfiguration } from '../../modules/dynamic-fee';
import { checkSwapStatus, type SecurityStatus } from '../../modules/safety-switch';
import { writeAndGetVolatility, type VolatilityOracleState } from '../../modules/volatility-oracle';

/** State of the default plugin: volatility oracle, adaptive fee and, where present, the safety switch. */
export interface DefaultPluginState {
  oracle: VolatilityOracleState;
  feeConfig: FeeConfiguration;
  /** pool status in the security registry. Undefined when the plugin has no safety switch or no registry. */
  securityStatus?: SecurityStatus;
}

export interface OracleSecurityState {
  oracle: VolatilityOracleState;
  securityStatus?: SecurityStatus;
}

/** Before-swap hook that checks the registry and advances the oracle, leaving the fee in the pool. */
export const oracleSecurityModel: PluginModel<OracleSecurityState> = {
  name: 'volatility oracle + safety switch',
  beforeSwap(state, ctx, env) {
    checkSwapStatus(state.securityStatus);
    const r = writeAndGetVolatility(state.oracle, env.blockTimestamp, ctx.state.tick, false);
    return { result: {}, state: r.written ? { ...state, oracle: r.state } : state };
  },
};

/** Adaptive fee plugins that call pool.setFee after updating the oracle. */
export function adaptiveStoredFeeModel(version: IntegralVersion): PluginModel<DefaultPluginState> {
  const alwaysSetsFee = version === '1.0' || version === '1.1';
  return {
    name: 'adaptive fee via pool.setFee',
    beforeSwap(state, ctx, env) {
      checkSwapStatus(state.securityStatus);
      const readVolatility = (state.feeConfig.alpha1 | state.feeConfig.alpha2) !== 0;
      const r = writeAndGetVolatility(state.oracle, env.blockTimestamp, ctx.state.tick, readVolatility);
      const lastFee = getCurrentFee(r.volatilityAverage, state.feeConfig);
      return {
        result: alwaysSetsFee || lastFee !== ctx.state.lastFee ? { lastFee } : {},
        state: r.written ? { ...state, oracle: r.state } : state,
      };
    },
  };
}

/**
 * Integral 1.0 / 1.1 AlgebraBasePluginV1.
 * On the first swap of a block it writes a timepoint and sets the pool fee with `pool.setFee`.
 * Later swaps in the same block keep the pool fee.
 */
const basePluginV1: PluginModel<DefaultPluginState> = {
  name: 'AlgebraBasePluginV1',
  beforeSwap(state, ctx, env) {
    if (!state.oracle.isInitialized) revert('pluginRevert', 'Not initialized');
    if (state.oracle.lastTimepointTimestamp === env.blockTimestamp) return { result: {}, state };
    // the volatility is not read when both sigmoids are off
    const adaptive = (state.feeConfig.alpha1 | state.feeConfig.alpha2) !== 0;
    const r = writeAndGetVolatility(state.oracle, env.blockTimestamp, ctx.state.tick, adaptive);
    const fee = getCurrentFee(r.volatilityAverage, state.feeConfig);
    return { result: { lastFee: fee }, state: { ...state, oracle: r.state } };
  },
};

/**
 * Integral 1.2.x and 1.3 default plugins.
 * Every swap writes a timepoint (once per block) and returns the adaptive fee as the override fee.
 * The safety switch check runs first.
 */
function overrideFeePlugin(name: string): PluginModel<DefaultPluginState> {
  return {
    name,
    beforeSwap(state, ctx, env) {
      checkSwapStatus(state.securityStatus);
      const r = writeAndGetVolatility(state.oracle, env.blockTimestamp, ctx.state.tick);
      const fee = getCurrentFee(r.volatilityAverage, state.feeConfig);
      return { result: { overrideFee: fee }, state: r.written ? { ...state, oracle: r.state } : state };
    },
  };
}

const defaultPluginV1_2 = overrideFeePlugin('AlgebraDefaultPlugin 1.2.x');
const defaultPluginV1_3 = overrideFeePlugin('AlgebraUpgradeablePlugin 1.3');

/** The default plugin model for a pool version. */
export function defaultPluginModel(version: IntegralVersion): PluginModel<DefaultPluginState> {
  if (version === '1.0' || version === '1.1') return basePluginV1;
  if (version === '1.3') return defaultPluginV1_3;
  return defaultPluginV1_2;
}
