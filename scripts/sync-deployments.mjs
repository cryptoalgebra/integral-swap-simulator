// Copies algebra-dexes.json from cryptoalgebra/algebra-integrations into the state package.
//   node scripts/sync-deployments.mjs [path-to-local-algebra-dexes.json]
import { readFileSync, writeFileSync } from 'node:fs';

const target = new URL('../packages/state/src/data/algebra-dexes.json', import.meta.url);
const source = process.argv[2];
const text = source
  ? readFileSync(source, 'utf8')
  : await (await fetch('https://raw.githubusercontent.com/cryptoalgebra/algebra-integrations/main/algebra-dexes.json')).text();
JSON.parse(text); // fail on a broken file
writeFileSync(target, text);
console.log(`algebra-dexes.json: ${JSON.parse(text).length} deployments`);
