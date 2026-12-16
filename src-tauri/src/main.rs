// Release builds on Windows are GUI apps: no console window next to the app.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    photo_editor_lib::run();
}
