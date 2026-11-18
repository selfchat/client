//! The Tauri 2 shell: typed commands over selfchat-core. React only renders;
//! everything sensitive runs here, in Rust.

mod commands;

use selfchat_core::{secrets::KeyringSecrets, Core};
use tauri::Manager;

/// Builds the command list. Also used by `export_bindings` to write the
/// TypeScript types the UI imports.
pub fn specta_builder() -> tauri_specta::Builder<tauri::Wry> {
    use commands::*;
    tauri_specta::Builder::<tauri::Wry>::new().commands(tauri_specta::collect_commands![
        get_state,
        create_account,
        restore_account,
        recovery_words,
        save_recovery_words,
        confirm_recovery_saved,
        update_profile,
        update_settings,
        friend_link,
        add_friend,
        list_contacts,
        list_chats,
        list_messages,
        send_message,
        mark_read,
        connection_check,
        export_backup,
    ])
}

pub fn export_bindings(path: &str) {
    specta_builder()
        .export(
            specta_typescript::Typescript::default()
                .bigint(specta_typescript::BigIntExportBehavior::Number)
                .header("// @ts-nocheck\n// Generated from src-tauri by tauri-specta. Run `pnpm bindings`. Do not edit.\n/* eslint-disable */"),
            path,
        )
        .expect("failed to export TypeScript bindings");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = specta_builder();

    #[cfg(debug_assertions)]
    export_bindings("../src/app/core/bindings.ts");

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(builder.invoke_handler())
        .setup(move |app| {
            builder.mount_events(app);
            let data_dir = app.path().app_data_dir()?;
            // Dev builds keep their own account so they never touch a real one.
            let user = if cfg!(debug_assertions) { "device-dev" } else { "device" };
            let core = Core::open(
                data_dir.join(if cfg!(debug_assertions) { "dev" } else { "data" }),
                Box::new(KeyringSecrets::new("selfchat", user)),
            )?;
            app.manage(core);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running selfchat");
}
