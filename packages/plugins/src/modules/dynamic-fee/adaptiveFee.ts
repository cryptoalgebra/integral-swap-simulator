/** Port of AdaptiveFee.sol, identical in every Integral version from 1.0 to 1.3. */

export interface FeeConfiguration {
  /** max value of the first sigmoid, hundredths of a bip */
  alpha1: number;
  /** max value of the second sigmoid */
  alpha2: number;
  /** shift along the volatility axis for the first sigmoid */
  beta1: number;
  beta2: number;
  /** horizontal stretch of the first sigmoid, > 0 */
  gamma1: number;
  gamma2: number;
  /** minimum fee */
  baseFee: number;
}

/** The default configuration of AdaptiveFee.initialFeeConfiguration(). */
export const INITIAL_FEE_CONFIGURATION: FeeConfiguration = {
  alpha1: 3000 - 100,
  alpha2: 15000 - 3000,
  beta1: 360,
  beta2: 60000,
  gamma1: 59,
  gamma2: 8500,
  baseFee: 100,
};

function expXg4(xIn: bigint, g: bigint, gHighestDegreeIn: bigint): bigint {
  const xdg = xIn / g;
  let closestValue: bigint;
  if (xdg === 0n) closestValue = 100000000000000000000n;
  else if (xdg === 1n) closestValue = 271828182845904523536n;
  else if (xdg === 2n) closestValue = 738905609893065022723n;
  else if (xdg === 3n) closestValue = 2008553692318766774092n;
  else if (xdg === 4n) closestValue = 5459815003314423907811n;
  else closestValue = 14841315910257660342111n;
  let x = xIn % g;

  if (x >= g / 2n) {
    x -= g / 2n;
    closestValue = (closestValue * 164872127070012814684n) / 100000000000000000000n;
  }

  let gHighestDegree = gHighestDegreeIn;
  let xLowestDegree = x;
  let res = gHighestDegree;
  gHighestDegree /= g;
  res += xLowestDegree * gHighestDegree;
  gHighestDegree /= g;
  xLowestDegree *= x;
  res += (xLowestDegree * gHighestDegree) / 2n;
  gHighestDegree /= g;
  xLowestDegree *= x;
  res += (xLowestDegree * g * 4n + xLowestDegree * x) / 24n;
  return (res * closestValue) / 100000000000000000000n;
}

function sigmoid(xIn: bigint, gamma: number, alpha: number, beta: bigint): bigint {
  const g = BigInt(gamma);
  const a = BigInt(alpha);
  if (xIn > beta) {
    const x = xIn - beta;
    if (x >= 6n * g) return a;
    const g4 = g ** 4n;
    const ex = expXg4(x, g, g4);
    return (a * ex) / (g4 + ex);
  }
  const x = beta - xIn;
  if (x >= 6n * g) return 0n;
  const g4 = g ** 4n;
  const ex = g4 + expXg4(x, g, g4);
  return (a * g4) / ex;
}

/** AdaptiveFee.getFee: fee for a 24h average volatility. */
export function getAdaptiveFee(volatility: bigint, config: FeeConfiguration): number {
  const v = volatility / 15n; // normalize for 15 sec interval
  const sum =
    sigmoid(v, config.gamma1, config.alpha1, BigInt(config.beta1)) + sigmoid(v, config.gamma2, config.alpha2, BigInt(config.beta2));
  const result = BigInt(config.baseFee) + sum;
  if (result > 0xffffn) throw new Error('AdaptiveFee: fee exceeds uint16');
  return Number(result);
}

/** The fee of the dynamic fee module: the base fee if both sigmoids are off, the adaptive fee otherwise. */
export function getCurrentFee(volatilityAverage: bigint, config: FeeConfiguration): number {
  if ((config.alpha1 | config.alpha2) === 0) return config.baseFee;
  return getAdaptiveFee(volatilityAverage, config);
}
