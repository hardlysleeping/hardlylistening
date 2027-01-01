//! Where a native song resolves from, without letting the page name an address.
//!
//! The platform player is given song ids and an order — never URLs. Rust asks, for each id, in
//! this order:
//!
//! 1. **kept copy** in the existing kept-copy storage (local loopback resource if held);
//! 2. **local library** track when the id is `ll:…` (the on-device library has no stream
//!    equivalent, so a missing local track is a clear refusal, not a fallback);
//! 3. **authenticated stream** from the most recently bound account, built in Rust from the
//!    registry and vault.
//!
//! Error text from the stream builder can carry a credential-bearing URL on some transports, so
//! the resolver replaces it with one fixed sentence. `ResolvedSource` has a redacting `Debug`
//! for the same reason: addresses are handed to the platform player and nowhere else.

use serde::Serialize;

use crate::native_queue::{valid_song_id, Queue};

/// Prefix of an on-device local-library track id (`local_library.rs`).
pub const LOCAL_PREFIX: &str = "ll:";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum SourceKind {
    Kept,
    Local,
    Stream,
}

impl SourceKind {
    pub fn as_str(self) -> &'static str {
        match self {
            SourceKind::Kept => "kept",
            SourceKind::Local => "local",
            SourceKind::Stream => "stream",
        }
    }
}

/// An internal address for the platform player. Deliberately not `Serialize`, and its `Debug`
/// prints only the kind — this value must never reach the page or a log line.
#[derive(Clone)]
pub struct ResolvedSource {
    kind: SourceKind,
    address: String,
}

impl ResolvedSource {
    pub fn new(kind: SourceKind, address: String) -> ResolvedSource {
        ResolvedSource { kind, address }
    }

    pub fn kind(&self) -> SourceKind {
        self.kind
    }

    pub fn address(&self) -> &str {
        &self.address
    }
}

impl std::fmt::Debug for ResolvedSource {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ResolvedSource")
            .field("kind", &self.kind)
            .field("address", &"<redacted>")
            .finish()
    }
}

/// One item handed to the platform player: display metadata plus its internal address.
/// Metadata is the only part that can ever be reflected back to the page (Now Playing events).
#[derive(Clone, Debug)]
pub struct NativeItem {
    pub index: usize,
    pub id: String,
    pub source: ResolvedSource,
}

impl NativeItem {
    pub fn new(index: usize, id: &str, source: ResolvedSource) -> NativeItem {
        NativeItem {
            index,
            id: id.to_string(),
            source,
        }
    }
}

/// Resolve one song id from the three allowed places. Closures keep this file free of Tauri,
/// sockets and the filesystem so the order and the redaction rules can be tested on any host.
pub fn resolve_source<K, L, S>(
    id: &str,
    kept: K,
    local: L,
    stream: S,
) -> Result<ResolvedSource, String>
where
    K: FnOnce(&str) -> Option<String>,
    L: FnOnce(&str) -> Result<String, String>,
    S: FnOnce(&str) -> Result<String, String>,
{
    if !valid_song_id(id) {
        return Err("That is not a song id.".to_string());
    }
    if id.starts_with(LOCAL_PREFIX) {
        return match local(id) {
            Ok(address) if address_ok(&address) => {
                Ok(ResolvedSource::new(SourceKind::Local, address))
            }
            Ok(_) | Err(_) => Err("That track is not available on this device.".to_string()),
        };
    }
    if let Some(address) = kept(id) {
        if address_ok(&address) {
            return Ok(ResolvedSource::new(SourceKind::Kept, address));
        }
    }
    match stream(id) {
        Ok(address) if address_ok(&address) => Ok(ResolvedSource::new(SourceKind::Stream, address)),
        Ok(_) | Err(_) => Err("The server did not provide a playable stream.".to_string()),
    }
}

fn address_ok(address: &str) -> bool {
    !address.trim().is_empty() && !address.chars().any(|c| c.is_control() || c.is_whitespace())
}

