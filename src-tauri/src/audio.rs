//! The computer's microphone and speakers, for calls.
//!
//! The default input and output devices, at whatever rate and channels they
//! like; `selfchat_core::audio` turns that into the 48 kHz mono a call uses.
//! The streams live on their own thread, because on some systems they can't
//! move between threads; dropping the guard stops them.

use std::sync::Arc;
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample, Stream};
use selfchat_core::audio::{AudioDevice, AudioPorts, MicChunker, Speaker, SpeakerFeed};

/// The default microphone and speakers.
pub struct SystemAudio;

impl AudioDevice for SystemAudio {
    fn open(&self) -> Result<AudioPorts, String> {
        let (tx, mic) = tokio::sync::mpsc::channel(32);
        let speaker = Arc::new(Speaker::default());
        let (ready_tx, ready_rx) = std::sync::mpsc::channel();
        let (stop_tx, stop_rx) = std::sync::mpsc::channel::<()>();
        let out = speaker.clone();
        std::thread::Builder::new()
            .name("call-audio".into())
            .spawn(move || match start(tx, out) {
                Ok(streams) => {
                    let _ = ready_tx.send(Ok(()));
                    // Runs until the guard (the sender) is dropped.
                    let _ = stop_rx.recv();
                    drop(streams);
                }
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                }
            })
            .map_err(|_| "Couldn't start the call's audio.".to_string())?;
        ready_rx
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| "The microphone or speakers didn't start.".to_string())??;
        Ok(AudioPorts { mic, speaker, guard: Box::new(stop_tx) })
    }
}

fn start(mic: tokio::sync::mpsc::Sender<Vec<f32>>, speaker: Arc<Speaker>) -> Result<(Stream, Stream), String> {
    let host = cpal::default_host();
    let input = host.default_input_device().ok_or("No microphone was found.")?;
    let output = host.default_output_device().ok_or("No speakers or headphones were found.")?;
    let in_cfg = input.default_input_config().map_err(|_| "The microphone can't be used. Check selfchat may use it.")?;
    let out_cfg = output.default_output_config().map_err(|_| "The speakers can't be used.")?;

    let input_stream = match in_cfg.sample_format() {
        SampleFormat::F32 => input_stream::<f32>(&input, in_cfg.config(), mic),
        SampleFormat::I16 => input_stream::<i16>(&input, in_cfg.config(), mic),
        SampleFormat::U16 => input_stream::<u16>(&input, in_cfg.config(), mic),
        SampleFormat::I32 => input_stream::<i32>(&input, in_cfg.config(), mic),
        _ => Err("The microphone uses an audio format selfchat doesn't support.".into()),
    }?;
    let output_stream = match out_cfg.sample_format() {
        SampleFormat::F32 => output_stream::<f32>(&output, out_cfg.config(), speaker),
        SampleFormat::I16 => output_stream::<i16>(&output, out_cfg.config(), speaker),
        SampleFormat::U16 => output_stream::<u16>(&output, out_cfg.config(), speaker),
        SampleFormat::I32 => output_stream::<i32>(&output, out_cfg.config(), speaker),
        _ => Err("The speakers use an audio format selfchat doesn't support.".into()),
    }?;
    input_stream.play().map_err(|_| "The microphone can't be used. Check selfchat may use it.")?;
    output_stream.play().map_err(|_| "The speakers can't be used.")?;
    Ok((input_stream, output_stream))
}

fn input_stream<T>(device: &cpal::Device, config: cpal::StreamConfig, mic: tokio::sync::mpsc::Sender<Vec<f32>>) -> Result<Stream, String>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let mut chunker = MicChunker::new(config.sample_rate, config.channels);
    let mut samples = Vec::new();
    device
        .build_input_stream(
            config,
            move |data: &[T], _: &cpal::InputCallbackInfo| {
                samples.clear();
                samples.extend(data.iter().map(|s| s.to_sample::<f32>()));
                // Never wait in the audio callback: drop a frame instead.
                chunker.push(&samples, |frame| {
                    let _ = mic.try_send(frame);
                });
            },
            |e| tracing::warn!(error = %e, "microphone error"),
            None,
        )
        .map_err(|_| "The microphone can't be used. Check selfchat may use it.".into())
}

fn output_stream<T>(device: &cpal::Device, config: cpal::StreamConfig, speaker: Arc<Speaker>) -> Result<Stream, String>
where
    T: SizedSample + FromSample<f32>,
{
    let mut feed = SpeakerFeed::new(config.sample_rate, config.channels);
    let mut samples = Vec::new();
    device
        .build_output_stream(
            config,
            move |data: &mut [T], _: &cpal::OutputCallbackInfo| {
                samples.resize(data.len(), 0.0);
                feed.fill(&speaker, &mut samples);
                for (d, s) in data.iter_mut().zip(&samples) {
                    *d = T::from_sample(*s);
                }
            },
            |e| tracing::warn!(error = %e, "speaker error"),
            None,
        )
        .map_err(|_| "The speakers can't be used.".into())
}
