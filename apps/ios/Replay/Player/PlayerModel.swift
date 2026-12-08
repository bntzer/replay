import AVFoundation
import AVKit
import Combine
import FirebaseAuth
import Observation

/// Plays one video and keeps its watch position saved.
@MainActor
@Observable
final class PlayerModel {
    /// How often the position is saved while playing. Matches the web app.
    static let saveInterval: TimeInterval = 15

    let player = AVPlayer()
    private(set) var errorMessage: String?
    private(set) var isLoading = true

    @ObservationIgnored private let item: Item
    @ObservationIgnored private let library: LibraryModel
    /// The latest known position. Starts at the resume point.
    @ObservationIgnored private var position: Double
    @ObservationIgnored private var lastSaved: Double
    /// False while a new item is still moving to the resume point, when the player's
    /// clock reads zero and must not overwrite the real position.
    @ObservationIgnored private var isTracking = false
    @ObservationIgnored private var timeObserver: Any?
    @ObservationIgnored private var subscriptions: Set<AnyCancellable> = []
    @ObservationIgnored private var loadTask: Task<Void, Never>?

    init(item: Item, startAt: Double, library: LibraryModel) {
        self.item = item
        self.library = library
        position = startAt
        lastSaved = startAt

        // Keep playing when the phone is muted, in picture-in-picture and with the screen locked.
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)

        // AirPlay. The player keeps reporting the time while a TV plays, so progress carries on.
        player.allowsExternalPlayback = true

        let interval = CMTime(seconds: 1, preferredTimescale: 10)
        timeObserver = player.addPeriodicTimeObserver(forInterval: interval, queue: .main) { [weak self] time in
            MainActor.assumeIsolated {
                guard let self, self.isTracking, time.seconds.isFinite else { return }
                self.position = time.seconds
                if abs(self.position - self.lastSaved) >= Self.saveInterval { self.save() }
            }
        }

        // Save on pause, which also covers the end of the video.
        player.publisher(for: \.timeControlStatus)
            .removeDuplicates()
            .receive(on: DispatchQueue.main)
            .sink { [weak self] status in
                MainActor.assumeIsolated {
                    if status == .paused { self?.save() }
                }
            }
            .store(in: &subscriptions)

        load()
    }

    /// Fetches a media token and starts playback from the current position.
    func load() {
        errorMessage = nil
        isLoading = true
        loadTask?.cancel()
        loadTask = Task { [weak self] in
            guard let self else { return }
            do {
                let session = try await MediaAccess.shared.session(
                    for: self.library.user,
                    libraryID: self.library.libraryID,
                    minRemaining: MediaAccess.playbackMinRemaining
                )
                if Task.isCancelled { return }
                self.play(url: session.masterURL(itemID: self.item.id))
            } catch {
                if Task.isCancelled { return }
                self.fail(error.localizedDescription)
            }
        }
    }

    private func play(url: URL) {
        let item = AVPlayerItem(url: url)
        let title = AVMutableMetadataItem()
        title.identifier = .commonIdentifierTitle
        title.value = self.item.title as NSString
        title.extendedLanguageTag = "und"
        // Shown on the lock screen, in Control Centre and on the TV.
        item.externalMetadata = [title]

        item.publisher(for: \.status)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] status in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    switch status {
                    case .readyToPlay: self.isLoading = false
                    case .failed: self.fail("The video could not be played. Check your connection.")
                    default: break
                    }
                }
            }
            .store(in: &subscriptions)

        isTracking = false
        player.replaceCurrentItem(with: item)
        if position > 0 {
            let start = CMTime(seconds: position, preferredTimescale: 600)
            player.seek(to: start, toleranceBefore: .zero, toleranceAfter: .positiveInfinity) { [weak self] finished in
                Task { @MainActor in
                    if finished { self?.isTracking = true }
                }
            }
        } else {
            isTracking = true
        }
        try? AVAudioSession.sharedInstance().setActive(true)
        player.play()
    }

    /// Where playback is, in seconds.
    var currentTime: Double {
        let time = player.currentTime().seconds
        return time.isFinite ? time : position
    }

    func seek(to sec: Double) {
        player.seek(to: CMTime(seconds: max(0, sec), preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
        player.play()
    }

    private func fail(_ message: String) {
        isLoading = false
        errorMessage = message
        player.replaceCurrentItem(with: nil)
    }

    private func save() {
        guard position != lastSaved else { return }
        let duration = player.currentItem?.duration.seconds ?? .nan
        lastSaved = position
        library.saveProgress(
            itemID: item.id,
            positionSec: position,
            durationSec: duration.isFinite && duration > 0 ? duration : (item.durationSec ?? 0)
        )
    }

    /// Call when the screen goes away.
    func stop() {
        loadTask?.cancel()
        save()
        player.pause()
        if let timeObserver { player.removeTimeObserver(timeObserver) }
        timeObserver = nil
        subscriptions.removeAll()
        player.replaceCurrentItem(with: nil)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}
