// Oculta la consola en Windows en builds release; en debug la dejamos para poder ver logs.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Solo decir la versión y salir: el actualizador de Linux lo usa para comprobar que la versión que
    // acaba de bajar arranca en este equipo (ver updater.rs).
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!("Sonora {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    sonora_lib::run();
}
