//! Turning captured speech into the WAV clip that goes to speech-to-text.
//!
//! Pure functions with no Tauri or platform code, so they can be tested on
//! their own. Each 30 s clip used to pass through four full-length temporary
//! copies here (a normalized copy at the device rate, a 16 kHz copy, a WAV
//! buffer grown by doubling, then base64), all freed again within
//! milliseconds. On an 8 GB Mac the allocator kept most of that memory (#114).

use hound::{WavSpec, WavWriter};
use std::collections::VecDeque;
use std::io::Cursor;

/// Speech-to-text needs no more than 16 kHz. The tap runs at the device rate
/// (48 kHz on most Macs), so sending that rate made every clip 3x the bytes.
pub(crate) const STT_SAMPLE_RATE: u32 = 16_000;

/// Area-average resampling down to `to` Hz: each output sample is the mean of
/// the input samples it covers, which doubles as a crude anti-alias filter.
/// Enough for speech, and it handles 44.1 kHz as well as 48 kHz. With
/// `from == to` every output sample is its input sample, unchanged.
pub(crate) fn downsample(
    samples: &[f32],
    from: u32,
    to: u32,
) -> impl ExactSizeIterator<Item = f32> + '_ {
    let ratio = from as f64 / to as f64;
    let out_len = (samples.len() as f64 / ratio) as usize;
    (0..out_len).map(move |i| {
        let start = (i as f64 * ratio) as usize;
        let end = (((i + 1) as f64 * ratio) as usize).clamp(start + 1, samples.len());
        samples[start..end].iter().sum::<f32>() / (end - start) as f32
    })
}

