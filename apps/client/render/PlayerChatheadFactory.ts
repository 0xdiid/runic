import type { IdkTypeLoader } from "../rs/config/idktype/IdkTypeLoader";
import type { ObjTypeLoader } from "../rs/config/objtype/ObjTypeLoader";
import { getAppearanceSchema } from "../game/sync/AppearanceSchema";
import { Gender, PlayerAppearance } from "../rs/config/player/PlayerAppearance";
import { recolorBody } from "../rs/config/player/PlayerDesignColors";
import { Model } from "../rs/model/Model";
import { ModelData } from "../rs/model/ModelData";
import type { ModelLoader } from "../rs/model/ModelLoader";
import type { TextureLoader } from "../rs/texture/TextureLoader";
import { renderSettings } from "./RenderSettings";

/**
 * Lightweight player chathead builder using IDK kits for head/jaw.
 * Caches by appearance hash to avoid rebuilding every dialog.
 */
export class PlayerChatheadFactory {
    private cache = new Map<string, Model>();
    private static readonly CACHE_VERSION = "chathead_v3";

    constructor(
        private readonly modelLoader: ModelLoader,
        private readonly textureLoader: TextureLoader,
        private readonly idkLoader: IdkTypeLoader,
        private readonly objTypeLoader?: ObjTypeLoader,
    ) {}

