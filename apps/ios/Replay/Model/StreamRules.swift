import Foundation

// Swift versions of the stream rules in `packages/shared/src/stream.ts`. The two are
// kept in step by `ReplayTests/StreamTests.swift`, which repeats the shared tests.

enum StreamOrder: String {
    case newest, oldest
}

/// Which items the stream shows. A Live Photo is a photo.
enum KindFilter: String, CaseIterable {
    case all, photo, video

    func matches(_ kind: ItemKind) -> Bool {
        switch self {
        case .all: true
        case .photo: kind == .photo
        case .video: kind == .video
        }
    }

    var label: String {
        switch self {
        case .all: "All"
        case .photo: "Photos"
        case .video: "Videos"
        }
    }

    /// What to say when a list has nothing of this kind.
    var noneMessage: String {
        self == .video ? "There are no videos here." : "There are no photos here."
    }
}

enum ItemKind: String {
    case photo, video
}

/// `libraries/{libraryId}/summary/months`: how many items each page of the stream holds.
struct MonthsSummary: Equatable {
    var buckets: [String: Int] = [:]
    /// The same counts split by kind. Missing from summaries written before these were kept.
    var photos: [String: Int]?
    var videos: [String: Int]?

    init(buckets: [String: Int] = [:], photos: [String: Int]? = nil, videos: [String: Int]? = nil) {
        self.buckets = buckets
        self.photos = photos
        self.videos = videos
    }

    init(data: [String: Any]) {
        buckets = Self.counts(data["buckets"]) ?? [:]
        photos = Self.counts(data["photos"])
        videos = Self.counts(data["videos"])
    }

    static func counts(_ value: Any?) -> [String: Int]? {
        guard let map = value as? [String: Any] else { return nil }
        return map.compactMapValues { ($0 as? NSNumber)?.intValue }
    }
}

struct BucketCount: Equatable, Identifiable {
    let bucket: String
    let count: Int
    var id: String { bucket }
}

/// Anything that can be put in order and captioned in the stream.
protocol StreamGroupable {
    var id: String { get }
    var takenAt: String? { get }
    var datePrecision: DatePrecision { get }
    var event: String? { get }
}

/// A run of items that share a day and an event, the way they are captioned.
struct StreamGroup<T: StreamGroupable> {
    let key: String
    /// The day the group covers, or the whole bucket for items dated less precisely.
    let date: TakenDate
    let event: String?
    var items: [T]

    /// Whether there is anything to say above the group.
    var hasCaption: Bool { date.datePrecision == .day || event != nil }
}

struct EventEntry: Equatable, Identifiable {
    let key: String
    let name: String
    let count: Int
    /// Oldest first.
    let buckets: [String]
    var id: String { key }
}

/// `libraries/{libraryId}/summary/events`, keyed by `StreamRules.eventKey(name)`.
struct EventsSummary: Equatable {
    struct Event: Equatable {
        let name: String
        let buckets: [String: Int]
    }

    var events: [String: Event] = [:]

    init(events: [String: Event] = [:]) {
        self.events = events
    }

    init(data: [String: Any]) {
        guard let map = data["events"] as? [String: Any] else { return }
        for (key, value) in map {
            guard let entry = value as? [String: Any], let name = entry["name"] as? String else { continue }
            events[key] = Event(name: name, buckets: MonthsSummary.counts(entry["buckets"]) ?? [:])
        }
    }
}

/// The stream is paged by "bucket": a month (`2009-07`), a year for things dated
/// no more precisely than that (`1997`), a decade (`1990s`) or `undated`.
enum StreamRules {
    static let undatedBucket = "undated"

    /// `YYYY-MM`, `YYYY`, `YYY0s` or `undated`.
    static func isBucket(_ text: String) -> Bool {
        if text == undatedBucket { return true }
        let bytes = Array(text.utf8)
        func digits(_ range: Range<Int>) -> Bool {
            bytes[range].allSatisfy { (UInt8(ascii: "0")...UInt8(ascii: "9")).contains($0) }
        }
        switch bytes.count {
        case 4:
            return digits(0..<4)
        case 5:
            return digits(0..<4) && bytes[3] == UInt8(ascii: "0") && bytes[4] == UInt8(ascii: "s")
        case 7:
            guard digits(0..<4), bytes[4] == UInt8(ascii: "-"), digits(5..<7) else { return false }
            let month = Int(bytes[5] - UInt8(ascii: "0")) * 10 + Int(bytes[6] - UInt8(ascii: "0"))
            return (1...12).contains(month)
        default:
            return false
        }
    }

