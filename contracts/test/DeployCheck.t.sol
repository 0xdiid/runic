// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {Deploy} from "../script/Deploy.s.sol";

/// @notice The settings `Deploy.check` refuses, on each kind of chain.
contract DeployCheckTest is Test {
    Deploy deployer;
    address safe;
    address poster = makeAddr("poster");

    function setUp() public {
        deployer = new Deploy();
        safe = makeAddr("base council");
        vm.setEnv("BASE_COUNCIL", vm.toString(safe));
        vm.etch(safe, hex"00");
        vm.etch(deployer.BASE_USDC(), hex"00");
        vm.etch(deployer.BASE_SEPOLIA_USDC(), hex"00");
        vm.etch(deployer.ERC6551_REGISTRY(), hex"00");
        vm.etch(deployer.TOKENBOUND_ACCOUNT_PROXY(), hex"00");
        vm.etch(deployer.TOKENBOUND_ACCOUNT_IMPL(), hex"00");
        vm.chainId(deployer.BASE());
    }

    function good() internal view returns (Deploy.Config memory) {
        return Deploy.Config({
            safe: safe,
            timelockDelay: 48 hours,
            usdc: deployer.BASE_USDC(),
            registry: deployer.ERC6551_REGISTRY(),
            accountProxy: deployer.TOKENBOUND_ACCOUNT_PROXY(),
            accountImplementation: deployer.TOKENBOUND_ACCOUNT_IMPL(),
            treasury: safe,
            price: 5e6,
            royaltyReceiver: safe,
            royaltyBps: 500,
            rendererBaseURI: "https://play.runic.test/api/character/",
            anchorPoster: poster,
            name: "Runic Character",
            symbol: "RUNIC"
        });
    }

    function refuses(Deploy.Config memory c, string memory reason) internal {
        vm.expectRevert(bytes(reason));
        deployer.check(c);
    }

    function test_AcceptsARealBaseConfig() public view {
        deployer.check(good());
    }

    function test_RefusesAnotherChain() public {
        vm.chainId(1);
        refuses(good(), "not Base, Base Sepolia or a local chain");
    }

    function test_RefusesAddressesWithNoCode() public {
        Deploy.Config memory c = good();
        c.safe = makeAddr("testnet safe");
        refuses(c, "SAFE_ADDRESS has no code on this chain");
        c = good();
        c.treasury = makeAddr("testnet treasury");
        refuses(c, "TREASURY_ADDRESS has no code on this chain");
        c = good();
        c.royaltyReceiver = makeAddr("testnet receiver");
        refuses(c, "ROYALTY_RECEIVER has no code on this chain");
    }

    function test_RefusesAnotherCouncilOnlyOnBase() public {
        address other = makeAddr("other council");
        vm.etch(other, hex"00");
        Deploy.Config memory c = good();
        c.safe = other;
        refuses(c, "SAFE_ADDRESS is not the Base council");
        c.usdc = deployer.BASE_SEPOLIA_USDC();
        vm.chainId(deployer.BASE_SEPOLIA());
        deployer.check(c);
    }

    function test_RefusesAnotherChainsUsdc() public {
        Deploy.Config memory c = good();
        c.usdc = deployer.BASE_SEPOLIA_USDC();
        refuses(c, "USDC_ADDRESS is not this chain's USDC");
        vm.chainId(deployer.BASE_SEPOLIA());
        refuses(good(), "USDC_ADDRESS is not this chain's USDC");
    }

    function test_RefusesTokenboundLookalikes() public {
        address fake = makeAddr("fake");
        vm.etch(fake, hex"00");
        Deploy.Config memory c = good();
        c.registry = fake;
        refuses(c, "ERC6551_REGISTRY is not canonical");
        c = good();
        c.accountProxy = fake;
        refuses(c, "TOKENBOUND_ACCOUNT_PROXY is not canonical");
        c = good();
        c.accountImplementation = fake;
        refuses(c, "TOKENBOUND_ACCOUNT_IMPL is not canonical");
    }

    function test_RefusesAShortDelayOnlyOnBase() public {
        Deploy.Config memory c = good();
        c.timelockDelay = 48 hours - 1;
        refuses(c, "TIMELOCK_DELAY is under 48 hours");
        c.usdc = deployer.BASE_SEPOLIA_USDC();
        vm.chainId(deployer.BASE_SEPOLIA());
        deployer.check(c);
    }

    function test_RefusesABadRendererUri() public {
        Deploy.Config memory c = good();
        c.rendererBaseURI = "https://play.runic.test/api/character";
        refuses(c, "RENDERER_BASE_URI must end in /");
        c.rendererBaseURI = "https://play.example.com/api/character/";
        refuses(c, "RENDERER_BASE_URI is the example");
    }

    function test_RefusesAPriceInWholeUsdcOnlyOnBase() public {
        Deploy.Config memory c = good();
        c.price = 5;
        refuses(c, "MINT_PRICE_USDC is under 1 USDC (it has 6 decimals)");
        c.price = 1e6;
        deployer.check(c);
        c.price = 0;
        c.usdc = deployer.BASE_SEPOLIA_USDC();
        vm.chainId(deployer.BASE_SEPOLIA());
        deployer.check(c);
    }

    function test_RefusesTokenboundAndUsdcWithNoCode() public {
        vm.chainId(deployer.LOCAL());
        address empty = makeAddr("empty");
        Deploy.Config memory c = good();
        c.usdc = empty;
        refuses(c, "USDC_ADDRESS has no code on this chain");
        c = good();
        c.registry = empty;
        refuses(c, "ERC6551_REGISTRY has no code on this chain");
        c = good();
        c.accountProxy = empty;
        refuses(c, "TOKENBOUND_ACCOUNT_PROXY has no code on this chain");
        c = good();
        c.accountImplementation = empty;
        refuses(c, "TOKENBOUND_ACCOUNT_IMPL has no code on this chain");
    }

    function test_RefusesTokenboundLookalikesOnBaseSepolia() public {
        vm.chainId(deployer.BASE_SEPOLIA());
        address fake = makeAddr("fake");
        vm.etch(fake, hex"00");
        Deploy.Config memory c = good();
        c.usdc = deployer.BASE_SEPOLIA_USDC();
        c.registry = fake;
        refuses(c, "ERC6551_REGISTRY is not canonical");
        c.registry = deployer.ERC6551_REGISTRY();
        c.accountProxy = fake;
        refuses(c, "TOKENBOUND_ACCOUNT_PROXY is not canonical");
    }

    function test_RefusesAnEmptyRendererUri() public {
        Deploy.Config memory c = good();
        c.rendererBaseURI = "";
        refuses(c, "RENDERER_BASE_URI must end in /");
    }

    /// `run` checks the env config before deploying anything.
    function test_RunChecksFirst() public {
        vm.chainId(deployer.LOCAL());
        vm.setEnv("SAFE_ADDRESS", vm.toString(safe));
        vm.setEnv("USDC_ADDRESS", vm.toString(deployer.BASE_USDC()));
        vm.setEnv("MINT_PRICE_USDC", "5000000");
        vm.setEnv("RENDERER_BASE_URI", "https://play.runic.test/api/character");
        vm.setEnv("CHARACTER_NAME", "Runic Character");
        vm.setEnv("CHARACTER_SYMBOL", "RUNIC");
        vm.setEnv("ANCHOR_POSTER_ADDRESS", vm.toString(poster));
        vm.expectRevert(bytes("RENDERER_BASE_URI must end in /"));
        deployer.run();
    }

    function test_RefusesAnUnsetPoster() public {
        Deploy.Config memory c = good();
        c.anchorPoster = address(0);
        refuses(c, "ANCHOR_POSTER_ADDRESS is not set");
    }

    function test_AllowsMocksOnALocalChain() public {
        vm.chainId(deployer.LOCAL());
        address mock = makeAddr("mock");
        vm.etch(mock, hex"00");
        Deploy.Config memory c = good();
        c.usdc = mock;
        c.accountProxy = mock;
        deployer.check(c);
    }
}
