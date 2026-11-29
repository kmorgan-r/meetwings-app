// Meetwings AI Speech Detection, and capture system audio (speaker output) as a stream of f32 samples.
use super::clip;
use crate::meeting_detect::log_line;
use crate::speaker::SpeakerInput;
use anyhow::Result;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, Listener, Manager};
use tauri_plugin_shell::ShellExt;
use tracing::{error, warn};

// VAD Configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VadConfig {
    pub enabled: bool,
    pub hop_size: usize,
    pub sensitivity_rms: f32,
    pub peak_threshold: f32,
    pub silence_chunks: usize,
    pub min_speech_chunks: usize,
    pub pre_speech_chunks: usize,
    pub noise_gate_threshold: f32,
    pub max_recording_duration_secs: u64,
}

impl Default for VadConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            hop_size: 1024,
            sensitivity_rms: 0.012, // Much less sensitive - only real speech
            peak_threshold: 0.035,  // Higher threshold - filters clicks/noise
            silence_chunks: 45,     // ~1.0s of silence before stopping
            min_speech_chunks: 7,   // ~0.16s - captures short answers
            pre_speech_chunks: 12,  // ~0.27s - enough to catch word start
            noise_gate_threshold: 0.003, // Stronger noise filtering
            max_recording_duration_secs: 180, // 3 minutes default
        }
    }
}

/// `on_clip` receives each speech clip as raw WAV bytes (an ArrayBuffer in
/// the webview); see `send_clip`.
#[tauri::command]
pub async fn start_system_audio_capture(
    app: AppHandle,
    vad_config: Option<VadConfig>,
    device_id: Option<String>,
    on_clip: Channel,
) -> Result<(), String> {
    let state = app.state::<crate::AudioState>();

    // Check if already capturing (atomic check)
    {
        let guard = state
            .stream_task
            .lock()
            .map_err(|e| format!("Failed to acquire lock: {}", e))?;

        if guard.is_some() {
            warn!("Capture already running");
            log_line(&app, "capture start refused: already running");
            return Err("Capture already running".to_string());
        }
    }

    // Update VAD config if provided
    if let Some(config) = vad_config {
        let mut vad_cfg = state
            .vad_config
            .lock()
            .map_err(|e| format!("Failed to acquire VAD config lock: {}", e))?;
        *vad_cfg = config;
    }

    let input = SpeakerInput::new_with_device(device_id).map_err(|e| {
        error!("Failed to create speaker input: {}", e);
        format!("Failed to access system audio: {}", e)
    })?;

    let stream = input.stream();
    let sr = stream.sample_rate();

    // Validate sample rate
    if !(8000..=96000).contains(&sr) {
        error!("Invalid sample rate: {}", sr);
        return Err(format!(
            "Invalid sample rate: {}. Expected 8000-96000 Hz",
            sr
        ));
    }

    let app_clone = app.clone();
    let vad_config = state
        .vad_config
        .lock()
        .map_err(|e| format!("Failed to read VAD config: {}", e))?
        .clone();

    // A permission prime's tap must not count toward this capture's first stats line.
    let _ = crate::speaker::take_io_stats();
    log_line(
        &app,
        &format!("capture start sr={sr} vad={}", vad_config.enabled),
    );

    // is_capturing and stream_task change together under the stream_task
    // lock, here and in stop: a stop still waiting on an older task must see
    // both or neither, or it clears the flag of this live capture.
    let mut task_slot = state
        .stream_task
        .lock()
        .map_err(|e| format!("Failed to store task: {}", e))?;

    // Mark as capturing BEFORE spawning task
    *state
        .is_capturing
        .lock()
        .map_err(|e| format!("Failed to set capturing state: {}", e))? = true;

    // Emit capture started event
    let _ = app_clone.emit("capture-started", sr);

    let task = tokio::spawn(async move {
        if vad_config.enabled {
            run_vad_capture(app_clone.clone(), stream, sr, vad_config, on_clip).await;
        } else {
            run_continuous_capture(app_clone.clone(), stream, sr, vad_config, on_clip).await;
        }
        // Reached only when the stream ended on its own (VAD) or a continuous
        // recording finished; a stop aborts the task before this line.
        log_line(&app_clone, "capture task ended");

        let state = app_clone.state::<crate::AudioState>();
        {
            if let Ok(mut guard) = state.stream_task.lock() {
                *guard = None;
            };
        }
    });

    *task_slot = Some(task);

    Ok(())
}

