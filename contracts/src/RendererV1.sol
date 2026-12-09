// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

import {IRenderer} from "./interfaces/IRenderer.sol";

/// @title RendererV1
/// @notice Off-chain metadata: the server serves `{baseURI}{tokenId}` as JSON with a static portrait
/// and the character's name. Immutable; a new URI or renderer is a new contract and
/// `CharacterToken.setRenderer`.
contract RendererV1 is IRenderer {
    string public baseURI;

    constructor(string memory baseURI_) {
        baseURI = baseURI_;
    }

    function tokenURI(uint256 tokenId) external view returns (string memory) {
        return string.concat(baseURI, Strings.toString(tokenId));
    }
}
