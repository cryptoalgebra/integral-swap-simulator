import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    'volatility-oracle/index': 'src/modules/volatility-oracle/index.ts',
    'dynamic-fee/index': 'src/modules/dynamic-fee/index.ts',
    'safety-switch/index': 'src/modules/safety-switch/index.ts',
    'sliding-fee/index': 'src/modules/sliding-fee/index.ts',
    'default-plugin/index': 'src/plugins/default-plugin/index.ts',
    'base-plugin-v2/index': 'src/plugins/base-plugin-v2/index.ts',
    'adaptive-sliding/index': 'src/plugins/adaptive-sliding/index.ts',
  },
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  external: ['@cryptoalgebra/integral-quoter'],
});