/// The clip as 16-bit mono WAV at no more than 16 kHz, built straight from
/// the captured samples into one exactly sized buffer: no resampled copy and
/// no growth reallocations.
pub(crate) fn speech_wav(sr: u32, samples: &[f32]) -> Result<Vec<u8>, String> {
    let rate = sr.min(STT_SAMPLE_RATE);
    if !(8000..=96000).contains(&rate) {
        return Err(format!(
            "Invalid sample rate: {}. Expected 8000-96000 Hz",
            rate
        ));
    }
    let resampled = downsample(samples, sr, rate);
    let n = resampled.len();
    if n == 0 {
        return Err("Empty audio buffer".to_string());
    }

    // hound writes the canonical 44-byte header for 16-bit mono PCM.
    let mut cursor = Cursor::new(Vec::with_capacity(44 + 2 * n));
    let spec = WavSpec {
        channels: 1,
        sample_rate: rate,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut writer = WavWriter::new(&mut cursor, spec).map_err(|e| e.to_string())?;
    for s in resampled {
        let clamped = s.clamp(-1.0, 1.0);
        writer
            .write_sample((clamped * i16::MAX as f32) as i16)
            .map_err(|e| e.to_string())?;
    }
    writer.finalize().map_err(|e| e.to_string())?;
    Ok(cursor.into_inner())
}

/// Scales the clip to `target_rms`, at most 10x, soft-clipping anything that
/// would pass full scale. In place: the caller's buffer is discarded right
/// after, so a normalized copy was a full-length allocation for nothing.
pub(crate) fn normalize_in_place(samples: &mut [f32], target_rms: f32) {
    if samples.is_empty() {
        return;
    }
    let sum_squares: f32 = samples.iter().map(|&s| s * s).sum();
    let current_rms = (sum_squares / samples.len() as f32).sqrt();
    if current_rms < 0.001 {
        return;
    }
    let gain = (target_rms / current_rms).min(10.0);
    for s in samples {
        let amplified = *s * gain;
        *s = if amplified.abs() > 1.0 {
            amplified.signum() * (1.0 - (-amplified.abs()).exp())
        } else {
            amplified
        };
    }
}

/// Soft-knee noise gate: samples below `threshold` are attenuated, the rest
/// pass unchanged. In place, for the same reason as `normalize_in_place`.
pub(crate) fn noise_gate_in_place(samples: &mut [f32], threshold: f32) {
    const KNEE_RATIO: f32 = 3.0; // Compression ratio for soft knee
    for s in samples {
        let abs = s.abs();
        if abs < threshold {
            *s *= (abs / threshold).powf(1.0 / KNEE_RATIO);
        }
    }
}

/// Appends `new` to `buf` and keeps only the newest `cap` samples. Drops the
/// oldest before appending, so a buffer created with room for `cap` never
/// grows: the previous extend-then-trim-then-shrink reallocated twice per
/// 1024-sample hop whenever nobody was speaking.
pub(crate) fn push_recent(buf: &mut VecDeque<f32>, new: &[f32], cap: usize) {
    let new = &new[new.len().saturating_sub(cap)..];
    let overflow = (buf.len() + new.len()).saturating_sub(cap);
    buf.drain(..overflow);
    buf.extend(new.iter().copied());
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Deterministic test signal: speech-like level with some samples past
    /// full scale, so clamping and soft clipping are exercised too.
    fn signal(len: usize) -> Vec<f32> {
        let mut x: u32 = 0x1234_5678;
        (0..len)
            .map(|i| {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                let noise = (x as f32 / u32::MAX as f32) * 2.0 - 1.0;
                let tone = (i as f32 * 0.05).sin();
                (tone * 0.6 + noise * 0.6) * if i % 997 == 0 { 3.0 } else { 1.0 }
            })
            .collect()
    }

    // The code this module replaced, kept as the reference the new code must
    // match sample for sample and byte for byte.
    mod before {
        use super::*;

        pub fn downsample(samples: &[f32], from: u32, to: u32) -> Vec<f32> {
            let ratio = from as f64 / to as f64;
            let out_len = (samples.len() as f64 / ratio) as usize;
            (0..out_len)
                .map(|i| {
                    let start = (i as f64 * ratio) as usize;
                    let end = (((i + 1) as f64 * ratio) as usize).clamp(start + 1, samples.len());
                    samples[start..end].iter().sum::<f32>() / (end - start) as f32
                })
                .collect()
        }

        pub fn samples_to_wav(sample_rate: u32, mono_f32: &[f32]) -> Result<Vec<u8>, String> {
            if !(8000..=96000).contains(&sample_rate) {
                return Err(format!("Invalid sample rate: {sample_rate}"));
            }
            if mono_f32.is_empty() {
                return Err("Empty audio buffer".to_string());
            }
            let mut cursor = Cursor::new(Vec::new());
            let spec = WavSpec {
                channels: 1,
                sample_rate,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            };
            let mut writer = WavWriter::new(&mut cursor, spec).map_err(|e| e.to_string())?;
            for &s in mono_f32 {
                let clamped = s.clamp(-1.0, 1.0);
                writer
                    .write_sample((clamped * i16::MAX as f32) as i16)
                    .map_err(|e| e.to_string())?;
            }
            writer.finalize().map_err(|e| e.to_string())?;
            Ok(cursor.into_inner())
        }

        pub fn speech_wav(sr: u32, samples: &[f32]) -> Result<Vec<u8>, String> {
            if sr > STT_SAMPLE_RATE {
                samples_to_wav(STT_SAMPLE_RATE, &downsample(samples, sr, STT_SAMPLE_RATE))
            } else {
                samples_to_wav(sr, samples)
            }
        }

        pub fn normalize_audio_level(samples: &[f32], target_rms: f32) -> Vec<f32> {
            if samples.is_empty() {
                return Vec::new();
            }
            let sum_squares: f32 = samples.iter().map(|&s| s * s).sum();
            let current_rms = (sum_squares / samples.len() as f32).sqrt();
            if current_rms < 0.001 {
                return samples.to_vec();
            }
            let gain = (target_rms / current_rms).min(10.0);
            samples
                .iter()
                .map(|&s| {
                    let amplified = s * gain;
                    if amplified.abs() > 1.0 {
                        amplified.signum() * (1.0 - (-amplified.abs()).exp())
                    } else {
                        amplified
                    }
                })
                .collect()
        }

        pub fn apply_noise_gate(samples: &[f32], threshold: f32) -> Vec<f32> {
            const KNEE_RATIO: f32 = 3.0;
            samples
                .iter()
                .map(|&s| {
                    let abs = s.abs();
                    if abs < threshold {
                        s * (abs / threshold).powf(1.0 / KNEE_RATIO)
                    } else {
                        s
                    }
                })
                .collect()
        }
    }

    #[test]
    fn downsample_keeps_duration_and_level() {
        let collect = |s: &[f32], from, to| downsample(s, from, to).collect::<Vec<_>>();
        // One second at 48 kHz and 44.1 kHz both become one second at 16 kHz.
        assert_eq!(collect(&[0.5; 48_000], 48_000, 16_000).len(), 16_000);
        assert_eq!(collect(&[0.5; 44_100], 44_100, 16_000).len(), 16_000);
        // A constant signal keeps its level (no gain from the averaging).
        assert!(collect(&[0.5; 44_100], 44_100, 16_000)
            .iter()
            .all(|&s| (s - 0.5).abs() < 1e-6));
        // 48 kHz -> 16 kHz averages each run of three.
        let out = collect(&[0.0, 0.3, 0.6, 1.0, 1.0, 1.0], 48_000, 16_000);
        assert_eq!(out.len(), 2);
        assert!((out[0] - 0.3).abs() < 1e-6 && (out[1] - 1.0).abs() < 1e-6);
        assert!(collect(&[], 48_000, 16_000).is_empty());
        // The same rate in and out passes every sample through untouched.
        let s = signal(1000);
        assert_eq!(collect(&s, 16_000, 16_000), s);
    }

    #[test]
    fn speech_wav_is_byte_identical_to_the_old_pipeline() {
        // 30 s at 48 kHz is the clip the 30 s safety cap produces.
        for (sr, secs) in [(48_000, 30.0), (44_100, 2.5), (16_000, 1.0), (8_000, 1.0)] {
            let s = signal((sr as f64 * secs) as usize + 7);
            let new = speech_wav(sr, &s).unwrap();
            let old = before::speech_wav(sr, &s).unwrap();
            assert_eq!(new.len(), old.len(), "length at {sr} Hz");
            assert!(new == old, "bytes differ at {sr} Hz");
        }
    }

    #[test]
    fn speech_wav_allocates_exactly_what_it_returns() {
        // 30 s at 48 kHz: 44-byte header plus 480,000 16-bit samples. The old
        // writer grew a Vec by doubling and returned 1 MiB of capacity.
        let wav = speech_wav(48_000, &signal(48_000 * 30)).unwrap();
        assert_eq!(wav.len(), 44 + 2 * 480_000);
        assert_eq!(wav.capacity(), wav.len());
    }

    #[test]
    fn speech_wav_rejects_what_the_old_encoder_rejected() {
        assert!(speech_wav(48_000, &[]).is_err());
        // Too short to yield one 16 kHz sample: nothing to send.
        assert!(speech_wav(48_000, &[0.1, 0.2]).is_err());
        assert!(speech_wav(4_000, &signal(4_000)).is_err());
        // Above 96 kHz still works: the clip leaves at 16 kHz.
        assert!(speech_wav(192_000, &signal(192_000)).is_ok());
    }

    #[test]
    fn normalize_in_place_matches_the_copying_version() {
        let cases = [
            Vec::new(),
            vec![0.0005; 100], // too quiet to boost: left as is
            signal(10_000),    // gain below 1
            signal(10_000) // quiet speech: boosted, capped at 10x
                .into_iter()
                .map(|s| s * 0.02)
                .collect(),
            signal(10_000) // loud: soft clipping kicks in
                .into_iter()
                .map(|s| s * 0.05)
                .chain([0.9, -0.95])
                .collect::<Vec<_>>(),
        ];
        for case in cases {
            let mut buf = case.clone();
            normalize_in_place(&mut buf, 0.1);
            assert_eq!(buf, before::normalize_audio_level(&case, 0.1));
        }
    }

    #[test]
    fn noise_gate_in_place_matches_the_copying_version() {
        let s = signal(5_000)
            .into_iter()
            .map(|v| v * 0.01)
            .collect::<Vec<_>>();
        let mut buf = s.clone();
        noise_gate_in_place(&mut buf, 0.003);
        assert_eq!(buf, before::apply_noise_gate(&s, 0.003));
    }

    #[test]
    fn push_recent_keeps_the_newest_samples_without_growing() {
        let cap = 12 * 1024;
        let mut buf = VecDeque::with_capacity(cap);
        let start_capacity = buf.capacity();
        let mut all = Vec::new();
        for hop in 0..40 {
            let chunk: Vec<f32> = (0..1024).map(|i| (hop * 1024 + i) as f32).collect();
            all.extend_from_slice(&chunk);
            push_recent(&mut buf, &chunk, cap);
            let keep = all.len().min(cap);
            assert!(buf
                .iter()
                .copied()
                .eq(all[all.len() - keep..].iter().copied()));
            assert_eq!(buf.capacity(), start_capacity, "grew at hop {hop}");
        }
    }

    #[test]
    fn push_recent_handles_chunks_longer_than_cap_and_zero_cap() {
        let mut buf = VecDeque::with_capacity(4);
        push_recent(&mut buf, &[1.0, 2.0, 3.0, 4.0, 5.0, 6.0], 4);
        assert!(buf.iter().copied().eq([3.0, 4.0, 5.0, 6.0]));

        let mut none = VecDeque::new();
        push_recent(&mut none, &[1.0, 2.0], 0);
        assert!(none.is_empty());
    }
}
