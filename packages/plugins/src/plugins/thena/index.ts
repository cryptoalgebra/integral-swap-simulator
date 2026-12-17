import { QuoteUnavailableError, revert, type BeforeSwapContext } from '@cryptoalgebra/integral-quoter';
import type { PluginModel, SwapEnv } from '../../model';
import { getCurrentFee, type FeeConfiguration } from '../../modules/dynamic-fee';
import { getFeeAndUpdateFactors, type SlidingFeeState } from '../../modules/sliding-fee';
import { Timepoints, writeAndGetVolatility, type VolatilityOracleState } from '../../modules/volatility-oracle';

export interface ThenaPluginState {
  oracle: VolatilityOracleState;
  feeConfig: FeeConfiguration;
  sliding: SlidingFeeState;
  slidingFeeEnabled: boolean;
  paused: boolean;
  discountIsActive: boolean;
  /** Basis points, keyed by lowercase transaction origin. */
  feeDiscounts: ReadonlyMap<string, number>;
}

function advance(state: ThenaPluginState, ctx: BeforeSwapContext, env: SwapEnv, readFee: boolean) {
  if (state.paused) revert('pluginRevert', 'PluginIsPaused');
  if (!state.oracle.isInitialized) revert('pluginRevert', 'Not initialized');

  if (state.slidingFeeEnabled) {
    const lastTick = new Timepoints(state.oracle).get(state.oracle.timepointIndex).tick;
    const { fee, state: sliding } = getFeeAndUpdateFactors(state.sliding, ctx.zeroToOne, ctx.state.tick, lastTick);
    const { state: oracle } = writeAndGetVolatility(state.oracle, env.blockTimestamp, ctx.state.tick, false);
    return { fee, state: { ...state, oracle, sliding } };
  }

  const { state: oracle, volatilityAverage } = writeAndGetVolatility(state.oracle, env.blockTimestamp, ctx.state.tick, readFee);
  return { fee: readFee ? getCurrentFee(volatilityAverage, state.feeConfig) : 0, state: { ...state, oracle } };
}

/** ThenaBasePlugin (BSC). The configured mode selects either sliding or adaptive fee. */
export const thenaPluginModel: PluginModel<ThenaPluginState> = {
  name: 'ThenaBasePlugin',
  beforeSwap(state, ctx, env) {
    const next = advance(state, ctx, env, true);
    let fee = next.fee;
    if (state.discountIsActive) {
      const discount = env.txOrigin && state.feeDiscounts.get(env.txOrigin.toLowerCase());
      if (typeof discount !== 'number') throw new QuoteUnavailableError('THENA requires a loaded fee discount for the swap transaction origin');
      fee = Math.floor(fee * (10_000 - discount) / 10_000);
    }
    const result = !state.slidingFeeEnabled && fee !== ctx.state.lastFee
      ? { overrideFee: fee, lastFee: fee }
      : { overrideFee: fee };
    return { result, state: next.state };
  },
  replaySwap: (state, ctx, env) => advance(state, ctx, env, false).state,
};
