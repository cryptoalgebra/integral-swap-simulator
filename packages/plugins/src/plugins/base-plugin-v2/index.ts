import { revert } from '@cryptoalgebra/integral-quoter';
import type { PluginModel } from '../../model';
import { getFeeAndUpdateFactors, type SlidingFeeState } from '../../modules/sliding-fee';
import { Timepoints, writeAndGetVolatility, type VolatilityOracleState } from '../../modules/volatility-oracle';

export interface BasePluginV2State {
  oracle: VolatilityOracleState;
  sliding: SlidingFeeState;
}

/**
 * AlgebraBasePluginV2 of the Algebra repo (Integral 1.2 / 1.2.1): sliding fee plus the volatility oracle.
 * beforeSwap computes the fee from the pool tick and the tick of the last oracle timepoint,
 * then writes a timepoint (once per block). Several swaps in one block all measure from the same last timepoint.
 */
export const basePluginV2Model: PluginModel<BasePluginV2State> = {
  name: 'AlgebraBasePluginV2',
  beforeSwap(state, ctx, env) {
    const lastTick = new Timepoints(state.oracle).get(state.oracle.timepointIndex).tick;
    const { fee, state: sliding } = getFeeAndUpdateFactors(state.sliding, ctx.zeroToOne, ctx.state.tick, lastTick);
    if (!state.oracle.isInitialized) revert('pluginRevert', 'Not initialized');
    const r = writeAndGetVolatility(state.oracle, env.blockTimestamp, ctx.state.tick, false);
    return { result: { overrideFee: fee }, state: { oracle: r.state, sliding } };
  },
};
