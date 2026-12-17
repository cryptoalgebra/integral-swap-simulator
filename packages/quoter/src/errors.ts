/**
 * Reasons mirror the custom errors of the pool contracts, so a quote that throws
 * tells which on-chain revert the swap would hit.
 * `require`, `assert` and `overflow` stand for bare require, assert and checked arithmetic panics.
 */
export type AlgebraErrorReason =
  | 'zeroAmountRequired'
  | 'invalidAmountRequired'
  | 'notInitialized'
  | 'invalidLimitSqrtPrice'
  | 'tickOutOfRange'
  | 'priceOutOfRange'
  | 'liquiditySub'
  | 'liquidityAdd'
  | 'dynamicFeeDisabled'
  | 'incorrectPluginFee'
  | 'invalidOverrideFee'
  | 'amountDeltasDisabled'
  | 'invalidAmountInDecrease'
  | 'invalidAmountInIncrease'
  | 'invalidAmountOutDecrease'
  /** a plugin hook reverted, the message says why */
  | 'pluginRevert'
  | 'require'
  | 'assert'
  | 'overflow';

/** The swap would revert on chain. */
export class AlgebraRevertError extends Error {
  constructor(
    readonly reason: AlgebraErrorReason,
    message?: string,
  ) {
    super(message ? `${reason}: ${message}` : reason);
    this.name = 'AlgebraRevertError';
  }
}

/**
 * The quote cannot be computed off-chain with the given inputs.
 * Thrown when the pool state is inconsistent or a plugin can change the swap and no plugin model was given.
 */
export class QuoteUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuoteUnavailableError';
  }
}

export function revert(reason: AlgebraErrorReason, message?: string): never {
  throw new AlgebraRevertError(reason, message);
}

export function require(condition: boolean, message?: string): asserts condition {
  if (!condition) revert('require', message);
}
