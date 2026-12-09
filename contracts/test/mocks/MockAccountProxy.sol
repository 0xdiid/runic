// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Stands in for Tokenbound's AccountProxy behind the real registry's ERC-1167 proxies:
/// initialize once (or fail on demand), then remember the implementation. `token()` reads the
/// registry's footer, as every ERC-6551 account does, but only once initialized: the real proxy
/// delegates to address(0) until then, which succeeds with no return data.
contract MockAccountProxy {
    address public implementation;

    error AlreadyInitialized();
    error Untrusted();

    function initialize(address implementation_) external {
        if (implementation != address(0)) revert AlreadyInitialized();
        if (implementation_ == address(0xBAD)) revert Untrusted();
        implementation = implementation_;
    }

    function token() external view returns (uint256 chainId, address tokenContract, uint256 tokenId) {
        if (implementation == address(0)) {
            assembly {
                return(0, 0)
            }
        }
        bytes memory footer = new bytes(0x60);
        assembly {
            extcodecopy(address(), add(footer, 0x20), 0x4d, 0x60)
        }
        return abi.decode(footer, (uint256, address, uint256));
    }
}
