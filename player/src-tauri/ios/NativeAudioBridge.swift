import AVFoundation
import Foundation
import MediaPlayer

// The iOS side of the native audio bridge. Rust (`native_audio.rs`) owns the queue rules,
// resolves each upcoming item (kept copy first, local library, authenticated stream), and calls
// these C entry points with a bounded window: the current item plus at most the next three.
// This class owns the AVAudioSession, the AVQueuePlayer, Now Playing metadata and remote
// command forwarding. Nothing here receives a page URL or stores one in page state; URLs stay
// inside the player's memory.

typealias NativeAudioCallback = @convention(c) (UnsafePointer<CChar>) -> Void

private let maximumWindow = 4 // current + next three

final class NativeAudioPlayer {
    static let shared = NativeAudioPlayer()

    private var sessionReady = false
    private var callback: NativeAudioCallback?
    private var player: AVQueuePlayer?
    private var repeatMode = "off"
    private var currentIndex: Int?
    private var itemIndices: [ObjectIdentifier: Int] = [:]
    private var itemUrls: [ObjectIdentifier: String] = [:]
    private var metadata: [Int: [String: Any]] = [:]
    private var orderedIndices: [Int] = []
    private var timeObserver: Any?
    private var currentObservation: NSKeyValueObservation?
    private var endObservers: [NSObjectProtocol] = []
    private var sessionObservers: [NSObjectProtocol] = []
    private var lastPlayingSent: Bool?

    private init() {}

    private func onMain<T>(_ work: () -> T) -> T {
        if Thread.isMainThread {
            return work()
        }
        return DispatchQueue.main.sync(execute: work)
    }

    func configure(_ callback: NativeAudioCallback) -> Int32 {
        onMain {
            self.callback = callback
            if self.sessionReady {
                return Int32(0)
            }
            do {
                let session = AVAudioSession.sharedInstance()
                try session.setCategory(.playback, mode: .default, options: [.allowBluetoothA2DP])
                try session.setActive(true)
            } catch {
                return Int32(1)
            }
            self.sessionReady = true
            self.installRemoteCommands()
            self.installSessionObservers()
            return Int32(0)
        }
    }

    private func send(_ fields: [String: Any]) {
        guard let callback = self.callback,
              let data = try? JSONSerialization.data(withJSONObject: fields),
              let text = String(data: data, encoding: .utf8)
        else { return }
        text.withCString { callback($0) }
    }

    private func sendPosition(_ player: AVPlayer) {
        let position = player.currentTime().seconds
        let duration = player.currentItem?.duration.seconds ?? 0
        guard position.isFinite, duration.isFinite, duration > 0 else { return }
        self.send([
            "kind": "position",
            "position": position,
            "duration": duration,
        ])
        self.updateNowPlaying(position: position, duration: duration)
    }

