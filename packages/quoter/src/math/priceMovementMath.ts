import { FEE_DENOMINATOR, MAX_UINT160, MAX_UINT256, MIN_INT256, Q96, RESOLUTION } from '../constants';
import { require, revert } from '../errors';
import { mulDiv, mulDivRoundingUp, unsafeDivRoundingUp } from './fullMath';
import { addU256, toUint160 } from './safeMath';
import { getToken0Delta, getToken1Delta } from './tokenDeltaMath';

/** PriceMovementMath.getNewPrice with the exact rounding and overflow behavior of the contract. */
export function getNewPrice(price: bigint, liquidity: bigint, amount: bigint, zeroToOne: boolean, fromInput: boolean): bigint {
  require(price !== 0n, 'getNewPrice: zero price');
  require(liquidity !== 0n, 'getNewPrice: zero liquidity');
  if (amount === 0n) return price;

  if (zeroToOne === fromInput) {
    // rounding up or down
    const liquidityShifted = liquidity << RESOLUTION;
    const product = amount * price;

    if (fromInput) {
      if (product <= MAX_UINT256) {
        const denominator = liquidityShifted + product;
        if (denominator <= MAX_UINT256) return mulDivRoundingUp(liquidityShifted, price, denominator) & MAX_UINT160;
      }
      return unsafeDivRoundingUp(liquidityShifted, addU256(liquidityShifted / price, amount)) & MAX_UINT160;
    }

    require(product <= MAX_UINT256, 'getNewPrice: product overflow');
    require(liquidityShifted > product, 'getNewPrice: denominator underflow');
    return toUint160(mulDivRoundingUp(liquidityShifted, price, liquidityShifted - product));
  }

  if (fromInput) {
    const quotient = amount <= MAX_UINT160 ? (amount << RESOLUTION) / liquidity : mulDiv(amount, Q96, liquidity);
    return toUint160(addU256(price, quotient));
  }

  const quotient =
    amount <= MAX_UINT160 ? unsafeDivRoundingUp(amount << RESOLUTION, liquidity) : mulDivRoundingUp(amount, Q96, liquidity);
  require(price > quotient, 'getNewPrice: price underflow');
  return price - quotient;
}

function inputDelta(zeroToOne: boolean, to: bigint, from: bigint, liquidity: bigint): bigint {
  return zeroToOne ? getToken0Delta(to, from, liquidity, true) : getToken1Delta(from, to, liquidity, true);
}

function outputDelta(zeroToOne: boolean, to: bigint, from: bigint, liquidity: bigint): bigint {
  return zeroToOne ? getToken1Delta(to, from, liquidity, false) : getToken0Delta(from, to, liquidity, false);
}

export interface PriceMovementResult {
  resultPrice: bigint;
  /** Swapped in, without the fee */
  input: bigint;
  /** Swapped out, already net of `feeAmount` when the fee is on the output */
  output: bigint;
  /** In the input token when the fee is on the input, otherwise in the output token */
  feeAmount: bigint;
}

/**
 * PriceMovementMath.movePriceTowardsTarget.
 * Before Integral 1.3 the fee is always on the input, so pass `feeOnInput = true`.
 * That branch is identical to the pre-1.3 implementation.
 */
export function movePriceTowardsTarget(
  feeOnInput: boolean,
  zeroToOne: boolean,
  currentPrice: bigint,
  targetPrice: bigint,
  liquidity: bigint,
  amountAvailable: bigint,
  fee: bigint,
): PriceMovementResult {
  let resultPrice: bigint;
  let input: bigint;
  let output: bigint;
  let feeAmount: bigint;

  if (amountAvailable >= 0n) {
    if (feeOnInput) {
      const amountAvailableAfterFee = mulDiv(amountAvailable, FEE_DENOMINATOR - fee, FEE_DENOMINATOR);
      input = inputDelta(zeroToOne, targetPrice, currentPrice, liquidity);
      if (amountAvailableAfterFee >= input) {
        resultPrice = targetPrice;
        feeAmount = mulDivRoundingUp(input, fee, FEE_DENOMINATOR - fee);
      } else {
        resultPrice = getNewPrice(currentPrice, liquidity, amountAvailableAfterFee, zeroToOne, true);
        if (targetPrice === resultPrice) revert('assert', 'movePriceTowardsTarget: target reached');
        input = inputDelta(zeroToOne, resultPrice, currentPrice, liquidity);
        // the target is not reached, so the remainder of the input is the fee
        feeAmount = amountAvailable - input;
      }
      output = outputDelta(zeroToOne, resultPrice, currentPrice, liquidity);
    } else {
      // the input is not charged, so all of it moves the price
      input = inputDelta(zeroToOne, targetPrice, currentPrice, liquidity);
      if (amountAvailable >= input) {
        resultPrice = targetPrice;
      } else {
        resultPrice = getNewPrice(currentPrice, liquidity, amountAvailable, zeroToOne, true);
        if (targetPrice === resultPrice) revert('assert', 'movePriceTowardsTarget: target reached');
        input = amountAvailable;
      }
      output = outputDelta(zeroToOne, resultPrice, currentPrice, liquidity);
      feeAmount = mulDivRoundingUp(output, fee, FEE_DENOMINATOR);
      output -= feeAmount;
    }
  } else {
    if (amountAvailable === MIN_INT256) revert('invalidAmountRequired');
    const amountOut = -amountAvailable;

    if (feeOnInput) {
      output = outputDelta(zeroToOne, targetPrice, currentPrice, liquidity);
      if (amountOut >= output) {
        resultPrice = targetPrice;
      } else {
        resultPrice = getNewPrice(currentPrice, liquidity, amountOut, zeroToOne, false);
        if (targetPrice !== resultPrice) output = outputDelta(zeroToOne, resultPrice, currentPrice, liquidity);
        // cap the output to the remaining amount
        if (output > amountOut) output = amountOut;
      }
      input = inputDelta(zeroToOne, resultPrice, currentPrice, liquidity);
      feeAmount = mulDivRoundingUp(input, fee, FEE_DENOMINATOR - fee);
    } else {
      // amountOut is net, so the pool releases it grossed up by the fee
      let grossRequired = amountOut + mulDivRoundingUp(amountOut, fee, FEE_DENOMINATOR - fee);
      // the contract saturates instead of wrapping
      if (grossRequired > MAX_UINT256) grossRequired = MAX_UINT256;
      output = outputDelta(zeroToOne, targetPrice, currentPrice, liquidity);
      feeAmount = 0n;
      if (grossRequired >= output) {
        resultPrice = targetPrice;
        feeAmount = mulDivRoundingUp(output, fee, FEE_DENOMINATOR);
        output -= feeAmount;
      } else {
        resultPrice = getNewPrice(currentPrice, liquidity, grossRequired, zeroToOne, false);
        if (targetPrice !== resultPrice) output = outputDelta(zeroToOne, resultPrice, currentPrice, liquidity);
        if (output > grossRequired) output = grossRequired;
        // the fee is the remainder
        if (output > amountOut) {
          feeAmount = output - amountOut;
          output = amountOut;
        }
      }
      input = inputDelta(zeroToOne, resultPrice, currentPrice, liquidity);
    }
  }

  return { resultPrice, input, output, feeAmount };
}
