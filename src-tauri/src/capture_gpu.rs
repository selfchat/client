//! Native capture's fast way to the window, on Windows: no JPEG.
//!
//! The graphics card turns each captured picture into NV12 (what video
//! encoders take) at the size that's sent, in one step (`Converter`). The
//! result is copied off the card without waiting for it: the copy is
//! started on the capture's thread and read on another. The pixels then
//! go into memory the web view shares with us (`Buffers`), and the window
//! makes a video frame straight from it.
//!
//! Before this, every frame was scaled and compressed to a JPEG on the
//! processor, then decoded again in the window: at 1440p and 60 frames a
//! second that alone couldn't keep up, and frames came unevenly.
//!
//! Each shared buffer starts with `HEADER` bytes; the first is 1 while the
//! window still has to read it, and the window sets it back to 0. A buffer
//! the window hasn't read yet is never written: that frame is skipped.

use std::mem::ManuallyDrop;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

use tauri::{Runtime, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Environment12, ICoreWebView2SharedBuffer, ICoreWebView2_17, ICoreWebView2_2, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_WRITE,
};
use windows::core::{Interface, Result, HSTRING, PCWSTR};
use windows::Win32::Foundation::RECT;
use windows::Win32::Graphics::Direct3D11::{
    ID3D11Device, ID3D11DeviceContext, ID3D11Multithread, ID3D11Texture2D, ID3D11VideoContext, ID3D11VideoContext1, ID3D11VideoDevice,
    ID3D11VideoProcessor, ID3D11VideoProcessorEnumerator, ID3D11VideoProcessorInputView, ID3D11VideoProcessorOutputView, D3D11_BIND_RENDER_TARGET,
    D3D11_CPU_ACCESS_READ, D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_FLAG_DO_NOT_WAIT, D3D11_MAP_READ, D3D11_TEX2D_VPIV, D3D11_TEX2D_VPOV,
    D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT, D3D11_USAGE_STAGING, D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE, D3D11_VIDEO_PROCESSOR_CONTENT_DESC,
    D3D11_VIDEO_PROCESSOR_FORMAT_SUPPORT_INPUT, D3D11_VIDEO_PROCESSOR_FORMAT_SUPPORT_OUTPUT, D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC,
    D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC_0, D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC, D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC_0,
    D3D11_VIDEO_PROCESSOR_STREAM, D3D11_VIDEO_USAGE_OPTIMAL_SPEED, D3D11_VPIV_DIMENSION_TEXTURE2D, D3D11_VPOV_DIMENSION_TEXTURE2D,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709, DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_NV12, DXGI_RATIONAL,
    DXGI_SAMPLE_DESC,
};
use windows::Win32::Graphics::Dxgi::DXGI_ERROR_WAS_STILL_DRAWING;

/// Bytes before the pixels in a shared buffer.
pub const HEADER: usize = 64;
/// Pictures on their way off the graphics card at once.
const RING: usize = 3;
/// Shared buffers: one the window reads, one being filled, one spare.
const BUFFERS: usize = 3;
/// A copy off the card that takes longer than this is given up on.
const READ_TIMEOUT: Duration = Duration::from_millis(250);

/// The bytes of an NV12 picture: a full-size brightness plane, then colour at half size.
pub fn nv12_len(width: u32, height: u32) -> usize {
    (width as usize) * (height as usize) * 3 / 2
}

/// Lets the capture's thread and the reading thread share the device's
/// context: each call then takes the device's own lock.
pub fn share_between_threads(d3d: &ID3D11Device) {
    // SAFETY: a plain COM call on a device we own.
    // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
    unsafe {
        if let Ok(m) = d3d.cast::<ID3D11Multithread>() {
            let _ = m.SetMultithreadProtected(true);
        }
    }
}

/// One picture's place on the card, its copy the processor can read, and
/// whether it's in use.
struct Slot {
    view: ID3D11VideoProcessorOutputView,
    target: ID3D11Texture2D,
    staging: ID3D11Texture2D,
    busy: AtomicBool,
}

/// The pictures on their way off the card, all of one size.
pub struct Ring {
    slots: Vec<Slot>,
    pub width: u32,
    pub height: u32,
}

// SAFETY: D3D11 resources and views may be used from any thread; the
// context they're used with is made safe for that (`share_between_threads`).
// nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
unsafe impl Send for Ring {}
// nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
unsafe impl Sync for Ring {}

