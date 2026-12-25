import AVFoundation
import Foundation
import MediaPlayer
import UIKit
#if CARPLAY_SCENE
import CarPlay
#endif

#if CARPLAY_SCENE
@_silgen_name("hl_native_carplay_command")
private func hlNativeCarPlayCommand(_ message: UnsafePointer<CChar>) -> Int32

private typealias CarPlayReadCallback = @convention(c) (UnsafePointer<CChar>) -> Void

@_silgen_name("hl_native_carplay_snapshot")
private func hlNativeCarPlaySnapshot(_ callback: CarPlayReadCallback)

private var carPlaySnapshotHandler: (([String: Any]?) -> Void)?

private let carPlaySnapshotCallback: CarPlayReadCallback = { pointer in
    let data = String(cString: pointer).data(using: .utf8)
    let object = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
    carPlaySnapshotHandler?(object)
}
#endif

// The iOS side of the native audio bridge. Rust (`native_audio.rs`) owns the queue rules,
// resolves each upcoming item (kept copy first, local library, authenticated stream), and calls
// these C entry points with a bounded window: the current item plus at most the next three.
// This class owns the AVAudioSession, the AVQueuePlayer, Now Playing metadata and remote
// command forwarding. Nothing here receives a page URL or stores one in page state; addresses
// stay inside the player's memory.
//
// Now Playing state is derived from `AVQueuePlayer.timeControlStatus`, never from the desired
// play flag: while the player is waiting for data it reports paused, not playing.

typealias NativeAudioCallback = @convention(c) (UnsafePointer<CChar>) -> Void

private let maximumWindow = 4 // current + next three

final class NativeAudioPlayer {
    static let shared = NativeAudioPlayer()

    private var sessionReady = false
    private var callback: NativeAudioCallback?
    private var player: AVQueuePlayer?
    private var repeatMode = "off"
    private var currentIndex: Int?
    private var queueCount = 0
    private var itemIndices: [ObjectIdentifier: Int] = [:]
    private var itemUrls: [ObjectIdentifier: String] = [:]
    private var itemEndObservers: [ObjectIdentifier: NSObjectProtocol] = [:]
    private var itemStatusObservations: [ObjectIdentifier: NSKeyValueObservation] = [:]
    /// Where each item sits in `orderedIndices`, by identity, so duplicate ids across a
    /// repeat-all preload window cannot be confused with the first occurrence.
    private var itemPositions: [ObjectIdentifier: Int] = [:]
    private var metadata: [Int: [String: Any]] = [:]
    private var orderedIndices: [Int] = []
    /// How many items this preload window actually created (some entries can fail to build),
    /// used to tell when the last loaded item has ended.
    private var windowCount = 0
    private var artworkCache: [String: MPMediaItemArtwork] = [:]
    private var failedArtwork: Set<String> = []
    private var artworkTask: URLSessionDataTask?
    private var artworkRequested: String?
    private var currentArtwork: String?
    private var wasPlayingBeforeInterruption = false
    private var timeObserver: Any?
    private var currentObservation: NSKeyValueObservation?
    private var playbackObservation: NSKeyValueObservation?
    private var sessionObservers: [NSObjectProtocol] = []
    private var lastPlayingSent: Bool?
    #if CARPLAY_SCENE
    private weak var carPlayInterface: CPInterfaceController?
    #endif

    private init() {}

    private func onMain<T>(_ work: () -> T) -> T {
        if Thread.isMainThread {
            return work()
        }
        return DispatchQueue.main.sync(execute: work)
    }

    private var isActuallyPlaying: Bool {
        self.player?.timeControlStatus == .playing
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
        let itemDuration = player.currentItem?.duration.seconds ?? 0
        var duration = itemDuration.isFinite ? itemDuration : 0
        if duration <= 0, let index = self.currentIndex {
            let metadataDuration = self.metadata[index]?["duration"] as? Double ?? 0
            if metadataDuration.isFinite { duration = metadataDuration }
        }
        guard position.isFinite, duration.isFinite, duration > 0 else { return }
        self.send([
            "kind": "position",
            "position": position,
            "duration": duration,
        ])
        self.updateNowPlaying(position: position, duration: duration)
    }

