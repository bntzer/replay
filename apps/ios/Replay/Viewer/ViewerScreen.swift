import SwiftUI

/// One photo or video, full screen, with the rest of the list a swipe away.
/// The Swift counterpart of `apps/web/src/viewer/Viewer.tsx`.
struct ViewerScreen: View {
    let source: ViewerSource
    @Bindable var state: ViewerState
    /// Called with an event's name when it is tapped, after the viewer has closed.
    let onEvent: (String) -> Void

    @Environment(LibraryModel.self) private var library
    @Environment(\.dismiss) private var dismiss

    /// A change made here reaches the list before, or after, the server answers. While one is under
    /// way the item going missing from the list is our own doing, and no reason to close.
    private enum Pending { case sending, settling }
    @State private var pending: Pending?
    @State private var editing = false
    @State private var confirmingDelete = false
    @State private var errorMessage: String?
    @State private var download = OriginalDownload()

    var body: some View {
        let items = source.items(state.section)
        let found = items?.first { $0.id == state.itemID }
        let item = found ?? (pending != nil && state.lastShown?.id == state.itemID ? state.lastShown : nil)
        let _ = remember(found)
        // The item is not in a list the server has confirmed, and not because of anything done here.
        let gone = items != nil && found == nil && pending == nil && source.isFresh(state.section)

        ZStack {
            Color.black.ignoresSafeArea()
            if let item {
                ViewerPager(
                    current: ViewerPage(section: state.section, item: item),
                    neighbor: { page, direction in source.neighbor(of: page, direction: direction) },
                    content: { page(for: $0) },
                    onShow: { state.show($0) }
                )
                .ignoresSafeArea()
                bars(item)
            } else {
                ProgressView().controlSize(.large)
                closeButton.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).padding(.leading, 4)
            }
        }
        .statusBarHidden(state.barsHidden)
        .persistentSystemOverlays(state.barsHidden ? .hidden : .automatic)
        // The months either side are loaded ahead of being swiped into.
        .onChange(of: state.section, initial: true) { source.want(source.sections(around: state.section)) }
        .onChange(of: source.sections) { source.want(source.sections(around: state.section)) }
        .onChange(of: state.itemID) {
            // A different item starts with nothing in progress, and ends whatever was playing.
            library.playback.stop()
            pending = nil
            errorMessage = nil
            if item?.kind == .video { state.barsHidden = false }
        }
        .onChange(of: gone) {
            // Deleted by someone else: close rather than show nothing.
            if gone { dismiss() }
        }
        .onChange(of: found != nil) {
            // An edit has settled once the item is back in a list: the same one, or the one it moved to.
            if found != nil, pending == .settling { pending = nil }
        }
        .task(id: pending) {
            guard pending == .settling else { return }
            // Not for ever, though.
            try? await Task.sleep(for: .seconds(10))
            if !Task.isCancelled { pending = nil }
        }
        .sheet(isPresented: $editing) {
            if let item {
                EditItemSheet(item: item, events: library.events) { caption, event, date in
                    try await save(item, caption: caption, event: event, date: date)
                }
            }
        }
        .sheet(item: $download.ready) { file in
            ActivityView(urls: [file.url]) { download.finish() }
        }
    }

    private func remember(_ found: Item?) {
        if let found { state.lastShown = found }
    }

    @ViewBuilder private func page(for item: Item) -> some View {
        Group {
            if item.kind == .video {
                VideoPage(item: item)
            } else {
                PhotoPage(item: item)
            }
        }
        .environment(library)
        .environment(state)
        .preferredColorScheme(.dark)
    }

    // MARK: Bars

    private func bars(_ item: Item) -> some View {
        VStack(spacing: 0) {
            topBar(item)
            Spacer(minLength: 0)
            footer(item)
        }
        .opacity(state.barsHidden ? 0 : 1)
        .allowsHitTesting(!state.barsHidden)
        .confirmationDialog(
            "Delete this \(item.kind == .video ? "video" : "photo") for everyone in the family? The original goes too, and it cannot be undone.",
            isPresented: $confirmingDelete,
            titleVisibility: .visible
        ) {
            Button("Delete", role: .destructive) { Task { await remove(item) } }
            Button("Keep", role: .cancel) {}
        }
    }

    private var closeButton: some View {
        Button {
            dismiss()
        } label: {
            Image(systemName: "xmark").font(.body.weight(.semibold)).frame(width: 44, height: 44)
        }
        .foregroundStyle(.white)
        .accessibilityLabel("Close")
    }

    private func topBar(_ item: Item) -> some View {
        let favorite = library.favorites.contains(item.id)
        let time = Dates.formatTime(item.date)
        return HStack(spacing: 0) {
            closeButton
            VStack(alignment: .leading, spacing: 1) {
                (Text(Dates.format(item.date)).fontWeight(.medium)
                    + Text(time.map { " · \($0)" } ?? "").foregroundColor(.secondary))
                    .font(.subheadline)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                if let event = item.event {
                    Button {
                        dismiss()
                        onEvent(event)
                    } label: {
                        Text(event).font(.caption).lineLimit(1)
                    }
                    .foregroundStyle(.secondary)
                    .accessibilityHint("Shows everything from this event")
                }
            }
            .padding(.horizontal, 4)
            .frame(maxWidth: .infinity, alignment: .leading)

            Button {
                toggleFavorite(item, to: !favorite)
            } label: {
                Image(systemName: favorite ? "heart.fill" : "heart").frame(width: 44, height: 44)
            }
            .foregroundStyle(favorite ? Theme.accent : .white)
            .accessibilityLabel(favorite ? "Remove from your favourites" : "Add to your favourites")

            Button {
                share(item)
            } label: {
                Image(systemName: "square.and.arrow.up").frame(width: 44, height: 44)
            }
            .accessibilityLabel("Share or save the original")
            .accessibilityValue(Dates.formatBytes(item.original.bytes))

            if library.isAdmin || library.canDelete(item) {
                Menu {
                    if library.isAdmin {
                        Button("Edit the caption, event and date", systemImage: "pencil") { editing = true }
                    }
                    if library.canDelete(item) {
                        Button("Delete", systemImage: "trash", role: .destructive) { confirmingDelete = true }
                    }
                } label: {
                    Image(systemName: "ellipsis.circle").frame(width: 44, height: 44)
                }
                .accessibilityLabel("More")
            }
        }
        .foregroundStyle(.white)
        .frame(height: ViewerMetrics.topBarHeight)
        .padding(.horizontal, 4)
        .background(alignment: .top) {
            LinearGradient(colors: [.black.opacity(0.75), .clear], startPoint: .top, endPoint: .bottom)
                .frame(height: ViewerMetrics.topBarHeight + 90)
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false)
        }
    }

    private func footer(_ item: Item) -> some View {
        VStack(spacing: 6) {
            if let errorMessage { ErrorNote(message: errorMessage) }
            if let fraction = download.fraction {
                HStack(spacing: 12) {
                    ProgressView(value: fraction)
                    Text("Fetching the original, \(Dates.formatBytes(item.original.bytes))")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize()
                    Button("Cancel") { download.cancel() }.font(.caption.weight(.medium))
                }
                .padding(10)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 10))
            }
            if !item.caption.isEmpty {
                Text(item.caption)
                    .font(.subheadline)
                    .multilineTextAlignment(.center)
                    .lineLimit(item.kind == .video ? 2 : 4)
            }
            Text([library.addedBy(item).map { "Added by \($0)" }, item.original.fileName].compactMap { $0 }.joined(separator: " · "))
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .foregroundStyle(.white)
        .frame(maxWidth: 560)
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 6)
        .frame(maxWidth: .infinity)
        .background(alignment: .bottom) {
            LinearGradient(colors: [.clear, .black.opacity(0.75)], startPoint: .top, endPoint: .bottom)
                .frame(height: 150)
                .ignoresSafeArea(edges: .bottom)
                .allowsHitTesting(false)
        }
    }

    // MARK: Actions

    private func toggleFavorite(_ item: Item, to favorite: Bool) {
        Task {
            do {
                try await library.setFavorite(item.id, favorite)
            } catch {
                errorMessage = "Could not save that. Check your connection."
            }
        }
    }

    private func share(_ item: Item) {
        guard let session = library.mediaSession else { return }
        errorMessage = nil
        download.start(url: session.originalURL(key: item.original.key), fileName: item.original.fileName) {
            errorMessage = "Could not fetch the original. Check your connection and try again."
        }
    }

    private func save(_ item: Item, caption: String, event: String?, date: String) async throws {
        pending = .sending
        do {
            let bucket = try await library.updateItem(item.id, caption: caption, event: event, date: date)
            pending = .settling
            // Filed on a different page of the stream: follow it there.
            if bucket != item.bucket, StreamRules.isBucket(bucket), let section = source.sectionForBucket?(bucket) {
                state.move(toSection: section)
            }
        } catch {
            pending = nil
            throw error
        }
    }

    private func remove(_ item: Item) async {
        errorMessage = nil
        pending = .sending
        // Worked out now: by the time the server answers, the list may already be without it.
        let page = ViewerPage(section: state.section, item: item)
        let neighbour = source.neighbor(of: page, direction: 1) ?? source.neighbor(of: page, direction: -1)
        do {
            try await library.deleteItem(item.id)
            if let neighbour { state.show(neighbour) } else { dismiss() }
        } catch {
            pending = nil
            errorMessage = failureMessage(error, fallback: "Could not delete it. Check your connection and try again.")
        }
    }
}