    private func installRemoteCommands() {
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.isEnabled = true
        center.pauseCommand.isEnabled = true
        center.togglePlayPauseCommand.isEnabled = true
        center.nextTrackCommand.isEnabled = true
        center.previousTrackCommand.isEnabled = true
        center.changePlaybackPositionCommand.isEnabled = true
        center.playCommand.addTarget { [weak self] _ in
            self?.send(["kind": "remote", "command": "play"])
            return .success
        }
        center.pauseCommand.addTarget { [weak self] _ in
            self?.send(["kind": "remote", "command": "pause"])
            return .success
        }
        center.togglePlayPauseCommand.addTarget { [weak self] _ in
            self?.send(["kind": "remote", "command": "togglePlayPause"])
            return .success
        }
        center.nextTrackCommand.addTarget { [weak self] _ in
            self?.send(["kind": "remote", "command": "nextTrack"])
            return .success
        }
        center.previousTrackCommand.addTarget { [weak self] _ in
            self?.send(["kind": "remote", "command": "previousTrack"])
            return .success
        }
        center.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let position = (event as? MPChangePlaybackPositionCommandEvent)?.positionTime
            else { return .commandFailed }
            self?.send([
                "kind": "remote",
                "command": "changePlaybackPosition",
                "position": position,
            ])
            return .success
        }
    }

    private func installSessionObservers() {
        let center = NotificationCenter.default
        self.sessionObservers.append(center.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: nil,
            queue: .main
        ) { [weak self] notification in
            guard let self,
                  let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw)
            else { return }
            if type == .began {
                self.send(["kind": "playing", "playing": false])
            } else if type == .ended,
                      let optionsRaw = notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt {
                let options = AVAudioSession.InterruptionOptions(rawValue: optionsRaw)
                if options.contains(.shouldResume) {
                    self.player?.play()
                    self.send(["kind": "playing", "playing": true])
                }
            }
        })
        self.sessionObservers.append(center.addObserver(
            forName: AVAudioSession.routeChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] notification in
            guard let self,
                  let raw = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
                  let reason = AVAudioSession.RouteChangeReason(rawValue: raw)
            else { return }
            // An unplugged output stops the sound instead of silently moving to the speaker.
            if reason == .oldDeviceUnavailable {
                self.player?.pause()
                self.send(["kind": "playing", "playing": false])
            }
        })
    }

    private func makeItem(from info: [String: Any]) -> AVPlayerItem? {
        guard let urlText = info["url"] as? String,
              let url = URL(string: urlText),
              let index = info["index"] as? Int
        else { return nil }
        let item = AVPlayerItem(url: url)
        let key = ObjectIdentifier(item)
        self.itemIndices[key] = index
        self.itemUrls[key] = urlText
        let observer = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self, weak item] _ in
            guard let self, let item else { return }
            self.handleItemEnded(item)
        }
        self.endObservers.append(observer)
        return item
    }

    private func handleItemEnded(_ item: AVPlayerItem) {
        guard let current = self.player?.currentItem, current === item,
              let index = self.itemIndices[ObjectIdentifier(item)]
        else { return }
        if self.repeatMode == "one" {
            self.player?.seek(to: .zero)
            self.player?.play()
            self.send(["kind": "position", "position": 0.0, "duration": item.duration.seconds.isFinite ? item.duration.seconds : 0.0])
            self.updateNowPlaying(position: 0.0, duration: item.duration.seconds.isFinite ? item.duration.seconds : 0.0)
            return
        }
        guard let position = self.orderedIndices.firstIndex(of: index),
              position + 1 < self.orderedIndices.count
        else {
            // The last preloaded item finished. Rust decides whether repeat-all wraps, repeat-one
            // replays, or playback stops.
            self.lastPlayingSent = false
            self.send(["kind": "ended"])
            return
        }
        // AVQueuePlayer advances to the next preloaded item itself; the `currentItem` observer
        // reports that one `track` event.
    }

    private func installPlayerIfNeeded() -> AVQueuePlayer {
        if let player = self.player {
            return player
        }
        let player = AVQueuePlayer()
        player.actionAtItemEnd = .advance
        player.automaticallyWaitsToMinimizeStalling = false
        self.player = player
        self.timeObserver = player.addPeriodicTimeObserver(
            forInterval: CMTime(seconds: 0.5, preferredTimescale: 600),
            queue: .main
        ) { [weak self, weak player] _ in
            guard let self, let player else { return }
            self.sendPosition(player)
        }
        self.currentObservation = player.observe(\.currentItem, options: [.new]) { [weak self] player, _ in
            guard let self, let item = player.currentItem,
                  let index = self.itemIndices[ObjectIdentifier(item)]
            else { return }
            if self.currentIndex != index {
                self.currentIndex = index
                self.send(["kind": "track", "index": index])
                self.updateNowPlayingFromMetadata(index: index)
            }
        }
        return player
    }

    func load(_ payload: [String: Any]) -> Int32 {
        onMain {
            let repeatValue = payload["repeat"] as? String ?? "off"
            let playing = payload["playing"] as? Bool ?? false
            let requestedCurrent = payload["current"] as? Int
            let position = payload["position"] as? Double ?? 0.0
            var items: [[String: Any]] = []
            if let raw = payload["items"] as? [[String: Any]] {
                items = raw
            }
            if items.count > maximumWindow {
                items = Array(items.prefix(maximumWindow))
            }
            // Metadata table is small: only the items in the bounded window.
            for entry in items {
                guard let index = entry["index"] as? Int else { continue }
                self.metadata[index] = entry
            }
            self.repeatMode = repeatValue
            self.orderedIndices = items.compactMap { $0["index"] as? Int }
            guard let current = requestedCurrent ?? self.orderedIndices.first,
                  let first = items.first(where: { ($0["index"] as? Int) == current }),
                  let firstUrl = first["url"] as? String
            else {
                return Int32(1)
            }
            let player = self.installPlayerIfNeeded()
            let sameCurrent = player.currentItem != nil
                && self.currentIndex == current
                && player.currentItem.flatMap { self.itemUrls[ObjectIdentifier($0)] } == firstUrl
            if sameCurrent {
                // Keep the playing item untouched; replace only queued upcoming items.
                let existing = player.items()
                if existing.count > 1 {
                    for item in existing.dropFirst() {
                        player.remove(item)
                    }
                }
                let ordered = Array(items.dropFirst())
                for entry in ordered {
                    if let item = self.makeItem(from: entry) {
                        player.insert(item, after: nil)
                    }
                }
                if playing && player.timeControlStatus != .playing {
                    player.play()
                } else if !playing && player.timeControlStatus == .playing {
                    player.pause()
                }
            } else {
                player.pause()
                player.removeAllItems()
                self.currentIndex = current
                for entry in items {
                    if let item = self.makeItem(from: entry) {
                        player.insert(item, after: nil)
                    }
                }
                if position > 0 {
                    player.seek(to: CMTime(seconds: position, preferredTimescale: 600))
                }
                if playing {
                    player.play()
                }
                self.updateNowPlayingFromMetadata(index: current, position: position, playing: playing)
            }
            if self.lastPlayingSent != playing {
                self.lastPlayingSent = playing
            }
            return Int32(0)
        }
    }

    func resume() -> Int32 {
        onMain {
            guard let player = self.player else { return Int32(1) }
            do {
                try AVAudioSession.sharedInstance().setActive(true)
            } catch {
                return Int32(1)
            }
            player.play()
            self.send(["kind": "playing", "playing": true])
            self.updateNowPlayingFromMetadata(index: self.currentIndex ?? -1)
            return Int32(0)
        }
    }

    func pause() -> Int32 {
        onMain {
            guard let player = self.player else { return Int32(1) }
            player.pause()
            self.send(["kind": "playing", "playing": false])
            if let index = self.currentIndex {
                self.updateNowPlayingFromMetadata(index: index, playing: false)
            }
            return Int32(0)
        }
    }

    func seek(_ seconds: Double) -> Int32 {
        onMain {
            guard let player = self.player, seconds.isFinite, seconds >= 0 else {
                return Int32(1)
            }
            player.seek(to: CMTime(seconds: seconds, preferredTimescale: 600))
            self.updateNowPlayingFromMetadata(index: self.currentIndex ?? -1, position: seconds)
            return Int32(0)
        }
    }

    func volume(_ value: Double) -> Int32 {
        onMain {
            guard let player = self.player, value.isFinite else { return Int32(1) }
            player.volume = Float(max(0.0, min(1.0, value)))
            return Int32(0)
        }
    }

    func mute(_ muted: Bool) -> Int32 {
        onMain {
            guard let player = self.player else { return Int32(1) }
            player.isMuted = muted
            return Int32(0)
        }
    }

    func stop() -> Int32 {
        onMain {
            self.player?.pause()
            self.player?.removeAllItems()
            self.currentIndex = nil
            self.orderedIndices = []
            self.metadata = [:]
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
            self.send(["kind": "ended"])
            return Int32(0)
        }
    }

    private func updateNowPlayingFromMetadata(
        index: Int,
        position: Double? = nil,
        playing: Bool? = nil
    ) {
        let entry = self.metadata[index] ?? [:]
        let playerPlaying = playing ?? (self.player?.timeControlStatus == .playing)
        let elapsed = position ?? self.player?.currentTime().seconds ?? 0.0
        var duration = (entry["duration"] as? Double) ?? 0.0
        if duration <= 0, let itemDuration = self.player?.currentItem?.duration.seconds,
           itemDuration.isFinite {
            duration = itemDuration
        }
        self.updateNowPlaying(
            title: entry["title"] as? String ?? "",
            artist: entry["artist"] as? String ?? "",
            album: entry["album"] as? String ?? "",
            position: elapsed.isFinite ? elapsed : 0.0,
            duration: duration.isFinite ? duration : 0.0,
            playing: playerPlaying
        )
    }

    private func updateNowPlaying(position: Double, duration: Double) {
        let index = self.currentIndex ?? -1
        let entry = self.metadata[index] ?? [:]
        let playing = self.player?.timeControlStatus == .playing
        self.updateNowPlaying(
            title: entry["title"] as? String ?? "",
            artist: entry["artist"] as? String ?? "",
            album: entry["album"] as? String ?? "",
            position: position.isFinite ? position : 0.0,
            duration: duration.isFinite ? duration : 0.0,
            playing: playing
        )
    }

    private func updateNowPlaying(
        title: String,
        artist: String,
        album: String,
        position: Double,
        duration: Double,
        playing: Bool
    ) {
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: title,
            MPMediaItemPropertyArtist: artist,
            MPMediaItemPropertyAlbumTitle: album,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: position,
            MPNowPlayingInfoPropertyPlaybackRate: playing ? 1.0 : 0.0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
        ]
        if duration > 0 {
            info[MPMediaItemPropertyPlaybackDuration] = duration
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }
}

