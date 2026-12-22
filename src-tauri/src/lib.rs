//! The Tauri 2 shell: typed commands over selfchat-core. React only renders;
//! everything sensitive runs here, in Rust.

mod audio;
mod capture;
#[cfg(windows)]
mod capture_gpu;
#[cfg(windows)]
mod game_audio;
#[cfg(windows)]
mod games;
mod clipboard;
mod commands;
mod files;
mod hello;
mod links;
mod mailbox;
mod memory;
mod overlay;
#[cfg(target_os = "android")]
mod phone;
mod power;
mod talk_key;
mod video;
mod wake;
#[cfg(desktop)]
mod tray;
#[cfg(mobile)]
#[path = "tray_mobile.rs"]
mod tray;

use std::sync::Arc;

use selfchat_core::net::{DeviceCodeListener, Net, NetConfig};
use selfchat_core::{secrets::KeyringSecrets, Core, CoreEvent};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Mutex;

/// The running network layer, once there is an account.
#[derive(Default)]
pub struct NetState(pub Mutex<Option<Arc<Net>>>);

/// On a new device: waiting for another device to send the account.
#[derive(Default)]
pub struct LinkSession(pub Mutex<Option<DeviceCodeListener>>);

/// On a device with the account: a code it showed, waiting for a new
/// device to scan it.
#[derive(Default)]
pub struct OfferSession(pub Mutex<Option<commands::DeviceOffer>>);

/// On a new device: waiting for friends to help you back in.
#[derive(Default)]
pub struct HelpState(pub Mutex<Option<Arc<selfchat_core::net::HelpSession>>>);

/// Builds the command list. Also used by `export_bindings` to write the
/// TypeScript types the UI imports.
pub fn specta_builder() -> tauri_specta::Builder<tauri::Wry> {
    use commands::*;
    tauri_specta::Builder::<tauri::Wry>::new()
        .commands(tauri_specta::collect_commands![
            links::take_opened_links,
            get_state,
            create_account,
            restore_account,
            recovery_words,
            save_recovery_words,
            confirm_recovery_saved,
            copy_recovery_words,
            gives_away_words,
            update_profile,
            update_settings,
            friend_link,
            reset_friend_link,
            add_friend,
            list_contacts,
            list_chats,
            list_messages,
            send_message,
            mark_read,
            mark_unread,
            close_chat,
            mute_chat,
            delete_message,
            search_messages,
            mailbox_offers,
            answer_mailbox_offer,
            stop_friend_holding_mine,
            sync_mailbox_offers,
            clear_held_for,
            held_for,
            set_unread_badge,
            show_window,
            request_attention,
            clear_chat,
            create_group_chat,
            add_to_group,
            remove_from_group,
            gif_key_services,
            set_gif_key,
            remove_gif_key,
            gif_favorites,
            add_gif_favorite,
            remove_gif_favorite,
            gif_favorite_data,
            delete_group,
            leave_group,
            forget_group,
            rename_group,
            network_status,
            list_mailboxes,
            pair_mailbox_server,
            selfchat_mailbox_available,
            join_selfchat_mailbox,
            remove_mailbox,
            start_mailbox_setup,
            cancel_mailbox_setup,
            mailbox_setup_state,
            mailbox_details,
            rename_mailbox,
            forget_mailbox_device,
            set_status,
            set_idle,
            set_game,
            overlay::set_overlay,
            overlay::overlay_view,
            connection_check,
            export_backup,
            start_device_code,
            device_code_status,
            cancel_device_code,
            add_device,
            offer_device_code,
            device_offer_status,
            cancel_device_offer,
            list_devices,
            remove_device,
            confirm_device,
            rename_device,
            files_left,
            set_mailbox,
            set_typing,
            set_avatar,
            show_after_update,
            app_lock,
            set_app_lock_pin,
            set_app_lock_options,
            check_app_lock_pin,
            system_unlock,
            system_unlock_verify,
            set_banner,
            wallpapers,
            set_wallpaper,
            set_name_color,
            set_about,
            set_custom_status,
            edit_message,
            react,
            pin_message,
            befriend,
            meet_member,
            block,
            unblock,
            blocked_people,
            resend_message,
            approve_request,
            decline_request,
            decline_all_requests,
            ignore_person,
            ignored_people,
            accept_invite,
            decline_invite,
            friend_code,
            find_friend_code,
            use_friend_code,
            start_at_login,
            set_start_at_login,
            system_idle_seconds,
            screen_locked,
            pinned_messages,
            forward_message,
            message_info,
            link_preview,
            set_embed,
            set_community_embed,
            save_attachment,
            download_attachment,
            remove_friend,
            set_group_grant,
            transfer_group,
            stage_files,
            pick_save_path,
            pick_open_paths,
            storage_info,
            clear_received_files,
            remove_files,
            download_link_video,
            remove_from_this_device,
            gif_status,
            set_own_gif_relay,
            gif_relay_version,
            share_mailbox_gifs,
            mailbox_copies,
            set_mailbox_copies,
            gif_search,
            gif_data,
            file_cleanup,
            replace_recovery_words,
            friend_recovery,
            set_friend_recovery,
            turn_off_friend_recovery,
            held_shares,
            check_help_link,
            help_friend,
            start_help,
            help_status,
            help_words,
            stop_help,
            set_file_cleanup,
            backup_storages,
            back_up_now,
            test_backup_storage,
            add_backup_storage,
            set_backup_schedule,
            set_backup_keys,
            remove_backup_storage,
            start_backup_sign_in,
            finish_backup_sign_in,
            cancel_backup_sign_in,
            add_signed_in_storage,
            disconnect_backup_storage,
            find_storage_backups,
            find_signed_in_backups,
            restore_from_storage,
            restore_from_signed_in,
            restore_from_mailbox,
            typing_in,
            start_call,
            join_call,
            answer_call,
            decline_call,
            hang_up,
            set_microphone,
            set_deafened,
            set_game_activity,
            set_call_video,
            set_video_decodes,
            ask_for_keyframe,
            current_call,
            call_switches,
            chat_path,
            call_devices,
            set_call_device,
            set_call_volume,
            call_stats,
            call_levels,
            set_talking,
            set_talk_key_anywhere,
            voice_settings,
            set_voice_settings,
            video_settings,
            set_video_settings,
            person_volumes,
            set_person_volume,
            start_mic_test,
            set_mic_test_hear,
            mic_test_levels,
            stop_mic_test,
            list_communities,
            network_changed,
            request_communities,
            get_community,
            preview_community_invite,
            join_community,
            create_community,
            leave_community,
            community_messages,
            search_community,
            add_community_emoji,
            rename_community_emoji,
            remove_community_emoji,
            send_community_message,
            resend_community_message,
            delete_waiting_message,
            pin_community_message,
            community_pins,
            edit_community_message,
            delete_community_message,
            react_community_message,
            community_typing,
            create_community_channel,
            create_community_category,
            join_voice_channel,
            set_community_layout,
            create_community_invite,
            community_invites,
            community_server_status,
            set_community_picture,
            remove_community_picture,
            delete_community,
            community_bans,
            lift_community_ban,
            community_moderator_log,
            revoke_community_invite,
            update_community_channel,
            delete_community_channel,
            rename_community_category,
            set_community_channel_limit,
            delete_community_category,
            update_community,
            remove_community_member,
            create_community_role,
            update_community_role,
            delete_community_role,
            set_community_role_order,
            set_community_member_roles,
            set_community_override,
            follow_community_category,
            report_community,
            community_reports,
            close_community_report,
            mute_in_voice,
            move_in_voice,
            disconnect_from_voice,
            set_push_token,
            clear_push_token,
        ])
        .typ::<CoreEvent>()
}

