import type { IntegralVersion } from '@cryptoalgebra/integral-quoter';
import {
  adaptiveSlidingModel,
  adaptiveStoredFeeModel,
  basePluginV2Model,
  defaultPluginModel,
  namiPluginModel,
  oracleSecurityModel,
  thenaPluginModel,
  type AdaptiveSlidingState,
  type BasePluginV2State,
  type DefaultPluginState,
  type FeeConfiguration,
  type NamiPluginState,
  type OracleSecurityState,
  type PluginModel,
  type ThenaPluginState,
} from '@cryptoalgebra/integral-quoter-plugins';
import type { Address, PublicClient } from 'viem';
import {
  loadAdaptiveSlidingState, loadAdaptiveStoredFeeState, loadBasePluginV2State, loadDefaultPluginState,
  loadHydrexPluginState, loadNamiPluginState, loadOracleSecurityState, loadThenaPluginState,
  type LoadPluginStateOptions, type LoadedPluginState,
} from './loadPluginState';

/**
 * Plugin compositions with an exact model.
 * - `none`: no plugin model. Quotes are exact only if the plugin config does not let the plugin change the swap.
 * - `base-plugin-v1`: AlgebraBasePluginV1 of Integral 1.0 / 1.1 (volatility oracle, adaptive fee).
 * - `default`: the 1.2.x / 1.3 default plugin (volatility oracle, adaptive fee, safety switch when present).
 *   Also fits plugins whose extra modules act only in afterSwap (farming, ALM, limit orders).
 * - `base-plugin-v2`: AlgebraBasePluginV2 of Integral 1.2 / 1.2.1 (sliding fee from the last oracle tick). Cypher has the same.
 * - `adaptive-sliding`: adaptive fee as the base of the sliding fee (gliquid, rabbit-hole, Camelot AMMv4).
 * - `hydrex`: the Hydrex direct plugin with independent adaptive and sliding fee switches.
 * - `thena`: ThenaBasePlugin, with a fee mode switch and origin-dependent discounts.
 * - `adaptive-stored-fee`: adaptive fee via pool.setFee, with the safety switch when present.
 * - `oracle-security`: a before-swap safety switch and oracle update with the fee set by the pool.
 * - `nami`: fee bounds, directional overrides and a time-segment fee source.
 */
export type PluginKind = 'none' | 'base-plugin-v1' | 'default' | 'base-plugin-v2' | 'adaptive-sliding' | 'hydrex' | 'thena'
  | 'adaptive-stored-fee' | 'oracle-security' | 'nami';

export interface DecodedPluginEvent {
  eventName: string;
  args: Record<string, unknown>;
}

export interface PluginKindSpec<S> {
  model(version: IntegralVersion): PluginModel<S>;
  load(client: PublicClient, plugin: Address, pool: Address, version: IntegralVersion, options: LoadPluginStateOptions): Promise<LoadedPluginState<S>>;
  /** state after a plugin event, `stale` when the event cannot be applied without reading the chain */
  applyEvent(state: S, event: DecodedPluginEvent): S | 'stale';
}

function toFeeConfig(raw: any): FeeConfiguration {
  return {
    alpha1: Number(raw.alpha1),
    alpha2: Number(raw.alpha2),
    beta1: Number(raw.beta1),
    beta2: Number(raw.beta2),
    gamma1: Number(raw.gamma1),
    gamma2: Number(raw.gamma2),
    baseFee: Number(raw.baseFee),
  };
}

const defaultPluginSpec: PluginKindSpec<DefaultPluginState> = {
  model: (version) => defaultPluginModel(version),
  load: (client, plugin, pool, version, options) => loadDefaultPluginState(client, plugin, pool, version, options),
  applyEvent(state, event) {
    if (event.eventName === 'FeeConfiguration') return { ...state, feeConfig: toFeeConfig(event.args.feeConfig) };
    if (event.eventName === 'SecurityRegistry') return 'stale';
    return state;
  },
};

const adaptiveStoredFeeSpec: PluginKindSpec<DefaultPluginState> = {
  ...defaultPluginSpec,
  model: adaptiveStoredFeeModel,
  load: (client, plugin, pool, _version, options) => loadAdaptiveStoredFeeState(client, plugin, pool, options),
};

const oracleSecuritySpec: PluginKindSpec<OracleSecurityState> = {
  model: () => oracleSecurityModel,
  load: (client, plugin, pool, _version, options) => loadOracleSecurityState(client, plugin, pool, options),
  applyEvent: (state, event) => event.eventName === 'SecurityRegistry' ? 'stale' : state,
};

