import SwiftUI

/// A thumbnail that fills whatever frame it is given, loaded from the phone's copy when it has one.
struct Thumbnail: View {
    let itemID: String
    let libraryID: String
    let session: MediaSession?
    var contentMode: ContentMode = .fill

    @State private var image: UIImage?

    init(itemID: String, libraryID: String, session: MediaSession?, contentMode: ContentMode = .fill) {
        self.itemID = itemID
        self.libraryID = libraryID
        self.session = session
        self.contentMode = contentMode
        // Straight from memory when it is there, so rows scrolling back into view do not flash.
        _image = State(initialValue: ImageStore.shared.cached(libraryID: libraryID, itemID: itemID))
    }

    var body: some View {
        Color.clear
            .overlay {
                if let image {
                    Image(uiImage: image)
                        .resizable()
                        .aspectRatio(contentMode: contentMode)
                }
            }
            .clipped()
            // Runs again once there is a token to fetch with.
            .task(id: session != nil) {
                guard image == nil else { return }
                image = await ImageStore.shared.thumbnail(
                    libraryID: libraryID,
                    itemID: itemID,
                    url: session?.thumbURL(itemID: itemID)
                )
            }
    }
}

/// One square of the grid.
struct Tile: View {
    let item: Item
    let context: TileContext

    var body: some View {
        Thumbnail(itemID: item.id, libraryID: context.libraryID, session: context.session)
            .background(Theme.surface)
            .overlay(alignment: .bottomTrailing) {
                if item.kind == .video {
                    Text(context.jumpTo[item.id].map { "at \(Dates.formatDuration($0))" } ?? Dates.formatDuration(item.durationSec ?? 0))
                        .font(.caption2.weight(.medium).monospacedDigit())
                        .padding(.horizontal, 5)
                        .padding(.vertical, 2)
                        .background(.black.opacity(0.7), in: RoundedRectangle(cornerRadius: 4))
                        .foregroundStyle(.white)
                        .padding(5)
                }
            }
            .overlay(alignment: .topLeading) {
                if item.isLive {
                    Image(systemName: "livephoto")
                        .font(.caption)
                        .foregroundStyle(.white)
                        .shadow(color: .black.opacity(0.8), radius: 2)
                        .padding(5)
                }
            }
            .overlay(alignment: .topTrailing) {
                if context.favorites.contains(item.id) {
                    Image(systemName: "heart.fill")
                        .font(.caption)
                        .foregroundStyle(Theme.accent)
                        .shadow(color: .black.opacity(0.8), radius: 2)
                        .padding(5)
                }
            }
            .overlay {
                if let picked = context.picked {
                    PickMark(picked: picked.contains(item.id))
                }
            }
            .contentShape(Rectangle())
            // A different item in a reused row starts again rather than showing the last one's picture.
            .id(item.id)
    }
}

/// Whether a tile is picked, while picking.
private struct PickMark: View {
    let picked: Bool

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            if picked {
                Color.black.opacity(0.3)
                Rectangle().strokeBorder(Theme.accent, lineWidth: 3)
            }
            Image(systemName: picked ? "checkmark.circle.fill" : "circle")
                .font(.title3)
                .symbolRenderingMode(.palette)
                .foregroundStyle(picked ? Color.black : Color.white, picked ? Theme.accent : Color.black.opacity(0.25))
                .shadow(color: .black.opacity(0.6), radius: 2)
                .padding(6)
        }
        .allowsHitTesting(false)
    }
}
