// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC4906} from "@openzeppelin/contracts/interfaces/IERC4906.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {OwnableUpgradeable} from "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import {ERC721Upgradeable} from "@openzeppelin/contracts-upgradeable/token/ERC721/ERC721Upgradeable.sol";
import {ERC2981Upgradeable} from "@openzeppelin/contracts-upgradeable/token/common/ERC2981Upgradeable.sol";

import {IAccountProxy} from "./interfaces/IAccountProxy.sol";
import {IERC6551Registry} from "./interfaces/IERC6551Registry.sol";
import {IRenderer} from "./interfaces/IRenderer.sol";

/// @title CharacterToken
/// @notice A Runic character: an ERC-721 the player's own wallet buys in USDC and can sell, with an
/// empty ERC-6551 account (Tokenbound v3) created in the same transaction. A UUPS proxy whose address
/// never moves, because every character's account address is derived from it; the owner is the
/// council's TimelockController, so every change waits out its notice.
contract CharacterToken is
    Initializable,
    UUPSUpgradeable,
    OwnableUpgradeable,
    ERC721Upgradeable,
    ERC2981Upgradeable,
    IERC4906
{
    using SafeERC20 for IERC20;

    /// @custom:oz-upgrades-unsafe-allow state-variable-immutable
    IERC6551Registry public immutable REGISTRY;
    /// @custom:oz-upgrades-unsafe-allow state-variable-immutable
    address public immutable ACCOUNT_PROXY;
    /// @custom:oz-upgrades-unsafe-allow state-variable-immutable
    address public immutable ACCOUNT_IMPLEMENTATION;
    /// @custom:oz-upgrades-unsafe-allow state-variable-immutable
    IERC20 public immutable USDC;

    /// @custom:storage-location erc7201:runic.storage.CharacterToken
    struct CharacterTokenStorage {
        /// The last id minted; ids start at 1.
        uint256 lastTokenId;
        /// USDC with 6 decimals.
        uint256 price;
        address treasury;
        IRenderer renderer;
        /// A character's account to its token id; 0 for any other address.
        mapping(address account => uint256 tokenId) tokenOfAccount;
    }

    // keccak256(abi.encode(uint256(keccak256("runic.storage.CharacterToken")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 private constant STORAGE_SLOT = 0xf352ad301f3e1095a978d3e0aef2b4a6504e03b12176980031dc55b1a76ef800;

    event CharacterMinted(uint256 indexed tokenId, address indexed owner, address indexed account, uint256 price);
    event PriceSet(uint256 price);
    event TreasurySet(address treasury);
    event RendererSet(address renderer);

    error PriceAboveMax(uint256 price, uint256 maxPrice);
    error CantTransferToTBA(address account);
    error ZeroAddress();

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor(IERC6551Registry registry, address accountProxy, address accountImplementation, IERC20 usdc) {
        REGISTRY = registry;
        ACCOUNT_PROXY = accountProxy;
        ACCOUNT_IMPLEMENTATION = accountImplementation;
        USDC = usdc;
        _disableInitializers();
    }

    function initialize(
        string calldata name_,
        string calldata symbol_,
        address owner_,
        address treasury_,
        uint256 price_,
        IRenderer renderer_,
        address royaltyReceiver,
        uint96 royaltyBps
    ) external initializer {
        __ERC721_init(name_, symbol_);
        __ERC2981_init();
        __Ownable_init(owner_);
        _setDefaultRoyalty(royaltyReceiver, royaltyBps);
        _setTreasury(treasury_);
        _setRenderer(renderer_);
        _store().price = price_;
        emit PriceSet(price_);
    }

    /// @notice Buys the next character for the caller: pulls `price()` USDC from the caller to the
    /// treasury (approve it first, or batch approve and mint), mints, then creates and initializes the
    /// character's account. `maxPrice` guards against a price change landing while this is in flight.
    function mint(uint256 maxPrice) external returns (uint256 tokenId, address account) {
        CharacterTokenStorage storage $ = _store();
        uint256 currentPrice = $.price;
        if (currentPrice > maxPrice) revert PriceAboveMax(currentPrice, maxPrice);
        USDC.safeTransferFrom(msg.sender, $.treasury, currentPrice);
        tokenId = ++$.lastTokenId;
        // Not _safeMint: the recipient signed this call, and no receiver hook means no reentrancy.
        _mint(msg.sender, tokenId);
        account = REGISTRY.createAccount(ACCOUNT_PROXY, bytes32(0), block.chainid, address(this), tokenId);
        // The registry and the proxy are open to anyone, so the account may already exist and be
        // initialized (to a Guardian-trusted implementation). That is still this character's account;
        // anything else that stops initialization stops the mint.
        try IAccountProxy(account).initialize(ACCOUNT_IMPLEMENTATION) {}
        catch (bytes memory reason) {
            if (reason.length != 4 || bytes4(reason) != IAccountProxy.AlreadyInitialized.selector) {
                assembly {
                    revert(add(reason, 32), mload(reason))
                }
            }
        }
        $.tokenOfAccount[account] = tokenId;
        emit CharacterMinted(tokenId, msg.sender, account, currentPrice);
    }

    /// @notice A character's account address, known before the character is minted.
    function accountOf(uint256 tokenId) public view returns (address) {
        return REGISTRY.account(ACCOUNT_PROXY, bytes32(0), block.chainid, address(this), tokenId);
    }

    /// @notice The character whose account `account` is; 0 when it is not a character's account.
    function tokenOfAccount(address account) external view returns (uint256) {
        return _store().tokenOfAccount[account];
    }

    function totalSupply() external view returns (uint256) {
        return _store().lastTokenId;
    }

    function price() external view returns (uint256) {
        return _store().price;
    }

    function treasury() external view returns (address) {
        return _store().treasury;
    }

    function renderer() external view returns (IRenderer) {
        return _store().renderer;
    }

    function setPrice(uint256 price_) external onlyOwner {
        _store().price = price_;
        emit PriceSet(price_);
    }

    function setTreasury(address treasury_) external onlyOwner {
        _setTreasury(treasury_);
    }

    /// @notice Swaps the renderer and tells marketplaces to refresh every token.
    function setRenderer(IRenderer renderer_) external onlyOwner {
        _setRenderer(renderer_);
        emit BatchMetadataUpdate(1, type(uint256).max);
    }

    function setDefaultRoyalty(address receiver, uint96 feeNumerator) external onlyOwner {
        _setDefaultRoyalty(receiver, feeNumerator);
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        return _store().renderer.tokenURI(tokenId);
    }

    function supportsInterface(bytes4 interfaceId)
        public
        view
        override(ERC721Upgradeable, ERC2981Upgradeable, IERC165)
        returns (bool)
    {
        // ERC-4906 fixes its id at 0x49064906; type(IERC4906).interfaceId is 0, as it adds no functions.
        return interfaceId == bytes4(0x49064906) || super.supportsInterface(interfaceId);
    }

    /// @notice Tells marketplaces to refetch `tokenId`'s metadata, such as after a ban. Open to anyone,
    /// as it only emits ERC-4906's event.
    function refreshMetadata(uint256 tokenId) external {
        _requireOwned(tokenId);
        emit MetadataUpdate(tokenId);
    }

    /// @dev Mints and transfers both land here, so a character never ends up held by a character's
    /// account. An account address not yet deployed (any salt or implementation) cannot be recognised.
    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        if (_isCharacterAccount(to)) revert CantTransferToTBA(to);
        return super._update(to, tokenId, auth);
    }

    /// @dev A minted character's account, or any deployed ERC-6551 account bound to this contract on
    /// this chain (another salt or implementation, or one created ahead of its mint). Reads the
    /// registry's footer (salt, chain id, token contract, token id after the 45-byte ERC-1167 proxy)
    /// rather than calling `token()`, which an uninitialized Tokenbound proxy answers with nothing.
    function _isCharacterAccount(address to) private view returns (bool) {
        if (_store().tokenOfAccount[to] != 0) return true;
        if (to.code.length != 173) return false;
        uint256 chainId;
        uint256 tokenContract;
        assembly ("memory-safe") {
            extcodecopy(to, 0, 0x4d, 0x40)
            chainId := mload(0)
            tokenContract := mload(0x20)
        }
        return chainId == block.chainid && tokenContract == uint256(uint160(address(this)));
    }

    /// @dev A final implementation overrides this to always revert, making the charter a stone.
    function _authorizeUpgrade(address) internal virtual override onlyOwner {}

    function _setTreasury(address treasury_) private {
        if (treasury_ == address(0)) revert ZeroAddress();
        _store().treasury = treasury_;
        emit TreasurySet(treasury_);
    }

    function _setRenderer(IRenderer renderer_) private {
        if (address(renderer_) == address(0)) revert ZeroAddress();
        _store().renderer = renderer_;
        emit RendererSet(address(renderer_));
    }

    function _store() private pure returns (CharacterTokenStorage storage $) {
        assembly {
            $.slot := STORAGE_SLOT
        }
    }
}
