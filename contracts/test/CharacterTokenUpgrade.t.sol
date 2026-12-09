// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {CharacterToken} from "../src/CharacterToken.sol";
import {BaseTest} from "./Base.t.sol";
import {CharacterTokenFinal, CharacterTokenV2} from "./mocks/CharacterTokenV2.sol";

/// @notice The amendment rehearsal: a charter upgrade through the council keeps every token and account.
contract CharacterTokenUpgradeTest is BaseTest {
    function v2() internal returns (CharacterTokenV2) {
        return new CharacterTokenV2(REGISTRY, address(accountProxy), ACCOUNT_IMPL, IERC20(address(usdc)));
    }

    function test_OnlyTheTimelockUpgrades() public {
        address next = address(v2());
        for (uint256 i; i < 2; ++i) {
            address who = i == 0 ? safe : alice;
            vm.prank(who);
            vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, who));
            character.upgradeToAndCall(next, "");
        }
    }

    function test_TheNoticeMustPass() public {
        bytes memory call = abi.encodeCall(character.upgradeToAndCall, (address(v2()), ""));
        vm.prank(safe);
        d.timelock.schedule(address(character), 0, call, 0, 0, 48 hours);
        vm.warp(block.timestamp + 48 hours - 1);
        bytes32 id = d.timelock.hashOperation(address(character), 0, call, 0, 0);
        vm.expectRevert(
            abi.encodeWithSelector(
                TimelockController.TimelockUnexpectedOperationState.selector,
                id,
                bytes32(1 << uint8(TimelockController.OperationState.Ready))
            )
        );
        d.timelock.execute(address(character), 0, call, 0, 0);
        vm.warp(block.timestamp + 1);
        d.timelock.execute(address(character), 0, call, 0, 0);
    }

    function test_AnAmendmentKeepsTokensAndAccounts() public {
        (, address a1) = mintAs(alice);
        (, address a2) = mintAs(bob);

        council(address(character), abi.encodeCall(character.upgradeToAndCall, (address(v2()), "")));
        CharacterTokenV2 upgraded = CharacterTokenV2(address(character));

        assertEq(upgraded.ownerOf(1), alice);
        assertEq(upgraded.ownerOf(2), bob);
        assertEq(upgraded.accountOf(1), a1);
        assertEq(upgraded.accountOf(2), a2);
        assertEq(upgraded.tokenOfAccount(a1), 1);
        assertEq(upgraded.price(), PRICE);
        assertEq(upgraded.treasury(), safe);
        assertEq(address(upgraded.renderer()), address(d.renderer));
        assertEq(upgraded.name(), "Runic Character");
        assertEq(upgraded.note(), 0, "the new field starts empty");
        council(address(upgraded), abi.encodeCall(upgraded.setNote, (7)));
        assertEq(upgraded.note(), 7);

        (uint256 id, address a3) = mintAs(alice);
        assertEq(id, 3);
        assertEq(a3, REGISTRY.account(address(accountProxy), 0, block.chainid, address(character), 3));
    }

    function test_AFinalImplementationEndsAmendment() public {
        CharacterTokenFinal last =
            new CharacterTokenFinal(REGISTRY, address(accountProxy), ACCOUNT_IMPL, IERC20(address(usdc)));
        council(address(character), abi.encodeCall(character.upgradeToAndCall, (address(last), "")));
        mintAs(alice);

        bytes memory call = abi.encodeCall(character.upgradeToAndCall, (address(v2()), ""));
        vm.prank(safe);
        d.timelock.schedule(address(character), 0, call, 0, 0, 48 hours);
        vm.warp(block.timestamp + 48 hours);
        vm.expectRevert(CharacterTokenFinal.Final.selector);
        d.timelock.execute(address(character), 0, call, 0, 0);
    }
}
