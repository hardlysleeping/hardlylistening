//! The order a native player plays in, and the messages it sends back.
//!
//! This file is why the mobile engine can be reviewed at all on a machine that cannot build a
//! phone app. The platform player (AVQueuePlayer, Media3) owns the bytes and the lock screen, but
//! the *rules* — what plays after the last song, what a skip does at either end, what "repeat
//! one" means to a manual press — are not the platform's to invent. They live here, as plain
//! data, and they are the same rules the browser engine gets from `PlayerStore`.
//!
//! The other half is the shape of the events. Rust and the page share one channel
//! (`hl:native-audio`), and the page branches on `kind`; a payload this file can produce is a
//! payload `native-engine.ts` already understands, and
//! `player/ui/src/lib/player/native-engine.test.ts` pins the same shape from the other side.
//!
//! Nothing here talks to a socket, a player or Tauri, so `cargo test` on the module alone is a
//! real test of it.

use serde::Serialize;

/// What to do at the end of the order.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Repeat {
    Off,
    All,
    One,
}

impl Repeat {
    pub fn parse(raw: &str) -> Result<Repeat, String> {
        match raw {
            "off" => Ok(Repeat::Off),
            "all" => Ok(Repeat::All),
            "one" => Ok(Repeat::One),
            other => Err(format!("\"{other}\" is not a repeat mode")),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Repeat::Off => "off",
            Repeat::All => "all",
            Repeat::One => "one",
        }
    }
}

/// What the player should do next. `Repeat` is not "play something else" — it means the current
/// track starts again, which on a real player is a seek and a continue.
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum Step {
    Next(usize),
    Repeat(usize),
    Stop,
}

/// The songs, in the order they will play, and where the playhead is.
#[derive(Clone, Debug)]
pub struct Queue {
    ids: Vec<String>,
    repeat: Repeat,
    at: Option<usize>,
}

impl Queue {
    pub fn new(ids: Vec<String>, repeat: Repeat) -> Queue {
        Queue {
            ids,
            repeat,
            at: None,
        }
    }

    pub fn len(&self) -> usize {
        self.ids.len()
    }

    pub fn is_empty(&self) -> bool {
        self.ids.is_empty()
    }

    pub fn at(&self) -> Option<usize> {
        self.at
    }

    pub fn repeat(&self) -> Repeat {
        self.repeat
    }

    pub fn set_repeat(&mut self, repeat: Repeat) {
        self.repeat = repeat;
    }

    /// Start the item at `index`. Out of range is refused rather than clamped: a caller asking
    /// for the ninth song of eight has a bug, and silently playing the last one hides it.
    pub fn play(&mut self, index: usize) -> Option<&str> {
        let id = self.ids.get(index)?;
        self.at = Some(index);
        Some(id)
    }

    /// The track ended. This is what a real player calls when it reaches the end of a file.
    pub fn advance(&mut self) -> Step {
        let at = match self.at {
            Some(at) => at,
            None => return Step::Stop,
        };
        match self.repeat {
            Repeat::One => Step::Repeat(at),
            Repeat::All => {
                let next = (at + 1) % self.ids.len();
                self.at = Some(next);
                Step::Next(next)
            }
            Repeat::Off => {
                if at + 1 < self.ids.len() {
                    self.at = Some(at + 1);
                    Step::Next(at + 1)
                } else {
                    // The order ran out. Repeat is off, so the queue stops where it is.
                    Step::Stop
                }
            }
        }
    }

    /// A person pressed next or previous.
    ///
    /// Deliberately not `advance()` with a sign: a manual press moves on even when repeat is
    /// "one" (pressing next on repeat-one has to go somewhere), and pressing back from the first
    /// song restarts it rather than jumping to the end.
    pub fn skip(&mut self, forward: bool) -> Step {
        let at = match self.at {
            Some(at) => at,
            None => return Step::Stop,
        };
        if forward {
            if at + 1 < self.ids.len() {
                self.at = Some(at + 1);
                Step::Next(at + 1)
            } else if self.repeat == Repeat::All && !self.ids.is_empty() {
                self.at = Some(0);
                Step::Next(0)
            } else {
                Step::Stop
            }
        } else if at > 0 {
            self.at = Some(at - 1);
            Step::Next(at - 1)
        } else {
            // The first song has nowhere back to go, so it starts again.
            Step::Repeat(0)
        }
    }

