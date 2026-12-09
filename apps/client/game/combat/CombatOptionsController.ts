import type { PlayerEcs } from "../ecs/PlayerEcs";
import type { VarManager } from "../../rs/config/vartype/VarManager";
import {
    VARP_ATTACK_STYLE,
    VARP_OPTION_RUN,
    VARP_SPECIAL_ATTACK,
    VARP_SPECIAL_ENERGY,
    clientData,
} from "../../common/gamemode/ClientIds";

/** Prayer names the game knows; any name passes when no module binds prayers. */
function knownPrayers(prayers: Iterable<string>): string[] {
    const names = clientData.prayers?.names;
    return Array.from(new Set(Array.from(prayers ?? [], String))).filter((p) => !names || names.has(p));
}

export type CombatOptionsControllerDeps = {
    getVarManager: () => VarManager | undefined;
    playerEcs: PlayerEcs;
    getControlledPlayerServerId: () => number;
    getCombatWeaponCategory: () => number;
};

/**
 * Client-side combat options and prayer state sync.
 * Keeps local state, varps/varbits, and ECS head icons aligned with CS2 scripts.
 */
export class CombatOptionsController {
    activePrayers: Set<string> = new Set();
    quickPrayers: Set<string> = new Set();
    quickPrayersEnabled: boolean = false;

    autoRetaliateEnabled: boolean = true;
    combatStyleSlot: number = 0;
    combatSpellId: number = -1;

    private specialEnergyPercent: number = 100;
    private specialAttackEnabled: boolean = false;

    constructor(private readonly deps: CombatOptionsControllerDeps) {}

    /** Seed varps/varbits after VarManager is constructed. */
    initVarDefaults(): void {
        this.updateSpecialEnergy(this.specialEnergyPercent);
        this.syncPrayerVarbits();
    }

    setRunMode(on: boolean, force: boolean = false): void {
        const normalized = !!on;
        const varManager = this.deps.getVarManager();
        const currentVarp = varManager?.getVarp(VARP_OPTION_RUN) ?? 0;
        const currentRunOn = currentVarp !== 0;
        if (!force && normalized === currentRunOn) return;

        // Triggers onVarpChange, which syncs OsrsClient.runMode; the server learns run from moves.
        varManager?.setVarp(VARP_OPTION_RUN, normalized ? 1 : 0);

        try {
            const serverId = this.deps.getControlledPlayerServerId();
            const idx = this.deps.playerEcs.getIndexForServerId(serverId);
            if (idx !== undefined) {
                this.deps.playerEcs.setRunning(idx, normalized);
            }
        } catch {}
    }

    getSpecialEnergy(): number {
        return this.specialEnergyPercent;
    }

    isSpecialAttackEnabled(): boolean {
        return this.specialAttackEnabled;
    }

    setSpecialAttackEnabled(on: boolean, opts: { fromServer?: boolean } = {}): void {
        const normalized = !!on;
        this.specialAttackEnabled = normalized;
        this.deps.getVarManager()?.setVarp(VARP_SPECIAL_ATTACK, normalized ? 1 : 0);
        if (opts.fromServer) return;
    }

    toggleSpecialAttack(): void {
        this.setSpecialAttackEnabled(!this.specialAttackEnabled);
    }

    updateSpecialEnergy(percent: number): void {
        this.specialEnergyPercent = Math.max(0, Math.min(100, Math.floor(percent)));
        // The energy varp holds 0-1000; CS2 divides by 10 for the percentage.
        this.deps.getVarManager()?.setVarp(VARP_SPECIAL_ENERGY, this.specialEnergyPercent * 10);
    }

    setAutoRetaliate(on: boolean, fromServer: boolean = false): void {
        const normalized = !!on;
        if (!fromServer && normalized === this.autoRetaliateEnabled) return;
        this.autoRetaliateEnabled = normalized;
    }

    setCombatStyleSlot(
        style: number,
        opts: { fromServer?: boolean; category?: number } = {},
    ): void {
        const normalized = Math.max(0, style | 0);
        this.combatStyleSlot = normalized;
        // CRITICAL: Update varp 43 so CS2 scripts know the selected combat style
        // This affects which button is highlighted in the combat options interface
        const varManager = this.deps.getVarManager();
        if (varManager) {
            varManager.setVarp(VARP_ATTACK_STYLE, normalized);
        }
        if (opts.fromServer) return;
    }

    setActivePrayers(
        prayers: Iterable<string>,
        opts: { fromServer?: boolean } = {},
    ): void {
        const unique = knownPrayers(prayers);
        const prev = this.activePrayers;
        const changed = unique.length !== prev.size || unique.some((entry) => !prev.has(entry));
        if (changed || opts.fromServer) {
            this.activePrayers = new Set(unique);
            this.syncPrayerVarbits();
            this.syncLocalPrayerHeadIcon();
        }
        if (opts.fromServer || !changed) return;
    }

    /**
     * The controlled player does not always receive its own appearance mask.
     * Mirror the server-confirmed prayer set into the local render entity so
     * its overhead icon changes immediately as it does for nearby players.
     */
    syncLocalPrayerHeadIcon(): void {
        const serverId = this.deps.getControlledPlayerServerId() | 0;
        if (serverId < 0) return;
        const index = this.deps.playerEcs.getIndexForServerId(serverId);
        if (index === undefined) return;

        this.deps.playerEcs.setHeadIconPrayer(index, clientData.prayers?.headIcon(this.activePrayers) ?? -1);
    }

    /** Sync prayer state to varbits for CS2 scripts (prayer_op, prayer_redraw, etc.) */
    syncPrayerVarbits(): void {
        const varManager = this.deps.getVarManager();
        if (varManager) clientData.prayers?.syncActive(this.activePrayers, varManager);
    }

    /** Sync quick prayer state to varbits for CS2 scripts */
    syncQuickPrayerVarbits(): void {
        const varManager = this.deps.getVarManager();
        if (varManager) clientData.prayers?.syncQuick(this.quickPrayers, this.quickPrayersEnabled, varManager);
    }

    setQuickPrayers(
        prayers: Iterable<string>,
        opts: { fromServer?: boolean } = {},
    ): void {
        const unique = knownPrayers(prayers);
        const prev = this.quickPrayers;
        const changed = unique.length !== prev.size || unique.some((entry) => !prev.has(entry));
        if (changed || opts.fromServer) {
            this.quickPrayers = new Set(unique);
            this.syncQuickPrayerVarbits();
        }
        if (opts.fromServer || !changed) return;
    }

    setQuickPrayersEnabled(enabled: boolean, opts: { fromServer?: boolean } = {}): void {
        const normalized = !!enabled;
        if (this.quickPrayersEnabled === normalized && !opts.fromServer) return;
        this.quickPrayersEnabled = normalized;
        this.syncQuickPrayerVarbits();
    }

    setCombatSpell(spellId: number | null, opts: { fromServer?: boolean } = {}): void {
        const normalized =
            spellId != null && Number.isFinite(spellId) && (spellId | 0) > 0 ? spellId | 0 : -1;
        this.combatSpellId = normalized;
        if (opts.fromServer) return;
    }
}