@_cdecl("hl_native_audio_configure")
func hlNativeAudioConfigure(_ callback: NativeAudioCallback) -> Int32 {
    return NativeAudioPlayer.shared.configure(callback)
}

@_cdecl("hl_native_audio_load")
func hlNativeAudioLoad(_ json: UnsafePointer<CChar>?) -> Int32 {
    guard let json,
          let data = String(cString: json).data(using: .utf8),
          let object = try? JSONSerialization.jsonObject(with: data),
          let payload = object as? [String: Any]
    else { return Int32(1) }
    return NativeAudioPlayer.shared.load(payload)
}

@_cdecl("hl_native_audio_resume")
func hlNativeAudioResume() -> Int32 {
    return NativeAudioPlayer.shared.resume()
}

@_cdecl("hl_native_audio_pause")
func hlNativeAudioPause() -> Int32 {
    return NativeAudioPlayer.shared.pause()
}

@_cdecl("hl_native_audio_seek")
func hlNativeAudioSeek(_ seconds: Double) -> Int32 {
    return NativeAudioPlayer.shared.seek(seconds)
}

@_cdecl("hl_native_audio_volume")
func hlNativeAudioVolume(_ volume: Double) -> Int32 {
    return NativeAudioPlayer.shared.volume(volume)
}

@_cdecl("hl_native_audio_mute")
func hlNativeAudioMute(_ muted: Int32) -> Int32 {
    return NativeAudioPlayer.shared.mute(muted != 0)
}

@_cdecl("hl_native_audio_stop")
func hlNativeAudioStop() -> Int32 {
    return NativeAudioPlayer.shared.stop()
}
