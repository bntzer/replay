import Observation

/// Owns the player for the video being watched.
///
/// The player's lifetime follows navigation, not view appearance: going full screen
/// makes SwiftUI report the watch screen as gone, and playback must survive that.
@MainActor
@Observable
final class Playback {
    private(set) var current: PlayerModel?
    private(set) var itemID: String?

    /// Starts playing a video, unless it is already the one playing.
    func start(item: Item, startAt: Double, library: LibraryModel) {
        guard itemID != item.id else { return }
        stop()
        itemID = item.id
        current = PlayerModel(item: item, startAt: startAt, library: library)
    }

    /// Saves the position and tears the player down.
    func stop() {
        current?.stop()
        current = nil
        itemID = nil
    }

    func player(for itemID: String) -> PlayerModel? {
        self.itemID == itemID ? current : nil
    }
}
