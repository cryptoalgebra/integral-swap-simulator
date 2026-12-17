// SPDX-License-Identifier: UNLICENSED
pragma solidity =0.8.20;

import '../interfaces/plugin/IAlgebraPlugin.sol';
import '../interfaces/IAlgebraPool.sol';

/// @dev Integral 1.0 / 1.1 harness. Sets the pool fee inside beforeSwap like a dynamic fee plugin.
/// Compiled inside the core source tree at contracts/test/.
contract HarnessFeePluginV1_0 is IAlgebraPlugin {
  uint16 public nextFee;
  bool public setFeeOnSwap;

  function setNextFee(uint16 fee, bool enabled) external {
    (nextFee, setFeeOnSwap) = (fee, enabled);
  }

  function defaultPluginConfig() external pure override returns (uint8) {
    return 0;
  }

  function beforeInitialize(address, uint160) external pure override returns (bytes4) {
    return IAlgebraPlugin.beforeInitialize.selector;
  }

  function afterInitialize(address, uint160, int24) external pure override returns (bytes4) {
    return IAlgebraPlugin.afterInitialize.selector;
  }

  function beforeModifyPosition(address, address, int24, int24, int128, bytes calldata) external pure override returns (bytes4) {
    return IAlgebraPlugin.beforeModifyPosition.selector;
  }

  function afterModifyPosition(address, address, int24, int24, int128, uint256, uint256, bytes calldata) external pure override returns (bytes4) {
    return IAlgebraPlugin.afterModifyPosition.selector;
  }

  function beforeSwap(address, address, bool, int256, uint160, bool, bytes calldata) external override returns (bytes4) {
    if (setFeeOnSwap) IAlgebraPool(msg.sender).setFee(nextFee);
    return IAlgebraPlugin.beforeSwap.selector;
  }

  function afterSwap(address, address, bool, int256, uint160, int256, int256, bytes calldata) external pure override returns (bytes4) {
    return IAlgebraPlugin.afterSwap.selector;
  }

  function beforeFlash(address, address, uint256, uint256, bytes calldata) external pure override returns (bytes4) {
    return IAlgebraPlugin.beforeFlash.selector;
  }

  function afterFlash(address, address, uint256, uint256, uint256, uint256, bytes calldata) external pure override returns (bytes4) {
    return IAlgebraPlugin.afterFlash.selector;
  }
}
