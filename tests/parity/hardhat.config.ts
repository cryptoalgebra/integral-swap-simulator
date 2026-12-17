import '@nomicfoundation/hardhat-ethers';
import type { HardhatUserConfig } from 'hardhat/config';

// Contracts are not compiled here. The tests deploy the prebuilt artifacts in ./artifacts.
const config: HardhatUserConfig = {
  solidity: '0.8.26',
  paths: { sources: './no-sources', artifacts: './cache/hardhat-artifacts', cache: './cache/hardhat' },
  networks: {
    hardhat: {
      hardfork: 'cancun',
      allowUnlimitedContractSize: true,
      // the plugin tests put several swaps at the same timestamp, as in one block
      allowBlocksWithSameTimestamp: true,
      blockGasLimit: 1_000_000_000,
      gas: 500_000_000,
    },
  },
  mocha: { timeout: 30 * 60 * 1000 },
};

export default config;
