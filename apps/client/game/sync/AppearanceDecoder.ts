/**
 * Binary Appearance Decoder
 *
 * Decodes the player appearance block. Slot, kit, colour and head icon layout come from the
 * pack's appearance schema (OSRS by default, the counts below).
 *
 * Binary format:
 * 1. gender (byte)
 * 2. head icons (one signed byte each, in schema order; OSRS: skull, prayer)
 * 4. equipment array (12 slots, variable length)
 * 5. secondary equipment array (12 slots)
 * 6. body colors (5 bytes)
 * 7. Animation sequences (7 unsigned shorts): idle, turnLeft, walk, walkBack, walkLeft, walkRight, run
 * 8. username (null-terminated CP1252 string)
 * 9. combatLevel (byte)
 * 10. skillLevel (unsigned short)
 * 11. isHidden (byte)
 * 12. color/texture override flags (unsigned short)
 * 13. actions (3 null-terminated strings)
 * 14. final byte
 * 15. custom ammo quantity (signed int)
 * 16. custom ammo item id (signed int)
 * 17. custom weapon quantity (signed int)
 */

import { type AppearanceSchema, getAppearanceSchema } from "./AppearanceSchema";

// CP1252 decoding map (reverse of encoding)
const CP1252_DECODE: Record<number, number> = {
    0x80: 0x20ac,
    0x82: 0x201a,
    0x83: 0x0192,
    0x84: 0x201e,
    0x85: 0x2026,
    0x86: 0x2020,
    0x87: 0x2021,
    0x88: 0x02c6,
    0x89: 0x2030,
    0x8a: 0x0160,
    0x8b: 0x2039,
    0x8c: 0x0152,
    0x8e: 0x017d,
    0x91: 0x2018,
    0x92: 0x2019,
    0x93: 0x201c,
    0x94: 0x201d,
    0x95: 0x2022,
    0x96: 0x2013,
    0x97: 0x2014,
    0x98: 0x02dc,
    0x99: 0x2122,
    0x9a: 0x0161,
    0x9b: 0x203a,
    0x9c: 0x0153,
    0x9e: 0x017e,
    0x9f: 0x0178,
};

/**
 * Decoded appearance data.
 */
export interface DecodedAppearance {
    npcTypeId?: number;
    gender: number;
    headIconPk: number;
    headIconPrayer: number;
    /** Every head icon the schema carries, by name. */
    headIcons: Record<string, number>;
    equipment: number[];
    secondaryEquipment: number[];
    colors: number[];
    kits: number[];
    anim: {
        idle: number;
        turnLeft: number;
        turnRight: number;
        walk: number;
        walkBack: number;
        walkLeft: number;
        walkRight: number;
        run: number;
    };
    name: string;
    combatLevel: number;
    skillLevel: number;
    isHidden: boolean;
    actions: [string, string, string];
    ammoQuantity: number;
    weaponQuantity: number;
    ammoItemId: number;
}

/**
 * Binary buffer reader for appearance decoding.
 */
class AppearanceReader {
    private offset = 0;

    constructor(private buffer: Uint8Array) {}

    readByte(): number {
        if (this.offset >= this.buffer.length) return 0;
        const value = this.buffer[this.offset++] & 0xff;
        return value > 127 ? value - 256 : value;
    }

    readUnsignedByte(): number {
        return this.readByte() & 0xff;
    }

    readUnsignedShort(): number {
        const high = this.readUnsignedByte();
        const low = this.readUnsignedByte();
        return ((high << 8) | low) & 0xffff;
    }

    readInt(): number {
        const b0 = this.readUnsignedByte();
        const b1 = this.readUnsignedByte();
        const b2 = this.readUnsignedByte();
        const b3 = this.readUnsignedByte();
        return (b0 << 24) | (b1 << 16) | (b2 << 8) | b3 | 0;
    }

    readStringCp1252NullTerminated(): string {
        const chars: string[] = [];
        while (this.offset < this.buffer.length) {
            const byte = this.readUnsignedByte();
            if (byte === 0) break;
            const mapped = CP1252_DECODE[byte];
            const codePoint = mapped !== undefined ? mapped : byte;
            chars.push(String.fromCodePoint(codePoint));
        }
        return chars.join("");
    }

    hasMore(): boolean {
        return this.offset < this.buffer.length;
    }
}

/**
 * Decode equipment slot value: a 0 high byte is empty, else `kit + bases.kit` or
 * `item + bases.item` (OSRS: 256 and 512).
 */
function decodeEquipmentSlot(reader: AppearanceReader, bases: { kit: number; item: number }): {
    type: "empty" | "kit" | "item";
    value: number;
} {
    const high = reader.readUnsignedByte();
    if (high === 0) {
        return { type: "empty", value: -1 };
    }
    const low = reader.readUnsignedByte();
    const value = (high << 8) | low;

    if (value >= bases.item) {
        return { type: "item", value: value - bases.item };
    } else if (value >= bases.kit) {
        return { type: "kit", value: value - bases.kit };
    }
    return { type: "empty", value: -1 };
}

/**
 * Decode animation sequence value.
 * OSRS uses 65535 to represent -1 (no animation).
 */
function decodeAnimSequence(value: number): number {
    return value === 65535 ? -1 : value;
}

/**
 * Decode player appearance from OSRS binary format.
 */
