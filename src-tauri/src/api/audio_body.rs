//! The audio a `transcribe_audio` call carries from the webview.

use base64::{engine::general_purpose, Engine as _};
use std::borrow::Cow;
use tauri::ipc::InvokeBody;

/// The WAV bytes of a `transcribe_audio` call.
///
/// The webview sends them as the raw request body (#114). As base64 in a JSON
/// field, a 30 s clip reached this process as 1.3 MB of request text, a JSON
/// value holding it, a copy of that for the argument, then the decoded bytes.
/// A raw body is the bytes themselves, borrowed here without a copy. The JSON
/// form, `{ audioBase64 }`, is still accepted.
pub(super) fn audio_from_body(body: &InvokeBody) -> Result<Cow<'_, [u8]>, String> {
    match body {
        InvokeBody::Raw(bytes) => Ok(Cow::Borrowed(bytes)),
        InvokeBody::Json(json) => {
            let audio_base64 = json
                .get("audioBase64")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing audio data".to_string())?;
            decode_audio_base64(audio_base64).map(Cow::Owned)
        }
    }
}

fn decode_audio_base64(audio_base64: &str) -> Result<Vec<u8>, String> {
    let trimmed = audio_base64.trim();
    let base64_str = if let Some(idx) = trimmed.find(',') {
        &trimmed[idx + 1..]
    } else {
        trimmed
    };

    general_purpose::STANDARD
        .decode(base64_str)
        .map_err(|e| format!("Failed to decode audio data: {}", e))
}

#[cfg(test)]
mod tests {
    use super::audio_from_body;
    use serde_json::json;
    use std::borrow::Cow;
    use tauri::ipc::InvokeBody;

    #[test]
    fn a_raw_body_is_the_audio_itself_with_no_copy() {
        let body = InvokeBody::Raw(b"RIFF\x24\0\0\0WAVE".to_vec());
        let audio = audio_from_body(&body).unwrap();
        assert!(matches!(audio, Cow::Borrowed(_)));
        assert_eq!(&*audio, b"RIFF\x24\0\0\0WAVE");
    }

    #[test]
    fn the_old_base64_json_body_still_works() {
        let plain = InvokeBody::Json(json!({ "audioBase64": "UklGRg==" }));
        assert_eq!(&*audio_from_body(&plain).unwrap(), b"RIFF");
        let data_url = InvokeBody::Json(json!({ "audioBase64": "data:audio/wav;base64,UklGRg==" }));
        assert_eq!(&*audio_from_body(&data_url).unwrap(), b"RIFF");
    }

    #[test]
    fn a_json_body_without_audio_is_an_error() {
        assert!(audio_from_body(&InvokeBody::Json(json!({}))).is_err());
        assert!(audio_from_body(&InvokeBody::Json(json!({ "audioBase64": "%%%" }))).is_err());
    }
}
