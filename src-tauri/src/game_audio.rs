//! Sound capture for a share: one app's sound, or every app's but selfchat's
//! own (so the voices you hear aren't sent back). Never the output device as
//! a whole.
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use wasapi::{AudioClient, Direction, SampleType, StreamMode, WaveFormat};

/// Whose sound to send.
#[derive(Clone, Copy)]
pub enum SoundOf {
    /// This process and the ones it started: the app you share.
    App(u32),
    /// Every app but this process and the ones it started: a whole screen.
    AllBut(u32),
}

pub fn capture(
    from: SoundOf,
    stopped: Arc<AtomicBool>,
    mut send: impl FnMut(&[f32]) -> bool,
    ready: tokio::sync::oneshot::Sender<()>,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut client = match from {
        SoundOf::App(pid) => AudioClient::new_application_loopback_client(pid, true)?,
        SoundOf::AllBut(pid) => AudioClient::new_application_loopback_client(pid, false)?,
    };
    let format = WaveFormat::new(32, 32, SampleType::Float, 48000, 2, None);
    let mode = StreamMode::EventsShared {
        autoconvert: true,
        buffer_duration_hns: 200_000,
    };
    client.initialize_client(&format, Direction::Capture, mode, None)?;
    let event = client.set_get_eventhandle()?;
    let capture = client.get_audiocaptureclient()?;
    client.start_stream()?;
    if ready.send(()).is_err() {
        return Ok(());
    }
    let mut pending = std::collections::VecDeque::new();
    let mut frame = [0.0f32; 1920];
    while !stopped.load(Ordering::SeqCst) {
        if event.wait_for_event(100).is_err() {
            if !send(&[]) {
                break;
            }
            continue;
        }
        while capture.get_next_packet_size()?.unwrap_or_default() > 0 {
            if stopped.load(Ordering::SeqCst) {
                return Ok(());
            }
            capture.read_from_device_to_deque(&mut pending)?;
            while pending.len() >= frame.len() * 4 {
                for sample in &mut frame {
                    *sample =
                        f32::from_le_bytes(std::array::from_fn(|_| pending.pop_front().unwrap()));
                }
                if stopped.load(Ordering::SeqCst) || !send(&frame) {
                    return Ok(());
                }
            }
        }
    }
    client.stop_stream()?;
    Ok(())
}

/// Exercise the same process-only path as the picker, without recording
/// another app. The test process renders a quiet, short stereo test signal.
#[cfg(test)]
#[test]
#[ignore = "requires a Windows audio output device"]
fn hears_the_chosen_process() {
    assert!(hears(SoundOf::App(std::process::id())));
}

/// A whole screen's sound: every app but the one left out, here a process
/// that plays nothing, so the test's own signal is heard.
#[cfg(test)]
#[test]
#[ignore = "requires a Windows audio output device"]
fn hears_every_app_but_the_one_left_out() {
    let mut other = std::process::Command::new("ping")
        .args(["-n", "30", "127.0.0.1"])
        .stdout(std::process::Stdio::null())
        .spawn()
        .unwrap();
    let heard = hears(SoundOf::AllBut(other.id()));
    let _ = other.kill();
    let _ = other.wait();
    assert!(heard);
}

#[cfg(test)]
fn hears(from: SoundOf) -> bool {
    use std::time::Duration;
    wasapi::initialize_mta().ok().unwrap();
    let stopped = Arc::new(AtomicBool::new(false));
    let stop = stopped.clone();
    let (ready, mut started) = tokio::sync::oneshot::channel();
    let heard = Arc::new(AtomicBool::new(false));
    let got = heard.clone();
    let worker = std::thread::spawn(move || {
        wasapi::initialize_mta().ok().unwrap();
        capture(
            from,
            stop,
            |pcm| {
                if pcm.iter().any(|x| x.abs() > 0.00001) {
                    got.store(true, Ordering::Relaxed);
                }
                true
            },
            ready,
        )
        .unwrap();
    });
    for _ in 0..100 {
        if started.try_recv().is_ok() {
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let output = wasapi::DeviceEnumerator::new()
        .unwrap()
        .get_default_device(Direction::Render)
        .unwrap();
    let mut client = output.get_iaudioclient().unwrap();
    let format = WaveFormat::new(32, 32, SampleType::Float, 48000, 2, None);
    client
        .initialize_client(
            &format,
            Direction::Render,
            StreamMode::PollingShared {
                autoconvert: true,
                buffer_duration_hns: 500_000,
            },
            None,
        )
        .unwrap();
    let render = client.get_audiorenderclient().unwrap();
    client.start_stream().unwrap();
    for _ in 0..40 {
        let count = client.get_available_space_in_frames().unwrap();
        if count > 0 {
            let data: Vec<u8> = (0..count)
                .flat_map(|i| {
                    let sample = (i as f32 * std::f32::consts::TAU / 48.0).sin() * 0.001;
                    [sample, sample].into_iter().flat_map(f32::to_le_bytes)
                })
                .collect();
            render.write_to_device(&data, None).unwrap();
        }
        std::thread::sleep(Duration::from_millis(10));
        if heard.load(Ordering::Relaxed) {
            break;
        }
    }
    stopped.store(true, Ordering::SeqCst);
    worker.join().unwrap();
    heard.load(Ordering::Relaxed)
}
