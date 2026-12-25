//! CarPlay Phase 2 skeleton: pure command, read and reconciliation rules.
//!
//! The CarPlay templates themselves are Phase 2 UI and stay behind the guarded scene build flag;
//! this module is the host-testable contract they will sit on. CarPlay is not a second player:
//! a car row tap moves the shared native queue, and when the phone page wakes it adopts the
//! native queue state rather than re-pushing an older order. Reads come from the same native
//! queue and plain display metadata the platform player already holds.

use std::collections::HashMap;

use serde_json::{json, Value};

use crate::native_queue::{
    apply_remote, checked_index, parse_remote_command, Queue, RemoteCommand, RemoteEffect, Repeat,
    TrackInfo,
};

/// A command arriving from the CarPlay scene delegate. Transport commands reuse the exact names
/// and rules as the lock screen/head-unit remote channel; `jump` selects a queue row.
#[derive(Clone, PartialEq, Debug)]
pub enum CarPlayCommand {
    Jump(usize),
    Remote(RemoteCommand),
}

/// What the command did to the shared queue.
#[derive(Clone, PartialEq, Debug)]
pub enum CarPlayEffect {
    Jump(usize),
    Remote(RemoteEffect),
}

/// Parse one command payload. Unknown names and bad positions are refused, never guessed.
pub fn parse_command(value: &Value) -> Result<CarPlayCommand, String> {
    let name = value.get("command").and_then(Value::as_str).unwrap_or("");
    if name == "jump" {
        let index = value
            .get("index")
            .and_then(Value::as_u64)
            .ok_or_else(|| "A jump needs a row index".to_string())?;
        return Ok(CarPlayCommand::Jump(index as usize));
    }
    let position = value.get("position").and_then(Value::as_f64);
    parse_remote_command(name, position).map(CarPlayCommand::Remote)
}

/// Apply a command to the shared native queue.
pub fn apply_command(queue: &mut Queue, command: &CarPlayCommand) -> Result<CarPlayEffect, String> {
    match command {
        CarPlayCommand::Jump(index) => {
            checked_index(queue, *index)?;
            queue.play(*index);
            Ok(CarPlayEffect::Jump(*index))
        }
        CarPlayCommand::Remote(remote) => apply_remote(queue, remote).map(CarPlayEffect::Remote),
    }
}

/// A snapshot of the phone page's queue state, kept by the page for painting.
#[derive(Clone, PartialEq, Debug)]
pub struct QueueState {
    pub ids: Vec<String>,
    pub current: Option<String>,
    pub repeat: Repeat,
    pub playing: bool,
    pub position: f64,
}

impl QueueState {
    pub fn from_queue(queue: &Queue, playing: bool, position: f64) -> QueueState {
        QueueState {
            ids: queue.ids().to_vec(),
            current: queue.current_id().map(str::to_string),
            repeat: queue.repeat(),
            playing,
            position,
        }
    }
}

/// The native queue owns the order and playhead. When a page wakes from suspension (possibly
/// after a CarPlay jump) it adopts this state rather than re-pushing its stale copy.
pub fn reconcile_on_resume(page: &QueueState, native: &QueueState) -> QueueState {
    let _ = page;
    native.clone()
}