/// A picture copied off the card, for `read`.
pub struct Job {
    ring: Arc<Ring>,
    slot: usize,
    /// When it was captured, in microseconds on the system's clock.
    pub timestamp_us: i64,
}

impl Job {
    pub fn width(&self) -> u32 {
        self.ring.width
    }
    pub fn height(&self) -> u32 {
        self.ring.height
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        // Read or not, its place is free again.
        self.ring.slots[self.slot].busy.store(false, Ordering::Release);
    }
}

/// Scales captured pictures and turns them into NV12, on the card.
pub struct Converter {
    d3d: ID3D11Device,
    context: ID3D11DeviceContext,
    video: ID3D11VideoDevice,
    video_context: ID3D11VideoContext,
    /// Set up for this picture size in and out.
    sizes: (u32, u32, u32, u32),
    processor: Option<(ID3D11VideoProcessorEnumerator, ID3D11VideoProcessor)>,
    ring: Option<Arc<Ring>>,
    next: usize,
}

// SAFETY: see `Ring`; the converter itself is only used behind the capture's mutex.
// nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
unsafe impl Send for Converter {}

impl Converter {
    /// None where the card can't do this (then frames go as JPEG).
    pub fn new(d3d: &ID3D11Device, context: &ID3D11DeviceContext) -> Option<Self> {
        let video = d3d.cast::<ID3D11VideoDevice>().ok()?;
        let video_context = context.cast::<ID3D11VideoContext>().ok()?;
        Some(Self { d3d: d3d.clone(), context: context.clone(), video, video_context, sizes: (0, 0, 0, 0), processor: None, ring: None, next: 0 })
    }

    /// Starts turning `texture` (of which `content` is the picture) into an
    /// NV12 picture of `out`, and copying it off the card. None when every
    /// place is still being read: the frame is skipped.
    pub fn convert(&mut self, texture: &ID3D11Texture2D, content: (u32, u32), out: (u32, u32), timestamp_us: i64) -> Result<Option<Job>> {
        let sizes = (content.0, content.1, out.0, out.1);
        if self.sizes != sizes || self.processor.is_none() || self.ring.is_none() {
            self.processor = None;
            self.ring = None;
            self.set_up(content, out)?;
            self.sizes = sizes;
        }
        let (Some((enumerator, processor)), Some(ring)) = (self.processor.as_ref(), self.ring.as_ref()) else { return Ok(None) };
        let Some(slot) = (0..RING).map(|i| (self.next + i) % RING).find(|&i| !ring.slots[i].busy.load(Ordering::Acquire)) else {
            return Ok(None);
        };
        self.next = (slot + 1) % RING;
        let s = &ring.slots[slot];
        let input_desc = D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC {
            FourCC: 0,
            ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D,
            Anonymous: D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC_0 { Texture2D: D3D11_TEX2D_VPIV { MipSlice: 0, ArraySlice: 0 } },
        };
        let source = RECT { left: 0, top: 0, right: content.0 as i32, bottom: content.1 as i32 };
        let target = RECT { left: 0, top: 0, right: out.0 as i32, bottom: out.1 as i32 };
        // SAFETY: COM calls on our own device and resources; the input view
        // and stream only live for this call.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
        unsafe {
            let mut input: Option<ID3D11VideoProcessorInputView> = None;
            self.video.CreateVideoProcessorInputView(texture, enumerator, &input_desc, Some(&mut input))?;
            self.video_context.VideoProcessorSetStreamSourceRect(processor, 0, true, Some(&source));
            self.video_context.VideoProcessorSetStreamDestRect(processor, 0, true, Some(&target));
            self.video_context.VideoProcessorSetOutputTargetRect(processor, true, Some(&target));
            let mut stream = D3D11_VIDEO_PROCESSOR_STREAM { Enable: true.into(), pInputSurface: ManuallyDrop::new(input), ..Default::default() };
            let blt = self.video_context.VideoProcessorBlt(processor, &s.view, 0, std::slice::from_ref(&stream));
            ManuallyDrop::drop(&mut stream.pInputSurface);
            blt?;
            self.context.CopyResource(&s.staging, &s.target);
            // Starts the work now rather than when the card gets round to it.
            self.context.Flush();
        }
        s.busy.store(true, Ordering::Release);
        Ok(Some(Job { ring: ring.clone(), slot, timestamp_us }))
    }

