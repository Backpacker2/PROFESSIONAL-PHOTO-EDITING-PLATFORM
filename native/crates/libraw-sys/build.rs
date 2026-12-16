//! Compiles the vendored LibRaw (vendor/LibRaw) and src/shim.cpp into one static library.
//!
//! Built without optional dependencies (zlib, libjpeg, LCMS, Adobe DNG SDK, RawSpeed): see
//! README.md for what that leaves out. Thread safety needs no flag: unless LIBRAW_NOTHREADS is
//! defined, LibRaw keeps all decoder state per processor, so separate processors may run on
//! separate threads.

use std::path::{Path, PathBuf};

const LIBRAW: &str = "vendor/LibRaw";

fn main() {
    let mut sources = vec![PathBuf::from("src/shim.cpp")];
    collect_cpp(&Path::new(LIBRAW).join("src"), &mut sources);
    sources.sort();

    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap();
    let mut build = cc::Build::new();
    // LibRaw's own builds silence warnings too (-w, /W0); cc would show them all otherwise.
    build
        .cpp(true)
        .include(LIBRAW)
        .files(&sources)
        .warnings(false);
    if target_os == "windows" {
        // Static library: no __declspec(dllimport) on the API. LibRaw uses winsock for ntohs etc.
        build.define("LIBRAW_NODLL", None);
        println!("cargo:rustc-link-lib=ws2_32");
    }
    build.compile("raw");

    println!("cargo:rerun-if-changed={LIBRAW}");
    println!("cargo:rerun-if-changed=src/shim.cpp");
}

fn collect_cpp(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).unwrap_or_else(|e| panic!("{}: {e}", dir.display())) {
        let path = entry.unwrap().path();
        if path.is_dir() {
            collect_cpp(&path, out);
        } else if path.extension().is_some_and(|e| e == "cpp") {
            out.push(path);
        }
    }
}
