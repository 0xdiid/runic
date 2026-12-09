//! Content packs run inside an embedded QuickJS sandbox (docs/ARCHITECTURE.md 3.2) and
//! speak `@runic/kit`'s wire protocol (packages/kit/src/wire.ts). See README.md.

mod host;
mod registry;

use std::cell::{Cell, Ref, RefCell};
use std::fmt;
use std::ptr::NonNull;
use std::rc::Rc;

use kit_core::TickContext;
use rquickjs::context::intrinsic;
use rquickjs::{Context, Ctx, Function, Object, Persistent, Runtime};
use serde_json::{Value as Json, json};
use sha2::{Digest, Sha256};

pub use host::{Host, HostResult};
pub use registry::{ANY_ID, BindingId, FnId, Registry, ZoneDefinition, ZoneEventType};

/// `hostApiVersion` in packages/kit/host-methods.json; the pack manifest's `hostApi` must match.
pub const HOST_API_VERSION: u32 = 4;

/// The calls the sandbox serves from its registry and the tick context (host-methods.json
/// `sandbox`); every other call goes to the host.
pub const SANDBOX_METHODS: [&str; 6] = [
    "register",
    "unregister",
    "find",
    "runtime.random",
    "runtime.randomInt",
    "runtime.now",
];

pub type ScriptId = u32;

#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub memory: usize,
    pub stack: usize,
    /// Interrupt checks allowed per host call. QuickJS polls about every 10k calls or loop
    /// iterations, so one unit of fuel is roughly 10k units of work.
    pub fuel: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            memory: 64 << 20,
            stack: 1 << 20,
            fuel: 10_000,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    Manifest(String),
    HashMismatch { expected: String, actual: String },
    HostApi { expected: u32, actual: u32 },
    OutOfFuel,
    Js(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Manifest(m) => write!(f, "bad manifest: {m}"),
            Error::HashMismatch { expected, actual } => write!(
                f,
                "content hash {actual} does not match manifest {expected}"
            ),
            Error::HostApi { expected, actual } => {
                write!(f, "pack targets host API {actual}, engine has {expected}")
            }
            Error::OutOfFuel => write!(f, "script ran out of fuel"),
            Error::Js(m) => write!(f, "script error: {m}"),
        }
    }
}

impl std::error::Error for Error {}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Manifest {
    /// Lowercase hex SHA-256 of the bundle.
    pub content_hash: String,
    pub host_api: u32,
    /// The ruleset the pack plays by (`"ruleset"`).
    pub ruleset: String,
    /// The hash of the pack's content data (`"dataHash"`, [`content_hash`] of `pack-data.json`);
    /// a test pack without data has none.
    pub data_hash: Option<String>,
    /// The engine provider table version the pack was built against (`"engineProviders"`); a
    /// test pack built without the kit's pack build has none.
    pub engine_providers: Option<u32>,
}

impl Manifest {
    /// `{"contentHash": "...", "hostApi": 1, "ruleset": "default", "dataHash": "..."}`
    pub fn parse(json: &str) -> Result<Self, Error> {
        let v: Json = serde_json::from_str(json).map_err(|e| Error::Manifest(e.to_string()))?;
        let content_hash = v["contentHash"]
            .as_str()
            .ok_or(Error::Manifest("contentHash".into()))?
            .to_string();
        let host_api = v["hostApi"]
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .ok_or(Error::Manifest("hostApi".into()))?;
        let ruleset = v["ruleset"]
            .as_str()
            .ok_or(Error::Manifest("ruleset".into()))?
            .to_string();
        Ok(Self {
            content_hash,
            host_api,
            ruleset,
            data_hash: v["dataHash"].as_str().map(str::to_string),
            engine_providers: (v["engineProviders"].as_u64())
                .map(|n| u32::try_from(n).map_err(|_| Error::Manifest("engineProviders".into())))
                .transpose()?,
        })
    }

