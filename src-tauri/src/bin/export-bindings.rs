//! `pnpm bindings` regenerates the UI's TypeScript types without launching
//! the app. (Debug runs of the app also regenerate them on start.)
fn main() {
    let out = concat!(env!("CARGO_MANIFEST_DIR"), "/../src/app/core/bindings.ts");
    selfchat_app_lib::export_bindings(out);
    println!("wrote {out}");
}
