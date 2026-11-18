//! The Tauri 2 shell: typed commands over selfchat-core. React only renders;
//! everything sensitive runs here, in Rust.

mod commands;
mod mailbox;

use std::sync::Arc;

use selfchat_core::net::{LinkListener, Net, NetConfig};
use selfchat_core::{secrets::KeyringSecrets, Core, CoreEvent};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Mutex;

/// The running network layer, once there is an account.
#[derive(Default)]
pub struct NetState(pub Mutex<Option<Arc<Net>>>);

/// On a new device: waiting for another device to send the account.
#[derive(Default)]
pub struct LinkSession(pub Mutex<Option<LinkListener>>);

/// Builds the command list. Also used by `export_bindings` to write the
/// TypeScript types the UI imports.
pub fn specta_builder() -> tauri_specta::Builder<tauri::Wry> {
    use commands::*;
    tauri_specta::Builder::<tauri::Wry>::new()
        .commands(tauri_specta::collect_commands![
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
            create_group_chat,
            add_to_group,
            remove_from_group,
            rename_group,
            network_status,
            list_personal_nodes,
            pair_personal_node,
            remove_personal_node,
            set_status,
            set_idle,
            connection_check,
            export_backup,
            start_link,
            link_status,
            cancel_link,
            link_device,
            list_devices,
            remove_device,
            set_mailbox,
            set_typing,
            set_avatar,
            edit_message,
            react,
            forward_message,
            link_preview,
            set_embed,
            save_attachment,
            download_attachment,
            remove_friend,
            set_group_grant,
            typing_in,
        ])
        .typ::<CoreEvent>()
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

/// Starts networking if there's an account and it isn't running yet.
pub async fn ensure_network(app: &AppHandle) {
    let core = app.state::<Arc<Core>>().inner().clone();
    if !core.has_account() {
        return;
    }
    {
        let state = app.state::<NetState>();
        let mut net = state.0.lock().await;
        if net.is_some() {
            return;
        }
        match Net::start(core, NetConfig::default()).await {
            Ok(n) => *net = Some(n),
            Err(e) => {
                tracing::error!(error = %e, "couldn't start networking");
                return;
            }
        }
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move { mailbox::sync(&app).await });
}

fn attachment_response(core: &Core, request: &tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::{header, Response, StatusCode};
    let fail = |code: StatusCode| Response::builder().status(code).body(Vec::new()).expect("response");
    let mut parts = request.uri().path().trim_start_matches('/').split('/');
    let (Some(message), Some(file)) = (parts.next(), parts.next()) else { return fail(StatusCode::NOT_FOUND) };
    let Ok((_, mime, bytes)) = core.attachment_bytes(message, file) else { return fail(StatusCode::NOT_FOUND) };
    // Never let a file be read as a page of this app.
    let mime = if mime.starts_with("text/html") || mime.contains("xml") || mime.contains("javascript") {
        "application/octet-stream".to_owned()
    } else {
        mime
    };
    let total = bytes.len();
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|r| r.strip_prefix("bytes="))
        .and_then(|r| r.split_once('-'))
        .and_then(|(a, b)| {
            let start: usize = a.parse().ok()?;
            let end: usize = if b.is_empty() { total.saturating_sub(1) } else { b.parse().ok()? };
            (start <= end && end < total).then_some((start, end))
        });
    let builder = Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header("X-Content-Type-Options", "nosniff")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    match range {
        Some((start, end)) => builder
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{total}"))
            .body(bytes[start..=end].to_vec())
            .expect("response"),
        None => builder.status(StatusCode::OK).body(bytes).expect("response"),
    }
}

/// Lets two copies run on one computer for testing:
/// `SELFCHAT_PROFILE=thando pnpm dev` keeps a separate account and data.
fn profile_suffix() -> String {
    std::env::var("SELFCHAT_PROFILE")
        .ok()
        .filter(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
        .map(|p| format!("-{p}"))
        .unwrap_or_default()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "warn,selfchat_core=info,selfchat_app_lib=info".into()),
        )
        .init();

    let builder = specta_builder();

    #[cfg(debug_assertions)]
    export_bindings("../src/app/core/bindings.ts");

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(builder.invoke_handler())
        // Files in messages, decrypted on the fly: attachment://localhost/<message>/<file>
        // (http://attachment.localhost/... on Windows). Supports ranges, so videos can seek.
        .register_asynchronous_uri_scheme_protocol("attachment", |ctx, request, responder| {
            let core = ctx.app_handle().state::<Arc<Core>>().inner().clone();
            tauri::async_runtime::spawn_blocking(move || responder.respond(attachment_response(&core, &request)));
        })
        .manage(NetState::default())
        .manage(LinkSession::default())
        .setup(move |app| {
            builder.mount_events(app);
            let data_dir = app.path().app_data_dir()?;
            // Dev builds keep their own account so they never touch a real one.
            let profile = profile_suffix();
            let (user, folder) = if cfg!(debug_assertions) {
                (format!("device-dev{profile}"), format!("dev{profile}"))
            } else {
                (format!("device{profile}"), format!("data{profile}"))
            };
            app.manage(mailbox::Mailbox::new(data_dir.join(format!("{folder}-mailbox"))));
            let core = Arc::new(Core::open(data_dir.join(folder), Box::new(KeyringSecrets::new("selfchat", user)))?);
            let handle = app.handle().clone();
            core.set_event_sink(move |event| {
                let _ = handle.emit("core", event);
            });
            app.manage(core);
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move { ensure_network(&handle).await });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building selfchat")
        .run(|app, event| {
            // Tell friends we're going offline before the app closes.
            if let tauri::RunEvent::ExitRequested { .. } = event {
                let state = app.state::<NetState>();
                let net = tauri::async_runtime::block_on(async { state.0.lock().await.clone() });
                if let Some(net) = net {
                    tauri::async_runtime::block_on(net.announce_offline());
                }
            }
        });
}
