import type { ComponentType, ReactNode } from "react";
import type { ObjType } from "../../rs/config/objtype/ObjType";
import type { VarManager } from "../../rs/config/vartype/VarManager";
import type { WidgetManager } from "../../widgets/WidgetManager";
import type { World } from "../login/renderer/types";
import type { WidgetInteractionController } from "../widgets/WidgetInteractionController";
import type { WidgetInputFrame } from "../widgets/input/widgetInputTypes";
import type { WidgetActionEvent, WidgetPayloadAdapter } from "../widgets/widgetActionPayload";
import type { ResolvedEnvironment } from "../../render/EnvironmentRegions";
import type { OsrsClient } from "../OsrsClient";

export type KeyEvent = { keyTyped: number; keyPressed: number };

/** The prayer vars and overhead icon CS2 and the renderer read. */
export type PrayerBinding = {
    names: ReadonlySet<string>;
    syncActive(active: ReadonlySet<string>, vars: VarManager): void;
    syncQuick(quick: ReadonlySet<string>, enabled: boolean, vars: VarManager): void;
    /** The overhead icon for the active set, -1 for none. */
    headIcon(active: ReadonlySet<string>): number;
};

/** Title screen sprites, by role, named as in the cache's sprite index. */
export type TitleSprite =
    | "logo" | "titlebox" | "titlebutton" | "titlebuttonLarge" | "playNowText" | "runes" | "titleMute"
    | "radioButtons" | "leftArrow" | "rightArrow" | "worldButton" | "worldBack" | "worldFlags" | "worldStars" | "worldArrows";

/** The login screen's fallback prompts, for a server that sends no message of its own. */
export type LoginPrompts = { name: string; character: string; purchase: string; leaving: string; signIn: string };

/**
 * A game's static client data, read at load: the cache ids and tables the core uses.
 * The game's client module directory supplies it as `data.ts` (`@runic/game-client/data`);
 * game.json `client.ids` and `client.login` override it by name.
 */
export type HelpTopic = { summary: string; lines: readonly string[] };

export type ClientGameData = {
    /** Cache ids and sizes by name (see common/gamemode/ClientIds.ts). */
    ids?: Readonly<Record<string, number | readonly number[]>>;
    /** Chat crown and chat privilege by player type id. */
    playerTypes?: Readonly<Record<number, { modIcon: number; privileged: boolean }>>;
    prayers?: PrayerBinding;
    /**
     * Body parts a worn item hides beyond the kit its schema slot pairs with its equip slot.
     * Left out, the appearance slots the item's wear_pos 2 and 3 name.
     */
    equipmentCovers?: (obj: ObjType | undefined, equipSlot: number) => readonly number[];
    /** An item's exchange and high-alchemy values for ground item labels; both 0 when absent. */
    itemPrices?: (obj: ObjType | undefined) => { gePrice: number; haPrice: number };
    /** Varbits the cache may lack, as [varp, first bit, end bit (exclusive)]. */
    varbits?: Readonly<Record<number, readonly [number, number, number]>>;
    /** Primary colours (24-bit RGB) of the untextured overlays the VFX draws as water (render/vfx/waterFloors.ts). */
    waterFloorRgb?: readonly number[];
    /** `::help` topics of the game's own, by name, listed before the core's (common/chat/chatHelp.ts). */
    helpTopics?: Readonly<Record<string, HelpTopic>>;
    login?: {
        /** The world select list; the live world comes from the server. */
        worlds?: readonly World[];
        defaultWorld?: number;
        /** Image URLs; game.json names files in the game dir (see vite.config.mjs). */
        background?: string;
        logo?: string;
        titleSprites?: Readonly<Partial<Record<TitleSprite, string>>>;
        /** The login screen's music: a cache track id or music archive name, or a name the game's own audio plays. */
        music?: number | string;
        prompts?: Partial<LoginPrompts>;
    };
};

/** An actor's sequence frame as the renderer shows it, for sound driven by animation. */
export type ActorFrame = {
    /** `npc:<ecs id>` or `player:<server id>` */
    key: string;
    layer: "movement" | "action";
    seqId: number;
    frameIndex: number;
    /** scene units (128 per tile) */
    x: number;
    y: number;
    plane: number;
    isLocalPlayer: boolean;
    npcTypeId?: number;
    /** a player's worn item ids */
    equip?: readonly number[];
};

/**
 * Game-specific client behaviour (one pack's custom widgets, its interface, its audio). A game names
 * its client module directory in game.json `client.module`; its `index.ts` exports `createClientModule`
 * (`@runic/game-client`, resolved at build time; see registry.ts).
 */
