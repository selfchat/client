//! Video frames between the window and the call, as raw bytes both ways.
//!
//! The window captures and encodes video itself (camera and screen), and
//! hands each encoded frame to `send_video` as a raw request body: a whole
//! `selfchat_proto::call::VideoFrame` stream. Frames from the call come back
//! on the channel given to `watch_video`, each as raw bytes: the sender's
//! identity (one length byte, then the identity), then the frame's stream.
//!
//! Raw bodies and raw channel messages skip JSON, which would make every
//! frame several times bigger. The typed command layer can't describe them,
//! so these two commands are dispatched by hand, next to the typed ones
//! (see `lib.rs`), and `src/app/core/video.ts` calls them.
//!
//! Android's web view can't hand over a raw request body, so there a frame
//! comes as base64 text instead (`{ "frame": "…" }`).

use std::sync::Arc;

use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request};
use tauri::{AppHandle, Manager};

use crate::NetState;

/// The commands here, for the handler in `lib.rs`.
pub const COMMANDS: [&str; 2] = ["send_video", "watch_video"];

/// One encoded frame of your camera or screen for everyone in the call.
/// Says whether the next frame should be a keyframe, and whether a
/// connection couldn't keep up (send less).
#[tauri::command]
pub async fn send_video(app: AppHandle, request: Request<'_>) -> Result<selfchat_core::VideoSent, String> {
    let Some(bytes) = frame_bytes(request.body()) else {
        return Err("A video frame is sent as raw bytes.".into());
    };
    let Some(net) = app.state::<NetState>().0.lock().await.clone() else { return Ok(selfchat_core::VideoSent::default()) };
    net.send_video(bytes).map_err(|e| e.to_string())
}

/// The frame in a request: raw, or as text from Android.
fn frame_bytes(body: &InvokeBody) -> Option<Vec<u8>> {
    use base64::Engine;
    match body {
        InvokeBody::Raw(bytes) => Some(bytes.clone()),
        InvokeBody::Json(json) => base64::engine::general_purpose::STANDARD.decode(json.get("frame")?.as_str()?).ok(),
    }
}

/// Sends the call's video to `channel` from now on, replacing the window
/// watching before.
#[tauri::command]
pub async fn watch_video(app: AppHandle, channel: Channel<InvokeResponseBody>) -> Result<(), String> {
    crate::ensure_network(&app).await;
    let Some(net) = app.state::<NetState>().0.lock().await.clone() else { return Err("selfchat isn't connected yet.".into()) };
    net.set_video_sink(Some(Arc::new(move |frame: Vec<u8>| {
        let _ = channel.send(InvokeResponseBody::Raw(frame));
    })));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_frame_comes_raw_or_as_text() {
        assert_eq!(frame_bytes(&InvokeBody::Raw(vec![1, 2, 255])), Some(vec![1, 2, 255]));
        assert_eq!(frame_bytes(&InvokeBody::Json(serde_json::json!({ "frame": "AQL/" }))), Some(vec![1, 2, 255]));
        assert_eq!(frame_bytes(&InvokeBody::Json(serde_json::json!([1, 2, 255]))), None);
    }
}