/// The plain read a CarPlay scene gets: queue rows in native order with display metadata and the
/// current row. Addresses and credentials do not exist in `TrackInfo`.
pub fn snapshot_value(
    queue: &Queue,
    tracks: &HashMap<String, TrackInfo>,
    playing: bool,
    position: f64,
) -> Value {
    let rows: Vec<Value> = queue
        .ids()
        .iter()
        .enumerate()
        .map(|(index, id)| {
            let info = tracks.get(id);
            json!({
                "index": index,
                "id": id,
                "title": info.map(|entry| entry.title.clone()).unwrap_or_else(|| id.clone()),
                "artist": info.map(|entry| entry.artist.clone()).unwrap_or_default(),
                "album": info.map(|entry| entry.album.clone()).unwrap_or_default(),
                "albumArtist": info.map(|entry| entry.album_artist.clone()).unwrap_or_default(),
                "duration": info
                    .and_then(|entry| entry.duration)
                    .filter(|value| value.is_finite() && *value >= 0.0)
                    .map(Value::from)
                    .unwrap_or(Value::Null),
                "artwork": info
                    .and_then(|entry| entry.artwork.clone())
                    .map(Value::from)
                    .unwrap_or(Value::Null),
            })
        })
        .collect();
    json!({
        "current": queue.at(),
        "repeat": queue.repeat().as_str(),
        "playing": playing,
        "position": position,
        "rows": rows,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    fn queue(values: &[&str], repeat: Repeat) -> Queue {
        Queue::new(ids(values), repeat)
    }

    fn track(id: &str, title: &str) -> TrackInfo {
        TrackInfo {
            id: id.to_string(),
            title: title.to_string(),
            artist: "The Artist".to_string(),
            album: "The Album".to_string(),
            album_artist: "The Album Artist".to_string(),
            duration: Some(200.0),
            artwork: Some(format!("cover-{id}")),
        }
    }

    #[test]
    fn a_carplay_jump_while_the_page_is_hidden_is_adopted_on_resume() {
        let mut list = queue(&["a", "b", "c"], Repeat::Off);
        list.play(0);
        let page = QueueState::from_queue(&list, true, 5.0);

        let command = parse_command(&json!({ "command": "jump", "index": 2 })).unwrap();
        assert_eq!(
            apply_command(&mut list, &command).unwrap(),
            CarPlayEffect::Jump(2)
        );
        assert_eq!(list.at(), Some(2));
        assert_eq!(list.current_id(), Some("c"));

        let native = QueueState::from_queue(&list, true, 0.0);
        let resumed = reconcile_on_resume(&page, &native);
        assert_ne!(page.current.as_deref(), resumed.current.as_deref());
        assert_eq!(resumed.current.as_deref(), Some("c"));
        assert_eq!(resumed.ids, ids(&["a", "b", "c"]));
        assert_eq!(resumed.position, 0.0);
    }

    #[test]
    fn a_phone_queue_edit_while_carplay_is_open_updates_the_carplay_read() {
        let mut list = queue(&["a", "b", "c"], Repeat::Off);
        list.play(1);
        let mut tracks = HashMap::new();
        tracks.insert("a".to_string(), track("a", "First"));
        tracks.insert("b".to_string(), track("b", "Second"));
        tracks.insert("c".to_string(), track("c", "Third"));

        let before = snapshot_value(&list, &tracks, true, 30.0);
        assert_eq!(before["current"], 1);
        assert_eq!(before["rows"][1]["id"], "b");
        assert_eq!(before["rows"][1]["title"], "Second");

        // The phone reorders the queue and turns repeat-all on while the car is showing it.
        assert!(list.replace(ids(&["c", "a", "b"]), Repeat::All));
        assert_eq!(list.at(), Some(2));
        let after = snapshot_value(&list, &tracks, true, 30.0);
        assert_eq!(after["repeat"], "all");
        assert_eq!(after["current"], 2);
        assert_eq!(after["rows"][0]["id"], "c");
        assert_eq!(after["rows"][1]["id"], "a");
        assert_eq!(after["rows"][2]["id"], "b");
        assert_eq!(after["rows"][2]["title"], "Second");
        assert_eq!(after["rows"][2]["albumArtist"], "The Album Artist");
        assert_eq!(after["rows"][2]["artwork"], "cover-b");
        // The page's copy of the queue still reflects the edit; CarPlay reads the same order.
        let page = QueueState::from_queue(&list, true, 30.0);
        assert_eq!(page.current.as_deref(), Some("b"));
        assert_eq!(page.ids, ids(&["c", "a", "b"]));

        // A row tap then jumps inside the new order.
        let command = parse_command(&json!({ "command": "jump", "index": 0 })).unwrap();
        apply_command(&mut list, &command).unwrap();
        assert_eq!(list.current_id(), Some("c"));
    }

    #[test]
    fn transport_commands_reuse_remote_rules_and_bad_input_is_refused() {
        let mut one = queue(&["a", "b"], Repeat::One);
        one.play(0);
        let next = parse_command(&json!({ "command": "nextTrack" })).unwrap();
        assert_eq!(
            apply_command(&mut one, &next).unwrap(),
            CarPlayEffect::Remote(RemoteEffect::Skip(crate::native_queue::Step::Next(1)))
        );
        assert_eq!(one.at(), Some(1));

        let seek = parse_command(&json!({ "command": "changePlaybackPosition", "position": 15.5 }))
            .unwrap();
        assert_eq!(
            apply_command(&mut one, &seek).unwrap(),
            CarPlayEffect::Remote(RemoteEffect::Seek(15.5))
        );
        assert!(parse_command(&json!({ "command": "jump" })).is_err());
        assert!(parse_command(&json!({ "command": "skipToEnd" })).is_err());
        let mut empty = queue(&[], Repeat::Off);
        assert!(apply_command(&mut empty, &CarPlayCommand::Jump(0)).is_err());
        assert!(apply_command(&mut one, &CarPlayCommand::Jump(9)).is_err());
    }

    #[test]
    fn a_snapshot_without_metadata_uses_the_id_and_no_fake_art() {
        let mut list = queue(&["a"], Repeat::Off);
        list.play(0);
        let snapshot = snapshot_value(&list, &HashMap::new(), false, 0.0);
        assert_eq!(snapshot["current"], 0);
        assert_eq!(snapshot["playing"], false);
        assert_eq!(snapshot["rows"][0]["title"], "a");
        assert_eq!(snapshot["rows"][0]["artist"], "");
        assert_eq!(snapshot["rows"][0]["artwork"], Value::Null);
    }
}
