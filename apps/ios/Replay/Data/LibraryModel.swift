import FirebaseAuth
import FirebaseFirestore
import FirebaseFunctions
import Observation

/// What the library document says about itself.
struct LibraryInfo: Equatable {
    let name: String
    let photoCount: Int
    let videoCount: Int
}

/// Another library the account can switch to.
struct LibraryChoice: Equatable, Identifiable {
    let id: String
    let name: String
}

/// One member's view of one family library: what is in it, what they have marked and
/// watched, and what they may do. Shared by every screen behind the sign-in.
/// The Swift counterpart of `apps/web/src/data/LibraryProvider.tsx`.
@MainActor
@Observable
final class LibraryModel {
    /// Nil until it has loaded.
    private(set) var library: LibraryInfo?
    /// The account's other libraries, by name. Empty for someone who belongs to one family.
    private(set) var otherLibraries: [LibraryChoice] = []
    /// How many items each page of the stream holds. Nil until known.
    private(set) var months: MonthsSummary?
    private(set) var events: [EventEntry] = []
    /// False until the list of events has arrived.
    private(set) var eventsLoaded = false
    /// For picture and video addresses. Nil until one has been issued.
    private(set) var mediaSession: MediaSession?
    /// Each person's own. Nobody else in the family sees them.
    private(set) var favorites: Set<String> = []
    /// False until the first read of `favorites` finishes.
    private(set) var favoritesLoaded = false
    private(set) var progress: [String: WatchProgress] = [:]
    /// False until the first read of `progress` finishes, or fails.
    private(set) var progressLoaded = false
    /// Names of the library's members, for "added by".
    private(set) var memberNames: [String: String] = [:]
    /// Everyone the faces belong to, by person ID.
    private(set) var people: [String: PersonSummary] = [:]
    /// False until the list of people has arrived.
    private(set) var peopleLoaded = false
    /// Most used first.
    private(set) var tags: [TagEntry] = []
    private(set) var errorMessage: String?

    let user: User
    /// The family library being shown. Everything read or written here sits under it.
    let libraryID: String
    let role: Role
    let store: BucketStore
    let playback = Playback()

    @ObservationIgnored private let auth: AuthModel
    @ObservationIgnored private var listeners: [ListenerRegistration] = []
    @ObservationIgnored private var tokenTask: Task<Void, Never>?
    @ObservationIgnored private var namesTask: Task<Void, Never>?

    init(user: User, libraryID: String, role: Role, auth: AuthModel) {
        self.user = user
        self.libraryID = libraryID
        self.role = role
        self.auth = auth
        store = BucketStore(libraryID: libraryID)
    }

    /// Tells one account's view of one library, in one role, from any other.
    var key: String { "\(user.uid):\(libraryID):\(role.rawValue)" }
    var isAdmin: Bool { role.canAdminister }

    var libraryDocument: DocumentReference {
        Firestore.firestore().collection("libraries").document(libraryID)
    }

    private var memberDocument: DocumentReference {
        libraryDocument.collection("members").document(user.uid)
    }

    // MARK: Listening

