// @test-environment: unit
// The entry frame's client_data loads the gamemode's struct and enum overrides, which the CS2
// struct_param, enum and enum_getoutputcount ops answer before the cache.
import assert from "node:assert/strict";

import { encodeDownstream } from "@runic/protocol/wire";
import { encodeWith } from "@runic/protocol/wireRuntime";

import { getWorldLocChanges } from "../common/gamemode/GamemodeContentStore";
import { handleDownstream } from "../network/serverConnection/handlers/frame";
import { registerConfigOps } from "../rs/cs2/handlers/ConfigOps";
import { Opcodes } from "../rs/cs2/Opcodes";

const empty = { tick: 1, time: 0, vars: [], ui: [], chat: [], world: [], receipts: [], inventories: [] };
const clientData = {
    type: "client_data",
    payload: {
        structs: [{ id: 90100, params: [{ param: 2028, text: "Defeat a Man." }, { param: 873, int: 7 }] }],
        // Challenges keyed from 1: one new entry, and it replaces cache entry 1177.
        enums: [
            { id: 5695, firstKey: 1, prepend: [90100], remove: [1177] },
            // A replaced enum keeps no cache entry.
            { id: 5700, firstKey: 0, prepend: [7, 8], remove: [], replace: true },
        ],
        locChanges: [{ oldId: 1, newId: 2, x: 3222, y: 3218, level: 0 }],
        locSpawns: [],
        terrain: [],
    },
};
handleDownstream(encodeWith(encodeDownstream, { type: "frame", payload: { ...empty, events: [clientData] } } as any), () => true);
assert.equal(getWorldLocChanges()[0].newId, 2);

const handlers = new Map<number, (ctx: any) => void>();
registerConfigOps(handlers as any);
const cacheEnum = { outputType: "i", outputCount: 3, keys: [1, 2, 3], intValues: [1177, 1178, 1179], defaultInt: -1 };
const run = (op: number, ints: number[]) => {
    const out: (number | string)[] = [];
    const ctx = {
        intStack: [...ints],
        intStackSize: ints.length,
        pushInt: (v: number) => out.push(v),
        pushString: (v: string) => out.push(v),
        paramTypeLoader: { load: (id: number) => ({ isString: () => id === 2028, defaultString: "", defaultInt: 0 }) },
        structTypeLoader: { load: () => ({ params: new Map() }) },
        enumTypeLoader: { load: () => cacheEnum },
    };
    handlers.get(op)!(ctx);
    return out[0];
};
assert.equal(run(Opcodes.STRUCT_PARAM, [90100, 2028]), "Defeat a Man.");
assert.equal(run(Opcodes.STRUCT_PARAM, [90100, 873]), 7);
assert.equal(run(Opcodes.ENUM_GETOUTPUTCOUNT, [5695]), 3);
const at = (key: number) => run(Opcodes.ENUM, [105, 105, 5695, key]);
assert.deepEqual([at(1), at(2), at(3), at(4)], [90100, 1178, 1179, -1]);
assert.equal(run(Opcodes.ENUM_GETOUTPUTCOUNT, [5700]), 2);
assert.deepEqual([0, 1, 2].map((key) => run(Opcodes.ENUM, [105, 105, 5700, key])), [7, 8, -1]);
console.log("client_data overrides structs and enums for CS2");
