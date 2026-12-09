import type { RecipeExchange } from "@runic/kit/exchange";
// World format 2 (ADR 0017; docs/mvd/WORLD-EDITOR-BEHAVIOUR-SPEC.md §4.3) as TypeScript: rooms/<slug>/content.json
// and the world/ definitions. The JSON schema is rooms/schema/content.schema.json (one $defs entry per document
// kind); these types follow it. Pure types, no runtime: the editor and the service import them as the editor
// already imports vista.ts.


// ---- common -------------------------------------------------------------------------------------------
/** ^[a-z][a-z0-9-]{1,47}$ */
export type Id = string;
/** an Id, optionally with one dotted segment: "quiet-spring.prayed" */
export type VarId = string;
/** a library object key (assets/src/objects), e.g. "drawerChest" */
export type ObjectKey = string;
/** a key of world.json skills, e.g. "strength" */
export type SkillKey = string;
/** plain text, at most 200 characters (rule `text`); the renderer wraps it at 48 characters */
export type Text = string;
export type Lines = Text | Text[];
/** room-local, like room.json */
export type Tile = { x: number; y: number };
/** an Id, local to its script */
export type NodeId = string;

// ---- conditions: when something is allowed (a superset of Runic's Requirement) -------------------------
export type CondSkill = { skill: SkillKey; level: number; base?: boolean };
export type CondHas = { has: Id; qty?: number; worn?: boolean };
/** exactly one comparator; at / from / before name steps of that quest */
export type CondQuest = { quest: Id; started?: boolean; done?: boolean; at?: Id; from?: Id; before?: Id };
/** default is: true */
export type CondFlag = { flag: VarId; is?: boolean };
export type CondVar = { var: VarId; min?: number; max?: number; eq?: number };
export type CondQuestPoints = { questPoints: number };
export type Condition = CondSkill | CondHas | CondQuest | CondFlag | CondVar | CondQuestPoints | { all: Condition[] } | { any: Condition[] } | { not: Condition };

// ---- effects: the ONLY things that change state; one `do` step is one transaction ----------------------
export type Effect =
    | { give: Id; qty?: number }
    | { take: Id; qty?: number }
    | { set: VarId; to: number | boolean }
    | { add: VarId; by: number }
    | { stage: Id; to: Id }
    | { complete: Id }
    | { xp: SkillKey; amount: number }
    | { swap: Id; to: ObjectKey | null; for?: "player" }
    | { spawn: Id; at: Tile; qty?: number }
    | { call: string; args?: Record<string, string | number | boolean> };

/** One committed production unit, repeated at authored tick intervals. */
export interface Recipe {
    exchange: RecipeExchange<Id, never>;
    requires?: Condition;
    /** Shared room-local resource, scoped by the runtime world instance. */
    resource?: { id: Id; respawn: number };
    xp?: Array<{ skill: SkillKey; amount: number }>;
    effects?: Effect[];
    count?: number;
    interval?: number;
}

// ---- steps: what the player sees and does, in order --------------------------------------------------
/** echo (default true): the player says it; if: only shown when true */
export type Choice = { text: Text; goto?: NodeId; if?: Condition; echo?: boolean };
export type Step =
    | { say: Lines; who?: "npc" | "player" | Id }
    | { message: Lines }
    | { show: Id; text: Text }
    | { choose: Choice[]; title?: Text }
    | { do: Effect[] }
    | { produce: Recipe }
    /** a branch with no target falls through to the next step */
    | { if: Condition; then?: NodeId; else?: NodeId }
    | { goto: NodeId }
    /** continue in another conversation (tail call) */
    | { play: Id }
    /** Simulation ticks, object scripts only; duration is game-configured. */
    | { wait: number };

// ---- scripts: flat graphs; a conversation and an object's op body have the same shape ------------------
export type Script = { start: NodeId; nodes: Record<NodeId, Step[]> };
/** Step[] is shorthand for one node "start" */
export type Body = Step[] | Script | { dialogue: Id; node?: NodeId };

// ---- things ----------------------------------------------------------------------------------------------
/** label is the menu text ("Open") */
export type Op = { label: Text; if?: Condition; otherwise?: Text; run: Body };
export type ItemOn = { item: Id; if?: Condition; otherwise?: Text; run: Body };

/** content.json objects[<placement id>] */
export type ObjectBehaviour = {
    /** This placement's displayed name; the reusable library object's name is the fallback. */
    name?: Text;
    /** each label must be in the object's actions, or in `menu` */
    ops?: Op[];
    itemOn?: ItemOn[];
    examine?: Text;
    /** at most 5: this placement's own menu (allocates a variant loc definition) */
    menu?: Text[];
};

export type Facing = "north" | "east" | "south" | "west";