export interface ClientModule {
    readonly name: string;
    /** The game's own interface around the session, in place of the regular chat box. */
    Shell?: ComponentType<{ client: OsrsClient; active: boolean; children: ReactNode }>;
    /** Loads the module's audio during the client's sound loading phase. */
    loadAudio?(): Promise<void>;
    /** Once per rendered frame, in every state (title included). */
    onFrame?(): void;
    /** The environment region the player stands in, each frame (games with game.json `client.environments`). */
    onEnvironment?(environment: ResolvedEnvironment): void;
    /** Every actor sequence frame drawn; the renderer only builds these when a module listens. */
    onActorFrame?(frame: ActorFrame): void;
    dispose?(): void;
    onInterfaceOpened?(groupId: number): void;
    onInterfaceClosed?(groupId: number): void;
    /** True when the module owns this widget's text (the server's `set_text`). */
    handleSetText?(uid: number, text: string): boolean;
    /** Every widget action, before any other handling; true consumes it. */
    handleWidgetClick?(groupId: number, childId: number): boolean;
    /** Mouse widget actions, before spell and item targeting; true consumes it. */
    handleWidgetAction?(event: WidgetActionEvent, groupId: number, childId: number): boolean;
    /** True where the game's own interface takes a world click, at this canvas point and size. */
    blocksWorldClick?(x: number, y: number, width: number, height: number): boolean;
    /** Key events before widget key listeners; true consumes them. */
    handleKeyEvents?(keyEvents: KeyEvent[]): boolean;
    /** Per-frame widget input, after IF1 scrollbars and before scroll wheels. */
    processInput?(frame: WidgetInputFrame, widgetManager: WidgetManager, widgetInteraction: WidgetInteractionController): void;
    /** True when the module drives this widget's drag itself. */
    ownsDrag?(widget: unknown, widgetManager: WidgetManager): boolean;
    /** True while the module holds text focus (Enter-to-type chat stays off). */
    isTextInputFocused?(): boolean;
    /** Server message handlers (`registerCustomMessage`); returns their unsubscribers. */
    subscribe?(): Array<() => void>;
    /** The last say on an outgoing widget action's payload (game-specific transport quirks). */
    adaptWidgetPayload?: WidgetPayloadAdapter;
    /** After a stats update, with the server's combat level. */
    onStatsChanged?(combatLevel: number): void;
    tick?(): void;
}

/** The enabled modules, called in order. */
export class ClientModules {
    readonly Shell: ClientModule["Shell"];
    readonly wantsActorFrames: boolean;

    constructor(readonly list: readonly ClientModule[] = []) {
        this.Shell = list.find((m) => m.Shell)?.Shell;
        this.wantsActorFrames = list.some((m) => m.onActorFrame);
    }

    async loadAudio(): Promise<void> {
        for (const m of this.list) await m.loadAudio?.();
    }

    onFrame(): void {
        for (const m of this.list) m.onFrame?.();
    }

    onEnvironment(environment: ResolvedEnvironment): void {
        for (const m of this.list) m.onEnvironment?.(environment);
    }

    onActorFrame(frame: ActorFrame): void {
        for (const m of this.list) m.onActorFrame?.(frame);
    }

    dispose(): void {
        for (const m of this.list) m.dispose?.();
    }

    onInterfaceOpened(groupId: number): void {
        for (const m of this.list) m.onInterfaceOpened?.(groupId);
    }

    onInterfaceClosed(groupId: number): void {
        for (const m of this.list) m.onInterfaceClosed?.(groupId);
    }

    handleSetText(uid: number, text: string): boolean {
        return this.list.some((m) => m.handleSetText?.(uid, text) === true);
    }

    // Every module sees the click (a module may drop focus on clicks elsewhere).
    handleWidgetClick(groupId: number, childId: number): boolean {
        let handled = false;
        for (const m of this.list) if (m.handleWidgetClick?.(groupId, childId)) handled = true;
        return handled;
    }

    handleWidgetAction(event: WidgetActionEvent, groupId: number, childId: number): boolean {
        return this.list.some((m) => m.handleWidgetAction?.(event, groupId, childId) === true);
    }

    blocksWorldClick(x: number, y: number, width: number, height: number): boolean {
        return this.list.some((m) => m.blocksWorldClick?.(x, y, width, height) === true);
    }

    handleKeyEvents(keyEvents: KeyEvent[]): boolean {
        return this.list.some((m) => m.handleKeyEvents?.(keyEvents) === true);
    }

    processInput(frame: WidgetInputFrame, widgetManager: WidgetManager, widgetInteraction: WidgetInteractionController): void {
        for (const m of this.list) m.processInput?.(frame, widgetManager, widgetInteraction);
    }

    ownsDrag(widget: unknown, widgetManager: WidgetManager): boolean {
        return this.list.some((m) => m.ownsDrag?.(widget, widgetManager) === true);
    }

    isTextInputFocused(): boolean {
        return this.list.some((m) => m.isTextInputFocused?.() === true);
    }

    subscribe(): Array<() => void> {
        return this.list.flatMap((m) => m.subscribe?.() ?? []);
    }

    adaptWidgetPayload(...args: Parameters<WidgetPayloadAdapter>): void {
        for (const m of this.list) m.adaptWidgetPayload?.(...args);
    }

    onStatsChanged(combatLevel: number): void {
        for (const m of this.list) m.onStatsChanged?.(combatLevel);
    }

    tick(): void {
        for (const m of this.list) {
            try {
                m.tick?.();
            } catch (err) {
                console.error(`[modules] ${m.name} tick failed`, err);
            }
        }
    }
}

/** What a game's client module `index.ts` exports as `createClientModule`. */
export type CreateClientModule = (client: OsrsClient) => ClientModule;