pub fn export_bindings(path: &str) {
    // Written beside it and swapped in only when something changed: dev
    // builds export on every start, and a dev server reading the file
    // half-written (another test profile starting) leaves its windows blank.
    let fresh = format!("{path}.{}.tmp", std::process::id());
    specta_builder()
        .export(
            specta_typescript::Typescript::default()
                .bigint(specta_typescript::BigIntExportBehavior::Number)
                .header("// @ts-nocheck\n// Generated from src-tauri by tauri-specta. Run `pnpm bindings`. Do not edit.\n/* eslint-disable */"),
            &fresh,
        )
        .expect("failed to export TypeScript bindings");
    let same = matches!((std::fs::read(&fresh), std::fs::read(path)), (Ok(a), Ok(b)) if a == b);
    if same {
        let _ = std::fs::remove_file(&fresh);
    } else {
        std::fs::rename(&fresh, path).expect("failed to export TypeScript bindings");
    }
}

/// Starts networking if there's an account and it isn't running yet.
pub async fn ensure_network(app: &AppHandle) {
    let core = app.state::<Arc<Core>>().inner().clone();
    if !core.has_account() {
        return;
    }
    // A device being added has its account as soon as it arrives, but is
    // still answering the other device under the same device key. Starting
    // the network now would take that key's place on the relay and cut the
    // answer off; the link session starts it once it's finished.
    if app.state::<LinkSession>().0.lock().await.is_some() {
        return;
    }
    schedule_file_cleanup(core.clone());
    // A phone woken without its screens is collecting mail: wait for it.
    #[cfg(target_os = "android")]
    let _headless = wake::HEADLESS.lock().await;
    // The background connection only listened to your mailbox server: the
    // screens run the whole network now.
    wake::stop_listening();
    wake::apply_pending(&core);
    wake::sync_connection();
    {
        let state = app.state::<NetState>();
        let mut net = state.0.lock().await;
        if net.is_some() {
            return;
        }
        // The phone's background connection already runs the network.
        let started = match wake::take_service_net() {
            Some(n) => Ok(n),
            None => Net::start(core, NetConfig::default()).await,
        };
        match started {
            Ok(n) => {
                n.set_audio_device(app.state::<Arc<audio::SystemAudio>>().inner().clone());
                wake::set_call_net(&n);
                *net = Some(n);
            }
            Err(e) => {
                tracing::error!(error = %e, "couldn't start networking");
                return;
            }
        }
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move { mailbox::sync(&app).await });
}

