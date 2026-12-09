import type { GameType } from "@runic/cache/CacheInfo";
import type { ClientGameData } from "../game/modules/ClientModule";
import type { EnvironmentRegion } from "../render/EnvironmentRegions";
import type { RenderConfig } from "../render/RenderSettings";
import type { FxInput } from "../render/vfx/config";

export type SignInMethod = "password" | "wallet";

/** Game identity from the game manifest (game.json), injected by vite.config.mjs. */
export type GameConfig = {
  name: string;
  title: string;
  // game is the cache format family, e.g. "oldschool" for an OSRS-format dat2.
  cache: { name: string; game: GameType };
  /** How players sign in besides guest play (game.json `signIn`). */
  signIn?: SignInMethod[];
  client: {
    title: string;
    loadingText: string;
    /** What the game calls a player's character in sign-in and purchase messages; "character" when absent. */
    characterNoun?: string;
    documentTitle?: string;
    /**
     * Which way up a phone may be held. "landscape" (the default) turns the whole app on its side when the phone is
     * upright, for an interface that only works wide. "any" leaves the page as the phone has it: the game lays itself
     * out both ways.
     */
    orientation?: "landscape" | "any";
    /** The game's client module directory (ClientModule.ts), resolved at build time. */
    module?: string;
    ids?: Record<string, number | number[]>;
    /** Login screen data over the module's (worlds, title sprites by role, music, prompts). */
    login?: ClientGameData["login"];
    /** Sky, fog, light, draw distance, brightness and texture filtering over the OSRS look. */
    render?: RenderConfig;
    /** The PSX render look the game starts in (render/psx/psx.ts PSX_LOOKS: "tasteful", "full", ...); off when absent. */
    psx?: string;
    /** The PSX fog over the look's: tiles beyond the camera's focus where it starts and where it is solid. */
    psxFog?: { start?: number; end?: number };
    /** Renderer VFX (render/vfx/config.ts): a look name ("subtle", "lush"), or quality, toggles and strengths. Off when absent. */
    fx?: FxInput | string;
    environments?: EnvironmentRegion[];
    /** Optional DOM presentation of an authored adventure widget group. Actions use revision-bound custom intents. */
    adventureHud?: {
      groups: number[];
      component: number;
      portrait?: string;
      creatorPortraits?: { src: string; columns: number; rows: number };
    };
  };
};

declare const __RUNIC_GAME__: GameConfig | undefined;

// Without vite (tests, tsx scripts) there is no game unless the caller defines __RUNIC_GAME__ first.
const NO_GAME: GameConfig = {
  name: "",
  title: "Runic",
  cache: { name: "", game: "oldschool" },
  client: { title: "Runic", loadingText: "Loading - please wait..." },
};

export const gameConfig: GameConfig =
  typeof __RUNIC_GAME__ !== "undefined" ? __RUNIC_GAME__ : NO_GAME;

/** A game that does not say offers a password, as kit-server does (auth.rs `Methods`). */
export const signInMethods: readonly SignInMethod[] = gameConfig.signIn ?? ["password"];

export const characterNoun = gameConfig.client.characterNoun ?? "character";
