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

/// One square of the grid: a print on an album page, with its date burned into the corner.
struct Tile: View {
    let item: Item
    let context: TileContext

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 4)
        Thumbnail(itemID: item.id, libraryID: context.libraryID, session: context.session)
            .background(Theme.page)
            .overlay(alignment: .bottom) {
                HStack(alignment: .bottom, spacing: 4) {
                    Text(Dates.formatOSD(item.date))
                        .osd(9)
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                        .foregroundStyle(.white)
                        .shadow(color: .black, radius: 1)
                        .shadow(color: .black, radius: 1)
                        .padding(.bottom, 1)
                    Spacer(minLength: 0)
                    if item.kind == .video {
                        Text(context.jumpTo[item.id].map { "at \(Dates.formatDuration($0))" } ?? Dates.formatDuration(item.durationSec ?? 0))
                            .osd(9)
                            .lineLimit(1)
                            .fixedSize()
                            .padding(.horizontal, 4)
                            .padding(.vertical, 1)
                            .foregroundStyle(Theme.ink)
                            .background(Theme.label, in: RoundedRectangle(cornerRadius: 2))
                            .overlay(RoundedRectangle(cornerRadius: 2).strokeBorder(Theme.ink, lineWidth: 1))
                    }
                }
                .padding(4)
            }
            .overlay(alignment: .topLeading) {
                if item.isLive, context.picked == nil {
                    Image(systemName: "livephoto")
                        .font(.caption)
                        .foregroundStyle(.white)
                        .shadow(color: .black, radius: 1)
                        .padding(5)
                }
            }
            .overlay(alignment: .topTrailing) {
                if context.favorites.contains(item.id) {
                    Image(systemName: "heart.fill")
                        .font(.caption)
                        .foregroundStyle(Theme.accent)
                        .shadow(color: .white, radius: 1)
                        .padding(5)
                }
            }
            .overlay {
                if let picked = context.picked {
                    PickMark(picked: picked.contains(item.id))
                }
            }
            .clipShape(shape)
            .sticker(cornerRadius: 4, fill: Theme.page, shadow: 1.5)
            .contentShape(shape)
            // A different item in a reused row starts again rather than showing the last one's picture.
            .id(item.id)
    }
}

/// Whether a tile is picked, while picking.
private struct PickMark: View {
    let picked: Bool

    var body: some View {
        ZStack(alignment: .topLeading) {
            if picked {
                Theme.accent.opacity(0.2)
                Rectangle().strokeBorder(Theme.accent, lineWidth: 3)
            }
            ZStack {
                Circle().fill(picked ? Theme.accent : Theme.page.opacity(0.8))
                Circle().strokeBorder(Theme.ink, lineWidth: Theme.line)
                if picked {
                    Image(systemName: "checkmark").font(.caption.weight(.bold)).foregroundStyle(.white)
                }
            }
            .frame(width: 22, height: 22)
            .padding(6)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .allowsHitTesting(false)
    }
}
