import { ACCOUNT_NAME_MAX_CHARS } from "@runic/protocol/wire";
import {
    getDefaultServerAddress,
    getDefaultServerName,
    getDefaultServerSecure,
} from "../../config/clientEnv";
import { signInMethods, type SignInMethod } from "../../config/gameConfig";
import { isIosStandalonePwa } from "../../common/utils/DeviceUtil";
import {
    getClientPreference,
    setClientPreference,
    updateClientPreferences,
} from "../preferences/ClientPreferences";
import { LoginIndex } from "./GameState";
import type { CharacterChoice } from "../../network/serverConnection/login";

export const LOGIN_PROMPT = "Sign in to play.";
export const CREATE_PROMPT = "Choose a name and a password.";
/** A password's length in bytes, as the server takes it (kit-server auth.rs). */
const PASSWORD_MIN_BYTES = 8;
export const PASSWORD_MAX_BYTES = 128;
/** The form opens on the password where the game offers one. */
const FIRST_METHOD: SignInMethod = signInMethods.includes("password") ? "password" : "wallet";
/** The characters the server accepts in an account name after trimming and lowercasing (kit-server auth.rs). */
const ACCOUNT_NAME_PATTERN = /^[a-z0-9 _-]+$/;
export const REPLACED_MESSAGE = "You started playing somewhere else, so this tab stopped.";

const STORAGE_KEY_IOS_PWA_LOGIN_STATE = "osrs:iosPwaLoginState";
const IOS_PWA_LOGIN_STATE_VERSION = 2;

type PersistedIosPwaLoginState = {
    version: number;
    username: string;
    rememberUsername: boolean;
    isUsernameHidden: boolean;
};

function isLocalOnlyServerAddress(address: string): boolean {
    const normalized = address.trim().toLowerCase();
    return (
        normalized === "localhost" ||
        normalized.startsWith("localhost:") ||
        normalized === "127.0.0.1" ||
        normalized.startsWith("127.0.0.1:") ||
        normalized === "[::1]" ||
        normalized.startsWith("[::1]:") ||
        normalized === "::1"
    );
}

