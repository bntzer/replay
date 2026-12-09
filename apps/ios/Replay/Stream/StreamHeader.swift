import SwiftUI

/// A video started and not finished.
struct ResumableVideo: Identifiable, Equatable {
    let item: Item
    let progress: WatchProgress
    var id: String { item.id }
}

/// What sits above the first month: videos to carry on with, how much the library holds, and what to show of it.
struct StreamHeader: View {
    let library: LibraryInfo?
    let resumable: [ResumableVideo]
    let context: TileContext
    @Binding var filter: KindFilter
    @Binding var order: StreamOrder
    let onResume: (Item) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if !resumable.isEmpty, filter != .photo {
                ContinueWatching(videos: resumable, context: context, onResume: onResume)
            }
            VStack(alignment: .leading, spacing: 10) {
                if let library {
                    Text("\(plural(library.photoCount, "photo")) · \(plural(library.videoCount, "video"))")
                        .osd(11, relativeTo: .footnote)
                        .foregroundStyle(Theme.pencil)
                }
                HStack(spacing: 10) {
                    KindFilterControl(filter: $filter)
                    OrderControl(order: $order)
                }
            }
            .padding(.horizontal, 12)
        }
        .padding(.top, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// "1 photo", "2,340 photos".
func plural(_ count: Int, _ one: String) -> String {
    "\(count.formatted()) \(count == 1 ? one : one + "s")"
}

/// All, Photos or Videos.
struct KindFilterControl: View {
    @Binding var filter: KindFilter

    var body: some View {
        HStack(spacing: 8) {
            ForEach(KindFilter.allCases, id: \.self) { kind in
                Button(kind.label) { filter = kind }
                    .buttonStyle(ChipButtonStyle(active: filter == kind))
                    .accessibilityAddTraits(filter == kind ? .isSelected : [])
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Show")
    }
}

struct OrderControl: View {
    @Binding var order: StreamOrder

    var body: some View {
        Menu {
            Picker("Order", selection: $order) {
                Text("Newest first").tag(StreamOrder.newest)
                Text("Oldest first").tag(StreamOrder.oldest)
            }
        } label: {
            Label(order == .newest ? "Newest" : "Oldest", systemImage: "arrow.up.arrow.down")
                .chip()
        }
        .accessibilityLabel("Order")
        .accessibilityValue(order == .newest ? "Newest first" : "Oldest first")
    }
}

/// Videos started and not finished, most recent first.
private struct ContinueWatching: View {
    let videos: [ResumableVideo]
    let context: TileContext
    let onResume: (Item) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Continue watching")
                .displayType(.headline)
                .foregroundStyle(Theme.ink)
                .padding(.horizontal, 12)
                .accessibilityAddTraits(.isHeader)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .top, spacing: 10) {
                    ForEach(videos) { video in
                        Button {
                            onResume(video.item)
                        } label: {
                            card(video)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 12)
            }
        }
    }

    private func card(_ video: ResumableVideo) -> some View {
        let left = Dates.formatDuration(video.progress.durationSec - video.progress.positionSec)
        return VStack(alignment: .leading, spacing: 4) {
            Thumbnail(itemID: video.item.id, libraryID: context.libraryID, session: context.session)
                .frame(width: 176, height: 99)
                .background(Theme.page)
                .overlay(alignment: .bottom) {
                    GeometryReader { proxy in
                        Theme.accent.frame(width: proxy.size.width * video.progress.fractionWatched)
                    }
                    .frame(height: 4)
                    .background(Theme.label)
                    .overlay(alignment: .top) { Theme.ink.frame(height: 1) }
                }
                .clipShape(RoundedRectangle(cornerRadius: 4))
                .sticker(cornerRadius: 4, shadow: 2)
                .padding(.bottom, 2)
            Text(video.item.caption.isEmpty ? (video.item.event ?? StreamRules.label(of: video.item.bucket)) : video.item.caption)
                .font(.brand(.subheadline))
                .lineLimit(1)
            Text("\(left) left")
                .osd(10, relativeTo: .caption)
                .foregroundStyle(Theme.pencil)
        }
        .frame(width: 176, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Carries on from where you stopped")
    }
}
