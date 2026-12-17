import {
  quoteSwap,
  type AfterSwapCalculationContext,
  type AfterSwapCalculationResult,
  type BeforeSwapContext,
  type BeforeSwapResult,
  type IntegralVersion,
  type PoolState,
  type SwapOptions,
  type SwapQuote,
  type SwapRequest,
} from '@cryptoalgebra/integral-quoter';

export interface SwapEnv {
  /** block.timestamp of the block the swap lands in */
  blockTimestamp: number;
  /** Transaction origin, for plugins with origin-dependent fees. */
  txOrigin?: string;
}

/**
 * Off-chain model of a plugin with its own state.
 * Hooks are pure: they return the hook result and the plugin state after the hook, and never mutate `state`.
 */
export interface PluginModel<S> {
  readonly name: string;
  beforeSwap?(state: S, ctx: BeforeSwapContext, env: SwapEnv): { result: BeforeSwapResult; state: S };
  /** Advances state from a mined swap when fee-only inputs are absent from its log. */
  replaySwap?(state: S, ctx: BeforeSwapContext, env: SwapEnv): S;
  afterSwapCalculation?(state: S, ctx: AfterSwapCalculationContext, env: SwapEnv): { result: AfterSwapCalculationResult; state: S };
}

export interface PluginQuote<S> {
  quote: SwapQuote;
  /** plugin state after the swap, for chained quotes */
  pluginState: S;
}

/** Quotes a swap with a plugin model. Returns the pool and plugin state after the swap. */
export function quoteSwapWithPlugin<S>(
  version: IntegralVersion,
  poolState: PoolState,
  request: SwapRequest,
  plugin: { model: PluginModel<S>; state: S },
  env: SwapEnv,
  options: Omit<SwapOptions, 'hooks'> = {},
): PluginQuote<S> {
  let pluginState = plugin.state;
  const { model } = plugin;
  const quote = quoteSwap(version, poolState, request, {
    ...options,
    hooks: {
      beforeSwap: model.beforeSwap
        ? (ctx) => {
            const r = model.beforeSwap!(pluginState, ctx, env);
            pluginState = r.state;
            return r.result;
          }
        : undefined,
      afterSwapCalculation: model.afterSwapCalculation
        ? (ctx) => {
            const r = model.afterSwapCalculation!(pluginState, ctx, env);
            pluginState = r.state;
            return r.result;
          }
        : undefined,
    },
  });
  return { quote, pluginState };
}