    get(appearance: PlayerAppearance | undefined): Model | undefined {
        if (!appearance) {
            console.log("[PlayerChatheadFactory] No appearance provided");
            return undefined;
        }
        const keyBase = appearance.getCacheKey?.() ?? JSON.stringify(appearance);
        const key = `${keyBase}|${PlayerChatheadFactory.CACHE_VERSION}`;
        const cached = this.cache.get(key);
        if (cached) return cached;

        // Detect malformed appearance where kits is actually equipment (longer than the schema's kits)
        // or plain missing kits.
        const kitSlots = getAppearanceSchema().kits;
        let kits = appearance.kits;
        let equip = appearance.equip;

        if (kits && kits.length > kitSlots) {
            // Likely equipment data misplaced in kits slot (common in some debug sources)
            if (!equip || equip.length === 0 || (equip.length > 0 && equip[0] === -1)) {
                equip = kits;
            }
            kits = PlayerAppearance.defaults(this.idkLoader, appearance.gender).kits;
        }

        // Seed a missing head part from the defaults so the chathead still renders
        // when equipment definitions lack dedicated chat models.
        const headParts = this.headParts();
        const partOf = (kitId: number) => {
            try {
                return kitId >= 0 ? this.idkLoader.load(kitId).bodyPartyId % kitSlots : -1;
            } catch {
                return -1;
            }
        };
        const safe = kits ? kits.slice(0, kitSlots) : [];
        if (safe.length < kitSlots) safe.length = kitSlots;
        for (let i = 0; i < kitSlots; i++) safe[i] ??= -1;
        if (headParts.some((p) => !safe.some((id) => partOf(id) === p))) {
            const def = PlayerAppearance.defaults(this.idkLoader, appearance.gender);
            for (const p of headParts) if (safe[p] === -1) safe[p] = def.kits[p];
        }
        kits = safe;
        // The head kits in slot order; the first is the head an item's chathead replaces.
        const headKits = kits.filter((id) => headParts.includes(partOf(id)));

        const idkCount = this.idkLoader.getCount();
        // Debug log trimmed to avoid spam; toggle if needed.

        const modelIds: number[] = [];

        // Helper to push models
        const parts: ModelData[] = [];

        const preloaded = new Set<number>();

        const pushModels = (ids: number[]) => {
            for (const mid of ids) {
                if (typeof mid === "number" && mid >= 0) {
                    modelIds.push(mid | 0);
                }
            }
        };

        const pushItemModelDatas = (ids: number[], item: any) => {
            for (const mid of ids) {
                if (!(typeof mid === "number" && mid >= 0)) continue;
                const md = this.modelLoader.getModel(mid);
                if (!md) continue;
                if (item?.recolorFrom) {
                    for (let r = 0; r < item.recolorFrom.length; r++) {
                        md.recolor(item.recolorFrom[r], item.recolorTo?.[r]);
                    }
                }
                if (item?.retextureFrom) {
                    for (let r = 0; r < item.retextureFrom.length; r++) {
                        md.retexture(item.retextureFrom[r], item.retextureTo?.[r]);
                    }
                }
                parts.push(md);
                preloaded.add(mid | 0);
                modelIds.push(mid | 0);
            }
        };

        const pushKitModels = (kitId: number) => {
            if (!(kitId >= 0)) return;
            const kit = this.idkLoader.load(kitId);
            if (!kit) return;

            // Use ifModelIds (chathead models) if available and valid; otherwise fallback to body models
            let sourceIds = kit.ifModelIds;
            if (!sourceIds || !sourceIds.some((id) => id >= 0)) {
                sourceIds = kit.modelIds;
            }

            if (Array.isArray(sourceIds)) {
                pushModels(sourceIds);
            }
        };

        // 1. Worn items' chathead models, by the schema's equip slots, as OSRS
        // PlayerComposition.getChatHeadModel takes them per slot.
        let headCoveredByItem = false;
        const isFemale = appearance.gender === Gender.FEMALE;
        const equipSlots = new Set(getAppearanceSchema().slots.flatMap((s) => (s.equip != null ? [s.equip] : [])));
        for (const slot of equipSlots) {
            const itemId = equip?.[slot] ?? -1;
            if (itemId < 0 || !this.objTypeLoader) continue;
            const item = this.objTypeLoader.load(itemId);
            const models = isFemale ? [item.femaleHeadModel, item.femaleHeadModel2] : [item.maleHeadModel, item.maleHeadModel2];
            if (!models.some((m) => m >= 0)) continue;
            pushItemModelDatas(models, item);
            headCoveredByItem = true;
        }

        // 2. Head kits (OSRS hair and jaw)
        // If head kit is missing, try to find a fallback from IDK
        const headKitId = kits.find((id) => partOf(id) === headParts[0]) ?? -1;
        let effectiveHeadKitId = headKitId;
        if (effectiveHeadKitId === -1 && headParts.length) {
            console.warn("[PlayerChatheadFactory] Head kit missing. Scanning IDKs...");
            for (let id = 0; id < idkCount; id++) {
                try {
                    const kit = this.idkLoader.load(id);
                    if (!kit) continue;
                    const part = kit.bodyPartyId;
                    // The first kit of the head part, whatever its gender
                    if (part === headParts[0]) {
                        // Just pick the first available head for now as fallback
                        console.log("[PlayerChatheadFactory] Found fallback head kit", id);
                        effectiveHeadKitId = id;
                        break;
                    }
                } catch (e) {
                    console.warn("Error checking kit", id, e);
                }
            }
        }

        // Only add base head kit if no helmet chathead models were found
        if (headKitId === -1 && !headCoveredByItem) pushKitModels(effectiveHeadKitId);
        for (const id of headKits) if (!(id === headKitId && headCoveredByItem)) pushKitModels(id);

        if (modelIds.length === 0) {
            console.warn(
                "[PlayerChatheadFactory] No head/jaw models collected from kits or item. Returning.",
            );
        }

        console.log("[PlayerChatheadFactory] Final model IDs:", modelIds);

        if (!modelIds.length) {
            console.warn("[PlayerChatheadFactory] No model IDs found for chathead");
            return undefined;
        }

        const missesBefore = this.modelLoader.missCount ?? 0;
        for (const mid of modelIds) {
            const md = this.modelLoader.getModel(mid);
            if (md) {
                if (!preloaded.has(mid | 0)) parts.push(md);
            } else console.warn("[PlayerChatheadFactory] Failed to load model data", mid);
        }
        if (!parts.length) {
            console.warn("[PlayerChatheadFactory] No valid model parts loaded");
            return undefined;
        }
        if ((this.modelLoader.missCount ?? 0) !== missesBefore) {
            // A part is still streaming in; don't cache a partial chathead.
            return undefined;
        }

        const merged = ModelData.merge(parts, parts.length);

        // Match the PlayerComposition palette applied to in-world player models.
        // The chathead contains the head/jaw kits, so this covers hair and skin while
        // remaining correct for any additional recolorable chathead geometry.
        recolorBody(merged, Array.isArray(appearance.colors) ? appearance.colors : []);

        let model = merged.light(
            this.textureLoader,
            renderSettings.actorAmbient + 64,
            renderSettings.actorContrast,
            ...renderSettings.actorLight,
        );
        this.cache.set(key, model);
        return model;
    }

    clear(): void {
        this.cache.clear();
    }

    private headPartsCache?: { kitSlots: number; parts: number[] };

    /** Kit body parts with chathead models in the cache (OSRS: hair and jaw), ascending. */
    private headParts(): number[] {
        const kitSlots = getAppearanceSchema().kits;
        if (this.headPartsCache?.kitSlots === kitSlots) return this.headPartsCache.parts;
        const parts = new Set<number>();
        for (let id = 0; id < this.idkLoader.getCount(); id++) {
            try {
                const kit = this.idkLoader.load(id);
                if (kit.bodyPartyId >= 0 && kit.ifModelIds?.some((m) => m >= 0)) parts.add(kit.bodyPartyId % kitSlots);
            } catch {}
        }
        this.headPartsCache = { kitSlots, parts: [...parts].sort((a, b) => a - b) };
        return this.headPartsCache.parts;
    }
}
