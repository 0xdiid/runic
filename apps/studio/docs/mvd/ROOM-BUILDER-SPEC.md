# MVD Room Builder: specification

> **Handoff note (2026-10-24).** Kept as history. Paths it names under `docs/research/`, `docs/north-star/`,
> `contracts/` (except `contracts/mvd/deployments/11011.json`), `tools/` (except `tools/cache-build`), the humanoid
> character pipeline and other ADRs were removed in the Runic handoff cleanup and are in the tag
> `archive/pre-runic-handoff-2026-10-24`.

Status: accepted 2026-10-21 (owner: "keep the registry ownership simple while we build and test
this, `rooms/` is fine, do whatever you think is best"). Decisions: registry owner stays the
Sepolia deployer EOA for now; the deploy panel signs with that key from `~/.runic/` on this
machine behind admin login (a wallet or Safe later); drafts under `rooms/` in this repo with PR
review; presentation re-pins via `WorldVersions.publish` in v1; object authoring stays in code
(generator + provenance, agent-assisted) in v1. A local tool for admins to create rooms, preview them in the real
client, deploy them to the game and link them into the world. Builds on what exists: rooms are
registry data on Shape (`WorldRegistry.proposeRoom/proposeExit`, 48 h timelock), presentation is a
layout baked into the client's cache by `tools/cache-build`, and the office (`assets/src/office`)
is the first room made this way by hand.

## 1. Goals and non-goals

Goals

- Admins log in with their wallet and see every room: live, proposed, in review, draft.
- A room is a shared draft: any admin can edit it; edits are versioned; two admins editing see each
  other's changes.
- Rooms are built from a palette of existing objects on a tile grid, with walls, floor, spawn,
  narration, interactive specials and exits.
- One click previews the draft in the actual game client (3D, walkable, collision), not a mock-up.
- Deploy is a pipeline, not a ritual: checks → cache build → onchain proposal → timelock → live,
  with the status visible at each step.
- A deployed room is fully linked: exits in both directions, reachable through `go`, drawn on the
  right region, narrated, walkable, with the presentation bundle pinned by hash in the registry.
- Everything an admin produces is a file in the repo and a record on chain. No database of truth.

Non-goals (now)

- Player-created rooms, land ownership, marketplaces, governance (directive §15).
- Authoring new object models in the browser (v2; v1 places the generated library and adds
  objects through the existing generator in code).
- NPCs, mechanics, items. A room is a place; what happens in it is a mechanic contract later.
- Replacing the registry's timelock or owner model.

## 2. Concepts

| Term | Meaning |
|---|---|
| Room file | `rooms/<slug>/room.json`: the complete, versioned definition of a room (schema §4). The source of truth for presentation. |
| Object library | the generated models (`assets/src/office/objects.ts` today, generalised to `assets/src/objects/`), each with a key, footprint, shapes, rotations, budget and provenance row. |
| Region | the 64×64-tile map square a room is baked into. Allocated by the builder (next free), never reused. Room bounds live inside it. |
| Bundle | the build output for one room: cache files (terrain + locs), `host.json` (blocked tiles, wall edges, specials), `room.json` as built, and a manifest with the SHA-256 of all of it. |
| Pin | the registry `uri` for the room: `mvd:room/<slug>#sha256=<bundle hash>;osrs.anchor=…;osrs.bounds=…`. The chain says which bundle is the room. |
| Exit | a registry entry `(from, to, name)`; in the room file an exit has a tile, a facing and the slug it leads to; exits are proposed in pairs. |
| Status | `draft` → `review` → `proposed` (tx sent, eta known) → `live` (timelock passed, bundle published) → `retired`. Derived from the chain plus the file; never set by hand beyond `review`. |

## 3. Architecture

```
 admin browser ── apps/builder (Vite + React, canvas editor) ──┐
        │ SIWE login (wallet signature)                         │ HTTP + WS
        ▼                                                      ▼
 services/builder (Node): auth, drafts store (git-backed), build runner, chain reader/preparer
        │                      │                   │                       │
        ▼                      ▼                   ▼                       ▼
 rooms/<slug>/room.json   tools/cache-build    preview stack           Shape RPC
 (commits by the service)  (bundle + checks)   (cache :3135 + client   (registry logs, eta,
                                               on a preview port)      prepare proposeRoom/Exit txs;
                                                                       the admin's wallet signs)
```

- **`apps/builder`**: the editor. Top-down tile grid, object palette with rotation and wall
  shapes, floor painting, spawn, specials, narration editor, exits panel, room list with
  statuses, a "Preview in game" button, a "Deploy" panel. Multi-user: the service pushes room
  changes over a WebSocket; edits are operations (place, remove, rotate, set) applied in order
  with last-writer-wins per tile and a visible "edited by #N 3 s ago" trail.
- **`services/builder`**: SIWE (EIP-4361) sessions; admin allow-list; the drafts store; build
  and preview runner; chain preparer. Binds 127.0.0.1 by default, same rules as the sponsor.
- **Drafts store = git.** Every save is a commit on a `rooms/` branch (`builder/<slug>`) made by
  the service with the admin's employee number in the message; "submit for review" opens a pull
  request to `main`; merge = the room is reviewable by everyone; history, diff and blame come
  for free. No SQLite. The service keeps an in-memory copy for live editing and flushes commits
  every few seconds of inactivity.
- **`tools/cache-build`** gains `build-room <slug>` (one room into a bundle), `build-world`
  (every live/proposed room into one cache named by content hash), and `check <slug>` (overlap,
  reachability, bounds, budgets, exits resolvable, spawn free, every special on a placed object).
- **Preview stack** = the existing dev stack with a per-draft cache name: the service builds the
  draft into `build/cache/preview-<slug>-<hash>`, serves it on 3135 next to the live cache, and
  starts (or reuses) a client instance on a preview port with `MOO_ROOM_HINTS` pointing room 1's
  stage at the draft's region. The admin walks the draft as `watch` or with their session key on
  a fork. Previews never touch the live cache name.
- **Chain**: the service reads `RoomProposed/ExitProposed/Retired` logs and `room(id).eta` to
  derive statuses; it prepares the `proposeRoom`/`proposeExit` calldata and hands it to the
  admin's wallet (EIP-1193) for signing. The service never holds the owner key. On Sepolia the
  registry owner is transferred (Ownable2Step) to the owners' wallet now and to a Safe before
  mainnet; with a Safe the service proposes a Safe transaction instead.

## 4. Room file schema (`room.json`, v1)

```jsonc
{
  "schema": 1,
  "slug": "lobby",                       // stable, lowercase; the directory name
  "name": "The Lobby",                   // the onchain name on proposal
  "size": { "w": 16, "h": 12 },          // tiles; ≤ 48 × 48 (fits a region with margin)
  "region": { "mapX": 5, "mapY": 6, "originX": 24, "originY": 24, "level": 0 }, // allocated, immutable once proposed
  "floor": { "default": "carpet-grey", "tiles": { "3,4": "tile-white" } },      // floor type keys from the library
  "shell": "drywall",                    // outer wall object; windows/doors replace segments
  "placements": [                        // objects, local tiles, rotation 0-3, optional shape
    { "object": "deskCrt", "x": 6, "y": 2, "rot": 0 },
    { "object": "window", "x": 7, "y": 11, "rot": 1, "shape": "wall" }
  ],
  "spawn": { "x": 8, "y": 4, "facing": "north" },
  "specials": {                          // interactive presentation hooks, by placement index or tile
    "door":   { "x": 4, "y": 0, "say": "It is locked from the other side. For now." },
    "window": { "x": 7, "y": 11, "say": "Rain." },
    "desk":   { "x": 9, "y": 3, "say": "Yours is the one with the unfiled stack." }
  },
  "narration": { "enter": ["…", "…"], "look": ["…"] },
  "exits": [                             // proposed in pairs with the destination's matching exit
    { "name": "the door marked EXIT", "x": 4, "y": 0, "facing": "south", "to": "office", "back": "the lobby door" }
  ],
  "status": "draft",                     // draft | review; proposed/live/retired come from the chain
  "chain": { "roomId": null, "proposeTx": null, "eta": null, "liveBlock": null, "pin": null },
  "notes": "free text for admins"
}
```

Validation rules (also run as `check`): bounds inside the region; no two solid placements on one
tile; every exit tile on the shell with a matching facing; `to` resolves to a slug that is live
or proposed; spawn free and reachable; every free tile reachable from spawn except an explicit
`unreachableOk` list; object budgets met; the built bundle passes the overlap checker with 0.

## 5. Flows

**Login.** Connect wallet → SIWE message → the service checks the address against
`rooms/admins.json` (addresses, committed, changed only by the registry owner's signature) →
session cookie. Non-admins see nothing. Employee numbers are shown next to names.

**Create / edit.** New room → slug, name, size → region auto-allocated → editor. Place objects
from the palette (search, category, footprint shown), rotate with R, wall mode for shell/
partition/glass runs, floor brush, spawn marker, specials by clicking a placed object, narration
text fields, exits by clicking a shell tile and choosing the destination room. Autosave to the
service; commits batch. Presence: avatars of other admins' cursors; conflicts resolved per tile.

**Preview.** Button → `check` (errors block, warnings show) → `build-room` → preview cache →
preview client URL opens in a new tab (`watch` by default; "walk it" uses the admin's own session
on a Sepolia fork started by the service). Rebuild on each click; previews expire after an hour.

**Submit for review.** Status `review`; a pull request opens; the room appears in the shared list
with a "preview" link for everyone. Review is a conversation on the PR and in the builder's notes.

**Deploy (owner only).** Panel shows the exact calldata and the eta. Steps: (1) `build-room` with
the final hash → pin string; (2) `proposeRoom(name, pin)` signed by the owner's wallet → status
`proposed`, roomId known from the log; (3) `proposeExit` for each exit and its return exit (two
txs per link); (4) wait for the timelock (countdown shown); (5) at eta, `build-world` assembles the
new cache name, publishes it (cache server dir + `caches.json`), and the service can submit
`WorldVersions.publish` with the changelog; status `live`. Nothing in the client needs a deploy:
it reads the registry, finds the new room's pin, fetches `rooms/<slug>/bundle` by hash from the
static host, and draws it when a player `go`es there. Retire = `retire(kind, id)` with the same
panel.

**Edit a live room.** Editing creates a new draft version; deploying it re-pins the room (a new
`proposeRoom` is not needed for presentation changes; the pin lives in the uri, which is
event-only, so a presentation re-pin is a `RoomProposed`-free path: v1 records re-pins in
`WorldVersions.publish` changelog and the bundle hash; v2 may add a `repin(roomId, uri)` to the
registry). Collision and narration changes take effect at the next client load.

## 6. Client changes (runecopy `feat/mvd`, `apps/client/moo/`)

- Rooms are no longer built in: the client reads each room's pin from the registry log, fetches
  the bundle by hash from `VITE_MOO_BUNDLES` (static host; the dev cache server), verifies the
  hash, and uses its `host.json` for collision/narration and its hints for the stage.
- The patched cache is per world version (`caches.json` names the latest); the client picks the
  cache whose manifest lists every live room, so a new room never requires clearing site data.
- `go` through an exit draws the destination when `Moved` confirms (already the rule).

## 7. Security and permissions

- Admins: allow-listed addresses, SIWE, 24 h sessions, revocable by removing from the list.
- Only the registry owner can propose/retire; the service prepares, the wallet signs; with a
  Safe, the service creates the Safe transaction and signers confirm in the Safe UI.
- The service writes only under `rooms/` and `build/`; commits are attributable; the PR is the
  review gate. It holds no keys.
- Bundles are content-addressed; the chain pins the hash; a tampered bundle fails verification in
  the client.
- Previews run on local ports with fork wallets; nothing a preview does reaches Shape.
- The usual: 127.0.0.1 binds, TLS in front for anything shared beyond the machine.

## 8. Milestones

| M | Deliverable | Acceptance |
|---|---|---|
| M1 Data | `room.json` schema + the office migrated to `rooms/office/room.json`; `cache-build build-room/check/build-world`; bundle + pin format; client reads bundles by pin (feature-flagged) | office renders from its bundle; `check` passes; hash pinned in a test registry |
| M2 Editor | `apps/builder` editor with palette, walls, floor, spawn, specials, narration, exits; local save; "Preview in game" | an admin builds the lobby from the brief and walks it in the preview client |
| M3 Shared | `services/builder`: SIWE + allow-list, git-backed drafts, live multi-admin editing, room list with chain-derived statuses | two admins edit the same draft from two browsers; history in git; PR on submit |
| M4 Deploy | Deploy panel: calldata, wallet signing, eta countdown, exits in pairs, `build-world`, cache publish, `WorldVersions.publish`; retire | the lobby is proposed on Sepolia, goes live after the timelock, and employee #11 `go`es from the office to the lobby and back in MOO mode |
| M5 Polish | object search and favourites, undo/redo, copy/paste regions, room templates, re-pin flow for live rooms | the pond room is built and deployed by the owners without agent help |

Estimates are given per milestone when the owners approve the scope; M1 and M4 reuse most of
what exists, M2 and M3 are the new code (a canvas editor and a small service).

## 10. AI builder (Claude API in the UI; owner question 2026-10-21)

An "AI" panel in the editor that turns a prose request into a draft room or a new object, against
the shared spec, with the same checks and the same human review as any draft.

- **Where it runs.** In `services/builder`, never in the browser: the service holds
  `ANTHROPIC_API_KEY`, builds the context, calls the API, validates the result, writes a draft.
  Model: the latest Claude (`claude-opus-5-5` default, `claude-fable-5-1` for hard layouts),
  configurable per request.
- **The shared spec is the context.** Every call gets: `docs/assets/STYLE.md` (the look),
  `docs/world/01-the-office.md` and the room file schema (§4), the object library index with
  footprints and categories, the target room's current `room.json` if editing, the adjacent rooms'
  summaries for exits, and the house rules (no show names/logos, one wallet one player, etc.).
- **Three tools the model is given (tool use, structured output):**
  1. `propose_room(room.json)`: must validate against the schema; the service runs `check`;
     errors go back to the model for up to N repair rounds; the result is saved as a draft with
     `notes: "AI draft from: <prompt>"` and shown in the editor for the admin to edit, preview,
     and submit like any other draft.
  2. `propose_object(spec)`: not TypeScript. A **primitive DSL** (`{key, name, category,
     footprint, budget, parts:[{shape: box|cylinder|plane|wedge, position, size, rotation,
     colour: <palette key>, skip: [faces]}], decals:[…]}`) that the existing generator interprets
     (M1's library gains a DSL interpreter beside the hand-written functions). The service builds
     it, runs the overlap/budget checks, renders a screenshot (the preview stack), and returns
     the image to the model for a self-review round ("does this read as an OSRS water cooler?")
     before offering it to the admin. Accepted objects get a provenance row: model, prompt, date,
     DSL hash. No code is executed from model output; the DSL is data.
  3. `narrate(room)`: entry/look lines and object lines in the house voice, length-limited.
- **Loop, not oracle.** Generate → validate → build → screenshot → self-review → admin. Budget
  per request (tokens and rounds) is capped; every call and its cost is logged per admin.
- **Human gate unchanged.** AI output is a draft. Nothing reaches `review`, the chain or the cache
  without an admin, and nothing reaches the chain without the owner key.
- **Scope.** After M1 (schema, library index, DSL interpreter) and M3 (the service); tracked as
  **M3.5 AI builder**: room generation first (cheapest, most useful), objects second, narration
  with either. Later: "fill this room like a 1990s accounting department" over an existing
  draft, and "make it match room X" style transfer using the screenshot loop.

## 9. Open decisions for the owners

1. Registry ownership on Sepolia: transfer to the studio owner's wallet now (one signature to accept), or go
   straight to a 2-of-2 Safe with the engine author?
2. Drafts in this repo (`rooms/`, PR review) or a separate `mvd-rooms` repo?
3. Presentation re-pins without a new room proposal: accept the v1 `WorldVersions` changelog route,
   or add `repin` to the registry on the next contract release?
4. Object authoring: keep it in code (generator + provenance row, agent-assisted) for v1?
