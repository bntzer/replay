import FirebaseFirestore
import Observation

/// Loads the stream a page ("bucket") at a time and keeps the pages near the screen live.
/// One of these exists per open library. The Swift counterpart of `apps/web/src/data/buckets.ts`.
@MainActor
@Observable
final class BucketStore {
    /// How long a page stays live after it scrolls away, in case it scrolls straight back.
    static let linger: Duration = .seconds(20)
    /// Pages kept in memory after their listeners have stopped, so going back to them shows something at once.
    static let maxIdle = 60

    private final class Entry {
        /// Nil until the first answer that can be trusted arrives.
        var items: [Item]?
        /// True once the server has confirmed the contents, rather than the phone's memory of them.
        var fresh = false
        /// Counts up whenever `items` changes, so callers can tell without comparing them.
        var stamp = 0
        var users = 0
        var listener: ListenerRegistration?
        var release: Task<Void, Never>?
        var lastUsed = 0
        /// The page as the grid shows it, worked out once for each order and filter asked for.
        var shown: [String: [StreamGroup<Item>]] = [:]
    }

    /// Changes whenever any page's contents do. Reading a page reads this, so views follow along.
    private(set) var version = 0

    @ObservationIgnored private let libraryID: String
    @ObservationIgnored private var entries: [String: Entry] = [:]
    @ObservationIgnored private var clock = 0
    /// Who wants which pages kept live. See `hold(_:for:)`.
    @ObservationIgnored private var holds: [String: [String: () -> Void]] = [:]

    init(libraryID: String) {
        self.libraryID = libraryID
    }

    /// A page's items, in no particular order. Nil until loaded.
    func items(_ bucket: String) -> [Item]? {
        _ = version
        return entries[bucket]?.items
    }

    /// Whether a page's contents have been confirmed by the server. Until then they are
    /// what this phone last saw, which may be missing newer items.
    func isFresh(_ bucket: String) -> Bool {
        _ = version
        return entries[bucket]?.fresh ?? false
    }

    /// Identifies one state of a page's contents, for telling cheaply whether they changed. Nil until loaded.
    func stamp(_ bucket: String) -> Int? {
        _ = version
        guard let entry = entries[bucket], entry.items != nil else { return nil }
        return entry.stamp
    }

    /// A page of the given kind, grouped and ordered the way the grid shows it. Nil until loaded.
    func groups(_ bucket: String, order: StreamOrder, filter: KindFilter) -> [StreamGroup<Item>]? {
        _ = version
        guard let entry = entries[bucket], let items = entry.items else { return nil }
        let key = "\(order.rawValue)|\(filter.rawValue)"
        if let groups = entry.shown[key] { return groups }
        let groups = StreamRules.group(filter == .all ? items : items.filter { filter.matches($0.kind) }, order: order)
        entry.shown[key] = groups
        return groups
    }

    /// The page's items in the order the grid shows them, which is the order the viewer steps through.
    func displayed(_ bucket: String, order: StreamOrder, filter: KindFilter) -> [Item]? {
        groups(bucket, order: order, filter: filter)?.flatMap(\.items)
    }

    /// Starts loading a page and keeps it live until the returned closure is called.
    func retain(_ bucket: String) -> () -> Void {
        let entry = entries[bucket] ?? Entry()
        entries[bucket] = entry
        clock += 1
        entry.lastUsed = clock
        entry.users += 1
        entry.release?.cancel()
        entry.release = nil

        if entry.listener == nil {
            let query = Firestore.firestore().collection("libraries").document(libraryID).collection("items")
                .whereField("bucket", isEqualTo: bucket)
            entry.listener = query.addSnapshotListener(includeMetadataChanges: true) { [weak self, weak entry] snapshot, _ in
                Task { @MainActor in
                    guard let self, let entry else { return }
                    guard let snapshot else {
                        // Left as it is. The page shows what it last had, and loads again when next wanted.
                        entry.listener?.remove()
                        entry.listener = nil
                        entry.fresh = false
                        return
                    }
                    // An empty answer from the local cache means "not fetched yet", not "nothing here".
                    if snapshot.isEmpty, snapshot.metadata.isFromCache, entry.items == nil { return }
                    let items = snapshot.documents.compactMap { Item(id: $0.documentID, data: $0.data()) }
                    let fresh = !snapshot.metadata.isFromCache
                    if items == entry.items, fresh == entry.fresh { return }
                    if items != entry.items {
                        entry.items = items
                        entry.stamp += 1
                        entry.shown = [:]
                    }
                    entry.fresh = fresh
                    self.version += 1
                }
            }
        }

        var released = false
        return { [weak self, weak entry] in
            guard !released, let self, let entry else { return }
            released = true
            entry.users -= 1
            guard entry.users <= 0 else { return }
            entry.release = Task { [weak self, weak entry] in
                try? await Task.sleep(for: Self.linger)
                guard !Task.isCancelled, let self, let entry else { return }
                entry.release = nil
                entry.listener?.remove()
                entry.listener = nil
                entry.fresh = false
                self.forgetIdle()
            }
        }
    }

    /// Keeps exactly these pages live on behalf of `owner`, letting go of any it held before.
    /// Each screen that shows pages passes its own name.
    func hold(_ buckets: some Sequence<String>, for owner: String) {
        let wanted = Set(buckets)
        var held = holds[owner] ?? [:]
        for bucket in wanted where held[bucket] == nil {
            held[bucket] = retain(bucket)
        }
        for (bucket, release) in held where !wanted.contains(bucket) {
            release()
            held[bucket] = nil
        }
        holds[owner] = held.isEmpty ? nil : held
    }

    private func forgetIdle() {
        let idle = entries.filter { $0.value.users <= 0 && $0.value.listener == nil }
            .sorted { $0.value.lastUsed < $1.value.lastUsed }
        for (bucket, _) in idle.prefix(max(0, idle.count - Self.maxIdle)) {
            entries[bucket] = nil
        }
    }

    func dispose() {
        for entry in entries.values {
            entry.release?.cancel()
            entry.listener?.remove()
        }
        entries = [:]
        holds = [:]
    }
}