/// Resolve the current item and at most the next three queue positions, in play order. Only
/// these addresses are prepared; the rest of the queue stays as ids.
pub fn resolve_window<K, L, S>(
    queue: &Queue,
    planner: &mut crate::native_queue::WindowPlanner,
    keep_current: bool,
    mut kept: K,
    mut local: L,
    mut stream: S,
) -> Result<(crate::native_queue::PreloadWindow, Vec<ResolvedSource>), String>
where
    K: FnMut(&str) -> Option<String>,
    L: FnMut(&str) -> Result<String, String>,
    S: FnMut(&str) -> Result<String, String>,
{
    let mut window = planner.refresh(queue, keep_current);
    let mut resolved = Vec::new();
    if let Some(current) = &window.current {
        resolved.push(resolve_source(&current.id, &mut kept, &mut local, &mut stream)
            .map_err(|why| format!("{}: {why}", current.id))?);
    }
    // A missing import or disconnected account further down the queue must not
    // block the current track. Preserve consecutive indices for AVQueuePlayer.
    let mut ready = 0;
    for item in &window.upcoming {
        let Ok(source) = resolve_source(&item.id, &mut kept, &mut local, &mut stream) else {
            break;
        };
        resolved.push(source);
        ready += 1;
    }
    window.upcoming.truncate(ready);
    Ok((window, resolved))
}

/// A redacted, serialisable summary safe to keep in memory or logs: id, index and source kind
/// only. Useful for tests and diagnostics; never carries an address.
#[derive(Serialize, PartialEq, Debug)]
pub struct NativeItemKind {
    pub index: usize,
    pub id: String,
    pub kind: &'static str,
}

