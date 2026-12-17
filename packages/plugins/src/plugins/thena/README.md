# THENA fee discounts

When a THENA pool has fee discounts enabled, the plugin uses `tx.origin` to determine the discount. Load the discount for the account that will originate the transaction and pass the same address to `quoteTracked`.

Use the `client`, `descriptor`, and `request` from the [main quote example](../../../../../README.md#find-and-quote-a-pool). Set `descriptor.address` to the THENA pool and `txOrigin` to the transaction's originating account.

```js
const snapshot = await loadPool(client, descriptor, { discountOrigins: [txOrigin] });
const env = { blockTimestamp: snapshot.blockTimestamp, txOrigin };
const { quote } = quoteTracked(snapshot, request, env);
```

To quote several accounts, include each address in `discountOrigins` and set `env.txOrigin` for each quote. For a tracked pool, pass `discountOrigins` in the options to `PoolTracker.create` and `txOrigin` in the environment passed to `tracker.quote`.