    /// The manifest for `bundle` at the current API version.
    pub fn for_bundle(bundle: &str, ruleset: &str) -> Self {
        Self {
            content_hash: content_hash(bundle),
            host_api: HOST_API_VERSION,
            ruleset: ruleset.into(),
            data_hash: None,
            engine_providers: None,
        }
    }
}

pub fn content_hash(bundle: &str) -> String {
    kit_core::hex(&Sha256::digest(bundle.as_bytes()))
}

/// What a handler or callback returned: plain data, or a generator kept in the sandbox to
/// `resume` (`{ "$script": id }` on the wire).
#[derive(Clone, Debug, PartialEq)]
pub enum Outcome {
    Value(Json),
    Script(ScriptId),
}

impl Outcome {
    fn from_wire(v: Json) -> Self {
        let script = v.as_object().filter(|o| o.len() == 1).and_then(|o| {
            o.get("$script")
                .and_then(Json::as_u64)
                .and_then(|n| ScriptId::try_from(n).ok())
        });
        match script {
            Some(id) => Outcome::Script(id),
            None => Outcome::Value(v),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Step {
    /// The script yielded a suspend condition (`{ kind: "wait", ticks }`, `{ kind: "until",
    /// predicate: { $fn } }` or `{ kind: "prompt", prompt }`).
    Yield(Json),
    /// The script finished and the sandbox dropped it.
    Done,
}

/// The host and tick of the call in progress, reachable from the JS-facing functions.
#[derive(Default)]
struct Scope {
    host: Cell<Option<NonNull<dyn Host + 'static>>>,
    tick: Cell<Option<NonNull<TickContext>>>,
    reading_policy: Cell<bool>,
    policy_denied: Cell<bool>,
}

impl Scope {
    fn authorize(&self, method: &str) -> bool {
        if self.reading_policy.get() && !policy_read_allowed(method) {
            self.policy_denied.set(true);
            return false;
        }
        let allowed = self
            .with(|host, _| host.authorize(method).is_ok())
            .unwrap_or(true);
        if !allowed && self.reading_policy.get() {
            self.policy_denied.set(true);
        }
        allowed
    }

    fn with<R>(&self, f: impl FnOnce(&mut dyn Host, &mut TickContext) -> R) -> Option<R> {
        let (mut host, mut tick) = (self.host.get()?, self.tick.get()?);
        // SAFETY: both pointers come from `&mut` borrows held by `Sandbox::enter` for the whole
        // time they are set, and host methods cannot re-enter the sandbox, so no other reference
        // to either is live here.
        Some(unsafe { f(host.as_mut(), tick.as_mut()) })
    }
}

/// Fact reads shared by native policies and nested content-side planning.
pub const POLICY_READS: &[&str] = &[
    "npcs.deathReceipt",
    "instances.get",
    "groundItems.isOwnedBy",
    "world.player",
    "inventory.items",
    "player.skills.hitpoints",
    "player.combat.periodicEffects",
    "player.combat.planPeriodicEffects",
    "player.combat.planResources",
    "player.combat.lifeIdentity",
    "player.runEnergy.units",
    "player.timers.remaining",
    "player.timers.has",
    "player.locks.state",
    "data.obj",
    "player.heldLosses.get",
    "inventory.ownedCounts",
    "rewards.getGrant",
    "player.movement.travelGenerations",
    "player.appearance.npcTypeId",
    "data.npcs.load",
    "player.combat.weaponCategory",
    "player.equipment.ids",
    "player.equipment.quantities",
    "player.skills.syncState",
    "player.equipment.hasEquipped",
    "player.equipment.getItemState",
    "npc.typeId",
    "npc.size",
    "npc.ownerPlayerId",
    "npc.interactionGeneration",
    "npc.lifetimeToken",
    "npc.position.x",
    "npc.position.y",
    "npc.position.level",
    "npc.position.worldViewId",
    "npc.position.tile",
    "npc.spawn.x",
    "npc.spawn.y",
    "npc.spawn.level",
    "npc.spawn.wanderRadius",
    "npc.hp.current",
    "npc.hp.max",
    "npc.combat.species",
    "npc.combat.isDying",
    "npc.combat.isDead",
    "npc.combat.isInCombat",
    "npc.combat.targetPlayerId",
    "world.hasFlag",
    "player.state.get",
    "player.state.has",
    "player.vars.getVarp",
    "player.vars.getVarbit",
    "player.skills.get",
    "skills.get",
    "skills.projected",
    "player.position.x",
    "player.position.y",
    "player.position.level",
    "player.position.worldViewId",
    "player.position.tile",
    "world.tick",
    "runtime.now",
];

pub fn policy_read_allowed(method: &str) -> bool {
    POLICY_READS.contains(&method)
}

// No Host reference is held while the JS callback runs. Its ordinary calls take
// short Scope borrows, so this does not re-enter a borrowed WorldHost/Sandbox.
fn evaluate_read_policy(callback: Function<'_>, scope: &Scope) -> String {
    let ctx = callback.ctx().clone();
    if scope.reading_policy.get() {
        scope.policy_denied.set(true);
        return json!({"err":"Nested policy evaluation is not allowed"}).to_string();
    }
    // Finish already queued jobs before attributing new work to this policy.
    while ctx.execute_pending_job() {}
    scope.reading_policy.set(true);
    scope.policy_denied.set(false);
    let result = callback.call::<_, String>(());
    if result.is_err() {
        ctx.catch();
    }
    // Promise jobs queued before a return/exception must never escape this host
    // restriction. The caller's remaining fuel remains active during the drain.
    while ctx.execute_pending_job() {}
    let denied = scope.policy_denied.replace(false);
    scope.reading_policy.set(false);
    match result {
        Ok(value) if !denied => json!({"ok":value}),
        _ => json!({"err":"Read-only policy failed or attempted an effect"}),
    }
    .to_string()
}

/// One QuickJS runtime per world.
pub struct Sandbox {
    // Field order: the context and the persisted object must drop before the runtime.
    kit: Option<Persistent<Object<'static>>>,
    ctx: Context,
    _rt: Runtime,
    limits: Limits,
    fuel: Rc<Cell<u64>>,
    exhausted: Rc<Cell<bool>>,
    scope: Rc<Scope>,
    registry: Rc<RefCell<Registry>>,
    /// Wall time spent in content calls since the last [`Sandbox::take_busy`]; a metric only,
    /// never read by the simulation.
    busy: std::time::Duration,
}

type Intrinsics = (
    intrinsic::Date,
    intrinsic::Eval,
    intrinsic::RegExpCompiler,
    intrinsic::RegExp,
    intrinsic::Json,
    intrinsic::Proxy,
    intrinsic::MapSet,
    intrinsic::TypedArrays,
    intrinsic::Promise,
);

impl Sandbox {
    pub fn new(limits: Limits) -> Result<Self, Error> {
        let rt = Runtime::new().map_err(js)?;
        rt.set_memory_limit(limits.memory);
        rt.set_max_stack_size(limits.stack);
        let fuel = Rc::new(Cell::new(limits.fuel));
        let exhausted = Rc::new(Cell::new(false));
        {
            let (fuel, exhausted) = (fuel.clone(), exhausted.clone());
            rt.set_interrupt_handler(Some(Box::new(move || match fuel.get() {
                0 => {
                    exhausted.set(true);
                    true
                }
                n => {
                    fuel.set(n - 1);
                    false
                }
            })));
        }
        // No Performance (wall clock) and no WeakRef/FinalizationRegistry (GC-timed callbacks).
        let ctx = Context::custom::<Intrinsics>(&rt).map_err(js)?;
        let mut sandbox = Self {
            kit: None,
            ctx,
            _rt: rt,
            limits,
            fuel,
            exhausted,
            scope: Rc::default(),
            registry: Rc::default(),
            busy: std::time::Duration::ZERO,
        };
        let kit = sandbox.ctx.with(|ctx| {
            let run = || -> rquickjs::Result<_> {
                sandbox.install(&ctx)?;
                let kit: Object = ctx.eval(include_str!("prelude.js"))?;
                Ok(Persistent::save(&ctx, kit))
            };
            run().map_err(|e| sandbox.error(&ctx, e))
        });
        sandbox.kit = Some(kit?);
        Ok(sandbox)
    }

    fn install(&self, ctx: &Ctx<'_>) -> rquickjs::Result<()> {
        let g = ctx.globals();
        let (scope, registry) = (self.scope.clone(), self.registry.clone());
        g.set(
            "__kit_call",
            Function::new(ctx.clone(), move |method: String, args: String| -> String {
                if !scope.authorize(&method) {
                    return json!({"err":format!("Policy cannot call {method}")}).to_string();
                }
                let result = serde_json::from_str::<Vec<Json>>(&args)
                    .map_err(|e| e.to_string())
                    .and_then(|args| {
                        scope
                            .with(|host, tick| call(&registry, host, tick, &method, &args))
                            .unwrap_or(Err("no host call in progress".into()))
                    });
                match result {
                    Ok(v) => json!({ "ok": v }),
                    Err(e) => json!({ "err": e }),
                }
                .to_string()
            })?,
        )?;
        let scope = self.scope.clone();
        g.set(
            "__kit_authorize",
            Function::new(ctx.clone(), move |method: String| scope.authorize(&method))?,
        )?;
        let scope = self.scope.clone();
        g.set(
            "__kit_read_policy",
            Function::new(ctx.clone(), move |callback: Function<'_>| {
                evaluate_read_policy(callback, &scope)
            })?,
        )?;
        let scope = self.scope.clone();
        g.set(
            "__kit_random",
            Function::new(ctx.clone(), move || {
                if !scope.authorize("runtime.random") {
                    return 0.0;
                }
                scope.with(|_, tick| tick.rng.random()).unwrap_or(0.0)
            })?,
        )?;
        let scope = self.scope.clone();
        g.set(
            "__kit_now",
            Function::new(ctx.clone(), move || {
                if !scope.authorize("runtime.now") {
                    return 0.0;
                }
                scope.with(|_, tick| tick.time as f64).unwrap_or(0.0)
            })?,
        )?;
        let scope = self.scope.clone();
        g.set(
            "__kit_log",
            Function::new(ctx.clone(), move |level: String, text: String| {
                scope.with(|host, _| host.log(&level, &text));
            })?,
        )?;
        Ok(())
    }

    pub fn registry(&self) -> Ref<'_, Registry> {
        self.registry.borrow()
    }

    /// Verifies the manifest, evaluates the bundle and calls its `register(host)` export.
    pub fn load(
        &mut self,
        bundle: &str,
        manifest: &Manifest,
        host: &mut dyn Host,
        tick: &mut TickContext,
    ) -> Result<(), Error> {
        if manifest.host_api != HOST_API_VERSION {
            return Err(Error::HostApi {
                expected: HOST_API_VERSION,
                actual: manifest.host_api,
            });
        }
        let actual = content_hash(bundle);
        if actual != manifest.content_hash {
            return Err(Error::HashMismatch {
                expected: manifest.content_hash.clone(),
                actual,
            });
        }
        self.enter(host, tick, |ctx, kit| {
            ctx.eval::<(), _>(bundle)?;
            kit.get::<_, Function>("load")?.call(())
        })
    }

    /// Runs the handler bound as `id` (`entry.invoke`). `event` is the wire event: entity refs,
    /// `"$event": 1` to get `services` and `next`, and the handler's fields.
    pub fn invoke(
        &mut self,
        id: BindingId,
        event: &Json,
        host: &mut dyn Host,
        tick: &mut TickContext,
    ) -> Result<Outcome, Error> {
        let f = self
            .registry
            .borrow()
            .handler(id)
            .ok_or_else(|| Error::Js(format!("no handler for binding {id}")))?;
        self.entry(host, tick, "invoke", (f, event.to_string()))
            .map(Outcome::from_wire)
    }

    /// Calls a content function handle (`entry.callback`), e.g. a dialog `onSelect`.
    pub fn callback(
        &mut self,
        f: FnId,
        args: &[Json],
        host: &mut dyn Host,
        tick: &mut TickContext,
    ) -> Result<Outcome, Error> {
        self.entry(host, tick, "callback", (f, Json::from(args).to_string()))
            .map(Outcome::from_wire)
    }

    /// Evaluates an `until` predicate (`entry.poll`).
    pub fn poll(
        &mut self,
        f: FnId,
        host: &mut dyn Host,
        tick: &mut TickContext,
    ) -> Result<bool, Error> {
        self.entry(host, tick, "poll", (f,))
            .map(|v| v == Json::Bool(true))
    }

    /// Advances a script (`entry.resume`); `input` becomes the value of its pending `yield`.
    /// A script that throws is dropped.
    pub fn resume(
        &mut self,
        script: ScriptId,
        input: &Json,
        host: &mut dyn Host,
        tick: &mut TickContext,
    ) -> Result<Step, Error> {
        let out = self.entry(host, tick, "resume", (script, input.to_string()));
        let out = match out {
            Ok(out) => out,
            Err(e) => {
                self.drop_script(script);
                return Err(e);
            }
        };
        Ok(if out.get("done") == Some(&Json::Bool(true)) {
            Step::Done
        } else {
            Step::Yield(out)
        })
    }

    /// Forgets a script the engine cancelled (`entry.dropScript`).
    pub fn drop_script(&mut self, script: ScriptId) {
        self.forget("dropScript", script);
    }

    /// Releases a function handle the engine no longer holds (`entry.dropFn`).
    pub fn drop_fn(&mut self, f: FnId) {
        self.forget("dropFn", f);
    }

    fn forget(&mut self, name: &str, id: u32) {
        let kit = self.kit.clone();
        self.ctx.with(|ctx| {
            if let Some(kit) = kit.and_then(|k| k.restore(&ctx).ok())
                && let Ok(f) = kit.get::<_, Function>(name)
            {
                let _: rquickjs::Result<()> = f.call((id,));
            }
        });
    }

    /// One `SandboxEntry` call through the prelude, which returns Json text.
    fn entry<A: for<'js> rquickjs::function::IntoArgs<'js>>(
        &mut self,
        host: &mut dyn Host,
        tick: &mut TickContext,
        name: &str,
        args: A,
    ) -> Result<Json, Error> {
        let out = self.enter(host, tick, |_, kit| {
            kit.get::<_, Function>(name)?.call::<_, String>(args)
        })?;
        serde_json::from_str(&out).map_err(|e| Error::Js(e.to_string()))
    }

    /// The sandbox state the engine cannot see, for the state root: the registry and the kit's
    /// handle tables (`entry.digest`; empty for a kit without it). Module-level content state
    /// is not covered.
    pub fn digest(&mut self) -> String {
        let kit = self.kit.clone();
        self.fuel.set(self.limits.fuel);
        let js = self.ctx.with(|ctx| -> Option<String> {
            let kit = kit?.restore(&ctx).ok()?;
            kit.get::<_, Function>("digest").ok()?.call(()).ok()
        });
        format!(
            "{}|{}",
            self.registry.borrow().digest(),
            js.unwrap_or_default()
        )
    }

    /// The handle counters: (last binding id, next fn handle, next script id), from the
    /// registry and `entry.digest`; zero for a kit without a digest.
    pub fn counters(&mut self) -> [u64; 3] {
        let js: Json = serde_json::from_str(self.digest().split_once('|').map_or("", |d| d.1))
            .unwrap_or_default();
        let n = |i: usize| js[i].as_u64().unwrap_or(0);
        [u64::from(self.registry.borrow().next_id()), n(0), n(1)]
    }

    /// Continues the handle counters of an earlier epoch's sandbox ([`Sandbox::counters`]), so
    /// handles that outlive it never name a new function, binding or script.
    pub fn continue_counters(&mut self, [binding, f, script]: [u64; 3]) {
        let binding = BindingId::try_from(binding).unwrap_or(BindingId::MAX);
        self.registry.borrow_mut().continue_ids(binding);
        let kit = self.kit.clone();
        self.ctx.with(|ctx| {
            if let Some(kit) = kit.and_then(|k| k.restore(&ctx).ok())
                && let Ok(c) = kit.get::<_, Function>("continueCounters")
            {
                let _: rquickjs::Result<()> = c.call((f as f64, script as f64));
            }
        });
    }

    /// Bytes the JS heap currently uses.
    pub fn memory_used(&self) -> i64 {
        self._rt.memory_usage().memory_used_size
    }

    /// Runs a full collection, so `memory_used` counts only live objects (tests and measurements).
    pub fn collect(&self) {
        self._rt.run_gc();
    }

    /// Wall time content calls took since the last call (for the render budget measurement).
    pub fn take_busy(&mut self) -> std::time::Duration {
        std::mem::take(&mut self.busy)
    }

    /// One host call: binds host and tick, refuels, runs `f`, then drains microtasks and timers.
    fn enter<R>(
        &mut self,
        host: &mut dyn Host,
        tick: &mut TickContext,
        f: impl for<'js> FnOnce(&Ctx<'js>, Object<'js>) -> rquickjs::Result<R>,
    ) -> Result<R, Error> {
        let drain_jobs_on_error = host.drain_jobs_on_error();
        // SAFETY: only erases the lifetime; the pointer is cleared before this borrow ends.
        let host: NonNull<dyn Host + 'static> = unsafe { std::mem::transmute(NonNull::from(host)) };
        self.scope.host.set(Some(host));
        self.scope.tick.set(Some(NonNull::from(tick)));
        self.fuel.set(self.limits.fuel);
        self.exhausted.set(false);
        let started = std::time::Instant::now();
        let kit = self.kit.clone().expect("prelude installed");
        let result = self.ctx.with(|ctx| {
            let run = || -> rquickjs::Result<R> {
                let kit = kit.restore(&ctx)?;
                let out = f(&ctx, kit.clone())?;
                let run_timer: Function = kit.get("runTimer")?;
                loop {
                    while ctx.execute_pending_job() {}
                    if !run_timer.call::<_, bool>(())? {
                        break;
                    }
                }
                Ok(out)
            };
            let result = run().map_err(|e| self.error(&ctx, e));
            if drain_jobs_on_error && result.is_err() {
                // Keep the restricted host and the remaining fuel in force.
                // With exhausted fuel, pending JS jobs are interrupted before
                // they can enqueue more work; drain those failures as well.
                while ctx.execute_pending_job() {}
            }
            result
        });
        self.scope.host.set(None);
        self.scope.tick.set(None);
        self.busy += started.elapsed();
        result
    }

    fn error(&self, ctx: &Ctx<'_>, e: rquickjs::Error) -> Error {
        if self.exhausted.get() {
            // Clear the pending uncatchable "interrupted" exception.
            ctx.catch();
            return Error::OutOfFuel;
        }
        if !e.is_exception() {
            return Error::Js(e.to_string());
        }
        let caught = ctx.catch();
        let text = match caught.as_exception() {
            Some(ex) => format!(
                "{}\n{}",
                ex.message().unwrap_or_default(),
                ex.stack().unwrap_or_default()
            ),
            None => caught
                .get::<rquickjs::Coerced<String>>()
                .map(|s| s.0)
                .unwrap_or_else(|_| "unknown exception".into()),
        };
        Error::Js(text.trim_end().to_string())
    }
}

/// What a kit host call resolves to: the registry and `runtime.*` are the sandbox's own; the
/// rest is the engine's.
fn call(
    registry: &RefCell<Registry>,
    host: &mut dyn Host,
    tick: &mut TickContext,
    method: &str,
    args: &[Json],
) -> HostResult<Json> {
    host.authorize(method)?;
    if !SANDBOX_METHODS.contains(&method) {
        return host.call_rng(method, args, &mut tick.rng);
    }
    let kind = || {
        args.first()
            .and_then(Json::as_str)
            .ok_or("kind must be a string")
    };
    Ok(match method {
        "register" => json!(registry.borrow_mut().register(kind()?, &args[1..])?),
        "unregister" => {
            let id = args
                .first()
                .and_then(Json::as_u64)
                .ok_or("unregister: id")?;
            registry.borrow_mut().unregister(id as BindingId);
            Json::Null
        }
        "find" => {
            let r = registry.borrow();
            r.find(kind()?, &args[1..])?
                .and_then(|id| r.handler(id))
                .map_or(Json::Null, |f| json!({ "$fn": f }))
        }
        "runtime.random" => json!(tick.rng.random()),
        "runtime.randomInt" => {
            let limit = args
                .first()
                .and_then(Json::as_f64)
                .filter(|l| (1.0..=4_294_967_296.0).contains(l))
                .ok_or("randomInt: limit must be in 1..=2^32")?;
            json!(tick.rng.int(limit as u64))
        }
        "runtime.now" => json!(tick.time),
        _ => unreachable!("{method} is in SANDBOX_METHODS without an arm"),
    })
}

fn js(e: rquickjs::Error) -> Error {
    Error::Js(e.to_string())
}

/// packages/kit/host-methods.json is the kit's side of the contract this crate serves.
#[cfg(test)]
mod contract {
    use std::collections::BTreeSet;

