//! kit-server as a library: the gateway, the tick thread and its validator, for the binary
//! and for in-process tests.

mod alert;
#[cfg(feature = "chain")]
pub mod anchor;
pub mod audit;
pub mod auth;
pub mod boot;
#[cfg(feature = "chain")]
pub mod character;
pub mod cli;
pub mod collision;
pub mod console;
pub mod gate;
pub mod ledger;
pub mod metadata;
pub mod net;
pub mod pack;
pub mod registry;
pub mod store;
pub mod tick;
pub mod validate;

/// An environment variable, `None` when unset or blank.
pub(crate) fn env_var(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.trim().is_empty())
}

/// An environment variable the configuration needs.
#[cfg(feature = "chain")]
pub(crate) fn need_env(key: &str) -> Result<String, String> {
    env_var(key).ok_or(format!("{key} is not set"))
}

/// One machine-readable line on stdout for the tools that run the server (`listening`,
/// `upgraded`, `upgrade_refused`); apps/studio/service/src/kit-server.ts reads them.
pub fn event(event: &str, mut fields: serde_json::Value) {
    use std::io::Write;
    fields["event"] = event.into();
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{fields}");
    let _ = out.flush();
}