    fn set_up(&mut self, content: (u32, u32), out: (u32, u32)) -> Result<()> {
        let rate = DXGI_RATIONAL { Numerator: 60, Denominator: 1 };
        let desc = D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
            InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
            InputFrameRate: rate,
            InputWidth: content.0,
            InputHeight: content.1,
            OutputFrameRate: rate,
            OutputWidth: out.0,
            OutputHeight: out.1,
            Usage: D3D11_VIDEO_USAGE_OPTIMAL_SPEED,
        };
        // SAFETY: COM calls creating our own objects.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
        unsafe {
            let enumerator = self.video.CreateVideoProcessorEnumerator(&desc)?;
            let input = enumerator.CheckVideoProcessorFormat(DXGI_FORMAT_B8G8R8A8_UNORM)?;
            let output = enumerator.CheckVideoProcessorFormat(DXGI_FORMAT_NV12)?;
            if input & D3D11_VIDEO_PROCESSOR_FORMAT_SUPPORT_INPUT.0 as u32 == 0 || output & D3D11_VIDEO_PROCESSOR_FORMAT_SUPPORT_OUTPUT.0 as u32 == 0 {
                return Err(windows::core::Error::from_hresult(windows::Win32::Foundation::E_NOTIMPL));
            }
            let processor = self.video.CreateVideoProcessor(&enumerator, 0)?;
            // The screen's colours as they are, in the range video uses.
            self.video_context.VideoProcessorSetStreamAutoProcessingMode(&processor, 0, false);
            if let Ok(c1) = self.video_context.cast::<ID3D11VideoContext1>() {
                c1.VideoProcessorSetStreamColorSpace1(&processor, 0, DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709);
                c1.VideoProcessorSetOutputColorSpace1(&processor, DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709);
            }
            let mut slots = Vec::with_capacity(RING);
            for _ in 0..RING {
                let texture = |usage, bind: u32, cpu: u32| D3D11_TEXTURE2D_DESC {
                    Width: out.0,
                    Height: out.1,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: DXGI_FORMAT_NV12,
                    SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                    Usage: usage,
                    BindFlags: bind,
                    CPUAccessFlags: cpu,
                    MiscFlags: 0,
                };
                let mut target = None;
                self.d3d.CreateTexture2D(&texture(D3D11_USAGE_DEFAULT, D3D11_BIND_RENDER_TARGET.0 as u32, 0), None, Some(&mut target))?;
                let mut staging = None;
                self.d3d.CreateTexture2D(&texture(D3D11_USAGE_STAGING, 0, D3D11_CPU_ACCESS_READ.0 as u32), None, Some(&mut staging))?;
                let (Some(target), Some(staging)) = (target, staging) else { return Err(windows::Win32::Foundation::E_FAIL.into()) };
                let view_desc = D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
                    ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D,
                    Anonymous: D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC_0 { Texture2D: D3D11_TEX2D_VPOV { MipSlice: 0 } },
                };
                let mut view = None;
                self.video.CreateVideoProcessorOutputView(&target, &enumerator, &view_desc, Some(&mut view))?;
                let view = view.ok_or_else(|| windows::core::Error::from(windows::Win32::Foundation::E_FAIL))?;
                slots.push(Slot { view, target, staging, busy: AtomicBool::new(false) });
            }
            self.processor = Some((enumerator, processor));
            self.ring = Some(Arc::new(Ring { slots, width: out.0, height: out.1 }));
        }
        Ok(())
    }
}

/// Reads a picture `convert` copied off the card into `out` as NV12 with no
/// gaps between rows: `nv12_len` bytes. Waits for the copy without holding
/// up the card's other work. False if it never came.
pub fn read(context: &ID3D11DeviceContext, job: &Job, out: &mut [u8]) -> bool {
    let (w, h) = (job.ring.width as usize, job.ring.height as usize);
    if out.len() < nv12_len(job.ring.width, job.ring.height) {
        return false;
    }
    let staging = &job.ring.slots[job.slot].staging;
    let started = Instant::now();
    let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
    loop {
        // SAFETY: maps our own staging texture; DO_NOT_WAIT returns at once if the copy isn't done.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
        match unsafe { context.Map(staging, 0, D3D11_MAP_READ, D3D11_MAP_FLAG_DO_NOT_WAIT.0 as u32, Some(&mut mapped)) } {
            Ok(()) => break,
            Err(e) if e.code() == DXGI_ERROR_WAS_STILL_DRAWING && started.elapsed() < READ_TIMEOUT => std::thread::sleep(Duration::from_micros(500)),
            Err(_) => return false,
        }
    }
    let pitch = mapped.RowPitch as usize;
    // SAFETY: the mapped texture holds `h` rows of brightness then `h / 2`
    // rows of colour, each `pitch` bytes apart and at least `w` long, until Unmap.
    // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
    unsafe {
        let src = mapped.pData as *const u8;
        for y in 0..h + h / 2 {
            std::ptr::copy_nonoverlapping(src.add(y * pitch), out.as_mut_ptr().add(y * w), w);
        }
        context.Unmap(staging, 0);
    }
    true
}

