// The cache ids, sizes and tables the client core reads. The game's client module supplies them
// (`@runic/game-client/data`); game.json `client.ids` overrides any id by name. An id no one
// supplies is -1 (a size 0, a list empty).
import { clientData as moduleData } from "@runic/game-client/data";
import { gameConfig } from "../../config/gameConfig";
import type { ClientGameData } from "../../game/modules/ClientModule";

/** The modules' data with game.json `client.login` over it; a game with no world list has one world. */
export function withGameLogin(data: ClientGameData, game = gameConfig): ClientGameData {
    const login = { ...data.login, ...game.client.login };
    const world = { id: login.defaultWorld ?? 1, population: 0, location: 0, activity: game.title, properties: 0 };
    return { ...data, login: { ...login, worlds: login.worlds ?? [world] } };
}

export const clientData = withGameLogin(moduleData);

const table: Partial<Record<string, unknown>> = { ...clientData.ids, ...gameConfig.client.ids };

function id(name: string, fallback = -1): number {
    const v = table[name];
    return typeof v === "number" ? v : fallback;
}

function list(name: string): readonly number[] {
    const v = table[name];
    return Array.isArray(v) ? (v as number[]) : [];
}

export const INVENTORY_GROUP = id("INVENTORY_GROUP");
export const SPELLBOOK_GROUP = id("SPELLBOOK_GROUP");
/** Every spellbook interface (standard, ancient, lunar, arceuus in OSRS). */
export const SPELLBOOK_GROUPS: ReadonlySet<number> = new Set(list("SPELLBOOK_GROUPS"));
export const TRADE_CONFIRM_GROUP = id("TRADE_CONFIRM_GROUP");
export const TRADE_MAIN_GROUP = id("TRADE_MAIN_GROUP");
export const TRADE_INVENTORY_GROUP = id("TRADE_INVENTORY_GROUP");
export const BANK_GROUP = id("BANK_GROUP");
/** The notification popup, mounted into the root's notifications child (client_layout). */
export const NOTIFICATION_GROUP = id("NOTIFICATION_GROUP");

export const EQUIPMENT_SLOTS = id("EQUIPMENT_SLOTS", 0);
export const INVENTORY_SLOTS = id("INVENTORY_SLOTS", 0);
export const BANK_SLOTS = id("BANK_SLOTS", 0);
export const SHOP_SLOTS = id("SHOP_SLOTS", 0);
export const DEATH_RECOVERY_SLOTS = id("DEATH_RECOVERY_SLOTS", 0);

/** The currency item; its ground label shows no price. */
export const ITEM_COINS = id("ITEM_COINS");

export const INV_INVENTORY = id("INV_INVENTORY");
export const INV_WORN = id("INV_WORN");
export const INV_BANK = id("INV_BANK");
export const INV_TRADE = id("INV_TRADE");
export const INV_SHOP = id("INV_SHOP");
/** Cached shop containers that read the same currently open catalogue. */
export const INV_SHOP_ALIASES = list("INV_SHOP_ALIASES");
export const INV_COLLECTION = id("INV_COLLECTION");
export const INV_DEATH_RECOVERY = list("INV_DEATH_RECOVERY");
/** The worn inventory slot for each appearance equip slot, -1 for none. */
export const WORN_DISPLAY_SLOTS = list("WORN_DISPLAY_SLOTS");

export const FONT_PLAIN_11 = id("FONT_PLAIN_11");
export const FONT_PLAIN_12 = id("FONT_PLAIN_12");
export const FONT_BOLD_12 = id("FONT_BOLD_12");
export const FONT_VERDANA_11 = id("FONT_VERDANA_11");
export const FONT_VERDANA_13 = id("FONT_VERDANA_13");
export const FONT_VERDANA_15 = id("FONT_VERDANA_15");

/** The hitsplat def whose font and sprites stand in for a splat whose def has none. */
export const HITSPLAT_DEFAULT = id("HITSPLAT_DEFAULT");
/** Sprites for a splat with no sprites anywhere: damage above 0, else block. */
export const HITSPLAT_SPRITE_DAMAGE = id("HITSPLAT_SPRITE_DAMAGE");
export const HITSPLAT_SPRITE_BLOCK = id("HITSPLAT_SPRITE_BLOCK");

/** The chat type of a trade request line; clicking one answers it. */
export const CHAT_TRADE_REQUEST = id("CHAT_TRADE_REQUEST");

export const CHAT_INPUT_VARC = id("CHAT_INPUT_VARC");
/** Non-zero while a chatbox input dialog is open. */
export const VARC_CHAT_INPUT_MODE = id("VARC_CHAT_INPUT_MODE");
export const VARC_TOPLEVEL_TABS = id("VARC_TOPLEVEL_TABS");
export const VARC_SELECTED_TAB = id("VARC_SELECTED_TAB");
export const DEFAULT_SELECTED_TAB = id("DEFAULT_SELECTED_TAB", 0);

