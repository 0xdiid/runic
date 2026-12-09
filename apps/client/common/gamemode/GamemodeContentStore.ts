import type { CustomItem, ServerMessage } from "@runic/protocol/wire";

let customItems = new Map<number, CustomItem>();

/** The pack's custom items (the server's `custom_items` on entry); replaces any registered. */
export function registerCustomItems(items: CustomItem[]): void {
    customItems = new Map(items.map((item) => [item.id, item]));
}

export function getCustomItem(id: number): CustomItem | undefined {
    return customItems.get(id);
}

/** The highest custom item id, 0 for none. */
export function maxCustomItemId(): number {
    return Math.max(0, ...customItems.keys());
}

type ClientData = Extract<ServerMessage, { type: "client_data" }>["payload"];
type EnumLike = { keys?: number[]; intValues?: number[]; outputCount?: number };

let structs = new Map<number, Map<number, number | string>>();
let enums = new Map<number, ClientData["enums"][number]>();
let world: Pick<ClientData, "locChanges" | "locSpawns" | "terrain"> = {
    locChanges: [],
    locSpawns: [],
    terrain: [],
};

/** The gamemode's datasets (the server's `client_data` on entry); replaces any loaded. */
export function setClientData(data: ClientData): void {
    structs = new Map(
        data.structs.map((s) => [s.id, new Map(s.params.map((p) => [p.param, p.text ?? p.int ?? 0]))]),
    );
    enums = new Map(data.enums.map((e) => [e.id, e]));
    world = { locChanges: data.locChanges, locSpawns: data.locSpawns, terrain: data.terrain };
}

export function getStructParamOverride(structId: number, paramId: number): number | string | undefined {
    return structs.get(structId)?.get(paramId);
}

/** The cache entries an override keeps, in key order, from its first key on. */
function keptEntries(o: ClientData["enums"][number], e: EnumLike | undefined): number[] {
    const keys = e?.keys ?? [];
    const remove = new Set(o.remove);
    return keys.filter((k, i) => k >= o.firstKey && !remove.has(e!.intValues?.[i] ?? -1));
}

export function getEnumCountOverride(enumId: number, e: EnumLike | undefined): number | undefined {
    const o = enums.get(enumId);
    if (!o) return undefined;
    if (o.replace) return o.prepend.length;
    const removed = (e?.intValues ?? []).filter((v) => o.remove.includes(v)).length;
    return (e?.outputCount ?? 0) + o.prepend.length - removed;
}

/** `{ value }` for a prepended entry (-1 past a replaced enum's end), else the cache key that now answers `key`. */
export function getEnumKeyOverride(
    enumId: number,
    key: number,
    e: EnumLike | undefined,
): { value: number } | { key: number } | undefined {
    const o = enums.get(enumId);
    if (!o || key < o.firstKey) return undefined;
    const at = key - o.firstKey;
    if (at < o.prepend.length) return { value: o.prepend[at] };
    if (o.replace) return { value: -1 };
    const kept = keptEntries(o, e);
    return { key: kept[at - o.prepend.length] ?? -1 };
}

export function getWorldLocChanges(): ClientData["locChanges"] {
    return world.locChanges;
}

export function getWorldLocSpawns(): ClientData["locSpawns"] {
    return world.locSpawns;
}

export function getWorldTerrainOverrides(): ClientData["terrain"] {
    return world.terrain;
}
