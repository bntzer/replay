import FirebaseFirestore
import FirebaseFunctions
import Foundation

/// A change someone made, which they can take back.
struct EditDone: Identifiable, Equatable {
    let id = UUID()
    let editIDs: [String]
    let message: String
}

/// A place in a video that answers a search.
struct Moment: Identifiable, Equatable {
    let item: Item
    let sec: Double
    /// Found by what is said there, rather than by what it looks like.
    let isSpeech: Bool
    let text: String?
    var id: String { item.id }
}

/// What `searchLibrary` found.
struct SearchAnswer: Equatable {
    /// "picture" when ranked by what the photos look like, "people" or "tags" when listed newest first, or "none".
    let method: String
    /// Best first. Any deleted since are left out.
    let items: [Item]
    let moments: [Moment]
}

/// A person's own document, for what the summary leaves out.
struct PersonDetails: Equatable {
    let name: String
    let aliases: [String]
    let born: Int?
    let hidden: Bool
    let coverFaceID: String?
    /// Set once they have been merged into someone else.
    let mergedInto: String?

    init(data: [String: Any]) {
        name = data["name"] as? String ?? ""
        aliases = data["aliases"] as? [String] ?? []
        born = (data["born"] as? NSNumber)?.intValue
        hidden = data["hidden"] as? Bool ?? false
        coverFaceID = data["coverFaceId"] as? String
        mergedInto = data["mergedInto"] as? String
    }
}

/// An item's date, event, or both, for `editItems`.
struct ItemsChange {
    /// As typed: see `Dates.parseInput`. Empty for undated.
    var date: String?
    /// `.some(nil)` takes them out of their event.
    var event: String??
}

/// Naming faces, tags, search and the other edits the functions make. The Swift counterpart of `apps/web/src/data/actions.ts`.
extension LibraryModel {
    private func call(_ name: String, _ data: [String: Any]) async throws -> [String: Any] {
        var payload = data
        payload["libraryId"] = libraryID
        let result = try await AppConfig.functions.httpsCallable(name).call(payload)
        return result.data as? [String: Any] ?? [:]
    }

    private static func done(_ answer: [String: Any], _ message: String) -> EditDone? {
        (answer["editId"] as? String).map { EditDone(editIDs: [$0], message: message) }
    }

    private static func fields(_ who: Who) -> [String: Any] {
        switch who {
        case .person(let id, _): ["personId": id]
        case .new(let name): ["name": name]
        }
    }

    // MARK: Faces and people

    func nameFaces(_ faceIDs: [String], as who: Who) async throws -> EditDone? {
        let answer = try await call("nameFaces", ["faceIds": faceIDs].merging(Self.fields(who)) { $1 })
        return Self.done(answer, "Named \(who.name).")
    }

    func confirmFaces(_ faceIDs: [String], of personID: String, message: String) async throws -> EditDone? {
        Self.done(try await call("confirmFaces", ["faceIds": faceIDs, "personId": personID]), message)
    }

    func rejectFaces(_ faceIDs: [String], from personID: String, message: String) async throws -> EditDone? {
        Self.done(try await call("rejectFaces", ["faceIds": faceIDs, "personId": personID]), message)
    }

    /// For a statue, a poster, or a face on a screen.
    func ignoreFace(_ faceID: String) async throws -> EditDone? {
        Self.done(try await call("ignoreFaces", ["faceIds": [faceID], "ignored": true]), "Marked as not a face.")
    }

    /// `changes` as `PersonChanges` in the web app: name, aliases, born, hidden.
    func updatePerson(_ personID: String, changes: [String: Any], message: String) async throws -> EditDone? {
        Self.done(try await call("updatePerson", ["personId": personID, "changes": changes]), message)
    }

    func mergePeople(_ from: [String], into personID: String, message: String) async throws -> EditDone? {
        Self.done(try await call("mergePeople", ["from": from, "into": personID]), message)
    }

    /// Says who is in a box drawn on a photo, or in a video at `sec`, with or without a box.
    /// `recognisable` is false when there was no face to learn from, only a person to list.
    func drawFace(itemID: String, box: CGRect?, sec: Double?, who: Who) async throws -> (done: EditDone?, recognisable: Bool) {
        var data: [String: Any] = ["itemId": itemID].merging(Self.fields(who)) { $1 }
        if let box { data["box"] = [box.minX, box.minY, box.width, box.height] }
        if let sec { data["sec"] = sec }
        let answer = try await call("drawFace", data)
        let recognisable = answer["recognisable"] as? Bool ?? false
        let message = recognisable
            ? "Marked \(who.name)."
            : "Marked \(who.name). There is no face to recognise there, so this only says they are in it."
        return (Self.done(answer, message), recognisable)
    }

    /// Takes a change back. Only the person who made it, or an admin, may.
    func undo(_ done: EditDone) async throws {
        for editID in done.editIDs.reversed() {
            _ = try await call("undoEdit", ["editId": editID])
        }
    }

    // MARK: Many items at once

    func tagItems(_ itemIDs: [String], add: [String] = [], remove: [String] = []) async throws -> EditDone? {
        let answer = try await call("tagItems", ["itemIds": itemIDs, "add": add, "remove": remove])
        let changed = plural((answer["changed"] as? NSNumber)?.intValue ?? 0, "item")
        let message = add.isEmpty
            ? "Took “\(remove.joined(separator: ", "))” off \(changed)."
            : "Tagged \(changed) “\(add.joined(separator: ", "))”."
        return Self.done(answer, message)
    }

