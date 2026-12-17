import type { IntegralVersion } from '../state';
import type { VersionAdapter } from './types';
import { integralV1_0, integralV1_1 } from './v1_0';
import { integralV1_2, integralV1_2_1, integralV1_2_2, integralV1_2_3 } from './v1_2';
import { integralV1_3 } from './v1_3';

export const ADAPTERS: Readonly<Record<IntegralVersion, VersionAdapter>> = {
  '1.0': integralV1_0,
  '1.1': integralV1_1,
  '1.2': integralV1_2,
  '1.2.1': integralV1_2_1,
  '1.2.2': integralV1_2_2,
  '1.2.3': integralV1_2_3,
  '1.3': integralV1_3,
};

export function getAdapter(version: IntegralVersion): VersionAdapter {
  const adapter = ADAPTERS[version];
  if (!adapter) throw new Error(`unsupported Integral version ${version}`);
  return adapter;
}

export { integralV1_0, integralV1_1, integralV1_2, integralV1_2_1, integralV1_2_2, integralV1_2_3, integralV1_3 };
export type { SwapOptions, SwapQuote, SwapRequest, VersionAdapter } from './types';
