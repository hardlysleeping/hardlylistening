//! Pure shaping for what the platform player receives and publishes.
//!
//! The Tauri-facing commands live in `native_audio.rs`; the work that can be proved on any host
//! lives here: parsing the page's plain track metadata, resolving a cover (512 cached, then 300
//! cached, then the authenticated route), and building the bounded native window payload. The
//! payload carries its internal stream address to the platform player and nowhere else — no
//! event sent back to the page includes it.

use std::collections::HashMap;

use serde_json::{json, Value};

use crate::native_queue::{PreloadWindow, Queue, TrackInfo};
use crate::native_source::{ResolvedSource, SourceKind};

/// Read one track metadata entry from the page. The page sends plain display fields and a cover
/// id only; anything without an id is ignored rather than guessed at.
pub fn parse_track_info(entry: &Value) -> Option<(String, TrackInfo)> {
    let id = entry.get("id").and_then(Value::as_str)?.to_string();
    if id.trim().is_empty() {
        return None;
    }
    let text = |key: &str| {
        entry
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    let artwork = entry
        .get("artwork")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .map(str::to_string);
    Some((
        id.clone(),
        TrackInfo {
            id,
            title: text("title"),
            artist: text("artist"),
            album: text("album"),
            album_artist: text("albumArtist"),
            duration: entry.get("duration").and_then(Value::as_f64),
            artwork,
        },
    ))
}

/// The album-art rule for the native player, in one place: a stored 512 cover first, then a
/// stored 300 cover, then the authenticated cover route. A 1×1 placeholder never got stored, so
/// the cache checks already exclude it.
pub fn resolve_artwork(
    mut cached: impl FnMut(u32) -> Option<String>,
    fallback: impl FnOnce() -> Option<String>,
) -> Option<String> {
    cached(512).or_else(|| cached(300)).or_else(fallback)
}

/// The bounded window handed to the platform player: metadata for each item, plus the internal
/// address that never travels back to the page.
pub fn window_payload(
    window: &PreloadWindow,
    sources: &[ResolvedSource],
    queue: &Queue,
    tracks: &HashMap<String, TrackInfo>,
    playing: bool,
    position: f64,
    mut artwork: impl FnMut(&str, Option<&TrackInfo>, SourceKind) -> Option<String>,
) -> Value {
    let mut planned: Vec<(usize, String)> = Vec::new();
    if let Some(current) = &window.current {
        planned.push((current.index, current.id.clone()));
    }
    for item in &window.upcoming {
        planned.push((item.index, item.id.clone()));
    }
    let items: Vec<Value> = planned
        .iter()
        .zip(sources.iter())
        .map(|((index, id), source)| {
            let info = tracks.get(id);
            let artwork = artwork(id, info, source.kind());
            json!({
                "index": index,
                "id": id,
                "kind": source.kind().as_str(),
                "url": source.address(),
                "title": info.map(|entry| entry.title.clone()).unwrap_or_else(|| id.clone()),
                "artist": info.map(|entry| entry.artist.clone()).unwrap_or_default(),
                "album": info.map(|entry| entry.album.clone()).unwrap_or_default(),
                "albumArtist": info.map(|entry| entry.album_artist.clone()).unwrap_or_default(),
                "duration": info
                    .and_then(|entry| entry.duration)
                    .filter(|value| value.is_finite() && *value >= 0.0)
                    .map(Value::from)
                    .unwrap_or(Value::Null),
                "artwork": artwork.map(Value::from).unwrap_or(Value::Null),
            })
        })
        .collect();
    json!({
        "generation": window.generation,
        "current": window.current.as_ref().map(|item| item.index),
        "queueCount": queue.len(),
        "repeat": queue.repeat().as_str(),
        "playing": playing,
        "position": position,
        "items": items,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::native_queue::{Repeat, WindowPlanner};

    fn track(id: &str) -> TrackInfo {
        TrackInfo {
            id: id.to_string(),
            title: format!("Title {id}"),
            artist: format!("Artist {id}"),
            album: format!("Album {id}"),
            album_artist: format!("Album Artist {id}"),
            duration: Some(180.0),
            artwork: Some(format!("cover-{id}")),
        }
    }

    #[test]
    fn track_metadata_parses_display_fields_and_rejects_unkeyed_entries() {
        let parsed = parse_track_info(&json!({
            "id": "b",
            "title": "Second Song",
            "artist": "The Artist",
            "album": "The Album",
            "albumArtist": "The Album Artist",
            "duration": 203.5,
            "artwork": "cover-b"
        }))
        .expect("a keyed entry");
        assert_eq!(parsed.0, "b");
        assert_eq!(parsed.1.title, "Second Song");
        assert_eq!(parsed.1.artist, "The Artist");
        assert_eq!(parsed.1.album, "The Album");
        assert_eq!(parsed.1.album_artist, "The Album Artist");
        assert_eq!(parsed.1.duration, Some(203.5));
        assert_eq!(parsed.1.artwork.as_deref(), Some("cover-b"));

        // Missing or blank art is no art, and an entry without an id is ignored.
        let blank = parse_track_info(&json!({ "id": "c", "artwork": "   " })).unwrap();
        assert_eq!(blank.1.artwork, None);
        assert_eq!(blank.1.album_artist, "");
        assert!(parse_track_info(&json!({ "title": "no id" })).is_none());
        assert!(parse_track_info(&json!({ "id": "  " })).is_none());
    }

    #[test]
    fn artwork_prefers_stored_512_then_stored_300_then_the_route() {
        let mut asked = Vec::new();
        let hit = resolve_artwork(
            |size| {
                asked.push(size);
                if size == 512 {
                    Some("data:image/png;base64,big".to_string())
                } else {
                    None
                }
            },
            || panic!("the route fallback must not be asked when 512 is stored"),
        );
        assert_eq!(hit.as_deref(), Some("data:image/png;base64,big"));
        assert_eq!(asked, vec![512]);

        asked.clear();
        let smaller = resolve_artwork(
            |size| {
                asked.push(size);
                if size == 300 {
                    Some("data:image/png;base64,small".to_string())
                } else {
                    None
                }
            },
            || panic!("the route fallback must not be asked when 300 is stored"),
        );
        assert_eq!(smaller.as_deref(), Some("data:image/png;base64,small"));
        assert_eq!(asked, vec![512, 300]);

        let mut fallback = 0;
        let route = resolve_artwork(
            |_| None,
            || {
                fallback += 1;
                Some("https://music.example/rest/getCoverArt?id=b".to_string())
            },
        );
        assert_eq!(
            route.as_deref(),
            Some("https://music.example/rest/getCoverArt?id=b")
        );
        assert_eq!(fallback, 1);
    }

    #[test]
    fn window_payload_carries_metadata_queue_position_and_resolved_art() {
        let mut queue = Queue::new(
            vec!["a".to_string(), "b".to_string(), "c".to_string()],
            Repeat::Off,
        );
        queue.play(1);
        let mut planner = WindowPlanner::new();
        let window = planner.refresh(&queue, false);
        // Current b, then the one upcoming c.
        let sources = vec![
            ResolvedSource::new(
                SourceKind::Stream,
                "https://music.example/rest/stream?id=b".into(),
            ),
            ResolvedSource::new(SourceKind::Local, "hardlylocal://local/ll:c".into()),
        ];
        let mut tracks = HashMap::new();
        tracks.insert("b".to_string(), track("b"));
        // c deliberately has no metadata yet.
        let mut art_requests = Vec::new();
        let payload = window_payload(
            &window,
            &sources,
            &queue,
            &tracks,
            true,
            12.5,
            |id, info, kind| {
                art_requests.push((id.to_string(), kind));
                if kind == SourceKind::Local {
                    Some(format!("local-data-{id}"))
                } else {
                    info.and_then(|entry| entry.artwork.clone())
                }
            },
        );

        assert_eq!(payload["queueCount"], 3);
        assert_eq!(payload["current"], 1);
        assert_eq!(payload["repeat"], "off");
        assert_eq!(payload["playing"], true);
        assert_eq!(payload["position"], 12.5);

        let items = payload["items"].as_array().expect("items is an array");
        assert_eq!(items.len(), 2);

        let first = &items[0];
        assert_eq!(first["index"], 1);
        assert_eq!(first["id"], "b");
        assert_eq!(first["kind"], "stream");
        assert_eq!(first["title"], "Title b");
        assert_eq!(first["artist"], "Artist b");
        assert_eq!(first["album"], "Album b");
        assert_eq!(first["albumArtist"], "Album Artist b");
        assert_eq!(first["duration"], 180.0);
        assert_eq!(first["artwork"], "cover-b");
        assert_eq!(first["url"], "https://music.example/rest/stream?id=b");

        // A missing track falls back to its id, never the wrong song's metadata, and the local
        // cover comes from the local lookup rather than the server cover id.
        let second = &items[1];
        assert_eq!(second["index"], 2);
        assert_eq!(second["id"], "c");
        assert_eq!(second["kind"], "local");
        assert_eq!(second["title"], "c");
        assert_eq!(second["artist"], "");
        assert_eq!(second["albumArtist"], "");
        assert_eq!(second["duration"], Value::Null);
        assert_eq!(second["artwork"], "local-data-c");

        assert_eq!(
            art_requests,
            vec![
                ("b".to_string(), SourceKind::Stream),
                ("c".to_string(), SourceKind::Local)
            ]
        );
    }

    #[test]
    fn window_payload_filters_bad_durations_and_art_without_metadata() {
        let mut queue = Queue::new(vec!["a".to_string()], Repeat::Off);
        queue.play(0);
        let mut planner = WindowPlanner::new();
        let window = planner.refresh(&queue, false);
        let sources = vec![ResolvedSource::new(
            SourceKind::Kept,
            "hardlykept://kept/a".into(),
        )];
        let mut bad = track("a");
        bad.duration = Some(-4.0);
        bad.artwork = None;
        let mut tracks = HashMap::new();
        tracks.insert("a".to_string(), bad);
        let payload = window_payload(
            &window,
            &sources,
            &queue,
            &tracks,
            false,
            0.0,
            |_, info, _| info.and_then(|entry| entry.artwork.clone()),
        );
        let item = &payload["items"][0];
        assert_eq!(item["kind"], "kept");
        assert_eq!(item["duration"], Value::Null);
        assert_eq!(item["artwork"], Value::Null);
        assert_eq!(payload["queueCount"], 1);
    }
}