// VAD-enabled capture - OPTIMIZED for real-time speech detection
async fn run_vad_capture(
    app: AppHandle,
    stream: impl StreamExt<Item = f32> + Unpin,
    sr: u32,
    config: VadConfig,
    on_clip: Channel,
) {
    let mut stream = stream;
    let mut buffer: VecDeque<f32> = VecDeque::new();
    let pre_speech_cap = config.pre_speech_chunks * config.hop_size;
    let mut pre_speech: VecDeque<f32> = VecDeque::with_capacity(pre_speech_cap);
    // One hop of samples, reused for every hop.
    let mut mono: Vec<f32> = Vec::with_capacity(config.hop_size);
    // Keeps its capacity across clips, so after the first long clip the
    // following ones are collected without reallocating.
    let mut speech_buffer = Vec::new();
    let mut in_speech = false;
    let mut silence_chunks = 0;
    let mut speech_chunks = 0;
    let max_samples = sr as usize * 30; // 30s safety cap per utterance
    let mut stats = CaptureStats::new();

    while let Some(sample) = stream.next().await {
        buffer.push_back(sample);

        // Process in fixed chunks for VAD analysis
        while buffer.len() >= config.hop_size {
            mono.clear();
            mono.extend(buffer.drain(..config.hop_size));
            stats.add(&app, sr, mono.len());

            // Apply noise gate BEFORE VAD (critical for accuracy)
            clip::noise_gate_in_place(&mut mono, config.noise_gate_threshold);

            let (rms, peak) = calculate_audio_metrics(&mono);
            let is_speech = rms > config.sensitivity_rms || peak > config.peak_threshold;

            if is_speech {
                if !in_speech {
                    // Speech START detected
                    in_speech = true;
                    speech_chunks = 0;

                    // Include pre-speech buffer for natural sound
                    speech_buffer.extend(pre_speech.drain(..));

                    let _ = app.emit("speech-start", ());
                }

                speech_chunks += 1;
                speech_buffer.extend_from_slice(&mono);
                silence_chunks = 0; // Reset silence counter on any speech

                // Safety cap: force emit if exceeds 30s
                if speech_buffer.len() > max_samples {
                    clip::normalize_in_place(&mut speech_buffer, 0.1);
                    if let Err(e) = deliver_clip(&app, &on_clip, sr, &speech_buffer) {
                        error!("Failed to send speech clip: {}", e);
                    }
                    speech_buffer.clear();
                    in_speech = false;
                    speech_chunks = 0;
                }
            } else {
                // Silence detected
                if in_speech {
                    silence_chunks += 1;

                    // Continue collecting during silence (important for natural speech)
                    speech_buffer.extend_from_slice(&mono);

                    // Check if silence duration exceeds threshold
                    if silence_chunks >= config.silence_chunks {
                        // Verify minimum speech duration
                        if speech_chunks >= config.min_speech_chunks && !speech_buffer.is_empty() {
                            // Trim trailing silence (keep ~0.15s for natural ending)
                            let silence_duration_samples = silence_chunks * config.hop_size;
                            let keep_silence_samples = (sr as usize) * 15 / 100; // 0.15s
                            let trim_amount =
                                silence_duration_samples.saturating_sub(keep_silence_samples);

                            if speech_buffer.len() > trim_amount {
                                speech_buffer.truncate(speech_buffer.len() - trim_amount);
                            }

                            // Send the complete speech segment
                            clip::normalize_in_place(&mut speech_buffer, 0.1);
                            if let Err(e) = deliver_clip(&app, &on_clip, sr, &speech_buffer) {
                                error!("Failed to send speech clip: {}", e);
                                let _ = app.emit("audio-encoding-error", "Failed to encode speech");
                            }
                        } else {
                            let _ = app.emit(
                                "speech-discarded",
                                "Audio too short (likely background noise)",
                            );
                        }

                        // Reset for next speech detection
                        speech_buffer.clear();
                        in_speech = false;
                        silence_chunks = 0;
                        speech_chunks = 0;
                    }
                } else {
                    // Not in speech yet - maintain rolling pre-speech buffer
                    clip::push_recent(&mut pre_speech, &mono, pre_speech_cap);
                }
            }
        }
    }
}

