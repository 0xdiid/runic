// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console} from "forge-std/Test.sol";

import {Deploy} from "../../script/Deploy.s.sol";
import {CharacterToken} from "../../src/CharacterToken.sol";
import {IAccountProxy} from "../../src/interfaces/IAccountProxy.sol";

interface IERC6551Account {
    function token() external view returns (uint256 chainId, address tokenContract, uint256 tokenId);
    function owner() external view returns (address);
    function state() external view returns (uint256);
}

interface IERC6551Executable {
    function execute(address to, uint256 value, bytes calldata data, uint8 operation)
        external
        payable
        returns (bytes memory);
}

interface IERC6551RegistryLike {
    function createAccount(
        address implementation,
        bytes32 salt,
        uint256 chainId,
        address tokenContract,
        uint256 tokenId
    ) external returns (address);
}

interface IFiatToken {
    function masterMinter() external view returns (address);
    function configureMinter(address minter, uint256 allowance) external returns (bool);
    function mint(address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
    function balanceOf(address who) external view returns (uint256);
}

/// @notice The day-0 deployment against Base Sepolia's real ERC-6551 registry, Tokenbound account
/// contracts and Circle USDC. Runs with BASE_SEPOLIA_RPC_URL set:
/// `forge test --match-path "test/fork/*"`; skips without it, except under CI, where it fails.
contract BaseSepoliaForkTest is Test {
    // Tokenbound v3's errors.
    bytes4 constant NOT_AUTHORIZED = bytes4(keccak256("NotAuthorized()"));
    bytes4 constant ALREADY_INITIALIZED = bytes4(keccak256("AlreadyInitialized()"));
    uint256 constant MINT_GAS_CEILING = 320_000;

    Deploy deployer;
    address REGISTRY;
    address ACCOUNT_PROXY;
    address ACCOUNT_IMPL;

    IFiatToken constant USDC = IFiatToken(0x036CbD53842c5426634e7929541eC2318f3dCF7e);
    uint256 constant PRICE = 5e6;

    address safe = makeAddr("safe");
    address alice = makeAddr("alice");
    Deploy.Deployment d;
    CharacterToken character;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string(""));
        if (bytes(rpc).length == 0) {
            require(!vm.envOr("CI", false), "BASE_SEPOLIA_RPC_URL is required under CI");
            vm.skip(true);
            return;
        }
        vm.createSelectFork(rpc);
        deployer = new Deploy();
        REGISTRY = deployer.ERC6551_REGISTRY();
        ACCOUNT_PROXY = deployer.TOKENBOUND_ACCOUNT_PROXY();
        ACCOUNT_IMPL = deployer.TOKENBOUND_ACCOUNT_IMPL();
        assertEq(block.chainid, 84532);
        d = deployer.deployFor(
            Deploy.Config({
                safe: safe,
                timelockDelay: 48 hours,
                usdc: address(USDC),
                registry: REGISTRY,
                accountProxy: ACCOUNT_PROXY,
                accountImplementation: ACCOUNT_IMPL,
                treasury: safe,
                price: PRICE,
                royaltyReceiver: safe,
                royaltyBps: 500,
                rendererBaseURI: "https://play.example.com/api/character/",
                anchorPoster: makeAddr("poster"),
                name: "Runic Character",
                symbol: "RUNIC"
            })
        );
        character = d.character;

        // FiatToken packs a blacklist flag into balances, so fund through its minter role, not `deal`.
        vm.prank(USDC.masterMinter());
        USDC.configureMinter(address(this), 100e6);
        USDC.mint(alice, 100e6);
        vm.prank(alice);
        USDC.approve(address(character), PRICE);
    }

    function test_MintMakesAWorkingTokenboundAccount() public {
        vm.prank(alice);
        (uint256 id, address account) = character.mint(PRICE);
        uint256 gas = vm.lastCallGas().gasTotalUsed;
        console.log("mint gas (call, excluding the 21000 base and calldata):", gas);
        assertLt(gas, MINT_GAS_CEILING);

        assertEq(character.ownerOf(id), alice);
        assertEq(USDC.balanceOf(safe), PRICE);
        (uint256 chainId, address tokenContract, uint256 tokenId) = IERC6551Account(account).token();
        assertEq(chainId, 84532);
        assertEq(tokenContract, address(character));
        assertEq(tokenId, id);
        assertEq(IERC6551Account(account).owner(), alice);
        IERC6551Account(account).state();

        // The owner drives the account; nobody else can.
        vm.prank(alice);
        IERC6551Executable(account).execute(safe, 0, "", 0);
        vm.prank(safe);
        vm.expectRevert(NOT_AUTHORIZED);
        IERC6551Executable(account).execute(safe, 0, "", 0);

        // The account cannot be pointed somewhere else after the mint.
        vm.expectRevert(ALREADY_INITIALIZED);
        IAccountProxy(account).initialize(ACCOUNT_IMPL);

        // A sale hands the account over with the character.
        address bob = makeAddr("bob");
        vm.prank(alice);
        character.transferFrom(alice, bob, id);
        assertEq(IERC6551Account(account).owner(), bob);
    }

    /// A stranger creating and initializing the next account first cannot stop the mint.
    function test_MintTakesARealAccountMadeAheadOfIt() public {
        address next = character.accountOf(1);
        vm.startPrank(makeAddr("stranger"));
        IERC6551RegistryLike(REGISTRY).createAccount(ACCOUNT_PROXY, 0, block.chainid, address(character), 1);
        IAccountProxy(next).initialize(ACCOUNT_IMPL);
        vm.stopPrank();

        vm.prank(alice);
        (uint256 id, address account) = character.mint(PRICE);
        assertEq(account, next);
        assertEq(IERC6551Account(account).owner(), alice);
        assertEq(character.tokenOfAccount(account), id);
    }

    function test_CharactersNeverEnterARealAccount() public {
        vm.prank(alice);
        (uint256 id, address account) = character.mint(PRICE);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(CharacterToken.CantTransferToTBA.selector, account));
        character.transferFrom(alice, account, id);

        // Nor one with another salt that nobody has initialized, which answers token() with nothing.
        address salted = IERC6551RegistryLike(REGISTRY).createAccount(
            ACCOUNT_PROXY, bytes32(uint256(1)), block.chainid, address(character), id
        );
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(CharacterToken.CantTransferToTBA.selector, salted));
        character.transferFrom(alice, salted, id);
    }
}
