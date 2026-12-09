/**
 * Config operations: ObjType, NpcType, LocType, Struct, Enum parameters
 */
import {
    getEnumCountOverride,
    getEnumKeyOverride,
    getStructParamOverride,
} from "../../../common/gamemode/GamemodeContentStore";
import { Opcodes } from "../Opcodes";
import type { HandlerMap } from "./HandlerTypes";

export function registerConfigOps(handlers: HandlerMap): void {
    // === ObjType (Item) ===
    handlers.set(Opcodes.OC_NAME, (ctx) => {
        const itemId = ctx.intStack[--ctx.intStackSize];
        const name = ctx.objTypeLoader?.load(itemId)?.name ?? "null";
        ctx.pushString(name);
    });

    handlers.set(Opcodes.OC_OP, (ctx) => {
        const opIndex = ctx.intStack[--ctx.intStackSize];
        const itemId = ctx.intStack[--ctx.intStackSize];
        const obj = ctx.objTypeLoader?.load(itemId);
        ctx.pushString(obj?.groundActions?.[opIndex - 1] ?? "");
    });

    handlers.set(Opcodes.OC_IOP, (ctx) => {
        const opIndex = ctx.intStack[--ctx.intStackSize];
        const itemId = ctx.intStack[--ctx.intStackSize];
        const obj = ctx.objTypeLoader?.load(itemId);
        ctx.pushString(obj?.inventoryActions?.[opIndex - 1] ?? "");
    });

    handlers.set(Opcodes.OC_COST, (ctx) => {
        const itemId = ctx.intStack[--ctx.intStackSize];
        const cost = ctx.objTypeLoader?.load(itemId)?.price ?? 0;
        ctx.pushInt(cost);
    });

    handlers.set(Opcodes.OC_STACKABLE, (ctx) => {
        const itemId = ctx.intStack[--ctx.intStackSize];
        const obj = ctx.objTypeLoader?.load(itemId);
        // Check if stackability is ALWAYS (1) - default (0) is NEVER
        const stackable = obj?.stackability === 1;
        ctx.pushInt(stackable ? 1 : 0);
    });

    handlers.set(Opcodes.OC_CERT, (ctx) => {
        const itemId = ctx.intStack[--ctx.intStackSize];
        const obj = ctx.objTypeLoader?.load(itemId);
        // Certificate links use note/noteTemplate; notedId is a separate bought-item link.
        ctx.pushInt(obj && obj.noteTemplate === -1 && obj.note >= 0 ? obj.note : itemId);
    });

    handlers.set(Opcodes.OC_UNCERT, (ctx) => {
        const itemId = ctx.intStack[--ctx.intStackSize];
        const obj = ctx.objTypeLoader?.load(itemId);
        // Already unnoted (or non-noteable) items remain unchanged.
        ctx.pushInt(obj && obj.noteTemplate >= 0 && obj.note >= 0 ? obj.note : itemId);
    });

    handlers.set(Opcodes.OC_MEMBERS, (ctx) => {
        const itemId = ctx.intStack[--ctx.intStackSize];
        const members = ctx.objTypeLoader?.load(itemId)?.isMembers ?? false;
        ctx.pushInt(members ? 1 : 0);
    });

    handlers.set(Opcodes.OC_PLACEHOLDER, (ctx) => {
        const itemId = ctx.intStack[--ctx.intStackSize];
        const obj = ctx.objTypeLoader?.load(itemId);
        //  (see ScriptOpcodes.OC_PLACEHOLDER):
        // If this item has a placeholder defined (placeholder >= 0) and is NOT itself a placeholder
        // (placeholderTemplate == -1), return the placeholder item id; else return the input id.
        if (obj && (obj.placeholderTemplate | 0) === -1 && (obj.placeholder | 0) >= 0) {
            ctx.pushInt(obj.placeholder | 0);
        } else {
            ctx.pushInt(itemId | 0);
        }
    });

    handlers.set(Opcodes.OC_UNPLACEHOLDER, (ctx) => {
        const itemId = ctx.intStack[--ctx.intStackSize];
        const obj = ctx.objTypeLoader?.load(itemId);
        //  (see ScriptOpcodes.OC_UNPLACEHOLDER):
        // If this item IS a placeholder (placeholderTemplate >= 0 && placeholder >= 0), return the
        // original/underlying item id stored in placeholder; else return the input id.
        if (obj && (obj.placeholderTemplate | 0) >= 0 && (obj.placeholder | 0) >= 0) {
            ctx.pushInt(obj.placeholder | 0);
        } else {
            ctx.pushInt(itemId | 0);
        }
    });

    handlers.set(Opcodes.OC_FIND, (ctx) => {
        // Start item search - searches item names containing the query string
        const query = ctx.stringStack[--ctx.stringStackSize].toLowerCase();

        ctx.itemSearchResults = [];
        ctx.itemSearchIndex = 0;

        if (query.length > 0 && ctx.objTypeLoader) {
            // Search through all items for matching names
            // Note: This searches items 0-65535 which covers all standard items
            const maxItemId = 65535;
            for (let id = 0; id < maxItemId; id++) {
                const obj = ctx.objTypeLoader.load(id);
                if (obj && obj.name && obj.name !== "null") {
                    if (obj.name.toLowerCase().includes(query)) {
                        ctx.itemSearchResults.push(id);
                    }
                }
            }
        }

        ctx.pushInt(ctx.itemSearchResults.length);
    });

    handlers.set(Opcodes.OC_FINDNEXT, (ctx) => {
        if (ctx.itemSearchIndex < ctx.itemSearchResults.length) {
            ctx.pushInt(ctx.itemSearchResults[ctx.itemSearchIndex++]);
        } else {
            ctx.pushInt(-1); // no more results
        }
    });

    handlers.set(Opcodes.OC_FINDRESET, (ctx) => {
        ctx.itemSearchResults = [];
        ctx.itemSearchIndex = 0;
    });

    handlers.set(Opcodes.OC_SHIFTCLICKIOP, (ctx) => {
        const itemId = ctx.intStack[--ctx.intStackSize];
        const obj = ctx.objTypeLoader?.load(itemId);
        // Returns the shift-click inventory option index (1-based for iop), or -1 if none
        const shiftIndex = obj?.getShiftClickIndex?.() ?? -1;
        // Convert to 1-based iop index for script usage (scripts expect 1-5, not 0-4)
        ctx.pushInt(shiftIndex >= 0 ? shiftIndex + 1 : -1);
    });

    handlers.set(Opcodes.OC_WEARPOS, (ctx) => {
        const itemId = ctx.intStack[--ctx.intStackSize];
        ctx.pushInt(ctx.objTypeLoader?.load(itemId)?.wearPos ?? -1);
    });

    handlers.set(Opcodes.OC_WEARPOS2, (ctx) => {
        const itemId = ctx.intStack[--ctx.intStackSize];
        ctx.pushInt(ctx.objTypeLoader?.load(itemId)?.wearPos2 ?? -1);
    });

    handlers.set(Opcodes.OC_WEARPOS3, (ctx) => {
        const itemId = ctx.intStack[--ctx.intStackSize];
        ctx.pushInt(ctx.objTypeLoader?.load(itemId)?.wearPos3 ?? -1);
    });

    handlers.set(Opcodes.OC_WEIGHT, (ctx) => {
        const itemId = ctx.intStack[--ctx.intStackSize];
        ctx.pushInt(ctx.objTypeLoader?.load(itemId)?.weight ?? 0);
    });

    handlers.set(Opcodes.OC_EXAMINE, (ctx) => {
        const itemId = ctx.intStack[--ctx.intStackSize];
        ctx.pushString(ctx.objTypeLoader?.load(itemId)?.examine ?? "null");
    });

    // oc_isubop(obj, opIndex, subIndex) - inventory op submenu text for an item.
    // Args read as an array of 3 ints; opIndex/subIndex are 1-based. Returns ""
    // unless the op exists and the subop slot is populated.
    handlers.set(Opcodes.OC_ISUBOP, (ctx) => {
        ctx.intStackSize -= 3;
        const itemId = ctx.intStack[ctx.intStackSize];
        const opIndex = ctx.intStack[ctx.intStackSize + 1];
        const subIndex = ctx.intStack[ctx.intStackSize + 2];
        const obj = ctx.objTypeLoader?.load(itemId);
        let subop: string | null = null;
        if (
            obj &&
            opIndex >= 1 &&
            opIndex <= 5 &&
            obj.inventoryActions?.[opIndex - 1] != null &&
            obj.subops != null &&
            obj.subops[opIndex - 1] != null &&
            subIndex >= 1 &&
            subIndex <= obj.subops[opIndex - 1]!.length
        ) {
            subop = obj.subops[opIndex - 1]![subIndex - 1];
        }
        ctx.pushString(subop != null ? subop : "");
    });

    handlers.set(Opcodes.OC_PARAM, (ctx) => {
        const paramId = ctx.intStack[--ctx.intStackSize];
        const itemId = ctx.intStack[--ctx.intStackSize];
        const param = ctx.paramTypeLoader?.load(paramId);
        const obj = ctx.objTypeLoader?.load(itemId);
        if (param && obj && obj.params) {
            const val = obj.params.get(paramId);
            if (param.isString()) {
                ctx.pushString(typeof val === "string" ? val : param.defaultString || "");
            } else {
                ctx.pushInt(typeof val === "number" ? val : param.defaultInt || 0);
            }
        } else {
            if (param?.isString()) {
                ctx.pushString(param.defaultString || "");
            } else {
                ctx.pushInt(param?.defaultInt ?? 0);
            }
        }
    });

    // === NpcType ===
    handlers.set(Opcodes.NC_NAME, (ctx) => {
        const npcId = ctx.intStack[--ctx.intStackSize];
        const name = ctx.npcTypeLoader?.load(npcId)?.name ?? "";
        ctx.pushString(name);
    });

    handlers.set(Opcodes.NC_PARAM, (ctx) => {
        const paramId = ctx.intStack[--ctx.intStackSize];
        const npcId = ctx.intStack[--ctx.intStackSize];
        const param = ctx.paramTypeLoader?.load(paramId);
        const npc = ctx.npcTypeLoader?.load(npcId);
        if (param && npc && npc.params) {
            const val = npc.params.get(paramId);
            if (param.isString()) {
                ctx.pushString(typeof val === "string" ? val : param.defaultString || "");
            } else {
                ctx.pushInt(typeof val === "number" ? val : param.defaultInt || 0);
            }
        } else {
            if (param?.isString()) {
                ctx.pushString(param.defaultString || "");
            } else {
                ctx.pushInt(param?.defaultInt ?? 0);
            }
        }
    });

    // === LocType ===
    handlers.set(Opcodes.LC_NAME, (ctx) => {
        const locId = ctx.intStack[--ctx.intStackSize];
        const name = ctx.locTypeLoader?.load(locId)?.name ?? "";
        ctx.pushString(name);
    });

    handlers.set(Opcodes.LC_PARAM, (ctx) => {
        const paramId = ctx.intStack[--ctx.intStackSize];
        const locId = ctx.intStack[--ctx.intStackSize];
        const param = ctx.paramTypeLoader?.load(paramId);
        const loc = ctx.locTypeLoader?.load(locId);
        if (param && loc && loc.params) {
            const val = loc.params.get(paramId);
            if (param.isString()) {
                ctx.pushString(typeof val === "string" ? val : param.defaultString || "");
            } else {
                ctx.pushInt(typeof val === "number" ? val : param.defaultInt || 0);
            }
        } else {
            if (param?.isString()) {
                ctx.pushString(param.defaultString || "");
            } else {
                ctx.pushInt(param?.defaultInt ?? 0);
            }
        }
    });

    // === StructType ===
    handlers.set(Opcodes.STRUCT_PARAM, (ctx) => {
        const paramId = ctx.intStack[--ctx.intStackSize];
        const structId = ctx.intStack[--ctx.intStackSize];
        const param = ctx.paramTypeLoader?.load(paramId);

        // The gamemode's struct overrides (`client_data`).
        const gamemodeOverride = getStructParamOverride(structId, paramId);
        if (param && gamemodeOverride !== undefined) {
            if (param.isString()) {
                ctx.pushString(typeof gamemodeOverride === "string" ? gamemodeOverride : param.defaultString || "");
            } else {
                ctx.pushInt(typeof gamemodeOverride === "number" ? gamemodeOverride : param.defaultInt || 0);
            }
            return;
        }

        const struct = ctx.structTypeLoader?.load(structId);
        if (param && struct && struct.params) {
            const val = struct.params.get(paramId);
            if (param.isString()) {
                ctx.pushString(typeof val === "string" ? val : param.defaultString || "");
            } else {
                ctx.pushInt(typeof val === "number" ? val : param.defaultInt || 0);
            }
        } else {
            if (param?.isString()) {
                ctx.pushString(param.defaultString || "");
            } else {
                ctx.pushInt(param?.defaultInt ?? 0);
            }
        }
    });

    // === EnumType ===
    // enum(outputType, inputType, enumId, key) - pops 4 values
    handlers.set(Opcodes.ENUM, (ctx) => {
        let key = ctx.intStack[--ctx.intStackSize];
        const enumId = ctx.intStack[--ctx.intStackSize];
        ctx.intStackSize -= 2; // input and output type codes

        const enumType = ctx.enumTypeLoader?.load(enumId);
        // The gamemode's enum overrides (`client_data`): prepended entries, shifted cache keys.
        const gamemodeKey = enumType?.outputType === "s" ? undefined : getEnumKeyOverride(enumId, key, enumType);
        if (gamemodeKey && "value" in gamemodeKey) {
            ctx.pushInt(gamemodeKey.value);
            return;
        }
        if (gamemodeKey) key = gamemodeKey.key;

        if (enumType?.outputType === "s") {
            if (enumType.stringValues) {
                const idx = enumType.keys?.indexOf(key) ?? -1;
                const result =
                    idx >= 0 ? enumType.stringValues[idx] : (enumType.defaultString ?? "null");
                ctx.pushString(result);
            } else {
                ctx.pushString(enumType.defaultString ?? "null");
            }
        } else {
            if (enumType?.intValues) {
                const idx = enumType.keys?.indexOf(key) ?? -1;
                const result = idx >= 0 ? enumType.intValues[idx] : (enumType.defaultInt ?? -1);
                ctx.pushInt(result);
            } else {
                ctx.pushInt(enumType?.defaultInt ?? -1);
            }
        }
    });

    handlers.set(Opcodes.ENUM_STRING, (ctx) => {
        const key = ctx.intStack[--ctx.intStackSize];
        const enumId = ctx.intStack[--ctx.intStackSize];

        const enumType = ctx.enumTypeLoader?.load(enumId);
        if (enumType && enumType.stringValues) {
            const idx = enumType.keys?.indexOf(key) ?? -1;
            ctx.pushString(
                idx >= 0 ? enumType.stringValues[idx] : (enumType.defaultString ?? "null"),
            );
        } else {
            ctx.pushString(enumType?.defaultString ?? "null");
        }
    });

    handlers.set(Opcodes.ENUM_GETOUTPUTCOUNT, (ctx) => {
        const enumId = ctx.intStack[--ctx.intStackSize];

        const enumType = ctx.enumTypeLoader?.load(enumId);
        ctx.pushInt(getEnumCountOverride(enumId, enumType) ?? enumType?.outputCount ?? 0);
    });

    // === Map Element Category ===
    handlers.set(Opcodes.MEC_TEXT, (ctx) => {
        const mecId = ctx.intStack[--ctx.intStackSize];
        ctx.pushString(ctx.mapElementTypeLoader?.load(mecId)?.name ?? "");
    });

    handlers.set(Opcodes.MEC_TEXTSIZE, (ctx) => {
        const mecId = ctx.intStack[--ctx.intStackSize];
        ctx.pushInt(ctx.mapElementTypeLoader?.load(mecId)?.textSize ?? 0);
    });

    handlers.set(Opcodes.MEC_CATEGORY, (ctx) => {
        const mecId = ctx.intStack[--ctx.intStackSize];
        ctx.pushInt(ctx.mapElementTypeLoader?.load(mecId)?.category ?? -1);
    });

    handlers.set(Opcodes.MEC_SPRITE, (ctx) => {
        const mecId = ctx.intStack[--ctx.intStackSize];
        ctx.pushInt(ctx.mapElementTypeLoader?.load(mecId)?.spriteId ?? -1);
    });
}