    use super::*;

    fn contract() -> Json {
        serde_json::from_str(include_str!("../../../packages/kit/host-methods.json")).unwrap()
    }

    fn names(v: &Json) -> BTreeSet<String> {
        (v.as_array().unwrap().iter())
            .map(|n| n.as_str().unwrap().to_string())
            .collect()
    }

    /// The string literals in match arm patterns (`"a" =>`, `"a" | "b"`) of `src` that `keep` accepts.
    fn arms(src: &str, keep: impl Fn(&str) -> bool) -> BTreeSet<String> {
        let mut out = BTreeSet::new();
        for line in src.lines() {
            let line = line.trim_start().trim_start_matches("| ");
            let mut rest = line;
            while let Some(s) = rest.strip_prefix('"') {
                let Some(end) = s.find('"') else { break };
                let tail = s[end + 1..].trim_start();
                if !(tail.starts_with("=>") || tail.starts_with('|')) {
                    break;
                }
                if keep(&s[..end]) {
                    out.insert(s[..end].to_string());
                }
                rest = tail.trim_start_matches('|').trim_start();
            }
        }
        out
    }

    #[test]
    fn policy_reads_are_kit_methods() {
        let c = contract();
        let mut kit = names(&c["sandbox"]);
        kit.extend(
            (c["methods"].as_array().unwrap().iter())
                .map(|m| m["method"].as_str().unwrap().to_string()),
        );
        for m in POLICY_READS {
            assert!(
                kit.contains(*m),
                "{m} is in POLICY_READS but not in host-methods.json"
            );
        }
    }

