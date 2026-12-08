import SwiftUI

/// Somewhere to go from the stream.
enum Route: Hashable {
    /// Everything filed under one event, by its name.
    case event(String)
    case favorites
    case people
    /// One person's photos and videos, by their ID.
    case person(String)
}

/// The whole library as one long page of photos and videos, a month to a section.
/// The Swift counterpart of `apps/web/src/stream/StreamPage.tsx`.
struct StreamScreen: View {
    @Environment(LibraryModel.self) private var library
    @AppStorage("replay.streamOrder") private var order = StreamOrder.newest
    @AppStorage("replay.kindFilter") private var filter = KindFilter.all

    @State private var path: [Route] = []
    @State private var search = ""
    @State private var searching = false
    @State private var grid = GridController()
    @State private var nearTimer: Task<Void, Never>?
    /// The page at the top of the screen.
    @State private var active: String?
    @State private var viewer: ViewerState?
    /// The page the viewer was opened on and the one it was last on, for bringing the
    /// grid along when the viewer closes somewhere else.
    @State private var viewed: (opened: String, last: String)?
    /// The videos behind "Continue watching", by ID.
    @State private var resumableItems: [String: Item] = [:]
    @State private var selection = Selection()
    @State private var done: EditDone?

    private var query: String { search.trimmingCharacters(in: .whitespaces) }

