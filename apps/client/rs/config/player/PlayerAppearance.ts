import { getAppearanceSchema } from "../../../game/sync/AppearanceSchema";
import { IdkTypeLoader } from "../idktype/IdkTypeLoader";

export enum Gender {
    MALE = 0,
    FEMALE = 1,
}

// Minimal OSRS-like appearance representation for Phase A
export class PlayerAppearance {
    // 0 male, 1 female
    gender: Gender;
    // Palette index per schema colour (OSRS: hair, torso, legs, feet, skin)
    colors: number[];
    // equip slots (head, cape, amulet, weapon, torso, shield, legs, gloves, boots, ring, ammo, ...)
    // Phase A: not used (all -1)
    equip: number[];
    // Kits by the schema's kit slots (OSRS: head, jaw, torso, arms, hands, legs, feet)
    kits: number[];
    headIcons: { prayer?: number; skull?: number };
    readonly npcTypeId?: number;

    constructor(
        gender: Gender,
        colors: number[],
        kits: number[],
        equip?: number[],
        headIcons?: { prayer?: number; skull?: number },
        npcTypeId?: number,
    ) {
        this.npcTypeId = Number.isSafeInteger(npcTypeId) && npcTypeId! >= 0 && npcTypeId! < 65535 ? npcTypeId : undefined;
        this.gender = gender;
        this.colors = colors;
        this.kits = kits;
        this.equip = equip ?? new Array(14).fill(-1);
        this.headIcons = headIcons ?? { prayer: -1 };
    }

    // Polynomial rolling hash for caching composites
    getHash(): bigint {
        const MASK_64 = (1n << 64n) - 1n;
        const PRIME = 31n;
        let h = BigInt(this.gender & 1);
        for (let i = 0; i < this.kits.length; i++) {
            const v = BigInt((this.kits[i] ?? -1) + 1);
            h = (h * PRIME + v) & MASK_64;
        }
        for (let i = 0; i < this.colors.length; i++) {
            const v = BigInt(this.colors[i] & 0xff);
            h = (h * PRIME + v) & MASK_64;
        }
        for (let i = 0; i < Math.min(this.equip.length, 12); i++) {
            const v = BigInt((this.equip[i] ?? -1) + 1);
            h = (h * PRIME + v) & MASK_64;
        }
        return h;
    }

    getEquipKey(): string {
        const parts: number[] = [];
        const count = Math.min(this.equip.length, 14);
        for (let i = 0; i < count; i++) parts.push((this.equip[i] ?? -1) | 0);
        return `${this.gender | 0}|${parts.join(",")}`;
    }

    getCacheKey(): string {
        const hash = this.getHash?.().toString() ?? "0";
        return this.npcTypeId === undefined ? `${hash}|${this.getEquipKey()}` : `npc:${this.npcTypeId}|${hash}|${this.getEquipKey()}`;
    }

    /**
     * A gender's default body: per kit slot of the appearance schema, the first selectable kit
     * of that body part (kit parts run `gender * kits + slot`), else the first of any kit.
     */
    static defaults(idkLoader: IdkTypeLoader, gender: Gender): PlayerAppearance {
        const { kits: parts, colors } = getAppearanceSchema();
        const kits = new Array<number>(parts).fill(-1);
        const base = (gender | 0) * parts;
        const count = idkLoader.getCount();
        for (const selectableOnly of [true, false]) {
            for (let id = 0; id < count && kits.includes(-1); id++) {
                try {
                    const kit = idkLoader.load(id);
                    if (!kit || (selectableOnly && kit.nonSelectable)) continue;
                    const p = kit.bodyPartyId - base;
                    if (p >= 0 && p < parts && kits[p] === -1) kits[p] = id;
                } catch {}
            }
        }
        return new PlayerAppearance(gender, new Array(colors).fill(0), kits, new Array(14).fill(-1), { prayer: -1 });
    }
}
