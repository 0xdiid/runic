import type { CacheInfo } from "@runic/cache/CacheInfo";
import { ObjType } from "../../rs/config/objtype/ObjType";
import type { ObjTypeLoader } from "../../rs/config/objtype/ObjTypeLoader";
import type { CustomObjType } from "@runic/protocol/wire";
import { getCustomItem, maxCustomItemId } from "../../common/gamemode/GamemodeContentStore";

/**
 * Wrapping ObjTypeLoader that injects custom items.
 *
 * Priority:
 * 1. Custom items (the pack's `custom_items`)
 * 2. Base loader (original cache items)
 *
 * Custom items can use `baseItemId` to copy all properties from
 * an existing cache item before applying customizations.
 */
export class CustomObjTypeLoader implements ObjTypeLoader {
    private readonly customCache = new Map<number, ObjType>();

    constructor(
        private readonly base: ObjTypeLoader,
        private readonly cacheInfo: CacheInfo,
    ) {}

    load(id: number): ObjType {
        // Check custom cache first
        const cached = this.customCache.get(id);
        if (cached) return cached;

        const customItem = getCustomItem(id);
        if (customItem) {
            const objType = this.createCustomObjType(id, customItem.objType, customItem.baseItemId);
            this.customCache.set(id, objType);
            return objType;
        }

        // Fall back to base loader
        return this.base.load(id);
    }

    private createCustomObjType(
        id: number,
        props: CustomObjType,
        baseItemId?: number,
    ): ObjType {
        let objType: ObjType;

        if (baseItemId !== undefined) {
            const base = this.base.load(baseItemId);
            objType = this.cloneObjType(id, base);
        } else {
            objType = new ObjType(id, this.cacheInfo);
        }

        this.applyCustomProps(objType, props);

        return objType;
    }

    private cloneObjType(newId: number, source: ObjType): ObjType {
        const clone = new ObjType(newId, this.cacheInfo);

        clone.name = source.name;
        clone.examine = source.examine;
        clone.model = source.model;
        clone.zoom2d = source.zoom2d;
        clone.xan2d = source.xan2d;
        clone.yan2d = source.yan2d;
        clone.zan2d = source.zan2d;
        clone.offsetX2d = source.offsetX2d;
        clone.offsetY2d = source.offsetY2d;
        clone.stackability = source.stackability;
        clone.price = source.price;
        clone.wearPos = source.wearPos;
        clone.wearPos2 = source.wearPos2;
        clone.isMembers = source.isMembers;
        clone.groundActions = [...source.groundActions];
        clone.inventoryActions = [...source.inventoryActions];
        clone.subops = source.subops
            ? source.subops.map((ops) => (Array.isArray(ops) ? ops.slice() : ops))
            : null;
        clone.shiftClickIndex = source.shiftClickIndex;
        clone.maleModel = source.maleModel;
        clone.maleModel1 = source.maleModel1;
        clone.maleOffset = source.maleOffset;
        clone.femaleModel = source.femaleModel;
        clone.femaleModel1 = source.femaleModel1;
        clone.femaleOffset = source.femaleOffset;
        clone.maleModel2 = source.maleModel2;
        clone.femaleModel2 = source.femaleModel2;
        clone.maleHeadModel = source.maleHeadModel;
        clone.maleHeadModel2 = source.maleHeadModel2;
        clone.femaleHeadModel = source.femaleHeadModel;
        clone.femaleHeadModel2 = source.femaleHeadModel2;
        clone.wearPos3 = source.wearPos3;
        clone.note = source.note;
        clone.noteTemplate = source.noteTemplate;
        clone.resizeX = source.resizeX;
        clone.resizeY = source.resizeY;
        clone.resizeZ = source.resizeZ;
        clone.ambient = source.ambient;
        clone.contrast = source.contrast;
        clone.team = source.team;
        clone.isTradable = source.isTradable;
        clone.weight = source.weight;
        clone.unnotedId = source.unnotedId;
        clone.notedId = source.notedId;
        clone.placeholder = source.placeholder;
        clone.placeholderTemplate = source.placeholderTemplate;
        clone.manwearXOff = source.manwearXOff;
        clone.manwearYOff = source.manwearYOff;
        clone.manwearZOff = source.manwearZOff;
        clone.womanwearXOff = source.womanwearXOff;
        clone.womanwearYOff = source.womanwearYOff;
        clone.womanwearZOff = source.womanwearZOff;

        if (source.recolorFrom) clone.recolorFrom = [...source.recolorFrom];
        if (source.recolorTo) clone.recolorTo = [...source.recolorTo];
        if (source.retextureFrom) clone.retextureFrom = [...source.retextureFrom];
        if (source.retextureTo) clone.retextureTo = [...source.retextureTo];
        if (source.countObj) clone.countObj = [...source.countObj];
        if (source.countCo) clone.countCo = [...source.countCo];
        if (source.params) clone.params = new Map(source.params);

        return clone;
    }

    private applyCustomProps(objType: ObjType, props: CustomObjType): void {
        // The wire decodes an absent op as undefined; ObjType ops are null.
        const ops = (list: (string | undefined)[]) => list.map((op) => op ?? null);
        if (props.name !== undefined) objType.name = props.name;
        if (props.examine !== undefined) objType.examine = props.examine;
        if (props.model !== undefined) objType.model = props.model;
        if (props.stackability !== undefined) objType.stackability = props.stackability;
        if (props.price !== undefined) objType.price = props.price;
        if (props.isMembers !== undefined) objType.isMembers = props.isMembers;
        if (props.isTradable !== undefined) objType.isTradable = props.isTradable;
        if (props.groundActions !== undefined) objType.groundActions = ops(props.groundActions);
        if (props.inventoryActions !== undefined) objType.inventoryActions = ops(props.inventoryActions);
        // Recoloring fully replaces existing colours.
        if (props.recolorFrom !== undefined) objType.recolorFrom = [...props.recolorFrom];
        if (props.recolorTo !== undefined) objType.recolorTo = [...props.recolorTo];
        if (props.retextureFrom !== undefined) objType.retextureFrom = [...props.retextureFrom];
        if (props.retextureTo !== undefined) objType.retextureTo = [...props.retextureTo];
    }

    getCount(): number {
        const baseCount = this.base.getCount();
        const maxCustomId = maxCustomItemId();
        return Math.max(baseCount, maxCustomId + 1);
    }

    clearCache(): void {
        this.customCache.clear();
        this.base.clearCache();
    }
}