/** world/npcs/<id>.json */
export type NpcDef = {
    schema: 1;
    id: Id;
    name: Text;
    examine: Text;
    /** policy (open decision 1): a preset look, or `{ base: "psx", … }`, the archived Armoury's part-swap look (tag archive/pre-runic-handoff-2026-10-24), loadable data that nothing here draws */
    look: { base: "humanoid" | "creature"; preset: Id } | { base: "psx"; [k: string]: unknown };
    /** a conversation id */
    talk?: Id;
    ops?: Op[];
    itemOn?: ItemOn[];
    size?: 1 | 2;
};
/** content.json npcs[<spawn id>] */
export type NpcSpawn = {
    npc: Id;
    x: number;
    y: number;
    facing?: Facing;
    /** tiles, 0..5; default 0 */
    wander?: number;
    /** only players for whom this holds see them (a quest NPC) */
    if?: Condition;
    /** overrides the definition's conversation here */
    talk?: Id;
};

/** world/items/<id>.json */
export type ItemDef = {
    schema: 1;
    id: Id;
    name: Text;
    examine: Text;
    /** a DSL object drawn on the ground and as the inventory icon */
    model: ObjectKey;
    stackable?: boolean;
    /** default true; quest items usually false */
    droppable?: boolean;
    /** inventory ops: "Read", "Drink" */
    ops?: Op[];
    /** this item used on another item */
    on?: ItemOn[];
};
/** content.json items[<spawn id>]; Take is implicit */
export type GroundItem = { item: Id; x: number; y: number; qty?: number; if?: Condition };

/** content.json zones[<id>], inclusive */
export type Zone = { x0: number; y0: number; x1: number; y1: number };
/** content.json triggers[<id>] */
export type Trigger = {
    /** enter/leave a zone; arrive: enter the room */
    on: "enter" | "leave" | "arrive";
    zone?: Id;
    if?: Condition;
    /** sugar: `if not flag` and `set flag` at the end */
    once?: VarId;
    run: Body;
};

/** world/quests/<id>.json */
export type Quest = {
    schema: 1;
    id: Id;
    name: Text;
    /** the quest list's "start by…" line */
    startHint: Text;
    /** to be offered at all */
    requires?: Condition[];
    /** in order; earlier steps' lines are struck through */
    steps: Array<{ id: Id; journal: Text[] }>;
    done: { journal: Text[] };
    rewards: { questPoints?: number; xp?: Array<{ skill: SkillKey; amount: number }>; items?: Array<{ item: Id; qty?: number }>; text?: Text[] };
};
/** content.json dialogue[<id>] (used only here) */
export type Conversation = Script & { id: Id; speaker?: Id };
/** world/dialogue/<id>.json */
export type DialogueFile = Conversation & { schema: 1 };
/** world/vars.json vars[<id>]; scope: player */
export type VarDecl = { kind: "flag" | "count"; note: Text; max?: number };
export type VarsFile = { schema: 1; vars: Record<VarId, VarDecl> };

/** rooms/<slug>/content.json */
export type RoomContent = {
    schema: 1;
    /** the slug */
    room: string;
    /** keyed by placement id */
    objects?: Record<Id, ObjectBehaviour>;
    npcs?: Record<Id, NpcSpawn>;
    items?: Record<Id, GroundItem>;
    zones?: Record<Id, Zone>;
    triggers?: Record<Id, Trigger>;
    /** conversations used only here */
    dialogue?: Record<Id, Conversation>;
};

/** a world.json skill: runic is Runic's SkillId name, chain the Skills contract key; trainable defaults to true */
export type SkillDef = { name: Text; runic: string; chain?: string; trainable?: boolean };
/** world/world.json (policy) */
export type WorldManifest = {
    schema: 1;
    format: 2;
    skills: Record<SkillKey, SkillDef>;
    /** the `call` names an engine must provide */
    hooks: string[];
    limits: { nodesPerScript: number; opsPerObject: number; npcsPerRoom: number };
    notes?: string;
};

/** world/ids.lock.json: generated by the build, append-only, never hand-edited (spec §4.2) */
export type IdsLock = {
    schema: 1;
    npcs?: Record<Id, number>;
    items?: Record<Id, number>;
    vars?: Record<VarId, number>;
    /** "<object key>|<menu labels joined by |>" -> loc id */
    locVariants?: Record<string, number>;
    quests?: Record<Id, { varp?: number; stages: Record<Id, number>; done: number }>;
};

/** Everything under world/, loaded (content/load.ts). Absent world/: format 1, and every map is empty. */
export type World = {
    /** null: no world/ (format 1) */
    manifest: WorldManifest | null;
    items: Map<Id, ItemDef>;
    npcs: Map<Id, NpcDef>;
    quests: Map<Id, Quest>;
    dialogue: Map<Id, DialogueFile>;
    vars: Map<VarId, VarDecl>;
    lock: IdsLock;
};
