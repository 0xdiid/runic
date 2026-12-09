# World editor: behaviour authoring (B1–B7): specification

> **Handoff note (2026-10-24).** Kept as history. Paths it names under `docs/research/`, `docs/north-star/`,
> `contracts/` (except `contracts/mvd/deployments/11011.json`), `tools/` (except `tools/cache-build`), the humanoid
> character pipeline and other ADRs were removed in the Runic handoff cleanup and are in the tag
> `archive/pre-runic-handoff-2026-10-24`.

Status: **proposed** 2026-10-22 (ADR 0017, Proposed). Builds on `docs/mvd/WORLD-EDITOR-V2-SPEC.md` (W1–W6;
W1–W4 built), ADR 0007 (mechanism below the hook, policy above it), ADR 0014 (editor v2), ADR 0015 (the
adventure world), ADR 0016 (open rooms).

The builder authors geometry today. This spec adds **behaviour**: things you can use, people you can talk to,
things you can carry, gates, per-player memory, conversations, quests with a journal, and areas that react when
you walk in. The format is data and engine-neutral. Every concept in it maps one to one onto a Runic rune, hook
or Spellbook component, so when Runic lands a room is hydrated into Runic by a thin adapter.

"Observed" means read in code on 2026-10-22. Runic was read at runecopy `origin/claude/runic-content-primitives`
`060ea6d48` ("docs: leftovers status and temporary loc usage"), cited as `runic:<path>:<line>`. "Inference" is
marked.

## 0. Summary of the recommendations