const namiFeeConfigEvents = new Set([
  'FeeBoundsSet', 'FeeOverrideSet', 'FeeOverrideCleared', 'FeeSourceSet', 'FeeSourceEnabled', 'SegmentFeesSet', 'MevxExecutorSet',
]);

const namiPluginSpec: PluginKindSpec<NamiPluginState> = {
  model: () => namiPluginModel,
  load: (client, plugin, _pool, _version, options) => loadNamiPluginState(client, plugin, options),
  applyEvent(state, event) {
    if (namiFeeConfigEvents.has(event.eventName)) return 'stale';
    if (event.eventName === 'FeeConfiguration') return { ...state, feeConfig: toFeeConfig(event.args.feeConfig) };
    return state;
  },
};

const basePluginV2Spec: PluginKindSpec<BasePluginV2State> = {
  model: () => basePluginV2Model,
  load: (client, plugin, _pool, _version, options) => loadBasePluginV2State(client, plugin, options),
  applyEvent(state, event) {
    if (event.eventName === 'BaseFee') return { ...state, sliding: { ...state.sliding, baseFee: Number(event.args.baseFee) } };
    if (event.eventName === 'PriceChangeFactor') {
      return { ...state, sliding: { ...state.sliding, priceChangeFactor: Number(event.args.priceChangeFactor) } };
    }
    return state;
  },
};

const adaptiveSlidingSpec: PluginKindSpec<AdaptiveSlidingState> = {
  model: () => adaptiveSlidingModel,
  load: (client, plugin, pool, _version, options) => loadAdaptiveSlidingState(client, plugin, pool, options),
  applyEvent(state, event) {
    if (event.eventName === 'FeeConfiguration') return { ...state, feeConfig: toFeeConfig(event.args.feeConfig) };
    if (event.eventName === 'SlidingFeeStatus') return { ...state, slidingFeeEnabled: Boolean(event.args.slidingFeeEnabled) };
    if (event.eventName === 'BaseFee' || event.eventName === 'PriceChangeFactor') {
      const sliding = basePluginV2Spec.applyEvent({ oracle: state.oracle, sliding: state.sliding }, event);
      return sliding === 'stale' ? 'stale' : { ...state, sliding: sliding.sliding };
    }
    return state;
  },
};

const hydrexPluginSpec: PluginKindSpec<AdaptiveSlidingState> = {
  ...adaptiveSlidingSpec,
  load: (client, plugin, pool, _version, options) => loadHydrexPluginState(client, plugin, pool, options),
  applyEvent(state, event) {
    if (event.eventName === 'DynamicFeeStatus') return { ...state, dynamicFeeEnabled: Boolean(event.args.isEnabled) };
    return adaptiveSlidingSpec.applyEvent(state, event);
  },
};

const thenaPluginSpec: PluginKindSpec<ThenaPluginState> = {
  model: () => thenaPluginModel,
  load: (client, plugin, _pool, _version, options) => loadThenaPluginState(client, plugin, options),
  applyEvent(state, event) {
    switch (event.eventName) {
      case 'FeeTypeUpdated': return { ...state, slidingFeeEnabled: Boolean(event.args.newFeeType) };
      case 'PluginPaused': return { ...state, paused: true };
      case 'PluginUnpaused': return { ...state, paused: false };
      case 'FeeConfiguration': return { ...state, feeConfig: toFeeConfig(event.args.feeConfig) };
      case 'FeeDiscountUpdated': {
        const origin = String(event.args.usr).toLowerCase();
        if (!state.feeDiscounts.has(origin)) return state;
        const feeDiscounts = new Map(state.feeDiscounts);
        feeDiscounts.set(origin, Number(event.args.discount));
        return { ...state, feeDiscounts };
      }
      case 'BaseFee':
      case 'PriceChangeFactor': {
        const next = basePluginV2Spec.applyEvent(state, event);
        return next === 'stale' ? next : { ...state, sliding: next.sliding };
      }
      default: return state;
    }
  },
};

export const PLUGIN_KINDS: Record<Exclude<PluginKind, 'none'>, PluginKindSpec<any>> = {
  'base-plugin-v1': defaultPluginSpec,
  default: defaultPluginSpec,
  'base-plugin-v2': basePluginV2Spec,
  'adaptive-sliding': adaptiveSlidingSpec,
  hydrex: hydrexPluginSpec,
  thena: thenaPluginSpec,
  'adaptive-stored-fee': adaptiveStoredFeeSpec,
  'oracle-security': oracleSecuritySpec,
  nami: namiPluginSpec,
};

/** The kind that fits a version when nothing more is known about the plugin. */
export function defaultPluginKind(version: IntegralVersion): PluginKind {
  return version === '1.0' || version === '1.1' ? 'base-plugin-v1' : 'default';
}