    static func bucket(of date: TakenDate) -> String {
        guard let parts = Dates.parts(of: date.takenAt) else { return undatedBucket }
        let year = String(format: "%04d", parts.year)
        switch date.datePrecision {
        case .day, .month: return "\(year)-\(String(format: "%02d", parts.month))"
        case .year: return year
        case .decade: return "\(year)s"
        case .unknown: return undatedBucket
        }
    }

    /// The date a bucket stands for, at the bucket's own precision.
    static func date(of bucket: String) -> TakenDate {
        guard isBucket(bucket), bucket != undatedBucket else { return .undated }
        switch bucket.count {
        case 7: return TakenDate(takenAt: "\(bucket)-01T00:00:00", datePrecision: .month)
        case 4: return TakenDate(takenAt: "\(bucket)-01-01T00:00:00", datePrecision: .year)
        default: return TakenDate(takenAt: "\(bucket.prefix(4))-01-01T00:00:00", datePrecision: .decade)
        }
    }

    /// "July 2009", "1997", "1990s" or "Undated".
    static func label(of bucket: String, locale: Locale = .current) -> String {
        Dates.format(date(of: bucket), locale: locale)
    }

    /// The year a bucket starts in, or nil for undated.
    static func year(of bucket: String) -> Int? {
        bucket == undatedBucket ? nil : Int(bucket.prefix(4))
    }

    /// What the rail of years calls a bucket: its year, its decade, or "Undated".
    static func markLabel(of bucket: String) -> String {
        if bucket == undatedBucket { return "Undated" }
        if bucket.hasSuffix("s") { return bucket }
        return String(bucket.prefix(4))
    }

    /// "Some time in the 1990s" comes before 1990, and "some time in 1997" before January 1997.
    private static func rank(_ bucket: String) -> (Int, Int, Int) {
        let year = Int(bucket.prefix(4)) ?? 0
        if bucket.hasSuffix("s") { return (year, 0, 0) }
        if bucket.count == 4 { return (year, 1, 0) }
        return (year, 2, Int(bucket.dropFirst(5).prefix(2)) ?? 0)
    }

    /// Negative when `a` comes first. Undated is always last, in either order.
    static func compare(_ a: String, _ b: String, order: StreamOrder = .oldest) -> Int {
        if a == b { return 0 }
        if a == undatedBucket { return 1 }
        if b == undatedBucket { return -1 }
        let (ra, rb) = (rank(a), rank(b))
        let difference = ra.0 != rb.0 ? ra.0 - rb.0 : ra.1 != rb.1 ? ra.1 - rb.1 : ra.2 - rb.2
        return order == .oldest ? difference : -difference
    }

    /// How many items of one kind a page holds. When the split by kind does not add up to
    /// the total (a summary from before it was kept), the total is the best that can be
    /// said: the page may hold that many, and is shown until loaded.
    private static func kindCount(_ summary: MonthsSummary, _ bucket: String, total: Int, kind: KindFilter) -> Int {
        let photos = summary.photos?[bucket] ?? 0
        let videos = summary.videos?[bucket] ?? 0
        if photos + videos != total { return total }
        return kind == .photo ? photos : videos
    }

    /// The pages of the stream that have anything on them, or anything of the kind asked for, in display order.
    static func listBuckets(_ summary: MonthsSummary?, order: StreamOrder, filter: KindFilter = .all) -> [BucketCount] {
        guard let summary else { return [] }
        return summary.buckets
            .filter { isBucket($0.key) && $0.value > 0 }
            .map { bucket, count in
                BucketCount(
                    bucket: bucket,
                    count: filter == .all ? count : kindCount(summary, bucket, total: count, kind: filter)
                )
            }
            .filter { $0.count > 0 }
            .sorted { compare($0.bucket, $1.bucket, order: order) < 0 }
    }

    static func sort<T: StreamGroupable>(_ items: [T], order: StreamOrder) -> [T] {
        items.sorted { a, b in
            // `takenAt` has a fixed-width format, so string order is date order.
            let (ta, tb) = (a.takenAt ?? "", b.takenAt ?? "")
            if ta != tb { return order == .oldest ? ta < tb : ta > tb }
            return a.id < b.id
        }
    }