/// Memory the web view shares with us, for frames on their way to the
/// window. Its COM objects are only ever used on the web view's thread
/// (`with_webview`); the memory itself is plain memory.
pub struct Buffers {
    buffers: Vec<(ICoreWebView2SharedBuffer, *mut u8)>,
    pub size: usize,
    next: AtomicUsize,
}

// SAFETY: see above: the COM objects only on the web view's thread, the memory from anywhere.
// nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
unsafe impl Send for Buffers {}
// nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
unsafe impl Sync for Buffers {}

impl Buffers {
    /// Buffers of `size` bytes, made on the web view's thread. None where the
    /// web view is too old for them.
    pub fn new<R: Runtime>(window: &WebviewWindow<R>, size: usize) -> Option<Arc<Self>> {
        let (tx, rx) = mpsc::channel();
        window
            .with_webview(move |w| {
                // SAFETY: COM calls on the web view's thread, which with_webview runs this on.
                // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
                let made = unsafe { make(&w, size) };
                let _ = tx.send(made.map(Arc::new));
            })
            .ok()?;
        rx.recv_timeout(Duration::from_secs(3)).ok().flatten()
    }

    /// A buffer the window has finished with, marked as in use, and its
    /// memory after the header. None when the window hasn't read them yet.
    #[allow(clippy::mut_from_ref)]
    pub fn take(&self) -> Option<(usize, &mut [u8])> {
        let next = self.next.load(Ordering::Relaxed);
        let i = (0..self.buffers.len()).map(|i| (next + i) % self.buffers.len()).find(|&i| {
            // SAFETY: the first byte of our own shared memory; the window writes it too, so read it as such.
            // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
            unsafe { std::ptr::read_volatile(self.buffers[i].1) == 0 }
        })?;
        self.next.store((i + 1) % self.buffers.len(), Ordering::Relaxed);
        let ptr = self.buffers[i].1;
        // SAFETY: `size` bytes of shared memory that stay mapped while we hold the buffer.
        // Only the one thread that reads frames takes buffers, and the window doesn't
        // touch one until it's posted, so nothing else writes this while it's borrowed.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
        unsafe {
            std::ptr::write_volatile(ptr, 1);
            Some((i, std::slice::from_raw_parts_mut(ptr.add(HEADER), self.size - HEADER)))
        }
    }

    /// Lets a buffer `take` gave be used again, unposted.
    pub fn give_back(&self, i: usize) {
        // SAFETY: as in `take`.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
        unsafe { std::ptr::write_volatile(self.buffers[i].1, 0) };
    }

    /// Hands buffer `i` to the window, with what it holds as `json`.
    pub fn post<R: Runtime>(self: &Arc<Self>, window: &WebviewWindow<R>, i: usize, json: String) -> bool {
        let me = self.clone();
        let sent = window.with_webview(move |w| {
            let json = HSTRING::from(json);
            // SAFETY: COM calls on the web view's thread.
            // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
            let posted = unsafe {
                w.controller()
                    .CoreWebView2()
                    .and_then(|c| c.cast::<ICoreWebView2_17>())
                    .and_then(|c| c.PostSharedBufferToScript(&me.buffers[i].0, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_WRITE, PCWSTR(json.as_ptr())))
            };
            if posted.is_err() {
                me.give_back(i);
            }
        });
        if sent.is_err() {
            self.give_back(i);
        }
        sent.is_ok()
    }

    /// Lets go of the buffers, on the web view's thread where they belong.
    pub fn close<R: Runtime>(self: Arc<Self>, window: &WebviewWindow<R>) {
        let me = std::sync::Mutex::new(Some(self));
        if window.with_webview(move |_| drop(me.lock().ok().and_then(|mut m| m.take()))).is_err() {
            // The web view is gone, and its thread with it: nothing safe to release them on.
            // Its memory went with the web view.
        }
    }
}

