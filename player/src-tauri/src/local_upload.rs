//! Upload one selected local file through the server's authenticated `uploadHardlyImport` route.
//! The account binding owns the destination and credentials; this module never accepts a URL.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::subsonic::{self, Failure};
use crate::subsonic_url::{self as address, Bound};

pub(crate) const MAX_IMPORT_BYTES: usize = 20 * 1024 * 1024;
const RESPONSE_CAP: usize = 1024 * 1024;

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub imported: usize,
    pub skipped: usize,
    pub failed: usize,
    pub files: Vec<String>,
    pub errors: Vec<String>,
    #[serde(alias = "track_ids", deserialize_with = "import_ids")]
    pub track_ids: Vec<String>,
    #[serde(alias = "playlist_ids", deserialize_with = "import_ids")]
    pub playlist_ids: Vec<String>,
}

// Older servers returned the SQLite integers directly. The page, like the
// rest of the Subsonic client, always deals in opaque strings.
fn import_ids<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Vec<String>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Id {
        Text(String),
        Number(u64),
    }
    Ok(Vec::<Id>::deserialize(input)?
        .into_iter()
        .map(|id| match id {
            Id::Text(value) => value,
            Id::Number(value) => value.to_string(),
        })
        .collect())
}

#[derive(Serialize)]
struct UploadBody<'a> {
    name: &'a str,
    data: String,
}

fn basename(name: &str) -> &str {
    name.rsplit(['/', '\\']).next().unwrap_or(name)
}

fn validate<'a>(name: &'a str, bytes: &[u8]) -> Result<&'a str, Failure> {
    let name = basename(name);
    let suffix = std::path::Path::new(name)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let dotted = format!(".{suffix}");
    if !crate::local_library::AUDIO_EXTS.contains(&dotted.as_str()) {
        return Err(Failure::config("imports take one audio file at a time (aiff, aac, aif, alac, flac, m4a, mp3, ogg, opus, wav, webm, wma) up to 20 MB — not folders, zips or multiple files"));
    }
    if bytes.is_empty() {
        return Err(Failure::config("that file is empty"));
    }
    if bytes.len() > MAX_IMPORT_BYTES {
        return Err(Failure::config(format!(
            "that file is {:.1} MB; imports are limited to 20 MB",
            bytes.len() as f64 / (1024.0 * 1024.0)
        )));
    }
    Ok(name)
}

