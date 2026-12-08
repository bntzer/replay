import Foundation

/// A photo or video from `libraries/{libraryId}/items/{itemId}`. Mirrors `ItemDoc` in `packages/shared`.
struct Item: Identifiable, Equatable, StreamGroupable {
    struct Original: Equatable {
        /// Where the original file is kept. Always inside the item's own library.
        let key: String
        let bytes: Int64
        let fileName: String
        let contentType: String
    }

    /// The motion clip of a Live Photo.
    struct Live: Equatable {
        let durationSec: Double
        let original: Original
    }

    let id: String
    let kind: ItemKind
    /// Wall-clock time as `YYYY-MM-DDTHH:mm:ss`, with no timezone. Nil when undated.
    let takenAt: String?
    let datePrecision: DatePrecision
    /// Which page of the stream the item is on.
    let bucket: String
    /// From the folder the file was imported from, or given by an admin.
    let event: String?
    let caption: String
    /// Size as displayed, after rotation.
    let width: Int
    let height: Int
    /// Videos only.
    let durationSec: Double?
    let live: Live?
    let original: Original
    /// Nil for the archive import.
    let uploadedBy: String?
    /// Everyone whose face is in it, by person ID.
    let people: [String]
    /// What is in it, as shown: found automatically or added by someone.
    let tags: [String]

    init(
        id: String,
        kind: ItemKind = .photo,
        takenAt: String? = nil,
        datePrecision: DatePrecision = .unknown,
        bucket: String? = nil,
        event: String? = nil,
        caption: String = "",
        width: Int = 4,
        height: Int = 3,
        durationSec: Double? = nil,
        live: Live? = nil,
        original: Original = Original(key: "", bytes: 0, fileName: "", contentType: "application/octet-stream"),
        uploadedBy: String? = nil,
        people: [String] = [],
        tags: [String] = []
    ) {
        self.id = id
        self.kind = kind
        self.takenAt = takenAt
        self.datePrecision = datePrecision
        self.bucket = bucket ?? StreamRules.bucket(of: TakenDate(takenAt: takenAt, datePrecision: datePrecision))
        self.event = event
        self.caption = caption
        self.width = width
        self.height = height
        self.durationSec = durationSec
        self.live = live
        self.original = original
        self.uploadedBy = uploadedBy
        self.people = people
        self.tags = tags
    }

    /// Reads a Firestore document. Nil when it is not an item this app can show.
    init?(id: String, data: [String: Any]) {
        guard let kind = (data["kind"] as? String).flatMap(ItemKind.init),
              data["status"] as? String == "ready",
              let original = Self.original(from: data["original"])
        else { return nil }

        let precision = (data["datePrecision"] as? String).flatMap(DatePrecision.init) ?? .unknown
        var date = TakenDate(takenAt: data["takenAt"] as? String, datePrecision: precision)
        // A date that does not hold together is shown as no date, rather than as a wrong one.
        if !Dates.isValid(date) { date = .undated }

        let width = (data["width"] as? NSNumber)?.intValue ?? 0
        let height = (data["height"] as? NSNumber)?.intValue ?? 0
        let event = (data["event"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let stored = data["bucket"] as? String

        var live: Live?
        if let entry = data["live"] as? [String: Any], let clip = Self.original(from: entry["original"]) {
            live = Live(durationSec: (entry["durationSec"] as? NSNumber)?.doubleValue ?? 0, original: clip)
        }

        self.init(
            id: id,
            kind: kind,
            takenAt: date.takenAt,
            datePrecision: date.datePrecision,
            // The stored page is what the item was found under, so it is trusted over the date.
            bucket: stored.flatMap { StreamRules.isBucket($0) ? $0 : nil },
            event: event.flatMap { $0.isEmpty ? nil : $0 },
            caption: (data["caption"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
            width: width > 0 ? width : (kind == .video ? 16 : 4),
            height: height > 0 ? height : (kind == .video ? 9 : 3),
            durationSec: (data["durationSec"] as? NSNumber)?.doubleValue,
            live: live,
            original: original,
            uploadedBy: data["uploadedBy"] as? String,
            people: data["people"] as? [String] ?? [],
            tags: data["tags"] as? [String] ?? []
        )
    }

    private static func original(from value: Any?) -> Original? {
        guard let entry = value as? [String: Any], let key = entry["key"] as? String, !key.isEmpty else { return nil }
        return Original(
            key: key,
            bytes: (entry["bytes"] as? NSNumber)?.int64Value ?? 0,
            fileName: entry["fileName"] as? String ?? "",
            contentType: entry["contentType"] as? String ?? "application/octet-stream"
        )
    }

    var date: TakenDate { TakenDate(takenAt: takenAt, datePrecision: datePrecision) }
    var aspectRatio: Double { Double(width) / Double(height) }
    var isLive: Bool { live != nil }

    /// What to call it where there is room for one line: the caption, else its event, else its date.
    var title: String {
        if !caption.isEmpty { return caption }
        if let event { return event }
        return Dates.format(date)
    }

    /// What VoiceOver says for it in the grid.
    var accessibilityLabel: String {
        let what = kind == .video ? "Video" : (isLive ? "Live Photo" : "Photo")
        return [what, Dates.format(date), event].compactMap { $0 }.joined(separator: ", ")
    }
}

/// A `libraries/{libraryId}/members/{uid}/progress/{itemId}` document.
struct WatchProgress: Equatable {
    let positionSec: Double
    let durationSec: Double
    /// Nil for an instant while a local write waits for the server's clock.
    let updatedAt: Date?

    /// Worth offering to resume: past the opening seconds and not as good as finished.
    var isResumable: Bool {
        durationSec > 0 && positionSec >= 10 && positionSec < durationSec * 0.95
    }

    var fractionWatched: Double {
        durationSec > 0 ? min(1, max(0, positionSec / durationSec)) : 0
    }
}

/// What someone may do in one library. Mirrors `Role` in `packages/shared`.
enum Role: String {
    case owner, admin, member

    var canAdminister: Bool { self != .member }
}

/// One of the libraries an account belongs to.
struct Membership: Equatable, Identifiable {
    let libraryID: String
    let role: Role
    var id: String { libraryID }

    /// Reads the `libs` claim (library ID to role), by library ID.
    static func all(from claims: [String: Any]) -> [Membership] {
        guard let libs = claims["libs"] as? [String: Any] else { return [] }
        return libs
            .compactMap { id, role -> Membership? in
                guard let role = (role as? String).flatMap(Role.init), isLibraryID(id) else { return nil }
                return Membership(libraryID: id, role: role)
            }
            .sorted { $0.libraryID < $1.libraryID }
    }

    /// 8 to 32 lower-case letters and digits, as `LIBRARY_ID_PATTERN` in `packages/shared`.
    static func isLibraryID(_ text: String) -> Bool {
        (8...32).contains(text.utf8.count) && text.utf8.allSatisfy {
            (UInt8(ascii: "a")...UInt8(ascii: "z")).contains($0) || (UInt8(ascii: "0")...UInt8(ascii: "9")).contains($0)
        }
    }
}

enum Invite {
    /// Pulls the code out of a pasted invite link, or accepts a bare code.
    static func code(from text: String) -> String? {
        let separators = CharacterSet(charactersIn: "/?#").union(.whitespacesAndNewlines)
        guard let candidate = text.components(separatedBy: separators).last(where: { !$0.isEmpty }) else { return nil }
        let valid = candidate.count == 24 && candidate.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber) }
        return valid ? candidate : nil
    }
}
