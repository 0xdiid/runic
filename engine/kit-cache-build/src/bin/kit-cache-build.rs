//! `kit-cache-build <source dir> <out dir> [--base <cache dir>]`: build a dat2 cache from
//! JSON definitions, optionally layered over a base cache. See docs/CACHE-AUTHORING.md.

use std::path::PathBuf;

fn main() {
    let args: Vec<PathBuf> = std::env::args_os().skip(1).map(PathBuf::from).collect();
    let (src, out, base) = match args.as_slice() {
        [src, out] => (src, out, None),
        [src, out, flag, base] if flag.as_os_str() == "--base" => (src, out, Some(base.as_path())),
        _ => {
            eprintln!("usage: kit-cache-build <source dir> <out dir> [--base <cache dir>]");
            std::process::exit(2);
        }
    };
    if let Err(e) = kit_cache_build::build::build_dir(src, out, base) {
        eprintln!("kit-cache-build: {e}");
        std::process::exit(1);
    }
    println!("kit-cache-build: wrote {}", out.display());
}
