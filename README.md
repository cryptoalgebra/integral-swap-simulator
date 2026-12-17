# Intro

The Algebra Integral has introduced the plugins that can be attached to the DEX pools. The plugins can change the swap math by modifying the fees (and even directly manipulating the swap amounts in later Integral versions). Plugins can be developed by any party, so the amount the amount of possible implementations can become difficult to navigate. 

Attempting to implement precise off-chain quoting in these circumstances can be particularly challenging. This repository aims to solve a part of this challenge: it provides the tools for off-chain quoting that are validated by Algebra team as well as the list of 'verified' plugin deployments.

# Algebra Integral swap simulator

A TypeScript library for aggregators and solvers quoting Algebra Integral swaps. Look up DEX deployments by network in the [Algebra deployment registry](https://github.com/cryptoalgebra/algebra-integrations) and fetch their pools from subgraphs. Load a pool and its plugin state over RPC at a specific block, then calculate exact-input and exact-output quotes for multiple amounts locally. Use `PoolTracker` to keep the snapshot current by replaying on-chain events.

The library supports Integral core versions 1.0–1.3. It uses the deployed plugin's bytecode hash to look up a verified quote model for the pool's core version.

## Install

```sh
npm install @cryptoalgebra/integral-quoter-state viem@2
```

## Find and quote a pool

Choose an Integral deployment, fetch its highest-TVL pool from the subgraph, then load that pool over RPC and quote an exact-input swap locally. `loadPool` selects the core adapter and plugin model from on-chain state at the snapshot block.

Save this example as `quote.mjs`, set these environment variables, and run `node quote.mjs`.

- `DEX_NAME` and `DEX_NETWORK` are the `name` and `network` returned by `listDeployments()`.
- `RPC_URL` is the RPC endpoint for that network.
- `THE_GRAPH_API_KEY` is required for deployments that use The Graph gateway.

```js
import { createPublicClient, http, parseUnits } from 'viem';
import * as chains from 'viem/chains';
import { fetchPoolsFromSubgraph, listDeployments, loadPool, quoteTracked } from '@cryptoalgebra/integral-quoter-state';

const { DEX_NAME, DEX_NETWORK, RPC_URL, THE_GRAPH_API_KEY } = process.env;
if (!DEX_NAME || !DEX_NETWORK || !RPC_URL) throw new Error('Set DEX_NAME, DEX_NETWORK, and RPC_URL');

const deployment = listDeployments().find(
  (d) => d.name === DEX_NAME && d.network === DEX_NETWORK && d.version && d.subgraph,
);
if (!deployment) throw new Error(`No Integral deployment with a subgraph for ${DEX_NAME} on ${DEX_NETWORK}`);

const [pool] = await fetchPoolsFromSubgraph(deployment, {
  apiKey: THE_GRAPH_API_KEY,
  limit: 1,
  minTvlUSD: 10_000,
});
if (!pool) throw new Error(`No ${deployment.name} pool found above $10,000 TVL`);

const transport = http(RPC_URL);
const chainId = await createPublicClient({ transport }).getChainId();
const chain = Object.values(chains).find((candidate) => candidate.id === chainId);
const client = createPublicClient({ chain, transport });
const descriptor = { address: pool.address, requireVerifiedPlugin: true };
const request = { zeroToOne: true, amountRequired: parseUnits('0.01', pool.token0.decimals) };

try {
  const snapshot = await loadPool(client, descriptor);
  const env = { blockTimestamp: snapshot.blockTimestamp };
  const { quote } = quoteTracked(snapshot, request, env);

  console.log({
    pool: pool.address,
    pair: `${pool.token0.symbol}/${pool.token1.symbol}`,
    blockNumber: snapshot.blockNumber,
    amountIn: quote.amountIn,
    amountOut: quote.amountOut,
    partialFill: quote.partialFill,
  });
} catch (error) {
  if (!(error instanceof Error) || error.name !== 'QuoteUnavailableError') throw error;
  console.error(`Quote unavailable for ${pool.address}: ${error.message}`);
  process.exitCode = 1;
}
```

Use `fetchSubgraphPoolAddresses(url)` for the full list of indexed addresses at one block.

- Amounts are `bigint` in the token's smallest unit. A positive `amountRequired` specifies exact input. A negative value specifies exact output. `zeroToOne` means token0 → token1.
- `quote.amountIn` and `quote.amountOut` are the unsigned amounts the swap would spend and receive.
- `quote.partialFill` is `true` when the swap would spend less than requested for exact input or deliver less than requested for exact output. This can happen when the swap reaches the price limit, including the default limit if there is too little liquidity. Reject the quote if your route requires the full amount.
- Use the same `blockNumber` in `loadPool` options for every pool in a route.
- `loadPool` can raise `QuoteUnavailableError` if `requireVerifiedPlugin` is enabled and the attached plugin has no verified model. `quoteTracked` can raise the same error when the model cannot quote the requested swap. In either case, use your on-chain quoter or skip the pool. `AlgebraRevertError` reports a modeled swap revert. RPC failures may propagate separately.
- If you already have the factory init code hash and the plugin implementation runtime hash, pass `poolInitCodeHash` and `pluginCodeHash` in the descriptor to verify them at the same block.

Set these optional `request` fields to match the swap you plan to execute.

| Field | When to set it |
| --- | --- |
| `limitSqrtPrice` | Set a price limit as a `bigint` in the pool's `sqrtPriceX96` format. The default is the furthest allowed price in the swap direction. |
| `sender` | Pass the address that will call the pool in your transaction, usually your swap router. |
| `recipient` | Pass the output recipient when the plugin uses that address. |
| `data` | Pass the hex-encoded swap data when the plugin uses it. |
| `withPaymentInAdvance` | Set to `true` when the pool swap uses payment in advance. |

The third argument to `quoteTracked`, `env`, supplies the block and transaction context for the quote.

- `blockTimestamp` is required. Pass `snapshot.blockTimestamp` to quote at the snapshot block, or the expected execution block timestamp in Unix seconds to model a later swap.
- `txOrigin` is optional. Pass the original transaction sender when the plugin uses `tx.origin` to determine the fee.

Quotes assume standard token transfers. Estimate transaction gas separately.

## Quote two swaps in the same pool

The first swap moves the pool price and can update the plugin. For two swaps executed in order in the same transaction, start the second quote from the result of the first. Replace the `quoteTracked` call and `console.log` inside the `try` block above with the following code.

```js
const first = quoteTracked(snapshot, request, env);
const second = quoteTracked({
  ...snapshot,
  pool: first.quote.stateAfter,
  pluginState: first.pluginState,
}, request, env);

console.log({ firstOut: first.quote.amountOut, secondOut: second.quote.amountOut });
```

Use the original snapshot for each quote when comparing alternative amounts. Before submitting a multi-swap transaction, use `eth_call` on the full transaction to check execution and any pool changes after the swap.

## Keep pool state up to date

```js
import { PoolTracker } from '@cryptoalgebra/integral-quoter-state';

const tracker = await PoolTracker.create(client, descriptor);
await tracker.syncTo();
const { quote: updatedQuote } = tracker.quote(request, { blockTimestamp: tracker.state.blockTimestamp });
console.log(updatedQuote.amountOut);
```

The tracker applies the relevant logs and refreshes state when needed. If you have your own log feed, use `tracker.addresses()` and `tracker.handleBlock(logs, block)`. Reload from a canonical snapshot if your feed detects a reorg.
