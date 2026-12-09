import SwiftUI

/// Measurements the viewer's pages share with its bars.
enum ViewerMetrics {
    /// The bar across the top, below the status bar.
    static let topBarHeight: CGFloat = 52
    /// Room left under a video for its caption.
    static let footerHeight: CGFloat = 64
}

/// A video in the viewer: its still and a play button until it is started, then the system player.
struct VideoPage: View {
    let item: Item
    @Environment(LibraryModel.self) private var library
    @Environment(ViewerState.self) private var state

    private var isCurrent: Bool { state.itemID == item.id }
    private var player: PlayerModel? {
        isCurrent && state.playingID == item.id ? library.playback.player(for: item.id) : nil
    }

    /// A moment it was opened at, as from a search.
    private var startAt: Double? {
        state.startAt.flatMap { $0.itemID == item.id ? $0.sec : nil }
    }

    /// Where to carry on from, if it was left partway through.
    private var resumeAt: Double? {
        guard let saved = library.progress[item.id], saved.isResumable else { return nil }
        return saved.positionSec
    }

    var body: some View {
        Group {
            if let player {
                playing(player)
            } else {
                poster
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        // Clear of the bars, which would otherwise sit on top of the player's own buttons.
        .padding(.top, ViewerMetrics.topBarHeight)
        .padding(.bottom, ViewerMetrics.footerHeight)
        // The one that was tapped to open the viewer starts by itself, once saved
        // positions are in, so that the resume point is decided once and correctly.
        .task(id: isCurrent && library.progressLoaded) {
            if isCurrent, library.progressLoaded, state.autoplayID == item.id { play() }
        }
    }

    @ViewBuilder private func playing(_ player: PlayerModel) -> some View {
        if let message = player.errorMessage {
            VStack(spacing: 14) {
                Text(message).multilineTextAlignment(.center)
                Button("Try again") { player.load() }
                    .buttonStyle(StickerButtonStyle(.primary, wide: false))
            }
            .padding(24)
        } else {
            PlayerView(player: player.player)
                .overlay {
                    if player.isLoading { ProgressView().controlSize(.large) }
                }
        }
    }

    private var poster: some View {
        Button(action: play) {
            ScreenImage(item: item)
                .aspectRatio(item.aspectRatio, contentMode: .fit)
                .overlay {
                    Image(systemName: "play.fill")
                        .font(.system(size: 30))
                        .foregroundStyle(Theme.paper)
                        .frame(width: 76, height: 76)
                        .background(Theme.ink.opacity(0.7), in: Circle())
                        .overlay(Circle().strokeBorder(Theme.paper, lineWidth: 2))
                }
                .overlay(alignment: .bottom) {
                    Text(note)
                        .osd(12, relativeTo: .footnote)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(Theme.ink.opacity(0.85), in: RoundedRectangle(cornerRadius: 3))
                        .foregroundStyle(Theme.label)
                        .padding(.bottom, 12)
                }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(startAt != nil ? "Play the video from \(note)" : resumeAt == nil ? "Play the video" : "Carry on watching the video")
        .accessibilityValue(note)
    }

    private var note: String {
        let length = Dates.formatDuration(item.durationSec ?? 0)
        if let startAt { return "\(Dates.formatDuration(startAt)) of \(length)" }
        guard let resumeAt else { return length }
        return "Carry on from \(Dates.formatDuration(resumeAt)) of \(length)"
    }

    private func play() {
        state.autoplayID = nil
        library.playback.start(item: item, startAt: startAt ?? resumeAt ?? 0, library: library)
        state.playingID = item.id
    }
}

/// The screen-sized picture of an item, with its thumbnail standing in until that arrives.
struct ScreenImage: View {
    let item: Item
    @Environment(LibraryModel.self) private var library
    @State private var image: UIImage?
    @State private var isSharp = false

    var body: some View {
        Theme.ink
            .overlay {
                if let image {
                    Image(uiImage: image).resizable().aspectRatio(contentMode: .fit)
                }
            }
            .task(id: library.mediaSession?.token) {
                guard !isSharp, let session = library.mediaSession else { return }
                let store = ImageStore.shared
                if image == nil {
                    image = await store.thumbnail(
                        libraryID: library.libraryID,
                        itemID: item.id,
                        url: session.thumbURL(itemID: item.id)
                    )
                }
                if let sharp = await store.screen(
                    libraryID: library.libraryID,
                    itemID: item.id,
                    url: session.screenURL(itemID: item.id)
                ) {
                    image = sharp
                    isSharp = true
                }
            }
    }
}
