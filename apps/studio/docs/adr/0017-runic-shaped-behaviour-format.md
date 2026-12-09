# ADR 0017: A Runic-shaped behaviour format (world format 2: data beside geometry, hydrated into Runic)

> **Handoff note (2026-10-24).** Kept as history. Paths it names under `docs/research/`, `docs/north-star/`,
> `contracts/` (except `contracts/mvd/deployments/11011.json`), `tools/` (except `tools/cache-build`), the humanoid
> character pipeline and other ADRs were removed in the Runic handoff cleanup and are in the tag
> `archive/pre-runic-handoff-2026-10-24`.

- Status: **proposed** (2026-10-22; for the owners)
- Spec: `docs/mvd/WORLD-EDITOR-BEHAVIOUR-SPEC.md` (the evidence, the mapping table, the worked example, milestones B1–B7)
- Builds on: ADR 0007 (mechanism below the hook, policy above it), ADR 0014 (world editor v2), ADR 0015 (the
  adventure world), ADR 0016 (open rooms; the precedent for additive schema-1 fields)
- Related: Runic, runecopy `origin/claude/runic-content-primitives` `060ea6d48`: `RUNIC.md`,
  `docs/{PORTING,ARCHITECTURE}.md`

## Context

The world editor authors geometry. A room file (`rooms/schema/room.schema.json`, schema 1) can hold placements,
floors, exits and one narrated line per "special" tile, and nothing else. The adventure world (ADR 0015) needs
people, things you carry, gates, per-player memory, conversations, quests with a journal, and triggers.

Runic is a React-reconciler layer over the runecopy server. In Runic:
- content is runes (`<loc>`, `<npc>`, `<obj>`, `<item>`, `<zone>`) with `ops`;
- state goes through a store (`dispatch`, `useQuestStage`, `useVarp`);
- dialogue compiles to the engine's `DialogueStep` union;
- gates use a `Requirement` primitive.

The engine author plans to put a thin authoritative backend under it later, possibly Rust/SQL, with content as data
(`docs/ARCHITECTURE.md` open decision 4). The editor has to produce content that Runic can run, without
the format being Runic's code and without waiting for Runic to ship.

## Decision

1. **Behaviour is data beside geometry: world format 2.**
   - `rooms/<slug>/room.json` stays schema 1. Its one addition is an optional `placements[].id`.
   - Per-room behaviour lives in a new optional `rooms/<slug>/content.json`.
   - Shared definitions live in a new top-level `world/`: items, people, quests, shared conversations, declared vars, and `world.json` (policy: the skill set, `call` hooks, limits).
   - A room without `content.json` builds byte-identically. The prologue pins are unchanged.
2. **Three closed vocabularies and one graph.**
   - *Conditions* are a superset of Runic's `Requirement`: skill, has item, quest step, flag or var, quest points, and `all` / `any` / `not`.
   - *Effects* are the only state writes. They map onto Runic's `dispatch` actions and the quest service: give, take, set, add, stage, complete, xp, swap, spawn, and `call`.
   - *Steps* map onto `DialogueStep`: say, message, show, choose, do, if, goto, play, wait.
   - *Scripts* are flat graphs of named nodes joined by `goto`. They are used for conversations and for what an object does.
   - Nothing in the format is code. `call` names a hook from an allow-list (ADR 0007).
3. **Every format concept has one Runic counterpart.** The spec's §5 table lists it, and also says whether the concept needs an authoritative verb or is presentation only. A concept without a counterpart is listed as a Runic gap with a proposed fix (G1–G6), not designed around silently.
4. **Slug ids, with numeric engine ids from an append-only lock.** NPC types, item types, varps and quest-step values are allocated by the build into `world/ids.lock.json`. This is the same discipline as the object library's `61000 + index`.
5. **Runic runs the format by hydration.** A generic `<WorldContent>`/`<PlayerContent>` tree reads the world pack at runtime. Generating TSX is a later, optional eject tool. the engine author owns the adapter. The contract between us is the format, the §5 mapping, and **conformance transcripts**: recorded inputs and expected events that every interpreter must reproduce.
6. **Play-testing before Runic.** It uses an in-editor simulator, a pure TypeScript interpreter shared by the editor, the AI loop and `check`. In Play mode the simulator drives the existing W2 draft overlay: loc swaps, NPC stand-ins, lines, and `moo.draft.pick` / `moo.draft.player` coming back. This needs no runecopy change. The simulator is the reference implementation for the transcripts.
7. **`check` validates behaviour.** It reports dangling references, unreachable or stuck conversation nodes, unknown skills, items that can be lost before a hand-in, and quests that cannot be completed from a fresh player (a bounded state search). An unknown result is never a pass.

## Consequences

- New files and code:
  - `world/`, `content.json` and their JSON schemas;
  - a content checker, a simulator and a completion search in `tools/cache-build/src/content/`, imported by the editor as `vista.ts` already is.
- The editor gains:
  - People and Things in the library;
  - "What it does" (Only if / Then) in the inspector;
  - a conversation outline editor, a Story tab and Areas;
  - content `Op`s through the same sequencer;
  - a world draft branch (`builder/world`) for shared definitions.
- Describe it gains `submit_behaviour` and an optional `behaviour` on `submit_room`. The repair loop includes the content check, the completion search and a simulator run.
- `build-world` will append NpcType and ObjType records (B6). The world pack hash is recorded in room manifests.
- Nothing played before an authoritative backend exists is trusted for progress. The only authoritative behaviour verb onchain today is `Skills.addXp`.
- Out of format 2, each with a named seam: combat, chance, skilling loops (through `call` to Runic's gathering and production primitives), shops, world-shared state, NPC respawn timers, custom interfaces.

## Considered options

- **TSX (Runic components) as the content format.** Rejected: it is code; the AI would write code; a non-TypeScript backend cannot read it; and it makes Runic's surface our file format.
- **A `behaviour` block in `room.json` (schema 2).** Rejected: it changes every room's bundle hash, mixes geometry and behaviour review, and duplicates world-level definitions per room.
- **OSRS numeric ids, or content-addressed ids, in the format.** Rejected: numeric ids are unreadable and tied to one cache; content hashes would orphan player inventories and progress on a text fix.
- **An interpreter in the MOO bridge now.** Rejected: it would be a second interpreter in runecopy beyond the W2 overlay, and the bridge has no NPC encoder.
- **Waiting for Runic.** Rejected: authoring would stall on a dependency with no date.

## Open decisions (recommendations in spec §13)

- What people look like: stock avatar kits after an IP read, original DSL figures, or both.
- World-shared state (recommended: not in format 2).
- Chance and timers (recommended: not in format 2).
- How the world pack is recorded on publish (recommended: room manifest plus a `WorldVersions` changelog line).
- The engine author's builder role (recommended: owner; the studio owner's call).
- The optional `action` field on `moo.draft.pick`.
- The skill set.

## Glossary additions (on acceptance)

- **World format 2.** `room.json` (schema 1, with placement ids), plus `content.json` per room, plus `world/` definitions and the ids lock.
- **Effect.** One of the format's closed list of state writes. Only effects change state. One `do` step is one transaction.
- **Conformance transcript.** A recorded run (inputs and expected events) that every interpreter of the format must reproduce.
- **Stand-in.** A placeholder loc that shows a person in Play mode until the world cache has NPC types.