| Question | Recommendation |
|---|---|
| Format shape | **Behaviour lives beside geometry, not inside it.** `rooms/<slug>/room.json` stays schema 1. Its only change is an optional, additive `id` on placements, the same way ADR 0016 added `vista`. Per-room behaviour goes in a new `rooms/<slug>/content.json`. Shared definitions (items, people, quests, shared conversations, declared memory) go in a new top-level `world/`. Together these are **world format 2**. |
| The behaviour model | **Three closed vocabularies plus one graph.** *Conditions* (when something is allowed) are a superset of Runic's `Requirement`. *Effects* (what changes) are a closed list that maps onto Runic's `dispatch` actions and the quest service. *Steps* (what the player sees) map onto Runic's `DialogueStep`. *Scripts* are flat graphs of named nodes joined by `goto`, used both for conversations and for what an object does. Nothing in the format is code; one `call` escape hatch names a registered hook (ADR 0007). |
| Ids | **Slug ids everywhere in the format.** Numeric engine ids (loc, NPC type, item type, varp, quest-stage values) are allocated by the build into an append-only `world/ids.lock.json`, the way object keys already become `61000 + library index`. |
| Runic adapter | **Hydrate at runtime, do not generate code.** One generic Runic component tree (`<WorldContent pack>`) reads the world pack and renders runes. A TSX "eject" generator can come later for hand-tuning. the engine author owns the adapter. |
| Play-test now | **An in-editor behaviour simulator that drives the existing W2 overlay.** A pure TypeScript interpreter (shared by the editor, the service's AI loop and `check`) plays conversations in an editor panel. It keeps a test player's state (skills, carried items, memory, quest steps) and pushes its consequences into the running client through the overlay the client already accepts: loc swaps, NPC stand-ins and `specials` lines. Clicks in the game come back on the existing `moo.draft.pick` message. This needs **no runecopy change**. |
| Validation | **`cache-build check` gains a content pass and a quest-completion search:** dangling references, unreachable or looping conversation nodes, quests that cannot complete from a fresh player, requirements that name unknown skills, items that can be lost before a hand-in. |
| Authority | **Every effect is a named verb with a known home.** The mapping table (§5) says which verbs need the engine author's authoritative backend or `contracts/mvd`, and which are presentation only. Today only `Skills.addXp` exists onchain. |

## 1. The goal and what is out of scope

**Goal.** A room can hold a real adventure beat: an NPC with a conversation, a quest with steps and a journal, a
gated object, an item hand-in, item-on-object, per-player memory and triggers. A builder (an owner) makes it
in the editor with plain words, plays it in Play mode before Runic exists, and later the same files run on
Runic unchanged.

**Out of scope for format 2** (each has a seam, listed in §13):
- combat, drops and monsters;
- chance rolls (they need the beacon of `runic:docs/ARCHITECTURE.md:205`);
- skilling loops (Runic's gathering and production primitives cover these; the format only references them through `call`);
- shops;
- world-shared mutable state (an open door for everyone);
- timed respawn of NPCs;
- custom interfaces.

## 2. Principles

1. **Data, never code** (spec v2 principle 6). Conditions, effects and steps are closed vocabularies. The one extension point, `call`, names a hook from an allow-list the engine registers. An unknown name fails `check`.
2. **Mechanism in the format, policy above it** (ADR 0007).
   - The format provides the mechanism: conditions, effects, steps, scripts, ids.
   - These are policy, outside the format: which skills exist, caps, who may publish, what a `call` hook does, what an NPC looks like, which effects are authoritative and where they settle. They live in `world/world.json`, in the adapter and in the backend.
3. **One concept, one Runic counterpart.** If a format concept has no Runic counterpart, it is either removed or listed as a Runic gap (§5.3) with a proposed addition. The adapter stays thin because the format is shaped like Runic.
4. **State changes are effects, and only effects.** Steps show things, and conditions read state. Only an effect writes. This is the line between presentation and authority: a backend validates effects and nothing else.
5. **Every script is a graph you can check.** Conversations and object scripts are flat node graphs, never nested code. That makes reachability, loops and quest completion statically checkable (§9), and it keeps the AI tool schemas free of recursion (§7.9).
6. **Prologue bundles stay byte-identical.** A room without `content.json` builds exactly as today (ADR 0015 decision 5).

## 3. Survey

### 3.1 Runic in one page

Runic is a React-reconciler layer over the runecopy server engine. Mount registers handlers and spawns
things, unmount releases them, and state flows through a Redux-like store over the engine's existing state
objects. It renders synchronously in the `scripts` tick phase, for determinism (`runic:RUNIC.md:224-227`).

| Layer | What it is | Where |
|---|---|---|
| **Runes** (host elements) | `<loc id at hydrate ops itemOn lifetime replaces>`, `<npc id at name wander respawn hydrate ops itemOn onPreDeath …>`, `<obj id at quantity ops>` (ground item), `<item id ops worn on>` (item type behaviour), `<zone bounds onEnter onExit onStep>`, `<region>`, `<interface>`/`<component>`, `<command>`, `<action>`, `<widget>`, `<ifbutton>` | `runic:apps/server/src/runic/host.ts:44-114,149-194`; mapping from registry calls `runic:docs/PORTING.md:25-52` |
| **Ops** | `ops={{ "pick-from": handler }}`, keyed by the lowercased cache option text. A handler may return a generator (`yield wait(n)`). `event.next` is the handler that held the key before. | `runic:RUNIC.md:243,317-340`; `PORTING.md:54` |
| **Scopes** | A world tree (`mountWorld`) is shared by everyone. A player tree (`mountPlayer`) is rendered once per online player, plus once in a probe scope at boot. | `PORTING.md:19-23` |
| **Hooks** | `usePlayer`, `useSelect`, `useVarp`, `useVarbit`, `useEvent`, `useTick`, `useEngine`; the glue adds `useQuestStage`, `useHasItems`, `useCarries`, `useRequirement` | `runic:apps/server/src/runic/index.ts:38-51`; `runic:apps/server/gamemodes/vanilla/runic/index.tsx:69-82` |
| **Dialogue** | `<Dialogue name>` holding `<Say npc|player lines>`, `<Message>`, `<Options>`/`<Option text echo>`, `<ShowItem>`, `<Run>{ctx=>…}`, `<Guard>{ctx=>bool}`, `<Stage at>`. These compile to the engine's `DialogueStep` union. A lone function child of `<Option>` is built lazily, so menus can loop. Lines wrap at 48 characters. | `runic:apps/server/src/runic/dialogue.tsx:22-30,44,79-116`; `PORTING.md:79-101` |
| **Store** | `dispatch(player, services, actions)` is one transaction with rollback. `PlayerAction` covers `varp/set`, `varbit/set`, `inv/add`, `inv/take`, `inv/setSlot`, `skill/addXp`, `message`. | `runic:apps/server/src/runic/store.ts:15-28,43` |
| **Spellbook** (composites) | `Quest`, `Stage`, `HandIn` (a transaction then `completeQuest`), `Npc` (binds Talk-to), `QuestNpc` (per-player spawn), `Area`, `QuestScroll`; the design also names `Door`, `Ladder`, `Tree`, `Range`, `Searchable`, `Lever`, `Shopkeeper` and others | `runic:…/vanilla/runic/index.tsx:58-237`; `RUNIC.md:536-611` |
| **Content primitives** | Requirements (`check`, `enforce`, `meets`, `useRequirement`, with a `Requirement` union of skill, quest, varp, varbit, item, questPoints); timed effects; gathering (`useDepletion`, `<GatheringLoop>`); production | `runic:…/vanilla/runic/requirements.ts:16-42,99-127`; `RUNIC.md:867-878` |
| **Quests** | `QuestDefinition {key, name, varpId, startedValue, completionValue, rewards, rewardItemId?, buildJournal, register}`. A quest is one component; Cook's Assistant is the reference port. | `runic:…/quests/definitions/cooksAssistant/index.ts:21-41`, `CooksAssistant.tsx:54-139` |

**Status** (`runic:RUNIC.md:835-898`):
- Phases 0–4 have landed. Every vanilla module mounts through Runic.
- The seeded replay is byte-identical.
- The client (phase 5) has not started.

**Deviations that matter to us:**
- `area` is named `zone`.
- A probe scope pre-registers keys.
- **"Hydrated locs are bound by id; the core does not enumerate cache placements"** (`:897`).

Where Runic is heading (`runic:docs/ARCHITECTURE.md`):
- a deterministic `step` with signed, tick-targeted intents (`op` carries an op *number*, not a string; `resume` is tied to a prompt id; `:146-155`);
- declarative interfaces with input contracts (`:213-218`);
- an open owner decision between "TypeScript engine compiled to a VM" and "**a Rust core with TypeScript and Runic as a content DSL compiled to data**" (`:267`).

Our format is that content-as-data option, whichever way that decision goes.

### 3.2 What the room format, editor and ops express today

| Thing | Today | Can express | Cannot express |
|---|---|---|---|
| Room file | `rooms/schema/room.schema.json`, schema 1: placements (`:127-143`), spawn, `specials` (`:154-182`), narration (`:183-191`), exits, chain | geometry; one line per special tile | ops, conditions, state, NPCs, items, quests |
| Specials | `Special = {x, y, say, tiles?}` (`apps/builder/src/model/room.ts:26`), max 200 characters (`:92`); `check` requires each special to sit on a placed object (`tools/cache-build/src/room.ts:672-676`); copied into `host.json` (`room.ts:353-354`) | "When someone looks at it…" text | which option was used; any condition or effect |
| Object menus | `actions` on the object spec, written into the loc definition per object **type** (`tools/cache-build/src/world.ts:135-152`); e.g. `drawerChest` `["Open"]`, `coolerWell` `["Drink"]`, `crtShrine` `["Pray at"]` (`assets/src/objects/generated/*.json`) | the menu labels | per-placement menus; what an option does |
| Placement identity | none: placements are addressed by array index plus a `target` (`apps/builder/src/model/ops.ts:8-14`) | — | a stable name that behaviour can point at |
| Editor ops | `Op` union (`ops.ts:11-49`): place, move, rotate, floor, shell, spawn, `setSpecial`, `setNarration`, exits, resize, vista, `batch` | geometry edits, one undo step each | behaviour edits |
| Inspector | "When someone looks at it" edits the special (`apps/builder/src/ui/InspectorPanel.tsx:166-218`) | one line per object | anything else |
| Describe it | strict tools `submit_changes`, `submit_room`, `submit_object` (`services/builder/src/ai/tools.ts:166-213`); the only behaviour is `setSpecial {say}` (`:150`) | lines | behaviour |
| Cache ids | locs `61000 + library index` (`tools/cache-build/src/bundle.ts:23`, `:142`); vista copies `63000 + index` (`world.ts:151`) | objects | NPC types, item types, vars |
| Bundle | `terrain.bin`, `locs.bin`, `host.json`, `room.json` (`bundle.ts:165-171`), pinned by hash | geometry and presentation | behaviour |

### 3.3 What the MOO client does with behaviour today (runecopy `feat/moo-draft`, read-only)

- A loc menu click (`LOC_INTERACT`, `apps/client/moo/bridge/inbound.ts:19-20,85-92`) reaches `ClientSession.handle`. There it is reported to `bridge.onLocClick` and, if the tile has a special, the avatar walks there and narrates the line (`moo/bridge/ClientSession.ts:103-113`). Nothing else happens on a click.
- The bridge's encoders include varps, inventory snapshots, chat, widgets and loc add/delete. **There is no NPC encoder** (`moo/xrsps/ServerBinaryEncoder.ts:203-690`), so the MOO client shows no NPCs today.
- The W2 draft overlay (`moo/draft/protocol.ts`) accepts the full desired loc set and `host.json`, including `specials`. It reports `moo.draft.pick {x, y, locId}` when a loc menu is used (`moo/draft/index.ts:138-140`) and `moo.draft.player {x, y}` on every tile change (`:153`). The pick does not carry which option was chosen. The editor receives the pick and ignores it today (`apps/builder/src/state/usePlay.ts:196-197`).

### 3.4 What the chain holds

- `contracts/mvd` has `Players`, `Sessions`, `SessionForwarder`, `Room` (`enter`, `say`, `go`; `Room.sol:74,92,105`), `WorldRegistry`, `Skills` (`addXp` for registry-granted writers, `Skills.sol:38-46`), `WorldVersions` and `BundleStore`.
- ADR 0013 settled "no further gameplay at launch" (`docs/adr/0013-mvd-minimal-world.md:17`). `Items` is archived in `contracts/world/src/Items.sol` (`add`, `remove` per writer grant).
- So the only authoritative behaviour verb that exists today is XP.

## 4. World format 2

### 4.1 Where things live

```
world/                         world-level content (new; shared by every room)
  world.json                   manifest: format 2, the skill set, limits (policy)
  items/<id>.json              item definitions
  npcs/<id>.json               person definitions (name, look, examine, default conversation, ops)
  quests/<id>.json             quests: steps, journal, rewards, start requirements
  dialogue/<id>.json           shared conversations (a person's, or one used in several rooms)
  vars.json                    declared per-player memory (flags and counters) beyond quest steps
  ids.lock.json                engine id allocation (generated by the build, append-only, never hand-edited)
rooms/<slug>/
  room.json                    geometry, schema 1 (+ optional placements[].id)
  content.json                 this room's behaviour (new, optional)
```

**The rule for world-level versus room-level content.** Content goes to `world/` if it is referenced from more
than one room, or if it carries player progress across rooms:
- every item;
- every person's definition;
- every quest;
- every declared memory var;
- conversations used by more than one person or room.

What exists at one place goes in `content.json`:
- what an object at a placement does;
- where a person stands in this room;
- ground items;
- areas and triggers;
- conversations used only here.

A person is defined once (`world/npcs/elder-maud.json`) and *placed* per room
(`content.json` `npcs.maud`). This matches Runic: an NPC type is cache data plus `<Npc>` props, and a spawn is an
`<npc at>` rune.

### 4.2 Ids, and how they map to engine ids

All ids in the format are **slugs**: `^[a-z][a-z0-9-]{1,47}$`, and vars may be dotted (`quiet-spring.prayed`).
No OSRS numeric id, widget id, animation id or varp number appears in the format.

| Format id | Engine id | Allocated by | Stability rule |
|---|---|---|---|
| object key (`drawerChest`) | loc `61000 + library index` | `assets/src/objects/generated/index.json`, append-only (exists) | unchanged |
| object key + a placement's own menu (rare, §4.3 `menu`) | a **variant** loc definition in a derived range, like the vista copies at `63000 + index` (`world.ts:151`) | `ids.lock.json` `locVariants`, append-only per `(object, menu)` | never reused |
| `world/npcs/<id>` | NpcType id above the stock cache's last NPC id (read from the cache at build, as `STOCK_LAST_OVERLAY` is for floors, `bundle.ts:25-26`) | `ids.lock.json` `npcs`, append-only | never reused |
| `world/items/<id>` | ObjType id above the stock cache's last item id | `ids.lock.json` `items` | never reused (player inventories reference it) |
| quest | Runic `QuestDefinition.key` = the slug; `varpId` from the lock | `ids.lock.json` `quests.<id>.varp` | never reused (persisted progress) |
| quest step | a numeric stage value | `ids.lock.json` `quests.<id>.stages`: spaced by 10 in authored order on first allocation; an inserted step takes a midpoint; `check` fails if no gap is left | values never change once allocated, so a player mid-quest keeps their step |
| var (`vars.json`) | varp id above the stock varp count | `ids.lock.json` `vars` | never reused |
| placement `id` | the loc at that tile: world tile = region origin + local tile (`bundle.ts:142`) | `room.json` | moving a placement keeps its id |
| skill key (`mining`) | Runic `SkillId` by name; the `Skills` contract key by the policy table in `world.json` (e.g. `"miningXp"`, the pattern of `contracts/mvd/test/MvdTest.sol:17`) | `world/world.json` | policy |

**Why slugs and a lock, not content addressing.** A content hash changes when a definition's text is fixed, and
player state (inventories, quest varps) must survive that. Slugs are what builders and the AI read and write.
The lock makes the numeric mapping deterministic and append-only, the same discipline as the object library
(`generated/index.json`). The *pack* of everything a room needs is content-addressed (§4.6), so the pin still
commits to exact bytes.

**Why NPCs and items need cache definitions at all.** The client draws a person from an NpcType and an item
from an ObjType (`runic:RUNIC.md:19,57`). Our world cache today appends only loc definitions, models and floors
(`world.ts:94-173`). B6 extends `build-world` to append NpcType and ObjType records from `world/`. Item models are
ordinary DSL objects (`model: "tinCup"`). How a person looks is open decision 1.

### 4.3 Types

```ts
// ---- common -------------------------------------------------------------------------------------------
type Id = string;            // ^[a-z][a-z0-9-]{1,47}$
type VarId = string;         // Id, optionally one dotted segment: "quiet-spring.prayed"
type ObjectKey = string;     // a library object key (assets/src/objects), e.g. "drawerChest"
type SkillKey = string;      // a key in world.json skills, e.g. "strength"
type Text = string;          // plain text, ≤ 200 characters; the renderer wraps it (48-character chatbox lines)
type Tile = { x: number; y: number };   // room-local, like room.json

// ---- conditions: when something is allowed (a superset of Runic's Requirement) -------------------------
type Condition =
  | { skill: SkillKey; level: number; base?: boolean }              // Requirement {skill, level, base}
  | { has: Id; qty?: number; worn?: boolean }                       // Requirement {item, qty, worn}
  | { quest: Id; started?: boolean; done?: boolean;                 // exactly one comparator
      at?: Id; from?: Id; before?: Id }                             //   step ids of that quest
  | { flag: VarId; is?: boolean }                                   // default is: true
  | { var: VarId; min?: number; max?: number; eq?: number }
  | { questPoints: number }
  | { all: Condition[] } | { any: Condition[] } | { not: Condition };

// ---- effects: the ONLY things that change state; one `do` step is one transaction ----------------------
type Effect =
  | { give: Id; qty?: number }                                      // item
  | { take: Id; qty?: number }                                      // fails the whole `do` if not carried
  | { set: VarId; to: number | boolean }
  | { add: VarId; by: number }
  | { stage: Id; to: Id }                                           // quest, step
  | { complete: Id }                                                // quest: last step + rewards
  | { xp: SkillKey; amount: number }
  | { swap: Id; to: ObjectKey | null; for?: "player" }              // placement id -> another object (null removes it), for this player
  | { spawn: Id; at: Tile; qty?: number }                           // a ground item for this player
  | { call: string; args?: Record<string, string | number | boolean> };   // a registered hook (policy); unknown names fail check

// ---- steps: what the player sees and does, in order --------------------------------------------------
type Step =
  | { say: Text | Text[]; who?: "npc" | "player" | Id }             // default "npc" in a conversation; an Id speaks as another person
  | { message: Text | Text[] }                                      // a game message
  | { show: Id; text: Text }                                        // an item picture with a line
  | { choose: Choice[]; title?: Text }                              // 2..5 choices
  | { do: Effect[] }
  | { if: Condition; then?: NodeId; else?: NodeId }                 // a branch with no target falls through to the next step
  | { goto: NodeId }
  | { play: Id }                                                    // continue in another conversation (tail call)
  | { wait: number };                                               // ticks (600 ms), object scripts only
type Choice = { text: Text; goto?: NodeId; if?: Condition; echo?: boolean };   // echo (default true): the player says it; `if`: only shown when true
type NodeId = string;                                               // Id, local to its script

// ---- scripts: flat graphs; a conversation and an object's op body have the same shape ------------------
type Script = { start: NodeId; nodes: Record<NodeId, Step[]> };
type Body = Step[] | Script | { dialogue: Id; node?: NodeId };      // Step[] is shorthand for one node "start"

// ---- things ----------------------------------------------------------------------------------------------
type Op = { label: Text; if?: Condition; otherwise?: Text; run: Body };   // label is the menu text ("Open")
type ItemOn = { item: Id; if?: Condition; otherwise?: Text; run: Body };

type ObjectBehaviour = {                    // content.json objects[<placement id>]
  ops?: Op[];                               // each label must be in the object's actions, or in `menu`
  itemOn?: ItemOn[];
  examine?: Text;
  menu?: Text[];                            // ≤ 5: this placement's own menu (allocates a variant loc definition)
};

type NpcDef = {                             // world/npcs/<id>.json
  id: Id; name: Text; examine: Text;
  look: { base: "humanoid" | "creature"; preset: Id };   // policy: open decision 1
  talk?: Id;                                // a conversation id
  ops?: Op[]; itemOn?: ItemOn[];            // beyond Talk-to
  size?: 1 | 2;
};
type NpcSpawn = {                           // content.json npcs[<spawn id>]
  npc: Id; x: number; y: number;
  facing?: "north" | "east" | "south" | "west";
  wander?: number;                          // tiles, 0..5; default 0
  if?: Condition;                           // only players for whom this holds see them (a quest NPC)
  talk?: Id;                                // overrides the definition's conversation here
};

type ItemDef = {                            // world/items/<id>.json
  id: Id; name: Text; examine: Text;
  model: ObjectKey;                         // a DSL object drawn on the ground and as the inventory icon
  stackable?: boolean; droppable?: boolean; // droppable default true; quest items usually false
  ops?: Op[];                               // inventory ops: "Read", "Drink"
  on?: ItemOn[];                            // this item used on another item
};
type GroundItem = { item: Id; x: number; y: number; qty?: number; if?: Condition };   // content.json items[<spawn id>]; Take is implicit

type Zone = { x0: number; y0: number; x1: number; y1: number };                    // content.json zones[<id>], inclusive
type Trigger = {                                                                     // content.json triggers[<id>]
  on: "enter" | "leave" | "arrive";         // enter/leave a zone; arrive: enter the room
  zone?: Id; if?: Condition;
  once?: VarId;                             // sugar: `if not flag` and `set flag` at the end
  run: Body;
};

type Quest = {                              // world/quests/<id>.json
  id: Id; name: Text;
  startHint: Text;                          // the quest list's "start by…" line
  requires?: Condition[];                   // to be offered at all
  steps: Array<{ id: Id; journal: Text[] }>;    // in order; earlier steps' lines are struck through
  done: { journal: Text[] };
  rewards: { questPoints?: number; xp?: Array<{ skill: SkillKey; amount: number }>;
             items?: Array<{ item: Id; qty?: number }>; text?: Text[] };
};
type Conversation = Script & { id: Id; speaker?: Id };     // world/dialogue/<id>.json or content.json dialogue[<id>]
type VarDecl = { kind: "flag" | "count"; note: Text; max?: number };   // world/vars.json vars[<id>]; scope: player

type RoomContent = {                        // rooms/<slug>/content.json
  schema: 1; room: string;                  // the slug
  objects?: Record<Id, ObjectBehaviour>;    // keyed by placement id
  npcs?: Record<Id, NpcSpawn>;
  items?: Record<Id, GroundItem>;
  zones?: Record<Id, Zone>;
  triggers?: Record<Id, Trigger>;
  dialogue?: Record<Id, Conversation>;      // conversations used only here
};
type WorldManifest = {                      // world/world.json (policy)
  format: 2;
  skills: Record<SkillKey, { name: Text; runic: string; chain?: string; trainable?: boolean }>;   // runic: SkillId name; chain: Skills contract key; trainable: default true (decision 9)
  hooks: string[];                          // the `call` names an engine must provide
  limits: { nodesPerScript: number; opsPerObject: number; npcsPerRoom: number };
};
```

Choices made in these types, and why:

- **Steps inside a node are linear, and branching is only `if` / `choose` / `goto`.** This mirrors `DialogueStep[]` with lazy option branches (`runic:dialogue.tsx:16-30`), and it is checkable.
- **The `quest` condition names steps by id, with `at` / `from` / `before`.** The adapter turns these into Runic's numeric `Stage at={[min, max]}` ranges from the lock (`runic:dialogue.tsx:115-118`).
- **`otherwise` on an `Op` or `ItemOn` is sugar.** It means a leading `if` and `message`, the common gate shape (`enforce` sends the first failure, `requirements.ts:111-119`).
- **There are no world-scope vars in format 2.** All memory is per player (Runic player scope). World-shared state is open decision 4.

### 4.4 Small examples

A gated object (`content.json`):

```json
"objects": {
  "grey-window": {
    "ops": [{ "label": "Pray at", "if": { "skill": "prayer", "level": 1 }, "otherwise": "You don't know how to pray.",
              "run": [{ "message": "You light a candle before the Grey Window. Its screen flickers, as if it remembers you." },
                      { "do": [{ "set": "quiet-spring.prayed", "to": true }] }] }]
  }
}
```

A person placed in a room, with a quest-only appearance:

```json
"npcs": { "maud": { "npc": "elder-maud", "x": 9, "y": 8, "facing": "east", "wander": 2 } }
```

`room.json` gains only the placement's name:

```json
{ "object": "drawerChest", "x": 6, "y": 11, "rot": 0, "id": "dwarf-chest" }
```

### 4.5 Versioning and migration from schema 1

- **`room.json` stays `schema: 1`.** `placements[].id` (pattern `^[a-z][a-z0-9-]{1,47}$`, unique in the room) is an additive optional property. Old files stay valid. `serializeRoom` writes it only when present (`tools/cache-build/src/room.ts:141`). ADR 0016 set the precedent with `outdoor`, `vista` and `heights`.
- **`content.json` and `world/*` start at `schema: 1`.** `world.json` carries `format: 2`. A world without `world/` is format 1 (every room today), and every loader treats an absent `content.json` as empty.
- **Specials are not migrated.** A special is presentation, and the client already narrates it (`ClientSession.ts:103-113`). In format 2 the adapter treats a special's `say` as the object's `examine` when no `examine` is set. A builder who adds ops to a placement with a special is offered "Use this line as its description".
- **Migration tool.** `cache-build migrate-content <slug>` (B1) adds placement ids to placements that have specials, so behaviour can point at them. It is never run on the pinned prologue rooms (office, lobby, green).
- **Future breaking changes** bump `content.json` `schema` and `world.json` `format`, with a `migrate-content` step. The adapter refuses a format it does not know.

### 4.6 Bundles and pins

- `build-room` adds `content.json` to the bundle files (`bundle.ts:165-171`) **only when it exists**. It is written in source form; the adapter resolves ids. A prologue bundle is therefore byte-identical (the stability test is extended).
- `build-world` writes a **world pack**: every `world/` definition referenced by the built rooms, plus the lock, as one canonical JSON. It is named by hash (`world-<12 hex>`), served next to the cache, and its hash is recorded in each room manifest (`manifest.content = {sha256, worldPack}`).
- On chain, nothing new is needed: the room pin already commits to the manifest. A later `WorldVersions` release line can name the world pack hash (open decision 6).

## 5. Mapping: format → Runic → authority

Legend for the last two columns:
- **Authority verb**: what an authoritative backend (the engine author's thin Rust/SQL backend or `contracts/mvd`) must validate or perform.
- **—**: presentation only, run by the client or derived from state.

| Format concept | Runic counterpart | Authority verb | Presentation only |
|---|---|---|---|
| placement `id` + `ops` | `<loc id hydrate ops={{[label.toLowerCase()]: h}}>` (`host.ts:44-62`); handler filters by tile, else `event.next?.(event)` (hydrated locs bind by id, `RUNIC.md:897`) | `op(player, loc@tile, opIndex)`: the loc is there, the player is in reach, `if` holds | menu text (loc definition `actions`) |
| `menu` (placement's own) | a variant loc id in the cache; then as above | same | the labels |
| `itemOn` on an object | `<loc hydrate itemOn={{[itemId]: h}}>` (`PORTING.md:31`) | `useItemOn(player, slot, loc@tile)` | — |
| `examine` / legacy `say` | engine examine; MOO: `host.json` specials | — | yes |
| `NpcDef` | NpcType in the world cache + `<Npc>` props (`vanilla/runic/index.tsx:161-181`) | content registry (pinned) | name, look, examine |
| `NpcSpawn` | world tree `<npc id at wander respawn>` (`host.ts:64-82`) | spawn position (only when NPCs become authoritative actors, e.g. combat) | wander |
| `NpcSpawn.if` | player tree `<QuestNpc id at>` (`vanilla/runic/index.tsx:186-188`) | per-player visibility | — |
| `talk` / NPC `ops` | `<Npc id hydrate stage talk={<Dialogue>…}>` / `ops` | `op(player, npc, opIndex)` | — |
| `ItemDef` | ObjType in the world cache + `<item id ops on>` (`host.ts:84-102`) | item registry | name, model, examine |
| `GroundItem` | `<obj id at quantity>` (`host.ts:105-114`) | `ground.take(player, stack)` | — |
| Condition `skill` | `Requirement {skill, level, base}` (`requirements.ts:17-33`) | read skill (`Skills.xpOf` onchain) | — |
| Condition `has` | `{item, qty, worn}` (`requirements.ts:41`) | read inventory | — |
| Condition `quest` | `useQuestStage` + `<Stage at>` / `{quest, stage}` minimum | read quest var | — |
| Condition `flag` / `var` | `{varp, min}` / `useVarp` | read var | — |
| `any`, `not`, `eq`, `max` | no `Requirement` form; the adapter evaluates in `useSelect` / `<Guard>` (gap G2) | — | — |
| Effect `give` / `take` | `dispatch` `inv/add` / `inv/take`, one transaction (`store.ts:15-28`) | `inv.give` / `inv.take`, transactional (archived `Items.add/remove`) | — |
| Effect `set` / `add` | `dispatch` `varp/set` | `var.set(player, var, value)` | — |
| Effect `stage` / `complete` | `setQuestStage` / `completeQuest` (QuestService), outside `dispatch` (gap G3) | `quest.setStep`, `quest.complete` + rewards | quest list, scroll |
| Effect `xp` | `dispatch` `skill/addXp` | `Skills.addXp(id, skill, amount)` (**exists**, `Skills.sol:38`) | level-up popup |
| Effect `swap` | `<loc at replaces lifetime>` / `temporaryLoc` in the player scope (`runic:apps/server/src/runic/locs.ts:5-30`) | none while per-player (it is a view of state) | the model change |
| Effect `spawn` | `<obj at private>` | `ground.spawn` | — |
| Effect `call` | a named hook the adapter registers (`useEngine`) | a named backend verb from the allow-list | — |
| Step `say` / `message` / `show` | `<Say npc|player lines>`, `<Say npc={id} name>`, `<Message>`, `<ShowItem>` | — (but see `choose`) | yes |
| Step `choose` | `<Options title>` + `<Option text echo>`; `Choice.if` renders the option conditionally | `choose(prompt, index)` checked against the shown options (ARCHITECTURE `:151`, `:215`) | text |
| `goto` / `play` | a lazy function child `{() => node(id)}`, so loops are safe (`PORTING.md:96`) | — | — |
| Step `if` | compile-time `<Stage>`/JSX conditional when nothing earlier in the node changes its inputs; else gap G1 | — | — |
| Step `wait` | op handler returns a generator, `yield wait(n)` (`RUNIC.md:317-340`) | tick timing | — |
| `Zone` + `Trigger` enter/leave | `<zone id bounds onEnter onExit>` / `<Area>` (`vanilla/runic/index.tsx:200-209`) | **needs authoritative positions** (movement validity); positions are relay-only today (ADR 0013) | — |
| `Trigger` arrive | `<region onEnter>` or the MOO `Room.enter` event | `Room.enter` (**exists**, `Room.sol:74`) | narration |
| `Quest` | `QuestDefinition` + `<Quest def>` (`cooksAssistant/index.ts:21-41`) | content registry | — |
| `journal` | `buildJournal(player, services)` (`cooksAssistant/journal.ts:11-50`) | — | yes |
| `rewards` | `QuestDefinition.rewards`, applied by `completeQuest` | XP, item and quest-point writes | scroll |
| `vars.json` | a varp id from the lock | a storage slot | — |

### 5.1 The adapter: hydrate, not compile

**Hydrate (recommended).** One generic Runic component tree reads the world pack:
- `<WorldContent pack>` in the **world tree** renders `<npc>` spawns (unconditional ones), `<obj>` ground items without `if`, and `<loc hydrate>` bindings for every object with ops.
- `<PlayerContent pack>` in the **player tree** renders, per quest, `<Quest def>`, `<Npc hydrate stage talk>`, `<QuestNpc>` for conditional spawns, and `<zone>` for triggers.

Conversations compile node by node:
- each node becomes a function that returns its steps;
- `goto` becomes a lazy child;
- `choose` becomes `<Options>`;
- `do` becomes `<Run>{ctx => dispatch(…)}</Run>`.

Estimated size: 400–700 lines (inference). The format stays the source of truth, a content fix is a data deploy (no TSX review), and the Rust backend option can read the same pack.

**Compile (later, optional).** A generator emits TSX like §6.3 for one room, so the engine author can eject a beat into
hand-written Runic when it outgrows the format. It is not on the critical path.

### 5.2 What the adapter needs from our side

The world pack and the lock (§4.6), and a **conformance transcript** per worked example (§8.4). Any
interpreter (the editor simulator, the Runic adapter, a Rust backend) must reproduce the transcript, line by
line and effect by effect.

### 5.3 Runic gaps the format exposes (for the engine author; each with a proposed fix)

| # | Gap | Evidence | Proposal |
|---|---|---|---|
| G1 | No runtime branch inside a conversation. `Guard` only stops; option `next` is the only lazy splice. The one known restart path (`setImmediate` restart) is a determinism leak. | `runic:dialogue.tsx:22-30`; ARCHITECTURE `:41` | Add `{ branch: (ctx) => DialogueStep[] }` to the runner: lazy like `option.next`, evaluated when reached. Until then the adapter resolves `if` at compile time when the checker proves no earlier step in that node writes its inputs. |
| G2 | `Requirement` is an AND of minimums: no `any`, `not`, `eq`, `max`. | `requirements.ts:16-42,99-108` | Add `{any}`, `{not}` and `{varp, eq/max}`, or accept a predicate kind. Until then the adapter evaluates in `useSelect`. |
| G3 | The quest stage is not a store action, so `give` + `stage` cannot be one transaction. | `store.ts:15-28` vs `RUNIC.md:363` | Add `quest/stage` and `quest/complete` to `PlayerAction`, as designed. Until then: dispatch first, then `setQuestStage` after commit. |
| G4 | Hydrated locs are bound by id, not by tile. Two wells share one id. | `RUNIC.md:897` | The adapter filters by tile and delegates `event.next` (shown in §6.3). A `<loc hydrate at>` that binds per tile would remove the filter. |
| G5 | Custom quests in the quest list and journal interface. | `RUNIC.md:592` (`set_quest_list`) | Needs our quests in the list's data. This is the engine author's call. |
| G6 | NPC and item types must exist in the cache Runic runs against. | `world.ts:94-173` appends locs only | B6: `build-world` appends NpcType and ObjType records. |

## 6. Worked example: "The Quiet Spring", in `rooms/hamlet`

### 6.1 The beat

The Blue Spring (the water-cooler well, `coolerWell` at 10,8) has gone quiet. Elder Maud stands beside it.

1. **Arrive.** Walking into the village square, the player is waved over (a trigger, once).
2. **Talk to Maud** (conversation). Accepting starts step `find-cup`, and she hands over her key (an item).
3. **Open the Dwarf chest** (`drawerChest` at 6,11). The chest is gated: it needs the quest at `find-cup` and either the key or Strength 10. It gives the tin cup and moves to `fill-cup`.
4. **Use the cup on the Blue Spring** (item-on-object). The spring stays silent until the player has prayed at the Grey Window (`crtShrine` at 4,8), which sets a flag. Then the cup is swapped for spring water and the quest moves to `bring-water`.
5. **Hand in the water** to Maud. The quest is complete: 1 quest point and 100 Prayer XP.

New objects for item models: `ironKey`, `tinCup` and `tinCupFull`. They are made with Describe it (W4) in the
same change; `check` fails until they exist.

### 6.2 Format 2 files

`rooms/hamlet/room.json` (only the changed placements):

```json
{ "object": "coolerWell",  "x": 10, "y": 8,  "rot": 0, "id": "blue-spring" },
{ "object": "crtShrine",   "x": 4,  "y": 8,  "rot": 0, "id": "grey-window" },
{ "object": "drawerChest", "x": 6,  "y": 11, "rot": 0, "id": "dwarf-chest" }
```

`world/quests/quiet-spring.json`:

```json
{
  "schema": 1,
  "id": "quiet-spring",
  "name": "The Quiet Spring",
  "startHint": "Speak to Elder Maud by the Blue Spring in the hamlet.",
  "steps": [
    { "id": "find-cup",    "journal": ["Elder Maud says the Blue Spring went quiet when its cup was locked in the Dwarf chest.", "She gave me her key."] },
    { "id": "fill-cup",    "journal": ["I found a dented tin cup in the Dwarf chest.", "Maud says the Spring only fills it for someone it knows."] },
    { "id": "bring-water", "journal": ["The Blue Spring filled the cup. I should take it to Maud."] }
  ],
  "done": { "journal": ["I brought Maud a cup from the Blue Spring, and it flows again."] },
  "rewards": { "questPoints": 1, "xp": [{ "skill": "prayer", "amount": 100 }], "text": ["The Blue Spring flows again"] }
}
```

`world/items/*.json`, `world/npcs/elder-maud.json`, `world/vars.json`:

```json
{ "schema": 1, "id": "maud-key",     "name": "Maud's key",     "examine": "A small iron key on a loop of string.", "model": "ironKey",    "droppable": false }
{ "schema": 1, "id": "tin-cup",      "name": "Tin cup",        "examine": "Dented. It has been loved.",            "model": "tinCup",     "droppable": false }
{ "schema": 1, "id": "spring-water", "name": "Cup of spring water", "examine": "It hums faintly.",              "model": "tinCupFull", "droppable": false }

{ "schema": 1, "id": "elder-maud", "name": "Elder Maud", "examine": "She remembers when the Grey Window was a box of light.",
  "look": { "base": "humanoid", "preset": "old-woman" }, "talk": "maud" }

{ "schema": 1, "vars": {
  "quiet-spring.prayed": { "kind": "flag", "note": "lit a candle at the Grey Window" },
  "quiet-spring.waved":  { "kind": "flag", "note": "Maud waved you over once" } } }
```

`world/dialogue/maud.json`:

```json
{
  "schema": 1, "id": "maud", "speaker": "elder-maud", "start": "hub",
  "nodes": {
    "hub": [
      { "if": { "quest": "quiet-spring", "done": true },        "then": "thanks" },
      { "if": { "quest": "quiet-spring", "from": "bring-water" }, "then": "hand-in" },
      { "if": { "quest": "quiet-spring", "at": "fill-cup" },     "then": "hint-pray" },
      { "if": { "quest": "quiet-spring", "at": "find-cup" },     "then": "hint-chest" },
      { "goto": "intro" }
    ],
    "intro": [
      { "say": "The Blue Spring has gone quiet. Not a drop since someone locked its cup in the Dwarf chest." },
      { "choose": [
        { "text": "I'll get the cup out for you.", "goto": "accept" },
        { "text": "Not today.", "goto": "bye" } ] }
    ],
    "accept": [
      { "say": "Bless you. Here's the key. My fingers are too stiff for those drawers." },
      { "do": [{ "stage": "quiet-spring", "to": "find-cup" }, { "give": "maud-key" }] }
    ],
    "bye":        [{ "say": "Then we'll all stay thirsty." }],
    "hint-chest": [{ "say": "The Dwarf chest is by the old well, just north of here." }],
    "hint-pray":  [{ "say": "You found it! The Spring only fills that cup for someone it knows. Light a candle at the Grey Window first." }],
    "hand-in": [
      { "if": { "not": { "has": "spring-water" } }, "then": "hint-pray" },
      { "say": "Here, fresh from the Spring.", "who": "player" },
      { "do": [{ "take": "spring-water" }, { "complete": "quiet-spring" }] },
      { "say": "Oh, that's the taste I remember. Thank you, dear." }
    ],
    "thanks": [{ "say": "The Spring hasn't stopped since. Drink whenever you like." }]
  }
}
```

`rooms/hamlet/content.json`:

```json
{
  "schema": 1,
  "room": "hamlet",
  "npcs": { "maud": { "npc": "elder-maud", "x": 9, "y": 8, "facing": "east", "wander": 2 } },
  "objects": {
    "dwarf-chest": { "ops": [{ "label": "Open", "run": { "start": "check", "nodes": {
      "check": [
        { "if": { "quest": "quiet-spring", "from": "fill-cup" }, "then": "empty" },
        { "if": { "not": { "quest": "quiet-spring", "at": "find-cup" } }, "then": "locked" },
        { "if": { "any": [{ "has": "maud-key" }, { "skill": "strength", "level": 10 }] }, "then": "open", "else": "locked" } ],
      "open": [
        { "message": "You slide open the bottom drawer. Inside is a dented tin cup." },
        { "do": [{ "give": "tin-cup" }, { "stage": "quiet-spring", "to": "fill-cup" }] } ],
      "locked": [{ "message": "The drawers are locked tight. Somebody in the hamlet must have the key." }],
      "empty":  [{ "message": "The drawers are empty." }] } } }] },
    "blue-spring": {
      "ops": [{ "label": "Drink", "run": [
        { "if": { "quest": "quiet-spring", "done": true }, "then": "flowing" },
        { "message": "You cup your hands under the spout. Nothing comes." } ] }],
      "itemOn": [{ "item": "tin-cup", "if": { "quest": "quiet-spring", "at": "fill-cup" }, "otherwise": "Nothing happens.",
        "run": { "start": "try", "nodes": {
          "try":    [{ "if": { "flag": "quiet-spring.prayed" }, "then": "fill" },
                     { "message": "The spring stays silent. Maybe it needs to know you first." }],
          "fill":   [{ "message": "You hold the cup under the spout. The Blue Spring gurgles and fills it." },
                     { "do": [{ "take": "tin-cup" }, { "give": "spring-water" }, { "stage": "quiet-spring", "to": "bring-water" }] }] } } }]
    },
    "grey-window": { "ops": [{ "label": "Pray at", "run": [
      { "message": "You light a candle before the Grey Window. Its screen flickers, as if it remembers you." },
      { "do": [{ "set": "quiet-spring.prayed", "to": true }] } ] }] }
  },
  "zones": { "square": { "x0": 6, "y0": 6, "x1": 13, "y1": 10 } },
  "triggers": {
    "wave": { "on": "enter", "zone": "square", "if": { "quest": "quiet-spring", "started": false }, "once": "quiet-spring.waved",
              "run": [{ "message": "An old woman by the Blue Spring waves you over." }] }
  }
}
```

The `Drink` op uses the shorthand `Step[]` body, so its `if … then "flowing"` needs a node named `flowing`. As
written this is a **dangling `goto`**, the first rule `check` reports (§9). The fix is to make the body a
`Script` with a `flowing: [{ "message": "Cool, clear water. You feel refreshed." }]` node. It is left in on
purpose as the validator's first fixture.

### 6.3 The hand-written Runic it corresponds to

This is what the hydrate adapter's tree is equivalent to, in the style of `CooksAssistant.tsx`:
- the numbers come from `world/ids.lock.json` and the world cache manifest, never typed by hand;
- `T()` converts room tiles to world tiles: hamlet's region is map square 6,11 with origin 24,25, so world = (408 + x, 729 + y).

```tsx
import { createElement } from "react";
import { SkillId } from "../../../../../client/rs/skill/skills";
import { getRunicRoot } from "../../../../src/runic";
import {
    Dialogue, Say, Options, Option, Run, Stage, Npc, Quest,
    dispatch, skillLevel, useHasItems, useQuestStage, useServices, useVarp,
} from "../../runic";
import { completeQuest, countCarriedItem, getQuestStage, setQuestStage } from "../../quests/QuestService";
import type { QuestDefinition } from "../../quests/types";

const T = (x: number, y: number) => ({ x: 408 + x, y: 729 + y, level: 0 });
const MAUD = 16001;                                         // ids.lock npcs["elder-maud"] (inference: range above stock)
const DWARF_CHEST = 61071, BLUE_SPRING = 61064, GREY_WINDOW = 61063;   // 61000 + library index today
const KEY = 31001, CUP = 31002, WATER = 31003;              // ids.lock items
const VARP_QUEST = 6001, VARP_PRAYED = 6002, VARP_WAVED = 6003;
const S = { findCup: 10, fillCup: 20, bringWater: 30, done: 40 };   // ids.lock quests["quiet-spring"].stages

export const quietSpring: QuestDefinition = {
    key: "quiet-spring", name: "The Quiet Spring", varpId: VARP_QUEST,
    startedValue: S.findCup, completionValue: S.done,
    rewards: { questPoints: 1, xp: [{ skillId: SkillId.Prayer, amount: 100, label: "Prayer" }], other: ["The Blue Spring flows again"] },
    overviewStartText: "Speak to Elder Maud by the Blue Spring in the hamlet.",
    buildJournal: (player) => journal(getQuestStage(player, quietSpring)),   // struck-through earlier steps
    register(registry, services) {
        const root = getRunicRoot(registry, services);
        root.mountWorld(<npc id={MAUD} at={T(9, 8)} wander={2} />);          // content.json npcs.maud
        root.mountPlayer(createElement(QuietSpring));
    },
};

export function QuietSpring() {
    const [stage] = useQuestStage(quietSpring);
    const services = useServices();
    const [prayed] = useVarp(VARP_PRAYED);
    const [waved] = useVarp(VARP_WAVED);
    const hasWater = useHasItems([{ itemId: WATER, quantity: 1, journalLabel: "A cup of spring water" }]);   // re-read before every op
    const here = (t: { x: number; y: number }) => (e: { tile: { x: number; y: number } }) => e.tile.x === t.x && e.tile.y === t.y;
    const msg = (p, text: string) => services.messaging.sendGameMessage(p, text);
    const setStage = (p, s: number) => setQuestStage(p, quietSpring, services, s);   // gap G3: after dispatch

    // dwarf-chest "Open": hydrated locs bind by id (gap G4), so filter by tile and pass the rest on
    const openChest = (e) => {
        if (!here(T(6, 11))(e)) return e.next?.(e);
        if (stage >= S.fillCup) return msg(e.player, "The drawers are empty.");
        const canOpen = stage === S.findCup &&
            (countCarriedItem(e.player, services, KEY) > 0 || skillLevel(e.player, services, SkillId.Strength) >= 10);   // gap G2: any
        if (!canOpen) return msg(e.player, "The drawers are locked tight. Somebody in the hamlet must have the key.");
        msg(e.player, "You slide open the bottom drawer. Inside is a dented tin cup.");
        if (dispatch(e.player, services, [{ type: "inv/add", itemId: CUP, quantity: 1 }]).ok) setStage(e.player, S.fillCup);
    };
    // blue-spring: "Drink", and the tin cup used on it
    const drink = (e) => here(T(10, 8))(e)
        ? msg(e.player, stage >= S.done ? "Cool, clear water. You feel refreshed." : "You cup your hands under the spout. Nothing comes.")
        : e.next?.(e);
    const cupOnSpring = (e) => {
        if (!here(T(10, 8))({ tile: e.target.tile })) return e.next?.(e);
        if (stage !== S.fillCup) return msg(e.player, "Nothing happens.");
        if (!prayed) return msg(e.player, "The spring stays silent. Maybe it needs to know you first.");
        msg(e.player, "You hold the cup under the spout. The Blue Spring gurgles and fills it.");
        const ok = dispatch(e.player, services, [
            { type: "inv/take", itemId: CUP, quantity: 1 }, { type: "inv/add", itemId: WATER, quantity: 1 }]).ok;
        if (ok) setStage(e.player, S.bringWater);
    };
    const pray = (e) => {
        if (!here(T(4, 8))(e)) return e.next?.(e);
        msg(e.player, "You light a candle before the Grey Window. Its screen flickers, as if it remembers you.");
        dispatch(e.player, services, [{ type: "varp/set", id: VARP_PRAYED, value: 1 }]);
    };

    const accept = (
        <>
            <Say player>I'll get the cup out for you.</Say>
            <Say npc>Bless you. Here's the key. My fingers are too stiff for those drawers.</Say>
            <Run>{({ player }) => {
                if (dispatch(player, services, [{ type: "inv/add", itemId: KEY, quantity: 1 }]).ok) setStage(player, S.findCup);
            }}</Run>
        </>
    );
    const hintPray = <Say npc>You found it! The Spring only fills that cup for someone it knows. Light a candle at the Grey Window first.</Say>;

    return (
        <Quest def={quietSpring}>
            <Npc id={MAUD} hydrate stage={stage} talk={
                <Dialogue name="Elder Maud">
                    <Stage at={[0, S.findCup - 1]}>
                        <Say npc>The Blue Spring has gone quiet. Not a drop since someone locked its cup in the Dwarf chest.</Say>
                        <Options>
                            <Option text="I'll get the cup out for you." echo={false}>{() => accept}</Option>
                            <Option text="Not today."><Say npc>Then we'll all stay thirsty.</Say></Option>
                        </Options>
                    </Stage>
                    <Stage at={S.findCup}><Say npc>The Dwarf chest is by the old well, just north of here.</Say></Stage>
                    <Stage at={S.fillCup}>{hintPray}</Stage>
                    <Stage at={[S.bringWater, S.done - 1]}>
                        {/* resolved at compile time: nothing earlier in node "hand-in" writes `has spring-water` (gap G1) */}
                        {hasWater ? (
                            <>
                                <Say player>Here, fresh from the Spring.</Say>
                                <Run>{({ player }) => {
                                    if (dispatch(player, services, [{ type: "inv/take", itemId: WATER, quantity: 1 }]).ok) completeQuest(player, services, quietSpring);
                                }}</Run>
                                <Say npc>Oh, that's the taste I remember. Thank you, dear.</Say>
                            </>
                        ) : hintPray}
                    </Stage>
                    <Stage at={[S.done, Infinity]}><Say npc>The Spring hasn't stopped since. Drink whenever you like.</Say></Stage>
                </Dialogue>
            } />
            <loc id={DWARF_CHEST} hydrate ops={{ open: openChest }} />
            <loc id={BLUE_SPRING} hydrate ops={{ drink }} itemOn={{ [CUP]: cupOnSpring }} />
            <loc id={GREY_WINDOW} hydrate ops={{ "pray at": pray }} />
            <zone id="hamlet-square" bounds={{ minX: 414, maxX: 421, minY: 735, maxY: 739 }}
                  onEnter={(e) => { if (stage === 0 && !waved) { msg(e.player, "An old woman by the Blue Spring waves you over.");
                                     dispatch(e.player, services, [{ type: "varp/set", id: VARP_WAVED, value: 1 }]); } }} />
        </Quest>
    );
}
```

Notes on the comparison:

- **Conditions.** The format's `hub` chain of `if … then` becomes `<Stage at>` ranges. This works because the stage is the dialogue's compile-time input (`<Npc stage={stage}>`, `vanilla/runic/index.tsx:169-174`).
- **The `has spring-water` test in `hand-in`** is read at compile time through `useHasItems` in render. The scope re-renders before every op (`PORTING.md:99`), so the test is fresh when the player talks.
- **What has no counterpart in Runic today, and what the TSX does instead:**
  - `any` becomes a hand-written `||` (gap G2);
  - `give` + `stage` are two writes, not one transaction (gap G3);
  - every hydrated handler starts with a tile filter (gap G4).
- **Size.** The data is 70 lines of JSON. The TSX is about 110 lines and every number in it is looked up. That is the case for hydration over code generation.

## 7. Editor UX

### 7.1 Words in the UI against words in the system (extends spec v2 §7.5)

| System | UI | Where the system word stays visible |
|---|---|---|
| `ops`, op label | **What it does** (a list of actions: "Open", "Drink") | the label is the action's name |
| `Condition` (`if`) | **Only if** ("Only if they carry Maud's key, or Strength is 10+") | the condition JSON on hover in Technical details |
| `otherwise` | **Otherwise it says** | — |
| `Effect` (`do`) | **Then** ("Give Tin cup · Move The Quiet Spring to *Fill the cup*") | — |
| var / flag | **Remembers** ("Remembers: prayed at the Grey Window") | the var id in mono |
| quest | **Story** (tab); a quest's steps are **steps** | the quest id in mono |
| quest step | **Step** | the step id |
| `NpcDef` / `NpcSpawn` | **Person** / "Maud stands here" | the ids |
| `ItemDef` | **Thing** (carried things) | — |
| `Conversation`, node | **Conversation**, **line** / **choice** | the node id on hover |
| `Zone`, `Trigger` | **Area**, **When someone walks in** | — |
| `call` | **Special action** (owner only, from the hook list) | the hook name |
| ids lock, numeric ids | (hidden) | Technical details |

### 7.2 Placing people and things

- **The library gains two groups**, "People" and "Things", next to the object categories.
  - A **Person card** shows the stand-in figure (open decision 1) and the name.
  - A **Thing card** shows the item's model on a turntable (W1's renderer: an item model is a DSL object).
  - "New person…" and "New thing…" open a short form: name, description, look (person) or model (thing, with "Describe a new object" for the model).
- **Placing a person** works like placing an object: a ghost, green or red footprint, R to face. The ghost is red on blocked tiles, outside the room and in the vista. A dashed ring shows the **wander** radius when it is above 0.
- **Placing a thing on the ground** drops a ground item, with a small count badge.
- **Naming a placement.** Selecting an object and opening "What it does" gives the placement an id automatically, from the object's name in the room (`dwarf-chest`, then `dwarf-chest-2`). The id is shown in mono under the title and can be renamed. Renaming rewrites every reference in the same undo step.

### 7.3 The inspector (Selected), for an object

The inspector shows these sections, top to bottom:
1. the turntable;
2. the title and key;
3. Faces S W N E;
4. **What it does**;
5. **When something is used on it**;
6. When someone looks at it (the existing line, `InspectorPanel.tsx:215-218`, now the description);
7. size, walkability and the triangle meter.

**What it does.** One row per action. A row reads like a sentence:

> **Open** · Only if *The Quiet Spring is at Find the cup* and (*carries Maud's key* or *Strength 10+*) · Otherwise it says
> "The drawers are locked tight…" · Then: *message*, *Give Tin cup*, *Move to Fill the cup* · **Edit steps…**

- Action names come from the object's menu (`actions`). "Add an action" offers the remaining labels, and "Use a different menu here" creates a placement `menu` (it warns that this uses a variant id).
- **Only if** is a condition builder with chips. Each chip type has a picker:
  - "carries…": a thing;
  - "skill…": a skill and a level;
  - "story step…": a quest, then *before / at / from / done*;
  - "remembers…": a var.

  "Any of" and "None of" group chips. "Not" is a chip toggle. Every chip reads as a sentence.
- **Then** is a list of effect rows, each with a picker:
  - Give or Take a thing (with a count);
  - Remember (set or add);
  - Move the story to a step;
  - Finish the story;
  - Award XP;
  - Swap the object for… (a library picker);
  - Drop a thing here.

  The rows run in one transaction. The UI says "all of these happen, or none".
- **Edit steps…** opens the same script editor as conversations (§7.4) when an action needs branches or several lines.

**For a person** the sections are: name and look; **Talks with** (a conversation picker plus "Open conversation"); **Only
appears if**; **Wanders** (a radius slider, 0–5); other actions. **For a thing**: name, description, model,
"Can be dropped", inventory actions, used-on-another-thing.

### 7.4 Conversations: an outline editor, not a node graph

A conversation opens as a sheet over the stage (a wide right panel at desktop widths, full screen on a phone).
It is an **outline**: each node is a titled block of lines, in order. A line is one of:
- **Maud says**;
- **You say**;
- **Message**;
- **Show a thing**;
- **Choice** (an indented list of options, each with its own "Only if" and a "goes to" link);
- **If…** (a condition, then "goes to" or continues);
- **Then** (effects);
- **Go to**;
- **Continue in another conversation**.

Why an outline:
- conversations here are mostly linear with short branches;
- an outline is readable at phone width, and keyboard friendly (⏎ new line, Tab indents into a choice, ⌘↑/↓ moves);
- it is exactly the format's node list.

A small **map** toggle draws the node graph read-only, with dangling links in red and unreachable nodes greyed,
for seeing the shape and finding problems. Problems from `check` (§9) show inline ("This node can't be reached:
nothing goes to it", "Show me").

**Preview** plays the conversation in place as chat bubbles. A **test player** strip at the top (§8.3) sets the
state it plays against: step, carried things, remembered flags and skills. Effects in preview change only the
test player.

### 7.5 Story (quests)

A **Story** tab in the inspector (next to Selected, Room, History) lists quests, with "New story". A quest opens as:

- **Name**, **How to start** (`startHint`), **Only offered if**.
- **Steps**, a vertical timeline. Each step has its journal lines, and two derived lists that are not edited here: **Reached by** (every effect in the world that moves the story to this step, with "Show me") and **Left by**. A step nothing reaches is red. A step with no way out is amber, unless it is the last.
- **Finish**: the journal lines and rewards (quest points, XP per skill, things, a line of text).
- **Can it be finished?** The result of the completion search (§9.2): a green "Yes: 5 actions" with the shortest path as a list, or a red reason.

### 7.6 Areas and triggers

The tool rail gains **Areas**: drag a rectangle on the floor, name it, and choose **When someone walks in**,
**walks out** or **arrives in the room**. Each has "Only if", "Only once" (it picks or creates the var
automatically and names it), and the script editor. Areas draw as tinted rectangles in Build and are hidden in Play.

### 7.7 Editor ops (extends `apps/builder/src/model/ops.ts`)

Every change is still an `Op` through the one sequencer, with one undo step and one history line (spec v2 principle 3).

```ts
type ContentOp =
  | { type: "setPlacementId"; index: number; id: string | null; target?: Placement }      // room.json
  | { type: "setObjectBehaviour"; id: string; behaviour: ObjectBehaviour | null }          // content.json objects[id]
  | { type: "setNpcSpawn"; id: string; spawn: NpcSpawn | null }
  | { type: "setGroundItem"; id: string; item: GroundItem | null }
  | { type: "setZone"; id: string; zone: Zone | null }
  | { type: "setTrigger"; id: string; trigger: Trigger | null }
  | { type: "setRoomDialogue"; id: string; conversation: Conversation | null }
  | { type: "setWorld"; kind: "item" | "npc" | "quest" | "dialogue" | "var"; id: string; value: unknown | null }   // world/…
  | { type: "renameRef"; kind: "placement" | "item" | "npc" | "quest" | "var" | "dialogue"; from: string; to: string };   // rewrites every reference
```

- **Semantics.** Each op replaces a whole entity by key. Its inverse is the previous value, captured on apply.
- **Conflicts.** The service's last-writer-wins rule is per tile today (`services/builder/src/rooms.ts:3,211`). It extends to per entity key: two admins editing different nodes of one conversation conflict; editing different conversations does not. A conflict produces the existing resync toast.
- **Granularity.** Inside the conversation editor, one undo step is one committed line edit. The editor batches keystrokes the way `CommitText` does (`InspectorPanel.tsx:218`).
- **World ops** (`setWorld`) go to a **world draft**, the branch `builder/world`, with its own sequencer room `world`, because world files are shared by every room's branch. The room's branch records which world draft revision it was checked against (§10).

### 7.8 Playing in Play mode

See §8. In short: a **Test player** pill in Play opens the test-player sheet; conversations appear in an editor
panel docked over the game; the game shows swaps, people stand-ins and lines live.

### 7.9 Describe it for behaviour (`services/builder/src/ai`)

**Requests.**
- "Make Maud ask for water from the spring": a change in this room, possibly world-level.
- "Write a short quest for the hamlet": a new quest.
- "Give the chest a reason to be locked": one object.

**Tools** (strict, `additionalProperties: false`, no recursion; spec v2 §6.1 forced-tool-choice note applies):

```jsonc
{ "name": "submit_behaviour",
  "description": "Submit behaviour for the CURRENT room and the world: what objects do, people, things, conversations, a quest, areas. Call it to finish a behaviour request; call it again with corrections when the service reports check or completion errors.",
  "input_schema": { "type": "object", "required": ["feasible","reason","suggestion","title","summary","ops","newObjects"], "properties": {
    "feasible": {"type":"boolean"}, "reason": {"type":"string"}, "suggestion": {"type":"string"},
    "title": {"type":"string"}, "summary": {"type":"string"},
    "ops": { "type": "array", "items": { "anyOf": [
      { "$ref": "#/$defs/nameObject" },        // {type:"name", object, x, y, id}  -> setPlacementId by tile
      { "$ref": "#/$defs/objectBehaviour" },   // {type:"object", id, ops:[OP], itemOn:[ITEMON], examine}
      { "$ref": "#/$defs/person" },            // {type:"person", def:NPCDEF|null, spawn:{id, x, y, facing, wander, if:COND|null}}
      { "$ref": "#/$defs/thing" },             // {type:"thing", def:ITEMDEF}
      { "$ref": "#/$defs/groundItem" },
      { "$ref": "#/$defs/conversation" },      // {type:"conversation", id, scope:"world"|"room", speaker, start, nodes:[{id, steps:[STEP]}]}
      { "$ref": "#/$defs/quest" },             // {type:"quest", ...QUEST}
      { "$ref": "#/$defs/var" },
      { "$ref": "#/$defs/area" } ] } },        // {type:"area", id, zone, triggers:[TRIGGER]}
    "newObjects": { "type": "array", "items": { "$ref": "#/$defs/objectSpec" } } } } }
```

- **No recursion.** `STEP`, `COND` and `EFFECT` are written as unions in the tool schema. `COND` combinators are depth-limited: `all`/`any` hold leaf conditions or one `not` of a leaf (no recursion in strict schemas; a deeper condition is written with `if` steps). `nodes` is an array of `{id, steps}` because strict schemas cannot express free-form keys. The service converts it to the record form.
- **`submit_room` gains an optional `behaviour`** with the same `ops` array, so "a new room with a little quest" is one proposal.
- **Context.** The cached prefix adds the content schema (about 2.5k tokens, inference), the world index (item, person, quest and var ids with names, regenerated per request after the cache breakpoint because it changes), and one exemplar (§6.2 condensed).
- **The validation loop**, each step's failure fed back as `tool_result {is_error, issues}` for up to 3 repair rounds:
  1. strict schema;
  2. the content check (§9.1);
  3. the **completion search** (§9.2) for any quest the proposal touches;
  4. a **conformance run** of the simulator along the shortest completion path.
  The proposal card shows the path ("Talk to Maud → Open the Dwarf chest → Pray at the Grey Window → Use the cup on the Spring → Talk to Maud").
- **Proposals are shown in place.** Ghost people, tinted areas, "What it does" rows marked *proposed*, and a **Read it** button that plays the main conversation in the preview panel. Accept is one `batch` (room ops) plus one world-draft batch, shown as one history line.
- **Originality and tone rules** (house rules, `00-tech-meets-runescape.md`):
  - no Jagex names (no "Lumbridge", "Cook's Assistant");
  - the 70/30 rule applies to quests too;
  - relic lore follows the "what does a villager think this is for" test.
  The rules are added to `docs/assets/AI-RULES.md`.
- **Cost** (inference, same rates as spec v2 §6.6): a behaviour edit on Opus 5.5 at high effort is about 15k cached + 5k input and 6–12k output, so **≈ $0.15–0.30**. A small quest with a conversation is **≈ $0.30–0.60** with one repair.

## 8. Play-testing behaviour now, before Runic lands

### 8.1 Options

| Option | What it is | Verdict |
|---|---|---|
| A. **In-editor simulator** | A pure TS interpreter of format 2 (`tools/cache-build/src/content/sim.ts`, importable by the editor as `vista.ts` already is, `apps/builder/src/model/vista.ts:6`). Conversation preview, a requirement checker, a quest-step scrubber, a test player. | **Chosen, as the engine of play-testing.** It runs everywhere (editor, AI loop, `check`, CI), is deterministic, and is the conformance reference for every other interpreter. |
| A+. **The simulator drives the W2 overlay** | In Play, the simulator turns its state into what the overlay already carries: the full desired loc set (swaps applied), NPC stand-in locs, `host.json` specials with the current line, and zone triggers from `moo.draft.player`. A click in the game arrives as `moo.draft.pick {x, y, locId}` (`draft/index.ts:140`); the editor runs the matching op. | **Chosen, together with A.** It needs **no runecopy change**: every message used exists and is already parsed (`moo/draft/protocol.ts`). |
| B. Minimal interpreter in the MOO bridge | Port the simulator into runecopy's `LocalBridge`/`ClientSession`, with real chatbox widgets (231/217/219) and an inventory snapshot. | **Rejected for now.** It modifies runecopy well beyond the W2 overlay. NPCs need an NPC-info encoder the bridge does not have (`ServerBinaryEncoder.ts`). It would be a second interpreter to keep in sync, in a repo where Runic is about to provide the real one. |
| C. Wait for Runic | Play behaviour only on the engine author's server via the adapter. | **Rejected as the only path.** It blocks authoring on a dependency with no date, and Runic's client phase has not started (`RUNIC.md:848`). B6 is the Runic path when it is ready. |
| D. A runecopy dev server with Runic + adapter | Run the engine author's branch locally with the hamlet loaded. | **Later (B6).** This is where conformance is proven. It needs the NpcType/ObjType cache work and the engine author's time. |

### 8.2 The design (A + A+)

**The interpreter** (`sim.ts`, about 600 lines, inference):

```ts
type TestPlayer = { skills: Record<SkillKey, number>; carried: Record<Id, number>; vars: Record<VarId, number>;
                    quests: Record<Id, Id | "done" | null>; at: Tile; room: string };
type Event = { kind: "say"; who: string; lines: string[] } | { kind: "message"; lines: string[] } | { kind: "show"; item: Id; text: string }
           | { kind: "choose"; prompt: number; options: Array<{ index: number; text: string }> }
           | { kind: "effects"; applied: Effect[] } | { kind: "rejected"; reason: string } | { kind: "end" };
interface Session {                                  // one op, conversation or trigger in progress
  next(): Event;                                     // advance one step
  choose(index: number): void;                       // answer the current prompt (validated against the shown options)
}
function startOp(w: WorldPack, p: TestPlayer, target: { placement?: Id; npc?: Id; item?: Id }, label: string): Session;
function startItemOn(w: WorldPack, p: TestPlayer, item: Id, target: { placement?: Id; npc?: Id; item?: Id }): Session;
function onMove(w: WorldPack, p: TestPlayer, to: Tile): Session[];          // area triggers fired by the step
function visible(w: WorldPack, p: TestPlayer, room: string): { npcs: Id[]; items: Id[]; swaps: Record<Id, ObjectKey | null> };
```

Rules the simulator fixes for every interpreter (the conformance contract):
- `do` is atomic: if any `take` fails, nothing in the step is applied and `rejected` is emitted.
- `if` is evaluated when reached.
- `choose` hides options whose `if` is false.
- `once` sets its flag after `run` finishes.
- The `echo` default is true.
- Lines wrap at 48 characters (`wrapLines`, packages/kit/src/chatbox.ts; a newline starts a line, a longer word stays whole).
- No randomness. `wait` is counted in ticks, not slept.

**In Build:**
- The **test player strip** sits at the top of the conversation sheet and the Story tab: step, carried things, remembered flags, skill levels, "Fresh player".
- The **preview** plays as bubbles.
- **Step scrubber.** The Story tab's step scrubber sets the test player to "just reached step N" by replaying the shortest path the completion search found, so the carried things match too.

**In Play** (the W2 iframe):
1. **People.** Each visible person is shown by a stand-in loc on their tile through the overlay's loc set. The stand-in is a DSL object (`npcStandIn`, a simple painted figure on a plinth with `actions: ["Talk-to"]`), rebuilt into the base cache once like any new object. Wander is not shown.
2. **Swaps** are applied in the overlay's loc set. The overlay is a full desired state, so a swap is just a different id (`protocol.ts:8-13`).
3. **Clicks.**
   - A click on a loc arrives as `moo.draft.pick`. The editor maps `(x, y, locId)` to a placement id or a stand-in.
   - If the target has one action, the simulator runs it.
   - If it has several, the editor shows them as a small menu at the click point, because the pick does not carry the chosen option.
   - The client also narrates the tile's special, if any (`ClientSession.ts:103-113`). For placements with behaviour, the overlay therefore carries **no** special, so the game does not speak over the simulator.
4. **Conversations and messages** play in a **chat panel docked over the bottom of the game** (editor-side), in the chatbox's place and style, with the choices as buttons. Effects update the test player and re-send the overlay.
5. **Areas.** `moo.draft.player` (`draft/index.ts:153`) feeds `onMove`, and the triggers fire.
6. **Inventory.** A "Carrying" strip in the panel shows the things. Using one on something: click a thing in the strip, then click in the game. The next pick is an item-on.

**One optional runecopy change**, offered to the engine author and not required: add `action: string` to `moo.draft.pick` (one
field, in the W2 module he already reviewed). It removes the editor's disambiguation menu when an object has
several actions.

### 8.3 What can be verified where (honest)

| Question | In-editor simulator | Play (A+) in the real client | Runic (B6) | Only on an authoritative backend |
|---|---|---|---|---|
| Conversation text, branches, loops | **yes** | yes (editor panel) | yes (real chatbox) | — |
| Requirements and effects logic | **yes** | yes | yes | — |
| A quest can be completed | **yes** (search, §9.2) | by playing it | by playing it | — |
| Objects swap in the world | — | **yes** (overlay loc set) | yes | — |
| Clicking the right thing at the right tile | — | **yes** (pick to op) | yes | — |
| Menu labels as players see them | — | **yes** (loc definition `actions`; a new label needs a base rebuild, ≈ 2 s, the W2 rebase path) | yes | — |
| Area triggers on walking | partial (tile list) | **yes** (`moo.draft.player`) | yes (`<zone>`) | authoritative only with server positions |
| What a person looks like, wander, animation | — | **no** (static stand-in) | yes, once NpcTypes exist (B6) | — |
| Real chatbox, choice widget, journal interface | — | **no** (editor panel imitates it) | yes | — |
| Inventory interface, item icons | — | **no** (editor strip) | yes (ObjTypes, B6) | — |
| Tick timing, `wait`, simultaneous players | simulated | — | **yes** | yes |
| Cheating, persistence, other players' views | — | — | partial | **yes** |
| Rewards reaching the chain (`Skills.addXp`) | — | — | — | **yes** (B7) |

Play (A+) is a faithful test of **logic, wording, layout and flow**. It is not a test of the engine's UI or of
authority. B6's conformance transcript closes the first gap. The backend closes the second.

### 8.4 Conformance transcripts

`world/tests/<quest>.transcript.json` is a recorded run: the inputs (move, op, item-on, choose) and the expected
events. The simulator generates it on demand ("Record this run" in Play), and `check` replays it. The Runic
adapter (B6) and any later backend must reproduce it byte for byte. The hamlet example's transcript:

```
move 9,5→9,7   enter square           message "An old woman by the Blue Spring waves you over."   set quiet-spring.waved
op maud Talk-to                        Elder Maud: "The Blue Spring has gone quiet. …"   choose[1 "I'll get the cup out for you.", 2 "Not today."]
choose 1                               You: "I'll get the cup out for you."   Elder Maud: "Bless you. …"   stage quiet-spring=find-cup; give maud-key
op dwarf-chest Open                    message "You slide open the bottom drawer. …"   give tin-cup; stage fill-cup
use tin-cup on blue-spring             message "The spring stays silent. Maybe it needs to know you first."
op grey-window "Pray at"               message "You light a candle …"   set quiet-spring.prayed
use tin-cup on blue-spring             message "You hold the cup …"   take tin-cup; give spring-water; stage bring-water
op maud Talk-to                        You: "Here, fresh from the Spring."   take spring-water; complete quiet-spring (+1 QP, +100 prayer XP)   Elder Maud: "Oh, that's the taste …"
```

## 9. Validation

### 9.1 Content rules (`cache-build check`, the editor's live rules, the AI loop)

The rules run from one pure module, `tools/cache-build/src/content/check.ts`, beside the room rules
(`room.ts:560`). `check <slug>` runs them when `content.json` or `world/` exists; `check-world` runs the
world-level rules alone.

| Rule id | Level | What |
|---|---|---|
| `content-schema` | error | `content.json`, `world/*` against their JSON schemas |
| `ref` | error | every reference resolves: item, person, quest, quest step, var, skill (`world.json`), zone, placement id, conversation, node, object key (swap, item model), `call` hook (`world.json hooks`) |
| `placement-id` | error | unique in the room; pattern; an `objects` key names an existing placement |
| `menu` | error | each op label is in the object's `actions` or the placement's `menu`; at most 5; a `menu` on a wall piece warns |
| `spawn-tile` | error | people and ground items are inside the room, on a free walkable tile, not in a vista; wander does not leave the room |
| `zone` | error | inside the room bounds; non-empty |
| `goto` | error | a `goto`, `then`, `else` or choice target names a node of the same script (the §6.2 `flowing` fixture) |
| `unreachable-node` | warning | a node no path from `start` reaches |
| `dead-loop` | error | a cycle of nodes with no `choose` on it (the player would be stuck) |
| `choices` | error | 2..5 choices; option text ≤ 64 characters |
| `text` | error/warning | every line ≤ 200 characters (error); a `say` that wraps to more than 4 chatbox lines (warning) |
| `skill` | error | a skill key not in `world.json`; a level outside 1..99 |
| `quest-step` | error | `stage … to` names a step of that quest; a comparator names a step |
| `step-reached` | error | every step is set by some effect somewhere in the world |
| `step-left` | warning | a non-final step that no effect leaves |
| `quest-complete` | error | the completion search (§9.2) finds no path from a fresh player |
| `lost-item` | warning | a `take` whose item is droppable, or could be consumed elsewhere, between the step that gives it and the hand-in, with no second source (a soft-lock) |
| `take-ungated` | warning | a `take` with no preceding `has` condition on that path (the transaction will fail at runtime) |
| `var-use` | warning | a var read but never written, or written but never read |
| `budget` | error | over `world.json limits` (nodes per script, ops per object, people per room) |
| `ids-lock` | error | the lock is not append-only against `main` (an id changed or vanished) |
| `transcript` | error | a conformance transcript (§8.4) no longer replays: the first step whose events differ (B2) |

### 9.2 The completion search

Explore the abstract player state from a fresh player:
- the state is the quest steps, the vars, carried counts and skill levels;
- the moves are every op, item-on, conversation path and trigger reachable in the world's rooms;
- the search is breadth first, with states hashed.

Skills are assumed trainable up to the levels any condition names, unless `world.json` marks a skill as not yet
trainable. A gate on such a skill is then a dead end, and the search reports it ("the chest needs Strength 10;
Strength can't be trained yet, and the key path is the only other way").

Bounds:
- 200k states or 2 s per quest (inference: small beats explore a few hundred states);
- past the bound, the result is `unknown` with a warning, never a pass.

Outputs: the shortest path (used by Story's "Can it be finished?", the step scrubber and the AI proposal card),
or the reason it failed (the last reachable steps and the blocking conditions).

## 10. Multi-author: what the engine author needs to start building

1. **Access.** Add the engine author's wallet to `rooms/admins.json` (`{address, label: "<name>", owner}`). SIWE sign-in already works for any listed address (`services/builder/README.md:54-68`; the list is re-read on change, `services/builder/src/admins.ts:21-31`). Whether he is `owner: true` (can publish and spend the AI budget) is the studio owner's call (open decision 7).
2. **Reaching the editor.** The service binds to 127.0.0.1 today. A shared session needs the builder service and the editor on a host the engine author can reach (a tunnel or a small VM), with the cache server and W2 draft sessions alongside. This is an operator setup, not a code change.
3. **Review flow.**
   - Room work stays as is: one branch `builder/<slug>` per room, and `submit` opens a PR with the check output (`README.md:248-255`).
   - World work goes on `builder/world`; it is submitted and reviewed like a room.
   - A room PR that references world content not yet on `main` lists the world PR it depends on, and `check` runs against `main` plus that world draft.
   - The ids lock merges as a union. A conflicting allocation fails `ids-lock`, and the service re-allocates on rebase.
4. **Shared vocabulary.** This spec's mapping table and the transcript format are the contract between us (format, editor) and the engine author (Runic adapter). Changes to either go through a PR both review.
5. **His first useful build** (suggested): port "The Quiet Spring" through the adapter on his branch (B6). That proves the mapping before a second beat is written.

## 11. Milestones (each shippable alone)

| M | Deliverable | Acceptance |
|---|---|---|
| **B1 Format and check** | JSON schemas for `content.json` and `world/*`; `placements[].id`; loaders; `check` content rules (§9.1, without the search); `migrate-content`; `world/` with the §6.2 example (and its intentional `flowing` fixture fixed in a second commit) | The hamlet example passes. 12 broken fixtures each fail with the expected rule id. Office, lobby and green bundles are byte-identical (stability test). `check` on every existing room is unchanged. |
| **B2 Simulator and completion search** | `content/sim.ts`, the conformance contract (§8.2), `content/search.ts`, transcripts and their replay in `check` | The §8.4 transcript replays exactly. The search finds the 5-action path for the hamlet quest (talk and accept, open, pray, use, talk) in < 100 ms. Removing the key gate's Strength alternative and the key gives `quest-complete` with a reason that names the chest. Property test: 1,000 random walks never apply a partial `do`. |
| **B3 Authoring in Build** | Person and Thing groups, placing people and ground items, "What it does" with Only if / Then, the conversation outline and its map, the Story tab, Areas, the `ContentOp`s through the sequencer, the world draft | A scripted run builds the §6 beat from an empty `content.json` using only the UI (smoke test). Each edit is one undo step. Two editors editing different conversations do not conflict; the same node does (resync toast). The layout works at 375 px. |
| **B4 Play-test with behaviour** | Test player, preview, the step scrubber; in Play: stand-ins, swaps, pick to op, item-on, area triggers, the docked chat panel, "Record this run" | The §8.4 transcript is reproduced **by playing in the real client** (driver script); every swap is visible in the game within the W2 latency (p95 measured, reported against 451 ms); **zero** runecopy changes; zero transactions. |
| **B5 Describe it: behaviour** | `submit_behaviour`, `submit_room.behaviour`, content check, search and conformance in the repair loop, the proposal card with path and Read it | 10 scripted prompts on the hamlet and a new room: ≥ 8 produce proposals that pass check and complete their quest within 3 rounds; Accept is one history line; costs are logged and under `perRequestUsd` |
| **B6 Runic adapter and cache types** (the engine author owns the runecopy side) | `build-world` appends NpcType and ObjType from `world/`; world pack; `<WorldContent>`/`<PlayerContent>` in runecopy on the engine author's branch; gaps G1–G4 closed or worked around | The §8.4 transcript reproduces on a local runecopy server with the hamlet loaded (Runic's own test harness: `render`, `act`, `talk`, `choose`, `op`, `RUNIC.md:766-772`); the existing seeded replay stays byte-identical |
| **B7 Authority, first verbs** | When the backend exists: `op`, `useItemOn`, `choose`, `inv`, `var`, `quest`, and `xp` routed to `Skills.addXp` through a registered writer | A completed quest's XP appears in `Skills.xpOf` on Sepolia through the sponsor; a client that skips a gate is rejected by the backend (negative test) |

B1, B2, B3, B4 and B5 need no runecopy change. B6 is the engine author's. B7 waits for the backend.

### 11.1 B1 notes (built 2026-10-22; report `docs/research/editor-behaviour-b1-report.md`)

Where the spec was silent or the build had to choose, the smallest decision was taken:

- **Where it lives.** One schema file, `rooms/schema/content.schema.json`: its root is `content.json`, and every
  `world/` document kind is a `$defs` entry (`WorldManifest`, `ItemFile`, `NpcFile`, `QuestFile`, `DialogueFile`,
  `VarsFile`, `IdsLock`). Code in `tools/cache-build/src/content/`: `types.ts`, `parse.ts` and `check.ts` are pure
  (the editor can import them, as it imports `vista.ts`); `load.ts`, `run.ts`, `facts.ts`, `migrate.ts` and
  `pack.ts` use the file system. `schema.ts` gained `$defs`, local `$ref`, `anyOf` and `min/maxProperties`.
- **Every `world/` document and `content.json` carries `schema: 1`**; `world.json` also `format: 2` and an optional
  `notes`. A room-only conversation in `content.json` `dialogue` carries `id`, equal to its key. Ids are 2–48
  characters (`^[a-z][a-z0-9-]{1,47}$`), so a node named `a` is a schema error.
- **Structure in the schema, judgement in the rules.** Text lengths, choice counts, menu sizes and skill levels are
  rules (`text`, `choices`, `menu`, `skill`), not schema bounds, so each fails with its own rule id.
- **When `check <slug>` runs the content rules.** Only for a room with a `content.json` or placement ids, not merely
  because `world/` exists; any other room gets its room check unchanged (the same result object). World-level issues
  (a quest step nothing reaches) appear in the `check` of every room with content; `check-world` reports everything.
  `content-schema` issues stop the other content rules, as a room schema error does.
- **Rule boundaries.** An unknown skill key is `skill` (not `ref`); a step name that is not the quest's is
  `quest-step`; a trigger on `enter`/`leave` without a zone is `zone`; `wait` in a conversation and a `say` whose
  `who` is not `npc`, `player` or a person are `ref`. An `objects` key with no placement is `placement-id`, and its
  behaviour is still checked.
- **`take-ungated`** is a forward dataflow over each script: an item is known carried after a `has` condition (in
  either branch sense), an earlier `give`, or as the item of an item-on. **`lost-item`** is static in B1: a droppable
  item handed in with one source, or an item taken in several places with one source; the path-aware version belongs
  with the B2 search.
- **The ids lock in B1 holds quest stage values** (`quests.<id>.stages` and the completion value `done`), allocated
  by `check` the way it allocates regions (spaced by 10, `done` after the last step, an insert takes the midpoint).
  NPC, item, var and variant-loc ids need the stock cache's last ids and come with B6. `ids-lock` compares against
  `git show main:world/ids.lock.json` (there is none on `main` yet).
- **The world pack is all of `world/`** (manifest, definitions, vars, lock) as canonical JSON, not only the
  definitions the built rooms reference: a superset, so every room of a build names the same pack.
  `manifest.content = {sha256, worldPack}` holds the pack's full SHA-256 and its name; `content.json`'s own hash is
  in `manifest.files` like any bundle file.
- **Skills.** The 24 keys include Sailing; `runic` names are Runic's `SkillId` member names by inference (Runic's
  enum was not re-read for B1); `chain` is `<key>Xp`. Trainable (no flag): prayer, cooking, woodcutting, fishing,
  crafting, smithing, mining (the kit has their objects; prayer is the quest's reward); the other 17 are
  `trainable: false`. Strength is among them, so B2's search will find the chest's Strength 10 alternative a dead
  end and the key the way through.
- **The item models** (`ironKey`, `tinCup`, `tinCupFull`) were hand-written DSL, not made with Describe it: no API
  spend for three small things; the adventure kit set the precedent.
- **hamlet** gains `unreachableOk: ["19,0"]` (the corner behind the chicken coop): its room check already failed on
  `reachability` on `75b7df5b8`, and the example has to pass.

### 11.2 B2 notes (built 2026-10-22; report `docs/research/editor-behaviour-b2-report.md`)

Where the spec was silent or the build had to choose, the smallest decision was taken:

- **Where it lives.** `tools/cache-build/src/content/`: `sim.ts` (the interpreter), `transcript.ts` (the Driver,
  record, replay, the one-line reading), `search.ts` (the completion search), `script.ts` (`wrapLines`, `scriptOf`,
  moved out of `check.ts` so the simulator does not import the rules). All four import only each other and
  `types.ts`, and use no clock, randomness, Node or DOM API (a test reads their sources to hold this).
- **The world the simulator plays** is `SimWorld = {world, rooms: {<slug>: {content, placements?}}}`, the §8.2
  `WorldPack` as loaded. (`WorldPack` already names the hashed JSON of §4.6 in `pack.ts`.)
- **The test player** gains what effects can change: `xp`, `questPoints`, `swaps` (`"<room>/<placement>"`),
  `ground` (spawned items, keyed `"<room>/<item>@<x>,<y>"`), `taken` (content ground items picked up) and `worn`
  (the format has no equip effect; the test-player strip may set it). Flags are stored as 0/1. Skills are levels;
  XP does not raise them. A fresh player has every `world.json` skill at 1 (Hitpoints 10) and no quest started.
- **Events.** The §8.2 union gains `trigger {trigger, on, zone?}` (the "enter square" of §8.4) and
  `wait {ticks}`; `choose` carries `title` when the step has one. `say.who` is `"player"` or a person id: `"npc"`
  resolves to the conversation's speaker, else the person talked to; in an object, item or trigger script with no
  person, a `say` without `who` is the player. Say lines are wrapped at 48; game messages are not.
- **Transactions.** A rejected `do` emits `rejected` and **stops the script** (the session ends). Besides a `take`
  of something not carried, a `do` fails on: an `add` past the var's `max` or below 0; `stage` or `complete` on a
  finished quest; a `stage` that starts a quest whose `requires` do not hold. `give` has no inventory limit yet;
  `call` is recorded in the event and changes nothing in the simulator.
- **Small semantics.** A node that runs out ends the session (nodes have no order to fall into). A `choose` whose
  options are all hidden is skipped. An op whose gate fails with no `otherwise` does nothing (only `end`). A
  `quest` condition with no comparator means `started: true`; `from`/`before` order a quest's state as not
  started < steps in order < done. "Talk-to" plays the spawn's `talk`, else the person's. "Take" on a ground item
  is implicit and one transaction (carried, and gone from the ground). A use with no matching `itemOn`/`on` says
  "Nothing interesting happens."; an op label the target lacks is `rejected`.
- **Triggers.** A move compares zones at its two ends (as `moo.draft.player` reports tiles); a trigger's `if` and
  `once` are read when the move happens; several fire in the content's order. `once` is set when the trigger's
  session ends, after `run` (also after a rejection), as one more `effects` event. Starting an op, a use or a move
  walks away from an open conversation, as the client closes a dialogue.
- **The search** (§9.2). A move is one whole action: an op, a use, a conversation along each sequence of choices
  (at most 8) or walked away from at any prompt, walking into an area (a trigger), or training a *trainable* skill
  to a level some condition names. Every room with content is assumed reachable (no travel moves yet). Moves are
  tried in a fixed order (people, objects, ground items, carried items, areas, training; rooms by slug; content in
  file order), so the path is stable. The state key leaves out what no condition reads (position, XP, swaps). **The
  bound is 200k states, not 2 s**: a time bound would make the answer depend on the machine; the hamlet needs 14
  states and about 1 ms. A failure names the step it stops at, every effect that would move the quest on (with its
  op or conversation and node), and the leaves of the conditions on the way that held in no reachable state, with
  the cause when it is static (an item nothing gives; a skill `world.json` marks `trainable: false`).
- **When B2 runs in `check`.** `quest-complete` and `transcript` run only when the other content rules found no
  error, so each B1 fixture still fails with exactly its own rule; they are world-level, so they appear in the
  check of every room with content. The B1 fixture `never-completed` (no `complete` anywhere) now also fails
  `quest-complete` and `transcript`, rightly. Rooms without content are untouched.
- **Transcripts.** `world/tests/<name>.transcript.json`: `{schema, quest, room, start, note?, steps: [{input,
  text, events}]}` with `input` one of `{move: {from, to}}`, `{op: Target, label}`, `{use, on: Target}`,
  `{choose}`. `events` are the contract; `text` is the §8.4 line derived from them and is compared too. The file
  holds every line in full where §8.4 abbreviates with "…", and writes a step as `stage quiet-spring=fill-cup`.
  `cache-build record-transcript <file>` re-records one; the schema is `$defs.Transcript`. The world pack does not
  include `world/tests`.
- **`lost-item` stays static.** The path-aware version needs a Drop action in the simulator; it is a follow-up.

## 12. Risks

| Risk | Mitigation |
|---|---|
| Runic changes shape under us | The format maps to Runic *concepts* (runes, requirements, dialogue steps, the store), not file paths. The adapter is the only coupling. Gaps are listed (§5.3) instead of being designed around silently. |
| The format grows into a programming language (more step kinds, expressions) | Closed vocabularies. A new step or effect needs a Runic counterpart and a row in §5. Anything else goes through `call`. |
| The 16-bit loc id space (61000+ objects, 63000+ vista copies, variants) | Menus stay at type level by default; variants are rare and counted by `check`; the library is about 102 objects today. If the ceiling nears, a renumbered world cache is a scheduled fork (ARCHITECTURE §3.6). |
| Quest-step values and var ids are persisted player state | Append-only lock, the `ids-lock` rule, midpoint insertion. A step removed after publish is kept as a retired value. |
| Stand-ins make NPC-heavy beats feel wrong in Play | Say so in the UI ("People show as stand-ins until the world has people"). B6 brings real NPCs. |
| World drafts conflict between rooms | One world draft with one sequencer; union-merge lock; check against main plus the world draft. |
| Simulator and Runic diverge | Transcripts are the contract, replayed in `check` and in Runic's harness (B6). |
| Originality (quest plots, names) | AI rules plus review; the provenance rule extends to content files (author and model per file, as for objects). |
| Authority is assumed, not built | §5 and §8.3 say exactly which verbs are presentation and which need a backend. Nothing in the client is trusted for progress until B7. |

## 13. Open decisions (each with a recommendation)

1. **What people look like.** Options: (a) humanoids built from the stock identity kits the client already uses for avatars; (b) original DSL-modelled figures (static, no animation); (c) both, with (a) for villagers and (b) for creatures. **Recommend (c)**, with (a) gated on an IP read like the one ARCHITECTURE §6.6 asks for. Stand-ins until decided.
2. **Hydrate or compile.** **Recommend hydrate** (§5.1), with compile as a later eject tool. **Accepted (B1).**
3. **Where behaviour lives.** **Recommend separate `content.json` + `world/`** (this spec). The alternative, `room.json` schema 2 with a `behaviour` block, is rejected in §14. **Accepted (B1).**
4. **World-shared state** (a door open for everyone, a shared stall). **Recommend per-player only in format 2.** World state needs authority from day one, and Runic does it with world components. Add `scope: "world"` on vars when the backend exists. **Accepted (B1).**
5. **Chance and timers.** **Recommend none in format 2.** Add `chance` with the beacon (ARCHITECTURE §3.3) and respawn timers with B6. **Accepted (B1).**
6. **Pinning the world pack.** **Recommend** recording the world pack hash in the room manifest now (B1), and a `WorldVersions` changelog line per world pack on publish (no contract change). **Accepted (B1)**: the manifest part is built; the changelog line comes with publishing.
7. **The engine author's role in the builder.** Owner (publish, AI budget) or editor (submit for review). **Recommend owner**, as co-owner, with the AI per-admin daily cap unchanged. This is the studio owner's call. **Pending**: the engine author is not in `rooms/admins.json` yet.
8. **The `moo.draft.pick` action field.** **Recommend offering it to the engine author** as the only runecopy change in this spec, optional, after B4 ships without it.
9. **Skill set.** **Recommend the OSRS-shaped 24 skill keys in `world.json`** (Runic's `SkillId`), with `trainable: false` on the ones the MOO world has no content for, so gates on them are flagged. **Accepted (B1).**

## 14. Rejected alternatives (one line each)

- **TSX as the content format:** it is code; the AI would write code; Rust backends cannot read it; and Runic is the engine author's surface, not our file format.
- **A `behaviour` block inside `room.json` (schema 2):** it changes every room's bundle hash, mixes geometry and behaviour review, and duplicates world-level things (people, items, quests) into each room.
- **OSRS numeric ids in the format:** they are unreadable, unstable for our appended types, and tie the format to one cache.
- **Content-addressed ids for items and quests:** a typo fix would orphan every player's inventory and progress.
- **A node-graph-first conversation editor:** heavy at phone width, slow to type into; kept as a read-only map.
- **Nested (tree) scripts:** recursive strict tool schemas, and harder reachability checks; flat nodes with `goto` express the same with lazy splices.
- **An interpreter in the MOO bridge now (option B):** a second interpreter in a repo where Runic is the real one, and a runecopy change beyond W2.
- **Waiting for Runic:** authoring would stall on a dependency with no date.

## 15. Sources read

- **this repo** (this branch, from `main` `75b7df5b8`):
  - specs and ADRs: `docs/mvd/WORLD-EDITOR-V2-SPEC.md`, ADRs 0007, 0013–0016, `docs/world/00-tech-meets-runescape.md`, `02-adventure-starter-kit.md`;
  - rooms: `rooms/schema/room.schema.json`, `rooms/hamlet/room.json`, `rooms/README.md`, `rooms/admins.json`;
  - assets: `assets/src/objects/generated/{index,drawerChest,coolerWell,crtShrine,smithAnvil,ledgerStone}.json`;
  - cache-build: `tools/cache-build/src/{bundle,world,room,cli}.ts`;
  - editor: `apps/builder/src/model/{ops,room,vista}.ts`, `apps/builder/src/ui/InspectorPanel.tsx`, `apps/builder/src/state/usePlay.ts`, `apps/builder/src/play/protocol.ts`;
  - service: `services/builder/src/{admins,rooms}.ts`, `services/builder/src/ai/tools.ts`, `services/builder/README.md`;
  - contracts: `contracts/mvd/src/{Skills,Room}.sol`, `contracts/mvd/test/MvdTest.sol`, `contracts/world/src/Items.sol`;
  - reports: `docs/research/editor-w2-report.md`.
- **runecopy `origin/claude/runic-content-primitives` at `060ea6d48`** (read-only; fetched file by file from GitHub at that commit because this session's git access was confined to its own worktree):
  - docs: `RUNIC.md`, `docs/{ARCHITECTURE,PORTING}.md`;
  - core: `apps/server/src/runic/{index,host,dialogue,store,locs}.ts(x)`;
  - vanilla glue: `apps/server/gamemodes/vanilla/runic/{index.tsx,requirements.ts}`, `spellbook/{BerryBushes,TeaStalls}.tsx`;
  - reference port: `quests/definitions/cooksAssistant/{CooksAssistant.tsx,index.ts,journal.ts,constants.ts}`.
- **runecopy `feat/moo-draft`** (the `runecopy-w2` checkout, read-only): `apps/client/moo/{README.md, draft/{protocol,index}.ts, bridge/{ClientSession,RoomModel,inbound,LocalBridge}.ts, xrsps/ServerBinaryEncoder.ts}`.
