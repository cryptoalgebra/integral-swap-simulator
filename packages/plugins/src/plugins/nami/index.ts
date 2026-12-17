import { QuoteUnavailableError } from '@cryptoalgebra/integral-quoter';
import type { PluginModel } from '../../model';
import { getCurrentFee } from '../../modules/dynamic-fee';
import { writeAndGetVolatility } from '../../modules/volatility-oracle';
import type { DefaultPluginState } from '../default-plugin';
import { nyseFeeSegment } from './nyseFeeSource';

export type NamiFeeBounds = {
  floor: number;
  cap: number;
  premium0For1: number;
  premium1For0: number;
  decayWindow: number;
  maxDiscountBps: number;
};

export type NamiFeeOverride = {
  fee0For1: number;
  fee1For0: number;
  expiresAt: number;
};

export interface NamiPluginState extends DefaultPluginState {
  bounds: NamiFeeBounds;
  feeOverride: NamiFeeOverride;
  feeSource?: 'nyse' | 'unknown';
  segmentFees: readonly number[];
  mevxExecutor?: string;
}

const BPS = 10_000;

function swapFee(state: NamiPluginState, base: number, zeroToOne: boolean, timestamp: number): number {
  if (state.feeSource === 'unknown') throw new QuoteUnavailableError('Nami fee source has no verified quote model');
  if (state.feeSource === 'nyse') {
    const [current, next, blendBps] = nyseFeeSegment(timestamp);
    const fee = state.segmentFees[current] || base;
    const nextFee = state.segmentFees[next] || base;
    base = fee + Math.trunc((nextFee - fee) * blendBps / BPS);
  }

  const { floor, cap, premium0For1, premium1For0, decayWindow, maxDiscountBps } = state.bounds;
  if (cap === 0) return base;
  const sideFee = base + (zeroToOne ? premium0For1 : premium1For0);
  const { fee0For1, fee1For0, expiresAt } = state.feeOverride;
  const override = zeroToOne ? fee0For1 : fee1For0;
  const decayEnd = expiresAt + decayWindow;
  let fee = sideFee;
  if (override !== 0 && timestamp < decayEnd) {
    const lowest = sideFee - Math.floor(sideFee * maxDiscountBps / BPS);
    const boundedOverride = Math.max(override, lowest);
    fee = timestamp < expiresAt ? boundedOverride : sideFee + Math.trunc((boundedOverride - sideFee) * (decayEnd - timestamp) / decayWindow);
  }
  return Math.max(floor, Math.min(cap, fee));
}

/** NamiPluginV1Diamond, with directional overrides and time-segment fees. */
export const namiPluginModel: PluginModel<NamiPluginState> = {
  name: 'Nami fee override',
  beforeSwap(state, ctx, env) {
    const executor = state.mevxExecutor && state.mevxExecutor === ctx.sender.toLowerCase();
    const readVolatility = !executor && (state.feeConfig.alpha1 | state.feeConfig.alpha2) !== 0;
    const r = writeAndGetVolatility(state.oracle, env.blockTimestamp, ctx.state.tick, readVolatility);
    const fee = executor ? 1 : swapFee(state, getCurrentFee(r.volatilityAverage, state.feeConfig), ctx.zeroToOne, env.blockTimestamp);
    return { result: { overrideFee: fee }, state: r.written ? { ...state, oracle: r.state } : state };
  },
  replaySwap(state, ctx, env) {
    const r = writeAndGetVolatility(state.oracle, env.blockTimestamp, ctx.state.tick, false);
    return r.written ? { ...state, oracle: r.state } : state;
  },
};

export { nyseFeeSegment } from './nyseFeeSource';
