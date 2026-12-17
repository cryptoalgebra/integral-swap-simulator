// Copies the SwapSimulator runtime code from the parity artifacts. Build it first: pnpm parity:artifacts swap-simulator
import { readFileSync, writeFileSync } from 'node:fs';

const artifact = JSON.parse(readFileSync(new URL('../../parity/artifacts/swap-simulator.json', import.meta.url), 'utf8'));
const code = artifact.contracts.SwapSimulator.deployedBytecode;
writeFileSync(
  new URL('../src/simulatorCode.ts', import.meta.url),
  `// Runtime code of tests/parity/harness/SwapSimulator.sol (solc 0.8.20, paris). Update: pnpm --filter smoke simulator\nexport const SWAP_SIMULATOR_CODE = '${code}' as const;\n`,
);
console.log(`SwapSimulator: ${(code.length - 2) / 2} bytes`);
