import { Model } from "../../model/Model";
import { ModelData } from "../../model/ModelData";
import { ModelLoader } from "../../model/ModelLoader";
import { TextureLoader } from "../../texture/TextureLoader";
import { IdkTypeLoader } from "../idktype/IdkTypeLoader";
import { ObjType } from "../objtype/ObjType";
import { ObjTypeLoader } from "../objtype/ObjTypeLoader";
import { EquipmentSlot, deriveEquipSlotFromParams } from "./Equipment";
import { Gender, PlayerAppearance } from "./PlayerAppearance";
import { recolorBody } from "./PlayerDesignColors";
import { renderSettings } from "../../../render/RenderSettings";
import { getAppearanceSchema } from "../../../game/sync/AppearanceSchema";
import { clientData } from "../../../common/gamemode/ClientIds";

/** Body parts in a design: the schema's kit count (OSRS 7: head, jaw, torso, arms, hands, legs, feet). */
const kitCount = (): number => getAppearanceSchema().kits;

/**
 * Body parts a worn item hides: the kit its schema slot pairs with its equip slot, plus the game's
 * `equipmentCovers` rule, by default the appearance slots its wear_pos 2 and 3 name.
 */
export function coveredParts(obj: ObjType | undefined, equipSlot: number): number[] {
    const schema = getAppearanceSchema();
    const parts: number[] = [];
    for (const s of schema.slots) if (s.equip === equipSlot && s.kit != null) parts.push(s.kit);
    const rule = clientData.equipmentCovers;
    if (rule) return [...parts, ...rule(obj, equipSlot)];
    if (!obj) return parts;
    for (const w of [obj.wearPos2, obj.wearPos3]) {
        const kit = w >= 0 ? schema.slots[w]?.kit : undefined;
        if (kit != null) parts.push(kit);
    }
    return parts;
}

// Phase A: compose body from IdentityKits only (no equipment yet)
export class PlayerModelLoader {
    private readonly defaultKitsCache = new Map<number, number[]>();

    constructor(
        readonly idkTypeLoader: IdkTypeLoader,
        readonly objTypeLoader: ObjTypeLoader,
        readonly modelLoader: ModelLoader,
        readonly textureLoader: TextureLoader,
    ) {}