// Continuous capture (VAD disabled)
async fn run_continuous_capture(
    app: AppHandle,
    stream: impl StreamExt<Item = f32> + Unpin,
    sr: u32,
    config: VadConfig,
    on_clip: Channel,
) {
    let mut stream = stream;
    let max_samples = (sr as u64 * config.max_recording_duration_secs) as usize;

    // Pre-allocate buffer to prevent reallocations
    let mut audio_buffer = Vec::with_capacity(max_samples);
    let mut stats = CaptureStats::new();
    let start_time = Instant::now();
    let max_duration = Duration::from_secs(config.max_recording_duration_secs);

    // Atomic flag for manual stop
    let stop_flag = Arc::new(AtomicBool::new(false));
    let stop_flag_for_listener = stop_flag.clone();

    // Listen for manual stop event
    let stop_listener = app.listen("manual-stop-continuous", move |_| {
        stop_flag_for_listener.store(true, Ordering::Release);
    });

    // Emit recording started
    let _ = app.emit(
        "continuous-recording-start",
        config.max_recording_duration_secs,
    );

    // Accumulate audio - check stop flag on EVERY sample for immediate response
    loop {
        // Check stop flag FIRST on every iteration for immediate stopping
        if stop_flag.load(Ordering::Acquire) {
            break;
        }

        tokio::select! {
            sample_opt = stream.next() => {
                match sample_opt {
                    Some(sample) => {
                        if stop_flag.load(Ordering::Acquire) {
                            break;
                        }

                        audio_buffer.push(sample);
                        if audio_buffer.len() % 1024 == 0 {
                            stats.add(&app, sr, 1024);
                        }

                        let elapsed = start_time.elapsed();

                        // Emit progress every second
                        if audio_buffer.len() % (sr as usize) == 0 {
                            let _ = app.emit("recording-progress", elapsed.as_secs());
                        }

                        // Check size limit (safety)
                        if audio_buffer.len() >= max_samples {
                            break;
                        }

                        // Check time limit
                        if elapsed >= max_duration {
                            break;
                        }
                    },
                    None => {
                        warn!("Audio stream ended unexpectedly");
                        break;
                    }
                }
            }
            _ = tokio::time::sleep(tokio::time::Duration::from_millis(10)) => {
            }
        }
    }

    // Clean up event listener (CRITICAL)
    app.unlisten(stop_listener);

    // Process and send audio
    if !audio_buffer.is_empty() {
        // Apply noise gate
        clip::noise_gate_in_place(&mut audio_buffer, config.noise_gate_threshold);
        clip::normalize_in_place(&mut audio_buffer, 0.1);

        if let Err(e) = deliver_clip(&app, &on_clip, sr, &audio_buffer) {
            error!("Failed to encode continuous audio: {}", e);
            let _ = app.emit("audio-encoding-error", e);
        }
    } else {
        warn!("No audio captured in continuous mode");
        let _ = app.emit("audio-encoding-error", "No audio recorded");
    }

    let _ = app.emit("continuous-recording-stopped", ());
}

// Calculate RMS and peak (optimized)
fn calculate_audio_metrics(chunk: &[f32]) -> (f32, f32) {
    let mut sumsq = 0.0f32;
    let mut peak = 0.0f32;

    for &v in chunk {
        let a = v.abs();
        peak = peak.max(a);
        sumsq += v * v;
    }

    let rms = (sumsq / chunk.len() as f32).sqrt();
    (rms, peak)
}

/// Sends one speech clip to the webview that started capture, as raw WAV
/// bytes on its channel; returns the size sent (#114).
///
/// Clips used to go out as base64 in a `speech-detected` event. The base64
/// string, the event's JSON copy of it, and the script Tauri wraps around that
/// JSON for each listening webview each held the whole clip again in this
/// process, and the script was copied once more on its way into WebKit. On a
/// channel, bytes of 1 KiB or more are handed to the webview as the body of an
/// IPC response and arrive there as an ArrayBuffer, with no text encoding.
fn send_clip(on_clip: &Channel, sr: u32, samples: &[f32]) -> Result<usize, String> {
    let wav = clip::speech_wav(sr, samples)?;
    let bytes = wav.len();
    on_clip
        .send(InvokeResponseBody::Raw(wav))
        .map_err(|e| e.to_string())?;
    Ok(bytes)
}

/// `send_clip`, logged to detection.log so a lag report shows how much audio
/// crossed into the webview.
fn deliver_clip(
    app: &AppHandle,
    on_clip: &Channel,
    sr: u32,
    samples: &[f32],
) -> Result<(), String> {
    let bytes = send_clip(on_clip, sr, samples)?;
    log_line(
        app,
        &format!(
            "capture clip secs={:.1} wav_bytes={bytes}",
            samples.len() as f32 / sr as f32
        ),
    );
    Ok(())
}

