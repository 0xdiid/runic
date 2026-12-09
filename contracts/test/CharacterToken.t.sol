// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC4906} from "@openzeppelin/contracts/interfaces/IERC4906.sol";
import {IERC20Errors, IERC721Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";

import {Deploy} from "../script/Deploy.s.sol";
import {CharacterToken} from "../src/CharacterToken.sol";
import {Names} from "../src/Names.sol";
import {RendererV1} from "../src/RendererV1.sol";
import {IRenderer} from "../src/interfaces/IRenderer.sol";
import {BaseTest} from "./Base.t.sol";
import {MockAccountProxy} from "./mocks/MockAccountProxy.sol";

contract CharacterTokenTest is BaseTest {
    function test_InitializedState() public view {
        assertEq(character.name(), "Runic Character");
        assertEq(character.symbol(), "RUNIC");
        assertEq(character.owner(), address(d.timelock));
        assertEq(character.treasury(), safe);
        assertEq(character.price(), PRICE);
        assertEq(address(character.renderer()), address(d.renderer));
        assertEq(character.totalSupply(), 0);
    }

    function test_CannotInitializeTwiceOrTheImplementation() public {
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        character.initialize("x", "x", alice, alice, 1, d.renderer, alice, 0);
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        d.implementation.initialize("x", "x", alice, alice, 1, d.renderer, alice, 0);
    }

    function test_StateLivesInTheErc7201Namespace() public {
        bytes32 slot =
            keccak256(abi.encode(uint256(keccak256("runic.storage.CharacterToken")) - 1)) & ~bytes32(uint256(0xff));
        mintAs(alice);
        // lastTokenId, price, treasury, renderer: the struct's first four slots.
        assertEq(vm.load(address(character), slot), bytes32(uint256(1)));
        assertEq(vm.load(address(character), bytes32(uint256(slot) + 1)), bytes32(PRICE));
        assertEq(vm.load(address(character), bytes32(uint256(slot) + 2)), bytes32(uint256(uint160(safe))));
        assertEq(
            vm.load(address(character), bytes32(uint256(slot) + 3)), bytes32(uint256(uint160(address(d.renderer))))
        );
    }

    function test_MintPaysTheTreasuryAndCreatesTheAccount() public {
        address predicted = character.accountOf(1);
        assertEq(predicted, REGISTRY.account(address(accountProxy), 0, block.chainid, address(character), 1));
        assertEq(predicted.code.length, 0, "no account before the mint");

        vm.expectEmit(true, true, true, true);
        emit CharacterToken.CharacterMinted(1, alice, predicted, PRICE);
        (uint256 id, address account) = mintAs(alice);

        assertEq(id, 1);
        assertEq(account, predicted);
        assertEq(character.ownerOf(1), alice);
        assertGt(account.code.length, 0);
        assertEq(MockAccountProxy(account).implementation(), ACCOUNT_IMPL, "the account was initialized");
        assertEq(character.tokenOfAccount(account), 1);
        assertEq(usdc.balanceOf(safe), PRICE);
        assertEq(usdc.balanceOf(alice), 100e6 - PRICE);
        assertEq(usdc.balanceOf(address(character)), 0, "the contract never holds USDC");
        assertEq(character.totalSupply(), 1);
    }

    function test_IdsAreSequentialAcrossMinters() public {
        (uint256 a,) = mintAs(alice);
        (uint256 b,) = mintAs(bob);
        (uint256 c,) = mintAs(alice);
        assertEq(a, 1);
        assertEq(b, 2);
        assertEq(c, 3);
        assertEq(character.balanceOf(alice), 2);
    }

    function test_MaxPriceGuardsAPriceChange() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(CharacterToken.PriceAboveMax.selector, PRICE, PRICE - 1));
        character.mint(PRICE - 1);

        council(address(character), abi.encodeCall(character.setPrice, (PRICE * 2)));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(CharacterToken.PriceAboveMax.selector, PRICE * 2, PRICE));
        character.mint(PRICE);
        vm.prank(alice);
        character.mint(PRICE * 2);
        assertEq(usdc.balanceOf(safe), PRICE * 2);
    }

    function testFuzz_MaxPrice(uint256 maxPrice) public {
        vm.prank(alice);
        if (maxPrice < PRICE) {
            vm.expectRevert(abi.encodeWithSelector(CharacterToken.PriceAboveMax.selector, PRICE, maxPrice));
        }
        character.mint(maxPrice);
    }

    /// Anyone may create and initialize the next character's account first; the mint still goes ahead.
    function test_MintTakesAnAccountMadeAheadOfIt() public {
        address next = character.accountOf(1);
        vm.startPrank(makeAddr("stranger"));
        REGISTRY.createAccount(address(accountProxy), 0, block.chainid, address(character), 1);
        MockAccountProxy(next).initialize(address(0xC0FFEE));
        vm.stopPrank();

        (uint256 id, address account) = mintAs(alice);
        assertEq(account, next);
        assertEq(character.ownerOf(id), alice);
        assertEq(character.tokenOfAccount(account), 1);
        assertEq(MockAccountProxy(account).implementation(), address(0xC0FFEE), "left as the stranger set it");
    }

    function test_MintInitializesAnAccountCreatedButNotInitialized() public {
        REGISTRY.createAccount(address(accountProxy), 0, block.chainid, address(character), 1);
        (, address account) = mintAs(alice);
        assertEq(MockAccountProxy(account).implementation(), ACCOUNT_IMPL);
    }

    /// Only "already initialized" is tolerated; any other failure stops the mint.
    function test_MintStopsWhenInitializationFails() public {
        Deploy.Config memory c = config();
        c.accountImplementation = address(0xBAD);
        CharacterToken other = deployer.deployFor(c).character;
        vm.startPrank(alice);
        usdc.approve(address(other), PRICE);
        vm.expectRevert(MockAccountProxy.Untrusted.selector);
        other.mint(PRICE);
        vm.stopPrank();
    }

    function test_MintNeedsPayment() public {
        address carol = makeAddr("carol");
        vm.prank(carol);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(character), 0, PRICE)
        );
        character.mint(PRICE);
        vm.startPrank(carol);
        usdc.approve(address(character), PRICE);
        vm.expectRevert(abi.encodeWithSelector(IERC20Errors.ERC20InsufficientBalance.selector, carol, 0, PRICE));
        character.mint(PRICE);
        vm.stopPrank();
    }

    function test_FreeMintWhenPriceIsZero() public {
        council(address(character), abi.encodeCall(character.setPrice, (0)));
        address carol = makeAddr("carol");
        vm.prank(carol);
        (uint256 id,) = character.mint(0);
        assertEq(character.ownerOf(id), carol);
    }

    function test_CharactersNeverEnterACharactersAccount() public {
        (, address aliceAccount) = mintAs(alice);
        (, address bobAccount) = mintAs(bob);

        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(CharacterToken.CantTransferToTBA.selector, bobAccount));
        character.transferFrom(alice, bobAccount, 1);
        vm.expectRevert(abi.encodeWithSelector(CharacterToken.CantTransferToTBA.selector, aliceAccount));
        character.safeTransferFrom(alice, aliceAccount, 1);
        // A plain address is fine: characters are tradable.
        character.safeTransferFrom(alice, bob, 1);
        vm.stopPrank();
        assertEq(character.ownerOf(1), bob);
        // The account goes with the character: same address, now Bob's.
        assertEq(character.accountOf(1), aliceAccount);
    }

    function test_NorAnyOtherAccountBoundToThisContract() public {
        mintAs(alice);
        // Another salt for a minted character, and the account of a character not minted yet.
        address salted =
            REGISTRY.createAccount(address(accountProxy), bytes32(uint256(1)), block.chainid, address(character), 1);
        address ahead = REGISTRY.createAccount(address(accountProxy), 0, block.chainid, address(character), 9);
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(CharacterToken.CantTransferToTBA.selector, salted));
        character.transferFrom(alice, salted, 1);
        vm.expectRevert(abi.encodeWithSelector(CharacterToken.CantTransferToTBA.selector, ahead));
        character.transferFrom(alice, ahead, 1);
        vm.stopPrank();
        // Initialized or not makes no difference.
        MockAccountProxy(salted).initialize(ACCOUNT_IMPL);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(CharacterToken.CantTransferToTBA.selector, salted));
        character.transferFrom(alice, salted, 1);
        // An account bound to some other token, or to this contract on another chain, is just a
        // contract that can hold a character.
        address foreign = REGISTRY.createAccount(address(accountProxy), 0, block.chainid, address(usdc), 1);
        address otherChain = REGISTRY.createAccount(address(accountProxy), 0, 1, address(character), 1);
        vm.prank(alice);
        character.transferFrom(alice, otherChain, 1);
        assertEq(character.ownerOf(1), otherChain);
        mintAs(alice);
        vm.prank(alice);
        character.transferFrom(alice, foreign, 2);
        assertEq(character.ownerOf(2), foreign);
    }

    function test_AnyoneRefreshesAMintedCharacter() public {
        mintAs(alice);
        vm.expectEmit(false, false, false, true, address(character));
        emit IERC4906.MetadataUpdate(1);
        vm.prank(bob);
        character.refreshMetadata(1);
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, 2));
        character.refreshMetadata(2);
    }

    function test_ACharactersAccountCannotMint() public {
        (, address account) = mintAs(alice);
        usdc.mint(account, PRICE);
        vm.startPrank(account);
        usdc.approve(address(character), PRICE);
        vm.expectRevert(abi.encodeWithSelector(CharacterToken.CantTransferToTBA.selector, account));
        character.mint(PRICE);
        vm.stopPrank();
    }

    function test_TokenURIComesFromTheRenderer() public {
        mintAs(alice);
        assertEq(character.tokenURI(1), "https://play.example.com/api/character/1");
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, 99));
        character.tokenURI(99);
    }

    function test_SwappingTheRendererRefreshesEveryToken() public {
        mintAs(alice);
        IRenderer next = new RendererV1("ipfs://next/");
        // The council's path is covered by test_SettersAreTheCouncils; this checks the events.
        vm.expectEmit(false, false, false, true, address(character));
        emit CharacterToken.RendererSet(address(next));
        vm.expectEmit(false, false, false, true, address(character));
        emit IERC4906.BatchMetadataUpdate(1, type(uint256).max);
        vm.prank(address(d.timelock));
        character.setRenderer(next);
        assertEq(character.tokenURI(1), "ipfs://next/1");
    }

    function test_SettersAreTheCouncils() public {
        bytes memory unauthorized = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, safe);
        vm.startPrank(safe);
        vm.expectRevert(unauthorized);
        character.setPrice(1);
        vm.expectRevert(unauthorized);
        character.setTreasury(safe);
        vm.expectRevert(unauthorized);
        character.setRenderer(d.renderer);
        vm.expectRevert(unauthorized);
        character.setDefaultRoyalty(safe, 1);
        vm.stopPrank();

        vm.startPrank(address(d.timelock));
        vm.expectEmit(address(character));
        emit CharacterToken.PriceSet(7e6);
        character.setPrice(7e6);
        vm.expectEmit(address(character));
        emit CharacterToken.TreasurySet(alice);
        character.setTreasury(alice);
        vm.stopPrank();
        assertEq(character.price(), 7e6);

        council(address(character), abi.encodeCall(character.setTreasury, (bob)));
        council(address(character), abi.encodeCall(character.setDefaultRoyalty, (bob, 250)));
        assertEq(character.treasury(), bob);
        (address receiver, uint256 amount) = character.royaltyInfo(1, 1e6);
        assertEq(receiver, bob);
        assertEq(amount, 25_000);
    }

    function test_ZeroTreasuryOrRendererRejected() public {
        vm.startPrank(address(d.timelock));
        vm.expectRevert(CharacterToken.ZeroAddress.selector);
        character.setTreasury(address(0));
        vm.expectRevert(CharacterToken.ZeroAddress.selector);
        character.setRenderer(IRenderer(address(0)));
        vm.stopPrank();
    }

    function test_DefaultRoyaltyIsFivePercentToTheCouncil() public view {
        (address receiver, uint256 amount) = character.royaltyInfo(1, 1e6);
        assertEq(receiver, safe);
        assertEq(amount, 50_000);
    }

    function test_SupportsInterfaces() public view {
        assertTrue(character.supportsInterface(0x01ffc9a7), "ERC-165");
        assertTrue(character.supportsInterface(0x80ac58cd), "ERC-721");
        assertTrue(character.supportsInterface(0x5b5e139f), "ERC-721 metadata");
        assertTrue(character.supportsInterface(0x2a55205a), "ERC-2981");
        assertTrue(character.supportsInterface(0x49064906), "ERC-4906");
        assertFalse(character.supportsInterface(0xdeadbeef));
    }

    function test_DeploymentWiring() public view {
        assertEq(d.directory.owner(), address(d.timelock));
        assertEq(address(d.anchor.directory()), address(d.directory));
        assertEq(d.timelock.getMinDelay(), 48 hours);
        assertTrue(d.timelock.hasRole(d.timelock.PROPOSER_ROLE(), safe));
        assertTrue(d.timelock.hasRole(d.timelock.CANCELLER_ROLE(), safe));
        assertTrue(d.timelock.hasRole(d.timelock.EXECUTOR_ROLE(), address(0)), "anyone executes");
        // The deployer keeps nothing, and only the timelock itself may change the timelock's roles.
        bytes32[4] memory roles = [
            d.timelock.DEFAULT_ADMIN_ROLE(),
            d.timelock.PROPOSER_ROLE(),
            d.timelock.CANCELLER_ROLE(),
            d.timelock.EXECUTOR_ROLE()
        ];
        for (uint256 i; i < roles.length; ++i) {
            assertFalse(d.timelock.hasRole(roles[i], address(deployer)), "deployer holds no role");
        }
        assertFalse(d.timelock.hasRole(roles[0], safe), "the Safe is not admin");
        assertFalse(d.timelock.hasRole(roles[0], address(0)), "nor is anyone");
        assertTrue(d.timelock.hasRole(roles[0], address(d.timelock)), "only the timelock itself");

        assertEq(d.directory.names().length, 5);
        assertEq(d.directory.get(Names.CHARACTER_TOKEN), address(character));
        assertEq(d.directory.get(Names.ANCHOR), address(d.anchor));
        assertEq(d.directory.get(Names.ANCHOR_POSTER), poster);
        assertEq(d.directory.get(Names.TIMELOCK), address(d.timelock));
        assertEq(d.directory.get(Names.COUNCIL), safe);
        deployer.checkDeployed(d, config());
    }

    /// The read-back notices a deployment that no longer matches its config.
    function test_CheckDeployedNoticesAChange() public {
        council(address(character), abi.encodeCall(character.setPrice, (PRICE + 1)));
        vm.expectRevert(bytes("price"));
        deployer.checkDeployed(d, config());
    }
}
