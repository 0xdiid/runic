// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";

/// @notice What kit-server reads from CharacterToken, with a free mint, for its local-chain tests.
contract MockCharacterToken is ERC721("Mock Character", "MOCK") {
    uint256 private _next = 1;

    function mint(address to) external returns (uint256 id) {
        id = _next++;
        _mint(to, id);
    }

    function accountOf(uint256 tokenId) external pure returns (address) {
        return address(uint160(0xA000 + tokenId));
    }
}