/// One `capture stats` line into detection.log every 10 s (#114): samples the
/// consumer received against what the rate promises, plus the macOS IO
/// thread's counters. A deficit, drops or a long callback gap mean capture is
/// starving; normal numbers point the lag elsewhere.
struct CaptureStats {
    since: Instant,
    samples: u64,
}

impl CaptureStats {
    fn new() -> Self {
        Self {
            since: Instant::now(),
            samples: 0,
        }
    }

    fn add(&mut self, app: &AppHandle, sr: u32, n: usize) {
        self.samples += n as u64;
        let secs = self.since.elapsed().as_secs_f64();
        if secs >= 10.0 {
            let io = crate::speaker::take_io_stats().unwrap_or_default();
            log_line(
                app,
                &format!(
                    "capture stats secs={secs:.1} samples={} expected={} {io}",
                    self.samples,
                    (sr as f64 * secs) as u64
                ),
            );
            *self = Self::new();
        }
    }
}

#[tauri::command]
pub async fn stop_system_audio_capture(app: AppHandle) -> Result<(), String> {
    let state = app.state::<crate::AudioState>();

    // The guard is a temporary of this statement, so it is not held across
    // the await below (that would make the future !Send).
    let task = state
        .stream_task
        .lock()
        .map_err(|e| format!("Failed to acquire task lock: {}", e))?
        .take();

    let had_task = task.is_some();
    if let Some(task) = task {
        task.abort();
        // Resolves once the task's future, and the stream it owns, has been
        // dropped (on macOS the tap and aggregate device are gone), instead
        // of a fixed 500 ms of sleeps (#114). Bounded by that same 500 ms:
        // on Windows the stream's Drop joins a capture thread that can sit in
        // a 3 s WASAPI wait while nothing plays, and auto-stop fires in
        // silence.
        let _ = tokio::time::timeout(Duration::from_millis(500), task).await;
    }

    // A start that ran while we waited owns the flag and the next stop now.
    // Checked and cleared under the stream_task lock, which start holds while
    // it sets the flag and stores its task.
    {
        let task_slot = state
            .stream_task
            .lock()
            .map_err(|e| format!("Failed to acquire task lock: {}", e))?;
        if task_slot.is_some() {
            log_line(&app, "capture stop superseded by a newer start");
            return Ok(());
        }
        *state
            .is_capturing
            .lock()
            .map_err(|e| format!("Failed to update capturing state: {}", e))? = false;
    }

    log_line(&app, &format!("capture stop had_task={had_task}"));
    let _ = app.emit("capture-stopped", ());
    Ok(())
}

/// Manual stop for continuous recording
#[tauri::command]
pub async fn manual_stop_continuous(app: AppHandle) -> Result<(), String> {
    let _ = app.emit("manual-stop-continuous", ());

    tokio::time::sleep(tokio::time::Duration::from_millis(20)).await;

    Ok(())
}

#[tauri::command]
pub fn check_system_audio_access(_app: AppHandle) -> Result<bool, String> {
    match SpeakerInput::new() {
        Ok(_) => Ok(true),
        Err(e) => {
            error!("System audio access check failed: {}", e);
            Ok(false)
        }
    }
}

#[tauri::command]
pub async fn request_system_audio_access(app: AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        app.shell()
            .command("open")
            .args(["x-apple.systempreferences:com.apple.preference.security?Privacy_AudioCapture"])
            .spawn()
            .map_err(|e| {
                error!("Failed to open system preferences: {}", e);
                e.to_string()
            })?;
    }
    #[cfg(target_os = "windows")]
    {
        app.shell()
            .command("ms-settings:sound")
            .spawn()
            .map_err(|e| {
                error!("Failed to open sound settings: {}", e);
                e.to_string()
            })?;
    }
    #[cfg(target_os = "linux")]
    {
        let commands = ["pavucontrol", "gnome-control-center sound"];
        let mut opened = false;

        for cmd in &commands {
            if app.shell().command(cmd).spawn().is_ok() {
                opened = true;
                break;
            }
        }

        if !opened {
            warn!("Failed to open audio settings on Linux");
        }
    }

    Ok(())
}

