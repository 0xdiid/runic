// The pack's appearance block layout (the server's `appearance_schema` on entry). The default
// is the OSRS table, used until entry and for a pack that declares none.
import type { AppearanceSchema } from "@runic/protocol/wire";

export type { AppearanceSchema };

const slot = (equip?: number, kit?: number) => ({ equip, kit });

export const OSRS_APPEARANCE_SCHEMA: AppearanceSchema = {
    slots: [
        slot(0),
        slot(1),
        slot(2),
        slot(3),
        slot(4, 2),
        slot(5),
        slot(undefined, 3),
        slot(6, 5),
        slot(undefined, 0),
        slot(7, 4),
        slot(8, 6),
        slot(undefined, 1),
    ],
    genders: 2,
    kits: 7,
    colors: 5,
    headIcons: ["skull", "prayer"],
    ammoSlot: 10,
    weaponSlot: 3,
};

let schema: AppearanceSchema = OSRS_APPEARANCE_SCHEMA;

export function setAppearanceSchema(next: AppearanceSchema): void {
    schema = next;
}

export function getAppearanceSchema(): AppearanceSchema {
    return schema;
}

/** Appearance slots exist even when a game has no built-in worn inventory UI. */
export function appearanceEquipmentSlots(minimum = 0): number {
    return Math.max(minimum, 0, (schema.ammoSlot ?? -1) + 1, (schema.weaponSlot ?? -1) + 1,
        ...schema.slots.map(slot => (slot.equip ?? -1) + 1));
}
