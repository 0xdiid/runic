# Testing

One script, `tools/check.mjs`, holds every check. It runs at two levels.

```sh
corepack yarn check   # quick
corepack yarn test    # full
```

## Which check to run

| You changed | Run |
| --- | --- |
| Game content | `corepack yarn build-pack`: typecheck, bundle and a registration smoke test |
| Types or an interface between packages | The typecheck of the affected workspace, or `corepack yarn typecheck` |
| Engine code | `cargo test`, then `corepack yarn check` |
| Client code, dependencies or assets | `corepack yarn build` |
| Something broad, or you are about to release | `corepack yarn test` |

Run the full suite sparingly. It builds the Rust workspace, the wasm target and the production client.

## The quick level

`quick` needs no game cache and no browser. It runs:

- the guard tests in `tools/test`, including the ones that stop the engine naming a game
- the typecheck of every game's `studio/` and `tests/` folders
- the unit tests
- `cargo fmt --check` and clippy
- the contract tests, when `forge` is installed

The pre-push hook runs this level. Enable it once:

```sh
git config core.hooksPath .githooks
```

## The full level

`full` adds the cache, the full TypeScript check, the cache tests, the content pack, `cargo test --workspace`, the wasm32 build and the production client build.

## TypeScript tests

`tools/test-suite.mjs` is the one TypeScript test runner. It finds the client, kit and Runic test folders and every game's `test/` and `tests/` folders.

Every test file starts with a comment that says what it needs:

```ts
// @test-environment: unit
```

`unit` tests read no cache. `cache` tests read the game's built cache. A file with no declaration fails discovery, and a unit test that reads a cache is rejected.

```sh
node tools/test-suite.mjs unit               # every unit test
node tools/test-suite.mjs unit <suite>       # one suite
node tools/test-suite.mjs cache              # the cache tests
node tools/test-suite.mjs --list             # what would run
node tools/test-suite.mjs --files <path>...  # named files only
```

`RUNIC_TEST_CONCURRENCY` sets how many files run at once (default: cores minus two). `RUNIC_TEST_TIMEOUT_MS` sets the per-file limit (default 120000). A file that needs longer declares `// @test-timeout: <seconds>`.

## Engine tests

```sh
cargo test                  # the whole workspace
cargo test -p kit-server    # one crate
```

A game's own engine tests live in its `engine/tests` directory and run with the workspace.

## Playing it

Tests do not replace playing the game. After a content change, run `corepack yarn dev`, sign in and try the thing you changed. Add `?debug` to the client URL for the developer overlays.

## Continuous integration

The `Validate` workflow runs the full level. It is manual only: start it from the Actions tab or with `gh workflow run ci.yml`.
