fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
        // The generated Xcode app links the Swift native-audio bridge to this Rust static
        // library; Cargo's standalone dylib has no Swift object to resolve those symbols.
        println!("cargo:rustc-link-arg=-Wl,-undefined,dynamic_lookup");
    }
    tauri_build::build()
}
