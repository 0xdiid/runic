# ADR 0014: World editor v2 (one screen, three modes; live play-test; Describe it)

> **Handoff note (2026-10-24).** Kept as history. Paths it names under `docs/research/`, `docs/north-star/`,
> `contracts/` (except `contracts/mvd/deployments/11011.json`), `tools/` (except `tools/cache-build`), the humanoid
> character pipeline and other ADRs were removed in the Runic handoff cleanup and are in the tag
> `archive/pre-runic-handoff-2026-10-24`.

- Status: accepted (owner, 2026-10-21: all ten open decisions of the spec accepted as recommended)
- Spec: `docs/mvd/WORLD-EDITOR-V2-SPEC.md` (the evidence, the options and the milestones W1–W6);
  approved visual design: `docs/mvd/world-editor-v2-mockup.html`
- Builds on: the room builder v1 (`docs/mvd/ROOM-BUILDER-SPEC.md`, M1–M4), ADR 0007 (mechanism in the
  engine, policy above it), ADR 0011 (runecopy is the client), ADR 0013 (the minimal world)
- Numbering: the owner's brief called this "ADR 0013"; that number was already taken by
  `0013-mvd-minimal-world.md`, so it is recorded as 0014.

## Context

The v1 editor works (service, git drafts, one sequencer with last-writer-wins per tile, live
WebSocket co-editing, `cache-build check/build-room/build-world`, content-addressed bundles) but it
is a 2D plan of names: editing and playing are two worlds, objects can only be authored in
TypeScript, and the deploy panel speaks calldata. The owner asked for an editor that is "world class,
simple and beautiful", edits the world live while play-testing, renders the assets live, generates
assets and rooms with Claude, and can later serve public creators unchanged.

## Decision

The editor becomes **one screen with three modes, Build / Play / Publish**, over the unchanged `Op`
model and service (spec §7). The ten decisions of spec §10, each accepted as recommended:

1. **Authoring stage:** the editor's own three.js view of the draft, built from the real object
   meshes (`GET /api/library/meshes`), for Build; the real runecopy client for Play and the
   picture-in-picture.
2. **runecopy changes** (the `moo/draft/` overlay listener and two public hooks) go on a new branch off
   `feat/mvd` after the client perf pass, gated by `VITE_MOO_DRAFT`, reviewed by the engine author. Nothing
   touches runecopy `main`.
3. **Generated objects** live in this repo as JSON data (`assets/src/objects/generated/`), interpreted
   by `assets/src/objects/dsl.ts`, appended to the library in an append-only index.
4. **API key and spend:** a dedicated Console workspace ("moo-builder") with a $100 monthly limit;
   the key in `~/.runic/anthropic.json` (mode 600, never committed); the service's own caps of
   $2 per request and $10 per admin per day.
5. **Three variants per object** by default (one call, parallel tool use).
6. **Licence:** generated assets are CC-BY-4.0 like the rest of `assets/`, with a provenance row
   naming the model and the prompting admin; the originality rule applies unchanged.
7. **Public creators:** git drafts for admins now; a `DraftStore` interface in W6; the public store and
   the read-only play-test token are decided when public creation is scheduled.
8. **"True render"** with the client's `Model2DRenderer` is deferred; revisited only if the W1
   fidelity comparison shows drift the HSL table and the light approximation cannot fix.
9. **Re-pinning live rooms:** `repin(roomId, uri)` joins `WorldRegistry` in the next contract
   release; until then Publish uses the v1 `WorldVersions` route and says "updates with the next world
   release".
10. **Models:** Opus 5.5 for rooms and changes, Sonnet 5.5 for objects, both configurable in the key
    file; Fable only on request.

Invariants carried from the spec: model output is data, never code (a DSL, `room.json`, `Op`s);
nothing an AI or a collaborator proposes is real until accepted, and an accepted proposal is one
undo step and one history line; building and playing never send a transaction; the public-creator
UI is the same UI with different server-side policy (`caps` on `/auth/me`).

## Consequences

- Delivery follows the spec's milestones W1–W6, each shippable alone. W1 (the shell, the 3D stage
  and the live library) and W3 need no runecopy change; W2 is the only milestone that touches the
  client.
- The editor gains a second WebGL context for thumbnails (one shared offscreen renderer for every
  card, the inspector turntable and the asset studio) next to the stage's.
- The service gains read-only and AI routes (`/api/library/meshes`, `/api/ai/*`, `/api/draft/*`);
  the op and WebSocket protocol of v1 stays as it is.
- The v1 2D canvas stays as the "Plan" view.
