use super::*;
use std::{io::Read, net::TcpListener};

fn song() -> Entry {
    Entry {
        id: "song/42".into(),
        title: "Downloaded fixture".into(),
        artist: "Artist".into(),
        album: "Album".into(),
        duration: Some(1.0),
        bytes: 0,
        path: String::new(),
        file: String::new(),
    }
}

fn sample() -> Vec<u8> {
    let mut wav = b"RIFF".to_vec();
    wav.extend(16036_u32.to_le_bytes());
    wav.extend(b"WAVEfmt ");
    wav.extend(16_u32.to_le_bytes());
    wav.extend(1_u16.to_le_bytes());
    wav.extend(1_u16.to_le_bytes());
    wav.extend(8000_u32.to_le_bytes());
    wav.extend(16000_u32.to_le_bytes());
    wav.extend(2_u16.to_le_bytes());
    wav.extend(16_u16.to_le_bytes());
    wav.extend(b"data");
    wav.extend(16000_u32.to_le_bytes());
    wav.resize(16044, 0);
    wav
}

struct Scratch(PathBuf);
impl Scratch {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("hl-download-test-{}", address::salt()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

async fn response(kind: &str, body: &[u8], declared: usize) -> reqwest::Response {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = listener.local_addr().unwrap();
    let data = body.to_vec();
    let header = format!("HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\nContent-Length: {declared}\r\nConnection: close\r\n\r\n");
    let wire = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut request = Vec::new();
        while !request.ends_with(b"\r\n\r\n") {
            let mut byte = [0];
            socket.read_exact(&mut byte).unwrap();
            request.push(byte[0]);
        }
        socket.write_all(header.as_bytes()).unwrap();
        socket.write_all(&data).unwrap();
    });
    let result = client()
        .get(format!("http://{origin}/rest/stream.view"))
        .send()
        .await
        .unwrap();
    wire.join().unwrap();
    result
}

#[test]
fn a_complete_stream_is_reopened_from_disk_without_a_server() {
    tauri::async_runtime::block_on(async {
        let scratch = Scratch::new();
        let first = account_dir(&scratch.0, "first");
        let second = account_dir(&scratch.0, "second");
        let bytes = sample();
        let reply = response("application/octet-stream", &bytes, bytes.len()).await;
        let entry = save_response(&first, song(), reply).await.ok().unwrap();
        assert!(entry.path.ends_with(".wav"));
        let saved = entries(&first).ok().unwrap().pop().unwrap();
        assert_eq!(saved.title, "Downloaded fixture");
        assert_eq!(saved.artist, "Artist");
        assert_eq!(fs::read(&saved.path).unwrap(), bytes);
        assert!(entries(&second).ok().unwrap().is_empty());
        let other = save_response(
            &second,
            song(),
            response("audio/wav", &bytes, bytes.len()).await,
        )
        .await
        .ok()
        .unwrap();
        assert_ne!(other.path, saved.path);
        assert_eq!(
            remove_entry(&first, &saved.id).ok().unwrap(),
            bytes.len() as u64
        );
        assert!(entries(&first).ok().unwrap().is_empty());
        assert_eq!(entries(&second).ok().unwrap().len(), 1);
    });
}

#[test]
fn a_subsonic_error_envelope_is_not_a_download() {
    tauri::async_runtime::block_on(async {
        let scratch = Scratch::new();
        let body = b"{\"subsonic-response\":{\"status\":\"failed\"}}";
        let reply = response("application/json", body, body.len()).await;
        assert!(save_response(&scratch.0, song(), reply).await.is_err());
        assert_eq!(fs::read_dir(&scratch.0).unwrap().count(), 0);
    });
}

#[test]
fn a_broken_transfer_never_leaves_a_playable_entry() {
    tauri::async_runtime::block_on(async {
        let scratch = Scratch::new();
        let bytes = sample();
        let reply = response("audio/wav", &bytes, bytes.len() + 10).await;
        assert!(save_response(&scratch.0, song(), reply).await.is_err());
        assert!(entries(&scratch.0).ok().unwrap().is_empty());
        if let Ok(files) = fs::read_dir(scratch.0.join("audio")) {
            assert_eq!(files.count(), 0);
        }
        assert!(!fs::read_dir(&scratch.0).unwrap().any(|e| e
            .unwrap()
            .path()
            .extension()
            .is_some_and(|x| x == "part")));
    });
}