function isPageRunningLocally(): boolean {
    if (typeof window === "undefined") return false;
    const host = window.location.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

/**
 * Login state instance class.
 * Holds all mutable state for the login screen.
 */
export class LoginState {
    constructor() {
        this.loadPersistedSettings();
        this.loadPersistedLoginState();
    }

    /** Load settings that should persist between sessions */
    private loadPersistedSettings(): void {
        this.titleMusicDisabled = getClientPreference("titleMusicDisabled");
        const lastServer = getClientPreference("lastServer");
        if (!lastServer) return;

        // A saved "localhost" target is only valid when the page itself is local.
        // Otherwise remote clients (e.g. iPhone on xrsps.online) dial ws://localhost and fail.
        if (isLocalOnlyServerAddress(lastServer.address) && !isPageRunningLocally()) {
            updateClientPreferences({ lastServer: undefined });
            return;
        }

        this.serverName = lastServer.name;
        this.serverAddress = lastServer.address;
        this.serverSecure = lastServer.secure;
    }

    /** Save title music disabled setting to localStorage */
    saveTitleMusicSetting(): void {
        setClientPreference("titleMusicDisabled", this.titleMusicDisabled);
    }

    private supportsPersistedLoginState(): boolean {
        return (
            isIosStandalonePwa() &&
            typeof window !== "undefined" &&
            typeof window.localStorage !== "undefined"
        );
    }

    private loadPersistedLoginState(): void {
        if (!this.supportsPersistedLoginState()) {
            return;
        }

        try {
            const raw = window.localStorage.getItem(STORAGE_KEY_IOS_PWA_LOGIN_STATE);
            if (!raw) {
                return;
            }

            const parsed = JSON.parse(raw) as Partial<PersistedIosPwaLoginState>;
            if (parsed.version !== IOS_PWA_LOGIN_STATE_VERSION) {
                // Clear version 1 data, which included a plaintext password.
                window.localStorage.removeItem(STORAGE_KEY_IOS_PWA_LOGIN_STATE);
                return;
            }

            if (typeof parsed.rememberUsername === "boolean") {
                this.rememberUsername = parsed.rememberUsername;
            }
            if (typeof parsed.isUsernameHidden === "boolean") {
                this.isUsernameHidden = parsed.isUsernameHidden;
            }

            if (!this.rememberUsername) {
                this.username = "";
                return;
            }

            if (typeof parsed.username === "string") {
                this.username = parsed.username.slice(0, 320);
            }

            if (this.username.length > 0) {
                this.loginIndex = LoginIndex.LOGIN_FORM;
                this.currentLoginField = 0;
                this.setResponse("", LOGIN_PROMPT, "", "");
            }
        } catch {
            // localStorage unavailable or corrupted
        }
    }

    savePersistedLoginState(): void {
        if (!this.supportsPersistedLoginState()) {
            return;
        }

        try {
            const payload: PersistedIosPwaLoginState = {
                version: IOS_PWA_LOGIN_STATE_VERSION,
                username: this.rememberUsername ? this.username.slice(0, 320) : "",
                rememberUsername: this.rememberUsername,
                isUsernameHidden: this.isUsernameHidden,
            };
            window.localStorage.setItem(STORAGE_KEY_IOS_PWA_LOGIN_STATE, JSON.stringify(payload));
        } catch {
            // localStorage unavailable
        }
    }
    // ========== UI Dialog State ==========

    /** Current login screen index (which dialog to show) */
    loginIndex: LoginIndex = LoginIndex.WELCOME;

    // ========== Network Protocol State ==========

    /** Network handshake state (0-22, matches reference loginState) */
    networkState: number = 0;

    // ========== Credentials ==========

    /** The account name: typed with a password, or for a new wallet or guest account (`choosingName`). */
    username: string = "";

    /** The password typed into the form. Never stored; dropped when the login is sent. */
    password: string = "";

    /** The password form makes a new account ("New User") rather than signing in to one. */
    creating: boolean = false;

    /** How the form signs in: the password fields, or the wallet once the player picks it. */
    method: SignInMethod = FIRST_METHOD;

    /** The form shows the name and password fields; a guest login has neither. */
    get passwordForm(): boolean {
        return this.method === "password" && !this.guest;
    }

    /** The form has a field to type in. */
    get hasFields(): boolean {
        return this.passwordForm || this.choosingName;
    }

    /** The form offers the wallet beside the password fields. */
    get walletOffered(): boolean {
        return this.passwordForm && signInMethods.includes("wallet");
    }

    /** The server sent a newly signed-in account to the naming step. */
    choosingName: boolean = false;

    /** The server said this signed-in player holds no character. */
    needsCharacter: boolean = false;

    /** The server asked this player to choose between these characters. */
    characterChoices: CharacterChoice[] = [];

    /** The character chosen for the login in progress. */
    character: number | undefined = undefined;

    /** Why the server ended the last session, as shown on the login screen it returned to. */
    sessionEnded: string = "";
    /** The login in progress plays as this browser's guest rather than signing in. */
    guest: boolean = false;

    /** Authenticator OTP code */
    otp: string = "";

    /** Display name (for Jagex accounts) */
    displayName: string = "";

    // ========== Response Messages ==========

    /** Response line 0 (title/header) */
    response0: string = "";

    /** Response line 1 */
    response1: string = "";

    /** Response line 2 */
    response2: string = "";

    /** Response line 3 */
    response3: string = "";

    // ========== UI State ==========

    /** Current focused login field (0=username, 1=password) */
    currentLoginField: number = 0;

    /** Remember username checkbox state */
    rememberUsername: boolean = true;

    /** Remember username checkbox hover state */
    rememberUsernameHover: boolean = false;

    /** Hide username checkbox state */
    isUsernameHidden: boolean = false;

    /** Hide username checkbox hover state */
    hideUsernameHover: boolean = false;

    /** Trust this computer checkbox state (authenticator) */
    trustComputer: boolean = false;

    /** Trust checkbox hover state */
    trustComputerHover: boolean = false;

    /** Ban type (-1 = not banned) */
    banType: number = -1;

    /** Login field type (1=normal, 2=having trouble) */
    loginFieldType: number = 1;

    // ========== Date of Birth ==========

    /** DOB input fields (8 digits: DD/MM/YYYY) */
    dobFields: (string | null)[] = new Array(8).fill(null);

    dobFieldIndex: number = 0;

    /** DOB entry available (desktop only) */
    dobEntryAvailable: boolean = true;

    // ========== Server List ==========

    serverListOpen: boolean = false;

    /** Currently hovered server index (-1 = none) */
    hoveredServerIndex: number = -1;

    /** Current server address displayed on the button */
    serverAddress: string = getDefaultServerAddress();

    /** Current server name displayed on the button */
    serverName: string = getDefaultServerName();

    /** Whether the current server uses secure WebSocket */
    serverSecure: boolean = getDefaultServerSecure();

    /** Persist the last selected server to localStorage */
    saveLastServer(): void {
        setClientPreference("lastServer", {
            name: this.serverName,
            address: this.serverAddress,
            secure: this.serverSecure,
        });
    }

    // ========== World Select ==========

    /** World selection overlay open */
    worldSelectOpen: boolean = false;

    /** Hovered world ID (not index - survives re-sorting) */
    hoveredWorldId: number = -1;

    worldSelectPage: number = 0;

    worldSelectPagesCount: number = 1;

    /** Selected world ID */
    worldId: number = 1;

    worldRequestLoading: boolean = false;

    // ========== Mobile World Select ==========

    /** Scroll offset for mobile world select list view (in pixels) */
    mobileWorldSelectScrollOffset: number = 0;

    /** Touch scroll velocity for momentum scrolling */
    mobileWorldSelectScrollVelocity: number = 0;

    /** Filter text for mobile world search */
    mobileWorldSelectFilter: string = "";

    virtualKeyboardVisible: boolean = false;

    // ========== Client Flags ==========

    /** Client language (0=EN) - world select only shows for English */
    clientLanguage: number = 0;

    /** Whether client is on mobile (affects DOB screen) */
    onMobile: boolean = false;

    titleMusicDisabled: boolean = false;

    // ========== Loading State ==========

    /** Loading progress percentage (0-100) */
    loadingPercent: number = 10;

    /** Loading status text */
    loadingText: string = "";

    // ========== Download State ==========

    /** Download progress current bytes */
    downloadCurrent: number = 0;

    /** Download progress total bytes */
    downloadTotal: number = 0;

    /** Download progress label (optional custom text) */
    downloadLabel: string = "";

    /**
     * Reset all login state to defaults.
     */
    reset(): void {
        this.character = undefined;
        this.loginIndex = LoginIndex.WELCOME;
        this.networkState = 0;
        this.username = "";
        this.password = "";
        this.creating = false;
        this.method = FIRST_METHOD;
        this.choosingName = false;
        this.needsCharacter = false;
        this.characterChoices = [];
        this.otp = "";
        this.displayName = "";
        this.response0 = "";
        this.response1 = "";
        this.response2 = "";
        this.response3 = "";
        this.currentLoginField = 0;
        this.serverListOpen = false;
        this.hoveredServerIndex = -1;
        this.worldSelectOpen = false;
        this.hoveredWorldId = -1;
        this.worldSelectPage = 0;
        this.banType = -1;
        this.dobFields = new Array(8).fill(null);
        this.dobFieldIndex = 0;
        this.trustComputer = false;
        this.trustComputerHover = false;
        this.loadingPercent = 10;
        this.loadingText = "";
        // Download state
        this.downloadCurrent = 0;
        this.downloadTotal = 0;
        this.downloadLabel = "";
        // Mobile state
        this.mobileWorldSelectScrollOffset = 0;
        this.mobileWorldSelectScrollVelocity = 0;
        this.mobileWorldSelectFilter = "";
        this.virtualKeyboardVisible = false;
        this.loadPersistedLoginState();
    }

    /**
     * Set response messages for display.
     */
    setResponse(r0: string, r1: string, r2: string, r3: string): void {
        this.response0 = r0;
        this.response1 = r1;
        this.response2 = r2;
        this.response3 = r3;
    }

    /**
     * Prompt for credentials - switch to login form.
     */
    promptCredentials(preserveUsername: boolean = true): void {
        this.loginIndex = LoginIndex.LOGIN_FORM;
        if (!preserveUsername) {
            this.username = "";
        }
        this.password = "";
        this.method = FIRST_METHOD;
        this.choosingName = false;
        this.needsCharacter = false;
        this.characterChoices = [];
        // With the name already there, the password is what is left to type.
        this.currentLoginField = this.passwordForm && this.username ? 1 : 0;
        this.setResponse("", LOGIN_PROMPT, "", "");
    }

    /** Ask a signed-in player holding several characters which one this login is for. */
    promptCharacter(message: string, choices: CharacterChoice[]): void {
        this.loginIndex = LoginIndex.LOGIN_FORM;
        this.characterChoices = choices;
        this.character = undefined;
        this.setResponse("", message, "", "");
    }

    /** Offer a signed-in player with no character the purchase. */
    promptPurchase(message: string): void {
        this.loginIndex = LoginIndex.LOGIN_FORM;
        this.needsCharacter = true;
        this.setResponse("", message, "", "");
    }

    /** Ask a new account for its name; `message` is the server's reason. */
    promptName(message: string): void {
        this.loginIndex = LoginIndex.LOGIN_FORM;
        this.choosingName = true;
        this.needsCharacter = false;
        this.characterChoices = [];
        this.currentLoginField = 0;
        this.setResponse("", message, "", "");
    }

    getMaskedOtp(): string {
        return "*".repeat(this.otp.length);
    }

    /**
     * Check if credentials are valid for login attempt.
     */
    canAttemptLogin(): boolean {
        return this.getCredentialValidationMessage() === undefined;
    }

    /** Get the client-side validation error for what the form's fields hold. */
    getCredentialValidationMessage(): string | undefined {
        if (!this.hasFields) {
            return undefined;
        }
        const accountName = this.username.trim().toLowerCase();
        if (
            accountName.length === 0 ||
            accountName.length > ACCOUNT_NAME_MAX_CHARS ||
            !ACCOUNT_NAME_PATTERN.test(accountName)
        ) {
            return `Name must be 1-${ACCOUNT_NAME_MAX_CHARS} characters using letters, numbers, spaces, _ or -.`;
        }
        if (!this.passwordForm) {
            return undefined;
        }
        const bytes = new TextEncoder().encode(this.password).length;
        if (bytes === 0) {
            return "Enter your password.";
        }
        if (this.creating && (bytes < PASSWORD_MIN_BYTES || bytes > PASSWORD_MAX_BYTES)) {
            return `Password must be ${PASSWORD_MIN_BYTES}-${PASSWORD_MAX_BYTES} characters.`;
        }
        return undefined;
    }

    /** Show the current credential validation error on the login form. */
    showCredentialValidationError(): void {
        const message = this.getCredentialValidationMessage();
        if (message) {
            this.setResponse("", message, "", "");
        }
    }
}