    var body: some View {
        NavigationStack(path: $path) {
            content
                .background(Theme.background.ignoresSafeArea())
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) { Wordmark(size: 24).fixedSize() }.withoutSharedBackground()
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        if selection.active {
                            Button("Done") { selection.stop() }.fontWeight(.medium)
                        } else {
                            NavigationLink(value: Route.people) {
                                Image(systemName: "person.2")
                            }
                            .accessibilityLabel("People")
                            NavigationLink(value: Route.favorites) {
                                Image(systemName: "heart")
                            }
                            .accessibilityLabel("Your favourites")
                            AddButton()
                            LibraryMenu(onPick: { selection.start() })
                        }
                    }
                }
                .toolbarBackground(Theme.background, for: .navigationBar)
                .navigationDestination(for: Route.self) { route in
                    switch route {
                    case .event(let name): EventScreen(name: name, onRoute: go)
                    case .favorites: FavoritesScreen(onRoute: go)
                    case .people: PeopleScreen()
                    case .person(let id): PersonScreen(personID: id, onRoute: go, onMerged: { replace(.person(id), with: .person($0)) })
                    }
                }
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    VStack(spacing: 0) {
                        if let done { UndoNote(done: done) { self.done = nil } }
                        if selection.active, path.isEmpty, query.isEmpty { SelectionBar(selection: selection) { done = $0 } }
                    }
                }
        }
        .searchable(text: $search, isPresented: $searching, prompt: "Search people, places, things and dates")
        .autocorrectionDisabled()
        .fullScreenCover(item: $viewer, onDismiss: viewerClosed) { state in
            ViewerScreen(source: viewerSource, state: state, onRoute: go)
                .environment(library)
        }
        .onChange(of: viewer?.section) {
            if let section = viewer?.section { viewed?.last = section }
        }
        .task(id: library.resumable.map(\.itemID)) { await loadResumable() }
    }

    // MARK: What is shown

    /// The pages of the stream, as the grid lays them out.
    private var sections: [GridSection] {
        StreamRules.listBuckets(library.months, order: order, filter: filter).compactMap { entry in
            let groups = library.store.groups(entry.bucket, order: order, filter: filter)
            // An older summary cannot say which pages hold the kind asked for, so some only turn out empty once loaded.
            if let groups, groups.isEmpty { return nil }
            return GridSection(
                key: entry.bucket,
                title: StreamRules.label(of: entry.bucket),
                count: groups?.reduce(0) { $0 + $1.items.count } ?? entry.count,
                groups: groups,
                stamp: library.store.stamp(entry.bucket) ?? 0
            )
        }
    }

    private var tileContext: TileContext {
        TileContext(
            libraryID: library.libraryID,
            session: library.mediaSession,
            favorites: library.favorites,
            picked: selection.active ? selection.ids : nil
        )
    }

    @ViewBuilder private var content: some View {
        if library.months == nil {
            if let error = library.errorMessage {
                ContentUnavailableView("Could not load the library", systemImage: "wifi.slash", description: Text(error))
            } else {
                ProgressView("Loading the library").frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        } else if StreamRules.listBuckets(library.months, order: order).isEmpty {
            ContentUnavailableView(
                "Nothing here yet",
                systemImage: "photo.on.rectangle.angled",
                description: Text("Add photos and videos with the + button.")
            )
        } else {
            let sections = sections
            ZStack {
                stream(sections)
                if !query.isEmpty {
                    SearchResults(query: query, onDate: jump, onRoute: go, onQuery: { search = $0 })
                        .background(Theme.background)
                }
            }
        }
    }

    private func stream(_ sections: [GridSection]) -> some View {
        let marks = RailMark.marks(for: sections.map(\.key))
        let showsRail = marks.count > 1
        return ZStack(alignment: .trailing) {
            StreamGrid(
                sections: sections,
                variant: "\(order.rawValue)|\(filter.rawValue)",
                context: tileContext,
                controller: grid,
                trailingInset: showsRail ? YearRail.width : 0,
                header: {
                    StreamHeader(
                        library: library.library,
                        resumable: resumable,
                        context: tileContext,
                        filter: $filter,
                        order: $order,
                        onResume: { open($0, section: $0.bucket) }
                    )
                },
                onOpen: { item, section in open(item, section: section) },
                onEvent: { go(.event($0)) },
                onNear: nearChanged,
                onActive: { active = $0 }
            )
            .ignoresSafeArea()

            if filter != .all, sections.isEmpty {
                Text(filter.noneMessage).foregroundStyle(.secondary).frame(maxWidth: .infinity)
            }
            if showsRail {
                // At the very top, above the first month, the first year is the one in view.
                YearRail(marks: marks, active: (active ?? sections.first?.key).map(StreamRules.markLabel), onJump: { grid.scroll(toSection: $0) })
                    .padding(.vertical, 8)
            }
        }
        .onChange(of: filter) { keepPlace(in: sections) }
        .onDisappear { library.store.hold([], for: "stream") }
    }

    /// Scrolling fast passes many pages. Only the ones still near the screen a moment later are loaded.
    private func nearChanged(_ keys: [String]) {
        nearTimer?.cancel()
        nearTimer = Task {
            try? await Task.sleep(for: .milliseconds(120))
            guard !Task.isCancelled else { return }
            library.store.hold(keys, for: "stream")
        }
    }

    /// Changing the filter keeps to the same time, or the nearest after it that has anything of that kind.
    private func keepPlace(in sections: [GridSection]) {
        guard let active, grid.isPastHeader else { return }
        let target = sections.first { $0.key == active }
            ?? sections.first { StreamRules.compare($0.key, active, order: order) > 0 }
            ?? sections.last
        if let target { grid.scroll(toSection: target.key) }
    }

    /// Goes to a date picked from the search results.
    private func jump(to bucket: String) {
        search = ""
        searching = false
        // A date the filter hides is shown with everything else, rather than not gone to.
        if filter != .all, !StreamRules.listBuckets(library.months, order: order, filter: filter).contains(where: { $0.bucket == bucket }) {
            filter = .all
        }
        grid.scroll(toSection: bucket)
    }

    private func go(_ route: Route) {
        search = ""
        searching = false
        selection.stop()
        if path.last != route { path.append(route) }
    }

    /// Swaps one page for another, as when the person on it has been merged into someone else.
    private func replace(_ route: Route, with other: Route) {
        guard let index = path.lastIndex(of: route) else { return }
        path[index] = other
    }

    // MARK: The viewer

    private func open(_ item: Item, section: String) {
        if selection.active {
            selection.toggle(item)
            return
        }
        // Something the filter hides is shown with everything else, rather than not at all.
        if !filter.matches(item.kind) { filter = .all }
        viewed = (section, section)
        viewer = ViewerState(section: section, item: item)
    }

    /// The viewer steps through one page of the stream at a time, then on to the next.
    private var viewerSource: ViewerSource {
        let (store, order, filter) = (library.store, order, filter)
        var keys = StreamRules.listBuckets(library.months, order: order, filter: filter).map(\.bucket)
            // Pages that turned out to hold nothing of the kind asked for are stepped over.
            .filter { store.groups($0, order: order, filter: filter)?.isEmpty != true }
        // The page being looked at stays, even if the last thing on it has just gone.
        if let section = viewer?.section, !keys.contains(section) {
            let index = keys.firstIndex { StreamRules.compare($0, section, order: order) > 0 } ?? keys.count
            keys.insert(section, at: index)
        }
        return ViewerSource(
            sections: keys,
            items: { store.displayed($0, order: order, filter: filter) },
            isFresh: { store.isFresh($0) },
            want: { store.hold($0, for: "viewer") },
            sectionForBucket: { $0 }
        )
    }

    private func viewerClosed() {
        library.playback.stop()
        library.store.hold([], for: "viewer")
        // The grid behind is brought to the page that was being looked at, so closing lands nearby.
        if let viewed, viewed.last != viewed.opened { grid.scroll(toSection: viewed.last) }
        viewed = nil
    }

    // MARK: Continue watching

    /// Videos started and not finished, most recent first.
    private var resumable: [ResumableVideo] {
        library.resumable.compactMap { entry in
            resumableItems[entry.itemID].map { ResumableVideo(item: $0, progress: entry.progress) }
        }
    }

    /// Fetched by ID: they may be on any page of the stream.
    private func loadResumable() async {
        let ids = library.resumable.map(\.itemID)
        guard !ids.isEmpty else {
            resumableItems = [:]
            return
        }
        guard let items = try? await library.fetchItems(ids: ids), !Task.isCancelled else { return }
        resumableItems = Dictionary(uniqueKeysWithValues: items.map { ($0.id, $0) })
    }
}