    buildStaticModel(appearance: PlayerAppearance, extraObjTypes?: ObjType[]): Model | undefined {
        const missesBefore = this.modelLoader.missCount ?? 0;
        const modelDatas: ModelData[] = [];
        const colors = Array.isArray(appearance.colors) ? appearance.colors : [];

        // Every kit slot the schema has; each kit draws its own models whatever its body part.
        for (let slot = 0; slot < kitCount(); slot++) {
            const kitId = appearance.kits[slot] ?? -1;
            if (kitId === -1) continue;
            try {
                const kit = this.idkTypeLoader.load(kitId) as any;
                const ids: number[] = kit.modelIds ?? [];
                for (let i = 0; i < ids.length; i++) {
                    const md = this.modelLoader.getModel(ids[i]);
                    if (!md) continue;
                    // Apply kit recolors/retextures first
                    if (kit.recolorFrom) {
                        for (let r = 0; r < kit.recolorFrom.length; r++) {
                            md.recolor(kit.recolorFrom[r], kit.recolorTo[r]);
                        }
                    }
                    if (kit.retextureFrom) {
                        for (let r = 0; r < kit.retextureFrom.length; r++) {
                            md.retexture(kit.retextureFrom[r], kit.retextureTo[r]);
                        }
                    }
                    recolorBody(md, colors);
                    modelDatas.push(md);
                }
            } catch {}
        }

        // Merge extra wearable object models (e.g., boots, helms)
        if (extraObjTypes && extraObjTypes.length > 0) {
            const isFemale = appearance.gender === (1 as any);
            for (const obj of extraObjTypes) {
                const ids: number[] = [];
                const wearModel0 = isFemale ? obj.femaleModel : obj.maleModel;
                const wearModel1 = isFemale ? obj.femaleModel1 : obj.maleModel1;
                const wearModel2 = isFemale ? obj.femaleModel2 : obj.maleModel2;
                if (wearModel0 !== -1) ids.push(wearModel0);
                if (wearModel1 !== -1) ids.push(wearModel1);
                if (wearModel2 !== -1) ids.push(wearModel2);
                for (const id of ids) {
                    const md = this.modelLoader.getModel(id);
                    if (!md) continue;
                    if (obj.resizeX !== 128 || obj.resizeY !== 128 || obj.resizeZ !== 128) {
                        md.resize(obj.resizeX, obj.resizeY, obj.resizeZ);
                    }
                    if (obj.recolorFrom) {
                        for (let r = 0; r < obj.recolorFrom.length; r++) {
                            md.recolor(obj.recolorFrom[r], obj.recolorTo[r]);
                        }
                    }
                    if (obj.retextureFrom) {
                        for (let r = 0; r < obj.retextureFrom.length; r++) {
                            md.retexture(obj.retextureFrom[r], obj.retextureTo[r]);
                        }
                    }
                    // Apply wearable offsets (male assumed for default appearance)
                    try {
                        const male = appearance.gender === (0 as any); // Gender.MALE = 0
                        const ox = male
                            ? (obj as any).manwearXOff | 0
                            : (obj as any).womanwearXOff | 0;
                        const oy = male
                            ? (obj as any).manwearYOff | 0
                            : (obj as any).womanwearYOff | 0;
                        const oz = male
                            ? (obj as any).manwearZOff | 0
                            : (obj as any).womanwearZOff | 0;
                        if (ox !== 0 || oy !== 0 || oz !== 0) {
                            md.translate(ox, oy, oz);
                        }
                    } catch {}
                    modelDatas.push(md);
                }
            }
        }

        if (modelDatas.length === 0) {
            return undefined;
        }
        if ((this.modelLoader.missCount ?? 0) !== missesBefore) {
            // A body-part model is still streaming in; don't build (and let
            // callers cache) a partial player model.
            return undefined;
        }

        const merged = ModelData.merge(modelDatas, modelDatas.length);
        const model = merged.light(this.textureLoader, renderSettings.actorAmbient, renderSettings.actorContrast, ...renderSettings.actorLight);
        // do not baseline-align the merged player model (PlayerComposition.getModel
        // returns the lit model without translating it to force bottomY=0). Widget modelOffsetY
        // and modelZoom handle framing for UI renders.
        return model;
    }

    /**
     * Convenience: build a static model from an appearance and equipped items by slot (12 slots).
     * Applies head coverage (hair/beard hiding) from the head-slot item before composing.
     */
    buildStaticModelFromEquipment(
        appearance: PlayerAppearance,
        equippedItemIdsBySlot?: Array<number | null | undefined>,
    ): Model | undefined {
        // Clone the appearance so equipment-specific overrides do not mutate the caller state
        const workingAppearance = new PlayerAppearance(
            appearance.gender,
            Array.isArray(appearance.colors) ? [...appearance.colors] : [],
            Array.isArray(appearance.kits) ? [...appearance.kits] : [],
            Array.isArray(appearance.equip) ? [...appearance.equip] : new Array(14).fill(-1),
            appearance.headIcons ? { ...appearance.headIcons } : { prayer: -1 },
        );

        const parts = kitCount();
        const kits = workingAppearance.kits;
        if (kits.length < parts) kits.length = parts;
        // Clears every kit slot wearing a kit of body part `part` (OSRS: slot i is part i).
        const hidePart = (part: number) => {
            for (let slot = 0; slot < kits.length; slot++) {
                if ((kits[slot] ?? -1) !== -1 && this.bodyPartOf(kits[slot]) === part) kits[slot] = -1;
            }
        };

        const schema = getAppearanceSchema();
        const covered = new Set<number>();
        const extras: ObjType[] = [];
        const equipSource =
            equippedItemIdsBySlot && equippedItemIdsBySlot.length > 0
                ? equippedItemIdsBySlot
                : Array.isArray(workingAppearance.equip)
                  ? workingAppearance.equip
                  : [];
        for (let slot = 0; slot < equipSource.length; slot++) {
            const itemId = equipSource[slot];
            if (typeof itemId !== "number" || itemId < 0) continue;
            let obj: ObjType | undefined;
            try {
                obj = this.objTypeLoader.load(itemId);
            } catch {}
            const metaSlot = deriveEquipSlotFromParams(obj) ?? (slot as EquipmentSlot);
            const hides = coveredParts(obj, metaSlot);
            for (const part of hides) covered.add(part);
            if (!obj) continue;
            for (const part of hides) hidePart(part);
            // Only slots the schema draws contribute a worn model (OSRS: not ammo, ring or the second head slot).
            if (equippedItemIdsBySlot?.length && schema.slots.some((s) => s.equip === metaSlot)) extras.push(obj);
        }

        const fallbackKits = this.getDefaultKitsForGender(workingAppearance.gender);
        const worn = new Set(kits.filter((id) => (id ?? -1) !== -1).map((id) => this.bodyPartOf(id)));
        for (let part = 0; part < parts; part++) {
            if ((kits[part] ?? -1) !== -1 || worn.has(part) || covered.has(part)) continue;
            if (fallbackKits[part] !== -1) kits[part] = fallbackKits[part];
        }

        return this.buildStaticModel(workingAppearance, extras);
    }