    /// Admins only.
    func editItems(_ itemIDs: [String], change: ItemsChange, saying what: String) async throws -> EditDone? {
        var data: [String: Any] = ["itemIds": itemIDs]
        if let date = change.date { data["date"] = date }
        if let event = change.event { data["event"] = event ?? NSNull() }
        let answer = try await call("editItems", data)
        let changed = plural((answer["changed"] as? NSNumber)?.intValue ?? 0, "item")
        return Self.done(answer, "\(what) on \(changed).")
    }

    /// Admins only. Returns how many went.
    func deleteItems(_ itemIDs: [String]) async throws -> Int {
        let answer = try await call("deleteItems", ["itemIds": itemIDs])
        return (answer["deleted"] as? NSNumber)?.intValue ?? 0
    }

    // MARK: Search

    func search(_ query: String) async throws -> SearchAnswer {
        let answer = try await call("searchLibrary", ["query": query])
        let hits = (answer["hits"] as? [[String: Any]] ?? []).compactMap { $0["itemId"] as? String }
        let moments = answer["moments"] as? [[String: Any]] ?? []
        var ids: [String] = []
        for id in hits + moments.compactMap({ $0["itemId"] as? String }) where !ids.contains(id) { ids.append(id) }
        let found = Dictionary(uniqueKeysWithValues: try await fetchItems(ids: ids).map { ($0.id, $0) })
        return SearchAnswer(
            method: answer["method"] as? String ?? "none",
            items: hits.compactMap { found[$0] },
            moments: moments.compactMap { entry in
                guard let id = entry["itemId"] as? String, let item = found[id] else { return nil }
                return Moment(
                    item: item,
                    sec: (entry["sec"] as? NSNumber)?.doubleValue ?? 0,
                    isSpeech: entry["source"] as? String == "speech",
                    text: entry["text"] as? String
                )
            }
        )
    }

    // MARK: Listening

    private var faces: CollectionReference { libraryDocument.collection("faces") }

    /// Everyone's photos and videos of one person, kept up to date. Arguments as `listen(toEvent:)`.
    func listen(toPerson personID: String, onChange: @escaping @MainActor (_ items: [Item]?, _ fresh: Bool) -> Void) -> ListenerRegistration {
        final class Seen { var answered = false }
        let seen = Seen()
        return libraryDocument.collection("items").whereField("people", arrayContains: personID)
            .addSnapshotListener(includeMetadataChanges: true) { snapshot, _ in
                Task { @MainActor in
                    guard let snapshot else {
                        onChange(nil, false)
                        return
                    }
                    if snapshot.isEmpty, snapshot.metadata.isFromCache, !seen.answered { return }
                    seen.answered = true
                    onChange(snapshot.documents.compactMap { Item(id: $0.documentID, data: $0.data()) }, !snapshot.metadata.isFromCache)
                }
            }
    }

    /// A person's document. Nil once it is gone.
    func listen(toPersonDetails personID: String, onChange: @escaping @MainActor (PersonDetails?) -> Void) -> ListenerRegistration {
        libraryDocument.collection("people").document(personID).addSnapshotListener { snapshot, _ in
            Task { @MainActor in
                onChange(snapshot?.data().map(PersonDetails.init))
            }
        }
    }

    /// The faces in one photo or video, apart from those said not to be faces. Empty when they cannot be read.
    func listen(toFacesIn itemID: String, onChange: @escaping @MainActor ([Face]) -> Void) -> ListenerRegistration {
        faces.whereField("itemId", isEqualTo: itemID).addSnapshotListener { snapshot, _ in
            Task { @MainActor in
                onChange(snapshot?.documents.compactMap { Face(id: $0.documentID, data: $0.data()) } ?? [])
            }
        }
    }

    /// Where someone is first seen in each video they are in, by item ID.
    func listen(toAppearancesOf personID: String, onChange: @escaping @MainActor ([String: Double]) -> Void) -> ListenerRegistration {
        faces.whereField("personId", isEqualTo: personID).whereField("kind", isEqualTo: ItemKind.video.rawValue)
            .addSnapshotListener { snapshot, _ in
                Task { @MainActor in
                    var first: [String: Double] = [:]
                    for face in snapshot?.documents.compactMap({ Face(id: $0.documentID, data: $0.data()) }) ?? [] {
                        first[face.itemID] = min(first[face.itemID] ?? .infinity, face.firstSeen)
                    }
                    onChange(first)
                }
            }
    }

    /// Faces the clustering put with someone and nobody has checked, least sure first. Nil when they cannot be read.
    func listen(toFacesToCheck personID: String, onChange: @escaping @MainActor ([Face]?) -> Void) -> ListenerRegistration {
        faces.whereField("personId", isEqualTo: personID).whereField("assignedBy", isEqualTo: "auto")
            .order(by: "distance", descending: true)
            .addSnapshotListener { snapshot, _ in
                Task { @MainActor in
                    onChange(snapshot?.documents.compactMap { Face(id: $0.documentID, data: $0.data()) })
                }
            }
    }
}