    func start() {
        guard listeners.isEmpty else { return }
        let failed = "Could not load the library. Check your connection."

        listeners.append(
            libraryDocument.addSnapshotListener { [weak self] snapshot, _ in
                Task { @MainActor in
                    guard let self, let data = snapshot?.data() else { return }
                    self.library = LibraryInfo(
                        name: data["name"] as? String ?? "Library",
                        photoCount: (data["photoCount"] as? NSNumber)?.intValue ?? 0,
                        videoCount: (data["videoCount"] as? NSNumber)?.intValue ?? 0
                    )
                }
            }
        )

        // Metadata changes are included so that the server confirming an empty library is reported.
        listeners.append(
            libraryDocument.collection("summary").document("months")
                .addSnapshotListener(includeMetadataChanges: true) { [weak self] snapshot, _ in
                    Task { @MainActor in
                        guard let self else { return }
                        guard let snapshot else {
                            self.errorMessage = failed
                            return
                        }
                        // A missing summary means an empty library, but only once the server has said so.
                        if let data = snapshot.data() {
                            let summary = MonthsSummary(data: data)
                            if summary != self.months { self.months = summary }
                        } else if !snapshot.metadata.isFromCache {
                            self.months = MonthsSummary()
                        }
                        self.errorMessage = nil
                    }
                }
        )

        listeners.append(
            libraryDocument.collection("summary").document("events").addSnapshotListener { [weak self] snapshot, _ in
                Task { @MainActor in
                    guard let self, let snapshot else { return }
                    self.events = StreamRules.listEvents(EventsSummary(data: snapshot.data() ?? [:]))
                    self.eventsLoaded = true
                }
            }
        )

        listeners.append(
            memberDocument.collection("favorites").addSnapshotListener { [weak self] snapshot, _ in
                Task { @MainActor in
                    guard let self, let snapshot else { return }
                    self.favorites = Set(snapshot.documents.map(\.documentID))
                    self.favoritesLoaded = true
                }
            }
        )

        listeners.append(
            memberDocument.collection("progress").addSnapshotListener { [weak self] snapshot, _ in
                Task { @MainActor in
                    guard let self else { return }
                    if let snapshot {
                        self.progress = Dictionary(
                            uniqueKeysWithValues: snapshot.documents.map { ($0.documentID, Self.progress(from: $0.data())) }
                        )
                    }
                    // Watching still works without saved positions.
                    self.progressLoaded = true
                }
            }
        )

        listeners.append(
            libraryDocument.collection("members").addSnapshotListener { [weak self] snapshot, _ in
                Task { @MainActor in
                    guard let self, let snapshot else { return }
                    self.memberNames = Dictionary(
                        uniqueKeysWithValues: snapshot.documents.map { ($0.documentID, Self.memberName(from: $0.data())) }
                    )
                }
            }
        )

        listeners.append(
            libraryDocument.collection("summary").document("people").addSnapshotListener { [weak self] snapshot, _ in
                Task { @MainActor in
                    guard let self, let snapshot else { return }
                    let people = People.read(snapshot.data())
                    if people != self.people { self.people = people }
                    self.peopleLoaded = true
                }
            }
        )

        listeners.append(
            libraryDocument.collection("summary").document("tags").addSnapshotListener { [weak self] snapshot, _ in
                Task { @MainActor in
                    guard let self, let snapshot else { return }
                    let tags = Tags.read(snapshot.data())
                    if tags != self.tags { self.tags = tags }
                }
            }
        )

        tokenTask = Task { [weak self] in await self?.keepMediaSessionFresh() }
        namesTask = Task { [weak self] in await self?.loadOtherLibraries() }
        UploadQueue.shared.bind(uid: user.uid, libraryID: libraryID)
    }

    func stop() {
        UploadQueue.shared.unbind()
        playback.stop()
        listeners.forEach { $0.remove() }
        listeners = []
        store.dispose()
        tokenTask?.cancel()
        tokenTask = nil
        namesTask?.cancel()
        namesTask = nil
    }

    /// What to call a member: their name, else the start of their address.
    nonisolated static func memberName(from data: [String: Any]) -> String {
        if let name = data["displayName"] as? String, !name.isEmpty { return name }
        if let email = data["email"] as? String, let start = email.split(separator: "@").first, !start.isEmpty {
            return String(start)
        }
        return "A family member"
    }

    private static func progress(from data: [String: Any]) -> WatchProgress {
        WatchProgress(
            positionSec: (data["positionSec"] as? NSNumber)?.doubleValue ?? 0,
            durationSec: (data["durationSec"] as? NSNumber)?.doubleValue ?? 0,
            updatedAt: (data["updatedAt"] as? Timestamp)?.dateValue()
        )
    }

