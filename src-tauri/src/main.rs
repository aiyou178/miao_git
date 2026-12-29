#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
fn main() {
    // The signed plugin installer probes without touching the user's profile or GUI.
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--version")) {
        println!("MiaoGit {} dsh/1", env!("CARGO_PKG_VERSION"));
        return;
    }
    miaogit_lib::run()
}
