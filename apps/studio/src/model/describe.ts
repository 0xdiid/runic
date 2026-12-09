// An op in plain words for the History tab and toasts ("moved Desk", "painted 3 floor tiles"). `room` is
// the room the op applies to (index-based ops name the object they point at); `name` maps a library key
// to its display name.

import type { Op } from "./ops.ts";
import type { Room } from "./room.ts";

const FACE = ["south", "west", "north", "east"];

export function describeOp(op: Op, room: Room | null, name: (key: string) => string = (k) => k): string {
    const at = (i: number, t?: { object: string }) => name((t ?? room?.placements[i])?.object ?? "something");
    switch (op.type) {
        case "place":
        case "insert":
            return `placed ${name(op.placement.object)}`;
        case "remove":
            return `removed ${at(op.index, op.target)}`;
        case "move":
            return `moved ${at(op.index, op.target)}`;
        case "rotate":
            return `turned ${at(op.index, op.target)} to face ${FACE[op.rot]}`;
        case "setShape":
            return `reshaped ${at(op.index, op.target)}`;
        case "setFloor": {
            const n = op.tiles.length;
            return op.tiles.every((t) => t.floor === null) ? `cleared ${n} floor tile${n === 1 ? "" : "s"}` : `painted ${n} floor tile${n === 1 ? "" : "s"}`;
        }
        case "setFloorDefault":
            return `changed the floor to ${op.floor}`;
        case "setShell":
            return "changed the outer walls";
        case "setBoundary":
            return op.boundary === "none" ? "opened the room to the outside" : op.boundary === "partial" ? `walled ${op.shellSides?.length ?? 0} side${op.shellSides?.length === 1 ? "" : "s"}` : "walled the room all round";
        case "setOutdoor":
            return op.outdoor === null ? "made the room indoor" : room?.outdoor ? "changed the sky and ground" : "made the room outdoor";
        case "setHeights": {
            const n = op.tiles.length;
            return `reshaped the ground on ${n} tile${n === 1 ? "" : "s"}`;
        }
        case "setFlags": {
            const what = at(op.index, op.target);
            if (op.walkable === true) return `made ${what} walk-through`;
            if (op.walkable === false) return `made ${what} block walking`;
            return `changed how ${what} blocks`;
        }
        case "setSpawn":
            return room && room.spawn.x === op.spawn.x && room.spawn.y === op.spawn.y ? `turned the arrival point to face ${op.spawn.facing}` : "moved the arrival point";
        case "setSpecial":
            return op.special === null ? "removed a line players read" : `wrote what players read at ${op.special.x}, ${op.special.y}`;
        case "setNarration":
            return "edited the arrival text";
        case "addExit":
        case "insertExit":
            return "added a door";
        case "setExit":
            return `edited the door "${op.exit.name}"`;
        case "removeExit":
            return "removed a door";
        case "setNotes":
            return "edited the notes";
        case "setName":
            return `renamed the room "${op.name}"`;
        case "setStatus":
            return `set the status to ${op.status}`;
        case "setUnreachableOk":
            return "marked tiles as fine to leave unreachable";
        case "resize": {
            const grew = !!room && op.w * op.h > room.size.w * room.size.h;
            return `${grew ? "grew" : "trimmed"} the room to ${op.w} x ${op.h}`;
        }
        case "setVista":
            return op.vista === null ? "removed the vista" : room?.vista ? "changed the vista" : "gave the room a vista";
        case "batch": {
            if (op.ops.length && op.ops[0].type === "resize") return describeOp(op.ops[0], room, name);
            if (op.ops.length && op.ops[op.ops.length - 1].type === "resize" && op.ops.every((o) => o.type !== "place")) return describeOp(op.ops[op.ops.length - 1], room, name);
            if (op.ops.length === 1) return describeOp(op.ops[0], room, name);
            const places = op.ops.filter((o) => o.type === "place");
            if (places.length === 1 && op.ops.every((o) => o.type === "place" || o.type === "remove")) return describeOp(places[0], room, name);
            return `made ${op.ops.length} changes`;
        }
    }
}