pub fn item_kinds(items: &[NativeItem]) -> Vec<NativeItemKind> {
    items
        .iter()
        .map(|item| NativeItemKind {
            index: item.index,
            id: item.id.clone(),
            kind: item.source.kind().as_str(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn a_kept_copy_wins_and_no_stream_is_built() {
        let stream_called = Cell::new(false);
        let resolved = resolve_source(
            "song-1",
            |id| {
                assert_eq!(id, "song-1");
                Some("http://127.0.0.1:9999/cap/song-1".to_string())
            },
            |_| Err("local should not be asked".to_string()),
            |_| {
                stream_called.set(true);
                Ok("https://music.example/rest/stream?id=song-1&t=secret".to_string())
            },
        )
        .unwrap();
        assert_eq!(resolved.kind(), SourceKind::Kept);
        assert_eq!(resolved.address(), "http://127.0.0.1:9999/cap/song-1");
        assert!(!stream_called.get());
    }

    #[test]
    fn an_unkept_song_falls_back_to_the_authenticated_stream() {
        let resolved = resolve_source(
            "song-2",
            |_| None,
            |_| Err("local should not be asked".to_string()),
            |_| Ok("https://music.example/rest/stream?id=song-2&t=token".to_string()),
        )
        .unwrap();
        assert_eq!(resolved.kind(), SourceKind::Stream);
        assert!(resolved.address().contains("song-2"));
    }

    #[test]
    fn a_missing_or_malformed_kept_copy_falls_back_to_stream() {
        let missing = resolve_source(
            "song-3",
            |_| None,
            |_| unreachable!(),
            |_| Ok("https://music.example/stream/song-3".to_string()),
        )
        .unwrap();
        assert_eq!(missing.kind(), SourceKind::Stream);

        let malformed = resolve_source(
            "song-3",
            |_| Some("   ".to_string()),
            |_| unreachable!(),
            |_| Ok("https://music.example/stream/song-3".to_string()),
        )
        .unwrap();
        assert_eq!(malformed.kind(), SourceKind::Stream);
    }

    #[test]
    fn a_local_library_track_resolves_only_locally_and_never_borrows_stream_login() {
        let stream_called = Cell::new(false);
        let resolved = resolve_source(
            "ll:abc123",
            |_| None,
            |_| Ok("http://127.0.0.1:9999/cap/local/ll:abc123".to_string()),
            |_| {
                stream_called.set(true);
                Ok("https://music.example/rest/stream?id=abc".to_string())
            },
        )
        .unwrap();
        assert_eq!(resolved.kind(), SourceKind::Local);
        assert!(!stream_called.get());

        // A missing local track is an on-device failure, not a server fallback.
        let missing = resolve_source(
            "ll:abc123",
            |_| Some("http://127.0.0.1:9999/cap/song".to_string()),
            |_| Err("/Users/secret/Library/Mobile/ll:abc123".to_string()),
            |_| Err("https://music.example/rest/stream?id=abc&p=secret".to_string()),
        )
        .unwrap_err();
        assert_eq!(missing, "That track is not available on this device.");
        assert!(!missing.contains("secret"));
        assert!(!missing.contains("/Users"));
    }

    #[test]
    fn stream_failures_never_echo_urls_or_secrets() {
        let error = resolve_source(
            "song-4",
            |_| None,
            |_| unreachable!(),
            |_| {
                Err(
                    "https://alex:hunter2@music.example/rest/stream?id=song-4&t=hunter2"
                        .to_string(),
                )
            },
        )
        .unwrap_err();
        assert_eq!(error, "The server did not provide a playable stream.");
        for needle in ["hunter2", "https", "music.example", "song-4"] {
            assert!(!error.contains(needle), "{error}");
        }
    }

    #[test]
    fn page_shaped_addresses_and_paths_are_refused_as_ids() {
        let called = Cell::new(false);
        for bad in [
            "",
            "https://music.example/rest/stream?id=1",
            "http://127.0.0.1:9999/cap/x",
            "/etc/passwd",
            "../x",
            "C:\\secret",
            "a b",
            "a?b=1",
            "ll:",
            "ll:../x",
            "a%20b",
            "file:///x",
            &"a".repeat(129),
        ] {
            let result = resolve_source(
                bad,
                |_| {
                    called.set(true);
                    None
                },
                |_| {
                    called.set(true);
                    Ok("x".to_string())
                },
                |_| {
                    called.set(true);
                    Ok("x".to_string())
                },
            );
            assert!(result.is_err(), "{bad:?} should be refused");
            assert!(!called.get(), "no lookup should run for {bad:?}");
        }
        for good in ["a", "1042", "al-1234", "3f9c9a", "ll:0123abcd", "x_y.z"] {
            assert!(valid_song_id(good), "{good:?} is a song id");
        }
    }

    #[test]
    fn resolved_sources_redact_their_address_in_debug_output() {
        let resolved = ResolvedSource::new(
            SourceKind::Stream,
            "https://alex:hunter2@music.example/rest/stream?id=1".to_string(),
        );
        let printed = format!("{resolved:?}");
        assert!(printed.contains("<redacted>"), "{printed}");
        assert!(!printed.contains("hunter2"), "{printed}");
        assert!(!printed.contains("music.example"), "{printed}");
        let item = NativeItem::new(0, "song-1", resolved);
        let kinds = item_kinds(&[item]);
        assert_eq!(kinds.len(), 1);
        let json = serde_json::to_string(&kinds).unwrap();
        assert!(!json.contains("hunter2"), "{json}");
        assert!(!json.contains("http"), "{json}");
        assert!(json.contains("stream"));
    }

    #[test]
    fn imported_track_starts_even_if_the_next_source_is_unavailable() {
        let mut queue = Queue::new(
            vec!["ll:first".into(), "ll:gone".into(), "ll:last".into()],
            crate::native_queue::Repeat::Off,
        );
        let mut planner = crate::native_queue::WindowPlanner::new();
        let local = |id: &str| match id {
            "ll:first" => Ok("http://127.0.0.1:9999/cap/local/ll:first".into()),
            "ll:gone" => Err("missing".into()),
            _ => unreachable!(),
        };
        queue.play(0);
        let (window, sources) = resolve_window(&queue, &mut planner, false,
            |_| None, local, |_| unreachable!()).unwrap();
        assert!(window.upcoming.is_empty());
        assert_eq!(sources.len(), 1);
        assert_eq!(sources[0].kind(), SourceKind::Local);
        queue.play(1);
        assert!(resolve_window(&queue, &mut planner, false,
            |_| None, local, |_| unreachable!()).is_err());
    }

    #[test]
    fn the_planned_window_resolves_current_and_at_most_three_upcoming_only() {
        let mut queue = Queue::new(
            ["s1", "s2", "s3", "s4", "s5", "s6"]
                .iter()
                .map(|id| id.to_string())
                .collect(),
            crate::native_queue::Repeat::Off,
        );
        queue.play(1);
        let mut planner = crate::native_queue::WindowPlanner::new();
        let mut stream_calls = 0;
        let (window, resolved) = resolve_window(
            &queue,
            &mut planner,
            false,
            |_| None,
            |_| unreachable!(),
            |id| {
                stream_calls += 1;
                Ok(format!("https://music.example/rest/stream?id={id}"))
            },
        )
        .unwrap();
        assert_eq!(stream_calls, 4, "current plus next three, no more");
        assert_eq!(window.upcoming.len(), 3);
        assert_eq!(resolved.len(), 4);
        let indices: Vec<usize> = window.upcoming.iter().map(|item| item.index).collect();
        assert_eq!(indices, vec![2, 3, 4]);
    }
}
