fn main() {
    // migrate!() embeds the SQL files at compile time, so a new one must trigger a rebuild.
    println!("cargo:rerun-if-changed=migrations");
    tauri_build::build()
}