/// Cleans up old files once a day, when Settings › Storage says to. Started
/// once, with networking.
fn schedule_file_cleanup(core: Arc<Core>) {
    static STARTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if STARTED.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || loop {
        match core.clean_up_files(false) {
            Ok(freed) if freed > 0 => tracing::info!(freed, "cleaned up old files"),
            Err(e) => tracing::warn!(error = %e, "couldn't clean up old files"),
            _ => {}
        }
        std::thread::sleep(std::time::Duration::from_secs(60 * 60));
    });
}

/// The main window, from tauri.conf.json. Debug builds started by the UI
/// tests (`SELFCHAT_DEBUG_PORT`) also open the web view's debugging port
/// for Playwright; on Windows the web view only takes it from the window.
fn main_window(app: &AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .cloned()
        .unwrap_or_default();
    #[allow(unused_mut)]
    let mut builder = tauri::WebviewWindowBuilder::from_config(app, &config)?;
    // On a Mac, keep the system's close, minimise and zoom buttons, drawn
    // over our own titlebar (44 px tall) and centred in it, instead of the
    // buttons we draw on Windows and Linux. The y here isn't the buttons'
    // top or centre: it makes the strip holding them y + their height tall,
    // and macOS keeps them at its own offset from that strip's bottom. So
    // y is set by eye, to line the buttons up with the logo beside them.
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .decorations(true)
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(16.0, 24.0));
    }
    #[cfg(windows)]
    if let Some(args) = browser_args() {
        builder = builder.additional_browser_args(&args);
    }
    builder.build()
}

/// The web view's arguments, when they aren't the usual ones: debug builds
/// with `SELFCHAT_DEBUG_PORT`. Every window must be opened with the same.
#[cfg(windows)]
pub(crate) fn browser_args() -> Option<String> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let port = std::env::var("SELFCHAT_DEBUG_PORT").ok().filter(|p| p.parse::<u16>().is_ok())?;
    // Keep the arguments the web view gets by default, and add the port.
    Some(format!(
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={port} {}",
        // Engine flags to try out, for measuring memory and speed.
        std::env::var("SELFCHAT_WEBVIEW_ARGS").unwrap_or_default()
    ))
}