/// Send the exact original bytes as JSON. Kept separate from account lookup and file access so
/// the request contract can be exercised against a disposable local HTTP stub.
pub(crate) async fn upload_bytes(
    bound: &Bound,
    secret: &str,
    name: &str,
    bytes: &[u8],
) -> Result<ImportResult, Failure> {
    let name = validate(name, bytes)?;
    let url = address::request_url(bound, secret, &address::salt(), "uploadHardlyImport", &[]);
    let body = UploadBody {
        name,
        data: base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes),
    };
    let encoded = serde_json::to_vec(&body)
        .map_err(|_| Failure::config("That file could not be prepared for upload"))?;
    let response = subsonic::client()
        .post(&url)
        .header(reqwest::header::ACCEPT, "application/json")
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(encoded)
        .send()
        .await
        .map_err(|error| {
            Failure::transport(format!(
                "Could not reach {} — {}",
                bound.origin,
                subsonic::reason(&error)
            ))
        })?;
    let status = response.status();
    if !status.is_success() {
        return Err(Failure::http(
            status.as_u16(),
            format!("{} answered HTTP {}", bound.origin, status.as_u16()),
        ));
    }
    let body = response.bytes().await.map_err(|error| {
        Failure::transport(format!(
            "The upload answer was cut short — {}",
            subsonic::reason(&error)
        ))
    })?;
    if body.len() > RESPONSE_CAP {
        return Err(Failure::json("The server's upload answer was too large"));
    }
    let value: Value = serde_json::from_slice(&body)
        .map_err(|_| Failure::json(format!("{} answered, but not with JSON", bound.origin)))?;
    let envelope = value
        .get("subsonic-response")
        .ok_or_else(|| Failure::json("The server returned an invalid upload answer"))?;
    if envelope.get("status").and_then(Value::as_str) != Some("ok") {
        let message = envelope
            .get("error")
            .and_then(|error| error.get("message"))
            .and_then(Value::as_str)
            .unwrap_or("The server refused this file");
        return Err(Failure::config(message));
    }
    let result = envelope
        .get("hardlyImport")
        .ok_or_else(|| Failure::json("The server returned no import result"))?;
    serde_json::from_value(result.clone())
        .map_err(|_| Failure::json("The server returned an invalid import result"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::thread;

    fn once(response_body: &'static str) -> (String, thread::JoinHandle<(String, String, String)>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("port");
        let origin = format!("http://{}", listener.local_addr().expect("address"));
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("request");
            let mut reader = BufReader::new(stream.try_clone().expect("clone"));
            let mut first = String::new();
            reader.read_line(&mut first).expect("request line");
            let mut content_type = String::new();
            let mut length = 0usize;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line.trim().is_empty() {
                    break;
                }
                let lower = line.to_ascii_lowercase();
                if lower.starts_with("content-type:") {
                    content_type = line.trim().to_string();
                }
                if lower.starts_with("content-length:") {
                    length = line.split(':').nth(1).unwrap().trim().parse().unwrap();
                }
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).expect("body");
            let response = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", response_body.len(), response_body);
            stream.write_all(response.as_bytes()).expect("response");
            (
                first.trim().to_string(),
                content_type,
                String::from_utf8(body).expect("json"),
            )
        });
        (origin, handle)
    }

    fn result_json() -> &'static str {
        r#"{"subsonic-response":{"status":"ok","hardlyImport":{"imported":1,"skipped":0,"failed":0,"files":["Song"],"errors":[],"track_ids":["t1"],"playlist_ids":["p1"]}}}"#
    }

    fn runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime")
    }

    #[test]
    fn import_result_normalizes_numeric_ids_for_the_page() {
        let mut raw = serde_json::json!({
            "imported": 1, "skipped": 0, "failed": 0, "files": ["Song"], "errors": [],
            "track_ids": [934], "playlist_ids": [2]
        });
        let result: ImportResult = serde_json::from_value(raw.clone()).unwrap();
        let page = serde_json::to_value(result).unwrap();
        assert_eq!(page["trackIds"], serde_json::json!(["934"]));
        assert_eq!(page["playlistIds"], serde_json::json!(["2"]));
        raw["track_ids"] = serde_json::json!([false]);
        assert!(serde_json::from_value::<ImportResult>(raw).is_err());
    }

    #[test]
    fn upload_posts_original_base64_and_parses_hardly_import_result() {
        let (origin, server) = once(result_json());
        let bound = Bound::new(&origin, "device-id", "device-invite").expect("bound");
        let bytes = b"original audio bytes";
        let result = runtime()
            .block_on(upload_bytes(
                &bound,
                "device secret",
                r"folder\Song.MP3",
                bytes,
            ))
            .expect("upload");
        assert_eq!(result.imported, 1);
        assert_eq!(result.track_ids, ["t1"]);
        let (line, content_type, body) = server.join().expect("server");
        assert!(
            line.starts_with("POST /rest/uploadHardlyImport.view?"),
            "{line}"
        );
        assert!(
            line.contains("u=device-id") && line.contains("p=device%20secret"),
            "{line}"
        );
        assert!(
            content_type
                .to_ascii_lowercase()
                .starts_with("content-type: application/json"),
            "{content_type}"
        );
        let parsed: Value = serde_json::from_str(&body).expect("json body");
        assert_eq!(parsed["name"], "Song.MP3");
        assert_eq!(
            parsed["data"],
            base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes)
        );
    }

    #[test]
    fn upload_rejects_non_audio_and_oversize_before_networking() {
        let bound = Bound::new("http://127.0.0.1:1", "device-id", "device-invite").unwrap();
        let bad = runtime()
            .block_on(upload_bytes(&bound, "secret", "track.zip", b"bytes"))
            .unwrap_err();
        assert!(bad.message.contains("one audio file"));
        let large = vec![0; MAX_IMPORT_BYTES + 1];
        let bad = runtime()
            .block_on(upload_bytes(&bound, "secret", "track.mp3", &large))
            .unwrap_err();
        assert!(bad.message.contains("limited to 20 MB"));
    }

    #[test]
    fn upload_transport_failure_names_only_the_origin() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("port");
        let origin = format!("http://{}", listener.local_addr().expect("address"));
        drop(listener);
        let bound = Bound::new(&origin, "device-id", "device-invite").unwrap();
        let failure = runtime()
            .block_on(upload_bytes(&bound, "secret-pass", "track.mp3", b"bytes"))
            .unwrap_err();
        assert!(failure.message.contains(&origin), "{}", failure.message);
        assert!(
            !failure.message.contains("secret-pass"),
            "{}",
            failure.message
        );
        assert!(!failure.message.contains("u="), "{}", failure.message);
    }

    #[test]
    fn upload_surfaces_server_failure_sentence() {
        let (origin, server) = once(
            r#"{"subsonic-response":{"status":"failed","error":{"code":40,"message":"Invalid device credentials"}}}"#,
        );
        let bound = Bound::new(&origin, "device-id", "device-invite").unwrap();
        let failure = runtime()
            .block_on(upload_bytes(&bound, "secret", "track.mp3", b"bytes"))
            .unwrap_err();
        assert_eq!(failure.message, "Invalid device credentials");
        server.join().expect("server");
    }
}