export function decodeAppearanceBinary(
    buffer: Uint8Array,
    schema: AppearanceSchema = getAppearanceSchema(),
): DecodedAppearance | null {
    if (!buffer || buffer.length < 10) {
        return null;
    }

    try {
        const reader = new AppearanceReader(buffer);

        // 1. Gender (byte)
        const gender = reader.readUnsignedByte();

        // 2. Head icons (signed bytes, -1 = none)
        const headIcons: Record<string, number> = {};
        for (const icon of schema.headIcons) headIcons[icon] = reader.readByte();
        const headIconPk = headIcons.skull ?? -1;
        const headIconPrayer = headIcons.prayer ?? -1;

        // 4. Equipment array, indexed by equipment slot
        const wireSlots = schema.slots.length;
        const equipSlots = Math.max(wireSlots, ...schema.slots.map((s) => (s.equip ?? -1) + 1));
        const equipment: number[] = new Array(equipSlots).fill(-1);
        const kits: number[] = new Array(schema.kits).fill(-1);

        // The same fallback as the engine's encoder for bases that would not round-trip.
        const declared = schema.slotBases;
        const bases =
            declared && declared.kit >= 256 && declared.item > declared.kit
                ? declared
                : { kit: 256, item: 512 };
        let npcTypeId: number | undefined;
        for (let slot = 0; slot < wireSlots; slot++) {
            const result = decodeEquipmentSlot(reader, bases);

            // Special case: NPC transform (slot 0 == 65535)
            if (slot === 0 && result.type === "item" && result.value === 65535 - bases.item) {
                npcTypeId = reader.readUnsignedShort();
                break;
            }

            const target = schema.slots[slot];
            if (result.type === "item" && target.equip != null) {
                equipment[target.equip] = result.value;
            } else if (result.type === "kit" && target.kit != null) {
                kits[target.kit] = result.value;
            }
        }

        // 5. Secondary equipment array (12 slots)
        const secondaryEquipment: number[] = new Array(wireSlots).fill(-1);
        for (let slot = 0; slot < wireSlots; slot++) {
            const result = decodeEquipmentSlot(reader, bases);
            if (result.type === "item") {
                secondaryEquipment[slot] = result.value;
                // A transformed primary composition is replaced by the sentinel;
                // retain the real worn inventory from the secondary composition.
                const target = schema.slots[slot];
                if (npcTypeId !== undefined && target.equip != null) equipment[target.equip] = result.value;
            }
        }

        // 6. Body colors (5 bytes)
        const colors: number[] = [];
        for (let i = 0; i < schema.colors; i++) {
            colors.push(reader.readUnsignedByte());
        }

        // 7. Animation sequences (7 unsigned shorts)
        const idle = decodeAnimSequence(reader.readUnsignedShort());
        const turnLeft = decodeAnimSequence(reader.readUnsignedShort());
        const turnRight = turnLeft; // OSRS copies turnLeft to turnRight
        const walk = decodeAnimSequence(reader.readUnsignedShort());
        const walkBack = decodeAnimSequence(reader.readUnsignedShort());
        const walkLeft = decodeAnimSequence(reader.readUnsignedShort());
        const walkRight = decodeAnimSequence(reader.readUnsignedShort());
        const run = decodeAnimSequence(reader.readUnsignedShort());

        // 8. Username (null-terminated CP1252 string)
        const name = reader.readStringCp1252NullTerminated();

        // 9. Combat level (byte)
        const combatLevel = reader.readUnsignedByte();

        // 10. Skill level (unsigned short)
        const skillLevel = reader.readUnsignedShort();

        // 11. isHidden (byte)
        const isHidden = reader.readUnsignedByte() === 1;

        // 12. Color/texture override flags (unsigned short)
        const overrideFlags = reader.readUnsignedShort();

        // If override flags are set, skip the override data
        // (We're not implementing appearance overrides for now)
        if (overrideFlags > 0 && overrideFlags !== 32768) {
            for (let slot = 0; slot < wireSlots; slot++) {
                const hasBit = (overrideFlags >> (12 - slot)) & 1;
                if (hasBit === 1) {
                    // Skip override data for this slot
                    // The format is complex, so we'll skip based on equipment
                    // For now, just read and discard some bytes
                    reader.readUnsignedShort(); // Simplified - actual format is more complex
                }
            }
        }

        // 13. Actions (3 null-terminated strings)
        const actions: [string, string, string] = [
            reader.readStringCp1252NullTerminated(),
            reader.readStringCp1252NullTerminated(),
            reader.readStringCp1252NullTerminated(),
        ];

        // 14. Final byte (we can ignore this)
        if (reader.hasMore()) {
            reader.readByte();
        }

        // 15. Project extension: equipped ammo quantity for local equipment inventory sync.
        const ammoQuantity = reader.hasMore() ? Math.max(0, reader.readInt()) : 0;

        // 16. Project extension: equipped ammo item id. Carried separately from the 12-slot
        // composition format so the worn inventory can show the equipped ammo stack.
        const ammoItemId = reader.hasMore() ? reader.readInt() : -1;
        const weaponQuantity = reader.hasMore() ? Math.max(0, reader.readInt()) : 1;

        return {
            npcTypeId,
            gender,
            headIconPk,
            headIconPrayer,
            headIcons,
            equipment,
            secondaryEquipment,
            colors,
            kits,
            anim: {
                idle,
                turnLeft,
                turnRight,
                walk,
                walkBack,
                walkLeft,
                walkRight,
                run,
            },
            name,
            combatLevel,
            skillLevel,
            isHidden,
            actions,
            ammoQuantity,
            weaponQuantity,
            ammoItemId,
        };
    } catch (err) {
        console.warn("[AppearanceDecoder] Failed to decode binary appearance", err);
        return null;
    }
}
