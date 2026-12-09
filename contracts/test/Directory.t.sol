// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

import {Directory} from "../src/Directory.sol";

contract DirectoryTest is Test {
    Directory dir;
    bytes32 constant A = keccak256("a");
    bytes32 constant B = keccak256("b");

    function setUp() public {
        dir = new Directory(address(this));
    }

    function test_SetGetAndList() public {
        vm.expectEmit(true, true, false, false);
        emit Directory.Set(A, address(1));
        dir.set(A, address(1));
        dir.set(B, address(2));
        dir.set(A, address(3));
        assertEq(dir.get(A), address(3));
        assertEq(dir.get(B), address(2));
        assertEq(dir.get(keccak256("unknown")), address(0));
        bytes32[] memory names = dir.names();
        assertEq(names.length, 2, "re-setting a name does not list it twice");
        assertEq(names[0], A);
        assertEq(names[1], B);
    }

    function test_UnsetKeepsTheName() public {
        dir.set(A, address(1));
        dir.set(A, address(0));
        assertEq(dir.get(A), address(0));
        assertEq(dir.names().length, 1);
    }

    function test_OnlyOwnerSets() public {
        vm.prank(address(0xBAD));
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(0xBAD)));
        dir.set(A, address(1));
    }

    function test_ZeroNameRejected() public {
        vm.expectRevert(Directory.ZeroName.selector);
        dir.set(bytes32(0), address(1));
    }

    function test_HashFollowsContents() public {
        dir.set(A, address(1));
        bytes32 h1 = dir.hash();
        dir.set(A, address(2));
        assertTrue(dir.hash() != h1);
        dir.set(A, address(1));
        assertEq(dir.hash(), h1, "equal contents, equal hash");

        Directory other = new Directory(address(this));
        other.set(A, address(1));
        assertEq(other.hash(), h1);
        bytes32[] memory names = new bytes32[](1);
        names[0] = A;
        address[] memory addrs = new address[](1);
        addrs[0] = address(1);
        assertEq(h1, keccak256(abi.encode(names, addrs)), "the documented definition");
    }

    function test_HashKeepsNamesAndAddressesInOrder() public {
        dir.set(A, address(1));
        dir.set(B, address(2));
        bytes32[] memory names = new bytes32[](2);
        names[0] = A;
        names[1] = B;
        address[] memory addrs = new address[](2);
        addrs[0] = address(1);
        addrs[1] = address(2);
        assertEq(dir.hash(), keccak256(abi.encode(names, addrs)));
    }
}