impl Drop for Buffers {
    fn drop(&mut self) {
        for (b, _) in &self.buffers {
            // SAFETY: COM call; `close` makes sure this runs on the web view's thread.
            // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
            let _ = unsafe { b.Close() };
        }
    }
}

/// Makes the buffers.
///
/// # Safety
/// On the web view's thread.
unsafe fn make(w: &tauri::webview::PlatformWebview, size: usize) -> Option<Buffers> {
    // SAFETY: the caller is on the web view's thread.
    // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
    unsafe {
        let core = w.controller().CoreWebView2().ok()?;
        core.cast::<ICoreWebView2_17>().ok()?;
        let env = core.cast::<ICoreWebView2_2>().ok()?.Environment().ok()?.cast::<ICoreWebView2Environment12>().ok()?;
        let mut buffers = Vec::with_capacity(BUFFERS);
        for _ in 0..BUFFERS {
            let b = env.CreateSharedBuffer(size as u64).ok()?;
            let mut ptr: *mut u8 = std::ptr::null_mut();
            b.Buffer(&mut ptr).ok()?;
            if ptr.is_null() {
                return None;
            }
            std::ptr::write_volatile(ptr, 0);
            buffers.push((b, ptr));
        }
        Some(Buffers { buffers, size, next: AtomicUsize::new(0) })
    }
}

/// When frames are due, for an even pace: a frame is taken when it's no
/// more than a quarter of a frame early, and the next is due one frame
/// after the last was due, not after it came. A game drawing 144 frames a
/// second, shared at 60, then sends 60, not the 40 or so that waiting a
/// whole frame after each one gave.
pub struct Pace {
    due: Option<Instant>,
}

impl Pace {
    pub const fn new() -> Self {
        Self { due: None }
    }

    /// Whether to take a frame that came `now`, at one every `every`.
    pub fn take(&mut self, now: Instant, every: Duration) -> bool {
        match self.due {
            Some(due) if now + every / 4 < due => false,
            // Far behind (nothing came for a while): start again from now.
            Some(due) if now > due + every => {
                self.due = Some(now + every);
                true
            }
            Some(due) => {
                self.due = Some(due + every);
                true
            }
            None => {
                self.due = Some(now + every);
                true
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Frames a source sends in a second at `source` a second, taken at `fps`.
    fn taken(source: f64, fps: u32) -> (usize, f64) {
        let start = Instant::now();
        let every = Duration::from_secs_f64(1.0 / f64::from(fps));
        let mut pace = Pace::new();
        let mut times = Vec::new();
        for i in 0..(source as usize) {
            let at = start + Duration::from_secs_f64(i as f64 / source);
            if pace.take(at, every) {
                times.push(at);
            }
        }
        let gaps: Vec<f64> = times.windows(2).map(|w| (w[1] - w[0]).as_secs_f64() * 1000.0).collect();
        let longest = gaps.iter().copied().fold(0.0, f64::max);
        (times.len(), longest)
    }

    #[test]
    fn a_fast_game_is_sent_at_the_rate_chosen() {
        let (n, longest) = taken(144.0, 60);
        assert!((59..=61).contains(&n), "{n} frames");
        assert!(longest < 21.0, "never more than one frame of the game late: {longest} ms");
        let (n, _) = taken(240.0, 120);
        assert!((119..=121).contains(&n), "{n} frames");
    }

    #[test]
    fn a_screen_at_the_same_rate_loses_nothing() {
        // A 60 Hz screen whose frames come a little early now and then.
        let start = Instant::now();
        let every = Duration::from_secs_f64(1.0 / 60.0);
        let mut pace = Pace::new();
        let n = (0..60).filter(|&i| pace.take(start + every * i - Duration::from_millis(if i % 2 == 0 { 0 } else { 2 }), every)).count();
        assert_eq!(n, 60);
    }

    #[test]
    fn after_a_still_moment_it_starts_again_at_once() {
        let start = Instant::now();
        let every = Duration::from_millis(16);
        let mut pace = Pace::new();
        assert!(pace.take(start, every));
        assert!(pace.take(start + Duration::from_secs(2), every));
        assert!(!pace.take(start + Duration::from_secs(2) + Duration::from_millis(5), every));
        assert!(pace.take(start + Duration::from_secs(2) + Duration::from_millis(16), every));
    }

    #[test]
    fn nv12_is_a_picture_and_a_half() {
        assert_eq!(nv12_len(1920, 1080), 1920 * 1080 * 3 / 2);
    }
}
