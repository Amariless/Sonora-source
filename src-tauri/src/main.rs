// Oculta la consola en Windows en builds release; en debug la dejamos para poder ver logs.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    sonora_lib::run();
}