    #[test]
    fn host_api_version_matches_the_kit() {
        assert_eq!(contract()["hostApiVersion"], HOST_API_VERSION);
    }

    #[test]
    fn sandbox_serves_exactly_the_kit_sandbox_methods() {
        let ours: BTreeSet<String> = SANDBOX_METHODS.iter().map(|m| m.to_string()).collect();
        assert_eq!(names(&contract()["sandbox"]), ours);
        struct NoHost;
        impl Host for NoHost {
            fn call(&mut self, method: &str, _: &[Json]) -> HostResult<Json> {
                panic!("{method} reached the host");
            }
            fn log(&mut self, _: &str, _: &str) {}
        }
        let registry = RefCell::new(Registry::default());
        let mut tick = TickContext::new(0, 1, &[0; 32], &[0; 32]);
        for method in SANDBOX_METHODS {
            let _ = call(&registry, &mut NoHost, &mut tick, method, &[json!(1)]);
        }
    }

    #[test]
    fn registry_kinds_match_the_kit() {
        let src = include_str!("registry.rs");
        let c = contract();
        let register = |k: &str| k.starts_with("register") || k == "onButton";
        assert_eq!(arms(src, register), names(&c["registerKinds"]));
        assert_eq!(arms(src, |k| k.starts_with("find")), names(&c["findKinds"]));
    }
}
