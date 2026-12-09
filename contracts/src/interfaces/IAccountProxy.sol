// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Tokenbound's AccountProxy: a new account points itself at a Guardian-trusted implementation.
interface IAccountProxy {
    error AlreadyInitialized();

    function initialize(address implementation) external;
}
