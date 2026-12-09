// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice What CharacterToken.tokenURI delegates to; swapped by a pointer write, never an upgrade.
interface IRenderer {
    function tokenURI(uint256 tokenId) external view returns (string memory);
}
