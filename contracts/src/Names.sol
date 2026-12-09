// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Directory names (keccak256 of the string). Only Anchor reads one, `anchorPoster`; the rest
/// record the set for verifiers. A pointer another contract holds itself, such as the token's
/// renderer or USDC, is left out so the two cannot disagree.
library Names {
    bytes32 internal constant CHARACTER_TOKEN = keccak256("characterToken");
    bytes32 internal constant ANCHOR = keccak256("anchor");
    bytes32 internal constant ANCHOR_POSTER = keccak256("anchorPoster");
    bytes32 internal constant TIMELOCK = keccak256("timelock");
    bytes32 internal constant COUNCIL = keccak256("council");
}
