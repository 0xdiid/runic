# kit-content

Runs a content pack (an esbuild bundle of gamemodes + Runic + React) inside an embedded QuickJS sandbox, one per world, as described in [ARCHITECTURE.md 3.2](../../docs/ARCHITECTURE.md).

## Rust side

```rust
let mut sandbox = Sandbox::new(Limits::default())?;          // memory cap, stack cap, fuel per call
sandbox.load(bundle, &Manifest::parse(manifest_json)?, &mut world, &mut tick)?;

let id = sandbox.registry().find_loc_interaction(1530, Some("open")).unwrap();
match sandbox.invoke(id, &json!({ "player": 1, "locId": 1530 }), &mut world, &mut tick)? {
    Outcome::Value(v) => { /* plain return value */ }
    Outcome::Script(s) => { /* a generator: drive it with sandbox.resume(s, &input, ..) */ }
}
```

- `Sandbox::new(Limits)`: one QuickJS runtime. `memory` and `stack` are hard caps; `fuel` is the number of interrupt polls allowed per host call (QuickJS polls about every 10k function calls or loop iterations; one unit is about 18 µs of tight-loop work on an M-series Mac, so the default 10,000 is about 180 ms). Running out aborts the call with `Error::OutOfFuel`; the sandbox stays usable.
- `load(bundle, manifest, host, tick)`: checks `manifest.host_api == HOST_API_VERSION` and `sha256(bundle) == manifest.content_hash`, evaluates the bundle, calls its `register(host)` export.
- `registry()`: the Rust side of `ScriptRegistry.ts`. Same keys (`"{id}#{option}"`, `"{source}#{target}#{option}"`, button hash `(group << 16) | component`, ...), same lookup and fallback order, same `find*` names in snake case. Lookups return `BindingId`s. Kinds that run every handler (`find_widget_action`, `region_handlers`, `tick_handlers`) return a `Vec` in call order.
- `invoke(id, event, host, tick)`: `entry.invoke` on the binding's handler with the wire event (entity refs, `"$event": 1` so the kit adds `services`/`next`). A returned generator comes back as `Outcome::Script(id)`; anything else as JSON.
- `resume(script, input, ..)`: `entry.resume`; `Step::Yield(suspend)` (`{kind:"wait",ticks}`, `{kind:"until",predicate:{$fn}}`, `{kind:"prompt",prompt}`) or `Step::Done`. `callback(fn, args, ..)`, `poll(fn, ..)`, `drop_script`, `drop_fn` are the rest of `SandboxEntry`. `digest()` is the sandbox's part of the state root: the registry counters and the kit's `entry.digest()` handle tables.
- Every call binds `host` and `tick` for its duration, refuels, runs, then drains promise jobs and the timer queue before returning. Host methods cannot re-enter the sandbox: callbacks they trigger are deferred by the engine.

### Host trait

`Host::call(method, args)` is the whole API: one call per member in packages/kit/host-methods.json, Json in and out, `{"$player"}`/`{"$npc"}`/`{"$fn"}`/`{"$script"}` handles. `SANDBOX_METHODS` (`register`, `unregister`, `find` and `runtime.random/randomInt/now`) never reach the host: the sandbox serves them from its registry and the tick context. Unit tests check `HOST_API_VERSION`, `SANDBOX_METHODS` and the registry kinds against host-methods.json. kit-sim's `WorldHost` implements it over the world.

## JS side

A pack is an esbuild IIFE (global `pack`) built against `@runic/kit` that exports `createKit` and `register(kit)`. The prelude calls `pack.createKit(transport)`, keeps `kit.entry`, then `pack.register(kit)`. See engine/fixtures/content/build.mjs; the manifest gives `contentHash` (sha256 hex of the bundle), `hostApi` and `ruleset`.

Host errors come back as `{"err"}` and are rethrown in the sandbox as `Error`.

### Deterministic shims

Installed before the pack loads:

- `Math.random()` draws from the call's `TickContext.rng` (Mulberry32), so draws advance the engine's tick stream.
- `Date.now()` and `new Date()` return `TickContext.time`. `new Date(x)` still works. Local-time getters (`getHours` and so on) still use the process time zone, so use UTC getters or run with `TZ=UTC`.
- `setTimeout`/`clearTimeout` queue callbacks that the host drains at the end of the same call, shortest delay first, then in insertion order. `queueMicrotask` and promise jobs run in the same drain. No `setInterval` or `setImmediate`.
- `console.*` goes to `Host::log`.
- No `performance`, `WeakRef`, `FinalizationRegistry`, `fetch`, `process` or `require`.

## Tests

```sh
cargo test -p kit-content --release -- --nocapture   # prints load and call timings
```

`tests/react.rs` loads `engine/fixtures/content/react-pack.js` (React + react-reconciler with a minimal rune reconciler), `tests/sandbox.rs` loads `sandbox-pack.js`; the OSRS game's engine tests, which are not part of this repository, load `kit-pack.js` and their other fixture packs from their own fixture directory. Rebuild the engine's after changing a source:

```sh
node engine/fixtures/content/build.mjs
```
