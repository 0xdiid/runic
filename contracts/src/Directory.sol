// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title Directory
/// @notice The council's name-to-address table (`Names`). Anchor reads its poster here, and every
/// Anchor epoch record snapshots `hash()`. Immutable; owned by the TimelockController.
contract Directory is Ownable {
    event Set(bytes32 indexed name, address indexed addr);

    error ZeroName();

    bytes32[] private _names;
    mapping(bytes32 name => address) private _addr;
    mapping(bytes32 name => bool) private _known;

    constructor(address owner_) Ownable(owner_) {}

    /// @notice Points `name` at `addr`; address(0) unsets it, and the name stays listed.
    function set(bytes32 name, address addr) external onlyOwner {
        if (name == bytes32(0)) revert ZeroName();
        if (!_known[name]) {
            _known[name] = true;
            _names.push(name);
        }
        _addr[name] = addr;
        emit Set(name, addr);
    }

    /// @notice The address `name` points at; address(0) when unknown or unset.
    function get(bytes32 name) external view returns (address) {
        return _addr[name];
    }

    /// @notice Every name ever set, in the order first set.
    function names() external view returns (bytes32[] memory) {
        return _names;
    }

    /// @notice keccak256(abi.encode(names, addresses)) in `names()` order. Its definition must not
    /// change: verifiers in later stages recompute it from an epoch record.
    function hash() external view returns (bytes32) {
        uint256 n = _names.length;
        address[] memory addrs = new address[](n);
        for (uint256 i; i < n; ++i) {
            addrs[i] = _addr[_names[i]];
        }
        return keccak256(abi.encode(_names, addrs));
    }
}
