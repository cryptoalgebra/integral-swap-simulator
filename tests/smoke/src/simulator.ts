import { BaseError, decodeErrorResult, decodeFunctionResult, encodeFunctionData, parseAbi, type Address, type Hex, type PublicClient } from 'viem';
import { SWAP_SIMULATOR_CODE } from './simulatorCode';

const SIMULATOR: Address = '0x00000000000000000000000000000000005157a7';

const simulatorAbi = parseAbi([
  'function simulate(address pool, bool zeroToOne, int256 amountRequired, uint160 limitSqrtPrice) returns (int256 amount0, int256 amount1, uint160 price, int24 tick, uint128 liquidity)',
]);

/** Custom errors of the pool and the default plugins, to name a revert. */
const errorsAbi = parseAbi([
  'error zeroAmountRequired()',
  'error invalidAmountRequired()',
  'error notInitialized()',
  'error invalidLimitSqrtPrice()',
  'error dynamicFeeDisabled()',
  'error incorrectPluginFee()',
  'error invalidOverrideFee()',
  'error amountDeltasDisabled()',
  'error invalidAmountInDecrease()',
  'error invalidAmountInIncrease()',
  'error invalidAmountOutDecrease()',
  'error liquiditySub()',
  'error liquidityAdd()',
  'error insufficientInputAmount()',
  'error PoolDisabled()',
  'error BurnOnly()',
]);

export type SimulationResult =
  | { ok: true; amount0: bigint; amount1: bigint; price: bigint; tick: number; liquidity: bigint }
  | { ok: false; error: string };

/**
 * Runs the swap on chain in eth_call at `blockNumber`, with the simulator put at a fixed address by a state override.
 * `timestamp` overrides block.timestamp (block overrides), to quote the next block.
 */
export async function simulateSwap(
  client: PublicClient,
  pool: Address,
  zeroToOne: boolean,
  amountRequired: bigint,
  limitSqrtPrice: bigint,
  blockNumber: bigint,
  timestamp?: number,
  txOrigin?: Address,
): Promise<SimulationResult> {
  const data = encodeFunctionData({ abi: simulatorAbi, functionName: 'simulate', args: [pool, zeroToOne, amountRequired, limitSqrtPrice] });
  try {
    const res = await client.call({
      account: txOrigin,
      to: SIMULATOR,
      data,
      blockNumber,
      stateOverride: [{ address: SIMULATOR, code: SWAP_SIMULATOR_CODE }],
      ...(timestamp !== undefined ? { blockOverrides: { time: BigInt(timestamp) } } : {}),
    } as any);
    const [amount0, amount1, price, tick, liquidity] = decodeFunctionResult({ abi: simulatorAbi, functionName: 'simulate', data: res.data! });
    return { ok: true, amount0, amount1, price, tick: Number(tick), liquidity };
  } catch (e) {
    return { ok: false, error: revertName(e) };
  }
}

function revertName(e: unknown): string {
  const data = e instanceof BaseError ? (e.walk((x: any) => typeof x?.data === 'string' && x.data.startsWith('0x')) as any)?.data : undefined;
  if (typeof data === 'string' && data.length >= 10) {
    try {
      return decodeErrorResult({ abi: errorsAbi, data: data as Hex }).errorName;
    } catch {
      try {
        // Error(string)
        return decodeErrorResult({ abi: parseAbi(['error Error(string)']), data: data as Hex }).args[0] as string;
      } catch {
        return `revert ${data.slice(0, 10)}`;
      }
    }
  }
  return e instanceof Error ? (e as any).shortMessage ?? e.message : String(e);
}