// Starts the system-audio tap for 300 ms so macOS raises its permission prompt.
// Known limit: returns after 300 ms whatever the user answers, so a first-time
// "Don't Allow" surfaces only when the first recording's capture fails.
#[tauri::command]
pub async fn prime_system_audio_access() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let joined = tauri::async_runtime::spawn_blocking(|| {
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let s = SpeakerInput::new()?.stream();
                std::thread::sleep(Duration::from_millis(300));
                drop(s);
                anyhow::Ok(())
            }))
        })
        .await;
        let outcome = match joined {
            Ok(Ok(Ok(()))) => Ok(()),
            Ok(Ok(Err(e))) => Err(format!("{e:#}")),
            Ok(Err(_)) => Err("system audio capture failed to start".to_string()),
            Err(e) => Err(e.to_string()),
        };
        if let Err(msg) = &outcome {
            error!("Priming system audio access failed: {}", msg);
        }
        outcome
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(())
    }
}

#[tauri::command]
pub async fn open_microphone_settings(app: AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        app.shell()
            .command("open")
            .args(["x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"])
            .spawn()
            .map_err(|e| {
                error!("Failed to open microphone settings: {}", e);
                e.to_string()
            })?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Ok(())
    }
}

// VAD Configuration Management
#[tauri::command]
pub async fn get_vad_config(app: AppHandle) -> Result<VadConfig, String> {
    let state = app.state::<crate::AudioState>();
    let config = state
        .vad_config
        .lock()
        .map_err(|e| format!("Failed to get VAD config: {}", e))?
        .clone();
    Ok(config)
}

#[tauri::command]
pub async fn update_vad_config(app: AppHandle, config: VadConfig) -> Result<(), String> {
    // Validate config
    if config.sensitivity_rms < 0.0 || config.sensitivity_rms > 1.0 {
        return Err("Invalid sensitivity_rms: must be 0.0-1.0".to_string());
    }
    if config.max_recording_duration_secs > 3600 {
        return Err("Invalid max_recording_duration_secs: must be <= 3600 (1 hour)".to_string());
    }

    let state = app.state::<crate::AudioState>();
    *state
        .vad_config
        .lock()
        .map_err(|e| format!("Failed to update VAD config: {}", e))? = config;

    Ok(())
}

#[tauri::command]
pub async fn get_capture_status(app: AppHandle) -> Result<bool, String> {
    let state = app.state::<crate::AudioState>();
    let is_capturing = *state
        .is_capturing
        .lock()
        .map_err(|e| format!("Failed to get capture status: {}", e))?;
    Ok(is_capturing)
}

#[tauri::command]
pub fn get_audio_sample_rate(_app: AppHandle) -> Result<u32, String> {
    let input = SpeakerInput::new().map_err(|e| {
        error!("Failed to create speaker input: {}", e);
        format!("Failed to access system audio: {}", e)
    })?;

    let stream = input.stream();
    let sr = stream.sample_rate();

    Ok(sr)
}

#[cfg(test)]
mod tests {
    use super::send_clip;
    use std::sync::{Arc, Mutex};
    use tauri::ipc::{Channel, InvokeResponseBody};

    fn recording_channel() -> (Channel, Arc<Mutex<Vec<InvokeResponseBody>>>) {
        let sent = Arc::new(Mutex::new(Vec::new()));
        let sink = sent.clone();
        let channel = Channel::new(move |body| {
            sink.lock().unwrap().push(body);
            Ok(())
        });
        (channel, sent)
    }

    #[test]
    fn clips_reach_the_webview_as_raw_wav_bytes() {
        let (channel, sent) = recording_channel();

        let bytes = send_clip(&channel, 48_000, &[0.25; 48_000]).unwrap();

        let sent = sent.lock().unwrap();
        assert_eq!(sent.len(), 1);
        match &sent[0] {
            InvokeResponseBody::Raw(wav) => {
                assert_eq!(&wav[..4], b"RIFF");
                assert_eq!(&wav[8..12], b"WAVE");
                // One second at 48 kHz leaves as one second at 16 kHz.
                assert_eq!(wav.len(), 44 + 2 * 16_000);
                assert_eq!(bytes, wav.len());
            }
            other => panic!("clip sent as {other:?}, not raw bytes"),
        }
    }

    #[test]
    fn a_clip_that_cannot_be_encoded_is_not_sent() {
        let (channel, sent) = recording_channel();
        assert!(send_clip(&channel, 48_000, &[]).is_err());
        assert!(sent.lock().unwrap().is_empty());
    }
}
