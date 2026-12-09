// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {CharacterToken} from "../../src/CharacterToken.sol";
import {IERC6551Registry} from "../../src/interfaces/IERC6551Registry.sol";

/// @notice An amendment rehearsal: V1 plus one field in its own ERC-7201 namespace.
contract CharacterTokenV2 is CharacterToken {
    /// @custom:storage-location erc7201:runic.storage.CharacterTokenV2
    struct V2Storage {
        uint256 note;
    }

    bytes32 private constant V2_SLOT =
        keccak256(abi.encode(uint256(keccak256("runic.storage.CharacterTokenV2")) - 1)) & ~bytes32(uint256(0xff));

    constructor(IERC6551Registry registry, address accountProxy, address accountImplementation, IERC20 usdc)
        CharacterToken(registry, accountProxy, accountImplementation, usdc)
    {}

    function note() external view returns (uint256) {
        return _v2().note;
    }

    function setNote(uint256 note_) external onlyOwner {
        _v2().note = note_;
    }

    function _v2() private pure returns (V2Storage storage $) {
        bytes32 slot = V2_SLOT;
        assembly {
            $.slot := slot
        }
    }
}

/// @notice The end of amendability: once a charter runs this, no upgrade is ever authorized again.
contract CharacterTokenFinal is CharacterToken {
    error Final();

    constructor(IERC6551Registry registry, address accountProxy, address accountImplementation, IERC20 usdc)
        CharacterToken(registry, accountProxy, accountImplementation, usdc)
    {}

    function _authorizeUpgrade(address) internal pure override {
        revert Final();
    }
}
