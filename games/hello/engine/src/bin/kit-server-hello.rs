//! kit-server with hello's minigame. Takes kit-server's command line.

use std::process::ExitCode;

fn main() -> ExitCode {
    kit_server::cli::main(hello_engine::registry())
}
