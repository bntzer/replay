import FirebaseFirestore
import SwiftUI

/// A set of items that is not the whole stream: one event, one person, or someone's favourites.
/// The Swift counterpart of `ItemsView` in `apps/web/src/stream/ItemsPages.tsx`.
struct ItemsScreen: View {
    let title: String
    var subtitle: String = ""
    /// Nil while loading.
    let items: [Item]?
    /// False while `items` is only what this phone remembers, which may be missing newer ones.
    var fresh = true
    let empty: String
    let onRoute: (Route) -> Void
    /// For videos, the second to open them at, by item ID.
    var jumpTo: [String: Double] = [:]
    /// Shown above the filter. It sits in the grid, so it is given what it needs rather than reading the environment.
    var extra: AnyView?

    @Environment(LibraryModel.self) private var library
    @AppStorage("replay.streamOrder") private var order = StreamOrder.newest
    @AppStorage("replay.kindFilter") private var filter = KindFilter.all
    @State private var grid = GridController()
    @State private var viewer: ViewerState?
    @State private var selection = Selection()
    @State private var done: EditDone?

    /// The items of the kind being shown, a section to each month they fall in.
    private var sections: [GridSection] {
        let shown = (items ?? []).filter { filter.matches($0.kind) }
        return Dictionary(grouping: shown, by: \.bucket)
            .sorted { StreamRules.compare($0.key, $1.key, order: order) < 0 }
            .map { bucket, list in
                GridSection(
                    key: bucket,
                    title: StreamRules.label(of: bucket),
                    count: list.count,
                    groups: StreamRules.group(list, order: order),
                    stamp: list.hashValue
                )
            }
    }

    var body: some View {
        let sections = sections
        // The order the grid shows them in, which is the order the viewer steps through.
        let ordered = sections.flatMap { $0.groups?.flatMap(\.items) ?? [] }
        Group {
            if let items {
                if items.isEmpty {
                    VStack(spacing: 0) {
                        if let extra { extra }
                        Text(empty)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .padding(40)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                } else {
                    ZStack {
                        StreamGrid(
                            sections: sections,
                            variant: "\(order.rawValue)|\(filter.rawValue)",
                            context: TileContext(
                                libraryID: library.libraryID,
                                session: library.mediaSession,
                                favorites: library.favorites,
                                picked: selection.active ? selection.ids : nil,
                                jumpTo: jumpTo
                            ),
                            controller: grid,
                            header: { header },
                            onOpen: { item, _ in open(item) },
                            onEvent: { onRoute(.event($0)) }
                        )
                        .ignoresSafeArea()
                        if sections.isEmpty {
                            Text(filter.noneMessage).foregroundStyle(.secondary)
                        }
                    }
                }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Theme.background.ignoresSafeArea())
        .navigationTitle(selection.active ? "Pick" : title)
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(selection.active)
        .toolbarBackground(Theme.background, for: .navigationBar)
        .toolbar {
            if items?.isEmpty == false {
                Button(selection.active ? "Done" : "Pick") {
                    selection.active ? selection.stop() : selection.start()
                }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 0) {
                if let done { UndoNote(done: done) { self.done = nil } }
                if selection.active { SelectionBar(selection: selection) { done = $0 } }
            }
        }
        .fullScreenCover(item: $viewer, onDismiss: { library.playback.stop() }) { state in
            ViewerScreen(source: .list(ordered, fresh: fresh), state: state, onRoute: onRoute)
                .environment(library)
        }
    }

    private func open(_ item: Item) {
        if selection.active {
            selection.toggle(item)
            return
        }
        let state = ViewerState(section: ViewerSource.single, item: item)
        if let sec = jumpTo[item.id] { state.startAt = (item.id, sec) }
        viewer = state
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 10) {
            if !subtitle.isEmpty {
                Text(subtitle).font(.footnote).foregroundStyle(.secondary)
            }
            if let extra { extra }
            KindFilterControl(filter: $filter)
        }
        .padding(.horizontal, 12)
        .padding(.top, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

extension Item: Hashable {
    func hash(into hasher: inout Hasher) {
        hasher.combine(id)
        hasher.combine(takenAt)
        hasher.combine(datePrecision)
        hasher.combine(event)
        hasher.combine(caption)
    }
}

/// Everything filed under one event.
struct EventScreen: View {
    let name: String
    let onRoute: (Route) -> Void

    @Environment(LibraryModel.self) private var library
    @State private var items: [Item]?
    @State private var fresh = false

    var body: some View {
        ItemsScreen(
            title: name,
            subtitle: subtitle,
            items: items,
            fresh: fresh,
            empty: "There is nothing filed under this event any more.",
            // Already here.
            onRoute: { if $0 != .event(name) { onRoute($0) } }
        )
        .task(id: name) {
            items = nil
            fresh = false
            let listener = library.listen(toEvent: name) { found, isFresh in
                items = found ?? items ?? []
                fresh = isFresh
            }
            defer { listener.remove() }
            // Listens for as long as the screen is up.
            while !Task.isCancelled { try? await Task.sleep(for: .seconds(3600)) }
        }
    }

    /// "June 2009 to July 2009 · 120 photos · 2 videos".
    private var subtitle: String {
        let photos = items?.filter { $0.kind == .photo }.count ?? 0
        let videos = (items?.count ?? 0) - photos
        let span = library.events.first { $0.name == name }.map { StreamRules.spanLabel(of: $0) }
        return [
            span,
            photos > 0 ? plural(photos, "photo") : nil,
            videos > 0 ? plural(videos, "video") : nil,
        ]
        .compactMap { $0 }
        .filter { !$0.isEmpty }
        .joined(separator: " · ")
    }
}

/// The things one person has marked with a heart. Nobody else sees them.
struct FavoritesScreen: View {
    let onRoute: (Route) -> Void

    @Environment(LibraryModel.self) private var library
    /// Everything that was a favourite at any point during this visit, so that
    /// un-hearting one in the viewer does not whisk it away mid-look.
    @State private var shown: [String] = []
    @State private var items: [Item]?

    var body: some View {
        ItemsScreen(
            title: "Your favourites",
            subtitle: "Only you see these.",
            items: items,
            empty: "Nothing yet. Open a photo or video and tap the heart to keep it here.",
            onRoute: onRoute
        )
        .onChange(of: library.favorites, initial: true) {
            let added = library.favorites.subtracting(shown).sorted()
            if !added.isEmpty { shown += added }
        }
        .task(id: "\(shown.count)|\(library.favoritesLoaded)") {
            guard !shown.isEmpty else {
                // Nothing marked, once the list of favourites is in to say so.
                if library.favoritesLoaded { items = [] }
                return
            }
            if let found = try? await library.fetchItems(ids: shown), !Task.isCancelled {
                items = found
            } else if !Task.isCancelled {
                items = items ?? []
            }
        }
    }
}
