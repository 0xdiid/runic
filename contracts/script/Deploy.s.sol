// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ERC1967Utils} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Utils.sol";

import {Anchor} from "../src/Anchor.sol";
import {CharacterToken} from "../src/CharacterToken.sol";
import {Directory} from "../src/Directory.sol";
import {Names} from "../src/Names.sol";
import {RendererV1} from "../src/RendererV1.sol";
import {IERC6551Registry} from "../src/interfaces/IERC6551Registry.sol";

/// @notice Deploys the day-0 set: the council's timelock, Directory, RendererV1, CharacterToken (proxy
/// and implementation) and Anchor, wires the Directory, and hands it to the timelock. The Safe is made
/// in the Safe app first and passed in. Env vars: contracts/.env.example.
contract Deploy is Script {
    /// Canonical on Base and Base Sepolia.
    address public constant ERC6551_REGISTRY = 0x000000006551c19487814612e58FE06813775758;
    address public constant TOKENBOUND_ACCOUNT_PROXY = 0x55266d75D1a14E4572138116aF39863Ed6596E7F;
    address public constant TOKENBOUND_ACCOUNT_IMPL = 0x41C8f39463A868d3A88af00cd0fe7102F30E44eC;
    address public constant BASE_USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address public constant BASE_SEPOLIA_USDC = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;
    uint256 public constant BASE = 8453;
    uint256 public constant BASE_SEPOLIA = 84532;
    uint256 public constant LOCAL = 31337;
    uint256 public constant MIN_BASE_DELAY = 48 hours;
    uint256 public constant MIN_BASE_PRICE = 1e6;

    struct Config {
        address safe;
        uint256 timelockDelay;
        address usdc;
        address registry;
        address accountProxy;
        address accountImplementation;
        address treasury;
        uint256 price;
        address royaltyReceiver;
        uint96 royaltyBps;
        string rendererBaseURI;
        address anchorPoster;
        string name;
        string symbol;
    }

    struct Deployment {
        TimelockController timelock;
        Directory directory;
        RendererV1 renderer;
        CharacterToken implementation;
        CharacterToken character;
        Anchor anchor;
    }

    function run() external returns (Deployment memory d) {
        Config memory c = config();
        check(c);
        vm.startBroadcast();
        // The second value is the address --sender/--account broadcasts from.
        (, address broadcaster,) = vm.readCallers();
        d = _deploy(c, broadcaster);
        vm.stopBroadcast();
        _record(d, c, broadcaster);
    }

    /// @notice Reads a deployment back from chain against the env config:
    /// `forge script script/Deploy.s.sol --sig "verify()" --rpc-url <chain>`.
    function verify() external view {
        string memory json = vm.readFile(_recordPath());
        Deployment memory d;
        d.timelock = TimelockController(payable(vm.parseJsonAddress(json, ".timelock")));
        d.directory = Directory(vm.parseJsonAddress(json, ".directory"));
        d.renderer = RendererV1(vm.parseJsonAddress(json, ".renderer"));
        d.implementation = CharacterToken(vm.parseJsonAddress(json, ".characterTokenImplementation"));
        d.character = CharacterToken(vm.parseJsonAddress(json, ".characterToken"));
        d.anchor = Anchor(vm.parseJsonAddress(json, ".anchor"));
        checkDeployed(d, config());
        console.log("deployment matches the config");
    }

    /// @notice Every role, owner, pointer and setting the deploy leaves, read from the contracts.
    function checkDeployed(Deployment memory d, Config memory c) public view {
        TimelockController t = d.timelock;
        require(t.getMinDelay() == c.timelockDelay, "timelock delay");
        require(t.hasRole(t.PROPOSER_ROLE(), c.safe), "council proposes");
        require(t.hasRole(t.CANCELLER_ROLE(), c.safe), "council cancels");
        require(t.hasRole(t.EXECUTOR_ROLE(), address(0)), "anyone executes");
        require(!t.hasRole(t.DEFAULT_ADMIN_ROLE(), c.safe), "council is not admin");
        require(d.character.owner() == address(t), "character owner");
        require(d.directory.owner() == address(t), "directory owner");
        bytes32 impl = vm.load(address(d.character), ERC1967Utils.IMPLEMENTATION_SLOT);
        require(address(uint160(uint256(impl))) == address(d.implementation), "character implementation");
        require(address(d.character.USDC()) == c.usdc, "character USDC");
        require(address(d.character.REGISTRY()) == c.registry, "character registry");
        require(d.character.ACCOUNT_PROXY() == c.accountProxy, "character account proxy");
        require(d.character.ACCOUNT_IMPLEMENTATION() == c.accountImplementation, "character account implementation");
        require(d.character.price() == c.price, "price");
        require(d.character.treasury() == c.treasury, "treasury");
        require(address(d.character.renderer()) == address(d.renderer), "renderer");
        require(keccak256(bytes(d.renderer.baseURI())) == keccak256(bytes(c.rendererBaseURI)), "renderer URI");
        (address receiver, uint256 royalty) = d.character.royaltyInfo(1, 10_000);
        require(receiver == c.royaltyReceiver && royalty == c.royaltyBps, "royalty");
        require(address(d.anchor.directory()) == address(d.directory), "anchor directory");
        require(d.directory.names().length == 5, "directory names");
        require(d.directory.get(Names.CHARACTER_TOKEN) == address(d.character), "directory characterToken");
        require(d.directory.get(Names.ANCHOR) == address(d.anchor), "directory anchor");
        require(d.directory.get(Names.ANCHOR_POSTER) == c.anchorPoster, "directory anchorPoster");
        require(d.directory.get(Names.TIMELOCK) == address(t), "directory timelock");
        require(d.directory.get(Names.COUNCIL) == c.safe, "directory council");
    }

    /// @notice The deployment with this contract as deployer; for tests.
    function deployFor(Config memory c) external returns (Deployment memory) {
        return _deploy(c, address(this));
    }

    function config() public view returns (Config memory c) {
        c.safe = vm.envAddress("SAFE_ADDRESS");
        c.timelockDelay = vm.envOr("TIMELOCK_DELAY", uint256(48 hours));
        c.usdc = vm.envAddress("USDC_ADDRESS");
        c.registry = vm.envOr("ERC6551_REGISTRY", ERC6551_REGISTRY);
        c.accountProxy = vm.envOr("TOKENBOUND_ACCOUNT_PROXY", TOKENBOUND_ACCOUNT_PROXY);
        c.accountImplementation = vm.envOr("TOKENBOUND_ACCOUNT_IMPL", TOKENBOUND_ACCOUNT_IMPL);
        c.treasury = vm.envOr("TREASURY_ADDRESS", c.safe);
        c.price = vm.envUint("MINT_PRICE_USDC");
        c.royaltyReceiver = vm.envOr("ROYALTY_RECEIVER", c.safe);
        c.royaltyBps = uint96(vm.envOr("ROYALTY_BPS", uint256(500)));
        c.rendererBaseURI = vm.envString("RENDERER_BASE_URI");
        c.anchorPoster = vm.envAddress("ANCHOR_POSTER_ADDRESS");
        c.name = vm.envString("CHARACTER_NAME");
        c.symbol = vm.envString("CHARACTER_SYMBOL");
    }

    /// @notice Refuses settings that are wrong for this chain, such as a testnet .env pointed at Base:
    /// a council with no code there could never propose anything once characters are minted.
    function check(Config memory c) public view {
        bool base = block.chainid == BASE;
        bool known = base || block.chainid == BASE_SEPOLIA;
        require(known || block.chainid == LOCAL, "not Base, Base Sepolia or a local chain");
        require(c.safe.code.length > 0, "SAFE_ADDRESS has no code on this chain");
        require(c.usdc.code.length > 0, "USDC_ADDRESS has no code on this chain");
        require(c.registry.code.length > 0, "ERC6551_REGISTRY has no code on this chain");
        require(c.accountProxy.code.length > 0, "TOKENBOUND_ACCOUNT_PROXY has no code on this chain");
        require(c.accountImplementation.code.length > 0, "TOKENBOUND_ACCOUNT_IMPL has no code on this chain");
        require(c.anchorPoster != address(0), "ANCHOR_POSTER_ADDRESS is not set");
        bytes memory uri = bytes(c.rendererBaseURI);
        require(uri.length > 0 && uri[uri.length - 1] == "/", "RENDERER_BASE_URI must end in /");
        if (known) {
            require(c.usdc == (base ? BASE_USDC : BASE_SEPOLIA_USDC), "USDC_ADDRESS is not this chain's USDC");
            require(c.registry == ERC6551_REGISTRY, "ERC6551_REGISTRY is not canonical");
            require(c.accountProxy == TOKENBOUND_ACCOUNT_PROXY, "TOKENBOUND_ACCOUNT_PROXY is not canonical");
            require(c.accountImplementation == TOKENBOUND_ACCOUNT_IMPL, "TOKENBOUND_ACCOUNT_IMPL is not canonical");
        }
        if (base) {
            // Stated twice on purpose: BASE_COUNCIL is the council the operator expects on Base.
            require(c.safe == vm.envAddress("BASE_COUNCIL"), "SAFE_ADDRESS is not the Base council");
            require(c.timelockDelay >= MIN_BASE_DELAY, "TIMELOCK_DELAY is under 48 hours");
            require(c.price >= MIN_BASE_PRICE, "MINT_PRICE_USDC is under 1 USDC (it has 6 decimals)");
            require(c.treasury.code.length > 0, "TREASURY_ADDRESS has no code on this chain");
            require(c.royaltyReceiver.code.length > 0, "ROYALTY_RECEIVER has no code on this chain");
            require(!vm.contains(c.rendererBaseURI, "example."), "RENDERER_BASE_URI is the example");
        }
    }

    /// @dev `deployer` owns the Directory only while this fills it, then hands it to the timelock.
    function _deploy(Config memory c, address deployer) internal returns (Deployment memory d) {
        address[] memory council = new address[](1);
        council[0] = c.safe;
        // The executor role granted to address(0) is open: anyone may execute a proposal once its
        // notice has passed. Only the Safe proposes or cancels, and no one is admin.
        address[] memory openExecutors = new address[](1);
        d.timelock = new TimelockController(c.timelockDelay, council, openExecutors, address(0));
        d.directory = new Directory(deployer);
        d.renderer = new RendererV1(c.rendererBaseURI);
        d.implementation =
            new CharacterToken(IERC6551Registry(c.registry), c.accountProxy, c.accountImplementation, IERC20(c.usdc));
        bytes memory init = abi.encodeCall(
            CharacterToken.initialize,
            (c.name, c.symbol, address(d.timelock), c.treasury, c.price, d.renderer, c.royaltyReceiver, c.royaltyBps)
        );
        d.character = CharacterToken(address(new ERC1967Proxy(address(d.implementation), init)));
        d.anchor = new Anchor(d.directory);

        d.directory.set(Names.CHARACTER_TOKEN, address(d.character));
        d.directory.set(Names.ANCHOR, address(d.anchor));
        d.directory.set(Names.ANCHOR_POSTER, c.anchorPoster);
        d.directory.set(Names.TIMELOCK, address(d.timelock));
        d.directory.set(Names.COUNCIL, c.safe);
        d.directory.transferOwnership(address(d.timelock));

        checkDeployed(d, c);
    }

    /// @dev Prints always, but writes the record only when broadcasting, so a dry run cannot replace
    /// it with simulated addresses. The prices and settings are as deployed; read live ones from chain.
    /// @dev `<DEPLOYMENTS_DIR>/<chain id>.json`; the directory defaults to `deployments`.
    function _recordPath() internal view returns (string memory) {
        return
            string.concat(vm.envOr("DEPLOYMENTS_DIR", string("deployments")), "/", vm.toString(block.chainid), ".json");
    }

    function _record(Deployment memory d, Config memory c, address deployer) internal {
        string memory k = "deployment";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeUint(k, "block", block.number);
        vm.serializeAddress(k, "deployer", deployer);
        vm.serializeAddress(k, "safe", c.safe);
        vm.serializeAddress(k, "timelock", address(d.timelock));
        vm.serializeUint(k, "timelockDelay", c.timelockDelay);
        vm.serializeAddress(k, "directory", address(d.directory));
        vm.serializeAddress(k, "renderer", address(d.renderer));
        vm.serializeString(k, "rendererBaseURI", c.rendererBaseURI);
        vm.serializeAddress(k, "characterTokenImplementation", address(d.implementation));
        vm.serializeAddress(k, "anchor", address(d.anchor));
        vm.serializeAddress(k, "anchorPoster", c.anchorPoster);
        vm.serializeAddress(k, "usdc", c.usdc);
        vm.serializeAddress(k, "treasury", c.treasury);
        vm.serializeAddress(k, "royaltyReceiver", c.royaltyReceiver);
        vm.serializeUint(k, "royaltyBps", c.royaltyBps);
        vm.serializeUint(k, "price", c.price);
        string memory json = vm.serializeAddress(k, "characterToken", address(d.character));
        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume)) {
            vm.writeJson(json, _recordPath());
        } else {
            console.log("dry run: %s left as it was", _recordPath());
        }

        // deploy/kit-server.env and deploy/runic.env.
        console.log("RUNIC_CHAIN_ID=%s", block.chainid);
        console.log("RUNIC_ANCHOR=%s", address(d.anchor));
        console.log("RUNIC_ANCHOR_FROM_BLOCK=%s", block.number);
        console.log("RUNIC_CHARACTER_TOKEN=%s", address(d.character));
        console.log("RUNIC_CHARACTER_FROM_BLOCK=%s", block.number);
    }
}