    /** A kit's body part (its idk body part, less the gender offset), or -1. */
    private bodyPartOf(kitId: number): number {
        try {
            const part = this.idkTypeLoader.load(kitId).bodyPartyId;
            return part >= 0 ? part % kitCount() : -1;
        } catch {
            return -1;
        }
    }

    private getDefaultKitsForGender(gender: Gender): number[] {
        const parts = kitCount();
        // Keyed by kit count too: the schema arrives on entry.
        const key = ((Number(gender ?? 0) | 0) << 16) | parts;
        const cached = this.defaultKitsCache.get(key);
        if (cached) return cached;

        const defaults = new Array<number>(parts).fill(-1);
        const count = this.idkTypeLoader.getCount?.() ?? 0;
        const expectedBodyPartId = (partIndex: number) =>
            ((partIndex | 0) + (gender | 0) * parts) | 0;
        for (let id = 0; id < count; id++) {
            try {
                const kit = this.idkTypeLoader.load(id) as any;
                if (!kit || kit.nonSelectable) continue;
                const rawPart = kit.bodyPartId ?? kit.bodyPartyId;
                const part = typeof rawPart === "number" ? rawPart | 0 : -1;
                if (part >= 0) {
                    const base = (part - (gender | 0) * parts) | 0;
                    if (base >= 0 && base < defaults.length) {
                        if (part === expectedBodyPartId(base) && defaults[base] === -1) {
                            defaults[base] = id;
                        }
                    }
                }
            } catch {}
        }

        if (defaults[0] === -1 || defaults[1] === -1) {
            try {
                const fallback = PlayerAppearance.defaults(this.idkTypeLoader, gender);
                if (defaults[0] === -1 && fallback.kits[0] !== undefined) {
                    defaults[0] = fallback.kits[0] ?? -1;
                }
                if (defaults[1] === -1 && fallback.kits[1] !== undefined) {
                    defaults[1] = fallback.kits[1] ?? -1;
                }
            } catch {}
        }
        if (defaults[0] <= 0) {
            for (let id = 1; id < count; id++) {
                try {
                    const kit = this.idkTypeLoader.load(id) as any;
                    const rawPart = kit.bodyPartId ?? kit.bodyPartyId;
                    if ((rawPart | 0) === expectedBodyPartId(0)) {
                        defaults[0] = id;
                        break;
                    }
                } catch {}
            }
        }
        if (defaults[1] === -1) {
            for (let id = 0; id < count; id++) {
                try {
                    const kit = this.idkTypeLoader.load(id) as any;
                    const rawPart = kit.bodyPartId ?? kit.bodyPartyId;
                    if ((rawPart | 0) === expectedBodyPartId(1)) {
                        defaults[1] = id;
                        break;
                    }
                } catch {}
            }
        }

        this.defaultKitsCache.set(key, defaults);
        return defaults;
    }
}
