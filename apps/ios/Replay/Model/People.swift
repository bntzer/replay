import Foundation

/// Someone in `libraries/{libraryId}/summary/people`. Mirrors `PersonSummary` in `packages/shared`.
/// A person with no name is a group of faces the clustering found.
struct PersonSummary: Identifiable, Equatable {
    let id: String
    let name: String
    var aliases: [String] = []
    let count: Int
    var coverFaceID: String?
    var hidden = false
    var born: Int?

    var label: String { name.isEmpty ? People.unnamed : name }
}

/// Someone already in the library, or a name for someone new.
enum Who: Equatable {
    case person(id: String, name: String)
    case new(name: String)

    var name: String {
        switch self {
        case .person(_, let name), .new(let name): name
        }
    }
}

enum People {
    static let unnamed = "Unnamed person"
    static let nameLimit = 100
    static let aliasesMax = 10

    /// Reads the `people` map of the summary document, by person ID.
    static func read(_ data: [String: Any]?) -> [String: PersonSummary] {
        guard let entries = data?["people"] as? [String: Any] else { return [:] }
        var people: [String: PersonSummary] = [:]
        for (id, value) in entries {
            guard let entry = value as? [String: Any], let count = (entry["count"] as? NSNumber)?.intValue else { continue }
            people[id] = PersonSummary(
                id: id,
                name: entry["name"] as? String ?? "",
                aliases: entry["aliases"] as? [String] ?? [],
                count: count,
                coverFaceID: entry["coverFaceId"] as? String,
                hidden: entry["hidden"] as? Bool ?? false,
                born: (entry["born"] as? NSNumber)?.intValue
            )
        }
        return people
    }

    /// Named people by name, then unnamed groups biggest first. Hidden people only when asked for.
    static func list(_ people: [String: PersonSummary], hidden: Bool = false) -> [PersonSummary] {
        people.values
            .filter { $0.count > 0 && (hidden || !$0.hidden) }
            .sorted { a, b in
                if a.name.isEmpty != b.name.isEmpty { return !a.name.isEmpty }
                if !a.name.isEmpty { return a.name.localizedCompare(b.name) == .orderedAscending }
                return a.count != b.count ? a.count > b.count : a.id < b.id
            }
    }

    /// Named people whose name or another name contains every word of the query.
    static func search(_ people: [PersonSummary], query: String) -> [PersonSummary] {
        let words = query.lowercased().split(whereSeparator: \.isWhitespace).map(String.init)
        guard !words.isEmpty else { return [] }
        return people.filter { person in
            guard !person.name.isEmpty else { return false }
            let names = ([person.name] + person.aliases).map { $0.lowercased() }
            return words.allSatisfy { word in names.contains { $0.contains(word) } }
        }
    }
}

/// A tag in `libraries/{libraryId}/summary/tags`.
struct TagEntry: Identifiable, Equatable {
    let key: String
    let name: String
    let count: Int
    var id: String { key }
}

enum Tags {
    static let lengthLimit = 40

    /// How a tag is stored and matched: lower case, single spaces. As `normalizeTag` in `packages/shared`.
    static func normalize(_ name: String) -> String {
        String(name.split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased().prefix(lengthLimit))
    }

    /// Most used first.
    static func read(_ data: [String: Any]?) -> [TagEntry] {
        guard let entries = data?["tags"] as? [String: Any] else { return [] }
        return entries
            .compactMap { key, value -> TagEntry? in
                guard let entry = value as? [String: Any], let name = entry["name"] as? String,
                      let count = (entry["count"] as? NSNumber)?.intValue, count > 0
                else { return nil }
                return TagEntry(key: key, name: name, count: count)
            }
            .sorted { $0.count != $1.count ? $0.count > $1.count : $0.name < $1.name }
    }

    static func search(_ tags: [TagEntry], query: String) -> [TagEntry] {
        let typed = normalize(query)
        guard !typed.isEmpty else { return [] }
        return tags.filter { $0.name.contains(typed) || typed.contains($0.name) }
    }
}

/// A face from `libraries/{libraryId}/faces/{faceId}`. Mirrors `FaceDoc` in `packages/shared`, without the embedding.
struct Face: Identifiable, Equatable {
    let id: String
    let itemID: String
    let kind: ItemKind
    /// Left, top, width and height as fractions of the picture as displayed.
    let box: CGRect
    let personID: String?
    /// Put with `personID` by the clustering, and nobody has checked.
    let isUnsure: Bool
    /// For a face in a video, every second it was seen at.
    let seenAt: [Double]
    let frameSec: Double?

    init?(id: String, data: [String: Any]) {
        guard let itemID = data["itemId"] as? String,
              let kind = (data["kind"] as? String).flatMap(ItemKind.init),
              data["ignored"] as? Bool != true,
              let box = (data["box"] as? [NSNumber])?.map(\.doubleValue), box.count == 4
        else { return nil }
        self.id = id
        self.itemID = itemID
        self.kind = kind
        self.box = CGRect(x: box[0], y: box[1], width: box[2], height: box[3])
        personID = data["personId"] as? String
        isUnsure = data["assignedBy"] as? String == "auto"
        seenAt = (data["seenAt"] as? [NSNumber])?.map(\.doubleValue) ?? []
        frameSec = (data["frameSec"] as? NSNumber)?.doubleValue
    }

    /// Where in a video the face is first seen.
    var firstSeen: Double { seenAt.min() ?? frameSec ?? 0 }
}