export const VARP_OPTION_RUN = id("VARP_OPTION_RUN");
export const VARP_ATTACK_STYLE = id("VARP_ATTACK_STYLE");
export const VARP_SPECIAL_ATTACK = id("VARP_SPECIAL_ATTACK");
export const VARP_SPECIAL_ENERGY = id("VARP_SPECIAL_ENERGY");
export const VARP_MUSIC_VOLUME = id("VARP_MUSIC_VOLUME");
export const VARP_SOUND_EFFECTS_VOLUME = id("VARP_SOUND_EFFECTS_VOLUME");
export const VARP_AREA_SOUNDS_VOLUME = id("VARP_AREA_SOUNDS_VOLUME");
export const VARP_MASTER_VOLUME = id("VARP_MASTER_VOLUME");
export const VARP_OPTION_ATTACK_PRIORITY_PLAYER = id("VARP_OPTION_ATTACK_PRIORITY_PLAYER");
export const VARP_OPTION_ATTACK_PRIORITY_NPC = id("VARP_OPTION_ATTACK_PRIORITY_NPC");
export const VARP_FOLLOWER_INDEX = id("VARP_FOLLOWER_INDEX");
export const VARP_COMBAT_TARGET_PLAYER_INDEX = id("VARP_COMBAT_TARGET_PLAYER_INDEX");
export const VARBIT_STAMINA_ACTIVE = id("VARBIT_STAMINA_ACTIVE");
export const VARBIT_ROOF_REMOVAL = id("VARBIT_ROOF_REMOVAL");
export const VARBIT_ACCOUNT_TYPE = id("VARBIT_ACCOUNT_TYPE");
export const VARBIT_WEAPON_TYPE = id("VARBIT_WEAPON_TYPE");
export const VARBIT_OSM_SIMULATE = id("VARBIT_OSM_SIMULATE");
export const VARBIT_HAS_DISPLAYNAME = id("VARBIT_HAS_DISPLAYNAME");
export const VARBIT_POPOUT_OPEN = id("VARBIT_POPOUT_OPEN");
export const VARBIT_POPOUT_DESKTOP_DISABLED = id("VARBIT_POPOUT_DESKTOP_DISABLED");
/** Bit 0 set: map clicks while controlling a world view are sea headings (helm), not deck tiles. */
export const VARBIT_HELM_DESTINATION = id("VARBIT_HELM_DESTINATION");
/** The player design interface's body type (0/1); its content type 324/325 sprites follow it. */
export const VARBIT_PLAYER_DESIGN_BODYTYPE = id("VARBIT_PLAYER_DESIGN_BODYTYPE");

/** Switches the side panel to a tab: (1, the root's tabs enum, tab). Gameframe tabs run it as op 1. */
export const SCRIPT_SWITCH_SIDE_TAB = id("SCRIPT_SWITCH_SIDE_TAB");
export const SCRIPT_COUNT_DIALOG = id("SCRIPT_COUNT_DIALOG");
export const SCRIPT_CHAT_PROMPT = id("SCRIPT_CHAT_PROMPT");
export const SCRIPT_HIGHLIGHT_SCREEN_COMPONENT = id("SCRIPT_HIGHLIGHT_SCREEN_COMPONENT");
export const SCRIPT_HIGHLIGHT_TEXTBOX_DEFAULT = id("SCRIPT_HIGHLIGHT_TEXTBOX_DEFAULT");
export const SCRIPT_TRADE_INVENTORY_BUILD = id("SCRIPT_TRADE_INVENTORY_BUILD");
/** Shows a notification: (string title, string body, int colour). */
export const SCRIPT_NOTIFICATION_DISPLAY = id("SCRIPT_NOTIFICATION_DISPLAY");
/** Sets up the notification popup in its container: (component container). */
export const SCRIPT_NOTIFICATION_INIT = id("SCRIPT_NOTIFICATION_INIT");
export const SCRIPT_WORLD_MAP_TOOLTIP = id("SCRIPT_WORLD_MAP_TOOLTIP");
export const SCRIPT_WORLD_MAP_TOOLTIP_CLEAR = id("SCRIPT_WORLD_MAP_TOOLTIP_CLEAR");
export const PARAM_SPELL_BUTTON = id("PARAM_SPELL_BUTTON");

/** Skills whose current level may drop to 0; the rest floor at 1. */
export const SKILLS_MIN_ZERO: ReadonlySet<number> = new Set(list("SKILLS_MIN_ZERO"));

/** Varps the client sends to the server when they change. */
export const TRANSMIT_VARPS: ReadonlySet<number> = new Set(list("TRANSMIT_VARPS"));

/** The chat crown for a player type, -1 for none. */
export function playerTypeModIcon(playerType: number | undefined | null): number {
    if (playerType == null) return -1;
    return clientData.playerTypes?.[playerType | 0]?.modIcon ?? -1;
}

export function isPrivilegedPlayerType(playerType: number | undefined | null): boolean {
    return clientData.playerTypes?.[(playerType ?? 0) | 0]?.privileged === true;
}

/** `name` with the player type's crown in front, unless it already has an icon. */
export function withModIcon(name: string, playerType: number | undefined | null): string {
    const icon = playerTypeModIcon(playerType);
    if (icon < 0 || !name || /^<img=\d+>/i.test(name)) return name;
    return `<img=${icon}>${name}`;
}