    private var canSkipForward: Bool {
        let index = self.currentIndex ?? -1
        guard index >= 0 else { return false }
        let count = self.queueCount > 0 ? self.queueCount : self.orderedIndices.count
        return index + 1 < count || self.repeatMode == "all"
    }

    private func updateRemoteCommands() {
        let center = MPRemoteCommandCenter.shared()
        let hasTrack = self.currentIndex != nil
        center.playCommand.isEnabled = hasTrack
        center.pauseCommand.isEnabled = hasTrack
        center.togglePlayPauseCommand.isEnabled = hasTrack
        center.changePlaybackPositionCommand.isEnabled = hasTrack
        center.previousTrackCommand.isEnabled = hasTrack
        center.nextTrackCommand.isEnabled = hasTrack && self.canSkipForward
    }

    private func installRemoteCommands() {
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.addTarget { [weak self] _ in
            guard let self, self.currentIndex != nil else { return .commandFailed }
            self.send(["kind": "remote", "command": "play"])
            return .success
        }
        center.pauseCommand.addTarget { [weak self] _ in
            guard let self, self.currentIndex != nil else { return .commandFailed }
            self.send(["kind": "remote", "command": "pause"])
            return .success
        }
        center.togglePlayPauseCommand.addTarget { [weak self] _ in
            guard let self, self.currentIndex != nil else { return .commandFailed }
            self.send(["kind": "remote", "command": "togglePlayPause"])
            return .success
        }
        center.nextTrackCommand.addTarget { [weak self] _ in
            guard let self, self.currentIndex != nil, self.canSkipForward else { return .commandFailed }
            self.send(["kind": "remote", "command": "nextTrack"])
            return .success
        }
        center.previousTrackCommand.addTarget { [weak self] _ in
            guard let self, self.currentIndex != nil else { return .commandFailed }
            self.send(["kind": "remote", "command": "previousTrack"])
            return .success
        }
        center.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let self, self.currentIndex != nil,
                  let position = (event as? MPChangePlaybackPositionCommandEvent)?.positionTime,
                  position.isFinite, position >= 0
            else { return .commandFailed }
            self.send([
                "kind": "remote",
                "command": "changePlaybackPosition",
                "position": position,
            ])
            return .success
        }
        self.updateRemoteCommands()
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
                self.wasPlayingBeforeInterruption = self.isActuallyPlaying
                self.player?.pause()
                self.publishPlaybackState()
            } else if type == .ended,
                      let optionsRaw = notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt {
                let options = AVAudioSession.InterruptionOptions(rawValue: optionsRaw)
                let resume = options.contains(.shouldResume) && self.wasPlayingBeforeInterruption
                self.wasPlayingBeforeInterruption = false
                if resume {
                    try? AVAudioSession.sharedInstance().setActive(true)
                    self.player?.play()
                }
                self.publishPlaybackState()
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
            let wasPlaying = self.isActuallyPlaying
            let hasOutput = !AVAudioSession.sharedInstance().currentRoute.outputs.isEmpty
            // An unplugged or lost output stops the sound instead of silently moving to the speaker.
            if reason == .oldDeviceUnavailable || !hasOutput {
                self.player?.pause()
                self.publishPlaybackState()
            } else if wasPlaying {
                try? AVAudioSession.sharedInstance().setActive(true)
                self.player?.play()
                self.publishPlaybackState()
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
        self.itemEndObservers[key] = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self, weak item] _ in
            guard let self, let item else { return }
            self.handleItemEnded(item)
        }
        self.itemStatusObservations[key] = item.observe(\.status, options: [.new]) { [weak self, weak item] observed, _ in
            guard observed.status == .failed else { return }
            DispatchQueue.main.async {
                guard let self, let item, item.status == .failed else { return }
                if item === self.player?.currentItem {
                    self.haltForFailure()
                }
            }
        }
        return item
    }

    private func forgetItem(_ item: AVPlayerItem) {
        let key = ObjectIdentifier(item)
        if let observer = self.itemEndObservers.removeValue(forKey: key) {
            NotificationCenter.default.removeObserver(observer)
        }
        self.itemStatusObservations.removeValue(forKey: key)?.invalidate()
        self.itemPositions.removeValue(forKey: key)
        self.itemIndices.removeValue(forKey: key)
        self.itemUrls.removeValue(forKey: key)
    }

    private func forgetAllItems() {
        for observer in self.itemEndObservers.values {
            NotificationCenter.default.removeObserver(observer)
        }
        for observation in self.itemStatusObservations.values {
            observation.invalidate()
        }
        self.itemEndObservers = [:]
        self.itemStatusObservations = [:]
        self.itemPositions = [:]
        self.itemIndices = [:]
        self.itemUrls = [:]
        self.windowCount = 0
    }

    private func handleItemEnded(_ item: AVPlayerItem) {
        guard let index = self.itemIndices[ObjectIdentifier(item)], index == self.currentIndex,
              let position = self.itemPositions[ObjectIdentifier(item)]
        else { return }
        if self.repeatMode == "one" {
            self.player?.seek(to: .zero)
            self.player?.play()
            let duration = item.duration.seconds.isFinite ? item.duration.seconds : 0.0
            self.send(["kind": "position", "position": 0.0, "duration": duration])
            self.publishPlaybackState(position: 0.0)
            return
        }
        guard position + 1 < self.windowCount else {
            // The last preloaded item finished. Rust decides whether repeat-all wraps, repeat-one
            // replays, or playback stops; on stop Rust calls `halt` and clears the tag. We do not
            // require `currentItem === item` here: AVQueuePlayer may already have dropped it.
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
            DispatchQueue.main.async {
                guard let self, self.player === player, let item = player.currentItem,
                      let index = self.itemIndices[ObjectIdentifier(item)]
                else { return }
                if item.status == .failed {
                    self.haltForFailure()
                    return
                }
                if self.currentIndex != index {
                    self.currentIndex = index
                    self.send(["kind": "track", "index": index])
                    self.publishPlaybackState()
                    self.updateRemoteCommands()
                }
            }
        }
        // State comes from what the player is actually doing: waiting-to-start is not playing.
        self.playbackObservation = player.observe(\.timeControlStatus, options: [.new]) { [weak self] player, _ in
            DispatchQueue.main.async {
                guard let self, self.player === player else { return }
                self.publishPlaybackState()
            }
        }
        return player
    }

    func load(_ payload: [String: Any]) -> Int32 {
        onMain {
            let repeatValue = payload["repeat"] as? String ?? "off"
            let desiredPlaying = payload["playing"] as? Bool ?? false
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
            self.metadata = [:]
            for entry in items {
                guard let index = entry["index"] as? Int else { continue }
                self.metadata[index] = entry
            }
            self.repeatMode = repeatValue
            self.orderedIndices = items.compactMap { $0["index"] as? Int }
            self.queueCount = payload["queueCount"] as? Int ?? items.count
            guard let current = requestedCurrent ?? self.orderedIndices.first,
                  let first = items.first(where: { ($0["index"] as? Int) == current }),
                  let firstUrl = first["url"] as? String
            else {
                // Never leave the previous song's tag and items up after a refused window.
                self.halt(deactivateSession: false)
                return Int32(1)
            }
            self.failedArtwork.removeAll()
            let player = self.installPlayerIfNeeded()
            // Repeat-one must hold the item instead of letting AVQueuePlayer advance past it;
            // the didPlayToEnd observer seeks back to zero and plays it again.
            player.actionAtItemEnd = repeatValue == "one" ? .pause : .advance
            let sameCurrent = player.currentItem != nil
                && self.currentIndex == current
                && player.currentItem.flatMap { self.itemUrls[ObjectIdentifier($0)] } == firstUrl
            if sameCurrent {
                // Keep the playing item untouched; replace only queued upcoming items.
                let existing = player.items()
                var nextPosition = 0
                if let kept = existing.first {
                    self.itemPositions[ObjectIdentifier(kept)] = 0
                    nextPosition = 1
                }
                if existing.count > 1 {
                    for item in existing.dropFirst() {
                        self.forgetItem(item)
                        player.remove(item)
                    }
                }
                for entry in items.dropFirst() {
                    if let item = self.makeItem(from: entry) {
                        self.itemPositions[ObjectIdentifier(item)] = nextPosition
                        nextPosition += 1
                        player.insert(item, after: nil)
                    }
                }
                self.windowCount = nextPosition
                if desiredPlaying {
                    // A one-song repeat-all wraps back to the same current item after it ended;
                    // restart it from zero rather than calling play() on a finished item.
                    if let currentItem = player.currentItem {
                        let total = currentItem.duration.seconds
                        let now = player.currentTime().seconds
                        if total.isFinite, total > 0, now.isFinite, now >= total - 0.25 {
                            player.seek(to: .zero)
                        }
                    }
                    if player.timeControlStatus != .playing {
                        player.play()
                    }
                } else {
                    player.pause()
                }
                self.publishPlaybackState()
            } else {
                player.pause()
                self.forgetAllItems()
                player.removeAllItems()
                let made: [(Int, AVPlayerItem)] = items.enumerated().compactMap { offset, entry in
                    guard let item = self.makeItem(from: entry) else { return nil }
                    return (offset, item)
                }
                guard let firstMade = made.first, firstMade.0 == 0 else {
                    self.halt(deactivateSession: false)
                    return Int32(1)
                }
                self.currentIndex = current
                self.windowCount = made.count
                for (position, (_, item)) in made.enumerated() {
                    self.itemPositions[ObjectIdentifier(item)] = position
                    player.insert(item, after: nil)
                }
                if position > 0, position.isFinite {
                    player.seek(to: CMTime(seconds: position, preferredTimescale: 600))
                }
                if desiredPlaying {
                    player.play()
                }
                self.publishPlaybackState(position: position)
            }
            self.updateRemoteCommands()
            return Int32(0)
        }
    }

    func resume() -> Int32 {
        onMain {
            guard let player = self.player, self.currentIndex != nil, !player.items().isEmpty else {
                return Int32(1)
            }
            do {
                try AVAudioSession.sharedInstance().setActive(true)
            } catch {
                return Int32(1)
            }
            player.play()
            self.publishPlaybackState()
            return Int32(0)
        }
    }

    func pause() -> Int32 {
        onMain {
            guard let player = self.player, self.currentIndex != nil else { return Int32(1) }
            player.pause()
            self.publishPlaybackState()
            return Int32(0)
        }
    }

    func seek(_ seconds: Double) -> Int32 {
        onMain {
            guard let player = self.player, self.currentIndex != nil, seconds.isFinite, seconds >= 0 else {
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

    /// Clear the tag, loaded items and remote buttons without stopping the page's queue state.
    /// Used by Rust when the queue ends, a skip runs past the end, or playback fails.
    func haltActive() -> Int32 {
        onMain {
            self.halt(deactivateSession: false)
            return Int32(0)
        }
    }

    func stop() -> Int32 {
        onMain {
            self.halt(deactivateSession: true)
            return Int32(0)
        }
    }

    private func halt(deactivateSession: Bool) {
        self.player?.pause()
        self.forgetAllItems()
        self.player?.removeAllItems()
        self.currentIndex = nil
        self.queueCount = 0
        self.orderedIndices = []
        self.windowCount = 0
        self.metadata = [:]
        self.currentArtwork = nil
        self.artworkTask?.cancel()
        self.artworkTask = nil
        self.artworkRequested = nil
        self.lastPlayingSent = nil
        if deactivateSession {
            self.artworkCache = [:]
            self.failedArtwork = []
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
        self.updateRemoteCommands()
        let center = MPNowPlayingInfoCenter.default()
        center.nowPlayingInfo = nil
        center.playbackState = .stopped
    }

    private func haltForFailure() {
        guard self.currentIndex != nil else { return }
        self.halt(deactivateSession: false)
        // A fixed sentence: AVFoundation's own error text can include the request address.
        self.send(["kind": "error", "message": "This song could not be played."])
    }

    /// Send the honest play state when it changed and refresh the tag from current metadata.
    private func publishPlaybackState(position: Double? = nil) {
        guard let index = self.currentIndex else { return }
        let playing = self.isActuallyPlaying
        if self.lastPlayingSent != playing {
            self.lastPlayingSent = playing
            self.send(["kind": "playing", "playing": playing])
        }
        self.updateNowPlayingFromMetadata(index: index, position: position)
    }

    private func updateNowPlayingFromMetadata(
        index: Int,
        position: Double? = nil
    ) {
        let entry = self.metadata[index] ?? [:]
        let elapsed = position ?? self.player?.currentTime().seconds ?? 0.0
        var duration = (entry["duration"] as? Double) ?? 0.0
        if duration <= 0, let itemDuration = self.player?.currentItem?.duration.seconds,
           itemDuration.isFinite {
            duration = itemDuration
        }
        let artworkText = self.artworkURL(in: entry)
        self.trackArtwork(artworkText)
        self.updateNowPlaying(
            id: entry["id"] as? String ?? "",
            queueIndex: entry["index"] as? Int ?? index,
            queueCount: max(self.queueCount, 1),
            title: entry["title"] as? String ?? "",
            artist: self.attributedArtist(in: entry),
            album: entry["album"] as? String ?? "",
            albumArtist: entry["albumArtist"] as? String ?? "",
            artwork: artworkText.flatMap { self.artworkCache[$0] },
            position: elapsed.isFinite ? elapsed : 0.0,
            duration: duration.isFinite ? duration : 0.0,
            playing: self.isActuallyPlaying
        )
    }

    private func attributedArtist(in entry: [String: Any]) -> String {
        let artist = entry["artist"] as? String ?? ""
        let kind = entry["kind"] as? String ?? "stream"
        let attribution: String
        switch kind {
        case "kept":
            attribution = "Kept"
        case "local":
            attribution = "On this iPhone"
        default:
            attribution = ""
        }
        if attribution.isEmpty { return artist }
        if artist.isEmpty { return attribution }
        return "\(artist) · \(attribution)"
    }

    private func artworkURL(in entry: [String: Any]) -> String? {
        guard let text = entry["artwork"] as? String, !text.isEmpty else { return nil }
        if text.hasPrefix("data:image/") { return text }
        guard let url = URL(string: text),
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https"
        else { return nil }
        return text
    }

    private func trackArtwork(_ urlText: String?) {
        guard let urlText else {
            self.currentArtwork = nil
            self.artworkTask?.cancel()
            self.artworkTask = nil
            self.artworkRequested = nil
            return
        }
        if self.currentArtwork != urlText {
            self.currentArtwork = urlText
            self.artworkTask?.cancel()
            self.artworkTask = nil
            self.artworkRequested = nil
        }
        if self.artworkCache[urlText] == nil {
            self.requestArtwork(urlText)
        }
    }

    private func requestArtwork(_ urlText: String) {
        if self.artworkRequested == urlText { return }
        if self.failedArtwork.contains(urlText) { return }
        if urlText.hasPrefix("data:image/") {
            self.artworkRequested = urlText
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                let image = NativeAudioPlayer.decodeDataURL(urlText)
                DispatchQueue.main.async {
                    guard let self, self.artworkRequested == urlText else { return }
                    self.completeArtwork(urlText, image)
                }
            }
            return
        }
        guard let url = URL(string: urlText) else { return }
        self.artworkRequested = urlText
        let task = URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
            let image = data.flatMap { UIImage(data: $0) }
            DispatchQueue.main.async {
                guard let self, self.artworkRequested == urlText else { return }
                self.artworkTask = nil
                self.completeArtwork(urlText, image)
            }
        }
        self.artworkTask = task
        task.resume()
    }

    private func completeArtwork(_ urlText: String, _ image: UIImage?) {
        self.artworkRequested = nil
        // Never publish a 1x1 blank or a broken decode as the car's cover.
        guard let image, image.size.width > 1, image.size.height > 1 else {
            if self.failedArtwork.count > 64 { self.failedArtwork.removeAll() }
            self.failedArtwork.insert(urlText)
            return
        }
        self.failedArtwork.remove(urlText)
        if self.artworkCache.count >= 24 {
            self.artworkCache.removeAll()
        }
        self.artworkCache[urlText] = MPMediaItemArtwork(
            boundsSize: CGSize(width: 512, height: 512)
        ) { _ in image }
        if self.currentArtwork == urlText, let index = self.currentIndex {
            self.updateNowPlayingFromMetadata(index: index)
        }
    }

    private static func decodeDataURL(_ text: String) -> UIImage? {
        guard let comma = text.firstIndex(of: ","),
              text[text.startIndex..<comma].lowercased().contains(";base64"),
              let data = Data(base64Encoded: String(text[text.index(after: comma)...]))
        else { return nil }
        return UIImage(data: data)
    }

    private func updateNowPlaying(position: Double, duration: Double) {
        let index = self.currentIndex ?? -1
        let entry = self.metadata[index] ?? [:]
        let artworkText = self.artworkURL(in: entry)
        self.updateNowPlaying(
            id: entry["id"] as? String ?? "",
            queueIndex: entry["index"] as? Int ?? index,
            queueCount: max(self.queueCount, 1),
            title: entry["title"] as? String ?? "",
            artist: self.attributedArtist(in: entry),
            album: entry["album"] as? String ?? "",
            albumArtist: entry["albumArtist"] as? String ?? "",
            artwork: artworkText.flatMap { self.artworkCache[$0] },
            position: position.isFinite ? position : 0.0,
            duration: duration.isFinite ? duration : 0.0,
            playing: self.isActuallyPlaying
        )
    }

    private func updateNowPlaying(
        id: String,
        queueIndex: Int,
        queueCount: Int,
        title: String,
        artist: String,
        album: String,
        albumArtist: String,
        artwork: MPMediaItemArtwork?,
        position: Double,
        duration: Double,
        playing: Bool
    ) {
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: title,
            MPMediaItemPropertyArtist: artist,
            MPMediaItemPropertyAlbumTitle: album,
            MPNowPlayingInfoPropertyExternalContentIdentifier: id,
            MPNowPlayingInfoPropertyPlaybackQueueIndex: max(queueIndex, 0),
            MPNowPlayingInfoPropertyPlaybackQueueCount: max(queueCount, 1),
            MPNowPlayingInfoPropertyElapsedPlaybackTime: position,
            MPNowPlayingInfoPropertyPlaybackRate: playing ? 1.0 : 0.0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
        ]
        if !albumArtist.isEmpty {
            info[MPMediaItemPropertyAlbumArtist] = albumArtist
        }
        if let artwork {
            info[MPMediaItemPropertyArtwork] = artwork
        }
        if duration > 0 {
            info[MPMediaItemPropertyPlaybackDuration] = duration
        }
        let center = MPNowPlayingInfoCenter.default()
        center.nowPlayingInfo = info
        // Says explicitly whether playback is running, so the car does not keep a stale play state.
        center.playbackState = playing ? .playing : .paused
    }

    #if CARPLAY_SCENE
    // Phase 2 skeleton: the guarded CarPlay scene connects to this same player singleton. The
    // command/read helpers below are the only channel CarPlay will use; no template UI exists yet.
    func carPlayConnected(_ interfaceController: CPInterfaceController) {
        onMain {
            self.carPlayInterface = interfaceController
        }
    }

    func carPlayDisconnected(_ interfaceController: CPInterfaceController) {
        onMain {
            if self.carPlayInterface === interfaceController {
                self.carPlayInterface = nil
            }
        }
    }

    func sendCarPlayCommand(_ fields: [String: Any]) -> Bool {
        guard let data = try? JSONSerialization.data(withJSONObject: fields),
              let text = String(data: data, encoding: .utf8)
        else { return false }
        return text.withCString { hlNativeCarPlayCommand($0) == 0 }
    }

    func requestCarPlaySnapshot(_ completion: @escaping ([String: Any]?) -> Void) {
        onMain {
            carPlaySnapshotHandler = completion
            hlNativeCarPlaySnapshot(carPlaySnapshotCallback)
            carPlaySnapshotHandler = nil
        }
    }
    #endif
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

@_cdecl("hl_native_audio_halt")
func hlNativeAudioHalt() -> Int32 {
    return NativeAudioPlayer.shared.haltActive()
}

@_cdecl("hl_native_audio_stop")
func hlNativeAudioStop() -> Int32 {
    return NativeAudioPlayer.shared.stop()
}
