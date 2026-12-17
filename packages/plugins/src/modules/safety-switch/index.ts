import { revert } from '@cryptoalgebra/integral-quoter';

/** ISecurityRegistry.Status */
export const SecurityStatus = { ENABLED: 0, BURN_ONLY: 1, DISABLED: 2 } as const;
export type SecurityStatus = (typeof SecurityStatus)[keyof typeof SecurityStatus];

/** SecurityPluginImplementation.checkStatus, called before swaps. No registry means always enabled. */
export function checkSwapStatus(status: SecurityStatus | undefined): void {
  if (status === undefined || status === SecurityStatus.ENABLED) return;
  revert('pluginRevert', status === SecurityStatus.DISABLED ? 'PoolDisabled' : 'BurnOnly');
}
