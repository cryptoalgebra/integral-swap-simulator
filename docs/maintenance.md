# Maintainer notes

## Packages

- `@cryptoalgebra/integral-quoter` contains the swap math and Integral version adapters. Use `quoteSwap` directly when supplying your own state and hooks.
- `@cryptoalgebra/integral-quoter-plugins` contains reusable [`modules`](../packages/plugins/src/modules) and TypeScript models of deployed [`plugins`](../packages/plugins/src/plugins). The models combine modules to reproduce swap hooks.
- `@cryptoalgebra/integral-quoter-state` provides the RPC loaders, plugin catalog, subgraph helpers and log-based `PoolTracker`.

The loader resolves a proxy to its implementation at the requested block and hashes the deployed runtime bytecode. It looks up the hash in the catalog, with a second lookup for verified direct families using a hash with the embedded pool address cleared. When verification is optional and there is no catalog match, the loader can call `getActiveModuleNames()` for module-based detection. Inventory template hashes that clear additional immutable addresses are used for coverage counts. See the [plugin implementation catalog](../packages/state/src/data/plugin-implementations.json).

Each catalog entry lists a quote model and its `verifiedCoreVersions`. For a verified direct family, `poolIndependentCodeHash` allows other instances of the same build to use the model. Use the survey report for pool addresses and other discovery data.

Starting with state package version 0.2.0, `findPluginImplementation` and `listPluginImplementations` return entries for verified quote models. Consumers that used `observations` to check a model's core version should use `verifiedCoreVersions`.

The oracle loader reads the timepoints needed for the quote window. Set `horizonSeconds` when quoting farther ahead than the default hour. When the loaded timepoints are insufficient, the model throws `QuoteUnavailableError`.

See the plugin documentation for [THENA fee discounts](../packages/plugins/src/plugins/thena/README.md).

## Plugin survey

```sh
pnpm build
pnpm survey:plugins --plan
pnpm survey:plugins --summary-only --out plugin-survey.json
```

The [Algebra deployment registry](https://github.com/cryptoalgebra/algebra-integrations) identifies factories. The survey uses [landingData](https://api.algebra.finance/api/landingData/) to select Integral deployments with a record in the last 60 days, at least $50,000 TVL, and at least $1,000 average daily swap volume over seven completed UTC days. Missing days contribute zero volume. Adjust the defaults with `--activity-days`, `--min-tvl-usd`, `--volume-days` and `--min-daily-volume-usd`.

Use `--network Base --dex Nami` to limit the scan and `--landing-data path.json` to reuse a response. Gateway subgraphs require `THE_GRAPH_API_KEY`. RPC and subgraph overrides are `SURVEY_RPC_<NETWORK>` and `SURVEY_SUBGRAPH_<FACTORY>`, using the full uppercased factory address as the suffix. For factory event discovery, set `SURVEY_FACTORY_LOGS_FROM_<FACTORY>`. Adjust the historical RPC or block range using `SURVEY_FACTORY_LOGS_RPC_<NETWORK>` and `SURVEY_FACTORY_LOGS_STEP_<NETWORK>`.

Omit `--summary-only` for raw observations with pool addresses. The report distinguishes module-based candidates from confirmed models. A candidate needs a comparison with the deployed contract before it can enter the verified catalog.

## Tests

```sh
pnpm build
pnpm typecheck
pnpm test
pnpm parity:artifacts
pnpm parity
SMOKE_RPC_BASE=https://your-rpc.example pnpm smoke
```

Parity tests compare the math, oracle and log replay with Solidity contracts pinned in [artifacts.manifest.json](../tests/parity/artifacts.manifest.json). Use `ALGEBRA_REPO` and `PLUGINS_REPO` to supply local checkouts. `pnpm parity:artifacts --pin` updates the pinned refs.

Smoke tests compare quotes with live swaps via `eth_call`. Use an RPC that supports historical reads, state overrides and block timestamp overrides. Set `SMOKE_RPC_<CHAIN>` and optionally `SMOKE_BLOCK_<CHAIN>` to pin a snapshot. `SMOKE_ENV_FILE` can load RPC configuration from a dotenv file.
