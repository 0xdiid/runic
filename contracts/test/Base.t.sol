// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {Deploy} from "../script/Deploy.s.sol";
import {CharacterToken} from "../src/CharacterToken.sol";
import {IERC6551Registry} from "../src/interfaces/IERC6551Registry.sol";
import {MockAccountProxy} from "./mocks/MockAccountProxy.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";

/// @notice The day-0 deployment on a local chain: the real ERC-6551 registry bytecode at its canonical
/// address, so account addresses are the real CREATE2 derivation, with a mock USDC and account proxy.
abstract contract BaseTest is Test {
    IERC6551Registry constant REGISTRY = IERC6551Registry(0x000000006551c19487814612e58FE06813775758);
    uint256 constant PRICE = 5e6;
    address constant ACCOUNT_IMPL = address(0xA11CE);

    address safe = makeAddr("safe");
    address poster = makeAddr("poster");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    MockUSDC usdc;
    MockAccountProxy accountProxy;
    Deploy deployer;
    Deploy.Deployment d;
    CharacterToken character;

    function setUp() public virtual {
        vm.etch(address(REGISTRY), vm.parseBytes(vm.trim(vm.readFile("test/fixtures/erc6551-registry.hex"))));
        usdc = new MockUSDC();
        accountProxy = new MockAccountProxy();
        deployer = new Deploy();
        assertEq(address(REGISTRY), deployer.ERC6551_REGISTRY());
        d = deployer.deployFor(config());
        character = d.character;
        fund(alice);
        fund(bob);
    }

    function config() internal view returns (Deploy.Config memory) {
        return Deploy.Config({
            safe: safe,
            timelockDelay: 48 hours,
            usdc: address(usdc),
            registry: address(REGISTRY),
            accountProxy: address(accountProxy),
            accountImplementation: ACCOUNT_IMPL,
            treasury: safe,
            price: PRICE,
            royaltyReceiver: safe,
            royaltyBps: 500,
            rendererBaseURI: "https://play.example.com/api/character/",
            anchorPoster: poster,
            name: "Runic Character",
            symbol: "RUNIC"
        });
    }

    /// @notice 100 USDC and an open allowance for the character contract.
    function fund(address who) internal {
        usdc.mint(who, 100e6);
        vm.prank(who);
        usdc.approve(address(character), type(uint256).max);
    }

    function mintAs(address who) internal returns (uint256 id, address account) {
        vm.prank(who);
        return character.mint(PRICE);
    }

    /// @notice Runs `data` against `target` through the council: schedule, wait out the notice, execute.
    function council(address target, bytes memory data) internal {
        bytes32 salt = keccak256(abi.encode(target, data, block.timestamp));
        vm.prank(safe);
        d.timelock.schedule(target, 0, data, bytes32(0), salt, 48 hours);
        vm.warp(block.timestamp + 48 hours);
        d.timelock.execute(target, 0, data, bytes32(0), salt);
    }
}
