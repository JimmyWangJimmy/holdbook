// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.30;
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// Local tests only. No external mint authority.
contract FixtureToken is ERC20 {
    constructor(address[] memory holders) ERC20("Synthetic", "TEST") {
        for (uint256 i; i < holders.length; ++i) _mint(holders[i],1_000_000);
    }
    function decimals() public pure override returns (uint8) { return 0; }
}