    /// The names of the other libraries, for people who belong to more than one family.
    private func loadOtherLibraries() async {
        let others = auth.memberships.map(\.libraryID).filter { $0 != libraryID }
        var choices: [LibraryChoice] = []
        for id in others {
            let snapshot = try? await Firestore.firestore().collection("libraries").document(id).getDocument()
            choices.append(LibraryChoice(id: id, name: snapshot?.data()?["name"] as? String ?? "Library"))
        }
        if Task.isCancelled { return }
        otherLibraries = choices.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    func switchLibrary(to id: String) {
        auth.switchLibrary(to: id)
    }

    private func keepMediaSessionFresh() async {
        while !Task.isCancelled {
            var wait: TimeInterval = 30
            do {
                let session = try await MediaAccess.shared.session(
                    for: user,
                    libraryID: libraryID,
                    minRemaining: MediaAccess.browseMinRemaining
                )
                if session != mediaSession { mediaSession = session }
                wait = max(60, session.remaining - MediaAccess.browseMinRemaining)
            } catch MediaAccessError.forbidden {
                // Access was revoked. Re-reading the account sends them to the right screen.
                await auth.recheckAccess()
            } catch {}
            try? await Task.sleep(for: .seconds(wait))
        }
    }

    // MARK: Watching

    /// The videos worth resuming, most recently watched first.
    var resumable: [(itemID: String, progress: WatchProgress)] {
        progress
            .filter { $0.value.isResumable }
            // A write still waiting for the server's timestamp is the newest there is.
            .sorted { ($0.value.updatedAt ?? .distantFuture) > ($1.value.updatedAt ?? .distantFuture) }
            .prefix(8)
            .map { (itemID: $0.key, progress: $0.value) }
    }

    func saveProgress(itemID: String, positionSec: Double, durationSec: Double) {
        guard durationSec.isFinite, durationSec > 0, positionSec.isFinite else { return }
        let round = { (value: Double) in (value * 10).rounded() / 10 }
        memberDocument.collection("progress").document(itemID).setData([
            "positionSec": round(min(max(positionSec, 0), durationSec)),
            "durationSec": round(durationSec),
            "updatedAt": FieldValue.serverTimestamp(),
        ])
    }

    // MARK: Actions

    func setFavorite(_ itemID: String, _ favorite: Bool) async throws {
        let document = memberDocument.collection("favorites").document(itemID)
        if favorite {
            try await document.setData(["addedAt": FieldValue.serverTimestamp()])
        } else {
            try await document.delete()
        }
    }

    /// Changes an item's caption, event and date. Admins only. `date` is as typed: see `Dates.parseInput`.
    /// Returns the page of the stream the item is on afterwards.
    func updateItem(_ itemID: String, caption: String, event: String?, date: String) async throws -> String {
        let result = try await AppConfig.functions.httpsCallable("updateItem").call([
            "libraryId": libraryID,
            "itemId": itemID,
            "caption": caption,
            "event": event ?? NSNull(),
            "date": date,
        ] as [String: Any])
        return (result.data as? [String: Any])?["bucket"] as? String ?? ""
    }

    /// Deletes an item, and its original, for everyone. Your own, or anything for admins.
    func deleteItem(_ itemID: String) async throws {
        _ = try await AppConfig.functions.httpsCallable("deleteItem").call(["libraryId": libraryID, "itemId": itemID])
    }

    func canDelete(_ item: Item) -> Bool {
        isAdmin || item.uploadedBy == user.uid
    }

    /// Who added an item, for "Added by". Nil for the archive import.
    func addedBy(_ item: Item) -> String? {
        guard let uid = item.uploadedBy else { return nil }
        return memberNames[uid] ?? "a former member"
    }

    /// Firestore takes at most this many IDs in one `in` query.
    nonisolated static let inLimit = 30

    /// The items with these IDs, for lists that are not a page of the stream: favourites, and
    /// videos part-watched. IDs whose item has since been deleted are simply absent.
    func fetchItems(ids: [String]) async throws -> [Item] {
        let items = libraryDocument.collection("items")
        var found: [Item] = []
        for chunk in Self.chunks(of: ids, size: Self.inLimit) {
            let snapshot = try await items.whereField(FieldPath.documentID(), in: chunk).getDocuments()
            found += snapshot.documents.compactMap { Item(id: $0.documentID, data: $0.data()) }
        }
        return found
    }

    nonisolated static func chunks<T>(of values: [T], size: Int) -> [[T]] {
        stride(from: 0, to: values.count, by: size).map { Array(values[$0..<min($0 + size, values.count)]) }
    }

    /// Everything filed under one event, kept up to date. `fresh` is false while the answer
    /// is only what this phone remembers. `items` is nil when the listener fails.
    func listen(toEvent name: String, onChange: @escaping @MainActor (_ items: [Item]?, _ fresh: Bool) -> Void) -> ListenerRegistration {
        final class Seen { var answered = false }
        let seen = Seen()
        return libraryDocument.collection("items").whereField("event", isEqualTo: name)
            .addSnapshotListener(includeMetadataChanges: true) { snapshot, _ in
                Task { @MainActor in
                    guard let snapshot else {
                        onChange(nil, false)
                        return
                    }
                    // An empty answer from the local cache means "not fetched yet", not "nothing here".
                    if snapshot.isEmpty, snapshot.metadata.isFromCache, !seen.answered { return }
                    seen.answered = true
                    onChange(
                        snapshot.documents.compactMap { Item(id: $0.documentID, data: $0.data()) },
                        !snapshot.metadata.isFromCache
                    )
                }
            }
    }
}

/// What a callable said went wrong, in its own words where it gave any.
func failureMessage(_ error: Error, fallback: String) -> String {
    let nsError = error as NSError
    // Only the functions' own refusals are worded for people. Anything else is a connection problem.
    guard nsError.domain == FunctionsErrorDomain,
          let code = FunctionsErrorCode(rawValue: nsError.code),
          ![.internal, .unavailable, .deadlineExceeded, .unknown].contains(code)
    else { return fallback }
    let message = nsError.localizedDescription
    return message.isEmpty ? fallback : message
}