    pub fn current_id(&self) -> Option<&str> {
        self.at.and_then(|at| self.ids.get(at).map(String::as_str))
    }

    pub fn id_at(&self, index: usize) -> Option<&str> {
        self.ids.get(index).map(String::as_str)
    }

    /// Replace the order (and repeat mode) while keeping the current song if it is still in the
    /// order. The playhead moves with the song, not with the old index.
    pub fn replace(&mut self, ids: Vec<String>, repeat: Repeat) -> bool {
        self.repeat = repeat;
        let current = self.current_id().map(|id| id.to_string());
        self.ids = ids;
        self.at = current
            .as_deref()
            .and_then(|id| self.ids.iter().position(|candidate| candidate == id));
        self.at.is_some()
    }

    pub fn ids(&self) -> &[String] {
        &self.ids
    }

    /// Every item's address, in order.
    ///
    /// A queue is built before it plays, so one song the server will not name is a reason to say
    /// so by id and play nothing, rather than to start a queue that stalls at track four.
    pub fn addresses<F>(&self, resolve: F) -> Result<Vec<String>, String>
    where
        F: Fn(&str) -> Result<String, String>,
    {
        let mut out = Vec::with_capacity(self.ids.len());
        for id in &self.ids {
            match resolve(id) {
                Ok(url) => out.push(url),
                Err(why) => return Err(format!("{id}: {why}")),
            }
        }
        Ok(out)
    }
}

/// One message to the page. The JSON shape is the contract: `native-engine.ts` switches on `kind`.
#[derive(Serialize, PartialEq, Debug)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Event {
    /// The player moved to this position in the order, by itself or because it was asked to.
    Track {
        index: usize,
    },
    Position {
        position: f64,
        duration: f64,
    },
    Playing {
        playing: bool,
    },
    /// The order ran out. Not "one track ended" — the player advances itself.
    Ended,
    Error {
        message: String,
    },
}

/* ---- the argument contract the commands apply ----------------------------------- */

/// A song id the page may hand over. Opaque server ids are allowed, and so are local-library
/// ids (`ll:…`), but anything shaped like a URL, filesystem path, query string or whitespace is
/// refused: the page sends ids, never addresses.
pub fn valid_song_id(id: &str) -> bool {
    if id.is_empty() || id.len() > 128 {
        return false;
    }
    if id.starts_with("ll:") {
        let rest = &id[3..];
        return !rest.is_empty()
            && rest
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == ':');
    }
    if id.contains(':') {
        return false;
    }
    id.chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && id != "."
        && id != ".."
        && !id.contains("..")
}

/// A queue as handed over by the page: ids in playing order, and what to do at the end.
pub fn checked_queue(ids: Vec<String>, repeat: &str) -> Result<Queue, String> {
    if ids.is_empty() {
        return Err("A queue with no songs has nothing to play".to_string());
    }
    if ids.iter().any(|id| id.trim().is_empty()) {
        return Err("A queue cannot hold an empty song id".to_string());
    }
    if ids.iter().any(|id| !valid_song_id(id)) {
        return Err("A queue holds song ids only, never an address or path".to_string());
    }
    let mode = Repeat::parse(repeat)?;
    Ok(Queue::new(ids, mode))
}

/// An index into the order that was handed over. Out of range is a caller bug, not a clamp.
pub fn checked_index(queue: &Queue, index: usize) -> Result<usize, String> {
    if index >= queue.len() {
        return Err(format!(
            "There is no song {index} in a queue of {}",
            queue.len()
        ));
    }
    Ok(index)
}

/// A position on the track: finite and not negative.
pub fn checked_seconds(seconds: f64) -> Result<f64, String> {
    if !seconds.is_finite() || seconds < 0.0 {
        return Err("\"seconds\" must be a position on the track".to_string());
    }
    Ok(seconds)
}

