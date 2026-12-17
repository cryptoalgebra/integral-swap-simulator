import { revert } from '@cryptoalgebra/integral-quoter';
import type { PluginModel } from '../../model';
import { getCurrentFee, type FeeConfiguration } from '../../modules/dynamic-fee';
import { checkSwapStatus, type SecurityStatus } from '../../modules/safety-switch';
import { getFeeAndUpdateFactors, type SlidingFeeState } from '../../modules/sliding-fee';
import { Timepoints, writeAndGetVolatility, type VolatilityOracleState } from '../../modules/volatility-oracle';

export interface AdaptiveSlidingState {
  oracle: VolatilityOracleState;
  feeConfig: FeeConfiguration;
  sliding: SlidingFeeState;
  slidingFeeEnabled: boolean;
  /** Hydrex can disable adaptive fees independently of sliding fees. */
  dynamicFeeEnabled?: boolean;
  securityStatus?: SecurityStatus;
  /** swaps from this sender pay a fee of 1 and leave the sliding factors as they are */
  router?: string;
}

/**
 * Adaptive fee as the base of the sliding fee (branches 1.2.1/gliquid, 1.2.2/rabbit-hole, the Camelot AMMv4 plugin):
 * the tick of the last oracle timepoint is read, a timepoint is written, the adaptive fee is computed from the
 * volatility, then the sliding fee factors scale it when the sliding fee is enabled.
 */
export const adaptiveSlidingModel: PluginModel<AdaptiveSlidingState> = {
  name: 'adaptive fee + sliding fee',
  beforeSwap(state, ctx, env) {
    checkSwapStatus(state.securityStatus);
    if (!state.oracle.isInitialized) revert('pluginRevert', 'Not initialized');
    const lastTick = new Timepoints(state.oracle).get(state.oracle.timepointIndex).tick;
    const isRouter = state.router !== undefined && ctx.sender.toLowerCase() === state.router.toLowerCase();
    const dynamicFeeEnabled = state.dynamicFeeEnabled ?? true;
    const r = writeAndGetVolatility(state.oracle, env.blockTimestamp, ctx.state.tick, !isRouter && dynamicFeeEnabled);
    const next = r.written ? { ...state, oracle: r.state } : state;
    if (isRouter) return { result: { overrideFee: 1 }, state: next };

    const dynamicFee = dynamicFeeEnabled ? getCurrentFee(r.volatilityAverage, state.feeConfig) : undefined;
    let fee = dynamicFee ?? 0;
    let sliding = state.sliding;
    if (state.slidingFeeEnabled) ({ fee, state: sliding } = getFeeAndUpdateFactors(state.sliding, ctx.zeroToOne, ctx.state.tick, lastTick, dynamicFee));
    return { result: { overrideFee: fee }, state: { ...next, sliding } };
  },
};
