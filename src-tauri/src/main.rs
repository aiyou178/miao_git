#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
fn main() {
    // The signed plugin installer probes without touching the user's profile or GUI.
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() == Some(std::ffi::OsStr::new("--version")) && args.next().is_none() {
        println!("MiaoGit {} dsh/1", env!("CARGO_PKG_VERSION"));
        return;
    }
    miaogit_lib::run()
}