/// Lets two copies run on one computer for testing:
/// `SELFCHAT_PROFILE=bob pnpm dev` keeps a separate account and data.
pub(crate) fn profile_suffix() -> String {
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

    // Desktop dev builds only: an iPad can't write into the source tree.
    #[cfg(all(debug_assertions, desktop))]
    export_bindings("../src/app/core/bindings.ts");

    let app = tauri::Builder::default();
    // One copy at a time: opening selfchat again shows the running one.
    // Dev builds skip this so test profiles can run side by side.
    #[cfg(all(desktop, not(debug_assertions)))]
    // With its deep-link feature, a selfchat link that opened a second copy
    // reaches this one (see links.rs).
    let app = app.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| tray::show_main(app)));
    #[cfg(all(desktop, debug_assertions))]
    use tauri_plugin_single_instance as _;
    // Starting with the computer and updates: desktop only.
    #[cfg(desktop)]
    let app = app
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![tray::AUTOSTART_ARG]),
        ))
        .plugin(talk_key::plugin())
        // selfchat links clicked elsewhere (see links.rs).
        .plugin(tauri_plugin_deep_link::init());
    // Released builds only: a dev build's installer would replace the
    // selfchat installed on this computer.
    #[cfg(all(desktop, not(debug_assertions)))]
    let app = app.plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(all(desktop, debug_assertions))]
    use tauri_plugin_updater as _;
    #[cfg(mobile)]
    let app = app.plugin(tauri_plugin_clipboard_manager::init());

    app.plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler({
            // Video frames go as raw bytes, which the typed commands can't
            // describe, so those are dispatched here (see video.rs and
            // capture.rs).
            let typed = builder.invoke_handler();
            let raw: fn(tauri::ipc::Invoke) -> bool = tauri::generate_handler![
                video::send_video,
                video::watch_video,
                capture::detect_games,
                capture::open_programs,
                capture::share_game_audio,
                capture::capture_sources,
                capture::start_capture,
                capture::stop_capture,
                capture::set_capture_limits
            ];
            move |invoke: tauri::ipc::Invoke| {
                let command = invoke.message.command();
                if video::COMMANDS.contains(&command) || capture::COMMANDS.contains(&command) {
                    raw(invoke)
                } else {
                    typed(invoke)
                }
            }
        })
        // Video calls open the camera and the screen in the window itself.
        // The app's own pages are all there is: embedded players are framed
        // without camera or screen capture in their `allow`, so the window
        // refuses them before this is asked. The system still asks you once
        // for each (camera access, screen recording) and shows its light.
        .on_permission_request(|_, kind| match kind {
            tauri::webview::PermissionKind::Camera | tauri::webview::PermissionKind::DisplayCapture => tauri::webview::PermissionResponse::Allow,
            _ => tauri::webview::PermissionResponse::Default,
        })
        // Files in messages, decrypted on the fly: attachment://localhost/<message>/<file>
        // (http://attachment.localhost/... on Windows). Supports ranges, so videos can seek.
        .register_asynchronous_uri_scheme_protocol("attachment", |ctx, request, responder| {
            let core = ctx.app_handle().state::<Arc<Core>>().inner().clone();
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                // A file in a community channel, when it isn't one in a chat.
                let net = app.state::<NetState>().0.blocking_lock().clone();
                responder.respond(files::attachment_response(&core, net.as_deref(), &request))
            });
        })
        // GIFs for the picker, loaded by the webview itself: gif://localhost/...
        .register_asynchronous_uri_scheme_protocol("gif", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move { responder.respond(commands::gif_response(&app, &request).await) });
        })
        // Files picked or dropped, before sending: localfile://localhost/<token>.
        .register_asynchronous_uri_scheme_protocol("localfile", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(files::localfile_response(&app.state::<files::Staged>(), &request))
            });
        })
        .manage(NetState::default())
        .manage(links::Opened::default())
        .manage(LinkSession::default())
        .manage(OfferSession::default())
        .manage(HelpState::default())
        .manage(files::Staged::default())
        .manage(files::Picked::default())
        .on_window_event(|window, event| {
            // Files dropped on the window count as chosen, like picked ones.
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                window.state::<files::Picked>().add(paths.iter().map(|p| p.to_string_lossy().into_owned()));
            }
            memory::on_window_event(window, event);
            overlay::on_window_event(window, event);
            tray::on_window_event(window, event)
        })
        .setup(move |app| {
            builder.mount_events(app);
            tray::install(app.handle())?;
            let data_dir = app.path().app_data_dir()?;
            // Android keeps secrets in the app's private storage for now (see
            // selfchat_core::secrets).
            #[cfg(target_os = "android")]
            selfchat_core::secrets::set_android_dir(data_dir.join("secrets"));
            #[cfg(target_os = "android")]
            {
                phone::clear_imported(&app.path().app_cache_dir()?);
                links::install(app.handle());
            }
            // Dev builds keep their own account so they never touch a real one.
            let (core_dir, user) = wake::data_location(&data_dir);
            let folder = core_dir.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default();
            app.manage(mailbox::Mailbox::new(
                data_dir.join(format!("{folder}-mailbox")),
                KeyringSecrets::new("selfchat", format!("mailbox-{user}")),
            ));
            // One engine per process: a phone woken in the background may have it open already.
            let core = wake::open_core(core_dir, Box::new(KeyringSecrets::new("selfchat", user)))?;
            let handle = app.handle().clone();
            let sink_core = Arc::downgrade(&core);
            wake::ui_started(&core, move |event| {
                if let Some(core) = sink_core.upgrade() {
                    wake::after_event(&core, &event);
                }
                if matches!(event, CoreEvent::SignedOut) {
                    let app = handle.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Some(net) = app.state::<NetState>().0.lock().await.take() {
                            net.shutdown().await;
                        }
                        if let Err(e) = app.state::<mailbox::Mailbox>().erase().await {
                            tracing::warn!(error = %e, "couldn't delete the built-in mailbox");
                        }
                    });
                }
                let _ = handle.emit("core", event);
            });
            app.manage(core);
            // The microphone and speaker you picked for calls, on this computer.
            app.manage(Arc::new(audio::SystemAudio::new(data_dir.join(format!("{folder}-call-devices.json")))));
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move { ensure_network(&handle).await });
            power::watch(app.handle());
            #[cfg(desktop)]
            talk_key::manage(app.handle());
            #[cfg(desktop)]
            links::install(app);
            let window = main_window(app.handle())?;
            tray::first_show(&window);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building selfchat")
        .run(|app, event| {
            // macOS: clicking the Dock icon brings the window back.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                tray::show_main(app);
            }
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
