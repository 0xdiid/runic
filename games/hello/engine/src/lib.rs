//! Hello's server: kit-server on the engine's `default` ruleset with the `runner` minigame
//! (kit-session's example) that its pack opens sessions of.

use kit_server::registry::Registry;

/// What `kit-server-hello` registers.
pub fn registry() -> Registry {
    Registry::default().minigame("runner", kit_session::verify::<kit_session::runner::Runner>)
}
