//! The host API content reaches through `@runic/kit`: one `call(method, args)` per member
//! of a view or service (packages/kit/host-methods.json). Arguments and results are Json;
//! players and NPCs cross as `{ "$player": id }` / `{ "$npc": id }`, content functions as
//! `{ "$fn": id }`, scripts as `{ "$script": id }`.

use kit_core::rng::Mulberry32;
use serde_json::Value as Json;

pub type HostResult<T> = Result<T, String>;

pub trait Host {
    /// Capability check, including sandbox-owned registry, RNG and scheduling
    /// operations. Policy hosts can reject effects even when content catches errors.
    fn authorize(&mut self, _method: &str) -> HostResult<()> {
        Ok(())
    }
    /// A restricted policy must not leave promise jobs for a later unrestricted
    /// entry, including when its callback throws or exhausts its fuel.
    fn drain_jobs_on_error(&self) -> bool {
        false
    }
    /// One host call. `register`, `unregister`, `find` and `runtime.*` never reach the host:
    /// the sandbox serves them from its registry and the tick context.
    fn call(&mut self, method: &str, args: &[Json]) -> HostResult<Json>;
    /// The call the sandbox makes: methods that roll get the tick's deterministic RNG.
    fn call_rng(&mut self, method: &str, args: &[Json], _rng: &mut Mulberry32) -> HostResult<Json> {
        self.call(method, args)
    }
    /// `console.*` from content; `level` is the console method name.
    fn log(&mut self, level: &str, text: &str);
}