/// A fader position, clamped to the range a fader has.
pub fn checked_volume(volume: f64) -> Result<f64, String> {
    if !volume.is_finite() {
        return Err("\"volume\" must be a number".to_string());
    }
    Ok(volume.max(0.0).min(1.0))
}

/// `1` is forward, `-1` is back. Anything else is a caller that has not read the contract.
pub fn checked_direction(direction: i32) -> Result<bool, String> {
    match direction {
        1 => Ok(true),
        -1 => Ok(false),
        other => Err(format!("{other} is not a direction; use 1 or -1")),
    }
}

/// At most this many upcoming items are prepared ahead of the current one.
pub const PRELOAD_LIMIT: usize = 3;

/// Indices that should be prepared ahead of the current playhead. Repeat-one never looks past
/// the current song; repeat-all wraps, capped by `limit` (never more than `PRELOAD_LIMIT`).
pub fn preload_targets(queue: &Queue, limit: usize) -> Vec<usize> {
    let Some(at) = queue.at() else {
        return Vec::new();
    };
    let len = queue.len();
    let cap = limit.min(PRELOAD_LIMIT);
    if len == 0 || cap == 0 || queue.repeat() == Repeat::One {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(cap);
    for step in 1..=cap {
        let index = at + step;
        match queue.repeat() {
            Repeat::All => out.push(index % len),
            Repeat::Off => {
                if index < len {
                    out.push(index);
                } else {
                    break;
                }
            }
            Repeat::One => break,
        }
    }
    out
}

/// What the platform player should hold for the current song and the upcoming window.
#[derive(Clone, PartialEq, Debug)]
pub struct PlannedItem {
    pub index: usize,
    pub id: String,
    pub slot: u64,
}

#[derive(Clone, PartialEq, Debug)]
pub struct PreloadWindow {
    pub generation: u64,
    pub current: Option<PlannedItem>,
    pub upcoming: Vec<PlannedItem>,
}

/// Allocates a fresh generation per queue refresh so in-flight preload results from an older
/// queue/repeat/order cannot be applied to the new window.
pub struct WindowPlanner {
    generation: u64,
    current_slot: u64,
    current_key: Option<String>,
    next_slot: u64,
}

impl WindowPlanner {
    pub fn new() -> WindowPlanner {
        WindowPlanner {
            generation: 0,
            current_slot: 0,
            current_key: None,
            next_slot: 0,
        }
    }

    fn allocate_slot(&mut self) -> u64 {
        self.next_slot += 1;
        self.next_slot
    }

    /// `keep_current` is true when the same song keeps playing across a queue edit (repeat
    /// change, reorder, shuffle). Otherwise the playhead moved and gets a new slot.
    pub fn refresh(&mut self, queue: &Queue, keep_current: bool) -> PreloadWindow {
        self.generation += 1;
        let current = queue.at().and_then(|index| {
            let id = queue.id_at(index)?.to_string();
            let key = format!("{index}:{id}");
            let same = keep_current && self.current_key.as_deref() == Some(key.as_str());
            if !same {
                let slot = self.allocate_slot();
                self.current_slot = slot;
                self.current_key = Some(key);
            }
            Some(PlannedItem {
                index,
                id,
                slot: self.current_slot,
            })
        });
        if current.is_none() {
            self.current_key = None;
        }
        let upcoming = preload_targets(queue, PRELOAD_LIMIT)
            .into_iter()
            .filter_map(|index| {
                let id = queue.id_at(index)?.to_string();
                Some(PlannedItem {
                    index,
                    id,
                    slot: self.allocate_slot(),
                })
            })
            .collect();
        PreloadWindow {
            generation: self.generation,
            current,
            upcoming,
        }
    }

    pub fn accepts(&self, generation: u64) -> bool {
        generation == self.generation
    }
}

/// Display metadata the platform player publishes to Now Playing. No source address or
/// credential belongs in this struct.
#[derive(Clone, PartialEq, Debug)]
pub struct TrackInfo {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: String,
    pub duration: Option<f64>,
    pub artwork: Option<String>,
}

#[derive(Clone, PartialEq, Debug)]
pub struct NowPlaying {
    /// Stable content id, for the platform's external-content identifier.
    pub id: String,
    pub index: usize,
    /// Total songs in the queue, so the platform can report `index + 1 of count`.
    pub queue_count: usize,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub duration: Option<f64>,
    pub artwork: Option<String>,
    pub playing: bool,
    pub position: f64,
}

/// Now Playing metadata for the current song. When metadata for a different id is supplied,
/// the id itself stands in as the title rather than showing the wrong song.
pub fn now_playing(
    queue: &Queue,
    info: Option<&TrackInfo>,
    playing: bool,
    position: f64,
) -> Option<NowPlaying> {
    let index = queue.at()?;
    let id = queue.id_at(index)?;
    let matching = info.filter(|entry| entry.id == id);
    Some(match matching {
        Some(entry) => NowPlaying {
            id: id.to_string(),
            index,
            queue_count: queue.len(),
            title: entry.title.clone(),
            artist: Some(entry.artist.clone()).filter(|value| !value.trim().is_empty()),
            album: Some(entry.album.clone()).filter(|value| !value.trim().is_empty()),
            album_artist: Some(entry.album_artist.clone()).filter(|value| !value.trim().is_empty()),
            duration: entry.duration,
            artwork: entry.artwork.clone(),
            playing,
            position,
        },
        None => NowPlaying {
            id: id.to_string(),
            index,
            queue_count: queue.len(),
            title: id.to_string(),
            artist: None,
            album: None,
            album_artist: None,
            duration: None,
            artwork: None,
            playing,
            position,
        },
    })
}

/// A transport action arriving from the lock screen, headset or CarPlay transport.
#[derive(Clone, PartialEq, Debug)]
pub enum RemoteCommand {
    Next,
    Previous,
    Seek(f64),
    Play,
    Pause,
    TogglePlayPause,
}

#[derive(Clone, PartialEq, Debug)]
pub enum RemoteEffect {
    Skip(Step),
    Seek(f64),
    Play,
    Pause,
    Toggle,
}

/// Parse a platform remote-command name into the shared action vocabulary. Names outside the
/// supported set are refused, never silently mapped.
pub fn parse_remote_command(name: &str, position: Option<f64>) -> Result<RemoteCommand, String> {
    match name {
        "nextTrack" => Ok(RemoteCommand::Next),
        "previousTrack" => Ok(RemoteCommand::Previous),
        "play" => Ok(RemoteCommand::Play),
        "pause" => Ok(RemoteCommand::Pause),
        "togglePlayPause" => Ok(RemoteCommand::TogglePlayPause),
        "changePlaybackPosition" => {
            let seconds = position.ok_or_else(|| {
                "\"changePlaybackPosition\" needs a position on the track".to_string()
            })?;
            checked_seconds(seconds).map(RemoteCommand::Seek)
        }
        other => Err(format!("\"{other}\" is not a remote command")),
    }
}

/// Apply a remote command to the shared queue rules.
pub fn apply_remote(queue: &mut Queue, command: &RemoteCommand) -> Result<RemoteEffect, String> {
    match command {
        RemoteCommand::Next => Ok(RemoteEffect::Skip(queue.skip(true))),
        RemoteCommand::Previous => Ok(RemoteEffect::Skip(queue.skip(false))),
        RemoteCommand::Seek(seconds) => {
            if queue.at().is_none() {
                return Err("Nothing is playing".to_string());
            }
            let seconds = checked_seconds(*seconds)?;
            Ok(RemoteEffect::Seek(seconds))
        }
        RemoteCommand::Play => Ok(RemoteEffect::Play),
        RemoteCommand::Pause => Ok(RemoteEffect::Pause),
        RemoteCommand::TogglePlayPause => Ok(RemoteEffect::Toggle),
    }
}

/// The JSON the page receives for one event. One writer for the channel, so the payload a
/// platform bridge emits is the payload `native-engine.ts` already switches on.
pub fn event_payload(event: &Event) -> Result<serde_json::Value, String> {
    serde_json::to_value(event).map_err(|error| format!("Could not describe the event — {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    fn queue(ids: &[&str], repeat: Repeat) -> Queue {
        Queue::new(ids.iter().map(|id| id.to_string()).collect(), repeat)
    }

    #[test]
    fn an_empty_order_never_plays() {
        let mut empty = queue(&[], Repeat::All);
        assert_eq!(empty.play(0), None);
        assert_eq!(empty.at(), None);
        assert_eq!(empty.advance(), Step::Stop);
        assert_eq!(empty.skip(true), Step::Stop);
        assert!(empty.is_empty());
    }

    #[test]
    fn a_song_is_played_by_its_position_and_nothing_is_invented() {
        let mut list = queue(&["a", "b", "c"], Repeat::Off);
        assert_eq!(list.play(1), Some("b"));
        assert_eq!(list.at(), Some(1));
        // Out of range is refused and the playhead does not move.
        assert_eq!(list.play(3), None);
        assert_eq!(list.at(), Some(1));
    }

    #[test]
    fn advancing_walks_the_order_and_stops_at_the_end() {
        let mut list = queue(&["a", "b"], Repeat::Off);
        list.play(0);

        assert_eq!(list.advance(), Step::Next(1));
        assert_eq!(list.advance(), Step::Stop);
        // Stopped where it was, not wrapped and not cleared.
        assert_eq!(list.at(), Some(1));
    }

    #[test]
    fn repeat_all_wraps_from_the_last_song_to_the_first() {
        let mut list = queue(&["a", "b"], Repeat::All);
        list.play(1);

        assert_eq!(list.advance(), Step::Next(0));
        assert_eq!(list.at(), Some(0));
    }

    #[test]
    fn repeat_one_asks_for_the_same_song_again_rather_than_moving() {
        let mut list = queue(&["a", "b"], Repeat::One);
        list.play(1);

        assert_eq!(list.advance(), Step::Repeat(1));
        assert_eq!(list.at(), Some(1));
    }

    #[test]
    fn a_manual_skip_moves_on_even_when_repeat_is_one() {
        let mut list = queue(&["a", "b"], Repeat::One);
        list.play(0);

        // The person pressed next. Repeat-one is about the end of a track, not about a button.
        assert_eq!(list.skip(true), Step::Next(1));
        assert_eq!(list.at(), Some(1));
    }

    #[test]
    fn skipping_back_from_the_first_song_restarts_it() {
        let mut list = queue(&["a", "b"], Repeat::Off);
        list.play(0);

        assert_eq!(list.skip(false), Step::Repeat(0));
        assert_eq!(list.at(), Some(0));

        list.play(1);
        assert_eq!(list.skip(false), Step::Next(0));
    }

    #[test]
    fn a_skip_past_the_end_stops_unless_repeat_all_is_on() {
        let mut off = queue(&["a", "b"], Repeat::Off);
        off.play(1);
        assert_eq!(off.skip(true), Step::Stop);

        let mut all = queue(&["a", "b"], Repeat::All);
        all.play(1);
        assert_eq!(all.skip(true), Step::Next(0));
    }

    #[test]
    fn the_repeat_mode_changes_without_touching_the_playhead() {
        let mut list = queue(&["a", "b", "c"], Repeat::Off);
        list.play(2);

        list.set_repeat(Repeat::All);

        assert_eq!(list.repeat(), Repeat::All);
        assert_eq!(list.at(), Some(2));
    }

    #[test]
    fn every_address_is_resolved_in_order_and_a_failure_names_the_song() {
        let list = queue(&["a", "b"], Repeat::Off);

        let urls = list
            .addresses(|id| {
                Ok(format!(
                    "https://music.example.com/rest/stream.view?id={id}"
                ))
            })
            .expect("every id resolves");
        assert_eq!(
            urls,
            vec![
                "https://music.example.com/rest/stream.view?id=a",
                "https://music.example.com/rest/stream.view?id=b",
            ]
        );

        // One song the server will not name stops the queue from being built, and says which.
        let error = list
            .addresses(|id| {
                if id == "b" {
                    Err("the keychain has no password".to_string())
                } else {
                    Ok("x".to_string())
                }
            })
            .unwrap_err();
        assert!(error.starts_with("b: "), "{error}");
    }

    #[test]
    fn a_queue_needs_songs_and_a_repeat_mode_it_understands() {
        assert!(checked_queue(ids(&["a", "b"]), "all").is_ok());
        assert_eq!(
            checked_queue(ids(&["a"]), "off").unwrap().len(),
            1,
            "the order is kept as given"
        );

        assert!(checked_queue(ids(&[]), "off").is_err());
        assert!(checked_queue(ids(&["a", ""]), "off").is_err());
        assert!(checked_queue(ids(&["a", "  "]), "off").is_err());
        let error = checked_queue(ids(&["a"]), "forever").unwrap_err();
        assert!(error.contains("forever"), "{error}");

        // Addresses never enter the queue: the page sends ids only, and the refusal does not
        // echo a URL or credential back.
        let error = checked_queue(
            ids(&["https://alex:hunter2@music.example/rest/stream?id=a"]),
            "off",
        )
        .unwrap_err();
        assert!(error.contains("song ids only"), "{error}");
        assert!(!error.contains("hunter2"), "{error}");
        assert!(checked_queue(ids(&["ll:abc123"]), "off").is_ok());
    }

    #[test]
    fn a_play_index_is_checked_against_the_order_that_was_handed_over() {
        let list = checked_queue(ids(&["a", "b"]), "off").unwrap();

        assert_eq!(checked_index(&list, 0), Ok(0));
        assert_eq!(checked_index(&list, 1), Ok(1));
        // The page has no business starting a song it never sent.
        let error = checked_index(&list, 2).unwrap_err();
        assert!(error.contains("queue of 2"), "{error}");
    }

    #[test]
    fn a_seek_is_a_finite_position_and_a_volume_is_clamped() {
        assert_eq!(checked_seconds(0.0), Ok(0.0));
        assert_eq!(checked_seconds(12.5), Ok(12.5));
        assert!(checked_seconds(-1.0).is_err());
        assert!(checked_seconds(f64::NAN).is_err());
        assert!(checked_seconds(f64::INFINITY).is_err());

        assert_eq!(checked_volume(0.5), Ok(0.5));
        assert_eq!(checked_volume(-2.0), Ok(0.0));
        assert_eq!(checked_volume(9.0), Ok(1.0));
        assert!(checked_volume(f64::NAN).is_err());
    }

    #[test]
    fn a_skip_direction_is_one_of_two_values() {
        assert_eq!(checked_direction(1), Ok(true));
        assert_eq!(checked_direction(-1), Ok(false));
        for wrong in [0, 2, -7] {
            assert!(checked_direction(wrong).is_err(), "{wrong}");
        }
    }

    #[test]
    fn the_events_are_the_shape_the_page_listens_for() {
        let value = |event: Event| serde_json::to_value(event).expect("an event serialises");

        // Internal tag: the page switches on `kind` and nothing else.
        assert_eq!(
            value(Event::Track { index: 3 }),
            serde_json::json!({ "kind": "track", "index": 3 })
        );
        assert_eq!(
            value(Event::Position {
                position: 12.5,
                duration: 200.0
            }),
            serde_json::json!({ "kind": "position", "position": 12.5, "duration": 200.0 })
        );
        assert_eq!(
            value(Event::Playing { playing: true }),
            serde_json::json!({ "kind": "playing", "playing": true })
        );
        assert_eq!(value(Event::Ended), serde_json::json!({ "kind": "ended" }));
        assert_eq!(
            value(Event::Error {
                message: "the file is gone".to_string()
            }),
            serde_json::json!({ "kind": "error", "message": "the file is gone" })
        );
    }
}

/* ---- native playback planning (mode, metadata, remote commands, preload) ------- */

#[cfg(test)]
mod planning_tests {
    use super::*;

    fn ids(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    fn queue(values: &[&str], repeat: Repeat) -> Queue {
        Queue::new(ids(values), repeat)
    }

    #[test]
    fn a_queue_edit_keeps_the_current_song_when_it_is_still_in_the_order() {
        let mut list = queue(&["a", "b", "c"], Repeat::Off);
        list.play(1);

        assert!(list.replace(ids(&["c", "a", "b"]), Repeat::All));
        assert_eq!(list.at(), Some(2));
        assert_eq!(list.current_id(), Some("b"));
        assert_eq!(list.repeat(), Repeat::All);

        assert!(!list.replace(ids(&["x", "y"]), Repeat::Off));
        assert_eq!(list.at(), None);
        assert_eq!(list.current_id(), None);
    }

    #[test]
    fn preload_targets_are_at_most_three_following_slots() {
        let mut list = queue(&["a", "b", "c", "d", "e"], Repeat::Off);
        list.play(1);
        assert_eq!(preload_targets(&list, PRELOAD_LIMIT), vec![2, 3, 4]);

        list.play(4);
        assert_eq!(preload_targets(&list, PRELOAD_LIMIT), Vec::<usize>::new());
    }

    #[test]
    fn preload_targets_wrap_on_repeat_all_but_not_on_repeat_one() {
        let mut all = queue(&["a", "b", "c"], Repeat::All);
        all.play(2);
        assert_eq!(preload_targets(&all, PRELOAD_LIMIT), vec![0, 1, 2]);

        let mut one = queue(&["a", "b", "c"], Repeat::One);
        one.play(1);
        assert!(preload_targets(&one, PRELOAD_LIMIT).is_empty());
    }

    #[test]
    fn a_window_plan_bounds_preloads_and_rejects_a_stale_generation() {
        let mut list = queue(&["a", "b", "c", "d"], Repeat::Off);
        list.play(0);
        let mut planner = WindowPlanner::new();
        let first = planner.refresh(&list, false);
        assert_eq!(first.generation, 1);
        assert_eq!(first.current.as_ref().unwrap().index, 0);
        assert_eq!(
            first
                .upcoming
                .iter()
                .map(|entry| entry.index)
                .collect::<Vec<_>>(),
            vec![1, 2, 3]
        );
        assert!(first.upcoming.len() <= PRELOAD_LIMIT);
        assert!(planner.accepts(first.generation));

        assert_eq!(list.skip(true), Step::Next(1));
        let second = planner.refresh(&list, false);
        assert_eq!(second.generation, 2);
        assert!(second.generation > first.generation);
        assert!(!planner.accepts(first.generation));
        assert!(planner.accepts(second.generation));
        // A skipped item starts a new current slot, and the upcoming window rolls forward.
        assert_ne!(
            second.current.as_ref().unwrap().slot,
            first.current.as_ref().unwrap().slot
        );
        assert_eq!(
            second
                .upcoming
                .iter()
                .map(|entry| entry.index)
                .collect::<Vec<_>>(),
            vec![2, 3]
        );
    }

    #[test]
    fn queue_reorder_and_repeat_changes_refresh_the_window_without_reusing_stale_results() {
        let mut list = queue(&["a", "b", "c", "d"], Repeat::All);
        list.play(2);
        let mut planner = WindowPlanner::new();
        let wrapped = planner.refresh(&list, false);
        assert_eq!(
            wrapped
                .upcoming
                .iter()
                .map(|entry| entry.index)
                .collect::<Vec<_>>(),
            vec![3, 0, 1]
        );

        // Repeat change keeps the current slot but changes the upcoming plan and generation.
        list.set_repeat(Repeat::One);
        let one = planner.refresh(&list, true);
        assert_eq!(
            one.current.as_ref().unwrap().slot,
            wrapped.current.as_ref().unwrap().slot
        );
        assert!(one.upcoming.is_empty());
        assert!(!planner.accepts(wrapped.generation));

        // Reordering while keeping the current id keeps playing it but refreshes preloads.
        assert!(list.replace(ids(&["a", "b", "c", "d"]), Repeat::Off));
        let reordered = planner.refresh(&list, true);
        assert_eq!(
            reordered.current.as_ref().unwrap().slot,
            one.current.as_ref().unwrap().slot
        );
        assert_eq!(
            reordered
                .upcoming
                .iter()
                .map(|entry| entry.index)
                .collect::<Vec<_>>(),
            vec![3]
        );
        assert!(planner.accepts(reordered.generation));
        assert!(!planner.accepts(one.generation));
    }

    #[test]
    fn now_playing_publishes_display_metadata_for_the_current_song() {
        let mut list = queue(&["a", "b"], Repeat::Off);
        list.play(1);
        let info = TrackInfo {
            id: "b".to_string(),
            title: "Second Song".to_string(),
            artist: "The Artist".to_string(),
            album: "The Album".to_string(),
            album_artist: "The Album Artist".to_string(),
            duration: Some(203.5),
            artwork: Some("cover-b".to_string()),
        };
        let np = now_playing(&list, Some(&info), true, 12.0).expect("a current song");
        assert_eq!(np.id, "b");
        assert_eq!(np.index, 1);
        assert_eq!(np.queue_count, 2);
        assert_eq!(np.title, "Second Song");
        assert_eq!(np.artist.as_deref(), Some("The Artist"));
        assert_eq!(np.album.as_deref(), Some("The Album"));
        assert_eq!(np.album_artist.as_deref(), Some("The Album Artist"));
        assert_eq!(np.duration, Some(203.5));
        assert_eq!(np.artwork.as_deref(), Some("cover-b"));
        assert!(np.playing);
        assert_eq!(np.position, 12.0);

        let missing = now_playing(&list, None, false, 0.0).expect("still a current song");
        assert_eq!(missing.id, "b");
        assert_eq!(missing.title, "b");
        assert_eq!(missing.artist, None);
        assert_eq!(missing.album_artist, None);
        assert_eq!(missing.index, 1);
        assert_eq!(missing.queue_count, 2);
    }

    #[test]
    fn remote_commands_route_to_the_same_queue_rules_as_the_page() {
        let mut one = queue(&["a", "b"], Repeat::One);
        one.play(0);

        assert_eq!(
            parse_remote_command("nextTrack", None).unwrap(),
            RemoteCommand::Next
        );
        assert!(matches!(
            apply_remote(&mut one, &RemoteCommand::Next).unwrap(),
            RemoteEffect::Skip(Step::Next(1))
        ));
        // A headset next press moves on even under repeat-one, exactly like the on-screen button.
        assert_eq!(one.at(), Some(1));

        let mut off = queue(&["a", "b"], Repeat::Off);
        off.play(0);
        assert!(matches!(
            apply_remote(&mut off, &RemoteCommand::Previous).unwrap(),
            RemoteEffect::Skip(Step::Repeat(0))
        ));
        assert_eq!(off.at(), Some(0));

        assert_eq!(
            parse_remote_command("changePlaybackPosition", Some(15.0)).unwrap(),
            RemoteCommand::Seek(15.0)
        );
        assert_eq!(
            apply_remote(&mut off, &RemoteCommand::Play).unwrap(),
            RemoteEffect::Play
        );
        assert_eq!(
            apply_remote(&mut off, &RemoteCommand::Pause).unwrap(),
            RemoteEffect::Pause
        );
        assert_eq!(
            apply_remote(&mut off, &RemoteCommand::TogglePlayPause).unwrap(),
            RemoteEffect::Toggle
        );
    }

    #[test]
    fn remote_commands_refuse_bad_names_and_positions() {
        assert!(parse_remote_command("skipToEnd", None).is_err());
        assert!(parse_remote_command("play", None).is_ok());
        assert!(parse_remote_command("changePlaybackPosition", None).is_err());
        assert!(parse_remote_command("changePlaybackPosition", Some(-3.0)).is_err());
        assert!(parse_remote_command("changePlaybackPosition", Some(f64::NAN)).is_err());
    }
}
