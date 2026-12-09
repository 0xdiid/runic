//! kit-server: the Rust world server the browser client connects to, for games that bring no
//! Rust of their own (the engine's `default` ruleset). See `cli.rs` for the command line.

use std::process::ExitCode;

use kit_server::registry::Registry;

fn main() -> ExitCode {
    kit_server::cli::main(Registry::default())
}