    /// Splits one bucket's items into runs that share a day and an event, the way they are captioned.
    static func group<T: StreamGroupable>(_ items: [T], order: StreamOrder) -> [StreamGroup<T>] {
        var groups: [StreamGroup<T>] = []
        var indexByKey: [String: Int] = [:]
        for item in sort(items, order: order) {
            let day = item.datePrecision == .day ? String((item.takenAt ?? "").prefix(10)) : ""
            let key = "\(day)|\(item.event ?? "")"
            if let index = indexByKey[key] {
                groups[index].items.append(item)
                continue
            }
            let date = day.isEmpty
                ? TakenDate(takenAt: item.takenAt, datePrecision: item.datePrecision)
                : TakenDate(takenAt: "\(day)T00:00:00", datePrecision: .day)
            indexByKey[key] = groups.count
            groups.append(StreamGroup(key: key, date: date, event: item.event, items: [item]))
        }
        return groups
    }

    /// Every event that still has something filed under it, by name.
    static func listEvents(_ summary: EventsSummary?) -> [EventEntry] {
        guard let summary else { return [] }
        var entries: [EventEntry] = []
        for (key, event) in summary.events {
            let buckets = event.buckets.filter { isBucket($0.key) && $0.value > 0 }
            let count = buckets.values.reduce(0, +)
            if count == 0 { continue }
            entries.append(
                EventEntry(
                    key: key,
                    name: event.name,
                    count: count,
                    buckets: buckets.keys.sorted { compare($0, $1) < 0 }
                )
            )
        }
        return entries.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    /// "July 2009", or "July 2009 to August 2009" for an event that spans pages.
    static func spanLabel(of event: EventEntry, locale: Locale = .current) -> String {
        guard let first = event.buckets.first, let last = event.buckets.last else { return "" }
        return first == last
            ? label(of: first, locale: locale)
            : "\(label(of: first, locale: locale)) to \(label(of: last, locale: locale))"
    }

    private static func searchWords(_ query: String) -> [String] {
        query.lowercased().split(whereSeparator: \.isWhitespace).map(String.init)
    }

    /// Case-insensitive match of every search word against the event's name and when it
    /// happened, so "picnic 2009" works. Newest events first.
    static func searchEvents(_ events: [EventEntry], query: String, locale: Locale = .current) -> [EventEntry] {
        let words = searchWords(query)
        if words.isEmpty { return [] }
        return events
            .filter { event in
                let when = event.buckets.map { label(of: $0, locale: locale) }.joined(separator: " ")
                let haystack = "\(event.name) \(when)".lowercased()
                return words.allSatisfy { haystack.contains($0) }
            }
            .sorted { a, b in
                let byDate = compare(a.buckets.first ?? undatedBucket, b.buckets.first ?? undatedBucket, order: .newest)
                if byDate != 0 { return byDate < 0 }
                return a.name.localizedStandardCompare(b.name) == .orderedAscending
            }
    }

    /// Pages of the stream whose own name matches, so "july 2009" or just "2009" can be jumped to.
    static func searchBuckets(_ buckets: [BucketCount], query: String, locale: Locale = .current) -> [BucketCount] {
        let words = searchWords(query)
        if words.isEmpty { return [] }
        return buckets.filter { entry in
            let haystack = label(of: entry.bucket, locale: locale).lowercased()
            return words.allSatisfy { haystack.contains($0) }
        }
    }

    /// A short, stable key for an event name: the one `summary/events` is keyed by.
    /// (cyrb53, as in `packages/shared/src/model.ts`.)
    static func eventKey(_ name: String) -> String {
        var h1: UInt32 = 0xdead_beef
        var h2: UInt32 = 0x41c6_ce57
        for scalar in name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().unicodeScalars {
            h1 = (h1 ^ scalar.value) &* 2_654_435_761
            h2 = (h2 ^ scalar.value) &* 1_597_334_677
        }
        h1 = ((h1 ^ (h1 >> 16)) &* 2_246_822_507) ^ ((h2 ^ (h2 >> 13)) &* 3_266_489_909)
        h2 = ((h2 ^ (h2 >> 16)) &* 2_246_822_507) ^ ((h1 ^ (h1 >> 13)) &* 3_266_489_909)
        return String(format: "e%08x%08x", h2, h1)
    }
}
