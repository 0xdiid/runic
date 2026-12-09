# Runic world authoring

Room schemas, the content interpreter, validators, the object library and DSL (`src/objects`), style packs (`src/styles.ts`), model, loc, map and animation-record encoders, the software renderer (`src/render.ts`), the client's HSL palette (`src/model.ts`) and a PNG writer. Games own their rooms, worlds and characters, and add to the library through game.json `studio` (`src/objects/game.ts`): their own objects, generated object specs, floor types (after the framework's in `src/floors.ts`) and style packs.

The CLI takes its rooms from `--rooms-dir` or `<RUNIC_GAME>/rooms`, e.g. `RUNIC_GAME=games/<name> corepack yarn workspace @runic/world-authoring room check <slug>`. `corepack yarn workspace @runic/world-authoring test` runs the tests against the fixtures in `test/fixtures`.

## Simulating authored scripts

`Driver` (`src/content/transcript.ts`) runs authored JSON scripts for the editor's offline simulation and frozen transcripts: waits are recorded as events and execution runs to a choice or the end.

Storage adapters can supply `SimOptions.derivePlayer` to the interpreter. It runs on private transaction drafts before the first effect and after each successful effect, so later requirements see updated equipment and earned levels. Rejected transactions discard these derived changes along with the effects. The callback must be deterministic and have no external side effects.
