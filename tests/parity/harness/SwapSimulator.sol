// SPDX-License-Identifier: MIT
pragma solidity =0.8.20;

interface ISimulatedPool {
  function swap(address recipient, bool zeroToOne, int256 amountRequired, uint160 limitSqrtPrice, bytes calldata data) external returns (int256, int256);

  // pluginConfig is uint8 before 1.3, it decodes the same
  function globalState() external view returns (uint160 price, int24 tick, uint16 lastFee, uint16 pluginConfig, uint16 communityFee, bool unlocked);

  function liquidity() external view returns (uint128);
}

/// @notice Runs a real swap in eth_call and reverts in the callback with the result.
/// Placed at any address with a state override, so it works for every Integral version.
contract SwapSimulator {
  error SwapResult(int256 amount0, int256 amount1, uint160 price, int24 tick, uint128 liquidity);

  function simulate(
    address pool,
    bool zeroToOne,
    int256 amountRequired,
    uint160 limitSqrtPrice
  ) external returns (int256 amount0, int256 amount1, uint160 price, int24 tick, uint128 liquidity) {
    try ISimulatedPool(pool).swap(address(this), zeroToOne, amountRequired, limitSqrtPrice, '') {
      revert('no callback');
    } catch (bytes memory reason) {
      // anything but our result is a pool or plugin revert, pass it on unchanged
      if (reason.length != 164 || bytes4(reason) != SwapResult.selector) {
        assembly {
          revert(add(reason, 32), mload(reason))
        }
      }
      assembly {
        reason := add(reason, 4)
        mstore(reason, 160)
      }
      (amount0, amount1, price, tick, liquidity) = abi.decode(reason, (int256, int256, uint160, int24, uint128));
    }
  }

  function algebraSwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata) external {
    // the pool writes price, tick and liquidity before the callback
    (uint160 price, int24 tick, , , , ) = ISimulatedPool(msg.sender).globalState();
    revert SwapResult(amount0Delta, amount1Delta, price, tick, ISimulatedPool(msg.sender).liquidity());
  }
}
